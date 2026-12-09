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
const { SEED_SENTINELS } = require('./helpers/seed_sentinels.ts');

const ROOT = path.resolve(__dirname, '..');

function testCiLegPreflight(): void {
  console.log('\n=== 1. Local CI Leg Preflight ===');
  const scriptPath = path.join(ROOT, 'scripts', 'sandbox_preflight.ts');
  const ciDocPath = path.join(ROOT, 'docs', 'CI.md');

  assert.ok(fs.existsSync(scriptPath), 'scripts/sandbox_preflight.ts must exist');
  const report = JSON.parse(execFileSync(process.execPath, [scriptPath, '--json'], { encoding: 'utf8', timeout: 60000 }));
  const legs = report.legs.map((entry: { leg: string }) => entry.leg).sort();
  assert.deepStrictEqual(legs, ['linux', 'macos', 'windows'], `preflight must report all three legs, got ${legs.join(', ')}`);

  const allowed = new Set(['AVAILABLE', 'BLOCKED', 'UNAVAILABLE']);
  for (const entry of report.legs) {
    assert.ok(allowed.has(entry.state), `${entry.leg} has unknown state ${entry.state}`);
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

function run(): void {
  console.log('Running test_ci_surface merged suite...');
  testCiLegPreflight();
  testCiScriptEntrypoints();
  testWindowsCiSeedPreflight();
  console.log('\nAll test_ci_surface assertions passed cleanly!');
}

run();
