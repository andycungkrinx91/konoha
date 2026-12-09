#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Phase 6B composition suite for `@konoha/cli`:
 * verifies extracted exports, strict `===` shim identity for `src/splash.js`
 * and `dist/bin/cli.js`, deployed fallback loading, `0` intra-package cycles in
 * `apps/cli/src/`, and live CLI subprocess execution (`dist/bin/cli.js` and `@konoha/cli`).
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CLI_APP_SRC = path.join(ROOT, 'apps', 'cli', 'src');
const CLI_APP_DIST = path.join(ROOT, 'apps', 'cli', 'dist');

function assertCompositionExportsAndIdentity() {
  const pkg = require('@konoha/cli');
  const distIndex = require(path.join(CLI_APP_DIST, 'index.js'));
  assert.strictEqual(pkg, distIndex, '@konoha/cli workspace link must resolve to apps/cli/dist/index.js');

  assert.strictEqual(pkg.CLI_APP_LAYER, 'apps');
  assert.strictEqual(pkg.CLI_APP_NAME, '@konoha/cli');
  assert.strictEqual(typeof pkg.resolveCliRepoRoot, 'function');
  assert.strictEqual(typeof pkg.resolveCliEntrypoint, 'function');
  assert.strictEqual(typeof pkg.loadCliModule, 'function');
  assert.strictEqual(typeof pkg.runCli, 'function');
  assert.strictEqual(typeof pkg.runSplashScreen, 'function');
  assert.strictEqual(typeof pkg.main, 'function');
  assert.strictEqual(typeof pkg.runCliEntrypoint, 'function');

  const appSplash = require(path.join(CLI_APP_DIST, 'splash.js'));
  assert.strictEqual(pkg.splash, appSplash, '@konoha/cli.splash must equal apps/cli/dist/splash.js');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'splash.ts')), 'retired src/splash.ts shim must not exist');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'splash.js')), 'legacy src/splash.js shim must not exist');
  assert.strictEqual(pkg.runSplashScreen, appSplash.runSplashScreen);

  const appCli = require(path.join(CLI_APP_DIST, 'cli.js'));
  const binDistCli = require(path.join(ROOT, 'dist', 'bin', 'cli.js'));
  assert.strictEqual(pkg.cli, appCli, '@konoha/cli.cli must equal apps/cli/dist/cli.js');
  assert.strictEqual(binDistCli, appCli, 'dist/bin/cli.js must strictly equal apps/cli/dist/cli.js');
  assert.ok(!fs.existsSync(path.join(ROOT, 'bin', 'cli.js')), 'legacy bin/cli.js shim must not exist');
  assert.strictEqual(pkg.loadCliModule(), appCli, 'loadCliModule() must resolve strictly equal cli module');

  const expectedCliKeys = ['cmdHelp', 'installCliRuntime', 'reconcileGlobalCommand', 'syncTemplateSkills'];
  assert.deepStrictEqual(Object.keys(binDistCli).sort(), expectedCliKeys);
  for (const key of expectedCliKeys) {
    assert.strictEqual(pkg[key], appCli[key], `@konoha/cli.${key} must strictly equal cli.${key}`);
    assert.strictEqual(binDistCli[key], appCli[key], `dist/bin/cli.js.${key} must strictly equal cli.${key}`);
  }

  const binCliTsSource = fs.readFileSync(path.join(ROOT, 'bin', 'cli.ts'), 'utf8');
  assert.ok(binCliTsSource.split('\n').length <= 55, 'bin/cli.ts must stay a thin executable shim <= 55 lines');
  assert.ok(binCliTsSource.includes('@konoha/cli'), 'bin/cli.ts must delegate to @konoha/cli');
  assert.ok(
    binCliTsSource.indexOf('REQUIRED_NODE_MAJOR') < binCliTsSource.indexOf('workspace_pkg'),
    'bin/cli.ts must check REQUIRED_NODE_MAJOR before loading workspace packages'
  );

  console.log('  ok   @konoha/cli exports, strict splash + bin/cli identity, and Node guard verified');
}

