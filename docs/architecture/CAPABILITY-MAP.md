# Konoha Architecture Capability Map

**Document Version:** 2.2.45  
**Date:** 2026-12-14  
**Status:** Canonical Reference (v2.2.45 Branch Audit)  

---

## 1. Overview & System Blueprint

Konoha is a local-first MCP orchestration and intelligence platform for AI coding agents, unifying context and skill retrieval, multi-client delegation, project memory, and deterministic SDLC governance. The v2.2.45 codebase is structured as a strict TypeScript pnpm monorepo (`packages/{contracts,primitives,kernel,domain,adapters,motion,skills}` + `apps/{cli,mcp-server,web}`, holding `317` `.ts` files in `packages/` and `75` `.ts` + `146` `.svelte` files in `apps/`, alongside `413` `.ts` modules/shims in `src/` and `73` in `bin/`).

```text
                                KONOHA ARCHITECTURE
                                         │
        ┌────────────────────────────────┼────────────────────────────────┐
        │                                │                                │
  Intelligence                     Orchestration                      Governance
        │                                │                                │
  • Skill Retrieval (FTS5 + ONNX)  • Sannin Router                   • Definition of Ready (DoR)
  • Vector Search & Reranking      • 9 Subagents (Genin..Yamanaka)   • Anti-Slop Quality Gate
  • Project Memory & Learnings     • Structured MCP Delegation       • Dual-Provider Review
  • Workspace Context              • Token Auto-Compaction           • Evidence Tracking & Remediation
  • Persona Memory                 • Task Checkpointing              • AI Fingerprint Detection
        │                                │                                │
        └────────────────────────────────┼────────────────────────────────┘
                                         │
                          Unified MCP Protocol Interface
                                         │
                   ┌─────────────────────┴─────────────────────┐
                   │                                           │
             Local Runtime                               Coding Clients
         • SQLite (konoha.db)                        • Antigravity IDE/CLI
         • Web UI (SvelteKit 3 :1404)                • Cursor IDE/CLI
         • LLM Bridge Router (:19999)                • Claude Code
         • SearXNG Search Engine                     • OpenCode, Command Code
         • RTK Token Optimization                    • Codex, Pi, OMP
```

---

## 2. Capability Catalog

### 2.1 Skill Discovery & Neural Retrieval

* **Purpose:** Resolve, search, rank, and load relevant skills and reference SOPs for agent execution.
* **Canonical Implementation:** `src/mcp/skills.ts`, `src/mcp/skills_common.ts`, `src/mcp/skills_search.ts`, `packages/kernel/src/vector_search.ts`, `packages/kernel/src/db.ts`.
* **Entry Points:**
  - MCP Tools: `find_skill(keyword, limit?)`, `list_skills(limit?)`, `get_skill(name)`, `optimize_report(query)`.
  - CLI: `konoha migrate`, `konoha embed`, `konoha skill list`.
* **Consumers:** Sannin router, all 9 specialist subagents, external MCP clients.
* **Storage:** Two sources, merged on every lookup. (1) The project's own tree (`.agents/skills` plus sixteen sibling locations from `PROJECT_SKILL_SUBDIRS`, resolved by `getProjectSkillRoots()`); (2) SQLite FTS5 (`skills` table in `~/.konoha/konoha.db`) with ONNX embeddings cached natively by `@huggingface/transformers` (`HF_HOME` / Hugging Face `FileCache`, honoring `HF_HUB_CACHE` / `HUGGINGFACE_HUB_CACHE`). The database is an accelerator, not a prerequisite: an unmigrated project skill still resolves through `find_skill`, `get_skill`, and `list_skills`, and `migrate_skills` adds ranked search and reranking rather than access.
* **Configuration:** `~/.konoha/mcp_config.json`, embedding model config in `packages/kernel/src/vector_search.ts`.
* **Tests:** `tests/test_skill_retrieval.ts`, `tests/test_project_skills_dual_source.ts`, `tests/test_no_filesystem_mirrors.ts`, `tests/test_vector_search.ts`, `tests/test_fts5_sanitization.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `docs/ADDING-SKILLS.md`.
* **Dependencies:** `node:sqlite`, `@huggingface/transformers`, `tar`.
* **Token Optimization (ADR-0004):** Snippet-first search responses (~150 chars clean text vs 500 chars raw markdown, -32.3% payload reduction), intra-session search deduplication (`[LOADED]` badge on repeats, -38.4% reduction), and token-budgeted/section-targeted retrieval in `get_skill` (-87.1% reduction). See `docs/architecture/TOKEN-BASELINE.md`.
* **Known Legacy Paths:** None (canonical `find_skill` only).
* **Known Duplication:** None.

---

### 2.2 Agent Orchestration & Subagent Delegation

* **Purpose:** Route user intent, assign domain tasks to specialized subagents, and checkpoint structured findings without disk read loops.
* **Canonical Implementation:** `src/mcp/tool_dispatch.ts`, `src/agent_manager.ts`, `src/agent_contract.ts`.
* **Entry Points:**
  - MCP Tools: `sannin`, `genin`, `kage`, `chunin`, `jonin`, `anbu`, `tokubetsu_jonin`, `akatsuki`, `yamanaka`, `report_from_agent`.
  - CLI: `konoha agent list`, `konoha agent status`.
* **Consumers:** Antigravity IDE/CLI, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, OMP.
* **Storage:** Ephemeral process memory, task evidence in SQLite `sdlc_tasks`.
* **Configuration:** `~/.agents/agents.yaml`, managed agent contract headers in IDE rule files (`removeManagedConfigRegion` strips legacy duplicate Konoha mirrors from `~/.gemini/config/{GEMINI,AGENTS}.md` and `CODEX.md`; `GATE1_COMPACT_PLAN_THRESHOLD = 300` compacts Gate 1 HITL envelopes whenever `plan_path` exists).
* **Tests:** `tests/test_structured_delegation.ts`, `tests/test_agent_delegation.ts`, `tests/test_cross_client_contract.ts`, `tests/test_konoha_goals_guardrails.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `GEMINI.md`.
* **Dependencies:** `js-yaml`, `node:sqlite`.
* **Known Legacy Paths:** None. File-based IPC (`delegate.md`, `result.md`) is retired; `task_dir` is an isolated scratch directory only (`delegate_to_*` aliases removed in Batch 4.6; `report_from_agent` strictly rejects callers with `delegate_to_*` prefixes under G-18, requiring direct specialist names; compact prompts preserve `Constraints:` within the strict 1,400-byte cap under G-03).
* **Known Duplication:** None (`delegate_to_*` tool wrappers removed in Batch 4.6).

---

### 2.3 Bounded Safe File Operations

* **Purpose:** Provide bounded, line-limited, token-efficient file inspection without context exhaustion or IDE binary tampering.
* **Canonical Implementation:** `src/file_tools/` (`read_file_head.ts`, `read_file_range.ts`, `file_info.ts`, `token_efficient_grep.ts`, `get_file_structure.ts`, `find_files_clean.ts` delegating via `@konoha/domain/file_tools/*` subpaths), `src/file_tools_router.ts`, `src/mcp/manifest.ts` (cached manifest + `Map` tool index).
* **Entry Points:** MCP file tools (`read_file_head`, `read_file_range`, `file_info`, `token_efficient_grep`, `get_file_structure`, `find_files_clean`).
* **Consumers:** All subagents for bounded file reading and code exploration.
* **Storage:** Target project filesystem.
* **Configuration:** Invariant limits (max 200 lines, 8000 chars/line) hardcoded in `src/file_tools/common.ts`.
* **Tests:** `tests/test_file_tools_router.ts`, `tests/test_ide_directory_guard.ts`, `tests/test_token_hygiene_and_platform.ts`, `tests/test_konoha_goals_guardrails.ts`.
* **Documentation:** `docs/SETUP-IDE.md`, `docs/SETUP-CURSOR.md`.
* **Dependencies:** Node.js native `fs`, `path`.
* **Known Legacy Paths:** None.
* **Known Duplication:** None.

---

### 2.4 Dynamic UI, Website Builder & Opt-In Runtime Generative UI

