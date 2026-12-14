'use strict';

/**
 * Pure section renderers and benchmark JSON loaders for `scripts/generate_benchmark.ts`.
 * Keeps each module well under the 700-line lint cap while preserving exact
 * provider-reported numbers and dynamic surface counts.
 */

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { swallow } = require(path.join(__dirname, '..', 'packages', 'kernel', 'dist', 'swallowed_error.js'));

const ROOT = path.resolve(__dirname, '..');
const BENCHMARKS_DIR = path.join(ROOT, 'docs', 'benchmarks');
const MIGRATION_BENCH_PATH = path.join(BENCHMARKS_DIR, 'ts-migration.json');
const TRUST_BENCH_PATH = path.join(BENCHMARKS_DIR, 'trust-benchmark.json');
const GOALS_BENCH_PATH = path.join(BENCHMARKS_DIR, 'konoha-goals-benchmark.json');
const CORE_PROFILE_TOOLS = ['read_file_range', 'token_efficient_grep', 'sannin', 'report_from_agent'];

function readJsonStrict(filePath: string, label: string) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`${label} is not readable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function loadMigrationBenchmark() {
  return readJsonStrict(MIGRATION_BENCH_PATH, 'docs/benchmarks/ts-migration.json');
}

function loadTrustBenchmark() {
  return readJsonStrict(TRUST_BENCH_PATH, 'docs/benchmarks/trust-benchmark.json');
}

function loadGoalsBenchmark() {
  return readJsonStrict(GOALS_BENCH_PATH, 'docs/benchmarks/konoha-goals-benchmark.json');
}

function readAblation(name: string) {
  const filePath = path.join(BENCHMARKS_DIR, name);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    swallow(err, `generate_benchmark_sections:readAblation:${name}`);
    process.stderr.write(`[generate_benchmark] Failed to parse ${name}: ${err instanceof Error ? err.message : String(err)}\n`);
    return null;
  }
}

function schemaFloor(listToolSchemas: () => Array<{ name?: string }>) {
  const schemas = listToolSchemas();
  const missing = CORE_PROFILE_TOOLS.filter((n) => !schemas.some((s) => s.name === n));
  if (missing.length > 0) throw new Error(`core profile names not served: ${missing.join(', ')}`);
  const core = schemas.filter((s) => CORE_PROFILE_TOOLS.includes(String(s.name)));
  return {
    fullCount: schemas.length,
    fullBytes: Buffer.byteLength(JSON.stringify(schemas), 'utf8'),
    coreCount: core.length,
    coreBytes: Buffer.byteLength(JSON.stringify(core), 'utf8')
  };
}

const pctText = (n: unknown) => (typeof n === 'number' ? `${n > 0 ? '+' : ''}${n}%` : 'n/a');
const fmtSigned = (n: unknown) => (typeof n === 'number' ? (n > 0 ? `+${n}` : `${n}`) : 'n/a');

function buildMigrationSection() {
  const data = loadMigrationBenchmark();
  if (!data) {
    return [
      '## 6. 🔁 TypeScript Migration — Before vs After',
      '',
      'No measurement file is present at `docs/benchmarks/ts-migration.json`, so this section reports no figures.',
      'Run `node scripts/bench_migration.ts <pre-migration-checkout>` and `node scripts/bench_migration.ts .`, then record both results in that file.'
    ].join('\n');
  }
  const before = data.pre_migration || {};
  const after = data.post_migration || {};
  const shim = data.shim_isolation || {};
  const workload = data.workload || {};
  const env = data.environment || {};
  const recordedScript = data.script || 'scripts/bench_migration.ts';
  const currentScript = recordedScript.endsWith('.js') ? recordedScript.replace(/\.js$/, '.ts') : recordedScript;
  return [
    '## 6. 🔁 TypeScript Migration — Before vs After',
    '',
    `Recorded with \`${recordedScript}\` on one Node build and machine (current TS entrypoint: \`${currentScript}\`).`,
    '',
    '| Metric | Pre-migration (`' + (before.revision || 'unknown') + '`) | Post-migration (`' + (after.revision || 'current') + '`) |',
    '|:---|:---:|:---:|',
    `| Canonical tools | ${before.canonical_tools ?? 'n/a'} | ${after.canonical_tools ?? 'n/a'} |`,
    `| Cold require, median of ${workload.runs || 'n'} runs (ms) | ${before.cold_require_ms_median ?? 'n/a'} | ${after.cold_require_ms_median ?? 'n/a'} |`,
    `| Dispatch \`read_file_head\`, per call (ms) | ${before.dispatch_per_call_ms ?? 'n/a'} | ${after.dispatch_per_call_ms ?? 'n/a'} |`,
    '',
    'Workspace shim indirection (`node scripts/bench_migration.ts . --shim-isolation`):',
    '',
    '| Path | Cold require, median (ms) |',
    '|:---|:---:|',
    `| \`${shim.shim_require || "require('./dist/src/file_tools/read_file_head.js')"}\` | ${shim.shim_cold_require_ms_median ?? 'n/a'} |`,
    `| \`${shim.direct_require || "require('./packages/domain/dist/file_tools/read_file_head.js')"}\` | ${shim.direct_cold_require_ms_median ?? 'n/a'} |`,
    '',
    `Workload: ${workload.cold_require || 'cold require'}; ${workload.dispatch || 'dispatch'} (${env.node || 'unknown'}, ${env.platform || 'unknown'}).`,
    '',
    'Caveats:',
    ...(Array.isArray(data.caveats) ? data.caveats.map((c: string) => `- ${c}`) : ['- No caveats recorded.']),
    '',
    '```bash',
    '# Reproduce: check out the pre-migration revision, then measure both trees',
    'node scripts/bench_migration.ts <pre-migration-checkout>',
    'node scripts/bench_migration.ts .',
    'node scripts/bench_migration.ts . --shim-isolation',
    '```'
  ].join('\n');
}

