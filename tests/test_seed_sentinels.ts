#!/usr/bin/env node
'use strict';

/**
 * Behavior test for the v2.2.26 golden-seed sentinels, fingerprint, diagnostics,
 * and `--seed-only` lifecycle with explicit non-existent vs pre-created empty
 * `KONOHA_SEED_DIR` targets.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const {
  SEED_SENTINELS,
  seedIsComplete,
  describeMissingSentinels,
} = require('./helpers/seed_sentinels.ts');
const { sourceFingerprint } = require('./helpers/seed_lifecycle.ts');
const {
  assertGoldenSeed,
  formatStandaloneSeedHint,
} = require('./helpers/seed_guard.ts');

const ROOT = path.resolve(__dirname, '..');
const RUNNER = path.join(__dirname, 'run_all.ts');

function touch(baseDir: string, rel: string, body = 'x'): void {
  const full = path.join(baseDir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body, 'utf8');
}

function verifySentinelsAndFingerprintContract(): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-seed-sentinels-contract-'));
  try {
    const sentinelPaths = SEED_SENTINELS.map((parts: string[]) => parts.join('/'));
    assert.ok(
      sentinelPaths.includes('.konoha/dist/src/server.js'),
      `SEED_SENTINELS must require .konoha/dist/src/server.js, got: ${sentinelPaths.join(', ')}`
    );
    assert.equal(
      sentinelPaths.includes('.konoha/server.js'),
      false,
      'SEED_SENTINELS must not require legacy flat .konoha/server.js'
    );

    // Legacy flat layout without .konoha/dist/src/server.js must fail completeness.
    touch(tmp, '.konoha/konoha.db', 'db');
    touch(tmp, '.konoha/server.js', '// legacy');
    touch(tmp, '.konoha/.autosetup-done', '1\n');
    touch(tmp, '.agents/skills/konoha/SKILL.md', '---\nname: konoha\n---\n');
    assert.equal(seedIsComplete(tmp), false, 'legacy flat .konoha/server.js must not satisfy seedIsComplete');
    assert.deepEqual(describeMissingSentinels(tmp), ['.konoha/dist/src/server.js']);

    // Compiled v2.2.26 dist/src/server.js layout satisfies completeness.
    touch(tmp, '.konoha/dist/src/server.js', 'module.exports = "v1";\n');
    assert.equal(seedIsComplete(tmp), true, 'dist/src/server.js layout must satisfy seedIsComplete');
    assert.deepEqual(describeMissingSentinels(tmp), []);

    // sourceFingerprint on `.konoha` must hash dist/src/server.js so runtime changes invalidate stale seeds.
    const dotKonoha = path.join(tmp, '.konoha');
    const fpBefore = sourceFingerprint(dotKonoha);
    touch(tmp, '.konoha/dist/src/server.js', 'module.exports = "v2";\n');
    const fpAfter = sourceFingerprint(dotKonoha);
    assert.notEqual(fpBefore, fpAfter, 'sourceFingerprint(.konoha) must change when dist/src/server.js changes');

    // sourceFingerprint on repo roots must also hash compiled dist/src so post-build:ts updates invalidate stale seeds.
    const repoStub = path.join(tmp, 'repo');
    touch(repoStub, 'src/mcp/build_spec.ts', 'export const v = 1;\n');
    touch(repoStub, 'dist/src/mcp/build_spec.js', 'exports.v = 1;\n');
    const repoFpBefore = sourceFingerprint(repoStub);
    touch(repoStub, 'dist/src/mcp/build_spec.js', 'exports.v = 2;\n');
    const repoFpAfter = sourceFingerprint(repoStub);
    assert.notEqual(repoFpBefore, repoFpAfter, 'sourceFingerprint(repo) must change when dist/src/mcp/*.js is rebuilt');

    // Failure diagnostics in tests/run_all.ts must surface step=seed-init, OS/arch, and resolved seed path.
    const runnerSrc = fs.readFileSync(RUNNER, 'utf8');
    assert.ok(runnerSrc.includes('step=seed-init'), 'run_all.ts seed failure diagnostic must name step=seed-init');
    assert.ok(
      runnerSrc.includes('${process.platform}/${process.arch}'),
      'run_all.ts seed failure diagnostic must include OS platform/arch'
    );
    assert.ok(
      runnerSrc.includes('path.resolve(seedDir)'),
      'run_all.ts seed failure diagnostic must include resolved seed path'
    );
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
}

function buildStampedSeedStub(seedDir: string): void {
  for (const parts of SEED_SENTINELS as string[][]) {
    touch(seedDir, path.join(...parts), parts.join('/'));
  }
  const konohaCopyDir = path.join(seedDir, '.konoha');
  const pkgVersion = String((require(path.join(ROOT, 'package.json')) as { version: string }).version);
  touch(
    seedDir,
    path.join('.konoha', '.auto_setup_state.json'),
    JSON.stringify({
      version: pkgVersion,
      sourceFingerprint: sourceFingerprint(ROOT),
      copiedFingerprint: sourceFingerprint(konohaCopyDir),
    })
  );
}

function assertSandboxSeedContext(): string {
  assertGoldenSeed(__filename, { requireFullSeed: true });
  if (process.env.KONOHA_TEST_SANDBOX !== '1') {
    console.error(`[test_seed_sentinels.ts] Standalone execution requires sandbox runner; ${formatStandaloneSeedHint(__filename)}`);
    process.exit(1);
  }
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  assert.ok(homeDir && fs.existsSync(homeDir), `Sandbox HOME must exist, got: ${homeDir}`);
  return homeDir;
}

function verifySeedOnlyExplicitDirs(sandboxHome: string): void {
  // Active suite HOME provisioned by run_all.ts must match canonical sentinels and dist layout.
  assert.equal(seedIsComplete(sandboxHome), true, `sandbox seed incomplete: ${describeMissingSentinels(sandboxHome).join(', ')}`);
  assert.deepEqual(describeMissingSentinels(sandboxHome), []);
  assert.equal(
    fs.existsSync(path.join(sandboxHome, '.konoha', 'dist', 'src', 'server.js')),
    true,
    '.konoha/dist/src/server.js must exist in sandbox seed'
  );
  assert.equal(
    fs.existsSync(path.join(sandboxHome, '.konoha', 'server.js')),
    false,
    'legacy root .konoha/server.js must not exist in sandbox seed'
  );

  // Verify run_all.ts explicit target preparation contract (absent vs empty vs partial dir).
  const runnerSrc = fs.readFileSync(RUNNER, 'utf8');
  assert.ok(
    runnerSrc.includes('!seedIsComplete(EXPLICIT_SEED_DIR) && fs.readdirSync(EXPLICIT_SEED_DIR).length > 0'),
    'run_all.ts prepareSeedTarget must reject non-empty incomplete KONOHA_SEED_DIR'
  );
  assert.ok(
    runnerSrc.includes('rmSyncWithRetry(EXPLICIT_SEED_DIR)') && runnerSrc.includes('fs.mkdirSync(EXPLICIT_SEED_DIR, { recursive: true })'),
    'run_all.ts prepareSeedTarget must recreate empty explicit target cleanly'
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-seed-only-layout-'));
  try {
    // Reusing an explicit current KONOHA_SEED_DIR must skip rebuilding and succeed quickly.
    const explicitCurrentDir = path.join(tmpRoot, 'explicit_current_seed');
    buildStampedSeedStub(explicitCurrentDir);
    const reuse = spawnSync(process.execPath, [RUNNER, '--seed-only'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: {
        ...process.env,
        HOME: tmpRoot,
        USERPROFILE: tmpRoot,
        KONOHA_SEED_DIR: explicitCurrentDir,
        KONOHA_SKIP_UV_INSTALL: '1',
        KONOHA_SKIP_RTK_INSTALL: '1',
        CI: 'true',
      },
    });
    const reuseOut = `${reuse.stdout || ''}\n${reuse.stderr || ''}`;
    assert.equal(reuse.status, 0, `reuse --seed-only failed (exit ${reuse.status}):\n${reuseOut}`);
    assert.equal(
      String(reuse.stdout || '').includes('[SEED] Building golden seed'),
      false,
      'current seed must be reused without rebuilding'
    );
    assert.equal(seedIsComplete(explicitCurrentDir), true);
    assert.deepEqual(describeMissingSentinels(explicitCurrentDir), []);

    // Non-empty incomplete explicit KONOHA_SEED_DIR must fail closed without deleting existing contents.
    const incompleteDir = path.join(tmpRoot, 'incomplete_seed');
    touch(incompleteDir, 'user_marker.txt', 'do-not-delete');
    const refused = spawnSync(process.execPath, [RUNNER, '--seed-only'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: {
        ...process.env,
        HOME: tmpRoot,
        USERPROFILE: tmpRoot,
        KONOHA_SEED_DIR: incompleteDir,
        KONOHA_SKIP_UV_INSTALL: '1',
        KONOHA_SKIP_RTK_INSTALL: '1',
        CI: 'true',
      },
    });
    const refusedOut = `${refused.stdout || ''}\n${refused.stderr || ''}`;
    assert.notEqual(refused.status, 0, 'incomplete non-empty KONOHA_SEED_DIR must fail closed');
    assert.match(refusedOut, /neither empty nor a complete seed; refusing to overwrite it/i);
    assert.equal(fs.readFileSync(path.join(incompleteDir, 'user_marker.txt'), 'utf8'), 'do-not-delete');
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

const sandboxHome = assertSandboxSeedContext();
verifySentinelsAndFingerprintContract();
verifySeedOnlyExplicitDirs(sandboxHome);
console.log('[PASS] test_seed_sentinels');
