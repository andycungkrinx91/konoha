#!/usr/bin/env node
/**
 * Regression suite for GitHub Issue #98:
 * Yarn global package-root resolution, version-aware Classic v1 vs Berry v2+
 * handling, Yarn cache cleanup, ownership detection, and post-upgrade
 * verification alongside npm and pnpm.
 */
'use strict';

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const ROOT = path.resolve(__dirname, '..');
const upgradePmRoots = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_pm_roots.js')) as typeof import('../bin/lib/upgrade_pm_roots.js');
const upgradePm = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_pm.js')) as typeof import('../bin/lib/upgrade_pm.js');
const upgradeCmd = require(path.join(ROOT, 'dist', 'bin', 'commands', 'upgrade.js'));

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function createFakePkg(pkgDir: string, version: string): void {
  fs.mkdirSync(path.join(pkgDir, 'dist', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version }), 'utf8');
  fs.writeFileSync(
    path.join(pkgDir, 'dist', 'bin', 'cli.js'),
    `process.stdout.write("Current Version: v${version}\\n");\n`,
    'utf8'
  );
}

function testOwnershipClassificationAndDetection(tmpDir: string): void {
  assert.strictEqual(upgradePm.classifyPmFromPath('/home/u/.config/yarn/global/node_modules/konoha-mcp'), 'yarn');
  assert.strictEqual(upgradePm.classifyPmFromPath('/home/u/.local/share/yarn/global/node_modules/konoha-mcp'), 'yarn');
  assert.strictEqual(upgradePm.classifyPmFromPath('/home/u/.yarn/global/node_modules/konoha-mcp'), 'yarn');
  assert.strictEqual(upgradePm.classifyPmFromPath('/usr/local/share/.config/yarn/global/node_modules/konoha-mcp'), 'yarn');
  assert.strictEqual(upgradePm.classifyPmFromPath('C:\\Users\\u\\AppData\\Local\\Yarn\\Data\\global\\node_modules\\konoha-mcp'), 'yarn');
  assert.strictEqual(upgradePm.classifyPmFromPath('C:\\Users\\u\\AppData\\Local\\Yarn\\config\\global\\node_modules\\konoha-mcp'), 'yarn');
  assert.strictEqual(upgradePm.classifyPmFromPath('/home/yarnuser/lib/node_modules/konoha-mcp'), 'npm');
  assert.strictEqual(upgradePm.classifyPmFromPath('/usr/local/lib/node_modules/konoha-mcp'), 'npm');
  assert.strictEqual(upgradePm.classifyPmFromPath('/home/u/.local/share/pnpm/global/5/node_modules/konoha-mcp'), 'pnpm');

  assert.strictEqual(
    upgradePm.detectOwningPackageManager({ scriptPath: '/home/u/.config/yarn/global/node_modules/konoha-mcp/dist/bin/cli.js' }),
    'yarn'
  );
  assert.strictEqual(
    upgradePm.detectOwningPackageManager({
      scriptPath: '/home/u/.konoha/dist/bin/cli.js',
      globalPkgRoot: '/home/u/.yarn/global/node_modules/konoha-mcp'
    }),
    'yarn'
  );

  const konohaHome = path.join(tmpDir, 'konoha-home-yarn');
  fs.mkdirSync(konohaHome, { recursive: true });
  fs.writeFileSync(path.join(konohaHome, '.package_root'), '/home/u/.config/yarn/global/node_modules/konoha-mcp\n', 'utf8');
  assert.strictEqual(
    upgradePm.detectOwningPackageManager({ scriptPath: '/home/u/.konoha/dist/bin/cli.js', konohaHome }),
    'yarn'
  );
  fs.writeFileSync(path.join(konohaHome, '.package_root'), '/usr/local/lib/node_modules/konoha-mcp\n', 'utf8');
  assert.strictEqual(
    upgradePm.detectOwningPackageManager({ scriptPath: '/home/u/.konoha/dist/bin/cli.js', konohaHome }),
    'npm'
  );
  fs.writeFileSync(path.join(konohaHome, '.package_root'), '/home/u/.local/share/pnpm/global/5/node_modules/konoha-mcp\n', 'utf8');
  assert.strictEqual(
    upgradePm.detectOwningPackageManager({ scriptPath: '/home/u/.konoha/dist/bin/cli.js', konohaHome }),
    'pnpm'
  );
}

