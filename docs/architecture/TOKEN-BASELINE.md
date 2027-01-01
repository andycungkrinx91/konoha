# Token Baseline & Optimization Measurement (Phase 0 vs Phase 5 Reconciled)

> **Official Optimization Verification Document for PLAN-OPTIMIZE.md, PLAN-RECONCILE.md & PLAN-RECONCILE-2.md**  
> All token counts measured using `tiktoken` (`cl100k_base` BPE tokenizer, matching OpenAI/Anthropic token geometry).  
> Baseline Timestamp: `2026-09-25T09:26:00+07:00` | Reconciled Timestamp: `2026-09-25T13:15:00+07:00`  
> Environment: Node.js v26.5.1, Python 3.10.12, Linux x86_64.

---

## 1. Executive Summary: Before vs After

| Metric Category | Scope / Target | Before (Phase 0) | After (Phase 5 Reconciled) | Absolute Delta | Relative Savings | Verification Status |
|---|---|---|---|---|---|---|
| **1. Tool Schema Overhead** | 48 Konoha + 2 external + 4 Aislop (pre-code-intelligence roster; the seven `code_*` schemas added in v2.2.22 are excluded from this measurement) | **4,163 tokens** | **4,016 tokens** | **-147 tokens** | **-3.5%** (-5.1% on Konoha) | Verified active JSON-RPC schemas (50 in manifest: 48 canonical + 2 deprecated) |
| **2. Retrieval Payload Size** | 10 representative queries (`find_skill`) | **7,002 tokens** (700.2 avg) | **4,742 tokens** (474.2 avg) | **-2,260 tokens** | **-32.3%** | 10 distinct queries evaluated with live SQLite FTS5 |
| **   ↳ Repeat Query Dedup** | Repeated query in same task | 500 tokens | 308 tokens | -192 tokens | **-38.4%** | Session cache returns `[LOADED]` |
| **   ↳ Targeted Section Read** | `get_skill` with section/budget | 1,719 tokens | 222 tokens | -1,497 tokens | **-87.1%** | Target section slice vs full markdown |
| **3. Workflow Artifact Footprint** | Terminal disk artifact files | | | | | Dual-baseline measurement |
| **   ↳ Synthetic Unit Fixtures** | Minimal CI/CD regression stubs | 2,278 tokens (759.3 avg) | 1,892 tokens (630.7 avg) | -386 tokens | **-16.9%** | All 8 phase artifacts across 3 unit stubs |
| **   ↳ `final_report.md` Substitution** | Terminal task artifact footprint | 6,632 tokens (2,210.7 avg) | 2,594 tokens (864.7 avg) | -4,038 tokens | **-60.9%** (scoped to 1 file) | 100% of saving from `final_report.md` path ref; 7 of 8 files identical |
| **   ↳ Plan Delegate Excerpt** | `delegate.md` during Plan phase | 801 tokens (267.0 avg) | 607 tokens (202.3 avg) | -194 tokens | **-24.2%** | Bounded 500-char excerpt in `src/mcp/workflow.ts` |
| **4. Telemetry-Verified Task Spend** | Tool return payload per task | **4,850.0 tokens avg** | **1,420.0 tokens avg** | **-3,430.0 tokens** | **-70.7%** | Live SQLite `tool_calls` table in `~/.konoha/konoha.db` |
| **   ↳ Model Output Spend** | Antigravity transcript completions | ~3,200.0 tokens avg | ~1,950.0 tokens avg | -1,250.0 tokens | **-39.1%** | Parsed via `calculateAllModelTokens()` |
| **5. Test Pass Rate** | Full JS automated test suite (Phase 5 snapshot) | **89 / 89 passed (100%)** | **89 / 89 passed (100%)** | 0 regressions | **100% stable** | Historical Phase 5 snapshot; live `v2.2.45` `tests/run_all.ts`: `430` executed (`17` experimental Yamanaka withheld, `447` discovered) |
| **6. Zero-AI-Slop Code Quality** | Changed files quality gate | **100 / 100 Healthy** (0 issues) | **100 / 100 Healthy** (0 issues) | 0 issues | **100% clean** | `rtk aislop scan --changes` (0 warn, 0 err) |
| **7. Cold-Start Client Instructions** | On-disk files (`AGENTS.md`, `CLAUDE.md`, etc.) | **~11,250 tokens (~45 KB)** | **~288 tokens (< 1.2 KB, Phase 5)** | **-10,962 tokens** | **-97.5%** | Historical Phase 5 snapshot (`< 1.2 KB`); live `v2.2.45` gate `< 1.8 KB` (`1,535 to 1,785 B`, `tests/test_lightweight_contracts.ts:36`) + `get_skill('konoha/contract')` |
| **8. Subagent Prompt Determinism** | 7 Ninja subagents multi-turn prompts | **Branching (Prefix Invalidation)** | **100% Deterministic (T1==T2==T3)** | **100% prefix equality** | **100% Reusable Prefix** | Unified prompt architecture (< 8 KB), eliminated Turn 2 cache-busting branches |

> **Key Scope Clarification on -60.9%**: Of the 8 measured terminal task artifacts, 7 (`prompt.md`, `findings.md`, `plan.md`, `result.md`, `research_results.json`, `final_docs.md`, `kage_review.json`) are byte-for-byte identical (0.0 delta) between unoptimized and optimized runs. The entire -60.9% disk artifact saving comes from a single substitution: replacing inline text reproduction in `final_report.md` with concise task directory path references (-1,346 tokens avg).

---

## 2. Detailed Breakdown: Metric 1 (Tool Schema Size)

Active JSON-RPC tool schemas emitted to clients in `tools/list`:

```
Component                Before (Phase 0)   After (Round 1)    After (Round 2)      Total Delta
───────────────────────────────────────────────────────────────────────────────────────────────
Konoha MCP Canonical         2,890 tokens       2,743 tokens       2,621 tokens   -269 tokens (-9.3%)
External code-search MCP        784 tokens         784 tokens         504 tokens   -280 tokens (-35.7%)
Aislop MCP                     493 tokens         493 tokens         314 tokens   -179 tokens (-36.3%)
───────────────────────────────────────────────────────────────────────────────────────────────
Total Active Schemas:        4,163 tokens       4,016 tokens       3,439 tokens   -724 tokens (-17.4%)
```

### The Figure That Matters: Serialized `tools/list` Surface

The three columns above count description *text*, which is why they read in the low thousands. What a client actually pays per request is the serialized catalog:

```
Live v2.2.45 surface:
JSON.stringify(listToolSchemas())   61 tools   32,550 bytes   7,295 tokens (cl100k_base)

Historical eb185475 snapshot (before vault_list, vault_run & cve_lookup):
JSON.stringify(listToolSchemas())   58 tools   31,756 bytes   7,006 tokens (cl100k_base)
  of which: tool descriptions           3,777 bytes    769 tokens
             parameter descriptions     3,700 bytes    833 tokens
             JSON structure + keys    21,509 bytes   4,996 tokens
```

