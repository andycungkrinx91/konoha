# 📊 Token Savings & Optimization Benchmark Report

> **Generated document, managed region.** Everything between the
> `BENCHMARK:MANAGED:START` and `BENCHMARK:MANAGED:END` markers is written by
> `node scripts/generate_benchmark.ts`; prose outside those markers is approved
> manually and survives regeneration. Host-specific machine telemetry is never
> committed; versioned, reproducible benchmark datasets live in
> `docs/benchmarks/*.json` with commit SHA, harness, sample size, and caveats,
> and each section names the command to reproduce local figures.

<!-- BENCHMARK:MANAGED:START -->
## 🏆 Combined Optimization Impact

Konoha computes retrieval reduction via a single byte-weighted ratio across `tool_calls`:

$$\text{Combined Savings \%} = \text{round}\left( \frac{\sum \text{bytes\_saved}}{\sum \text{total\_library\_bytes}} \times 100 \right)$$

This captures tool-payload shrinkage rather than provider-billed prompt totals (Section 6B); no host profile telemetry lives here.

```bash
node scripts/generate_benchmark.ts --measure   # local figures as JSON
rtk gain --project --format json               # shell-side savings
```

---

## 1. ⚡ Konoha MCP

### Byte-Weighted Reduction

Each bounded file tool logs `total_library_bytes` alongside `returned_bytes`; reduction equals `1 - sum(returned_bytes) / sum(total_library_bytes)`.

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
- **Measurement Point**: raw UTF-8 `returned_bytes` before JSON-RPC framing.
- **Transcript Cross-Check**: recorded payloads remain reproducible against transcript entries.

### B. Live Tiktoken (`cl100k_base`) Sampling vs. the `/4` Heuristic
- **Sampling**: `src/token_sampler.ts` compares `cl100k_base` counts on JSON, Markdown, and JS against `bytes / 4` via `--measure`.

---

## 3. 🔍 Native Code Intelligence (Hybrid AST + FTS5 + Granite) Savings

`code_search` and `code_related` serve ranked, bounded snippets from the DB schema v12 index (code-intel DDL introduced in v7; Tree-sitter WASM AST + SQLite FTS5 + vector rerank) instead of whole files. The bounds below are constants, not measurements:

| Surface | Hard Bound |
|:---|:---|
| Snippet per hit | 40 lines / 2,000 chars |
| Hits per query | 20 |
| `code_context` chunk | 1,800 chars |
| Indexed file | 1 MiB / 20,000 files per root |

Source of every bound: `packages/domain/src/code_intel/config.ts` (`CHUNK_MAX_LINES`, `CHUNK_MAX_CHARS`, `SEARCH_MAX_HITS`, `SEARCH_SNIPPET_MAX_CHARS`, `MAX_FILE_BYTES`, `MAX_FILES_PER_ROOT`). Index build and retrieval timings are produced per run by `node scripts/bench_code_intel.ts`.

---

## 4. 🦀 RTK (Rust Token Killer) Empirical Savings

`rtk` strips noisy CLI output lines before context injection; per-machine history stays local via `rtk gain --project --format json`.

---

## 5. ⚡ Real CPU & Memory Usage Telemetry

Process memory and host CPU belong to `--measure`, never committed snapshots.

| Architecture | Process model | Inter-agent communication |
|:---|:---|:---|
| **Konoha MCP Village (v2.2.43)** | One in-process daemon hosting every specialist | In-process calls, no IPC serialization |
| Multi-process microservices | One runtime per agent | HTTP or gRPC over loopback |
| Containerized agent swarms | One container per agent | Bridge network and overlay filesystem |

---

## 📉 Resource and Measurement Limits

Retrieval byte savings come from `tool_calls`, isolated checks run via `scripts/bench_goals.ts`, and provider-billed counts come from OpenCode runs (`scripts/bench_trust.ts`, `scripts/bench_ablation.ts`). Local latency and memory belong in `--measure` output.

---

## 6. 🔁 TypeScript Migration: Before vs After

Recorded with `scripts/bench_migration.ts` on one Node build and machine (current TS entrypoint: `scripts/bench_migration.ts`).

