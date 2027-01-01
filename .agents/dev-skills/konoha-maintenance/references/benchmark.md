# Konoha Token Economy & Benchmark Standards (v2.2.45)

Technical reference covering Konoha's token economy, compact multi-skill digests (`use_skills`), Real-Time Idle `@advisor` budget (`<= 8,192 tokens/turn`), dynamic baseline savings calculations, SQLite FTS5 benchmark metrics, and KV-cache prefix stability.

---

## Context Token Economy & Savings Architecture (`v2.2.45`)

Konoha cuts prompt overhead by **60% to 90%** across all 8 supported AI coding clients:
1. **Compact Multi-Skill Digest (`use_skills` <= 6,400 Bytes / <= 1,600 Tokens)**:
   - Direct subagent calls (such as `@genin` or `@anbu` loading 5 skills including `i-have-adhd` and `antislop*`) compile a budget-capped digest (`~5,093 bytes` / `1,274 tokens` on Turn 1, dropping to `~2,818 bytes` / `705 tokens` on repeat turns through session deduplication). That drops raw payloads from `48,604 bytes` (`~12.1k tokens`), delivering an **89.5% to 94.2% reduction** while keeping every discipline skill active.
2. **Real-Time Idle `@advisor` Budget (`<= 8,192 Tokens` / Turn)**:
   - Uses **`0` tokens** when workers stay idle or compliant (`status: 'IDLE_OK'`). When emitting an `INTERRUPT_CORRECTION` directive, it enforces a hard **`<= 8,192 tokens` (`32,768 bytes`)** ceiling using Head+Middle+Tail preservation (`packages/kernel/src/context_budget.ts`) so plan rules, TODOs, and goals survive compaction, paired with immediate stale telemetry eviction (`evict_stale_results: true`).
3. **Post-Approval Context Compaction**:
   - Choosing Gate 1 option `1. Compact and approve` triggers `compactPostApprovalContext` (`src/mcp/workflow_gates.ts`), pruning verbose pre-approval discovery dumps only when serialized bytes strictly shrink while keeping full `plan.md` intact on disk.

---

## Fixed-Prefix Budget: What Konoha Injects on Every Turn

Every supported harness prepends a fixed prefix before the first user token. Konoha owns three terms in that prefix: the managed contract block, the OMP workflow addendum, and the MCP tool schemas. Prompt cache hits only survive when those bytes stay identical across turns.

| Term | Deployed size | Rule |
|---|---|---|
| `~/.omp/agent/AGENTS.md` (OMP user context) | ~5.5 KB | exactly one managed block, exactly one contract version |
| OMP workflow addendum (`buildOmpWorkflowAddendum`) | ~4.1 KB | rules only; command dumps and procedures belong in their owning skills |
| Lightweight contract (`buildLightweightContract`) | ~1.0 KB per foreign client file | version bump only; body stays identical across clients |
| Tool schemas (`src/mcp_tool_manifest.json`) | 61 canonical tools (`32,550 B`, `7,295` `cl100k_base` tok) | strict API contract; JSON structure drives token count; retired aliases stay removed |

1. **One managed block, one version.** `buildManagedContract` (`src/agent_contract.ts`) strips every existing `KONOHA-CONTRACT-START`...`KONOHA-CONTRACT-END` span before inserting the fresh block.
2. **Single user context file.** OMP loads `~/.omp/agent/AGENTS.md` and shadows `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.config/opencode/AGENTS.md`, and `~/.agents/AGENTS.md`.
3. **Avoid `~/.omp/AGENTS.md`.** OMP reads `~/.omp/agent/AGENTS.md` only.
4. **Keep procedures out of the per-turn addendum.** Framework scaffolding commands and scan-scoping checklists belong inside on-demand skills so long multi-agent runs avoid repeating dead weight on every turn.
5. **Byte stability matters.** `tests/test_lightweight_contracts.ts` verifies that deploying the exact same contract twice returns `changed: false`.

### Honest Limit: Konoha Cannot Report Its Own Cache Hit Rate

`tool_calls` declares `input_tokens`, `output_tokens`, and `cached_tokens` (`packages/kernel/src/db_schema.ts`), yet nothing on the MCP path writes to them. The only usage objects live in `src/bridge/gateway_adapters.ts` and `src/bridge/handlers/anthropic.ts`, which return token counts to callers rather than writing database rows. Because every row's token column stays NULL, any cache-hit claim attributed to Konoha reflects payload-size inference rather than direct measurement.

---

## Dynamic Token Savings Telemetry (`src/tools_savings_logger.ts` & `src/mcp/skills_common.ts`)

Every MCP tool call records byte savings into `tool_calls` inside `~/.konoha/konoha.db`:

- **Skill retrieval** (`find_skill`, `use_skills`, `get_skill`): `_getUseSkillsBaselineBytes` in `src/mcp/skills_common.ts` sums `byte_size` from the `skills` SQLite table for each requested skill. `find_skill` totals FTS5 candidate bytes directly rather than guessing. Both `src/tools_savings_logger.ts` and `packages/kernel/src/db_savings.ts` persist those exact totals so `konoha savings` reports real database telemetry.
- **Bounded file reads** (`read_file_head`, `read_file_range`, `token_efficient_grep`): Baseline size reads `fs.statSync(file).size` on disk and compares it directly against bytes returned in the bounded response.

---

## Chunk Store vs Append-Only Log: Why Retrieval Beats Injection

Querying bounded entries from SQLite FTS5 and vector chunks (`skill_chunks`) keeps prompt size small compared to reading raw append-only files (`guardrail-audit.jsonl`, `transcript.jsonl`).

- **Chunk parameters** (`src/code_intel/config.ts`): `CHUNK_MAX_LINES=40`, `CHUNK_MAX_CHARS=1800`, `CHUNK_OVERLAP_LINES=8`, `CHUNK_TOKEN_TARGET=420`. Retrieval defaults in `bin/lib/config_defaults.ts` configure `skill_top_k: 5` and `skill_candidate_k: 25`.
- **Whole-document digest**: `get_skill(name, {tokenBudget})` preserves head, middle, and tail anchor sections while listing omitted headings for targeted follow-up (`tests/test_skill_retrieval.ts`).

---

## SQLite FTS5 Benchmark & Query Performance

| Operation | Workload / Ops | Throughput | Latency (p95) | Mechanism |
|---|---|---|---|---|
| **FTS5 Skill Search (`skills`)** | 500 ops | **> 25,000 queries/sec** | **< 0.04 ms** | In-process relational + BM25 ranking |
| **Persona Memory Recall** | 500 ops | **> 28,000 queries/sec** | **< 0.03 ms** | Indexed flow-bounded key-value recall |
| **Tool Call Logging** | 1,000 ops | **> 32,000 writes/sec** | **< 0.03 ms** | SQLite WAL mode (`PRAGMA synchronous = NORMAL`) |
| **Neural Hybrid RAG** | 100 ops | **> 1,200 queries/sec** | **< 0.82 ms** | FTS5 BM25 + Granite ONNX embeddings |

---

## Verification & Telemetry Commands

- View live session savings: `rtk node dist/bin/cli.js savings`
- Verify compact `use_skills`: `rtk node tests/test_use_skills_compact.ts`
- Verify database performance: `rtk node tests/test_db_consolidation.ts`
- Verify goals benchmark ledger: `rtk node scripts/generate_benchmark.ts --check`
- Inspect TypeScript cold-require & dispatch benchmarks: `docs/benchmarks/ts-migration.json`
