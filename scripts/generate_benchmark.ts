#!/usr/bin/env node
'use strict';

/**
 * scripts/generate_benchmark.ts
 * Owns the managed region of docs/BENCHMARK.md.
 *
 * Why the document carries no measured numbers: the previous generator wrote
 * this machine's RSS, CPU model, throughput samples and `rtk gain` counters into
 * the committed file. Those values leak a host profile, change on every run, and
 * made `--check` unable to tell drift from a fresh measurement. The committed
 * document now states the method and the command that reproduces each figure;
 * `--measure` prints the local numbers to stdout for whoever runs it.
 *
 * Why a managed region: everything outside the markers is approved prose that a
 * generator run must never touch. Only the block between
 * `BENCHMARK:MANAGED:START` and `BENCHMARK:MANAGED:END` is rewritten.
 *
 * Usage:
 *   node scripts/generate_benchmark.ts           # rewrite the managed region
 *   node scripts/generate_benchmark.ts --check   # exit 1 if the region drifted
 *   node scripts/generate_benchmark.ts --measure # print local telemetry JSON
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BENCHMARK_PATH = path.join(ROOT, 'docs', 'BENCHMARK.md');
const PKG_VERSION = require('../package.json').version;

/**
 * Tool counts are read from the served surface, never typed into the template.
 * A literal here is what let docs/BENCHMARK.md drift to a stale count, and it is
 * also what dropped a hand-corrected number on the next generator run.
 */
const { listToolSchemas } = require('../dist/src/file_tools_router');
const TOOL_MANIFEST = require('../src/mcp_tool_manifest.json');
const CANONICAL_TOOL_COUNT = listToolSchemas().length;
const MANIFEST_ENTRY_COUNT = Array.isArray(TOOL_MANIFEST.tools) ? TOOL_MANIFEST.tools.length : 0;
const TOOL_COUNTS = { canonical: CANONICAL_TOOL_COUNT, manifest: MANIFEST_ENTRY_COUNT };

/**
 * Measured numbers live in a committed JSON file rather than in this script, so
 * the method, the samples and the caveats travel with the figures and the
 * generator cannot silently re-invent them.
 */
const MIGRATION_BENCH_PATH = path.join(ROOT, 'docs', 'benchmarks', 'ts-migration.json');
const TRUST_BENCH_PATH = path.join(ROOT, 'docs', 'benchmarks', 'trust-benchmark.json');