* **Purpose:** Generate brief-driven static UI design specifications from text or screenshots (`build_from_text` / `build_from_source`), paired with an opt-in runtime NDJSON streaming UI engine (`kui-1`) documented in detail in Section 2.25.
* **Canonical Implementation:** `src/mcp/build_spec.ts`, `src/mcp/build_spec_source.ts`, `src/mcp/build_spec_common.ts`, `src/mcp/skills.ts`, `src/mcp/tool_dispatch.ts`, and opt-in runtime companion `src/mcp/generative_ui/{index,dsl,schema,tokens,renderer,renderer_html,router_stream}.ts`.
* **Entry Points:** MCP Tools `build_from_source`, `build_from_text`; internal runtime API `streamGenerativeUi`, `renderGenerativeUi`, `renderGenerativeUiForAllTargets`.
* **Consumers:** Jonin frontend builder subagent.
* **Storage:** Ephemeral JSON/NDJSON specification payload + optional generated `<project_path>/.agents/skills/<slug>-frontend-maintenance/SKILL.md`.
* **Configuration:** Brief-derived design directions and `GENERATIVE_UI_TARGETS` (`nextjs`, `sveltekit`, `nuxt`, `angular`) with glassmorphic tokens and per-framework Phosphor icon packages.
* **Tests:** `tests/test_build_workflows.ts`, `tests/test_taste_skill_jonin.ts`, `tests/test_jonin_dynamic_design_and_watermark.ts`, `tests/test_generative_ui_stream.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `docs/architecture/GENERATIVE-UI-DSL.md`, `README.md`.
* **Dependencies:** Node.js native `fs`, `path`, `zod`.
* **Known Legacy Paths:** None (canonical `build_from_source` and `build_from_text` stay independent and unchanged beside opt-in `kui-1`).
* **Known Duplication:** None.

---

### 2.5 Project Memory & Persistent Context

* **Purpose:** Persist verified architectural learnings, tech stack facts, and episodic memory across agent turns and sessions.
* **Canonical Implementation:** `packages/domain/src/persona_memory.ts`, `packages/domain/src/persona_memory_projects.ts`, `src/mcp/memory_project_context.ts`, `packages/domain/src/memory_brain.ts`, `packages/kernel/src/db.ts`.
* **Entry Points:**
  - MCP Tools: `get_project_context`, `save_project_context`, `query_project_memory`.
  - Web API: `GET /api/v1/context`, `POST /api/v1/context`.
  - CLI: `konoha project {context|list|memory|add|set|delete|delete-memory|prune}`.
* **Consumers:** Main orchestrator, Sannin, Kage, Jonin, Anbu, Web UI.
* **Storage:** SQLite `projects`, `persona_memories`, `memory_audit_events`, and `memory_relations` tables in `~/.konoha/konoha.db`.
* **Configuration:** Project root path mapping (`project_hash`).
* **Tests:** `tests/test_project_memory_persistence.ts`, `tests/test_memory_context_prune_and_web.ts`, `tests/test_memory_brain_migration_and_api.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `docs/DATABASE-ERD.md`.
* **Dependencies:** `node:sqlite`.
* **Known Legacy Paths:** None.
* **Known Duplication:** None.

---

### 2.6 Provenance-Aware Native Knowledge Brain & Persona Memory (Schema v12)

* **Purpose:** Store, query, correct, supersede, withdraw, audit, and link durable knowledge across `persona`, `project`, `episodic`, `session`, and `knowledge` domains.
* **Canonical Implementation:** `packages/domain/src/memory_brain.ts`, `packages/domain/src/memory_brain_semantic.ts`, `packages/kernel/src/memory_brain_ddl.ts`, `packages/domain/src/memory_brain_lifecycle.ts`, `packages/domain/src/memory_brain_graph.ts`, `packages/domain/src/memory_brain_maintenance.ts`, `packages/domain/src/memory_provider_adapter.ts`, `packages/domain/src/persona_memory.ts`, `packages/domain/src/persona_memory_items.ts`, `packages/kernel/src/db.ts`.
* **Entry Points:**
  - MCP Tools: `save_persona_memory`, `query_persona_memory`, `list_persona_memories`, `delete_persona_memory`, `get_soul`, plus `report_from_agent`.
  - CLI: `konoha data {memory|add|search|delete|correct|withdraw|history|graph|maintain|revert|export}`.
  - Web API: Existing `/api/v1/persona` routes (extended for provenance/correction compatibility; zero new REST endpoints).
* **Consumers:** Subagents, Chunin knowledge capture, Web UI, CLI operators.
* **Storage:** SQLite `persona_memories`, `persona_memories_fts`, `memory_audit_events`, and `memory_relations` tables (`CURRENT_SCHEMA_VERSION = 12`).
* **Configuration:** Hybrid lexical FTS5 `rowid` + normalized Granite vector recall + live MiniLM cross-encoder reranking (`packages/domain/src/memory_brain_semantic.ts`, embedding written on insert); `KONOHA_SEMANTIC_SEARCH=0` reports `semantic_status: 'disabled'` and unavailable cache reports `semantic_status: 'degraded'`; optional external sync via `GBrainMemoryAdapter`.
* **Tests:** `tests/test_persona_memory.ts`, `tests/test_memory_brain_migration_and_api.ts`, `tests/test_memory_brain_lifecycle_and_graph.ts`, `tests/test_memory_brain_retrieval_and_maintenance.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `docs/DATABASE-ERD.md`, `docs/QA-TEST-CHECKLIST.md`.
* **Dependencies:** `node:sqlite`.
* **Known Legacy Paths:** Legacy `persona_memory*` calls route through `memory_brain` while filtering `lifecycle_status = 'active'` by default.
* **Known Duplication:** None.

---

### 2.7 SDLC Governance & Quality Gates

* **Purpose:** Enforce Definition of Ready (DoR), dual-model independent code review, Zero-AI-Slop gating, remediation loops, and audit trails.
* **Canonical Implementation:** `src/workflow/kage-reviewer/sdlc_manager.ts`, `src/workflow/jonin-builder/ai_detector.ts`, `src/workflow/kage-reviewer/docs_ai_detector.ts`, `src/mcp/workflow.ts`.
* **Entry Points:**
  - MCP Tools: `check_readiness`, `get_task_evidence`, `get_slop_findings`, `website_ai_detector`, `docs_ai_detector`.
  - CLI: `konoha task`, `konoha detect-ai <path-file-or-url>`, `konoha detect-docs <path-or-url>`.
  - Web API: `/api/v1/sdlc`, plus the HITL gate picker (`GET /api/v1/hitl/picker?task_dir=…&sig=…`, `POST /api/v1/hitl/verdict`), which renders each gate's options as a form, authenticates the link with a per-gate HMAC capability signature, and resumes through `sannin`.
* **Consumers:** Sannin router, Kage reviewer, Anbu builder, Web UI.
* **Storage:** SQLite `sdlc_tasks` table (`dor_result`, `evidence`, `slop_result` JSON columns).
* **Configuration:** Confidence threshold (`MINIMUM_CONFIDENCE = 98`), global per-harness `config.yml` and `.aislopignore` (plus `~/.konoha/aislop/` fallback, with `AISLOP_NO_HISTORY=1` so target projects stay untouched), placeholder comment regex boundary (`\/\/\s*placeholder\s*(?:$|[.:!\-\n])` under G-07).
* **Tests:** `tests/test_sdlc_dor.ts`, `tests/test_sdlc_tasks.ts`, `tests/test_anti_slop_gate.ts`, `tests/test_docs_currency_and_ai_detector.ts`, `tests/test_docs_ai_detector.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `docs/README.md`, `docs/SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md`.
* **Dependencies:** `node:sqlite`, `aislop` CLI.
* **Known Legacy Paths:** None.
* **Known Duplication:** None.

---

### 2.8 LLM Bridge Gateway & Router

