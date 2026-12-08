# 📊 Token Savings & Optimization Benchmark Report

> **Generated document, managed region.** Everything between the
> `BENCHMARK:MANAGED:START` and `BENCHMARK:MANAGED:END` markers is written by
> `node scripts/generate_benchmark.ts`; prose outside those markers is approved
> manually and survives regeneration. Measured numbers are never committed:
> each section names the command that reproduces them on your machine.

<!-- BENCHMARK:MANAGED:START -->
## 🏆 Combined Optimization Impact

Konoha accounts retrieval and operational savings with one byte-weighted formula, so a high-volume, low-payload subagent cannot skew the figure:

$$\text{Combined Savings \%} = \text{round}\left( \frac{\sum \text{bytes\_saved}}{\sum \text{total\_library\_bytes}} \times 100 \right)$$

`bytes_saved` and `total_library_bytes` are recorded per call in the `tool_calls` table. This metric measures tool-payload byte reduction, not end-to-end provider-billed tokens (which include fixed MCP tool-schema overhead and multi-turn prompt growth; see Section 6B for paired provider-reported measurements). This document states the method and the command; it deliberately carries no host-profile telemetry.

```bash
node scripts/generate_benchmark.ts --measure   # local figures as JSON
rtk gain --project --format json               # shell-side savings
```

---

## 1. ⚡ Konoha MCP

### Byte-Weighted Reduction

Each bounded file tool records the source size it could have returned (`total_library_bytes`) next to the payload it actually returned (`returned_bytes`). Reduction is `1 - sum(returned_bytes) / sum(total_library_bytes)` over the selected period, never an average of per-call percentages.

| Surface | What is measured | Reproduce with |
|:---|:---|:---|
| Bounded file reads | source bytes vs returned payload | `node scripts/generate_benchmark.ts --measure` |
| Shell filtering | input vs output tokens per command family | `rtk gain --project --format json` |
| Code intelligence | snippet bytes vs full-file bytes | `node scripts/bench_code_intel.ts` |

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
- **Sampling**: `src/token_sampler.ts` tokenizes real JSON, Markdown and JavaScript payloads with `cl100k_base` and compares the result with the `bytes / 4` heuristic.
- **Divergence**: the sampler reports the empirical bytes-per-token ratio and the heuristic error; it stores the measurement, not a committed number.
- **Telemetry Status**: read the sampler status from `node scripts/generate_benchmark.ts --measure`.

---

## 3. 🔍 Native Code Intelligence (Hybrid AST + FTS5 + Granite) Savings

`code_search` and `code_related` serve ranked, bounded snippets from the schema v7 index (Tree-sitter WASM AST + SQLite FTS5 + vector rerank) instead of whole files. The bounds below are constants, not measurements:

| Surface | Hard Bound |
|:---|:---|
| Snippet per hit | 40 lines / 2,000 chars |
| Hits per query | 20 |
| `code_context` chunk | 2,000 chars |
| Indexed file | 1 MiB / 20,000 files per root |

Source of every bound: `src/code_intel/config.ts` (`SEARCH_MAX_HITS`, `SEARCH_SNIPPET_MAX_CHARS`, `CHUNK_MAX_CHARS`, `MAX_FILE_BYTES`, `MAX_FILES_PER_ROOT`). Index build and retrieval timings are produced per run by `node scripts/bench_code_intel.ts`.

---

## 4. 🦀 RTK (Rust Token Killer) Empirical Savings

Shell commands routed through `rtk` are filtered to their useful lines. Reduction depends on the workload: a passing test suite collapses to one status line, while a small `grep` shrinks far less. `rtk gain` reports the per-command totals for the machine that ran them, and those totals stay on that machine.

```bash
rtk gain --project --format json   # per-project totals
rtk gain --format json             # global machine history
```

---

## 5. ⚡ Real CPU & Memory Usage Telemetry

Process memory, host profile and subsystem throughput are measured locally by `node scripts/generate_benchmark.ts --measure` and are deliberately excluded from this file: a committed snapshot would both leak the authoring host and go stale on the next machine.

