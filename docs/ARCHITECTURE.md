# ⚙️ How It Works: System Architecture & Multi-Archetype Engine

## Architecture Overview (Plain Language)

New to Konoha or looking for a quick mental model before the engineering deep dive? Follow how one task moves through the system:

1. **You ask your AI coding tool to do work**: You type a request inside Antigravity, Cursor, Claude Code, Codex, OpenCode, Command Code, Pi, or OMP.
2. **Konoha's local server handles the lookup**: The local stdio MCP server runs on your machine with no open network port. It searches `~/.konoha/konoha.db` and loads only the exact skills and code symbols needed for your request.
3. **Read-only search and specialist workflows run**: The router (`sannin`) dispatches focused roles as needed: `genin` for read-only codebase exploration, `chunin` for research, `kage` for planning and review, `jonin`/`anbu`/`yamanaka` for implementation and media, `tokubetsu-jonin` for documentation, and `akatsuki` for security audits.
4. **Human approval gates hold every major step**: Multi-step tasks pause at Gate 1 (`pending_plan_approval`) so you approve the plan before code edits start, and pause at Gate 2 (`pending_human_signoff`) after security and quality checks pass. Security remediation (`Heal`) stays strictly manual for a human operator.

For a non-engineering overview, read [README.md](../README.md) first, open [MANUAL.md](MANUAL.md) for step-by-step setup and daily commands, or check [SECURITY.md](SECURITY.md) for trust boundaries and approval rules.

The sections below provide the full engineering architecture, tool matrix, database internals, and LangGraph state machine.

## Architecture

> **Canonical editable diagram:** [01 System Architecture](diagrams/konoha-architecture.drawio) · [Full Infrastructure View](diagrams/konoha-infrastructure-architecture.drawio) · [Complete Workflow Architecture](ALL-WORKFLOW-DIAGRAMS.md) · [Diagram manifest](diagrams/README.md).

```mermaid
---
title: Konoha System Architecture & Multi-Client Flow
config:
  theme: base
  themeVariables:
    darkMode: false
    background: '#ffffff'
    mainBkg: '#eff6ff'
    primaryColor: '#eff6ff'
    primaryTextColor: '#334155'
    primaryBorderColor: '#3b82f6'
    lineColor: '#334155'
    arrowheadColor: '#334155'
    secondaryColor: '#f8fafc'
    tertiaryColor: '#f0fdf4'
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif'
    fontSize: '13px'
  flowchart:
    nodeSpacing: 45
    rankSpacing: 55
    padding: 24
    wrappingWidth: 380
---
flowchart TB
    User["End User Prompt"] --> Clients["8 Supported AI Coding Clients<br/>Antigravity CLI/IDE · Cursor<br/>Claude Code · OpenCode · Command Code · Codex · Pi (pi.dev) · OMP"]
    Clients --> Orchestrator["Main Orchestrator Agent<br/>(LangGraph.js Production StateGraph · Sannin Router)"]

    subgraph CoreMCP ["Konoha MCP, Search & Quality Engines"]
        KonohaMCP["Konoha MCP Server<br/>(build_from_text · build_from_source<br/>find_skill · list_skills · get_skill · optimize_report · web_search<br/>website_ai_detector · docs_ai_detector)"]
        CodeIntel["Native Code Intelligence Engine<br/>(code_index · code_search · code_symbol · code_context · code_impact · code_related · code_status · code_remove)<br/>Tree-sitter WASM AST + SQLite FTS5 + Granite/MiniLM"]
        AislopMCP["aislop MCP Server<br/>(Zero-AI-Slop Code Hygiene, Scan & Auto-Fix)"]
        
        subgraph PersistenceLayer ["Consolidated Single-DB Access Layer (src/db.ts)"]
            SQLiteDB[("Unified SQLite Skills & Vector DB<br/>~/.konoha/konoha.db<br/>(PRAGMA WAL · busy_timeout=5000 · foreign_keys=ON)")]
            VectorEngine["Hybrid Semantic Vector Engine (packages/kernel/src/vector_search.ts)<br/>• Pure Node.js / @huggingface/transformers<br/>• IBM Granite 97M Multilingual Embedder<br/>• MS MARCO MiniLM Neural Cross-Encoder Reranker<br/>• Reciprocal Rank Fusion (RRF, k=60)"]
        end
        
        KonohaMCP <--> PersistenceLayer
        CodeIntel <--> PersistenceLayer
    end

    subgraph Specialists ["Specialized Subagents (Sannin Router)"]
        Sannin["✧ sannin (Router)"]
        Jonin["♦ jonin (Elite Frontend Builder · aislop_fix)"]
        Anbu["♠ anbu (Backend, DevOps, Bug Fixing & QA · aislop_fix)"]
        Kage["◎ kage (Security, Architecture & Zero-AI-Slop Gate)"]
        Genin["⚑ genin (genin-skill Code Explorer · Baseline Scan)"]
        Chunin["▫ chunin (Research & Web Intel)"]
        Tokubetsu["⬡ tokubetsu-jonin / tokubetsu_jonin (Technical Documentation)"]
        Akatsuki["🛡️ akatsuki (Red/Blue Security Specialist · Lab Isolation)"]
        Yamanaka["✎ yamanaka (2D/3D Art · Headless Forma 3D · Pure-Script Video)"]
    end

    subgraph UniversalInvariants ["Universal Website Archetypes & Layout Engine"]
        Archetypes["Archetypes Engine<br/>E-commerce · Admin Dashboard · Metric Infra<br/>Portfolio · SaaS / Landing · Company Profile · Docs"]
        Invariants["Layout Invariants<br/>• Far-Left Brand Logo (0 Mobile Header Toggle)<br/>• Floating Theme Picker FAB (bottom-right, 10 palettes × Light/Dark)<br/>• Archetype-Adaptive Fixed Bottom MobileDock<br/>• 4-Slide Hero Autoplay Carousel<br/>• Admin/Infra Fixed Left Sidebar (w-64)"]
        SSRSafety["SSR & Hydration Safety<br/>• Next.js: useMounted() Guard<br/>• Svelte 5: $effect / onMount<br/>• Nuxt 4: onMounted() / <ClientOnly><br/>• Angular: afterNextRender"]
    end

    Orchestrator --> KonohaMCP
    KonohaMCP --> Sannin
    Sannin --> Specialists
    Specialists --> UniversalInvariants

    linkStyle default stroke:#334155,stroke-width:2px;
    style CoreMCP fill:#f8fafc,stroke:#cbd5e1,stroke-width:1.5px,color:#334155;
    style PersistenceLayer fill:#ffffff,stroke:#e2e8f0,stroke-width:1.5px,color:#334155;
    style Specialists fill:#f8fafc,stroke:#cbd5e1,stroke-width:1.5px,color:#334155;
    style UniversalInvariants fill:#f8fafc,stroke:#cbd5e1,stroke-width:1.5px,color:#334155;

    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class User,Clients,Orchestrator blueShape;
    class Sannin,Jonin,Anbu,Genin,Chunin,Tokubetsu,Yamanaka,KonohaMCP orangeShape;
    class CodeIntel,SQLiteDB,VectorEngine,Archetypes,Invariants,SSRSafety greenShape;
    class AislopMCP,Kage,Akatsuki redShape;
```

---

## 🛠️ Canonical Konoha MCP Tools Matrix (61 Canonical Tools)

`TOOL_HANDLERS` in `src/file_tools_router.ts` and `src/mcp_tool_manifest.json` declare the exact **61** canonical tools advertised by `listToolSchemas()`.

| Tool Category | Registered Tools (61 Total) | Description |
| :--- | :--- | :--- |
| **Bounded File Operations (6)** | `read_file_head`, `read_file_range`, `file_info`, `token_efficient_grep`, `get_file_structure`, `find_files_clean` | Bounded token-safe file inspections preventing context window pollution. |
| **Skill Discovery & Loading (5)** | `find_skill`, `list_skills`, `get_skill`, `optimize_report`, `use_skills` | High-speed FTS5 SQLite skill querying, precise skill resolution via `use_skills`, and token-efficient snippet-first ingestion. |
| **Autonomous Website Builders (2)** | `build_from_source`, `build_from_text` | Side-effect-free structured specifications for multi-archetype website generation. |
| **Specialist Delegation & Security Sandbox (10)** | `sannin`, `kage`, `jonin`, `anbu`, `akatsuki`, `akatsuki_init`, `chunin`, `tokubetsu_jonin`, `genin`, `yamanaka` | In-line direct subagent delegation, lab container initialization, and specialist workflow execution. |
| **AI Fingerprint Detection (2)** | `website_ai_detector`, `docs_ai_detector` | Website (0-20 Human-Built target) and Document local structure/writing-pattern heuristic scanner (`.docx`, `.pdf`, `.pptx`, `.xlsx`, `.md`, `.txt`; not authorship or ZeroGPT proof). |
| **Project Context & Memory (4)** | `get_project_context`, `save_project_context`, `query_project_memory`, `report_from_agent` | Episodic architectural memory and context tracking across client workspaces. |
| **Persona Memory & Soul (5)** | `save_persona_memory`, `query_persona_memory`, `list_persona_memories`, `delete_persona_memory`, `get_soul` | Agent & user persona traits, patterns, architectural rules, and Ninja's Soul doctrine in SQLite and markdown. |
| **SDLC Governance & Quality Gates (4)** | `anti_slop`, `check_readiness`, `get_task_evidence`, `get_slop_findings` | Deterministic rule-based anti-slop verification pre-gate, DoR auditing, automated task evidence collection, and slop findings query. |
| **Intel & Web Search (2)** | `web_search`, `image_search` | Real-time web evidence gathering with Wikipedia fallback, plus image search through the independent DuckDuckGo Images tool. |
| **Skills Migration & Administration (2)** | `get_resolved_task_dir`, `migrate_skills` | Isolated session task directory resolution and cross-workspace skill synchronization. |
| **QA Automation (2)** | `qa_codify`, `qa_e2e_run` | Deterministic Playwright spec compilation from declarative flow JSON and bounded test execution (<2,000 chars output cap). |
| **Native Document Engineering (6)** | `document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `diagram_export`, `animation_export` | Office deliverable creation (DOCX, PDF, XLSX, PPTX, SVG) and diagram output in both Mermaid and Animated WebP, with pure Node.js structural bitstream verification and a loop-seam-aligned capture. |
| **Zero-Leakage Credential Vault (2)** | `vault_list`, `vault_run` | Agent-safe credential metadata listing (zero secrets) and brokered execution with pre-decryption policy, SSRF guard, ephemeral injection, and two-way exact secret scrubbing. |
| **Native CVE Intelligence (1)** | `cve_lookup` | Local sanitized CVE lookup and hybrid/FTS5 search against isolated SQLite schema `v13` (`cve_*`) tables for `@akatsuki` Blue-Team triage and operator audits. |
| **Code Intelligence (8)** | `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, `code_remove` | Native SQLite code index (`web-tree-sitter` WASM AST, FTS5, Granite 97M embeddings, MiniLM L-6 reranker, bounded LRU/keyset-paged vector cache in `packages/domain/src/code_intel/vector_cache.ts`): `code_index` walks a repository read-only (keeping roots `fresh` with `semantic_skipped` if ONNX weights are unavailable offline, and marking incomplete walks `stale` without deleting unvisited rows), `code_search` runs capability-gated hybrid BM25 + semantic + reranked retrieval (degrading cleanly to FTS5/lexical with `degraded: true`) and attaches `root` / `root_hash` to every hit, `code_symbol` resolves definitions with cross-root `ambiguous` detection (`file:${file_id}` / `${root_hash}:${rel_path}`) and `root` / `root_hash` fields, `code_context` returns indexed source (returning `out_of_range: true`, `text: ''` when lines miss), `code_impact` walks reverse dependencies strictly within each `root_hash` boundary, `code_related` finds structurally and semantically related files with `rootHash`/`rootPath` anchor metadata, `code_status` lists indexed roots and runtime status, `code_remove` drops one. Indexing and static parsing never write to or execute analyzed repository code; optional stdio LSP enrichment (`packages/domain/src/code_intel/lsp_client.ts`) runs only on query calls with `shell: false`, allowlisted binaries, and `_resolveAnchoredRootPath` root anchoring. |


### 🧭 Canonical Roster & Runtime Surfaces (v2.2.19)

Nine ninja agents ship as first-class MCP tools and as per-client agent definitions: `sannin` (router), `genin` (scout), `chunin` (research), `jonin` (frontend), `anbu` (backend/QA), `tokubetsu_jonin` (docs), `kage` (review/quality gate), `akatsuki` (security), and `yamanaka` (generative 3D). `packages/kernel/src/canonical_agents.ts` is the single roster source consumed by the tool manifest, contract generators, client bootstrappers, Telegram routing, and the Web UI, so a roster change cannot silently miss a surface.

Eight coding clients are provisioned from that roster: Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, and OMP (`src/agent_manager.ts`, `SUPPORTED_CLIENTS`).

Runtime surfaces added for this release:

- **Generative 3D**: `POST /api/v1/3d/upload-image` accepts a reference image (magic-byte sniff, 12 MB cap), `POST /api/v1/3d/generate` runs the Yamanaka graph (intake → manifold geometry → PBR shading → headless Forma 3D refinement → GLB export), and `GET /api/v1/3d/generate/:jobId/stream` relays progress over SSE. `POST /api/v1/3d/generate` accepts `quality_preset` from the four-level ladder (`low` / `normal` / `high` / `ultra`, legacy `draft` / `standard` / `medium` / `max` / `maximum` still resolve); the value is validated before the `202` and flattened into `target_polycount`, the single knob `scene_builder.resolveSegments` genuinely reads, so an unknown level is rejected with `400` and `allowed_quality_levels` instead of silently defaulting.
- **GPU telemetry**: `packages/kernel/src/gpu_telemetry.ts` probes the host GPU with a 10 s TTL and a 2.5 s timeout, exposing `system.gpu` on the status payload; the dashboard renders `no_data` rather than inferring a device.
- **Docs drift**: `GET /api/v1/docs/drift` compares each documentation file mtime against the `package.json` release cut and classifies it `current`, `review_pending`, `historical`, or `unknown`. `GET /api/v1/tools` serves the live tool catalog so the docs page never hardcodes a roster.
- **Savings accounting**: byte-weighted savings are computed from recorded call telemetry; projects without measurements report `no_data` and a null percentage instead of a floor value.

### 🗂️ Runtime Layout Rules (`~/.konoha/`)

The runtime root is `~/.konoha/` (`SKILLS_DB_DIR` in `bin/lib/paths.ts`). Active compiled code lives under `~/.konoha/dist/` (`~/.konoha/dist/src/` for MCP/server entrypoints and `~/.konoha/dist/bin/` for the CLI) alongside compiled workspace packages (`~/.konoha/packages/*` and `~/.konoha/apps/*`), `migrations/`, `patches/`, `assets/`, `backups/`, and `konoha.db`.

- **Legacy flat mirrors are pruned on upgrade/clean (`src/deploy_runtime_prune.ts`):** Once `~/.konoha/dist/src/` exists, `pruneStaleRuntimeMirrors()` removes root-level legacy `.js`/manifest shims (`file_tools_launcher.js`, `file_tools_launcher.sh`, `mcp_tool_manifest.json`, symlinks) and retires legacy top-level mirror directories listed in `LEGACY_FLAT_RUNTIME_DIRS` (`src`, `bin`, `bridge`, `code_intel`, `file_tools`, `mcp`, `mcp_clients`, `workflow`, `web`, `telegram`, `templates`, `prompts`, `document_engine`, `diagram_engine`, `animation_engine`).
- **Unexpected user files are quarantined, never deleted:** `src/` and `bin/` mirrors are always pruned, and pure legacy mirrors are deleted, while any legacy directory holding unexpected non-mirror files is moved intact into `~/.konoha/backups/legacy-runtime-<timestamp>/<dir>/`. Directories containing symlinks escaping `~/.konoha/` are skipped untouched, and `konoha doctor` also clears residual flattened `mcp/` or `workflow/` trees via `purgeInvalidRuntimeMirrors()` in `bin/commands/doctor_runtime.ts`.
- **Canonical MCP launcher path:** Client registrations invoke `~/.konoha/dist/src/file_tools_launcher.js`, not a root-level copy.
- **Case-exact module names:** `src/mcp/langgraph/index.ts` asserts at load time that every `require('./nodes/<name>')` has an exact-case `.js` on disk, so a case-insensitive filesystem (macOS, Windows) cannot hide a mismatch that Linux CI would reject.
- **Skills are installed once, resolved by several URI shapes:** `get_skill` resolves `<skill>/<file>`, `<skill>/<file>.md`, `<skill>/references/<file>`, and `<skill>/references/<file>.md` through `_findSubpathInMirror`, staying inside the skills root. No alias copies are written.
- **Every long-lived process exits itself (`packages/kernel/src/mcp_orphan_guard.ts`) and scopes MCP serialization (`src/mcp/request_scheduler.ts`):** `setupStdioMcpListener` in `src/file_tools_mcp.ts` serializes only `WORKFLOW_GRAPH_TOOLS` (`['sannin']`) so `tools/list`, `code_*`, and bounded file tools stay concurrent even during a long `code_index`. `startStdioOrphanGuard` polls `process.ppid === 1` every `mcp_orphan_parent_poll_ms` and exits when the spawning client is gone, with `mcp_stdio_idle_timeout_ms` as the Windows safety net because Windows does not reparent children; `noteActivity()` on each `readline` line feeds that budget. `startDaemonOrphanGuard` claims `bridge.pid` and exits when a newer live daemon takes it over (`mcp_daemon_superseded_poll_ms`), so detached gateway daemons do not accumulate one per `init`. Stdin EOF alone is not a usable signal; a launcher that exits closes the pipe it handed the child, which is exactly why the poll exists. Guard: `tests/test_mcp_orphan_guard.ts`, `tests/test_code_intel_hardening.ts`.
- **The UI reloads only when restarted:** `apps/web` is served through a SvelteKit handler cached in the server process, so a refreshed `~/.konoha/apps/web/build` is invisible until it restarts. Nothing restarts it for you:`init` and `upgrade` never touch it; Ctrl+C the terminal and run `konoha ui start` again. `tests/test_ui_manual_only.ts` guards that no autostart path returns and that a second `start` on a live port exits 1.
- **A query for a directory indexes it on first use, but only on the calling path:** `store.getRoot` alone made `root not indexed: <path>` the normal answer for any tree named for the first time, so `src/code_intel/auto_index.ts` stats the directory and runs a lexical-only pass (`embed: false`, `maxFiles: 5000`, `timeoutMs: 15000`) from `resolveRoot`; `code_index` still adds vectors later. The async handlers never take that blocking pass:`prepareSearchSetupAsync` and `_resolveAnchorAsync` await `indexRepositoryAsync` first, which is what keeps the concurrency promise above intact. `code_status` deliberately keeps `store.getRoot`: it reports what is indexed, and indexing there would resurrect a root `code_remove` just cleared.
- **A root row is only usable when a pass finished, and only a writer may create one:** `ensureRoot` inserts `stale` with `indexed_at NULL` *before* the walk, so a timed-out first-use pass leaves a row that would answer every later query from an empty index:`isUsableRoot` therefore requires `fresh`, or `stale` with a completion time, and retries anything else. `@genin` and `@advisor` are read-only by role, and `checkGeninToolAccess` guards `code_index` but not `code_search`, so the first-use pass is skipped for them; a read that would have indexed returns the actionable error instead. Concurrent first-use queries on one root share a single pass through a module-level in-flight map, and a `stale` root that a completed walk left partial is reported as `index_incomplete` rather than passing for a small repo. The retry is observable: after an aborted pass marks a root `failed`, the next `search()` re-indexes from the current tree, so a caller cannot use it to inspect what a rollback preserved; pin the row with `options.rootResolved` to read the tables as they stand.
- **A command spec is not whitespace-delimited (`src/code_intel/lsp_manager.ts#_parseCommandSpec`):** the override parser split on `/\s+/` and took element 0, which is correct for `/usr/bin/node /tmp/mock.js` and wrong for the Windows default `C:\Program Files\nodejs\node.exe`: it resolved `C:\Program`, so every LSP enrichment leg reported `server binary missing` on Windows while passing on Linux and macOS. It now takes an array as the unambiguous form (element 0 verbatim), honours `"…"`/`'…'` quoting in the string form, and reports an unquoted spaced path as a missing binary rather than resolving a prefix; a wrong-but-plausible command is worse than a refusal. `packages/kernel/src/platform_utils.ts#normalizeCommand` already had this shape; copy it instead of writing another splitter.

- **Pure TypeScript + Svelte 5 pnpm monorepo and enforced layer boundaries (`packages/`, `apps/`, `src/`, `bin/`):** Authored source and test suites under `src/`, `bin/`, `scripts/`, `tests/`, `packages/`, and `apps/` use TypeScript and Svelte with `0` tracked `.js`/`.cjs`/`.mjs` source files (live per-tree file and suite counts are maintained in [SCOPE.md](architecture/SCOPE.md) and derived via `git ls-files <dir> | grep -c '\.ts$'`); generated runtime JavaScript is emitted under `dist/`. Node.js 24+ runs TypeScript scripts and tests with native type stripping. Code packages under `packages/` are `adapters`, `contracts`, `domain`, `kernel`, `motion`, and `primitives` (plus `skills`), and app packages under `apps/` are `cli`, `mcp-server`, and `web`. `pnpm check:layers` (`scripts/check_layers.ts --enforce`) checks `9` workspace packages (`19` workspace edges, `28` cross-domain edges), with `0` violations. `pnpm typecheck`, `pnpm build:ts`, `pnpm --dir apps/web run check`, and `pnpm check:layers` gate the tree. Active HTTP, SSE, and HITL implementation lives in `packages/adapters/src/http/`; `src/web_server.ts` is the entry/facade.
### 🖥️ Cross-Platform Install Verification Status

| Platform | Status |
|---|---|
| Linux x64 | **VERIFIED** on this host (install, `init`, runtime module load, upgrade failure paths) and in the container sandbox (`pnpm test:sandbox`, every discovered suite, 0 failed, 2026-11-12) |
| Windows 11 x64 | **VERIFIED** in the local dockur VM (`docker/windows-vm/`, `scripts/windows-ci.ps1` mirrors the `windows-latest` job step for step) and on GitHub Actions `windows-latest` |
| macOS arm64 | **PARTIAL**: GitHub Actions `macos-latest` runs the full job; the platform-specific defects it exposed (path canonicalization under `/var` → `/private/var`, case-insensitive APFS, and the historical `.dmg` Blender installer defect before Blender was retired in `v2.2.31`) are fixed and covered by a symlinked-`HOME` local proxy. `docs/CI.md` now spells out the native replay of that leg and the `container`-engine sandbox that runs the clean room on the same machine without Docker Desktop, but no local macOS host has run either, so a regression there is confirmed only by a GitHub run. |

QA automation resolves Playwright from the target project (`pnpm exec playwright`). When no Playwright project resolves, `qa_codify` reports `qa_blocked` with `reason: 'playwright-not-installed'` and the exact fix command instead of emitting a spec it cannot run. Do not describe QA as functional without that resolution.

