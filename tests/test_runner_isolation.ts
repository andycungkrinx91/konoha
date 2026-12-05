const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

const realHome = (() => {
  try { return os.userInfo().homedir; } catch (_) { return null; }
})();

// Assert HOME != os.userInfo().homedir
assert.ok(process.env.HOME, 'HOME environment variable must be set');
assert.notStrictEqual(process.env.HOME, realHome, 'HOME must not match the real user home');

// Assert KONOHA_TEST_SANDBOX === '1'
assert.strictEqual(process.env.KONOHA_TEST_SANDBOX, '1', 'KONOHA_TEST_SANDBOX must be 1');

// The suite is maintenance-gated: container sandbox or ephemeral CI runner.
const { evaluateMaintenanceGuard } = require('./helpers/sandbox_guard.ts');
const guard = evaluateMaintenanceGuard();
assert.strictEqual(
  guard.allowed,
  true,
  'the runner must be inside an approved maintenance sandbox (container, ci, or host-isolated)'
);
assert.ok(
  ['container', 'ci', 'host-isolated'].includes(guard.mode),
  `unexpected maintenance mode: ${guard.mode}`
);

// Assert DB path ends in konoha.db
assert.ok(process.env.KONOHA_DB_PATH, 'KONOHA_DB_PATH must be set');
assert.ok(String(process.env.KONOHA_DB_PATH).endsWith('konoha.db'), 'KONOHA_DB_PATH must end with konoha.db');

// Assert .konoha/dist/src/server.js exists in HOME
const serverJsPath = path.join(process.env.HOME, '.konoha', 'dist', 'src', 'server.js');
assert.ok(fs.existsSync(serverJsPath), '.konoha/dist/src/server.js must exist in sandboxed HOME');

console.log('test_runner_isolation: PASS');