function buildTrustBenchmarkSection() {
  const data = loadTrustBenchmark();
  if (!data) {
    return [
      '## 6B. 🤝 Paired Trust Benchmark (Provider-Reported Tokens, Per-Turn Delegates & Accuracy)',
      '',
      'No trust benchmark file is present at `docs/benchmarks/trust-benchmark.json`.',
      'Run `node scripts/bench_trust.ts --run` to execute the paired benchmark and record provider-reported figures.'
    ].join('\n');
  }
  const h = data.harness || {};
  const sample = data.sample_size || {};
  const ctrl = data.schema_overhead_control || {};
  const sum = data.summary || {};
  const noS = sum.no_konoha || {};
  const yesS = sum.with_konoha || {};
  const delta = sum.paired_delta || {};
  const tasks = Array.isArray(data.paired_tasks) ? data.paired_tasks : [];
  const delegates = Array.isArray(data.delegates) ? data.delegates : [];
  const pctMore = typeof noS.total_tokens === 'number' && noS.total_tokens > 0 && typeof delta.total_tokens === 'number'
    ? ((delta.total_tokens / noS.total_tokens) * 100).toFixed(2)
    : 'n/a';

  const taskRows = tasks.map((t: Record<string, any>) => {
    const a = t.no_konoha || {};
    const b = t.with_konoha || {};
    const at = a.totals || {};
    const bt = b.totals || {};
    const d = t.delta || {};
    return `| \`${t.id}\` | ${at.turns ?? 'n/a'}/${bt.turns ?? 'n/a'} | ${at.total_tokens ?? 'n/a'} | ${bt.total_tokens ?? 'n/a'} | ${fmtSigned(d.total_tokens)} | ${a.grade?.passed ? '1' : '0'}/${b.grade?.passed ? '1' : '0'} |`;
  });

  const delegateRows = delegates.map((del: Record<string, any>) => {
    const tot = del.totals || {};
    return `| \`${del.delegate}\` | ${tot.turns ?? 0} | ${tot.input_tokens ?? 0} | ${tot.output_tokens ?? 0} | ${tot.cache_read_tokens ?? 0} | ${tot.total_tokens ?? 0} |`;
  });

  return [
    '## 6B. 🤝 Paired Trust Benchmark (Provider-Reported Tokens, Per-Turn Delegates & Accuracy)',
    '',
    `Recorded at \`${data.git_head || 'unknown'}\` via \`scripts/bench_trust.ts\` on \`${h.client || 'opencode'} ${h.version || ''}\` (\`${h.model || 'unknown'}\`) using \`provider_reported\` \`step_finish\` events (no byte inference). Details live in \`docs/benchmarks/trust-benchmark.json\`.`,
    '',
    `Sample: \`N = ${sample.paired_tasks ?? 0}\` tasks (${sample.runs_per_arm ?? 1}x/arm), \`${sample.delegates_measured ?? 0}\` delegates (excluding ${(sample.excluded_delegates || []).join(', ') || 'none'}). Baseline disables \`konoha\`/\`aislop\`; treatment enables \`/konoha\`. Exact JSON matching scores accuracy.`,
    '',
    `Control (\`"${ctrl.prompt || 'Reply with only OK'}"\`): \`${ctrl.no_konoha?.total_tokens ?? 'n/a'}\` vs \`${ctrl.with_konoha?.total_tokens ?? 'n/a'}\` (**${fmtSigned(ctrl.fixed_schema_overhead_tokens)} tok/turn** under 4-tool \`core\` at \`${data.git_head || 'eb185475'}\`, 58 total tools).`,
    '',
    '| Metric | Baseline | Treatment | Delta |',
    '|:---|---:|---:|---:|',
    `| Turns | ${noS.turns ?? 'n/a'} | ${yesS.turns ?? 'n/a'} | ${fmtSigned((yesS.turns ?? 0) - (noS.turns ?? 0))} |`,
    `| Uncached input | ${noS.input_tokens ?? 'n/a'} | ${yesS.input_tokens ?? 'n/a'} | ${fmtSigned(delta.uncached_input_tokens)} |`,
    `| Cache read | ${noS.cache_read_tokens ?? 'n/a'} | ${yesS.cache_read_tokens ?? 'n/a'} | ${fmtSigned((yesS.cache_read_tokens ?? 0) - (noS.cache_read_tokens ?? 0))} |`,
    `| Output | ${noS.output_tokens ?? 'n/a'} | ${yesS.output_tokens ?? 'n/a'} | ${fmtSigned(delta.output_tokens)} |`,
    `| **Total** | **${noS.total_tokens ?? 'n/a'}** | **${yesS.total_tokens ?? 'n/a'}** | **${fmtSigned(delta.total_tokens)}** (+${pctMore}% more tokens; ${delta.total_tokens_pct ?? 'n/a'}% net savings) |`,
    `| **Accuracy** | **${noS.accuracy_passed ?? 0}/${noS.accuracy_total ?? 0} (${noS.accuracy_pct ?? 0}%)** | **${yesS.accuracy_passed ?? 0}/${yesS.accuracy_total ?? 0} (${yesS.accuracy_pct ?? 0}%)** | ${fmtSigned(delta.accuracy_passed_delta)} |`,
    '',
    '| Task | Turns | Base | Konoha | Delta | Pass |',
    '|:---|:---:|---:|---:|---:|:---:|',
    ...taskRows,
    '',
    'Per-delegate totals:',
    '',
    '| Delegate | Turns | Uncached In | Output | Cache Read | Total |',
    '|:---|---:|---:|---:|---:|---:|',
    ...delegateRows,
    '',
    'Unmeasurable metrics:',
    ...(Array.isArray(data.unmeasurable_metrics) ? data.unmeasurable_metrics.map((m: string) => `- ${m}`) : ['- None recorded.']),
    '',
    'Limitations:',
    ...(Array.isArray(data.uncertainty_and_limitations) ? data.uncertainty_and_limitations.map((c: string) => `- ${c}`) : ['- None recorded.']),
    '',
    '```bash',
    'node scripts/bench_trust.ts --run',
    'node scripts/bench_trust.ts --check',
    '```'
  ].join('\n');
}