* **Purpose:** Route, proxy, and multiplex LLM requests across OpenAI, local endpoints, and Antigravity IDE sidecars on port 19999.
* **Canonical Implementation:** `src/bridge/gateway.ts`, `src/bridge/server.ts`, `src/bridge/manager.ts`.
* **Entry Points:**
  - HTTP Server: `http://127.0.0.1:19999/v1/chat/completions`.
  - CLI: `konoha bridge list`, `konoha bridge status`, `konoha bridge enable`, `konoha bridge disable`.
* **Consumers:** External MCP clients, local AI tools.
* **Storage:** SQLite `bridges` table in `~/.konoha/konoha.db`.
* **Configuration:** Port bindings, provider credentials.
* **Tests:** `tests/test_bridge_gateway_surface.ts`, `tests/test_antigravity_bridge_contract.ts`.
* **Documentation:** `docs/LLM-BRIDGE-GATEWAY.md`.
* **Dependencies:** Node.js native `http`, `net`, `dgram`.
* **Known Legacy Paths:** None (stable finalized subsystem; zero-modification invariant).
* **Known Duplication:** None.

---

### 2.9 Zero-API-Key Web Search

* **Purpose:** Query search engines via local or public SearXNG instances without tracking or API keys.
* **Canonical Implementation:** `src/mcp/web_search.ts`, `packages/primitives/src/search_policy.ts`.
* **Entry Points:**
  - MCP Tool: `web_search(query, category?)`.
  - CLI: `konoha search <query>`.
* **Consumers:** Chunin intel researcher subagent.
* **Storage:** Ephemeral results.
* **Configuration:** `SEARXNG_URL` env var, fallback public instance list.
* **Tests:** `tests/test_web_search.ts`.
* **Documentation:** `docs/SETUP-SEARXNG.md`.
* **Dependencies:** Node.js native `fetch` / `http`.
* **Known Legacy Paths:** None.
* **Known Duplication:** None.

---

### 2.10 Token Savings Telemetry

* **Purpose:** Quantify token reduction and cost savings from bounded tool operations and native code search.
* **Canonical Implementation:** `packages/kernel/src/db_savings.ts`, `src/tools_savings_logger.ts`.
* **Entry Points:**
  - CLI: `konoha savings`.
  - Web API: `GET /api/v1/savings`.
* **Consumers:** CLI TUI, SvelteKit Web UI.
* **Storage:** SQLite `tool_calls` telemetry (`bytes_saved`, `returned_bytes`, `total_library_bytes`) aggregated by `packages/kernel/src/db_savings.ts`.
* **Configuration:** The baseline is the live sum of `skills.byte_size` for the indexed library; when nothing is indexed the report says so and the percentage is `null`. There is no constant fallback.
* **Tests:** `tests/test_token_hygiene_and_platform.ts`.
* **Documentation:** `docs/BENCHMARK.md`.
* **Dependencies:** `node:sqlite`.
* **Workflow Artifact Optimization (ADR-0004, historical):** In addition to bounded file tool telemetry (60% to 90% benchmark reference savings on repo reads; live telemetry records measured baselines or reports no_data when unmeasured), the 8-phase workflow enforced path-referenced summaries in `final_report.md` and bounded planning findings passed as structured dispatch arguments, reducing end-to-end task artifact tokens from 759.3 to 630.7 tokens/task (-16.9% artifact footprint reduction verified in `docs/architecture/TOKEN-BASELINE.md`). File-based `delegate.md` dispatch is retired; measurements are preserved as historical evidence.
* **Known Legacy Paths:** None (stable finalized telemetry invariant).
* **Known Duplication:** None.

---

### 2.11 Multi-Client Lifecycle & Contract Enforcement

* **Purpose:** Scaffolding, configuration management, and invariant enforcement across 8 supported IDE/CLI environments.
* **Canonical Implementation:** `src/antigravity_manager.ts`, `src/cursor_manager.ts`, `src/mcp_clients_manager.ts`, `src/opencode_manager.ts`, `src/codex_manager.ts`, `src/pi_manager.ts`, `src/omp_manager.ts`, `src/agent_contract.ts`.
* **Entry Points:**
  - CLI: `konoha init`, `konoha doctor`.
  - Web API: `POST /api/v1/clients/:id/setup`, `POST /api/v1/clients/:id/remove`.
* **Consumers:** Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, OMP.
* **Storage:** Editor configuration files (`mcp.json`, `rules`, `hooks`).
* **Configuration:** Managed contracts embedded between `<!-- KONOHA-CONTRACT-START -->` and `<!-- KONOHA-CONTRACT-END -->`.
* **Tests:** `tests/test_cross_client_contract.ts`, `tests/test_client_disconnect_and_bridge_scope.ts`.
* **Documentation:** `docs/SETUP-IDE.md`, `docs/SETUP-CURSOR.md`, `docs/SETUP-MCP-CLIENTS.md`.
* **Dependencies:** Node.js native `fs`, `path`.
* **Known Legacy Paths:** None.
* **Known Duplication:** None.

---

### 2.12 Administrative Web Dashboard

* **Purpose:** Visual administration of agents, skills, SDLC tasks, bridges, clients, savings, and diagnostics with cross-platform lifecycle management.
* **Canonical Implementation:** `packages/adapters/src/http/` (`src/web_server.ts` facade), `apps/web/`, `bin/lib/ui_commands.ts`.
* **Entry Points:**
  - CLI: `konoha ui [start|build]`, `konoha service [install|uninstall|start|stop|restart|status]`.
  - HTTP Server: `http://127.0.0.1:1404`.
* **Consumers:** Developers, administrators.
* **Storage:** Ephemeral session tokens and CSRF tokens. No PID file is written any more; `cmdUiStop` still reads a legacy port-scoped PID file (`~/.konoha/ui.pid`, `~/.konoha/ui-<port>.pid`) so an install upgraded from an older release can reap a detached daemon.
* **Configuration:** `src/web_server.ts` port 1404 (configurable via `--port`).
* **Cross-Platform Resilience:** Foreground-only execution with `windowsHide: true` on Windows, a pre-bind single-instance port probe on every platform, process tree cleanup via `taskkill /F /T /PID`, PowerShell `-Unique` ownership kill, `netstat -ano` fallback, and Windows `SIGBREAK` support.
* **Tests:** `tests/test_web_ui.ts`, `tests/test_ui_cross_platform_lifecycle.ts`, `tests/test_ui_manual_only.ts`.
* **Documentation:** `docs/SETUP-WEB-UI.md`, `docs/SETUP-CLI.md`.
* **Dependencies:** SvelteKit 3, Vite, Tailwind CSS v4, `@sveltejs/adapter-node`.
* **Known Legacy Paths:** None.
* **Known Duplication:** None.

---

### 2.13 Operational Database Maintenance (`konoha data`)

* **Purpose:** Atomic database snapshots, FTS5 search index optimization, historical tool audit log pruning, and schema foreign-key integrity enforcement.
* **Canonical Implementation:** `src/db.ts`, `bin/commands/data.ts`.
* **Entry Points:**
  - CLI: `konoha data {view|memory|add|search|delete|correct|withdraw|history|graph|maintain|revert|export|prune|vacuum|backup|rebuild-fts|check|restore}`.
* **Consumers:** Administrators, CI maintenance scripts, local workstation lifecycle.
* **Storage:** `~/.konoha/konoha.db` (SQLite WAL mode), native `VACUUM INTO` snapshots in `~/.konoha/backups/`.
* **Features:**
  - Atomic online backup using native SQLite `VACUUM INTO` without locking live readers.
  - Rebuilding `skills_fts` and `persona_memories_fts` index structures via `INSERT INTO ...('rebuild')`.
  - Retention-based pruning of historical `tool_calls` records with default 90-day window.
  - Foreign key cascade enforcement (`PRAGMA foreign_keys = ON;`) ensuring project memory cleanup on project deletion.
* **Tests:** `tests/test_db_backup_and_maintenance.ts`, `tests/test_db_foreign_keys_and_fts.ts`.
* **Documentation:** `docs/SETUP-CLI.md`, `README.md`.
* **Dependencies:** `node:sqlite`.
* **Known Legacy Paths:** Legacy `prune` subcommand removed from top-level CLI router.
* **Known Duplication:** None.