| Metric | Pre-migration (`08a40c23`) | Post-migration (`bbf4a6c9 (v2.2.33 P7)`) |
|:---|:---:|:---:|
| Canonical tools | 57 | 60 |
| Cold require, median of 7 runs (ms) | 29.7 | 19.49 |
| Dispatch `read_file_head`, per call (ms) | 0.4 | 0.77 |

Workspace shim indirection (`node scripts/bench_migration.ts . --shim-isolation`):

| Path | Cold require, median (ms) |
|:---|:---:|
| `require('./dist/src/file_tools/read_file_head.js')` | 19.93 |
| `require('./packages/domain/dist/file_tools/read_file_head.js')` | 17.72 |

Workload: require('./dist/src/file_tools_router.js') in a fresh process, listToolSchemas() called once; dispatchTool('read_file_head', { path: 'README.md', max_lines: 50 }) (v24.22.2, linux-x64).

Caveats:
- Pre-migration `08a40c23` (2026-11-22) predates 57->60 tools, schema v12, Vault, and skills, so whole-interval changes cannot be attributed to the migration alone.
- Phase P7 eliminated an earlier 95.8 ms cold / 2.57 ms dispatch barrel regression by routing file tools via `@konoha/domain/file_tools/*` subpaths, caching manifest lookups, and lazy-loading kernel state.
- `--shim-isolation` compares `dist/src/file_tools/read_file_head.js` directly against `@konoha/domain/file_tools/read_file_head` (~2.2 ms cold indirection on Linux).

```bash
# Reproduce: check out the pre-migration revision, then measure both trees
node scripts/bench_migration.ts <pre-migration-checkout>
node scripts/bench_migration.ts .
node scripts/bench_migration.ts . --shim-isolation
```

---

## 6B. 🤝 Paired Trust Benchmark (Provider-Reported Tokens, Per-Turn Delegates & Accuracy)

Recorded at `eb185475` via `scripts/bench_trust.ts` on `opencode 1.19.5` (`opencode/deepseek-v4.1-flash-free`) using `provider_reported` `step_finish` events (no byte inference). Details live in `docs/benchmarks/trust-benchmark.json`.

Sample: `N = 6` tasks (1x/arm), `8` delegates (excluding yamanaka). Baseline disables `konoha`/`aislop`; treatment enables `/konoha`. Exact JSON matching scores accuracy.

Control (`"Reply with only OK"`): `12055` vs `12962` (**+907 tok/turn** under 4-tool `core` at `eb185475`, 58 total tools).

| Metric | Baseline | Treatment | Delta |
|:---|---:|---:|---:|
| Turns | 17 | 18 | +1 |
| Uncached input | 54560 | 64764 | +10204 |
| Cache read | 170752 | 198272 | +27520 |
| Output | 1109 | 1781 | +672 |
| **Total** | **226759** | **266094** | **+39335** (+17.35% more tokens; -17.35% net savings) |
| **Accuracy** | **6/6 (100%)** | **6/6 (100%)** | 0 |

| Task | Turns | Base | Konoha | Delta | Pass |
|:---|:---:|---:|---:|---:|:---:|
| `T1_code_intel_bounds` | 3/3 | 42204 | 50370 | +8166 | 1/1 |
| `T2_manifest_and_version` | 3/3 | 36732 | 40674 | +3942 | 1/1 |
| `T3_savings_pct_guard` | 2/4 | 32239 | 63596 | +31357 | 1/1 |
| `T4_token_usage_keys` | 3/3 | 37809 | 40384 | +2575 | 1/1 |
| `T5_schema_version_and_usage_cols` | 4/3 | 51194 | 44501 | -6693 | 1/1 |
| `T6_ci_timeout_and_usage_sources` | 2/2 | 26581 | 26569 | -12 | 1/1 |

Per-delegate totals:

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
- Direct MCP tools/call requests from external host IDEs do not transmit host LLM input/output tokens back into Konoha SQLite tool_calls.
- Konoha provider_usage table currently records bridged gateway calls only and does not include agent or turn columns; per-turn delegate counts must be captured from host harness provider telemetry (e.g., opencode --format json).
- Yamanaka delegate is excluded while withheld as experimental on 2.2.* (docs/architecture/SCOPE.md; tests/run_all.ts UNRELEASED_PREFIXES).

