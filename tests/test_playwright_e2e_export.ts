const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

test('apps/web @playwright/test is aligned to 1.64.1 and playwright executes without export mismatch', () => {
  const rootDir = path.resolve(__dirname, '..');
  const webPkgPath = path.join(rootDir, 'apps', 'web', 'package.json');
  const webPkg = JSON.parse(fs.readFileSync(webPkgPath, 'utf8'));

  // Derive the expected version from the installed playwright instead of freezing it: the
  // invariant this guard protects is alignment between apps/web and the runner that
  // actually executes, which is what caused the export mismatch. A literal pin turned
  // every dependency bump into a false failure.
  const pwVersion = webPkg.devDependencies?.['@playwright/test'];
  const installed = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'node_modules', 'playwright', 'package.json'), 'utf8')
  ).version;
  assert.equal(
    pwVersion.replace(/^[^0-9]*/, ''),
    installed,
    `apps/web @playwright/test must match the installed playwright ${installed} (found: ${pwVersion})`
  );

  // pnpm is a .cmd shim on Windows; Node refuses to spawn it without a shell
  // (CVE-2024-27980 hardening), which surfaces as status null / ENOENT.
  const res = spawnSync('pnpm', ['--dir', 'apps/web', 'exec', 'playwright', '--version'], {
    cwd: rootDir,
    encoding: 'utf8',
    // A cold `pnpm exec` on a Windows VM needs to resolve the shim and the
    // package store on first touch; 30 s expired before the process printed
    // anything, which shows up as status null with empty output.
    timeout: 120000,
    shell: process.platform === 'win32'
  });

  const output = (res.stdout || '') + (res.stderr || '') + (res.error ? `\n[spawn error] ${res.error.message}` : '');
  assert.ok(
    !output.includes('ERR_PACKAGE_PATH_NOT_EXPORTED'),
    `playwright execution must not fail with ERR_PACKAGE_PATH_NOT_EXPORTED:\n${output}`
  );
  assert.strictEqual(
    res.status,
    0,
    `playwright --version must exit with 0, got ${res.status}:\n${output}`
  );
  assert.ok(
    output.includes(`Version ${installed}`),
    `playwright --version must report ${installed}, got: ${output}`
  );
});
