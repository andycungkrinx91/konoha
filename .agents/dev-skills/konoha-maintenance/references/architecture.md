# Konoha System Architecture & MCP Server Specifications (v2.2.45)

Technical specification of the Konoha MCP Server architecture, 61 canonical tools, TypeScript runtime + `@konoha/contracts` layer model, Fail-Closed Credential Redaction (#105), Native CVE Intelligence (#102), Zero-Leakage Credential Vault, Blue-Team defensive security skill suite, Svelte 5 / SvelteKit 3 Web Console (`apps/web/`), parallel worktree isolation, Real-Time Idle `@advisor`, and dynamic website builder invariants.

---

## System Architecture Overview

Konoha operates as a Model Context Protocol (MCP) orchestrator and multi-agent coordination server. It serves all **61 canonical tools** (`0` deprecated aliases) over standard MCP transports and achieves a **60% to 90% token reduction** across 8 AI coding clients:
- **Antigravity IDE/CLI** (`~/.gemini/config/mcp_config.json`, hooks)
- **Cursor IDE/CLI** (`~/.cursor/mcp.json`, `~/.cursor/rules/`)
- **Claude Code** (`~/.claude.json`, `~/.claude/settings.json`)
- **OpenCode** (`~/.config/opencode/opencode.json`)
- **Command Code** (`~/.commandcode/mcp.json`)
- **Codex** (`~/.codex/config.toml`, `~/.codex/AGENTS.md`)
- **Pi (pi.dev)** (`~/.pi/agent/mcp.json` via the `pi-mcp-adapter` extension)
- **OMP** (`~/.omp/agent/mcp.json`, `~/.omp/agent/AGENTS.md`)

---

## Canonical MCP Tools & Server Boundaries

All **61 canonical MCP tools** live in `src/mcp_tool_manifest.json` (`0` deprecated compatibility aliases; retired aliases left the tree in `v2.2.26`) and route through `src/file_tools_router.ts` and `src/mcp/tool_dispatch.ts`:

| Category | Tools | Primary Purpose |
|---|---|---|
| **Orchestration & Workflow** | `sannin`, `check_readiness`, `get_resolved_task_dir`, `report_from_agent`, `get_task_evidence`, `get_slop_findings`, `qa_codify`, `qa_e2e_run` | Request triage, LangGraph StateGraph execution, Real-Time Idle `@advisor` inspection, test codification, E2E runner. |
| **Skill & Knowledge RAG** | `find_skill`, `get_skill`, `list_skills`, `use_skills`, `migrate_skills`, `optimize_report` | SQLite FTS5 RAG search merged with the project skill tree (`.agents/skills` + sibling roots via `getSkillReadRoots`), compact multi-skill digest (`<= 6,400 bytes`), on-demand skill retrieval, token footprint analysis. `migrate_skills` adds ranking, not access. |
| **Bounded File Operations** | `read_file_head`, `read_file_range`, `token_efficient_grep`, `file_info`, `get_file_structure`, `find_files_clean` | Bounded file I/O, token-capped grepping, symbol outline preview. |
| **Native Code Intelligence** | `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, `code_remove` | In-process SQLite FTS5 + Tree-sitter WASM AST code indexing, definition-first search, and symbol/impact graph. |
| **Specialist Subagents** | `kage`, `jonin`, `anbu`, `chunin`, `tokubetsu_jonin`, `genin`, `akatsuki`, `yamanaka` | Direct invocation of the 8 specialist personas (`@sannin` stays router-only). |
| **Security & Auditing** | `akatsuki_init`, `anti_slop`, `docs_ai_detector`, `website_ai_detector` | Dual-mode red/blue security, Zero-AI-Slop audit, AI detection. |
| **Zero-Leakage Vault** | `vault_list`, `vault_run` | Agent-safe credential metadata listing and brokered execution (`packages/domain/src/vault/`, `packages/kernel/src/vault_*`, live-session-only `vault_controller.ts`). |
| **Native CVE Intelligence** | `cve_lookup` | Local sanitized CVE lookup and hybrid/FTS5 search against isolated schema `v13` (`cve_*`) tables (`src/mcp/cve_tools.ts`, `packages/domain/src/cve/`, `packages/kernel/src/cve_schema_ddl.ts`). |
| **Document Engineering** | `document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `diagram_export`, `animation_export` | Native DOCX/PDF, XLSX, PPTX, SVG/Mermaid diagrams, and animated WebP exports. |
| **Web & Research** | `web_search`, `image_search`, `build_from_text`, `build_from_source` | Live web & image research and dynamic website scaffolding specification generators. |
| **Memory & Context** | `get_project_context`, `save_project_context`, `query_project_memory`, `save_persona_memory`, `query_persona_memory`, `list_persona_memories`, `delete_persona_memory`, `get_soul` | Project invariants, flow-bounded persona memories, and soul archetypes. |

The `aislop_scan`, `aislop_why`, `aislop_fix`, and `aislop_baseline` tools are **not** Konoha tools. A separate Aislop MCP server (`npx -y --prefer-offline -p aislop@latest aislop-mcp`) exposes them, so they stay absent from `src/mcp_tool_manifest.json` and `src/mcp/tool_dispatch.ts`. The 61-tool count covers Konoha's own surface only.

### Strict Tool Boundaries
1. **Repository Code Search**: Always call native code intelligence tools (`code_search`, `code_symbol`, `code_impact`) with the absolute repository root. Never substitute raw grep, find, cat, or Konoha skill tools for code exploration.
2. **Skill Discovery**: Always call Konoha MCP (`konoha.find_skill`, `konoha.get_skill`, `konoha.use_skills`). Never search for skills with `code_search`.
3. **File Inspection**: Always use Konoha bounded tools (`read_file_range`, `read_file_head`, `token_efficient_grep`). Never run raw shell `cat` or `grep`.
4. **Shell Execution**: Always prefix shell commands with `rtk <command>`.

### The Project Guardrail Is an Architecture Boundary, Not a Lint Rule

`src/project_konoha_mcp_guardrail.ts` evaluates every tool call and shell command before execution, and it can refuse. Each refusal acts as a **branchable decision**, not a dead end:

- **`GUARDRAIL_REMEDIATION`** maps every denial code to a concrete next action so refusals never arrive as a bare error string.
- **`--hitl`** opens a menu on the controlling terminal (`/dev/tty`, or `CONIN$`/`CONOUT$` on Windows) when stdin is a pipe, recording a code+tool-scoped risk acceptance capped at a one-hour TTL. Hooks stay non-interactive and fail-closed. `KONOHA_GUARD_NO_TTY=1` can only force a block, never grant an exception.
- **The exception store is an attack surface.** Only `packages/kernel/src/guardrail_exceptions.ts` may write `.konoha/guardrail-exceptions.json` and `.konoha/guardrail-audit.jsonl`. Any tool path attempting to write them triggers a `NON_ACCEPTABLE_CODES` denial that the menu refuses to override.
- **Every client binds through one spelling.** `src/mcp/hitl_picker.ts` normalizes client aliases through `mapClientName` (`@konoha/kernel`), keying `claudecode` (`AskUserQuestion`), `omp` (`ask`), and `antigravity` (`ask_question` + signed fallback URL). It renders OMP-style previews via `src/mcp/gate_payload.ts`, serves the web picker from the MCP process itself (port `ui_port + 1`), and never preselects an option.

Guards: `tests/test_project_konoha_mcp_guardrail.ts` tests 9 to 15, including a pty leg driven by `tests/helpers/pty_driver.py` proving the CLI exits cleanly on its own.

### A Query Indexes What It Names, and Only on the Path That Can Afford It

`code_search` used to fail with `root not indexed: <path>` on any newly named directory. Now `src/code_intel/auto_index.ts` stats the directory and executes a lexical-only pass (`embed: false`, `maxFiles: 5000`, `timeoutMs: 15000`). Callers can add vector embeddings later via `code_index`.

- **Sync handlers index inline.** `resolveRoot` forms one choke point shared by `code_search`, `code_symbol`, `code_context`, `code_impact`, and `code_related`.
- **Async handlers never block the loop.** `prepareSearchSetupAsync` and `_resolveAnchorAsync` await `indexRepositoryAsync` (yielding every four files) before the sync base runs, keeping `tools/list` responsive during first-use indexing.
- **`code_status` stays read-only.** It calls `store.getRoot` directly so status checks never resurrect a root cleared by `code_remove`.

Guards: `tests/test_code_intel_tools.ts` covers auto-index, async yield, never-finished-row, `index_incomplete`, read-only `@genin`/`KONOHA_READONLY`, and concurrent-query deduplication.

---

## TypeScript, `@konoha/contracts`, Backend Controllers & SvelteKit Web Console (`v2.2.45`)

1. **Pure TypeScript Core, CLI, Scripts & Tests (`src/`, `bin/`, `scripts/`, `tests/`, `packages/`, `apps/`, `dist/`):**
   - All authored source across `src/`, `bin/`, `scripts/`, `tests/`, `packages/`, and `apps/` uses pure TypeScript (`.ts`, plus `.svelte` inside `apps/web/`), with zero authored legacy `.js` files. Node.js `>=24` runs scripts and tests natively via type stripping, and `pnpm build:ts` emits runtime JS into `dist/src/` and `dist/bin/` (`package.json#bin.konoha = "dist/bin/cli.js"`, verified by `tests/test_tarball_package_cli.ts` and `tests/test_zero_legacy_js_guard.ts`).
   - `bin/lib/paths.ts#requireSrcModule` and `packages/kernel/src/config_access.ts` resolve modules cleanly across `bin/`, `dist/bin/`, `src/`, `dist/src/`, and flat `~/.konoha/` mirrors.
2. **Workspace Packages & ADR-0001/ADR-0002 Layering:**
   - Workspace packages under `packages/` hold `adapters`, `contracts`, `domain`, `kernel`, `motion`, `primitives` (6 code libraries), and `skills`. App composition roots under `apps/` hold `cli`, `mcp-server`, and `web`.
   - `packages/contracts/` (`@konoha/contracts`) declares pure TypeScript port interfaces (`DbPort`, `SkillIndexPort`, `TaskStorePort`, `GatePort`, `ToolRegistryPort`) with zero runtime imports (`tests/test_contracts_ports.ts`).
   - `scripts/check_layers.ts --enforce` (`pnpm check:layers`) validates layer dependencies across `contracts`, `primitives`, `kernel`, `domain`, `adapters`, and `apps` over `.ts` and `.svelte` sources (ignoring `import type`/`export type`). Live counts: `28` cross-domain edges, `9` workspace packages / `19` workspace edges, `559` files (`.svelte: 152, .ts: 407`) / `1,992` AST source edges, `180` cross-package, `35` exempted, `0` violating.
   - **Active Backend HTTP Architecture:** Active HTTP, SSE, and HITL code lives under `packages/adapters/src/http/`, with `src/web_server.ts` acting as the entry facade and controllers under `packages/adapters/src/http/web/controllers/`. It binds `127.0.0.1:1404` through `konoha ui start` or the OS service `konoha service install` (`bin/lib/ui_service.ts`).
3. **Blue-Team Security Skill Architecture (`v2.2.44`, Issues #93, #94, #100 & #101):**
   - `src/templates/skills/akatsuki-skill/references/blue-team/` contains `39` defensive Blue-Team reference documents inside the verified `729`-file skill corpus (`rtk node scripts/audit_skill_languages.ts --strict`), visualized on Draw.io Page `21 Blue-Team Workflow` (`konoha-architecture.drawio`, `konoha-infrastructure-architecture.drawio`), `assets/konoha-flow-21-blue-team-workflow.webp`, and `docs/ALL-WORKFLOW-DIAGRAMS.md` Section 22.
   - **Issue #93 (Autonomous Pentester Defense & Six-Stage Lifecycle):** Adds 5 source-led dossiers (`strix-defense.md`, `artex-defense.md`, `shannon-defense.md`, `pentestgpt-defense.md`, `pentagi-defense.md`; detached-clone re-audited on `2026-12-26`: `0` drift on 4 baselines, `ARTEX` pin retained at `389ee96b` with 6-commit drift `5bac165c` noted, `ARTEX` `400` warn / `1,600` hard stop, `PentAGI` `7` `PROXY_URL` bypass/partial paths), upgrades shared `autonomous-pentester-defense.md`, and adds `six-stage-blue-team-lifecycle.md` enforcing strictly operator-led manual Heal with zero autonomous remote mutation.
   - **Issue #100 (Extended 25-Watchlist Pentest-Harness Research):** Adds `extended-pentest-harness-registry.md`, `pentest-harness-archetype-defense.md` (`A1`/`A2`/`A3` archetype gaps), and 20 dedicated `<slug>-defense.md` dossiers (`19` `verified`, `bugtraceai-defense.md` `source_limited`, `36` manifest sources / `80` files total; `tests/test_extended_pentest_harnesses_v2_2_44.ts`).
   - **Issues #94 & #101 (Plan-Only User-Managed Infrastructure PQC Readiness):** `pqc-infrastructure-readiness.md` covers 8 infrastructure layers, FIPS 203/204/205, 4 separated cryptographic risk domains, and zero-secret collection, strictly limited to read-only assessment, reporting, and planning (Heal, Post-Forensic, and Post-Reporting excluded; `tests/test_pqc_plan_only_skill.ts`). Distinct from Issue #90 Konoha platform controls (`packages/kernel/src/tls_post_quantum.ts`, `session_token.ts`, Vault v3).
4. **Svelte 5 / SvelteKit 3 Frontend (`apps/web/`):**
   - Runs **Svelte 5** (`^5.61.1`), **SvelteKit 3** (`@sveltejs/kit` `^3.5.3`, `@sveltejs/adapter-node`), **Tailwind CSS v4**, **Vite 8**, and **Three.js** (`0.187.0`).
   - Verified with `pnpm --dir apps/web run check`, `pnpm build:web`, and Playwright E2E (`pnpm test:e2e`, excluding `yamanaka_3d_studio.spec.ts`).
   - `/api/v1/system/metrics` calls non-blocking `getGpuTelemetryAsync` (`packages/kernel/src/gpu_telemetry.ts`, pre-warmed in `packages/adapters/src/http/web_server.ts` via `src/web_server.ts`) so `nvidia-smi` never blocks the Node event loop.

---

## Transports & Runtime Layout Rules (`~/.konoha/`)

- **stdio**: Primary low-latency JSON-RPC transport (`src/file_tools_launcher.ts`, `src/file_tools_mcp.ts`) serializing only `WORKFLOW_GRAPH_TOOLS` (`['sannin']`) via `src/mcp/request_scheduler.ts`, paired with orphan exit via `packages/kernel/src/mcp_orphan_guard.ts`.
- **HTTP / SSE (`127.0.0.1:1404`) & Outbound PQ TLS**: Active HTTP/SSE/HITL code in `packages/adapters/src/http/` (`src/web_server.ts` facade), CSRF/Argon2id + 256-bit hex session tokens (`packages/kernel/src/auth.ts`, `packages/kernel/src/session_token.ts` keeping 128-bit persisted compatibility), TLS 1.3 `X25519MLKEM768` preference across 6 outbound HTTPS/HTTP2 paths (`packages/kernel/src/tls_post_quantum.ts`, distinguishing `hybrid_pq` from `classical_fallback`), SSE `/api/v1/events`, and SvelteKit adapter-node build (`apps/web/build/`).
- **HITL Web Picker (`127.0.0.1:1405`)**: Capability-signed Gate 1/2 HTML picker (`src/mcp/hitl_picker_server.ts`) hosted by the MCP process on `ui_port + 1` so it never collides with `1404`.
- **Database (`~/.konoha/konoha.db`)**: Built-in `node:sqlite` (`packages/kernel/src/sqlite_driver.ts`, `packages/kernel/src/db.ts`) in WAL mode, `PRAGMA user_version = 13` (`packages/kernel/src/db_schema.ts`, **71 raw / 50 declared tables**, including `vault_credentials`, `vault_policies`, `vault_audit` from v12 and 10 isolated `cve_*` tables from v13), plus isolated `~/.konoha/akatsuki-lab/lab.db` (`packages/domain/src/workflow/akatsuki/lab_db.ts`). Root `src/` files act as compatibility re-exports where retained.
- **Runtime Mirror (`~/.konoha/`)**: `src/` mirrors with nested directories (`mcp/`, `workflow/`, `web/`, `bridge/`, `code_intel/`). `bin/commands/doctor_runtime.ts` strips flattened invalid directories, while `bin/lib/upgrade_verify.ts` (`pruneStaleDistArtifacts`, `pruneRemovedMirrorFiles`) removes stale `dist/package.json`, `dist/mcp_tool_manifest.json`, and deleted mirror files.
- **OS Service (`konoha service`)**: `bin/lib/ui_service.ts` installs or repairs `konoha-ui.service` (`systemd --user` on Linux) or `com.konoha.ui.plist` (`launchd` on macOS) invoking `<BIN_DIR>/cli.js ui start --port=1404 --host=127.0.0.1 --no-open`. `bin/commands/doctor_services.ts` repairs broken pre-existing units (`ui daemon` -> `ui start`) without installing absent units.
- **Self-Upgrade Pipeline (`bin/commands/upgrade.ts`, `bin/lib/upgrade_pm.ts`, `bin/lib/upgrade_pm_roots.ts`, `bin/lib/upgrade_registry.ts`, `bin/lib/upgrade_verify.ts`)**: Orders `npm`, `pnpm`, and `yarn` with the owning package manager first (`detectOwningPackageManager`), launches package managers from neutral `os.tmpdir()` stripped of caller `INIT_CWD`/`npm_config_local_prefix`, sets `npm_config_min_release_age=0` and `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`, handles Yarn Classic v1 (`yarn global dir`, `yarn cache clean`) vs Berry v2+ (skip `yarn global dir`, `yarn cache clean --all`) with PM-scoped candidate selection (`pickGlobalPackageCandidate`, Issue #98), tries Stage 1 registry specs before Stage 2 validated direct npm `.tgz` URLs (`buildRegistryTarballUrl`) and Stage 3 `github:andycungkrinx91/konoha#<tag>` (`safeGitTag`), and confirms `konoha --version` alongside a runtime boot probe (`bin/lib/runtime_boot_probe.ts`).

---

## Dynamic Konoha Website Builder & Opt-In Runtime UI (`v2.2.45`)

When scaffolding websites (`konoha.build_from_text` or `konoha.build_from_source`), `@jonin` builds domain-specific layouts for **Next.js, SvelteKit, Nuxt, and Angular**:
- **Brief-Derived Design**: 9-field `design_brief` plus 16 inferred domain hints, semantic CSS custom properties meeting WCAG AA contrast, zero hardcoded template archetypes, and zero emojis.
- **Opt-In Runtime Streaming UI (`src/mcp/generative_ui/`, `docs/architecture/GENERATIVE-UI-DSL.md`)**: Validates `kui-1` NDJSON chunks through Zod with XSS/URL filtering (`XSS_PAYLOAD`, `DISALLOWED_URL`), routes model calls strictly through Konoha's model router, and supports `GENERATIVE_UI_TARGETS` (`nextjs`, `sveltekit`, `nuxt`, `angular`) with framework-matched Phosphor icon packages (`tests/test_generative_ui_stream.ts`).
- **Live Browser Monitor (`src/workflow/jonin-builder/live_browser_monitor.ts`) & Project Skill Generator (`src/workflow/jonin-builder/project_skill_generator.ts`)**: Audits responsive viewports, zero console errors, and zero emojis, then indexes `<project>/.agents/skills/<slug>-frontend-maintenance/SKILL.md`.
- **Mandatory Brand Signature**: Emits `<meta name="generator" content="Build by konoha">` and a visible `Build by konoha` footer (exempted in `src/workflow/jonin-builder/ai_detector.ts`).
