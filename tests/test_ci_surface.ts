'use strict';

/**
 * Merged Cluster 7 suite: CI leg preflight availability contract (`docs/CI.md` +
 * `scripts/sandbox_preflight.ts`) and script/workflow entrypoints invariants.
 */

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');
const { SEED_SENTINELS } = require('./helpers/seed_sentinels.ts');

const ROOT = path.resolve(__dirname, '..');
const ALLOWED_STATES = new Set(['AVAILABLE', 'BLOCKED', 'UNAVAILABLE']);

function testCiLegPreflight(): void {
  console.log('\n=== 1. Local CI Leg Preflight ===');
  const scriptPath = path.join(ROOT, 'scripts', 'sandbox_preflight.ts');
  const ciDocPath = path.join(ROOT, 'docs', 'CI.md');

  assert.ok(fs.existsSync(scriptPath), 'scripts/sandbox_preflight.ts must exist');
  const report = JSON.parse(execFileSync(process.execPath, [scriptPath, '--json'], { encoding: 'utf8', timeout: 60000 }));
  const legs = report.legs.map((entry: { leg: string }) => entry.leg).sort();
  assert.deepStrictEqual(legs, ['linux', 'macos', 'windows'], `preflight must report all three legs, got ${legs.join(', ')}`);

  for (const entry of report.legs) {
    assert.ok(ALLOWED_STATES.has(entry.state), `${entry.leg} has unknown state ${entry.state}`);
    assert.ok(typeof entry.detail === 'string' && entry.detail.length > 0, `${entry.leg} must explain its state`);
  }

  const macos = report.legs.find((entry: { leg: string }) => entry.leg === 'macos');
  if (process.platform !== 'darwin' && macos.state === 'BLOCKED') {
    assert.ok(/\/dev\/kvm|AVX2|\/dev\/net\/tun|docker|allocatable/.test(macos.detail), `blocked macos must name blocker: ${macos.detail}`);
    if (/allocatable/.test(macos.detail)) assert.ok(/GB/.test(macos.detail), 'RAM shortfall must quote GB');
    assert.ok(/dockur\/macos/.test(macos.detail), 'blocked macos leg must name dockur/macos');
  }
  assert.ok(!/Error/.test(JSON.stringify(report)), 'preflight reported an internal error');

  const doc = fs.readFileSync(ciDocPath, 'utf8');
  assert.ok(/dockur\/macos/.test(doc) && /RAM_MINIMUM/.test(doc) && /proxy-verified/.test(doc) && /127\.0\.0\.1:8007:8006/.test(doc));
  console.log('  ok   CI leg preflight report and docs/CI.md contract verified');
}