function testCrossPlatformYarnHints(): void {
  const posixHints = upgradePm.collectPlatformGlobalRootHints(
    false,
    '/home/tester',
    {
      XDG_DATA_HOME: '/xdg/data',
      XDG_CONFIG_HOME: '/xdg/config',
      YARN_GLOBAL_FOLDER: '/custom/yarn-global',
      PNPM_HOME: '/custom/pnpm',
      npm_config_prefix: '/custom/npm'
    },
    '/usr/local/bin/node'
  );
  assert.ok(posixHints.includes('/xdg/data/yarn/global/node_modules'));
  assert.ok(posixHints.includes('/xdg/config/yarn/global/node_modules'));
  assert.ok(posixHints.includes('/custom/yarn-global/node_modules'));
  assert.ok(posixHints.includes('/home/tester/.config/yarn/global/node_modules'));
  assert.ok(posixHints.includes('/home/tester/.local/share/yarn/global/node_modules'));
  assert.ok(posixHints.includes('/home/tester/.yarn/global/node_modules'));
  assert.ok(posixHints.includes('/usr/local/share/.config/yarn/global/node_modules'));
  assert.ok(posixHints.includes('/custom/pnpm/global'));
  assert.ok(posixHints.includes('/custom/npm/lib/node_modules'));
  for (const hint of posixHints) {
    assert.ok(!hint.includes('\\'), `POSIX hint must not contain backslashes: ${hint}`);
  }

  const unsafeHints = upgradePm.collectPlatformGlobalRootHints(
    false,
    '/home/tester',
    { YARN_GLOBAL_FOLDER: 'relative/yarn', XDG_DATA_HOME: '/bad/%TEMP%/data', XDG_CONFIG_HOME: 'rel/cfg' },
    '/usr/local/bin/node'
  );
  assert.strictEqual(unsafeHints.some((h) => h.includes('relative/yarn') || h.includes('%TEMP%') || h.includes('rel/cfg')), false);

  const winHints = upgradePm.collectPlatformGlobalRootHints(
    true,
    'C:\\Users\\Tester',
    {
      LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local',
      APPDATA: 'C:\\Users\\Tester\\AppData\\Roaming',
      YARN_GLOBAL_FOLDER: 'D:\\YarnGlobal\\',
      PNPM_HOME: 'D:\\pnpm-home',
      npm_config_prefix: 'D:\\npm-prefix'
    },
    'C:\\Program Files\\nodejs\\node.exe'
  );
  assert.ok(winHints.includes('C:\\Users\\Tester\\AppData\\Local\\Yarn\\Data\\global\\node_modules'));
  assert.ok(winHints.includes('C:\\Users\\Tester\\AppData\\Local\\Yarn\\config\\global\\node_modules'));
  assert.ok(winHints.includes('D:\\YarnGlobal\\node_modules'));
  assert.ok(winHints.includes('D:\\pnpm-home\\global'));
  assert.ok(winHints.includes('D:\\npm-prefix\\node_modules'));
  for (const hint of winHints) {
    assert.ok(!hint.includes('/'), `Windows hint must not contain forward slashes: ${hint}`);
  }
}

