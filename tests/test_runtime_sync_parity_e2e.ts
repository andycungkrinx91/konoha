#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function buildIsolatedEnv(homeDir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const konohaDir = path.join(homeDir, '.konoha');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    KONOHA_HOME: konohaDir,
    KONOHA_SKILLS_DB_DIR: konohaDir,
    KONOHA_DB_PATH: path.join(konohaDir, 'konoha.db'),
    KONOHA_TEST_SANDBOX: '1',
    KONOHA_SEMANTIC_SEARCH: '0',
    KONOHA_SKIP_UV_INSTALL: '1',
    KONOHA_SKIP_RTK_INSTALL: '1',
    KONOHA_UPGRADE_SOURCE_ROOT: '',
    KONOHA_PACK_BRIDGE_SOURCE_ROOT: '',
    ...extra
  };
  delete env.NODE_PATH;
  return env;
}

function runIsolatedScript(homeDir: string, script: string, extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, ['-e', script], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    env: buildIsolatedEnv(homeDir, extraEnv)
  });
}

function copyDirTree(src: string, dest: string): void {
  fs.cpSync(src, dest, { recursive: true, dereference: true });
}

function seedDistOnlyTarballRoot(tarballRoot: string, version: string, guardrailMarker: string): void {
  fs.mkdirSync(tarballRoot, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };
  fs.writeFileSync(path.join(tarballRoot, 'package.json'), JSON.stringify({ ...pkg, version }, null, 2) + '\n', 'utf8');
  copyDirTree(path.join(ROOT, 'dist'), path.join(tarballRoot, 'dist'));
  copyDirTree(path.join(ROOT, 'src', 'templates'), path.join(tarballRoot, 'dist', 'templates'));
  fs.copyFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), path.join(tarballRoot, 'dist', 'src', 'mcp_tool_manifest.json'));
  fs.copyFileSync(path.join(ROOT, 'src', 'file_tools_launcher.sh'), path.join(tarballRoot, 'dist', 'src', 'file_tools_launcher.sh'));
  const guardrailPath = path.join(tarballRoot, 'dist', 'src', 'project_guardrail_helpers.js');
  fs.appendFileSync(guardrailPath, `\n// ${guardrailMarker}\n`, 'utf8');
  for (const rel of ['packages', 'migrations', 'patches', 'assets']) {
    if (fs.existsSync(path.join(ROOT, rel))) {
      copyDirTree(path.join(ROOT, rel), path.join(tarballRoot, rel));
    }
  }
  fs.mkdirSync(path.join(tarballRoot, 'apps'), { recursive: true });
  for (const appName of ['cli', 'mcp-server']) {
    copyDirTree(path.join(ROOT, 'apps', appName), path.join(tarballRoot, 'apps', appName));
  }
  if (fs.existsSync(path.join(ROOT, 'apps', 'web', 'build'))) {
    const webDest = path.join(tarballRoot, 'apps', 'web');
    fs.mkdirSync(webDest, { recursive: true });
    fs.writeFileSync(
      path.join(webDest, 'package.json'),
      JSON.stringify({ name: 'konoha-web', version, private: true }, null, 2) + '\n',
      'utf8'
    );
    copyDirTree(path.join(ROOT, 'apps', 'web', 'build'), path.join(webDest, 'build'));
    const buildMetaPath = path.join(webDest, 'build', 'build-meta.json');
    if (fs.existsSync(buildMetaPath)) {
      const meta = JSON.parse(fs.readFileSync(buildMetaPath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(buildMetaPath, JSON.stringify({ ...meta, version }, null, 2) + '\n', 'utf8');
    }
  }
}

function linkMirrorDependencies(konohaDir: string): void {
  const { copyDependencyFrom } = require(path.join(ROOT, 'dist', 'src', 'deploy_installer.js')) as {
    copyDependencyFrom: (srcNm: string, destNm: string, dep: string) => boolean;
  };
  const rootNm = path.join(ROOT, 'node_modules');
  const nm = path.join(konohaDir, 'node_modules');
  const scope = path.join(nm, '@konoha');
  fs.mkdirSync(scope, { recursive: true });
  for (const entry of fs.readdirSync(rootNm)) {
    if (entry === '@konoha' || entry === '.pnpm') continue;
    const srcEntry = path.join(rootNm, entry);
    if (entry.startsWith('@') && fs.statSync(srcEntry).isDirectory()) {
      const destScope = path.join(nm, entry);
      fs.mkdirSync(destScope, { recursive: true });
      for (const subPkg of fs.readdirSync(srcEntry)) {
        fs.symlinkSync(path.join(srcEntry, subPkg), path.join(destScope, subPkg), process.platform === 'win32' ? 'junction' : 'dir');
      }
    } else {
      fs.symlinkSync(srcEntry, path.join(nm, entry), process.platform === 'win32' ? 'junction' : 'dir');
    }
  }
  copyDependencyFrom(rootNm, nm, '@langchain/core');
  copyDependencyFrom(rootNm, nm, '@langchain/langgraph');
  copyDependencyFrom(rootNm, nm, '@langchain/langgraph-checkpoint');
  for (const pkgName of fs.readdirSync(path.join(konohaDir, 'packages'))) {
    fs.symlinkSync(path.join(konohaDir, 'packages', pkgName), path.join(scope, pkgName), process.platform === 'win32' ? 'junction' : 'dir');
  }
  for (const appName of fs.readdirSync(path.join(konohaDir, 'apps'))) {
    fs.symlinkSync(path.join(konohaDir, 'apps', appName), path.join(scope, appName), process.platform === 'win32' ? 'junction' : 'dir');
  }
}

function testUpgradeFromOlderCliWithDistOnlyTarball(): void {
  console.log('\n--- 1. Upgrade from older CLI to dist-only tarball honors KONOHA_UPGRADE_SOURCE_ROOT ---');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-sync-upgrade-'));
  try {
    const oldCliRoot = path.join(tmpDir, 'old-cli');
    const newTarballRoot = path.join(tmpDir, 'new-tarball');
    const home1 = path.join(tmpDir, 'home1');
    const home2 = path.join(tmpDir, 'home2');
    fs.mkdirSync(home1, { recursive: true });
    fs.mkdirSync(home2, { recursive: true });

    const repoVersion = String((JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }).version);
    const parts = repoVersion.split('.');
    const newerVer = `${parts[0]}.${parts[1]}.${(parseInt(parts[2], 10) || 0) + 1}`;

    copyDirTree(path.join(ROOT, 'dist'), path.join(oldCliRoot, 'dist'));
    fs.mkdirSync(path.join(oldCliRoot, 'src', 'templates'), { recursive: true });
    fs.writeFileSync(path.join(oldCliRoot, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: repoVersion }, null, 2));
    fs.writeFileSync(path.join(oldCliRoot, 'src', 'project_guardrail_helpers.js'), '// OLD_CLI_SRC_GUARDRAIL\n', 'utf8');
    fs.writeFileSync(path.join(oldCliRoot, 'dist', 'src', 'project_guardrail_helpers.js'), '// OLD_CLI_DIST_GUARDRAIL\n', 'utf8');
    fs.copyFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), path.join(oldCliRoot, 'src', 'mcp_tool_manifest.json'));
    fs.copyFileSync(path.join(ROOT, 'src', 'file_tools_launcher.sh'), path.join(oldCliRoot, 'src', 'file_tools_launcher.sh'));
    copyDirTree(path.join(ROOT, 'src', 'templates'), path.join(oldCliRoot, 'src', 'templates'));
    for (const rel of ['packages', 'apps', 'migrations', 'patches', 'assets']) {
      copyDirTree(path.join(ROOT, rel), path.join(oldCliRoot, rel));
    }
    linkMirrorDependencies(oldCliRoot);

    const marker = 'NEW_TARBALL_GUARDRAIL_PARITY_OK';
    seedDistOnlyTarballRoot(newTarballRoot, newerVer, marker);
    linkMirrorDependencies(newTarballRoot);
    assert.strictEqual(fs.existsSync(path.join(newTarballRoot, 'src')), false, 'newTarballRoot must have no src/ directory');

    const script = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const path = require('node:path');
      const { installCliRuntime } = require(${JSON.stringify(path.join(oldCliRoot, 'dist', 'bin', 'lib', 'runtime_install.js'))});
      const { installFileTools } = require(${JSON.stringify(path.join(oldCliRoot, 'dist', 'src', 'deploy_installer.js'))});
      const { verifyRuntimeSyncParity } = require(${JSON.stringify(path.join(oldCliRoot, 'dist', 'bin', 'lib', 'mirror_prune.js'))});
      const konohaDir = process.env.KONOHA_HOME;
      installCliRuntime({ sourceRoot: ${JSON.stringify(newTarballRoot)}, throwOnError: true });
      const okTools = installFileTools(true);
      assert.strictEqual(okTools, true, 'installFileTools must succeed from dist-only tarball');
      const copied = fs.readFileSync(path.join(konohaDir, 'dist', 'src', 'project_guardrail_helpers.js'), 'utf8');
      assert.ok(copied.includes(${JSON.stringify(marker)}), 'must deploy new tarball guardrail helper');
      assert.ok(!copied.includes('OLD_CLI_'), 'must not revert to old CLI SRC_DIR');
      const parity = verifyRuntimeSyncParity(${JSON.stringify(newTarballRoot)}, konohaDir);
      assert.deepStrictEqual(parity.mismatches, [], 'verifyRuntimeSyncParity must report 0 mismatches');
      assert.ok(parity.checked > 0, 'verifyRuntimeSyncParity must check files');
    `;
    const res1 = runIsolatedScript(home1, script, { KONOHA_UPGRADE_SOURCE_ROOT: newTarballRoot });
    assert.strictEqual(res1.status, 0, `upgrade sync from old CLI failed:\n${res1.stderr}\n${res1.stdout}`);

    const directFileToolsScript = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const path = require('node:path');
      const { installFileTools } = require(${JSON.stringify(path.join(oldCliRoot, 'dist', 'src', 'deploy_installer.js'))});
      const { verifyRuntimeSyncParity } = require(${JSON.stringify(path.join(oldCliRoot, 'dist', 'bin', 'lib', 'mirror_prune.js'))});
      const konohaDir = process.env.KONOHA_HOME;
      assert.strictEqual(installFileTools(true), true);
      const copied = fs.readFileSync(path.join(konohaDir, 'dist', 'src', 'project_guardrail_helpers.js'), 'utf8');
      assert.ok(copied.includes(${JSON.stringify(marker)}), 'installFileTools alone must honor KONOHA_UPGRADE_SOURCE_ROOT');
      const parity = verifyRuntimeSyncParity(${JSON.stringify(newTarballRoot)}, konohaDir);
      assert.deepStrictEqual(parity.mismatches, [], 'installFileTools alone must leave 0 mismatches');
    `;
    const res2 = runIsolatedScript(home2, directFileToolsScript, { KONOHA_UPGRADE_SOURCE_ROOT: newTarballRoot });
    assert.strictEqual(res2.status, 0, `installFileTools alone failed:\n${res2.stderr}\n${res2.stdout}`);
    console.log('  [PASS] upgrade from older CLI to dist-only tarball synced 100% parity');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