function testCiScriptEntrypoints(): void {
  console.log('\n=== 2. CI Script & Workflow Entrypoints ===');
  const files = [
    'scripts/windows-ci.ps1',
    'docker/entrypoint.sh',
    '.github/workflows/cross-platform.yml',
    '.github/actions/konoha-test-shard/action.yml'
  ];

  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(content, /\bnode\s+bin\/cli\.js\b/, `${rel} must not invoke removed bin/cli.js`);
    assert.ok(content.includes('pnpm build:ts'), `${rel} must run pnpm build:ts`);
  }

  for (const rel of ['scripts/windows-ci.ps1', 'docker/entrypoint.sh']) {
    const scriptSrc = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const cmd of [
      'node dist/bin/cli.js init --yes --no-project',
      'node dist/bin/cli.js migrate --skip-embeddings',
      'node dist/bin/cli.js version'
    ]) {
      assert.ok(scriptSrc.includes(cmd), `${rel} must invoke '${cmd}'`);
    }
  }

  const entrypointSrc = fs.readFileSync(path.join(ROOT, 'docker/entrypoint.sh'), 'utf8');
  assert.ok(
    entrypointSrc.includes('--no-same-owner') &&
    entrypointSrc.includes('ln -s /src/.git /work/.git') &&
    entrypointSrc.includes('git config --system --add safe.directory /work'),
    'docker/entrypoint.sh must extract with --no-same-owner, symlink /src/.git into /work, and mark /work as system safe.directory'
  );

  const publishYml = fs.readFileSync(path.join(ROOT, '.github/workflows/publish.yml'), 'utf8');
  assert.ok(publishYml.includes('pnpm/action-setup@v6.1.1'), '.github/workflows/publish.yml must use pnpm/action-setup@v6.1.1');
  assert.doesNotMatch(publishYml, /pnpm\/action-setup@v4\b/, '.github/workflows/publish.yml must not pin pnpm/action-setup@v4');

  const crossPlatformYml = fs.readFileSync(path.join(ROOT, '.github/workflows/cross-platform.yml'), 'utf8');
  const seedJobSection = crossPlatformYml.slice(crossPlatformYml.indexOf('\n  seed:'), crossPlatformYml.indexOf('\n  test-ubuntu:'));
  assert.ok(
    seedJobSection.includes('node scripts/build_workspaces.ts --link-only'),
    '.github/workflows/cross-platform.yml seed job must link workspace packages on build-cache hit'
  );

  const shardActionYml = fs.readFileSync(path.join(ROOT, '.github/actions/konoha-test-shard/action.yml'), 'utf8');
  const shardSeedStep = shardActionYml.slice(shardActionYml.indexOf('name: Build golden seed'), shardActionYml.indexOf('name: Save golden seed'));
  assert.ok(
    shardSeedStep.includes("KONOHA_SKIP_UV_INSTALL: '1'") && shardSeedStep.includes("KONOHA_SKIP_RTK_INSTALL: '1'"),
    '.github/actions/konoha-test-shard/action.yml fallback --seed-only step must skip uv and rtk installs'
  );

  const lintSrc = fs.readFileSync(path.join(ROOT, 'scripts/lint.ts'), 'utf8');
  assert.ok(lintSrc.includes('LINE_BASELINE.get(normalizedRel)'), 'scripts/lint.ts must query LINE_BASELINE with normalizedRel');
  assert.doesNotMatch(lintSrc, /LINE_BASELINE\.get\(relativePath\)/, 'scripts/lint.ts must not query LINE_BASELINE with raw OS relativePath');
  console.log('  [PASS] CI script entrypoints verified');
}

