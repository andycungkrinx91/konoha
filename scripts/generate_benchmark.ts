#!/usr/bin/env node
'use strict';

/**
 * scripts/generate_benchmark.ts
 * Owns the managed region of docs/BENCHMARK.md.
 *
 * Measured figures live in committed JSON artifacts under docs/benchmarks/
 * or are printed on demand via `--measure`. Only the block between
 * `BENCHMARK:MANAGED:START` and `BENCHMARK:MANAGED:END` is rewritten.
 *
 * Usage:
 *   node scripts/generate_benchmark.ts           # rewrite the managed region
 *   node scripts/generate_benchmark.ts --check   # exit 1 if drifted or leaking
 *   node scripts/generate_benchmark.ts --measure # print local telemetry JSON
 */

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const BENCHMARK_PATH = path.join(ROOT, 'docs', 'BENCHMARK.md');
const { swallow } = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'swallowed_error.js'));
const { resolveReleaseVersion } = require('./bench_goals_ledger.ts');
const RELEASE_VERSION = resolveReleaseVersion(ROOT);

const {
  CHUNK_MAX_LINES,
  CHUNK_MAX_CHARS,
  SEARCH_MAX_HITS,
  SEARCH_SNIPPET_MAX_CHARS,
  MAX_FILE_BYTES,
  MAX_FILES_PER_ROOT
} = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'config'));

const { listToolSchemas } = require(path.join(ROOT, 'dist', 'src', 'file_tools_router'));
const TOOL_MANIFEST = require('../src/mcp_tool_manifest.json');
const CANONICAL_TOOL_COUNT = listToolSchemas().length;
const MANIFEST_ENTRY_COUNT = Array.isArray(TOOL_MANIFEST.tools) ? TOOL_MANIFEST.tools.length : 0;
const TOOL_COUNTS = { canonical: CANONICAL_TOOL_COUNT, manifest: MANIFEST_ENTRY_COUNT };

const {
  BENCHMARKS_DIR,
  loadMigrationBenchmark,
  loadTrustBenchmark,
  loadGoalsBenchmark,
  buildMigrationSection,
  buildTrustBenchmarkSection,
  buildIsolatedAblationSection,
  buildLazySurfaceSection,
  buildGoalsLedgerSection
} = require('./generate_benchmark_sections.ts');

const MANAGED_START = '<!-- BENCHMARK:MANAGED:START -->';
const MANAGED_END = '<!-- BENCHMARK:MANAGED:END -->';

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

function computeTestSuiteCounts() {
  const testsDir = path.join(ROOT, 'tests');
  const unreleasedPrefixes = RELEASE_VERSION.startsWith('2.2.') ? ['test_yamanaka_'] : [];
  const entries = fs.readdirSync(testsDir);
  const discovered = entries.filter(
    (f) =>
      ((f.endsWith('.test.ts') || f.endsWith('.test.js')) || f.startsWith('test_') || f.startsWith('verify_')) &&
      (f.endsWith('.ts') || f.endsWith('.js')) &&
      f !== 'run_all.ts'
  );
  const unreleased = discovered.filter((f) => unreleasedPrefixes.some((p) => f.startsWith(p)));
  return {
    discovered: discovered.length,
    unreleased: unreleased.length,
    executed: discovered.length - unreleased.length
  };
}

/** Local measurement, printed on demand and never written to the document. */
function measureLocally() {
  const db = require('../dist/src/db');
  const { getSavingsReport, sanitizeLegacyRecords } = require('@konoha/kernel').dbSavings;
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
  } catch (err) {
    swallow(err, 'generate_benchmark:measureLocally:rtk');
  }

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