function assertHostLoaderAndDeployedFallback() {
  const hostLoader = require(path.join(CLI_APP_DIST, 'host_loader.js'));
  assert.strictEqual(hostLoader.resolveCliHostRepoRoot(), ROOT);
  assert.strictEqual(hostLoader.loadOptionalHostBinModule('__nonexistent_phase6b_mod__'), null);
  assert.throws(() => hostLoader.requireHostBinModule('__nonexistent_phase6b_mod__'), /Required CLI bin module/);

  const pkg = require('@konoha/cli');
  assert.throws(() => pkg.resolveCliEntrypoint(path.join(os.tmpdir(), 'missing-konoha-cli-root')), /CLI entrypoint not found/);

  const deployRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-phase6b-deploy-'));
  try {
    const deployedAppDist = path.join(deployRoot, 'apps', 'cli', 'dist');
    fs.mkdirSync(deployedAppDist, { recursive: true });
    fs.mkdirSync(path.join(deployRoot, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(deployRoot, 'src'), { recursive: true });

    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(deployRoot, 'package.json'));
    fs.copyFileSync(path.join(ROOT, 'apps', 'cli', 'package.json'), path.join(deployRoot, 'apps', 'cli', 'package.json'));
    fs.copyFileSync(path.join(ROOT, 'dist', 'src', 'workspace_pkg.js'), path.join(deployRoot, 'dist', 'workspace_pkg.js'));

    const sentinel = { marker: 'deployed-apps-cli' };
    fs.writeFileSync(path.join(deployedAppDist, 'index.js'), `module.exports = { sentinel: ${JSON.stringify(sentinel)} };\n`);
    fs.writeFileSync(path.join(deployRoot, 'dist', 'cli_probe.js'), [
      "const { loadWorkspacePackage } = require('./workspace_pkg');",
      "module.exports = loadWorkspacePackage('@konoha/nonexistent-cli-link', 'apps/cli');"
    ].join('\n'));

    const probe = spawnSync(
      process.execPath,
      ['-e', `console.log(JSON.stringify(require(${JSON.stringify(path.join(deployRoot, 'dist', 'cli_probe.js'))})));`],
      { cwd: deployRoot, encoding: 'utf8' }
    );
    assert.strictEqual(probe.status, 0, `Deployed apps/cli probe failed: ${probe.stderr}`);
    assert.deepStrictEqual(JSON.parse(probe.stdout.trim()).sentinel, sentinel);
  } finally {
    fs.rmSync(deployRoot, { recursive: true, force: true });
  }

  console.log('  ok   host_loader negative bounds and deployed ~/.konoha/ apps/cli fallback verified');
}

