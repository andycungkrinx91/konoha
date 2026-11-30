'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const configPath = path.join(ROOT, 'apps', 'web', 'playwright.config.ts');
const sentinelDir = path.join(os.tmpdir(), `konoha-user-path-${process.pid}`);

const childScript = `
  (async () => {
    const assert = require('node:assert/strict');
    const { pathToFileURL } = require('node:url');
    const sentinel = ${JSON.stringify(sentinelDir)};
    process.env.KONOHA_E2E_ISOLATED_ROOT = sentinel + '/user-root';
    process.env.KONOHA_DB_PATH = sentinel + '/user.db';
    process.env.KONOHA_LIVE_AGENTS_DIR = sentinel + '/user-agents';
    process.env.KONOHA_AUTH_FILE = sentinel + '/user-auth.json';
    const { default: config } = await import(pathToFileURL(${JSON.stringify(configPath)}).href);
    assert.notEqual(process.env.KONOHA_DB_PATH, sentinel + '/user.db');
    assert.notEqual(process.env.KONOHA_LIVE_AGENTS_DIR, sentinel + '/user-agents');
    assert.notEqual(process.env.KONOHA_AUTH_FILE, sentinel + '/user-auth.json');
    assert.equal(config.webServer.reuseExistingServer, false);
    assert.match(process.env.KONOHA_DB_PATH, /konoha-e2e-web-/);
    assert.equal(process.env.KONOHA_DB_PATH, require('node:path').join(process.env.KONOHA_E2E_ISOLATED_ROOT, 'konoha.db'));
    const workerScript = "const assert = require('node:assert/strict'); const { pathToFileURL } = require('node:url'); (async () => { const { default: workerConfig } = await import(pathToFileURL(process.env.KONOHA_TEST_CONFIG_PATH).href); assert.equal(process.env.KONOHA_DB_PATH, require('node:path').join(process.env.KONOHA_E2E_ISOLATED_ROOT, 'konoha.db')); assert.equal(workerConfig.webServer.reuseExistingServer, false); })().catch((err) => { console.error(err); process.exitCode = 1; });";
    const worker = require('node:child_process').spawnSync(process.execPath, ['-e', workerScript], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, KONOHA_TEST_CONFIG_PATH: ${JSON.stringify(configPath)}, TEST_WORKER_INDEX: '0', KONOHA_E2E_DB_BOOTSTRAPPED: '1' }
    });
    assert.equal(worker.status, 0, 'Playwright worker root mismatch: ' + worker.stderr + ' ' + worker.stdout);
    assert.equal(require('node:fs').existsSync(sentinel), false);
  })().catch((err) => { console.error(err); process.exitCode = 1; });
`;

const result = spawnSync(process.execPath, ['-e', childScript], {
  cwd: ROOT,
  encoding: 'utf8',
  timeout: 30000,
  env: { ...process.env, KONOHA_E2E_DB_BOOTSTRAPPED: '' }
});

assert.equal(result.status, 0, `E2E isolation check failed:\n${result.stderr}\n${result.stdout}`);
console.log('[PASS] test_web_e2e_isolation');
