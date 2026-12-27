'use strict';

/**
 * Verifies v2.2.26 forced no-legacy install/upgrade behavior and dynamic
 * version resolution without legacy fallback strings.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function testInitForcedNoLegacyInstall() {
  const initSrc = readRepoFile('bin/commands/init.ts');
  assert.ok(
    !/function\s+refreshExistingInstallation\b/.test(initSrc),
    'bin/commands/init.ts must not retain legacy refreshExistingInstallation()'
  );
  assert.ok(
    !/function\s+cleanStaleFilesIfForced\b/.test(initSrc),
    'bin/commands/init.ts must use unconditional cleanStaleRuntimeFiles() instead of cleanStaleFilesIfForced()'
  );
  assert.ok(
    initSrc.includes('cleanStaleRuntimeFiles();') && initSrc.includes('installFileTools(true);'),
    'bin/commands/init.ts must unconditionally run cleanStaleRuntimeFiles() and installFileTools(true)'
  );
  assert.ok(
    !/pkgSkillsDir[\s\S]{0,160}\.agents['"],\s*['"]skills['"]/.test(initSrc),
    'bin/commands/init.ts must not fall back to HOME/.agents/skills for packaged template skills'
  );
  const handleMatch = initSrc.match(/async function handleExistingInstallation\([\s\S]*?\n\}/);
  assert.ok(handleMatch, 'handleExistingInstallation must exist in bin/commands/init.ts');
  assert.ok(
    !/return\s+true\s*;/.test(handleMatch[0]) && /return\s+false\s*;/.test(handleMatch[0]),
    'handleExistingInstallation must always proceed with full replacement (never return true)'
  );
}

function testUpgradeForcedSyncAndPmFlags() {
  const upgradeSrc = readRepoFile('bin/commands/upgrade.ts');
  const verifySrc = readRepoFile('bin/lib/upgrade_verify.ts');
  const { buildResilientPmInstallArgs } = require('../dist/bin/lib/upgrade_pm.js');

  assert.ok(
    upgradeSrc.includes("buildResilientPmInstallArgs('pnpm', pkgTarget)") &&
    upgradeSrc.includes("buildResilientPmInstallArgs('npm', pkgTarget)") &&
    upgradeSrc.includes("buildResilientPmInstallArgs('yarn', pkgTarget)"),
    'bin/commands/upgrade.ts must build pnpm, npm, and yarn install args via buildResilientPmInstallArgs()'
  );
  const pnpmArgs = buildResilientPmInstallArgs('pnpm', 'konoha-mcp@2.2.31');
  assert.ok(
    pnpmArgs.includes('add') && pnpmArgs.includes('--global') && pnpmArgs.includes('--force') &&
    pnpmArgs.includes('--fetch-timeout=3600000') && pnpmArgs.includes('--network-concurrency=1'),
    'pnpm global upgrade must pass --force with resilient 3600s fetch timeout and concurrency=1'
  );
  const npmArgs = buildResilientPmInstallArgs('npm', 'konoha-mcp@2.2.31');
  assert.ok(
    npmArgs.includes('install') && npmArgs.includes('--global') && npmArgs.includes('--force') &&
    npmArgs.includes('--prefer-online') && npmArgs.includes('--no-cache') &&
    npmArgs.includes('--fetch-timeout=3600000') && npmArgs.includes('--maxsockets=1'),
    'npm global upgrade must pass --force --prefer-online --no-cache with resilient 3600s fetch timeout and maxsockets=1'
  );
  const yarnArgs = buildResilientPmInstallArgs('yarn', 'konoha-mcp@2.2.31');
  assert.ok(
    yarnArgs.includes('global') && yarnArgs.includes('add') && yarnArgs.includes('--force') &&
    yarnArgs.includes('--network-timeout') && yarnArgs.includes('3600000') &&
    yarnArgs.includes('--network-concurrency') && yarnArgs.includes('1'),
    'yarn global upgrade must pass --force with resilient 3600s network timeout and concurrency=1'
  );
  assert.ok(
    upgradeSrc.includes("cmdInit(['--yes', '--force'],") &&
    upgradeSrc.includes('runForcedRuntimeSync(globalPkgRoot, purgePackageCaches, {') &&
    upgradeSrc.includes('assertForcedRuntimeSync(syncResult)'),
    'runInitOrSyncStep must force full init or runForcedRuntimeSync()'
  );
  assert.ok(
    verifySrc.includes('purgePackageCaches({ silent: true })') &&
    verifySrc.includes('cleanKonohaRuntimeDir({ silent: true, vacuumDatabase: true })') &&
    verifySrc.includes('installFileTools(true)') &&
    verifySrc.includes("installCliRuntime({ sourceRoot: globalPkgRoot, throwOnError: true })") &&
    verifySrc.includes("runMigration({ requireSkill: ['genin-skill'] })") &&
    verifySrc.includes('syncTemplateSkillsOrThrow()'),
    'runForcedRuntimeSync() in upgrade_verify.ts must execute cache purge, runtime clean, file-tools install, CLI sync, DB migration, and template skill sync'
  );
  assert.ok(
    verifySrc.includes("path.join(globalPkgRoot, 'dist', 'src', 'client_commands.js')") &&
    !verifySrc.includes("path.join(globalPkgRoot, 'src', 'client_commands.js')"),
    'upgrade command deployment must load the newly installed dist/src module'
  );
  assert.ok(
    upgradeSrc.includes('assertClientPathMigration(syncMigratedClientPaths('),
    'config-injecting upgrades must fail when client-path migration returns errors'
  );
}

function testUpgradeFailsClosedWhenRuntimeSyncFails() {
  const { assertForcedRuntimeSync, assertClientPathMigration } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'));
  assert.throws(
    () => assertForcedRuntimeSync({ ok: false, reason: 'SQLite migration failed: injected failure' }),
    /Forced runtime sync failed: SQLite migration failed: injected failure/,
    'a failed runtime/database migration must stop the upgrade before its success banner'
  );
  assert.doesNotThrow(
    () => assertForcedRuntimeSync({ ok: true }),
    'a successful runtime sync must continue'
  );
  assert.throws(
    () => assertClientPathMigration({ errors: ['injected client config failure'] }),
    /Client config path migration failed: injected client config failure/
  );
  assert.doesNotThrow(() => assertClientPathMigration({ errors: [] }));

  const Module = require('node:module') as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const originalLoad = Module._load;
  // Load the module under test before patching, so its own dependency graph is
  // not affected by the injected failure.
  const lifecycle = require(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_lifecycle.js'));
  try {
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === '@konoha/domain') throw new Error('injected skill sync failure');
      return originalLoad(request, parent, isMain);
    };
    assert.throws(
      () => lifecycle.syncTemplateSkillsOrThrow(),
      /injected skill sync failure/,
      'upgrade strict skill sync must propagate failures instead of converting them to zero changes'
    );
  } finally {
    Module._load = originalLoad;
  }
}

function testRunForcedRuntimeSyncAggregatesInstallError() {
  const verifyPath = path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js');
  const childScript = `
    const assert = require('node:assert/strict');
    const Module = require('node:module');
    const verifyPath = ${JSON.stringify(verifyPath)};
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (parent && parent.filename === verifyPath) {
        if (request === '../../src/deploy_utils') return { cleanKonohaRuntimeDir() {} };
        if (request === '../../src/deploy_installer') return { installFileTools() {} };
        if (request === './runtime') return { installCliRuntime() { throw new Error('injected runtime mirror failure'); } };
        if (request === '../../src/migrate') return { runMigration: async () => ({ ok: true, missingRequired: [] }) };
        if (request === './runtime_lifecycle') return { syncTemplateSkillsOrThrow() {} };
        if (request === '../../src/client_commands') return { deployKonohaCommands() {} };
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    (async () => {
      const { runForcedRuntimeSync } = require(verifyPath);
      const result = await runForcedRuntimeSync('/isolated/package', undefined, { migrateClientPaths: false });
      assert.equal(result.ok, false);
      assert.match(result.reason, /CLI runtime sync failed: injected runtime mirror failure/);
      process.stdout.write(JSON.stringify(result));
    })().catch((err) => { console.error(err); process.exitCode = 1; });
  `;
  const result = require('node:child_process').spawnSync(process.execPath, ['-e', childScript], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, KONOHA_SEMANTIC_SEARCH: '0' }
  });
  assert.equal(result.status, 0, `runForcedRuntimeSync aggregation failed:\n${result.stderr}\n${result.stdout}`);
  assert.match(result.stdout, /CLI runtime sync failed: injected runtime mirror failure/);
}

function testRuntimeLifecycleForcedRefresh() {
  const lifecycleSrc = readRepoFile('bin/lib/runtime_lifecycle.ts');
  const setupMatch = lifecycleSrc.match(/async function ensureAutoSetup\([\s\S]*?\n\}\s*\n/);
  assert.ok(setupMatch, 'ensureAutoSetup() must exist in bin/lib/runtime_lifecycle.ts');
  assert.ok(
    setupMatch[0].includes('versionChanged || _forceRefresh.force') &&
    setupMatch[0].includes('cleanKonohaRuntimeDir(') &&
    setupMatch[0].includes('installFileTools(true)') &&
    setupMatch[0].includes('syncTemplateSkills()') &&
    !setupMatch[0].includes("path.join(HOME, '.agents', 'skills')"),
    'ensureAutoSetup() must run forced runtime cleanup/sync without HOME/.agents/skills template fallback'
  );
}

function testDynamicVersionWithoutLegacyFallbacks() {
  const pkgVersion = JSON.parse(readRepoFile('package.json')).version;
  const formatMod = require(path.join(ROOT, 'dist', 'bin', 'lib', 'format.js'));
  assert.equal(formatMod.getCliVersion(), pkgVersion, 'getCliVersion() must return package.json version');

  const versionFiles = [
    'bin/commands/version.ts',
    'bin/lib/format.ts',
    'apps/mcp-server/src/file_tools_mcp.ts',
    'src/file_tools_mcp.ts',
    'src/mcp/protocol.ts',
    'src/web/controllers/csrf_health.ts'
  ];
  for (const rel of versionFiles) {
    const content = readRepoFile(rel);
    for (const staleVer of ['2.0.0', '2.2.22', '2.2.23', '0.0.0']) {
      assert.ok(
        !content.includes(`'${staleVer}'`) && !content.includes(`"${staleVer}"`),
        `${rel} must not hardcode legacy fallback version ${staleVer}`
      );
    }
  }
}

function testUpgradeSkipsPrematureTransitionDuringInterruptedRecovery() {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-upg-transition-skip-'));
  try {
    const konohaDir = path.join(tmpHome, '.konoha');
    fs.mkdirSync(path.join(konohaDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(konohaDir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(konohaDir, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.25' }));
    fs.writeFileSync(path.join(konohaDir, 'src', 'legacy.js'), '// legacy\n');
    fs.writeFileSync(path.join(konohaDir, 'bin', 'cli.js'), '// legacy cli\n');
    fs.writeFileSync(path.join(konohaDir, 'server.js'), '// legacy root server\n');
    fs.writeFileSync(path.join(konohaDir, '.upgrade_pending.json'), `\uFEFF${JSON.stringify({ target: '2.2.28' })}`, 'utf8');
    // Offline fast-fail registry URLs + failing stub package managers so real CLI `upgrade --yes` exits promptly at PM failure without hitting the network.
    fs.writeFileSync(path.join(konohaDir, 'config.json'), JSON.stringify({
      npm_registry_url: 'http://127.0.0.1:9',
      github_api_url: 'http://127.0.0.1:9'
    }));

    const stubBin = path.join(tmpHome, 'stub-bin');
    for (const cmd of ['npm', 'pnpm', 'yarn']) {
      writeFakeCli(stubBin, cmd, { exitCode: 1 });
    }

    const isolatedEnv = {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      KONOHA_HOME: konohaDir,
      KONOHA_SKILLS_DB_DIR: '',
      KONOHA_DB_PATH: path.join(konohaDir, 'konoha.db'),
      KONOHA_TEST_SANDBOX: '1',
      KONOHA_UPGRADE_SOURCE_ROOT: '',
      KONOHA_PACK_BRIDGE_SOURCE_ROOT: '',
      PATH: `${stubBin}${path.delimiter}${process.env.PATH || ''}`
    };

    const verifyScript = `
      const assert = require('node:assert/strict');
      const verify = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'))});
      (async () => {
        assert.strictEqual(verify.shouldRunLegacyUpgradeTransition('upgrade', false), false, 'upgrade must skip pre-command runtime transition');
        assert.strictEqual(verify.shouldRunLegacyUpgradeTransition('status', false), true, 'status must still detect legacy interrupted layout');
        const res = await verify.ensureLegacyUpgradeRuntimeTransition({ command: 'upgrade', args: ['--yes'] });
        assert.deepStrictEqual(res, { transitioned: false });
      })().catch((err) => { console.error(err); process.exit(1); });
    `;
    const unitRes = spawnSync(process.execPath, ['-e', verifyScript], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: isolatedEnv
    });
    assert.strictEqual(unitRes.status, 0, `isolated transition verify failed:\n${unitRes.stderr}\n${unitRes.stdout}`);

    const cliRes = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'bin', 'cli.js'), 'upgrade', '--yes'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: isolatedEnv
    });
    const combined = `${cliRes.stdout || ''}\n${cliRes.stderr || ''}`;
    assert.match(cliRes.stderr || '', /Upgrade to 2\.2\.28 was interrupted/, 'real CLI upgrade --yes must surface interrupted BOM marker');
    assert.strictEqual(/Forced runtime sync failed|Global shim repair failed/.test(combined), false, 'konoha upgrade --yes must not crash in pre-command transition before cmdUpgrade');
    assert.match(combined, /Upgrade aborted: no package manager could install/, 'konoha upgrade --yes must reach cmdUpgrade package install handling');
  } finally {
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

function testPurgePackageCachesPreservesCallerPathOrder() {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const { resolveCompatibleNodeEnv } = require('@konoha/kernel');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-purge-path-'));
  try {
    const konohaDir = path.join(tmpHome, '.konoha');
    const stubBin = path.join(tmpHome, 'stub-bin');
    const callLogPath = path.join(tmpHome, 'pm-calls.log');
    fs.mkdirSync(konohaDir, { recursive: true });
    for (const cmd of ['npm', 'pnpm', 'yarn']) {
      writeFakeCli(stubBin, cmd, { exitCode: 1, callLogPath, callLogLine: cmd });
    }

    const execBinDir = path.dirname(process.execPath);
    const preserved = resolveCompatibleNodeEnv(
      { PATH: `${stubBin}${path.delimiter}${execBinDir}${path.delimiter}${process.env.PATH || ''}` },
      { preserveCallerPathOrder: true }
    );
    assert.ok(preserved.env.PATH.startsWith(stubBin), 'preserveCallerPathOrder must keep leading caller bin ahead of nodeBinDir');

    if (process.platform !== 'win32') {
      const oldNodeDir = path.join(tmpHome, 'old-node-bin');
      writeFakeCli(oldNodeDir, 'node', { stdout: 'v18.0.0' });
      const inserted = resolveCompatibleNodeEnv(
        { PATH: `${stubBin}${path.delimiter}${oldNodeDir}${path.delimiter}/usr/bin` },
        { preserveCallerPathOrder: true }
      );
      const parts = inserted.env.PATH.split(path.delimiter);
      assert.strictEqual(parts[0], stubBin, 'stubBin must stay ahead of nodeBinDir when inserting before incompatible node');
      assert.ok(parts.indexOf(inserted.nodeBinDir) > 0 && parts.indexOf(inserted.nodeBinDir) < parts.indexOf(oldNodeDir), 'nodeBinDir must precede incompatible node on PATH');
    }

    const run = spawnSync(
      process.execPath,
      ['-e', `require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_mcp.js'))}).purgePackageCaches({ silent: true });`],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 15000,
        env: {
          ...process.env,
          HOME: tmpHome,
          USERPROFILE: tmpHome,
          KONOHA_HOME: konohaDir,
          KONOHA_SKILLS_DB_DIR: '',
          PATH: `${stubBin}${path.delimiter}${execBinDir}${path.delimiter}${process.env.PATH || ''}`
        }
      }
    );
    assert.strictEqual(run.status, 0, `purgePackageCaches failed:\n${run.stderr}\n${run.stdout}`);
    const calls = fs.readFileSync(callLogPath, 'utf8').trim().split(/\r?\n/);
    assert.deepStrictEqual(calls, ['pnpm', 'npm', 'yarn'], 'purgePackageCaches must invoke caller PATH shims instead of shadowing them with nodeBinDir');
  } finally {
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

function testResolvePmCommandHonorsPathPrecedence() {
  const os = require('node:os');
  const { collectPmCommandCandidates, resolvePmCommand } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_pm.js'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-pm-precedence-'));
  try {
    const winDir1 = path.join(tmpDir, 'win-dir1');
    const winDir2 = path.join(tmpDir, 'win-dir2');
    writeFakeCli(winDir1, 'npm', { platform: 'win32', exitCode: 1 });
    writeFakeCli(winDir2, 'npm', { platform: 'win32', stdout: '11.0.0' });
    fs.writeFileSync(path.join(winDir1, 'pnpm.exe'), '', 'utf8');
    writeFakeCli(winDir2, 'pnpm', { platform: 'win32', stdout: '10.0.0' });
    writeFakeCli(winDir2, 'yarn', { platform: 'win32', stdout: '1.22.22' });

    const winEnv = { Path: `${winDir1};${winDir2}` };
    assert.deepStrictEqual(
      collectPmCommandCandidates('npm', true, winEnv),
      [path.join(winDir1, 'npm.cmd')],
      'Windows PATH lookup must stop at the first matching npm.cmd instead of falling through to a later directory'
    );
    assert.deepStrictEqual(
      collectPmCommandCandidates('pnpm', true, winEnv),
      [path.join(winDir1, 'pnpm.exe')],
      'Windows PATH directory order must take precedence over extension order (dir1/pnpm.exe beats dir2/pnpm.cmd)'
    );
    assert.deepStrictEqual(
      collectPmCommandCandidates('yarn', true, winEnv),
      [path.join(winDir2, 'yarn.cmd')],
      'Windows PATH lookup must advance to dir2 when dir1 has no matching yarn binary'
    );
    assert.deepStrictEqual(
      collectPmCommandCandidates('npm', true, { PATH: '', Path: winDir2 }),
      ['npm.cmd', 'npm'],
      'Explicit empty PATH must override Path and fall back to bare candidates'
    );

    if (process.platform !== 'win32') {
      const posixDir1 = path.join(tmpDir, 'posix-dir1');
      const posixDir2 = path.join(tmpDir, 'posix-dir2');
      writeFakeCli(posixDir1, 'npm', { platform: 'linux', exitCode: 1 });
      writeFakeCli(posixDir2, 'npm', { platform: 'linux', stdout: '11.0.0' });
      const resolved = resolvePmCommand('npm', false, { PATH: `${posixDir1}${path.delimiter}${posixDir2}` }, tmpDir);
      assert.strictEqual(resolved, null, 'POSIX resolvePmCommand must not skip past failing stubBin/npm to a later directory');
    }
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

testInitForcedNoLegacyInstall();
testUpgradeForcedSyncAndPmFlags();
testUpgradeFailsClosedWhenRuntimeSyncFails();
testRunForcedRuntimeSyncAggregatesInstallError();
testRuntimeLifecycleForcedRefresh();
testDynamicVersionWithoutLegacyFallbacks();
testUpgradeSkipsPrematureTransitionDuringInterruptedRecovery();
testPurgePackageCachesPreservesCallerPathOrder();
testResolvePmCommandHonorsPathPrecedence();
console.log('[PASS] test_forced_no_legacy_upgrade (9 checks passed)');