Limitations:
- Small sample (N=6 read-only tasks, 1 run/arm) on opencode/deepseek-v4.1-flash-free.
- Prompt cache reads shift with prefix warmth at execution time.
- In the eb185475 OpenCode run, schema_overhead_control measured +907 tok/turn under the 4-tool core profile (58 total tools at that revision), whereas loading all 58 schemas in token-optimization-ablation.json added +104.65% total tokens on short 2-4 turn lookups.
- Short inspection tasks hit a 100% accuracy ceiling on both arms and do not generalize to long multi-file refactors or other models.

```bash
node scripts/bench_trust.ts --run
node scripts/bench_trust.ts --check
```

---

### 6B.1 Isolated Ablation of Each Optimization

Six prompts, 2x/arm, 5 treated variants plus shared baseline (72 billed calls) at `eb185475` on `ninerouter/smd/deepseek-v4.1-flash-1017`.

| Lever | Control | Treated | Delta | Per repeat | Exact answers |
|:---|---:|---:|---:|:---|:---|
| `full_58tools` | 416815 | 853023 | +104.65% | +116.15% / +94.67% | 12/12 vs 12/12 |
| `track1_core_tools` | 416815 | 533244 | +27.93% | +49.88% / +8.86% | 12/12 vs 12/12 |
| `track2_fastpath` | 416815 | 863224 | +107.1% | +129.46% / +87.67% | 12/12 vs 12/12 |
| `track3_tight_bounds` | 416815 | 845740 | +102.91% | +113.22% / +93.94% | 12/12 vs 12/12 |
| `combined_tracks_1_2_3` | 416815 | 553751 | +32.85% | +51.96% / +16.25% | 11/12 vs 12/12 |

Hiding 54 of 58 schemas (4 core left) cut ~77 points at `eb185475`. Wording tweaks and tighter bounds stayed inside repeat noise, while combining all three raised cost and missed one answer.

Both shared controls drifted 15%, leaving middle variants indistinguishable across repeat swings.

Live `tools/list`: 60 tools = 31955 B; 4-tool core = 2753 B.

OpenCode `-free` returned HTTP 402 and rotating aliases returned 404 or stalled, so a dated local gateway alias ran after Section 6B.

---

## 6C. Lazy Tool Surface: Schema Only When `/konoha` Runs

OpenCode per-agent visibility keeps the server installed while hiding tools from `build`/`plan` and granting them only to `konoha-workflow`.

| Piece | Setting |
|:---|:---|
| `build`, `plan` | `tools: { "konoha_*": false, "aislop_*": false }` |
| `konoha-workflow` | primary agent, Konoha tools granted |
| `/konoha` prompt file | frontmatter `agent: konoha-workflow` |
| Subagents | untouched |

Interrogation check: plain turns saw 13 non-MCP tools and 0 MCP entries; `--agent konoha-workflow` saw the 4 core entries.

### 6C.1 Dual-Server Lazy Opt-In (`docs/benchmarks/lazy-optin-aislop-ablation.json`)

Two repeats over six tasks comparing clean baseline (`436,770`) against `lazy_optin_default_turn` with `konoha_*` and `aislop_*` hidden:

| Metric | Control | Lazy | Delta |
|:---|---:|---:|---:|
| Uncached in | 27885 | 23619 | -4266 |
| Cached read | 406144 | 436480 | +30336 |
| Cache write | 0 | 0 | 0 |
| Output | 2205 | 2126 | -79 |
| Reasoning | 536 | 446 | -90 |
| Total | 436770 | 462671 | +25901 (+5.93%) |
| Turns | 33 | 34 | +1 |
| Exact hits | 12/12 | 12/12 | n/a |

Repeats split (-4.86% / +18.12%); uncached input dropped while an extra turn raised cache reads inside baseline noise, proving schema removal but not net savings.

### 6C.2 Konoha-Only Lazy Opt-In vs. Workflow Agent (`docs/benchmarks/lazy-optin-ablation.json`)

Separate two-repeat comparison against its own clean control (`469,384`):

| Variant | Control | Treated | Delta | Per repeat | Exact |
|:---|---:|---:|---:|:---|:---|
| `lazy_optin_default_turn` | 469384 | 478368 | +8984 (+1.91%) | -12.49% / +19.82% | 12/12 |
| `konoha_workflow_agent` | 469384 | 387560 | -81824 (-17.43%) | -19.67% / -14.66% | 1/12 |

