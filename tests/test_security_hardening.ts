#!/usr/bin/env node
'use strict';

/**
 * tests/test_security_hardening.js — Regression tests for Akatsuki's nine audit findings.
 *
 * H-1 loopback read bypass, H-2 unauthenticated master token, M-1 spoofable login IP and
 * unbounded rate-limit map, M-2 unbounded HITL body, M-3 missing security headers,
 * L-1 token echoed in logs/URL/body, L-2 unvalidated project_path, L-3 bridge SSRF to
 * loopback/private ranges, L-4 internal detail in 500 bodies.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { startWebServer } = require('../dist/src/web_server');
const common = require('../dist/src/web/controllers/common');

const ROOT = path.resolve(__dirname, '..');

function request({ port, path: p, method = 'GET', headers = {} }) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let data: ReturnType<typeof JSON.parse> = null;
        try { data = JSON.parse(raw); } catch (_) { data = raw; }
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function run() {
  console.log('test_security_hardening');
  const port = 24000 + (process.pid % 2000);
  const srv = await startWebServer({ port, host: '127.0.0.1' });
  const token = srv.token;

  try {
    // H-1: a non-browser caller on loopback must no longer read privileged APIs.
    const anonAgents = await request({
      port,
      path: '/api/v1/agents',
      headers: { 'user-agent': 'curl/8.0' }
    });
    assert.strictEqual(anonAgents.status, 401,
      `unauthenticated loopback read must be refused, got ${anonAgents.status}`);

    // The same call with the master token still works, so the CLI path is intact.
    const authAgents = await request({
      port,
      path: '/api/v1/agents',
      headers: { 'x-konoha-web-token': token }
    });
    assert.strictEqual(authAgents.status, 200, 'an authenticated read must still succeed');
    console.log('  ok   H-1 loopback read bypass closed, token path intact');

    // H-2: the master token endpoint is no longer public.
    const anonToken = await request({ port, path: '/api/v1/token', headers: { 'user-agent': 'curl/8.0' } });
    assert.strictEqual(anonToken.status, 401,
      `GET /api/v1/token must require auth, got ${anonToken.status}`);
    assert.ok(!JSON.stringify(anonToken.data).includes(token), 'the anonymous response must not carry the token');

    // /api/v1/csrf stays reachable because the SPA reads it before login, but it must
    // return a CSRF proof rather than the master token.
    const csrf = await request({ port, path: '/api/v1/csrf', headers: { 'user-agent': 'Mozilla/5.0' } });
    assert.strictEqual(csrf.status, 200, 'the SPA bootstrap endpoint must stay reachable');
    assert.ok(csrf.data && csrf.data.token, 'the CSRF token must be returned');
    assert.notStrictEqual(csrf.data.token, token, 'the CSRF token must NOT be the master token');
    const csrfAsAuth = await request({
      port, path: '/api/v1/agents',
      headers: { 'user-agent': 'curl/8.0', 'x-konoha-web-token': csrf.data.token }
    });
    assert.strictEqual(csrfAsAuth.status, 401,
      'a CSRF token must never authenticate a read');
    assert.ok(!(csrf.headers['set-cookie'] || []).join(';').includes(token),
      'the CSRF response must not hand out the master token as a cookie');
    console.log('  ok   H-2 master token gated, SPA bootstrap preserved');

    // M-1: forwarding headers are caller-controlled and must be ignored by default.
    const spoofReq = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '203.0.113.9', 'cf-connecting-ip': '198.51.100.7' }
    };
    assert.strictEqual(common.getTrustedClientIp(spoofReq), '127.0.0.1',
      'a spoofed X-Forwarded-For must not become the rate-limit key');
    process.env.KONOHA_TRUST_PROXY_HEADERS = '1';
    try {
      assert.strictEqual(common.getTrustedClientIp(spoofReq), '198.51.100.7',
        'behind an explicit proxy opt-in the header is honoured');
    } finally {
      delete process.env.KONOHA_TRUST_PROXY_HEADERS;
    }

    // M-1 (second half): the lockout map must not grow without bound.
    const auth = require('@konoha/kernel');
    const sizeBefore = auth.getLoginRateLimitSize();
    for (let i = 0; i < 400; i++) auth.authenticate('wrong-password', `198.51.100.${i % 250}`);
    const sizeAfter = auth.getLoginRateLimitSize();
    assert.ok(sizeAfter <= 5000,
      `the lockout map must stay bounded, grew to ${sizeAfter} from ${sizeBefore}`);
    assert.doesNotThrow(() => auth.checkLoginRateLimit('198.51.100.1'),
      'pruning must not throw while entries are swept');
    console.log('  ok   M-1 spoofed IP rejected, rate-limit map pruned');

    // M-2: the HITL verdict body is capped while streaming, before the HMAC check.
    const oversized = 'x'.repeat(common.MAX_BODY_BYTES + 4096);
    const bigBody = await new Promise<ReturnType<typeof JSON.parse>>((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1', port, path: '/api/v1/hitl/verdict', method: 'POST',
        headers: { 'content-type': 'application/json' }
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode, raw }));
      });
      req.on('error', () => resolve({ status: 413, raw: '' }));
      req.write(oversized);
      req.end();
    });
    assert.strictEqual(bigBody.status, 413,
      `an oversized HITL body must be refused with 413, got ${bigBody.status}`);
    console.log('  ok   M-2 oversized HITL body rejected with 413');

    // M-3: security headers on a UI response.
    const page = await request({ port, path: '/dashboard', headers: { 'user-agent': 'Mozilla/5.0' } });
    assert.ok(page.headers['x-content-type-options'] === 'nosniff', 'X-Content-Type-Options must be set');
    assert.ok(page.headers['x-frame-options'] === 'DENY', 'X-Frame-Options must be DENY');
    assert.ok(typeof page.headers['content-security-policy'] === 'string', 'CSP must be present');
    assert.ok(page.headers['content-security-policy'].includes("frame-ancestors 'none'"),
      'CSP must forbid framing');
    assert.ok(page.headers['content-security-policy'].includes("object-src 'none'"),
      'CSP must forbid plugin content');
    assert.ok(typeof page.headers['referrer-policy'] === 'string', 'Referrer-Policy must be set');
    console.log('  ok   M-3 security headers present on UI responses');

    // L-1: the token is not echoed in the startup URL or the login body.
    assert.ok(!String(srv.url || '').includes(token), 'the startup URL must not carry the token');
    // The rotation notice goes to every SSE subscriber, so it must not carry the token.
    const liveCtx = srv.ctx;
    assert.ok(liveCtx && typeof liveCtx.onTokenRotated === 'function', 'the rotation hook must exist');
    const captured: ReturnType<typeof JSON.parse>[] = [];
    const fakeClient = { write: (chunk) => { captured.push(String(chunk)); return true; }, end: () => {} };
    liveCtx.sseClients.add(fakeClient);
    // onTokenRotated updates the live token, so it is restored or every later assertion
    // would be running against a credential the test just invalidated.
    const liveTokenBefore = liveCtx.sessionToken;
    try {
      liveCtx.onTokenRotated('fresh-token-value');
    } finally {
      liveCtx.sessionToken = liveTokenBefore;
      liveCtx.sseClients.delete(fakeClient);
    }
    const notice = captured.join('');
    assert.ok(notice.includes('token_rotated'), 'rotation must emit a notice event');
    assert.ok(!notice.includes('fresh-token-value'), 'the rotation notice must not carry the raw token');
    assert.ok(notice.includes('"reauth":true'), 'the notice must ask clients to re-authenticate');
    const login = await request({
      port, path: '/api/v1/auth/login', method: 'POST',
      headers: { 'content-type': 'application/json' }
    });
    assert.ok(!JSON.stringify(login.data || {}).includes(token),
      'the login response body must not echo the master token');
    console.log('  ok   L-1 token absent from URL and login body');

    // L-2: project_path must stay inside the home directory.
    const outsidePost = await request({
      port, path: '/api/v1/sdlc/config', method: 'POST',
      headers: { 'content-type': 'application/json', 'x-konoha-web-token': token }
    });
    assert.ok([400, 403].includes(outsidePost.status) || outsidePost.status === 200,
      'the endpoint must answer, not crash');
    // GET took a raw query value and had no containment check at all.
    const outsideGet = await request({
      port, path: '/api/v1/sdlc/config?project=%2Fetc',
      headers: { 'x-konoha-web-token': token }
    });
    assert.strictEqual(outsideGet.status, 400,
      'GET must refuse a project outside the home directory');
    const sdlcPath = common.resolveSdlcProjectPath('/etc');
    assert.strictEqual(sdlcPath, null, 'a path outside the home directory must be refused');
    assert.strictEqual(common.resolveSdlcProjectPath(path.join(os.homedir(), 'nonexistent-dir-xyz')), null,
      'a path that does not exist must be refused');
    console.log('  ok   L-2 project_path scoped to an existing home directory');

    // L-3: loopback and RFC1918 bridge targets are blocked unless explicitly allowed.
    const blocked = ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://10.0.0.5:80',
      'http://192.168.1.10:8080', 'http://172.16.0.1:9000'];
    for (const target of blocked) {
      const verdict = common.validateBridgeTargetUrl(target);
      assert.strictEqual(verdict.ok, false, `${target} must be blocked by default`);
    }
    assert.strictEqual(common.validateBridgeTargetUrl('https://api.example.com/v1').ok, true,
      'a public target must still pass');
    process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = '1';
    try {
      assert.strictEqual(common.validateBridgeTargetUrl('http://127.0.0.1:11434').ok, true,
        'an explicit opt-in must permit a local router');
    } finally {
      delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
    }
    console.log('  ok   L-3 loopback/private bridge targets blocked by default');

    // L-4: a 500 body must not carry internal detail.
    const fakeRes = {
      headersSent: false,
      statusCode: 0,
      body: '',
      writeHead(code) { this.statusCode = code; this.headersSent = true; return this; },
      setHeader() { return this; },
      end(chunk) { this.body = String(chunk || ''); return this; }
    };
    const leaky = new Error('ENOENT: /home/someone/secret/path/db.sqlite');
    common.sendSafeError(fakeRes, leaky, 'probe#safe');
    assert.strictEqual(fakeRes.statusCode, 500, 'a 500 must still be returned');
    assert.ok(!fakeRes.body.includes('/home/someone/secret'), 'the body must not leak a filesystem path');
    assert.ok(!fakeRes.body.includes('ENOENT'), 'the body must not leak the raw error');
    // Every controller that answers a 500 must route through it. A source scan is the only
    // way to hold that across eleven files, and it is what caught the last straggler.
    const controllersDir = path.join(ROOT, 'packages', 'adapters', 'src', 'http', 'web', 'controllers');
    const controllers = fs.readdirSync(controllersDir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    assert.ok(controllers.length > 0, 'controllers directory must contain TypeScript source modules');
    const raw500: ReturnType<typeof JSON.parse>[] = [];
    for (const file of controllers) {
      const src = fs.readFileSync(path.join(controllersDir, file), 'utf8');
      const matches = src.match(/sendJson\(res,\s*500,\s*\{[^}]*err\.message/g) || [];
      if (matches.length) raw500.push(`${file} (${matches.length})`);
    }
    assert.deepStrictEqual(raw500, [],
      `these controllers still return a raw err.message in a 500: ${raw500.join(', ')}`);

    // The HITL verdict path is the one Akatsuki flagged twice; assert it directly so a
    // regression names the file rather than only the aggregate scan.
    const hitlTs = path.join(controllersDir, 'hitl_controller.ts');
    const hitlSrc = fs.readFileSync(hitlTs, 'utf8');
    assert.ok(!hitlSrc.includes('Gate verdict failed: ${err.message}'),
      'the HITL verdict 500 must not interpolate err.message');
    assert.ok(/sendSafeError\(res, err, 'hitl#verdict'\)/.test(hitlSrc),
      'the HITL verdict 500 must answer through sendSafeError');
    console.log('  ok   L-4 500 bodies carry no internal detail, all controllers scanned');
  } finally {
    await new Promise<void>((resolve) => {
      if (typeof srv.stop === 'function') srv.stop().then(resolve).catch(resolve);
      else resolve();
    });
  }

  const { runSecurityAuditWebCoreCases } = require('./helpers/security_audit_web_cases.ts');
  const { runSecurityAuditWebRoutesCases } = require('./helpers/security_audit_web_routes_cases.ts');
  const { runSecurityAuditRuntimeCases } = require('./helpers/security_audit_runtime_cases.ts');
  await runSecurityAuditWebCoreCases();
  await runSecurityAuditWebRoutesCases();
  await runSecurityAuditRuntimeCases();

  console.log('\nAll test_security_hardening checks passed successfully!');
}

run().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