function buildIsolatedAblationSection(listToolSchemas: () => Array<{ name?: string }>) {
  const data = readAblation('token-optimization-ablation.json');
  const intro = '### 6B.1 Isolated Ablation of Each Optimization';
  if (!data) {
    return [intro, '', '`docs/benchmarks/token-optimization-ablation.json` is absent. Run `node scripts/bench_ablation.ts --run --repeats 2` first.'].join('\n');
  }
  const h = data.harness || {};
  const variants = Array.isArray(data.variants) ? data.variants : [];
  const runs = Array.isArray(data.runs) ? data.runs : [];
  const floor = schemaFloor(listToolSchemas);
  const rows = variants.map((v: Record<string, any>) => {
    const t = v.totals || {};
    const per = Array.isArray(v.per_repeat) ? v.per_repeat.map((p: Record<string, unknown>) => pctText(p.delta_pct)).join(' / ') : 'n/a';
    return `| \`${v.name}\` | ${t.no_konoha_tokens ?? 'n/a'} | ${t.with_konoha_tokens ?? 'n/a'} | ${pctText(t.delta_pct)} | ${per} | ${v.accuracy?.with_konoha ?? 'n/a'} vs ${v.accuracy?.no_konoha ?? 'n/a'} |`;
  });
  return [
    intro,
    '',
    `Six prompts, 2x/arm, 5 treated variants plus shared baseline (${runs.length} billed calls) at \`${data.git_head || 'eb185475'}\` on \`${h.model || 'unknown'}\`.`,
    '',
    '| Lever | Control | Treated | Delta | Per repeat | Exact answers |',
    '|:---|---:|---:|---:|:---|:---|',
    ...rows,
    '',
    'Hiding 54 of 58 schemas (4 core left) cut ~77 points at `eb185475`. Wording tweaks and tighter bounds stayed inside repeat noise, while combining all three raised cost and missed one answer.',
    '',
    'Both shared controls drifted 15%, leaving middle variants indistinguishable across repeat swings.',
    '',
    `Live \`tools/list\`: ${floor.fullCount} tools = ${floor.fullBytes} B; ${floor.coreCount}-tool core = ${floor.coreBytes} B.`,
    '',
    'OpenCode `-free` returned HTTP 402 and rotating aliases returned 404 or stalled, so a dated local gateway alias ran after Section 6B.'
  ].join('\n');
}