---


### 🧠 Cross-Agent Output Skill (`i-have-adhd`)

Agent-to-skill mapping is declared in `src/templates/agents.yaml` and surfaced through the `AGENTS.md` / `GEMINI.md` routing tables. The `i-have-adhd` skill (from [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd), MIT) is embedded into exactly six agents (**genin, chunin, jonin, anbu, tokubetsu-jonin, akatsuki**) and shapes their final responses (action first, numbered steps, one concrete next action, no preamble/closers). **Sannin (router), Kage (reviewer), and Yamanaka (3D) deliberately do not load it**; their output formats are governed by the routing SOP, the delivery-gate contract, and graph progress reporting. Independently of that per-agent list, every dispatched subagent prompt also carries the inline anti-slop + ADHD discipline contract assembled by `src/mcp/discipline_contract.ts`. Parity and scoping are enforced by `tests/test_i_have_adhd_skill.ts`.

---

## Output Boundary: CLI Reports vs MCP Protocol

Six library modules still print directly, and each one is a CLI entry point reached only through `bin/`:
`packages/kernel/src/db_agents.ts`, `db_bridges.ts`, `db_stats.ts`, `db_savings.ts`,
`packages/domain/src/agent_stats.ts`, and `packages/domain/src/migrate.ts`. Their `console.log` calls sit inside
`require.main === module` blocks or a CLI progress helper, and the two runtime importers of those modules
(`packages/adapters/src/bridge/manager.ts`, `skills_controller.ts`) call only the non-printing functions
(`listBridges`, `_migrateDocumentation`). MCP stdout stays reserved for JSON-RPC framing (`src/mcp/protocol.ts`
writes `writeLine` there); diagnostics inside the MCP process go to stderr.

## Consolidated Single-Database Access Layer (`packages/kernel/src/db.ts`)

Database access is implemented in `packages/kernel/src/db.ts`; `src/db.ts` is a compatibility re-export. This keeps connection setup and schema access behind the kernel package boundary:

1. **Canonical Path Ownership**: `packages/kernel/src/db.ts` resolves `KONOHA_DB_PATH` when set, otherwise defaults to `~/.konoha/konoha.db` (with automatic one-time legacy migration from `skills.db`).
2. **Unified Pragmas**: Every connection opened via `db.getConnection()` automatically configures:
   - Built-in `node:sqlite` driver (zero native C++ build addons)
   - `PRAGMA journal_mode=WAL;` (Write-Ahead Logging for high-concurrency read/write)
   - `PRAGMA foreign_keys=ON;`
   - `PRAGMA busy_timeout=5000;` (5-second retry timeout to eliminate database locks)
   - `PRAGMA synchronous=NORMAL;`
3. **Unified Schema DDL (`setupSchema`) & Linear Migration Engine**: Linear migration runner tracking SQLite `PRAGMA user_version = 12` (`56` raw / `40` declared tables) (version 2.2.45), ensuring atomic transactions, composite indices (`idx_sdlc_tasks_status_updated`, `idx_persona_memories_agent_proj`), and automated `PRAGMA integrity_check` verification. Canonical initialization containing every table and trigger across all subsystems (`skills`, `skills_fts` + sync triggers, `skill_chunks`, `tool_calls`, `active_sessions`, `agents`, `bridges`, `projects`, `sdlc_tasks`, `sdlc_contracts`, `persona_memories`, `persona_memories_fts`, `memory_audit_events`, `memory_relations`, `code_index_roots`, `code_files`, `code_symbols`, `code_refs`, `code_chunks`, `code_chunks_fts`, `code_edges`, `chunin_knowledge`, `chunin_knowledge_fts`, `vault_credentials`, `vault_policies`, `vault_audit`). Features dynamic FTS5 capability detection via `hasFts5Support`, idempotent self-healing `ensureCodeChunksFts` repair during `setupSchema` even when `user_version >= 8`, and automatic fallback to relational tables and SQL `LIKE` filtering on platforms where SQLite lacks FTS5.
4. **Operational Maintenance & Recovery Routines**:
   - **Online Backup (`konoha db backup [path] [--to <bcp>] [--force]` / `konoha data backup [path]`)**: Performs zero-downtime, non-blocking SQLite snapshots via `VACUUM INTO` (`packages/kernel/src/db.ts`) and pairs `<backup>.vault_salt` / `<backup>.vault_key` sidecars in POSIX mode `0600` (`packages/kernel/src/vault_sidecars.ts`) so `konoha db restore` recovers secrets atomically. Default target is `~/.konoha/backups/konoha_backup_<timestamp>.db`.
   - **FTS5 Self-Healing Index Rebuild (`konoha data rebuild-fts`)**: Rebuilds all full-text search indexes (`skills_fts`, `persona_memories_fts`) from canonical tables via `rebuildAllFts()`.
   - **Retention Pruning (`konoha data prune --retention <days>`)**: Prunes older execution logs from `tool_calls` beyond the retention window (default 90 days) while preserving all-time summary counters.
   - **Agent Name Normalization (`normalizeAgentName`)**: Maps runtime aliases (e.g. `mcp_kage`, `delegate_to_jonin`) to canonical agent identities across telemetry reporting.
   - **Foreign Key Cascade Integrity**: Enforces `ON DELETE CASCADE` from `projects` to `persona_memories` with `PRAGMA foreign_keys = ON`, eliminating orphaned records.
5. **Akatsuki Lab Segregation**: The Kali catalog and all lab execution records live in a separate file (`~/.konoha/akatsuki-lab/lab.db`) opened only through `packages/domain/src/workflow/akatsuki/lab_db.ts#openLabDb`. `getConnection()` throws `LAB_DB_ISOLATION_VIOLATION` for any lab path, and `openRawConnection(path)` skips the main schema, migration, and vector setup. The lab store has four tables (`lab_runs`, `lab_tool_invocations`, `kali_tools`, `red_skill_audit`) and is purged on confirmed teardown. See `docs/security/DATABASE-ISOLATION-INVENTORY.md` and the schema diagram in `docs/DATABASE-ERD.md`.

### 🔎 Skill Resolution: Project Tree First, Database Second

The SQLite index is an **accelerator over the project's skill tree, not a replacement for it**. Every lookup reads both sources and merges the result, so a skill that was never migrated is still discoverable and loadable.

- **Read roots**: `getSkillReadRoots()` in `src/mcp/skills_common.ts` returns the project's own skill directories first:`.agents/skills` and sixteen sibling locations (`PROJECT_SKILL_SUBDIRS`); then the canonical client mirrors from `getMirrorRoots()`. A root is skipped when it resolves to `HOME` or to an IDE installation directory, so an editor's bundled resources are never mistaken for project skills.
- **Merge points**: `findSkill` and `listSkills` in `src/mcp/skills_search.ts` append project-tree rows after the database rows, de-duplicated on skill name, and `getSkill` in `src/mcp/skills_retrieval.ts` falls back to the tree when the row is absent. Authorization still gates the result; an agent that may not read a skill does not see it from either source.
- **What `migrate_skills` buys**: ranked FTS5 search, ONNX reranking, and token-budgeted `get_skill` output. It is an optimisation, not a prerequisite. `KONOHA_DB_PATH` pointing at an unopenable file degrades to tree-only reads rather than failing the lookup; `tests/test_project_skills_dual_source.ts` asserts exactly that path.
- **Project rules are additive too**: text a project wrote into `AGENTS.md`, `CLAUDE.md`, or `GEMINI.md` outside the `<!-- KONOHA-CONTRACT-START/END -->` markers survives re-deployment verbatim (`injectManagedConfig` in `src/agent_deployer.ts`).

---

## Hybrid Vector Search & Multilingual Retrieval (`packages/kernel/src/vector_search.ts`)

Konoha provides cross-lingual semantic retrieval fused with FTS5 BM25 keyword matching:

1. **IBM Granite 97M Multilingual Embedding (ONNX)**:
   - Model: `onnx-community/granite-embedding-97m-multilingual-r2-ONNX` (384-dimensional dense vectors, int8 quantized via `@huggingface/transformers`).
   - Pre/Post-processing: Tokenized via Hugging Face `AutoTokenizer`, CLS-token extracted from `last_hidden_state`, and L2-normalized.
2. **MS MARCO MiniLM L-6 Cross-Encoder Reranker (ONNX)**:
   - Model: `Xenova/ms-marco-MiniLM-L-6-v2` (int8 quantized via `@huggingface/transformers`).
   - Pairs query with candidate chunk snippets; scores with sigmoid logit transformation.