function touchSeedFile(baseDir: string, rel: string, content = 'x'): void {
  const full = path.join(baseDir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function testWindowsCiSeedPreflight(): void {
  console.log('\n=== 3. Windows CI Incomplete Seed Preflight ===');
  const winCiSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'windows-ci.ps1'), 'utf8');
  const checkMatch = /\$seedCheckScript\s*=\s*"([^"]+)"/.exec(winCiSrc);
  const cleanupMatch = /\$seedCleanupScript\s*=\s*"([^"]+)"/.exec(winCiSrc);
  assert.ok(checkMatch, 'scripts/windows-ci.ps1 must define $seedCheckScript using tests/helpers/seed_sentinels.ts');
  assert.ok(cleanupMatch, 'scripts/windows-ci.ps1 must define $seedCleanupScript');

  const seedCheckScript = checkMatch![1];
  const seedCleanupScript = cleanupMatch![1];
  assert.ok(seedCheckScript.includes('./tests/helpers/seed_sentinels.ts'), '$seedCheckScript must import tests/helpers/seed_sentinels.ts');
  assert.ok(seedCheckScript.includes('seedIsComplete'), '$seedCheckScript must call seedIsComplete');
  assert.ok(seedCleanupScript.includes('.build.lock') || seedCleanupScript.includes('getBuildLockPath'), '$seedCleanupScript must remove stale build locks');
  assert.ok(winCiSrc.includes('.build.lock'), 'windows-ci.ps1 must also guard against stale .build.lock files');

  const invokeTestIdx = winCiSrc.indexOf('Invoke-Step $testLabel { pnpm test }');
  const checkIdx = winCiSrc.indexOf('$seedCheckScript');
  const cleanupIdx = winCiSrc.indexOf('$seedCleanupScript');
  assert.ok(invokeTestIdx > 0 && checkIdx > 0 && cleanupIdx > 0, 'windows-ci.ps1 must retain pnpm test step and seed preflight');
  assert.ok(checkIdx < invokeTestIdx && cleanupIdx < invokeTestIdx, 'seed preflight check and cleanup must run before pnpm test');
  assert.match(winCiSrc, /if \(\$seedCheckExit -eq 2\)/, 'windows-ci.ps1 must only delete KONOHA_SEED_DIR when completeness check reports incomplete');

  const runAllSrc = fs.readFileSync(path.join(ROOT, 'tests', 'run_all.ts'), 'utf8');
  assert.ok(
    runAllSrc.includes('!seedIsComplete(EXPLICIT_SEED_DIR) && fs.readdirSync(EXPLICIT_SEED_DIR).length > 0'),
    'tests/run_all.ts must keep its fail-closed guard for non-empty incomplete KONOHA_SEED_DIR'
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-win-ci-seed-preflight-'));
  try {
    const incompleteSeed = path.join(tmpRoot, 'konoha-seed-incomplete');
    const outsideTarget = path.join(tmpRoot, 'outside-node-modules');
    touchSeedFile(outsideTarget, 'keep_me.txt', 'preserved');
    touchSeedFile(incompleteSeed, '.konoha/konoha.db', 'db');
    touchSeedFile(incompleteSeed, '.konoha/server.js', '// legacy flat layout');
    touchSeedFile(incompleteSeed, '.konoha/.autosetup-done', '1\n');
    touchSeedFile(incompleteSeed, '.agents/skills/konoha/SKILL.md', '---\nname: konoha\n---\n');
    fs.symlinkSync(outsideTarget, path.join(incompleteSeed, '.konoha', 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(`${incompleteSeed}.build.lock`, JSON.stringify({ pid: 999999 }), 'utf8');

    const failCheck = spawnSync(process.execPath, ['-e', seedCheckScript], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, KONOHA_SEED_DIR: incompleteSeed }
    });
    assert.strictEqual(failCheck.status, 2, `incomplete seed check must exit 2, got ${failCheck.status}\n${failCheck.stderr}`);
    assert.match(failCheck.stdout, /\.konoha\/dist\/src\/server\.js/);

    const cleanRes = spawnSync(process.execPath, ['-e', seedCleanupScript], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, KONOHA_SEED_DIR: incompleteSeed }
    });
    assert.strictEqual(cleanRes.status, 0, `seed cleanup script failed (exit ${cleanRes.status}):\n${cleanRes.stderr}`);
    assert.strictEqual(fs.existsSync(incompleteSeed), false, 'incomplete seed directory must be removed');
    assert.strictEqual(fs.existsSync(`${incompleteSeed}.build.lock`), false, 'stale .build.lock must be removed');
    assert.strictEqual(fs.readFileSync(path.join(outsideTarget, 'keep_me.txt'), 'utf8'), 'preserved', 'cleanup must unlink node_modules junction without deleting target');

    const completeSeed = path.join(tmpRoot, 'konoha-seed-complete');
    for (const parts of SEED_SENTINELS as string[][]) {
      touchSeedFile(completeSeed, path.join(...parts), parts.join('/'));
    }
    const passCheck = spawnSync(process.execPath, ['-e', seedCheckScript], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, KONOHA_SEED_DIR: completeSeed }
    });
    assert.strictEqual(passCheck.status, 0, `complete seed check must exit 0, got ${passCheck.status}\n${passCheck.stderr}`);
    assert.strictEqual(fs.existsSync(completeSeed), true, 'complete seed must remain untouched');
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
  console.log('  [PASS] Windows CI incomplete seed preflight verified');
}