function buildManagedBody() {
  const suites = computeTestSuiteCounts();
  const maxFileMiB = Math.round(Number(MAX_FILE_BYTES) / (1024 * 1024));
  const chunkCharsFmt = Number(CHUNK_MAX_CHARS).toLocaleString('en-US');
  const snippetCharsFmt = Number(SEARCH_SNIPPET_MAX_CHARS).toLocaleString('en-US');
  const maxFilesFmt = Number(MAX_FILES_PER_ROOT).toLocaleString('en-US');

  return [
    '## 🏆 Combined Optimization Impact',
    '',
    'Konoha computes retrieval reduction via a single byte-weighted ratio across `tool_calls`:',
    '',
    '$$\\text{Combined Savings \\%} = \\text{round}\\left( \\frac{\\sum \\text{bytes\\_saved}}{\\sum \\text{total\\_library\\_bytes}} \\times 100 \\right)$$',
    '',
    'This captures tool-payload shrinkage rather than provider-billed prompt totals (Section 6B); no host profile telemetry lives here.',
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
    'Each bounded file tool logs `total_library_bytes` alongside `returned_bytes`; reduction equals `1 - sum(returned_bytes) / sum(total_library_bytes)`.',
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
    '- **Measurement Point**: raw UTF-8 `returned_bytes` before JSON-RPC framing.',
    '- **Transcript Cross-Check**: recorded payloads remain reproducible against transcript entries.',
    '',
    '### B. Live Tiktoken (`cl100k_base`) Sampling vs. the `/4` Heuristic',
    '- **Sampling**: `src/token_sampler.ts` compares `cl100k_base` counts on JSON, Markdown, and JS against `bytes / 4` via `--measure`.',
    '',
    '---',
    '',
    '## 3. 🔍 Native Code Intelligence (Hybrid AST + FTS5 + Granite) Savings',
    '',
    '`code_search` and `code_related` serve ranked, bounded snippets from the DB schema v12 index (code-intel DDL introduced in v7; Tree-sitter WASM AST + SQLite FTS5 + vector rerank) instead of whole files. The bounds below are constants, not measurements:',
    '',
    '| Surface | Hard Bound |',
    '|:---|:---|',
    `| Snippet per hit | ${CHUNK_MAX_LINES} lines / ${snippetCharsFmt} chars |`,
    `| Hits per query | ${SEARCH_MAX_HITS} |`,
    `| \`code_context\` chunk | ${chunkCharsFmt} chars |`,
    `| Indexed file | ${maxFileMiB} MiB / ${maxFilesFmt} files per root |`,
    '',
    'Source of every bound: `packages/domain/src/code_intel/config.ts` (`CHUNK_MAX_LINES`, `CHUNK_MAX_CHARS`, `SEARCH_MAX_HITS`, `SEARCH_SNIPPET_MAX_CHARS`, `MAX_FILE_BYTES`, `MAX_FILES_PER_ROOT`). Index build and retrieval timings are produced per run by `node scripts/bench_code_intel.ts`.',
    '',
    '---',
    '',
    '## 4. 🦀 RTK (Rust Token Killer) Empirical Savings',
    '',
    '`rtk` strips noisy CLI output lines before context injection; per-machine history stays local via `rtk gain --project --format json`.',
    '',
    '---',
    '',
    '## 5. ⚡ Real CPU & Memory Usage Telemetry',
    '',
    'Process memory and host CPU belong to `--measure`, never committed snapshots.',
    '',
    '| Architecture | Process model | Inter-agent communication |',
    '|:---|:---|:---|',
    `| **Konoha MCP Village (v${RELEASE_VERSION})** | One in-process daemon hosting every specialist | In-process calls, no IPC serialization |`,
    '| Multi-process microservices | One runtime per agent | HTTP or gRPC over loopback |',
    '| Containerized agent swarms | One container per agent | Bridge network and overlay filesystem |',
    '',
    '---',
    '',
    '## 📉 Resource and Measurement Limits',
    '',
    'Retrieval byte savings come from `tool_calls`, isolated checks run via `scripts/bench_goals.ts`, and provider-billed counts come from OpenCode runs (`scripts/bench_trust.ts`, `scripts/bench_ablation.ts`). Local latency and memory belong in `--measure` output.',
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
    buildIsolatedAblationSection(listToolSchemas),
    '',
    '---',
    '',
    buildLazySurfaceSection(listToolSchemas),
    '',
    '---',
    '',
    buildGoalsLedgerSection(),
    '',
    '---',
    '',
    '## 🧪 Quality Gates',
    '',
    '| Check | Command | Expected Result |',
    '|---|---|---|',
    `| Full Test Suite | \`rtk node tests/run_all.ts\` | ${suites.executed} executed suites pass (${suites.unreleased} experimental Yamanaka suites withheld on 2.2.*, out of ${suites.discovered} discovered) |`,
    '| Zero-AI-Slop Gate | `rtk npx aislop scan --changes` | 100/100 Healthy, 0 errors, 0 warnings |',
    `| Canonical API Sync | \`rtk node scripts/sync_canonical_api.ts --check\` | Exit 0 (all ${CANONICAL_TOOL_COUNT} canonical tools in sync) |`,
    '| Benchmark Sync | `rtk node scripts/generate_benchmark.ts --check` | Exit 0 (managed region in sync, no host telemetry) |',
    '| Goals Benchmark | `rtk node scripts/bench_goals.ts --check` | Exit 0 (13 pillars and 17-goal ledger verified, no host telemetry) |',
    '| Trust Benchmark | `rtk node scripts/bench_trust.ts --check` | Exit 0 (provider-reported totals consistent, no host paths) |',
    '',
    '---',
    '',
    '## Appendix — Superseded Historical Snapshot (v2.0.0 — 2026-08-04)',
    '',
    '> *Historical Note*: the figures below are the original manual snapshot captured on 2026-08-04, before live measurement replaced it. These 99% / 98% ratios were byte-weighted retrieval corpus ratios (`bytes_saved / total_library_bytes`) from an older host snapshot, **not** provider-billed end-to-end token savings. They are kept as release history and are not regenerated.',
    '',
    '| Period | Total Calls | Cumulative Saved | Token Reduction |',
    '|:---|:---:|:---:|:---:|',
    '| **Today** | 332 | ~111.81 MB (~29.3M tokens) | **99%** |',
    '| **Last 7 Days** | 609 | ~190.90 MB (~50.0M tokens) | **99%** |',
    '| **All Time** | 1,301 | ~290.47 MB (~76.1M tokens) | **98%** |'
  ].join('\n');
}

