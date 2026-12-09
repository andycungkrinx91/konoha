'use strict';

/**
 * Merged Cluster 7 suite: strict runtime mirror error propagation, installed
 * mirror symlink/copy-mode resolution, and runtime_state getter/setter contract.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function testRuntimeInstallStrict(): void {
  console.log('\n=== 1. Runtime Install Strict Error Propagation ===');
  const repoVersion = String((require(path.join(ROOT, 'package.json')) as { version: string }).version || '2.2.26');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-runtime-strict-'));
  const sourceRoot = path.join(tempRoot, 'source');
  const distSrcDir = path.join(sourceRoot, 'dist', 'src');
  const runtimeInstallPath = path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_install.js');

  fs.mkdirSync(distSrcDir, { recursive: true });
  fs.writeFileSync(path.join(distSrcDir, 'server.js'), '// compiled server\n');
  fs.writeFileSync(path.join(sourceRoot, 'package.json'), JSON.stringify({ version: repoVersion }));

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
    assert.throws(() => runtime.installCliRuntime({ sourceRoot, throwOnError: true }), /injected runtime mirror failure/);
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
    console.log('  [PASS] runtime install strict propagation verified');
  } finally {
    rmSyncWithRetry(tempRoot, { recursive: true, force: true });
  }
}

function testRuntimeMirrorLinks(): void {
  console.log('\n=== 2. Installed Mirror Links Resolution ===');
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const konohaHome = path.join(home, '.konoha');
  const flatMcp = path.join(konohaHome, 'mcp');
  const mirrorMcp = path.join(konohaHome, 'src', 'mcp');
  const modelRouter = path.join(flatMcp, 'three_asset', 'model_router.js');
  const upwardSpecifier = ['..', '..', 'web', 'controllers', 'common'].join('/');

  if (!fs.existsSync(konohaHome)) {
    console.log('  SKIP runtime mirror links: ~/.konoha is absent');
    return;
  }
  if (!fs.existsSync(mirrorMcp)) {
    console.log('  SKIP runtime mirror links: ~/.konoha/src/mcp is absent');
    return;
  }
  if (!fs.existsSync(modelRouter)) {
    console.log('  SKIP runtime mirror links: installed mcp tree has no three_asset/model_router.js');
    return;
  }

  let linkMode = false;
  try {
    linkMode = fs.lstatSync(flatMcp).isSymbolicLink();
  } catch (statErr) {
    void statErr;
    linkMode = false;
  }

  const stat = fs.lstatSync(flatMcp);
  if (!linkMode) {
    assert.ok(stat.isDirectory(), `${flatMcp} is neither a link to ${mirrorMcp} nor copy-mode directory`);
    assert.ok(fs.existsSync(path.join(flatMcp, 'three_asset', 'model_router.js')));
  } else {
    const target = fs.readlinkSync(flatMcp);
    assert.equal(path.resolve(konohaHome, target), path.resolve(mirrorMcp));
  }

  const resolved = require.resolve(upwardSpecifier, { paths: [path.dirname(modelRouter)] });
  let expectedRoot = path.resolve(konohaHome, 'src', 'web', 'controllers');
  try {
    expectedRoot = fs.realpathSync(expectedRoot);
  } catch (rpErr) {
    void rpErr;
  }
  assert.ok(resolved.startsWith(expectedRoot), `../../web/controllers/common resolved outside ${expectedRoot}: ${resolved}`);

  let mirrorRoot = path.resolve(konohaHome, 'src');
  try {
    mirrorRoot = fs.realpathSync(mirrorRoot);
  } catch (rpErr2) {
    void rpErr2;
  }
  if (linkMode) {
    assert.ok(resolved.startsWith(mirrorRoot) || resolved.startsWith(path.resolve(konohaHome, 'src')));
  } else {
    assert.ok(fs.existsSync(resolved));
  }

  const mod = require(modelRouter);
  assert.ok(mod && typeof mod === 'object', 'model_router.js did not export an object');
  console.log('  ✓ installed mirror upward resolution and module load verified');
}

function testRuntimeStateContract(): void {
  console.log('\n=== 3. runtime_state Dynamic Getter/Setter Contract ===');
  const runtimeStateTsPath = path.join(ROOT, 'src', 'mcp', 'runtime_state.ts');
  const runtimeStateShimPath = path.join(ROOT, 'src', 'mcp', 'runtime_state.js');
  const runtimeStatePath = path.join(ROOT, 'dist', 'src', 'mcp', 'runtime_state.js');

  assert.ok(fs.existsSync(runtimeStateTsPath), 'src/mcp/runtime_state.ts must exist');
  assert.equal(fs.existsSync(runtimeStateShimPath), false, 'src/mcp/runtime_state.js shim must not exist');
  assert.ok(fs.existsSync(runtimeStatePath), 'dist/src/mcp/runtime_state.js must exist');

  const runtimeState = require(runtimeStatePath);
  assert.equal(runtimeState.WORKSPACE_ROOT, undefined, 'WORKSPACE_ROOT must NEVER be exported by value');
  assert.equal(runtimeState.ACTIVE_CLIENT, undefined, 'ACTIVE_CLIENT must NEVER be exported by value');

  const origRoot = runtimeState.getWorkspaceRoot();
  const origClient = runtimeState.getActiveClient();
  try {
    const testDir = path.join(ROOT, 'tests');
    runtimeState.setWorkspaceRoot(testDir);
    assert.equal(runtimeState.getWorkspaceRoot(), testDir);
    assert.ok(runtimeState.isPathVisible(path.join(testDir, 'test_file.js')));

    runtimeState.setActiveClient('test-client-suite');
    assert.equal(runtimeState.getActiveClient(), 'test-client-suite');

    const tmpPath = runtimeState.konohaTmp('test-client-suite', 'sess-123');
    assert.ok(tmpPath.includes('test-client-suite') && tmpPath.includes('sess-123'));
  } finally {
    runtimeState.setWorkspaceRoot(origRoot);
    runtimeState.setActiveClient(origClient);
  }

  const mcpDir = path.join(ROOT, 'src', 'mcp');
  if (fs.existsSync(mcpDir)) {
    const legacyJs = fs.readdirSync(mcpDir).filter((f: string) => f.endsWith('.js'));
    assert.equal(legacyJs.length, 0, `src/mcp must contain zero .js shims: ${legacyJs.join(', ')}`);
    const violations: string[] = [];
    for (const f of fs.readdirSync(mcpDir).filter((name: string) => name.endsWith('.ts'))) {
      const code = fs.readFileSync(path.join(mcpDir, f), 'utf8');
      if (
        code.includes('runtime_state') &&
        (code.includes('{ WORKSPACE_ROOT') || code.includes('{ ACTIVE_CLIENT') || code.includes('WORKSPACE_ROOT,') || code.includes('ACTIVE_CLIENT,'))
      ) {
        violations.push(f);
      }
    }
    assert.equal(violations.length, 0, `Destructured WORKSPACE_ROOT/ACTIVE_CLIENT in: ${violations.join(', ')}`);
  }
  console.log('  ✓ runtime_state getter/setter contract and zero destructuring gate passed');
}

function run(): void {
  console.log('Running test_runtime_surface merged suite...');
  testRuntimeInstallStrict();
  testRuntimeMirrorLinks();
  testRuntimeStateContract();
  console.log('\nAll test_runtime_surface assertions passed cleanly!');
}

if (require.main === module) {
  run();
}

module.exports = { run };