function testInitAndInstallCliRuntimeParityAndFailClosed(): void {
  console.log('\n--- 2. Fresh init parity and installCliRuntime fail-closed parity guard ---');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-init-parity-'));
  try {
    const homeInit = path.join(tmpDir, 'home-init');
    const homeFail = path.join(tmpDir, 'home-fail');
    fs.mkdirSync(homeInit, { recursive: true });
    fs.mkdirSync(homeFail, { recursive: true });

    const initRun = spawnSync(
      process.execPath,
      [path.join(ROOT, 'dist', 'bin', 'cli.js'), 'init', '--yes', '--no-embed'],
      {
        cwd: homeInit,
        encoding: 'utf8',
        timeout: 120000,
        env: buildIsolatedEnv(homeInit)
      }
    );
    assert.strictEqual(initRun.status, 0, `init --yes --no-embed failed:\n${initRun.stderr}\n${initRun.stdout}`);
    const { verifyRuntimeSyncParity } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'mirror_prune.js')) as typeof import('../bin/lib/mirror_prune.js');
    const parity = verifyRuntimeSyncParity(ROOT, path.join(homeInit, '.konoha'));
    assert.strictEqual(parity.ok, true, `fresh init must leave 0 parity mismatches, got: ${parity.mismatches.join(', ')}`);
    assert.ok(parity.checked > 0, 'fresh init parity check must inspect runtime files');

    const failScript = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const path = require('node:path');
      const targetRel = path.join('dist', 'src', 'project_guardrail_helpers.js');
      const origWrite = fs.writeFileSync;
      fs.writeFileSync = function (filePath, data, ...rest) {
        if (String(filePath).endsWith(targetRel)) {
          return origWrite.call(this, filePath, '// CORRUPT_PARTIAL_WRITE\\n', ...rest);
        }
        return origWrite.call(this, filePath, data, ...rest);
      };
      const origCopy = fs.copyFileSync;
      fs.copyFileSync = function (src, dest, ...rest) {
        if (String(dest).endsWith(targetRel)) {
          return origWrite.call(this, dest, '// CORRUPT_PARTIAL_COPY\\n', 'utf8');
        }
        return origCopy.call(this, src, dest, ...rest);
      };
      const { installCliRuntime } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_install.js'))});
      assert.throws(
        () => installCliRuntime({ sourceRoot: ${JSON.stringify(ROOT)}, throwOnError: true }),
        /Runtime mirror parity check failed/,
        'installCliRuntime({ throwOnError: true }) must fail closed on parity mismatch'
      );
    `;
    const failRun = runIsolatedScript(homeFail, failScript);
    assert.strictEqual(failRun.status, 0, `fail-closed parity check failed:\n${failRun.stderr}\n${failRun.stdout}`);
    console.log(`  [PASS] fresh init verified (${parity.checked} files) and fail-closed parity guard confirmed`);
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

function assertDoctorRepairsOutdatedRuntime(homeDir: string): void {
  const konohaDir = path.join(homeDir, '.konoha');
  fs.mkdirSync(konohaDir, { recursive: true });
  for (const rel of ['dist', 'packages', 'apps', 'package.json', 'migrations', 'patches', 'assets']) {
    copyDirTree(path.join(ROOT, rel), path.join(konohaDir, rel));
  }
  fs.copyFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), path.join(konohaDir, 'dist', 'src', 'mcp_tool_manifest.json'));
  fs.copyFileSync(path.join(ROOT, 'src', 'file_tools_launcher.sh'), path.join(konohaDir, 'dist', 'src', 'file_tools_launcher.sh'));
  fs.writeFileSync(path.join(konohaDir, '.package_root'), `${ROOT}\n`, 'utf8');
  linkMirrorDependencies(konohaDir);

  const staleTargets = [
    path.join(konohaDir, 'dist', 'src', 'project_guardrail_helpers.js'),
    path.join(konohaDir, 'dist', 'src', 'mcp', 'workflow.js')
  ];
  for (const target of staleTargets) {
    fs.writeFileSync(target, '// STALE_OUTDATED_FILE_FIXTURE\n', 'utf8');
  }

  const childScript = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const konohaDir = process.env.KONOHA_HOME;
    const { checkAndRepairRuntimeFiles } = require(path.join(konohaDir, 'dist', 'bin', 'commands', 'doctor_runtime.js'));
    const { verifyRuntimeSyncParity } = require(path.join(konohaDir, 'dist', 'bin', 'lib', 'mirror_prune.js'));
    const records = [];
    let repairs = 0;
    let errors = 0;
    checkAndRepairRuntimeFiles({
      record: (component, status, details) => records.push({ component, status, details }),
      incrementRepairs: () => { repairs += 1; },
      markError: () => { errors += 1; }
    });
    assert.strictEqual(errors, 0, 'doctor must complete with 0 errors: ' + JSON.stringify(records));
    assert.ok(repairs >= 2, 'doctor must repair both outdated runtime files, got repairs=' + repairs);
    const parity = verifyRuntimeSyncParity(${JSON.stringify(ROOT)}, konohaDir);
    assert.strictEqual(parity.ok, true, 'doctor must restore 100% parity: ' + parity.mismatches.join(', '));
    assert.strictEqual(
      fs.readFileSync(path.join(konohaDir, 'dist', 'src', 'project_guardrail_helpers.js')).equals(
        fs.readFileSync(path.join(${JSON.stringify(ROOT)}, 'dist', 'src', 'project_guardrail_helpers.js'))
      ),
      true
    );
    let secondRepairs = 0;
    let secondErrors = 0;
    checkAndRepairRuntimeFiles({
      record: () => {},
      incrementRepairs: () => { secondRepairs += 1; },
      markError: () => { secondErrors += 1; }
    });
    assert.strictEqual(secondErrors, 0);
    assert.strictEqual(secondRepairs, 0, 'second doctor pass must be idempotent with 0 repairs');
  `;
  const run = runIsolatedScript(homeDir, childScript);
  assert.strictEqual(run.status, 0, `doctor repair test failed:\n${run.stderr}\n${run.stdout}`);
}