function testYarnGlobalDirParsingAndCacheClean(tmpDir: string): void {
  assert.strictEqual(
    upgradePmRoots.parseYarnGlobalDirOutput('yarn global v1.22.22\n/home/u/.config/yarn/global\nDone in 0.03s.\n', false),
    '/home/u/.config/yarn/global/node_modules'
  );
  assert.strictEqual(
    upgradePmRoots.parseYarnGlobalDirOutput('/home/u/.config/yarn/global/node_modules/\n', false),
    '/home/u/.config/yarn/global/node_modules'
  );
  assert.strictEqual(
    upgradePmRoots.parseYarnGlobalDirOutput('C:\\Users\\Alice Smith\\AppData\\Local\\Yarn\\Data\\global\r\n', true),
    'C:\\Users\\Alice Smith\\AppData\\Local\\Yarn\\Data\\global\\node_modules'
  );
  assert.strictEqual(upgradePmRoots.parseYarnGlobalDirOutput('relative/yarn/global\n', false), null);
  assert.strictEqual(upgradePmRoots.parseYarnGlobalDirOutput('/bad/%VAR%/global\n', false), null);

  assert.deepStrictEqual(upgradePmRoots.resolveYarnCacheCleanArgs('1.22.22\n'), ['cache', 'clean']);
  assert.deepStrictEqual(upgradePmRoots.resolveYarnCacheCleanArgs('v2.4.3\n'), ['cache', 'clean', '--all']);
  assert.deepStrictEqual(upgradePmRoots.resolveYarnCacheCleanArgs('4.5.1\n'), ['cache', 'clean', '--all']);
  assert.strictEqual(upgradePmRoots.resolveYarnCacheCleanArgs('not-a-version\n'), null);

  const v1Dir = path.join(tmpDir, 'yarn-v1-bin');
  const v1Log = path.join(tmpDir, 'yarn-v1.log');
  const yarnV1 = writeFakeCli(v1Dir, 'yarn', {
    nodeScript: `
      const fs = require('fs');
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(v1Log)}, JSON.stringify(args) + '\\n', 'utf8');
      if (args[0] === '--version') { process.stdout.write('1.22.22\\n'); process.exit(0); }
      if (args[0] === 'cache' && args[1] === 'clean' && args.length === 2) process.exit(0);
      process.exit(2);
    `
  });
  const opts = process.platform === 'win32'
    ? { encoding: 'utf8' as const, timeout: 15000, windowsHide: true, shell: true }
    : { encoding: 'utf8' as const, timeout: 15000, windowsHide: true };
  assert.strictEqual(upgradePmRoots.cleanYarnCache(yarnV1, opts), true);
  assert.deepStrictEqual(
    fs.readFileSync(v1Log, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l) as string[]),
    [['--version'], ['cache', 'clean']]
  );

  const v4Dir = path.join(tmpDir, 'yarn-v4-bin');
  const v4Log = path.join(tmpDir, 'yarn-v4.log');
  const yarnV4 = writeFakeCli(v4Dir, 'yarn', {
    nodeScript: `
      const fs = require('fs');
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(v4Log)}, JSON.stringify(args) + '\\n', 'utf8');
      if (args[0] === '--version') { process.stdout.write('4.5.1\\n'); process.exit(0); }
      if (args[0] === 'cache' && args[1] === 'clean' && args[2] === '--all') process.exit(0);
      process.exit(2);
    `
  });
  assert.strictEqual(upgradePmRoots.cleanYarnCache(yarnV4, opts), true);
  assert.deepStrictEqual(
    fs.readFileSync(v4Log, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l) as string[]),
    [['--version'], ['cache', 'clean', '--all']]
  );
}