function testPreflightDockerFailure(): void {
  console.log('\n=== 4. Preflight Docker Failure Guard ===');
  const scriptPath = path.join(ROOT, 'scripts', 'sandbox_preflight.ts');
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-fake-docker-'));
  try {
    writeFakeCli(tmpBin, 'docker', {
      expectedFirstArg: 'info',
      mismatchExitCode: 1,
      stderr: 'Cannot connect to the Docker daemon',
      exitCode: 1
    });

    const childEnv: NodeJS.ProcessEnv = { ...process.env, KONOHA_SANDBOX_RUNTIME: 'docker' };
    const pathKey = Object.keys(childEnv).find((k) => k.toLowerCase() === 'path') || 'PATH';
    childEnv[pathKey] = `${tmpBin}${path.delimiter}${childEnv[pathKey] || ''}`;

    const res = spawnSync(process.execPath, [scriptPath, '--json'], {
      cwd: ROOT,
      env: childEnv,
      encoding: 'utf8',
      timeout: 60000
    });
    assert.strictEqual(res.status, 0, `sandbox_preflight.ts --json exited ${res.status}:\n${res.stdout}\n${res.stderr}`);
    const report = JSON.parse(res.stdout);
    const legs = report.legs.map((entry: { leg: string }) => entry.leg).sort();
    assert.deepStrictEqual(legs, ['linux', 'macos', 'windows'], `preflight must report all three legs, got ${legs.join(', ')}`);
    for (const entry of report.legs) {
      assert.ok(ALLOWED_STATES.has(entry.state), `${entry.leg} has unknown state ${entry.state}`);
      assert.ok(typeof entry.detail === 'string' && entry.detail.length > 0, `${entry.leg} must explain its state`);
    }

    const linux = report.legs.find((entry: { leg: string }) => entry.leg === 'linux');
    const windows = report.legs.find((entry: { leg: string }) => entry.leg === 'windows');
    assert.notStrictEqual(linux.state, 'AVAILABLE', `linux must not be AVAILABLE when docker fails: ${JSON.stringify(linux)}`);
    if (process.platform === 'linux' && !linux.detail.startsWith('missing ')) {
      assert.strictEqual(linux.state, 'UNAVAILABLE', `linux must be UNAVAILABLE when docker info fails: ${JSON.stringify(linux)}`);
      assert.match(linux.detail, /docker daemon unreachable/, `linux detail must cite unreachable docker: ${linux.detail}`);
    }
    if (process.platform !== 'win32') {
      assert.notStrictEqual(windows.state, 'AVAILABLE', `windows must not be AVAILABLE when docker fails: ${JSON.stringify(windows)}`);
      assert.strictEqual(windows.state, 'UNAVAILABLE', `windows must be UNAVAILABLE when docker info fails: ${JSON.stringify(windows)}`);
      assert.match(windows.detail, /docker daemon unreachable/, `windows detail must cite unreachable docker: ${windows.detail}`);
    }
  } finally {
    rmSyncWithRetry(tmpBin, { recursive: true, force: true });
  }
  console.log('  ok   sandbox_preflight.ts fails closed when docker info exits 1');
}

function collectExportTargets(entry: unknown): string[] {
  if (typeof entry === 'string') return [entry];
  if (!entry || typeof entry !== 'object') return [];
  const targets: string[] = [];
  for (const val of Object.values(entry as Record<string, unknown>)) {
    if (typeof val === 'string') targets.push(val);
  }
  return targets;
}

