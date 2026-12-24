# 🍃 Konoha System Architecture & MCP Server Specifications (v2.2.42)

Technical specification of the Konoha MCP Server architecture, 60 canonical tools, TypeScript runtime + `@konoha/contracts` layer model, Zero-Leakage Credential Vault, Svelte 5 / SvelteKit 3 Web Console (`apps/web/`), parallel worktree isolation, Real-Time Idle `@advisor`, and dynamic website builder invariants.

---

## 🏛️ System Architecture Overview

Konoha is a production-grade Model Context Protocol (MCP) orchestrator and multi-agent coordination server. It serves ALL **60 canonical tools** (`0` deprecated aliases) through standard MCP protocols, reducing token consumption by 60%–90% across 8 AI coding clients:
- **Antigravity IDE/CLI** (`~/.gemini/config/mcp_config.json`, hooks)
- **Cursor IDE/CLI** (`~/.cursor/mcp.json`, `~/.cursor/rules/`)
- **Claude Code** (`~/.claude.json`, `~/.claude/settings.json`)
- **OpenCode** (`~/.config/opencode/opencode.json`)
- **Command Code** (`~/.commandcode/mcp.json`)
- **Codex** (`~/.codex/config.toml`, `~/.codex/AGENTS.md`)
- **Pi (pi.dev)** (`~/.pi/agent/mcp.json` via the `pi-mcp-adapter` extension)
- **OMP** (`~/.omp/agent/mcp.json`, `~/.omp/agent/AGENTS.md`)

---

## 🛠️ Canonical MCP Tools & Server Boundaries

All **60 canonical MCP tools** are formally declared in `src/mcp_tool_manifest.json` (`0` deprecated compatibility aliases; retired aliases were removed in `v2.2.26`) and dispatched via `src/file_tools_router.ts` and `src/mcp/tool_dispatch.ts`:

| Category | Tools | Primary Purpose |
|---|---|---|
| **Orchestration & Workflow** | `sannin`, `check_readiness`, `get_resolved_task_dir`, `report_from_agent`, `get_task_evidence`, `get_slop_findings`, `qa_codify`, `qa_e2e_run` | Request triage, LangGraph StateGraph execution, Real-Time Idle `@advisor` inspection, test codification, E2E runner. |
| **Skill & Knowledge RAG** | `find_skill`, `get_skill`, `list_skills`, `use_skills`, `migrate_skills`, `optimize_report` | SQLite FTS5 RAG search merged with the project's own skill tree (`.agents/skills` + sibling roots via `getSkillReadRoots`), compact multi-skill digest (`<= 6,400 bytes`), on-demand skill retrieval, token footprint analysis. `migrate_skills` adds ranking, not access. |
| **Bounded File Operations** | `read_file_head`, `read_file_range`, `token_efficient_grep`, `file_info`, `get_file_structure`, `find_files_clean` | Bounded file I/O, token-capped grepping, symbol outline preview. |
| **Native Code Intelligence** | `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, `code_remove` | In-process SQLite FTS5 + Tree-sitter WASM AST code indexing, definition-first search, and symbol/impact graph. |
| **Specialist Subagents** | `kage`, `jonin`, `anbu`, `chunin`, `tokubetsu_jonin`, `genin`, `akatsuki`, `yamanaka` | Direct invocation of the 8 specialist personas (`@sannin` is router-only). |
| **Security & Auditing** | `akatsuki_init`, `anti_slop`, `docs_ai_detector`, `website_ai_detector` | Dual-mode red/blue security, Zero-AI-Slop audit, AI detection. |
| **Zero-Leakage Vault** | `vault_list`, `vault_run` | Agent-safe credential metadata listing and brokered execution (`packages/domain/src/vault/`, `packages/kernel/src/vault_*`, live-session-only `vault_controller.ts`). |
| **Document Engineering** | `document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `diagram_export`, `animation_export` | Native DOCX/PDF, XLSX, PPTX, SVG/Mermaid diagrams, and animated WebP exports. |
| **Web & Research** | `web_search`, `image_search`, `build_from_text`, `build_from_source` | Live web & image research and dynamic website scaffolding specification generators. |
| **Memory & Context** | `get_project_context`, `save_project_context`, `query_project_memory`, `save_persona_memory`, `query_persona_memory`, `list_persona_memories`, `delete_persona_memory`, `get_soul` | Project invariants, flow-bounded persona memories, and soul archetypes. |