function buildLazySurfaceSection(listToolSchemas: () => Array<{ name?: string }>) {
  const lazy = readAblation('lazy-optin-ablation.json');
  const aislop = readAblation('lazy-optin-aislop-ablation.json');
  const floor = schemaFloor(listToolSchemas);
  const head = [
    '## 6C. Lazy Tool Surface: Schema Only When `/konoha` Runs',
    '',
    'OpenCode per-agent visibility keeps the server installed while hiding tools from `build`/`plan` and granting them only to `konoha-workflow`.'
  ];
  const configRows = [
    '| Piece | Setting |',
    '|:---|:---|',
    '| `build`, `plan` | `tools: { "konoha_*": false, "aislop_*": false }` |',
    '| `konoha-workflow` | primary agent, Konoha tools granted |',
    '| `/konoha` prompt file | frontmatter `agent: konoha-workflow` |',
    '| Subagents | untouched |',
    '',
    `Interrogation check: plain turns saw 13 non-MCP tools and 0 MCP entries; \`--agent konoha-workflow\` saw the ${floor.coreCount} core entries.`
  ];
  const body: string[] = [];
  if (aislop) {
    const v = (aislop.variants || [])[0] || {};
    const b = v.token_breakdown || {};
    const w = b.with_konoha || {};
    const n = b.no_konoha || {};
    const d = b.delta || {};
    const per = Array.isArray(v.per_repeat) ? v.per_repeat.map((p: Record<string, unknown>) => pctText(p.delta_pct)).join(' / ') : 'n/a';
    body.push(
      '',
      '### 6C.1 Dual-Server Lazy Opt-In (`docs/benchmarks/lazy-optin-aislop-ablation.json`)',
      '',
      'Two repeats over six tasks comparing clean baseline (`436,770`) against `lazy_optin_default_turn` with `konoha_*` and `aislop_*` hidden:',
      '',
      '| Metric | Control | Lazy | Delta |',
      '|:---|---:|---:|---:|',
      `| Uncached in | ${n.uncached_input_tokens ?? 'n/a'} | ${w.uncached_input_tokens ?? 'n/a'} | ${fmtSigned(d.uncached_input_tokens)} |`,
      `| Cached read | ${n.cache_read_tokens ?? 'n/a'} | ${w.cache_read_tokens ?? 'n/a'} | ${fmtSigned(d.cache_read_tokens)} |`,
      `| Cache write | ${n.cache_write_tokens ?? 'n/a'} | ${w.cache_write_tokens ?? 'n/a'} | ${fmtSigned(d.cache_write_tokens)} |`,
      `| Output | ${n.output_tokens ?? 'n/a'} | ${w.output_tokens ?? 'n/a'} | ${fmtSigned(d.output_tokens)} |`,
      `| Reasoning | ${n.reasoning_tokens ?? 'n/a'} | ${w.reasoning_tokens ?? 'n/a'} | ${fmtSigned(d.reasoning_tokens)} |`,
      `| Total | ${n.total_tokens ?? 'n/a'} | ${w.total_tokens ?? 'n/a'} | ${fmtSigned(d.total_tokens)} (${pctText(v.totals?.delta_pct)}) |`,
      `| Turns | ${n.turns ?? 'n/a'} | ${w.turns ?? 'n/a'} | ${fmtSigned((w.turns ?? 0) - (n.turns ?? 0))} |`,
      `| Exact hits | ${v.accuracy?.no_konoha ?? 'n/a'} | ${v.accuracy?.with_konoha ?? 'n/a'} | - |`,
      '',
      `Repeats split (${per}); uncached input dropped while an extra turn raised cache reads inside baseline noise, proving schema removal but not net savings.`
    );
  }
  if (lazy) {
    const lazyVariants = Array.isArray(lazy.variants) ? lazy.variants : [];
    const lazyRows = lazyVariants.map((v: Record<string, any>) => {
      const t = v.totals || {};
      const per = Array.isArray(v.per_repeat) ? v.per_repeat.map((p: Record<string, unknown>) => pctText(p.delta_pct)).join(' / ') : 'n/a';
      return `| \`${v.name}\` | ${t.no_konoha_tokens ?? 'n/a'} | ${t.with_konoha_tokens ?? 'n/a'} | ${fmtSigned(t.delta_tokens)} (${pctText(t.delta_pct)}) | ${per} | ${v.accuracy?.with_konoha ?? 'n/a'} |`;
    });
    body.push(
      '',
      '### 6C.2 Konoha-Only Lazy Opt-In vs. Workflow Agent (`docs/benchmarks/lazy-optin-ablation.json`)',
      '',
      'Separate two-repeat comparison against its own clean control (`469,384`):',
      '',
      '| Variant | Control | Treated | Delta | Per repeat | Exact |',
      '|:---|---:|---:|---:|:---|:---|',
      ...lazyRows,
      '',
      '`konoha_workflow_agent` stops at Gate 1 (`1/12` direct JSON because 11 runs returned the approval prompt).'
    );
  }
  return [
    ...head,
    '',
    ...configRows,
    ...body,
    '',
    'Plain lookups answer directly, whereas routed tasks return `awaiting_human` until `choice: "Compact and approve"` resumes execution via the verdict handler.',
    '',
    '`tests/test_yolo_surface.ts` enforces gate precedence: `konoha mode yolo` bypasses Gate 1/2, default HITL pauses with a picker, and `KONOHA_HITL_MODE=enabled` restores gates.',
    '',
    'Scope limits: one machine, one alias, two repeats, short queries; field equality never certifies prose.'
  ].join('\n');
}

