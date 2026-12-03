'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const REPO_VERSION = String((require(path.join(ROOT, 'package.json')) as { version: string }).version || '2.2.26');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-runtime-strict-'));
const sourceRoot = path.join(tempRoot, 'source');
const distSrcDir = path.join(sourceRoot, 'dist', 'src');
const runtimeInstallPath = path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_install.js');

function main(): void {
  fs.mkdirSync(distSrcDir, { recursive: true });
  fs.writeFileSync(path.join(distSrcDir, 'server.js'), '// compiled server\n');
  fs.writeFileSync(path.join(sourceRoot, 'package.json'), JSON.stringify({ version: REPO_VERSION }));

  const childScript = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const kernel = require('@konoha/kernel');
    const sourceRoot = ${JSON.stringify(sourceRoot)};
    const distSrcDir = ${JSON.stringify(distSrcDir)};
    const original = fs.readdirSync;
    fs.readdirSync = function (target, ...args) {
      if (path.resolve(String(target)) === distSrcDir) throw new Error('injected runtime mirror failure');
      return original.call(this, target, ...args);
    };
    const runtime = require(${JSON.stringify(runtimeInstallPath)});
    assert.throws(
      () => runtime.installCliRuntime({ sourceRoot, throwOnError: true }),
      /injected runtime mirror failure/
    );
    kernel.resetSwallowed();
    runtime.installCliRuntime({ sourceRoot });
    assert.ok(
      kernel.getSwallowed().some((entry) => entry.site === 'runtime_install:installCliRuntime' && entry.message.includes('injected runtime mirror failure')),
      'default installCliRuntime must record failure via swallow() when throwOnError is not set'
    );
    process.stdout.write('strict runtime mirror failure propagated');
  `;

  try {
    const result = spawnSync(process.execPath, ['-e', childScript], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, HOME: tempRoot, USERPROFILE: tempRoot, KONOHA_TEST_SANDBOX: '1' }
    });
    assert.equal(result.status, 0, `strict runtime mirror failure check failed:\n${result.stderr}\n${result.stdout}`);
    assert.match(result.stdout, /strict runtime mirror failure propagated/);
    console.log('[PASS] test_runtime_install_strict');
  } finally {
    rmSyncWithRetry(tempRoot, { recursive: true, force: true });
  }
}

main();