function testVersionAwareYarnProbeAndLocate(tmpDir: string): void {
  const isWin = process.platform === 'win32';
  const isolatedHome = path.join(tmpDir, 'isolated-home');
  fs.mkdirSync(isolatedHome, { recursive: true });
  const emptyBin = path.join(tmpDir, 'empty-bin');
  fs.mkdirSync(emptyBin, { recursive: true });

  const yarnV1GlobalDir = path.join(tmpDir, 'custom-yarn-store', 'yarn', 'global');
  const yarnV1Pkg = path.join(yarnV1GlobalDir, 'node_modules', 'konoha-mcp');
  createFakePkg(yarnV1Pkg, '9.9.9');

  const npmGlobalModules = path.join(tmpDir, 'custom-npm-prefix', 'lib', 'node_modules');
  const npmPkg = path.join(npmGlobalModules, 'konoha-mcp');
  createFakePkg(npmPkg, '9.9.5');

  const v1StubDir = path.join(tmpDir, 'stub-v1');
  writeFakeCli(v1StubDir, 'yarn', {
    nodeScript: `
      const args = process.argv.slice(2);
      if (args[0] === '--version') { process.stdout.write('1.22.22\\n'); process.exit(0); }
      if (args[0] === 'global' && args[1] === 'dir') { process.stdout.write(${JSON.stringify(yarnV1GlobalDir)} + '\\n'); process.exit(0); }
      process.exit(1);
    `
  });
  writeFakeCli(v1StubDir, 'npm', {
    nodeScript: `
      const args = process.argv.slice(2);
      if (args[0] === '--version') { process.stdout.write('11.0.0\\n'); process.exit(0); }
      if (args[0] === 'root' && args[1] === '-g') { process.stdout.write(${JSON.stringify(npmGlobalModules)} + '\\n'); process.exit(0); }
      process.exit(1);
    `
  });
  writeFakeCli(v1StubDir, 'pnpm', { exitCode: 1 });

  const normEnv = upgradePm.normalizeWinSpawnEnv({ PATH: 'C:\\binA', Path: 'C:\\binB', path: 'C:\\binC', KEEP: '1' });
  assert.deepStrictEqual(
    Object.keys(normEnv).sort(),
    ['KEEP', 'Path'],
    'normalizeWinSpawnEnv must collapse case-variant PATH keys to a single Path entry on Windows'
  );
  assert.strictEqual(normEnv.Path, 'C:\\binA');
  assert.strictEqual(
    upgradePm.normalizeWinSpawnEnv({ PATH: '', Path: 'C:\\real' }).Path,
    '',
    'normalizeWinSpawnEnv must preserve explicit empty PATH override instead of falling back to Path'
  );

  const winCmdDir = path.join(tmpDir, 'win-cmd-lookup');
  const winEmptyDir = path.join(tmpDir, 'win-cmd-empty');
  fs.mkdirSync(winEmptyDir, { recursive: true });
  const winYarnCmd = writeFakeCli(winCmdDir, 'yarn', { platform: 'win32', stdout: '1.22.22' });
  const winCandidates = upgradePm.collectPmCommandCandidates('yarn', true, { Path: `${winCmdDir};${winCmdDir}` });
  assert.ok(fs.existsSync(winYarnCmd));
  assert.deepStrictEqual(
    winCandidates,
    [path.join(winCmdDir, 'yarn.cmd')],
    'collectPmCommandCandidates must return only the first PATH match on Windows'
  );
  assert.deepStrictEqual(
    upgradePm.collectPmCommandCandidates('yarn', true, { Path: winEmptyDir }),
    ['yarn.cmd', 'yarn'],
    'collectPmCommandCandidates must fall back to bare yarn.cmd/yarn when no match exists on PATH'
  );

  withEnv(
    {
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      PNPM_HOME: path.join(isolatedHome, 'no-pnpm'),
      npm_config_prefix: path.join(isolatedHome, 'no-npm'),
      YARN_GLOBAL_FOLDER: undefined,
      npm_config_global_folder: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CONFIG_HOME: undefined,
      PATH: v1StubDir
    },
    () => {
      const spawnEnv = upgradePm.buildPmSpawnEnv();
      const yarnRoots = upgradePm.probePmGlobalRoot('yarn', isWin, spawnEnv, tmpDir);
      assert.deepStrictEqual(
        yarnRoots,
        [path.join(yarnV1GlobalDir, 'node_modules')],
        `yarn probe returned empty (resolved=${String(upgradePm.resolvePmCommand('yarn', isWin, spawnEnv, tmpDir))}, PATH=${String(spawnEnv.PATH || spawnEnv.Path || '')})`
      );

      const located = upgradeCmd.locateGlobalPackageRoot(isWin, '9.9.9', 'yarn');
      assert.strictEqual(located, yarnV1Pkg);
      assert.deepStrictEqual(upgradeCmd.readInstalledVersion(located), { version: '9.9.9', source: 'installed' });

      const locatedNpm = upgradeCmd.locateGlobalPackageRoot(isWin, '9.9.9', 'npm');
      assert.strictEqual(locatedNpm, npmPkg, 'preferredPm=npm must scope to npm root so silent no-op fails verification');

      const candidates = upgradeCmd.buildPackageManagerCandidates('konoha-mcp@9.9.9', isWin, yarnV1Pkg) as Array<{ name: string }>;
      assert.strictEqual(candidates[0].name, 'yarn', 'Yarn-owned install must try yarn first');
      assert.deepStrictEqual(candidates.map((c) => c.name), ['yarn', 'npm']);
    }
  );

  // Yarn Berry (v4) must skip `yarn global dir` completely and still resolve npm root.
  const v4StubDir = path.join(tmpDir, 'stub-v4');
  const berryLog = path.join(tmpDir, 'berry-calls.log');
  writeFakeCli(v4StubDir, 'yarn', {
    nodeScript: `
      const fs = require('fs');
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(berryLog)}, JSON.stringify(args) + '\\n', 'utf8');
      if (args[0] === '--version') { process.stdout.write('4.5.1\\n'); process.exit(0); }
      process.stderr.write("Usage Error: The 'yarn global' command has been removed\\n");
      process.exit(1);
    `
  });
  writeFakeCli(v4StubDir, 'npm', {
    nodeScript: `
      const args = process.argv.slice(2);
      if (args[0] === '--version') { process.stdout.write('11.0.0\\n'); process.exit(0); }
      if (args[0] === 'root' && args[1] === '-g') { process.stdout.write(${JSON.stringify(npmGlobalModules)} + '\\n'); process.exit(0); }
      process.exit(1);
    `
  });
  writeFakeCli(v4StubDir, 'pnpm', { exitCode: 1 });

  withEnv(
    {
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      PNPM_HOME: path.join(isolatedHome, 'no-pnpm'),
      npm_config_prefix: path.join(isolatedHome, 'no-npm'),
      YARN_GLOBAL_FOLDER: undefined,
      npm_config_global_folder: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CONFIG_HOME: undefined,
      PATH: v4StubDir
    },
    () => {
      const berryRoots = upgradePm.probePmGlobalRoot('yarn', isWin, upgradePm.buildPmSpawnEnv(), tmpDir);
      assert.deepStrictEqual(berryRoots, []);
      const berryCalls = fs.readFileSync(berryLog, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l) as string[]);
      assert.strictEqual(berryCalls.some((c) => c[0] === 'global'), false, 'Yarn Berry must never invoke yarn global dir');
      assert.strictEqual(upgradeCmd.locateGlobalPackageRoot(isWin, '9.9.5'), npmPkg);
    }
  );
}