### 2.14 Native Document Engineering & Publication Deliverables (`document_engine`)

* **Purpose:** High-fidelity Production Office deliverable creation (DOCX, PDF, XLSX, PPTX, SVG) and high-performance Animated WebP diagram animation with pure Node.js structural bitstream verification and zero-AI quality gates.
* **Canonical Implementation:** `src/workflow/tokubetsu-scribe/document_engine.ts`.
* **Entry Points:**
  - MCP Tools: `document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `animation_export`.
  - Delegated Subagent: `tokubetsu_jonin` (Technical Writing & Scribe).
* **Consumers:** Tokubetsu-Jonin, technical documentation pipelines, production reporting, interactive architecture diagrams.
* **Storage:** Local target directory specified via `output_path` (defaults to `./sample.docx`, `./sample.xlsx`, `./sample.pptx`, `./diagram.svg`, `./animation.webp`).
* **Features:**
  - Discrete per-page Word sections with static `TextRun` page numbers, eliminating grey background shading in Word and LibreOffice.
  - Clear engineering prose passing the local Document Heuristic Scanner (`docs_ai_detector`) with `< 3.0` penalty and `< 3.0%` flagged paragraph ratio (heuristic check only, not proof of authorship).
  - Multi-tab XLSX spreadsheets with 10 random palette choices (`#3B82F6`, `#14B8A6`, `#8B5CF6`, `#F97316`, `#EAB308`, `#EC4899`, `#84CC16`, `#06B6D4`, `#6366F1`, `#F43F5E`), KPI summary cards, formula computation, and auto-fit columns.
  - 16:9 PPTX widescreen presentations with cover layouts, light title cards, and process flow slides.
  - Dual orientation SVG diagrams (horizontal `LR` and vertical `TB`) with 10 curated 4-color gradient themes.
  - Animated WebP canonical export via Playwright Chromium + FFmpeg `libwebp` (`-loop 0 -q:v 75`), with backward-compatible GIF support (`format: 'gif'`) and high-DPI static PNG fallback.
  - Pure Node.js binary WebP structural validation verifying RIFF, WEBP, VP8X animation flag, ANIM loop header, and ANMF frame chunks.