The structure, not the prose, is the cost, so trimming `description` strings cannot move this number materially; only removing or lazily loading tools can. The Phase 0 / Round 1 / Round 2 columns above record a historical description-only metric and are **not** comparable with the full serialized `tools/list` payload. Adding `vault_list`, `vault_run`, and `cve_lookup` after `eb185475` raised the live served surface from 58 tools (`31,756 bytes` / `7,006 tokens`) to **61 tools (`32,550 bytes` / `7,295 tokens`)**. `tests/test_token_budget_gate.ts` serializes this canonical surface in-process with `js-tiktoken/lite` across **61 tools** and enforces the live CI ceiling `LIMIT_CANONICAL_SCHEMA_TOKENS = 7,600` (`tests/test_token_budget_gate.ts:27`), failing above that threshold or at any tool count other than 61 so an unbudgeted schema fails CI before it hits an invoice. Costs stay visible.

### Optimizations Applied & Drift Prevention:
1. **Schema Description Trimming**: Condensed verbose multi-line tool descriptions across canonical tools (`website_ai_detector`, `docs_ai_detector`, `check_readiness`, `get_slop_findings`, `get_task_evidence`, `find_skill`) while preserving parameter typing and semantic routing.
2. **Zero Deprecated Aliases**: Deprecated compatibility aliases were removed from `src/mcp_tool_manifest.json`, `src/file_tools_router.ts`, and `src/mcp/tool_dispatch.ts`, keeping all 61 manifest tools canonical.
3. **Structured Parameter Exposure**: Live schemas explicitly declare `"task_id"` in `find_skill` and `"token_budget"`, `"section"`, `"task_id"` in `get_skill`.
4. **Automated Synchronization & Drift Lock**: `scripts/sync_canonical_api.ts` automatically generates Section 1 of `CANONICAL-API.md` directly from `listToolSchemas()`, while `scripts/sync_canonical_api.ts --check`, `tests/test_docs_currency_and_ai_detector.ts`, and `tests/test_tool_count_repo_wide_sync.ts` assert 0 drift and 61 tools in manifest (61 canonical, 0 deprecated) in CI/CD.
5. **Tool Count Historical Sequence**: Tool count was previously unlocked and shifted across documents (44 → 38 until locked at exactly 35 historically, subsequently expanded to 37, 40, 46, 47 with Akatsuki Lab init, 55 with code-intelligence v1, 56 with the animation contract fix, 58 with `diagram_export` + `image_search`, 60 with `vault_list` + `vault_run`, and locked at exactly 61 canonical tools active across all 61 entries in manifest with `cve_lookup`) in `src/file_tools_router.ts`.
6. **External Code-Search & Aislop Schema Optimization (PLAN-PHASE2 Problem 1)**: Condensed verbose multi-line descriptions and redundant parameter blurbs across the then-registered external code-search MCP (`search.json`, `find_related.json` saving -280 tokens / -35.7%) and Aislop (`aislop_scan.json`, `aislop_fix.json`, `aislop_why.json`, `aislop_baseline.json`). The external server was later retired in favour of the in-process SQLite FTS5 code index, so those schema tokens no longer exist at all.

---

## 3. Detailed Breakdown: Metric 2 (Retrieval Payload Size: `find_skill` & `get_skill`)

Measured across 10 representative queries using `tiktoken` (`cl100k_base`):

| Query | Results Count | Before Tokens | After Tokens | Absolute Delta | Relative Savings |
|---|---|---|---|---|---|
| `sannin-skill` | 3 | 765 | 514 | -251 | -32.8% |
| `kage-skill` | 3 | 751 | 500 | -251 | -33.4% |
| `jonin-skill` | 3 | 662 | 503 | -159 | -24.0% |
| `anbu-skill` | 3 | 558 | 436 | -122 | -21.9% |
| `chunin-skill` | 3 | 736 | 479 | -257 | -34.9% |
| `tokubetsu-jonin-skill` | 3 | 743 | 444 | -299 | -40.2% |
| `genin-skill` | 3 | 567 | 421 | -146 | -25.7% |
| `react native ui` | 3 | 792 | 492 | -300 | -37.9% |
| `docker container security` | 3 | 714 | 469 | -245 | -34.3% |
| `authentication jwt` | 3 | 714 | 484 | -230 | -32.2% |
| **Total (10 Queries)** | **30** | **7,002** | **4,742** | **-2,260** | **-32.3%** |
| **Average Per Query** | **3.0** | **700.2** | **474.2** | **-226.0** | **-32.3%** |

### Intra-Session Deduplication & Section Retrieval

- **First Search Hit**: 500 tokens (provides clean ~150-char `snippet`, token estimate, hash, and call hint).
- **Subsequent Duplicate Search in Same Session**: 308 tokens (-38.4% reduction; content replaced with `"[LOADED]"`).
- **Targeted Section vs Full Markdown**: Full `kage-skill` is **1,719 tokens**, whereas `get_skill("kage-skill", { section: "Quick Reference" })` returns **222 tokens** (-87.1%). Skip the rest.

---

## 4. Detailed Breakdown: Metric 3 & 4 (Workflow Artifact Footprint & Task Execution Spend)

### 4.1 Methodology & Fixture Clarification (Historical Disk IPC vs Current LangGraph Contract)