`konoha_workflow_agent` stops at Gate 1 (`1/12` direct JSON because 11 runs returned the approval prompt).

Plain lookups answer directly, whereas routed tasks return `awaiting_human` until `choice: "Compact and approve"` resumes execution via the verdict handler.

`tests/test_yolo_surface.ts` enforces gate precedence: `konoha mode yolo` bypasses Gate 1/2, default HITL pauses with a picker, and `KONOHA_HITL_MODE=enabled` restores gates.

Scope limits: one machine, one alias, two repeats, short queries; field equality never certifies prose.

---

## 6D. 🎯 Konoha Goals & Problems Solved: Deterministic Benchmark & Honesty Ledger

Measured inside `os.tmpdir()` via `scripts/bench_goals.ts` (`v2.2.43`, `fd55c5eb`, Node v24.22.2, linux-x64). Full `cl100k_base`, Hybrid RAG, Memory, Skills, and Genin AST records live in `docs/benchmarks/konoha-goals-benchmark.json`.

| ID | Goal | Tier | Measured Result | Unproven / Limits |
|:---|:---|:---|:---|:---|
| `G01` | Token Saving (60% to 90% Context Reduction) | `det` | 16450/511657 B (-96.78%); 4978/126602 cl100k (-96.07%) | Measures bounded context/payload shrinkage, not end-to-end provider billing on short prompts |
| `G02` | Accuracy (Task, RAG, Skills, Memory, AST) | `det` | Tasks 100%/100% (combo 11/12 vs 12/12); RAG MRR@5=1; Skills=100%; Memory=100%; AST=100% | Short read-only lookups hit a ceiling; general multi-file refactor accuracy stays unmeasured |
| `G03` | Zero Lost-in-the-Middle (Head/Middle/Tail Anchors) | `det` | Naive=1/3 (33.33%) vs Konoha=3/3 (100%); U-curve=true; tail=true | Verifies anchor survival in compacted prompts rather than LLM attention weights |
| `G04` | ASD-STE100 & ADHD Pacing (i-have-adhd) | `guard` | Discipline=1316/2400 B (STE100=true, Step=true, <=5=true); 6 agents | Static contract check only; stochastic model sentence length during generation stays probabilistic |
| `G05` | Hybrid RAG (AST + FTS5 + Granite 97M + MiniLM Rerank) | `hybrid` | semantic=true; lex MRR@5=0 vs hybrid=1 (NDCG=1); -49.57% bytes | 45-file semantic fixture; large multi-thousand-file ONNX indexing speed depends on host CPU/GPU |
| `G06` | Project / Long-Term / Episodic Memory | `det` | Reopen=true; recall=2/2 (100%); CRUD=true; -96.79% vs transcript | Verifies SQLite persistence, scoping, and zero-miss recall on synthetic project facts |
| `G07` | Skills Retrieval (Progressive Disclosure & Section Slicing) | `det` | 13 entries; Top-1=100% / Top-3=100%; slice=239/115525 B (-99.79%, -99.81% tok) | Tests shipped skill queries in isolated SQLite; custom external skill ranking varies by tags |
| `G08` | AST in Genin Ability (Symbols, Impact Graph & Read-Only Guard) | `det` | AST=100%; ctx -80.97%; blocked=14/14, allowed_ast=6/6 | Covers Tree-sitter WASM static AST edges; runtime LSP enrichment depends on external language servers |
| `G09` | MCP Schema Overhead & Lazy Tool Surface | `det` | 60 defs=31958/32000 B; 4-entry core=2753 B | Provider ablations span N=6 OpenCode pairs; billing across 7 sibling harnesses stays untested |
| `G10` | RTK Shell Output Filtering | `det` | 29513 -> 353 B (-98.8%, -98.82% tok); exit_preserved=true | Ratio shifts by command family; local machine `rtk gain` excluded |
| `G11` | Cold-Start Contracts & Q1/Q2 Quota Hygiene | `det` | Head 994/1200 B (8 targets); Q1 single mirror; Q2 8000 B | Disk dedupe checked; external IDE prompt-cache retention stays host-dependent |
| `G12` | Subagent Orchestration, Prefix Cache & @advisor (<= 8,192) | `live-dated` | 8 delegates (eb185475); @advisor<=8192 tok/turn | Dated eb185475 OpenCode counts; multi-file refactors and experimental Yamanaka (2.2.* withheld) absent |
| `G13` | HITL/YOLO Governance & Q3 Gate 1 Compaction | `det` | >=300c compacted; max=3971/4500 B | Headless CLI skips browser clicks; workflow ablation parked 1/12 at Gate 1 |
| `G14` | Zero-AI-Slop, docs_ai_detector, Zero Hidden Errors & Kage Gate | `det` | BENCHMARK score=0, flagged_ratio=0, flagged=0; catches=0 | Statistical scoring and >=98% gates complement human inspection |
| `G15` | Router Cold-Start Latency & Module Isolation | `det` | Cold=17.61 ms (7x); dispatch=0.97 ms; isolated=true | Measured on one Linux x64 Node build; Windows/macOS need native runs |
| `G16` | Zero-Leakage Credential Vault, Tier A Perimeter & Layer Rules | `guard` | 9 pkgs, 19/28 edges, 0 violations; 15 Vault blocks | Policy allowlists do not replace live red-team testing on new adapters |
| `G17` | 8-Client, 3-OS, 3-PM, Fixed Timeouts (1800s/3600s) & DB Recovery | `guard` | 8 clients; 1800/1800/3600s; SQLITE_NOTADB safe=true | Linux local; Windows VM and macOS container paths run on CI |