The `aislop_scan`, `aislop_why`, `aislop_fix`, and `aislop_baseline` tools are **not** Konoha tools. They are served by the separate Aislop MCP server (`npx -y --prefer-offline -p aislop@latest aislop-mcp`), so they appear in no manifest row above and are absent from `src/mcp/tool_dispatch.ts`; the 60-tool count is Konoha's own surface.

### Strict Tool Boundaries
1. **Repository Code Search**: ALWAYS use the native code intelligence tools (`code_search`, `code_symbol`, `code_impact`) with the absolute repository root. NEVER use native grep/find/cat or Konoha skill tools for code exploration.
2. **Skill Discovery**: ALWAYS use Konoha MCP (`konoha.find_skill`, `konoha.get_skill`, `konoha.use_skills`). NEVER search for skills with `code_search`.
3. **File Inspection**: ALWAYS use Konoha bounded tools (`read_file_range`, `read_file_head`, `token_efficient_grep`). Never execute raw shell `cat` or `grep`.
4. **Shell Execution**: ALWAYS prefix shell commands with `rtk <command>`.

### The Project Guardrail Is an Architecture Boundary, Not a Lint Rule

`src/project_konoha_mcp_guardrail.ts` evaluates every tool call and every shell command before it runs, and it can refuse. A refusal is a **branchable decision**, not a dead end:

- **`GUARDRAIL_REMEDIATION`** maps each denial code to what the operator should do instead, so a denial never arrives as a bare "denied".
- **`--hitl`** opens a menu on the *controlling terminal* (`/dev/tty`; `CONIN$`/`CONOUT$` on Windows) when stdin is a pipe, and records a code+tool-scoped risk acceptance with a TTL capped at one hour. Hooks never prompt — they stay fail-closed, and `KONOHA_GUARD_NO_TTY=1` can only force a block, never grant one.
- **The exception store is an attack surface.** `.konoha/guardrail-exceptions.json` and `.konoha/guardrail-audit.jsonl` are writable only through `packages/kernel/src/guardrail_exceptions.ts`; any tool path that could write them is itself denied with a `NON_ACCEPTABLE_CODES` entry, which the menu refuses to accept.
- **Every client binds through one spelling.** `src/mcp/hitl_picker.ts` normalizes client aliases through `mapClientName` (`@konoha/kernel`), keying `claudecode` (`AskUserQuestion`), `omp` (`ask`), and `antigravity` (`ask_question` + signed fallback URL), renders OMP-style previews via `src/mcp/gate_payload.ts`, serves the web picker from the MCP process itself (port `ui_port + 1`), and never preselects an option.

Guards: `tests/test_project_konoha_mcp_guardrail.ts` tests 9-15, including a pty leg driven by `tests/helpers/pty_driver.py` that proves the CLI exits on its own.

### A Query Indexes What It Names, and Only on the Path That Can Afford It

`code_search` used to answer `root not indexed: <path>` for any directory named for the first time. `src/code_intel/auto_index.ts` stats the directory and runs a lexical-only pass (`embed: false`, `maxFiles: 5000`, `timeoutMs: 15000`); `code_index` adds vectors later.

- **Sync handlers index inline.** `resolveRoot` is one choke point, so `code_search`, `code_symbol`, `code_context`, `code_impact`, and `code_related` all inherit the behaviour.
- **Async handlers never take the blocking pass.** `prepareSearchSetupAsync` and `_resolveAnchorAsync` await `indexRepositoryAsync` (yields every four files) before the sync base runs, keeping `tools/list` answerable during a first-use index.
- **`code_status` stays read-only.** It calls `store.getRoot`; indexing there would resurrect a root `code_remove` just cleared.

Guards: `tests/test_code_intel_tools.ts` — auto-index, async yield, never-finished-row, `index_incomplete`, read-only `@genin`/`KONOHA_READONLY`, and concurrent-query deduplication.

---

## 🧱 TypeScript, `@konoha/contracts`, Backend Controllers & SvelteKit Web Console (`v2.2.42`)

