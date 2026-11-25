# 📊 Token Savings & Optimization Benchmark Report

> **Generated document, managed region.** Everything between the
> `BENCHMARK:MANAGED:START` and `BENCHMARK:MANAGED:END` markers is written by
> `node scripts/generate_benchmark.js`; prose outside those markers is approved
> manually and survives regeneration. Measured numbers are never committed:
> each section names the command that reproduces them on your machine.

<!-- BENCHMARK:MANAGED:START -->
## 🏆 Combined Optimization Impact

Konoha accounts retrieval and operational savings with one byte-weighted formula, so a high-volume, low-payload subagent cannot skew the figure:

$$\text{Combined Savings \%} = \text{round}\left( \frac{\sum \text{bytes\_saved}}{\sum \text{total\_library\_bytes}} \times 100 \right)$$

`bytes_saved` and `total_library_bytes` are recorded per call in the `tool_calls` table. This document states the method and the command; it deliberately carries no measured values, because those describe one machine at one moment.

```bash
node scripts/generate_benchmark.js --measure   # local figures as JSON
rtk gain --project --format json               # shell-side savings
```

---

## 1. ⚡ Konoha MCP

### Byte-Weighted Reduction

Each bounded file tool records the source size it could have returned (`total_library_bytes`) next to the payload it actually returned (`returned_bytes`). Reduction is `1 - sum(returned_bytes) / sum(total_library_bytes)` over the selected period, never an average of per-call percentages.

| Surface | What is measured | Reproduce with |
|:---|:---|:---|
| Bounded file reads | source bytes vs returned payload | `node scripts/generate_benchmark.js --measure` |
| Shell filtering | input vs output tokens per command family | `rtk gain --project --format json` |
| Code intelligence | snippet bytes vs full-file bytes | `node scripts/bench_code_intel.js` |

Measured call types. Each one reports the source size it replaced, so the reduction is comparable across tools:

| Call type | What the payload replaces |
|:---|:---|
| `read_file_range` | a whole-file read, capped at the requested line window |
| `find_skill` | a full skill document, reduced to a keyword match |
| `list_skills` | a full skill index scan, reduced to one row per skill |
| `get_skill` | a skill plus its references, trimmed to the requested section |

---

## 2. 🔬 Wire-Level Verification & Tiktoken Tokenization Accuracy

### A. Wire-Level Payload Measurement (`returned_bytes`)
- **Measurement Point**: `returned_bytes` is the raw payload text length (`Buffer.byteLength(text, "utf8")`) before the JSON-RPC envelope.
- **Protocol Framing**: the MCP envelope (`{"jsonrpc":"2.0",...}`) adds a small, constant transport overhead that this metric excludes on purpose.
- **Transcript Cross-Check**: any recorded payload can be re-measured against the transcript entry that produced it.

### B. Live Tiktoken (`cl100k_base`) Sampling vs. the `/4` Heuristic
- **Sampling**: `src/token_sampler.js` tokenizes real JSON, Markdown and JavaScript payloads with `cl100k_base` and compares the result with the `bytes / 4` heuristic.
- **Divergence**: the sampler reports the empirical bytes-per-token ratio and the heuristic error; it stores the measurement, not a committed number.
- **Telemetry Status**: read the sampler status from `node scripts/generate_benchmark.js --measure`.

---

## 3. 🔍 Native Code Intelligence (Hybrid AST + FTS5 + Granite) Savings

`code_search` and `code_related` serve ranked, bounded snippets from the schema v7 index (Tree-sitter WASM AST + SQLite FTS5 + vector rerank) instead of whole files. The bounds below are constants, not measurements:

| Surface | Hard Bound |
|:---|:---|
| Snippet per hit | 40 lines / 2,000 chars |
| Hits per query | 20 |
| `code_context` chunk | 2,000 chars |
| Indexed file | 1 MiB / 20,000 files per root |

Source of every bound: `src/code_intel/config.ts` (`SEARCH_MAX_HITS`, `SEARCH_SNIPPET_MAX_CHARS`, `CHUNK_MAX_CHARS`, `MAX_FILE_BYTES`, `MAX_FILES_PER_ROOT`). Index build and retrieval timings are produced per run by `node scripts/bench_code_intel.js`.

---

## 4. 🦀 RTK (Rust Token Killer) Empirical Savings