function assertZeroIntraPackageCycles() {
  const graph = new Map<string, string[]>();
  const tsFiles = fs.readdirSync(CLI_APP_SRC).filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts'));
  for (const file of tsFiles) {
    const full = path.join(CLI_APP_SRC, file);
    const src = fs.readFileSync(full, 'utf8');
    const deps: string[] = [];
    for (const m of src.matchAll(/(?:from|require\()\s*['"](\.[^'"]+)['"]/g)) {
      let target = path.resolve(CLI_APP_SRC, m[1].replace(/\.js$/, ''));
      if (fs.existsSync(`${target}.ts`)) target = `${target}.ts`;
      else if (fs.existsSync(path.join(target, 'index.ts'))) target = path.join(target, 'index.ts');
      if (target.startsWith(CLI_APP_SRC) && fs.existsSync(target)) {
        deps.push(path.relative(CLI_APP_SRC, target));
      }
    }
    graph.set(file, deps);
  }

  const cycles: string[][] = [];
  const visited = new Set<string>();
  const stack = new Set<string>();
  const trail: string[] = [];
  const dfs = (node) => {
    visited.add(node);
    stack.add(node);
    trail.push(node);
    for (const next of graph.get(node) || []) {
      if (!visited.has(next)) dfs(next);
      else if (stack.has(next)) cycles.push(trail.slice(trail.indexOf(next)).concat(next));
    }
    trail.pop();
    stack.delete(node);
  };
  for (const node of graph.keys()) {
    if (!visited.has(node)) dfs(node);
  }
  assert.deepStrictEqual(cycles, [], `Unexpected @konoha/cli intra-package cycles: ${JSON.stringify(cycles)}`);
  console.log(`  ok   @konoha/cli intra-package DAG verified (${tsFiles.length} modules, 0 cycles)`);
}

async function assertLiveCliExecution() {
  const expectedVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const binEntry = path.join(ROOT, 'dist', 'bin', 'cli.js');
  const distBinEntry = path.join(ROOT, 'dist', 'bin', 'cli.js');

  const verRes = spawnSync(process.execPath, [binEntry, '--version'], {
    cwd: ROOT,
    env: { ...process.env, KONOHA_NPM_REGISTRY_URL: 'http://127.0.0.1:1' },
    encoding: 'utf8',
    timeout: 30000
  });
  assert.strictEqual(verRes.status, 0, `dist/bin/cli.js --version failed: ${verRes.stderr}`);
  assert.ok(verRes.stdout.includes(expectedVersion), `Expected version ${expectedVersion} in: ${verRes.stdout}`);
  assert.ok(verRes.stdout.includes('Current Version:'), `Expected Current Version label on --version: ${verRes.stdout}`);
  assert.ok(!verRes.stdout.includes('Failed to check for updates'), '--version must skip live npm registry lookup');

  const shortVerRes = spawnSync(process.execPath, [binEntry, '-v'], {
    cwd: ROOT,
    env: { ...process.env, KONOHA_NPM_REGISTRY_URL: 'http://127.0.0.1:1' },
    encoding: 'utf8',
    timeout: 30000
  });
  assert.strictEqual(shortVerRes.status, 0, `dist/bin/cli.js -v failed: ${shortVerRes.stderr}`);
  assert.ok(shortVerRes.stdout.includes(expectedVersion), `Expected version ${expectedVersion} in -v output`);
  assert.ok(!shortVerRes.stdout.includes('Failed to check for updates'), '-v must skip live npm registry lookup');

  const distVerRes = spawnSync(process.execPath, [distBinEntry, '--version'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(distVerRes.status, 0, `dist/bin/cli.js --version failed: ${distVerRes.stderr}`);
  assert.ok(distVerRes.stdout.includes(expectedVersion));

  const helpRes = spawnSync(process.execPath, [binEntry, 'help'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(helpRes.status, 0, `dist/bin/cli.js help failed: ${helpRes.stderr}`);
  assert.ok(helpRes.stdout.includes('CORE COMMANDS'), 'help output must include CORE COMMANDS');

  const cliPkg = require('@konoha/cli');
  const appVer = await cliPkg.runCli(['--version'], { timeoutMs: 30000 });
  assert.strictEqual(appVer.status, 0, `@konoha/cli runCli --version failed: ${appVer.stderr}`);
  assert.ok(appVer.stdout.includes(expectedVersion));

  const skillAddRes = spawnSync(process.execPath, [binEntry, 'skilladd'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.notStrictEqual(skillAddRes.status, 0, 'konoha skilladd must exit non-zero');
  assert.ok(`${skillAddRes.stdout}${skillAddRes.stderr}`.includes('Unknown command: skilladd'));

  const synonymRes = spawnSync(process.execPath, [binEntry, 'task', 'rm'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.notStrictEqual(synonymRes.status, 0, 'konoha task rm must exit non-zero');
  assert.ok(`${synonymRes.stdout}${synonymRes.stderr}`.includes('konoha task delete'));

  console.log('  ok   live CLI execution (--version, help, @konoha/cli runCli, removed command rejection) verified');
}

async function main() {
  console.log('Running test_cli_app_composition...');
  assertCompositionExportsAndIdentity();
  assertHostLoaderAndDeployedFallback();
  assertZeroIntraPackageCycles();
  await assertLiveCliExecution();
  console.log('\nAll test_cli_app_composition checks passed!');
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
