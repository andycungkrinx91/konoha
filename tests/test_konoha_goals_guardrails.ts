// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

/**
 * tests/test_konoha_goals_guardrails.ts — Permanent CI guardrails for all Konoha goals:
 *   1. Router/dispatch cold-start & module isolation (no eager @konoha/domain barrel or vector_pipeline)
 *   2. Cross-client quota anti-bloat (Q1 duplicate mirror cleanup, Q2 prompt hygiene, Q3 Gate 1 <= 300 char compaction)
 *   3. Cognitive, orchestration, security & reliability invariants (Anti-Lost-in-the-Middle,
 *      i-have-adhd, ASD-STE100, @advisor <= 8192, fixed 1800s/3600s timeouts, 8-client Vault parity).
 */

const test = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

test('router cold require and read_file_head dispatch keep @konoha/domain barrel and vector_pipeline off require.cache', () => {
  const probeScript = `
    const path = require('node:path');
    const t0 = process.hrtime.bigint();
    const router = require('./dist/src/file_tools_router');
    const requireMs = Number(process.hrtime.bigint() - t0) / 1e6;

    const domainBarrel = require.resolve('./packages/domain/dist/index.js');
    const vectorPipeline = require.resolve('./packages/kernel/dist/vector_pipeline.js');
    const cryptoVault = require.resolve('./packages/kernel/dist/crypto_vault.js');
    const sqliteDriver = require.resolve('./packages/kernel/dist/sqlite_driver.js');

    const loadedOnRequire = {
      domainBarrel: Boolean(require.cache[domainBarrel]),
      vectorPipeline: Boolean(require.cache[vectorPipeline]),
      cryptoVault: Boolean(require.cache[cryptoVault]),
      sqliteDriver: Boolean(require.cache[sqliteDriver])
    };

    const warmup = router.dispatchTool('read_file_head', { path: 'README.md', max_lines: 50 });
    assert.ok(warmup && typeof warmup.text === 'string' && !warmup.isError, 'warmup read_file_head must succeed');

    const t1 = process.hrtime.bigint();
    let ok = 0;
    for (let i = 0; i < 100; i++) {
      const res = router.dispatchTool('read_file_head', { path: 'README.md', max_lines: 50 });
      if (res && typeof res.text === 'string' && !res.isError) ok++;
    }
    const dispatchMs = Number(process.hrtime.bigint() - t1) / 1e6;

    const loadedAfterHead = {
      domainBarrel: Boolean(require.cache[domainBarrel]),
      vectorPipeline: Boolean(require.cache[vectorPipeline]),
      cryptoVault: Boolean(require.cache[cryptoVault]),
      sqliteDriver: Boolean(require.cache[sqliteDriver])
    };

    process.stdout.write(JSON.stringify({
      requireMs,
      dispatchPerCallMs: dispatchMs / 100,
      ok,
      loadedOnRequire,
      loadedAfterHead
    }));
  `;

  const raw = execFileSync(process.execPath, ['-e', probeScript], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000
  });
  const parsed = JSON.parse(raw) as {
    requireMs: number;
    dispatchPerCallMs: number;
    ok: number;
    loadedOnRequire: Record<string, boolean>;
    loadedAfterHead: Record<string, boolean>;
  };

  assert.equal(parsed.ok, 100, 'read_file_head must succeed on all 100 iterations');
  assert.deepEqual(
    parsed.loadedOnRequire,
    { domainBarrel: false, vectorPipeline: false, cryptoVault: false, sqliteDriver: false },
    'Requiring file_tools_router must not load heavy domain barrel or kernel SQLite/ONNX/vault modules'
  );
  assert.deepEqual(
    parsed.loadedAfterHead,
    { domainBarrel: false, vectorPipeline: false, cryptoVault: false, sqliteDriver: false },
    'Dispatching read_file_head must not load @konoha/domain barrel or kernel SQLite/ONNX/vault modules'
  );
  assert.ok(parsed.dispatchPerCallMs < 15, `read_file_head warm dispatch (${parsed.dispatchPerCallMs.toFixed(2)} ms) exceeded 15 ms guard`);
  console.log(
    `  ✓ router isolation verified (require=${parsed.requireMs.toFixed(2)} ms, read_file_head=${parsed.dispatchPerCallMs.toFixed(2)} ms/call)`
  );
});