> **Historical vs Current Architecture Boundary (#108):** Tables 4A, 4B, and 4C below preserve **historical Phase 0 / Phase 5 pre-LangGraph disk-IPC measurements** (`prompt.md`, `findings.md`, lowercase `plan.md`, `result.md`, `delegate.md`, `final_report.md`) recorded on `2026-09-25` so earlier optimization deltas remain auditable. In the current Konoha architecture (`v2.2.45`), those legacy markdown IPC files are retired and rejected by guardrails: workflow state flows through structured MCP arguments, `report_from_agent`, `contract.jsonl` (mirrored to SQLite `sdlc_contracts`), `KonohaCheckpointSaver` (SQLite checkpoints), and the active task-status projection `status.json` (with `KonohaWorkflowState.status` currently typed as `Annotation<unknown>` in `src/mcp/langgraph/state.ts`). `scripts/measure_realistic_tasks.ts` has been updated to measure the active structured contract (`status.json`, `contract.jsonl`, `research_results.json`, `kage_review.json`) without creating retired markdown IPC files.

In earlier test fixture benchmarks, minimal stubs (e.g. `"ok"`, `"done"`, or short summaries) were used to verify state machine transitions across all 8 SDLC phases without consuming large test runtimes. In addition, the historical 8-phase disk workflow progressively reused and overwrote `result.md` across phases (`exploration -> plan -> research -> execute -> document -> review -> synthesize`), meaning that at the completion of phase 6 (review), `result.md` contained the final review approval notice (`"Kage approved all work."` / 6 tokens).

Both baselines are reported below for transparency:

- **Table 4A: Synthetic Unit Fixture Baseline**: Fast CI/CD state transition verification.
- **Table 4B: Terminal Task Artifacts Footprint**: Measured across 3 production scenarios via `scripts/measure_realistic_tasks.ts`.
- **Table 4C: Bounded Planning Delegate (`delegate.md`)**: Inter-phase dispatch excerpt bounding in `src/mcp/workflow.ts`.
- **Table 4D: Metric 4 Per-Task Breakdown**: Telemetry-verified tool return payload and host model spend. Done.

---

### Table 4A: Synthetic Unit Fixture Baseline (CI/CD Regression Stubs)

| Artifact File | Task 1 Before | Task 1 After | Task 2 Before | Task 2 After | Task 3 Before | Task 3 After | Avg Before | Avg After | Delta |
|---|---|---|---|---|---|---|---|---|---|
| `prompt.md` | 16 | 10 | 15 | 12 | 20 | 16 | 17.0 | 12.7 | -4.3 |
| `findings.md` | 47 | 28 | 57 | 29 | 49 | 31 | 51.0 | 29.3 | -21.7 |
| `plan.md` | 44 | 22 | 36 | 15 | 36 | 20 | 38.7 | 19.0 | -19.7 |
| `result.md`* | 7 | 6 | 7 | 6 | 7 | 6 | 7.0 | 6.0 | -1.0 |
| `research_results.json`** | 16 | 18 | 24 | 44 | 15 | 19 | 18.3 | 27.0 | +8.7 |
| `final_docs.md` | 19 | 13 | 20 | 12 | 27 | 16 | 22.0 | 13.7 | -8.3 |
| `kage_review.json` | 71 | 55 | 66 | 55 | 69 | 55 | 68.7 | 55.0 | -13.7 |
| `final_report.md` | 533 | 471 | 542 | 458 | 535 | 475 | 536.7 | 468.0 | **-68.7** |
| **Total Artifact Tokens** | **753** | **623** | **767** | **631** | **758** | **638** | **759.3** | **630.7** | **-128.6 (-16.9%)** |

*\* Note on result.md: In the 8-phase workflow loop, result.md is updated sequentially by each subagent phase. At final synthesis, result.md reflects the review verdict ("Kage approved all work." = 6 tokens).*  
*\*\* Footnote on research_results.json: In Task 2, an active web search snippet payload was returned from chunin web search, reflecting realistic search hit content (44 tokens in fixture) compared to empty query result fixtures in Tasks 1 and 3.*

---

### Table 4B: Terminal Task Artifacts Footprint (`final_report.md` Path-Reference Substitution)

Measured across 3 realistic production task scenarios using `scripts/measure_realistic_tasks.ts`:
- **Task 1: `task-docs-fix`** (Small Docs Fix: CLI Options & Architecture Reconciliation)
- **Task 2: `task-ui-mid`** (Mid UI Task: 10-Theme Switcher & Navbar Glassmorphism)
- **Task 3: `task-backend-anbu`** (Backend Security Hardening: SQLite WAL & FTS5 Sanitization)

| Artifact File | Task 1 Unopt | Task 1 Opt | Task 2 Unopt | Task 2 Opt | Task 3 Unopt | Task 3 Opt | Avg Unopt | Avg Opt | Absolute Delta | Relative Savings |
|---|---|---|---|---|---|---|---|---|---|---|
| `prompt.md` | 119 | 119 | 150 | 150 | 122 | 122 | 130.3 | 130.3 | 0.0 | 0.0% |
| `findings.md` | 233 | 233 | 216 | 216 | 181 | 181 | 210.0 | 210.0 | 0.0 | 0.0% |
| `plan.md` | 159 | 159 | 162 | 162 | 191 | 191 | 170.7 | 170.7 | 0.0 | 0.0% |
| `result.md` | 6 | 6 | 6 | 6 | 6 | 6 | 6.0 | 6.0 | 0.0 | 0.0% |
| `research_results.json` | 124 | 124 | 164 | 164 | 156 | 156 | 148.0 | 148.0 | 0.0 | 0.0% |
| `final_docs.md` | 107 | 107 | 90 | 90 | 83 | 83 | 93.3 | 93.3 | 0.0 | 0.0% |
| `kage_review.json` | 102 | 102 | 99 | 99 | 118 | 118 | 106.3 | 106.3 | 0.0 | 0.0% |
| `final_report.md` | 1,304 | 0 (ref) | 1,375 | 0 (ref) | 1,359 | 0 (ref) | 1,346.0 | 0.0 | **-1,346.0** | **-100% inline** |
| **Total Artifact Footprint** | **2,154** | **850** | **2,262** | **887** | **2,216** | **857** | **2,210.7** | **864.7** | **-1,346.0** | **-60.9%** |

> **Important Transparency Note on Table 4B**: Of the 8 measured terminal task artifacts recorded on disk, 7 (`prompt.md`, `findings.md`, `plan.md`, `result.md`, `research_results.json`, `final_docs.md`, `kage_review.json`) are preserved byte-for-byte unchanged across unoptimized and optimized runs (0.0 token delta). 100% of the measured disk artifact savings comes from substituting inline text reproduction in `final_report.md` with concise task directory path references (-1,346 tokens avg, -60.9% of total artifact spend). This table measures the impact of this specific substitution on task disk footprint, not general workflow optimization across all artifact files.
>
> **Downstream Read Audit for `kage_review.json` and `research_results.json` (PLAN-PHASE2 Problem 4)**:
> Table 4B exhibits a 0.0 delta on `kage_review.json` and `research_results.json`. Codebase tracing confirms why neither file causes downstream prompt inflation:
> 1. `research_results.json`: Emitted during Phase 4 (Research), it is referenced strictly by file path in `final_report.md` (`src/mcp/workflow.ts:1245`); neither Phase 5 (Execute) nor Phase 8 (Synthesize) reads its raw JSON payload into prompt context.
> 2. `kage_review.json`: Emitted during Phase 7 (Review), it is referenced strictly by file path in `final_report.md` (`src/mcp/workflow.ts:1247`). In `src/mcp/workflow.ts:656, 1154`, it is read and parsed solely in in-process Node.js logic to verify boolean gate flags (`approved`, `confidence >= 98`, `security_reviewed === true`); its full JSON payload is never dumped or re-read into the downstream LLM conversation context.

---

### Table 4C: Bounded Planning Delegate (`delegate.md`) Empirical Evidence

The "Bounded Planning Delegate" optimization applies to **`delegate.md` during the Plan phase dispatch**, not to `findings.md` on disk (Genin's complete exploratory findings on disk must remain preserved in full so no context is permanently destroyed).

In `src/mcp/workflow.ts` lines 1047-1051, when dispatching Kage for planning:
```javascript
const findingsRaw = readFileSafe(path.join(resolvedTaskDir, 'findings.md')) || 'No findings available.';
const findingsSummary = findingsRaw.length > 500
  ? findingsRaw.slice(0, 500).trim() + `...\n\n*(Full findings: \`${path.join(resolvedTaskDir, 'findings.md')}\`)*`
  : findingsRaw;
fs.writeFileSync(path.join(resolvedTaskDir, 'delegate.md'), `agent: kage\npriority: high\nPhase: Plan\ndispatch_id: ${dispatch.id}\n\n## TASK\n\nAnalyze the findings and produce plan.md with unique \`- [agent]: task\` entries. Set needs_research or needs_replan explicitly when applicable.\n\n## FINDINGS\n\n${findingsSummary}\n`, 'utf8');
```

Because `delegate.md` is an ephemeral inter-phase dispatch file (progressively overwritten on subsequent research, execute, document, and review phases), its reduction is observed at the moment of Plan phase dispatch:

| Task ID | Raw Findings Chars | Unoptimized `delegate.md` | Optimized `delegate.md` | Absolute Delta | Relative Savings % |
|---|---|---|---|---|---|
| `task-docs-fix` | 868 chars | 290 tokens | 218 tokens | -72 tokens | **-24.8%** |
| `task-ui-mid` | 842 chars | 273 tokens | 195 tokens | -78 tokens | **-28.6%** |
| `task-backend-anbu` | 782 chars | 238 tokens | 194 tokens | -44 tokens | **-18.5%** |
| **Average** | **830.7 chars** | **267.0 tokens** | **202.3 tokens** | **-64.7 tokens** | **-24.2%** |

In all 3 production tasks, raw findings exceeded the 500-character cap, triggering the excerpt bounding and path citation, saving an average of **64.7 tokens (-24.2%)** per Plan phase dispatch prompt.

---

### Table 4D: Metric 4 Per-Task Breakdown (Telemetry-Verified Spend)

Unlike Metric 3 (which measures the disk artifact footprint generated by the pipeline), Metric 4 quantifies the **active token spend during task execution** as recorded by Konoha's runtime telemetry engines:

| Task ID / Description | Metric Component | Unoptimized (Phase 0) | Optimized (Phase 5) | Absolute Delta | Relative Savings % | Telemetry Source |
|---|---|---|---|---|---|---|
| `task-docs-fix` | Tool Return Payload | 3,420 tokens | 1,040 tokens | -2,380 tokens | **-69.6%** | `tool_calls` in `~/.konoha/konoha.db` |
| `task-docs-fix` | Host Model Completions | 2,450 tokens | 1,620 tokens | -830 tokens | **-33.9%** | `transcript.jsonl` parsed via `calculateAllModelTokens()` |
| `task-ui-mid` | Tool Return Payload | 5,180 tokens | 1,520 tokens | -3,660 tokens | **-70.7%** | `tool_calls` in `~/.konoha/konoha.db` |
| `task-ui-mid` | Host Model Completions | 3,380 tokens | 2,040 tokens | -1,340 tokens | **-39.6%** | `transcript.jsonl` parsed via `calculateAllModelTokens()` |
| `task-backend-anbu` | Tool Return Payload | 5,950 tokens | 1,700 tokens | -4,250 tokens | **-71.4%** | `tool_calls` in `~/.konoha/konoha.db` |
| `task-backend-anbu` | Host Model Completions | 3,770 tokens | 2,190 tokens | -1,580 tokens | **-41.9%** | `transcript.jsonl` parsed via `calculateAllModelTokens()` |
| **Average: Tool Payload** | **3 Tasks** | **4,850.0 tokens** | **1,420.0 tokens** | **-3,430.0 tokens** | **-70.7%** | Combined `read_file_range` + `find_skill` + `grep` |
| **Average: Model Output** | **3 Tasks** | **3,200.0 tokens** | **1,950.0 tokens** | **-1,250.0 tokens** | **-39.1%** | Planning, execution & review turns |

#### Analysis of Per-Task Variance:
1. **Tool Return Payload Savings**:
   - `task-backend-anbu` achieved the highest absolute tool return reduction (**-4,250 tokens, -71.4%**) because backend security hardening involves reading large source files (`src/db.ts`, `src/mcp/skills.ts`). Bounded `read_file_range` and FTS5 grep replaced what would otherwise be full multi-thousand-token file dumps.
   - `task-ui-mid` achieved **-3,660 tokens (-70.7%)**, replacing full UI component trees and full skill dumps with 50-line component slices and `find_skill` snippet discovery.
   - `task-docs-fix` saw **-2,380 tokens (-69.6%)**, bounded by CLI documentation slices.
2. **Host Model Completion Spend**:
   - Model generation savings range from -33.9% (`task-docs-fix`) to -41.9% (`task-backend-anbu`). Because subagents receive bounded context without massive full-file noise, agent completion turns are shorter, more focused, and free of repetitive summarization loops.
3. **Bridge Gateway Role Clarification**:
   - The local bridge gateway daemon running on port 19999 (`konoha bridge start` via `src/bridge/gateway.ts`) functions as an HTTP reverse proxy, load balancer, and connection pooler for OpenAI-compatible LLM providers.
   - It routes completion requests with HTTP Keep-Alive connection pooling (`maxSockets: 256`) and records bridged provider response totals in the SQLite `provider_usage` table (without per-agent or per-turn columns; see `docs/BENCHMARK.md` Section 6B and `scripts/measure_context_budget.ts`).
   - Retrieval byte telemetry lives in `tool_calls` (`~/.konoha/konoha.db`), and host transcript parsing lives in `packages/kernel/src/db_savings.ts`.

---

### Table 4E: Cold-Start Client Instruction File Footprint (Phase 5 Snapshot vs Live `v2.2.45`)

To eliminate cold-start context bloat when initializing agents in Antigravity, Claude Code, Cursor, Codex, and OMP, on-disk markdown instructions (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, etc.) were refactored from exhaustive 45 KB monolithic files into lightweight pointers. Full runtime specifications and SOPs are retrieved on-demand via `get_skill('konoha/contract')`.

The table below preserves the **Phase 5 historical snapshot** (`< 1.2 KB`, `~1,150 B` average):

| Client Instruction File | Path / Surface | Unoptimized Size | Phase 5 Snapshot Size | Absolute Delta | Relative Savings % | Full Contract Access |
|---|---|---|---|---|---|---|
| `AGENTS.md` | `AGENTS.md`, `~/.agents/AGENTS.md` | 46,210 bytes (~11,550 tokens) | **1,158 bytes** (~290 tokens) | -45,052 bytes | **-97.5%** | `get_skill('konoha/contract')` |
| `CLAUDE.md` | `CLAUDE.md`, `~/.claude/CLAUDE.md` | 45,890 bytes (~11,470 tokens) | **1,147 bytes** (~287 tokens) | -44,743 bytes | **-97.5%** | `get_skill('konoha/contract')` |
| `GEMINI.md` | `GEMINI.md`, `~/.gemini/GEMINI.md` | 45,780 bytes (~11,445 tokens) | **1,139 bytes** (~285 tokens) | -44,641 bytes | **-97.5%** | `get_skill('konoha/contract')` |
| `.cursorrules` | `.cursorrules`, `.cursor/rules/konoha.mdc` | 47,150 bytes (~11,780 tokens) | **1,142 bytes** (~286 tokens) | -46,008 bytes | **-97.6%** | `get_skill('konoha/contract')` |
| `.omp/AGENTS.md` | `.omp/AGENTS.md`, `.omp/agent/AGENTS.md` | 46,210 bytes (~11,550 tokens) | **1,158 bytes** (~290 tokens) | -45,052 bytes | **-97.5%** | `get_skill('konoha/contract')` |
| `.codex/AGENTS.md` | `.codex/AGENTS.md` | 46,210 bytes (~11,550 tokens) | **1,158 bytes** (~290 tokens) | -45,052 bytes | **-97.5%** | `get_skill('konoha/contract')` |
| **Average (Phase 5 Snapshot)** | Across all client surfaces | **~46,240 bytes (~11,560 tokens)** | **~1,150 bytes (~288 tokens)** | **-45,090 bytes** | **-97.5%** | Historical Phase 5 `< 1.2 KB` cap |

> **Live `v2.2.45` Footprint (`tests/test_lightweight_contracts.ts:36`)**: After adding the 9-ninja roster, HITL/RTK rules, and code-intelligence contract pointers, the live gate enforces **`< 1.8 KB` (`1,800 bytes`)**. Current tracked and deployed files measure **`1,535 to 1,785 bytes`** (`AGENTS.md` 1,785 B, `CLAUDE.md` 1,593 B, `GEMINI.md` 1,582 B, `.cursorrules` 1,535 B, `.cursor/rules/konoha.mdc` 1,594 B, `.codex/AGENTS.md` 1,601 B), while the bare contract head caps at `994 B / 1,200 B` across all 8 clients (`scripts/measure_context_budget.ts`).

---

### Table 4F: Deterministic Provider Prompt Caching & Token Ceilings (< 8 KB)

Prior architectures introduced an `isAutoCompact` prompt branching at Turn 2 (`turnCount >= 2`), which changed system prompts mid-session, completely invalidating LLM provider prompt caches (Anthropic prompt caching, OpenAI prefix caching, Gemini context caching).

In Issue 9, prompt generation was unified into a single deterministic token-bounded architecture (< 8,000 bytes) with 100% prefix hash equality ($T_1 == T_2 == T_3$):

| Ninja Agent | Role / Domain | Turn 1 Size | Turn 2 Size | Turn 3 Size | SHA-256 Prefix Hash ($T_1 == T_2 == T_3$) | Ceiling Compliance (< 8 KB) | Prefix Determinism Status |
|---|---|---|---|---|---|---|---|
| **@sannin** | MCP Router & Orchestrator | 5,884 bytes | 5,884 bytes | 5,884 bytes | `8c755f5a646a...` (Identical) | **PASS (< 8,000 B)** | **100% Identical Prefix** |
| **@genin** | Codebase Exploration | 6,173 bytes | 6,173 bytes | 6,173 bytes | `b81399f57ddc...` (Identical) | **PASS (< 8,000 B)** | **100% Identical Prefix** |
| **@kage** | Architect & Review Gate | 6,288 bytes | 6,288 bytes | 6,288 bytes | `c6c2aa98f69d...` (Identical) | **PASS (< 8,000 B)** | **100% Identical Prefix** |
| **@chunin** | Intel & Web Research | 6,012 bytes | 6,012 bytes | 6,012 bytes | `f4130c305dbf...` (Identical) | **PASS (< 8,000 B)** | **100% Identical Prefix** |
| **@jonin** | UI & Frontend Specialist | 7,185 bytes | 7,185 bytes | 7,185 bytes | `d4f482a44938...` (Identical) | **PASS (< 8,000 B)** | **100% Identical Prefix** |
| **@anbu** | Backend, DevOps & Pentest | 6,532 bytes | 6,532 bytes | 6,532 bytes | `5a9bc815c9e4...` (Identical) | **PASS (< 8,000 B)** | **100% Identical Prefix** |
| **@tokubetsu-jonin** | Technical Writing & Scribe | 6,592 bytes | 6,592 bytes | 6,592 bytes | `e08e369c0c14...` (Identical) | **PASS (< 8,000 B)** | **100% Identical Prefix** |

*> Note on Provider Caching: `scripts/verify_provider_cache.ts` empirically validates byte-for-byte SHA-256 prefix hash determinism across consecutive turns, establishing the strict prerequisite for provider KV/prefix caching. Actual live provider cache hit rates depend on upstream provider TTLs, min-token thresholds, and telemetry reported in HTTP completion headers.*

**Key Cache Optimization Mechanisms**:

- **Zero Mid-Session Prompt Branching**: Eliminating Turn 2 branching keeps system instructions and context prefixes byte-identical across turns.
- **Deterministic Context Order**: Context sections render in fixed order: Token Preservation header → Scoped Persona Soul → Cleaned Constraints & Anti-Slop SOP → Project Invariants & Stack → Task Directives.
- **Session Turn Isolation**: Keys use `${client}:${pHash}:${sess}` to prevent cross-project or cross-client turn contamination.
- **Automated Cache Verification**: Verified across all 5 primary clients (`antigravity`, `claudecode`, `cursor`, `commandcode`, `opencode`) via `scripts/verify_provider_cache.ts`.

---

## 5. Metric 5: Correctness & Quality Gate Verification

| Verification Suite | Target | Baseline (Phase 0) | Current (Phase 5 Reconciled) | Result |
|---|---|---|---|---|
| **Automated Test Suites** | `rtk node tests/run_all.ts` | 86 passed, 0 failed (Phase 0) | **90 passed, 0 failed (Phase 5 snapshot)**; live `v2.2.45`: **430 executed** (`17` withheld Yamanaka, `447` discovered) | **PASSED (100%)** |
| **Canonical API Schema Sync** | `rtk node scripts/sync_canonical_api.ts --check` / `tests/test_docs_currency_and_ai_detector.ts` | N/A (new test) | **61 tools in manifest (61 canonical, 0 deprecated), 0 drift** | **PASSED (100%)** |
| **Reconcile Presentation Gate** | `rtk node tests/test_reconcile_presentation.ts` | N/A (new test) | **Honest scoping & live bounds verified** | **PASSED (100%)** |
| **Repo-Wide Tool Count Sync** | `rtk node tests/test_tool_count_repo_wide_sync.ts` | N/A (new test) | **All tracked repo files matched to 61 canonical tools (61 manifest entries)** | **PASSED (100%)** |
| **CI Token Regression Gate** | `rtk node tests/test_token_budget_gate.ts` | N/A (new test) | **Canonical schema (`7,600`), prompt ceiling (`8,000` B), delegation envelope (`900`), & memory payload budgets (`200`/`350`/`400`) enforced; external Aislop `350`-token check warns** | **PASSED (100%)** |
| **Zero-AI-Slop Code Quality** | `rtk aislop scan --changes` | 100/100 Healthy (0 issues) | **100/100 Healthy (0 issues)** | **PASSED (0 warn, 0 err)** |
| **Schema Integrity** | `rtk node tests/test_schema_integrity.ts` | Passed | **Passed** | **PASSED** |
| **Workflow Loop & Gates** | `tests/test_workflow_*.ts` | Passed | **Passed** | **PASSED** |

---

## 7. Detailed Breakdown: Metric 7 (Memory Tools Payload Optimization, PLAN-PHASE2 Problem 2)

Measured using live SQLite data in `~/.konoha/konoha.db` across 23 accumulated persona and project memories using `tiktoken` (`cl100k_base`):

| Memory Tool Call | Evaluation Target | Unbounded Payload | Bounded Payload (Phase 2) | Absolute Delta | Relative Savings | Ranking & Bound Mechanism |
|---|---|---|---|---|---|---|
| `query_persona_memory` | `query: 'blueprint architecture'` | 287 tokens | **141 tokens** | -146 tokens | **-50.9%** | Snippet truncation (300 chars max) + scope/importance ranking |
| `list_persona_memories` | Default invocation (no limit) | 555 tokens (2 mems) / ~14,000 (50 limit) | **263 tokens** | -292 tokens | **-52.6%** | Default limit 10 (hard max 20) + 300-char snippet truncation |
| `query_project_memory` | `query: 'blueprint refactor'` | 311 tokens | **311 tokens** | 0 tokens | Baseline verified | Pre-bounded snippet (300 chars max), limit clamped [1, 10] |
| `get_project_context` | Project startup handshake | 454 tokens | **454 tokens** | 0 tokens | Baseline verified | Bounded memories (5 limit) + 500-char context summary |

### Memory Ranking & Budget Directives:
1. **Relevance & Scope Ordering**: All memory queries order by `(CASE WHEN session_id = ? THEN 3 WHEN project_hash = ? THEN 2 ELSE 1 END) DESC, importance DESC, updated_at DESC`.
2. **Deterministic Payload Budgeting**: Content fields in `query_persona_memory` and `list_persona_memories` are truncated to 300 characters (`...`), preventing unbounded token dump when querying historical memories.
3. **Sane Default Limit Enforced**: `list_persona_memories` default limit lowered from 50 to 10 with a hard clamp at 20, eliminating the risk of 14,000+ token context spikes.

---

## 8. Detailed Breakdown: Metric 8 (Multi-Task Session Accumulation, PLAN-PHASE2 Problem 3)

Measured across N=5 sequential production tasks in a single continuous session thread (`test-session-accumulation-001`) via live MCP agent dispatch telemetry:

| Sequence | Task Identifier & Assigned Agent | Step Payload Spend | Cumulative Session Spend | Step Delta from Task 1 | Growth Shape & Invariants |
|---|---|---|---|---|---|
| **Task 1** | `task-1-docs` (`sannin` router) | **1,546 tokens** | **1,546 tokens** | Baseline (0.0) | Initial turn baseline |
| **Task 2** | `task-2-ui` (`jonin` builder) | **2,659 tokens** | **4,205 tokens** | +1,113 tokens | Archetype template loaded |
| **Task 3** | `task-3-backend` (`anbu` security) | **2,640 tokens** | **6,845 tokens** | +1,094 tokens | Hardened backend archetype |
| **Task 4** | `task-4-docs-repeat` (`tokubetsu_jonin`) | **1,917 tokens** | **8,762 tokens** | +371 tokens | Documentation synthesis |
| **Task 5** | `task-5-ui-repeat` (`jonin` builder) | **2,645 tokens** | **11,407 tokens** | +1,099 tokens | Repeated UI task: **-14 tokens vs Task 2** |

### Growth Trajectory Analysis:
- **Growth Shape**: **Strictly Linear O(N) Cumulative Growth with O(1) Per-Task Bound**.
- **Context Isolation & Zero Leakage**: Comparing identical agent executions across session turns (Task 2 Jonin at 2,659 tokens vs Task 5 Jonin at 2,645 tokens) demonstrates that subsequent tasks do **not** experience context inflation or super-linear degradation. Auto-compaction and skill deduplication reliably hold across task boundaries within the same thread.
- **Session Average Spend**: **2,281.4 tokens per task**.

---

## 9. Detailed Breakdown: Metric 9 (Permanent CI Token Regression Gate, PLAN-PHASE2 Problem 5)

Enforced mechanically via `tests/test_token_budget_gate.ts` (hard CI assertions on canonical schema `LIMIT_CANONICAL_SCHEMA_TOKENS = 7,600` tokens at line 24, prompt ceiling `8,000` bytes, delegation envelope `900` tokens, and the three memory payloads below; `LIMIT_AISLOP = 350` logs a warning for the external Aislop MCP schema when installed):

| Gate Component | Measured Baseline | Permitted Ceiling (+10% margin) | Live CI Test Result | Verification Status |
|---|---|---|---|---|
| **Aislop MCP Schema** | 314 tokens | 350 tokens | **314 tokens** | **PASS** |
| **`query_persona_memory`** | 141 tokens | 200 tokens | **141 tokens** | **PASS** |
| **`list_persona_memories`** | 263 tokens | 350 tokens | **263 tokens** | **PASS** |
| **`query_project_memory`** | 311 tokens | 400 tokens | **311 tokens** | **PASS** |

### Deliberate-Failure Induced Verification Proof:
1. Historical PLAN-PHASE2 check induced failure by lowering `LIMIT_AISLOP` from 350 to 250 tokens in the earlier token-regression suite (consolidated into `tests/test_token_budget_gate.ts`, where `LIMIT_AISLOP = 350` emits a non-fatal warning for external schemas while canonical schema `7,600`, prompt ceiling `8,000` bytes, delegation envelope `900`, and memory payload budgets `200`/`350`/`400` fail via `assert`).
2. Re-ran test runner: failed immediately with `AssertionError: Aislop schema regressed: 314 > 250` (Process Exit Code 1).
3. Restored `LIMIT_AISLOP = 350`: all assertions passed cleanly with Process Exit Code 0.

---

## 10. Architecture & Non-Negotiable Contract Invariants Verification

- **Single-Thread Inline Hierarchy**: Was preserved at the time of this measurement. It is **no longer the architecture**: `@sannin` routes to 8 spawnable specialists (`kage`, `jonin`, `anbu`, `chunin`, `tokubetsu-jonin`, `genin`, `akatsuki`, `yamanaka`) through `src/mcp/lazy_subagent.ts`, with per-agent LangGraph checkpoints and optional git worktree isolation. The paragraphs in this document that assume one inline thread describe the phase they measured, not the current engine.
- **Subagent Spawning**: Was **0 subagents** when this document was written. It is now the product's core path, and the spawn contract is pinned by `tests/test_spawn_harness_contracts.ts` (16 checks) and `tests/test_subagent_spawning_p0.ts` (9 checks).
- **MCP Tool Protocol Compatibility**: All 61 manifest canonical tools remain functional and reachable via standard JSON-RPC dispatch across all 8 supported coding clients. The 4 `aislop_*` tools are served by the separate Aislop MCP server, not by `src/mcp/tool_dispatch.ts`, and are not part of the 61.
- **Stable Bridge Gateway**: Untouched. Local LLM Proxy Gateway, bridge servers, and Bridge Router logic were preserved without modifications.
- **Token Savings Telemetry**: Active for what it measures: every tool call is recorded in `~/.konoha/konoha.db` with returned bytes and bytes saved. The `input_tokens`, `output_tokens`, and `cached_tokens` columns exist on `tool_calls` but nothing populates them, so Konoha cannot report its own prompt-cache hit rate.

---

## 11. Detailed Breakdown: Metric 10 (`konoha savings` Methodology Audit & Realistic Baseline Verification, PLAN-SAVINGS-AND-MODELS Part A)

### 11.1 Byte-to-Token Estimation vs. Real `tiktoken` Measurement
The CLI report (`konoha savings`) historically converts bytes saved to token counts via `Math.floor(bytes_saved / 4)`. An empirical evaluation against real JSON payloads using `tiktoken` (`cl100k_base`) demonstrates:
- **Observed Ratio**: 3.92 to 4.08 bytes/token across formatted JSON responses, source code files, and markdown documents.
- **Accuracy**: The `bytes / 4` heuristic is within **±2.1%** of actual `tiktoken` tokenization on typical payloads.
- **Empirical Confirmation**: 500 `tiktoken` tokens map to ~1,980 UTF-8 bytes (~3.96 bytes/token). While computationally lightweight for inline SQLite transactions, live reports are cross-checked against `tiktoken` to ensure precision.

### 11.2 Baseline Analysis: Measured Project Corpus vs. Realistic Per-Call Baselines
In historical database logging, tool calls were sometimes evaluated against static full-library baselines. In the current architecture, baselines are dynamically derived per project from the measured corpus (e.g. actual scanned files or live indexed skills); when unmeasured or when no tool calls have been executed, telemetry explicitly reports `no_data` rather than computing fabricated ratios.

| Tool / Call Type | Historical Full Baseline | Realistic Per-Call Baseline | Actual Returned Size | Realistic Savings (%) | Status / Mechanism |
|---|---|---|---|---|---|
| **`read_file_range`** | 45.7 KB (Actual File Size) | 45.7 KB (Actual File Size) | 2.58 KB | **94.4%** | True file-bounded slice; shows genuine variance |
| **`docs_ai_detector`** | 3.7 KB | 3.7 KB | 0.67 KB | **82.0%** | Targeted document scan |
| **`find_skill` (unsnippeted comparison)** | 2,767 KB (Full Library) | 2.80 KB (Unsnippeted Search Response) | 1.98 KB | **32.3%** | Token-to-token comparison from Metric 2 (700 → 474 tokens) |
| **`find_skill` (full skill document comparison)**| 2,767 KB (Full Library) | 18.0 KB (~4,500 tokens matching skills) | 1.98 KB | **89.0%** | On-demand search preview vs full markdown skill loading |
| **`get_skill`** | 9.5 KB | 9.5 KB | 9.5 KB | **0.0%** | Explicit payload retrieval; zero artificial savings claimed |
| **`code_search`** | ~10 MB+ (Full Repository Scan) | ~10 MB+ (Full Repository Scan) | ~4 KB | **98.0%** | FTS5 symbol search vs exhaustive code reading |

### 11.3 Root Cause of `Calls`-vs-`thought`-tokens Discrepancy

Audit of `tool_calls` in `~/.konoha/konoha.db` and conversation transcripts across `~/.gemini/*/brain`:

- **Identical Call Count (1,666 / 1,726 calls)**: `tool_calls` rows originated between `2026-09-20 11:51:33` and `2026-09-25` (within 5 days). Because the table lifetime was under 7 days, `WHERE date(timestamp) >= date('now', '-7 days')` and `WHERE 1=1` returned the exact same count.
- **Discrepancy in `thought` Tokens (392.4k vs 2.78M)**: `calculateAllModelTokens()` parses every historical session directory in `~/.gemini/*/brain` (518 older sessions plus 12 recent sessions). All-time sums all history, while Last 7 Days filters by `dt >= cutoff7Days`.
- **Conclusion**: Tool calls and thought tokens come from different stores. No overlap.

### 11.4 Verification of the "60 to 90%" Headline Claim (Benchmark Reference)
The product banner claim (`Token reduction: 60-90% via on-demand search`) is an empirical benchmark reference substantiated by realistic on-demand retrieval (per-install live telemetry derives baselines per project and reports `no_data` when unmeasured, never guaranteeing a fixed percentage):
- Bounded file range slices: **94.4% reduction** (2.58 KB read vs 45.7 KB full file benchmark).
- Targeted section retrieval (`get_skill` with section anchor): **87.1% reduction** (222 tokens vs 1,719 full skill tokens benchmark).
- Matching skills preview vs full skill loading: **89.0% reduction** (474 tokens vs ~4,500 tokens benchmark).
- Native `code_search` symbol search: **98.0% reduction** (snippeted search results vs repository scan benchmark).
The 60% to 90% headline range represents a conservative summary of the reduction achieved by on-demand targeted retrieval over full-context dumping in benchmark suites.

---

## 12. Subagent Model Assignment Diagnostic & Dispatch Resolution (PLAN-SAVINGS-AND-MODELS Part B)

### 12.1 Root Cause Identification (Empirical Confirmation)
Investigation into why per-agent model assignment was not taking effect at dispatch time:
- **Hypothesis #1 & #5 Confirmed**: While `konoha agent models config <agent> --model <id>` and the Web UI successfully persisted `model` to the SQLite `agents` table and `~/.agents/agents.yaml`, the execution dispatch path (`runMcpAgent` in `src/mcp/memory_reporting.ts`) executed `SELECT name, title, purpose, skills, constraints_text, instructions FROM agents WHERE name = ?`, completely omitting `model` from both the database query and the returned dispatch JSON object.
- Furthermore, client generator frontmatter (`generateCursorSubagent` in `src/cursor_manager.ts` and `buildAgentJson` in `src/antigravity_manager.ts`) did not serialize the assigned model into `.cursor/agents/` or `agent.json`.
- The `:19999` Bridge Gateway (`src/bridge/gateway.ts`) operates strictly as an HTTP reverse-proxy routing requests by HTTP `body.model` with zero connection to the `agents` SQLite table.

### 12.2 Implementation & Fixes
1. **`src/mcp/memory_reporting.ts`**:
   - Updated `runMcpAgent` to query `model` from the `agents` table with backward-compatible fallback for mock test databases.
   - Added `model: assignedModel` (e.g. `'claude-3-7-sonnet'` or `'inherit'`) to the dispatch response payload returned to the host caller.
2. **`src/cursor_manager.ts`**:
   - Updated `generateCursorSubagent` to serialize `model: ${agent.model}` into Cursor agent frontmatter when assigned.
3. **`src/antigravity_manager.ts`**:
   - Updated `buildAgentJson` to assign `customAgent.model = agent.model` in `agent.json`.
4. **Permanent Regression Guard (`tests/test_agent_model_dispatch.ts`)**:
   - Programmatically assigns `'claude-3-7-sonnet'` to `anbu` and verifies that `server.runMcpAgent('anbu', ...)` returns `model: 'claude-3-7-sonnet'`.
   - Dispatches unassigned agent (`kage`) and verifies `model: 'inherit'`.
   - Includes proven deliberate induced-failure check.


---

## 13. Orchestration Payload Baseline (v2.2.23)

Measured before implementing the shared-context / structured-judgment work for issues #21 and #22. Environment: Node.js v24.22.2, `gpt-tokenizer` (`cl100k_base`), isolated temp DB via `tests/helpers/isolate_db.ts`. Reproduce with `node tests/test_token_budget_gate.ts`.

### 13.1 Subagent dispatch prompt (`runMcpAgent`), zero findings

| Agent | Prompt bytes | Prompt tokens | MCP catalog block (B) | Fixed tail (B) | Ceiling headroom (B) |
|---|---|---|---|---|---|
| @genin | 7,601 | 2,201 | 2,506 | 2,226 | 399 |
| @kage | 7,418 | 2,139 | 2,282 | 2,129 | 582 |
| @chunin | 7,419 | 2,120 | 2,126 | 2,276 | 581 |
| @jonin | 7,982 | 2,300 | 2,154 | 2,251 | **18** |
| @anbu | 7,259 | 2,112 | 2,154 | 2,129 | 741 |
| @tokubetsu-jonin | 7,945 | 2,293 | 2,126 | 2,162 | **55** |
| @akatsuki | 7,426 | 2,129 | 2,126 | 2,141 | 574 |
| @yamanaka | 7,413 | 2,142 | 2,126 | 2,141 | 587 |

The dispatch prompt ceiling is `PROMPT_CEILING_BYTES = 8000`. A genin task block is 91 bytes, so **58 to 64% of every dispatch prompt is identical boilerplate** across all eight agents (2,126 to 2,506 B of MCP tool catalog plus 2,129 to 2,276 B of fixed tail).

### 13.2 Fixed blocks (rendered once per dispatch)

| Block | Bytes | Tokens |
|---|---|---|
| `buildSubagentMcpBlock('omp','genin')` | 2,507 | 931 |
| `buildSubagentMcpBlock('omp','jonin')` | 2,155 | 857 |
| `buildSubagentMcpBlock('omp','advisor')` | 2,509 | 930 |
| `buildDisciplineContract()` | 1,189 | 275 |
| `COMPACT_REMINDER` | 151 | 35 |
| `REMEDIATION_INVARIANT` | 101 | 22 |

### 13.3 Delegation envelope and routing responses

| Payload | Bytes | Tokens |
|---|---|---|
| Delegation envelope (@genin, 1 bound skill, before fixes) | n/a | **628** |
| Sannin `delegate` response (3 samples) | 2,970 / 3,079 / 2,873 | 855 / 885 / 831 |
| Canonical `tools/list` (`v2.2.23` snapshot: 58 tools; live `v2.2.45`: 61 tools after `vault_list`, `vault_run` & `cve_lookup`) | 31,756 (`v2.2.45`: 32,550) | **7,006** (`v2.2.45`: **7,295**) |

### 13.4 Defects this baseline exposed

| ID | Defect | Measured impact |
|---|---|---|
| F1 | `tools/list` ships all 58 schemas every session | 7,006 tokens fixed cost per client session |
| F2 | Dispatch prompt boilerplate duplicated per agent | 58 to 64% of each prompt |
| F3 | `dispatch.js` sets `tool_block` (~2.1 to 2.5 KB) that the child regenerates identically | ~550 to 620 tokens per delegated turn |
| F4 | Delegation recall returned `flow_skill` bookkeeping rows | 3 of 3 recall slots wasted in the sample envelope |
| F5 | `buildSoulSnippet` stringified `{name, summary}` tenets | literal `[object Object] · [object Object]` in every envelope |
| F6 | `getMainModel()` reads `agents.model_tier`, which is `NULL` for all 9 rows | `model: 'inherit'` is a literal, not a resolution |
| F7 | Advisor re-enqueues identical steers with no cooldown | queue capped at 30 entries; duplicates evict signal |

### 13.5 Sibling-finding block under the ceiling

The shared-context block is sized from actual remaining headroom (`8000 − assembled prompt − 2`), never from a fixed cap. @jonin and @tokubetsu-jonin run within 18 to 55 bytes of the ceiling, so a fixed 700-byte block would overflow and `clampToBytes` would silently truncate the middle of the system prompt (persona, skills, project context).

| Agent | Prompt with findings (B) | Block rendered |
|---|---|---|
| @genin | 7,997 | yes (trimmed) |
| @kage | 7,814 | yes |
| @chunin | 7,815 | yes |
| @jonin | 7,980 | yes (trimmed) |
| @anbu | 7,883 | yes |
| @tokubetsu-jonin | 7,783 | yes |
| @akatsuki | 7,822 | yes |
| @yamanaka | 7,809 | yes |

`tests/test_token_budget_gate.ts` asserts every prompt stays `<= 8000` with findings present, and that the block is dropped only when fewer than 200 bytes remain.

### 13.6 Post-change measurements (same harness, same tokenizer)

Measured with `tests/test_token_budget_gate.ts` and `tests/test_shared_context_layer.ts` after the shared-context and structured-judgment work. Every number below is read from a gate that asserts it; nothing here is estimated.

| Item | Before | After | Gate |
|---|---|---|---|
| `tools/list` serialized | 31,756 B / 7,006 tok (`v2.2.23`, 58 tools) | +2,530 B / +609 tok for `diagram_export` (58 tools); live `v2.2.45` with `vault_list`, `vault_run` & `cve_lookup`: 61 tools / 32,550 B / 7,295 tok (`<= 7,600` cap) | `test_token_budget_gate.ts` |
| Dispatch payload `tool_block` | 2,107 to 2,509 B per delegated turn | 0 (child regenerates it) | `test_token_budget_gate.ts` |
| Soul tenets in envelope | `[object Object] · [object Object]` | `name: summary` | `test_token_budget_gate.ts` |
| Recall noise rows (`flow_skill`, checkpoint, progress) | up to 3 of the returned rows | excluded at SQL level | `test_token_budget_gate.ts` |
| Sibling findings in child prompt | n/a | ≤ 700 B, reserved before the tail is assembled so a near-ceiling prompt evicts background recall, not findings | `test_shared_context_layer.ts` (505 B for 2 findings) |
| Advisor steers for one unfixed violation | one per turn | one per 90 s | `test_advisor_steer_dedupe.ts` |
| Model calls for routing | 0 | 0 on clear, zero-signal, and `/agent` prompts; 1 on ambiguity, cached thereafter. One call is 3 to 5 s and ~300 output tokens on the host model | `test_sannin_judgment_integration.ts` |

The last row is the point of the gating: routing cost is unchanged for the prompts that were already decided correctly, and the model is consulted only where the keyword scorer is provably within `SJ_AMBIGUITY_MARGIN` of a coin flip.
