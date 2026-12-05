#!/usr/bin/env node
'use strict';

const { assertSandbox } = require('./helpers/sandbox_guard.ts');
assertSandbox();
const { assertGoldenSeed } = require('./helpers/seed_guard.ts');
assertGoldenSeed(__filename);

const assert = require('assert');
const fsMod = require('fs');
const pathMod = require('path');
const http = require('http');
const { startWebServer } = require('../dist/src/web_server');

// POST /api/v1/skills writes SKILL.md into the project .agents/skills tree, and
// DELETE only clears the DB row, so the fixture has to be removed by hand or it
// pollutes the repo and trips the skill-mirror parity guard.
const TEST_SKILL_SLUG = 'test-e2e-skill';
const TEST_SKILL_DIR = pathMod.join(__dirname, '..', '.agents', 'skills', TEST_SKILL_SLUG);

// Reads of the API now require a session or the master token: loopback is no longer an
// implicit credential. Every call in this suite authenticates as a real client would,
// unless it explicitly opts out to prove a rejection.
let defaultAuthToken: string | null = null;

async function request(options, body: unknown = null) {
  const merged = { ...options };
  if (defaultAuthToken && options.auth !== false && !(options.headers && options.headers['X-Konoha-Web-Token'])) {
    merged.headers = { ...(options.headers || {}), 'X-Konoha-Web-Token': defaultAuthToken };
  }
  return new Promise<{ status?: number; headers: Record<string, unknown>; data: ReturnType<typeof JSON.parse> }>((resolve, reject) => {
    const req = http.request(merged, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let parsed: ReturnType<typeof JSON.parse> = null;
        try { parsed = JSON.parse(data); } catch (_) { parsed = data; }
        resolve({ status: res.statusCode, headers: res.headers, data: parsed });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function run() {
  console.log('Running test_web_ui tests...');
  // This suite registers a bridge pointing at a local router, which is exactly the case
  // the private-address policy blocks by default. The opt-in is the documented way to
  // allow it, so the test states it rather than relying on loopback being implicitly trusted.
  process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = '1';
  const port = process.env.KONOHA_UI_TEST_PORT ? parseInt(process.env.KONOHA_UI_TEST_PORT, 10) : 1409;
  const srv = await startWebServer({ port, host: '127.0.0.1' });
  const token = srv.token;
  defaultAuthToken = token;
  let createdSkillDir: ReturnType<typeof JSON.parse> = null;
  console.log('✓ Web server started on port ' + port);

  try {
    // Health endpoint
    const health = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/health',
      method: 'GET',
      headers: { 'X-Konoha-Web-Token': token }
    });
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.data.status, 'healthy');
    assert.strictEqual(health.data.port, port);
    assert.ok(health.data.skills_count > 0);
    assert.strictEqual(health.data.agents_count, 9);
    console.log('✓ GET /api/v1/health passed');

    // CSRF rejection without token
    const unauth = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/bridges',
      method: 'POST',
      auth: false,
      headers: { 'Content-Type': 'application/json' }
    }, { name: 'unauth-test', port: 9999, provider: 'openai' });
    assert.strictEqual(unauth.status, 403, 'Must reject state-changing request without CSRF token');
    console.log('✓ CSRF 403 rejection without token passed');

    // Bridge CRUD with CSRF token
    const testBridgeName = 'test-web-ui-bridge';
    const create = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/bridges',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, {
      name: testBridgeName,
      port: 19876,
      provider: 'openai',
      enabled: true,
      target_url: 'http://localhost:11434',
      supports_stream_usage: true
    });
    assert.strictEqual(create.status, 201);
    console.log('✓ POST /api/v1/bridges (create) passed');

    // List bridges
    const list = await request({ hostname: '127.0.0.1', port, path: '/api/v1/bridges', method: 'GET' });
    assert.strictEqual(list.status, 200);
    const created = list.data.find(b => b.name === testBridgeName);
    assert.ok(created, 'Created bridge must appear in list');
    assert.strictEqual(created.supportsStreamUsage, true, 'POST must persist the stream usage override');
    console.log('✓ GET /api/v1/bridges passed');

    // Per-bridge stream usage override must be settable and clearable through
    // the same API the web UI uses, and must survive an unrelated enable toggle.
    const setUsage = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/bridges/' + testBridgeName,
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, { supports_stream_usage: false });
    assert.strictEqual(setUsage.status, 200);
    const withOverride = (await request({ hostname: '127.0.0.1', port, path: '/api/v1/bridges', method: 'GET' }))
      .data.find(b => b.name === testBridgeName);
    assert.strictEqual(withOverride.supportsStreamUsage, false, 'override must persist and be readable');
    console.log('✓ PATCH /api/v1/bridges/:name (stream usage override) passed');

    const clearUsage = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/bridges/' + testBridgeName,
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, { supports_stream_usage: null });
    assert.strictEqual(clearUsage.status, 200);
    const afterClear = (await request({ hostname: '127.0.0.1', port, path: '/api/v1/bridges', method: 'GET' }))
      .data.find(b => b.name === testBridgeName);
    assert.ok(!('supportsStreamUsage' in afterClear), 'clearing must hand the decision back to the provider allowlist');
    console.log('✓ PATCH /api/v1/bridges/:name (stream usage auto) passed');

    // Toggle bridge
    const toggle = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/bridges/' + testBridgeName,
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, { enabled: false });
    assert.strictEqual(toggle.status, 200);
    console.log('✓ PATCH /api/v1/bridges/:name (toggle) passed');

    // Delete bridge
    const del = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/bridges/' + testBridgeName,
      method: 'DELETE',
      headers: { 'X-Konoha-Web-Token': token }
    });
    assert.strictEqual(del.status, 200);
    console.log('✓ DELETE /api/v1/bridges/:name passed');

    // Bridge status & models
    const bridgeStatus = await request({ hostname: '127.0.0.1', port, path: '/api/v1/bridges/status', method: 'GET' });
    assert.strictEqual(bridgeStatus.status, 200);
    assert.strictEqual(bridgeStatus.data.router_port, 19999);
    assert.strictEqual(typeof bridgeStatus.data.gateway_running, 'boolean');
    assert.ok(Array.isArray(bridgeStatus.data.bridges));
    console.log('✓ GET /api/v1/bridges/status (with gateway & port runtime) passed');

    const bridgeModels = await request({ hostname: '127.0.0.1', port, path: '/api/v1/bridges/models', method: 'GET' });
    assert.strictEqual(bridgeModels.status, 200);
    assert.ok(Array.isArray(bridgeModels.data.models));
    assert.ok(Array.isArray(bridgeModels.data.sources), 'Bridge sources must be surfaced');
    assert.ok(bridgeModels.data.sources.some(s => s.id === '9router'), '9router must be listed as a provider source');
    const { findCredentialLeaks } = require('@konoha/kernel').providerSources;
    assert.deepStrictEqual(findCredentialLeaks(bridgeModels.data), [], 'Bridge sources must never expose credentials');
    console.log('✓ GET /api/v1/bridges/models passed (sources credential-free)');

    // Agents endpoint
    const agents = await request({ hostname: '127.0.0.1', port, path: '/api/v1/agents', method: 'GET' });
    assert.strictEqual(agents.status, 200);
    assert.strictEqual(agents.data.length, 9);
    const names = agents.data.map(a => a.name);
    assert.ok(names.includes('sannin'));
    assert.ok(names.includes('genin'));
    assert.ok(names.includes('kage'));
    assert.ok(names.includes('akatsuki'));
    assert.ok(names.includes('yamanaka'));
    console.log('✓ GET /api/v1/agents passed');

    // Skills endpoint
    const skills = await request({ hostname: '127.0.0.1', port, path: '/api/v1/skills?limit=5', method: 'GET' });
    assert.strictEqual(skills.status, 200);
    assert.ok(skills.data.length > 0);
    const firstSkillName = skills.data[0].name;

    const skillDetail = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/skills/' + encodeURIComponent(firstSkillName),
      method: 'GET'
    });
    assert.strictEqual(skillDetail.status, 200);
    assert.ok(skillDetail.data.content);
    console.log('✓ GET /api/v1/skills and /api/v1/skills/:name passed');

    // 5b. Skills CRUD (Create, Embed, Unembed, Delete)
    const testSkillSlug = TEST_SKILL_SLUG;
    const createSkill = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/skills',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, {
      name: testSkillSlug,
      description: 'E2E test skill for Web UI',
      tags: 'test, e2e, ninja',
      content: '# E2E Test Skill\nInstructions for test.',
      embed_agent: 'anbu'
    });
    assert.strictEqual(createSkill.status, 201);
    assert.strictEqual(createSkill.data.name, testSkillSlug);
    assert.ok(createSkill.data.file_path, 'POST /api/v1/skills must report the SKILL.md it wrote');
    createdSkillDir = pathMod.dirname(createSkill.data.file_path);
    const expectedTail = pathMod.join('.agents', 'skills', TEST_SKILL_SLUG);
    assert.ok(createdSkillDir!.endsWith(expectedTail),
      `the created skill must land under .agents/skills/${TEST_SKILL_SLUG}, got ${createdSkillDir}`);
    console.log('✓ POST /api/v1/skills (create) passed');

    const embedSkill = await request({
      hostname: '127.0.0.1',
      port,
      path: `/api/v1/skills/${testSkillSlug}/embed`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, { agent: 'jonin' });
    assert.strictEqual(embedSkill.status, 200);
    console.log('✓ POST /api/v1/skills/:name/embed passed');

    const unembedSkill = await request({
      hostname: '127.0.0.1',
      port,
      path: `/api/v1/skills/${testSkillSlug}/unembed`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, { agent: 'jonin' });
    assert.strictEqual(unembedSkill.status, 200);

    const unembedAnbu = await request({
      hostname: '127.0.0.1',
      port,
      path: `/api/v1/skills/${testSkillSlug}/unembed`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, { agent: 'anbu' });
    assert.strictEqual(unembedAnbu.status, 200);
    console.log('✓ POST /api/v1/skills/:name/unembed passed');

    const deleteSkill = await request({
      hostname: '127.0.0.1',
      port,
      path: `/api/v1/skills/${testSkillSlug}`,
      method: 'DELETE',
      headers: {
        'X-Konoha-Web-Token': token
      }
    });
    assert.strictEqual(deleteSkill.status, 200);
    assert.ok(fsMod.existsSync(createdSkillDir) === false,
      `DELETE /api/v1/skills/:name must remove ${createdSkillDir}, which POST created`);
    console.log('✓ DELETE /api/v1/skills/:name passed (SKILL.md removed from disk)');

    // Savings endpoint
    const savings = await request({ hostname: '127.0.0.1', port, path: '/api/v1/savings', method: 'GET' });
    assert.strictEqual(savings.status, 200);
    assert.ok(savings.data.today);
    console.log('✓ GET /api/v1/savings passed');

    // 6b. Native code intelligence endpoints. Index a small real root first so
    // the search assertion proves the endpoint answers, not just that it returns 200.
    const codeIntel = require('../dist/src/code_intel/tools');
    const codeRoot = require('path').resolve(__dirname, '..', 'packages', 'domain', 'src', 'code_intel');
    const indexed = codeIntel.code_index({ root: codeRoot });
    assert.ok(indexed.files > 0, 'code index must record files');

    const codeStatus = await request({ hostname: '127.0.0.1', port, path: '/api/v1/code/status', method: 'GET' });
    assert.strictEqual(codeStatus.status, 200);
    assert.ok(Array.isArray(codeStatus.data.roots), 'code status must list indexed roots');
    assert.ok(codeStatus.data.roots.some((r) => r.root === codeRoot), 'code status must report the indexed root');
    assert.strictEqual(typeof codeStatus.data.fts_available, 'boolean');
    console.log('✓ GET /api/v1/code/status passed');

    const codeSearch = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/code/search',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Konoha-Web-Token': token
      }
    }, { query: 'indexRepository', root: codeRoot, limit: 3 });
    assert.strictEqual(codeSearch.status, 200);
    assert.ok(Array.isArray(codeSearch.data.hits) && codeSearch.data.hits.length > 0, 'code search must return hits');
    assert.strictEqual(typeof codeSearch.data.hits[0].path, 'string');
    assert.ok(Array.isArray(codeSearch.data.hits[0].lines), 'each hit must carry its line range');
    console.log('✓ POST /api/v1/code/search passed');

    // 6c. SearXNG Web Search endpoints
    const searchStatus = await request({ hostname: '127.0.0.1', port, path: '/api/v1/search/status', method: 'GET' });
    assert.strictEqual(searchStatus.status, 200);
    assert.strictEqual(searchStatus.data.provider, 'SearXNG Multi-Source Chain');
    assert.strictEqual(searchStatus.data.zero_api_key, true);
    console.log('✓ GET /api/v1/search/status passed');

    const searchLogs = await request({ hostname: '127.0.0.1', port, path: '/api/v1/search/logs', method: 'GET' });
    assert.strictEqual(searchLogs.status, 200);
    assert.ok(Array.isArray(searchLogs.data.logs));
    console.log('✓ GET /api/v1/search/logs passed');

    // Doctor endpoint
    const doc = await request({ hostname: '127.0.0.1', port, path: '/api/v1/doctor', method: 'GET' });
    assert.strictEqual(doc.status, 200);
    assert.ok(doc.data.results.length > 0);
    console.log('✓ GET /api/v1/doctor passed');

    // Clients endpoint
    const clients = await request({ hostname: '127.0.0.1', port, path: '/api/v1/clients', method: 'GET' });
    assert.strictEqual(clients.status, 200);
    assert.strictEqual(clients.data.length, 8);
    assert.ok(clients.data.some(c => c.id === 'pi' && c.name === 'Pi (pi.dev)'));
    assert.ok(clients.data.some(c => c.id === 'omp' && c.name === 'OMP Agent'));
    console.log('✓ GET /api/v1/clients passed (8 clients incl. Pi and OMP)');

    // 8a. Client disconnect & setup endpoints
    const removeAg = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/clients/antigravity/remove',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Konoha-Web-Token': token }
    }, {});
    assert.strictEqual(removeAg.status, 200);
    assert.strictEqual(removeAg.data.ok, true);
    assert.strictEqual(removeAg.data.client, 'antigravity');

    const removeCc = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/clients/commandcode/remove',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Konoha-Web-Token': token }
    }, {});
    assert.strictEqual(removeCc.status, 200);
    assert.strictEqual(removeCc.data.ok, true);
    assert.strictEqual(removeCc.data.client, 'commandcode');
    console.log('✓ POST /api/v1/clients/:id/remove passed for antigravity and commandcode');

    const setupAg = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/clients/antigravity/setup',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Konoha-Web-Token': token }
    }, {});
    assert.strictEqual(setupAg.status, 200);
    assert.strictEqual(setupAg.data.ok, true);
    assert.strictEqual(setupAg.data.client, 'antigravity');

    const setupCc = await request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/clients/commandcode/setup',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Konoha-Web-Token': token }
    }, {});
    assert.strictEqual(setupCc.status, 200);
    assert.strictEqual(setupCc.data.ok, true);
    assert.strictEqual(setupCc.data.client, 'commandcode');
    console.log('✓ POST /api/v1/clients/:id/setup passed for antigravity and commandcode');

    // Static UI HTML — CSRF token must NOT be rendered into the page source
    //    (HttpOnly cookie + GET /api/v1/csrf are the only delivery channels).
    //    The root route 307-redirects to /dashboard; the served page must stay clean.
    const rootRes = await request({ hostname: '127.0.0.1', port, path: '/', method: 'GET' });
    assert.strictEqual(rootRes.status, 307, 'root must redirect to the dashboard');
    const htmlRes = await request({ hostname: '127.0.0.1', port, path: '/dashboard', method: 'GET' });
    assert.strictEqual(htmlRes.status, 200);
    assert.ok(typeof htmlRes.data === 'string');
    assert.ok(!htmlRes.data.includes(token), 'session token must not appear in HTML body');
    assert.ok(!/<meta[^>]+konoha-web-token/.test(htmlRes.data), 'konoha-web-token meta tag must not be injected');
    console.log('✓ Static SPA serving (dashboard redirect) without CSRF token leakage passed');

  } finally {
    if (createdSkillDir) fsMod.rmSync(createdSkillDir, { recursive: true, force: true });
    fsMod.rmSync(TEST_SKILL_DIR, { recursive: true, force: true });
    await srv.instance.stop();
    console.log('✓ Server stopped');
  }

  // Test CLI commands: `konoha ui start` serves in the foreground and blocks.
  const { execSync, spawn } = require('child_process');
  const cliPath = require('path').join(__dirname, '..', 'dist', 'bin', 'cli.js');
  // Ephemeral, never a fixed port: building any `web_picker` gate binds
  // `ui_port + 1` (1405) for the life of that process, and CI runs this shard
  // four suites at a time — a fixed port let a concurrent picker answer the
  // probe while `ui start` exited 1 with "already running".
  const fgPort = await new Promise((resolve) => {
    const probe = require('net').createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });

  const probePort = () => new Promise((resolve) => {
    const socket = require('net').connect(fgPort, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });

  const fgChild = spawn(process.execPath, [cliPath, 'ui', 'start', `--port=${fgPort}`, '--no-open'], { stdio: 'ignore' });
  try {
    const deadline = Date.now() + 60000;
    let serving = false;
    while (Date.now() < deadline && !serving) {
      await new Promise(r => setTimeout(r, 250));
      serving = Boolean(await probePort());
    }
    assert.ok(serving, 'konoha ui start must serve the UI in the foreground');
    assert.strictEqual(fgChild.exitCode, null, 'konoha ui start must keep blocking while it serves');

    // A second start on the live port must refuse, not run a duplicate server.
    const { spawnSync } = require('child_process');
    const dup = spawnSync(process.execPath, [cliPath, 'ui', 'start', `--port=${fgPort}`, '--no-open'],
      { encoding: 'utf8', timeout: 30000 });
    assert.notStrictEqual(dup.status, 0, 'a second ui start on a live port must exit non-zero');
    assert.match(`${dup.stdout}${dup.stderr}`, /already running/i,
      'a second ui start must say the UI is already running');

    const helpOut = execSync(`node "${cliPath}" ui status`, { stdio: 'pipe' }).toString();
    assert.ok(!/RUNNING/.test(helpOut), 'ui status must no longer be a subcommand');
  } finally {
    fgChild.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 1500));
  }
  console.log('✓ CLI ui start serves in the foreground, blocks, and refuses a duplicate');

  // Test CLI build command
  execSync(`node "${cliPath}" ui build`, { stdio: 'pipe' });
  assert.ok(require('fs').existsSync(require('path').join(__dirname, '..', 'apps', 'web', 'build', 'index.js')), 'Production build artifact must exist');
  console.log('✓ CLI ui build command passed');

  console.log('\nAll test_web_ui tests passed successfully!');
}

run().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