function testDoctorRepairsOutdatedRuntimeFiles(): void {
  console.log('\n--- 3. Doctor from isolated ~/.konoha repairs outdated runtime files via .package_root ---');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-doctor-parity-'));
  const symBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-doctor-symlink-'));
  try {
    assertDoctorRepairsOutdatedRuntime(tmpHome);
    const realHome = path.join(symBase, 'real-home');
    const linkHome = path.join(symBase, 'link-home');
    fs.mkdirSync(realHome, { recursive: true });
    fs.symlinkSync(realHome, linkHome, process.platform === 'win32' ? 'junction' : 'dir');
    assertDoctorRepairsOutdatedRuntime(linkHome);
    console.log('  [PASS] doctor detected and repaired outdated top-level & nested runtime files idempotently (including symlinked HOME)');
  } finally {
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
    rmSyncWithRetry(symBase, { recursive: true, force: true });
  }
}

function run(): void {
  console.log('Running test_runtime_sync_parity_e2e...');
  testUpgradeFromOlderCliWithDistOnlyTarball();
  testInitAndInstallCliRuntimeParityAndFailClosed();
  testDoctorRepairsOutdatedRuntimeFiles();
  console.log('\n[PASS] test_runtime_sync_parity_e2e (3 suites passed)');
}

run();