* **Tests:** `tests/test_document_animation_webp.ts`, `tests/test_native_ooxml_writers.ts`, `tests/e2e_document_suite.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `docs/architecture/CANONICAL-API.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md`, `README.md`.
* **Dependencies:** `docx`, `node:zlib` (native OOXML writers in `packages/domain/src/workflow/tokubetsu-scribe/ooxml_{zip,xlsx,pptx}.ts`), `playwright`, `ffmpeg` (system).
* **Known Legacy Paths:** GIF export supported via explicit `format: 'gif'`.
* **Known Duplication:** None.

---

### 2.15 Remote Automation & Telegram Gateway (`src/telegram/`)

* **Purpose:** Bi-directional Telegram remote control, zero-emoji structured task completion notifications, whitelisted command execution (`/run`, `/status`, `/savings`, `/kage`), and OMP session switching.
* **Canonical Implementation:** `src/telegram/poller.ts`, `src/telegram/notifier.ts`, `src/telegram/session_manager.ts`, `packages/kernel/src/webhook_manager.ts`.
* **Entry Points:**
  - CLI: `konoha telegram {status|setup|start|stop|test}`.
  - Background Daemon: Long poller loop with offset persistence in `~/.konoha/telegram_offset`.
* **Consumers:** Mobile operators, remote developers, webhook integrators.
* **Storage:** Configuration in `~/.konoha/telegram_config.json`, offset tracking in `~/.konoha/telegram_offset`.
* **Security & Guardrails:** Whitelisted chat ID gating, strict `isDangerousCommand` blacklist filter (`rm -rf`, `DROP`, secrets access), zero conversational emoji policy.
* **Tests:** `tests/test_telegram_integration.ts`, `tests/test_telegram_surface.ts`, `tests/test_telegram_session_manager.ts`.
* **Documentation:** `docs/TELEGRAM_INTEGRATION_GUIDE.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md`.
* **Dependencies:** Node.js native `https`.

---

### 2.16 Unified Prompt Queue & Autonomous Worker (`src/queue/`)

* **Purpose:** Atomic SQLite prompt inbox queue, background worker execution, session mirroring, and timing-safe Argon2id authentication.
* **Canonical Implementation:** `src/queue/inbox.ts`, `src/queue/worker.ts`, `packages/kernel/src/auth.ts`.
* **Entry Points:**
  - CLI: `konoha queue {status|list|run|clear}`.
  - Web UI: Remote Access tab (`apps/web/src/lib/features/remote/RemoteAccess.svelte`).
* **Consumers:** Web console, mobile browsers, automated queue dispatchers.
* **Storage:** SQLite `prompt_queue` table, atomic filesystem mirror `~/.konoha/inbox/<session>.json`.
* **Tests:** `tests/test_prompt_queue.ts`, `tests/test_auth.ts`, `tests/test_web_auth_token_isolation.ts`.
* **Documentation:** `docs/TELEGRAM_INTEGRATION_GUIDE.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md`.
* **Dependencies:** `@noble/hashes`, `node:sqlite`.

---

### 2.17 Akatsuki Dual-Mode Security & Container Sandbox Isolation (`src/workflow/akatsuki/workflows.ts`, `src/workflow/akatsuki/lab.ts`)

* **Purpose:** Blue-team defensive SAST, secrets auditing, and dependency CVE scans by default (`mode: blue`), paired with strictly isolated, unprivileged container penetration testing (`mode: red`) gated by written Rules of Engagement (RoE).
* **Canonical Implementation:** `src/workflow/akatsuki/config.ts`, `src/workflow/akatsuki/lab.ts`, `src/workflow/akatsuki/workflows.ts`, `bin/commands/akatsuki.ts`.
* **Entry Points:**
  - MCP Tool: `akatsuki`.
  - CLI: `konoha akatsuki {status|mode|env|init|tools|redteam|cyber-pack}`.
* **Consumers:** Security operators, red-team penetration testers, Kage pre-delivery security gate.
* **Storage:** `~/.konoha/akatsuki_config.json`, isolated lab database `~/.konoha/akatsuki-lab/lab.db` (`lab_runs`, `lab_tool_invocations`, `kali_tools`, `red_skill_audit`), test artifacts in `/tmp/akatsuki_*`.
* **Security Controls:**
  - Blue mode: Direct host SAST and secrets audit; immediately stops and removes any active `akatsuki-lab` containers (fail-closed safety invariant).
  - Red mode: Strict written RoE authorization check; automated provisioning of unprivileged Docker (`--cap-drop=ALL`, `internal=true` bridge, 0 host network, 0 host filesystem mounts) or unprivileged LXC container (`labbr0` bridge, `lab-egress` deny ACL).
  - Persona Firewall: Non-Akatsuki agents (`@genin`, `@anbu`, `@jonin`, `@chunin`, `@kage`) are fail-closed blocked if offensive cyber skills are requested.
* **Tests:** `tests/test_akatsuki_policy.ts`, `tests/test_akatsuki_lab_isolation.ts`, `tests/test_akatsuki_skill_authz_db_isolation.ts`.
* **Documentation:** `docs/ALL-WORKFLOW-DIAGRAMS.md`, `docs/SECURITY.md`, `src/templates/skills/akatsuki-skill/SKILL.md`.
* **Dependencies:** Docker or LXC (system), Node.js native `child_process`.

---

### 2.18 Supply-Chain Policy Governance & Socket Hardening (`socket.yml`, `patches/`)

* **Purpose:** Repository-wide supply-chain governance blocking malicious dependencies, unverified remote installers, anomalous synthetic artifacts, and unmaintained packages.
* **Canonical Implementation:** `socket.yml`, `patches/playwright-core@1.64.1.patch`, `patches/picomatch@4.0.7.patch`, `package.json` (exact pins, zero install scripts, zero `bundleDependencies`, Option A single `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` root override), `pnpm-workspace.yaml` (`overrides`, `patchedDependencies`, `allowBuilds`), `src/postinstall_sanitize.ts`.
* **Governance Invariants:**
  - Excision of Windows Edge reinstall PowerShell scripts (`bin/reinstall_msedge_*_win.ps1`).
  - Neutralization of the SheetJS `\u0001Sh33tJ5` synthetic seed artifact by removing `cfb` entirely in `v2.2.27` (`patches/cfb@1.2.2.patch` is deleted), plus runtime validation in `src/workflow/tokubetsu-scribe/doc_engine_spreadsheet.ts`.
  - **`lodash`, `pptxgenjs`, `xlsx-populate`, and `jszip` are eliminated.** Native OOXML writers (`ooxml_zip.ts`, `ooxml_xlsx.ts`, `ooxml_pptx.ts` using `node:zlib#deflateRawSync`) replaced `pptxgenjs` and `xlsx-populate` in `v2.2.27`, removing `lodash`, `jszip`, `image-size`, `string_decoder`, `readable-stream`, and `pako` (`tests/test_native_ooxml_writers.ts`).
  - `hash-wasm@4.13.0` (exact pin) and `node:crypto` provide hashing without unmaintained `hash.js`.
  - **No dynamic execution in the runtime or shipped tokenizer.** `src/`, `bin/`, and `scripts/` hold no `eval(`, `new Function(`, or `node:vm` code generation (`tests/test_no_dynamic_execution.ts`), generated guardrail hooks embed `buildGuardrailCheckerSource()` verbatim, and `js-tiktoken@1.0.21` (`MIT`, pure JS, zero sinks) replaces retired `gpt-tokenizer` (`tests/test_dependency_posture.ts`).
  - **Images reach the presentation writer as buffers.** `addInlineImage(slide, buffer)` checks PNG magic bytes and emits a base64 data URI, while `ooxml_pptx.ts` rejects non-PNG image payloads (`tests/test_document_engine_security.ts`, `tests/test_native_ooxml_writers.ts`).
  - **Releases are reproducible.** `.github/workflows/publish.yml` installs with `--frozen-lockfile` (`pnpm/action-setup@v6.1.1`) and `docx`, `js-tiktoken`, `playwright`, and `hash-wasm` use exact pins. `package.json` declares zero `bundleDependencies`, zero `preinstall`/`install`/`postinstall` scripts, and solely the Option A root override `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` (matching `pnpm-workspace.yaml`; downstream `npm`/`pnpm` consumers ignore published `overrides`); `js-tiktoken@1.0.21` replaces retired `gpt-tokenizer`, zero-network `src/postinstall_sanitize.ts` (`sanitizeInstalledDependencies()`) strips `playwright-core/bin/reinstall_msedge_*.ps1` via `scripts/install.{sh,ps1}` (printing post-install `Next:` steps), `src/deploy_installer.ts`, idempotent lazy `bin/cli.ts` startup, and `bin/commands/upgrade.ts` (unconditional `stderr` failure reporting in both), while `picomatch` stays dev-only in `apps/web`, enforced by `tests/test_dependency_posture.ts`, `tests/test_package_tarball_files.ts`, `tests/test_published_tarball_parity.ts`, and `tests/test_tarball_copyleft_scan.ts`.
  - Native install scripts stay denied (`allowBuilds: onnxruntime-node: false`, `protobufjs: false`) and install/upgrade/deploy paths enforce `ONNXRUNTIME_NODE_INSTALL=skip` so no unverified CUDA NuGet binaries download at install time; at runtime, `packages/kernel/src/vector_pipeline.ts` auto-selects existing ONNX Execution Providers with deterministic CPU fallback (#74).
  - Workspace AST source-boundary enforcement (`scripts/check_workspace_source_boundaries.ts`, `scripts/check_layers.ts`) covers both `.ts` and `.svelte` `<script>` blocks (`#72`), and `v2.2.45` (#75) enforces pre-Gate-1 progressive `PLAN.md` generation + post-Gate-2 artifact cleanup (`src/mcp/workflow_common.ts`, `src/mcp/langgraph/nodes/{classify,brief,plan,complete}.ts`).
  - Socket.dev policy configuration keeps `usesEval` unsuppressed and scans `pnpm-lock.yaml` and `patches/**`; the mandatory local gate is `pnpm audit` over the root and `apps/web` workspaces.
* **Tests:** `tests/test_document_tools.ts`, `tests/test_manifest_invariants.ts`, `tests/test_native_ooxml_writers.ts`, `tests/test_dependency_posture.ts`, `tests/test_no_dynamic_execution.ts`, `tests/test_document_engine_security.ts`, `tests/test_dependency_audit.ts`, `tests/test_package_tarball_files.ts`, `tests/test_tarball_copyleft_scan.ts`.
* **Documentation:** `docs/SECURITY.md`, `docs/SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md`, `CHANGELOG.md`.

---

### 2.19 LangGraph.js Workflow Orchestration Engine (v2.2.18 Production Architecture)

* **Purpose:** Production state-machine orchestrator mapping Konoha's canonical workflow into a LangGraph.js `StateGraph` model with two authoritative HITL gates, thread identity isolation, hard token budget governor, and circuit breaker loop cap.
* **Canonical Specification:** `docs/ARCHITECTURE.md` (Section: *LangGraph.js Workflow Orchestration Engine*).
* **Runtime Status:** **Active Production Orchestration Engine in v2.2.45** (`src/mcp/langgraph/`). Powered by `@langchain/langgraph@1.8.1`, `@langchain/core@1.5.6` (`RunnableSequence` + `PromptTemplate` specialist chains in `agent_chains.ts`), `@langchain/langgraph-checkpoint@1.2.3`, and `zod@4.6.7`, with custom `node:sqlite` checkpointer (`KonohaCheckpointSaver`) and backward-compatible facade preservation via `src/mcp/workflow.ts`.
* **Mapping Invariants:**
  - One-to-one node preservation for the 8 canonical phases (`route`, `explore`, `plan`, `research`, `execute`, `document`, `review`, `synthesize`) plus Gate 1 (`pending_plan_approval`) and Gate 2 (`pending_human_signoff`).
  - Thread identity and state channels partitioned per client, project hash, and session ID; zero cross-session or cross-client checkpoint leakage.
  - Verification gates: bit-for-bit behavioral parity, 0 regression in confidence or AI slop scores, fail-closed circuit breaker loop <= 7 cycles.
* **Documentation:** `docs/ARCHITECTURE.md`, `local://konoha-2-2-15-parallel-ninja-release-plan.md`.

---

### 2.20 Generative 3D & GPU Telemetry (`src/mcp/three_asset/`, `src/workflow/yamanaka/`) (*Planned Post-`2.2` / UI-Hidden in `2.2.*`*)

* **Purpose:** 2D & 3D generative art: pure-script `2d_image`, `2d_video`, `3d_image`, and `3d_video` synthesis across 7 cinematic art profiles (`src/workflow/yamanaka/creative_studio.ts`) plus headless Forma 3D (`forma-3d` / `forma-mcp`) watertight `.glb` generation and refinement with Three.js + Manifold-3D fallback (zero Blender dependency).
* **Release Status (`v2.2.45`):** Backend APIs, Pure-Script Creative Studio (`/api/v1/yamanaka/creative/*`), and Headless Forma 3D Graph modules ship in-tree and Web UI navigation exposes **Yamanaka Studio** (`/yamanaka` Pure-Script 2D/3D Studio + 2D Anime Studio, `/3d/maker` 3D Studio, `/3d/setup` Headless Forma 3D Setup).
* **Canonical Implementation:** `src/workflow/yamanaka/{graph,graph_nodes,state_annotation,workflows,creative_studio}.ts`, `src/mcp/three_asset/{forma_engine,asset_handoff,spec_schema,style_profile,compute_selector,exporter,geometry_quality,image_relief,scene_builder,scene_csg,storage_manager,svg_extruder,db_3d_schema,db_3d_promotion}.ts`, `apps/web/src/lib/features/yamanaka/{PureScriptStudioCard.svelte,YamanakaStudio.svelte,yamanakaClient.ts}`, `apps/web/src/lib/features/studio3d/{ThreeViewportScene.svelte,Tools3DSetup.svelte,animeStudioShaders.ts}`, `packages/adapters/src/http/web/controllers/{model_3d_controller,yamanaka_studio_controller,yamanaka_creative_routes}.ts`, `src/doctor_3d.ts`, `packages/kernel/src/gpu_telemetry.ts`.
* **Entry Points:**
  - MCP Tool: `yamanaka` (`output_type`: `2d_image|2d_video|3d_image|3d_video`, `art_style`, `source_mode`, `image_path`, `target_polycount`, `texture_resolution`, `compute`).
  - CLI: `konoha yamanaka "<prompt>" --output-type <2d_image|2d_video|3d_image|3d_video> --style <profile> --run`.
  - Web UI: `/yamanaka`, `/3d/maker` & `/3d/setup`.
  - HTTP: `GET /api/v1/yamanaka/creative/styles`, `POST /api/v1/yamanaka/creative/generate`, `GET /api/v1/yamanaka/creative/:jobId/:kind`, `POST /api/v1/3d/upload-image` (12 MB cap, magic-byte sniff), `POST /api/v1/3d/generate`, `GET /api/v1/3d/generate/:jobId/stream` (SSE), `GET /api/v1/3d/staging/:jobId/live.{glb,png}`, `GET /api/v1/3d/{jobs,jobs/:id,assets,telemetry}`, `GET /api/v1/3d/setup/{status,models}`, `POST /api/v1/3d/setup/install` (legacy `/api/v1/3d/setup/blender/{launch,close}` return HTTP `410 Gone`).
* **Consumers:** Web UI, CLI, Telegram `/yamanaka`, `yamanaka` MCP delegates across all 8 clients.
* **Storage:** `assets`, `asset_files`, `validation_results`, `generation_jobs`, `llm_requests_3d`, and `schema_migrations` tables; delivered glTF binaries land in `~/.konoha/3d-output/` and pure-script creative artifacts in `~/.konoha/yamanaka-creative/`.
* **Pipeline:** Pure-script 2D/3D creative engine (`@napi-rs/canvas`, SVG up to 256 KB, FFmpeg H.264, headless Forma 3D 360-degree orbital turntable) OR prompt/image intake → Stage-1 headless Forma 3D (`forma-3d` / `forma-mcp`) with Three.js + Manifold-3D fallback → Stage-2 `refine_forma` (zero Blender) → 11-row `scoreSpec` gate → GLB export + canonical `manifest.json` handoff (`asset_handoff.ts`).
* **GPU Telemetry:** `packages/kernel/src/gpu_telemetry.ts` samples the host GPU with a 10 s TTL and 2500 ms timeout, and is surfaced as `system.gpu` on `GET /api/v1/system`; a host without a readable GPU reports `available: false` rather than a placeholder value.
* **Diagnostics:** `src/doctor_3d.ts` probes `3D Headless Forma Engine`, `3D Output Directory`, and `3D GPU Acceleration` (zero Blender checks), rendered on `/doctor` and `konoha doctor`.
* **Tests:** `tests/test_three_asset_core.ts`, `tests/test_three_asset_parts.ts`, `tests/test_doctor_surface.ts`, `tests/test_yamanaka_forma_pipeline.ts`, `tests/test_yamanaka_web_api.ts`, `tests/test_yamanaka_langgraph_pipeline.ts`, `tests/test_yamanaka_anime_story.ts`.
* **Documentation:** `docs/YAMANAKA-2D-WORKFLOW.md`, `docs/YAMANAKA-3D-WORKFLOW.md`, `docs/SETUP-WEB-UI.md`, `docs/ARCHITECTURE.md`, `src/templates/skills/yamanaka-skill/SKILL.md`.
* **Dependencies:** Headless Forma 3D (`forma-3d` / `forma-mcp`), Three.js, Manifold-3D, `@napi-rs/canvas`, FFmpeg (zero Blender).

### 2.21 Cross-Platform Install & Upgrade Integrity (`bin/`, `package.json`)

* **Purpose:** Every fresh install and in-place upgrade works on Windows 10/11, Linux, and macOS, and every failure is reported instead of masked.
* **Canonical Implementation:** `bin/commands/doctor_runtime.ts` (`purgeInvalidRuntimeMirrors`), `bin/commands/init.ts` (unconditional `cleanStaleRuntimeFiles()` and `installFileTools(true)`, forced full replacement with no legacy `HOME/.agents/skills` template fallback), `bin/commands/upgrade.ts` (`--force` global package flags, `readInstalledVersion`, upgrade-pending marker, `runForcedRuntimeSync()`), `bin/lib/upgrade_verify.ts` (`assertPathVersionMatches`, `runForcedRuntimeSync`), `bin/lib/runtime_boot_probe.ts` (`probeRuntimeMcpBoot` stdio boot gate), `bin/lib/mirror_prune.ts` (`pruneRemovedMirrorFiles`, `pruneStaleDistArtifacts`), `bin/lib/runtime_install.ts` (`resolveWebBuildSource`, `readBuildVersion`), `bin/cli.ts` (Node 24 guard, interrupted-upgrade warning, uninitialized-runtime message), `src/deploy_utils.ts` (`mirrorReferenceEntrypoints`, `removeNestedSkillDir`), `src/file_tools_mcp.ts` (`parseToolArguments`), `src/mcp/skills_common.ts` (`validateSkillPath`, `resolveSkillPathWithinRoot`). Guarded by `tests/test_forced_no_legacy_upgrade.ts`.
* **Package contract:** `engines.node >= 24.0.0` is required (`node:sqlite`); `packageManager` pinned to `pnpm@12.16.1`; `files` exclusions are extension-scoped so `src/mcp/langgraph/nodes/plan.ts` ships (an unscoped `!**/PLAN*` glob dropped it on case-insensitive filesystems); `package.json` declares zero install lifecycle scripts (`preinstall`/`install`/`postinstall`), zero `bundleDependencies`, and solely the Option A root override `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` (downstream `npm`/`pnpm` consumers ignore published `overrides`); Konoha's zero-network `dist/src/postinstall_sanitize.js` (`playwright-core/bin/reinstall_msedge_*.ps1` cleanup) runs via `scripts/install.{sh,ps1}` (printing post-install `Next:` steps), `src/deploy_installer.ts`, idempotent lazy `bin/cli.ts` startup, and `bin/commands/upgrade.ts` (unconditional `stderr` failure reporting in both), while runtime setup stays explicit (`konoha init --yes`); `js-tiktoken@1.0.21` replaces retired `gpt-tokenizer` as an unbundled `MIT` runtime dependency, and the tarball is produced with `pnpm pack`. ONNX Execution Provider diagnostics track `embed` and `rerank` pipelines independently in `packages/kernel/src/vector_pipeline.ts` and `bin/commands/doctor_runtime.ts` (#82).
* **Failure transparency:** an upgrade whose package install fails exits 1 before the post-upgrade lifecycle; version verification never substitutes the requested version for the installed one; a missing Playwright reports `{ error: 'qa_blocked' }` from `qa_codify`.
* **Tests:** `tests/test_install_layout.ts`, `tests/test_install_migrate.ts`, `tests/test_fixed_operation_timeouts.ts`, `tests/test_migrate_db_recovery.ts`, `tests/test_mcp_argument_parsing.ts`, `tests/test_skill_retrieval.ts`, `tests/test_pnpm_config_migration.ts`, `tests/test_upgrade_failure_reporting.ts`.

| Platform | Verified | Evidence |
|---|---|---|
| Linux x64 | **yes** (2026-11-08) | Fresh tarball (`pnpm pack`, 2.2.19) installed into an isolated `--prefix`/`HOME`: `npm install -g` exit 0, `konoha --version` → 2.2.19, `konoha init --yes` exit 0 provisioning `~/.konoha`, `src/mcp/langgraph/nodes/plan.ts` ships and installs, and the deployed runtime loads `./mcp/runtime_state`, `./workflow/qa-automation/qa_tools`, and `src/mcp/langgraph/index.ts`; reinstall over the same prefix exits 0 with the version unchanged. The targeted suites pass (install layout, MCP args, skill URI, pnpm config, upgrade failure, no-filesystem-mirrors, skill tree parity, skill resolution, 8-client sync, client skill loading, argument aliases, QA, pagination, doctor coverage, 3D isolation, upgrade budgets, install lifecycle, clean reinstall). The full `pnpm test` runner has since completed end to end in the container sandbox (`pnpm test:sandbox`): 284 suites, 0 failed, on 2026-11-11. |
| Windows 11 x64 | **yes** (2026-11-12) | `docker/windows-vm/` (dockur/QEMU guest, native NTFS checkout at `C:\konoha`) runs `scripts/windows-ci.ps1`, which mirrors the `windows-latest` job step for step: install, Playwright browsers, web build, ffmpeg `libwebp_anim` assert, lint, full suite, fresh-install smoke (`init --yes --no-project`, `migrate --skip-embeddings`, `version`). The `windows-latest` leg runs the same steps in `.github/workflows/cross-platform.yml`. The upgrade-pending marker is covered by `tests/test_upgrade_failure_reporting.ts`, which runs on both; a real locked-file `EBUSY` was not reproduced. |
| macOS arm64 | **yes** (2026-11-18) | `macos-latest checks`, all five `macos-latest shard` jobs, and `Build golden seed (macos-latest)` all succeeded in runs `44224126588` at `7f312c1f` and `44059199230` at `6a5a4e1f` (`.github/workflows/cross-platform.yml` runs 5 macOS shards sequenced behind `checks`). Worst observed shard 741 s. The `/var` → `/private/var` allowlist canonicalization and APFS case-insensitivity fixes are therefore covered by real runs, not only by the symlinked-`HOME` proxy. |

`bin/cli.ts#isUninitializedRuntimeError` is defence in depth: unit-tested against runtime-root, forward-slash, third-party and relative module errors, but no shipped command was observed to reach it, because commands run against an empty `~/.konoha` already exit cleanly without leaking a stack. Keep the classifier; do not treat it as a user-visible guarantee.

Do not mark a platform verified from static tests; update this table only after a real run on that OS.

**Formerly-listed failures, now closed:** an earlier revision of this page listed three suites as pre-existing failures. All three pass in the current tree: `tests/test_canonical_skills_and_embedded_refs.ts` (asserts the 17 names in `packages/domain/src/canonical_skills.ts`), `tests/test_fresh_install_cross_platform_sync.ts` (resolves `.agents/skills` after `HOME` is cleared), and `tests/test_runtime_mirror_parity.ts` (skips under an isolated `HOME` and re-converges after `konoha doctor`/`init`). The sandbox suite run records all three as PASS.

---

### 2.22 Native Code Intelligence Engine (`packages/domain/src/code_intel/`)

* **Purpose:** Replace external `semble` indexing with an in-process AST + FTS5 + Granite/MiniLM code intelligence engine inside `~/.konoha/konoha.db` (`code_*` tables) supporting 16 programming languages (Java, C#, and Lua excluded) plus optional stdio JSON-RPC LSP enrichment on queries, with strict per-repository isolation (`root` / `root_hash` identity on every result, cross-root `ambiguous` detection, `root_hash`-scoped BFS in `impact.ts`, and `_resolveAnchoredRootPath` async LSP anchoring).
* **Canonical Implementation:** `packages/domain/src/code_intel/{indexer,parser,parser_wasm,chunker,query,impact,related,provenance,graph_resolver,vector_cache,lsp_client,lsp_manager,capabilities,ddl,store,tools}.ts` (with compatibility shims under `src/code_intel/`).
* **Entry Points:**
  - MCP Tools: `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, `code_remove`.
  - Web API: `GET /api/v1/code/status`, `POST /api/v1/code/search`.
* **Storage:** `code_index_roots`, `code_files`, `code_symbols`, `code_refs`, `code_edges`, `code_chunks`, `code_chunks_fts`.
* **Tests:** `tests/test_code_intel_indexing.ts`, `tests/test_code_intel_search.ts`, `tests/test_code_intel_graph.ts`, `tests/test_code_intel_hardening.ts`, `tests/test_code_intel_async_ui.ts`, `tests/test_code_intel_isolation.ts`, `tests/test_code_intel_lsp.ts`, `tests/test_code_intel_migration.ts`, `tests/test_code_intel_tools.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `docs/architecture/CANONICAL-API.md`, `docs/BENCHMARK.md`, `docs/DATABASE-ERD.md`.

---

### 2.23 Headed Browser QA (`src/workflow/qa-automation/`)

* **Purpose:** Run the target project's own Playwright and Chromium on the host, headless by default and with a visible window on `headed: true`. There is no container: `CI=1` drops the headed flag, and Jonin's preview opens the page in the system browser rather than starting a second one.
* **Canonical Implementation:** `src/workflow/qa-automation/{qa_tools,qa_runner,qa_codify,qa_retention}.ts`, `src/workflow/jonin-builder/live_browser_monitor.ts`.
* **Entry Points:**
  - MCP Tools: `qa_codify`, `qa_e2e_run` (`headed`, `grep`, `last_failed`, `max_failures`, `timeout_ms`).
  - Web API: `GET /api/v1/activity/live` keeps its graph payload (`zero new REST endpoints`).
* **Tests:** `tests/test_qa_local_browser.ts`, `tests/test_qa_codify.ts`, `tests/test_qa_surface.ts`, `tests/test_jonin_dynamic_design_and_watermark.ts`.
* **Documentation:** `docs/QA-AUTOMATION.md`, `docs/QA-TEST-CHECKLIST.md`, `src/templates/skills/anbu-skill/references/qa-automation.md`.

---

### 2.24 Shared Context Layer & Structured Judgment (`src/mcp/shared_context.ts`, `src/mcp/structured_judgment.ts`)

* **Purpose:** Let a specialist dispatched later in a task start from a sibling's verified finding instead of re-deriving it, and let the host's own model break ties the keyword router cannot.
* **Canonical Implementation:** `src/mcp/shared_context.ts` (producer/consumer over `persona_memories`), `src/mcp/structured_judgment.ts` (route + drift verdicts via `model_router.resolveChatTargets()` → `sendChatMessage()`).
* **Entry Points:** No new MCP tools. Producer runs inside `report_from_agent`; consumer inside `runMcpAgent`/`runMcpAgentAsync` prompt assembly. Judgment is reached only through the async `sannin` path (`executeTool` → `_dispatchWorkflowGraphAsync` → `runSanninAsync` → `prepareAsync`).
* **Storage:** Reuses `persona_memories` with `domain='shared_task'`, `memory_type='finding'`, task identity in `source_ref`. No new table.
* **Configuration:** `SC_MAX_ITEMS` (5), `SC_SNIPPET_CHARS` (320), `SC_MAX_BYTES` (700), `SJ_AMBIGUITY_MARGIN` (0.15), `SJ_MODEL_TIMEOUT_MS` (8000, sized to the host model's measured 3-5 s latency), `SJ_FALLBACK_TTL_MS` (60000), `ADVISOR_STEER_COOLDOWN_MS` (90000).
* **Guarantees:** Deterministic-first: a verdict is requested only when the keyword heuristic is provably ambiguous, and every failure path degrades to the heuristic result, which is cached for 60 s so a retried dispatch is free without pinning a recovered provider to its first failure. The shared block is rendered before the prompt tail and its bytes reserved from the ceiling, so a near-ceiling prompt evicts background recall instead of dropping the findings, and it can never truncate a system prompt.
* **Tests:** `tests/test_shared_context_layer.ts`, `tests/test_structured_judgment.ts`, `tests/test_sannin_judgment_integration.ts`, `tests/test_advisor_steer_dedupe.ts`, `tests/test_token_budget_gate.ts`.
* **Documentation:** `docs/ARCHITECTURE.md`, `docs/architecture/TOKEN-BASELINE.md`.
* **Dependencies:** `node:sqlite`, existing bridge (`src/bridge/*`). No new provider, API, or SDK.

---

### 2.25 Runtime Generative UI Streaming (`kui-1`, `src/mcp/generative_ui/`)

* **Purpose:** Opt-in runtime NDJSON streaming UI DSL (`kui-1`) for Jonin, operating beside untouched build-time `build_from_text` and `build_from_source`.
* **Canonical Implementation:** `src/mcp/generative_ui/{index,dsl,schema,tokens,renderer,renderer_html,router_stream}.ts` (`dsl.ts` 114, `index.ts` 59, `renderer.ts` 418, `renderer_html.ts` 175, `router_stream.ts` 335, `schema.ts` 479, `tokens.ts` 222 lines).
* **Security & Target Parity:** Strict Zod schema checks per chunk (`MALFORMED_CHUNK`, `UNKNOWN_COMPONENT`, `MALFORMED_PROPS`), XSS and safe URL scheme filtering (`XSS_PAYLOAD`, `DISALLOWED_URL`), progressive `onProgress.contentDelta` chunk streaming through Konoha's model router (`resolveChatTargets` + `sendChatMessage`, zero OpenUI or Thesys gateways), and 4-framework parity via `GENERATIVE_UI_TARGETS` (`nextjs`, `sveltekit`, `nuxt`, `angular`) with `@phosphor-icons/{react,svelte,vue,web}`, glassmorphic design tokens, root/child `list`/`table`/`button[action]` rendering, and `resolveSafeComponentName` fallback to `KonohaGenerativeView` on reserved or invalid identifiers.
* **Tests & Docs:** `tests/test_generative_ui_stream.ts` (400 lines), `docs/architecture/GENERATIVE-UI-DSL.md` (51 lines).

---

### 2.26 External Skill Import & Guardian Staging (`src/workflow/skill_import_installer.ts`)

* **Purpose:** Import skills from external GitHub repositories, Claude skill trees, Hermes trees (`~/.hermes/skills/<name>`), or single-skill folders with normalization and security scanning before activation.
* **Canonical Implementation:** `src/workflow/skill_import_installer.ts` (`importExternalSkill`), `src/workflow/skill_import_layouts.ts` (`repo-skills`, `claude-skills`, `hermes-skills`, `single-skill`), `bin/commands/skill.ts` (`konoha skill import <path|url> [skill-name]`).
* **Guarantees & Tests:** Copies allowlisted text files into staging under byte/file-count and symlink bounds, runs `skill_guardian.scanSkillDirectory()` before touching the active skill root (`GUARDIAN_BLOCKED` on unsafe skills), and is verified by `tests/test_external_skill_install.ts`.

---

### 2.27 Gap-Driven Chunin Deep Research & Report Synthesis (`src/mcp/chunin_research_loop.ts`)

* **Purpose:** Steer multi-round research from remaining evidence gaps and synthesize citation-backed Markdown reports (Issue #40 item 3).
* **Canonical Implementation:** `src/mcp/chunin_research_loop.ts` (`runDeepResearchLoop`: `breadth` `1..5`, `depth` `1..3`, `nextBreadth = ceil(breadth / 2)`, `includeReport`, `maxClaims`, non-swallowed `errors`), `src/mcp/chunin_research_gaps.ts` (`identifyGaps`, `buildGapQuery`, `buildGapQueries`, `contentWords`, `>= 60%` coverage filter), `src/mcp/chunin_research_report.ts` (`renderResearchReport`, `citedIndices`).
* **Verified Caller Gap & Tests:** Covered by `tests/test_chunin_deep_research_report.ts` (9 checks). `src/mcp/chunin_knowledge.ts` currently only re-exports `runDeepResearchLoop`, while the live MCP `chunin` tool still routes through `runNodeSkillTool` in `src/file_tools_router.ts`, so `includeReport` has no MCP caller yet.

---

### 2.28 Zero-Leakage Credential Vault (`packages/domain/src/vault/`, `src/mcp/vault_tools.ts`)

* **Purpose:** Encrypt credentials at rest with AES-256-GCM AAD (`enc:v3`) and run brokered external CLIs/HTTP calls without exposing plaintext secrets in agent context, argv, or child env.
* **Canonical Implementation:** `packages/kernel/src/{crypto_vault,crypto_vault_v3,vault_key_provider,vault_schema_ddl,vault_store}.ts`, `packages/domain/src/vault/{broker,policy,policy_curl,policy_tools,injectors,injectors_ssh,http_injector,env,ssrf}.ts`, `src/mcp/vault_tools.ts`, `bin/commands/{vault,vault_run,vault_tui}.ts`, `packages/adapters/src/http/web/controllers/{vault_controller,vault_hitl_queue}.ts`.
* **Entry Points:** MCP `vault_list` & `vault_run`; CLI `konoha vault {list|run|add|view|delete|import|rotate|rekey|unlock|lock|policy|audit|doctor}` + TUI; Web UI `/vault` + live-session-strict `/api/v1/vault/*`.
* **Storage & Guards:** SQLite `vault_credentials`, `vault_policies`, `vault_audit` (`CURRENT_SCHEMA_VERSION = 13`, introduced in `v12`); 7-gate `--reveal` lock; 8-client Tier A secret perimeter.
* **Tests & Docs:** `tests/test_vault_{perimeter_phase1,kernel_phase2,broker_phase3,phase4_mcp_cli_api}.ts`, `tests/e2e/vault.spec.ts`, `docs/VAULT-GUIDE.md`.

---

### 2.29 Fail-Closed Cross-Client Credential Redaction & Session Quarantine (`packages/primitives/src/result_sanitizer*.ts`, `packages/kernel/src/leak_latch.ts`)

* **Purpose:** Redact leaked credentials fail-closed across Konoha-owned MCP boundaries, subagent output, disk persistence, and supported client PostToolUse / `tool_result` hooks, while quarantining leaked sessions and exposing local leak scanning.
* **Canonical Implementation:** `packages/primitives/src/result_sanitizer*.ts`, `packages/kernel/src/{leak_latch,leak_scanner,client_redaction_capabilities}.ts`, `bin/commands/leak_check.ts`, `src/mcp/{protocol,subagent_spawner,subagent_output,workflow_common,skills_common}.ts`.
* **Entry Points:** CLI `konoha leak-check [path] [--json]`; automatic boundary sanitization on all 61 MCP tools; 8-harness hooks (`antigravity`, `claude`, `cursor`, `commandcode`, `opencode`, `pi`, `omp`, `codex`) with explicit capability warnings for Cursor native shell and Command Code advisory-only paths.
* **Tests & Docs:** `tests/test_issue_105_redaction_core.ts`, `tests/test_issue_105_cross_client_hooks.ts`, `docs/SECURITY.md` Section 20, `docs/VAULT-GUIDE.md` Section 6.

---

### 2.30 Native Local CVE Intelligence (`packages/kernel/src/cve_schema_ddl.ts`, `packages/domain/src/cve/`, `src/mcp/cve_tools.ts`)

* **Purpose:** Provide local-first, isolated vulnerability intelligence from 5 authoritative sources (`cve_v5`, `nvd`, `cisa_kev`, `first_epss`, `osv`) with hybrid FTS5/vector search, CPU fallback, Akatsuki Blue-Team MCP triage, CLI commands, and Web UI browsing.
* **Canonical Implementation:** `packages/kernel/src/cve_schema_ddl.ts`, `packages/domain/src/cve/*`, `bin/commands/cve.ts`, `src/mcp/cve_tools.ts`, `packages/adapters/src/http/web/controllers/cve_controller.ts`, `apps/web/src/routes/cve/+page.svelte`.
* **Entry Points:** MCP `cve_lookup` (61st canonical tool); CLI `konoha cve {lists|get|search|status|indexer}`; Web UI `/cve` + Dashboard card + authenticated `/api/v1/cve/*`.
* **Storage:** Additive SQLite schema `v13` (`71` base / `50` declared tables including 10 isolated `cve_*` tables).
* **Tests & Docs:** `tests/test_issue_102_cve_core.ts`, `tests/test_issue_102_cve_surfaces.ts`, `docs/SECURITY.md` Section 21, `docs/SETUP-WEB-UI.md` Section 15, `docs/DATABASE-ERD.md`.