```bash
rtk node scripts/bench_goals.ts --run
rtk node scripts/bench_goals.ts --check
```

---

## 🧪 Quality Gates

| Check | Command | Expected Result |
|---|---|---|
| Full Test Suite | `rtk node tests/run_all.ts` | 424 executed suites pass (17 experimental Yamanaka suites withheld on 2.2.*, out of 441 discovered) |
| Zero-AI-Slop Gate | `rtk npx aislop scan --changes` | 100/100 Healthy, 0 errors, 0 warnings |
| Canonical API Sync | `rtk node scripts/sync_canonical_api.ts --check` | Exit 0 (all 60 canonical tools in sync) |
| Benchmark Sync | `rtk node scripts/generate_benchmark.ts --check` | Exit 0 (managed region in sync, no host telemetry) |
| Goals Benchmark | `rtk node scripts/bench_goals.ts --check` | Exit 0 (13 pillars and 17-goal ledger verified, no host telemetry) |
| Trust Benchmark | `rtk node scripts/bench_trust.ts --check` | Exit 0 (provider-reported totals consistent, no host paths) |

---

## Appendix: Superseded Historical Snapshot (v2.0.0, 2026-08-04)

> *Historical Note*: the figures below are the original manual snapshot captured on 2026-08-04, before live measurement replaced it. These 99% / 98% ratios were byte-weighted retrieval corpus ratios (`bytes_saved / total_library_bytes`) from an older host snapshot, **not** provider-billed end-to-end token savings. They are kept as release history and are not regenerated.

| Period | Total Calls | Cumulative Saved | Token Reduction |
|:---|:---:|:---:|:---:|
| **Today** | 332 | ~111.81 MB (~29.3M tokens) | **99%** |
| **Last 7 Days** | 609 | ~190.90 MB (~50.0M tokens) | **99%** |
| **All Time** | 1,301 | ~290.47 MB (~76.1M tokens) | **98%** |
<!-- BENCHMARK:MANAGED:END -->

---

## 7. Three-Way Architecture & Benchmark Comparison

Three modes compared against repository invariants and versioned JSON (`ts-migration.json`, `konoha-goals-benchmark.json`, `trust-benchmark.json`, `ADR-0001-v3-layer-rules.md`, `packages/domain/src/code_intel/config.ts`, `TOKEN-BASELINE.md`). Host telemetry stays absent; run `--measure`, `bench_goals.ts`, `bench_code_intel.ts`, or `bench_migration.ts .` locally.

### 7.1 Capability Matrix (`G01` to `G17`)

