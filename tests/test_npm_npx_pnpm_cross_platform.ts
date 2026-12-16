#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    prev[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  }
}

console.log('Running test_npm_npx_pnpm_cross_platform.ts...');

const nodeModulesMod = require(path.join(ROOT, 'dist', 'src', 'deploy_node_modules.js'));
const upgradePmMod = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_pm.js'));
const upgradeMod = require(path.join(ROOT, 'dist', 'bin', 'commands', 'upgrade.js'));
const shimsMod = require(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_shims.js'));

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pm_xplat_'));

try {
  // Ephemeral npx/dlx path detection across Windows and POSIX
  assert.throws(() => nodeModulesMod.resolvePackageDir(tmpBase, '../escape'), /Invalid package name/);
  assert.throws(() => nodeModulesMod.resolvePackageDir(tmpBase, 'foo\\bar'), /Invalid package name/);
  assert.strictEqual(
    nodeModulesMod.isEphemeralPackageCachePath('/home/u/.npm/_npx/abc123/node_modules/konoha-mcp'),
    true
  );
  assert.strictEqual(
    nodeModulesMod.isEphemeralPackageCachePath('C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\abc\\node_modules\\konoha-mcp'),
    true
  );
  assert.strictEqual(
    nodeModulesMod.isEphemeralPackageCachePath('/home/u/.cache/pnpm/dlx/xyz/node_modules/konoha-mcp'),
    true
  );
  assert.strictEqual(
    nodeModulesMod.isEphemeralPackageCachePath('/usr/local/lib/node_modules/konoha-mcp'),
    false
  );
  console.log('  ok   ephemeral _npx/dlx cache path detection verified');

  // Hoisted npx install copies direct + transitive deps instead of symlinking ephemeral _npx
  const npxRoot = path.join(tmpBase, 'npm-cache', '_npx', 'hash01', 'node_modules');
  const npxPkg = path.join(npxRoot, 'konoha-mcp');
  const destRuntime = path.join(tmpBase, 'home-npx', '.konoha');
  const destNm = path.join(destRuntime, 'node_modules');

  writeJson(path.join(npxPkg, 'package.json'), {
    name: 'konoha-mcp',
    version: '2.2.32',
    dependencies: {
      'dep-a': '^1.0.0',
      '@langchain/core': '^0.3.0',
      '@langchain/langgraph': '^0.2.0'
    }
  });
  writeJson(path.join(npxRoot, 'dep-a', 'package.json'), {
    name: 'dep-a',
    version: '1.0.0',
    dependencies: { 'dep-b': '^1.0.0' },
    optionalDependencies: { 'dep-opt': '^1.0.0' }
  });
  fs.writeFileSync(path.join(npxRoot, 'dep-a', 'index.js'), 'module.exports = require("dep-b");\n', 'utf8');
  writeJson(path.join(npxRoot, 'dep-b', 'package.json'), { name: 'dep-b', version: '1.0.0' });
  fs.writeFileSync(path.join(npxRoot, 'dep-b', 'index.js'), 'module.exports = "ok-b";\n', 'utf8');
  writeJson(path.join(npxRoot, 'dep-opt', 'package.json'), { name: 'dep-opt', version: '1.0.0' });
  writeJson(path.join(npxRoot, '@langchain', 'core', 'package.json'), {
    name: '@langchain/core',
    version: '0.3.0',
    dependencies: { langsmith: '^0.1.0' }
  });
  writeJson(path.join(npxRoot, 'langsmith', 'package.json'), { name: 'langsmith', version: '0.1.0' });
  fs.mkdirSync(path.join(npxRoot, 'langsmith', 'run_trees'), { recursive: true });
  fs.writeFileSync(path.join(npxRoot, 'langsmith', 'run_trees', 'index.js'), 'module.exports = {};\n', 'utf8');
  writeJson(path.join(npxRoot, '@langchain', 'langgraph', 'package.json'), {
    name: '@langchain/langgraph',
    version: '0.2.0',
    dependencies: { '@langchain/langgraph-checkpoint': '^0.1.0' }
  });
  writeJson(path.join(npxRoot, '@langchain', 'langgraph-checkpoint', 'package.json'), {
    name: '@langchain/langgraph-checkpoint',
    version: '0.1.0',
    main: 'index.js'
  });
  fs.writeFileSync(path.join(npxRoot, '@langchain', 'langgraph-checkpoint', 'index.js'), 'module.exports = {};\n', 'utf8');

  const candidates = nodeModulesMod.collectSourceNodeModulesCandidates(npxPkg);
  assert.ok(candidates.includes(npxRoot), `Must discover hoisted _npx node_modules: ${JSON.stringify(candidates)}`);

  fs.mkdirSync(destRuntime, { recursive: true });
  const destPkgJson = path.join(destRuntime, 'package.json');
  fs.copyFileSync(path.join(npxPkg, 'package.json'), destPkgJson);
  nodeModulesMod.tryReuseRootNodeModules(npxPkg, destNm, destPkgJson);

  assert.strictEqual(
    fs.lstatSync(destNm).isSymbolicLink(),
    false,
    'Ephemeral _npx reuse must copy instead of symlinking into temporary cache'
  );
  // Evict _npx cache to prove runtime node_modules is completely self-contained.
  rmSyncWithRetry(path.join(tmpBase, 'npm-cache'), { recursive: true, force: true });
  for (const modName of ['dep-a', 'dep-b', 'dep-opt', '@langchain/core', 'langsmith', '@langchain/langgraph', '@langchain/langgraph-checkpoint']) {
    assert.ok(fs.existsSync(path.join(destNm, ...modName.split('/'), 'package.json')), `Copied runtime missing ${modName}`);
  }
  assert.deepStrictEqual(
    nodeModulesMod.listBrokenOrStaleDependencies(destRuntime, destPkgJson, ['dep-a', '@langchain/core', '@langchain/langgraph']),
    [],
    'Hoisted transitive deps must satisfy listBrokenOrStaleDependencies after cache eviction'
  );
  assert.strictEqual(require(path.join(destNm, 'dep-a', 'index.js')), 'ok-b');
  console.log('  ok   hoisted _npx/npm transitive reuse survives ephemeral cache eviction');

  // pnpm 12 PNPM_HOME/bin handling + non-interactive CI=true in buildPmSpawnEnv
  const pnpmBinArg = path.join(tmpBase, 'pnpm-root', 'bin');
  const binDirEnv = upgradePmMod.buildPmSpawnEnv({ PATH: '/usr/bin' }, pnpmBinArg);
  assert.strictEqual(binDirEnv.CI, 'true', 'buildPmSpawnEnv must enable CI=true to prevent interactive pnpm build prompts');
  assert.strictEqual(binDirEnv.ONNXRUNTIME_NODE_INSTALL, 'skip', 'buildPmSpawnEnv must always set ONNXRUNTIME_NODE_INSTALL=skip');
  assert.strictEqual(binDirEnv.npm_config_onnxruntime_node_install, 'skip', 'buildPmSpawnEnv must always set npm_config_onnxruntime_node_install=skip');
  assert.strictEqual(binDirEnv.ONNXRUNTIME_NODE_INSTALL_CUDA, 'skip', 'buildPmSpawnEnv must always set ONNXRUNTIME_NODE_INSTALL_CUDA=skip');
  assert.strictEqual(binDirEnv.npm_config_onnxruntime_node_install_cuda, 'skip', 'buildPmSpawnEnv must always set npm_config_onnxruntime_node_install_cuda=skip');
  assert.ok(
    String(binDirEnv.PATH || '').startsWith(pnpmBinArg),
    `Expected PATH to lead with ${pnpmBinArg}, got ${binDirEnv.PATH}`
  );
  assert.strictEqual(
    binDirEnv.PNPM_HOME,
    path.dirname(pnpmBinArg),
    'Passing a /bin dir to buildPmSpawnEnv must keep PNPM_HOME at its parent (never .../bin/bin)'
  );

  const pnpmHomeArg = path.join(tmpBase, 'pnpm-root2');
  const homeDirEnv = upgradePmMod.buildPmSpawnEnv({ PATH: '/usr/bin' }, pnpmHomeArg);
  assert.ok(String(homeDirEnv.PATH || '').startsWith(pnpmHomeArg));
  assert.ok(
    String(homeDirEnv.PATH || '').split(path.delimiter).includes(path.join(pnpmHomeArg, 'bin')),
    'Passing a PNPM_HOME root must also expose <PNPM_HOME>/bin on PATH for pnpm v10/v12'
  );
  assert.strictEqual(homeDirEnv.PNPM_HOME, pnpmHomeArg);
  console.log('  ok   pnpm 12 PNPM_HOME vs PNPM_HOME/bin and CI=true verified');

  // Cross-platform global package root hints & shim dirs (Linux, macOS, Windows + custom prefixes)
  const isHostWin = process.platform === 'win32';
  const customPrefix = path.join(tmpBase, 'custom-npm-prefix');
  const customPnpmHome = path.join(tmpBase, 'custom-pnpm-home');
  const customNpmPkg = isHostWin
    ? path.join(customPrefix, 'node_modules', 'konoha-mcp')
    : path.join(customPrefix, 'lib', 'node_modules', 'konoha-mcp');
  writeJson(path.join(customNpmPkg, 'package.json'), { name: 'konoha-mcp', version: '2.2.99' });
  fs.mkdirSync(path.join(customNpmPkg, 'dist', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(customNpmPkg, 'dist', 'bin', 'cli.js'), '// cli\n', 'utf8');

  const posixPrefix = '/tmp/tester-npm-prefix';
  const posixPnpmHome = '/tmp/tester-pnpm-home';
  const posixHints = upgradePmMod.collectPlatformGlobalRootHints(
    false,
    '/home/tester',
    { PNPM_HOME: posixPnpmHome, npm_config_prefix: posixPrefix },
    '/usr/local/bin/node'
  );
  assert.ok(posixHints.includes(path.posix.join(posixPnpmHome, 'global')));
  assert.ok(posixHints.includes(path.posix.join(posixPrefix, 'lib', 'node_modules')));
  assert.ok(posixHints.includes('/home/tester/.local/share/pnpm/global'));
  assert.ok(posixHints.includes('/home/tester/Library/pnpm/global'));
  assert.ok(posixHints.includes('/usr/local/lib/node_modules'));
  for (const hint of posixHints) {
    assert.ok(!hint.includes('\\'), `posixHint must use pure '/' separators: ${hint}`);
  }

  const winHints = upgradePmMod.collectPlatformGlobalRootHints(
    true,
    'C:\\Users\\Tester',
    {
      PNPM_HOME: 'D:\\pnpm-home',
      npm_config_prefix: 'D:\\npm-prefix',
      APPDATA: 'C:\\Users\\Tester\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local'
    },
    'C:\\Program Files\\nodejs\\node.exe'
  );
  assert.ok(winHints.includes(path.win32.join('D:\\pnpm-home', 'global')));
  assert.ok(winHints.includes(path.win32.join('D:\\npm-prefix', 'node_modules')));
  assert.ok(winHints.includes(path.win32.join('C:\\Users\\Tester\\AppData\\Roaming', 'npm', 'node_modules')));
  assert.ok(winHints.includes(path.win32.join('C:\\Users\\Tester\\AppData\\Local', 'pnpm', 'global')));
  assert.ok(winHints.includes('C:\\Program Files\\nodejs\\node_modules'));
  for (const hint of winHints) {
    assert.ok(!hint.includes('/'), `winHint must use pure '\\' separators: ${hint}`);
  }

  withEnv({ PNPM_HOME: posixPnpmHome, npm_config_prefix: posixPrefix }, () => {
    const posixShims = shimsMod.getCandidateShimDirs(false, '/home/tester');
    assert.ok(posixShims.has(posixPnpmHome));
    assert.ok(posixShims.has(path.posix.join(posixPnpmHome, 'bin')));
    assert.ok(posixShims.has(path.posix.join(posixPrefix, 'bin')));
    assert.ok(posixShims.has('/home/tester/.local/share/pnpm/bin'));
    assert.ok(posixShims.has('/home/tester/Library/pnpm/bin'));
  });

  withEnv({
    PNPM_HOME: 'D:\\pnpm-home',
    npm_config_prefix: 'D:\\npm-prefix',
    APPDATA: 'C:\\Users\\Tester\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local'
  }, () => {
    const winShims = shimsMod.getCandidateShimDirs(true, 'C:\\Users\\Tester');
    assert.ok(winShims.has('D:\\pnpm-home'));
    assert.ok(winShims.has('D:\\npm-prefix'));
    assert.ok(winShims.has('C:\\Users\\Tester\\AppData\\Roaming\\npm'));
    assert.ok(winShims.has('C:\\Users\\Tester\\AppData\\Local\\pnpm'));
  });

  withEnv({ PNPM_HOME: customPnpmHome, npm_config_prefix: customPrefix }, () => {
    const foundRoot = upgradeMod.locateGlobalPackageRoot(isHostWin, '2.2.99');
    assert.strictEqual(foundRoot, customNpmPkg, 'locateGlobalPackageRoot must find custom npm_config_prefix install');
  });
  console.log('  ok   cross-platform global roots and shim dirs verified');

  // Web UI lookup and shell/PowerShell installers stay aligned
  const deployUtilsSrc = fs.readFileSync(path.join(ROOT, 'src', 'deploy_utils.ts'), 'utf8');
  assert.ok(deployUtilsSrc.includes('"konoha-mcp", "apps", "web"'), 'deploy_utils must probe konoha-mcp global root for Web UI');
  assert.ok(deployUtilsSrc.includes('process.env.USERPROFILE'), 'deploy_utils must fallback to USERPROFILE on Windows');
  const installSh = fs.readFileSync(path.join(ROOT, 'scripts', 'install.sh'), 'utf8');
  const installPs1 = fs.readFileSync(path.join(ROOT, 'scripts', 'install.ps1'), 'utf8');
  assert.ok(installSh.includes('env "CI=true"'), 'install.sh must run pnpm non-interactively with CI=true');
  assert.ok(installSh.includes('ONNXRUNTIME_NODE_INSTALL=skip'), 'install.sh must always set ONNXRUNTIME_NODE_INSTALL=skip');
  assert.ok(installSh.includes('npm_config_onnxruntime_node_install=skip'), 'install.sh must always set npm_config_onnxruntime_node_install=skip');
  assert.ok(installSh.includes('--allow-build=onnxruntime-node,protobufjs'), 'install.sh must auto-approve mandatory pnpm >= 10 native builds');
  assert.ok(installPs1.includes("$env:CI = 'true'") || installPs1.includes("else { 'true' }"), 'install.ps1 must set CI=true for pnpm');
  assert.ok(installPs1.includes("$env:ONNXRUNTIME_NODE_INSTALL = 'skip'"), 'install.ps1 must always set ONNXRUNTIME_NODE_INSTALL=skip');
  assert.ok(installPs1.includes("$env:npm_config_onnxruntime_node_install = 'skip'"), 'install.ps1 must always set npm_config_onnxruntime_node_install=skip');
  assert.ok(installPs1.includes('--allow-build=onnxruntime-node,protobufjs'), 'install.ps1 must auto-approve mandatory pnpm >= 10 native builds');
  assert.ok(upgradePmMod.PNPM_MANDATORY_ALLOW_BUILDS.includes('onnxruntime-node') && upgradePmMod.PNPM_MANDATORY_ALLOW_BUILDS.includes('protobufjs'));
  const allowBuildArgs = upgradePmMod.appendPnpmAllowBuildFlag(
    upgradePmMod.buildResilientPmInstallArgs('pnpm', 'konoha-mcp@latest'),
    'pnpm',
    process.platform === 'win32',
    process.env,
    ROOT
  );
  if (!allowBuildArgs.includes('--allow-build=onnxruntime-node,protobufjs')) {
    const diagCwd = upgradePmMod.resolveNeutralPmCwd() || ROOT;
    const probe = upgradePmMod.spawnPmSync('pnpm', ['--version'], process.platform === 'win32', {
      cwd: diagCwd,
      env: process.env,
      timeout: 30000
    });
    assert.fail(
      `upgrade_pm must inject --allow-build=onnxruntime-node,protobufjs on pnpm >= 10 `
      + `(PNPM_HOME=${process.env.PNPM_HOME || '<unset>'}, `
      + `probeCwd=${diagCwd}, status=${String(probe.status)}, `
      + `error=${probe.error ? probe.error.message : '<none>'}, `
      + `stdout=${JSON.stringify(String(probe.stdout || '').trim())}, `
      + `stderr=${JSON.stringify(String(probe.stderr || '').trim())})`
    );
  }
  assert.ok(allowBuildArgs.includes('--allow-build=onnxruntime-node,protobufjs'), 'upgrade_pm must inject --allow-build=onnxruntime-node,protobufjs on pnpm >= 10');
  console.log('  ok   deploy_utils, upgrade_pm --allow-build, and install.sh/install.ps1 checks passed');

  console.log('PASS test_npm_npx_pnpm_cross_platform');
} finally {
  rmSyncWithRetry(tmpBase, { recursive: true, force: true });
}