function testTsconfigAndSubpathExports(): void {
  console.log('\n=== 5. Tsconfig Wildcards & Subpath Source Exports ===');
  const configs = ['tsconfig.json', 'tsconfig.tests.json'].map((rel) => {
    const parsed = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const pathsMap = (parsed.compilerOptions && parsed.compilerOptions.paths) || {};
    return { rel, pathsMap: pathsMap as Record<string, string[]> };
  });

  for (const { rel, pathsMap } of configs) {
    const domainWildcard = pathsMap['@konoha/domain/*'] || [];
    assert.ok(
      domainWildcard.includes('./packages/domain/src/*.ts') &&
        domainWildcard.includes('./packages/domain/src/*/index.ts'),
      `${rel} must map @konoha/domain/* to both ./packages/domain/src/*.ts and ./packages/domain/src/*/index.ts`
    );
  }

  const wildcardKeys = (pathsMap: Record<string, string[]>) =>
    Object.keys(pathsMap)
      .filter((k) => k.startsWith('@konoha/') && k.endsWith('/*'))
      .sort();
  const baseKeys = wildcardKeys(configs[0].pathsMap);
  assert.deepStrictEqual(
    wildcardKeys(configs[1].pathsMap),
    baseKeys,
    'tsconfig.json and tsconfig.tests.json must declare identical @konoha/*/* wildcard keys'
  );
  for (const key of baseKeys) {
    assert.deepStrictEqual(
      configs[1].pathsMap[key],
      configs[0].pathsMap[key],
      `tsconfig.tests.json paths["${key}"] must match tsconfig.json`
    );
    for (const pattern of configs[0].pathsMap[key]) {
      assert.match(pattern, /^\.\/(?:packages|apps)\/[^/]+\/src\/(?:\*\.ts|\*\/index\.ts)$/, `unexpected wildcard target for ${key}: ${pattern}`);
      const srcRoot = path.join(ROOT, pattern.slice(2, pattern.indexOf('/src/') + 4));
      assert.ok(fs.existsSync(srcRoot), `wildcard target root missing for ${key}: ${pattern}`);
    }
  }

  let checkedExports = 0;
  let checkedDirExports = 0;
  for (const group of ['packages', 'apps']) {
    const groupDir = path.join(ROOT, group);
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgDir = path.join(groupDir, entry.name);
      const manifestPath = path.join(pkgDir, 'package.json');
      if (!fs.existsSync(manifestPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (!pkg.exports || typeof pkg.exports !== 'object') continue;
      const relPkgDir = `${group}/${entry.name}`;
      const wildcardKey = `${pkg.name}/*`;

      for (const [subpathKey, exportEntry] of Object.entries(pkg.exports)) {
        if (subpathKey === '.' || subpathKey === './package.json' || !subpathKey.startsWith('./')) continue;
        const subpath = subpathKey.slice(2);
        for (const target of collectExportTargets(exportEntry)) {
          if (!target.startsWith('./dist/') || !/\.(?:d\.ts|js)$/.test(target)) continue;
          const srcRel = target.replace(/^\.\/dist\//, 'src/').replace(/\.(?:d\.ts|js)$/, '.ts');
          const srcAbs = path.join(pkgDir, srcRel);
          assert.ok(
            fs.existsSync(srcAbs),
            `${relPkgDir}/package.json export "${subpathKey}" (${target}) lacks source file ${relPkgDir}/${srcRel}`
          );
          checkedExports += 1;

          const filePattern = `./${relPkgDir}/src/*.ts`;
          const dirPattern = `./${relPkgDir}/src/*/index.ts`;
          if (srcRel.endsWith('/index.ts')) {
            checkedDirExports += 1;
            assert.strictEqual(srcRel, `src/${subpath}/index.ts`, `${relPkgDir} directory export "${subpathKey}" must map to src/${subpath}/index.ts`);
            for (const { rel, pathsMap } of configs) {
              const mappings = pathsMap[wildcardKey] || [];
              assert.ok(
                mappings.includes(filePattern) && mappings.includes(dirPattern),
                `${rel} must map ${wildcardKey} to both ${filePattern} and ${dirPattern} for directory export "${subpathKey}"`
              );
            }
          } else {
            assert.strictEqual(srcRel, `src/${subpath}.ts`, `${relPkgDir} export "${subpathKey}" must map to src/${subpath}.ts`);
            for (const { rel, pathsMap } of configs) {
              const mappings = pathsMap[wildcardKey] || [];
              assert.ok(
                mappings.includes(filePattern),
                `${rel} must map ${wildcardKey} to ${filePattern} for export "${subpathKey}"`
              );
            }
          }
        }
      }
    }
  }
  assert.ok(checkedExports > 0, 'expected to verify at least one package subpath export');
  assert.ok(checkedDirExports >= 1, 'expected to verify at least one directory subpath export (e.g. @konoha/domain/vault)');
  console.log(`  ok   tsconfig wildcards and ${checkedExports} subpath targets (${checkedDirExports} directory targets) resolve to .ts sources`);
}

function run(): void {
  console.log('Running test_ci_surface merged suite...');
  testCiLegPreflight();
  testCiScriptEntrypoints();
  testWindowsCiSeedPreflight();
  testPreflightDockerFailure();
  testTsconfigAndSubpathExports();
  console.log('\nAll test_ci_surface assertions passed cleanly!');
}

run();
