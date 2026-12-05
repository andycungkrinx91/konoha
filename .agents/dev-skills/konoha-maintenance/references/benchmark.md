# 🍃 Konoha Token Economy & Benchmark Standards (v2.2.26)

Technical reference on Konoha's token economy, compact multi-skill digests (`use_skills`), Real-Time Idle `@advisor` budget (`<= 8,192 tokens/turn`), dynamic baseline savings calculations, SQLite FTS5 benchmark metrics, and KV-cache prefix optimization.

---

## 📉 Context Token Economy & Savings Architecture (`v2.2.26`)

Konoha delivers an authentic **60%–90% token reduction** across all 8 supported AI coding clients:
1. **Compact Multi-Skill Digest (`use_skills` <= 6,400 Bytes / <= 1,600 Tokens)**:
   - Direct subagent invocations (e.g. `@genin` or `@anbu` loading 5 skills including `i-have-adhd` and `antislop*`) compile a structured, budget-governed digest (`~5,093 bytes` / `1,274 tokens` on Turn 1, and `~2,818 bytes` / `705 tokens` on repeat turns via session deduplication), down from `48,604 bytes` (`~12.1k tokens`) — an **89.5%–94.2% reduction** while keeping every discipline skill active.
2. **Real-Time Idle `@advisor` Budget (`<= 8,192 Tokens` / Turn)**:
   - Consumes **`0` tokens** when workers are idle or compliant (`status: 'IDLE_OK'`), and enforces a **`<= 8,192 tokens` (`32,768 bytes`)** ceiling when emitting an `INTERRUPT_CORRECTION` directive, with Head+Middle+Tail context preservation (`packages/kernel/src/context_budget.ts`) so intermediate plan rules, TODOs, and goals are never dropped, plus immediate stale telemetry eviction (`evict_stale_results: true`).
3. **Post-Approval Context Compaction**:
   - Approving Gate 1 (`1. Compact and approve`) invokes `compactPostApprovalContext` (`src/mcp/workflow_gates.ts`), pruning verbose pre-approval discovery dumps only when serialized size strictly shrinks while preserving full `plan.md` on disk.

---

## 🧱 Fixed-Prefix Budget: What Konoha Injects on Every Turn

Every supported harness prepends a fixed block before the first user token. Konoha controls three of its terms — the managed contract block, the OMP workflow addendum, and the MCP tool schemas — and a cache hit only survives while those bytes stay identical between turns.

| Term | Deployed size | Rule |
|---|---|---|
| `~/.omp/agent/AGENTS.md` (OMP user context) | ~5.5 KB | exactly one managed block, exactly one contract version |
| OMP workflow addendum (`buildOmpWorkflowAddendum`) | ~4.1 KB | rules only; command dumps and procedure belong to the skill that owns them |
| Lightweight contract (`buildLightweightContract`) | ~1.0 KB per foreign client file | version bump only; the body does not vary by client |
| Tool schemas (`src/mcp_tool_manifest.json`) | 58 canonical tools | an API contract — JSON structure dominates token size; retired compatibility aliases are permanently removed |

1. **One managed block, one version.** `buildManagedContract` (`src/agent_contract.ts`) removes *every* `KONOHA-CONTRACT-START`…`KONOHA-CONTRACT-END` span before writing the fresh block.
2. **Only one user-level context file is injected.** OMP keeps one user context file (`~/.omp/agent/AGENTS.md`), shadowing `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.config/opencode/AGENTS.md`, and `~/.agents/AGENTS.md`.
3. **`~/.omp/AGENTS.md` is not a context file.** The native user location is `~/.omp/agent/AGENTS.md`.
4. **Duplicated procedure costs twice.** Framework scaffolding commands and scan-scoping procedure belong in skills loaded on demand, never in the per-turn addendum.
5. **Byte-stability beats brevity.** Deploying the same contract twice must be byte-identical — `tests/test_lightweight_contracts.ts` asserts the second deploy reports `changed: false`.