Shell commands routed through `rtk` are filtered to their useful lines. Reduction depends on the workload: a passing test suite collapses to one status line, while a small `grep` shrinks far less. `rtk gain` reports the per-command totals for the machine that ran them, and those totals stay on that machine.

```bash
rtk gain --project --format json   # per-project totals
rtk gain --format json             # global machine history
```

---

## 5. ⚡ Real CPU & Memory Usage Telemetry

Process memory, host profile and subsystem throughput are measured locally by `node scripts/generate_benchmark.js --measure` and are deliberately excluded from this file: a committed snapshot would both leak the authoring host and go stale on the next machine.

Architectural comparison, which does not depend on a machine:

| Architecture | Process model | Inter-agent communication |
|:---|:---|:---|
| **Konoha MCP Village (v2.2.26)** | One in-process daemon hosting every specialist | In-process calls, no IPC serialization |
| Multi-process microservices | One runtime per agent | HTTP or gRPC over loopback |
| Containerized agent swarms | One container per agent | Bridge network and overlay filesystem |

---

## 📉 Resource and Measurement Limits

The repository measures retrieval savings through database telemetry (`tool_calls`) and `rtk gain`; it does not ship a controlled latency benchmark. Any latency figure must name the machine, the workload and the command that produced it, and therefore belongs in a run report rather than in this document.

---

## 6. 🔁 TypeScript Migration — Before vs After

Measured by `scripts/bench_migration.js` on both trees with one workload, one Node build and one machine.

| Metric | Pre-migration (`08a40c23`) | Post-migration |
|:---|:---:|:---:|
| Canonical tools | 57 | 58 |
| Cold require, median of 7 runs (ms) | 29.7 | 44.11 |
| Dispatch `read_file_head`, per call (ms) | 0.4 | 0.46 |

Shim indirection measured alone in the post-migration tree:

| Path | Cold require, median (ms) |
|:---|:---:|
| `require('./src/file_tools_router') -> src shim -> dist` | 40.08 |
| `require('./dist/file_tools_router.js')` | 40.29 |

Workload: require('./src/file_tools_router') in a fresh process, listToolSchemas() called once and dispatchTool('read_file_head', { path: 'README.md', max_lines: 50 }); median of 7 cold processes; dispatch per_call = total / iterations in one warm process. Node v24.22.2, linux-x64.

Caveats:
- The pre-migration revision is a full checkout from 2026-11-22, so the interval also contains unrelated commits (tool count 57 to 58, database and skills changes). The whole-interval delta cannot be attributed to the migration alone.
- The shim-isolation run measures the migration artifact directly: the shim and the direct dist require are within run-to-run noise of each other, so the shim adds no measurable cold-start cost.
- Cold require includes module parsing and any top-level initialisation in the router, not only file I/O; it is not a pure import benchmark.
- Numbers describe one machine and one Node build. They are recorded here as measured, and the command above reproduces them.

```bash
# Reproduce: check out the pre-migration revision, then measure both trees
node scripts/bench_migration.js <pre-migration-checkout>
node scripts/bench_migration.js .
```

---

## 🧪 Quality Gates

| Check | Command | Expected Result |
|---|---|---|
| Full Test Suite | `rtk node tests/run_all.js` | 100% test suites pass (every `tests/test_*.js`, auto-discovered) |
| Zero-AI-Slop Gate | `rtk aislop scan --changes` | 100/100 Healthy, 0 errors, 0 warnings |
| Canonical API Sync | `rtk node scripts/sync_canonical_api.js --check` | Exit 0 (all 58 canonical tools in sync) |
| Benchmark Sync | `rtk node scripts/generate_benchmark.js --check` | Exit 0 (managed region in sync, no host telemetry) |

---

## Appendix — Superseded Historical Snapshot (v2.0.0 — 2026-08-04)

> *Historical Note*: the figures below are the original manual snapshot captured on 2026-08-04, before live measurement replaced it. They are kept as release history and are not regenerated.

| Period | Total Calls | Cumulative Saved | Token Reduction |
|:---|:---:|:---:|:---:|
| **Today** | 332 | ~111.81 MB (~29.3M tokens) | **99%** |
| **Last 7 Days** | 609 | ~190.90 MB (~50.0M tokens) | **99%** |
| **All Time** | 1,301 | ~290.47 MB (~76.1M tokens) | **98%** |
<!-- BENCHMARK:MANAGED:END -->
