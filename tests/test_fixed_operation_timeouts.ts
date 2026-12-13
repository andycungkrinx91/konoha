#!/usr/bin/env node
require('./helpers/isolate_db.ts');
'use strict';

/**
 * tests/test_fixed_operation_timeouts.ts
 *
 * Permanent regression guard for fixed operation timeout constants and
 * actionable timeout handling across embed (1800s), migrate (1800s), and
 * installer (3600s) workflows.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function testPrimitiveConstantsAndHelpers(): void {
  console.log('\n=== 1. @konoha/primitives Fixed Timeout Constants & Helpers ===');
  const primitives = require('@konoha/primitives');
  assert.strictEqual(primitives.FIXED_EMBED_TIMEOUT_SECONDS, 1800);
  assert.strictEqual(primitives.FIXED_EMBED_TIMEOUT_MS, 1_800_000);
  assert.strictEqual(primitives.FIXED_MIGRATE_TIMEOUT_SECONDS, 1800);
  assert.strictEqual(primitives.FIXED_MIGRATE_TIMEOUT_MS, 1_800_000);
  assert.strictEqual(primitives.FIXED_INSTALLER_TIMEOUT_SECONDS, 3600);
  assert.strictEqual(primitives.FIXED_INSTALLER_TIMEOUT_MS, 3_600_000);

  assert.strictEqual(primitives.isTimeoutError({ code: 'ETIMEDOUT' }), true);
  assert.strictEqual(primitives.isTimeoutError({ code: 'ESOCKETTIMEDOUT' }), true);
  assert.strictEqual(primitives.isTimeoutError({ code: 'EMBED_BUDGET_EXCEEDED' }), true);
  assert.strictEqual(primitives.isTimeoutError({ signal: 'SIGTERM' }), true);
  assert.strictEqual(primitives.isTimeoutError(new Error('INDEX_TIMEOUT: elapsed deadline reached')), true);
  assert.strictEqual(primitives.isTimeoutError(new Error('ENOENT: no such file')), false);
  assert.strictEqual(primitives.isTimeoutError(null), false);

  const embedMsg = primitives.formatOperationTimeoutHandling({
    operation: 'embed',
    committedChunks: 8,
    totalChunks: 24,
    resumeCommand: 'code_index({ root, embed: true })'
  });
  assert.match(embedMsg, /1800s/);
  assert.match(embedMsg, /8\/24 chunks committed/);
  assert.match(embedMsg, /AST and FTS5/);
  assert.match(embedMsg, /code_index\(\{ root, embed: true \}\)/);

  const migrateMsg = primitives.formatOperationTimeoutHandling({
    operation: 'migrate',
    deferredSkills: 3,
    pendingSkills: 2,
    pendingReferences: 5
  });
  assert.match(migrateMsg, /1800s/);
  assert.match(migrateMsg, /3 skill\(s\) deferred/);
  assert.match(migrateMsg, /2 skill\(s\) pending embeddings/);
  assert.match(migrateMsg, /5 reference doc\(s\) pending embeddings/);
  assert.match(migrateMsg, /konoha migrate --rebuild-embeddings/);
  assert.match(migrateMsg, /konoha migrate --skip-embeddings/);

  const installerMsg = primitives.formatOperationTimeoutHandling({
    operation: 'installer',
    detail: 'ETIMEDOUT'
  });
  assert.match(installerMsg, /3600s/);
  assert.match(installerMsg, /--fetch-timeout=3600000/);
  assert.match(installerMsg, /--no-embed/);
  assert.match(installerMsg, /KONOHA_SKIP_FORMA_INSTALL=1/);
  assert.match(installerMsg, /KONOHA_SKIP_RTK_INSTALL=1/);
  console.log('  PASS primitive constants, isTimeoutError(), and formatOperationTimeoutHandling()');
}

function testConfigPathsAndSourceWiring(): void {
  console.log('\n=== 2. Config, Paths, Installers & Permanent Doc Guards ===');
  const { CONFIG_DEFAULTS } = require('../dist/bin/lib/config_defaults.js');
  const pathsMod = require('../dist/bin/lib/paths.js');
  const upgradePm = require('../dist/bin/lib/upgrade_pm.js');

  assert.strictEqual(CONFIG_DEFAULTS.migrate_time_budget_seconds, 1800);
  assert.strictEqual(CONFIG_DEFAULTS.install_timeout_ms, 3_600_000);
  assert.strictEqual(CONFIG_DEFAULTS.install_build_migrate_timeout_ms, 3_600_000);

  assert.strictEqual(pathsMod.MIGRATION_TIMEOUT_MS, 1_800_000);
  assert.strictEqual(pathsMod.INSTALLER_TIMEOUT_MS, 3_600_000);
  assert.strictEqual(pathsMod.INSTALL_BUILD_MIGRATE_TIMEOUT_MS, 3_600_000);
  assert.strictEqual(upgradePm.PM_FETCH_TIMEOUT_MS, 3_600_000);

  assert.ok(upgradePm.buildResilientPmInstallArgs('pnpm', 'konoha-mcp@latest').includes('--fetch-timeout=3600000'));
  assert.ok(upgradePm.buildResilientPmInstallArgs('npm', 'konoha-mcp@latest').includes('--fetch-timeout=3600000'));
  assert.ok(upgradePm.buildResilientPmInstallArgs('yarn', 'konoha-mcp@latest').includes('3600000'));

  const toolsSrc = readRepoFile('packages/domain/src/code_intel/tools.ts');
  assert.match(toolsSrc, /DEFAULT_CODE_INDEX_EMBED_TIMEOUT_MS\s*=\s*FIXED_EMBED_TIMEOUT_MS/);
  assert.doesNotMatch(toolsSrc, /DEFAULT_CODE_INDEX_EMBED_TIMEOUT_MS\s*=\s*45_000/);

  const backfillSrc = readRepoFile('packages/kernel/src/vector_backfill.ts');
  assert.match(backfillSrc, /maxTimeSeconds\s*=\s*FIXED_EMBED_TIMEOUT_SECONDS/);
  assert.doesNotMatch(backfillSrc, /maxTimeSeconds\s*=\s*180\.0/);

  const migrateSrc = readRepoFile('packages/domain/src/migrate.ts');
  assert.match(migrateSrc, /FIXED_MIGRATE_TIMEOUT_SECONDS/);
  assert.doesNotMatch(migrateSrc, /timeBudget\s*\|\|\s*180\.0/);

  const initSrc = readRepoFile('bin/commands/init.ts');
  assert.match(initSrc, /safeTimeoutMs:\s*MIGRATION_TIMEOUT_MS/);

  for (const rel of ['src/deploy_installer.ts', 'src/forma_installer.ts', 'src/rtk_installer.ts', 'bin/commands/upgrade.ts']) {
    const src = readRepoFile(rel);
    assert.ok(src.includes('FIXED_INSTALLER_TIMEOUT_MS') || src.includes('INSTALLER_TIMEOUT_MS'), `${rel} must use FIXED_INSTALLER_TIMEOUT_MS / INSTALLER_TIMEOUT_MS`);
    assert.doesNotMatch(src, /1800000/, `${rel} must not retain stale 1800000 installer timeout`);
  }
  assert.match(readRepoFile('scripts/install.sh'), /KONOHA_FETCH_TIMEOUT_MS:-3600000/);
  assert.match(readRepoFile('scripts/install.ps1'), /'3600000'/);

  const agentsMd = readRepoFile('AGENTS.md');
  assert.match(agentsMd, /1800\s*s/);
  assert.match(agentsMd, /3600\s*s/);
  const archMd = readRepoFile('docs/ARCHITECTURE.md');
  assert.match(archMd, /Embed \(`1800 s`/);
  assert.match(archMd, /Migrate \(`1800 s`/);
  assert.match(archMd, /Installer \(`3600 s`/);
  console.log('  PASS source wiring, config defaults, scripts, and permanent doc invariants verified');
}

async function testRuntimeTimeoutHandlingMessages(): Promise<void> {
  console.log('\n=== 3. Runtime Timeout Handling Output (Embed, Migrate, Installer) ===');
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-fixed-timeouts-'));
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    KONOHA_HOME: process.env.KONOHA_HOME,
    KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
    KONOHA_SEMANTIC_SEARCH: process.env.KONOHA_SEMANTIC_SEARCH,
    KONOHA_ALLOWED_ROOTS: process.env.KONOHA_ALLOWED_ROOTS
  };
  const kernel = require('@konoha/kernel');

  try {
    process.env.HOME = tmpBase;
    process.env.USERPROFILE = tmpBase;
    process.env.KONOHA_HOME = path.join(tmpBase, '.konoha');
    process.env.KONOHA_DB_PATH = path.join(tmpBase, '.konoha', 'konoha.db');
    process.env.KONOHA_ALLOWED_ROOTS = tmpBase;
    process.env.KONOHA_SEMANTIC_SEARCH = '1';

    const db = require('../dist/src/db');
    const conn = db.getConnection(process.env.KONOHA_DB_PATH, false);
    db.setupSchema(conn);
    conn.close();

    // 3a. code_index_async embed budget exhaustion returns timeout_handling + semantic_skipped
    const repoDir = path.join(tmpBase, 'embed-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    for (let i = 0; i < 10; i++) {
      fs.writeFileSync(path.join(repoDir, `f_${i}.js`), `export function fn_${i}(x) { return x + ${i}; }\n`, 'utf8');
    }
    await kernel.resetPipelinesForTest();
    kernel._EMBED_CACHE.clear();
    const slowSession = {
      tokenizer: (batch: string[]) => ({ _len: batch.length }),
      model: Object.assign(
        () => new Promise((resolve) => setTimeout(() => {
          const data = new Float32Array(384).fill(0.1);
          resolve({ last_hidden_state: { slice: () => ({ data, dims: [1, 384], normalize: () => ({ data, dims: [1, 384] }) }) } });
        }, 60)),
        { dispose: async () => {} }
      ),
      repo: kernel.EMBED_MODEL_REPO,
      cacheDir: null,
      resolvedCacheDir: null,
      cacheLayout: 'test',
      offline: true
    };
    kernel.vectorPipeline.setEmbedPipelineForTest(slowSession);
    const codeTools = require('../dist/src/code_intel/tools');
    const idxRes = await codeTools.code_index_async({ root: repoDir, embed: true, timeout_ms: 3100 });
    assert.strictEqual(idxRes.status, 'fresh');
    assert.match(String(idxRes.semantic_skipped || ''), /budget/i);
    assert.match(String(idxRes.timeout_handling || ''), /code_index\(\{ root, embed: true \}\)/);

    // 3b. vector_backfill emits timeoutHandling on budget truncation
    const bfConn = db.getConnection(path.join(tmpBase, 'backfill.db'), false);
    db.setupSchema(bfConn);
    for (let i = 0; i < 6; i++) {
      bfConn.prepare('INSERT INTO skills (name, skill_name, type, content) VALUES (?, ?, ?, ?)')
        .run(`s-${i}`, `s-${i}`, 'skill', `# Skill ${i}\nContent ${i}-A.\n\n# Part B\nContent ${i}-B.`);
    }
    const bfEvents: Array<{ stage: string; timeoutHandling?: string }> = [];
    await kernel.backfillAllEmbeddings(bfConn, false, 0.08, (p: { stage: string; timeoutHandling?: string }) => bfEvents.push(p));
    bfConn.close();
    const budgetEvt = bfEvents.find((e) => e.stage === 'time budget reached');
    if (!budgetEvt || typeof budgetEvt.timeoutHandling !== 'string') {
      throw new Error('backfillAllEmbeddings must attach timeoutHandling when budget reached');
    }
    assert.match(budgetEvt.timeoutHandling, /konoha migrate --rebuild-embeddings/);

    // 3c. migrate.runMigration returns timedOut + timeoutHandling when time budget defers skills
    await kernel.resetPipelinesForTest();
    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    const skillsDir = path.join(tmpBase, 'skills');
    for (const s of ['alpha-skill', 'beta-skill', 'gamma-skill']) {
      fs.mkdirSync(path.join(skillsDir, s), { recursive: true });
      fs.writeFileSync(path.join(skillsDir, s, 'SKILL.md'), `---\nname: ${s}\n---\n# ${s}\nBody.\n`, 'utf8');
    }
    const migrateMod = require('../dist/src/migrate');
    const migRes = await migrateMod.runMigration({
      skillsDir,
      dbPath: path.join(tmpBase, 'mig-timeout.db'),
      skipEmbeddings: true,
      timeBudgetSeconds: 0.0001
    });
    assert.strictEqual(migRes.ok, true);
    assert.strictEqual(migRes.timedOut, true);
    assert.match(String(migRes.timeoutHandling || ''), /konoha migrate --rebuild-embeddings/);

    // 3d. Installer timeout formatting (forma_installer + upgrade_pm_error)
    const { ensureFormaInstalled } = require('../dist/src/forma_installer.js');
    const { formatUpgradeTimeoutHandling, isPackageManagerTimeout } = require('../dist/bin/lib/upgrade_pm_error.js');
    const formaPrefix = path.join(tmpBase, 'forma-prefix');
    const slowBin = path.join(tmpBase, process.platform === 'win32' ? 'slow_npm.cmd' : 'slow_npm.sh');
    if (process.platform === 'win32') {
      fs.writeFileSync(slowBin, '@echo off\nping -n 3 127.0.0.1 >nul\n', 'utf8');
    } else {
      fs.writeFileSync(slowBin, '#!/bin/sh\nsleep 2\n', { mode: 0o755 });
    }
    const formaFail = ensureFormaInstalled(true, { prefixDir: formaPrefix, npmBin: slowBin, timeoutMs: 80 });
    assert.strictEqual(formaFail.ok, false);
    assert.match(String(formaFail.error || ''), /KONOHA_SKIP_FORMA_INSTALL=1/);
    assert.strictEqual(isPackageManagerTimeout({ signal: 'SIGTERM' }), true);
    assert.match(formatUpgradeTimeoutHandling('ETIMEDOUT'), /3600s/);
    assert.match(formatUpgradeTimeoutHandling('ETIMEDOUT'), /--fetch-timeout=3600000/);

    console.log('  PASS runtime timeout handling verified for embed, backfill, migrate, and installer');
  } finally {
    await kernel.resetPipelinesForTest();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSyncWithRetry(tmpBase, { recursive: true, force: true });
  }
}

async function run(): Promise<void> {
  console.log('Running test_fixed_operation_timeouts...');
  testPrimitiveConstantsAndHelpers();
  testConfigPathsAndSourceWiring();
  await testRuntimeTimeoutHandlingMessages();
  console.log('\nAll test_fixed_operation_timeouts checks passed!');
}

run().catch((err) => {
  console.error('test_fixed_operation_timeouts failed:', err);
  process.exit(1);
});