function mergeManagedRegion(existing: string, body: string): string {
  const startIdx = existing.indexOf(MANAGED_START);
  const endIdx = existing.indexOf(MANAGED_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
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

function validateBenchmarkContent(current: string) {
  const requiredAnchors = [
    '# 📊 Token Savings & Optimization Benchmark Report',
    '## 🏆 Combined Optimization Impact',
    '## 1. ⚡ Konoha MCP',
    '## 2. 🔬 Wire-Level Verification & Tiktoken Tokenization Accuracy',
    '## 3. 🔍 Native Code Intelligence (Hybrid AST + FTS5 + Granite) Savings',
    '## 4. 🦀 RTK (Rust Token Killer) Empirical Savings',
    '## 5. ⚡ Real CPU & Memory Usage Telemetry',
    '## 6D. 🎯 Konoha Goals & Problems Solved — Deterministic Benchmark & Honesty Ledger',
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

function extractCanonicalCountClaims(text: string): number[] {
  return [...String(text).matchAll(/(\d+)\s+canonical\s+tools?/gi)].map((m) => Number(m[1]));
}

function validateToolCountClaims(text: string) {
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

/** Telemetry and host-path patterns that must never reach committed docs or JSON artifacts. */
function validateNoTelemetry(text: string, label = 'BENCHMARK.md') {
  for (const pattern of TELEMETRY_PATTERNS) {
    const match = String(text).match(pattern);
    if (match) {
      throw new Error(`${label} leaks host telemetry: "${match[0].trim()}"`);
    }
  }
}

function validateBenchmarkJsonFiles(dirPath: string = BENCHMARKS_DIR) {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath).filter((f) => f.endsWith('.json')).sort();
  for (const file of entries) {
    const raw = fs.readFileSync(path.join(dirPath, file), 'utf8');
    validateNoTelemetry(raw, `docs/benchmarks/${file}`);
  }
}

function syncBenchmark(checkOnly = false) {
  const generated = generateBenchmarkMarkdown();
  validateBenchmarkJsonFiles();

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
      console.log('✓ docs/BENCHMARK.md managed region is in sync, and docs/benchmarks/*.json carry no host telemetry.');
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
  validateBenchmarkJsonFiles,
  loadMigrationBenchmark,
  loadTrustBenchmark,
  loadGoalsBenchmark,
  MANAGED_START,
  MANAGED_END,
  TOOL_COUNTS
};