1. **100% Pure TypeScript Core, CLI, Scripts & Tests (`src/`, `bin/`, `scripts/`, `tests/`, `packages/`, `apps/`, `dist/`):**
   - All authored source under `src/`, `bin/`, `scripts/`, `tests/`, `packages/`, and `apps/` is pure TypeScript (`.ts`, plus `.svelte` in `apps/web/`), with zero authored legacy `.js` files; Node.js `>=24` executes scripts and tests natively via type stripping, and `pnpm build:ts` emits runtime JS into `dist/src/` and `dist/bin/` (`package.json#bin.konoha = "dist/bin/cli.js"`, verified by `tests/test_tarball_package_cli.ts` and `tests/test_zero_legacy_js_guard.ts`).
   - `bin/lib/paths.ts#requireSrcModule` and `packages/kernel/src/config_access.ts` resolve modules cleanly across `bin/`, `dist/bin/`, `src/`, `dist/src/`, and flat `~/.konoha/` mirrors.
2. **Workspace Packages & ADR-0001/ADR-0002 Layering:**
   - Workspace packages under `packages/` are `adapters`, `contracts`, `domain`, `kernel`, `motion`, `primitives` (6 code libraries), and `skills`; app composition roots under `apps/` are `cli`, `mcp-server`, and `web`.
   - `packages/contracts/` (`@konoha/contracts`) defines pure TypeScript port interfaces (`DbPort`, `SkillIndexPort`, `TaskStorePort`, `GatePort`, `ToolRegistryPort`) with zero runtime imports (`tests/test_contracts_ports.ts`).
   - `scripts/check_layers.ts --enforce` (`pnpm check:layers`) validates layer dependencies across `contracts`, `primitives`, `kernel`, `domain`, `adapters`, and `apps` over `.ts` and `.svelte` sources (ignoring `import type`/`export type`; `28` cross-domain edges, `9` workspace packages / `19` workspace edges, `533` files / `1,907` AST edges, `172` cross-package, `35` exempted, `0` violating).
   - **Active Backend HTTP Architecture:** Active HTTP/SSE/HITL implementation lives in `packages/adapters/src/http/`, with `src/web_server.ts` as the application entry/facade and controllers under `packages/adapters/src/http/web/controllers/`, bound to `127.0.0.1:1404` via `konoha ui start` or OS daemon `konoha service install` (`bin/lib/ui_service.ts`).
3. **Svelte 5 / SvelteKit 3 Frontend (`apps/web/`):**
   - Powered by **Svelte 5** (`^5.59.2`), **SvelteKit 3** (`@sveltejs/kit` `^3.4.1`, `@sveltejs/adapter-node`), **Tailwind CSS v4**, **Vite 8**, and **Three.js** (`0.187.0`).
   - Verified with `pnpm --dir apps/web run check`, `pnpm build:web`, and Playwright E2E (`pnpm test:e2e`, excluding `yamanaka_3d_studio.spec.ts`).
   - `/api/v1/system/metrics` uses non-blocking `getGpuTelemetryAsync` (`packages/kernel/src/gpu_telemetry.ts` + pre-warmed in `packages/adapters/src/http/web_server.ts` via `src/web_server.ts` facade) so `nvidia-smi` never blocks the Node event loop.

---

## 📡 Transports & Runtime Layout Rules (`~/.konoha/`)