### Honest Limit: Konoha Cannot Report Its Own Cache Hit Rate

`tool_calls` carries `input_tokens`, `output_tokens`, and `cached_tokens` (`packages/kernel/src/db_schema.ts`), but nothing on the MCP path writes them: the only usage objects built live in `src/bridge/gateway_adapters.ts` and `src/bridge/handlers/anthropic.ts`, and they return those counts to the caller instead of persisting them. Every row's token columns are NULL, so any cache-hit figure attributed to Konoha is inference from payload sizes, never measurement.

---

## 🧮 Dynamic Token Savings Telemetry (`src/tools_savings_logger.ts` & `src/mcp/skills_common.ts`)

Konoha computes authentic token savings on every MCP tool call, persisting records into `tool_calls` inside `~/.konoha/konoha.db`:

### 1. Skill Discovery & Multi-Skill Retrieval (`find_skill`, `use_skills`, `get_skill`)
- **`use_skills` Baseline Bytes**: Dynamically queries the exact `SUM(byte_size)` of all requested skills from the `skills` table in `konoha.db` (`_getUseSkillsBaselineBytes` in `src/mcp/skills_common.ts`).
- **`find_skill` Baseline Bytes**: Dynamically computed from the actual `SUM(byte_size)` of matching skill candidates in SQLite FTS5.
- **Invariant**: Baseline calculation logic in `src/tools_savings_logger.ts` and `packages/kernel/src/db_savings.ts` must never be fabricated or hardcoded; `konoha savings` always reports real, verifiable telemetry.

### 2. Bounded File Inspection Tools (`read_file_head`, `read_file_range`, `token_efficient_grep`)
- **Baseline Bytes**: Total byte size of the target file on disk (`fs.statSync(file).size`).
- **Returned Bytes**: The bounded line window or matching snippet returned.

---

## 🔍 Chunk Store vs Append-Only Log: Why Retrieval Beats Injection

Konoha retrieves bounded chunks from SQLite FTS5 + vector embeddings (`skill_chunks`) rather than injecting raw logs (`guardrail-audit.jsonl`, `transcript.jsonl`):
- **Measured chunk parameters** (`src/code_intel/config.ts`): `CHUNK_MAX_LINES=40`, `CHUNK_MAX_CHARS=1800`, `CHUNK_OVERLAP_LINES=8`, `CHUNK_TOKEN_TARGET=420`, `skill_top_k: 5`, `skill_candidate_k: 25` (`bin/lib/config_defaults.ts`).
- `get_skill(name, {tokenBudget})` produces a whole-document digest with head/middle/tail anchors and lists remaining top-level sections (`tests/test_skill_budget_digest.ts`).

---

## ⚡ SQLite FTS5 Benchmark & Query Performance

| Operation | Workload / Ops | Throughput | Latency (p95) | Mechanism |
|---|---|---|---|---|
| **FTS5 Skill Search (`skills`)** | 500 ops | **> 25,000 queries/sec** | **< 0.04 ms** | In-process relational + BM25 ranking |
| **Persona Memory Recall** | 500 ops | **> 28,000 queries/sec** | **< 0.03 ms** | Indexed flow-bounded key-value recall |
| **Tool Call Logging** | 1,000 ops | **> 32,000 writes/sec** | **< 0.03 ms** | SQLite WAL mode (`PRAGMA synchronous = NORMAL`) |
| **Neural Hybrid RAG** | 100 ops | **> 1,200 queries/sec** | **< 0.82 ms** | FTS5 BM25 + Granite ONNX embeddings |

---

## 📊 Verification & Telemetry Commands

- View live session savings: `rtk node dist/bin/cli.js savings`
- Verify compact `use_skills`: `rtk node tests/test_use_skills_compact.ts`
- Verify database performance: `rtk node tests/test_db_consolidation.ts`
- Inspect TypeScript cold-require & dispatch benchmarks: `docs/benchmarks/ts-migration.json`
