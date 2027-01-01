# Konoha Canonical API Snapshot

**Document Version:** 2.2.45  
**Date:** 2026-12-14  
**Status:** Machine-Readable & Authoritative Architecture Snapshot (v2.2.45)

---

## 1. Canonical MCP Tools (Active Advertised Roster)

All tools (61 active) are served through the `konoha` MCP server over stdio JSON-RPC.

| Tool Name | Parameters | Purpose | Return Schema |
|---|---|---|---|
| `read_file_head` | `path?: string, file_path?: string, filepath?: string, max_lines?: number` | Read the first N lines of a file. Use the outline first for large files, read ranges aligned to symbols, never re-read overlapping ranges. | Line-numbered text content |
| `read_file_range` | `path?: string, file_path?: string, filepath?: string, start_line?: number, end_line?: number` | Read a bounded inclusive line range. Use the outline first for large files, read ranges aligned to symbols, never re-read overlapping ranges. | Line-numbered text content |
| `file_info` | `path?: string, file_path?: string, filepath?: string` | Return file metadata. | JSON metadata object |
| `token_efficient_grep` | `pattern: string, dir?: string, path?: string, file_path?: string, filepath?: string, glob?: string, file_glob?: string, ignore_case?: boolean, max_matches?: number` | Search text with a bounded result count. | JSON match array with line numbers |
| `get_file_structure` | `path?: string, dir?: string, dir_path?: string, page?: number, limit?: number, page_size?: number` | Return a compact class and function signature map. Use the outline first for large files, read ranges aligned to symbols, never re-read overlapping ranges. | ASCII directory tree |
| `find_files_clean` | `pattern?: string, dir?: string, path?: string, limit?: number` | Find files while skipping build and VCS noise. Call on the workspace root (dir='.') or parent directory first when a path is unknown or missing (exists: false). | JSON file list object |
| `website_ai_detector` | `target?: string, path?: string, url?: string` | Scan site/file/URL for AI-generation fingerprints. | Heuristic score object |
| `docs_ai_detector` | `file_path?: string, target?: string` | Scan doc for structure/pattern flags (0-100). | Heuristic score object (0-100) |
| `get_resolved_task_dir` | `task_dir?: string` | Resolve an isolated task directory. | Absolute path string |
| `find_skill` | `keyword: string, limit?: number, agent?: string, compact?: boolean, task_id?: string, session_id?: string, client?: string, flow_hash?: string, language?: string, task_dir?: string, full?: boolean` | Search indexed skills across repositories. | JSON array of matched skills & snippets |
| `list_skills` | `agent?: string, fields?: array, limit?: number, offset?: number, type?: string, filter?: string, include_references?: boolean` | List indexed skills. | JSON array of skill records |
| `get_skill` | `name: string, agent?: string, token_budget?: number, section?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, language?: string, task_dir?: string, full?: boolean` | Retrieve a skill or reference by name. | Markdown skill text with section metadata |
| `use_skills` | `skills?: any, skill?: string, names?: any, name?: string, agent?: string, token_budget?: number, budget?: number, section?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, language?: string, task_dir?: string, full?: boolean` | Activate skill(s) by name from DB with mirror fallback. | Skill activation & guidelines JSON |
| `optimize_report` | `keyword?: string, agent?: string` | Analyze skill token footprint. | Formatted skill token analysis |
| `build_from_source` | `name: string, source_dir: string, framework: string, taste_dials?: object` | Return a source-fidelity build specification. | Structured JSON specification |
| `build_from_text` | `name: string, description: string, framework: string, taste_dials?: object` | Return a text-driven build specification. | Structured JSON specification |
| `sannin` | `task?: string, context?: string, constraints?: string, skills?: array, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, token_budget?: number, auto_signoff?: boolean, choice?: string, refinement?: string` | Route and orchestrate a task. | Structured task result JSON |
| `kage` | `task?: string, context?: string, constraints?: string, skills?: array, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, instructions?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, token_budget?: number` | Delegate architecture or review work to Kage. | Confidence report & verdict JSON |
| `jonin` | `task?: string, context?: string, constraints?: string, skills?: array, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, instructions?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, full?: boolean` | Delegate frontend work to Jonin. | UI implementation results JSON |
| `anbu` | `task?: string, context?: string, constraints?: string, skills?: array, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, instructions?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, full?: boolean` | Delegate backend or DevOps work to Anbu. | Backend implementation results JSON |
| `akatsuki` | `task?: string, context?: string, constraints?: string, skills?: array, workflow_type?: string, scope?: string, authorization?: string, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, instructions?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, tools?: array, target?: string, custom_tools?: array, allow_controlled_exploit_verification?: boolean, allow_external_scope?: boolean, engine?: string, lab_name?: string, report?: object, authorized?: boolean` | Delegate authorized red-team, blue-team, or security audit work to Akatsuki. | Security review & penetration testing report JSON |
| `yamanaka` | `task?: string, context?: string, constraints?: string, skills?: array, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, instructions?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, source_mode?: string, image_path?: string, target_polycount?: number, texture_resolution?: number, compute?: string, preset?: string, mode?: string, output_type?: string, art_style?: string` | Pure-script 2D/3D art, video, and headless Forma 3D. | JSON result object |
| `akatsuki_init` | `action?: string, engines?: string, profile?: string, lab_name?: string, tool?: object, query?: string, category?: string` | Initialize Akatsuki Red-Team Lab containers (Docker, LXC, or both), manage offensive toolsets, and query Kali tool catalog. | JSON result object |
| `chunin` | `task?: string, context?: string, constraints?: string, skills?: array, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, instructions?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, breadth?: number, depth?: number, output_mode?: string, use_knowledge_cache?: boolean` | Delegate research work to Chunin. | Citation-backed report JSON |
| `tokubetsu_jonin` | `task?: string, context?: string, constraints?: string, skills?: array, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, instructions?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, full?: boolean` | Delegate documentation work to Tokubetsu-Jonin. | Generated documentation JSON |
| `genin` | `task?: string, context?: string, constraints?: string, skills?: array, taste_dials?: object, project_path?: string, task_dir?: string, prompt?: string, instructions?: string, task_id?: string, session_id?: string, client?: string, flow_hash?: string, full?: boolean` | Delegate codebase exploration to Genin. | Structured exploration report JSON |
| `report_from_agent` | `agent_name: string, summary: string, status?: string, files_created?: array, files_modified?: array, learnings?: array, project_path?: string, task_dir?: string, dispatch_id?: string, task_id?: string, session_id?: string, client?: string, validation?: array, ui_surface?: string, ui_opt_out?: boolean` | Record a structured agent result. | Checkpoint confirmation JSON |
| `get_project_context` | `project_path?: string` | Get project context and memories. | JSON context object |
| `save_project_context` | `project_path?: string, context_summary: string, tech_stack?: object` | Save project invariants. | Save confirmation JSON |
| `query_project_memory` | `query?: string, project_path?: string, agent_name?: string, memory_type?: string, limit?: number` | Query project-scoped memories. | JSON match list |
| `web_search` | `query: string, num_results?: number, search_depth?: string, exclude_urls?: array` | Search the web with fallback providers. | Search result JSON with citations |
| `image_search` | `query: string, num_results?: number` | Search the web for images with the independent DuckDuckGo Images tool (share-licence filter). | JSON result object |
| `migrate_skills` | `force?: boolean, skills?: array, skills_dir?: string` | Re-index skills into SQLite FTS5 for ranked search. Optional: `find_skill`, `get_skill`, and `list_skills` also read the project skill tree. | Migration summary JSON |
| `save_persona_memory` | `agent_name: string, content: string, title?: string, memory_type?: string, tags?: string, importance?: number, domain?: string, source_type?: string, source_ref?: string, verification_status?: string, confidence?: number, action?: string, target_id?: string, reason?: string` | Save a persona memory. | Record ID confirmation |
| `query_persona_memory` | `agent_name: string, query?: string, memory_type?: string, limit?: number, domain?: string, confirmed_only?: boolean, include_inactive?: boolean` | Query persona memories. | Matched persona records JSON |
| `list_persona_memories` | `agent_name?: string, memory_type?: string, limit?: number, domain?: string, confirmed_only?: boolean, include_inactive?: boolean` | List persona memories. | Persona record list JSON |
| `delete_persona_memory` | `id: string` | Delete a persona memory. | Deletion confirmation JSON |
| `check_readiness` | `task: string, project_path?: string` | Check task prompt readiness before dispatch. | Gate approval status JSON |
| `get_task_evidence` | `task_id: string` | Retrieve validation evidence for a task. | Evidence log JSON |
| `get_slop_findings` | `task_id: string` | Retrieve anti-slop scan findings and report for a task. | Anti-slop scanner report JSON |
| `anti_slop` | `project_path?: string, files?: any, changed_files?: array, task_id?: string, strict?: boolean, gate_stage?: string` | Zero-AI-Slop audit of changed files or target paths for Kage review; requires 100/100 and zero findings. | Audit report or structured result JSON |
| `qa_codify` | `flow_path: string, out_path: string, name: string, lang?: string, skip_verification?: boolean` | Deterministically compiles a flow JSON file into a Playwright test specification after verifying it with the project's Playwright runner. | Playwright spec compilation confirmation JSON |
| `qa_e2e_run` | `project_path: string, grep?: string, last_failed?: boolean, max_failures?: integer, headed?: boolean, timeout_ms?: integer` | Run Playwright E2E regression suites with JSON reporting; returns a compact summary under 2,000 chars with a verifiable run_id. | Structured E2E execution summary JSON |
| `get_soul` | `agent_name?: string, project_path?: string, raw?: boolean` | Retrieve the Soul of Konoha (Ninja's Soul), universal shinobi tenets, and archetype persona voice for agents. | Soul document or structured data JSON |
| `document_create` | `output_path: string, format?: string, title: string, subtitle?: string, author?: string, classification?: string, date?: string, sections?: array` | Create publication-grade DOCX or PDF from structured content. | Document generation result JSON |
| `spreadsheet_create` | `output_path: string, author?: string, sheets: array` | Create XLSX spreadsheet with multiple sheets, formulas, and professional styling. | Spreadsheet generation result JSON |
| `presentation_create` | `output_path: string, title: string, subtitle?: string, author?: string, slides: array` | Create modern 16:9 widescreen PPTX presentation from outline and slide specifications. | Presentation generation result JSON |
| `diagram_create` | `output_path: string, title: string, width?: number, height?: number, nodes: array, edges?: array, groups?: array, formats?: array` | Generate scalable SVG architecture diagram from structured nodes and edges, optionally with Mermaid source and an animated WebP. | Diagram generation result JSON |
| `animation_export` | `input_path?: string, html_content?: string, output_path: string, format?: string, duration_ms?: number, duration_sec?: number, fps?: number, width?: number, height?: number` | Convert a diagram SVG (or raw html_content) into an animated WebP, GIF, or static PNG. | Animation export result with format & frame metadata JSON |
| `diagram_export` | `output_path: string, mermaid_path?: string, webp_path?: string, title: string, nodes: array, edges?: array, groups?: array, direction?: string, orientation?: string, duration_sec?: number, fps?: number, width?: number, height?: number` | Render one diagram model to Mermaid, animated WebP and SVG in one call. | JSON result object |
| `code_index` | `root?: string, force?: boolean, max_files?: number, timeout_ms?: number, verify?: string, embed?: boolean` | Incrementally index repo AST, symbols, chunks, and embeddings into Konoha DB. | Index summary JSON: files, symbols, chunks, changed and removed counts |
| `code_search` | `query: string, root?: string, limit?: number, filter?: string` | Hybrid AST/FTS5 + vector + cross-encoder search over indexed code chunks. | Ranked hit list JSON with path, root, root_hash, line span, bm25 score and snippet |
| `code_symbol` | `name: string, root?: string` | Look up symbol definitions by exact name. Sets ambiguous=true when more than one file defines the name. | Symbol definition list JSON with root, root_hash, kind, parent, span and signature |
| `code_context` | `file: string, root?: string, start_line?: number, end_line?: number` | Return indexed source text for a file, optionally limited to a line range. | Indexed source JSON with root and root_hash for a file or line window |
| `code_impact` | `name: string, root?: string, max_depth?: number, max_nodes?: number` | Reverse reachability: which symbols reference the named symbol, transitively, up to a bounded depth. | Reverse-dependency list JSON with root, root_hash, depth and enclosing symbol |
| `code_related` | `file?: string, symbol?: string, root?: string, limit?: number, filter?: string` | Find files structurally and semantically related to a file or symbol. | Related chunks and call-graph neighbors JSON |
| `code_status` | `root?: string` | List indexed repository roots with file, symbol, and chunk counts. | Indexed root list JSON with status, counts and last index time |
| `code_remove` | `root?: string` | Delete a repository root and all of its indexed rows. | Removal confirmation JSON |
| `vault_list` | `kind?: string, host?: string` | List stored vault credential metadata (names, kinds, policies; never secrets). | Vault lock status and non-secret credential metadata list JSON |
| `vault_run` | `credential: string, tool: string, target?: string, args?: array, method?: string, path?: string, headers?: object, body?: string, timeout_ms?: number, inject_mode?: string, cwd?: string, stdin?: string, env_overrides?: object, agent?: string, client?: string, session_id?: string` | Execute a brokered tool or HTTP call with a vault credential without exposing secret values. | Brokered execution result JSON (exit_code, redacted stdout/stderr, redaction_hits) |
| `cve_lookup` | `cve_id?: string, query?: string, severity?: string, year?: string, vendor?: string, product?: string, ecosystem?: string, kev_only?: boolean, mode?: string, limit?: integer` | Query Konoha local CVE store (exact ID/alias, FTS5, or hybrid evidence only; never an applicability verdict). | JSON result object |
---

## 2. Canonical Subagents Roster

| Agent Key | Type Name | Skill Package | Primary Role |
|---|---|---|---|
| `sannin` | `sannin` | `sannin-skill` | Router & task triage |
| `genin` | `genin` | `genin-skill` | Code exploration & dependency mapping |
| `kage` | `kage` | `kage-skill` | Architecture decisions & code review |
| `chunin` | `chunin` | `chunin-skill` | Web research & documentation lookup |
| `jonin` | `jonin` | `jonin-skill` | Frontend development & UI design matching |
| `anbu` | `anbu` | `anbu-skill` | Backend dev, DevOps, infrastructure, testing |
| `tokubetsu-jonin` | `tokubetsu_jonin` | `tokubetsu-jonin-skill` | Documentation, specs, runbooks, reports |
| `akatsuki` | `akatsuki` | `akatsuki-skill` | Red-team penetration testing, blue-team defensive auditing & security review gates |
| `yamanaka` | `yamanaka` | `yamanaka-skill` | 2D & 3D generative art: headless Forma 3D watertight synthesis (zero Blender) & unlocked pure-script 2D/3D cinematic image & video studio |

---

## 3. Canonical Storage Architecture

Main application tables reside in `~/.konoha/konoha.db` (`WAL` journal mode, `CURRENT_SCHEMA_VERSION = 12`, `56` base tables: `40` declared + `16` FTS5 shadow tables, managed by `@konoha/kernel` in `packages/kernel/`). Akatsuki Lab isolation resides in a physically separate store at `~/.konoha/akatsuki-lab/lab.db` (`lab_runs`, `lab_tool_invocations`, `kali_tools`, `red_skill_audit`):

| Table | Engine | Purpose |
|---|---|---|
| `skills`, `skills_fts` | Relational + FTS5 | Indexed skill/reference catalog and full-text index |
| `skill_chunks` | Relational + BLOB | 384-dim IBM Granite embeddings for skill retrieval |
| `projects` | Relational | Workspace profiles, detected stacks, invariants, and SDLC/advisor settings |
| `persona_memories`, `persona_memories_fts` | Relational + FTS5 | Provenance-aware knowledge brain across `persona`, `project`, `episodic`, `session`, and `knowledge` domains |
| `memory_audit_events` | Relational | Immutable append-only audit log for memory corrections, withdrawals, and maintenance runs |
| `memory_relations` | Relational | Deterministic evidence-backed knowledge graph edges |
| `agents`, `soul_archetypes` | Relational | Subagent configurations, model assignments, and Ninja's Soul directives |
| `sdlc_tasks` | Relational | SDLC governance tasks, DoR checklists, anti-slop cycles, and JSON validation evidence |
| `code_index_roots`, `code_files`, `code_symbols`, `code_refs`, `code_edges`, `code_chunks`, `code_chunks_fts` | Relational + FTS5 | Native Tree-sitter WASM AST + FTS5 + vector code intelligence index |
| `tool_calls` | Relational | Token savings telemetry and byte/token accounting per MCP invocation |
| `bridges` | Relational | Local LLM bridge configurations & routing targets |
| `prompt_queue` | Relational | Unified inbound task queue (`pending`, `processing`, `completed`, `failed`, `cancelled`) |
| `webhooks`, `telegram_config`, `telegram_session_targets` | Relational | Outbound webhooks (vault-encrypted secrets via `~/.konoha/.vault_key` or `KONOHA_MASTER_KEY` + `~/.konoha/.vault_salt`) and Telegram remote state |
| `active_sessions`, `lg_checkpoints`, `lg_writes` | Relational + BLOB | Client session tracking and LangGraph SQLite StateGraph checkpoints |
| `vault_credentials`, `vault_policies`, `vault_audit` | Relational | Zero-Leakage Credential Vault AES-256-GCM AAD secrets, per-credential policy rules, and redacted audit ledger |
| `schema_migrations`, `assets`, `asset_files`, `generation_jobs`, `validation_results`, `llm_requests_3d` | Relational | Schema migration ledger and Yamanaka 3D pipeline staging/asset tables (`2.2.*` UI-hidden) |

---

## 4. Canonical CLI Interfaces

Command names below come from `bin/cli.ts` dispatch. See `docs/architecture/CANONICAL-CLI.md` for flags and failure semantics.

* `konoha init [--force] [--yes]`
* `konoha reinstall` (same handler as `init`, implies `--force`)
* `konoha migrate [--clean] [--rebuild-embeddings] [--skip-embeddings]`
* `konoha embed` (same handler as `migrate`, implies `--rebuild-embeddings`)
* `konoha status`
* `konoha version` (`--version`, `-v`)
* `konoha upgrade` (`update` synonym; exits 1 when no package manager installs the target or the installed version cannot be verified)
* `konoha savings`
* `konoha doctor`
* `konoha test`
* `konoha clean`
* `konoha uninstall`
* `konoha db {check|backup|restore}`
* `konoha tui` (runs `agent list --tui`)
* `konoha help` (`--help`, `-h`)
* `konoha search <query>`
* `konoha ui {start|build}`
* `konoha service {...}`
* `konoha auth reset`
* `konoha bridge {list|status|create|enable|disable|delete|start|stop|restart|models}`
* `konoha queue {...}`
* `konoha telegram {...}`
* `konoha webhook | webhooks {...}`
* `konoha detect-ai <target>`
* `konoha detect-docs <file>`
* `konoha skill {...}`
* `konoha akatsuki {...}`
* `konoha agent {...}`
* `konoha run-agent {...}`
* `konoha data {view|memory|add|search|delete|correct|withdraw|history|graph|maintain|revert|export|prune|vacuum|backup|rebuild-fts|check|restore}`
* `konoha soul [...args]`
* `konoha project {...}`
* `konoha task {list|show|plan|brief|todo|slop|delete|clear}`
* `konoha mode [...]`
* `konoha config {list|get|set|unset|backup|backups|restore}`
* `konoha vault {list|run|add|view|delete|import|rotate|rekey|unlock|lock|policy|audit|doctor}`
* `konoha yamanaka "<prompt>" [--preset <name>] [--mode 2d|3d] [--list-presets] [--run] [--json]`

---

## 5. Canonical HTTP API Extensions

Loopback Web Console endpoints (`http://127.0.0.1:1404`) live in `packages/adapters/src/http/web/controllers/`:

- **Task workflow visibility (`sdlc_controller.ts`)**: `GET /api/v1/tasks/:id` and `GET /api/v1/sdlc/tasks/:id` return `{ task, gate, workflow, workflow_error? }`, where `workflow` exposes `{ phase, plan, plan_path, brief, tasks, workflow_error? }`. When `status.json` or `PLAN.md` is missing or unreadable, the response sets top-level `workflow_error` (and `workflow.workflow_error`) cleanly instead of swallowing read errors.
- **Yamanaka studio presets (`yamanaka_studio_controller.ts`)**: `GET /api/v1/yamanaka/presets` returns `{ success: true, presets }` listing all five curated styles (`product_shot`, `character`, `room`, `logo_3d`, `cinematic`). Both `POST /api/v1/yamanaka/storyboard/generate` and `POST /api/v1/yamanaka/anime/generate` also accept optional `preset` and `mode` (`2d` | `3d`) overrides alongside `prompt`.
- **Zero-Leakage Credential Vault (`vault_controller.ts`, `vault_hitl_queue.ts`)**: Live-session-strict endpoints under `/api/v1/vault/*` (`GET /status`, `GET/POST /credentials`, `GET/PATCH/DELETE /credentials/:name`, `POST /import`, `POST /unlock`, `POST /lock`, `GET /audit`, `GET /hitl/pending`, `POST /hitl/:id/decision`) with constant-time unlock rate limiting (`429`) and SSE HITL broadcasts (`vault_updated`, `vault_hitl_pending`, `vault_hitl_resolved`).

---

## 6. Client Coding Agent ACP & Headless CLI Targets

`src/mcp/three_asset/client_agent_targets.ts` and `src/mcp/three_asset/client_agent_chat.ts` route 2D and 3D model calls through installed local coding-agent harnesses without requiring external API keys or a running `9router` proxy (`model_router.ts` and `model_router_chat.ts`):

- **ACP stdio transport (`ACP_CAPABLE_CLIENTS = ['antigravity', 'commandcode']`)**: `resolveClientHarnessExecutable` and `buildClientAgentChatTargets` mark `antigravity` (`agy`) and `commandcode` (`command-code`) as ACP-capable (`acp://<client>/<model>`). `runAcpSessionChat` drives stdio JSON-RPC (`initialize`, `session/new`, optional `session/set_model`, `session/prompt`) and attaches multimodal image blocks when `agentCapabilities.promptCapabilities.image` is enabled. If `commandcode` ACP fails with an auth or protocol rejection (without attached images), `executeClientAgentChat` falls back to headless CLI single-turn execution.
- **Headless CLI fallback for the other six harnesses**: `claude`, `codex`, `opencode`, `omp`, `pi`, and `cursor` (`cursor-agent` / `agent`) run single-turn text prompts (`textOnly: true`, `cli://<client>/<model>`) via `runCliSingleTurnChat` and `buildCliChatArgs` (`-p`, `exec --json`, or `run --format json`), aborting immediately with HTTP `401` (`authRequired: true`) if the CLI asks for interactive sign-in.
- **Antigravity ToS guardrails**: three enforced boundaries protect local `agy` sessions:
  1. *Explicit opt-in only*: `isExplicitAntigravitySelection` keeps `antigravity` out of `fallbackTargets` and strips it from `resolveChatTargets()` unless the caller explicitly picks `antigravity`, `agy`, `client:antigravity`, or an Antigravity model ID. Silent failover never reaches `agy`.
  2. *Zero retries and no CLI fallback*: `executeClientAgentChat` fails loudly on the first Antigravity error without falling back to `-p` CLI, and `recordTargetFailure` blacklists the Antigravity `baseUrl` for the active request on any failure including `429`.
  3. *Serialized non-interactive execution*: `enqueueAntigravityCall` queues all Antigravity requests sequentially (`antigravityCallChain`) so concurrent callers never burst parallel sessions, while `buildNonInteractiveClientEnv` strips `DISPLAY` and `WAYLAND_DISPLAY`, sets `BROWSER=/bin/false`, and passes `--disable-telemetry --sandbox --include-default-customizations=false` to block browser auth popups.
