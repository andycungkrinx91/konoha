'use strict';

/**
 * Merged Cluster 7 suite: CI leg preflight availability contract (`docs/CI.md` +
 * `scripts/sandbox_preflight.ts`) and script/workflow entrypoints invariants.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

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

function run(): void {
  console.log('Running test_ci_surface merged suite...');
  testCiLegPreflight();
  testCiScriptEntrypoints();
  console.log('\nAll test_ci_surface assertions passed cleanly!');
}

run();