| Pillar | Raw Harness | Legacy JS (`08a40c23`) | Canonical TypeScript (`v2.2.43`) |
|---|---|---|---|
| **Token Saving (`G01`)** | Full dumps, raw logs | Ad-hoc slices | 60% to 90%+ bounded context shrinkage across 8 surfaces (`cl100k_base`); honest short-prompt billing caveats |
| **Accuracy (`G02`)** | Unchecked guesses | Ad-hoc spot checks | Exact answers verified across paired tasks, Hybrid RAG, Skills Top-1/Top-3, Memory, and Genin AST |
| **Zero Lost-in-the-Middle (`G03`)** | Head-only chop | Plain slicing | `slicePreservingHeadMiddleTail`, U-curve `orderForZeroLostInTheMiddle` (`[1,3,5,4,2]`), tail-constraint survival |
| **ASD-STE100 & ADHD (`G04`)** | Verbose walls of text | Unstructured prose | `buildDisciplineContract()` (`ASD-STE100`, `Step X of Y`, list cap `5`, lead with next runnable action, Surgical Bugfix Rule), `task-format.md`, `6` agents in `agents.yaml` |
| **Hybrid RAG (`G05`)** | Whole-tree grep | Early FTS | Tree-sitter WASM AST (10 grammars) + FTS5 + Granite 97M + MiniLM L-6 rerank + LSP |
| **Memory Tiers (`G06`)** | Ephemeral chat | Static notes | Cross-session SQLite Project / Long-Term / Episodic tiers: reopen persistence, zero cross-project leak, full CRUD |
| **Skills Retrieval (`G07`)** | Monolithic rules upfront | Flat markdown | Isolated SQLite FTS5 catalog, progressive disclosure, targeted section slicing (`find_skill`/`get_skill`) |
| **AST in Genin (`G08`)** | Grep, no call graph | Unenforced norm | `code_symbol`, `code_impact`, `code_related`, `code_context` + hard `genin_guard` blocking mutations |
| **Schema, RTK, Quota & Gates (`G09` to `G14`)** | Unbounded prompts, slop passes | 57 endpoints + 2 retired aliases | `60` canonical tools (`src/mcp_tool_manifest.json`), lazy core subset, mandatory `rtk`, Q1 mirror dedupe, Q2 `< 8 KB`, Q3 Gate 1 compaction, `@advisor <= 8,192`, `aislop` `100/100`, zero hidden catches, `docs_ai_detector` `0`, Kage `>= 98%` |
| **Topology, Vault & Parity (`G15` to `G17`)** | Host shell, plaintext `.env` | 355 JS / 0 TS, 10 bad edges | Strict TS (`tsc --noEmit`), 9 workspaces (`packages/{contracts,primitives,kernel,domain,adapters,motion}`, `apps/{cli,mcp-server,web}`), `pnpm check:layers`, Vault (`enc:v3:` AAD, `vault_list`/`vault_run`, `15` blocked actions), Tier A, 8 clients / 3 OSes / 3 PMs (`npm`/`pnpm`/`yarn`), `1800s`/`3600s` timeouts, `SQLITE_NOTADB` recovery, SvelteKit 3 / Svelte 5 / Vite 8 / Tailwind v4 |

### 7.2 Measured Goal Proof (`v2.2.43` / `bbf4a6c9`)