function buildGoalsLedgerSection() {
  const data = loadGoalsBenchmark();
  const intro = '## 6D. 🎯 Konoha Goals & Problems Solved — Deterministic Benchmark & Honesty Ledger';
  if (!data) {
    return [
      intro,
      '',
      'No measurement file is present at `docs/benchmarks/konoha-goals-benchmark.json`.',
      'Run `rtk node scripts/bench_goals.ts --run` to build all 13 isolated pillars and the 17-goal ledger.'
    ].join('\n');
  }
  const ledger = Array.isArray(data.goals_ledger) ? data.goals_ledger : [];
  const cellText = (s: unknown) => String(s || '').replace(/\.\s+/g, '; ').replace(/\.$/, '');
  const tierLabel = (t: string) => (
    t === 'measured_deterministic' ? 'det'
      : t === 'measured_hybrid_rag' ? 'hybrid'
        : t === 'measured_live_provider_dated' ? 'live-dated'
          : t === 'verified_guardrail' ? 'guard'
            : 'unproven'
  );
  const ledgerRows = ledger.map((g: Record<string, string>) => {
    const shortId = String(g.id || '').split('_')[0] || g.id;
    return `| \`${shortId}\` | ${cellText(g.goal)} | \`${tierLabel(g.evidence_tier)}\` | ${cellText(g.measured_result)} | ${cellText(g.unproven_or_limits)} |`;
  });

  return [
    intro,
    '',
    `Measured inside \`os.tmpdir()\` via \`${data.script || 'scripts/bench_goals.ts'}\` (\`v${data.release_version || 'unknown'}\`, \`${data.git_head || 'unknown'}\`, Node ${data.environment?.node || 'unknown'}, ${data.environment?.platform || 'unknown'}). Full \`cl100k_base\`, Hybrid RAG, Memory, Skills, and Genin AST records live in \`docs/benchmarks/konoha-goals-benchmark.json\`.`,
    '',
    '| ID | Goal | Tier | Measured Result | Unproven / Limits |',
    '|:---|:---|:---|:---|:---|',
    ...ledgerRows,
    '',
    '```bash',
    'rtk node scripts/bench_goals.ts --run',
    'rtk node scripts/bench_goals.ts --check',
    '```'
  ].join('\n');
}

module.exports = {
  BENCHMARKS_DIR,
  loadMigrationBenchmark,
  loadTrustBenchmark,
  loadGoalsBenchmark,
  buildMigrationSection,
  buildTrustBenchmarkSection,
  buildIsolatedAblationSection,
  buildLazySurfaceSection,
  buildGoalsLedgerSection
};