function loadMigrationBenchmark() {
  if (!fs.existsSync(MIGRATION_BENCH_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(MIGRATION_BENCH_PATH, 'utf8'));
  } catch (err) {
    throw new Error(`docs/benchmarks/ts-migration.json is not readable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function loadTrustBenchmark() {
  if (!fs.existsSync(TRUST_BENCH_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(TRUST_BENCH_PATH, 'utf8'));
  } catch (err) {
    throw new Error(`docs/benchmarks/trust-benchmark.json is not readable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const MANAGED_START = '<!-- BENCHMARK:MANAGED:START -->';
const MANAGED_END = '<!-- BENCHMARK:MANAGED:END -->';

/**
 * Patterns that only appear when a machine profile leaks into the document.
 * Checked against the committed file so a future template edit cannot smuggle
 * telemetry back in.
 */
const TELEMETRY_PATTERNS = [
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

/** Local measurement, printed on demand and never written to the document. */
function measureLocally() {
  const db = require('../dist/src/db');
  const { getSavingsReport, sanitizeLegacyRecords } = require('../dist/src/db_savings');
  const { getDriftMetrics } = require('../dist/src/token_sampler');

  const conn = db.getConnection();
  sanitizeLegacyRecords(conn);
  const report = getSavingsReport();
  const drift = getDriftMetrics({ force: true });

  let rtk: {
    available: boolean;
    commands?: number;
    inputTokens?: number;
    outputTokens?: number;
    savedTokens?: number;
    savingsPct?: number;
  } = { available: false };
  try {
    const res = spawnSync('rtk', ['gain', '--project', '--format', 'json'], { encoding: 'utf8', timeout: 4000 });
    if (res.stdout && res.status === 0) {
      const parsed = JSON.parse(res.stdout);
      if (parsed && parsed.summary) {
        rtk = {
          available: true,
          commands: parsed.summary.total_commands,
          inputTokens: parsed.summary.total_input,
          outputTokens: parsed.summary.total_output,
          savedTokens: parsed.summary.total_saved,
          savingsPct: Number(parsed.summary.avg_savings_pct)
        };
      }
    }
  } catch (_) { /* rtk is optional for a local measurement */ }

  return {
    generated_at: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    canonical_tools: CANONICAL_TOOL_COUNT,
    manifest_entries: MANIFEST_ENTRY_COUNT,
    savings: report,
    token_drift: drift,
    rtk
  };
}

/** Renders the before/after migration table from the committed measurement file. */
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
    `Recorded with \`${recordedScript}\` on both trees with one workload, one Node build and one machine. The current TypeScript entrypoint is \`${currentScript}\`.`,
    '',
    '| Metric | Pre-migration (`' + (before.revision || 'unknown') + '`) | Post-migration |',
    '|:---|:---:|:---:|',
    `| Canonical tools | ${before.canonical_tools ?? 'n/a'} | ${after.canonical_tools ?? 'n/a'} |`,
    `| Cold require, median of ${workload.runs || 'n'} runs (ms) | ${before.cold_require_ms_median ?? 'n/a'} | ${after.cold_require_ms_median ?? 'n/a'} |`,
    `| Dispatch \`read_file_head\`, per call (ms) | ${before.dispatch_per_call_ms ?? 'n/a'} | ${after.dispatch_per_call_ms ?? 'n/a'} |`,
    '',
    'Shim indirection measured alone in the post-migration tree:',
    '',
    '| Path | Cold require, median (ms) |',
    '|:---|:---:|',
    `| \`${shim.shim_require || "require('./src/file_tools_router')"}\` | ${shim.shim_cold_require_ms_median ?? 'n/a'} |`,
    `| \`${shim.direct_require || "require('./dist/file_tools_router.js')"}\` | ${shim.direct_cold_require_ms_median ?? 'n/a'} |`,
    '',
    `Workload: ${workload.cold_require || 'cold require'} and ${workload.dispatch || 'dispatch'}; ${workload.aggregate || 'median aggregation'}. Node ${env.node || 'unknown'}, ${env.platform || 'unknown platform'}.`,
    '',
    'Caveats:',
    ...(Array.isArray(data.caveats) ? data.caveats.map((c) => `- ${c}`) : ['- No caveats recorded.']),
    '',
    '```bash',
    '# Reproduce: check out the pre-migration revision, then measure both trees',
    'node scripts/bench_migration.ts <pre-migration-checkout>',
    'node scripts/bench_migration.ts .',
    '```'
  ].join('\n');
}

/** Renders the paired trust benchmark section from docs/benchmarks/trust-benchmark.json. */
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
  const fmtSigned = (n: unknown) => (typeof n === 'number' ? (n > 0 ? `+${n}` : `${n}`) : 'n/a');

  const taskRows = tasks.map((t) => {
    const a = t.no_konoha || {};
    const b = t.with_konoha || {};
    const at = a.totals || {};
    const bt = b.totals || {};
    const d = t.delta || {};
    return `| \`${t.id}\` | ${at.turns ?? 'n/a'}/${bt.turns ?? 'n/a'} | ${at.total_tokens ?? 'n/a'} | ${bt.total_tokens ?? 'n/a'} | ${fmtSigned(d.total_tokens)} | ${a.grade?.passed ? '1' : '0'}/${b.grade?.passed ? '1' : '0'} |`;
  });

  const delegateRows = delegates.map((del) => {
    const tot = del.totals || {};
    return `| \`${del.delegate}\` | ${tot.turns ?? 0} | ${tot.input_tokens ?? 0} | ${tot.output_tokens ?? 0} | ${tot.cache_read_tokens ?? 0} | ${tot.total_tokens ?? 0} |`;
  });

  return [
    '## 6B. 🤝 Paired Trust Benchmark (Provider-Reported Tokens, Per-Turn Delegates & Accuracy)',
    '',
    `Recorded via \`scripts/bench_trust.ts\` at \`${data.git_head || 'unknown'}\` on \`${h.client || 'opencode'} ${h.version || ''}\` (\`${h.model || 'unknown'}\`). Counts come strictly from provider \`step_finish\` JSON events (\`provider_reported\`, no byte inference). Full per-turn records live in \`docs/benchmarks/trust-benchmark.json\`.`,
    '',
    `Sample: \`N = ${sample.paired_tasks ?? 0}\` read-only codebase tasks (${sample.runs_per_arm ?? 1} run/arm), \`${sample.delegates_measured ?? 0}\` delegates (excluded: ${(sample.excluded_delegates || []).join(', ') || 'none'}). Baseline disables \`konoha\` and \`aislop\` via \`OPENCODE_CONFIG_CONTENT\`; treatment prefixes \`/konoha\` with \`konoha\` enabled. Accuracy uses exact JSON ground-truth matching.`,
    '',
    `Schema overhead control (\`"${ctrl.prompt || 'Reply with only OK'}"\`): baseline \`${ctrl.no_konoha?.total_tokens ?? 'n/a'}\` vs. treatment \`${ctrl.with_konoha?.total_tokens ?? 'n/a'}\` (**${fmtSigned(ctrl.fixed_schema_overhead_tokens)} tok/turn** across ${CANONICAL_TOOL_COUNT} canonical tools).`,
    '',
    '| Metric | Baseline | Treatment | Delta |',
    '|:---|---:|---:|---:|',
    `| Turns | ${noS.turns ?? 'n/a'} | ${yesS.turns ?? 'n/a'} | ${fmtSigned((yesS.turns ?? 0) - (noS.turns ?? 0))} |`,
    `| Uncached input | ${noS.input_tokens ?? 'n/a'} | ${yesS.input_tokens ?? 'n/a'} | ${fmtSigned(delta.uncached_input_tokens)} |`,
    `| Cache read | ${noS.cache_read_tokens ?? 'n/a'} | ${yesS.cache_read_tokens ?? 'n/a'} | ${fmtSigned((yesS.cache_read_tokens ?? 0) - (noS.cache_read_tokens ?? 0))} |`,
    `| Output | ${noS.output_tokens ?? 'n/a'} | ${yesS.output_tokens ?? 'n/a'} | ${fmtSigned(delta.output_tokens)} |`,
    `| **Total** | **${noS.total_tokens ?? 'n/a'}** | **${yesS.total_tokens ?? 'n/a'}** | **${fmtSigned(delta.total_tokens)}** (${delta.total_tokens_pct ?? 'n/a'}%) |`,
    `| **Accuracy** | **${noS.accuracy_passed ?? 0}/${noS.accuracy_total ?? 0} (${noS.accuracy_pct ?? 0}%)** | **${yesS.accuracy_passed ?? 0}/${yesS.accuracy_total ?? 0} (${yesS.accuracy_pct ?? 0}%)** | ${fmtSigned(delta.accuracy_passed_delta)} |`,
    '',
    '| Task | Turns | Base | Konoha | Delta | Pass |',
    '|:---|:---:|---:|---:|---:|:---:|',
    ...taskRows,
    '',
    'Per-delegate totals (per-turn arrays in `docs/benchmarks/trust-benchmark.json`):',
    '',
    '| Delegate | Turns | Uncached In | Output | Cache Read | Total |',
    '|:---|---:|---:|---:|---:|---:|',
    ...delegateRows,
    '',
    'Unmeasurable metrics:',
    ...(Array.isArray(data.unmeasurable_metrics) ? data.unmeasurable_metrics.map((m) => `- ${m}`) : ['- None recorded.']),
    '',
    'Limitations:',
    ...(Array.isArray(data.uncertainty_and_limitations) ? data.uncertainty_and_limitations.map((c) => `- ${c}`) : ['- None recorded.']),
    '',
    '```bash',
    'node scripts/bench_trust.ts --run',
    'node scripts/bench_trust.ts --check',
    '```'
  ].join('\n');
}

function buildManagedBody() {
  return [
    '## 🏆 Combined Optimization Impact',
    '',
    `Konoha accounts retrieval and operational savings with one byte-weighted formula, so a high-volume, low-payload subagent cannot skew the figure:`,
    '',
    '$$\\text{Combined Savings \\%} = \\text{round}\\left( \\frac{\\sum \\text{bytes\\_saved}}{\\sum \\text{total\\_library\\_bytes}} \\times 100 \\right)$$',
    '',
    '`bytes_saved` and `total_library_bytes` are recorded per call in the `tool_calls` table. This metric measures tool-payload byte reduction, not end-to-end provider-billed tokens (which include fixed MCP tool-schema overhead and multi-turn prompt growth; see Section 6B for paired provider-reported measurements). This document states the method and the command; it deliberately carries no host-profile telemetry.',
    '',
    '```bash',
    'node scripts/generate_benchmark.ts --measure   # local figures as JSON',
    'rtk gain --project --format json               # shell-side savings',
    '```',
    '',
    '---',
    '',
    '## 1. ⚡ Konoha MCP',
    '',
    '### Byte-Weighted Reduction',
    '',
    'Each bounded file tool records the source size it could have returned (`total_library_bytes`) next to the payload it actually returned (`returned_bytes`). Reduction is `1 - sum(returned_bytes) / sum(total_library_bytes)` over the selected period, never an average of per-call percentages.',
    '',
    '| Surface | What is measured | Reproduce with |',
    '|:---|:---|:---|',
    '| Bounded file reads | source bytes vs returned payload | `node scripts/generate_benchmark.ts --measure` |',
    '| Shell filtering | input vs output tokens per command family | `rtk gain --project --format json` |',
    '| Code intelligence | snippet bytes vs full-file bytes | `node scripts/bench_code_intel.ts` |',
    '',
    'Measured call types. Each one reports the source size it replaced, so the reduction is comparable across tools:',
    '',
    '| Call type | What the payload replaces |',
    '|:---|:---|',
    '| `read_file_range` | a whole-file read, capped at the requested line window |',
    '| `find_skill` | a full skill document, reduced to a keyword match |',
    '| `list_skills` | a full skill index scan, reduced to one row per skill |',
    '| `get_skill` | a skill plus its references, trimmed to the requested section |',
    '',
    '---',
    '',
    '## 2. 🔬 Wire-Level Verification & Tiktoken Tokenization Accuracy',
    '',
    '### A. Wire-Level Payload Measurement (`returned_bytes`)',
    '- **Measurement Point**: `returned_bytes` is the raw payload text length (`Buffer.byteLength(text, "utf8")`) before the JSON-RPC envelope.',
    '- **Protocol Framing**: the MCP envelope (`{"jsonrpc":"2.0",...}`) adds a small, constant transport overhead that this metric excludes on purpose.',
    '- **Transcript Cross-Check**: any recorded payload can be re-measured against the transcript entry that produced it.',
    '',
    '### B. Live Tiktoken (`cl100k_base`) Sampling vs. the `/4` Heuristic',
    '- **Sampling**: `src/token_sampler.ts` tokenizes real JSON, Markdown and JavaScript payloads with `cl100k_base` and compares the result with the `bytes / 4` heuristic.',
    '- **Divergence**: the sampler reports the empirical bytes-per-token ratio and the heuristic error; it stores the measurement, not a committed number.',
    '- **Telemetry Status**: read the sampler status from `node scripts/generate_benchmark.ts --measure`.',
    '',
    '---',
    '',
    '## 3. 🔍 Native Code Intelligence (Hybrid AST + FTS5 + Granite) Savings',
    '',
    '`code_search` and `code_related` serve ranked, bounded snippets from the schema v7 index (Tree-sitter WASM AST + SQLite FTS5 + vector rerank) instead of whole files. The bounds below are constants, not measurements:',
    '',
    '| Surface | Hard Bound |',
    '|:---|:---|',
    '| Snippet per hit | 40 lines / 2,000 chars |',
    '| Hits per query | 20 |',
    '| `code_context` chunk | 2,000 chars |',
    '| Indexed file | 1 MiB / 20,000 files per root |',
    '',
    'Source of every bound: `src/code_intel/config.ts` (`SEARCH_MAX_HITS`, `SEARCH_SNIPPET_MAX_CHARS`, `CHUNK_MAX_CHARS`, `MAX_FILE_BYTES`, `MAX_FILES_PER_ROOT`). Index build and retrieval timings are produced per run by `node scripts/bench_code_intel.ts`.',
    '',
    '---',
    '',
    '## 4. 🦀 RTK (Rust Token Killer) Empirical Savings',
    '',
    'Shell commands routed through `rtk` are filtered to their useful lines. Reduction depends on the workload: a passing test suite collapses to one status line, while a small `grep` shrinks far less. `rtk gain` reports the per-command totals for the machine that ran them, and those totals stay on that machine.',
    '',
    '```bash',
    'rtk gain --project --format json   # per-project totals',
    'rtk gain --format json             # global machine history',
    '```',
    '',
    '---',
    '',
    '## 5. ⚡ Real CPU & Memory Usage Telemetry',
    '',
    'Process memory, host profile and subsystem throughput are measured locally by `node scripts/generate_benchmark.ts --measure` and are deliberately excluded from this file: a committed snapshot would both leak the authoring host and go stale on the next machine.',
    '',
    'Architectural comparison, which does not depend on a machine:',
    '',
    '| Architecture | Process model | Inter-agent communication |',
    '|:---|:---|:---|',
    `| **Konoha MCP Village (v${PKG_VERSION})** | One in-process daemon hosting every specialist | In-process calls, no IPC serialization |`,
    '| Multi-process microservices | One runtime per agent | HTTP or gRPC over loopback |',
    '| Containerized agent swarms | One container per agent | Bridge network and overlay filesystem |',
    '',
    '---',
    '',
    '## 📉 Resource and Measurement Limits',
    '',
    'The repository measures retrieval savings through database telemetry (`tool_calls`) and `rtk gain`; it does not ship a controlled latency benchmark. Any latency figure must name the machine, the workload and the command that produced it, and therefore belongs in a run report rather than in this document.',
    '',
    '---',
    '',
    buildMigrationSection(),
    '',
    '---',
    '',
    buildTrustBenchmarkSection(),
    '',
    '---',
    '',
    '## 🧪 Quality Gates',
    '',
    '| Check | Command | Expected Result |',
    '|---|---|---|',
    '| Full Test Suite | `rtk node tests/run_all.ts` | 100% test suites pass (every `tests/test_*.ts`, auto-discovered) |',
    '| Zero-AI-Slop Gate | `rtk aislop scan --changes` | 100/100 Healthy, 0 errors, 0 warnings |',
    `| Canonical API Sync | \`rtk node scripts/sync_canonical_api.ts --check\` | Exit 0 (all ${CANONICAL_TOOL_COUNT} canonical tools in sync) |`,
    '| Benchmark Sync | `rtk node scripts/generate_benchmark.ts --check` | Exit 0 (managed region in sync, no host telemetry) |',
    '',
    '---',
    '',
    '## Appendix — Superseded Historical Snapshot (v2.0.0 — 2026-08-04)',
    '',
    '> *Historical Note*: the figures below are the original manual snapshot captured on 2026-08-04, before live measurement replaced it. They are kept as release history and are not regenerated.',
    '',
    '| Period | Total Calls | Cumulative Saved | Token Reduction |',
    '|:---|:---:|:---:|:---:|',
    '| **Today** | 332 | ~111.81 MB (~29.3M tokens) | **99%** |',
    '| **Last 7 Days** | 609 | ~190.90 MB (~50.0M tokens) | **99%** |',
    '| **All Time** | 1,301 | ~290.47 MB (~76.1M tokens) | **98%** |'
  ].join('\n');
}

/**
 * Replaces only the managed region. Existing content outside the markers — the
 * approved prose — is returned untouched; a file without markers is migrated by
 * wrapping the generated body.
 */
function mergeManagedRegion(existing, body) {
  const startIdx = existing.indexOf(MANAGED_START);
  const endIdx = existing.indexOf(MANAGED_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    // First migration: keep the existing prose and append the managed region
    // instead of replacing the file, so nothing approved is lost.
    const kept = existing.replace(/\s+$/, '');
    const region = `${MANAGED_START}\n${body}\n${MANAGED_END}`;
    return kept ? `${kept}\n\n${region}\n` : `${region}\n`;
  }
  const before = existing.slice(0, startIdx + MANAGED_START.length);
  const after = existing.slice(endIdx);
  return `${before}\n${body}\n${after}`;
}

function generateBenchmarkMarkdown() {
  return `${MANAGED_START}\n${buildManagedBody()}\n${MANAGED_END}`;
}

function validateBenchmarkContent(current) {
  const requiredAnchors = [
    '# 📊 Token Savings & Optimization Benchmark Report',
    '## 🏆 Combined Optimization Impact',
    '## 1. ⚡ Konoha MCP',
    '## 2. 🔬 Wire-Level Verification & Tiktoken Tokenization Accuracy',
    '## 3. 🔍 Native Code Intelligence (Hybrid AST + FTS5 + Granite) Savings',
    '## 4. 🦀 RTK (Rust Token Killer) Empirical Savings',
    '## 5. ⚡ Real CPU & Memory Usage Telemetry',
    '## Appendix — Superseded Historical Snapshot',
    'Byte-Weighted Reduction',
    'cl100k_base'
  ];

  for (const anchor of requiredAnchors) {
    if (!current.includes(anchor)) {
      throw new Error(`BENCHMARK.md is missing required structural anchor: "${anchor}"`);
    }
  }
}

/**
 * Every `<n> canonical tools` claim in the document, so a stale literal anywhere
 * in the file fails the check instead of surviving to the next rewrite.
 */
function extractCanonicalCountClaims(text) {
  return [...String(text).matchAll(/(\d+)\s+canonical\s+tools?/gi)].map((m) => Number(m[1]));
}

function validateToolCountClaims(text) {
  const claims = extractCanonicalCountClaims(text);
  const stale = claims.filter((n) => n !== CANONICAL_TOOL_COUNT);
  if (stale.length > 0) {
    throw new Error(
      `BENCHMARK.md states ${[...new Set(stale)].join(', ')} canonical tools but the served surface is ${CANONICAL_TOOL_COUNT}`
    );
  }
  const manifestClaims = [...String(text).matchAll(/(\d+)\s+(?:tools?|entries)\s+in\s+(?:the\s+)?manifest/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => n !== MANIFEST_ENTRY_COUNT);
  if (manifestClaims.length > 0) {
    throw new Error(
      `BENCHMARK.md states ${[...new Set(manifestClaims)].join(', ')} manifest entries but the manifest holds ${MANIFEST_ENTRY_COUNT}`
    );
  }
}

/** Telemetry that must never reach the committed file. */
function validateNoTelemetry(text) {
  for (const pattern of TELEMETRY_PATTERNS) {
    const match = String(text).match(pattern);
    if (match) {
      throw new Error(`BENCHMARK.md leaks host telemetry: "${match[0].trim()}"`);
    }
  }
}

function syncBenchmark(checkOnly = false) {
  const generated = generateBenchmarkMarkdown();

  if (checkOnly) {
    if (!fs.existsSync(BENCHMARK_PATH)) {
      throw new Error(`BENCHMARK.md does not exist at ${BENCHMARK_PATH}`);
    }
    const current = fs.readFileSync(BENCHMARK_PATH, 'utf8');
    validateBenchmarkContent(current);
    validateToolCountClaims(current);
    validateToolCountClaims(generated);
    validateNoTelemetry(current);
    const merged = mergeManagedRegion(current, buildManagedBody());
    if (merged !== current) {
      throw new Error(
        'BENCHMARK.md managed region is stale; run `node scripts/generate_benchmark.ts` to rewrite only that region'
      );
    }
    return true;
  }

  const current = fs.existsSync(BENCHMARK_PATH) ? fs.readFileSync(BENCHMARK_PATH, 'utf8') : '';
  const next = mergeManagedRegion(current, buildManagedBody());
  validateBenchmarkContent(next);
  validateToolCountClaims(next);
  validateNoTelemetry(next);
  if (next !== current) fs.writeFileSync(BENCHMARK_PATH, next, 'utf8');
  return true;
}

if (require.main === module) {
  const isCheck = process.argv.includes('--check');
  const isMeasure = process.argv.includes('--measure');
  try {
    if (isMeasure) {
      process.stdout.write(`${JSON.stringify(measureLocally(), null, 2)}\n`);
      process.exit(0);
    }
    syncBenchmark(isCheck);
    if (isCheck) {
      console.log('✓ docs/BENCHMARK.md managed region is in sync, and the file carries no host telemetry.');
    }
    process.exit(0);
  } catch (err) {
    console.error('Benchmark sync failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

module.exports = {
  generateBenchmarkMarkdown,
  syncBenchmark,
  mergeManagedRegion,
  validateToolCountClaims,
  validateNoTelemetry,
  loadMigrationBenchmark,
  loadTrustBenchmark,
  MANAGED_START,
  MANAGED_END,
  TOOL_COUNTS
};
