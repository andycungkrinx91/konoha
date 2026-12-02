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

function runSeedOnlyForDir(seedDir: string, isolatedHome: string): void {
  const res = spawnSync(process.execPath, [RUNNER, '--seed-only'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 600000,
    env: {
      ...process.env,
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      KONOHA_SEED_DIR: seedDir,
      KONOHA_SKIP_UV_INSTALL: '1',
      KONOHA_SKIP_RTK_INSTALL: '1',
      CI: 'true',
    },
  });
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  assert.equal(res.status, 0, `--seed-only failed for ${seedDir} (exit ${res.status}):\n${combined}`);
  assert.equal(seedIsComplete(seedDir), true, `seed must satisfy seedIsComplete after --seed-only: ${seedDir}`);
  assert.deepEqual(describeMissingSentinels(seedDir), []);
  assert.equal(
    fs.existsSync(path.join(seedDir, '.konoha', 'dist', 'src', 'server.js')),
    true,
    '.konoha/dist/src/server.js must exist in built seed'
  );
  assert.equal(
    fs.existsSync(path.join(seedDir, '.konoha', 'server.js')),
    false,
    'legacy root .konoha/server.js must not exist in built seed'
  );
}

function verifySeedOnlyExplicitDirs(): void {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-seed-only-layout-'));
  try {
    const nonexistentDir = path.join(tmpRoot, 'nonexistent_seed');
    assert.equal(fs.existsSync(nonexistentDir), false);
    runSeedOnlyForDir(nonexistentDir, tmpRoot);

    const emptyDir = path.join(tmpRoot, 'empty_seed');
    fs.mkdirSync(emptyDir, { recursive: true });
    assert.deepEqual(fs.readdirSync(emptyDir), []);
    runSeedOnlyForDir(emptyDir, tmpRoot);

    // Reusing the built explicit seed must skip rebuilding and succeed quickly.
    const reuse = spawnSync(process.execPath, [RUNNER, '--seed-only'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120000,
      env: {
        ...process.env,
        HOME: tmpRoot,
        USERPROFILE: tmpRoot,
        KONOHA_SEED_DIR: emptyDir,
        KONOHA_SKIP_UV_INSTALL: '1',
        KONOHA_SKIP_RTK_INSTALL: '1',
        CI: 'true',
      },
    });
    assert.equal(reuse.status, 0, `reuse --seed-only failed:\n${reuse.stdout}\n${reuse.stderr}`);
    assert.equal(
      String(reuse.stdout || '').includes('[SEED] Building golden seed'),
      false,
      'current seed must be reused without rebuilding'
    );
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

verifySentinelsAndFingerprintContract();
verifySeedOnlyExplicitDirs();
console.log('[PASS] test_seed_sentinels');
