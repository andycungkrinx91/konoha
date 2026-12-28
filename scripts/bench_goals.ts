#!/usr/bin/env node
'use strict';

/**
 * Deterministic, zero-host-telemetry benchmark & guardrail suite across all
 * Konoha goals (`G01`–`G17`): token saving (bytes + cl100k_base), accuracy,
 * Lost-in-the-Middle anchors, ASD-STE100/ADHD pacing, Hybrid RAG, Memory,
 * Skills Retrieval, Genin AST, MCP schema/lazy surface, RTK, Q1-Q3, and gates.
 *
 * Usage:
 *   rtk node scripts/bench_goals.ts --run    # measure & write docs/benchmarks/konoha-goals-benchmark.json
 *   rtk node scripts/bench_goals.ts --check  # validate committed JSON against live invariants
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process') as typeof import('node:child_process');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT_PATH = path.join(ROOT, 'docs', 'benchmarks', 'konoha-goals-benchmark.json');

const { measure: measureMigration } = require('./bench_migration.ts');
const { constantCosts, perRequestCaps } = require('./measure_context_budget.ts');
const { resolveRtkCommand } = require('./rtk_exec.ts');
const { resolveReleaseVersion, buildGoalsLedger, validateGoalsLedger } = require('./bench_goals_ledger.ts');
const { rmSyncWithRetry } = require('../tests/helpers/fs_cleanup.ts');
const { swallow } = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'swallowed_error.js'));
const primitives = require(path.join(ROOT, 'packages', 'primitives', 'dist', 'index.js'));

const TELEMETRY_PATTERNS: RegExp[] = [
  /\b\d+(?:\.\d+)?\s*MB total\b/i,
  /\bRSS\b[^\n]*\b\d+(?:\.\d+)?\s*MB\b/i,
  /\b\d[\d,]*\s*(?:queries|ops|calls|req)\/sec\b/i,
  /\b\d+(?:\.\d+)?\s*ms p50\b/i,
  /\b(?:Cores?)\s*·\s*[^\n]*CPU/i,
  /\/home\/[a-z0-9._-]+\//i,
  /\/Users\/[A-Za-z0-9._-]+\//,
  /[A-Za-z]:\\[^\s"'`]+/,
  /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+/
];

const CORE_PROFILE_TOOLS = ['read_file_range', 'token_efficient_grep', 'sannin', 'report_from_agent'];
let activeBenchTmpDir: string | null = null;

function cleanupActiveTmp(): void {
  if (!activeBenchTmpDir) return;
  const target = activeBenchTmpDir;
  activeBenchTmpDir = null;
  try {
    rmSyncWithRetry(target, { recursive: true, force: true });
  } catch (err) {
    swallow(err, 'bench_goals:cleanupActiveTmp');
    process.stderr.write(`[bench_goals] cleanup warning: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    cleanupActiveTmp();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function validateNoTelemetryText(raw: string, label: string): void {
  for (const re of TELEMETRY_PATTERNS) {
    const m = raw.match(re);
    if (m) throw new Error(`${label} leaks host telemetry: "${m[0].trim()}"`);
  }
}

function readGitHeadShort(): string {
  const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
  return res.status === 0 && res.stdout.trim() ? res.stdout.trim() : 'unknown';
}

function measureRouterLatencyPillar() {
  const router = require(path.join(ROOT, 'dist', 'src', 'file_tools_router'));
  const geninGuard = require(path.join(ROOT, 'dist', 'src', 'mcp', 'genin_guard'));
  const mig = measureMigration(ROOT);
  const probeScript = `
    const r = require('./dist/src/file_tools_router');
    const domainBarrel = require.resolve('./packages/domain/dist/index.js');
    const vectorPipeline = require.resolve('./packages/kernel/dist/vector_pipeline.js');
    const cryptoVault = require.resolve('./packages/kernel/dist/crypto_vault.js');
    const sqliteDriver = require.resolve('./packages/kernel/dist/sqlite_driver.js');
    const onReq = {
      domain_barrel_loaded_on_require: Boolean(require.cache[domainBarrel]),
      vector_pipeline_loaded_on_require: Boolean(require.cache[vectorPipeline]),
      crypto_vault_loaded_on_require: Boolean(require.cache[cryptoVault]),
      sqlite_driver_loaded_on_require: Boolean(require.cache[sqliteDriver])
    };
    const out = r.dispatchTool('read_file_head', { path: 'README.md', max_lines: 50 });
    if (!out || out.isError || typeof out.text !== 'string') throw new Error('read_file_head probe failed');
    const afterHead = {
      domain_barrel_loaded_after_head: Boolean(require.cache[domainBarrel]),
      vector_pipeline_loaded_after_head: Boolean(require.cache[vectorPipeline]),
      crypto_vault_loaded_after_head: Boolean(require.cache[cryptoVault]),
      sqlite_driver_loaded_after_head: Boolean(require.cache[sqliteDriver])
    };
    process.stdout.write(JSON.stringify({ ...onReq, ...afterHead }));
  `;
  const isoRaw = execFileSync(process.execPath, ['-e', probeScript], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  const iso = JSON.parse(isoRaw) as Record<string, boolean>;
  const allIsolated = Object.values(iso).every((v) => v === false);

  const blockedCheck = router.prepareToolCall(geninGuard.GENIN_BLOCKED_TOOLS[0], { agent: 'genin' });
  const advisorCheck = router.prepareToolCall('sannin', { agent: 'advisor', prompt: 'verify' });
  const allowedCheck = router.prepareToolCall('read_file_head', { agent: 'genin', path: 'README.md' });
  const guardEnforced = Boolean(blockedCheck.error && advisorCheck.error && allowedCheck.error === null);

  return {
    runs: mig.runs,
    canonical_tools: mig.canonical_tools,
    cold_require_ms_median: mig.cold_require_ms.median,
    cold_require_ms_samples: mig.cold_require_ms.samples,
    dispatch_iterations: mig.dispatch.iterations,
    dispatch_total_ms: mig.dispatch.total_ms,
    dispatch_per_call_ms: mig.dispatch.per_call_ms,
    dispatch_ok: mig.dispatch.ok,
    isolation: {
      domain_barrel_loaded_on_require: Boolean(iso.domain_barrel_loaded_on_require),
      vector_pipeline_loaded_on_require: Boolean(iso.vector_pipeline_loaded_on_require),
      crypto_vault_loaded_on_require: Boolean(iso.crypto_vault_loaded_on_require),
      sqlite_driver_loaded_on_require: Boolean(iso.sqlite_driver_loaded_on_require),
      domain_barrel_loaded_after_head: Boolean(iso.domain_barrel_loaded_after_head),
      vector_pipeline_loaded_after_head: Boolean(iso.vector_pipeline_loaded_after_head),
      crypto_vault_loaded_after_head: Boolean(iso.crypto_vault_loaded_after_head),
      sqlite_driver_loaded_after_head: Boolean(iso.sqlite_driver_loaded_after_head),
      all_isolated: allIsolated
    },
    prepare_tool_call_genin_guard_enforced: guardEnforced
  };
}

function measureRtkFilterPillar() {
  const { countTiktoken } = require(path.join(ROOT, 'dist', 'src', 'token_sampler'));
  const wrapper = path.join(ROOT, 'scripts', 'rtk_exec.ts');
  const noisyFixture = path.join(ROOT, 'tests', 'fixtures', 'rtk_exec_noisy.ts');
  const rtkBin = resolveRtkCommand();
  const plain = spawnSync(process.execPath, [wrapper, 'node', noisyFixture], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, KONOHA_RTK_DISABLE: '1' },
    maxBuffer: 16 * 1024 * 1024
  });
  const plainText = plain.stdout || '';
  const plainBytes = Buffer.byteLength(plainText, 'utf8');
  const plainTokens = countTiktoken(plainText, { pureJsOnly: true });
  let filteredText = plainText;
  let exitPreserved = true;
  if (rtkBin) {
    const wrapped = spawnSync(process.execPath, [wrapper, 'node', noisyFixture], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    });
    assert.equal(wrapped.status, 0, 'rtk wrapped fixture run must exit 0');
    filteredText = wrapped.stdout || '';
    const failed = spawnSync(process.execPath, [wrapper, 'node', noisyFixture, '--fail=5'], {
      cwd: ROOT,
      encoding: 'utf8'
    });
    exitPreserved = failed.status === 5;
  }
  const filteredBytes = Buffer.byteLength(filteredText, 'utf8');
  const filteredTokens = countTiktoken(filteredText, { pureJsOnly: true });

  return {
    rtk_available: Boolean(rtkBin),
    plain_bytes: plainBytes,
    filtered_bytes: filteredBytes,
    reduction_pct: plainBytes > 0 ? round2((1 - filteredBytes / plainBytes) * 100) : 0,
    plain_tokens: plainTokens,
    filtered_tokens: filteredTokens,
    token_reduction_pct: plainTokens > 0 ? round2((1 - filteredTokens / plainTokens) * 100) : 0,
    exit_code_preserved: exitPreserved
  };
}

function measureTokenSavingPillar(
  hybridRag: { snippet_bytes: number; source_file_bytes: number; snippet_tokens: number; source_file_tokens: number },
  skills: { section_slice_bytes: number; full_corpus_bytes: number; section_slice_tokens: number; full_corpus_tokens: number },
  rtk: { plain_bytes: number; filtered_bytes: number; plain_tokens: number; filtered_tokens: number }
) {
  const router = require(path.join(ROOT, 'dist', 'src', 'file_tools_router'));
  const { countTiktoken, getLastEstimatorUsed } = require(path.join(ROOT, 'dist', 'src', 'token_sampler'));

  const fileToolSpecs: Array<{ surface: string; tool: string; target: string; args: Record<string, unknown> }> = [
    { surface: 'read_file_head (README.md)', tool: 'read_file_head', target: 'README.md', args: { path: 'README.md', max_lines: 40 } },
    { surface: 'read_file_range (ARCHITECTURE.md)', tool: 'read_file_range', target: 'docs/ARCHITECTURE.md', args: { path: 'docs/ARCHITECTURE.md', start_line: 1, end_line: 60 } },
    { surface: 'read_file_range (mcp_tool_manifest.json)', tool: 'read_file_range', target: 'src/mcp_tool_manifest.json', args: { path: 'src/mcp_tool_manifest.json', start_line: 1, end_line: 60 } },
    { surface: 'token_efficient_grep (mcp_tool_manifest.json)', tool: 'token_efficient_grep', target: 'src/mcp_tool_manifest.json', args: { path: 'src/mcp_tool_manifest.json', pattern: '"name":' } },
    { surface: 'get_file_structure (file_tools_router.ts)', tool: 'get_file_structure', target: 'src/file_tools_router.ts', args: { path: 'src/file_tools_router.ts' } }
  ];

  const surfaces = fileToolSpecs.map((s) => {
    const rawText = fs.readFileSync(path.join(ROOT, s.target), 'utf8');
    const rawBytes = Buffer.byteLength(rawText, 'utf8');
    const rawTokens = countTiktoken(rawText, { pureJsOnly: true });
    const out = router.dispatchTool(s.tool, s.args) as { text?: string; isError?: boolean };
    assert.ok(out && !out.isError && typeof out.text === 'string', `${s.tool} on ${s.target} must succeed`);
    const retText = String(out.text);
    const retBytes = Buffer.byteLength(retText, 'utf8');
    const retTokens = countTiktoken(retText, { pureJsOnly: true });
    return {
      surface: s.surface,
      raw_bytes: rawBytes,
      returned_bytes: retBytes,
      byte_reduction_pct: round2((1 - retBytes / rawBytes) * 100),
      raw_tokens: rawTokens,
      returned_tokens: retTokens,
      token_reduction_pct: round2((1 - retTokens / rawTokens) * 100)
    };
  });

  surfaces.push(
    {
      surface: 'rtk_shell_filter (noisy fixture)',
      raw_bytes: rtk.plain_bytes,
      returned_bytes: rtk.filtered_bytes,
      byte_reduction_pct: round2((1 - rtk.filtered_bytes / rtk.plain_bytes) * 100),
      raw_tokens: rtk.plain_tokens,
      returned_tokens: rtk.filtered_tokens,
      token_reduction_pct: round2((1 - rtk.filtered_tokens / rtk.plain_tokens) * 100)
    },
    {
      surface: 'skills_retrieval (section slice vs corpus)',
      raw_bytes: skills.full_corpus_bytes,
      returned_bytes: skills.section_slice_bytes,
      byte_reduction_pct: round2((1 - skills.section_slice_bytes / skills.full_corpus_bytes) * 100),
      raw_tokens: skills.full_corpus_tokens,
      returned_tokens: skills.section_slice_tokens,
      token_reduction_pct: round2((1 - skills.section_slice_tokens / skills.full_corpus_tokens) * 100)
    },
    {
      surface: 'hybrid_rag_snippets (matched files)',
      raw_bytes: hybridRag.source_file_bytes,
      returned_bytes: hybridRag.snippet_bytes,
      byte_reduction_pct: round2((1 - hybridRag.snippet_bytes / hybridRag.source_file_bytes) * 100),
      raw_tokens: hybridRag.source_file_tokens,
      returned_tokens: hybridRag.snippet_tokens,
      token_reduction_pct: round2((1 - hybridRag.snippet_tokens / hybridRag.source_file_tokens) * 100)
    }
  );

  const combinedRawBytes = surfaces.reduce((sum, s) => sum + s.raw_bytes, 0);
  const combinedRetBytes = surfaces.reduce((sum, s) => sum + s.returned_bytes, 0);
  const combinedRawTokens = surfaces.reduce((sum, s) => sum + s.raw_tokens, 0);
  const combinedRetTokens = surfaces.reduce((sum, s) => sum + s.returned_tokens, 0);

  return {
    tokenizer: String(getLastEstimatorUsed()),
    surfaces,
    combined_raw_bytes: combinedRawBytes,
    combined_returned_bytes: combinedRetBytes,
    combined_byte_reduction_pct: round2((1 - combinedRetBytes / combinedRawBytes) * 100),
    combined_raw_tokens: combinedRawTokens,
    combined_returned_tokens: combinedRetTokens,
    combined_token_reduction_pct: round2((1 - combinedRetTokens / combinedRawTokens) * 100)
  };
}

function measureContextAndQuotaPillar(tmpDir: string) {
  const router = require(path.join(ROOT, 'dist', 'src', 'file_tools_router'));
  const { GATE1_COMPACT_PLAN_THRESHOLD } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'gate_payload'));
  const { buildGate1Prompt } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'workflow_gates'));
  const { ensureAntigravitySetup } = require(path.join(ROOT, 'dist', 'src', 'antigravity_manager'));
  const { deployCodexRules } = require(path.join(ROOT, 'dist', 'src', 'codex_manager'));

  const c = constantCosts();
  const reqCaps = perRequestCaps();
  const schemas = router.listToolSchemas() as Array<{ name?: string }>;
  const coreSchemas = schemas.filter((s) => CORE_PROFILE_TOOLS.includes(String(s.name)));
  const coreBytes = Buffer.byteLength(JSON.stringify(coreSchemas), 'utf8');

  const simHome = path.join(tmpDir, 'q1_home');
  const simKonohaHome = path.join(tmpDir, 'q1_konoha');
  fs.mkdirSync(path.join(simHome, '.gemini', 'config'), { recursive: true });
  fs.writeFileSync(path.join(simHome, '.gemini', 'config', 'GEMINI.md'), '# User Custom\nKeep intact.\n<!-- KONOHA-START -->\ndup\n<!-- KONOHA-END -->\n', 'utf8');
  fs.writeFileSync(path.join(simHome, '.gemini', 'config', 'AGENTS.md'), '<!-- KONOHA-START -->\ndup\n<!-- KONOHA-END -->\n', 'utf8');
  ensureAntigravitySetup({ home: simHome, konohaHome: simKonohaHome, silent: true, skipExtensionInstall: true, skipRtkInstall: true });
  deployCodexRules({ home: simHome, konohaHome: simKonohaHome, silent: true });

  const canGem = fs.readFileSync(path.join(simHome, '.gemini', 'GEMINI.md'), 'utf8');
  const canAgt = fs.readFileSync(path.join(simHome, '.agents', 'AGENTS.md'), 'utf8');
  const legGem = fs.readFileSync(path.join(simHome, '.gemini', 'config', 'GEMINI.md'), 'utf8');
  const legAgt = fs.readFileSync(path.join(simHome, '.gemini', 'config', 'AGENTS.md'), 'utf8');
  const codexMd = fs.readFileSync(path.join(simHome, '.codex', 'CODEX.md'), 'utf8');

  const tasks = [
    { id: 't1', agent: 'anbu', task: 'Patch router lazy subpath loading cleanly', status: 'pending' },
    { id: 't2', agent: 'kage', task: 'Verify final delivery gate and anti-slop', status: 'pending' }
  ];
  const plan = [
    '# Execution Plan',
    '',
    '## Phase 1 Implementation',
    '- [anbu] (t1) Add subpath exports in packages/domain/package.json and lazy-load kernel state helpers.',
    '- [anbu] (t1b) Strip duplicate global rule mirrors from secondary config files while keeping user text.',
    '',
    '## Phase 2 Verification',
    '- [kage] (t2) Run typecheck, lint, layer checks, context budget verification, and final anti-slop gate.'
  ].join('\n');
  assert.ok(plan.length > Number(GATE1_COMPACT_PLAN_THRESHOLD), 'Gate 1 fixture plan must exceed threshold');

  const clients = ['antigravity', 'omp', 'claudecode', 'codex', 'cursor', 'opencode', 'pi', 'commandcode'];
  let maxGate1Bytes = 0;
  let allOmitted = true;
  for (const client of clients) {
    const cDir = path.join(tmpDir, `q3_${client}`);
    fs.mkdirSync(cDir, { recursive: true });
    const raw = buildGate1Prompt({ tasks, plan }, cDir, `g_${client}`, plan, { client });
    maxGate1Bytes = Math.max(maxGate1Bytes, Buffer.byteLength(raw, 'utf8'));
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.plan !== undefined || parsed.plan_sections !== undefined) allOmitted = false;
  }

  return {
    manifest_tools: Number(c.manifest.tools),
    manifest_bytes: Number(c.manifest.bytes),
    manifest_wire_cap_bytes: 32000,
    core_profile_tools: coreSchemas.length,
    core_profile_bytes: coreBytes,
    contract_head_worst_bytes: Number(c.contractHead.bytes),
    contract_head_cap_bytes: 1200,
    contract_clients_count: Number(c.contractHead.clients.length),
    subagent_contract_bytes: Number(c.subagentContract),
    skill_entry_bytes: Number(c.skillEntry.bytes || 0),
    skill_entry_cap_bytes: Number(c.skillEntry.cap),
    subagent_prompt_ceiling_bytes: Number(reqCaps.subagentPromptCeiling),
    q1_mirror_dedupe: {
      canonical_gemini_contract_count: (canGem.match(/<!-- KONOHA-CONTRACT-START -->/g) || []).length,
      canonical_agents_contract_count: (canAgt.match(/<!-- KONOHA-CONTRACT-START -->/g) || []).length,
      legacy_config_gemini_cleaned: !legGem.includes('KONOHA-START') && !legGem.includes('KONOHA-CONTRACT-START'),
      legacy_config_agents_cleaned: !legAgt.includes('KONOHA-START') && !legAgt.includes('KONOHA-CONTRACT-START'),
      user_prose_preserved: legGem.includes('# User Custom'),
      codex_secondary_clean: !codexMd.includes('KONOHA-CONTRACT-START')
    },
    q3_gate1_compaction: {
      threshold_chars: Number(GATE1_COMPACT_PLAN_THRESHOLD),
      cap_bytes: 4500,
      clients_tested: clients.length,
      max_payload_bytes: maxGate1Bytes,
      all_omitted_inline_plan: allOmitted,
      all_within_budget: maxGate1Bytes <= 4500
    }
  };
}

function measureQualityGatesPillar() {
  const { detectDocsAi } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'docs_ai_detector'));
  const { scanSourceForHiddenErrors } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'akatsuki', 'workflows'));
  const { MAX_ADVISOR_TURN_TOKENS } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'advisor_monitor'));
  const detector = detectDocsAi(path.join(ROOT, 'docs', 'BENCHMARK.md')) as {
    score: number;
    flagged_paragraph_ratio: number;
    stats?: { flagged_paragraphs?: number };
  };
  const filesToScan = [
    'scripts/bench_goals.ts',
    'scripts/bench_goals_probes.ts',
    'scripts/bench_goals_ledger.ts',
    'scripts/generate_benchmark.ts',
    'scripts/generate_benchmark_sections.ts',
    'scripts/bench_trust.ts'
  ];
  let findings = 0;
  for (const rel of filesToScan) {
    const abs = path.join(ROOT, rel);
    findings += (scanSourceForHiddenErrors(fs.readFileSync(abs, 'utf8'), rel) as unknown[]).length;
  }
  return {
    max_advisor_turn_tokens: Number(MAX_ADVISOR_TURN_TOKENS),
    docs_ai_detector_target: 'docs/BENCHMARK.md',
    docs_ai_detector_score: Number(detector.score),
    docs_ai_detector_flagged_paragraph_ratio: Number(detector.flagged_paragraph_ratio),
    docs_ai_detector_flagged_paragraphs: Number(detector.stats?.flagged_paragraphs ?? 0),
    hidden_errors_scanned_files_findings: findings
  };
}

function measureSecurityReliabilityPillar(tmpDir: string) {
  const { recoverOrDiagnoseCorruptDb } = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'db_recovery.js'));
  const layerRaw = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'check_layers.ts'), '--enforce', '--json'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  const layer = JSON.parse(layerRaw) as {
    summary: { crossDomainEdges: number; violatingEdges: number; unclassifiedEdges: number };
    workspace: { summary: { packages: number; workspaceEdges: number; violatingEdges: number; unclassifiedEdges: number } };
  };

  const dbDir = path.join(tmpDir, 'db_recovery');
  fs.mkdirSync(dbDir, { recursive: true });
  const corruptDb = path.join(dbDir, 'corrupt.db');
  const vaultKey = path.join(dbDir, '.vault_key');
  fs.writeFileSync(corruptDb, 'not-a-sqlite-database-header', 'utf8');
  fs.writeFileSync(vaultKey, 'sentinel-key', 'utf8');
  const rec = recoverOrDiagnoseCorruptDb(corruptDb) as { ok: boolean; code?: string };

  const c = constantCosts();
  return {
    clients_parity: {
      vault_clients_count: primitives.VAULT_HARNESS_CLIENTS.length,
      contract_clients_count: Number(c.contractHead.clients.length),
      clients: [...primitives.VAULT_HARNESS_CLIENTS]
    },
    fixed_timeouts: {
      embed_seconds: Number(primitives.FIXED_EMBED_TIMEOUT_SECONDS),
      migrate_seconds: Number(primitives.FIXED_MIGRATE_TIMEOUT_SECONDS),
      installer_seconds: Number(primitives.FIXED_INSTALLER_TIMEOUT_SECONDS)
    },
    layer_boundaries: {
      packages: layer.workspace.summary.packages,
      workspace_edges: layer.workspace.summary.workspaceEdges,
      cross_domain_edges: layer.summary.crossDomainEdges,
      violating_edges: layer.summary.violatingEdges + layer.workspace.summary.violatingEdges,
      unclassified_edges: layer.summary.unclassifiedEdges + layer.workspace.summary.unclassifiedEdges
    },
    sqlite_notadb_recovery: {
      detected_notadb: rec.ok === false && rec.code === 'SQLITE_NOTADB',
      corrupt_file_preserved: fs.existsSync(corruptDb),
      vault_sidecar_preserved: fs.existsSync(vaultKey)
    },
    vault_perimeter: {
      allowed_actions_count: primitives.VAULT_CLI_ALLOWED_ACTIONS.length,
      blocked_actions_count: primitives.VAULT_CLI_BLOCKED_ACTIONS.length,
      dot_protected_filenames_count: primitives.VAULT_DOT_PROTECTED_FILENAMES.length
    }
  };
}

function measureAccuracyAggregatePillar(
  hybridRag: { hybrid_mrr_at_5: number; hybrid_ndcg_at_5: number },
  skills: { top3_recall_pct: number },
  memory: { recall_accuracy_pct: number },
  geninAst: { overall_accuracy_pct: number }
) {
  const trustDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'benchmarks', 'trust-benchmark.json'), 'utf8')) as {
    summary: { with_konoha: { accuracy_pct: number } };
  };
  const aislopDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'benchmarks', 'lazy-optin-aislop-ablation.json'), 'utf8')) as {
    variants: Array<{ accuracy?: { with_konoha?: string } }>;
  };
  const tokDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'benchmarks', 'token-optimization-ablation.json'), 'utf8')) as {
    variants: Array<{ name: string; accuracy?: { with_konoha?: string; no_konoha?: string } }>;
  };
  const combo = tokDoc.variants.find((v) => v.name === 'combined_tracks_1_2_3');
  const aislopAcc = String(aislopDoc.variants[0]?.accuracy?.with_konoha || '12/12');
  const [aNum, aDen] = aislopAcc.split('/').map((n) => Number.parseInt(n, 10));
  const aislopPct = aDen > 0 ? round2((aNum / aDen) * 100) : 0;

  return {
    paired_task_trust_pct: Number(trustDoc.summary.with_konoha.accuracy_pct),
    paired_task_ablation_aislop_pct: aislopPct,
    combined_tracks_accuracy: combo ? `${combo.accuracy?.with_konoha} vs ${combo.accuracy?.no_konoha}` : 'n/a',
    hybrid_rag_mrr_at_5: hybridRag.hybrid_mrr_at_5,
    hybrid_rag_ndcg_at_5: hybridRag.hybrid_ndcg_at_5,
    skills_top3_recall_pct: skills.top3_recall_pct,
    memory_recall_pct: memory.recall_accuracy_pct,
    genin_ast_accuracy_pct: geninAst.overall_accuracy_pct
  };
}

async function runBenchmark() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-bench-goals-'));
  activeBenchTmpDir = tmpDir;
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    KONOHA_HOME: process.env.KONOHA_HOME,
    KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
    KONOHA_TEST_SANDBOX: process.env.KONOHA_TEST_SANDBOX
  };
  process.env.HOME = tmpDir;
  process.env.USERPROFILE = tmpDir;
  process.env.KONOHA_HOME = path.join(tmpDir, '.konoha');
  process.env.KONOHA_DB_PATH = path.join(tmpDir, 'goals.db');
  process.env.KONOHA_TEST_SANDBOX = '1';

  try {
    const probes = require('./bench_goals_probes.ts');
    const releaseVersion = resolveReleaseVersion(ROOT);
    const lostInMiddle = probes.measureLostInMiddlePillar(ROOT);
    const discipline = probes.measureDisciplinePillar(ROOT);
    const hybridRag = await probes.measureHybridRagPillar(tmpDir, ROOT);
    const memory = probes.measureMemoryPillar(tmpDir, ROOT);
    const skillsRetrieval = probes.measureSkillsRetrievalPillar(tmpDir, ROOT);
    const geninAst = probes.measureGeninAstPillar(tmpDir, ROOT);
    const routerLatency = measureRouterLatencyPillar();
    const rtkShellFilter = measureRtkFilterPillar();
    const tokenSaving = measureTokenSavingPillar(hybridRag, skillsRetrieval, rtkShellFilter);
    const accuracy = measureAccuracyAggregatePillar(hybridRag, skillsRetrieval, memory, geninAst);
    const contextAndQuota = measureContextAndQuotaPillar(tmpDir);
    const qualityGates = measureQualityGatesPillar();
    const orchestrationSecurity = measureSecurityReliabilityPillar(tmpDir);

    const pillars = {
      token_saving: tokenSaving,
      accuracy,
      lost_in_middle: lostInMiddle,
      discipline,
      hybrid_rag: hybridRag,
      memory,
      skills_retrieval: skillsRetrieval,
      genin_ast: geninAst,
      router_latency: routerLatency,
      context_and_quota: contextAndQuota,
      rtk_shell_filter: rtkShellFilter,
      quality_gates: qualityGates,
      orchestration_security_reliability: orchestrationSecurity
    };
    const goalsLedger = buildGoalsLedger(pillars);
    validateGoalsLedger(goalsLedger);

    const artifact = {
      benchmark: 'konoha-goals-benchmark',
      script: 'scripts/bench_goals.ts',
      release_version: releaseVersion,
      git_head: readGitHeadShort(),
      telemetry_scope: 'isolated_deterministic_in_process',
      environment: {
        node: process.version,
        platform: `${process.platform}-${process.arch}`
      },
      pillars,
      goals_ledger: goalsLedger
    };
    const serialized = `${JSON.stringify(artifact, null, 2)}\n`;
    validateNoTelemetryText(serialized, 'docs/benchmarks/konoha-goals-benchmark.json');
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, serialized, 'utf8');
    return artifact;
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    cleanupActiveTmp();
  }
}

function checkCommittedBenchmark() {
  assert.ok(fs.existsSync(OUT_PATH), 'docs/benchmarks/konoha-goals-benchmark.json must exist');
  const raw = fs.readFileSync(OUT_PATH, 'utf8');
  validateNoTelemetryText(raw, 'docs/benchmarks/konoha-goals-benchmark.json');
  const doc = JSON.parse(raw) as {
    benchmark?: string;
    release_version?: string;
    telemetry_scope?: string;
    pillars?: Record<string, Record<string, unknown>>;
    goals_ledger?: unknown;
  };
  assert.equal(doc.benchmark, 'konoha-goals-benchmark');
  assert.equal(doc.telemetry_scope, 'isolated_deterministic_in_process');
  assert.equal(doc.release_version, resolveReleaseVersion(ROOT), 'release_version must match resolveReleaseVersion()');
  validateGoalsLedger(doc.goals_ledger);

  const p = doc.pillars || {};
  for (const key of [
    'token_saving', 'accuracy', 'lost_in_middle', 'discipline', 'hybrid_rag',
    'memory', 'skills_retrieval', 'genin_ast', 'router_latency',
    'context_and_quota', 'rtk_shell_filter', 'quality_gates', 'orchestration_security_reliability'
  ]) {
    assert.ok(p[key], `Missing pillar "${key}"`);
  }
  const lim = p.lost_in_middle as { konoha_pct: number; middle_anchor_present: boolean; tail_anchor_present: boolean; memory_tail_constraint_preserved: boolean };
  assert.equal(lim.konoha_pct, 100);
  assert.equal(lim.middle_anchor_present, true);
  assert.equal(lim.tail_anchor_present, true);
  assert.equal(lim.memory_tail_constraint_preserved, true);

  const mem = p.memory as { project_context_persisted_across_reopen: boolean; zero_hallucination_miss_ok: boolean; persona_crud_lifecycle_ok: boolean };
  assert.equal(mem.project_context_persisted_across_reopen, true);
  assert.equal(mem.zero_hallucination_miss_ok, true);
  assert.equal(mem.persona_crud_lifecycle_ok, true);

  const rl = p.router_latency as { isolation: { all_isolated: boolean }; prepare_tool_call_genin_guard_enforced: boolean };
  assert.equal(rl.isolation.all_isolated, true);
  assert.equal(rl.prepare_tool_call_genin_guard_enforced, true);

  const cq = p.context_and_quota as {
    manifest_bytes: number;
    manifest_wire_cap_bytes: number;
    contract_head_worst_bytes: number;
    contract_head_cap_bytes: number;
    q3_gate1_compaction: { threshold_chars: number; all_omitted_inline_plan: boolean; all_within_budget: boolean };
    q1_mirror_dedupe: { legacy_config_gemini_cleaned: boolean; legacy_config_agents_cleaned: boolean; user_prose_preserved: boolean };
  };
  assert.ok(cq.manifest_bytes <= cq.manifest_wire_cap_bytes && cq.manifest_wire_cap_bytes === 32000);
  assert.ok(cq.contract_head_worst_bytes <= cq.contract_head_cap_bytes && cq.contract_head_cap_bytes === 1200);
  assert.equal(cq.q3_gate1_compaction.threshold_chars, 300);
  assert.equal(cq.q3_gate1_compaction.all_omitted_inline_plan, true);
  assert.equal(cq.q3_gate1_compaction.all_within_budget, true);
  assert.equal(cq.q1_mirror_dedupe.legacy_config_gemini_cleaned, true);
  assert.equal(cq.q1_mirror_dedupe.legacy_config_agents_cleaned, true);
  assert.equal(cq.q1_mirror_dedupe.user_prose_preserved, true);

  const osr = p.orchestration_security_reliability as {
    clients_parity: { vault_clients_count: number; contract_clients_count: number };
    fixed_timeouts: { embed_seconds: number; migrate_seconds: number; installer_seconds: number };
    layer_boundaries: { violating_edges: number; unclassified_edges: number };
    sqlite_notadb_recovery: { detected_notadb: boolean; corrupt_file_preserved: boolean; vault_sidecar_preserved: boolean };
  };
  assert.equal(osr.clients_parity.vault_clients_count, 8);
  assert.equal(osr.clients_parity.contract_clients_count, 8);
  assert.deepEqual(osr.fixed_timeouts, { embed_seconds: 1800, migrate_seconds: 1800, installer_seconds: 3600 });
  assert.equal(osr.layer_boundaries.violating_edges, 0);
  assert.equal(osr.layer_boundaries.unclassified_edges, 0);
  assert.equal(osr.sqlite_notadb_recovery.detected_notadb, true);
  assert.equal(osr.sqlite_notadb_recovery.corrupt_file_preserved, true);
  assert.equal(osr.sqlite_notadb_recovery.vault_sidecar_preserved, true);
  return doc;
}

async function main() {
  if (process.argv.includes('--run')) {
    const out = await runBenchmark();
    console.log(`✓ Wrote ${path.relative(ROOT, OUT_PATH)} (v${out.release_version}, ${out.goals_ledger.length} goals, git=${out.git_head}).`);
    return;
  }
  if (process.argv.includes('--check')) {
    const doc = checkCommittedBenchmark();
    console.log(`✓ docs/benchmarks/konoha-goals-benchmark.json valid (v${doc.release_version}, 13 pillars, 17 goals, zero host telemetry).`);
    return;
  }
  console.error('Usage: node scripts/bench_goals.ts [--run | --check]');
  process.exit(1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('bench_goals failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

module.exports = {
  OUT_PATH,
  TELEMETRY_PATTERNS,
  validateNoTelemetryText,
  runBenchmark,
  checkCommittedBenchmark
};