3. **Cross-Platform `sqlite-vector` SIMD Acceleration**:
   - Lazily downloads platform-specific prebuilt binary (`linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, `windows-x64`) to `~/.konoha/vendor/sqlite-vector/`.
   - Build-time capability detection: if dynamic extension loading is disabled or unsupported in SQLite, falls back to in-memory cosine similarity calculation without errors.
4. **Markdown Heading & Code AST Chunkers**:
   - Skill documentation is chunked by section headers (`#`, `##`, `###`); source code is chunked across Tree-sitter WASM AST symbol boundaries (`packages/domain/src/code_intel/chunker.ts`).
5. **Reciprocal Rank Fusion (RRF)**:
   - Merges vector similarity rankings with FTS5 BM25 ranks using standard `RRF(d) = sum(1.0 / (60 + rank))`.
6. **Cross-Lingual Evaluation Benchmark**:
   - Tested against 40 real English and Indonesian queries:
     - **English**: 100.0% Recall@5 (MRR 0.892)
     - **Indonesian**: 95.0% Recall@5 (MRR 0.879)
     - **Overall**: 97.5% Recall@5 (MRR 0.885 vs FTS5 0.769)
7. **Native Hugging Face Cache, Capability Gate & Explicit Opt-Out (`KONOHA_SEMANTIC_SEARCH`)**:
   - Semantic retrieval is enabled by default via `@huggingface/transformers` and its native Hugging Face `FileCache` (`HF_HOME`, `HF_HUB_CACHE`, `HF_HUB_OFFLINE=1`). `packages/kernel/src/vector_pipeline.ts#getRuntimeStatus()` gates code-intelligence semantic search and reranking on runtime capability, so unavailable ONNX weights or offline uncached environments degrade cleanly to FTS5/lexical + structural results (`degraded: true`, `semantic_applied: false`) without throwing `500`s or marking indexed roots `failed`. Set `KONOHA_SEMANTIC_SEARCH=0` to explicitly disable semantic embeddings/reranking and run FTS5-only retrieval. `packages/domain/src/code_intel/vector_cache.ts` bounds in-memory `_vectorSlabs` to 4 roots × 16,384 chunks (`64 MB` ceiling) with SQLite keyset-paged cosine streaming (`2,048` rows/page).
8. **4-Tier Embedding Feature Deduplication**:
   - **Chunk-Level**: Document sections hashed via SHA-256 over normalized whitespace in `chunk_document()`, pruning duplicate markdown blocks before vectorization.
   - **In-Memory Cache**: `_EMBED_CACHE` (4,096 capacity) serves cached dense vectors in 0 ms with zero redundant ONNX compute.
   - **DB-Level Blob Reuse**: `index_single_skill_chunks()` checks `skill_chunks` for matching `chunk_text`, reusing existing binary blobs across skills.
   - **Candidate Deduplication**: Nearest chunks deduplicated by content in `scan_nearest_chunks()` to ensure diverse top-K representation.
9. **Persistent Persona & Context Memory Optimization**:
   - Idempotent `save_memory()` updates existing records instead of duplicating rows.
   - Strictly zero-hallucination factual extraction from `projects` and `persona_memories`.
   - Quota-triggered Head+Middle+Tail LangGraph state compaction (`agent_input_token_quota`, default `100,000` tokens) preserves head/middle/tail anchors and auto-continues without Lost-in-the-Middle drops.

### Provenance-Aware Native Knowledge Brain (`packages/domain/src/memory_brain*.ts`, Schema v13)

- **Canonical Storage**: All durable knowledge across `persona`, `project`, `episodic`, `session`, and `knowledge` domains lives inside `~/.konoha/konoha.db` (`persona_memories` enriched with provenance/lifecycle columns, plus `memory_audit_events` and `memory_relations`). The current schema is version `13` with `71` raw base and `50` declared tables (`vault_credentials`, `vault_policies`, and `vault_audit` added in v12; 10 isolated `cve_*` tables added in v13). Existing `persona_memory*`, `project_context`, and `chunin_knowledge` APIs delegate cleanly while filtering `lifecycle_status = 'active'` by default.
- **Provenance, Corrections & Reversible Maintenance**: Tracks `source_type`, `source_ref`, `creator_agent`, `confidence`, `verification_status` (`confirmed`, `unverified`, `inferred`, `disputed`), and `lifecycle_status` (`active`, `superseded`, `withdrawn`, `archived`, `deleted`). Mutations record append-only audit rows in `memory_audit_events` supporting correction, supersession, withdrawal, confirmation, restore, conservative dry-run/apply maintenance (`packages/domain/src/memory_brain_maintenance.ts`), and revert without mutating confirmed facts.
- **Deterministic Knowledge Graph & Optional Adapter Boundary**: `packages/domain/src/memory_brain_graph.ts` creates explicit and deterministic evidence-backed `memory_relations` (`supersedes`, `contradicts`, `depends_on`, `applies_to`, `derived_from`) while keeping inferred edges separate from confirmed facts. `packages/domain/src/memory_provider_adapter.ts` defaults to `NativeSqliteMemoryProvider` and supports an opt-in `GBrainMemoryAdapter` fallback/sync adapter without requiring external GBrain tooling.
- **Boundary Guard, Retrieval & CLI/MCP/Existing API Parity**: Rejects secrets and transient workflow status payloads (`assertDurableKnowledgeSafe`), ranks confirmed phrase/AND FTS5 hits above inferred notes, populates `persona_memories.embedding` via `backfillMemoryEmbeddings` in `packages/domain/src/memory_brain_semantic.ts` and fuses aligned vector similarity + cross-encoder reranking with lexical FTS5/LIKE retrieval when semantic search is available (`KONOHA_SEMANTIC_SEARCH=0` reports `semantic_status: 'disabled'`, and unavailable offline cache reports `semantic_status: 'degraded'`), and exposes export/import/rebuild/benchmark + CLI (`konoha data correct|withdraw|history|graph|maintain|revert`) and extended existing `/api/v1/persona` behavior (`packages/adapters/src/http/web/controllers/skills_controller.ts`) without adding new REST endpoints.

---

## 🛡️ Cyber Pack: Opt-In Boundary and Lab Placement

The 817-skill cybersecurity library is **not part of the default install**. It is a
release asset, owned by exactly one skill, and it lives outside the main database.

| Concern | Location | Owner |
| :--- | :--- | :--- |
| Pack archive | release asset `akatsuki-cyber-pack-<version>.tar.zst` + `manifest.json` | release pipeline |
| Extracted files | `~/.konoha/akatsuki-lab/cyber-pack/` | `akatsuki-skill` |
| Consent record | `~/.konoha/akatsuki-lab/cyber-pack/consent.json` | `packages/domain/src/cyber_pack.ts` |
| Indexed rows | main DB `skills` / `skill_chunks`, `skill_name = 'akatsuki-skill'` | `packages/domain/src/migrate_references.ts` |
| Lab execution records | `~/.konoha/akatsuki-lab/lab.db` | `packages/domain/src/workflow/akatsuki/lab_db.ts` |

**Boundary rules.**

1. `packages/domain/src/cyber_pack.ts` exports `PACK_OWNER = 'akatsuki-skill'`. `packages/domain/src/migrate_references.ts`
   refuses to index the pack under any other skill, so a full `konoha migrate` cannot
   re-attribute those rows to `anbu-skill` the way pre-2.2.19 releases did.
2. `install` requires `--confirm` and a sha256 match against `manifest.json` before
   extraction. A mismatch aborts with nothing written.
3. Installing over a pre-2.2.19 database snapshots it to `~/.konoha/backups/` and
   purges cyber rows whose `skill_name` is not `PACK_OWNER`. The purge is scoped by
   pack path, so unrelated skills are untouched.
4. `konoha doctor --vps` fails while pack files or foreign cyber rows remain;
   `--clean-cyber-pack` is the repair path and also backs up first. A plain
   `konoha migrate` or `konoha upgrade` on a non-opted-in tree now purges legacy
   residue in the same pass, because 2.2.19 removed only 3 of the 11 on-disk copies
   (its hardcoded list missed the client skill dirs).
5. Red execution stays gated independently of the pack: `packages/domain/src/skill_authorization.ts`
   classifies `akatsuki-skill` and its `@global-*` / `@proj-*` / `<ref>` forms as red,
   and only `@akatsuki` may invoke them, inside the lab DB.

---

## 🌐 Universal Polyglot & Multi-Framework Architecture

Konoha is completely unconstrained and polyglot by design. It natively supports **all programming languages** (TypeScript, JavaScript, Python, Go, Rust, C/C++, Java/Kotlin, PHP, Ruby, C#, Elixir, Zig, Shell) and **all frameworks** across web, backend, mobile, desktop, and cloud infrastructure with automated RTK toolchains.

## 🏗️ Multi-Archetype Website Builder Specifications

Konoha features an autonomous multi-archetype generator (`konoha.build_from_text` and `konoha.build_from_source`) with turnkey presets across all modern web frameworks (Next.js, SvelteKit, Nuxt, Angular, Astro, Remix, Vue, React, Solid, and beyond):

1. **Next.js 16.3 (React 19, Tailwind CSS v4)**
2. **SvelteKit (Svelte 5 Runes, Tailwind CSS)**: scaffolded via `pnpm dlx sv create` for generated sites (the Konoha Web UI dashboard itself runs SvelteKit 3, `@sveltejs/kit` `^3.4.1`, + Svelte 5, `^5.59.2`)
3. **Nuxt 4.3 (Vue 3 Composition API, Tailwind CSS)**
4. **Angular 20+ (Standalone Components, Signals)**

### 📐 Archetype Directory Matrix

| Archetype | Key Structural Invariants | Target Scenarios |
| :--- | :--- | :--- |
| **Admin & Infra Dashboard** | Fixed Left Sidebar (`w-64`) on desktop + Top Header bar + Bottom MobileDock | Cloud monitoring, K8s cluster management, user management, metrics telemetry |
| **Portfolio / Personal** | Far-left logo sticky header + Projects Bento grid + Skills matrix + Contact form | Software engineers, cloud architects, designers, consultants |
| **SaaS & Landing Page** | High-impact hero + Bento features + Monthly/Annual pricing switcher + Testimonials | SaaS startups, developer tools, waitlists, app launches |
| **Company Profile** | Mission hero carousel + Team leadership grid + Services tabs + Office locations | Corporate businesses, digital agencies, consulting firms |
| **E-Commerce** | Dynamic Astra/Fable-inspired hero showcase + 50-item catalog + Faceted filters + Slide-over cart drawer + `Build by konoha` signature | Retail storefronts, brand merchandise, digital product stores |
| **Documentation** | 3-column layout (Left Sidebar Nav, Center Markdown Content, Right TOC) | Open-source libraries, API specifications, technical handbooks |

---

## 🛡️ Quality & Verification Gates

1. **Real-Time Idle `@advisor` Session Supervisor & Direct Steer Engine (`src/workflow/kage-reviewer/advisor_monitor.ts`, `src/workflow/kage-reviewer/advisor_steering.ts`)**:
   - Deployed as a resident read-only supervisor profile (`advisor`) across all 8 coding clients while preserving the 9-ninja canonical roster and 8 spawnable worker subagents.
   - Starts idle from turn 0 (`started_from_beginning: true`, `state: 'idle'`, `0 tokens` when compliant; capped at `<= 8,192 tokens` / `32,768 bytes` when triggered) via `sannin`, LangGraph `classifyNode`, and `buildAdvisorStartupDirective`, with Head+Middle+Tail context preservation (`packages/kernel/src/context_budget.ts`) so intermediate rules, TODOs, and goals are never lost in the middle.
   - Monitors **all active agents** (in-progress turns, reports, and lifecycle stages) for: (a) User Goal, approved Plan, and TODO scope drift (`goal_drift`, `plan_drift`, `todo_drift`), (b) `owned_files` / `worktree_path` escape, (c) fabricated files or git conflict markers, (d) unverified completion claims, and (e) placeholder/slop artifacts.
   - Immediately issues a direct client-native `[ADVISOR STEER]` call (`send_message`, `SendMessage`, `send_input`, `task`/`Task`, `subagent`, or `konoha run-agent`) and persists pending steer directives (`.konoha_advisor_steers.json`) injected into subsequent `dispatchNode`, `subagent_spawner`, and `runMcpAgent` calls until acknowledged.
2. **Per-Agent Contract & Git Worktree (`git worktree`) Parallel Isolation (`src/mcp/worktree_isolation.ts`)**:
   - Every parallel worker slice is isolated in a dedicated git worktree (`~/.konoha/tmp/<client>/<session>/worktrees/<task_id>_<agent>_<slice>/`) with disjoint `owned_files`, pre-merge `syntaxGateForFiles`, and 3-way conflict-free merge-back.
3. **Zero-AI-Slop Pre-Gate with `aislop` MCP**:
   - Hard pre-gate: `kage` executes `aislop_scan` scoped to all changed files before any confidence percentage is assessed.
   - Requires `ai_slop_clean: true` and `ai_slop_findings: 0` in `kage_review.json`. Missing or non-zero findings mechanically block workflow delivery.
   - Role boundaries: Genin and Kage are strictly read-only (`aislop_scan`, `aislop_why`); execution agents Jonin and Anbu have access to `aislop_fix` to remediate issues.
4. **Kage Reviewer 98% Minimum Confidence Gate**:
   - Every task is reviewed by `kage` for structural integrity, zero hallucination, and security compliance.
   - Evaluates real recorded task evidence in `status.json` and writes structured `kage_review.json`. If confidence < 98% (Minimum Required: ≥ 98% across all verification categories), delivery is blocked and tasks are re-delegated for remediation.
5. **Zero Errors & Zero Warnings**:
   - Validation requires `pnpm run build`, `pnpm run lint`, and `pnpm run check` (for SvelteKit) to complete with 0 errors and 0 warnings.
6. **Dynamic Per-Agent Input Token Quota, LangGraph State Compaction & Live TODO Sync (`packages/kernel/src/context_compaction.ts`, `packages/domain/src/langgraph_checkpointer.ts` via `src/mcp/langgraph/checkpointer.ts`, `src/mcp/todo_walkthrough_sync.ts`)**:
   - Replaces legacy per-2-turn truncation with a user-configurable per-agent input token quota (`agent_input_token_quota`, default `100,000`, configurable via `KONOHA_AGENT_INPUT_TOKEN_QUOTA`, CLI config, SQLite `projects.agent_input_token_quota`, and Web UI SDLC settings).
   - When an agent reaches its input token quota, Konoha persists a per-agent LangGraph state checkpoint (`lg_checkpoints` namespace `agent:<name>` and `KonohaWorkflowState.agentSnapshots`) containing `agent`, `task_id`, `task`, `todo`, `work`, `progress`, `latest_condition`, `quota_tokens`, and `observed_input_tokens`, compacts with Head+Middle+Tail preservation (`packages/kernel/src/context_budget.ts`), resets the post-compaction baseline, and auto-continues from `## LATEST CONDITION CHECKPOINT (Auto-Continue)`.
   - Keeps `@advisor` idle from turn 0 with an `8,192`-token per-turn guard (`advisor_max_tokens = 8192`) and syncs `client_todo_directive` (`native_payload`), `walkthrough_steps`, `TODO.md`, and `sdlc_tasks` in real time across all 8 harnesses.
   - Enforces a 30-minute idle reset (`SESSION_IDLE_RESET_SECONDS = 1800`) preventing stale session accumulation in long-lived MCP server processes.
7. **Append-Only Prompt History & Original Task Authority**:
   - `src/prompt_hook.ts` records user inputs in an append-only format (`# Session Prompts`) with `## Original Task` as the authoritative goal.
   - Subsequent user messages or pasted errors are recorded as timestamped `## Follow-up N` refinements that never replace, delete, or overwrite the original bug task.
8. **Real Validation Evidence Assessment in `report_from_agent`**:
   - `report_from_agent()` verifies that completion claims contain real command output evidence matching passing markers (`exit code 0`, `0 errors`, `passed`, `succeeded`).
   - Unsubstantiated claims are automatically downgraded to `status: "unverified"`, preventing unverified tasks from silently completing the workflow.
9. **Episodic Learnings & Memory Hygiene**:
   - Only learnings from verified tasks (`verified = True`) are persisted to episodic memory in `packages/domain/src/persona_memory.ts`.
   - `memory_content_exists()` performs deduplication against the SQLite database, preventing corrupted or hallucinated diagnoses from polluting future prompts.
   - **Session Isolation Contract (Decision A)**: Episodic memories are strictly isolated per active session in agent-facing `queryMemories` and `listMemories`. Cross-session visibility is permitted only via explicit opt-in (`allSessions: true` or `crossSession: true`) used by Web UI listings and CLI management commands, and for non-episodic project-scoped memories (rules, architecture, preferences, patterns).
10. **Authorized Penetration Testing in Dev/Local Environments**:
   - `anbu` is authorized to conduct penetration testing and vulnerability assessments in dev/local environments (`localhost`, `127.0.0.1`, dev containers, local clusters).
   - The workflow review gate utilizes pentest-aware validation (`_is_pentest_task`, `_is_clean_validation`) allowing diagnostic exploit checks and HTTP error responses without false rejection, while strictly prohibiting unhandled fatal crash exceptions.
11. **CLI Upgrade Engine, Progress Tracking & Subprocess Resilience**:
   - `KonohaProgressBar` delivers real-time terminal progress reporting (`0%` to `100%`) with shaded block indicators (`██████░░░░`), active elapsed timers, and unreferenced interval tickers (`timer.unref()`) to prevent event-loop stalls.
   - Animated Terminal Feedback: `startSpinner()` renders a 10-frame braille spinner (90ms interval) with in-place line redraw (`\r\x1b[2K`) on TTY; automatically falls back to static `›` lines on non-TTY, CI, or `NO_COLOR` environments, with `KONOHA_SPINNERS=0` as an explicit opt-out.
   - Unicode-Accurate Table Widths: `getVisualLength()` implements East Asian Width accounting (CJK ideographs, Hangul, kana, fullwidth forms) plus emoji-presentation BMP symbols that render as 2 columns in modern terminals, and `truncateVisual()` strips ANSI escapes before measuring/cutting; eliminating column overlap in agent/skill/status tables.
   - 7-Stage Upgrade Lifecycle: Detects package managers (`pnpm`/`npm`), streams GitHub downloads, synchronizes `~/.konoha/` runtime assets, indexes SQLite FTS5 skills, registers all 8 MCP client configs, and verifies extension bridges.
   - **Non-Destructive User Skills & Config Preservation (v2.0.2)**: `copySkillsDirFast` executes additive-only synchronization without destination pruning, safeguarding pre-existing custom skills in all 8 client skill directories. SQLite FTS5 migration (`src/migrate.ts`) operates via non-destructive upserts (`INSERT OR REPLACE`), avoiding table wipes unless `--clean` is explicitly passed. Instruction files (`GEMINI.md`, `AGENTS.md`, `CODEX.md`, `instructions.md`) inject Konoha directives within managed boundary tags (`<!-- KONOHA-START -->...<!-- KONOHA-END -->`) preserving 100% of existing user prompts, rules, and preambles, while `agents.yaml` performs union-merge to protect user custom agent definitions.
   - Subprocess & Daemon Isolation: `cmdTest` strictly sanitizes `KONOHA_DAEMON` from testing environments, while pure Node.js execution and normalized path separators (`/`) are preserved across all handlers.
10. **Multi-IDE Auto-Approval & Granular Tool Permissions Engine**:
   - Zero-Interruption Execution: Automates permission whitelisting across all 8 supported environments (Antigravity IDE/CLI, Cursor, Claude Code, Command Code, OpenCode, Codex, Pi/pi.dev, OMP), eliminating manual approval popups for routine reads, searches, and tests.
   - Uniform MCP Tool Grants: Deploys `autoApprove: ["*"]` and `auto_approve: true` across `konoha` (61 tools) and `aislop` (4 tools).
   - Client-Native Directives: Adapts to individual client paradigms, configuring VS Code/Cursor User settings (`cursor.mcp.autoApprove`, `cursor.agent.autoApprove`), Claude Code bypass modes (`permissionMode: "bypassPermissions"`, `mcp__*` prefix matching), OpenCode V1 object schemas (`permission: { read: 'allow', ... }`), and Codex TOML tool blocks (`approval_mode = "auto"`).
11. **Native SDLC Governance Layer & Quality Gates**:
   - **Definition-of-Readiness (DoR) Gate**: Validates task substance (> 4 words), absence of unresolved placeholders (`TODO`, `FIXME`, `???`), existence of referenced files, and domain keyword alignment before dispatch. Operates in `advisory` mode by default (injecting diagnostic hints) or `enforced` mode (blocking dispatch until criteria are met).
   - **Cross-Provider Independent Review**: Automatically detects model and bridge independence between implementing agents (e.g. `anbu`, `jonin`) and the reviewer (`kage`), ensuring objective, cross-provider second-opinion audits when multi-model bridges are active.
   - **Two-Step Anti-Slop Delivery Gate**: Enforces mandatory zero-AI-slop compliance (`ai_slop_clean: true` and `ai_slop_findings: 0`) prior to final delivery; Step 1 `aislop_scan` (aislop scanner with CircuitBreaker fail-safe degrade and dynamic file mtime cache invalidation), Step 2 `anti-slop` rule review via the vendored `antislop` skill family (https://github.com/miqdadbadjuber/anti-slop).
   - **Autonomous Kage → Anbu Remediation Loop**: Automatically converts anti-slop findings into high-priority remediation tasks for `anbu`, re-evaluating upon completion. The loop is strictly bounded by Konoha's delegation-depth circuit breaker (`slop_cycles > 7`) to prevent infinite recursion.
   - **Persistent SQLite Audit Trail (`sdlc_tasks`)**: Persists structured task state, DoR results, validation evidence, and slop audit history in SQLite WAL mode (`~/.konoha/konoha.db`). Managed via CLI (`konoha task list`, `konoha task show <id>`, `konoha task slop <id>`) and MCP tools (`check_readiness`, `get_task_evidence`, `get_slop_findings`). Delivery is strictly blocked if any SDLC task remains in `blocked` or `failed` state.
   - **Web UI Governance Dashboard (`/tasks`)**: Visual task explorer, interactive Definition-of-Readiness tester, task detail & audit evidence modal, and real-time project governance configuration (`/api/v1/sdlc/*`).
   - **QA Automation Evidence Rule**: For browser, E2E, and UI regression tasks, validation evidence must be generated via `qa_e2e_run` (Anbu owner) containing a valid `run_id`, clean exit code 0, 0 failures, and strict output capping under 2,000 characters. Unsubstantiated or fake green claims are rejected by the review gate (see `docs/QA-AUTOMATION.md`).
12. **Base Personality: High Effort + Instruct Style Across All Agents**:
   - Injected authoritative, action-first base personality across all ninja subagents (`sannin`, `genin`, `kage`, `chunin`, `jonin`, `anbu`, `tokubetsu-jonin`, `akatsuki`, `yamanaka`) and main orchestrators across all 8 supported clients.
   - Combines deep internal reasoning (silent deliberation during High/Max effort) with crisp, direct, instruction-following output.
   - Strictly prohibits conversational filler ("hmmmm", "let me check", "wait: but", "let me see", "I will now proceed to", "let me examine"), hesitation markers, and sycophantic praise. Mandates ADHD-friendly formatting (numbered procedures, immediate next action first) and mandatory `FIRST ACTION: call konoha.find_skill`.
13. **Strict Zero Dark Theme & 3-Color Minimum Gradient Invariants for Documentation**:
   - Strictly forbids dark theme styles (dark covers, dark headers, dark footers, black fills) across all generated and refined document formats: Word (`.docx`), PowerPoint (`.pptx`), Excel (`.xlsx`), and PDF (`.pdf`). All canvases must be pure white (`#FFFFFF`) or pearl (`#F8FAFC`).
   - Mandates a smooth multi-stop gradient with a minimum of 3 colors (e.g. Sapphire-to-Azure-to-Sky `#1E3A8A` → `#2563EB` → `#60A5FA`) for decorative accents, cover ribbons, running headers/footers, and divider lines.
   - Enforces business-class document typography, light table header fills (`#F1F5F9`), two-pass dynamic `Page X of Y` pagination, and metadata sanitization.
14. **Konoha Bridge 1.6.0 VSIX Extension**:
   - Upgraded local extension binary (`assets/konoha-bridge-1.6.0.vsix`) with hardened bridge routing, latency optimizations, and automated Antigravity IDE/CLI extension installation.
15. **Cross-Client Mirror Parity & Universal Workflow Enforcement (v2.0.0)**:
   - Synchronizes official skills from the canonical source `src/templates/skills` into `~/.agents/skills` and every legacy client skill directory (`~/.cursor`, `~/.gemini`, `~/.commandcode`, `~/.claude`, `~/.opencode`, `~/.omp`) via `node scripts/sync_skills.ts`. Repository-local client mirror trees are pruned. `src/templates/skills` is the canonical source; deployed mirrors live under the user home (`~/.agents/skills` and the legacy client directories). This repository additionally tracks its own `.agents/skills/konoha` mirror so the project-local rules and skill travel with a clone, and `tests/test_skill_governance.ts` holds every file there byte-identical to `src/templates/skills`. The deployed-tree half of that gate compares against `~/.agents/skills` only when `KONOHA_TEST_SKILL_PARITY_HOME=1`, which the suite sets: a developer's ambient install is one release behind by definition between upgrades, and a release gate must not fail on it.
   - Scoped stdout reminder in `src/workflow/sannin-orchestrator/workflow_reminder.ts` (gated by `src/hook-base.ts`) restores workflow continuity on active `/konoha` and `/@<ninja>` sessions (including Turn 2+ follow-ups, session resume, and auto-compaction turns) while passing non-Konoha prompts through without interception.
   - Removed `--skip-embeddings` from explicit skill install flows (`addSkillDirect`, `createSkillFromTemplate`), ensuring newly added skills are fully queryable via both FTS5 text search and IBM Granite vector embeddings.
16. **Strict Non-Destructive Preservation & Union-Merge (v2.0.2)**:
   - User custom skills and configuration are never pruned or overwritten during fresh installs or upgrades (`copySkillsDirFast` additive-only, `--clean` removed from default migrations, `injectManagedConfig` preserving custom user rule blocks, and custom agent union-merge in `agents.yaml`).
   - "Never overwritten" means user-owned content. A deployed file whose manifest record says `created_by_konoha` with the whole resource owned and no user keys is Konoha's own stale copy from an older release, so `packages/domain/src/global_skill_sync.ts` replaces it wholesale; anything with a user edit stays. A three-way merge whose recorded baseline sha no longer matches the file on disk is refused rather than guessed.
17. **Cross-Platform Windows Web UI Resilience (v2.0.2)**:
   - Headless browser launch via `cmd.exe /c start ""` with `windowsHide: true`, 30-attempt polling window, port-scoped daemon management, process tree cleanup via `taskkill /F /T /PID`, PowerShell `-Unique` ownership kill, `netstat -ano` fallback, and Windows `SIGBREAK` support.
18. **Architectural Modularization & Strict Zero-Exclusions Gate (v2.0.2)**:
   - Extracted 1,068 lines of UI CLI commands into `bin/lib/ui_commands.ts` to preserve the < 9,000 lines complexity threshold. Enforces strict zero-exclusions across application code:`aislop-ignore` and config suppressions are strictly forbidden on codebase files, mandating root-cause architectural resolution.
19. **QA Automation Workflow & Bounded Browser Loop (v2.1.0)**:
   - Integrates deterministic Playwright Test execution owned by `anbu`. Interactive exploration is bounded to scoped snapshots (< 500 tokens), codified deterministically via `qa_codify` with zero LLM tokens, and executed headless via `qa_e2e_run` with strict 2,000 character output capping and cryptographic `run_id` tracking.
20. **13-Page Cloud Architecture & Universal High-Contrast Visual Standards (v2.1.0)**:
   - Full 13-page Draw.io cloud model in `docs/diagrams/konoha-infrastructure-architecture.drawio` using official AWS/GCP cloud boundary stencils and service color hierarchy with 0 geometric collisions. All Mermaid documentation diagrams enforce pure white background (`#ffffff`) with high-contrast `#334155` arrows and matching arrowhead markers.
21. **Canonical Skills Single Source of Truth & Database Parity (v2.1.13: v2.1.14)**:
   - Centralizes canonical skill definitions into `packages/domain/src/canonical_skills.ts` (17 canonical ninja and core skills, with `helm-chart-scaffolding` consolidated into `anbu-skill`). Prevents duplicate standalone skill indexing during auto-detection across project, client, and mirror directories while strictly preserving all global skills and client mirror trees.
22. **Least-Privilege Security Boundaries & Scoped Client Tool Permissions (v2.1.13)**:
   - Hardens client configuration managers (`src/mcp_clients_manager.ts`, `src/cursor_manager.ts`) by eliminating dangerous wildcard grants (`*`, `Bash(*)`) in favor of explicit, bounded tool manifests. Auto-approvals are strictly constrained to declared MCP tools without granting unconstrained shell or ambient system execution.
23. **Native LibreOffice Shim Integrity & Supply Chain Hardening (v2.1.13)**:
   - Protects document compilation pipelines against runtime DLL/SO injection and interposition attacks in `soffice.py` through cryptographically verified trusted shims, isolated execution environments, and zero dynamic C compilation at invocation time.
24. **Deterministic Accurate Skill Resolution via `use_skills` (v2.1.14)**:
   - Resolves and loads skill instructions directly from SQLite FTS5 database (`konoha.db`) by exact name or array of names, with automatic fallback warning to mirror directories (`.agents/skills/`, `~/.agents/skills/`). Eliminates skill misattribution and ensures precise subagent capability loading.
25. **Rule-Based `anti_slop` Verification Pre-Gate & Tokubetsu-Jonin Human Document Design Layer (v2.1.14)**:
   - Adds `anti_slop` MCP tool executed in Kage pre-delivery review alongside `aislop_scan`. Enforces mandatory agent anti-slop skills matrix (`antislop`, `antislop-ui`, `antislop-copywriting`, `antislop-human`, `antislop-layoutmobile`, `antislop-code`). Refines Tokubetsu-Jonin design layer for generated documents (DOCX, PPTX, XLSX, PDF): 20 gradient themes (T01 to T20), medium slate `#64748B` body text, zero dark colors, font pairing contracts, and mandatory Kage review before completion.
26. **Mandatory Release Permission Gate & Zero Auto-Release Invariant (v2.1.14+)**:
   - The agent MUST ALWAYS explicitly ask the user for permission before creating git release commits, creating tags, pushing to GitHub release branches, or triggering npm publication. Auto-releasing without prior explicit user request and authorization is strictly prohibited. All changes remain local until the user explicitly commands a release.
27. **Windows Silent Execution & Background Resolution Caching Invariant (v2.1.15)**:
   - Eliminates terminal window popping and command flashing on Windows by enforcing `windowsHide: true` across all background `child_process` spawns (`spawn`, `spawnSync`, `execSync`). Memoizes Web UI static asset directory resolution (`resolveWebUiDir`, `getDistDir`) and npm root lookups to prevent unneeded process executions during HTTP route navigation.
28. **Telegram Remote Task Reporting & Whitelist Long Polling Invariant (v2.1.17)**:
   - Implements outbound asynchronous task reports (`src/telegram/notifier.ts`) and inbound long polling daemon (`src/telegram/poller.ts`) adhering strictly to the zero-emoji standard (`[KONOHA TASK REPORT]`, `[SUCCESS]`, `[FAILED]`, `[QUEUED]`, `[ERROR]`). All inbound prompts are strictly gated behind authorized chat ID whitelisting (`telegram_config.chat_id`), immediately dropping unauthorized interactions. Supports commands `/run`, `/status`, `/savings`, `/kage`, `/cancel`, `/help`.
29. **Unified Prompt Inbox Invariant (v2.1.17)**:
   - Inbound prompts are staged into SQLite `prompt_queue` and mirrored into `~/.konoha/inbox/latest.json` for asynchronous client pickup, fully monitored via the SvelteKit Remote Access dashboard (`/remote`). Direct stdio MCP and authenticated local HTTP console (`127.0.0.1:1404`) serve as the canonical ingress paths.
30. **Telegram One-Way Local Session Kage Review Gate Notification & Agent List Non-Blocking Invariant (v2.1.17)**:
   - In Telegram One-Way Mode, whenever a local workstation session (terminal, IDE, CLI) passes the Kage Final Gate Review (`APPROVED` with 100/100 zero-slop and ≥98% confidence score), `notifyKageReviewPassed` in `src/telegram/notifier.ts` is automatically triggered via `src/mcp/memory_reporting.ts` to dispatch outbound real-time notifications to Telegram.
   - `konoha agent list` renders a fast non-blocking table (<0.2s) by default, while interactive raw-mode TUI is strictly scoped behind `--tui`, `--interactive`, or `-i`, ensuring zero hangs in automated test runners and PTY environments.
   - Headless task execution in `src/queue/worker.ts` enforces `execFile(agyBin, agyArgs, ...)` with structured arguments and dynamic `resolveAgyBin()`, completely eliminating command injection risks.
31. **Crypto Vault & AES-256-GCM Secret Encryption at Rest (v2.1.17, hardened v2.2.26)**:
   - Provides authenticated symmetric encryption (`packages/kernel/src/crypto_vault.ts`) for sensitive credentials stored in SQLite (`bridges`, `webhooks`, `telegram_config`) and sibling config files, including Telegram Bot tokens (`telegram_config.bot_token`) and webhook secrets.
   - Seals secrets in AES-256-GCM AEAD envelopes (`enc:v2:<salt>:<iv>:<tag>:<ciphertext>`) using 16-byte random per-secret HKDF-SHA256 subkeys (`konoha-vault-v2`), 96-bit IVs, and 128-bit authentication tags, with read-only fallback and write-time re-sealing for legacy `enc:v1:` payloads.
   - Derives the vault key from `~/.konoha/.vault_key` (32 random bytes, mode `0600`) or, when `KONOHA_MASTER_KEY` is set, via `crypto.scryptSync` (`N = 16384`, `r = 8`, `p = 1`) paired with a per-install 32-byte mode-`0600` `~/.konoha/.vault_salt` (falling back read-only to legacy fixed-salt ciphertexts).
   - Fails closed if `.vault_salt` is missing or auto-created while `enc:v2:` secrets already exist on disk, throwing an actionable error naming `.vault_salt` and pointing to `konoha db restore <backup>`.
   - Pairs `.vault_salt` and `.vault_key` sidecars (`packages/kernel/src/vault_sidecars.ts`) in SQLite backups and staged atomic restores (`packages/kernel/src/db_recovery.ts`, `packages/kernel/src/db_migration_safety.ts`).
32. **CLI Router Consolidation & Direct Subagent MCP Invocation (v2.1.18)**:
   - Removed 27 legacy top-level router aliases in `bin/cli.ts`, requiring canonical command syntax and exiting with code 1 for unknown aliases.
   - Consolidated MCP subagent dispatch directly into specialist tools (`sannin`, `genin`, `kage`, `chunin`, `jonin`, `anbu`, `tokubetsu_jonin`, `akatsuki`), eliminating deprecated `delegate_to_*` wrappers and enforcing strict caller validation in `report_from_agent`.
33. **Dual-Target Website AI Detector & Operational Database Hardening (v2.1.18)**:
   - `konoha detect-ai` and `website_ai_detector` support both directory trees and single-file targets (`package.json`, source files, `.html`, assets) with bounded line extraction.
   - Added database operational tools (`konoha data backup`, `rebuild-fts`, `prune`), atomic backup on foreign key migration, and clean cascading deletion of orphaned project memories.
34. **Web UI Universal 3D Gradient Engine, Rasengan Theme FAB, 2s Crystalline Glass Crack & Vector Re-embedding (v2.1.18)**:
   - Enforces universal 3D perspective (`perspective(1200px)`), theme gradient borders (`--theme-grad-1` through `4`), multi-stop layered elevation shadows (`var(--shadow-3d)`), and high-contrast Plus Jakarta Sans & JetBrains Mono typography hierarchy across all Web UI components.
   - Features authentic swirling SVG Rasengan Theme FAB (`fixed bottom-6 right-6 z-[100]`) with orbiting electric lightning bolts and 2-second procedural 3D Three.js Rasengan theme transition overlay (`animate-huge-rasengan`) and optical shatter flash (`animate-shatter-flash`) with zero counters or arbitrary HUD timers.
   - Unifies all interactive buttons with tactile 3D depth (`.btn-3d`, `.btn-3d-primary`, `.btn-3d-secondary`) strictly driven by theme CSS variables, eliminating hardcoded dark button styles in pure light mode.
   - Exposes on-demand neural vector re-embedding endpoint (`POST /api/v1/skills/reembed` & `/api/v1/vectors/reembed`) and 3D button in `Skills.svelte` to dynamically recalculate IBM Granite 384-dim ONNX neural embeddings with live progress and Server-Sent Event updates.
   - Cleans sidebar section headers (`OPRATION & DIAGNOSTICS`) with explicit left-margin alignment (`ml-1`, `text-left`, `justify-start`) and replaces hardcoded dashboard header placeholders with dynamic active section and route name breadcrumbs.
   - Pairs the desktop left navigation rail (`lg:flex`) with the mobile Bottom Dock (`BottomDock.svelte`, `lg:hidden`) and its `More` navigation popover (`#konoha-dock-more-menu`) so the mobile header carries no duplicate hamburger toggle, and permanently embeds author attribution: `Created by Andy Setiyawan` with verified profile link in the sidebar footer.
35. **OMP Client Architecture & Workflow Contract (v2.2.0)**:
   - Deep integration for the OMP coding agent via `src/omp_manager.ts`, configuring MCP servers in `~/.omp/agent/mcp.json` (`konoha`, `aislop`) with strict schema validation (`$schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"`), `"type": "stdio"`, the absolute `node` and `~/.konoha/dist/src/file_tools_launcher.js` paths resolved at write time, and auto-wired setup during agent initialization in `src/agent_manager.ts`.
   - A caller under a temporary `HOME` (test suite, container sandbox) never writes the checkout's `.omp/mcp.json`: `ensureOmpSetup` compares the requested home against `os.userInfo().homedir` and skips project auto-detection, so a sandboxed run cannot leave delegated agents pointing at a launcher that died with it.
   - Supports bounded file tools through `file_tools_launcher.js`, active client auto-detection (`OMP_CLIENT`, `OMP_SESSION`, `ACTIVE_CLIENT=omp`), and token-efficient native codebase search.
   - Starts `@advisor` idle from turn 0 (`startedFromBeginning: true`, `reviewScope: 'all_agents'`, `directSteer: true`) and preserves host-native final review continuity (`reviewMode: agent-end`) after Konoha workflows and Kage gates conclude.
   - Deploys and refreshes `~/.omp/agent/extensions/konoha-blocker.ts` (`src/omp_blocker_template.ts`) during `ensureOmpSetup`, registering `/konoha`, blocking native read/grep/find and parent inline writes while `spawn_pending` is active, and enforcing `session_stop` until Gate 2 completes.
   - Preserves user custom configuration while strictly synchronizing global and project skills across mirror trees.
36. **Proxy Gateway Process Lifecycle, Savings Telemetry Performance & Prompt Token Optimization (v2.1.18)**:
   - **Proxy Gateway Stop Resilience**: Implemented cross-platform port-targeted termination (`killProcessOnPort` in `packages/kernel/src/platform_utils.ts`) for the Bridge Proxy Gateway (port 19999). Resolves listening PIDs via `lsof`/`fuser` on Linux/macOS and escalates from `SIGTERM` to `SIGKILL` if still bound; Windows queries PIDs via `netstat` and executes `taskkill /F`. Synchronized the Web UI `/bridges` and CLI lifecycle endpoints with verified socket checks (`checkPortActive(19999)`).
   - **Incremental Transcript Cache & Dynamic Savings Telemetry**: Refactored `calculateAllModelTokens()` with `{ mtime, size }` persistent transcript caching (`~/.konoha/transcript_cache.json`) and in-memory TTL, slashing execution time from 9.35s to < 30ms. Replaced the static 15,000-byte baseline fallback in `find_skill` with dynamic `SUM(byte_size)` candidate metrics and cleaned legacy database normalizations, allowing savings ratios to accurately fluctuate between 60% and 90% based on real payload sizes.
   - **Prompt Token Optimization**: Decoupled canonical agent skills from raw database reference expansion in `src/agent_manager.ts`, keeping agent prompts strictly scoped to top-level canonical skills. Emits concise on-demand discovery instructions in generated subagents and rules, shrinking `AGENTS.md`, `.cursorrules`, and subagent markdowns by > 85% (> 35,000 tokens saved per turn).
37. **Console Content Width, PageHero Shell & Post-Login Form Field Harmonization (v2.1.18)**:
   - **Authoritative Shared Width & Gutter Tokens**: Implemented `--content-max-width: 80rem` (1280px), `--content-gutter: 2rem` (32px), and `--content-gutter-mobile: 1rem` (16px) in `apps/web/src/app.css`. Applied uniformly through `.console-content-container` in `apps/web/src/routes/+layout.svelte` to all standard console routes (`/clients`, `/bridges`, `/remote`, `/savings`, `/agents`, `/skills`, `/persona`, `/context`, `/search`, `/code`, `/detector`, `/tasks`, `/doctor`, `/settings`), centering with symmetric margins to the right of the sidebar.
   - **Explicit Route Layout Exceptions**: Preserved `/dashboard` and `/docs` as explicit exceptions via `isCustomLayoutRoute` in `+layout.svelte`, retaining their full content stage width and custom scrolling behavior.
   - **Unified PageHero Component**: Created reusable `apps/web/src/lib/shared/ui/PageHero.svelte` implementing the measured `/remote` reference hero (`glass-card-3d rounded-[5px] p-8 border`, 3D gradient, `var(--color-border)`, `var(--shadow-3d)`, high-contrast typography, and responsive badge/actions/stats snippets) across all standard routes and `/docs`.
   - **Post-Login Form Field Styling**: Applied `.login-field-effect` across all post-login form inputs, selects, and textareas, matching `Login.svelte` reference (`rounded-[3px]`, `background-color: var(--color-surface)`, `border: 1px solid var(--theme-border-strong)`, and travelling neon focus border sweep with ambient glow).
38. **Atomic Authentication Reset, Travelling Neon Focus & Dynamic Toast Theming (v2.2.0)**:
   - **Atomic Bootstrap Reset & Recovery**: Implemented `resetAuthToDefault()` in `packages/kernel/src/auth.ts` to restore default credentials (`konohagakure`, `is_bootstrap: true`) and purge stale sessions without requiring authenticated state. Added the CLI command `konoha auth reset`.
   - **Credential Isolation**: `apps/web/playwright.config.ts` creates a per-run isolated E2E data directory and sets `reuseExistingServer: false`, preventing Playwright from inheriting user database/auth paths or attaching to an unrelated server.
   - **Travelling Neon Focus Sweep**: Replaced heavy multi-layer box shadows with an animated 1.5px travelling neon border sweep (`@keyframes neonBorderSweep`) using double-background clipping (`padding-box, border-box`) and ambient breathing pulse (`@keyframes neonGlowPulse`), standardizing input corner radius to 3px.
   - **Dynamic Glass Toasts**: Added `--theme-surface-glass` token to `apps/web/src/lib/state/themeState.svelte.ts` and updated `ToastHost.svelte` with dynamic theme backgrounds and 4-gradient accent bars.

39. **In-Process Migration, Centralized Config & Script-Free Install (v2.2.20)**:
   - **Migrate and Embed Are Function Calls**: The install, upgrade, and runtime lifecycle modules call and await the in-process migration API. A non-zero child status cannot be discarded because the migration has no child-process boundary.
   - **`runMigration` Returns a Result, Never Exits**: When invoked as a function it returns `{ ok, missingRequired, remainingLegacy }` instead of calling `process.exit(1)`; only `main()` keeps the exit. It also restores the module-level `DB_PATH` after the call, so repeated in-process invocations do not leak a previous `options.dbPath`.
   - **Time Budget**: `src/migrate.ts` defaults the embedding pass to `1800 s` (`FIXED_MIGRATE_TIMEOUT_SECONDS`), overridable through `options.timeBudgetSeconds` or `KONOHA_MIGRATE_TIME_BUDGET`; the same value is published as the `migrate_time_budget_seconds` default. Callers wait `MIGRATION_TIMEOUT_MS` (`1800000 ms`) while installer subprocesses wait `INSTALLER_TIMEOUT_MS` / `INSTALL_BUILD_MIGRATE_TIMEOUT_MS` (`3600000 ms`).
   - **Centralized Tunables (`bin/lib/config_defaults.ts`)**: 73 documented defaults live in code, never in a shipped file. The ones that matter most: `migrate_time_budget_seconds` 1800, `install_timeout_ms` 3600000, `install_build_migrate_timeout_ms` 3600000, `git_timeout_ms` 30000, `sqlite_busy_timeout_ms` 5000, `inference_timeout_ms` 900000, `stream_timeout_ms` 300000, `url_timeout_ms` 20000, `probe_timeout_ms` 1500, `aislop_gate_timeout_ms` 180000, `live_glb_poll_timeout_ms` 15000, `notify_dedupe_ttl_ms` 180000, `mcp_orphan_parent_poll_ms` 30000, `mcp_stdio_idle_timeout_ms` 14400000, `mcp_daemon_superseded_poll_ms` 30000, `minimum_confidence` 98, `skill_top_k` 5, `skill_candidate_k` 25, `semantic_top_k` 10, `ui_port` 1404, `gateway_port` 19999, `bridge_port` 1313, `nine_router_port` 20128. The loader is dependency-free so `bin/lib/paths.ts` can consume it without the `bin/lib/paths.ts` → `bin/commands/config.ts` require cycle; `paths.ts` derives `UI_PORT`, `GATEWAY_PORT`, `BRIDGE_PORT`, `NINE_ROUTER_PORT`, `MIGRATION_TIMEOUT_MS`, and `INSTALL_BUILD_MIGRATE_TIMEOUT_MS` from it. User overrides stay in `~/.konoha/config.json`; `konoha upgrade` never writes that file.
   - **`konoha config get` Reports Provenance (`bin/commands/config.ts`)**: plain output is `value<TAB>[default|user]`, `--json` returns `{key, value, source}`. Keys backed only by code print their effective value rather than `(unset)`.
   - **Lifecycle Scripts (updated on `feat/v2.2.40` and `feat/v2.2.41`)**: In `v2.2.20` to `v2.2.36`, the package declared no install-time lifecycle script (replacing the guidance-only shim that caused `EALLOWSCRIPTS`). After `v2.2.37` to `v2.2.39` temporarily used `scripts.postinstall`, `feat/v2.2.40` removed `scripts.postinstall` again so `package.json` declares zero `preinstall`/`install`/`postinstall` hooks (`tests/test_dependency_posture.ts`). Konoha's trusted, zero-network `dist/src/postinstall_sanitize.js` (`src/postinstall_sanitize.ts#sanitizeInstalledDependencies`) strips `playwright-core/bin/reinstall_msedge_*.ps1` via custom installers (`scripts/install.sh`, `scripts/install.ps1`, which also print `Next:` guidance), runtime deploy (`src/deploy_installer.ts`), idempotent lazy CLI startup (`bin/cli.ts`), and upgrades (`bin/commands/upgrade.ts`). On `feat/v2.2.41`, both `bin/cli.ts` and `bin/commands/upgrade.ts` report sanitizer failures unconditionally to `stderr`. Runtime setup remains explicit: `konoha init --yes` for a fresh tree, `konoha upgrade` for an existing one.

40. **`image-size` CVE Remediation & Cyber-Pack Residue Purge (v2.2.20; `pptxgenjs`/`xlsx-populate`/`image-size` retired in v2.2.27)**:
   - **CVE-2025-71330 / GHSA-w3rx-r6r6-pgpr and CVE-2025-71329 / GHSA-5p2g-fcmc-qvqq** (HIGH, CVSS 8.7) were infinite loops in `image-size < 2.0.3` triggered by a crafted ICNS, JXL, or HEIF header (`pptxgenjs@4.0.1` declared `^1.2.1`, later removed when v2.2.27 replaced both third-party writers with native OOXML modules).
   - **Historical v2.2.20 to v2.2.26 fix (superseded by Item 44 in v2.2.27, `feat/v2.2.40`, and `feat/v2.2.41`)**: `package.json#overrides.image-size` pinned `>=2.0.3` and `bundleDependencies` shipped `pptxgenjs`, `xlsx-populate`, and `cfb`. In `v2.2.27`, `cfb` was removed so `bundleDependencies` became empty; `v2.2.37` to `v2.2.39` (#73) temporarily bundled patched `gpt-tokenizer@4.1.0`, and `feat/v2.2.40` retired `gpt-tokenizer` in favor of unbundled `js-tiktoken@1.0.21` while removing `bundleDependencies` and root `package.json#overrides`. On `feat/v2.2.41`, Option A restored solely `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` in root `package.json#overrides`.
   - **`pnpm pack`, not `npm pack`**: `pack:tgz` runs `pnpm pack` so `konoha-mcp-<version>.tgz` is built by the same packer that publishes; `npm pack` aborts on a pnpm-installed workspace. Zero third-party `node_modules/` directories ship inside the tarball (`tests/test_global_install.ts`, `tests/test_package_tarball_files.ts`, `tests/test_published_tarball_parity.ts`).
   - **Cyber residue**: `packages/domain/src/cyber_pack.ts` `remove()` deleted 3 hardcoded client dirs while `bin/lib/paths.ts#DEFAULT_SKILLS_DIRS` and `packages/domain/src/global_skill_sync.ts#getGlobalHarnessSkillTargets()` describe overlapping sets (`DEFAULT_SKILLS_DIRS` also carries the legacy `~/.opencode/skills`), leaving copies on disk in whichever roots the shorter list missed. Removal now iterates the deduped union of both lists plus `~/.konoha/skills` and the pack dir, and `runMigration` calls the purge after `seedSoulArchetypes`. Opted-in installs are skipped, non-cyber rows are preserved, and the database is backed up before any deletion.

41. **Supply-Chain & Dynamic-Execution Hardening (v2.2.23; updated in v2.2.27)**:
   - **`lodash` was retired with `xlsx-populate` in v2.2.27**: in v2.2.23 to v2.2.26, `patches/xlsx-populate@1.21.0.patch` replaced `require("lodash")` with `lib/lodash-lite.js` to drop `lodash.template()` (`Function` sink). In v2.2.27, native OOXML writers (`ooxml_xlsx.ts` / `ooxml_pptx.ts` / `ooxml_zip.ts`) eliminated `xlsx-populate`, `pptxgenjs`, `lodash`, and `jszip` altogether (Item 44).
   - **No browser bundles or `eval`/`vm` sinks in shipped code**: `feat/v2.2.40` retired `gpt-tokenizer@4.1.0` (and its deleted patch) in favor of pure-JS `js-tiktoken@1.0.21`, and `tests/test_dependency_posture.ts` scans `node_modules/js-tiktoken` for dynamic-execution sinks and verifies `lodash`, `gpt-tokenizer`, `pptxgenjs`, `xlsx-populate`, `jszip`, `string_decoder`, `readable-stream`, `pako`, and `image-size` are absent from the dependency graph.
   - **Generated hooks no longer compile their guardrail checker**: `command_code.ts`, `claude_code_hooks.ts`, and `pi_blocker_template.ts` embed `const checkCommandGuardrails = function checkCommandGuardrails(command) {...}` verbatim, no `Function()` constructor. `tests/test_no_dynamic_execution.ts` scans every runtime file for `eval(`/`new Function(`/`Function('…')`/`node:vm`, then executes the generated hooks.
   - **Presentation image ingress is a buffer, not a path**: `addInlineImage(slide, buffer)` in `src/workflow/tokubetsu-scribe/doc_engine_presentation.ts` checks PNG magic bytes and emits a base64 data URI, and `ooxml_pptx.ts` rejects any non-PNG media payload (`tests/test_document_engine_security.ts`, `tests/test_native_ooxml_writers.ts`).
   - **`sanitizeFormula()` closed both DDE spellings**: `REGISTER[.(]`, `DDE(`, and any `|` outside a quoted string literal are rejected before spreadsheet serialization (`=cmd|' /C calc'!A0` fails while `Sheet2!A1` and `="a|b"` pass).
   - **Releases install from the lockfile, and security-critical/patched deps are pinned exactly**: `.github/workflows/publish.yml` installs with `--frozen-lockfile`, and `docx`, `js-tiktoken`, `playwright`, and `hash-wasm` use exact version pins in `package.json`. `tests/test_dependency_posture.ts` checks the pins, frozen install, zero lifecycle scripts, zero `bundleDependencies`, the single Option A root override (`"globalthis": "npm:@socketregistry/globalthis@1.0.9"`, matching `pnpm-workspace.yaml#overrides` on `feat/v2.2.41`), and `onnxruntime-node` `allowBuilds: false`. Because `npm` and `pnpm` ignore `overrides` inside installed dependency manifests for downstream consumers, downstream apps scanning their own lockfile must add the override to their own root manifest.
   - **License attribution covers the whole redistributed closure (zero bundled packages)**: `v2.2.27` cleared `bundleDependencies`, `v2.2.37` to `v2.2.39` (#73) temporarily bundled `gpt-tokenizer@4.1.0`, and `feat/v2.2.40` returned `bundleDependencies` to empty by replacing `gpt-tokenizer` with standard `MIT` dependency `js-tiktoken@1.0.21`. `NOTICE` states zero third-party packages are redistributed inside the tarball, enforced by `tests/test_package_tarball_files.ts` and `tests/test_tarball_copyleft_scan.ts`.
   - **Socket suppressions narrowed (`socket.yml`)**: `usesEval` is no longer suppressed, and `pnpm-lock.yaml` / `patches/**` are no longer in `projectIgnorePaths`, so dependency and patch changes are audited. `envVars`, `urlStrings`, `networkAccess`, `gptSecurity`, `gptAnomaly`, and `newAuthor` remain suppressed because they describe Konoha's documented contract rather than defects. Suppressing an alert is not a fix; it is a written statement that the capability is intended.


42. **Guardrail Denial Becomes a Human Decision (v2.2.23)**:
   - **A hook cannot ask, so the prompt lives beside it**: every harness runs `PreToolUse` non-interactively and expects one JSON answer, so `scripts/konoha_project_mcp_guard.ts` keeps that contract and exposes the interactive path behind `--hitl` (`src/guardrail_hitl.ts`). With `--hitl` and no controlling terminal the run fails closed; briefing on stderr, exit `2`, nothing recorded, which is the path a hook, a pipeline, or CI takes.
   - **The menu reads the terminal, not stdin**: the denial payload arrives on stdin, so stdin is a pipe whenever `--hitl` runs in a pipeline and a pipe cannot answer a prompt. `askHitlDecision` therefore prompts on the controlling terminal (`/dev/tty`, or `CONIN$`/`CONOUT$` on Windows) and ends those streams rather than closing their descriptors, because a raw close under a pending write emits `EBADF` and kills the process after the answer. `KONOHA_GUARD_NO_TTY=1` forces the no-terminal branch so a script can reach it deterministically; the override can only force a block, never an allow.
   - **Every denial names the route that satisfies it, or says there is none**: `describeGuardrailRemediation(code)` maps all eleven denial codes to the Konoha alternative (`read_file_range`, `code_search`, `find_files_clean`, `get_file_structure`, an `rtk` prefix, a delegated edit) and states outright when a rule has no alternative, so an agent ends the retry loop in one step instead of re-issuing the blocked call.
   - **The menu is three-way and honest**: block and try another way, accept with risk, or cancel (treated as block). EOF and a missing TTY resolve to block; accepting requires a written justification of at least 8 characters and never happens on a default.
   - **An accepted risk is narrow by construction**: `_exceptionCovers` matches one denial code and one tool, not the target path:`_extractTargetPath` returns a grep call's `pattern` before its `path`, so path equality rejected the very call the human had just approved. Accepting `KONOHA_MCP_REQUIRED_READ` for `Read` leaves `Glob` and `Grep` denied.
   - **Time-limited, revocable, and audited**: 30-minute default TTL pruned on read, clamped to `MAX_EXCEPTION_TTL_MS` (one hour) on write and on read so neither `--ttl-minutes` nor a hand-edited `expires_at` can mint a permanent bypass; `--revoke-exceptions` and `--list-exceptions` for the operator; and an append-only `.konoha/guardrail-audit.jsonl` recording who accepted what, why, and when. Both files are gitignored: a risk acceptance is a decision about one checkout on one machine.
   - **The store cannot be minted by the agent it gates**: the exception file *is* the bypass, so the write-tool branch and the `rtk` shell branch both deny `GUARDRAIL_STATE_WRITE_DENIED` when a call names `guardrail-exceptions.json` or `guardrail-audit.jsonl`, and `NON_ACCEPTABLE_CODES` (secrets, shell violations, the store itself, retired IPC) is refused by the menu, by `recordGuardrailException`, and by `evaluateProjectMcpGuardrail` even when a matching entry is written into the store by hand.
   - **The deployed copy resolves `src/` by search, not by relative path**: the CLI that ships is `.agents/plugins/konoha-mcp-guard/scripts/konoha_project_mcp_guard.ts`, and that directory has no `src/` sibling, so a bare `require('../src/guardrail_hitl')` threw. Because `_runHitl` is `async`, the throw became a rejected promise and the entry point's catch set `exitCode = 2` (the same code a denial returns) with only `Cannot find module …` on stderr, so no briefing, no named alternative, and no menu. Both modules now resolve through one `_resolveSrcModule(relativePath)` candidate list walking up from `__dirname` and `cwd`, and test 6 runs the copied CLI under `--hitl` to assert the briefing itself.
   - **Drawio page 19 is the editable source** for the flow, projected to `assets/konoha-flow-19-guardrail-denial-human-in-the-loop-resolution.webp`; `docs/SECURITY.md` Section 14 carries the Mermaid companion and the denial-code table.

43. **CI Test Timeout Is Fixed at 3600 s (Do Not Change)**:
   - `KONOHA_TEST_TIMEOUT` and `KONOHA_SHARD_TIMEOUT` are `3600000` ms in five places:`.github/workflows/cross-platform.yml` (env, with `timeout-minutes: 60` on the shard step and a `90` job ceiling), `scripts/sandbox.ts`, `scripts/windows-ci.ps1`, and `tests/run_all.ts`'s `parsePositiveTimeoutMs` fallback, plus `DEFAULT_TEST_TIMEOUT_MS` in `tests/helpers/shard_timeout.ts`. They are deliberately generous: a shard runs a full cross-platform suite and must not be killed mid-suite.
   - `tests/test_test_sharding.ts` asserts every one of those sites, and `tests/test_sandbox_runtime.ts` asserts the container defaults. **If either fails on a timeout assertion, the timeout was changed; revert it.** Editing the assertion to match a new number converts a guard into a rubber stamp.
   - A slow suite is fixed by making the suite faster or by sharding it, never by moving this number. Raising it hides a regression behind a longer wait; lowering it kills healthy suites under CI load.
   - **Fixed Runtime Operation Timeouts (Do Not Change)**: Embed (`1800 s` / `1_800_000 ms`), Migrate (`1800 s` / `1_800_000 ms`), and Installer (`3600 s` / `3_600_000 ms`) timeouts are fixed in `packages/primitives/src/timeout_constants.ts` and must never be changed (`tests/test_fixed_operation_timeouts.ts`). See Rule 53.

44. **Native OOXML Writers & Self-Contained Runtime Mirror (v2.2.27)**:
   - **Zero-dependency OOXML primitives**: `packages/domain/src/workflow/tokubetsu-scribe/ooxml_zip.ts` emits OPC ZIP packages with `node:zlib#deflateRawSync` and a local CRC-32 table. `ooxml_xlsx.ts` writes SpreadsheetML workbooks (sheets, cells, formulas, styles, merged cells, frozen panes, auto-filters, widths) and `ooxml_pptx.ts` writes 16:9 PresentationML decks (shapes, text runs, tables, base64 inline PNG images), retiring `pptxgenjs`, `xlsx-populate`, and their patches. `tests/test_native_ooxml_writers.ts` inspects generated ZIP entries and runs LibreOffice conversion when present.
   - **Derived workspace mirrors**: `src/deploy_installer.ts#resolveWorkspaceMirrorTargets` discovers all `packages/*` and `apps/*` directories with `package.json` and `dist` or `src` (excluding `apps/web`), preventing new workspace packages from missing `~/.konoha` runtime sync.
   - **Self-contained `dist/bin` guard**: `bin/lib/upgrade_verify.ts#assertRuntimeImportsSelfContained` fails closed during deploy or upgrade if any compiled file under `dist/bin` requires a path escaping `dist/` (`tests/test_runtime_bundle_isolation.ts`).
   - **Runtime MCP boot gate**: a version string cannot see a missing workspace package, so `bin/lib/runtime_boot_probe.ts#probeRuntimeMcpBoot` spawns `<runtime>/dist/src/file_tools_mcp.js` over stdio with `initialize` + `tools/list` (15s `SIGKILL`-bounded, no orphan child) and `runForcedRuntimeSync` fails the upgrade when it cannot boot or returns fewer than 4 tools. This is the regression gate for `Cannot find module '@konoha/motion'` (issue #41) and for a runtime whose entrypoint is missing.

45. **Opt-In Runtime Generative UI (`kui-1`, v2.2.28)**:
   - **Independent runtime DSL alongside build-time specs**: `src/mcp/generative_ui/` (`dsl.ts`, `index.ts`, `renderer.ts`, `renderer_html.ts`, `router_stream.ts`, `schema.ts`, `tokens.ts`) streams newline-delimited JSON component frames (`meta`, 10 primitives, `done`) while keeping `build_from_text` and `build_from_source` unchanged (`docs/architecture/GENERATIVE-UI-DSL.md`).
   - **Validation, routing, and 4-framework parity**: every chunk passes Zod schema validation plus XSS (`XSS_PAYLOAD`) and safe URL scheme checks (`DISALLOWED_URL`), inference streams progressively via `onProgress.contentDelta` strictly through `src/mcp/three_asset/model_router.ts` (no OpenUI or Thesys gateways), and `GENERATIVE_UI_TARGETS` renders `nextjs`, `sveltekit`, `nuxt`, and `angular` output with per-framework Phosphor icon packages (`@phosphor-icons/{react,svelte,vue,web}`), glassmorphic tokens, root/child `list`/`table`/`button[action]` rendering parity, `JSON.stringify` CSS literal emission + `escapeStyleTagContent` `</style` escaping + `sanitizeKuiNodeUrls` defense-in-depth URL allowlisting in `renderer.ts`/`renderer_html.ts`, and `resolveSafeComponentName` fallback to `KonohaGenerativeView` (`tests/test_generative_ui_stream.ts`).

46. **Yamanaka 2D/3D Refinements & Asset Handoff Manifest (v2.2.28)**:
   - **Handoff metadata extraction**: `src/mcp/three_asset/asset_handoff.ts` (`writeAssetHandoffManifest`) emits `manifest.json` (`1.0.0`) containing GLB scale, bounds, geometry metrics, and PBR materials for promoted 3D assets, alongside geometry, CSG, relief, SVG extrusion, headless Forma 3D workflow graph, and `studio3d` shader/viewport refinements (`apps/web/src/lib/features/studio3d/{ThreeViewportScene.svelte,animeStudioShaders.ts}`).
   - **Release gate posture**: `tests/test_yamanaka_asset_handoff.ts` and `tests/test_yamanaka_forma_pipeline.ts` validate handoff manifests and headless Forma 3D materials/renders offline, while `tests/run_all.ts` keeps all `test_yamanaka_*.ts` suites withheld via `UNRELEASED_PREFIXES` and Yamanaka excluded from automated QA.

47. **Chunin Gap-Driven Deep Research & External Skill Import (v2.2.28)**:
   - **Gap-driven research and cited synthesis**: `src/mcp/chunin_research_loop.ts` (221 lines, `breadth` 1..5, `depth` 1..3, `nextBreadth = ceil(breadth/2)`, `includeReport`, `maxClaims`, non-swallowed `errors`), `src/mcp/chunin_research_gaps.ts` (`identifyGaps`, `buildGapQuery`, `buildGapQueries`, `contentWords`, `>= 60%` coverage check), and `src/mcp/chunin_research_report.ts` (`renderResearchReport`, `citedIndices`) tie every claim citation directly to collected URLs (`tests/test_chunin_deep_research_report.ts`). Known wiring gap: `src/mcp/chunin_knowledge.ts` only re-exports `runDeepResearchLoop`, while the live MCP `chunin` tool still routes through `runNodeSkillTool` in `src/file_tools_router.ts`, so `includeReport` has no MCP caller yet.
   - **External skill importer**: `src/workflow/skill_import_installer.ts` (`importExternalSkill`), `src/workflow/skill_import_layouts.ts`, and `bin/commands/skill.ts` (`konoha skill import <path|url> [skill-name]`) detect `repo-skills`, `claude-skills`, `hermes-skills` (`~/.hermes/skills/<name>`), and `single-skill` layouts, normalize them into staging, and enforce Guardian scanning before activation (`tests/test_external_skill_install.ts`).

48. **6-Harness Interactive Enforcement & Stop/Settle Gate (v2.2.29)**:
   - **Parent write locking and settle gating**: interactive `/konoha` sessions persist state to `~/.konoha/runtime/active_sessions.json` so `PreToolUse`, `tool_call`, and `tool.execute.before` block parent inline writes while `spawn_pending` is active (exempting active `Agent`/`Task`/subagent children), and `Stop` / `session_stop` / `agent_before_settle` enforce Gate 2 completion across harnesses (`tests/test_ownership_and_hook_scoping.ts`, `tests/test_opencode_lazy_tool_surface.ts`).
   - **Jonin skill preview recovery**: `fetchSkillPreview` (`260` chars, frontmatter stripped) and `_loadSkillsContent` (`320`-char previews) keep `jonin-skill` guidance inside bounded `buildFromText` payloads (`tests/test_build_spec_framework_parity.ts`).

49. **Self-Upgrade Owning-PM Resolution, Neutral CWD & Tarball Hardening (v2.2.30)**:
   - **Neutral workspace isolation and cooldown bypass**: `bin/lib/upgrade_pm.ts` (`resolveNeutralPmCwd`, `buildPmSpawnEnv`) runs global package managers (`npm`, `pnpm`, `yarn`) from `os.tmpdir()` (falling back to `os.homedir()`), clears caller workspace `INIT_CWD`/`npm_config_local_prefix`/`npm_lifecycle_*` env vars so local project configs and `engines` metadata cannot derail a global self-upgrade, sets `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` and `npm_config_min_release_age=0` / `npm_config_minimum_release_age=0`, and syncs Windows `Path`/`PATH` while validating discovered `pnpm` global bin dirs against shell metacharacters and non-absolute paths.
   - **Owning-PM ordering & 3-stage `.tgz` / tag fallbacks**: `bin/commands/upgrade.ts` (`executePackageInstall`) orders `npm`/`pnpm`/`yarn` with the owning package manager first (`detectOwningPackageManager`), running Stage 1 across candidate PMs on `konoha-mcp@<version>` (with `--ignore-scripts` and `pnpm` bin-dir retries), Stage 2 across candidate PMs on a validated direct npm registry `.tgz` URL (`buildRegistryTarballUrl`, rejecting non-`.tgz`, `%`, and unsafe URL schemes/hosts), and Stage 3 across candidate PMs on `github:andycungkrinx91/konoha#<tag>` (`safeGitTag`, e.g. `#v2.2.30`), with `bin/lib/upgrade_registry.ts` validating strict semver tags and `http:`/`https:` registry URLs (`tests/test_upgrade_failure_reporting.ts`). In `v2.2.44` (Issue #98, `bin/lib/upgrade_pm_roots.ts`), Yarn Classic v1 resolves global installs via `yarn global dir` + `node_modules` and runs `yarn cache clean`, whereas Yarn Berry v2+ skips `yarn global dir` and runs `yarn cache clean --all`; `YARN_GLOBAL_FOLDER` / `npm_config_global_folder` supply root hints, and post-upgrade verification prefers `installedPm` via `pickGlobalPackageCandidate` (`tests/test_upgrade_yarn_global_root.ts`).

50. **Telegram Two-Way Recovery, LangChain Specialist Chains, Planner Guard & Headless Forma Yamanaka (v2.2.31)**:
   - **Telegram boot lifecycle, foreground CLI & client-aware dispatch**: `packages/adapters/src/http/web_server.ts` (`startTelegramBackgroundRuntime`) restores boot-time registration of `telegram/notifier`, `poller.startPoller()`, and `queueWorker.startWorker({ unref: true })` (respecting `KONOHA_DISABLE_TELEGRAM_POLLER=1`, shutting down cleanly in `instance.stop()`); `bin/commands/{telegram,queue}.ts` stay alive in foreground until `SIGINT`/`SIGTERM`; `packages/adapters/src/telegram/{config,poller,poller_gates}.ts` add empty-table upsert (`INSERT ... ON CONFLICT(id) DO UPDATE`), masked token preservation, HTTP 409 `deleteWebhook` recovery, poison-update retry caps (`MAX_UPDATE_RETRIES = 3`), and pending custom HITL text replies (`hitl:custom:<taskId>`); `packages/domain/src/queue/worker.ts` (`resolveClientCliInvocation`) dispatches to the active `/session` client CLI instead of hardcoding `agy` (`tests/test_telegram_integration.ts`).
   - **LangGraph dispatch + `@langchain/core` specialist chains + Planner Phase guard**: `src/mcp/langgraph/agent_chains.ts` runs real `@langchain/core` (`RunnableSequence`, `RunnableLambda`, `PromptTemplate`) pipelines (`intake_normalize -> specialist_execute -> gate_verify`) inside all 8 specialist graphs (`kage`, `akatsuki`, `anbu`, `jonin`, `genin`, `chunin`, `tokubetsu_jonin`, `yamanaka`); `src/mcp/gate1_plan_compiler.ts` (`workspacePlanMatchesPrompt`, `extractPromptRequirementClauses`) prevents unrelated workspace `PLAN.md` hijacking and preserves every prompt clause; `src/mcp/gate1_refinement_router.ts` always invalidates stale `status.plan`/`status.tasks` on refinement; `src/mcp/workflow_sannin_routing.ts` decomposes explicit multi-agent debugging/creative prompts cleanly (`tests/test_agent_langgraph_workflows.ts`).
   - **Yamanaka headless Forma 3D & unlocked pure-script 2D/3D studio (zero Blender)**: `src/workflow/yamanaka/graph.ts` uses headless Forma 3D `nodeRefineForma` (`forma_3d_headless` / `forma_3d_three_fallback`, SQLite CHECK-compatible storage mapping in `db_3d_schema.ts` & `db_3d_promotion.ts`), all legacy `blender_*` modules/workers/tests are removed, `src/doctor_3d.ts` reports 3 headless Forma rows, and `src/workflow/yamanaka/creative_studio.ts` + `/api/v1/yamanaka/creative/*` + `PureScriptStudioCard.svelte` + `konoha yamanaka --output-type` + `konoha.yamanaka` unlock 4 pure-script creative targets (`2d_image`, `2d_video`, `3d_image`, `3d_video`) across 7 cinematic art profiles with 256 KB SVG fidelity (`tests/test_yamanaka_forma_pipeline.ts`, `tests/test_yamanaka_web_api.ts`).

51. **ONNX Compute & Hardened Hybrid Memory/Retrieval Engine (v2.2.32, updated v2.2.37 #74)**:
   - **Runtime-only ONNX EP discovery, CPU fallback & decoupled timeouts**: Install-time `nvidia-smi` / CUDA NuGet probing was retired in `v2.2.37` (#74); `ONNXRUNTIME_NODE_INSTALL=skip` only suppresses install-time CUDA NuGet downloads across `bin/lib/upgrade_pm.ts`, `bin/commands/upgrade.ts`, `src/deploy_installer.ts`, `bin/commands/doctor_runtime.ts`, and `scripts/install.{sh,ps1}`, while `packages/kernel/src/vector_pipeline.ts` auto-selects existing runtime Execution Providers with deterministic CPU fallback, backed by fixed `3600s` (`3600000` ms) installer/fetch timeouts (`FIXED_INSTALLER_TIMEOUT_MS`) and `1800s` migrate/embed timeouts (`tests/test_onnx_provider_selection.ts`, `tests/test_onnx_compute_install.ts`, `tests/test_install_migrate.ts`, `tests/test_fixed_operation_timeouts.ts`).
   - **Hybrid FTS5 + Granite vector recall, live reranking & Zero Lost-in-the-Middle**: `packages/domain/src/memory_brain.ts` fixes FTS5 `MATCH ?` placeholder binding and `rowid` joins (supporting hyphenated agents like `tokubetsu-jonin`), filters stopwords, and returns `[]` on unmatched specific queries; `packages/kernel/src/vector_pipeline.ts` attaches `index` on `rerank()` outputs and prevents ONNX disposal thrashing; `packages/domain/src/memory_brain_semantic.ts` fuses expanded lexical + lazily backfilled cosine vector results via RRF + cross-encoder reranking; `packages/domain/src/persona_memory_soul.ts` orders prompt memories with U-curve `orderForZeroLostInTheMiddle()` + provenance badges; and `packages/adapters/src/bridge/request_budget.ts` preserves all leading `system` prompts, initial `user` goal, and atomic `assistant(tool_calls)` + `tool` pairs during compaction (`tests/test_memory_retrieval_hardening.ts`).

52. **Zero-Leakage Credential Vault & Always-On 8-Client Secret Perimeter (v2.2.33)**:
   - **Schema `v12` (`56` base / `40` declared tables), `enc:v3:` AAD & 3-tier key provider**: `packages/contracts/src/vault.types.ts` defines runtime-free vault DTOs across all 7 credential kinds (`ak_sk`, `ssh_key`, `token`, `api_key`, `username_password`, `kubeconfig`, `secret`). `packages/kernel/src/{crypto_vault_v3.ts,crypto_vault.ts}` adds `enc:v3:` HKDF-SHA256 + AES-256-GCM AAD encryption binding `(name, kind, key_version)` with `Buffer.fill(0)` hygiene (`zeroBuffer`/`zeroBuffers`) and fail-closed missing-key detection on `vault_credentials`. `packages/kernel/src/vault_key_provider.ts` provides `passphrase` (scrypt RAM KEK + unref'd TTL auto-lock + `0600` HMAC verifier), `os_keychain` (macOS `security`, Linux `secret-tool`, Windows DPAPI via `execFileSync` with `shell: false`), and `sidecar` fallback. `packages/kernel/src/{vault_schema_ddl.ts,vault_store.ts}` manages `vault_credentials`, `vault_policies`, and `vault_audit` with atomic transactional rekeying (`rekeyVaultCredentials`) and redacted audit logging.
   - **Zero-exposure broker & policy engine**: `packages/domain/src/vault/{broker.ts,policy.ts,injectors.ts,http_injector.ts,ssrf.ts,env.ts}` enforces pre-decryption host/tool/command policy and HITL gates, blocks SSRF targets (`ssrf.ts`), injects SSH/kubeconfig material into ephemeral `0600` files or scrubbed child environments wiped in `finally`, and runs two-way exact secret scrubbing (`scrubExactSecrets` covering raw, URL-encoded, Base64/Base64URL, hex, and multiline PEM variants) on stdout/stderr before returning to MCP callers (`vault_list`, `vault_run`).
   - **Human-only surfaces & 8-client Tier A hooks**: `bin/commands/{vault.ts,vault_tui.ts}` rejects CLI argv secret flags (`--secret`, `--password`, `-p`, etc.) and gates `view --reveal` behind a 7-gate anti-exfiltration lock (TTY, no `--json`, no CI/agent env, no active workflow session, explicit alias re-type, and passphrase re-check). `packages/adapters/src/http/web/controllers/{vault_controller.ts,vault_hitl_queue.ts}` serves `/api/v1/vault/*` and SSE (`vault_updated`, `vault_hitl_pending`, `vault_hitl_resolved`) exclusively to live browser cookie + CSRF sessions (rejecting `.session_token`-only auth with `403`), paired with the Svelte 5 `/vault` console and global HITL toast (`apps/web/src/lib/features/vault/`). Always-on Tier A secret hooks cover all 8/8 clients, including Codex `hooks.json` and `konoha-vault.rules`.

53. **Fixed Operation Timeouts (Embed 1800 s, Migrate 1800 s, Installer 3600 s; Do Not Change) & Corrupt DB Recovery (v2.2.33)**:
   - **Single-source timeout constants & recovery guidance**: `packages/primitives/src/timeout_constants.ts` defines Embed (`1800 s` / `1_800_000 ms`), Migrate (`1800 s` / `1_800_000 ms`), and Installer (`3600 s` / `3_600_000 ms`) timeouts plus `isTimeoutError()` and `formatOperationTimeoutHandling()`. These fixed ceilings must never be changed (`tests/test_fixed_operation_timeouts.ts`). `code_index` / `indexer.ts`, `vector_backfill.ts`, `migrate.ts` / `bin/commands/{migrate,init,init_migration}.ts`, `deploy_installer.ts`, `forma_installer.ts`, `rtk_installer.ts`, `bin/lib/upgrade_pm.ts`, and `bin/commands/upgrade.ts` read directly from these constants and emit actionable recovery instructions on timeout.
   - **Non-destructive `SQLITE_NOTADB` recovery**: `packages/kernel/src/db.ts` (`_migrateLegacySkillsDb`) checks the 16-byte `SQLite format 3\0` header and 100-byte size floor before copying legacy `skills.db`. `bin/lib/install_lifecycle.ts`, `packages/domain/src/migrate.ts`, `bin/commands/migrate.ts`, and `bin/commands/doctor_services.ts` invoke `dbRecovery.autoRecoverIfNeeded()` on corrupt DB detection, fail closed with `SQLITE_NOTADB` recovery hints (never deleting `konoha.db` or `.vault_*` sidecars) when no verified backup exists, and never report `'HEALTHY'` when `konoha.db` is unreadable (`tests/test_migrate_db_recovery.ts`).

54. **Code Intelligence Repository Isolation & Async LSP Root Anchoring (Issue #65, v2.2.34)**:
   - **Repository identity across search, symbol, context & related (`packages/domain/src/code_intel/{query,provenance,vector_cache,related,tools}.ts`)**: Unscoped `code_search` / `code_search_async` (FTS5 `_queryFtsChunks`, degraded LIKE `_queryLikeChunks`, and `vector_cache.ts` `VectorSlabMeta` / `_scorePagedRow`), `code_symbol` (`findSymbol` and `_buildSymbolImpactSummary`), `code_context` (`getContext`), and `code_related` (`related` / `relatedAsync` anchor metadata) propagate `root` (`rootPath`) and `root_hash` (`rootHash`) on every returned record while keeping explicit-`root` queries strictly scoped. `findSymbol` computes `ambiguous` across distinct indexed files/roots (`file:${file_id}` / `${root_hash}:${rel_path}`), so identical relative paths in separate repositories are never collapsed into a single definition.
   - **Strict `root_hash` BFS boundary isolation & LSP anchoring (`impact.ts`, `tools.ts`)**: `impact()` seeds each `FrontierTarget` (`{ name, rootHash, rootPath }`) per indexed root, filters both `refsStmt` and `edgeStmt` with `root_hash = ?`, and keys `visited` (`${rootHash}\0${symbolName}`) and `seenSites` (`${rootHash}\0${relPath}\0${line}`) by `rootHash` so same-named intermediate symbols never leak across repositories. `_resolveRootForLsp` (`_resolveAnchoredRootPath` in `tools.ts`) anchors `code_symbol_async`, `code_impact_async`, `code_context_async`, and `code_related_async` to the exact `rootHash` / `rootPath` of the chosen result before any `relPath` fallback, filtering `enrichSymbol` inputs to `targetRootHash` and deduplicating LSP references by `${rootHash}:${path}:${line}` (`tests/test_code_intel_isolation.ts`).

55. **Mandatory Severity-Based Bug Triage in Konoha Maintenance (Issue #66, v2.2.35)**:
   - **Deterministic severity classification & 7-field evidence schema (`.agents/dev-skills/konoha-maintenance/SKILL.md`, `references/triage.md`)**: Every verified bug found during implementation, code review, manual QA, full regression (`tests/run_all.ts`), or cross-platform CI receives `P0 — Critical`, `P1 — High`, `P2 — Medium`, `P3 — Low`, or `Needs Investigation` (never silently dropped or downgraded for convenience), backed by all 7 evidence fields (affected subsystem/capability, concise description/impact, reproduction steps + observed vs. expected behavior, logs/test output/stack trace, reproducibility + safe workaround check, proposed priority + reason, regression-test recommendation + acceptance criteria) and zero unverified speculative bug claims.
   - **Scope-control & repo-only isolation (`tests/test_maintenance_skill_contract.ts`, `tests/test_dev_skill_routing.ts`)**: Active `P0`/`P1` defects block acceptance until resolved and regression-tested, unrelated `P0`/`P1` defects escalate separately without expanding the active feature PR, `P2`/`P3` items track in backlog issues, regression/CI/release gates stay intact, fixes stay surgical without opportunistic rewrites of working code, and `.agents/dev-skills/konoha-maintenance/` stays excluded from `src/templates/skills/`, `.agents/skills/`, and `packages/skills/`.

56. **Gate 1 Prompt/PLAN.md Integrity, AST Source-Level Layer Guard & Socket Audit (Issues #67 & #70, v2.2.36)**:
   - **Deterministic Gate 1 `PLAN.md` ownership (`src/mcp/{workspace_plan,gate1_plan_compiler,gate_payload,workflow_gates}.ts`, `src/mcp/langgraph/nodes/todo.ts`)**: Managed `<!-- KONOHA-GATE1-PLAN -->` files record `Task ID` and `Prompt Hash` (SHA-256). `ensureCompiledGate1Plan`, `resolveGate1Plan`, and `todoNode` reject unmarked user-authored `PLAN.md` files and prior-task managed plans whenever `status.prompt` is present; zero repo/GitHub/language heuristics. `writeWorkspacePlanFile` / `buildGate1Prompt` overwrite prior managed plans with the active task and preserve unmarked user-authored files untouched while returning `workspace_plan_path: null` (`tests/test_gate1_workspace_plan_md.ts`).
   - **TypeScript compiler-API workspace source boundary enforcement (`scripts/check_workspace_source_boundaries.ts`, `scripts/workspace_source_exceptions.ts`, `scripts/check_layers.ts`)**: Complements legacy `src/` and manifest checks by parsing `packages/*/src/**` and `apps/*/src/**` (`385` files, `1,423` edges, `171` cross-package edges) via the TypeScript AST (zero regex parsing). Detects static/side-effect/type-only imports, re-exports, `import = require()`, `import()` type nodes, static `require()`/`import()`, `tsconfig` path aliases, and barrel chains; reports undeclared cross-package dependencies separately from forbidden ADR-0001 directions; fails `--enforce` on unexempted dynamic/unresolved/unclassified/forbidden/undeclared edges; protects `35` exact-expression legacy host-loader/facade sites with zero wildcard allowlists (`tests/test_workspace_source_boundaries.ts`).
   - **Socket.dev `v2.2.35` investigation (`docs/SecurityCompliance/socket_investigation_2.2.35_2026-12-15.md`)**: Byte-level published npm tarball audit (`konoha-mcp-2.2.34.tgz` vs `konoha-mcp-2.2.35.tgz`) confirming zero code/dependency/policy/provenance delta, documenting the pnpm-vs-npm consumer gap (`72` overrides, `allowBuilds`, and `3` `patchedDependencies` in `pnpm-workspace.yaml` are ignored by `npm install -g`), and honestly recording Cloudflare HTTP 403 limits on unauthenticated Socket queries.

57. **Svelte Source-Boundary Checks, Published Dependency Parity, Runtime-Only ONNX EP Discovery & Pre-Gate-1 `PLAN.md` Lifecycle (Issues #72, #73, #74, #75, v2.2.37)**:
   - **Svelte `<script>` AST source-boundary enforcement (#72, `scripts/check_workspace_source_boundaries.ts`, `scripts/check_layers.ts`)**: Extends workspace source-boundary scanning to `.svelte` files under `apps/web/src` (`147` `.svelte` + `385` `.ts` = `532` files) using `svelte/compiler` (`parse(..., { modern: true })`) with accurate 1-based line/column offsets and `package.json#imports` (`#lib/*`) resolution (`tests/test_workspace_source_boundaries.ts`).
   - **Workspace vs published-consumer dependency controls (#73, updated on `feat/v2.2.40` and `feat/v2.2.41` in `package.json`, `src/postinstall_sanitize.ts`, `src/deploy_installer.ts`, `bin/cli.ts`, `bin/commands/upgrade.ts`)**: `feat/v2.2.40` replaces `gpt-tokenizer@4.1.0` (and its `v2.2.37` `bundleDependencies` entry) with unbundled pure-JS `js-tiktoken@1.0.21`, removes `package.json#scripts.postinstall` and root `package.json#overrides`, runs zero-network `postinstall_sanitize` (`sanitizeInstalledDependencies()`) via `scripts/install.{sh,ps1}`, `src/deploy_installer.ts`, idempotent lazy `bin/cli.ts` startup, and `bin/commands/upgrade.ts` to strip `playwright-core/bin/reinstall_msedge_*.ps1` across both `npm` and `pnpm`, keeps `picomatch` strictly dev-only in `apps/web`, and enforces `ONNXRUNTIME_NODE_INSTALL=skip` across install/upgrade/deploy paths. On `feat/v2.2.41`, Option A restores solely `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` in `package.json#overrides` (aligned with `pnpm-workspace.yaml#overrides`), reports sanitizer failures unconditionally to `stderr` in `bin/commands/upgrade.ts` (matching `bin/cli.ts`), and prints `Next:` guidance in `scripts/install.{sh,ps1}` (`tests/test_published_tarball_parity.ts`, `tests/test_dependency_posture.ts`, `docs/SecurityCompliance/socket_remediation_2.2.40_2026-12-19.md`).
   - **Runtime-only ONNX EP discovery + CPU fallback vs install-time skip (#74, `packages/kernel/src/vector_pipeline.ts`)**: Retires install-time CUDA NuGet downloads (`ONNXRUNTIME_NODE_INSTALL=skip` only suppresses install-time NuGet downloads, never runtime EP discovery). On first semantic inference, `_discoverSupportedDevices`, `_buildExecutionProviderCandidates`, and `_probeInitializedModel` probe exposed Execution Providers, verify session init + representative inference for both embedding and reranking, cache the verified provider, fall back deterministically to CPU, and expose `ExecutionProviderStatus` diagnostics via `getRuntimeStatus()` (`tests/test_onnx_provider_selection.ts`).
   - **Pre-Gate-1 progressive `PLAN.md` & post-Gate-2 cleanup (#75, `src/mcp/langgraph/nodes/{classify,brief,plan,complete}.ts`, `src/mcp/gate1_plan_compiler.ts`, `src/mcp/workflow_common.ts`, `src/client_detection.ts`)**: Enforces `Triage -> Exploration -> Brief -> progressive PLAN.md -> Gate 1 -> Approval -> TODO checklist -> Sannin delegation -> Execution`, enriches managed `PLAN.md` progressively before Gate 1, freezes the approved plan before deriving TODOs, and cleans managed `PLAN.md`, task-scoped TODO artifacts, and active-session registry entries via `cleanupCompletedTaskArtifacts()` on Gate 2 completion (`tests/test_issue75_plan_lifecycle_and_cleanup.ts`).

58. **Fail-Closed Cross-Client Credential Redaction & Native CVE Intelligence Subsystem (Issues #105 & #102, v2.2.45)**:
   - **Shared fail-closed sanitizer & session quarantine (#105, `packages/primitives/src/result_sanitizer*.ts`, `packages/kernel/src/{leak_latch,leak_scanner,client_redaction_capabilities}.ts`, `bin/commands/leak_check.ts`)**: Pure zero-dependency sanitizer redacts string, structured object/array, sibling key/value, and nested/escaped JSON secrets across every Konoha MCP tool result (`src/mcp/protocol.ts`), subagent output (`src/mcp/subagent_spawner.ts`, `src/mcp/subagent_output.ts`), and disk write boundary, emitting keyed HMAC-SHA256 metadata-only findings (`{ type, count, timestamp, fingerprint }`). Installs PostToolUse/`tool_result` hooks across all 8 harnesses with explicit per-client capability limits (`Cursor` MCP-only; `Command Code` advisory-only) and exposes `konoha leak-check`.
   - **Additive schema `v13` Native CVE Intelligence (#102, `packages/kernel/src/cve_schema_ddl.ts`, `packages/domain/src/cve/*`, `bin/commands/cve.ts`, `src/mcp/cve_tools.ts`, `packages/adapters/src/http/web/controllers/cve_controller.ts`, `apps/web/src/routes/cve/+page.svelte`)**: Adds 10 isolated `cve_*` tables (`71` base / `50` declared tables), 5-source ingestion (`cve_v5`, `nvd`, `cisa_kev`, `first_epss`, `osv`), isolated FTS5/vector hybrid indexing with CPU fallback, `konoha cve` CLI, the 61st canonical MCP tool `cve_lookup`, authenticated `/api/v1/cve/*` Web routes, and the SvelteKit `/cve` page + Dashboard status card.

---

Konoha coordinates all software development through an autonomous, state-driven 8-phase orchestration pipeline governed by `src/mcp/workflow.ts` and backed by the native SDLC task engine in `src/workflow/kage-reviewer/sdlc_manager.ts` (visualized in Draw.io diagram [Page 11: Kage Pre-Delivery Reviewer Workflow Gate](diagrams/README.md#manifest)):

```mermaid
---
title: 8-Phase Multi-Agent SDLC Orchestration Workflow
config:
  theme: base
  themeVariables:
    darkMode: false
    background: '#ffffff'
    mainBkg: '#eff6ff'
    primaryColor: '#eff6ff'
    primaryTextColor: '#334155'
    primaryBorderColor: '#3b82f6'
    lineColor: '#334155'
    arrowheadColor: '#334155'
    secondaryColor: '#f8fafc'
    tertiaryColor: '#f0fdf4'
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif'
    fontSize: '13px'
  flowchart:
    nodeSpacing: 45
    rankSpacing: 55
    padding: 24
    wrappingWidth: 380
---
flowchart TD
    %% Entry & Phase 1-3
    UserPrompt(["User Prompt"]) --> P1["Phase 1: Route<br/><b>(✧ Sannin)</b>"]
    P1 --> P2["Phase 2: Explore<br/><b>(⚑ Genin)</b>"]
    P2 --> P3["Phase 3: Plan<br/><b>(◎ Kage)</b>"]

    %% Gate 1: Human-in-the-Loop Plan Approval
    P3 --> Gate1{"Gate 1: Plan Approval<br/><b>(pending_plan_approval)</b>"}
    Gate1 -->|Approved / Autonomous| DecisionResearch{"needs_research?"}
    Gate1 -->|Rejected| P3
    DecisionResearch -->|Yes| P4["Phase 4: Research<br/><b>(▫ Chunin)</b>"]
    DecisionResearch -->|No| P5["Phase 5: Execute<br/><b>(♦ Jonin / ♠ Anbu)</b>"]
    P4 --> P5

    %% Execution & Documentation
    P5 --> P6["Phase 6: Document<br/><b>(⬡ Tokubetsu-Jonin)</b>"]
    P6 --> P7["Phase 7: Review Gate<br/><b>(◎ Kage &amp; @advisor)</b><br/>• 🛡️ Akatsuki Blue-Team Security Gate<br/>• Two-Step Zero-AI-Slop Pre-Gate (100/100)<br/>• ≥ 98% Confidence Evaluation"]

    %% Review Quality Gate & Autonomous Remediation Loop
    P7 --> DecisionReview{"Security, Slop, Confidence &amp; @advisor Gate"}
    DecisionReview -->|Security flaw, slop findings &gt; 0, or advisor reject| Remediation["Autonomous Remediation Loop<br/><b>(♠ Anbu / ♦ Jonin)</b>"]
    Remediation -->|re-evaluate| P7
    DecisionReview -->|"Akatsuki cleared, 0 slop, advisor approved<br/>≥ 98% confidence"| Gate2{"Gate 2: Delivery Sign-Off<br/><b>(pending_human_signoff)</b>"}
    Gate2 -->|Signed Off / Autonomous| P8["Phase 8: Synthesize & Done<br/><b>(✧ Sannin)</b>"]
    Gate2 -->|Changes Requested| P5

    %% Final Delivery
    P8 --> DeliveryReport(["Delivery Report to Orchestrator"])

    %% Styling Classes
    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class UserPrompt,P1,P2,P3,P4 blueShape;
    class Gate1,DecisionResearch,P5,P6,P7,DecisionReview,Gate2 orangeShape;
    class P8,DeliveryReport greenShape;
    class Remediation redShape;

    linkStyle default stroke:#334155,stroke-width:2px;
```

### 📋 Workflow Phase Matrix (Canonical 8-Phase SDLC Lifecycle)

The Konoha orchestration engine executes through 8 canonical runtime phases in `src/mcp/workflow_runner.ts`:

| Phase | Assigned Agent | Core Mandate & Actions | Dispatch / Input Mode | Output / Reporting Mode | Phase Exit Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Route** | `sannin` | Task resolution, Definition-of-Readiness check (`checkReadiness`), execution track classification (`fast_track` vs `full_sdlc`), task directory isolation (`scratch/tasks/<task_id>/`), root task registration in `sdlc_tasks`. | `<USER_REQUEST>` prompt | `status.json`, SQLite `sdlc_tasks` | DoR check passed (or advisory hints injected in advisory mode). Fast-track routes targeted tasks with zero DAG overhead. |
| **2. Explore** | `genin` | Read-only codebase exploration, symbol indexing, dependency discovery, architecture boundary tracing. Does NOT modify code. | Structured MCP args (`task`, `context`) | `report_from_agent` (`status.findings`), recorded into `contract.jsonl` | Verified exploration dispatch recorded in memory and task evidence. |
| **3. Plan** | `kage` | Analyzes exploration findings, defines decoupled `- [agent]: task` items, detects if web research is required (`needs_research: true`), registers subtasks in SQLite `sdlc_tasks`. | Structured MCP args, in-memory `status.findings` | `report_from_agent` (`status.plan`), recorded into `contract.jsonl` & SQLite | Locked architectural plan. Pauses at authoritative **Gate 1 (Plan Approval)** across all execution modes. |
| **4. Research** | `chunin` | Conducts real-time web research and documentation verification when requested by Kage plan (`needs_research: true`). | Structured MCP args (`task`, `context`) | `research_evidence.md`, `report_from_agent` | Structured findings returned back to Kage for plan finalization. |
| **5. Execute** | `jonin` (UI) / `anbu` (Backend/DevOps/QA) | Implements designated task with planner-marked parallel fan-out (`parallel_group:<id>`, cap 8) & barrier synchronization; runs framework validation commands (`pnpm build`, `pnpm lint`, `pnpm check`), captures zero-exit code and error/warning evidence. | Structured MCP args (`task`, `context`, `constraints`) | Modified project files, `report_from_agent` with recorded validation entries | Clean validation evidence (`exit code 0`, `0 errors`, `0 warnings`) and task status updated to `completed`. |
| **6. Document** | `tokubetsu-jonin` | Generates or updates technical documentation, API specifications, runbooks, and changelogs. Enforces zero dark theme and human-authentic writing. | Structured MCP args, in-memory `status.plan` | `report_from_agent` summary, optional `final_docs.md` mirror | Technical documentation and changelog synchronized with changes (< 3.0% AI risk). |
| **7. Review** | `kage`, `akatsuki` (Blue-Team) &amp; `@advisor` | Comprehensive pre-delivery quality, security, and confidence gate: (1) **Akatsuki Blue-Team Security Gate** (`akatsuki_review.json` 0 High/Crit CVEs, host SAST, secret leakage scan, Skill Guardian policy clearance), (2) Two-Step Zero-AI-Slop Pre-Gate (`aislop_scan --changes` 100/100, 0 findings), (3) Socket.dev supply chain audit, and (4) calculated confidence $\ge 98.0\%$. When security, slop, or `@advisor` issues arise, dispatches remediation to Anbu/Jonin. | All task evidence, `akatsuki_review.json`, `kage_review.json` | `kage_review.json` with scores, `status.review` | Akatsuki security cleared (`security_reviewed: true`), 100/100 aislop score (0 findings), `@advisor` approved, and calculated confidence $\ge 98.0\%$. |
| **8. Synthesize** | `sannin` | Compiles comprehensive completion report into `contract.jsonl` & SQLite with Kage Reviewer Confidence Gate Report, updates root task to `completed` in SQLite `sdlc_tasks`, purges transient scratch files. Pauses at authoritative **Gate 2 (Delivery Sign-Off)** across all execution modes. | All phase artifacts & review JSON | `contract.jsonl` (`final_report` contract), `status: completed` | Root container marked completed; clean payload delivered to host. |

### 🏛️ Native SDLC Task Governance & Session Isolation Invariants

1. **Definition-of-Readiness (DoR) Pre-Dispatch Gate**:
   - Evaluates prompt substance (> 4 words), absence of unresolved placeholder markers (`TODO`, `FIXME`, `???`), verification of referenced file paths, and domain keyword alignment before any subagent is dispatched.
   - Operates in `advisory` mode by default (surfaces diagnostic hints without blocking) or `enforced` mode (blocks dispatch with actionable guidance until prompt meets readiness criteria).

2. **Hierarchical Task Structure & Session Deadlock Immunity**:
   - **Root Task Container (`task_id`)**: Created by Sannin upon prompt receipt. Represents the overarching user request. Maintained with `status: 'in_progress'` throughout the workflow lifecycle, and marked `'completed'` only when Sannin finishes final synthesis.
   - **Unit Subtasks (`status.tasks`)**: Created during the `plan` phase from contracted plan evidence (`status.plan`), persisted into SQLite `sdlc_tasks` with `project_path: resolvedTaskDir`. Each subtask is executed independently, captures verified validation evidence, and transitions to `'completed'`.
   - **Delivery Gate Isolation**: In `src/mcp/workflow.ts`, Kage's review gate strictly validates that all unit subtasks belonging to the active workflow are `'completed'` in both `status.json` and SQLite `sdlc_tasks`. It checks the root container to ensure it is not `'blocked'` or `'failed'` while deliberately excluding it from self-completion checks. This guarantees that long-running persistent client sessions (Antigravity IDE/CLI, Cursor, Claude Code) never deadlock or block new workflows due to orphan tasks from earlier prompts.

3. **Autonomous Remediation Loop with Circuit Breaker**:
   - If Kage's Zero-AI-Slop Pre-Gate detects any AI slop findings (`ai_slop_findings > 0`), the workflow automatically synthesizes a high-priority remediation task and dispatches `anbu` (or `jonin` for UI files).
   - Once remediation completes, Kage re-evaluates the two-step gate.
   - Bounded by Konoha's delegation-depth circuit breaker (`slop_cycles <= 7`) to prevent infinite remediation loops.

4. **100% Passing Test Baseline**:
   - Verified across all TypeScript test suites (`rtk node tests/run_all.ts`) at 100% pass rate.

5. **Strict Zero-Exclusions Invariant**:
   - Application codebase must NEVER be suppressed, ignored, or excluded via `aislop-ignore`, comments, or config directives (only external `node_modules`, `vendor/`, and cache directories may be excluded).
   - Slop, complexity, or lint issues must be resolved architecturally (e.g. modularizing the 1,068-line UI subsystem from `bin/cli.ts` into `bin/lib/ui_commands.ts` to strictly adhere to the < 9,000 line threshold).

6. **Cross-Platform Web UI Subsystem Architecture**:
   - Modularized command execution in `bin/lib/ui_commands.ts` provides cross-platform background daemon controls (`start`, `stop`, `restart`, `status`, `daemon`, `service`, `build`, `preview`, `open`).
   - Hardened for Windows with `windowsHide: true` on browser and daemon spawn, 30-attempt port polling, port-scoped process tree cleanup (`taskkill /F /T /PID`), PowerShell `-Unique` ownership kill, and `netstat -ano` fallback. Supports Windows `SIGBREAK` alongside POSIX `SIGINT`/`SIGTERM`.
   - Native OS background daemon service support via Linux `systemd --user` (`konoha-ui.service`) and macOS `launchd` (`com.konoha.ui.plist`).

7. **Remote Access, Bi-Directional Telegram Ingress & Unified Prompt Queue Architecture (v2.1.17)**:
   - **Dual-Mode Telegram Bot Engine (`src/telegram/`)**: Outbound Zero-Emoji task completion reports, telemetry, and Kage Reviewer confidence badges. Inbound native HTTPS long polling (`getUpdates`) with numeric chat ID whitelist enforcement (`telegram_config.chat_id`).
   - **Autonomous Task Ingress (`/run <task>`)**: In v2.2.1, arbitrary shell execution via Telegram (`/sh`) was permanently removed for security hardening. Autonomous tasks are submitted via `/run <task>` and executed through the governed agent pipeline with strict guardrails.
   - **Multi-Client Workspace Switcher (`/session`)**: Select and target active client sessions and project directories across Antigravity, Cursor, Claude Code, Codex, Pi, OpenCode, Command Code, and OMP (`/session <number>` and `/session create <client> <path>`).
   - **Direct Subagent Dispatch**: Dedicated slash commands (`/kage`, `/anbu`, `/jonin`, `/genin`, `/chunin`, `/tokubetsu-jonin`, `/sannin`) bypass general routing deliberation and directly assign prompts to specialized ninja agents.
   - **Unified Inbound Prompt Queue & Autonomous Worker (`src/queue/`)**: SQLite table `prompt_queue` maintains atomic states (`pending` -> `processing` -> `completed` / `failed`) with filesystem mirroring (`~/.konoha/inbox/<session>.json`). Worker executes operational commands deterministically with 100% token elimination (0 LLM tokens) and AI coding tasks via headless `agy -p ...`.
   - **Ingress Hardening**: Stdio MCP and authenticated local HTTP console (`127.0.0.1:1404`) serve as the canonical ingress interfaces. Public tunnel abstractions (Cloudflare Tunnel, ngrok) are permanently eradicated from runtime and architecture.

8. **Session Sandbox Isolation & Persona Memory Scoping (Decision A Contract)**:
   - **Strict Per-Session Episodic Isolation**: When an explicit `session_id` is passed without `allSessions: true`, `queryMemories` isolates episodic memories strictly to the calling session to prevent cross-session contamination.
   - **Project-Level Rule Visibility**: Project-scoped memories that are non-episodic (`memory_type != 'episodic'`) remain visible across sessions within the same project directory.
   - **Explicit Cross-Session Opt-In**: Web UI endpoints (`/api/v1/persona`, `/api/v1/projects/:hash`) and administrative tools pass `allSessions: true` (or `crossSession: true`) to list and inspect memories across all sessions.
   - **Options Shadowing Defense**: Prevents variable re-scoping bugs from inadvertently dropping `allSessions` or query filtering parameters.

9. **Web UI Modern User Feedback, Animated Error Experience, Hybrid Search & Themed Scrollbar Architecture (v2.1.18)**:
   - **Pure Svelte 5 Runes Feedback System (`apps/web/src/lib/state/toast.svelte.ts`, `dialog.svelte.ts`)**: Permanent eradication of SweetAlert and legacy alerts. Built on native Svelte 5 runes (`$state`, `$derived`). The toast notification host (`ToastHost.svelte`) handles auto-dismiss countdowns, hover/focus pausing, and queue management with palette-driven 4-gradient accent strips. The confirm modal (`ConfirmModal.svelte`) uses the native HTML5 `<dialog>` API with `.showModal()` for focus trapping, backdrop blur, and Escape dismissal.
   - **Secure Form Dialogs (`FormDialogModal.svelte`)**: Interactive dialog supporting multi-field inputs, dynamic validation, password visibility toggle, dirty-state confirmation, and secret clearing on close.
   - **Animated Error Experience (`apps/web/src/routes/+error.svelte`)**: Universal error view rendered inside the full application layout with persistent header and sidebar navigation. Features animated SVG themes (radar sweep for 404, security lock for 401/403, hourglass for 429 cooldown, reactor core for 5xx), sanitized "Copy Details" action, and automatic HTTP 307 redirect for `/skill` -> `/skills`.
   - **True Hybrid RRF Skill Search (`packages/kernel/src/vector_search.ts`, `apps/web/src/lib/features/skills/Skills.svelte`)**: Consolidated search interface combining SQLite FTS5 BM25 keyword matching with IBM Granite 97M ONNX 384-dimensional dense neural vector embeddings fused via Reciprocal Rank Fusion (`k=60`). Provides transparent engine badges (`FTS5 + Vector`, `Vector`, `FTS5`) and relevance scores.
   - **Universal Themed Scrollbars & Visual Parity (`apps/web/src/app.css`)**: Standards-compliant `scrollbar-color` and `::-webkit-scrollbar` variables eliminating white scrollbar tracks in dark mode. Full `.login-field-effect` harmonization across all post-login form elements with standardized 3px input border-radius parity.

10. **Dual-Track Execution Engine, Polyglot Stack Detection & 2-Way HITL Approvals (v2.2.0)**:
   - **Dual-Track Execution Engine (Point 1.3)**: Distinguishes between Fast-Track Direct Execution and the Full SDLC Pipeline. Slash commands (`/anbu`, `/jonin`, `/genin`, `/chunin`, `/kage`, `/tokubetsu-jonin`, `/sannin`), quick questions, single-file edits, typo fixes, and ad-hoc inspections execute targeted dispatches with zero DAG overhead while preserving authoritative gate enforcement when entering workflow plan or delivery stages. Greenfield builds and multi-subsystem refactors execute through the Canonical 8-Phase DAG.
   - **Two-Stage HITL Gates**: Enforces Gate 1 (`pending_plan_approval`) and Gate 2 (`pending_human_signoff`) whenever `hitl_mode=enabled`, with `KONOHA_HITL_MODE=enabled` overriding YOLO. An explicit `konoha mode yolo` (`hitl_mode=disabled`) skips both gates and records the auto-approval; keywords in prompts never change the mode, and an unavailable approval transport for an enforced gate fails closed.
   - **Telegram 2-Way Interactive Approvals**: Inline keyboard buttons `[✅ Approve]` and `[❌ Reject]` dispatched to Telegram mobile bot. Supports `/approval list` and `/approval <id>`. Enforces strict mutual exclusion between 1-way and 2-way modes to eliminate duplicate notifications. Broadcasts completion alerts across all clients.
   - **Complete Elimination of File-Based IPC**: Zero usage of `prompt.md`, `delegate.md`, or `result.md`. Task inputs are ingested from `<USER_REQUEST>` / `sdlc_tasks.description`, dispatches pass structured tool arguments, and results are reported directly via `konoha.report_from_agent`.
   - **Dynamic Polyglot Stack Detector (`src/mcp/stack_detector.ts`)**: Inspects workspace manifests and dynamically selects native ecosystem commands across Node/TS, Python, Go, Rust, PHP, and Java.
   - **RTK Boundary Anti-cat/Anti-grep Guardrail (`packages/primitives/src/guardrails.ts`)**: Rejects all shell file readers (`rtk cat`, `rtk head`, `rtk grep`, etc.) at the tool-call boundary with 100% redirection to `konoha.read_file_range` and `konoha.code_search`.

11. **Hardened Runtime, Universal Project Sync & SQLite Primary Skill Authority (v2.2.3)**:
   - **Migration Timeout & NaN Crash Prevention (`bin/lib/paths.ts`, `bin/commands/migrate.ts`)**: Increased baseline migration timeout to 180s (3 minutes) to accommodate large SQLite FTS5 re-indexing and neural vector embedding generation across multi-core systems. Hardened `MIGRATION_TIMEOUT_MS` resolution against `NaN` crashes using defensive `Number.isFinite()` normalization. Superseded in 2.2.20+; see invariant 39: the centralized migration/CI budget is 1800s (`CI_TEST_TIMEOUT_MS` / `DEFAULT_MIGRATION_TIMEOUT_MS` / `MIGRATION_TIMEOUT_MS` = `1800000` ms), and the embedding pass honors it.
   - **SQLite FTS5 & Neural Vector Primary Authority (`src/mcp/skills.ts`)**: Enforced SQLite FTS5 and dense neural vector RAG as the single primary authority for all skill lookups across all IDE clients. On-disk markdown mirrors serve strictly as fallbacks when SQLite is unavailable.
   - **Universal Workspace Synchronization (historical v2.2.3, superseded in v2.2.26)**: Historically `deployProjectWorkspace` wrote harness files and `.gitignore`/`.dockerignore` blocks into consumer repositories. **Superseded in v2.2.26**: Konoha enforces a zero-project-injection invariant across all 8 harnesses (`Antigravity`, `Cursor`, `Claude Code`, `OpenCode`, `Command Code`, `Codex`, `Pi`, `OMP`) and `aislop`. Client configuration, rules, commands, and per-harness `aislop` files (`config.yml`, `.aislopignore`) live strictly under `$HOME` (`packages/kernel/src/aislop_config.ts`, `deployUtils.sanitizePollutedProjectGitignore`), while per-project metadata stays inside SQLite (`konoha project` / MCP tools).
   - **End-to-End Test Automation Matrix**: 100% test pass rate across 12 Playwright specs (46 test scenarios) and live Playwright automation verifying Web UI, chat interactions, theme switches, and mobile dock responsiveness.

12. **Unified Deterministic Prompt Architecture (< 8 KB), Lightweight Contracts (< 1.2 KB) & Alphabetized CLI Governance (v2.2.4)**:
   - **Single Deterministic Token-Bounded Prompt Architecture (`src/mcp/memory_reporting.ts`)**: Eradicated legacy Turn 2 auto-compaction branching (`isAutoCompact`). Every turn (Turn 1, Turn 2, Turn 3, ...) generates a unified, token-bounded prompt format strictly < 8,000 bytes (< 8 KB, ~1,800 tokens) with 100% prefix determinism ($T_1 == T_2 == T_3$) for maximum provider KV prompt caching. Dynamic task inputs are placed strictly at the prompt suffix (`## TASK INSTRUCTIONS`).
   - **Lightweight On-Demand Contract Architecture (`src/agent_contract.ts`, `src/agent_manager.ts`, `src/cursor_manager.ts`)**: Replaced 45 KB monolithic on-disk markdown instruction files (`AGENTS.md`, `GEMINI.md`, `CLAUDE.md`, `.cursorrules`, etc.) and bundled templates with lightweight pointer contracts strictly < 1.2 KB (1,097 to 1,211 bytes, saving > 97% file I/O tokens per cold start). Full multi-agent specifications, framework invariants, and operational guidelines are retrieved dynamically on-demand via `konoha.get_skill('konoha/contract')` and `getClientContract(client)`.
   - **Alphabetized CLI Architecture (`bin/commands/help.ts`, `bin/cli.ts`)**: Reorganized all 30 CLI commands alphabetically (A to Z) with `agent` 1st. Exposed SDLC Governance and `hitl_mode` (`enabled` vs `disabled`) in `konoha project context` output and provided configuration via `konoha mode yolo/hitl (alias: konoha project set hitl-mode) <enabled|disabled>`.
   - **9-Ninja Team Parity**: Shipped default templates (`src/templates/agents.yaml`, `src/templates/AGENTS.md`, `src/templates/GEMINI.md`) and contract generators uniformly enforce the complete 9-ninja team roster (`@sannin`, `@genin`, `@kage`, `@chunin`, `@jonin`, `@anbu`, `@tokubetsu-jonin`, `@akatsuki`, `@yamanaka`) with canonical distributed skills and zero unbundled host references. `packages/kernel/src/canonical_agents.ts` is the single roster source.

---

## 🔬 LangGraph.js Workflow Orchestration Engine (v2.2.19 Production Architecture)

> **Architectural Specification & Runtime Architecture (Release 2.2.19)**:
> LangGraph.js is the primary workflow orchestration engine located in `src/mcp/langgraph/`. Powered by `@langchain/langgraph@1.7.5`, `@langchain/core@1.5.0`, `@langchain/langgraph-checkpoint@1.2.3`, and `zod@4.6.7`, it provides a cyclic `StateGraph` state machine with `KonohaCheckpointSaver` backed by Node's built-in `node:sqlite` driver via `packages/kernel/src/sqlite_driver.ts`. Node 24 or newer is therefore a hard requirement. Key runtime guarantees include mandatory CLASSIFY → PLAN → BRIEF → TODO → DISPATCH before EXECUTE, turn-by-turn hard token budget governor (8k default, configurable 16k/32k/64k), a per-thread circuit breaker with remediation loop cap (max 7 cycles), lazy dynamic subagent invocation, and two-stage HITL gates (`pending_plan_approval`, `pending_human_signoff`).
---

### 1. Phase 1: Inventory of Current Routing & Runtime Invariants

Konoha's canonical orchestration pipeline (`src/mcp/workflow_runner.ts`) is an 8-phase finite state machine with two authoritative Human-in-the-Loop (HITL) gates:

1. **State Transitions & Agent Routing**:
   - `route` (`sannin`): Definition-of-Readiness check (`checkReadiness`), execution classification (`fast_track` direct execution vs `full_sdlc` 8-phase DAG), root task registration in SQLite `sdlc_tasks`, isolated scratch workspace creation (`scratch/tasks/<task_id>/`).
   - `explore` (`genin`): Read-only codebase reconnaissance, AST/symbol exploration via `konoha.code_search` / `code_symbol` and `konoha.read_file_range`, dependency boundary mapping; produces exploration records in `contract.jsonl` and in-memory status. Zero code modifications.
   - `plan` (`kage`): Decomposition of exploration findings into decoupled `- [agent]: task` items, determination of `needs_research` flag, subtask persistence in `sdlc_tasks` and `contract.jsonl`.
   - `pending_plan_approval` (Gate 1): Authoritative HITL gate pausing execution; choice 1 approves execution, choice 2 requests plan refinement/regeneration.
   - `research` (`chunin`): Executed conditionally when `needs_research == true`; real-time documentation retrieval and factual evidence gathering; produces `research_evidence.md`.
   - `execute` (`jonin` for UI / `anbu` for Backend, DevOps & QA): Sequential iteration over pending items in `status.tasks`. Executes code edits, QA automation (`qa_codify`, `qa_e2e_run`), framework verification commands (`pnpm build`, `pnpm lint`, `pnpm check`), captures zero-exit and zero-warning verification markers.
   - `document` (`tokubetsu-jonin`): Technical runbook, API documentation, and changelog generation in `final_docs.md`. Strictly enforces white/pearl canvas, font pairings, and AI fingerprint risk < 3.0%.
   - `review` (`kage`, `akatsuki`, `@advisor`): Pre-delivery verification gate consisting of:
     - Akatsuki Blue-Team Security Gate (`akatsuki_review.json`, 0 Critical/High CVEs).
- Blue-Team Six-Stage Lifecycle & Defense Corpus (Page `21 Blue-Team Workflow` in [konoha-architecture.drawio](diagrams/konoha-architecture.drawio) and [konoha-infrastructure-architecture.drawio](diagrams/konoha-infrastructure-architecture.drawio); animated projection `assets/konoha-flow-21-blue-team-workflow.webp`; Mermaid companion in [ALL-WORKFLOW-DIAGRAMS.md](ALL-WORKFLOW-DIAGRAMS.md#22-workflow-21-blue-team-six-stage-lifecycle-defense-corpus--pqc-plan-only-track)): 39 Blue-Team refs across 25 audited offensive-harness projects (5 `#93` re-audits + 20 `#100` dossiers + 14 shared), manual-only Heal, and independent `#101` PQC plan-only track.
     - Two-Step Zero-AI-Slop Pre-Gate (Step 1 `aislop_scan --changes` score 100/100, Step 2 `anti_slop` MCP tool verification). The one full-repo exception to that 100 is the static `picomatch` advisory, no upstream fix exists and the repo patch is verified, so `docs/SECURITY.md` Section 9.1 records it instead of suppressing it.
     - Socket.dev supply chain audit and host-native `@advisor` signoff.
     - Calculated confidence score $\ge 98.0\%$.
     - Autonomous Remediation Loop to Anbu/Jonin if security or slop findings emerge (bounded by circuit breaker `slop_cycles <= 7`).
   - `pending_human_signoff` (Gate 2): Authoritative pre-delivery human signoff; choice 1 finalizes delivery, choice 2 loops back for remediation.

   **Gate presentation is a picker, not prose.** Every gate payload carries a `picker` block naming the control the active
   harness actually has (`src/mcp/hitl_picker.ts`) plus a shared OMP-style `preview` built by `src/mcp/gate_payload.ts`.
   Harnesses with a structured-question tool get `transport: native_tool` plus the exact call to make (OMP `ask` with an
   `{ html, i }` form including review preview, `Claude` `AskUserQuestion`, Antigravity `ask_question` with an OMP-style TUI
   preview plus its signed `picker.url` intact). Every other harness gets `transport: chat_choice`: numbered options appear
   in the conversation, the human answers there, and `sannin({ task_dir, choice })` resumes, no browser link is offered.
   The loopback page at `/api/v1/hitl/picker` stays available for headless or scripted callers as an HTML form with the
   review preview, option cards, and a custom-instruction field posting to `/api/v1/hitl/verdict`; it is served from the
   MCP process by `src/mcp/hitl_picker_server.ts` on the port above `ui_port`,
   so a pending gate never makes `konoha ui` report a phantom instance; a dashboard the human started still serves the same routes
   with the same token on its own port. The verdict endpoint resolves through `runSannin`, the same resume path as a typed reply, so a
   click and a message land in one place. Both routes authenticate with a per-gate capability signature; an HMAC of the task
   directory keyed by the persisted session token, because the human opening the link has no cookie jar for it and handing them the
   master token would put it in every transcript and gate payload. The signature is scoped to one directory, so one gate's link
   cannot approve another; the page is served `Referrer-Policy: no-referrer` and `Cache-Control: no-store`, and the verdict route
   only accepts a directory that actually holds a `status.json`. A harness that ignores the picker still cannot bypass the gate; it
   just loses the control.
   - `synthesize` (`sannin`): Generates final completion contract in `contract.jsonl` and SQLite `sdlc_contracts`, updates root container to `completed` in `sdlc_tasks`, purges transient scratch files.

2. **Core Operational Invariants**:
   - **Root vs Subtask Container Separation**: The root task container remains `in_progress` throughout all 8 phases and is exempt from self-completion checks, guaranteeing deadlock immunity during persistent multi-turn client sessions.
   - **Structured MCP Communication**: Strict elimination of disk-based IPC (`prompt.md`, `delegate.md`, `delegated.md`, `finding.md`, `findings.md`, `plan.md`, `result.md`, `final_report.md`). Communication passes through structured tool arguments, `konoha.report_from_agent`, `contract.jsonl`, and SQLite `sdlc_contracts`.
   - **Session Sandbox Isolation (Decision A)**: Episodic memories are strictly scoped to the active session (`session_id`). Cross-session visibility requires explicit opt-in (`allSessions: true`).
   - **Deterministic Token Budget**: Single unified prompt format (< 8 KB, ~1,800 tokens) with prefix determinism ($T_1 == T_2 == T_3$) for KV cache optimization.
   - **RTK Boundary Guardrails**: Prohibits raw file cat/grep commands, enforcing `konoha.read_file_range` and `konoha.code_search`.

---

### 2. Phase 2: One-to-One Stage-to-Graph-Node Mapping

The production implementation in `src/mcp/langgraph/` compiles a cyclic `StateGraph` with eleven nodes registered in `createGraphBuilder()` and a per-turn token budget governor, error edge, and two-stage HITL gates. The agent-facing phases (`explore`, `research`, `document`, `synthesize`) are executed **inside** `node_dispatch` / `node_execute` and `node_review`, not as separate graph nodes.

```mermaid
---
title: LangGraph.js Production StateGraph Architecture (v2.2.19)
config:
  theme: base
  themeVariables:
    darkMode: false
    background: '#ffffff'
    mainBkg: '#eff6ff'
    primaryColor: '#eff6ff'
    primaryTextColor: '#334155'
    primaryBorderColor: '#3b82f6'
    lineColor: '#334155'
    arrowheadColor: '#334155'
    secondaryColor: '#f8fafc'
    tertiaryColor: '#f0fdf4'
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif'
    fontSize: '13px'
  flowchart:
    nodeSpacing: 45
    rankSpacing: 55
    padding: 24
    wrappingWidth: 380
---
flowchart TD
    Start([__start__]) --> EntryRouter{"entryRouter<br/>(state.resumeNode)"}
    EntryRouter -->|"resumeNode in RESUMABLE_NODES"| ResumeNode["resume at that node"]
    EntryRouter -->|"unset / not allowlisted"| NodeClassify["node_classify<br/><i>(sannin)</i>"]

    NodeClassify -->|"direct_subagent intent"| NodeDispatch["node_dispatch<br/><i>(sannin)</i>"]
    NodeClassify -->|"isFastTrack"| NodeComplete["node_complete<br/><i>(sannin)</i>"]
    NodeClassify -->|"default"| NodePlan["node_plan<br/><i>(kage)</i>"]

    NodePlan -->|"hitlPending"| GatePause1(["__end__ — Gate 1<br/>(pending_plan_approval)"])
    NodePlan -->|"approved"| NodeBrief["node_brief<br/><i>(sannin)</i>"]

    NodeBrief --> NodeTodo["node_todo<br/><i>(sannin)</i>"]
    NodeTodo --> NodeDispatch
    NodeDispatch -->|"phase === 'done'"| NodeComplete
    NodeDispatch -->|"default"| NodeExecute["node_execute<br/><i>(jonin / anbu)</i>"]
    NodeExecute -->|"phase === 'document'"| NodeDispatch
    NodeExecute -->|"default"| NodeReview["node_review<br/><i>(kage / akatsuki / @advisor)</i>"]

    NodeReview -->|"gateVerdict === 'pass'"| NodeComplete
    NodeReview -->|"gateVerdict === 'pending_signoff'"| GatePause2(["__end__ — Gate 2<br/>(pending_human_signoff)"])
    NodeReview -->|"remediate / unknown verdict"| NodeRemediate["node_remediate<br/><i>(anbu / jonin)</i>"]
    NodeRemediate -->|"default"| NodeDispatch

    NodeClassify -.->|"error"| NodeError["node_error"]
    NodePlan -.->|"error"| NodeError
    NodeBrief -.->|"error"| NodeError
    NodeTodo -.->|"error"| NodeError
    NodeDispatch -.->|"error"| NodeError
    NodeExecute -.->|"error"| NodeError
    NodeReview -.->|"error / circuitOpen"| NodeError
    NodeRemediate -.->|"error / circuitOpen"| NodeError

    NodeClassify -.->|"budgetExceeded"| NodeBudget["node_budget_exceeded"]
    NodeDispatch -.->|"budgetExceeded"| NodeBudget
    NodeExecute -.->|"budgetExceeded"| NodeBudget
    NodeReview -.->|"budgetExceeded"| NodeBudget
    NodeRemediate -.->|"budgetExceeded"| NodeBudget

    NodeComplete --> End([__end__])
    NodeBudget --> End
    NodeError --> End

    linkStyle default stroke:#334155,stroke-width:2px;

    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class Start,ResumeNode,NodeClassify,NodeBrief,NodeTodo blueShape;
    class EntryRouter,NodePlan,NodeDispatch,NodeExecute,NodeReview,GatePause1,GatePause2 orangeShape;
    class NodeComplete,End greenShape;
    class NodeRemediate,NodeBudget,NodeError redShape;
```

Budget edges are present only where the router in `src/mcp/langgraph/edges/router.ts` declares `node_budget_exceeded`; `node_brief`, `node_todo`, and `node_plan` declare it too, and are omitted from the dashed set above only to keep the diagram readable.

#### Graph State Schema (`KonohaWorkflowState`)
The real state channels are declared in `src/mcp/langgraph/state.ts` as a LangGraph annotation object. The runtime keys the routers read are:
```text
taskDir, threadId, turnIndex, turnTokensUsed, tokenBudget,
phase ('route' | 'executing' | 'document' | 'review' | 'done' | 'error'),
intent, invocationMode, isFastTrack, hitlPending, hitlStage,
gateVerdict ('pass' | 'remediate' | 'pending_signoff' | 'circuit_open'),
circuitOpen, budgetExceeded, error, resumeNode, autoSignoff, report
```

#### Node Specification & Mapping Matrix

| Graph Node (`src/mcp/langgraph/index.ts`) | Agent Owner | Router | Transition Edges/Conditions |
| :--- | :--- | :--- | :--- |
| `node_classify` | `sannin` | `classifyRouter` | error → `node_error`; `budgetExceeded` → `node_budget_exceeded`; `invocationMode`/`intent === 'direct_subagent'` → `node_dispatch`; `isFastTrack` → `node_complete`; else `node_plan`. |
| `node_plan` | `kage` | `planRouter` | error → `node_error`; `budgetExceeded` → `node_budget_exceeded`; `hitlPending` → `__end__` (Gate 1 pause); else `node_brief`. |
| `node_brief` | `sannin` | `briefRouter` | error → `node_error`; `budgetExceeded` → `node_budget_exceeded`; else `node_todo`. |
| `node_todo` | `sannin` | `todoRouter` | error → `node_error`; `budgetExceeded` → `node_budget_exceeded`; else `node_dispatch`. |
| `node_dispatch` | `sannin` | `dispatchRouter` | error → `node_error`; `budgetExceeded` → `node_budget_exceeded`; `phase === 'done'` → `node_complete`; else `node_execute`. **This is where the explore/research/document phases are executed by delegated subagents.** |
| `node_execute` | `jonin` / `anbu` | `executeRouter` | error → `node_error`; `budgetExceeded` → `node_budget_exceeded`; `phase === 'document'` → `node_dispatch`; else `node_review`. |
| `node_review` | `kage`, `akatsuki`, `@advisor` | `reviewRouter` | `circuitOpen` or `gateVerdict === 'circuit_open'` → `node_error`; error → `node_error`; `budgetExceeded` → `node_budget_exceeded`; `hitlPending` → `__end__` (Gate 2 pause); `pass` → `node_complete`; `remediate` **or any unknown verdict** → `node_remediate` (fail closed). `src/mcp/langgraph/nodes/review.ts` returns `node_complete` with `selfResume: true` when signed off in the DB, when `human_signed_off` is set, or when auto-signoff is active. |
| `node_remediate` | `anbu` / `jonin` | `remediateRouter` | `circuitOpen` → `node_error`; error → `node_error`; `budgetExceeded` → `node_budget_exceeded`; else `node_dispatch`. |
| `node_complete` | `sannin` | edge | `addEdge` → `__end__`. |
| `node_budget_exceeded` | governor | edge | `addEdge` → `__end__`; turn pauses, successor persisted in `resumeNode`. |
| `node_error` | governor | edge | `addEdge` → `__end__`; failed node persisted in `resumeNode`. |

`node_budget_exceeded` and `node_error` are registered **without** `wrapGuardedNode`; the other nine nodes are wrapped. Conditional edges are registered for `__start__` and the eight stateful routers; `node_complete`, `node_budget_exceeded`, and `node_error` use plain edges to `__end__`.

---

### 3. Phase 3: Adapter & Parallel-Branch Evaluation (Without Activation)

LangGraph.js provides native parallel branch execution through the `Send` API and fan-out/fan-in conditional edges over state channels with reducer functions.

1. **Theoretical Opportunities**:
   - **Independent Execution Slices**: Subtasks with statically disjoint file sets (e.g., Jonin modifying `apps/web/src/lib/shared/ui/PageHero.svelte` and Anbu modifying `packages/kernel/src/db.ts`) could execute concurrently via `return [new Send("node_execute", taskA), new Send("node_execute", taskB)]`.
   - **Dual Reconnaissance**: Genin local symbol exploration and Chunin external documentation search could execute concurrently during the exploration phase.
2. **Evaluated Architectural Hazards**:
   - **Filesystem Race Conditions**: Without distributed filesystem locking or transactional file buffers, parallel subagents writing to shared paths risk patch clobbering, race conditions in Git working trees, and broken diff matching.
   - **Token Spike & Rate Limit Exhaustion**: Simultaneous invocations of high-tier LLM models across multiple agents saturate provider concurrency pools and trigger HTTP 429 rate limit backoffs.
   - **SDLC Ordering Invariants**: Core dependencies (database schema DDL migration -> backend API routing -> frontend UI binding) strictly require sequential barriers.
3. **Architectural Implementation (v2.2.18)**:
   - **STATUS: ACTIVE IN v2.2.18 (`src/mcp/langgraph/`)**.
   - Subagents are invoked dynamically on demand per active task slice (`src/mcp/langgraph/nodes/dispatch.ts`) with role-filtered tool manifests inherited from Konoha, aislop, and RTK.

---

### 4. Phase 4: Isolated Execution/Thread Identity & Checkpointer Namespaces

A fatal failure mode in multi-tenant agent systems is state leakage across disparate workspaces, client sessions, or user prompts. Under LangGraph.js, state isolation is strictly maintained through namespaced thread identities:

1. **Deterministic Thread Identity Specification**:
   Every graph execution invocation must explicitly provide a composite thread configuration:
   ```typescript
   const config = {
     configurable: {
       thread_id: `${client}:${project_hash}:${session_id}:${task_id}`,
       checkpoint_ns: `${client}/${project_hash}`
     }
   };
   ```
   - `client`: One of the 8 canonical clients (`cursor`, `claude_code`, `antigravity`, `opencode`, `commandcode`, `codex`, `pi`, `omp`).
   - `project_hash`: SHA-256 substring of the absolute canonical workspace path (`getWorkspaceRoot()`).
   - `session_id`: Client-supplied session identifier or persistent daemon session token (`getActiveSessionId()`).
   - `task_id`: Deterministic SDLC root task UUID (`status.task_id`).

2. **Absolute Checkpoint Isolation Rules**:
   - **Zero Cross-Client Sharing**: Checkpoints generated in Cursor can never be read, resumed, or stepped by Claude Code or Antigravity sessions.
   - **Zero Cross-Project Sharing**: Checkpoints are strictly partitioned by `project_hash`. Workflows running in Project A cannot access checkpoints from Project B.
   - **Zero Cross-Session Sharing**: Each independent user session maintains a disjoint checkpoint history. Parallel or sequential sessions never contaminate each other's state graphs.
   - **Storage Partitioning**: When backed by a persistent SQLite checkpointer (`SqliteSaver`), state tables enforce composite primary keys `(client, project_hash, session_id, task_id, checkpoint_id)` and foreign key cascade on project purge. In-memory checkpoints (`MemorySaver`) are bound strictly to process lifetime and wiped upon session termination.

---

### 5. Phase 5: Compatibility, Parity & Rollback Gates

Before any graph-based engine can be introduced beyond research, it must clear non-negotiable compatibility and verification gates:

1. **Behavioral & Contract Parity Gate**:
   - **Zero Schema Drift**: State outputs stay binary- and schema-compatible with existing SQLite `sdlc_tasks`, `status.json`, `kage_review.json`, and `report_from_agent` formats.
   - **Gate Verification Parity**: HITL Gate 1 (`pending_plan_approval`) and Gate 2 (`pending_human_signoff`) show identical prompts and parse identical choices (`1` Approve, `2` Reject/Remediate).
   - **Test Suite Baseline**: `rtk node tests/run_all.ts` passes. Required.

2. **Instant Zero-Downtime Rollback Mechanism**:
   - The documented `KONOHA_ORCHESTRATOR_ENGINE` / `KONOHA_EXPERIMENTAL_GRAPH` dual opt-in switches **do not exist in the current source**; `grep -rn "KONOHA_ORCHESTRATOR_ENGINE\|KONOHA_EXPERIMENTAL_GRAPH" src/ bin/` returns nothing. LangGraph is the only orchestrator engine.
   - Backward compatibility is provided at the API surface instead: `src/mcp/workflow.ts` re-exports the facade functions (`sanninWorkflowInit`, `sanninWorkflowNext`, `sanninWorkflowStatus`, `sanninWorkflowReset`, `runMcpWorkflow`, `runSannin`) over the graph engine.
   - Do not document an environment-variable rollback until such a switch is implemented and tested.

3. **Lifecycle & Resource Cleanup**:
   - Graph executions enforce the 30-minute idle reset (`SESSION_IDLE_RESET_SECONDS = 1800`).
   - Transient graph checkpoints and scratch subgraphs are removed at Phase 8 synthesis via `cleanupTransientScratchFiles()`, keeping disk state clean across long sessions. Done.

---

### 6. Phase 6: Production Implementation & Checkpointer Architecture (introduced v2.2.18, current in v2.2.19)

1. **Production activation (v2.2.18, unchanged in v2.2.19)**:
   - Integrated as the production state-machine orchestrator in `src/mcp/langgraph/`.
   - Backward compatibility preserved via `src/mcp/workflow.ts` facade functions (`sanninWorkflowInit`, `sanninWorkflowNext`, `sanninWorkflowStatus`, `sanninWorkflowReset`, `runMcpWorkflow`, `runSannin`).
2. **Zero-Native Pure Node Checkpointer**:
   - `KonohaCheckpointSaver` implements `BaseCheckpointSaver` on `node:sqlite`, eliminating native C++ dependencies while providing WAL mode, atomic commits, and thread-level state isolation across `lg_checkpoints` and `lg_writes`.

---

### 7. Turn-Scoped Token Budget & Resumption Protocol (introduced v2.2.18, current in v2.2.19)

In v2.2.18, the token budget governor moved from workflow-scoped termination to **turn-scoped progression**. Previously, hitting the token ceiling saved `budgetExceeded: true` into SQLite checkpoints permanently, leaving later turns stuck at `node_budget_exceeded`. Fixed now.

#### Architectural Invariants & Guarantees
1. **Turn-Scoped Budget Reset**: Every new invocation turn resets `turnTokensUsed: 0`, `budgetExceeded: false`, and `error: null` while advancing the monotonic `turnIndex`.
2. **Preserved Budget Ceilings**: Resuming workflows preserve their persisted token ceiling (e.g. 16k, 32k, 64k); subsequent turns never silently degrade to the default 8,192 ceiling.
3. **Allowlisted Entry Routing (`entryRouter`)**: `__start__` conditional edges route dynamically to `resumeNode` allowlisted across `RESUMABLE_NODES` (`node_classify`, `node_plan`, `node_brief`, `node_todo`, `node_dispatch`, `node_execute`, `node_review`, `node_remediate`, `node_complete`). Interrupted prefixes are never re-executed.
4. **Resumption Points**:
   - **Budget Exhaustion**: Resumes at the **successor node** (side effects of completed node already persisted).
   - **HITL Gate Pause**: Resumes at the **gate node itself** (consumes human decision on resume).
   - **Node Error / Exception**: Resumes at the **failed node** (retries with circuit breaker protection).
5. **Single Metering Owner**: Standardized `finalizeNodeResult(state, payload, nextNode, opts)` in `src/mcp/langgraph/budget.ts` eliminates divergent token counting across nodes.
6. **Per-Thread Fault Isolation**: Circuit breakers are scoped per thread (`workflow:${threadId}`) with consecutive-failure accounting, preventing cascade failures across concurrent workflows.
7. **Deterministic Pure-JS Tokenizer**: Pure-JS `js-tiktoken` (`1.0.21`, `cl100k_base`) replaces Python child-process forks (and retired `gpt-tokenizer`) with ~0 ms hot-path in-process tokenization and `0.00%` golden corpus divergence (`tests/test_token_sampler.ts`).

```mermaid
---
title: LangGraph.js Turn-Scoped Execution & Resumption Protocol (v2.2.18)
config:
  theme: base
  themeVariables:
    darkMode: false
    background: '#ffffff'
    mainBkg: '#eff6ff'
    primaryColor: '#eff6ff'
    primaryTextColor: '#334155'
    primaryBorderColor: '#3b82f6'
    lineColor: '#334155'
    arrowheadColor: '#334155'
    secondaryColor: '#f8fafc'
    tertiaryColor: '#f0fdf4'
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif'
    fontSize: '13px'
  flowchart:
    nodeSpacing: 45
    rankSpacing: 55
    padding: 24
    wrappingWidth: 380
---
flowchart TD
    START(["__start__"]) --> EntryRouter{"entryRouter<br/>(inspects state.resumeNode)"}
    EntryRouter -->|resumeNode unset / empty| NodeClassify["node_classify"]
    EntryRouter -->|resumeNode = node_plan| NodePlan["node_plan (Gate 1)"]
    EntryRouter -->|resumeNode = node_brief| NodeBrief["node_brief"]
    EntryRouter -->|resumeNode = node_todo| NodeTodo["node_todo"]
    EntryRouter -->|resumeNode = node_dispatch| NodeDispatch["node_dispatch"]
    EntryRouter -->|resumeNode = node_execute| NodeExecute["node_execute"]
    EntryRouter -->|resumeNode = node_review| NodeReview["node_review (Gate 2)"]
    EntryRouter -->|resumeNode = node_remediate| NodeRemediate["node_remediate"]
    EntryRouter -->|resumeNode = node_complete| NodeComplete["node_complete"]

    NodeClassify --> NodePlan
    NodePlan --> NodeBrief
    NodeBrief --> NodeTodo
    NodeTodo --> NodeDispatch
    NodeDispatch --> NodeExecute
    NodeExecute --> NodeReview
    NodeReview --> NodeComplete
    NodeReview -->|Defect < 98%| NodeRemediate
    NodeRemediate --> NodeDispatch

    NodeClassify -.->|Budget Limit| BudgetHalt["node_budget_exceeded<br/>(status: paused_budget_exceeded<br/>resume_node: successor<br/>workflow_complete: false)"]
    NodeExecute -.->|Budget Limit| BudgetHalt
    NodeReview -.->|Budget Limit| BudgetHalt

    NodeExecute -.->|Exception / Breaker Trip| ErrorHalt["node_error<br/>(status: error<br/>resume_node: failed node<br/>retryable: true)"]

    BudgetHalt --> End(["__end__ (Turn Ends)"])
    ErrorHalt --> End

    End -.->|Next Turn Invocation<br/>turnTokensUsed: 0<br/>budgetExceeded: false<br/>retains tokenBudget| START

    linkStyle default stroke:#334155,stroke-width:2px;

    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class START,NodeClassify,NodeBrief,NodeTodo,NodeDispatch blueShape;
    class EntryRouter,NodePlan,NodeExecute,NodeReview orangeShape;
    class NodeComplete,End greenShape;
    class NodeRemediate,BudgetHalt,ErrorHalt redShape;
```

---

### 🔁 Yamanaka Repair Gates & Refine-Fork Invariants

The Yamanaka 3D graph validates twice: `validate_pre` before headless Forma 3D refines the base mesh (`refine_forma`), then `validate_post` afterward. Both gates repair by routing to `repair`, then `build_base` or `validate_post`. Two passes.

| Invariant | Behaviour | Why |
|---|---|---|
| Separate repair budgets | `repairAttempts` counts DSL-gate repairs; `postRepairAttempts` counts post-Forma repairs, each capped by `MAX_YAMANAKA_REPAIR_ATTEMPTS` | A shared counter let three DSL repairs exhaust the budget, so a mesh that only failed after refinement was promoted with no repair |
| Per-stage attempt ordinals | `validation_results.attempt_number` is `repairAttempts + 1` for pre-Forma and `postRepairAttempts + 1` for post-Forma (mapped safely to legacy SQLite CHECK enums at storage boundary) | Rows are unique per `(job_id, validation_stage, attempt_number)`; a shared ordinal collided across stages and across repeated passes |
| Refine forks bypass the generation profile | All three call sites:`nodeValidatePre`, `nodeRepair`, `nodeValidatePost`: score and persist `state.spec` unchanged when `refineMode` is true, including on the passing branch | `applyGenerationProfile` pads short specs with filler parts and rewrites every node (grounding offset, clearcoat), so a fork would lose the parent composition it is defined to preserve. `applyProfileWithoutPadding` only strips the padding; it still applies those rewrites, so it cannot be used as the fork-safe variant |
| Built spec is what is persisted | `nodeBuildBaseMesh` writes `dsl_payload_json` from the spec it actually built | The profile pass can add parts during repair, so the spec written at `validate_pre` is not necessarily the one that reached the mesh |

---

## 🧬 Shared Context & Structured Judgment (v2.2.23)

Two token sinks are addressed without adding a provider, a model, or a tool.

### 1. Shared Context Layer (`src/mcp/shared_context.ts`)

Every specialist in a task re-derives facts its siblings already established, and the re-derivation is billed twice: once in the sibling's prompt, once in its output. Verified findings are now published to the task and replayed to later specialists.

| Aspect | Behaviour |
|---|---|
| Storage | `persona_memories` with `domain='shared_task'`, `memory_type='finding'`; no new table |
| Task identity | `source_ref` = root task id (never the per-slice dispatch id, which would defeat reuse) |
| Producer | `report_from_agent` → `recordFinding`, delete-then-insert with an identical-content short-circuit |
| Consumer | `_prepareAgentRun` reads, `_finalizeAgentRun` renders; the block is rendered first and its bytes reserved from the prompt ceiling, so it is never silently dropped and can never truncate the system prompt |
| Budget | 5 items, 320 chars per snippet, ≤ 700 B hard cap; header bytes counted against the cap |
| Isolation | Findings are excluded from every agent-facing generic recall (`excludeDomains: ['shared_task']`) so the same content is never billed twice |

### 2. Structured Judgment (`src/mcp/structured_judgment.ts`)

Keyword routing is deterministic, free, and right most of the time. Sometimes it is provably unsure when the top two candidates sit within 15% of each other, so the orchestrator asks the host's own model through the existing bridge to break the tie. Rare fallback.

- **Inherited model, no new dependency:** `model_router.resolveChatTargets()` + `sendChatMessage()`. No Jev model, no provider, no SDK.
- **Gated:** route judgments require `delegate` mode *and* an ambiguity margin below `SJ_AMBIGUITY_MARGIN` (0.15). Explicit `/agent` slash routing and single-candidate prompts never call out.
- **The wait is real:** the verdict is awaited before the routing payload returns, so an ambiguous dispatch pays up to `SJ_MODEL_TIMEOUT_MS` (8 s) of added latency. That is the price of a correct route on a prompt the heuristic cannot separate; a clear prompt pays nothing. A cache hit pays nothing either.
- **Fallback is total:** every failure path returns `{ source: 'heuristic' }` and the keyword verdict stands. A model outage changes routing quality, never availability.
- **Cached:** `sha256(prompt).slice(0,16) + candidates`, LRU 64, so a repeated dispatch is byte-identical and free. Degraded verdicts are cached too, under `SJ_FALLBACK_TTL_MS` (60 s): a retried dispatch does not re-pay for the same refusal, and a provider that recovers is picked up within the minute instead of being pinned to its first failure for the process lifetime.
- **Advisor drift:** `evaluateWorkerTurnAsync` consults the model only when goal/summary domain overlap is thin (0 < ratio < 0.34). A model verdict is *appended* to the deterministic violations, never substituted.
- **Metered:** both judges return the provider's `usage`; a cache hit reports `null` because it spent nothing. The execute node records it as `advisor_judge_tokens`, so the probe is charged to the turn that triggered it rather than vanishing from the budget.
- **Steer dedupe:** `enqueueAdvisorSteer` suppresses a steer whose `(agent, violation types, directive)` signature repeats within `ADVISOR_STEER_COOLDOWN_MS` (90 s), returning the existing record. A suppressed duplicate does not re-mark the supervisor as steering.

The sync `sannin` path (`runSannin`) stays heuristic-only; judgment is reached through `runSanninAsync` → `prepareAsync`, which is what `executeTool` calls.

### 3. Spawn Verification, Command Deployment, and the Cached Prefix

Three separate mechanisms exist because "the agent did it" is not evidence that anything ran.

| Concern | Mechanism | Failure it prevents |
|---|---|---|
| Did a child agent actually run? | `child_execution_verified` on every branch result; `spawn_pending` is the only state an unverified branch may hold | An MCP runner that built a prompt and returned `completed` without spawning |
| Does `/konoha` exist in a client? | `src/client_commands.ts` writes a prompt file only into a config root it can confirm | A command file in a directory the client never reads |
| Is the prompt head stable? | `tests/test_prefix_determinism.ts` hashes every client contract twice | A timestamp in the contract turning every cached read into a full-price read |

**Spawn verification.** `src/mcp/memory_subagent_async.ts` composes a prompt and returns a `spawn_directive`; it never
starts a process. The execute node (`src/mcp/langgraph/nodes/execute.ts`) therefore marks such a branch
`status: 'spawn_pending'`, `child_execution_verified: false`, `validation: []`, and carries the directive forward.
`completePendingTasks` completes a task only on `child_execution_verified === true`, which the real resume path
(`report_from_agent` → `_updateWorkflowStatus` → `applyAgentReportToTodos`) supplies. A caller-supplied
`sliceExecutor` is trusted code: a result that omits the field is honoured as `completed`, and only an explicit
`false` blocks. `parallel_execution_proof` requires every branch to be verified. Because LangGraph rebuilds
`config.configurable` for its own runtime keys and the checkpointer cannot serialise a function, the executor reaches
the node through `src/mcp/langgraph/slice_executor_registry.ts`, keyed by thread id and restored on exit.

**Command deployment & interactive harness enforcement.** The prompt-file contract for each client was read from its installed bundle, not assumed:
`~/.claude/commands/`, `~/.cursor/commands/`, `~/.config/opencode/command/`, `~/.commandcode/commands/`, and
`~/.codex/prompts/` (which serves both Codex and OMP). File-based command deployment reports Pi and Antigravity as unsupported because neither reads a user prompt directory; Pi registers `/konoha` directly inside its managed extension (`~/.pi/agent/extensions/konoha-blocker.ts` via `pi.registerCommand`, `src/pi_blocker_template.ts`). A file without Konoha's marker is user-owned and skipped. Across Claude Code (`konoha-native-blocker.js`, `konoha-bash-guard.js`, `konoha-stop-gate.js`), Command Code (`konoha-native-blocker-cc.js` for `PreToolUse`/`PostToolUse`/`Stop`), Pi (`agent_before_settle`), OMP (`session_stop`), and OpenCode (`~/.config/opencode/plugins/konoha.ts`), hooks read `~/.konoha/runtime/active_sessions.json` to enforce `/konoha` in interactive parent sessions, block parent inline edits during `spawn_pending` (exempting in-flight child dispatches), and allow `awaiting_human` HITL stops while blocking premature Gate 2 exits. On the UI side, `fetchSkillPreview` (`src/mcp/build_spec_common.ts`) embeds `260`-character stripped previews (including `jonin-skill/reference-style-design`) and `_loadSkillsContent` (`src/mcp/memory_subagent_runner.ts`) embeds `320`-character previews within the `8,000`-byte subagent ceiling.

**Prefix determinism.** The contract block sits at the head of every request, so providers can cache it only while it
is byte-identical. `src/agent_contract.ts` builds it from constants and the client label; nothing volatile is
interpolated. The test hashes two builds per client, asserts marker framing, rejects dates, clock times, uuids, pids,
and per-request ids, and checks that a re-deploy over an existing block reproduces the same bytes.

### 4. Router Lazy-Subpath Isolation, Anti-Bloat & Permanent Konoha Goals

| Pillar | Enforced Mechanism | Guardrail Verification |
|---|---|---|
| **Router & `read_file_head` Isolation** | `src/file_tools/*.ts` load narrow `@konoha/domain/file_tools/*` subpaths; `src/mcp/manifest.ts` caches `loadManifest()` and indexes tool schemas in a `Map`; `src/file_tools_router_paths.ts` uses `@konoha/primitives` plus `@konoha/kernel/swallowed_error` and lazy `@konoha/kernel/runtime_state`; `prepareToolCall` skips loading `src/mcp/genin_guard.ts` unless a guarded tool or explicit `agent` override is active; `packages/domain/src/file_tools/read_file_head.ts` reuses a shared read buffer. | `tests/test_konoha_goals_guardrails.ts`, `scripts/bench_migration.ts` |
| **Cross-Client Anti-Bloat (`Q1` to `Q3`)** | `removeManagedConfigRegion` (`src/agent_deployer.ts`, `src/antigravity_manager.ts`) strips Konoha markers from `~/.gemini/config/GEMINI.md` and `~/.gemini/config/AGENTS.md` while keeping user prose outside markers; `src/codex_manager.ts` strips duplicate contract text from `CODEX.md`; `GATE1_COMPACT_PLAN_THRESHOLD = 300` (`src/mcp/gate_payload.ts`, `src/mcp/hitl_picker.ts`, `src/mcp/workflow_gates.ts`) compacts Gate 1 payloads whenever `plan_path` exists. | `scripts/measure_context_budget.ts --check`, `tests/test_token_envelope_budget.ts` |
| **Cognitive & Discipline Parity** | `packages/kernel/src/context_budget.ts` preserves `[plan-ref:middle-anchor]` and `[plan-ref:tail-anchor]` anchors; `src/mcp/discipline_contract.ts` binds `ASD-STE100` deterministic prose and `i-have-adhd` pacing (`Step X of Y`, `<= 5` list items, next runnable action). | `tests/test_i_have_adhd_skill.ts`, `tests/test_konoha_goals_guardrails.ts` |
| **Orchestration, Security & Timeouts** | All 8 client harnesses enforce Tier A secret guardrails and Zero-Leakage Vault isolation; idle `@advisor` stays bounded at `<= 8,192` tokens/turn; fixed operation timeouts (`1800 s` embed/migrate, `3600 s` installer/CI) and `SQLITE_NOTADB` auto-recovery stay locked; final delivery requires `100/100` Anti-Slop, `< 3%` ZeroGPT docs, and `@kage >= 98%` confidence. | `tests/test_fixed_operation_timeouts.ts`, `tests/test_vault_perimeter_phase1.ts` |

### 📚 Official LangGraph.js Documentation Citations

All research and architectural mappings in this specification are grounded in official LangGraph.js / LangChain documentation and specifications:

1. **StateGraph, Graphs & Low-Level Concepts**:
   - [langchain-ai/langgraphjs](https://github.com/langchain-ai/langgraphjs), [StateGraph API](https://langchain-ai.github.io/langgraphjs/reference/classes/langgraph.StateGraph.html), and [Low-Level Concepts](https://langchain-ai.github.io/langgraphjs/concepts/low_level/).
2. **Multi-Agent Architectures & Subgraphs**:
   - [Subgraphs](https://langchain-ai.github.io/langgraphjs/how-tos/subgraph/) and [Multi-Agent Systems](https://langchain-ai.github.io/langgraphjs/concepts/multi_agent/).
3. **Parallel Fan-Out & Conditional Branching**:
   - [Branching](https://langchain-ai.github.io/langgraphjs/how-tos/branching/) and [Parallel Execution](https://langchain-ai.github.io/langgraphjs/concepts/low_level/#parallel-branches).
4. **Persistence, Checkpointing & Thread-Scoped State**:
   - [Persistence](https://langchain-ai.github.io/langgraphjs/concepts/persistence/), [How-To](https://langchain-ai.github.io/langgraphjs/how-tos/persistence/), and [Threads](https://langchain-ai.github.io/langgraphjs/concepts/persistence/#threads).
5. **Human-in-the-Loop**: [LangGraph.js HITL](https://langchain-ai.github.io/langgraphjs/concepts/human_in_the_loop/).
   - Dynamic Breakpoints & `interrupt()`: [LangGraph.js How-To: Breakpoints](https://langchain-ai.github.io/langgraphjs/how-tos/breakpoints/)