async function testCandidateSelectionInstallAndPostUpgrade(tmpDir: string): Promise<void> {
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const yarnOld = { dir: '/home/u/.config/yarn/global/node_modules/konoha-mcp', version: '2.2.40' };
  const yarnNew = { dir: '/home/u/.config/yarn/global/node_modules/konoha-mcp', version: '2.2.44' };
  const npmNew = { dir: '/usr/local/lib/node_modules/konoha-mcp', version: '2.2.44' };
  const customPnpm = { dir: '/opt/custom-tools/global/5/node_modules/konoha-mcp', version: '2.2.44' };

  assert.strictEqual(upgradePm.pickGlobalPackageCandidate([npmNew, yarnNew], '2.2.44', 'yarn', cmp), yarnNew.dir);
  assert.strictEqual(upgradePm.pickGlobalPackageCandidate([yarnNew, npmNew], '2.2.44', 'npm', cmp), npmNew.dir);
  assert.strictEqual(upgradePm.pickGlobalPackageCandidate([npmNew, yarnOld], '2.2.44', 'yarn', cmp), yarnOld.dir);
  assert.strictEqual(upgradePm.pickGlobalPackageCandidate([customPnpm], '2.2.44', 'pnpm', cmp), customPnpm.dir);

  const bar = { update() {}, stopPulse() {}, logStep() {}, startPulse() {}, finish() {}, fail() {} };
  for (const pm of ['yarn', 'npm', 'pnpm'] as const) {
    const res = upgradeCmd.executePackageInstall(
      [{ name: pm, cmd: process.execPath, args: ['-e', 'process.exit(0)'] }],
      'konoha-mcp@2.2.44.tgz',
      'v2.2.44',
      false,
      bar
    ) as { ok: boolean; pm?: string | null };
    assert.deepStrictEqual(res, { ok: true, pm });
  }

  const seenLocateCalls: Array<[boolean, string, string | null | undefined]> = [];
  const yarnPkgDir = path.join(tmpDir, 'post-upgrade-yarn', 'yarn', 'global', 'node_modules', 'konoha-mcp');
  createFakePkg(yarnPkgDir, '2.2.44');
  await upgradeCmd.runPostUpgradeInit(
    bar,
    'v2.2.44',
    { injectConfigs: false, migrateClientPaths: false, rtk: false, aislop: false, installedPm: 'yarn' },
    false,
    {
      locateGlobalPackageRoot: (win: boolean, ver: string, preferredPm?: 'npm' | 'pnpm' | 'yarn' | null) => {
        seenLocateCalls.push([win, ver, preferredPm]);
        return yarnPkgDir;
      },
      prepareUpgradeSourceRoot: () => {},
      repairGlobalShims: () => {},
      runForcedRuntimeSync: async () => ({ ok: true }),
      assertForcedRuntimeSync: () => {},
      deployOptionalRtkAndRepairShims: () => {},
      assertPathVersionMatches: () => ({ path: '/home/u/.yarn/bin/konoha', version: '2.2.44' })
    }
  );
  assert.deepStrictEqual(seenLocateCalls, [[false, '2.2.44', 'yarn']]);

  const twoArgCalls: unknown[][] = [];
  await upgradeCmd.runPostUpgradeInit(
    bar,
    'v2.2.44',
    { injectConfigs: false, migrateClientPaths: false, rtk: false, aislop: false },
    false,
    {
      locateGlobalPackageRoot: (...args: unknown[]) => {
        twoArgCalls.push(args);
        return yarnPkgDir;
      },
      prepareUpgradeSourceRoot: () => {},
      repairGlobalShims: () => {},
      runForcedRuntimeSync: async () => ({ ok: true }),
      assertForcedRuntimeSync: () => {},
      deployOptionalRtkAndRepairShims: () => {},
      assertPathVersionMatches: () => ({ path: '/home/u/.yarn/bin/konoha', version: '2.2.44' })
    }
  );
  assert.deepStrictEqual(twoArgCalls, [[false, '2.2.44']]);
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-yarn-upgrade-'));
  try {
    testOwnershipClassificationAndDetection(tmpDir);
    testCrossPlatformYarnHints();
    testYarnGlobalDirParsingAndCacheClean(tmpDir);
    testVersionAwareYarnProbeAndLocate(tmpDir);
    await testCandidateSelectionInstallAndPostUpgrade(tmpDir);
    console.log('[PASS] test_upgrade_yarn_global_root (5 groups passed)');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
