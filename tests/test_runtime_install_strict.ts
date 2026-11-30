'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-runtime-strict-'));
const sourceRoot = path.join(tempRoot, 'source');
const sourceDir = path.join(sourceRoot, 'src');
const runtimeInstallPath = path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_install.js');

function main(): void {
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceRoot, 'package.json'), JSON.stringify({ version: '2.2.26' }));

  const childScript = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const sourceRoot = ${JSON.stringify(sourceRoot)};
    const sourceDir = ${JSON.stringify(sourceDir)};
    const original = fs.readdirSync;
    fs.readdirSync = function (target, ...args) {
      if (path.resolve(String(target)) === sourceDir) throw new Error('injected runtime mirror failure');
      return original.call(this, target, ...args);
    };
    const runtime = require(${JSON.stringify(runtimeInstallPath)});
    assert.throws(
      () => runtime.installCliRuntime({ sourceRoot, throwOnError: true }),
      /injected runtime mirror failure/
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
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main();