test('prepareToolCall fast-path preserves all genin_guard restrictions', () => {
  const router = require(path.join(ROOT, 'dist', 'src', 'file_tools_router'));
  const geninGuard = require(path.join(ROOT, 'dist', 'src', 'mcp', 'genin_guard'));

  const blockedTools = [...geninGuard.GENIN_BLOCKED_TOOLS, ...geninGuard.ADVISOR_EXTRA_BLOCKED_TOOLS, 'code_index'];
  for (const tool of blockedTools) {
    if (tool === 'aislop_fix' || tool === 'aislop_baseline') continue;
    const prepared = router.prepareToolCall(tool, { agent: 'genin' });
    if (geninGuard.GENIN_BLOCKED_TOOLS.includes(tool)) {
      assert.ok(prepared.error && /strict read-only mode/i.test(prepared.error), `genin must stay blocked for ${tool}`);
    }
  }
  const advisorBlocked = router.prepareToolCall('sannin', { agent: 'advisor', prompt: 'test' });
  assert.ok(advisorBlocked.error && /strict read-only mode/i.test(advisorBlocked.error), 'advisor must stay blocked for sannin');

  const allowedHead = router.prepareToolCall('read_file_head', { agent: 'genin', path: 'README.md' });
  assert.equal(allowedHead.error, null, 'read_file_head must remain allowed for genin even with agent arg');
  const unknownArgHead = router.prepareToolCall('read_file_head', { agent: 'genin', path: 'README.md', bogus_arg: 1 });
  assert.ok(unknownArgHead.error && /Unknown argument/i.test(unknownArgHead.error), 'schema validation must still reject unknown args');
});