| Goal | Raw | Legacy (`08a40c23`) | Canonical TS (`v2.2.43` / `bbf4a6c9`) | Proof |
|---|---|---|---|---|
| **`G01` Token Saving (60% to 90%+)** | 0% | Partial | `-96.91%` B (`15,522/503,063`), `-96.14%` `cl100k_base` (`4,809/124,492 tok`) across 8 surfaces; short 2 to 4 turn OpenCode runs billed `+17.35%` to `+107.1%` (6B/6B.1) | `konoha-goals-benchmark.json` |
| **`G02` Accuracy** | Unverified | Unmeasured | Paired `6/6` (`100%`), dual-server `12/12` (`100%`), `combined_tracks_1_2_3` `11/12`, RAG `MRR@5=1` / `NDCG@5=1`, Skills `5/5`, Memory `2/2`, Genin AST `4/4` (`100%`) | `trust-benchmark.json` |
| **`G03` Zero Lost-in-the-Middle** | `1/3` (`33.33%`) | Plain | `9,080`-char (`>8,200`) 3-needle -> `600`-char cap: Konoha `3/3` (`100%`), U-curve `[1,3,5,4,2]`, tail survival | `test_memory_retrieval_hardening.ts` |
| **`G04` ASD-STE100 & ADHD** | None | None | `1,316/2,400 B` (STE100, `Step X of Y`, cap `5`, next action, surgical rule), `task-format.md`, `6` agents | `test_konoha_goals_guardrails.ts` |
| **`G05` Hybrid RAG** | Lexical | Early FTS | `semantic_active=true` (`45` files, `48` symbols, `83` embedded chunks); lex `MRR@5=0` -> hybrid `MRR@5=1` / `NDCG@5=1`; `-49.57%` B / `-50%` tok; `CHUNK_MAX_CHARS = 1,800`, `40`L, `2,000`c snippet, `20` hits, `1 MiB`, `20,000` files/root | `code_intel/config.ts`, `bench_code_intel.ts` |
| **`G06` Project / Episodic Memory** | None | Static | SQLite reopen=`true`, recall `2/2` (`100%`), zero leak, CRUD=`true`, tail survival, `-96.79%` (`391 B` vs `12,180 B` transcript) | `test_memory_retrieval_hardening.ts` |
| **`G07` Skills Retrieval** | Monolithic | Flat | `13` shipped entries, `5/5` (`100%`) Top-1 & Top-3, slice `239/113,507 B` (`-99.79%`) & `56/28,475` tok (`-99.8%`) | `test_skill_retrieval.ts` |
| **`G08` AST in Genin** | Grep | Unenforced | `5` TS/Py files, `code_symbol` `2/2`, `code_impact` `1/1`, `code_related` `1/1` (`100%`), `code_context` `-80.97%` (`188/988 B`), blocked `14/14` mutating / allowed `6/6` read-only AST/file calls | `test_konoha_goals_guardrails.ts` |
| **`G09` to `G13` Schema, RTK & Quota** | 45 KB+ / raw | 57 endpoints | `60` canonical tools (`31,928 B`; `4`-tool core `2,753 B`; `eb185475` core `+907 tok/turn` vs full 58-tool `+104.65%`); RTK `-98.8%` (`353/29,513 B`, `-98.82%` tok); `< 1.8 KB` (`1,535 to 1,785 B`), head `994/1,200 B`; Q3 Gate 1 `<= 3,971/4,500 B`; `@advisor <= 8,192` | `test_lightweight_contracts.ts`, `measure_context_budget.ts` |
| **`G14` to `G15` Quality & Latency** | None | `29.7 ms` / `0.40 ms` | `aislop` `100/100`, `0` hidden catches, `docs_ai_detector` `0`; cold `19.49 ms` (`bbf4a6c9`) & warm `0.77 ms` (`200` runs; `bench_goals.ts`: `19.83 ms` / `0.83 ms`); shim `19.93 ms` (`./dist/src/file_tools/read_file_head.js`) vs `17.72 ms` (`./packages/domain/dist/file_tools/read_file_head.js`) | `ts-migration.json` |
| **`G16` to `G17` DB, Layers & Suites** | None | v8/v9; 10 bad; 89 to 90 | Schema `v12` (`56` base, `40` declared, WAL, `vault_*`, separate `lab.db`), `9` pkgs, `28` cross-domain / `19` workspace / `0` violations, `15` Vault blocks, `422` executed (`17` withheld Yamanaka, `439` discovered) | `pnpm check:layers`, `run_all.ts`, `SCOPE.md` |

### 7.3 Key Trade-Offs and Honest Limits

1. **Latency recovery:** Phase P7 dropped cold require below pre-migration JS (`29.7 ms` -> `19.49 ms` at `bbf4a6c9`). Subpath imports, cached manifests, and lazy kernel init drove that gain, leaving warm dispatch at `0.77 ms` / call (`200` runs) and shim indirection near `2.2 ms` (`19.93 ms` vs `17.72 ms`).
2. **Billing vs local shrinkage:** Short 2 to 4 turn OpenCode runs paid `+17.35%` to `+107.1%` net token penalties when schema weight dwarfed tiny file savings. Deterministic local drops (`-96.91%` B / `-96.14%` `cl100k_base` across 8 surfaces, `-98.8%` RTK, `<= 3,971 B` Q3 Gate 1 across 8 clients) hold reproducibly.
3. **Unproven boundaries:** Four gaps stay open. Long-horizon multi-file billing across all 8 clients and frontier models remains untested; builder assertions cannot guarantee stochastic host-LLM runtime compliance with ASD-STE100/ADHD cadence; macOS and Windows need native live timings; and interactive picker clicks sit outside headless CLI harnesses.