- **stdio**: Primary low-latency JSON-RPC transport (`src/file_tools_launcher.ts`, `src/file_tools_mcp.ts`) serializing only `WORKFLOW_GRAPH_TOOLS` (`['sannin']`) via `src/mcp/request_scheduler.ts`, with orphan exit via `packages/kernel/src/mcp_orphan_guard.ts`.
- **HTTP / SSE (`127.0.0.1:1404`) & Outbound PQ TLS**: Active HTTP/SSE/HITL implementation in `packages/adapters/src/http/` (`src/web_server.ts` facade), CSRF/Argon2id + 256-bit hex session security (`packages/kernel/src/auth.ts`, `packages/kernel/src/session_token.ts` with 128-bit persisted compatibility), TLS 1.3 `X25519MLKEM768` preference across 6 outbound HTTPS/HTTP2 paths (`packages/kernel/src/tls_post_quantum.ts`, `hybrid_pq` vs `classical_fallback`), SSE `/api/v1/events`, and SvelteKit adapter-node build (`apps/web/build/`).
- **HITL Web Picker (`127.0.0.1:1405`)**: Capability-signed Gate 1/2 HTML picker (`src/mcp/hitl_picker_server.ts`) hosted by the MCP process on `ui_port + 1` so it never squats `1404`.
- **Database (`~/.konoha/konoha.db`)**: Built-in `node:sqlite` (`packages/kernel/src/sqlite_driver.ts`, `packages/kernel/src/db.ts`) with WAL mode, `PRAGMA user_version = 12` (`packages/kernel/src/db_schema.ts`, **56 raw / 40 declared tables**, including `vault_credentials`, `vault_policies`, `vault_audit`), and separate `~/.konoha/akatsuki-lab/lab.db` (`packages/domain/src/workflow/akatsuki/lab_db.ts`). Root `src/` paths are compatibility re-exports where retained.
- **Runtime Mirror (`~/.konoha/`)**: `src/` is mirrored with nested directories (`mcp/`, `workflow/`, `web/`, `bridge/`, `code_intel/`). `bin/commands/doctor_runtime.ts` purges flattened invalid directories, and `bin/lib/upgrade_verify.ts` (`pruneStaleDistArtifacts`, `pruneRemovedMirrorFiles`) strips stale `dist/package.json`, `dist/mcp_tool_manifest.json`, and deleted mirror files.
- **OS Service (`konoha service`)**: `bin/lib/ui_service.ts` installs/repairs `konoha-ui.service` (`systemd --user` on Linux) or `com.konoha.ui.plist` (`launchd` on macOS) running `<BIN_DIR>/cli.js ui start --port=1404 --host=127.0.0.1 --no-open`; `bin/commands/doctor_services.ts` repairs broken pre-existing units (`ui daemon` → `ui start`) without auto-installing absent units.
- **Self-Upgrade Pipeline (`bin/commands/upgrade.ts`, `bin/lib/upgrade_pm.ts`, `bin/lib/upgrade_registry.ts`, `bin/lib/upgrade_verify.ts`)**: orders `npm`, `pnpm`, and `yarn` with the owning package manager first (`detectOwningPackageManager`), runs package managers from neutral `os.tmpdir()` without caller workspace `INIT_CWD`/`npm_config_local_prefix` env vars, sets `npm_config_min_release_age=0` and `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`, tries Stage 1 registry specs across candidate PMs before Stage 2 validated direct npm `.tgz` URLs (`buildRegistryTarballUrl`) and Stage 3 `github:andycungkrinx91/konoha#<tag>` (`safeGitTag`), and verifies `konoha --version` + runtime boot probe (`bin/lib/runtime_boot_probe.ts`).

---

## 🎨 Dynamic Konoha Website Builder & Opt-In Runtime UI (`v2.2.42`)

When scaffolding websites (`konoha.build_from_text` or `konoha.build_from_source`), `@jonin` composes domain-authentic layouts across **Next.js, SvelteKit, Nuxt, Angular**:
- **Brief-Derived Design**: 9-field `design_brief` + 16 inferred domain hints; semantic CSS custom properties with WCAG AA contrast; zero hardcoded template archetypes or emojis.
- **Opt-In Runtime Streaming UI (`src/mcp/generative_ui/`, `docs/architecture/GENERATIVE-UI-DSL.md`)**: Validates `kui-1` NDJSON chunks via Zod with XSS/URL filtering (`XSS_PAYLOAD`, `DISALLOWED_URL`), routes inference solely through Konoha's model router, and targets `GENERATIVE_UI_TARGETS` (`nextjs`, `sveltekit`, `nuxt`, `angular`) with per-framework Phosphor icon packages (`tests/test_generative_ui_stream.ts`).
- **Live Browser Monitor (`src/workflow/jonin-builder/live_browser_monitor.ts`) & Project Skill Generator (`src/workflow/jonin-builder/project_skill_generator.ts`)**: Audits responsive viewports, zero console errors, zero emojis, and indexes `<project>/.agents/skills/<slug>-frontend-maintenance/SKILL.md`.
- **Mandatory Brand Signature**: `<meta name="generator" content="Build by konoha">` + visible `Build by konoha` footer (exempted in `src/workflow/jonin-builder/ai_detector.ts`).