Architectural comparison, which does not depend on a machine:

| Architecture | Process model | Inter-agent communication |
|:---|:---|:---|
| **Konoha MCP Village (v2.2.28)** | One in-process daemon hosting every specialist | In-process calls, no IPC serialization |
| Multi-process microservices | One runtime per agent | HTTP or gRPC over loopback |
| Containerized agent swarms | One container per agent | Bridge network and overlay filesystem |

---

## 📉 Resource and Measurement Limits

The repository measures retrieval savings through database telemetry (`tool_calls`) and `rtk gain`; it does not ship a controlled latency benchmark. Any latency figure must name the machine, the workload and the command that produced it, and therefore belongs in a run report rather than in this document.

---

## 6. 🔁 TypeScript Migration — Before vs After

Recorded with `scripts/bench_migration.js` on both trees with one workload, one Node build and one machine. The current TypeScript entrypoint is `scripts/bench_migration.ts`.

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
node scripts/bench_migration.ts <pre-migration-checkout>
node scripts/bench_migration.ts .
```

---

## 6B. 🤝 Paired Trust Benchmark (Provider-Reported Tokens, Per-Turn Delegates & Accuracy)

Recorded via `scripts/bench_trust.ts` at `eb185475` on `opencode 1.19.5` (`opencode/deepseek-v4.1-flash-free`). Counts come strictly from provider `step_finish` JSON events (`provider_reported`, no byte inference). Full per-turn records live in `docs/benchmarks/trust-benchmark.json`.

Sample: `N = 6` read-only codebase tasks (1 run/arm), `8` delegates (excluded: yamanaka). Baseline disables `konoha` and `aislop` via `OPENCODE_CONFIG_CONTENT`; treatment prefixes `/konoha` with `konoha` enabled. Accuracy uses exact JSON ground-truth matching.

Schema overhead control (`"Reply with only OK"`): baseline `12055` vs. treatment `12962` (**+907 tok/turn** across 58 canonical tools).

| Metric | Baseline | Treatment | Delta |
|:---|---:|---:|---:|
| Turns | 17 | 18 | +1 |
| Uncached input | 54560 | 64764 | +10204 |
| Cache read | 170752 | 198272 | +27520 |
| Output | 1109 | 1781 | +672 |
| **Total** | **226759** | **266094** | **+39335** (-17.35%) |
| **Accuracy** | **6/6 (100%)** | **6/6 (100%)** | 0 |

| Task | Turns | Base | Konoha | Delta | Pass |
|:---|:---:|---:|---:|---:|:---:|
| `T1_code_intel_bounds` | 3/3 | 42204 | 50370 | +8166 | 1/1 |
| `T2_manifest_and_version` | 3/3 | 36732 | 40674 | +3942 | 1/1 |
| `T3_savings_pct_guard` | 2/4 | 32239 | 63596 | +31357 | 1/1 |
| `T4_token_usage_keys` | 3/3 | 37809 | 40384 | +2575 | 1/1 |
| `T5_schema_version_and_usage_cols` | 4/3 | 51194 | 44501 | -6693 | 1/1 |
| `T6_ci_timeout_and_usage_sources` | 2/2 | 26581 | 26569 | -12 | 1/1 |

Per-delegate totals (per-turn arrays in `docs/benchmarks/trust-benchmark.json`):

| Delegate | Turns | Uncached In | Output | Cache Read | Total |
|:---|---:|---:|---:|---:|---:|
| `sannin` | 2 | 14031 | 182 | 11904 | 26324 |
| `genin` | 4 | 30269 | 380 | 67584 | 98448 |
| `kage` | 2 | 11458 | 98 | 11008 | 22761 |
| `chunin` | 3 | 32798 | 409 | 43264 | 77033 |
| `jonin` | 2 | 13731 | 118 | 11136 | 25209 |
| `anbu` | 4 | 29674 | 329 | 50304 | 80499 |
| `tokubetsu-jonin` | 2 | 11581 | 122 | 11136 | 23102 |
| `akatsuki` | 2 | 12432 | 194 | 11264 | 24210 |

Unmeasurable metrics:
- Direct MCP tools/call requests from external host IDEs do not transmit host LLM input/output tokens back into Konoha SQLite (0 of 9,274 live tool_calls rows carry provider input_tokens/output_tokens).
- Konoha provider_usage table currently records bridged gateway calls only and does not include agent or turn columns; per-turn delegate counts must be captured from host harness provider telemetry (e.g., opencode --format json).
- Yamanaka delegate is excluded per Konoha Maintenance Rule 6.

Limitations:
- Small sample (N=6 read-only tasks, 1 run/arm) on opencode/deepseek-v4.1-flash-free.
- Prompt cache reads shift with prefix warmth at execution time.
- Loading 58 canonical MCP tool schemas adds +9,797 tokens/turn in OpenCode, outweighing retrieval savings on short 2-4 turn tasks.
- Short inspection tasks hit a 100% accuracy ceiling on both arms and do not generalize to long multi-file refactors or other models.

```bash
node scripts/bench_trust.ts --run
node scripts/bench_trust.ts --check
```

---

### 6B.1 Isolated Ablation of Each Optimization

Six lookup prompts, run twice per arm, 5 levers plus a combined arm (72 provider-billed calls). Model `ninerouter/smd/deepseek-v4.1-flash-1017` served by the owner local gateway; control re-measured inside each repeat.

| Lever | Control | Treated | Delta | Per repeat | Exact answers |
|:---|---:|---:|---:|:---|:---|
| `full_58tools` | 416815 | 853023 | +104.65% | +116.15% / +94.67% | 12/12 versus 12/12 |
| `track1_core_tools` | 416815 | 533244 | +27.93% | +49.88% / +8.86% | 12/12 versus 12/12 |
| `track2_fastpath` | 416815 | 863224 | +107.1% | +129.46% / +87.67% | 12/12 versus 12/12 |
| `track3_tight_bounds` | 416815 | 845740 | +102.91% | +113.22% / +93.94% | 12/12 versus 12/12 |
| `combined_tracks_1_2_3` | 416815 | 553751 | +32.85% | +51.96% / +16.25% | 11/12 versus 12/12 |

Almost the entire effect came from hiding 54 of 58 advertised schemas, which erased roughly 77 points of penalty, whereas both wording tricks and tighter retrieval bounds sat inside the noise band, and stacking all three pushed the bill back above the single schema cut while also costing one answer.

Two identical controls differing by fifteen percent, plus repeat-level swings reaching tens of points, leave the middle variants statistically indistinguishable at this sample size even though none of them matched the control arm.

Payload math from the served `tools/list`: 58 names cost 31785 bytes, the core subset of 4 costs 2753.

Endpoint trouble shaped the run: OpenCode's usual `-free` route returned 402 for want of credit, rotating upstream accounts turned several aliases into 404 responses, and one free alias stalled mid-stream, so a dated alias on the local gateway carried the workload — a switch made after section 6B was recorded, which is why arithmetic across those two tables would be wrong.

---

## 6C. Lazy Tool Surface: Schema Only When `/konoha` Runs

Plain prompts used to rent MCP schemas they never invoked. OpenCode's per-agent tool map ends that: the server stays installed, default primaries hide its tools, a dedicated workflow agent receives them.

| Piece | Setting |
|:---|:---|
| `build`, `plan` | `tools: { "konoha_*": false, "aislop_*": false }` |
| `konoha-workflow` | primary agent, Konoha tools granted |
| `/konoha` prompt file | frontmatter `agent: konoha-workflow` |
| Subagents | untouched |

Verified by interrogation: a plain turn named thirteen non-MCP tools and zero MCP entries; `--agent konoha-workflow` named the 4 core names.

Both servers installed, both tool sets hidden, two repeats over six tasks:

| Metric | Control | Lazy | Gap |
|:---|---:|---:|---:|
| Uncached input | 27885 | 23619 | -4266 |
| Cached input | 406144 | 436480 | 30336 |
| Cache write | 0 | 0 | 0 |
| Output | 2205 | 2126 | -79 |
| Reasoning | 536 | 446 | -90 |
| Total | 436770 | 462671 | 25901 (+5.93%) |
| Turns | 33 | 34 | 1 |
| Exact answers | 12/12 | 12/12 | - |

Repeats disagreed in sign (-4.86% / +18.12%). Fewer uncached bytes, yet one extra turn pulled cached reads upward, and the control arm own fifteen-percent swing swallows the result. Schema gone: proven. Cheaper: unproven, and nobody should quote a saving from two repeats.

The same prompts under `--agent konoha-workflow` cost 387560 and scored 1/12 exact hits, because routing through `sannin` parks at Gate 1 awaiting a human verdict.

Gate behaviour, observed: a file lookup answers immediately; a routed request returns `awaiting_human` plus the plan path and picker link, and replying with `choice: "Compact and approve"` resumes and finishes it. The button itself stays unverified here — no terminal harness exists in this session — though the resume call hits the same verdict handler.

Gate precedence has its own regression: `tests/test_yolo_gate2_auto_signoff.ts` isolates `HOME` and `KONOHA_DB_PATH` and drives real gates. An explicit `konoha mode yolo` skips Gate 1 and Gate 2; plain HITL pauses at Gate 1 with a client picker; `KONOHA_HITL_MODE=enabled` outranks YOLO and restores the gate.

Honest limits: one workstation, one alias, two repeats, short prompts. Field-exact grading proves the answers, not the absence of invented prose; `12/12` is not a hallucination certificate.

---

## 🧪 Quality Gates

| Check | Command | Expected Result |
|---|---|---|
| Full Test Suite | `rtk node tests/run_all.ts` | 100% test suites pass (every `tests/test_*.ts`, auto-discovered) |
| Zero-AI-Slop Gate | `rtk aislop scan --changes` | 100/100 Healthy, 0 errors, 0 warnings |
| Canonical API Sync | `rtk node scripts/sync_canonical_api.ts --check` | Exit 0 (all 58 canonical tools in sync) |
| Benchmark Sync | `rtk node scripts/generate_benchmark.ts --check` | Exit 0 (managed region in sync, no host telemetry) |

---

## Appendix — Superseded Historical Snapshot (v2.0.0 — 2026-08-04)

> *Historical Note*: the figures below are the original manual snapshot captured on 2026-08-04, before live measurement replaced it. They are kept as release history and are not regenerated.

| Period | Total Calls | Cumulative Saved | Token Reduction |
|:---|:---:|:---:|:---:|
| **Today** | 332 | ~111.81 MB (~29.3M tokens) | **99%** |
| **Last 7 Days** | 609 | ~190.90 MB (~50.0M tokens) | **99%** |
| **All Time** | 1,301 | ~290.47 MB (~76.1M tokens) | **98%** |
<!-- BENCHMARK:MANAGED:END -->

---

## 7. Three-Way Architecture & Benchmark Comparison

This section compares three operating modes using verified repository invariants and committed benchmark records (`docs/benchmarks/ts-migration.json`, `docs/adr/ADR-0001-v3-layer-rules.md`, `src/code_intel/config.ts`, and `docs/architecture/TOKEN-BASELINE.md`). No machine-specific telemetry is embedded here. Run `node scripts/generate_benchmark.ts --measure`, `node scripts/bench_code_intel.ts`, and `node scripts/bench_migration.ts .` on your own host to capture local numbers.

### 7.1 Capability and Engineering Matrix

| Dimension | Without Konoha (Raw Harness) | With Konoha Legacy (Pre-v2.2.26 JS / Hybrid) | With Konoha Canonical TypeScript (v2.2.28) |
|---|---|---|---|
| **Core language and type safety** | Host harness only; no shared runtime contract | 355 JavaScript files in `src/`, 0 TypeScript files (`08a40c23`); JSDoc-only types | Strict TypeScript in `src/`, `bin/`, and `apps/web/` (`tsc --noEmit`, `noEmitOnError`), 0 handwritten legacy CJS exceptions, `packages/contracts/` and `packages/primitives/` workspace packages |
| **Layer boundary enforcement** | None | Provisional warn-only rules; 10 violating cross-domain edges (112 requires) | `pnpm check:layers` (`scripts/check_layers.ts --enforce`); 28 cross-domain edges and 19 workspace edges, 0 violating edges |
| **MCP tool surface** | Unbounded host file and shell calls | 57 tools plus 2 deprecated aliases and legacy fallbacks | 58 canonical tools in `src/mcp_tool_manifest.json`, zero deprecated aliases |
| **Context and file retrieval** | Full-file reads (`cat`, raw `grep`); unbounded prompt growth | Bounded `read_file_head` / `read_file_range` and SQLite FTS5 skill search | Same bounded reads plus hard-capped native code intel (`40 lines / 2,000 chars` per hit, max 20 hits) and deterministic `< 8 KB` prompts |
| **Code intelligence** | Whole-file scans or external grep | External search or early schema index without strict TS contracts | In-process Tree-sitter WASM (10 grammars) + SQLite FTS5 + Granite 97M / MiniLM rerank + LSP provenance (DB schema v11) |
| **Shell output compression** | Unfiltered stdout/stderr streamed into context | Optional `rtk` wrapping; manual discipline | Mandatory `rtk` prefix via `scripts/rtk_exec.ts`; test and build output condensed before entering context |
| **Web UI and backend API** | None | SvelteKit 2 / early JavaScript handlers | SvelteKit 3 (`^3.4.1`), Svelte 5 (`^5.59.2`), Vite 8, Tailwind CSS v4; HTTP/SSE/HITL implementation in `packages/adapters/src/http/`, with `src/web_server.ts` as entry/facade |
| **Install and upgrade path** | Manual per-client setup | In-place refresh with legacy `refreshExistingInstallation` and `HOME/.agents/skills` fallback | Forced no-legacy replacement (`cleanStaleRuntimeFiles()`, `installFileTools(true)`, `runForcedRuntimeSync()`, `--force` package flags, stale mirror pruning) |
| **Quality and safety gates** | None; generic LLM slop and unverified edits pass straight through | Partial anti-slop checks; manual review | Two-stage HITL picker gates (Gate 1 Plan, Gate 2 Delivery), `npx aislop scan` (100/100 target), `docs_ai_detector` (`<= 3.0%` ZeroGPT risk), Kage `>= 98%` gate |

### 7.2 Measured Performance and Token Footprint Comparison

| Metric / Surface | Without Konoha | With Konoha Legacy (`08a40c23`) | With Konoha Canonical TypeScript (`v2.2.26` baseline) | Source / Reproduction |
|---|---|---|---|---|
| **Cold-start instruction footprint** | Monolithic 45 KB+ workspace prompt files loaded every turn | Reduced via skill DB, partial legacy templates | Pointer contract `< 1.2 KB` (`1,097–1,211 bytes`); full rules loaded on demand via `get_skill` | `docs/ARCHITECTURE.md`, `tests/test_skill_pointer_budget.ts` |
| **Context payload byte reduction** | 0% baseline (raw files and full command logs) | Bounded retrieval active on file and skill tools | 60–90% tool-payload corpus byte reduction (`tool_calls`); end-to-end provider tokens depend on task length vs. `+9,797` tok/turn schema cost (see Section 6B) | `docs/benchmarks/trust-benchmark.json`, `node scripts/generate_benchmark.ts --measure` |
| **Router cold require (median, 7 runs)** | N/A (no MCP router) | `29.7 ms` | `44.11 ms` (shim `40.08 ms` vs direct `dist/` `40.29 ms`; zero measurable shim penalty) | `docs/benchmarks/ts-migration.json`, `node scripts/bench_migration.ts .` |
| **Warm `read_file_head` dispatch** | Unbounded full-file read | `0.40 ms` per call (200 warm iterations) | `0.46 ms` per call (200 warm iterations) | `docs/benchmarks/ts-migration.json`, `node scripts/bench_migration.ts .` |
| **Code search snippet ceiling** | Unbounded (full file per match) | Early index bounds | Hard-capped at `40 lines / 2,000 chars`, `20` hits, `1 MiB` max file | `src/code_intel/config.ts`, `node scripts/bench_code_intel.ts` |
| **Database schema & tables** | None | Earlier SQLite schema (v8/v9) | Schema v11 on built-in `node:sqlite` (53 base tables, 37 declared, WAL mode) | `packages/kernel/src/db_schema.ts`, `docs/DATABASE-ERD.md` |
| **Architecture boundary violations** | N/A | 10 violating edges (`112` requires) | 0 violating edges across 28 cross-domain and 19 workspace edges | `pnpm check:layers`, `docs/adr/ADR-0001-v3-layer-rules.md` |

### 7.3 Key Trade-Offs and Interpretation

1. **Cold-start delta versus compile-time safety:** Moving from the `08a40c23` JavaScript tree to the `v2.2.26` TypeScript tree increased cold router require time from `29.7 ms` to `44.11 ms` on the reference Linux Node v24.22.2 run (`+14.41 ms`). The shim-isolation measurement (`40.08 ms` via `src/` shim versus `40.29 ms` direct `dist/` require) confirms the `.js` compatibility shim adds no measurable overhead. Extra runtime features and tool modules account for that delta rather than TypeScript compilation itself.
2. **Steady-state dispatch parity:** Warm tool dispatch (`0.46 ms` vs `0.40 ms`) remains sub-millisecond, far below LLM inference latency.
3. **Eliminating silent drift:** Compared with both raw harnesses and the legacy JS build, `v2.2.28` closes silent failure modes through enforced layer rules, forced clean-slate upgrades, zero deprecated aliases, native OOXML writers, self-contained `dist/` bundles, and deterministic HITL approval gates.

---

## 8. Paired 30-Task SWE-bench Verified Mini Benchmark (Antigravity CLI)

Dataset `swebench_30_opt_v2` (`git_head: 25c83c72`, `sandbox_mode: bwrap`) evaluates `no_konoha` versus `with_konoha` over 30 deterministic tickets (`60` executions). Sourced by joining `MariusHobbhahn/swe-bench-verified-mini` with `SWE-bench/SWE-bench_Verified`, it selects the leading 15 ascending `instance_id` entries from `django/django` plus `sphinx-doc/sphinx`. Headless Antigravity CLI (`agy` `1.5.25`, `gemini-4-hydrogen-low`, `--dangerously-skip-permissions`) patched every checkout ahead of Docker `swebench.harness.run_evaluation` (`4` workers), logging `provider_reported` telemetry (`byte_inference_used: false`) into `docs/benchmarks/swebench-verified-30-low.json` using `scripts/bench_swebench.ts`, `scripts/bench_swebench_lib.ts`, and `scripts/bench_swebench_docker.ts`.

### 8.1 Current Summary (`swebench_30_opt_v2`)

| Metric | `no_konoha` | `with_konoha` | Variance |
|---|---:|---:|---:|
| **Solved** | `25/30` (`83.33%`) | `26/30` (`86.67%`) | `+1` |
| **Valid patches** | `30/30` | `30/30` | `0` |
| **Elapsed duration** | `1,203.58s` (`40.12s`/task) | `1,526.80s` (`50.89s`/task) | `+323.22s` (`+26.86%`) |
| **Turns / Steps / Tool calls** | `30` / `324` / `422` | `30` / `302` / `358` | `0` / `-22` / `-64` |
| **Raw `read_file` / `run_command`** | `94` / `279` | `0` / `145` | `-94` / `-134` |
| **Konoha MCP (`30/30` booted)** | `0` | `170` (`read_file_range`: `80`, `token_efficient_grep`: `71`, `code_symbol`: `13`, `find_files_clean`: `6`) | `+170` |
| **Uncached input** | `1,132,181` | `1,096,458` | `-35,723` |
| **Output (thinking)** | `121,901` (`60,649`) | `115,800` (`55,462`) | `-6,101` (`-5,187`) |
| **Cache read** | `3,688,196` | `3,755,380` | `+67,184` |
| **Combined billed (`input + output`)** | `1,254,082` | `1,212,258` | `-41,824` (`-3.34%`) |
| **Nominal USD** | `$2.889145` | `$2.794840` | `-$0.094305` (`-3.26%`) |

Twenty-five pairs matched, leaving zero baseline-only wins alongside one Konoha-exclusive fix (`sphinx-doc__sphinx-7985`). Four tickets missed both arms: `django__django-11885`, `sphinx-doc__sphinx-11510`, `sphinx-doc__sphinx-7590`, `sphinx-doc__sphinx-7748`. Every `code_symbol` invocation (`13/13`) returned non-empty matches (`code_search: 0`, `code_impact: 0`), though `13` synchronous initial auto-indexes (`24.3s–26.6s` apiece) explain the `+323.22s` runtime increase.

### 8.2 Per-Repo Split (`v2`)

| Repository (`15` tickets each) | `no_konoha` (`Time`) | `with_konoha` (`Time`) | `no_konoha` Sum | `with_konoha` Sum | Gap |
|---|---|---|---:|---:|---:|
| `django/django` | `14/15` (`510.87s`) | `14/15` (`752.71s`) | `575,540` | `598,495` | `+22,955` (`+3.99%`) |
| `sphinx-doc/sphinx` | `11/15` (`692.71s`) | `12/15` (`774.08s`) | `678,542` | `613,763` | `-64,779` (`-9.55%`) |

### 8.3 Changelog Comparison (`swebench_30_low_v1` to `swebench_30_opt_v2`)

Six engineering changes separate `swebench_30_low_v1` (`git_head: 81f3263b`, `host_isolated`) from `swebench_30_opt_v2` (`git_head: 25c83c72`, `bwrap`). They include `KONOHA_MCP_PROFILE=code` (`apps/mcp-server/src/file_tools_mcp.ts`), `AUTO_INDEX_MAX_FILES=10000` (`packages/domain/src/code_intel/auto_index.ts`, `packages/domain/src/code_intel/tools.ts`), compact MCP signatures (`src/templates/AGENTS.md`, `src/templates/GEMINI.md`), symmetric `bwrap` check guidance (`scripts/bench_swebench_lib.ts`), plus OS sandboxing (`scripts/bench_swebench_docker.ts` backed by `scripts/swebench_net_proxy.py`, `scripts/swebench_keyring_proxy.py`, `scripts/swebench_dbus_session.conf`).

| `with_konoha` Metric | `v1` (`81f3263b`, `host_isolated`) | `v2` (`25c83c72`, `bwrap`) | Shift |
|---|---|---|---|
| **Solved** | `26/30` (`86.67%`, tied `26/30`) | `26/30` (`86.67%`, `+1` vs `25/30`, `0` losses) | `+1` margin |
| **Combined (`input + output`)** | `1,751,919` (`+67,203` / `+3.99%` vs `v1`) | `1,212,258` (`-41,824` / `-3.34%` vs `v2`) | `-539,661` (`v1 -> v2`) |
| **Billed USD** | `$4.110557` (`+$0.258318` vs `v1`) | `$2.794840` (`-$0.094305` vs `v2`) | `-$1.315717` (`v1 -> v2`) |
| **Elapsed duration** | `2,109.51s` (`70.32s`/task) | `1,526.80s` (`50.89s`/task) | `-582.71s` |
| **Tool calls (`read_file` / `run_command`)** | `587` (`59` / `249`) | `358` (`0` / `145`) | `-229` (`-59` / `-104`) |
| **Konoha MCP (`symbol`/`find`/`grep`/`range`)** | `0` / `0` / `108` / `101` | `13` (`13/13` hits) / `6` / `71` / `80` | `+13` / `+6` / `-37` / `-21` |

Spanning `143` `rtk` shell calls in `v2`, all `5` errors stemmed from missing `pytest` (`os error 2`) beneath `/opt` `tmpfs` within `bwrap`, with zero `ENV=VAL` syntax faults.

| Tracked Instance (`✓` pass, `✗` fail) | `v1` (`no_konoha` / `with_konoha`) | `v2` (`no_konoha` / `with_konoha`) | `v2` Grading & Token Shift |
|---|---|---|---|
| `django__django-11790` | `✓` (`46,659`) / `✗` (`54,204`) | `✓` (`43,784`) / `✓` (`38,662`) | `-11.7%` vs `no_konoha`, `-28.7%` vs `v1` `with_konoha` |
| `sphinx-doc__sphinx-7590` | `✗` (`97,653`) / `✗` (`83,001`) | `✗` (`90,476`) / `✗` (`63,706`) | `0/1` F2P, `24/24` P2P (`-29.6%` vs `no_konoha`) |
| `sphinx-doc__sphinx-11510` | `✗` (`72,744`) / `✗` (`53,222`) | `✗` (`51,584`) / `✗` (`58,715`) | `1/2` F2P, `7/7` P2P |
| `sphinx-doc__sphinx-7748` | `✗` (`68,730`) / `✗` (`78,497`) | `✗` (`49,434`) / `✗` (`42,206`) | `0/2` F2P, `12/12` P2P (`-14.6%` vs `no_konoha`) |
| `django__django-11885` | `✗` (`58,905`) / `✓` (`120,095`) | `✗` (`43,275`) / `✗` (`51,775`) | `1/1` F2P, `41/43` P2P |
| `sphinx-doc__sphinx-7985` | `✓` / `✓` | `✗` (`44,055`) / `✓` (`46,663`) | Unique `with_konoha` solve in `v2` |

### 8.4 Trade-Offs, Sandbox Boundary, and Next Steps

1. **Lazy catalogs vs cold indexing:** Antigravity CLI avoids OpenCode's `+9,797` tok/turn catalog penalty (Section 6B) while trimming `3.34%` tokens overall, whereas on-demand first-query `code_symbol` indexing adds `24.3s–26.6s` across 13 uncached queries.
2. **Containment boundary:** Baseline `81f3263b` (`"sandbox_mode": "host_isolated"`) ran `agy` under isolated per-run `HOME`/`XDG_*`/`KONOHA_HOME` directories (`allowNonWorkspaceAccess: false`) preceding Docker evaluation. Run `25c83c72` wraps `agy` through fail-closed `bwrap` (`--unshare-net`, `--unshare-ipc`, `--unshare-pid`, minimal OS rootfs hiding `/var`, `/home`, `/opt`, `/usr/local`), routing egress strictly over `scripts/swebench_net_proxy.py` (`CONNECT` allowlist) plus exposing solely `{'service': 'gemini', 'username': 'antigravity'}` using `scripts/swebench_keyring_proxy.py` alongside `scripts/swebench_dbus_session.conf`; said inference credential stays readable inside `bwrap`, yet host keyring secrets, X11, LXD, loopback sockets, and arbitrary external traffic remain blocked.
3. **Sample scope:** Observations cover `N = 30` paired trials (`1` run/arm) targeting `gemini-4-hydrogen-low` over two Python repositories.
4. **Remaining optimization targets:** Prewarm `code_index` asynchronously at MCP startup to eliminate the ~25s blocking pause, encourage `code_impact` preceding multi-caller symbol edits, and probe once to skip absent `/opt` `pytest` under sandboxing.

```bash
node scripts/bench_swebench.ts --run --max-workers 4
node scripts/bench_swebench.ts --check
```

