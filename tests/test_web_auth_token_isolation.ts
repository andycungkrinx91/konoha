// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const webAuth = require('@konoha/kernel');
const { getLiveActivitySnapshot, normalizeExecutionStatus } = require('../dist/src/web/controllers/activity_controller');
const { startWebServer } = require('../dist/src/web_server');

const REPO_ROOT = path.resolve(__dirname, '..');

function request(options, body = null) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    const req = http.request(options, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = data;
        try { parsed = JSON.parse(data); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, data: parsed });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function run() {
  const srv = await startWebServer({ port: 0, host: '127.0.0.1' });
  const port = Number((srv as { port?: number }).port || new URL(srv.url).port);

  try {
    // Verify GET /api/v1/auth/status does not leak session token
    const statusRes = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/auth/status',
      method: 'GET'
    });
    assert.strictEqual(statusRes.status, 200, 'auth/status must return 200');
    assert.strictEqual(statusRes.data.token, undefined, 'auth/status must NOT return token');
    assert.strictEqual(typeof statusRes.data.authenticated, 'boolean');

    // Verify GET /api/v1/auth/session does not leak session token
    const sessionRes = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/auth/session',
      method: 'GET'
    });
    assert.strictEqual(sessionRes.status, 200, 'auth/session must return 200');
    assert.strictEqual(sessionRes.data.token, undefined, 'auth/session must NOT return token');

    // Verify unauthenticated GET /api/v1/health returns only minimal metadata
    const unauthHealth = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/health',
      method: 'GET'
    });
    assert.strictEqual(unauthHealth.status, 200, 'health must return 200');
    assert.strictEqual(unauthHealth.data.status, 'healthy');
    assert.ok(unauthHealth.data.version);
    assert.strictEqual(unauthHealth.data.db_path, undefined, 'unauth health must not include db_path');
    assert.strictEqual(unauthHealth.data.port, undefined, 'unauth health must not include port');
    assert.strictEqual(unauthHealth.data.skills_count, undefined, 'unauth health must not include skills_count');

    // Verify authenticated GET /api/v1/health includes full diagnostic metadata
    const authHealth = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/health',
      method: 'GET',
      headers: {
        'X-Konoha-Web-Token': srv.token
      }
    });
    assert.strictEqual(authHealth.status, 200, 'authenticated health must return 200');
    assert.strictEqual(authHealth.data.status, 'healthy');
    assert.ok(authHealth.data.db_path, 'authenticated health must include db_path');
    assert.strictEqual(authHealth.data.port, port, 'authenticated health must include port');
    assert.strictEqual(typeof authHealth.data.skills_count, 'number');

    const tmpAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_auth_boot_'));
    const tmpAuthFile = path.join(tmpAuthDir, 'web_auth.json');
    const prevAuthFile = process.env.KONOHA_AUTH_FILE;
    const prevBootPass = process.env.KONOHA_BOOTSTRAP_PASSWORD;
    process.env.KONOHA_AUTH_FILE = tmpAuthFile;
    delete process.env.KONOHA_BOOTSTRAP_PASSWORD;
    try {
      webAuth.destroyAllSessions();
      assert.strictEqual(webAuth.resolveBootstrapPassword(), 'konohagakure');
      const loginRes = webAuth.authenticate('konohagakure', '127.0.0.1');
      assert.strictEqual(loginRes.success, true);
      assert.strictEqual(loginRes.isBootstrap, true);
      assert.strictEqual(loginRes.requiresPasswordChange, true);

      const updateRes = webAuth.updatePassword(loginRes.sessionId, '', 'shinobi-production-2026!');
      assert.strictEqual(updateRes.success, true);
      assert.strictEqual(updateRes.requires_login, true);

      const reinitRes = webAuth.setupInitialPassword('hacker-password-123!', 'hacker-password-123!');
      assert.strictEqual(reinitRes.success, false);
      assert.strictEqual(reinitRes.status, 403);
    } finally {
      webAuth.destroyAllSessions();
      if (prevAuthFile === undefined) delete process.env.KONOHA_AUTH_FILE;
      else process.env.KONOHA_AUTH_FILE = prevAuthFile;
      if (prevBootPass === undefined) delete process.env.KONOHA_BOOTSTRAP_PASSWORD;
      else process.env.KONOHA_BOOTSTRAP_PASSWORD = prevBootPass;
      rmSyncWithRetry(tmpAuthDir, { recursive: true, force: true });
    }

    const modalSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/components/PasswordChangeModal.svelte'), 'utf8');
    assert.ok(modalSrc.includes('{#if !authState.requiresPasswordChange}'), 'PasswordChangeModal must hide current-password during initial setup');

    const activitySrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/components/AgentActivity.svelte'), 'utf8');
    const topBarSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/lib/features/activity/ActivityTopBar.svelte'), 'utf8');
    assert.ok((activitySrc + topBarSrc).includes('activity-fullscreen-btn') && activitySrc.includes('isFullScreen'), 'AgentActivity must provide full-screen modal');
    assert.ok(
      activitySrc.includes('spiderFlipped') &&
      activitySrc.includes('triggerSpiderFlip') &&
      activitySrc.includes('spiderFlipCount * 180'),
      'AgentActivity spider must flip 180 degrees on click'
    );

    const dockSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/components/BottomDock.svelte'), 'utf8');
    assert.ok(dockSrc.includes('lg:hidden'), 'BottomDock must be mobile-only (lg:hidden)');

    const dashSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/components/Dashboard.svelte'), 'utf8');
    assert.ok(dashSrc.includes('overview-agent-activity-section') && dashSrc.includes('<AgentActivity embedded={true}'), 'Overview must embed first-class AgentActivity section');

    const loginSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/components/Login.svelte'), 'utf8');
    assert.ok(loginSrc.includes('setup-new-password') && loginSrc.includes('setup-confirm-password'), 'Login.svelte must support 2-field First-Run Setup');

    for (const st of ['queued', 'running', 'completed', 'failed', 'paused', 'awaiting-approval']) {
      assert.strictEqual(normalizeExecutionStatus(st), st, `State ${st} must normalize cleanly`);
    }
    const snap = getLiveActivitySnapshot();
    assert.strictEqual(snap.ok, true);
    assert.ok(snap.summary && snap.summary.state_counts && typeof snap.summary.state_counts === 'object', 'Activity snapshot must include 6-state counts');

    // M7: auth prunes expired sessions during authenticate
    {
      const auth = require('@konoha/kernel');
      const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
      const prevAuthFile = process.env.KONOHA_AUTH_FILE;
      const authTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-auth-m7-'));
      process.env.KONOHA_AUTH_FILE = path.join(authTmpDir, 'web_auth.json');
      try {
        auth.resetAuthToDefault();
        const pwd = auth.resolveBootstrapPassword();
        const login1 = auth.authenticate(pwd, '127.0.0.1');
        assert.strictEqual(login1.success, true);
        const sess1 = auth.getSession(login1.sessionId);
        assert.ok(sess1);
        sess1.expiresAt = Date.now() - 1000;
        const login2 = auth.authenticate(pwd, '127.0.0.1');
        assert.strictEqual(login2.success, true);
        assert.strictEqual(auth.getSession(login1.sessionId), null);
      } finally {
        if (prevAuthFile === undefined) delete process.env.KONOHA_AUTH_FILE;
        else process.env.KONOHA_AUTH_FILE = prevAuthFile;
        auth.resetAuthToDefault();
        tryRmSyncWithRetry(authTmpDir, { label: 'auth_m7' });
      }
    }

    console.log('✓ test_web_auth_token_isolation passed');
  } finally {
    if (srv && srv.instance && srv.instance.stop) {
      await srv.instance.stop();
    }
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