test('Q3: Gate 1 compacts > 300-char plans with plan_path across all 8 clients without 4x bloat', () => {
  const { buildGate1Prompt } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'workflow_gates'));
  const { GATE1_COMPACT_PLAN_THRESHOLD } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'gate_payload'));
  assert.equal(GATE1_COMPACT_PLAN_THRESHOLD, 300, 'GATE1_COMPACT_PLAN_THRESHOLD must stay locked at 300 chars');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-goals-q3-'));
  try {
    const tasks = [
      { id: 't1', agent: 'anbu', task: 'Patch router lazy loading and verify benchmark recovery', status: 'pending' },
      { id: 't2', agent: 'kage', task: 'Audit final delivery confidence and anti-slop gate', status: 'pending' }
    ];
    const plan420 = [
      '# P7 Execution Plan',
      '',
      '## Phase 1 Latency & Quota',
      '- [anbu] (t1) Add subpath exports in packages/domain/package.json and lazy-load kernel helpers.',
      '- [anbu] (t1b) Strip duplicate global rule mirrors from ~/.gemini/config/* and CODEX.md.',
      '',
      '## Phase 2 Verification',
      '- [kage] (t2) Run typecheck, lint, layer enforcement, context budget checks, and confidence gate.'
    ].join('\n');
    assert.ok(plan420.length > 300 && plan420.length < 1200, `Fixture plan (${plan420.length} chars) must test the 301-1199 char band`);

    const clients = ['antigravity', 'omp', 'claudecode', 'codex', 'cursor', 'opencode', 'pi', 'commandcode'];
    for (const client of clients) {
      const cDir = path.join(tmpDir, client);
      fs.mkdirSync(cDir, { recursive: true });
      const raw = buildGate1Prompt({ tasks, plan: plan420 }, cDir, `q3_${client}`, plan420, { client });
      const bytes = Buffer.byteLength(raw, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, any>;

      assert.ok(bytes <= 4500, `${client} Gate 1 envelope (${bytes} B) exceeded 4500 B budget`);
      assert.equal(parsed.plan, undefined, `${client} must omit top-level plan when compacted`);
      assert.equal(parsed.plan_sections, undefined, `${client} must omit top-level plan_sections when compacted`);
      assert.ok(
        Array.isArray(parsed.tasks) && parsed.tasks.every((t: Record<string, unknown>) => t.task === undefined && t.content === undefined),
        `${client} must compact top-level tasks without duplicating task prose when compacted`
      );
      assert.ok(typeof parsed.plan_path === 'string' && fs.existsSync(parsed.plan_path), `${client} must persist plan_path`);
      assert.ok(
        parsed.interactive_prompt && typeof parsed.interactive_prompt.plan === 'string' && parsed.interactive_prompt.plan.length <= 120,
        `${client} interactive_prompt.plan must be compacted`
      );
      assert.ok(Array.isArray(parsed.todos) && parsed.todos.length === 2, `${client} todos must stay intact`);
    }
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('Q1: Antigravity and Codex setup eliminate duplicate global rule mirrors while preserving user prose', () => {
  const { ensureAntigravitySetup } = require(path.join(ROOT, 'dist', 'src', 'antigravity_manager'));
  const { deployCodexRules } = require(path.join(ROOT, 'dist', 'src', 'codex_manager'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-goals-q1-'));
  const simHome = path.join(tmpDir, 'home');
  const simKonohaHome = path.join(tmpDir, '.konoha');
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const prevKonohaHome = process.env.KONOHA_HOME;

  try {
    process.env.HOME = simHome;
    process.env.USERPROFILE = simHome;
    process.env.KONOHA_HOME = simKonohaHome;

    fs.mkdirSync(path.join(simHome, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(simHome, '.gemini', 'config', 'GEMINI.md'),
      '# User Custom Gemini Note\nKeep me intact.\n<!-- KONOHA-START -->\nstale duplicate\n<!-- KONOHA-END -->\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(simHome, '.gemini', 'config', 'AGENTS.md'),
      '<!-- KONOHA-START -->\nstale duplicate\n<!-- KONOHA-END -->\n',
      'utf8'
    );

    ensureAntigravitySetup({
      home: simHome,
      konohaHome: simKonohaHome,
      silent: true,
      skipExtensionInstall: true,
      skipRtkInstall: true
    });

    const canonicalGemini = fs.readFileSync(path.join(simHome, '.gemini', 'GEMINI.md'), 'utf8');
    const canonicalAgents = fs.readFileSync(path.join(simHome, '.agents', 'AGENTS.md'), 'utf8');
    const legacyConfigGemini = fs.readFileSync(path.join(simHome, '.gemini', 'config', 'GEMINI.md'), 'utf8');
    const legacyConfigAgents = fs.readFileSync(path.join(simHome, '.gemini', 'config', 'AGENTS.md'), 'utf8');

    assert.equal((canonicalGemini.match(/<!-- KONOHA-CONTRACT-START -->/g) || []).length, 1);
    assert.equal((canonicalAgents.match(/<!-- KONOHA-CONTRACT-START -->/g) || []).length, 1);
    assert.ok(legacyConfigGemini.includes('# User Custom Gemini Note'), 'user prose in ~/.gemini/config/GEMINI.md must survive');
    assert.ok(!legacyConfigGemini.includes('KONOHA-START') && !legacyConfigGemini.includes('KONOHA-CONTRACT-START'));
    assert.ok(!legacyConfigAgents.includes('KONOHA-START') && !legacyConfigAgents.includes('KONOHA-CONTRACT-START'));

    deployCodexRules({ home: simHome, konohaHome: simKonohaHome, silent: true });
    const codexMd = fs.readFileSync(path.join(simHome, '.codex', 'CODEX.md'), 'utf8');
    assert.ok(!codexMd.includes('KONOHA-CONTRACT-START'), '~/.codex/CODEX.md must not carry duplicate contract block');
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile;
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME; else process.env.KONOHA_HOME = prevKonohaHome;
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('Cognitive, orchestration, timeout, Vault parity, and maintenance goal guardrails stay locked', () => {
  const { slicePreservingHeadMiddleTail } = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js'));
  const longText = `${'HEAD '.repeat(120)}${'MIDDLE '.repeat(120)}${'TAIL '.repeat(120)}`;
  const sliced = slicePreservingHeadMiddleTail(longText, 300, { markerLabel: 'plan-ref' });
  assert.ok(sliced.includes('[plan-ref:middle-anchor]'), 'Anti-Lost-in-the-Middle guard must preserve middle anchor');
  assert.ok(sliced.includes('[plan-ref:tail-anchor]'), 'Anti-Lost-in-the-Middle guard must preserve tail anchor');

  const discipline = require(path.join(ROOT, 'dist', 'src', 'mcp', 'discipline_contract'));
  const contractText = discipline.buildDisciplineContract();
  for (const marker of ['ASD-STE100', 'Step X of Y', 'Cap lists at 5', 'Lead with next runnable action', 'Surgical Bugfix Rule']) {
    assert.ok(contractText.includes(marker), `discipline_contract must retain "${marker}"`);
  }

  const timeouts = require(path.join(ROOT, 'packages', 'primitives', 'dist', 'index.js'));
  assert.equal(timeouts.FIXED_EMBED_TIMEOUT_SECONDS, 1800);
  assert.equal(timeouts.FIXED_MIGRATE_TIMEOUT_SECONDS, 1800);
  assert.equal(timeouts.FIXED_INSTALLER_TIMEOUT_SECONDS, 3600);
  assert.equal(timeouts.VAULT_HARNESS_CLIENTS.length, 8);

  const { MAX_ADVISOR_TURN_TOKENS } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'advisor_monitor'));
  assert.equal(MAX_ADVISOR_TURN_TOKENS, 8192, '@advisor per-turn ceiling must remain 8192 tokens');

  const invariantsDoc = fs.readFileSync(path.join(ROOT, '.agents', 'dev-skills', 'konoha-maintenance', 'references', 'invariants.md'), 'utf8');
  for (const anchor of [
    'Anti-Lost-in-the-Middle',
    'ASD-STE100',
    'i-have-adhd',
    'GATE1_COMPACT_PLAN_THRESHOLD',
    '@konoha/domain/file_tools/*',
    '32,000 B',
    '8,192'
  ]) {
    assert.ok(invariantsDoc.includes(anchor), `invariants.md must permanently guard "${anchor}"`);
  }
});
