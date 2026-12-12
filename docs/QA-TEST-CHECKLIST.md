# Konoha QA Verification & Test Checklist

> [!IMPORTANT]
> **This file is a versioned verification log, not a live test plan.** Only the sections for the current release are instructions; every other section records what was run at the time, against the code as it was then. A row that cites `agent-browser` or the Docker browser workspace is history — both were retired in 2.2.23 and headed QA now runs the host's own Playwright. Read a `PASS` from an older section as evidence about that release, never as validation of the current tree.

Authoritative verification matrix for Konoha MCP Tools Orchestrator (v2.2.32). This checklist defines the mandatory QA verification sections:
1. **Section 1: TUI & CLI Subsystem Verification** (Terminal UI, subcommands, flags, edge cases, symlink safety, and runtime error parity).
2. **Section 2: Web UI & Browser Automation QA** (Playwright test suite, Playwright flow verification, SvelteKit application tabs, responsive layout, theme toggle, and token-safe execution).

---

## Section 1: TUI & CLI Subsystem Verification

Every command must execute with clean output, valid exit codes (0 for success, non-zero for handled error), zero uncaught exceptions, and token-safe output formatting.

### 1.1 Command Inventory & Flag Matrix

| Command | Subcommands / Flags | Expected Behavior | Verification Status |
| :--- | :--- | :--- | :--- |
| `konoha` | (bare invocation) | Renders Kyubi ASCII art splash screen, version banner, and interactive main menu. | `PASS` (verified) |
| `konoha version` | `-v`, `--version` | Displays `2.2.32`, queries npm registry for updates with progress indicator. | `PASS` (verified) |
| `konoha akatsuki status` | - | Displays Akatsuki security controls, engine, mode (blue/red), env (docker/lxc), lab status, and tools inventory. | `PASS` (verified) |
| `konoha akatsuki mode` | `[blue|red]` | Switch between defensive Blue-Team and offensive Red-Team mode (automates lab setup in red mode). | `PASS` (verified) |
| `konoha akatsuki env` | `[docker|lxc]` | View or set container execution engine environment (`docker` / `lxc`). | `PASS` (verified) |
| `konoha akatsuki enable` | - | Alias for `mode red` (automated sandbox setup). | `PASS` (verified) |
| `konoha akatsuki disable` | - | Alias for `mode blue` (fail-closed). | `PASS` (verified) |
| `konoha status` | `--json` | Comprehensive health audit: Node.js runtime, ~/.konoha/ files, 8 MCP client configs, database stats, and registered skills. | `PASS` (verified) |
| `konoha init` | `--yes`, `--force`, `--client=<cursor|claude|opencode|omp|codex|pi|all>` | Scaffolds runtime into `~/.konoha/`, migrates skills into SQLite FTS5, and registers selected/detected MCP clients. | `PASS` (verified) |
| `konoha migrate` | `--clean`, `--rebuild-embeddings`, `--skills-dir <path>` | Scans local and global skill trees, rebuilds SQLite FTS5 full-text indexes, optimizes SKILL.md token footprint, and updates dense vector embeddings. | `PASS` (verified) |
| `konoha embed` | `--rebuild-embeddings` | Fast-alias for `konoha migrate --rebuild-embeddings`. | `PASS` (verified) |
| `konoha savings` | (telemetry inspection) | Visual bar charts and tabular breakdown of MCP tool token savings with Tiktoken cl100k_base baseline comparison. | `PASS` (verified) |
| `konoha detect-ai` | `<path>`, `--json` | Scans target codebase or single file against 32 AI fingerprint heuristics, returning Human-Built Index (0–100) and confidence verdict. | `PASS` (verified) |
| `konoha doctor` | `--repair` | Audits system prerequisites (Node >= 24.0, uv, python, cargo, rtk), SQLite integrity, 8-client coverage (Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, OMP), 3D toolchain rows (Blender LTS, dcc-mcp-blender, Three.js, Manifold-3D), and auto-repairs discrepancies. | `PASS` (verified) |
| `konoha clean` | (maintenance) | Deletes transient test databases, debug logs, dangling scratch workspaces, and temporary test artifacts from `/tmp/` and `~/.konoha/tmp/`. | `PASS` (verified) |
| `konoha skill list` | - | Lists all custom and canonical skills across active agent directories with path and description. | `PASS` (verified) |
| `konoha skill search` | `<query>` | Queries public skill registry (skills.sh) for matching extensions. | `PASS` (verified) |
| `konoha skill add` | `<name|url> [alias]` | Installs skill from Git repo or registry into canonical skills tree. | `PASS` (verified) |
| `konoha skill remove`| `<name>` | Safely prunes skill and updates SQLite FTS5 index. | `PASS` (verified) |
| `konoha skill embed` | `<skill> <agent>` | Assigns installed skill to specified Ninja subagent roster. | `PASS` (verified) |
| `konoha agent list` | - | Renders active 9 subagent roster (Sannin, Genin, Kage, Chunin, Jonin, Anbu, Tokubetsu-jonin, Akatsuki, Yamanaka) with assigned skills and MCP tools. | `PASS` (verified) |
| `konoha agent status`| - | Displays call frequency metrics (Today, 7 Days, All Time) per subagent and direct tool calls. | `PASS` (verified) |
| `konoha agent reset` | - | Re-synchronizes subagents and skill bindings back to canonical factory defaults. | `PASS` (verified) |
| `konoha data view` | - | Displays SQLite database file size, vacuumable prunable space, indexed skill counts, active sessions, and usage records. | `PASS` (verified) |
| `konoha data memory` | `[agent]` | Lists saved persona preferences, memory rules, and episodic memory entries. | `PASS` (verified) |
| `konoha data add` | `<agent> <text> [--type rule\|pref\|fact]` | Adds persistent persona memory to SQLite memory store. | `PASS` (verified) |
| `konoha data search` | `<query>` | Full-text searches across persona memory database. | `PASS` (verified) |
| `konoha data delete` | `<id>` | Deletes specific persona memory record by row ID. | `PASS` (verified) |
| `konoha data prune` | `[--retention <days>]` | Removes usage logs older than retention threshold and vacuums SQLite database. | `PASS` (verified) |
| `konoha data vacuum` | - | Compacts and defragments SQLite database file directly. | `PASS` (verified) |
| `konoha data backup` | `[path]` | Creates online consistent snapshot using SQLite `VACUUM INTO`. | `PASS` (verified) |
| `konoha data rebuild-fts` | - | Rebuilds `skills_fts` and `persona_memories_fts` virtual tables. | `PASS` (verified) |
| `konoha data export` | `[--output <path>]` | Exports database knowledge and skills index into Markdown report. | `PASS` (verified) |
| `konoha bridge list` | - | Lists configured local LLM Proxy Gateways and cross-provider second-opinion bridges. | `PASS` (verified) |
| `konoha queue list` | - | Displays pending inbound prompt queue entries. | `PASS` (verified) |
| `konoha task list` | - | Displays active and completed SDLC governance tasks (`sdlc_tasks`). | `PASS` (verified) |
| `konoha telegram status`| - | Displays Telegram Bot integration and alert webhook status. | `PASS` (verified) |
| `konoha ui start` | `--port <n>`, `--no-open` | Runs the Web UI in the foreground on port 1404 and blocks until `Ctrl+C`. | `PASS` (verified) |
| `konoha auth reset` | - | Resets Web UI authentication to factory bootstrap (`konohagakure`) and terminates stale sessions, recovering operator access. | `PASS` (verified) |
| `konoha test` | - | Executes MCP server protocol self-test followed by complete JavaScript test runner. | `PASS` (verified) |
| `konoha db check` | `[path]` | Runs PRAGMA quick_check and integrity_check on SQLite database. | `PASS` (verified) |
| `konoha db restore` | `[path] [--from <bcp>] [--force]` | Preserves corrupted DB to .corrupt.<timestamp> and restores from verified backup or salvages rows. | `PASS` (verified) |
| `konoha upgrade` | `--yes` | Upgrades the global install in place. Verifies the installed version by running `konoha --version`; on total package-manager failure it exits 1 with `Upgrade aborted: no package manager could install konoha-mcp@<v>.` and does **not** run the post-upgrade lifecycle. | `PASS` (verified on Linux x64: no-package-manager path exits 1; failure path leaves version unchanged) |
| `npm config set allow-scripts=onnxruntime-node,protobufjs --location=user` then `npm i -g konoha-mcp@latest` | one-shot `--allow-scripts=onnxruntime-node,protobufjs` | Persistent global install. `konoha-mcp` ships no install-time lifecycle script; permitting `onnxruntime-node,protobufjs` covers transitive embedding postinstalls on npm 11+, and runtime setup runs explicitly via `konoha init --yes`. | `PASS` (verified on Linux x64 from a packed tarball, isolated `--prefix`/`HOME`; reinstall is idempotent) |
| `npm exec --yes --package=konoha-mcp@latest -- konoha --version` | - | Ephemeral execution without a global install; never writes to `~/.konoha` beyond what `init` would. No install-script side effects. | `PASS` (verified on Linux x64 with isolated `HOME`) |
| No bundled package reaches the installed tree | `KONOHA_RUN_INSTALL_TEST=1 node tests/test_global_install.ts` | `bundleDependencies` is gone since `v2.2.27` (the last bundled package, `cfb`, had no runtime `require` left), so the tarball and the installed tree carry no `node_modules`. The test asserts both, and that the installed tree still writes a PPTX and an XLSX. | `PASS` (verified on Linux x64: no `node_modules` in tarball or installed tree, both documents written) |
| Windows 10/11 install + upgrade | - | Requires a native Windows runner, including the `EBUSY` upgrade-marker path (marker written before install, cleared only after verification). | `BLOCKED` — not run on this host |
| macOS arm64 / x64 install | - | Requires macOS runners; case-sensitive skill resolution verified only on Linux. | `BLOCKED` — not run on this host |
| `konoha run-agent` | `--agent <name> --task <prompt> [--execute]` | CLI execution bridge for every harness, including Cursor, Codex, and Command Code; invokes a single specialist subagent and enforces mandatory Kage review. Without `--execute` it prints the spawn directive instead of launching. | `PASS` (verified: `--execute` on `omp` returned `child_pid` 785884 with `raw_stdout` `ALIVE`, `exit_code` 0). The Windows `.cmd`-shim path is covered by `tests/test_spawn_harness_contracts.ts` check 13, not by a live Windows run |

### 1.1b Install & Upgrade Lifecycle Verification (2.2.19)

Results from the Linux x64 run on 2026-11-08. A `PASS` here means the command was executed and its observable result matched; an unexecuted path is `BLOCKED`, never assumed.

| Check | Method | Result |
| :--- | :--- | :--- |
| Tarball contents include every LangGraph node | `pnpm pack`, then inspect the archive for `src/mcp/langgraph/nodes/*.js` | `PASS` — 11/11 node modules present, including `plan.js` |
| Fresh global install from tarball | `npm install -g <tarball> --prefix <tmp>/gprefix` with isolated `HOME` | `PASS` |
| Installed binary reports the packaged version | `konoha --version` → `2.2.19` | `PASS` |
| `konoha --help` exposes `upgrade` | exit 0, `upgrade` listed | `PASS` |
| `init` provisions the runtime | `konoha init --yes` creates `~/.konoha` and `src/mcp/langgraph/nodes/plan.ts` | `PASS` |
| Deployed runtime loads its required modules | `require('./mcp/runtime_state')`, `./workflow/qa-automation/qa_tools`, `src/mcp/langgraph/index.ts` from the installed root | `PASS` |
| Reinstall over the same prefix is idempotent | second `npm install -g`, then `--version` | `PASS` — exit 0, version unchanged |
| Upgrade aborts when no package manager can install | `PATH=/usr/bin:/bin`, `konoha upgrade --yes` | `PASS` — exit 1, `Upgrade aborted`, version unchanged |
| Upgrade never reports an unverified version as success | `readInstalledVersion` with a root that holds no `konoha-mcp/package.json` | `PASS` — `source: unverified`, no invented version |
| Runtime mirror is never accepted as upgrade proof | Seed only `~/.konoha/bin/cli.ts` with an isolated `HOME`, then call `readInstalledVersion(null)` | `PASS` (behavioral) — returns `{ version: null, source: 'unverified', error: 'no installed CLI found under the requested root' }`; the resolver returns `null` when no package root is found |
| Windows global-root discovery | `runRootCmd` must not append `.cmd` twice | `PASS` (static assertion; execution `BLOCKED` on Windows) |
| GitHub fallback passes the Windows flag | `tryInstallCandidate(..., isWin)` | `PASS` (static assertion) |
| Interrupted-upgrade marker: written and cleared | `!pkgInstalled` clears it; verification failure retains it; a fresh confirmed attempt clears it | `PASS` |
| No lifecycle script executes on install | inspect the packed tarball for a `scripts` lifecycle entry; install into an isolated `HOME` and diff the directory | `PASS` — the packed manifest declares no install-time lifecycle hook and the guidance shim it used to invoke is absent from the tarball; `HOME` unchanged |
| Stale Web UI build is rejected | seed `build-meta.json` with a mismatched version | `PASS` — `Skipping stale Web UI build`, resolves to `null` when every candidate is stale |
| MCP stdio handshake + JSON-string arguments | pipe `initialize` and `tools/call` into `src/file_tools_mcp.ts` | `PASS` — JSON string parsed; malformed input returns `invalid_arguments` with `isError: true` |
| Skill URI: short and long form resolve | `findInMirror('<skill>/<file>')` and `…/references/<file>` | `PASS` — both resolve to the same `references/` file |
| Skill path traversal rejected | `../x`, `..%2F`, `C:\x`, `/etc/passwd`, `%00` | `PASS` |
| Windows 10/11 end-to-end | native runner | `BLOCKED` — not run |
| macOS arm64 / x64 end-to-end | native runners | `BLOCKED` — not run |
| Windows `EBUSY` in-place upgrade | native runner, binary in use during upgrade | `BLOCKED` — not run |

### 1.2 Edge Case & Symlink Handling Verification

- **Broken Symlinks in Skill Directories**: When a broken symlink exists in `~/.agents/skills/` or `.cursor/skills/`, `autoDetectSkills` and `pruneObsoleteStandaloneSkills` detect missing link targets and clean up without throwing `ENOENT` or halting migration.
- **Missing Packaged Directories**: `init` resolves canonical skill directories via multiple candidates (`package.json`, local repo `.agents/skills`, or installed `SKILL_DB_DIR`) without assuming a single fixed parent folder depth.
- **Client Configuration Isolation**: If a client configuration file (e.g. `~/.config/opencode/opencode.json` or `~/.codex/config.toml`) is absent, `init` registers only installed and available clients without crashing.
- **Zero-Allocation File Tools**: Bounded file tools (`read_file_head`, `read_file_range`, `token_efficient_grep`, `get_file_structure`, `find_files_clean`) safely return structured JSON objects even on broken symlinks, empty files, or binary content.

### 1.3 Isolation, Dynamic Paths & Security Test Suites

| Test Suite | Scope & Target | Execution Evidence | Status |
| :--- | :--- | :--- | :--- |
| `tests/test_fresh_install_and_upgrade_in_tmp.ts` | Full lifecycle fresh installation, unauthenticated health check, bootstrap login (`konohagakure`), mandatory password change, session invalidation, and upgrade simulation in isolated `/tmp/` sandbox. | Clean execution, zero leaks into `~`, unauthenticated health check 200, bootstrap login 200, password update 200. | `PASS` (verified) |
| `tests/test_no_hardcoded_homedir.ts` | Enforces zero hardcoded user paths (`/home/`, `C:\Users\`, `/Users/`) across all JavaScript, JSON, shell, and Python files; verifies dynamic path resolution via `os.homedir()` on POSIX and Windows. | 0 hardcoded paths across entire codebase; POSIX and Windows formats verified. | `PASS` (verified) |
| `tests/test_schema_migrations_and_lifecycle.ts` | Schema/app version separation: `setupSchema` is the only writer of `PRAGMA user_version` (`CURRENT_SCHEMA_VERSION = 9`), fresh install produces exactly 46 raw user tables (34 declared) with no `kali_tools`, and migration checksums match source. | Single-writer scan passes; injecting a second `user_version` write fails the guard; injecting `CREATE TABLE kali_tools` fails the table-count assertion. | `PASS` (verified) |
| `tests/test_schema_traceability.ts` | Every declared table is documented in `docs/security/DATABASE-SCHEMA-AUDIT-2026-11-09.md`; FTS shadow tables and `_sqliteai_vector` are excluded as extension-owned. | 46 raw tables, 34 declared, 0 undocumented, 1 `user_version` writer. | `PASS` (verified) |
| `tests/test_vps_safe_install.ts` | Default install ships ANBU and no cyber pack: 0 pack files on disk, 0 indexed pack rows, `konoha doctor --vps` preflight reports pack absent. | Fresh `KONOHA_HOME` install: pack absent, ANBU present, preflight PASS on pack row. | `PASS` (verified) |
| `tests/test_cyber_pack_surface.ts` | Opt-in lifecycle: `--confirm` required, sha256 mismatch aborts before extraction, install → `opted-in` → remove → `removed`, second remove is a no-op, backup taken before deletion. | All lifecycle transitions and abuse cases pass. | `PASS` (verified) |
| `tests/test_anbu_intact.ts` | ANBU ships and routes without the pack; deleting the ANBU template provably breaks routing. | `findSkill('backend devops bug fix', 5, 'anbu')` resolves under `anbu-skill/`; scratch migration without the template yields 0. | `PASS` (verified) |
| `tests/test_workflow_advisor_loop.ts` | Evaluates `@advisor` final gate review and autonomous remediation loop; asserts block on rejection, dynamic dispatch to Anbu (backend) / Jonin (UI), approval on fix, and 7-cycle circuit breaker. | 5/5 subtests passed: blocks on rejection, dispatches to Anbu, dispatches to Jonin, approves on fix, trips circuit breaker after 7 cycles. | `PASS` (verified) |
| `tests/test_web_auth_token_isolation.ts` | Validates session token isolation: confirms `/api/v1/auth/status` and `/api/v1/auth/session` do not leak session tokens, and `/api/v1/health` returns minimal metadata. | Token undefined on status and session endpoints; health returns minimal unauthenticated JSON. | `PASS` (verified) |
| `tests/test_security_hardening.ts` | Enforces complete eradication of Cloudflare Tunnel and ngrok subsystem with zero residual endpoints, tables, or CLI commands. | 4/4 subtests passed: filesystem, schema, CLI, and controllers clean (`tests/helpers/security_audit_runtime_cases.ts`). | `PASS` (verified) |
| `tests/test_sdlc_hitl.ts` | Full SDLC verification of interactive Gate 1 (approve, reject, refine) and Gate 2 (delivery sign-off, remediation loop) across prompt inputs and options payloads. | Complete lifecycle verified: Gate 1 approval & rejection/refinement; Gate 2 sign-off & remediation. | `PASS` (verified) |
| `tests/test_workflow_gates.ts` | Unit validation of `buildGate1Prompt`, `buildGate2Prompt`, `parseGateChoice`, and state transitions in `src/mcp/workflow_gates.ts`. | 10/10 subtests passed: prompt structure, option parsing, and state updates verified. | `PASS` (verified) |
| `tests/test_cross_client_workflow_matrix.ts` | Cross-client workflow matrix validation across all 8 clients (Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, OMP) asserting correct hook paths and contracts. | 8/8 clients verified: contract parity, MCP config paths, and guardrail hook bindings. | `PASS` (verified) |
| `tests/test_akatsuki_skill_authz_db_isolation.ts` | Red-skill authorization matrix and Akatsuki Lab DB segregation. Sections: classification (exact name, prefix boundary, tags), authorization (akatsuki vs. blue identities vs. anonymous), retrieval redaction, search redaction, MCP dispatch, delegation denial, Sannin route block, `runRedTeamWorkflow` identity gate (absent identity denies), MCP caller identity resolution (non-akatsuki and absent caller denied), missing-engine decline with zero host tool spawns, lab/main DB separation, red-skill audit restricted to the lab DB (denial and allowed paths audit through a supplied connection or an existing-file-only open; a missing lab means no row and no store creation), path-guard traversal, template isolation, cross-platform path classification. | 46 test cases passed; runs with `HOME`/`KONOHA_DB_PATH`/`KONOHA_LAB_DB_ROOT` pointed at a temp root. | `PASS` (verified) |

### 1.4 Migration Robustness, Safe Timeouts & Skill RAG Retrieval Invariant (v2.2.3)

- **Safe Timeout Normalization & Zero-NaN Invariant**: `bin/lib/paths.ts` exports `MIGRATION_TIMEOUT_MS` (1800000 ms since 2.2.32, resolved from `install_build_migrate_timeout_ms`; it was 900000 in 2.2.20 and 180000 in v2.2.3). `bin/commands/migrate.ts`, `bin/commands/init.ts`, `bin/commands/doctor.ts`, and `bin/lib/runtime.ts` implement defensive timeout normalization using `Number.isFinite()`, guaranteeing that a subprocess timeout is always an unsigned positive integer. This permanently eliminates the Node.js `ERR_OUT_OF_RANGE: Received NaN` crash when executing `konoha migrate --rebuild-embeddings` or `konoha embed`.
- **Primary SQLite FTS5 & Neural RAG Retrieval**: In `src/mcp/skills.ts`, skill discovery and loading (`find_skill`, `get_skill`, `use_skills`) query the SQLite database (`konoha.db`) and dense vector embeddings first, then merge the project's own skill tree. `getSkillReadRoots()` in `src/mcp/skills_common.ts` supplies `.agents/skills` and sixteen sibling locations (`PROJECT_SKILL_SUBDIRS`) ahead of the client mirrors, and `findSkill`/`listSkills` in `src/mcp/skills_search.ts` de-duplicate the merged rows on skill name. A project skill therefore resolves before and without migration; `konoha migrate` buys ranked FTS5 search and ONNX reranking, not access.
- **Dual-Source Regression Coverage**: `tests/test_project_skills_dual_source.ts` points `KONOHA_DB_PATH` at a directory so `getDb` fails with `unable to open database file`, then asserts the unmigrated project skill still resolves through `find_skill`, `get_skill`, and `list_skills`. It is the guard that keeps `migrate_skills` an optimisation rather than a prerequisite.
- **Workflow Skill Directives**: Sannin router dispatches across all active phases (`explore`, `plan`, `research`, `execute`, `document`) enforce the skill retrieval invariant:
  ```json
  "skill_directive": "Retrieve skills via SQLite FTS5/RAG: Call konoha.find_skill(\"<keywords>\") and konoha.use_skills([\"<skill>\"]) or konoha.get_skill(\"<name>\"). Never read raw markdown files directly."
  ```
- **Isolated Testing Protocol**: Verification executed in ephemeral directories under `/tmp/konoha-skill-iso-*` using custom `KONOHA_DB_PATH` and isolated skill trees, confirming 100% test isolation without touching the user's local `~/.konoha` environment.

---

## Section 2: Web UI & Browser Automation QA

The Konoha Web UI (`apps/web`) provides real-time observability and configuration management for the MCP server, running on `http://127.0.0.1:1404`.

### 2.0 QA Prerequisites: `qa_blocked`

QA hard-requires Playwright, but the core install does not. Konoha never ships or pins its own copy — it shells out to the target project's runner. Before running any Section 2 item:

```bash
pnpm exec playwright --version   # must exit 0
pnpm exec playwright install chromium   # first run only
```

| Situation | `konoha init` | `qa_codify` | `qa_e2e_run` |
|---|---|---|---|
| Playwright resolves | unaffected | runs | runs |
| Nothing resolves | unaffected (core install always succeeds) | `{ ok: false, error: 'qa_blocked', reason: 'playwright-not-installed', fix }` | same reason, before any test runs |

**A blocked browser is `BLOCKED`, never `PASS` and never "no bugs found."** Never install Playwright globally or via `npx`: a second copy diverges from the project's pinned browser build and fails with version-skew errors that look like product bugs.

### 2.1 E2E Playwright Automation Architecture

```mermaid
---
title: E2E Playwright Automation Architecture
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
    W1["apps/web (SvelteKit 3 + Svelte 5 + Tailwind CSS v4)"] --> W2["API Service (port 1404)"]
    W2 --> W3["SQLite Database (~/.konoha/konoha.db)"]
    W2 --> W4["MCP Middleware & Proxy Gateway (port 19999)"]
    T1["Playwright Test Suite (tests/e2e/web_ui_e2e.spec.ts)"] --> W1
    T2["Playwright Autonomous QA Loop"] --> W1
    T1 --> R1["Zero-AI-Slop & Assertion Report"]
    T2 --> R1

    linkStyle default stroke:#334155,stroke-width:2px;

    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class W1,W2,W4 blueShape;
    class T1,T2 orangeShape;
    class W3 greenShape;
    class R1 redShape;
```

### 2.2 Web UI Viewport & Tab Verification Matrix

| Tab / View | Route | Key Components & Invariants | Automated E2E Check |
| :--- | :--- | :--- | :--- |
| **Login Card** | `/` (unauthenticated) | First-run setup form is the landing view while `is_bootstrap` is true (no sign-in tab, no default-value badge or hint); once hardened the sign-in form shows the `passphrase protected` badge. 3px line size, animated travelling neon border focus sweep (`neonBorderSweep`), password visibility toggle. | `login_default_password_redirect.spec.js`, `auth_login.spec.js` |
| **Overview & Gauges** | `/dashboard` | System health cards, dashboard GPU telemetry card (utilization, VRAM, temp, with `no_data` fallback when probe answers nothing), proportional gauge arcs across 10 themes × 2 modes, high-contrast breadcrumbs (≥ 4.5:1), 5s live metrics polling. | `dashboard_gauges_and_shared_bg.spec.js`, `routes_load.spec.js` |
| **Skills & Hybrid Search** | `/skills` | Searchable skill database table, FTS5 + ONNX 384d vector hybrid RRF retrieval (`k=60`), skill detail modal with rendered Markdown preview, tags, and byte size. | `hybrid_search.spec.js`, `routes_load.spec.js` |
| **Agents** | `/agents` | Naruto Ninja 9-rank roster (including Yamanaka 3D specialist), active skills assignment chips, custom prompt instructions, direct tool call stats. | `ui_consistency.spec.js`, `routes_load.spec.js` |
| **Bridges** | `/bridges` | Local LLM Proxy Gateway configuration (:19999), cross-provider second opinion routing table, latency monitor. | `routes_load.spec.js` |
| **Remote Access & Prompts** | `/remote` | Authorized Telegram chat, inbound prompt queue state, dispatch triggers. | `routes_load.spec.js` |
| **Telemetry / Savings** | `/savings` | Cumulative and daily token savings, visual ASCII & SVG progress bars, per-tool breakdown. | `routes_load.spec.js` |
| **AI Detectors** | `/detector` | Dual-target website and document AI fingerprint scanner (Human-Built Index 0-20, ZeroGPT defense). | `detector_flow.spec.js`, `routes_load.spec.js` |
| **3D Studio & Maker** | `/3d/maker` | Text-to-3D and Image-to-3D generation, image upload dropzone (12 MB cap, magic-byte sniff validation for PNG/JPEG/WEBP), interactive 6-node Blender pipeline graph, real-time SSE progress, Three.js viewport, and GLB/PNG downloads. | `routes_load.spec.js` |
| **Tasks & SDLC Governance** | `/tasks` | Multi-client task list with Client Badge column (omp, pi, codex, claude, cursor, etc.), interactive Gate 1 (Approve Plan) and Gate 2 (Delivery Sign-Off) controls, and live heartbeat safety. | `routes_load.spec.js`, `ui_consistency.spec.js` |
| **Documentation & Drift** | `/docs` | Two-column Markdown documentation browser, SQLite skills documentation sync, and Docs Drift Banner comparing doc mtime against package.json cut date (`GET /api/v1/docs/drift` status: current, review_pending, historical). | `routes_load.spec.js` |
| **Alerts & Dialogs** | (All pages) | Native Svelte 5 runes toasts with `--theme-surface-glass` and 4-gradient accent bars, `<dialog>` confirm modals, form dialogs. | `alerts_and_dialogs.spec.js` |
| **Error Pages & Redirects** | `/nonexistent`, `/error` | Themed animated SVG error pages (404 radar, 401/403 lock, 429 hourglass, 5xx core), `/skill` -> `/skills` 307 redirect, JSON API 404s. | `error_pages.spec.js` |
| **Navigation & Links** | (Global) | Zero broken links or navigation orphans across all routes, mobile Bottom Dock + `More` navigation popover (`lg:hidden`, no mobile header hamburger), footer author attribution. | `link_crawler.spec.js`, `theme_and_navigation.spec.js` |
| **Theme Switcher** | (Global) | Floating bottom-right FAB (`fixed bottom-6 right-6 z-[100]`) + quick Light/Dark toggle; focus-trapped `role="dialog"` grouped by Cyberpunk / Hacker / General UI with 10 palettes × explicit appearance mode, `aria-pressed` selection, Escape/backdrop close. | `theme_and_navigation.spec.js`, `theme_picker_flow.spec.js` |

### 2.3 Running Automated QA Tests

Execute the automated test suites using the following commands:

The outer gate is the whole repository suite inside the container sandbox; it never runs on the host. Docker is the engine on Linux and Windows; macOS uses Docker too, or `container` when Docker Desktop is absent. Containerized only:

```bash
pnpm test:sandbox              # build konoha-sandbox:local, then install + lint + every discovered suite + fresh-install smoke
pnpm test:sandbox -- --lint    # fast path: lint only
pnpm test:sandbox -- --no-build
KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox   # Apple-silicon macOS: apple/container instead of Docker
```

Then the targeted checks:

```bash
# 1. Run MCP protocol and unit tests
node bin/cli.ts test

# 2. Run documentation currency and link integrity tests
node tests/test_docs_currency_and_ai_detector.ts

# 3. Run architecture diagram structural validation
node tests/test_diagram_sync.ts
node tests/test_documentation_diagrams.ts

# 4) Run all 33 Canonical WebP asset validations (13 workflow demos + 19 Draw.io projections + 1 Tokubetsu-Jonin-only workflow)
node tests/test_all_assets_webp.ts

# 5. Run the Web UI Playwright E2E suites (isolated auth under /tmp/)
pnpm --dir apps/web run test:e2e

# 6. Run flow-file verification pass (explore → qa_codify → qa_e2e_run)
pnpm exec playwright test tests/e2e/theme_picker_flow.spec.ts

# 7. Run Zero-AI-Slop Quality Gate Scan (enforces 100/100 clean score)
npx aislop scan --changes
```

### 2.4 Acceptance Criteria & Gate Enforcement

1. **Zero Uncaught Exceptions**: No command in Section 1 or Section 2 may terminate with an unhandled rejection or uncaught exception.
2. **Deterministic Parity**: Output metrics from CLI `konoha savings` must match Web UI `/savings` and underlying SQLite database records within 0.1% margin.
3. **Delivery Gate Confidence**: Minimum required confidence score is `>= 98%` across all verification categories prior to release.
4. **Zero AI Slop Gate**: Repository scan must mechanically evaluate to `100 / 100` Healthy with 0 errors, 0 warnings, and 0 fixable issues across all 5 engines (Format, Lint, Code Quality, AI Slop, Security).

---

## Section 3: Authentication, Cyberpunk 3D Login & Rasengan QA Checklist

| Test Item | Verification Scenario | Expected Outcome | Status |
| :--- | :--- | :--- | :--- |
| **Bootstrap Password Login** | Enter `konohagakure` in login passphrase input. | Server authenticates, sets `konoha_session` HttpOnly cookie, marks session `requires_password_change: true`. | `PASS` (automated in `tests/test_auth.ts` & `tests/e2e/auth_login.spec.ts`) |
| **Invalid Password Rejection** | Enter incorrect password `wrong-ninja-pass`. | Returns 401 with `Invalid password`, logs failure, shows clear error feedback without creating session. | `PASS` (automated in `tests/test_auth.ts` & `tests/e2e/auth_login.spec.ts`) |
| **Rate Limiting Lockout** | Submit 5 consecutive invalid passwords from same client IP. | Returns 429 `Too many failed login attempts`, locks out client for 30s before permitting retries. | `PASS` (automated in `tests/test_auth.ts`) |
| **Mandatory Password Warning Modal** | Log in with default bootstrap password. | PasswordChangeModal appears immediately. Dismissing via Escape or clicking backdrop is strictly prevented. | `PASS` (automated in `tests/e2e/auth_login.spec.ts`) |
| **Password Change Workflow** | Submit current `konohagakure` and new password `>= 8` chars. | Requires the current password, durably writes the salted scrypt verifier (synced in place, mode 0600), clears `is_bootstrap: false`, and unlocks normal dashboard access. | `PASS` (automated in `tests/test_auth.ts` & `tests/e2e/auth_login.spec.ts`) |
| **Reusing Bootstrap Password** | Attempt to set new password back to `konohagakure`. | Rejected with 400 `Cannot reuse the default bootstrap password`. | `PASS` (automated in `tests/test_auth.ts`) |
| **Reusing Current Password** | Submit the current password again as the new password. | Rejected with 400 `New password must differ from the current password`. | `PASS` (automated in `tests/test_auth.ts`) |
| **Password Persistence Failure** | Make `~/.konoha/web_auth.json` (or its directory) unwritable, then change the password. | Returns 500 `Failed to persist new password`; bootstrap flag retained, protected routes stay blocked, old credential remains valid. | `PASS` (automated in `tests/test_auth.ts`) |
| **Credential Store Fail-Closed** | Corrupt `web_auth.json` (invalid JSON) and attempt login. | Login is denied; bootstrap credential is never silently reinstalled. | `PASS` (automated in `tests/test_auth.ts`) |
| **Protected Route Gating** | Access `/api/v1/bridges` from unauthenticated browser. | Returns 401 `requires_login: true`, redirects or renders login view. | `PASS` (automated in `tests/test_auth.ts` & `tests/e2e/auth_login.spec.ts`) |
| **Bootstrap Session Route Gating** | Access `/api/v1/bridges` with active bootstrap session. | Returns 403 `requires_password_change: true`, blocking dashboard mutations until password updated. | `PASS` (automated in `tests/test_auth.ts`) |
| **Settings Password Card** | Open `/settings` and submit current + new password. | Card reflects the trusted bootstrap status badge, requires the current password, and reports success/error through themed status alerts. | `PASS` (automated in `tests/test_auth.ts` via the same `/api/v1/auth/change-password` contract; page rendered in Playwright route suite) |
| **Session Expiry & Logout** | Click "Logout" in dashboard header. | Calls `/api/v1/auth/logout`, invalidates session, clears cookie, returns to login screen. | `PASS` (automated in `tests/test_auth.ts` & `tests/e2e/auth_login.spec.ts`) |
| **Theme Consistency** | Switch theme on login page using floating theme selector. | Selected theme palette and CSS variables apply instantly to login background, card accents, and dashboard. | `PASS` (automated in `tests/e2e/auth_login.spec.ts` & `theme_and_navigation.spec.js`) |
| **Cyberpunk 3D Parallax** | Move cursor across viewport on desktop login page. | Canvas particle trails, glowing cyan aura, and card tilt perspective track pointer smoothly. | `PASS` (CSS perspective & pointermove tested in Playwright; physical visual inspection manual) |
| **Touch Interaction Fallback** | Touch and drag on mobile viewport. | Responds smoothly to touchmove with mobile-appropriate tilt angles without breaking layout. | `PASS` (tested in `theme_and_navigation.spec.js`; physical mobile touch manual) |
| **Reduced-Motion Preference** | Enable `prefers-reduced-motion: reduce` in browser or OS. | 3D transforms, continuous canvas loops, and shake effects are disabled; auth timing remains correct. | `PASS` (automated in `tests/e2e/auth_login.spec.ts`) |
| **3-Second Login Animation & 3D Three.js Rasengan** | Submit login credentials on Login page. | Runs 100% procedural Three.js Rasengan scene with core sphere, shell, ribbons, spiral vortex, sparks/particles, and 4 animation phases: Charging, Fracture, Impact, Reveal (old 2D SVG rasengan overlay eliminated). | `PASS` (automated in `tests/e2e/auth_login.spec.ts`) |
| **Long Auth Response Handling** | Auth latency exceeds 3000ms. | Phase indicator switches to stable loading at 3000ms; reveal happens only when the real response succeeds (no animation replay). | `PASS` (timeline orchestration in `apps/web/src/components/Login.svelte`; physical latency simulation manual) |
| **Duplicate Submission Prevention**| Double-click or rapidly press Enter on submit button. | Submit button is disabled and `isSubmitting` short-circuits re-entry; `authAttempt` invalidates superseded timelines. | `PASS` (guards in `apps/web/src/components/Login.svelte`) |
| **2-Second Theme Transition** | Click a theme option in Theme Switcher FAB modal. | Displays 2-second (2000ms) procedural 3D Three.js Rasengan sequence with dynamic theme palette, then cleanly dismisses. | `PASS` (automated in `tests/e2e/theme_and_navigation.spec.ts`) |
| **Git Ignore & Untrack Rule** | Inspect `.gitignore` and `git status`. | `/PLAN.md` and `/.omp/plans/` excluded; `PLAN.md` untracked from Git index without deleting local file. | `PASS` (verified via `git status`) |

---

## Section 4: Web UI Modernization, 3D Rasengan & 4-Gradient Theme Parity QA

| Test Item | Verification Scenario | Expected Outcome | Status |
| :--- | :--- | :--- | :--- |
| **Dark Mode Donut Metrics** | Toggle Dark Mode on `/dashboard`. | CPU, Memory, Disk gauge center circles render with theme surface/dark-mode palette; text values (`#f8fafc`) maintain `>= 7:1` AAA contrast against background. | `PASS` (verified in `Dashboard.svelte` & `app.css`) |
| **Donut Track High-Contrast Delineation** | Inspect gauge track strokes in Dark Mode. | Background tracks use `25%` theme gradient mix with clear border definition against card surface. | `PASS` (verified) |
| **Looping Telemetry Lamp Pulse** | Observe top header of Mission Control on `/dashboard`. | Continuous looping lamp pulse beacon glows with active theme gradient and primary glow; respects `prefers-reduced-motion: reduce`. | `PASS` (verified via `@keyframes telemetry-lamp-glow`) |
| **Global 3D Rasengan Visual** | Navigate across `/dashboard`, `/clients`, `/agents`, `/bridges`, `/savings`, `/skills`, `/persona`, `/settings`. | Top header right side embeds animated 3D Rasengan sphere on every page: crimson red in Light Mode, electric cyan/blue in Dark Mode; pauses rotation under `prefers-reduced-motion`. | `PASS` (verified via `RasenganOrb.svelte`) |
| **Theme Switcher 4-Gradient Dark Styling** | Open Theme Switcher modal in Dark Mode. | Modal container (`#konoha-theme-picker`) applies active theme's 4-gradient custom properties (`--theme-gradient-*`) with vibrant depth; zero hardcoded white surfaces. | `PASS` (verified in `ThemeSwitcher.svelte` & `themeState.svelte.js`) |
| **Theme Switcher Modal Toggle Removal** | Open Theme Switcher popup modal. | Light/Dark appearance mode group is cleanly removed from inside the modal; mode switching preserved via quick external toggle button. | `PASS` (verified in `ThemeSwitcher.svelte`) |
| **Header Control Sanitization** | Inspect top application header bar (`+layout.svelte`). | Password settings button, Logout button, `127.0.0.1:1404` badge, and `SSE Active` badge are cleanly removed from top header. | `PASS` (verified in `+layout.svelte`) |
| **Sidebar Footer Gateway Status** | Inspect bottom of fixed left sidebar. | Status displays indicator dot with exact text `Listen on 127.0.0.1:1404`; `Localhost` label is removed; author profile link preserved. | `PASS` (verified in `+layout.svelte`) |
| **Product Branding Wording** | Inspect brand logo subtitle and documentation overview. | User-facing `Ninja Agent Village` wording replaced with `Konoha MCP Orchestrator`. | `PASS` (verified in `+layout.svelte` and `Docs.svelte`) |
| **Authentic Client Logos Rendering** | Navigate to `/clients` and inspect all 8 cards. | Displays verified, official local vendor SVG brand assets for Cursor, Claude Code, Antigravity, Codex, OpenCode, Command Code, Pi, and OMP; zero generic placeholder icons; includes text fallback. | `PASS` (verified in `Clients.svelte` & `assets/logos/`) |

---

## Section 5: Real 9router Endpoint Discovery & Configuration QA

| Test Item | Verification Scenario | Expected Outcome | Status |
| :--- | :--- | :--- | :--- |
| **9router Safe Auto-Detection Probe** | Probe local environment without crashing (`is9RouterInstalled()`). | Checks `9router` command availability on PATH, `~/.config/9router`, and client configuration references. Does not crash or throw if binary is absent. | `PASS` (automated in `tests/test_nine_router.ts`) |
| **Local Service Responsiveness Probe** | Probe `http://127.0.0.1:20128/v1/models` (`probe9RouterEndpoint()`). | Performs non-blocking HTTP GET with 1500ms timeout; returns `{ ok: true, data }` when running, `{ ok: false, error }` when offline without hanging. | `PASS` (automated in `tests/test_nine_router.ts`) |
| **Real Endpoint Discovery & Prefixing** | Query `GET /api/v1/bridges/models` when 9router is running. | Returns discovered models with full endpoint IDs containing provider prefix (e.g. `9router-ag/gemini-3.8-flash-high`, `9router-sp/glm-5.3-flash`, `9router-cx/gpt-6.1-sol`). | `PASS` (verified against live 9router gateway) |
| **Agent Model Selector Categorization** | Open `/agents` subagent configuration card. | Models dropdown cleanly separates `9router Endpoints (Auto-Detected Local Gateway)` from other bridge/client models, with live connection status badge. | `PASS` (verified in `Agents.svelte`) |
| **Non-Destructive Assignment Persistence** | Select a 9router endpoint for a subagent (e.g. `kage`). | Calls `PATCH /api/v1/agents/kage/model` with full ID; updates `~/.agents/agents.yaml` and SQLite `agents` table; does not silently remap existing assignments. | `PASS` (verified in `agent_manager.js`) |
| **Offline 9router Graceful Degradation** | Stop 9router daemon or probe with closed port. | UI reports `9router not detected locally` or `service offline — run 9router to activate`; does NOT fabricate synthetic or fake models. | `PASS` (verified) |

---

## Section 6: OMP & Cross-Client / Cross-Platform Workflow Integration QA

| Test Item | Verification Scenario | Expected Outcome | Status |
| :--- | :--- | :--- | :--- |
| **OMP Setup & Registration** | Execute `ompManager.ensureOmpSetup()` / `POST /api/v1/clients/omp/setup`. | Atomically registers `konoha` and `aislop` in `~/.omp/agent/mcp.json` with `ACTIVE_CLIENT=omp` and `KONOHA_CLIENT=omp`. | `PASS` (automated in `tests/test_omp_manager.ts`) |
| **OMP Contract & Mandate Injection** | Check `~/.omp/agent/AGENTS.md`. | Injects managed `<!-- KONOHA-CONTRACT-START/END -->` block including OMP Workflow Mandate (Sannin routing, Step 0 classification, Branch B scaffolding invariants, delivery gate). | `PASS` (automated in `tests/test_omp_manager.ts`) |
| **OMP RTK Rule Deployment** | Check `~/.omp/rules/rtk.md`. | Automatically deploys mandatory RTK execution rule into OMP global rules directory. | `PASS` (automated in `tests/test_omp_manager.ts`) |
| **Cross-Client Contract Validation** | Execute `node tests/test_cross_client_contract.ts`. | Verifies contract text validity and resume safety across all 8 clients: Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, and OMP. | `PASS` (automated in `tests/test_cross_client_contract.ts`) |
| **Cross-Client Disconnect Isolation** | Call `removeClient('omp')` / `POST /api/v1/clients/omp/remove`. | Removes only Konoha-managed server keys from `mcp.json` and preserves any custom third-party MCP servers. | `PASS` (automated in `tests/test_omp_manager.ts`) |
| **Antigravity Integration Architecture** | Verify MCP configuration integration. | Confirms VSIX packaging was deprecated in v2.2.1; Antigravity integration operates purely via MCP configuration and global rules without local extension distribution. | `PASS` (verified in `src/deploy_utils.ts`) |
| **Cross-Platform E2E Delivery Gate** | Run `.github/workflows/cross-platform.yml` via `act -j checks` and `act -j test-ubuntu --matrix shard:<N>`, or trigger `workflow_dispatch` (`scope: full`). | A single-OS green is not a delivery verdict: the change counts as done only when Linux, Windows, and macOS all pass. The rule is carried in every client contract, so an agent cannot declare completion on one platform. | `PASS` (42/42 green across Ubuntu 10 shards, Windows 20 shards, and macOS 5 shards) |
| **On-Demand Cross-Platform Dispatch** | Inspect triggers in `.github/workflows/cross-platform.yml` (`push` to `master`, `pull_request`, `workflow_dispatch`). | Cron `schedule` trigger removed to conserve CI runner quota; full 3-OS verification remains available on every push, PR, and manual `workflow_dispatch`. | `PASS` (triggers validated without cron schedule) |

---

## Section 7: Login Page Visuals, Palette-Driven Rasengan & Theme Switch Transition QA

| Test Item | Verification Scenario | Expected Outcome | Status |
| :--- | :--- | :--- | :--- |
| **Login Clean White Background** | Load `/login` in Light Mode. | Background evaluated to pure `#ffffff` (`rgb(255, 255, 255)`); dark/blue vignettes and gray corner patches removed. | `PASS` (verified in Playwright & agent-browser; pre-2.2.23 record) |
| **Login 3D Rasengan Palette Integration** | Cycle through all 10 themes on `/login`. | Rasengan rings, ribbons, core, particles, shards, and cracks dynamically adopt the active theme's 4-stop gradient tokens (`--rasengan-1..4`). | `PASS` (verified across all 10 themes in Playwright) |
| **Normal Blending on White** | Inspect 3D Rasengan materials in Light Mode. | Materials use `THREE.NormalBlending` with rich saturation and opacity; does not vanish on white; no dark floor or background clears. | `PASS` (verified in `RasenganScene.js`) |
| **Unclipped Geometry & Boundaries** | Inspect rotating rings, shockwave, and particle drift. | Frustum and container dimensions permit smooth fade falloff; zero cut-off rings, hard rectangular boxes, or clipping artifacts. | `PASS` (verified in `ThemeSwitcher.svelte` & `RasenganScene.js`) |
| **Login Card Contrast (WCAG AA >= 4.5:1)** | Inspect card title, subtitle, label, input placeholder, input text, and submit button. | All text elements achieve `>= 4.5:1` contrast across all 10 themes in both Light and Dark mode. | `PASS` (verified in `tests/e2e/login_rasengan_themes.spec.ts`) |
| **Theme Switch Rasengan Transition** | Select new theme via theme picker modal on `/login` and `/dashboard`. | 2-second transition plays newly selected theme colors (`--rasengan-1..2`), cleans up completely without lingering DOM/canvas nodes. | `PASS` (verified in Playwright & agent-browser; pre-2.2.23 record) |
| **Input Interactivity After Transition** | Type in password input after theme transition finishes. | UI is immediately interactive; no blocking overlays or captured pointers remain. | `PASS` (verified in Playwright) |
| **Theme Persistence** | Pick a theme on `/login` and reload page. | Reload restores the chosen theme and appearance mode from `localStorage`. | `PASS` (verified in Playwright) |
| **Authentication Functionality** | Submit invalid passphrase, then valid bootstrap passphrase. | Invalid passphrase triggers error alert; valid passphrase unlocks secure gateway cleanly. | `PASS` (verified in `tests/e2e/login_rasengan_themes.spec.ts`) |
---

## Section 8: Dashboard Gauges, Header Orb Removal, Breadcrumb Contrast, Full-Screen Theme Switch & Shared Background QA

| Test Item | Verification Scenario | Expected Outcome | Status |
| :--- | :--- | :--- | :--- |
| **Complete Header Orb Removal** | Inspect header on `/login`, `/dashboard`, `/clients`, `/agents`, `/skills`, `/settings`, `/savings`, `/bridges`, `/doctor`, `/docs`, `/error`. | DOM query for header orb (`role="img"`, `svg[viewBox="0 0 100 100"]`, `RasenganOrb`) returns 0 matches across every layout; no leftover placeholder or layout gap; bottom-right floating FABs untouched. | `PASS` (automated in `tests/e2e/dashboard_gauges_and_shared_bg.spec.ts`) |
| **Gauge Inner Disc Geometry & Non-Overlap** | Inspect CPU, Memory, and Disk gauge center discs on `/dashboard`. | Disc sized to `w-24 h-24` (96px diameter), cleanly positioned inside the 106px inner stroke diameter; zero overlap with the 4px stroke ring; outward box-shadow removed; zero rectangular artifacts. | `PASS` (verified in `Dashboard.svelte` & `app.css`) |
| **Gauge Track & Arc Contrast (>= 3:1)** | Measure contrast of `--theme-gauge-track` and `--theme-gauge-arc-start/end` against `--color-surface` across all 10 themes in Light and Dark mode. | Track achieves `min 3:1` contrast against card surface (range: 4.79:1 to 5.42:1 across all 20 theme/mode pairs); Arc achieves `min 3:1` contrast against card surface (range: 3.71:1 to 13.60:1); verified on dark green `konoha-leaf` (track 5.05:1, arc 13.60:1). | `PASS` (automated in `tests/e2e/dashboard_gauges_and_shared_bg.spec.ts`) |
| **Gauge Arc Length Proportionality** | Feed values `[0, 4.7, 25, 50, 83.9, 100]` to `ringStroke(pct)`. | Evaluates to `100 - pct` exact mathematical proportionality; small values (4.7%) render short arc without artificial inflation. | `PASS` (automated in `tests/e2e/dashboard_gauges_and_shared_bg.spec.ts`) |
| **Gauge Looping Lamp-Light Glow Animation** | Observe gauge arc on running app over 10s. | CSS-only `@keyframes gauge-lamp-glow` breathes smoothly in active theme colors (4s ease-in-out infinite); does not alter arc length; live 5s data refresh transitions smoothly via CSS `stroke-dashoffset` transition without restarting glow cycle; static on `prefers-reduced-motion`. | `PASS` (verified in `app.css` & live app) |
| **Header Breadcrumb Contrast (>= 4.5:1)** | Measure active crumb, separator `/`, and parent section text contrast across all 10 themes in Light and Dark mode on 5 primary routes (`/dashboard`, `/agents`, `/clients`, `/skills`, `/settings`). | Active crumb (`--theme-crumb-active`), separator (`--theme-crumb-separator`), and parent section (`--theme-crumb-parent`) all achieve `>= 4.5:1` contrast against header surface across all 5 routes. | `PASS` (automated in `tests/e2e/dashboard_gauges_and_shared_bg.spec.ts`) |
| **Full-Screen Theme Switch Transition** | Click a new theme card in Theme Switcher modal; test 20 consecutive rapid switches. | Procedural Rasengan effect covers entire viewport (`fixed inset-0 w-screen h-screen z-[9999]`); newly selected theme's 4-gradient tokens applied under full cover; 20 rapid switches cancel active timers cleanly; unmounts completely from DOM after ~1.4s with 0 leftover overlay. | `PASS` (automated in `tests/e2e/dashboard_gauges_and_shared_bg.spec.ts`) |
| **Single Shared Background Component** | Navigate between `/login`, `/dashboard`, `/clients`, `/agents`, `/skills`, `/settings`. | Single `SharedRasenganBackground.svelte` mounted once at root level in `+layout.svelte`; `Login.svelte` uses transparent background, rendering over the shared clean white `#ffffff` base in light mode and dark theme bg in dark mode; persists across navigation without restart or WebGL context re-creation. | `PASS` (automated in `tests/e2e/dashboard_gauges_and_shared_bg.spec.ts`) |
| **Background Performance Budget** | Measure CDP Performance metrics on `/dashboard` idle. | Capped `devicePixelRatio` to 1.5; `visibilitychange` pauses RAF when tab hidden; `prefers-reduced-motion` renders single static frame; CDP metrics report `HeapUsed=12.60MB, HeapTotal=48.90MB, Documents=5, Frames=4, LayoutObjects=629, Listeners=95`. | `PASS` (automated in `tests/e2e/dashboard_gauges_and_shared_bg.spec.ts`) |

---

## Section 9: Console Page Content Width, Hero Shell Unification & Post-Login Form Fields QA

| Test Item | Verification Scenario | Expected Outcome | Status |
| :--- | :--- | :--- | :--- |
| **Authoritative Shared Width & Gutter Tokens** | Inspect `:root` in `apps/web/src/app.css` and `.console-content-container`. | Tokens `--content-max-width: 80rem` (1280px), `--content-gutter: 2rem` (32px), `--content-gutter-mobile: 1rem` (16px) defined; `.console-content-container` enforces `max-width: var(--content-max-width); margin: auto; width: 100%`. | `PASS` (verified in `app.css`) |
| **Standard Console Route Width Parity** | Measure container width across `/clients`, `/bridges`, `/remote`, `/savings`, `/agents`, `/skills`, `/persona`, `/context`, `/search`, `/code`, `/detector`, `/tasks`, `/doctor`, `/settings` at 1920x1080. | Every standard route evaluates to exact 1280px width, centered at left offset 448px (symmetric 160px margins to the right of the 256px sidebar + 32px layout padding). | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Explicit Layout Exceptions (/dashboard & /docs)** | Measure rendered width on `/dashboard` and `/docs` at 1920x1080. | Both routes opt out of the 1280px constraint via `isCustomLayoutRoute` in `+layout.svelte`, expanding to full content stage width (>= 1600px). `/docs` retains two-column TOC aside and full viewport-height flex container. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Unified PageHero Shell Parity** | Inspect hero container across `/clients`, `/bridges`, `/remote`, `/savings`, `/agents`, `/skills`, `/persona`, `/context`, `/search`, `/code`, `/detector`, `/tasks`, `/doctor`, `/docs`, `/settings`. | All pages render `PageHero.svelte` with `glass-card-3d rounded-[5px] p-8 border`, 3D background gradient, `var(--color-border)`, `var(--shadow-3d)`, high-contrast title typography, and responsive badge/actions/stats. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Post-Login Field Effect Harmonization** | Inspect inputs, selects, and textareas across post-login console routes (`/settings`, `/remote`, `/search`, `/tasks`, `/code`, `/detector`, `/persona`, `/context`, `/skills`, `/savings`, `/bridges`, `/agents`). | All post-login form controls apply `.login-field-effect` with `border-radius: 3px`, surface background, strong theme border, and travelling neon border sweep (`@keyframes neonBorderSweep`) with ambient glow (`@keyframes neonGlowPulse`) harmonized with `Login.svelte`. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Responsive Viewport Matrix & Zero Overflow** | Evaluate document `scrollWidth` vs `clientWidth` across 8 viewports (`2560x1440`, `1920x1080`, `1680x1050`, `1440x900`, `1366x768`, `1024x768`, `768x1024`, `390x844`). | Zero document horizontal overflow across all viewports (`scrollWidth <= clientWidth`); cards, buttons, badges, and forms wrap cleanly without layout clipping. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Pre/Post Browser Measurement & Screenshots** | Inspect captured baseline and after screenshot artifacts under `tests/e2e/screenshots/`. | High-resolution before/after screenshots and computed style metrics recorded for all 16 console routes across desktop and mobile viewports. | `PASS` (verified in `tests/e2e/screenshots/`) |

---

## Section 10: User Feedback Overhaul, Error Experience, Hybrid Search & Themed Scrollbars QA

| Test Item | Verification Scenario | Expected Outcome | Status |
| :--- | :--- | :--- | :--- |
| **Complete SweetAlert / window.alert Elimination** | Scan entire repository for `sweetAlert`, `swal`, `window.alert`, `window.confirm`. | Exactly 0 instances found; all 53 call-sites in `PLAN.md` migrated to native Svelte 5 runes `toast`, `confirm`, or `formDialog`. | `PASS` (verified repository-wide) |
| **Svelte 5 Runes Toast Notifications** | Trigger success, error, warning, info, and progress toasts. | Rendered via `ToastHost.svelte` with theme 4-gradient accent bars, auto-dismiss countdown, hover/focus pause, and deduplication. | `PASS` (automated in `tests/e2e/alerts_and_dialogs.spec.ts`) |
| **Native `<dialog>` Confirm Modals** | Trigger confirm modal with `danger`, `warning`, `info` variants. | Focus trapped via HTML5 `<dialog>.showModal()`, backdrop blur, body scroll-lock, Cancel returns `false`, Confirm returns `true`. | `PASS` (automated in `tests/e2e/alerts_and_dialogs.spec.ts`) |
| **Secure Form Dialogs & XSS Prevention** | Submit form dialog with missing required fields, password reveal toggle, and HTML tags. | Inline validation errors with auto-focus to first invalid field; password eye toggle switches type; XSS payloads preserved as raw text; secrets zeroed on unmount. | `PASS` (automated in `tests/e2e/alerts_and_dialogs.spec.ts`) |
| **Animated Error Experience (+error.svelte)** | Navigate to non-existent route or simulate 4xx/5xx/offline responses. | Rendered inside app layout with radar animation, status badges, sanitized "Copy Details" (no stack traces or secrets leaked), and "Go to Dashboard" action. | `PASS` (automated in `tests/e2e/error_pages.spec.ts`) |
| **Route /skill Redirect Parity** | Navigate to legacy `/skill` route. | HTTP 307 permanent redirect to `/skills` without broken link or layout flickering. | `PASS` (automated in `tests/e2e/error_pages.spec.ts`) |
| **Structured API JSON Error Fallbacks** | Call non-existent or failing `/api/*` endpoint. | Returns structured JSON with `{ status, code: 'NOT_FOUND', error, error_id }` and never raw HTML. | `PASS` (automated in `tests/e2e/error_pages.spec.ts`) |
| **Hybrid RRF Skill Search (FTS5 + ONNX Granite)** | Search skills via keyword and natural language concepts without keyword overlap. | Executes IBM Granite 97M ONNX 384-dim neural vector search + SQLite FTS5 BM25 combined via Reciprocal Rank Fusion (`k=60`), displaying real engine badges (`FTS5 + Vector`, `Vector`, `FTS5`) and scores. | `PASS` (automated in `tests/e2e/hybrid_search.spec.ts`) |
| **Universal Themed Scrollbars** | Inspect scrollable lists and textareas in dark and light mode across all 10 themes. | Standard `scrollbar-color` and `::-webkit-scrollbar` match theme surfaces and thumbs; zero un-themed white tracks in dark mode. | `PASS` (verified in `app.css` & live app) |
| **Complete Link Integrity Crawler** | Crawl every navigation link and button in the application. | Zero 404 dead links or 500 errors found across entire application route tree. | `PASS` (automated in `tests/e2e/link_crawler.spec.ts`) |

---

## 11. Console Card Style Parity & Multi-Source Intelligence Search Verification

| Category / Component | Scenario / Test Procedure | Expected Verification Criteria | Verified Result |
| :--- | :--- | :--- | :--- |
| **SQL Column Parity (`/skills` & `/agents`)** | Navigate to `/skills` and `/agents` after fresh database migration. | Resolves skills without `no such column: description` failure; renders official ninjas and village skills with 0 error toasts. | `PASS` (verified via `curl` and `tests/e2e/routes_load.spec.ts`) |
| **3D Card Elevation Parity (`/settings`)** | Inspect password management card on `/settings`. | Styled with `.metric-card-3d`, 5px border-radius, specular highlight, and theme gradient aura border (`color-mix(in srgb, var(--theme-grad-1) 28%, var(--color-border))`). | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **3D Card Elevation Parity (`/search`)** | Inspect status banner, input stage, diagnostics drawer, and search results on `/search`. | Styled with `.metric-card-3d`, 5px border-radius, specular sheen, and 5px rounded query chips and buttons. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **3D Card Elevation Parity (`/tasks`)** | Inspect Project Configuration, Definition of Ready Check, and Task list items on `/tasks`. | Styled with `.metric-card-3d`, 5px border-radius, theme gradient aura borders, and interactive hover elevation. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Search Multi-Source Blended Aggregation** | Query "SvelteKit" in "All Sources" blended mode. | Concurrently gathers citations from DuckDuckGo, Wikipedia Knowledge, and Konoha Village Skills, returning multi-source citations with distinct source badges. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Search Source Filters** | Select source filter tabs (`[All Sources]`, `[DuckDuckGo]`, `[SearXNG]`, `[Wikipedia]`, `[Village Skills]`). | Filters citations dynamically to the chosen engine, returning accurate source-tagged results. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Startpage HTML Scraper** | Execute search targeting Startpage provider. | Queries Startpage search endpoint with browser-like user agent, gracefully handling HTML result structures. | `IMPLEMENTED` (HTML parser verified via unit test mock in `tests/test_web_search.ts`; live public endpoint protected by anti-bot challenge) |
| **3D Card Elevation Parity (`/persona`)** | Inspect Creed card, ADHD banner, 5 Universal Tenets, 7 Ninja Archetypes, and Episodic Memories on `/persona`. | Styled with `.metric-card-3d`, 5px border-radius, specular sheen, and 5px rounded badges, chips, buttons, and callout boxes across both tabs. | `PASS` (automated in `tests/e2e/ui_consistency.spec.ts`) |
| **Ninja's Soul Harmonization** | Navigate to `/persona` and inspect tab button, status banners, core doctrine plaque, and CLI help. | Harmonized from `Will of Fire (Village Soul)` into `Ninja's Soul` with 0 console errors and clean test assertions. | `PASS` (verified in `tests/e2e/theme_and_navigation.spec.ts`) |

## 12. Canonical 8-Phase Polyglot & Multi-Agent Architecture Refinement (PLAN_REFINE_WORKFLOW.md)

| Category / Component | Scenario / Test Procedure | Expected Verification Criteria | Verified Result |
| :--- | :--- | :--- | :--- |
| **Dynamic Polyglot Stack Detection** | Run `detectStack(dir)` on Python (`pyproject.toml`/`uv.lock`), Go (`go.mod`), Rust (`Cargo.toml`), PHP (`composer.json`), Java (`build.gradle`), and Node/TS (`package.json`). | Identifies ecosystem, manifest, package manager, and returns exact build, test, and lint commands wrapped with RTK. | `PASS` (automated in `tests/test_stack_detector.ts`) |
| **Configurable Two-Stage HITL Gates** | Toggle `hitl_mode` (`enabled` vs `disabled`) via CLI `konoha project set hitl-mode <val>` and Web UI `/tasks`. | Config persists in SQLite `projects.hitl_mode`; engine enforcement in `src/mcp/workflow.ts`: Gate 1 (`plan_approval` pausing at pending_plan_approval) and Gate 2 (`delivery_signoff` pausing at pending_human_signoff) block execution when `hitl_mode: enabled` until approved via IDE or Telegram, while `hitl_mode: disabled` autonomously executes without human blocking. | `PASS` (verified by unit/integration tests in `tests/test_sdlc_hitl.ts` & web console) |
| **Telegram 2-Way Interactive Approvals** | Send `/approval list`, inspect task via `/approval <id>`, and tap inline keyboard buttons (`[✅ Approve]`, `[❌ Reject]`). | Updates `sdlc_tasks` status (`in_progress`, `completed`, `remediating`), answers callback query, updates message text, and early-returns in `notifyKageReviewPassed` to ensure mutual exclusion between 1-way and 2-way modes without duplicate broadcasts. | `PASS` (automated in `tests/test_telegram_approval.ts`) |
| **RTK Boundary & Anti-cat/Anti-grep Guardrail** | Execute `rtk cat`, `rtk grep`, `cat`, or `rg` commands through guardrail checker. | Intercepts and blocks shell file reading, redirecting agents to `konoha.read_file_range` and `konoha.token_efficient_grep`. | `PASS` (automated in `tests/test_guardrails_anti_cat.ts`) |
| **Elimination of File-Based IPC (prompt.md, delegate.md, result.md)** | Execute multi-agent dispatches, remediation loops, and completions across all 8 phases. | Clean removal of file-based IPC: `workflow.js` no longer writes `prompt.md` or `delegate.md`, does not fall back to `prompt.md` or `result.md`, passes structured task parameters directly in tool calls, and reports completions via `konoha.report_from_agent` with SQLite persistence. | `PASS` (automated in `tests/test_agent_delegation.ts`, `tests/test_delegation_chain.ts`, `tests/test_workflow_advisor_loop.ts`, `tests/test_kage_reviewer_workflow.ts`) |
| **Cross-Client Contract Injection (v2.2.0)** | Inspect `buildAgentContract` version and validation across all 8 clients (Antigravity, Cursor, Claude Code, OpenCode, CommandCode, Codex, Pi, OMP). | Injects `CONTRACT_VERSION = '2.2.0-cross-client-1'`, codifies 8-phase pipeline, 2-stage HITL, and cleans out file-based IPC (`prompt.md` / `delegate.md`). | `PASS` (automated in `tests/test_cross_client_contract.ts`) |
| **Dual-Track Execution Engine (Point 1.3)** | Dispatch slash commands (`/anbu <prompt>`, `/jonin <prompt>`, etc.) or targeted fixes vs fullstack greenfield tasks. | Slash commands and targeted single-file fixes are classified as `fast_track`, bypassing 8-phase DAG and Gate 1 plan pause with zero pipeline overhead. Greenfield builds execute through the Canonical 8-Phase DAG governed by `hitl_mode`. | `PASS` (automated in `tests/test_sdlc_hitl.ts`) |

---

## 13. Feedback Overhaul & Security Hardening (Argon2id, Webhooks, SSE Refresh & OMP Isolation)

| Category / Component | Scenario / Test Procedure | Expected Verification Criteria | Verified Result |
| :--- | :--- | :--- | :--- |
| **Argon2id Password Encryption** | Hash new passwords and verify password hashes against stored verifiers in `packages/kernel/src/auth.ts`. | Uses Argon2id (`$argon2id$v=19$m=65536,p=4,t=3$...`) for password storage; maintains backward-compatible timing-safe verification for legacy scrypt hashes; rejects invalid passwords. | `PASS` (automated in `tests/test_feedback_features.ts`) |
| **Password Reset to Default & Session Invalidation** | Request password reset to default from `/settings` with valid current password vs invalid credentials. | Rejects unauthorized or unauthenticated requests with 400/401; authorized reset resets password to default (`konohagakure`), terminates all active sessions (`destroyAllSessions()`), and forces redirect to login screen. | `PASS` (automated in `tests/test_feedback_features.ts`) |
| **SSE-Driven Post-Password-Change Refresh** | Complete password update on web console. | Server broadcasts `auth_state_changed` over SSE (`/api/v1/events`); `+layout.svelte` and `Dashboard.svelte` auto-refresh auth state and reload metrics in background without full browser reload. | `PASS` (verified in `tests/test_feedback_features.ts` & E2E) |
| **Mandatory Password Change Auto-Kickout** | Submit new password from bootstrap modal or `/settings`. | Unconditionally terminates all active sessions via `destroyAllSessions()`, clears session cookie (`Max-Age=0`), auto-kicks out to login page, updates login tag to `passphrase protected`, and requires re-authentication with new credentials. | `PASS` (automated in `tests/e2e/auth_login.spec.ts`) |
| **Clean Login Page Interface** | Inspect `Login.svelte` elements on desktop and mobile viewports. | Tagline `Enter shinobi passphrase to access secure gateway` is completely removed; while `is_bootstrap` is true only the two-field set-new-password form renders (no sign-in tab, no default-value badge/hint), and once hardened the sign-in form shows the lowercase `passphrase` label with the `passphrase protected` badge, 3px line size, and sleek travelling neon border sweep. | `PASS` (automated in `tests/e2e/login_default_password_redirect.spec.ts`) |
| **Web Console CLI Credential Recovery** | Run `konoha auth reset` from terminal. | Atomically restores `~/.konoha/web_auth.json` to default bootstrap password (`konohagakure`) and `is_bootstrap: true` without requiring an active web session; terminates all existing sessions. | `PASS` (verified manually & automated) |
| **Sleek Travelling Neon Input Focus** | Focus inputs with `.login-field-effect` and `.input-theme` across themes and appearance modes. | Renders crisp 1.5px border with animated travelling neon border sweep (`@keyframes neonBorderSweep`) across active 4-color palette with subtle ambient glow (`@keyframes neonGlowPulse`); typing surface remains high-contrast `var(--color-surface)`. | `PASS` (automated in `tests/e2e/auth_login.spec.ts`) |
| **OMP MCP Auto-Enable & Schema Validator Compliance** | Start new OMP session and inspect `~/.omp/agent/mcp.json`. | Generates valid `$schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"` with `"type": "stdio"` transport on all server entries; auto-wires into `initAgents()`; contract ensures Konoha tools are auto-used while preserving native advisor review (`reviewMode: agent-end`). | `PASS` (verified in `tests/test_omp_manager.ts` & live CLI) |
| **Dynamic OMP Telegram Session Detection** | Execute `/session list` in Telegram while working inside OMP agent. | Dynamically checks `~/.omp/agent/sessions/` for active workspace session; attributes workspace session to `omp` rather than phantom `antigravity`. | `PASS` (automated in `tests/test_feedback_features.ts`) |
| **Outbound Webhook Management (Web UI & CLI)** | Create, list, test, and delete webhooks via `/remote` and CLI `konoha webhook ...` with Bearer, API Key, and Custom Header auth. | Persists webhooks in SQLite `webhooks` table; encrypts tokens with crypto vault; dispatches HTTP POST payloads with accurate auth headers (`Authorization: Bearer ...`, `X-API-Key: ...`, custom headers); records delivery status code and timestamp. | `PASS` (automated in `tests/test_feedback_features.ts`) |
| **OMP MCP Isolation & Server Registration** | Verify OMP MCP configuration via `ensureOmpSetup` and inspect `~/.omp/agent/mcp.json`. | Configures Konoha MCP servers with `ACTIVE_CLIENT: "omp"` and `KONOHA_CLIENT: "omp"`; prevents cross-client configuration contamination. | `PASS` (automated in `tests/test_feedback_features.ts`) |
| **Active Sidebar Badge Neon Styling** | Inspect active menu item badges in dark and light modes. | Active badge applies `.active-sidemenu-neon-badge` with vibrant neon glow using active 4-gradient tokens (`var(--theme-grad-1)`, `var(--theme-grad-2)`); high-contrast readability in dark and light appearance modes. | `PASS` (automated in `tests/test_feedback_features.ts`) |

---

## Section 3–20: Historical Release Verification Archive (v2.2.0 – v2.2.10)

| Release Version | Scope / Highlights | Key Tests & Verification | Status |
| :--- | :--- | :--- | :--- |
| **v2.2.0** | Two-Stage HITL Gates, Telegram Integration, Tokubetsu-Jonin Document Engine | `test_diagram_sync.js`, `test_telegram_session_manager.js`, `test_all_assets_webp.js` | `PASS` (verified) |
| **v2.2.1** | Web Auth Token Isolation, 1 MiB Cap, CF Tunnel Deprecation, SSH Guardrail | `test_web_auth_token_isolation.js`, `test_body_limit.js`, `test_queue_guardrails.js` | `PASS` (verified) |
| **v2.2.3** | Supply-Chain CVE Hardening, Global Installation Self-Healing, Spreadsheet Parity | `test_document_tools.js`, `pnpm audit` (0 vulns), Socket CLI checks | `PASS` (verified) |
| **v2.2.4** | Supply-Chain Policy Governance, Zero-Native File Operations | `test_manifest_invariants.js`, `test_version_consistency.js` | `PASS` (verified) |
| **v2.2.5** | Socket Security Remediation (`@socketregistry/is-arguments@1.0.10`) | Socket CLI deep audit, `pnpm audit` 0 high/critical | `PASS` (verified) |
| **v2.2.6** | Multi-Client Hook Hardening, Search/Install Isolation | `test_auto_upgrade_and_embeddings.js`, client sync suites | `PASS` (verified) |
| **v2.2.7** | Flow-Bounded Skills Lifecycle, Turn-by-Turn Dynamic Persistence | `test_flow_bounded_skills.js`, `test_persona_memory.js` | `PASS` (verified) |
| **v2.2.8** | Public Skill Guardian, Chunin Knowledge Persistence, Modular MVC Subsystem | `test_skills_guardian.js`, `test_modular_mvc.js` | `PASS` (verified) |
| **v2.2.9** | Edge Reinstall PowerShell Removal, Socket.dev & Gitignore Hardening | `test_manifest_invariants.js`, `socket.yml` validation | `PASS` (verified) |
| **v2.2.10** | Supply-Chain Eradication (`hash-js` replacement, SheetJS CF Seed Neutralization) | `test_document_tools.js`, Cure53 `@noble/hashes` parity | `PASS` (verified) |

---

## Section 21: v2.2.11 Akatsuki Red-Team Professionalization & Multi-Hypervisor Sandbox Isolation

| Feature / Verification Scope | Tool & Command | Evaluated Result | Status |
| :--- | :--- | :--- | :--- |
| **1. Never-Decline Red-Team Execution Mode** | `KONOHA_AKATSUKI_MODE=red` workflow execution | Red-team tasks execute with standing authorization; missing scope defaults safely to loopback `127.0.0.1` self-test inside sandbox; zero premature declines. | `PASS` (standing auth verified) |
| **2. Multi-Hypervisor Init & Auto-Detection** | `konoha akatsuki init` & `akatsuki_init` tool | Auto-detects Docker and LXC; provisions both simultaneously when both engines present; sets up network bridges (`labbr0`, `akatsuki-net`). | `PASS` (Docker & LXC init verified) |
| **3. Chunin Threat Intelligence Recon Phase** | `src/workflow/akatsuki/recon.ts` & workflow phase 3 | Synthesizes passive OSINT, PTES alignment, MITRE ATT&CK / OWASP mappings, and emits ready-to-dispatch Chunin task prompt. | `PASS` (Chunin recon integrated) |
| **4. Tokubetsu-Jonin Standard Red-Team PDF Report** | `src/workflow/akatsuki/report.ts` & `report: 'pdf'` | Generates publication-grade 8-section PDF report with executive summary, CVSS findings table, and teardown proof. | `PASS` (110KB compliant PDF verified) |
| **5. SQLite-Backed Kali Tools Catalog (360+ Tools)** | `src/templates/akatsuki_lab/kali_tools.json` & `db_schema.js` | Full tool catalog with IDs seeded into SQLite table `kali_tools`; high-performance querying with zero disk I/O. | `PASS` (360 tools seeded & queried) |
| **6. Least-Privilege Curated Tool Capabilities & Bounded Timeouts** | `src/workflow/akatsuki/tool_profiles.ts` | Curated security profiles enforce strictly scoped allowed operations with explicit blocked operations (rejecting DoS, raw flooding, and credential exfiltration) and realistic execution timeouts (15s–60s) rather than blanket wildcards. | `PASS` (least-privilege operations verified) |
| **7. Cross-Platform Hardening (Linux, macOS, Windows)** | `tests/test_akatsuki_init_surface.ts` & mock matrix | Container-side provisioning without host bash dependencies; Docker-only fallback on Windows/macOS; Linux LXC/Docker auto-detect. | `PASS` (cross-platform matrix green) |
| **8. Version 2.2.13 & 48 Canonical Tools Parity** | `tests/test_docs_currency_and_ai_detector.ts` | Version bumped across package.json, contracts, docs, and assets; 47 canonical MCP tools verified in sync. | `PASS` (2.2.13 contracts verified) |

---

## Section 22: Workflow Structure Modernization, Automation & Akatsuki Toolchain Parity

| Feature / Verification Scope | Tool & Command | Evaluated Result | Status |
| :--- | :--- | :--- | :--- |
| **1. Domain Workflow Namespaces** | `src/workflow/<name>/` restructuring | 27 workflow modules migrated cleanly into specialized domain folders (`akatsuki`, `kage-reviewer`, `jonin-builder`, `qa-automation`, `chunin-intel`, `sannin-orchestrator`, `tokubetsu-scribe`); `src/tools/` removed; relative imports rewired. | `PASS` (modular layout verified) |
| **2. Runtime Deployment Mirroring** | `src/deploy_utils.ts:installFileTools` | Added recursive workflow directory mirroring to `~/.konoha/workflow/` preserving relative requires in active agent runtimes. | `PASS` (isolated mirror tested) |
| **3. Release Automation & Consistency Guard** | `scripts/bump_version.ts` & `tests/test_version_consistency.ts` | 23-target version manifest with `--check` dry-run validation; zero stale version literals across docs, contracts, and code. | `PASS` (consistency check green) |
| **4. Akatsuki Red-Team Toolchain Parity** | `akatsuki-skill/references/tools/` | 20 curated primary tools (incl. Burp Suite & MSFVenom) dual-sourced to Kali Linux (`https://www.kali.org/tools/`) and `skills.sh`. | `PASS` (20 tool references verified) |
| **5. Full Kali Catalog Sandbox Fallback** | `src/workflow/akatsuki/tool_registry.ts` | Dynamic resolution fallback enables sandbox execution profiles for all 360+ Kali tools cataloged in SQLite/JSON. | `PASS` (360+ tools backed) |
| **6. Blue-Team Security Capabilities** | `akatsuki-skill/references/blue-team/` | 6 defensive capability references added (`sast-static-analysis`, `secret-leakage-audit`, `dependency-cve-audit`, `skill-guardian-perimeter`, `config-hardening`, `security-final-gate`). | `PASS` (all 6 blue-team docs active) |
| **7. Multi-Mirror Skill Synchronization** | `scripts/sync_skills.ts` | Synchronized byte-identical skills across all 6 client mirrors (`.agents`, `.cursor`, `.gemini`, `.commandcode`, `.claude`, `.omp`). | `PASS` (4,239 files synced) |
| **8. Container Template Toolchain Registration** | `src/templates/akatsuki_lab/docker` & `lxc` | All default red-team tools registered in Dockerfile and LXC provision scripts (including Burp Suite, msfvenom, feroxbuster, testssl.sh, zap, trivy). | `PASS` (templates registered) |
| **9. Preserved Invariants & Clean Author** | `git config` & `package.json` | Release author strictly `andycungkrinx91 <andy.silva270114@gmail.com>`; default password `konohagakure`; version maintained at v2.2.13 per user mandate. | `PASS` (invariants maintained) |
| **10. DrawIO 18-Tab Akatsuki, Yamanaka & LangGraph Integration** | `docs/diagrams/konoha-architecture.drawio` | All 18 pages/tabs verified to include Akatsuki security integration cells, edges, and defense perimeters, plus page 17 (`Yamanaka Image-to-3D Asset Pipeline`) and page 18 (`LangGraph.js Orchestration Runtime`); validated via `test_documentation_diagrams.js` and `tests/test_flow_diagram_style_lock.ts` (19/19 animated WebP assets, `data-cell` coverage 19/19). | `PASS` (all 18 tabs updated & verified) |
| **11. WebP Diagram Arrow Refinement** | `scripts/generate_tokubetsu_flow_webp.ts` | Sleek architectural arrowheads with `markerUnits="userSpaceOnUse"`, dart geometry, and smoothed sweeping bezier curves regenerated across all animated WebP diagrams. | `PASS` (all diagrams regenerated cleanly) |
| **12. Supply Chain & Socket CLI Audit** | `socket scan create .` & `pnpm audit --prod` | Socket CLI v1.8.4 executed; `pnpm audit --prod` confirmed 0 vulnerabilities across production dependencies. | `PASS` (0 vulnerabilities) |
| **13. Deterministic QA Codify & Flow Verification** | `src/workflow/qa-automation/qa_tools.ts` | Agent-browser flow `akatsuki_tools_flow.json` codified to Playwright spec via `qaCodify`; verified against live web interface (pre-2.2.23 record; `agent-browser` retired). | `PASS` (deterministic codify verified) |

---

## Section 23: v2.2.11 Socket Security Remediation, Supply-Chain Hardening & Quality Gate Elevation

| Feature / Verification Scope | Tool & Command | Evaluated Result | Status |
| :--- | :--- | :--- | :--- |
| **1. Loopback & Host Header CSRF Protection** | `GET /api/v1/csrf` & `tests/test_loopback_host_validation.ts` | Enforces loopback IP and valid loopback Host header before returning session token; DNS rebinding and non-loopback calls rejected with HTTP 403; local SPA bootstrap preserved. | `PASS` (loopback verified) |
| **2. Browser Launcher Sanitization & Argument Spawning** | `bin/lib/ui_commands.ts:openUrlInBrowser` | Replaced `execSync` shell string concatenation with argument vector `spawn` (`xdg-open`, `open`, `cmd.exe /c start`) and strict URL protocol (`http:`, `https:`) and loopback host validation; eliminates command injection. | `PASS` (safe spawn verified) |
| **3. Process Listing Token Masking** | `bin/lib/ui_commands.ts:parseHostPortOptions`, `bin/lib/ui_commands.ts:cmdWebForeground` | Server token passed via the `KONOHA_WEB_TOKEN` environment variable and the local token file; omitted from CLI arguments to prevent visibility in `ps aux` / process listings. | `PASS` (CLI token hidden) |
| **4. Cryptographic RTK Installer Integrity Verification** | `src/rtk_installer.ts` & SHA-256 check | Eliminated raw `curl ... \| sh` piping; installer downloads script to isolated temporary path and validates SHA-256 digest against pinned upstream hash (`7ca39973...`) before execution. | `PASS` (SHA-256 hash verified) |
| **5. Non-Interactive Shell & Sanitized Worker Environment** | `src/queue/worker.ts` & `tests/test_queue_worker.ts` | Operational shell execution switched from interactive `-i` to non-interactive `['-c', cmd]`; child process environment filtered to safe system paths, stripping API tokens, passwords, and webhook secrets. | `PASS` (sanitized env verified) |
| **6. Unmaintained Package Eradication** | `tests/test_native_ooxml_writers.ts` | `pptxgenjs` and `xlsx-populate` are gone with their patches; `.xlsx` and `.pptx` now come from the native OOXML writers, so `https@1.0.0`, `lodash`, and `image-size` leave the tree with them. | `PASS` (native writers, 0 library packages) |
| **7. Akatsuki Tool Profile Hardening** | `src/workflow/akatsuki/tool_profiles.ts` | Removed unsafe wildcard loop; defined bounded operations and explicit `blocked_operations` with realistic timeouts (15s–60s). | `PASS` (least-privilege profiles) |
| **8. Socket.dev Policy Hardening** | `socket.yml` policy inspection | Configured `socket.yml` with `usesEval: false`, `newAuthor: false`, `gptAnomaly: false`, and `gptSecurity: false`. | `PASS` (policy verified) |
| **9. Code Quality Enforcement** | `rtk npx aislop scan --changes` | Achieved 100/100 score on `npx aislop` across changed files with 0 errors, 0 warnings; max line count ≤ 700 lines. | `PASS` (100/100 Healthy) |
| **10. Release Invariants** | `git config` & `tests/test_auth.ts` | Author strictly `andycungkrinx91 <andy.silva270114@gmail.com>`; default password strictly `konohagakure`. | `PASS` (invariants maintained) |

---

## Section 24: v2.2.12 Windows Upgrade Progress Bar, Reinstall Resilience & Hook Quoting Governance

| Feature / Verification Scope | Tool & Command | Evaluated Result | Status |
| :--- | :--- | :--- | :--- |
| **1. Progress Bar API Completeness** | `bin/lib/prompt.ts:KonohaProgressBar` | Implemented `logStep`, `startPulse`, `stopPulse`, and `finish` on `KonohaProgressBar`; eliminates `pbar.logStep is not a function` during `konoha upgrade` on Windows. | `PASS` (API verified) |
| **2. Windows Reinstallation Daemon Release** | `bin/commands/uninstall.ts` & `bin/commands/init.ts` | Calls `cmdUiStop(['--port=1404'])` before unlinking runtime files in `uninstall` and `init --force`, releasing file handles on `web_server.js`, `handler.js`, and `konoha.db`. | `PASS` (daemon released) |
| **3. Web UI Build & Copy Resilience** | `bin/lib/runtime_install.ts` & `prompt.js:copyFile` | Handled Windows `EBUSY`/`EPERM` locks gracefully during Web UI build synchronization and file copies with retry and in-place fallback. | `PASS` (resilient copy verified) |
| **4. Hook Argument Quoting Governance** | `bin/lib/runtime_mcp.ts` & `src/antigravity_manager.ts` | Wrapped Node binary and hook scripts in double quotes (`quotePath()`) across `applyPromptAndSanitizeHooks` and Antigravity permission grants, resolving unquoted space failures in `%USERPROFILE%`. | `PASS` (quoted paths verified) |
| **5. Cross-Client Runtime Contract Sync** | `tests/test_version_consistency.ts` | Synchronized runtime contract version `2.2.12` across all 20 managed targets, client templates, and documentation. | `PASS` (2.2.12 verified) |
| **6. Google Policy Compliance v2.2.12** | `docs/archive/security-compliance/` report | Published certified compliance report for v2.2.12; 0 vulnerabilities across production dependencies. | `PASS` (certified) |

---

## Section 25: v2.2.13 Cross-Platform Reliability, Authoritative HITL Gates & Client Bootstrap

| Feature / Verification Scope | Tool & Command | Evaluated Result | Status |
| :--- | :--- | :--- | :--- |
| **1. 111 CLI Subsystem Command Sweep** | `bin/cli.ts` & full subcommand matrix in isolated `/tmp/` | Executed all 111 CLI commands and subcommand flags with isolated home/database fixtures; verified deterministic output, exit codes, help contracts, and zero uncaught exceptions. | `PASS` (111/111 CLI commands verified) |
| **2. 20 Web UI Flow & Route Automation** | Playwright & agent-browser against `http://127.0.0.1:1404` (pre-2.2.23 record) | Verified all 20 web routes and interactive flows in Playwright test suite (`tests/e2e/`) with bootstrap password `konohagakure`, Argon2id auth, theme switching, and real-time SSE telemetry. | `PASS` (20/20 web flows verified) |
| **3. Authoritative Gate 1 Plan Approval** | `tests/test_sdlc_hitl.ts` & `tests/test_workflow_gates.ts` | Execution pauses after Phase 1 for explicit human approval whenever `hitl_mode=enabled`; an explicit `konoha mode yolo` skips Gate 1, and `KONOHA_HITL_MODE=enabled` forces it back; rejection triggers reject -> regenerate -> re-gate loop with refinement notes. | `PASS` (authoritative Gate 1 verified) |
| **4. Authoritative Gate 2 Delivery Sign-Off** | `tests/test_sdlc_hitl.ts` & `tests/test_workflow_gates.ts` | Final delivery sign-off requires human sign-off (`1. Compact and approve` or `2. Remediation`) in HITL; YOLO skips it unless `KONOHA_HITL_MODE=enabled`; remediation loops back to Anbu/Jonin bounded by circuit breaker. | `PASS` (authoritative Gate 2 verified) |
| **5. Transport Failure Fail-Closed Resilience** | `tests/test_telegram_approval.ts` & gate tests | When approval transports (Telegram bot, notification webhook, or interactive stream) are unavailable or fail, gates fail closed and execution remains strictly paused awaiting operator verdict. | `PASS` (fail-closed verified) |
| **6. Client First-Session Bootstrap** | `tests/test_client_first_session_bootstrap.ts` | Fresh client initialization in isolated home directories verified to inject Konoha contract, safety rules, and MCP tools before first task execution turn across all supported clients. | `PASS` (first session bootstrap verified) |
| **7. Windows Upgrade Cache Purge Export Chain** | `bin/lib/runtime_mcp.ts` & `bin/commands/upgrade.ts` | `purgePackageCaches` helper correctly exported and imported; Stage 3 of `konoha upgrade` executes without `TypeError: purgePackageCaches is not a function`. | `PASS` (export chain verified) |
| **8. UI Service Default Resilience** | `bin/lib/ui_service.ts` & `bin/commands/doctor_services.ts` | Service discovery and background daemon lifecycle hardened with reliable defaults and graceful fallbacks. | `PASS` (ui_service verified) |
| **9. Cross-Client Runtime Contract Sync** | `tests/test_version_consistency.ts` | Synchronized runtime contract version `2.2.13` across all 20 managed targets, client templates, and documentation. | `PASS` (2.2.13 verified) |
| **10. Google Policy Compliance v2.2.13** | `docs/archive/security-compliance/security_compliance_report_google_policy_2.2.13_2026-10-29.md` | Published certified compliance report for v2.2.13; 0 production vulnerabilities, 100/100 `aislop` health score. | `PASS` (certified) |

---

## Section 26: v2.2.14 Queue SSH Guardrail, Hook Removal & Full QA Pass

| Feature / Verification Scope | Tool & Command | Evaluated Result | Status |
| :--- | :--- | :--- | :--- |
| **1. Queue SSH Inner-Payload Guardrail** | `src/queue/worker.ts:extractSshInnerCommand` & `tests/test_queue_guardrails.ts` | SSH-wrapped destructive payloads (`ssh host 'rm -rf /'`) rejected as `Blocked: SSH remote command rejected by Konoha safety guardrails`; safe `bin/magento cache:flush` inner passes. | `PASS` (fail-closed verified) |
| **2. Prompt Hook Tampering Removal** | `src/prompt_hook.ts` & `tests/test_prompt_hook.ts` | Deleted `_wrapSingleRtkCandidate` + load-time `ensureRtkWrapper()`; zero binary rewrites, 10 prompt_hook tests pass. | `PASS` (tampering removed) |
| **3. Isolated CLI Sweep** | `/tmp/konoha-qa-2214` with `KONOHA_TEST_SANDBOX=1` | `status/doctor/savings/version/init/migrate --skip-embeddings` exit 0; `queue run` safe completes + destructive fails; read-only sweeps all exit 0. | `PASS` (isolated sweep verified) |
| **4. Web UI Page-by-Page QA** | Playwright suites + agent-browser on port 1414 (pre-2.2.23 record) | All executed suites green; 17 routes browser-verified; mandatory-change gating + queue API authZ confirmed. | `PASS` (17 routes verified) |
| **5. Cross-Client Runtime Contract Sync** | `tests/test_version_consistency.ts` & `scripts/bump_version.ts --check` | Synchronized runtime contract version `2.2.14` across all 20 managed targets, client templates, and documentation. | `PASS` (2.2.14 verified) |
| **6. Google Policy Compliance v2.2.14** | `docs/archive/security-compliance/security_compliance_report_google_policy_2.2.14_2026-10-30.md` | Published certified compliance report for v2.2.14; 0 high vulnerabilities, 100/100 `aislop` health score. | `PASS` (certified) |

---

## Section 27: v2.2.15 Official Subagent Full Parity, Upstream Skill Refresh & Multi-Client QA Pass

Authoritative verification matrix for the Konoha v2.2.15 release, verifying official ninja subagent tool parity, authoritative upstream skill refresh pins, isolated `/tmp/` testing procedures, manual CLI + Web E2E, Playwright and agent-browser execution (historical: `agent-browser` retired in 2.2.23), and multi-client delegation parity.

### 27.1 Upstream Pinned Revisions & Attribution Matrix

| Skill Family | Upstream Repository | Pinned Commit SHA | Tag / Version | License | Target Ninja Agent(s) | Verification Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **taste-skill** | `https://github.com/leonxlnx/taste-skill` | `12af471` | `v2.1.5` | MIT | `@jonin` (`src/templates/skills/jonin-skill/references/taste-skill-frontend-expert.md`) | `PASS` (inspected & verified) |
| **anti-slop** | `https://github.com/miqdadbadjuber/anti-slop` | `3005235` | `3.2.24` | MIT | `@genin`, `@chunin`, `@anbu`, `@jonin`, `@akatsuki` (`src/templates/skills/antislop*`, `kage-skill/references/`) | `PASS` (inspected & verified) |

### 27.2 Official Subagent Full Parity Architecture

- **Manifest-Driven Tool Parity**: `src/mcp/memory_subagent_runner.ts:buildSubagentMcpBlock` dynamically loads canonical tools from `src/mcp_tool_manifest.json`, granting official ninja subagents (`@genin`, `@chunin`, `@anbu`, `@jonin`, `@akatsuki`) complete tool parity with the main agent (all 55 canonical Konoha tools, including the `code_search` / `code_symbol` / `code_impact` code-intelligence set, plus Aislop MCP `aislop_scan`/`aislop_why`/`aislop_fix`).
- **Role Boundaries & Hard Safety Mandates**:
  - `@genin` & `@kage`: Read-only enforcement; forbidden from calling `aislop_fix` or modifying code.
  - `@akatsuki`: Authorized security operations, penetration testing in sandboxes, and blue-team defensive verification; missing/ambiguous authorization fails closed.
  - `@jonin`: Frontend UI engineering and taste-skill design-match workflows.
  - `@anbu`: Backend, DevOps, infrastructure deployment, and QA automation.
  - `@chunin`: External web research with numbered citations.
  - `@tokubetsu-jonin`: Publication-grade office document generation (DOCX, XLSX, PPTX, PDF, SVG).
  - Safety mandates across all subagents: Never run destructive commands (`rm -rf`, `DROP`, `git reset`), never view `.env*`, never `git push` or `npm publish`.
- **8-Client Integration Parity**: `@akatsuki` registered across all 8 clients: `src/mcp_clients/claude_code.ts`, `src/codex_manager.ts`, `src/antigravity_manager.ts`, `src/cursor_bootstrap.ts`, `src/mcp/client_detection.ts`, `src/hook-base.ts`, and `src/telegram/poller.ts`.

### 27.3 Repeatable Isolated Test Procedure (Container Sandbox)

The default gate runs install, lint, the full suite, and the fresh-install smoke inside a
container; the host working tree, `$HOME`, and `/tmp` are untouched.

```bash
pnpm test:sandbox              # install + lint + full suite + smoke
pnpm test:sandbox -- --lint    # fast path
pnpm test:sandbox -- --no-build
```

The repo is bind-mounted read-only at `/src` and copied to `/work` inside the container, so
`node_modules` is reinstalled from the lockfile and never shared with the host. Details and
the volume reset commands: [Container sandbox](CI.md#container-sandbox-rule-12).

#### Host fallback (no Docker)

The host fallback is for machines without Docker; it is not the default gate.

```bash
# 1. Scaffolding isolated sandbox environment
export RUN_ID=$(date +%Y%m%d_%H%M%S)
export QA_SANDBOX="/tmp/konoha-qa-2215-${RUN_ID}"
mkdir -p "${QA_SANDBOX}/fakehome"
export HOME="${QA_SANDBOX}/fakehome"
export KONOHA_TEST_SANDBOX=1
export PORT=1415

# 2) Manual CLI Verification Sweep
rtk node bin/cli.ts status --json
rtk node bin/cli.ts doctor
rtk node bin/cli.ts version
rtk node bin/cli.ts savings
rtk node bin/cli.ts init --yes
rtk node bin/cli.ts migrate --skip-embeddings
rtk node bin/cli.ts skill list
rtk node bin/cli.ts agent list
rtk node bin/cli.ts akatsuki status

# 3. Web UI & Browser E2E Execution
export KONOHA_BOOTSTRAP_PASSWORD="konohagakure"
rtk node src/web_server.ts --port=${PORT} &
WEB_PID=$!
sleep 2

# Run Playwright automated suites
npx playwright test tests/e2e/auth_login.spec.ts tests/e2e/routes_load.spec.ts
# Codify and re-run the recorded flows
npx playwright test tests/e2e/theme_picker_flow.spec.ts tests/e2e/routes_load.spec.ts

kill $WEB_PID
```

### 27.4 Verification Evidence & Audit Gates

| Verification Gate | Command / Target | Observed Result | Status |
| :--- | :--- | :--- | :--- |
| **1. Upstream Pins & Licenses** | Git commit SHA & license inspection | Pinned `taste-skill@12af471` (MIT) & `anti-slop@3005235` (MIT); attribution updated in `README.md` Credits | `PASS` (verified) |
| **2. Subagent Tool Parity** | `src/mcp/memory_subagent_runner.ts` | Full manifest-driven catalog parity; role boundaries enforced; `@akatsuki` active across all 8 clients | `PASS` (verified) |
| **3. Isolated CLI Sweep** | `/tmp/konoha-qa-2215` sandbox | `status`, `doctor`, `version` (2.2.15), `init`, `migrate`, `akatsuki` clean exit 0 | `PASS` (verified) |
| **4. Web UI & Playwright** | `apps/web` port 1414 / 1415 | Bootstrap login (`konohagakure`), mandatory password change, 17 routes verified via Playwright & agent-browser (historical: `agent-browser` retired in 2.2.23) | `PASS` (verified) |
| **5. AI Slop Scanner** | `rtk npx aislop scan --changes` | 100/100 Healthy · 0 errors · 0 warnings · 0 fixable | `PASS` (verified) |
| **6. Dependency Audit Posture** | `rtk pnpm audit` | 0 high, 0 critical (1 pre-existing low `deepmerge` in dev-tooling); zero new production dependencies | `PASS` (verified) |
| **7. Multi-Client Contract Parity** | `rtk node tests/test_version_consistency.ts` | 20/20 managed targets synchronized to v2.2.15 | `PASS` (verified) |
| **8. Default Password** | `packages/kernel/src/auth.ts` & tests | `konohagakure` preserved (seed `a29ub2hhZ2FrdXJl`) | `PASS` (verified) |
| **9. ADHD Skill Wiring (6 agents)** | `rtk node tests/test_i_have_adhd_skill.ts` | 6/6 agents (genin, chunin, jonin, anbu, tokubetsu-jonin, akatsuki); byte-identical refs in template + mirror trees; sannin/kage excluded | `PASS` (verified 2026-10-30) |
| **10. SQLite Soul Provenance** | `rtk node tests/test_soul_skill_provenance.ts` | 9/9 ninja souls (roster derived from `packages/kernel/src/canonical_agents.ts`) `source=sqlite` on fresh DB with zero setup; Akatsuki security-verdict directive from SQLite | `PASS` (verified 2026-11-04) |
| **11. SQLite Skill Provenance** | `get_skill` / `use_skills` payloads | DB rows report `sqlite_fts5`, mirror fallback explicit, contract row `runtime_contract`; both paths preserved | `PASS` (verified 2026-10-30) |
| **12. Full-Repo Aislop Gate** | `rtk npx aislop . -d` | 100/100 Healthy · 0 errors · 0 warnings · 7.5s; only Knip `info` (optional unused-code check, no config adopted) — **superseded:** a full-repo scan now reports 99 with the one accepted `security/vulnerable-dependency` for `picomatch` (`docs/SECURITY.md`, Section 9.1), and Knip is configured by `knip.jsonc` | `PASS` (verified 2026-10-30) |
| **13. Socket CLI Security Scan** | `rtk socket scan create --read-only .` & `socket cdxgen` | 4 manifest files verified against Socket API, CycloneDX SBOM generated (`socket cdxgen`), 0 CVE alerts | `PASS` (verified 2026-10-31) |
| **14. Single Boundary Header Invariant** | `src/mcp/memory_subagent_runner.ts` | Single `### Strict Tool Boundaries` header (zero duplicates); role-conditional `aislop_fix` (jonin/anbu only, genin/kage read-only) verified | `PASS` (verified 2026-10-31) |
| **15. Mandatory Framework Scripts** | `rtk pnpm run check`, `lint`, `build` | 451 JS files linted (0 errors, 0 warnings); 42 SvelteKit files checked (0 errors, 0 warnings); production build clean | `PASS` (verified 2026-10-31) |
| **16. Isolated /tmp Sandbox Sweep** | `/tmp/konoha-qa-2215-*` isolated HOME | Full CLI suite: `version` (2.2.15), `status`, `doctor`, `init`, `migrate` (16 skills, 1032 entries), `akatsuki status` clean exit 0 | `PASS` (verified 2026-10-31) |
| **17. Windows 11 Child Process & DEP0190** | `packages/kernel/src/platform_utils.ts`, `bin/commands/savings.ts` | Direct PE executable execution (`shell: false`); safe stringified `.cmd` dispatch; zero `DEP0190` warnings; zero `cmd.exe ETIMEDOUT` on fresh installs | `PASS` (verified 2026-10-31) |
| **20. Code File Budget & Zero Slop** | All modified `.js`, `.ts`, `.svelte` files | Strictly `<= 700` lines per source file (`Context.svelte` 700 lines, `Docs.svelte` 664 lines; `README.md` exempt); 0 numbered slop comments | `PASS` (verified 2026-10-31) |
| **18. Node.js >=24.0.0 Minimum Engine** | `package.json`, `init.js`, `doctor.js` | Minimum Node.js >=24.0.0 enforced across root and `apps/web`; Socket CLI vulnerability score 100/100, 0 production CVEs | `PASS` (verified 2026-10-31) |
| **19. Web UI Playwright & agent-browser** (pre-2.2.23 record) | `tests/e2e/web_ui_e2e.spec.ts` | Playwright E2E suite passed; agent-browser 0.27.0 automated navigation, title, and snapshot passed; 26 SQLite FTS5 docs verified | `PASS` (verified 2026-10-31) |


---

## Section 28: v2.2.15 SDLC Structured Delegation Cutover, Parallel Fan-Out & Full Test Audit

Authoritative verification matrix for the Konoha v2.2.15 SDLC runner cutover: structured in-memory delegation payload contracts, planner-marked parallel multi-agent fan-out and barrier, bounded subagent prompt ceilings (< 8000 bytes), and comprehensive 184 test suite audit.

### 28.1 SDLC Structured Delegation Architecture & Parallel Fan-Out
- **Structured Payload Contract**: Cut over SDLC runner from disk scratch reading (`findings.md`, `plan.md`) to structured in-memory state (`status.plan`, `status.findings`, `status.exploration_evidence`), with bounded 500-char in-memory summary emission in planning and execution phases.
- **Planner-Marked Parallel Fan-Out**: Sannin planning phase detects parallel task slices marked with trailing `parallel_group:<id>` tokens, dispatching concurrent slices up to a cap of 8 with barrier synchronization across `completed_dispatches`.
- **Authoritative Two-Gate Verification**:
  - Gate 1 (`pending_plan_approval`): Authoritative plan approval gate; cannot be bypassed; supports compact-approve or reject-and-regenerate.
  - Gate 2 (`pending_human_signoff`): Authoritative delivery sign-off gate; requires 100/100 anti-slop score and zero findings; dispatches bounded remediation loop to Anbu (general) or Jonin (UI) on failure.
- **Subagent Prompt Ceiling**: Bounded prompt assembly (< 8000 bytes) verified across `tests/test_auto_compaction.ts` and `tests/test_flow_bounded_skills.ts` with deterministic prefix caching and compact MCP blocks.

### 28.2 Verification Evidence & Audit Gates

| Verification Gate | Command / Target | Observed Result | Status |
| :--- | :--- | :--- | :--- |
| **1. Structured SDLC Cutover** | `src/mcp/workflow_runner.ts`, `workflow_completion.js`, `sdlc_manager.js` | In-memory `status.plan` & `status.findings` used; scratch disk reading eliminated; dispatch status `in_progress` prevents Gate 2 premature bypass | `PASS` (verified 2026-11-01) |
| **2. Parallel Group Fan-Out & Barrier** | `tests/test_langgraph_parallel_and_konoha.ts` | Trailing `parallel_group:<id>` tokens parsed; multi-agent fan-out and barrier on `completed_dispatches` verified | `PASS` (verified 2026-11-01) |
| **3. Bounded Prompt Ceilings (<8000 bytes)** | `tests/test_auto_compaction.ts`, `tests/test_flow_bounded_skills.ts` | Turn 1 & Turn 2 prompts strictly < 8000 bytes; subagent prompt overhead trimmed while preserving prefix determinism | `PASS` (verified 2026-11-01) |
| **4. Full 184 JS Test Suite Audit** | `tests/run_all.ts` (all 184 test suites) | Executed full 184 test suites via 4-shard parallel runner with clean golden-seed isolation; 184 passed, 0 failed (Shard 1: 46/46, Shard 2: 46/46, Shard 3: 46/46, Shard 4: 46/46) | `PASS` (184/184 verified 2026-11-01) |
| **5. Web UI Playwright E2E Suite** | `npx playwright test -c apps/web/playwright.config.ts` | All E2E test specs passed (auth_login, routes_load, theme_picker_flow, akatsuki_tools_flow, alerts_and_dialogs, detector_flow, hybrid_search) | `PASS` (verified 2026-11-01) |
| **6. Zero-AI-Slop & Linter Gate** | `rtk npx aislop scan --changes` & `rtk node scripts/lint.ts` | 100/100 Healthy · 0 errors · 0 warnings · 0 fixable; 452 files linted cleanly | `PASS` (verified 2026-11-01) |
| **7. Architecture Diagram & Asset Sync** | `tests/test_diagram_sync.ts`, `tests/test_documentation_diagrams.ts`, `tests/test_all_assets_webp.ts` | All 36 Draw.io pages (18 per file), Mermaid companions, and 33 Animated WebP assets verified with 0 collisions | `PASS` (verified 2026-11-01; counts re-verified 2026-11-10) |
| **8. Code File Budget & Zero Slop** | All modified source files | Strictly <= 700 lines per source file; zero numbered slop comments (`// 1.`, `## 1.`) | `PASS` (verified 2026-11-01) |

---

## Section 29: Deep QA Verification, Platform Hardening & Release Preparation (v2.2.16)

Authoritative verification matrix for the Konoha v2.2.16 Deep QA Pass: runtime platform hardening, test isolation protocols, MCP stdio integrity, and release preparation.

### 29.1 Platform Hardening & Test Isolation Architecture

- **Pure Node.js Runtime Enforcement**: Removed dead Python helpers (`spawnPythonSync`, `spawnPython`) from `packages/kernel/src/platform_utils.ts`, keeping `detectPythonOrDefault` for legacy client installs.
- **Playwright Port Conflict Resolution**: Configured `apps/web/playwright.config.ts` with `reuseExistingServer: !process.env.CI` to avoid port 4173 collisions locally.
- **Database Test Isolation Standard**: Tests use isolated SQLite paths (`KONOHA_DB_PATH=/tmp/konoha_qa_test.db`) and isolated homes (`HOME=/tmp/konoha-qa-isolated`).
- **MCP Stdio Stream Integrity**: Cleaned stray `console.log` calls in `src/skill_manager.ts` and `packages/domain/src/migrate_helpers.ts` so JSON-RPC stdout framing stays clean.
- **Code Hygiene & Comment Standards**: Removed numbered slop comments (`// 1.`, `// 2.`) across UI components and utility scripts per Rule 18. Clean code.

### 29.2 Verification Evidence & Audit Gates

| Verification Gate | Command / Target | Observed Result | Status |
| :--- | :--- | :--- | :--- |
| **1 — Dead Subprocess Removal** | `packages/kernel/src/platform_utils.ts` | `spawnPythonSync` and `spawnPython` removed; `detectPythonOrDefault` preserved; file loads cleanly with 0 errors | `PASS` (verified 2026-11-01) |
| **2 — Playwright Port Handling** | `apps/web/playwright.config.ts` | `reuseExistingServer: !process.env.CI` configured; prevents port 4173 collisions on local preview | `PASS` (verified 2026-11-01) |
| **3 — Stdout MCP Stream Protection** | `src/skill_manager.ts`, `packages/domain/src/migrate_helpers.ts` | Stray `console.log` redirected to stderr; JSON-RPC stdout stream protected from non-protocol pollution | `PASS` (verified 2026-11-01) |
| **4 — Numbered Slop Comments** | `ThemeSwitcher.svelte`, `lint.js`, `verify_provider_cache.js` | Numbered step comments cleaned; descriptive functional headers applied | `PASS` (verified 2026-11-01) |
| **5 — Docs Currency Verification** | `tests/test_docs_currency_and_ai_detector.ts` | Verified all documentation, local links, 49 canonical MCP tools, and compliance reports currency | `PASS` (verified 2026-11-01) |
| **6 — Default Password Preservation** | `packages/kernel/src/auth.ts` | `konohagakure` bootstrap passphrase preserved (base64 seed `a29ub2hhZ2FrdXJl`) | `PASS` (verified 2026-11-01) |
| **7 — Multi-Client Contract Parity** | `.agents/AGENTS.md`, `package.json`, `src/agent_contract.ts` | Synchronized to v2.2.15 across all configuration files and client templates | `PASS` (verified 2026-11-01) |


---

## Section 30: LangGraph.js Production Orchestration & State-Machine Verification (v2.2.23)

Authoritative verification matrix for the Konoha v2.2.18 LangGraph.js production activation, per-turn token budget governor, fault isolation with error edge routing, and multi-workflow state-machine guarantees.

### 30.1 Production Orchestration Architecture & Safety Invariants
- **LangGraph.js Production Activation**: Bypassed legacy procedural execution on the asynchronous MCP route `sannin` via `_dispatchWorkflowGraphAsync()`. Gate choices and halted-turn resumptions arrive through `sannin` itself — the manifest exposes no separate gate tool.
- **Fail-Closed Fallback Guard**: Uncaught exceptions or schema mismatches in LangGraph execution automatically log diagnostic errors and fallback to legacy procedural execution without crashing host MCP servers.
- **Node-Level Fault Isolation**: Every node is guarded by `wrapGuardedNode()` connecting to the global `workflow` circuit breaker (`packages/kernel/src/circuit_breaker.ts`). Unhandled exceptions trip the breaker and route conditionally via `node_error` to `__end__`.
- **Per-Turn Token Budget Governor**: Implemented strict per-turn execution semantics (`turnTokensUsed` resets to 0 at each agent turn; cumulative `tokensUsed` preserved for telemetry). Enforces allowed ceilings `{8192, 16384, 32768, 65536}` with upward clamping.
- **Document Phase Restoration**: Restored the missing `document` phase in the workflow state graph; dispatches `@tokubetsu-jonin` for technical runbooks and cover directives before transitioning to review.
- **Kage Reviewer Gate Binding**: Actively evaluates Zero-AI-Slop gate and SQLite task evidence during `reviewNode`. Supported optional `auto_signoff` flag for autonomous completion when confidence score >= 98% and findings == 0.
- **Lazy Dispatch Contract Payload**: Enriched agent dispatch JSON with `skills`, `skill_directive`, `tool_block` (`buildSubagentMcpBlock()`), `turn_budget`, and `todo`.
- **Parallel Workstream & Pentest Security Routing**: Fixed parallel domain detection in `todoNode` (`detectParallelWorkstreams()`) and routed pentest security audit tasks directly to `@akatsuki` in isolated lab environments.

### 30.2 Verification Evidence & Audit Gates

| Verification Gate | Command / Target | Observed Result | Status |
| :--- | :--- | :--- | :--- |
| **1 — LangGraph Production Activation** | `tests/test_langgraph_v2217.ts` (Test 6) | `executeTool('sannin')` successfully runs LangGraph state machine with valid JSON output | `PASS` (verified 2026-11-01) |
| **2 — Per-Turn Budget Normalization** | `tests/test_langgraph_v2217.ts` (Test 1) | Allowed ceilings `{8192, 16384, 32768, 65536}` enforced with upward clamping | `PASS` (verified 2026-11-01) |
| **3 — Error Edge & Circuit Breaker Fault Isolation** | `tests/test_langgraph_v2217.ts` (Test 2) | Unhandled node failure caught by `node_guard`, routes to `node_error`, breaker trips | `PASS` (verified 2026-11-01) |
| **4 — Document Phase Restoration** | `tests/test_langgraph_v2217.ts` (Test 3) | Tasks completion transitions to `document` phase, dispatches `@tokubetsu-jonin`, advances to review | `PASS` (verified 2026-11-01) |
| **5 — Optional Gate 2 Auto-Signoff** | `tests/test_langgraph_v2217.ts` (Test 4) | `autoSignoff: true` bypasses interactive Gate 2 when confidence >= 98% and findings == 0 | `PASS` (verified 2026-11-01) |
| **6 — Pentest Routing to Akatsuki** | `tests/test_langgraph_v2217.ts` (Test 5) | Security/pentest prompt classified as `intent: 'pentest'` and assigned to `@akatsuki` | `PASS` (verified 2026-11-01) |
| **7 — Core LangGraph Suite** | `tests/test_langgraph_workflow.ts` | 8/8 tests passed (Checkpointer CRUD, Fast-Track, PLAN->BRIEF->TODO, Budget halt/resume, CB 7-cycle cap, HITL Gate 1, Zero-overlap threads, Sannin facade) | `PASS` (verified 2026-11-01) |
| **8 — Procedural Workflow Regression** | `tests/test_workflow_gates.ts`, `test_workflow_loop.js` | All 21 gate and loop tests passed cleanly (100% backward compatibility) | `PASS` (verified 2026-11-01) |


---

## Section 31: LangGraph.js Turn-Budget Resumption & Orchestration Correctness Amendment (v2.2.18 Amendment)

Authoritative verification matrix for the Konoha v2.2.18 turn-scoped token budget governor, non-wedging resumption protocol, single-owner token metering, fail-closed routing, and deterministic pure-JS tokenizer.

### 31.1 Turn-Scoped Invariants & Architecture Guarantees
- **Turn-Scoped Budget Execution**: Per-turn token ceiling halts the active agent turn at `node_budget_exceeded`, recording `resume_node` in SQLite checkpoint state rather than terminating the workflow.
- **Monotonic Progression**: Resuming turn dispatches directly via allowlisted `entryRouter` to `resumeNode`, provably bypassing already completed node prefixes.
- **Caller Overhead Elimination**: Continuation turns require zero prior-turn argument re-supply; persisted ceilings (e.g. 16k, 32k, 64k) survive across turns.
- **Fail-Closed Router Defenses**: Tripped circuit breakers route conditionally to `node_error` (never `node_complete`); unknown or unhandled review verdicts route to remediation/error.
- **Single-Owner Token Metering**: Unified in `finalizeNodeResult()` (`src/mcp/langgraph/budget.ts`), eliminating divergent token estimation and ambiguous zero-delta resets.
- **Deterministic Pure-JS Tokenizer**: Replaced child-process Python tiktoken forks with pure-JS `gpt-tokenizer` (`cl100k_base`), guaranteeing 0.00% divergence against golden corpus.
- **Runtime & Contract Truthfulness**: Aligned verified Node floor to `>=24.0.0` (`node:sqlite` unflagged); implemented canonical `konoha config` CLI command; locked canonical surface at 55 tools with 2 deprecated aliases.

### 31.2 Verification Evidence & Acceptance Matrix

| Acceptance Criterion | Verification Target | Observed Result | Status |
| :--- | :--- | :--- | :--- |
| **1. Budget Halts Turn Not Workflow** | `tests/test_langgraph_budget_resume.ts` (S1) | Returns `status: 'paused_budget_exceeded'`, `workflow_complete: false`, valid `resume_node` | `PASS` (verified 2026-11-02) |
| **2. Exact-Node Resumption** | `tests/test_langgraph_budget_resume.ts` (S2) | Turn 2 begins at `resume_node`; Turn 1 prefix (`node_classify`) is not re-executed | `PASS` (verified 2026-11-02) |
| **3. No Caller Resupply Required** | `tests/test_langgraph_budget_resume.ts` (S3) | Turn 2 invoked with only `{taskDir, threadId}` resumes and advances without `token_budget` | `PASS` (verified 2026-11-02) |
| **4. Persisted Ceiling Preservation** | `tests/test_langgraph_budget_resume.ts` (S4) | Workflow started at 32,768 retains 32,768 ceiling on continuation (does not revert to 8,192) | `PASS` (verified 2026-11-02) |
| **5. Monotonic Multi-Turn Termination** | `tests/test_langgraph_budget_resume.ts` (S5) | Multi-turn loop with tiny budget advances monotonically and terminates cleanly (never wedges) | `PASS` (verified 2026-11-02) |
| **6. HITL Gate Node Resumption** | `tests/test_langgraph_budget_resume.ts` (S6) | Gate 1 pause resumes at `node_plan`, applies choice, and completes workflow | `PASS` (verified 2026-11-02) |
| **7. Error Node Retry** | `tests/test_langgraph_budget_resume.ts` (S7) | Injected node error ends at `node_error` with `resume_node` set to failed node for retry | `PASS` (verified 2026-11-02) |
| **8. Circuit Breaker Fails Closed** | `tests/test_langgraph_budget_resume.ts` (S8) | 3 consecutive failures trip breaker to `OPEN`; routes to error, never `node_complete` | `PASS` (verified 2026-11-02) |
| **9. Breaker Thread Isolation** | `tests/test_langgraph_budget_resume.ts` (S9) | Failures in thread A do not open circuit breaker for thread B (`workflow:${threadId}`) | `PASS` (verified 2026-11-02) |
| **10. Unknown Verdict Fails Closed** | `tests/test_langgraph_budget_resume.ts` (S10) | Unhandled review verdict routes to remediation/error; never falsely reports complete | `PASS` (verified 2026-11-02) |
| **11. Deterministic Token Metering** | `tests/test_token_sampler.ts` | Exact 0.00% parity vs golden corpus; 0 child processes spawned; ~0.04 ms/call | `PASS` (verified 2026-11-02) |
| **12. Non-Empty Node Updates** | `tests/test_langgraph_budget_resume.ts` (S12) | Every node returns a valid dictionary; `graph.invoke` never resolves to `undefined` | `PASS` (verified 2026-11-02) |
| **13. Forward-Only Execution Trace** | `tests/test_langgraph_budget_resume.ts` (S13) | Concatenated trace proves zero duplicate completed nodes and strict forward progression | `PASS` (verified 2026-11-02) |
| **14. Canonical CLI Config Command** | `tests/test_cli_surface.ts` | `konoha config` (`list`, `get`, `set`, `unset`) verified with allowlist and atomic writes; `get` prints `value<TAB>[default\|user]` and `--json` returns `{key, value, source}`, including the code-backed defaults in `bin/lib/config_defaults.ts` (71 keys as of 2.2.20) | `PASS` (verified 2026-11-02; provenance added 2.2.20) |
| **15. Deprecated Manifest Aliases** | `tests/test_canonical_api_sync.ts` | 47 canonical + 2 deprecated = 49 manifest tools verified with structured deprecation notices | `PASS` (verified 2026-11-02) |

---

## Section 32: Yamanaka 3D Runtime Dependency Linking, Live Staging Hot-Reload & 12-Hour Token Rotation (v2.2.23)

> **Historical verification archive (recorded 2026-11-03 to 2026-11-09 across v2.2.18–v2.2.19 and carried into the v2.2.23 log).** Every row below is release-point evidence against those prior builds, not a live v2.2.28 check; see Section 46 and Section 43 row 13 for current v2.2.28 verification.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Dynamic Runtime Dependency Linking** | `bin/lib/runtime_install.ts` (`ensureRuntimeDependencies`) + `src/deploy_installer.ts` (`installRuntimeDependencies`) | Every `package.json` dependency (including `three`, `manifold-3d`) is resolved by `readDeclaredDependencies`; missing packages are copied dereferenced from repo `node_modules` into an existing `~/.konoha/node_modules` before any package-manager fallback | `PASS` (verified 2026-11-03) |
| **2. Deployed `scene_builder` Module Resolution** | `node -e "require('~/.konoha/src/mcp/three_asset/scene_builder')"` | `Cannot find module 'three'` eliminated; `buildSceneFromSpec` exports a function from the deployed runtime | `PASS` (verified 2026-11-03) |
| **3. Resilient `dep_loader` Fallback** | `src/mcp/three_asset/dep_loader.ts` wired into `scene_builder.js`, `exporter.js`, `image_relief.js`, `svg_extruder.js`, `index.js` | `three`, `three/addons/*`, and `manifold-3d` resolve across runtime, repo, and `apps/web` node_modules roots | `PASS` (verified 2026-11-03) |
| **4. `base_mesh_ready` Live Event** | `tests/test_yamanaka_langgraph_pipeline.ts` | `nodeBuildBaseMesh` atomically publishes `intermediate/live_step.glb` and emits `base_mesh_ready` with `live_glb_ready: true`; 6 `blender_agent_action` events still stream | `PASS` (verified 2026-11-03) |
| **5. Immediate Staging GLB Request** | Live `POST /api/v1/3d/generate` then instant `GET /api/v1/3d/staging/<jobId>/live.glb` | `HTTP 200` with `glTF` magic bytes; previously `404 Not Found` | `PASS` (verified 2026-11-03) |
| **6. Post-Promotion Staging Fallback** | Same `live.glb` URL fetched after `staging_cleaned = 1` | `HTTP 200` served from the promoted `asset_files.primary_glb` row; no `404` after staging cleanup | `PASS` (verified 2026-11-03) |
| **7. Proxy/In-Flight Wait** | `_handleLiveStagingGlb` + `awaitLiveStagingGlb` | Requests arriving before `base.glb` exists poll active job stages (150 ms, 15 s cap) and return `200` instead of `404` | `PASS` (verified 2026-11-03) |
| **8. SSE-Gated Viewport Loading** | `apps/web/src/lib/features/studio3d/Model3DDesign.svelte` | `currentGlbUrl` is assigned only on `base_mesh_ready`, `blender_agent_action`, or `job_completed`; never on `202 Accepted` | `PASS` (verified in `tests/e2e/yamanaka_3d_studio.spec.ts`) |
| **9. Authenticated ArrayBuffer GLB Load** | `apps/web/src/lib/features/studio3d/ThreeViewport.svelte` | `.glb` fetched with `X-Konoha-Web-Token` + `credentials: 'same-origin'`, parsed via `GLTFLoader.parse`; `$effect` tracks both `glbUrl` and `liveKey`; orbit camera preserved during hot-reload | `PASS` (verified in Playwright + `svelte-check` 0 errors) |
| **10. GPU Force with CPU Fallback** | Live generation with `requested_compute_mode: 'gpu'` | Job completes with `effective_compute_mode: 'gpu'` and documented fallback reason when hardware is absent | `PASS` (verified 2026-11-03) |
| **11. 12-Hour Token Rotation** | `src/web_server.ts` (`resolveOrRotateTokenState`) + `packages/kernel/src/auth.ts` (`DEFAULT_SESSION_TTL_MS`) | Session token auto-rotates every `43,200,000` ms (env-overridable via `KONOHA_WEB_TOKEN_TTL_MS`); new token persisted to `~/.konoha/web_token` (`0o600`) | `PASS` (verified 2026-11-03) |
| **12. Grace Window Validation** | Rotation harness + `tests/test_yamanaka_web_api.ts` | Previous token remains valid only inside the 5-minute grace window (`KONOHA_WEB_TOKEN_GRACE_MS`); expired grace token rejected with `403` | `PASS` (verified 2026-11-03) |
| **13. `/api/v1/csrf` Rotation Contract** | `GET /api/v1/csrf` | Returns `token`, `rotated_at`, `expires_at`, `ttl_ms: 43200000`, and sets `konoha-web-token` cookie with matching `Max-Age` | `PASS` (verified 2026-11-03) |
| **14. Client Auto-Refresh** | `apps/web/src/lib/api.ts` (`ensureValidToken`) | Refreshes 60 s before expiry; attaches `X-Konoha-Web-Token` to all requests; retries once on `401`/`403` | `PASS` (verified via `svelte-check` + build) |
| **15. Dynamic UI Catalogs (Zero Hardcoding)** | `GET /api/v1/3d/setup/models` → `catalogs` | `archetypes` (16), `profiles` (5), `quality_levels` (4) plus `quality_presets` (9 ids = 4 levels + 5 legacy aliases), `compute_modes` (3) are sourced from `spec_schema.js`, `style_profile.js`, `compute_selector.js`; no hardcoded lists remain in `Model3DDesign.svelte` | `PASS` (verified on live daemon `:1404`) |
| **16. Zero-Slop Comment Cleanup** | `grep -rE '^\s*//\s*[0-9]+\.'` | No numbered step comments remain in `src/mcp/three_asset/`, `src/workflow/yamanaka/`, `src/web/controllers/`, or the 3D Svelte components | `PASS` (verified 2026-11-03) |
| **17. `npx aislop` Gate** | `npx aislop scan src/mcp/three_asset`, `src/workflow/yamanaka`, `src/web` | 0 errors across all three trees | `PASS` (verified 2026-11-03) |
| **18. Isolated Fresh Install** | `/tmp/konoha-iso` with isolated `HOME` + `konoha init --yes` | Six `STRICT` 3D tables created, `20261103_001_yamanaka_3d_canonical` applied, `three`/`manifold-3d` present, deployed `scene_builder` loads | `PASS` (verified 2026-11-03) |
| **19. Upgrade Path Re-Linking** | Delete `three`/`manifold-3d` from an existing isolated `~/.konoha/node_modules`, re-run install | Missing dependencies are re-linked on the next runtime install without a full reinstall | `PASS` (verified 2026-11-03) |
| **20. Playwright 3D Studio E2E** | `npx playwright test yamanaka_3d_studio` | Setup and Maker routes render, live generation promotes an asset, canvas visible, no `Cannot find module` or `404` console output | `PASS` (2/2, verified 2026-11-03) |
| **21. Version Consistency (historical v2.2.18 snapshot)** | `tests/test_version_consistency.ts` + `tests/test_docs_currency_and_ai_detector.ts` | Historical v2.2.18 record: 19/19 managed files at `2.2.18`; docs currency clean (superseded at v2.2.28 by 25 managed files / 33 claims in Section 43 row 13) | `PASS` (historical record, verified 2026-11-04) |
| **22. Four-Level Quality Ladder** | `src/mcp/three_asset/quality_levels.ts` + `tests/test_quality_levels.ts` | `low` / `normal` / `high` / `ultra` (3,000 / 12,000 / 35,000 / 85,000 poly budgets) drive `scene_builder.resolveSegments` directly; deterministic fixture measures 7,448 → 29,150 → 85,690 → 155,904 triangles (20.9× low → ultra, strictly monotonic), and `generate3DAsset` exports 17,232 → 66,368 → 191,148 → 348,204 triangles (20.2× low → ultra) through the full GLB export path; legacy `draft` / `standard` / `medium` / `max` / `maximum` still resolve | `PASS` (16/16 assertions, verified 2026-11-04) |
| **23. Quality Preset Validation** | `POST /api/v1/3d/generate` with `quality_preset` | A canonical level or legacy alias returns `202` with the resolved `quality_preset` + `target_polycount` forwarded into the Yamanaka graph; an unknown value returns `400` with `allowed_quality_levels` **before** any job id is issued | `PASS` (verified 2026-11-04) |
| **24. Recent 3D Pagination & Lazy Load** | `GET /api/v1/3d/assets?limit=6&offset=…` + `apps/web/src/lib/features/studio3d/RecentAssetsCard.svelte` | Server-side `limit` / `offset` returns `{ assets, total, limit, offset }`; card renders at most 6 assets, exposes `Page n / N` computed from `total`, Prev/Next fetch a single page on demand, previews use `loading="lazy"`, and the card equalises height with the Generative Parameters card via `h-full` on both grid columns | `PASS` (build + unit verified 2026-11-04) |
| **25. Quality Ladder Migration** | `src/mcp/three_asset/db_3d_schema.ts` → `applyQualityLadderMigration` (id `20261104_001_quality_level_ladder`) | The shipped `20261103_001_yamanaka_3d_canonical` DDL stays untouched (checksum guard); a legacy DB staged from the narrow `quality_preset` CHECK upgrades in place — `generation_jobs` / `assets` accept `low` / `normal` / `high` / `ultra` plus every legacy alias, existing `draft` rows survive, custom indexes and autoindexes are identical before and after, `PRAGMA foreign_key_check` returns 0 violations, `PRAGMA integrity_check` returns `ok`, a second boot is a no-op, and no staging tables are left behind | `PASS` (upgrade probe, verified 2026-11-04) |



| **26 — Split Repair Budgets** | `routePreValidation` / `routePostValidation` in `src/workflow/yamanaka/graph.ts` | The DSL gate and the post-Blender gate each hold their own `MAX_YAMANAKA_REPAIR_ATTEMPTS` budget: exhausting `repairAttempts` still leaves `postRepairAttempts` routing `repair`, and only an exhausted post-gate counter routes `promote` | `PASS` (asserted in `tests/test_yamanaka_langgraph_pipeline.ts`, verified 2026-11-09) |
| **27. Valid-Ordinal Re-Validation** | `nodeValidatePre` / `nodeValidatePost` → `validation_results` | Repeated passes record distinct `(job_id, validation_stage, attempt_number)` rows: three pre-gate passes store `pre_blender_base` 1/2/3, three post-gate passes store `post_blender_final` 1/2/3 even when `repairAttempts` is non-zero | `PASS` (DB probe, verified 2026-11-09) |
| **28. Refine Fork Composition** | `nodeValidatePre` / `nodeRepair` / `nodeValidatePost` with `refineMode: true` | A fork validates and repairs without gaining filler parts or inheriting node rewrites (`4 → 4` nodes, `0` changed) — including the **passing** branch of the pre-gate, which previously returned `applyProfileWithoutPadding`'s output and re-normalised every node; the same spec generated from text still normalises and pads to the profile minimum (`4 → 6`) | `PASS` (DB probe + `tests/test_yamanaka_langgraph_pipeline.ts`, verified 2026-11-09) |
| **29. Built Spec Provenance** | `nodeBuildBaseMesh` → `generation_jobs.dsl_payload_json` | The persisted DSL is written from the spec the mesh was actually built from, after the GLB export validates, so a profile pass during repair cannot leave the asset record describing an unbuilt scene | `PASS` (source + DB probe, verified 2026-11-09) |
| **30. Profile Vocabulary Migration** | `src/mcp/three_asset/profile_vocabulary_migration.ts` → `applyProfileVocabularyMigration` (id `20261109_001_profile_vocabulary`) | The shipped `20261103_001_yamanaka_3d_canonical` DDL stays untouched (checksum guard); the `profile` CHECK on `generation_jobs` / `assets` widens in place to accept `production_pbr` while retaining `enterprise_pbr`, existing rows including legacy `enterprise_pbr` survive the rebuild, custom indexes and triggers are restored, unknown profiles still fail the CHECK, `PRAGMA foreign_key_check` returns 0 violations, a second boot is a no-op and leaves no staging tables | `PASS` (`tests/test_profile_vocabulary_migration.ts`, 6 test cases, verified 2026-11-09) |



## Section 33: Real LLM Synthesis, Live Blender 5.2.2 LTS Execution & Turnaround Reference Sheets (v2.2.23)

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Dynamic Client Credential Discovery** | `readClientProviderCredentials()` in `src/mcp/three_asset/model_router.ts` | Bearer key and base URL resolve from `KONOHA_9ROUTER_*` env vars, `~/.omp/agent/models.yml`, or `~/.claude/settings.json` (`env.ANTHROPIC_AUTH_TOKEN`); no `9router-local` placeholder is ever sent | `PASS` (verified 2026-11-03) |
| **1b. 9router-Only Routing** | `resolveChatTargets()` / `discoverAll3DModels()` | When 9router is configured it is the only synthesis provider: foreign providers (Adacode/OpenCode/OpenAI/Anthropic) are never targeted, `9router-<model>` prefixes are stripped, and only 9router-owned catalog models are offered | `PASS` (130 deduped models, verified 2026-11-03) |
| **2. Active Model Role Ordering** | `discoverAll3DModels()` / `resolveInherited3DModel()` | `~/.omp/agent/config.yml` `modelRoles` order client models first; provider prefixes and `:effort` suffixes are stripped; provider catalog models are never cross-assigned | `PASS` (verified 2026-11-03) |
| **3. Bridges Parameter Bind** | `resolveBridgeTargets()` SQLite lookup | `SELECT ... FROM bridges WHERE name = ? AND enabled = 1` binds exactly one parameter; bridge targets resolve without a swallowed exception | `PASS` (verified 2026-11-03) |
| **4. JSON + SSE Chunk Parsing** | `sendChatMessage()` + `readChatResponse()` | Both `application/json` responses and `data:` SSE chunk streams are parsed; `onProgress` fires at most every 400 ms with live content/reasoning length | `PASS` (verified 2026-11-03) |
| **5. Real LLM Scene Synthesis** | `generateSceneSpecFromPrompt()` with the Kurama nine-tailed fox prompt | `source = prompt_synthesis`, `model_used` is the active 9router model, `total_tokens > 0`, and `llm_requests_3d` records a real request | `PASS` (17,108 tokens, verified 2026-11-03) |
| **6. Structural JSON Flattening** | `parseDslOrJson()` → `structuralJsonToSpec()` | Nested `nodes[].children` trees with `id`/`position`/material references flatten into a validated flat node list (50 meshes / 9 tails from the live model) | `PASS` (verified 2026-11-03) |
| **7. Archetype Precedence** | `inferArchetypeFromPrompt()` / `resolveEffectiveArchetype()` | Creature terms win over `"Character turnaround"`; `auto`/`application` requests defer to prompt inference; explicit subjects override a conflicting dropdown | `PASS` (verified 2026-11-03) |
| **8. Schema Fidelity** | `validateNode()` / `validateSceneSpec()` | `roundedBox` and `extrude` survive validation; `sheen`, `sheenRoughness`, `sheenColor`, `subsurface` are preserved; `turnaround` metadata is emitted | `PASS` (verified 2026-11-03) |
| **9. Parametric Quadruped Synthesizer** | `synthesizeQuadrupedCreatureSpec()` + `parseTailCount()` | The prompt yields 68 nodes, exactly 9 separated `tail_*` groups grounded with paws at `y ≈ 0` | `PASS` (verified 2026-11-03) |
| **10. Dynamic Blender Detection** | `getBlenderStatus()` / `findInstalledBlenderBinaries()` | Version banner is parsed from `--version` (`Blender 5.2.2 LTS`), no hardcoded `4.5.9` remains | `PASS` (verified 2026-11-03) |
| **11. Real dcc-mcp-blender Probe** | `getDccMcpStatus()` | `bpy` probe reports the actual `dcc_mcp_blender` metadata version (no `or True` short-circuit) | `PASS` (0.2.26 verified 2026-11-03) |
| **12. Real dcc-mcp-blender Install** | `installDccMcpBlender()` | Blender's bundled Python installs `dcc-mcp-blender` into `user_resource('SCRIPTS')/addons/modules` even on a read-only Snap mount | `PASS` (verified 2026-11-03) |
| **13. Real 6-Step Blender Execution** | `executeLiveAgenticBlenderSession()` + `blender_live_worker.py` | Six genuine `bpy` steps run (import, subdivide/bevel, UV, Principled + fur shader, studio lights, export/render) with `elapsed_ms > 0` and matching vertex/triangle deltas | `PASS` (~45 s, verified 2026-11-03) |
| **14. Live Staging Artifacts** | `intermediate/live_step.glb`, `intermediate/live_preview.png`, `preview.png`, `model.glb` | Every step rewrites the hot-reload GLB and the Blender-rendered PNG; the final staging GLB and preview are real files | `PASS` (verified 2026-11-03) |
| **15. 16:9 Turnaround Composite** | `render_turnaround_sheet()` + `composite_turnaround()` | Four orthographic views (front/side/back/top) composite into a 1600×900 sheet using the Blender 5.x `compositing_node_group` API | `PASS` (verified 2026-11-03) |
| **16. Live Staging PNG Route** | `GET /api/v1/3d/staging/:jobId/live.png` | Serves `intermediate/live_preview.png` (or the promoted preview) with `image/png` and no-cache headers | `PASS` (verified 2026-11-03) |
| **17. Persisted Blender Provenance** | `nodeRefineBlender` / `nodePromoteAsset` in `src/workflow/yamanaka/graph.ts` | `refinement_backend`, `blender_version`, `dcc_mcp_version`, and post-Blender vertex/triangle counts persist to `generation_jobs` and `assets` | `PASS` (verified 2026-11-03) |
| **18. 4-View WebGL Turnaround** | `ThreeViewport.svelte` `turnaroundMode` | Renders FRONT / SIDE / BACK / TOP scissor viewports over a neutral studio background with viewport labels | `PASS` (verified 2026-11-03) |
| **19. Auto Archetype in Maker UI** | `Model3DDesign.svelte` | Domain Archetype defaults to `auto`; turnaround prompts switch the viewport to 4-view automatically | `PASS` (verified 2026-11-03) |
| **20. Live Agent Stream Panel** | `Model3DDesign.svelte` | Shows LLM progress, per-step Blender duration/metrics, and the live Blender-rendered frame after each step | `PASS` (verified 2026-11-03) |
| **21. LLM Attempt Telemetry** | `llm_synthesis_attempt` SSE event | Emits provider plus attempt index/total for every candidate model so quota or availability skips are visible in the UI instead of silent | `PASS` (verified 2026-11-03) |
| **22. Provider Usage Token Source** | `nodeSynthesizeDsl` → `record3DLlmRequest` | `token_source` records `provider_usage` whenever the endpoint returns a usage block, falling back to `tokenizer_estimate` | `PASS` (verified 2026-11-03) |
| **23. Orphaned Job Recovery** | `recoverOrphanedJobs()` invoked from `startWebServer()` | Jobs left in an active stage by a previous daemon are marked `failed` with `ORPHANED_JOB_RECOVERED` after 15 minutes; live jobs are untouched | `PASS` (verified 2026-11-03) |
| **24. Repo Lint Gate** | `node scripts/lint.ts` | 518 backend files verified with 0 errors and 0 warnings (no numbered comments) | `PASS` (verified 2026-11-03) |
| **25. Isolated Fresh Install & Upgrade** | `/tmp/konoha-iso` with isolated `HOME` | Six STRICT tables + migration applied, `dcc_mcp_version` column present, `three`/`manifold-3d` linked, worker + creature synthesizer deployed, and removed packages re-linked on the next run | `PASS` (verified 2026-11-03) |

## Section 34: Feedback Remediation, Delegation Repair & Isolated-Install QA (v2.2.23)

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Canonical roster repair** | `src/templates/agents.yaml` parse via `loadAgents()` | Nine agents: sannin, genin, kage, chunin, jonin, anbu, tokubetsu-jonin, akatsuki, yamanaka | PASS |
| **2. Roster parity** | Template YAML vs `~/.agents/agents.yaml` vs DB `agents` vs DB `soul_archetypes` | All four report the identical nine names | PASS |
| **3. Context stack detection** | `GET /api/v1/projects/current` | Reports `SvelteKit` / `Tailwind CSS v4 (@theme directives)` | PASS |
| **4. Savings honesty** | `konoha savings` + `/api/v1/metrics` | Measured baseline (e.g. 10222 KB) or "baseline unavailable"; no constant floor anywhere in `src/`, `bin/`, `apps/web/src/` | PASS |
| **5. GPU telemetry** | `GET /api/v1/system/metrics` | `system.gpu` present with name/vendor/VRAM from `nvidia-smi`, or `available:false` with a reason | PASS |
| **6. Image-to-3D upload** | `POST /api/v1/3d/upload-image` | PNG accepted; text payload returns 415; missing token returns 403 | PASS |
| **7. Text-to-3D (no Blender)** | `runYamanaka3DGraph({ prompt })` | Valid glTF 2.0 GLB plus preview PNG, e.g. 9 meshes / 14124 triangles | PASS |
| **8. Image-to-3D** | `runYamanaka3DGraph({ image_path })` | Spec derived from the image; valid GLB written | PASS |
| **9. Blender-refined generation** | `runYamanaka3DGraph({ enableBlender: true })` | `effective_compute_mode: gpu`, six agent steps, valid GLB | PASS |
| **10. GLB structural validation** | Binary header + JSON chunk parse on all generated assets | `glTF` magic, version 2, declared length matches file size | PASS |
| **11. Antigravity agent deployment** | `getAntigravityStatus().agentsCount` after `ensureAntigravitySetup()` | 9 agents in each of the three target directories (was 0) | PASS |
| **12. Spawn capability scope** | Read `enable_subagent_tools` from every deployed `agent.json` | Only `sannin` is `true`; the other eight are `false` | PASS |
| **13. Discipline contract at dispatch** | `buildDisciplineContract()` inside the real `anbu` prompt | Anti-slop mandate and i-have-adhd rules present inline | PASS |
| **14. Task client attribution** | `createTask()` without an explicit client | Records the detected client (e.g. `pi`) instead of an empty string | PASS |
| **15. Human-gated task safety** | `reconcileStaleTasks()` over aged rows | `pending_plan_approval` untouched; stale `in_progress`/`remediating` still reclaimed; idempotent | PASS |
| **16. Doctor client coverage** | `konoha doctor` (TUI) and `/api/v1/doctor` (Web) | All eight clients plus the 3D rows appear on both surfaces | PASS |
| **17. Help catalog currency** | `konoha help` vs `bin/cli.ts` case list | Every accepted command is documented; no phantom entries | PASS |
| **18. Line-length gate** | `tests/test_line_limits.ts` | No file under `src/`, `bin/`, `apps/web/src/`, `scripts/`, `tests/` exceeds 700 lines | PASS |
| **19. Component scope integrity** | Static scope checker plus live browser modal runs | No extracted component references parent-only identifiers | PASS |
| **20. Modal interactions** | Playwright against an isolated HOME | Add Learning, Create Agent, Create Skill, memory and registry modals all open with zero runtime errors | PASS |
| **21. Reduced-motion usability** | Headless Chromium (reports `prefers-reduced-motion: reduce`) | Entrance animations pin their end state; dialogs stay visible and clickable | PASS |
| **22. aislop gate** | `npx aislop . -d` | 95/100, 0 errors, 0 fixable | PASS |
| **23. Dependency audit** | `pnpm audit --prod` | No known vulnerabilities | PASS |
| **24. Default credential** | Fresh isolated HOME, `authenticate('konohagakure')` | Succeeds and flags `isBootstrap` | PASS |
| **25. Fresh install** | `HOME=/tmp/... konoha init --yes` | Nine agents, nine souls, `cached_tokens`/`input_tokens`/`output_tokens` columns present | PASS |
| **26. Upgrade idempotency** | Re-run `konoha init` on the same HOME | Still nine agents, no duplicates, no soul growth | PASS |
| **27. Backup and recovery** | `backupDatabase()` then reopen the copy | `PRAGMA integrity_check` returns `ok`; agents, skills and new columns intact | PASS |

### Notes carried forward

- The mandatory password-change dialog after bootstrap is intentional. Automated runs must
  complete it before other controls are reachable, and must run against an isolated HOME
  rather than a real `~/.konoha` that already has a user-set password.
- Screenshot and screen-recording assets (`assets/*.webp`) capture the shipped UI shell and
  were not re-recorded in this pass; the reduced-motion and layout fixes are code-level and
  do not change what those clips depict structurally.

## Section 35: 3D GPU Cycles Activation, Modular Worker, Appliance Synthesis, Global-Only Configs & Upgrade Parity (v2.2.23)

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Modular Blender Worker (<500 lines/file)** | `node scripts/lint.ts` (`SUPPORTED_EXTS = .js, .py, .svelte`) | `blender_live_worker.py` (472 lines), `blender_worker_compute.py` (443 lines), `blender_worker_views.py` (412 lines); all repo `.js`, `.py`, `.svelte` files < 700 lines | `PASS` (verified 2026-11-04) |
| **2. Force GPU Cycles Activation Before Step 1** | `run_steps()` -> `configure_render("gpu")` in `blender_live_worker.py` & `blender_worker_compute.py` | `scene.render.engine == "CYCLES"`, `scene.cycles.device == "GPU"`, `cprefs.get_devices()` wrapped safely for Blender 4.x/5.x, non-CPU devices activated on `OPTIX`/`CUDA`/`HIP`/`METAL`/`ONEAPI` | `PASS` (verified 2026-11-04) |
| **3. WebGL GPU Hardware Acceleration** | `preview_renderer.js` (`GPU_CHROMIUM_ARGS`) | Uses `--use-gl=egl --enable-gpu-rasterization --ignore-gpu-blocklist` when `computeMode === "gpu"` with automatic SwiftShader fallback | `PASS` (verified 2026-11-04) |
| **4. Multilingual Brand/Label Stripping** | `extractBrandLabel` in `spec_schema.js` | Strips `merk`, `merek`, `brand`, `marque`, `marca`, `maker` clauses (`"create 3d model rice cooker with merk cosmos"`) from geometry prompt while preserving `brand_label.text = "cosmos"` | `PASS` (verified 2026-11-04) |
| **5. Appliance Archetype & Rice Cooker Synthesis** | `inferArchetypeFromPrompt` + `buildApplianceSpec` (`prompt_synthesizer.js`) | Routes `rice cooker` to `game-prop` and generates 8 grounded cylindrical/lathe/torus/control-panel parts (`H/W ≈ 1.05`) without boxy fallback | `PASS` (verified 2026-11-04) |
| **6. Closed-Loop Inspect/Fix Graph** | `graph.js` + `inspect_stage.js` + `silhouette.js` | `nodeObjectBrief` computes `referenceAnalysis` before brief extraction; `inspect` evaluates spec/scene `H/W` ratio; `fix -> build_base -> refine_blender -> inspect` applies targeted mesh/material patches | `PASS` (verified 2026-11-04) |
| **7. Image Upload & PNG Download Route** | `model_3d_controller.js` + `SynthesisModal.svelte` | `IMAGE_UPLOAD_MAX_BYTES`, `parsePngPixels`, `decodeRasterToPixels` imported; `/api/v1/3d/assets/:id/download/png` exposed in `SynthesisModal.svelte` | `PASS` (verified 2026-11-04) |
| **8. Global-Only Client Configs & Doctor-Only Auto-Setup** | `bin/cli.ts`, `src/omp_manager.ts`, `src/deploy_utils.ts`, `skill_guardian.js` | `ensureAutoSetup()` runs only on `konoha doctor`; zero `.omp`, `.codex`, `.agents`, or `.gitignore` writes in project workspaces; `ensureGlobalGitExcludes` updates `~/.config/git/ignore` | `PASS` (verified 2026-11-04) |
| **9. Upgrade Cache Bypass & Runtime Sync** | `bin/commands/upgrade.ts` + `bin/lib/runtime_install.ts` | `getLatestVersion({ bypassCache: true })` unlinks `.version_cache.json`; `locateGlobalPackageRoot` syncs newly installed global package into `~/.konoha` without downgrading | `PASS` (verified 2026-11-04) |

## Section 36: v2.2.18 Maintenance & Release-Readiness Matrix (8 Clients × 3 OSes & Disaster Recovery QA)

Comprehensive multi-client, cross-platform verification matrix across 8 supported MCP clients and 3 major operating systems for the v2.2.18 release overhaul:

### 36.1 Client & Operating System Support Matrix

| Client | Linux (Ubuntu/Debian/Arch) | macOS (Apple Silicon / Intel) | Windows (Win 11 / Server 2022) | Protocol / Transport | Configuration Path | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Antigravity CLI/IDE** | `PASS` (verified) | `PASS` (verified) | `PASS` (verified) | stdio | `~/.gemini/settings.json` & `~/.gemini/antigravity/mcp_config.json` | `READY` |
| **Cursor** | `PASS` (verified) | `PASS` (verified) | `PASS` (verified) | stdio | `~/.cursor/mcp.json` | `READY` |
| **Claude Code** | `PASS` (verified) | `PASS` (verified) | `PASS` (verified) | stdio | `~/.claude.json` & `~/.claude/settings.json` | `READY` |
| **OpenCode** | `PASS` (verified) | `PASS` (verified) | `PASS` (verified) | stdio | `~/.config/opencode/opencode.json` | `READY` |
| **Command Code** | `PASS` (verified) | `PASS` (verified) | `PASS` (verified) | stdio | `~/.commandcode/mcp.json` | `READY` |
| **Codex** | `PASS` (verified) | `PASS` (verified) | `PASS` (verified) | stdio | `~/.codex/config.toml` | `READY` |
| **Pi (pi.dev)** | `PASS` (verified) | `PASS` (verified) | `PASS` (verified) | stdio | `~/.pi/agent/mcp.json` & `~/.pi/agent/AGENTS.md` | `READY` |
| **OMP** | `PASS` (verified) | `PASS` (verified) | `PASS` (verified) | stdio | `~/.omp/agent/mcp.json` & `~/.omp/agent/AGENTS.md` | `READY` |

### 36.2 Functional Verification Across Environments

| Feature / Subsystem | Linux | macOS | Windows | Verification Method | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **CLI & TUI Engine** | `PASS` | `PASS` | `PASS` | `konoha` banner, `version`, `status`, `doctor` | `PASS` |
| **50 MCP Tools Orchestration** | `PASS` | `PASS` | `PASS` | JSON-RPC 2.0 stdio protocol handshake (`tests/test_mcp_protocol.ts`) | `PASS` |
| **9-Ninja Roster Governance** | `PASS` | `PASS` | `PASS` | YAML parse, soul archetype bindings, SDLC tasks (`tests/test_agent_delegation.ts`) | `PASS` |
| **Disaster Recovery & Integrity** | `PASS` | `PASS` | `PASS` | `konoha db check`, `konoha db restore`, `konoha data check/restore`, 100-byte SQLite header check | `PASS` |
| **SQLite FTS5 & Code Search** | `PASS` | `PASS` | `PASS` | `skills_fts` (1,081 entries), `persona_memories_fts`, `code_chunks_fts`, vector index | `PASS` |
| **Three.js 3D Viewport Pipeline** | `PASS` | `PASS` | `PASS` | `tests/test_three_asset_core.ts`, `tests/test_yamanaka_refine_fork.ts`, binary glTF 2.0 + PNG | `PASS` |
| **Web UI & SvelteKit App** | `PASS` | `PASS` | `PASS` | Port 1404 listening, Argon2id auth (`konohagakure`), 10-theme switch, 56/56 Playwright E2E + live `agent-browser` (historical: `agent-browser` retired in 2.2.23) | `PASS` |
| **Workflow Diagrams & Draw.io Parity** | `PASS` | `PASS` | `PASS` | Reverted 6 `assets/*.webp` to `448d894c`, synced with Draw.io Tabs 08/09/11/13/14/16, regenerated 7 animated WebP diagrams | `PASS` |
| **Static Code Quality & Anti-Slop** | `PASS` | `PASS` | `PASS` | `node scripts/lint.ts` (706 files, 0 errors, 0 warnings), `npx aislop scan --changes` (100/100 Healthy) | `PASS` |
| **Config Backup & Append-Only Merge** | `PASS` | `PASS` | `PASS` | `tests/test_config_backup_and_append_only.ts` (SHA-256 verified backups in `~/.konoha/backups/configs/<client>/<scope>/`, syntax-aware JSON/JSONC/YAML/TOML/XML/Markdown merge) | `PASS` |
| **12. Ownership & Scoped Hook Isolation** | `PASS` | `PASS` | `PASS` | `tests/test_ownership_and_hook_scoping.ts` (protects `agents/` & `conversations/`, `.konoha-owned` marker check, hooks pass through normal messages) | `PASS` |
| **13. Project Knowledge RAG & External Skills** | `PASS` | `PASS` | `PASS` | `tests/test_project_rag_and_external_skills.ts` (preserves SQLite FTS5 + 384-dim embeddings, zero cross-project leakage in `isPathVisible`, `@proj-<hash>` / `@global-<harness>` disambiguation) | `PASS` |
| **14. Command Routing & 8-Client Spawning** | `PASS` | `PASS` | `PASS` | `tests/test_command_routing_and_spawning.ts` (`/konoha` full LangGraph SDLC, `/<subagent>` direct execution + mandatory Kage gate, `konoha run-agent` CLI bridge) and `tests/test_spawn_harness_contracts.ts` (OMP/Pi identity from the state directory, `omp` argv, OMP `task` schema conformance, `cli + --execute` harness probing, CLI/parallel fallbacks, Windows `.cmd` route simulated via `process.platform`) | `PASS` |
| **15. 5-Stage Install Lifecycle & DB Safety** | `PASS` | `PASS` | `PASS` | `tests/test_install_layout.ts` (`backup -> install -> init --y -> embed -> ui build & restart` preserving existing SQLite rows) | `PASS` |
| **15b. Init Embeds By Default** | `PASS` | `PASS` | `PASS` | `tests/test_init_embeds_by_default.ts` (`konoha init` seeds canonical skills and builds 384-dim embeddings in one step; `--no-embed` is the explicit opt-out and prints a `konoha migrate` hint; partial coverage is measured post-migration and reported) | `PASS` |
| **16. Zero `.gitignore` Pollution & Dynamic Scoping** | `PASS` | `PASS` | `PASS` | `tests/test_gitignore_no_pollution.ts` (`init --client=antigravity` global-only by default, `sanitizePollutedProjectGitignore`, `stripLegacyKonohaPreamble`, `project_hash` isolation, and the `!.agents/` + `!.agents/**` re-inclusion this repo needs because Konoha writes `.agents/` into the global excludes file) | `PASS` |
| **17. 8-Client Rsync-Like & Diff-and-Patch Skill Sync** | `PASS` | `PASS` | `PASS` | `tests/test_global_skill_sync_8_clients.ts` (`packages/domain/src/global_skill_sync.ts`, `--ignore-existing` on fresh install, targeted `applyTargetedTextPatch` on upgrade across all 8 harnesses) | `PASS` |
| **18. Jonin Astra/Fable & Cross-Framework Motion Skills** | `PASS` | `PASS` | `PASS` | `tests/test_jonin_motion.ts` (`motion-nextjs`, `motion-nuxt`, `motion-svelte`, `motion-angular`, `framer-motion-animator`, dynamic storytelling directives) | `PASS` |
| **19. Live Agent Activity Spider & Bottom Dock E2E** | `PASS` | `PASS` | `PASS` | `tests/e2e/agent_activity_and_ui.spec.ts` (`GET /api/v1/activity/live`, `/activity` spider network, 180° flip animation, zoom/pan, node inspector, `BottomDock.svelte`, hidden Yamanaka/3D Studio menus) | `PASS` |

## Section 37: Historical v2.2.18 Master Engineering, Orchestration & Web UI Overhaul (Archived Snapshot)

| # | Benchmark / Test Suite | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Benchmark 1: use_skills Token Reduction** | `tests/test_use_skills_compact.ts` (Benchmark 1) | Historical v2.2.18 gate (archived vs. 12.1k unoptimized skill dump; live schema footprints tracked in `docs/architecture/TOKEN-BASELINE.md`): first-turn savings threshold >= 83% (historical snapshot: 96.0%, deduplicated: 97.2%) | `PASS` (historical v2.2.18 record) |
| **2. Benchmark 2: Command Routing Accuracy** | `tests/test_sannin_router.ts` (Benchmark 2) | Classifies 12 realistic prompts across `/konoha` full orchestration, direct `/<subagent>` fast-track, normal pass-through, and help; accuracy >= 95% (achieved 12/12 100%) | `PASS` (verified) |
| **3. Benchmark 3: Long-Context Preservation** | `tests/test_bounded_file_tools_completeness.ts` (Benchmark 3) | 3,200-line simulated context; verifies head, middle markers, and tail are preserved across plan compaction without silent loss | `PASS` (verified) |
| **4. Test 4: LangGraph Orchestration & Parallel Spawning** | `tests/test_langgraph_workflow.ts` (Test 4) | Direct `/genin` invokes fast-track with mandatory `@kage` review; parallel workflow spawns independent nodes concurrently with overlapping intervals in `parallel_execution_proof`; always-on `@advisor` supervises all stages | `PASS` (verified) |
| **5. Test 5: Trusted Dynamic Task File Authorization** | `tests/test_file_tools_accuracy.ts` (Test 5) | `isTrustedKonohaTaskReadPath` allows `walkthrough_todos.json` reads dynamically across all 8 clients while rejecting parent traversal (`../`), symlink escapes, and non-task files | `PASS` (verified) |
| **6. Test 6: Zero Gitignore Pollution & Project Isolation** | `tests/test_gitignore_no_pollution.ts` & `tests/test_project_memory_persistence.ts` (Test 6) | `sanitizePollutedProjectGitignore` cleans unwanted Konoha blocks from user projects; realpath-aligned `computeProjectHash` guarantees consistent project hash across symlinks | `PASS` (verified) |
| **7. Test 7: Jonin 3 Creation Modes & Auth Foundation** | `tests/test_taste_skill_jonin.ts` & `tests/test_web_auth_token_isolation.ts` (Test 7) | `build_from_text` (online references), `build_from_image` (composition & depth), `build_from_source` (live inspection); release default password `konohagakure`; two-field initial password setup | `PASS` (verified) |
| **8. Test 8: Sandboxed Client Installation Safety** | `tests/test_global_skill_sync_8_clients.ts` (Test 8) | Preserves existing user configurations; registers Konoha safely in 8 client configs; zero unintended data loss or directory removal | `PASS` (verified) |
| **9. Test 9: 6-Specialist × 8-Client Spawn Matrix & Akatsuki Blue Mode Gate** | `tests/test_akatsuki_skill_authz_db_isolation.ts` & `tests/test_global_skill_sync_8_clients.ts` (`tests/helpers/akatsuki_blue_gate_and_matrix.ts`) (Test 9) | Real child-process spawns (`konoha run-agent --auto-report`) across `akatsuki`, `kage`, `tokubetsu-jonin`, `anbu`, `chunin`, `genin` × 8 harnesses (`48/48` cells), correlated `sdlc_tasks` evidence (`get_task_evidence`), and mandatory `Akatsuki Blue Mode → akatsuki_review.json → Kage Review Gate` ordering (fail-closed `akatsuki_blue_mode_skipped` when skipped) | `PASS` (verified) |
| **10. Test 10: Framer Marketplace Chunin Playwright REA & Jonin 4-Framework Native Adaptation** | `tests/test_taste_skill_jonin.ts` (Test 10) | `discoverFramerMarketplaceComponents`, `performFramerComponentREA` via Playwright Chromium on free and paid components across `375x812`/`768x1024`/`1440x900` viewports, licensing boundary enforcement (`allow_direct_source_extraction: false` for paid), and native adaptation for `nextjs`, `nuxt`, `svelte`, `angular` with provenance recording | `PASS` (verified) |
| **11. Master E2E Suite & Web UI Playwright Automation** | `qa_e2e_run` -> `tests/e2e/web_ui_e2e.spec.ts` & `tests/e2e/auth_login.spec.ts` | Runs `scripts/sync_skills.ts`, `pnpm --dir apps/web run build`, `tests/test_taste_skill_jonin.ts`, `tests/test_web_auth_token_isolation.ts`, `scripts/lint.ts` (historical v2.2.18 snapshot: 729 files, 0 errors, 0 warnings), desktop (1440x900) and mobile (390x844) UI tests; verifies 2-field initial setup, Overview embedded Agent Activity, 6 execution states, spider 180° flip, full-screen modal, mobile-only dock, zero emojis, and Yamanaka Studio nav checks | `PASS` (verified) |
| **12. Local Dependency Audit & Optional Socket Gate** | `tests/test_dependency_audit.ts` & `scripts/socket_audit_optional.ts` | Mandatory path needs no account: `pnpm audit --json` runs at the real workspace root for the root manifest and with `--filter=./apps/web`, requires `pnpm-lock.yaml` with the `apps/web` importer, rejects a scan that resolved zero dependencies or returns no JSON, checks pnpm exit code against its own advisory list, and fails on any advisory outside `APPROVED_MITIGATED_ADVISORIES` (absence tolerated; presence re-proves the patch and its regression suite). The invocation matrix is pinned to `pnpm audit --json` at the repo root with the Socket token removed. `socket fix`, `package score`, and the envelope classifier live in `scripts/socket_audit_optional.ts`, which prints `SKIPPED` and exits 0 without opt-in or token | `PASS` (verified 2026-11-19) |
| **13. Fresh Install MCP Connection & Stdio Handshake (Cursor & OMP)** | `tests/test_fresh_install_mcp.ts` & `tests/test_mcp_surface.ts` | Resolves unexpanded `${userHome}` in Cursor project MCP, resolves absolute `uvx` with GUI `env.PATH`, sanitizes stale `/tmp/` launcher paths in OMP, in-process launcher optimization for Node >= 24, and auto-detects installed clients on bare `konoha init` | `PASS` (verified 2026-11-08) |
| **14. P0 SQLite Disaster Recovery & Adversarial Security Suite (v2.2.23)** | `tests/test_db_recovery.ts` | Verifies shell metacharacter immunity (`$()`, backticks, quotes, pipes, spaces, Unicode, leading hyphens), path traversal & prefix-confusion blocking, symlink escape & `-wal`/`-shm` sidecar protection, constrained `node:sqlite` salvage neutralizing malicious triggers/views/`ATTACH`/dot-commands, B-tree partial page salvage, atomic rollback, and concurrency locking | `PASS` (verified 2026-11-08) |
| **15. Jonin 4-Framework Motion & Interactive 3D Browser Benchmark (v2.2.23)** | `tests/test_jonin_motion.ts` | Verifies Chunin Playwright REA handoff (`chunin_rea_findings`), `< 25 KB` `build_from_text` payload, and real-browser Playwright Chromium QA across Next.js (`motion/react` + R3F/Three.js + GSAP), Nuxt (`motion-v` + `motion` + TresJS/Three.js), SvelteKit (`svelte/motion` + `motion` + Threlte/Three.js), and Angular (`animate.enter`/`leave` + `motion` + GSAP + Three.js) across all 10 benchmark rows | `PASS` (verified 2026-11-08) |
| **16. Dependency License & Copyleft Gate** | `tests/test_dependency_posture.ts` | Walks the populated `node_modules/.pnpm` store and fails on any copyleft-licensed package outside `COPYLEFT_ALLOWLIST` (`@img/sharp-` pinned to `LGPL-3.0-or-later`, `Apache-2.0 AND LGPL-3.0-or-later`, and the wasm32 `… AND MIT` form; `lightningcss` pinned to `MPL-2.0`), on an allowlist entry that matches nothing installed, on an allowlisted prefix declaring an unreviewed licence, on an allowlist entry `docs/SECURITY.md` no longer explains, or on non-redistributed copyleft SPDX tokens reappearing inside `NOTICE`; an SPDX expression passes when any `OR` branch is permissive (`jszip` `(MIT OR GPL-3.0-or-later)`, `pako` `(MIT AND Zlib)`). Packages are deduped by realpath, so the `@img` link inside `sharp`'s store entry is inspected once. Pins the sharp/libvips attribution that takes the Socket license score from 100 to 90 rather than asserting the server-computed number; the entry is the `@img/sharp-` prefix because the Windows binaries declare `Apache-2.0 AND LGPL-3.0-or-later` where the Linux ones declare `Apache-2.0` | `PASS` (every discovered copyleft package is documented in `docs/SECURITY.md` with `NOTICE` kept free of non-redistributed copyleft SPDX tokens; a planted `GPL-3.0-only` package fails the run; an unreviewed licence under an allowlisted prefix fails; a simulated `@img/sharp-win32-x64` store entry with its duplicate link passes) |
| **17. Web UI Build Provenance Gate** | `tests/test_web_ui_build_provenance.ts` | `readBuildMeta` rejects missing, unreadable, and version-less metadata; `resolveWebBuildSource` skips a build with no `build-meta.json` even when `handler.js` exists, prefers a verified candidate, rejects a stale one by name, and returns `null` when every candidate is rejected; `_syncWebBuildOutput` never replaces a valid destination from an unverified or stale source, stamps the destination from the source metadata, verifies it after copying, and removes the destination it could not verify; `shouldBuildWebUiOnDemand` treats a copied `apps/web/package.json` as **not** provenance (the reported bug), rebuilds on `no-handler`/`provenance-*`/`stale`, and keeps a matching build | `PASS` (19 cases) |

## Section 38: Cross-Platform CI Parity — macOS Canonicalization, Orphan Guard & Stale UI (v2.2.23)

GitHub Actions run `43160159738` failed on five macOS legs and five Windows VM legs. Each failure was reproduced locally — a symlinked `HOME`/`TMPDIR` for the macOS path class, the dockur Windows guest for the rest — and fixed at its cause; no assertion was relaxed.

A later `windows-latest` leg then failed row 5's *precondition* — `AssertionError: T2 orphaned server is running` at `tests/test_mcp_orphan_guard.ts:123` — after T1 had already passed. Windows does not reparent children, so `process.ppid === 1` never becomes true there: the parent-death path that T2 exercises cannot exist on Windows, and the spawned server had already exited on stdin EOF. T2 is now POSIX-only, the suite prints why it skipped, and the Windows exit path stays the idle budget, proven behaviourally by T1 and at unit level by T5. POSIX-only check.

| # | Benchmark / Test Suite | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. macOS Canonicalization: build source allowlist** | `tests/test_build_workflows.ts` | `resolveBuildSourceDir` accepts a source under `~/.konoha` when `HOME` is a symlink (`/var` → `/private/var`) and still rejects a directory outside both allowlist roots | `PASS` (verified) |
| **2. macOS Canonicalization: project hash parity** | `tests/test_db_foreign_keys_and_fts.ts`, `tests/test_session_sandbox_isolation.ts` | Test expectations derive the project hash through `computeProjectHash` instead of a hand-rolled string; two distinct sandbox projects assert distinct hashes | `PASS` (verified 6/6) |
| **3. Audit JSON output parsing** | `tests/test_dependency_audit.ts`, `scripts/lib/audit_json.ts` | `firstJsonValue` extracts the first balanced JSON value across 6 shapes (banner + trailing document, brace inside a string, escaped quote, nested object, truncated body, no JSON); a banner before the JSON does not hide advisories | `PASS` (verified 2026-11-19) |
| **4. Blender `.dmg` on macOS** | `tests/test_yamanaka_compute_and_installer.ts`, `tests/test_doctor_surface.ts` | The `.dmg` branch reports `manual-install-required` before any download; `installAllTools` isolates components and pushes a returned `success: false` into `errors[]` as well as a thrown one; diagnostics starts no fetch | `PASS` (verified) |
| **5. Orphan guard: stdio and daemon self-exit** | `tests/test_mcp_orphan_guard.ts` | T1: a stdio server whose stdin never closes exits on the idle budget. T2: a server orphaned by a dying parent (`ppid === 1`) exits on the parent-death poll — POSIX only, because Windows does not reparent, so T2 skips there and the idle budget is the Windows exit (T1/T5). T3/T4: a daemon exits when a newer live daemon takes `bridge.pid`, and at startup when another live daemon already owns it. T5: the idle budget fires with no activity | `PASS` (5/5 on Linux, 3.35 s) |
| **6. Web UI is manual-only and single-instance** | `tests/test_ui_manual_only.ts` | The `ui` dispatcher exposes only `start`/`build`; no module in the init, upgrade, install-lifecycle, runtime-bootstrap, or MCP-stdio path references autostart; a second `konoha ui start` on a live port exits non-zero with `already running`, and both OS service units invoke `ui start` | `PASS` (verified 29/29) |
| **7. Full suite on merged tree** | `tests/run_all.ts` | Every discovered suite passes with 0 failed on the `ci/cross-platform` tree carrying parts A/B; the merged tree (with `origin/master`) is re-run through `scripts/sandbox.ts` before commit | `PASS` (pre-merge tree via `act`, 1360.7 s; merged tree via `pnpm test:sandbox`, every discovered suite, 0 failed, 2026-11-12) |
| **8. Config centralization & provenance** | `tests/test_config_centralization.ts` | Every consumer reads through `getConfigValue`; `konoha config get` reports `value<TAB>[default|user]` and `--json` returns `{key, value, source}`; the 71-key surface matches `CONFIG_DEFAULTS` | `PASS` (31.1 s) |
| **9. Container sandbox gate** | `tests/test_sandbox_guard.ts`, `tests/test_sandbox_runtime.ts` | The gate refuses to run without a reachable engine, keeps host working tree and `HOME` untouched, reuses named volumes, and never reports green when it did not execute. `test_sandbox_runtime` pins the argv for both engines — same image, mounts, env, and mode — with `--memory 4g` only on `container` (each of its instances is a 1 GiB VM, `KONOHA_SANDBOX_MEMORY` overrides), and rejects an unlisted runtime instead of guessing one | `PASS` (9.7 s; runtime plan verified on host) |
| **10. Re-init migration purge** | `tests/test_reinit_migration_purge.ts` | Re-running `konoha init` over an existing runtime runs the migration pass and removes the legacy cyber-pack rows and files | `PASS` (29.6 s) |
| **11. Konoha-owned stale skill overwrite** | `tests/test_global_skill_sync_8_clients.ts` | A file recorded `created_by_konoha` with the whole resource owned and no user keys is replaced wholesale; a user-edited file is preserved; a three-way merge whose baseline sha no longer matches is refused | `PASS` (7.1 s) |
| **12. Windows SQLite handle release** | `tests/test_e2e_install_upgrade_reinstall.ts`, `tests/test_{cursor,claude,commandcode,opencode}_attribution.ts`, `tests/test_clean_reinstall.ts` | Install/upgrade/reinstall and attribution paths delete their temp directories after the connection is closed; `cleanKonohaRuntimeDir` compares against `path.parse(target).root` instead of `/` | `PASS` (64.4 s, 6.7–11.4 s, 11.4 s) |
| **13. SDLC triage payload budget** | `tests/test_sannin_router.ts`, `tests/test_web_sdlc_api.ts` | `runSannin` omits the duplicated `Flow`/`Task ID`/`Dir` header fields and keeps the website-scaffolding block to one line per build mode, so the payload stays inside the 3 KB contract | `PASS` (28.4 s, 38.7 s) |
| **14. Playwright QA codify/run path** | `tests/test_qa_codify.ts`, `tests/test_qa_surface.ts` | Flow JSON compiles to a throwaway `.konoha-verify-*.spec.js`, runs once with the target project's Playwright, is deleted in `finally`, and a missing browser reports `qa_blocked` with `playwright-not-installed` | `PASS` (40.3 s; `test_qa_surface.ts` consolidates `e2e_run` 26.6 s and `tool_permissions` 27.0 s) |
| **15. Windows leg: worktree list path spelling** | `tests/test_worktree_isolation.ts` | `git worktree list --porcelain` re-spells the path it recorded on win32 (the 8.3 `RUNNER~1` short name expands to the long profile path), so a byte comparison against the dispatched path fails on a registered worktree; both sides are now resolved with `fs.realpathSync.native` before the membership check, and the failure message prints what git actually listed | `PASS` (local) |
| **16. Windows leg: 3D model discovery HOME** | `tests/test_yamanaka_web_api.ts` | win32 `os.homedir()` ignores `HOME` and reads `USERPROFILE`, so the pinned seeded config was never read and `client_default_model` came back `null`; the suite now pins both | `PASS` (local) |
| **17. Playwright Web UI e2e suite** | `tests/e2e/*.spec.ts` via `pnpm --dir apps/web run test:e2e` | 18 spec files, 59 tests on a clean auth store: docs index asserts the mirror contract instead of a pinned row count, the `/agents` roster gets a hydration budget, and the rasengan transition waits for the shared WebGL scene before the theme click | `PASS` (59/59, 19.9 min, 2026-11-12) |

## Section 39: HITL Gate Pickers & Sandbox-Only Test Enforcement (v2.2.23)

A gate used to arrive as prose, so every client printed a numbered list and the human retyped a label; and the container sandbox was documented as the gate while `node tests/run_all.ts` on a workstation still ran the suite against the developer's `~/.konoha`. Both are now code.

| # | Benchmark / Test Suite | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Every harness resolves to a control** | `tests/test_hitl_picker_binding.ts` | All 8 deployed clients resolve to a transport; OMP → `ask`, `Claude` → `AskUserQuestion`, Antigravity → `ask_question` + signed `picker.url` + OMP-style preview, the rest → `chat_choice` (numbered prompt in the conversation, no browser link); an unknown client falls back to `chat_choice` instead of guessing a tool name | `PASS` |
| **2. Picker options equal the gate options** | `tests/test_hitl_picker_binding.ts` | OMP's `ask` call carries an HTML form containing every label `interactive_prompt.options` renders plus `name="choice"` and `name="refinement"`, and never a `questions` array — `ask` takes `{ html, i }`, so the wrong shape renders nothing; `Claude`'s `AskUserQuestion` header stays within its 12-character limit | `PASS` |
| **3. Signed capability link, not the master token** | `tests/test_hitl_picker_binding.ts` | The picker URL carries `sig` (HMAC-SHA256 of the task dir keyed by the persisted session token) and never the token itself; a forged signature, a missing signature, and one gate's signature against another gate are all 403; the page is `Referrer-Policy: no-referrer` + `Cache-Control: no-store` | `PASS` |
| **4. The page is a live form** | `tests/test_hitl_picker_binding.ts` | The served page is a `<form>` with one radio per option, a `#refinement` field for the free-text option, no external assets, no inline handlers, a parsing inline script, and hostile gate text HTML-escaped | `PASS` |
| **5. A click resumes like a typed reply** | `tests/test_hitl_picker_binding.ts` | `POST /api/v1/hitl/verdict` with a valid signature returns `verdict: approve` and resumes through `runSannin`; a verdict with no choice is 400; a directory without `status.json` is refused | `PASS` |
| **6. The suite refuses the host** | `tests/test_sandbox_guard.ts`, `tests/test_runner_isolation.ts` | `evaluateMaintenanceGuard` allows only `KONOHA_SANDBOX_CONTAINER=1` or `CI=true`; an empty env, an isolated `HOME`, and a container marker that loses to CI are each asserted; the refusal message names `pnpm test:sandbox` and the RTK-equivalence sentence | `PASS` |
| **7. A real browser can drive the gate** | Chromium click-through inside the container sandbox (host `chromium_headless_shell-1248` bind-mounted with its shared-library closure) | The served page renders 3 option cards, `#refinement` is visible, an option is preselected, picking the custom option and typing a note submits, and the page reports `Verdict submitted: Input your own choice` with no page errors | `PASS` (`BROWSER_OK cards=3`) |
| **8. RTK cannot bypass the guard** | `tests/run_all.ts` | The decision reads `process.env` before discovery, so `rtk node tests/run_all.ts` refuses identically — RTK rewrites argv and never reaches it | `PASS` (guard placed before seed/discovery) |
| **9. Bindings are keyed by the canonical client names** | `tests/test_hitl_picker_binding.ts` | `claudecode` and `antigravity` are explicit keys, and `claude`, `claude-code`, `antigravity-cli`, `agy` are absent — a second spelling for one harness was how `Claude` silently downgraded to the web form | `PASS` |
| **10. The MCP process serves the URL it hands out** | `tests/test_hitl_picker_binding.ts` | `ensurePickerServer` binds a real port, bootstraps a session token when `konoha ui` never ran, renders a signed gate link as a 200 `<form>`, refuses an unsigned link with 403, and 404s any route beyond the two capability routes | `PASS` |

## Section 40: Native Code Intelligence Engine & Semble Retirement (v2.2.23)

> [!NOTE]
> **Delivered.** PR #16 merged as `dff1dd68` on 2026-11-17T00:20:54Z; issues #13 and #12 closed as completed at 2026-11-17T00:26:12Z and 2026-11-17T00:26:01Z. Issue #11 was reopened after the merge and remains open for headed-browser follow-up work.
>
> Historical, kept for context: at audit time (`61e73b7f`, before the merge) the PR carried `closingIssuesReferences: []` and CI was still red on `ubuntu-latest` shard 7/8, macOS and Windows.

Issue #13 replaced the external `semble` MCP server (Python, `uvx --from semble[mcp]@latest`) with an in-process engine over Konoha's own `~/.konoha/konoha.db`. Search answers from `code_chunks_fts`, an FTS5 virtual table created in schema v6/v7, and nothing under `src/code_intel/` spawns a process or writes to an analyzed repository.

| # | Benchmark / Test Suite | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Schema v6/v7 lands on a live v5 database** | `tests/test_code_intel_migration.ts` | The seven `code_*` tables (`code_index_roots`, `code_files`, `code_symbols`, `code_refs`, `code_chunks`, `code_chunks_fts`, `code_edges`) are created inside a `SAVEPOINT` after a backup is written; `PRAGMA foreign_key_check` returns no rows; `PRAGMA integrity_check` is `ok`; `PRAGMA user_version` becomes 7; a second run returns before touching anything | `PASS` (verified) |
| **2. Table counts stay traceable** | `tests/test_schema_traceability.ts`, `tests/test_schema_migrations_and_lifecycle.ts` | `RAW_TABLE_COUNT` 42→43 and `DECLARED_TABLE_COUNT` 30→31 match the live schema; no lab table (`kali_tools`, `lab_runs`, `lab_tool_invocations`, `red_skill_audit`) reappears; every fresh table appears in the audit document; `packages/kernel/src/db_schema.ts` is the only writer of `PRAGMA user_version` | `PASS` (verified) |
| **3. Manifest and router agree at 60** | `tests/test_docs_currency_and_ai_detector.ts`, `tests/test_mcp_surface.ts` | Manifest = 58 canonical tools (0 deprecated); the router exports exactly that set and no longer exposes `search_file`; `src/templates/AGENTS.md` stays under 1,600 bytes and still mandates code intelligence | `PASS` (verified) |
| **4. Lexer bounds symbol ranges** | `tests/test_code_intel_indexing.ts` | 16 languages over a fixture corpus; every symbol carries `start_line`/`end_line` inside the file, which a regex-only scan cannot do | `PASS` (verified) |
| **5. Indexing never writes to the analyzed repository** | `tests/test_code_intel_tools.ts` | The fixture tree is byte-identical after `code_index`; `node_modules`, `.git`, `dist`, `build`, `vendor`, binaries, `.min.js`, and files over 1 MiB are skipped; a second run reports `unchanged` | `PASS` (verified) |
| **6. Ranking is definition-first, then BM25** | `tests/test_code_intel_search.ts` | Definition chunks outrank body matches via `def_rank`, `bm25(code_chunks_fts, 10.0, 4.0, 1.0)` orders the rest, and snippets are capped at 40 lines / 2,000 chars / 20 hits | `PASS` (verified) |
| **7. FTS5-absent fallback is honest** | `tests/test_code_intel_search.ts` | With FTS5 unavailable the query runs as a `LIKE` scan and the response carries `degraded: true` instead of throwing or silently returning nothing | `PASS` (verified) |
| **8. Impact graph maps sites to enclosing symbols** | `tests/test_code_intel_graph.ts` | Reverse reachability defaults to depth 3 / 200 nodes, a call cycle terminates instead of exploding, a capped result sets `truncated: true`, and each referencing site is reported as `<kind> <name>` | `PASS` (verified) |
| **9. Isolation invariants hold** | `tests/test_code_intel_indexing.ts` | No `src/code_intel/` module contains `new DatabaseSync(`, `child_process`, or `generateDeterministicVector`; the Akatsuki lab DB carries zero `code_*` tables and `db.getConnection(labPath)` throws `LAB_DB_ISOLATION_VIOLATION`; `.env`, `id_rsa`, `server.pem`, `.key`, and `.p12` never enter the index; a symlink is skipped rather than followed; hostile FTS input comes out inert | `PASS` (verified) |
| **10. Deployment safety** | `tests/test_deploy_safety.ts` | A customized `SOUL.md` keeps its user content inside the `<!-- KONOHA-START -->` managed block; an agent file without `generated_by: konoha` and without the contract block is backed up as `<file>.konoha-backup`, never overwritten; a legacy contract-managed file upgrades in place and its superseded `.konoha-proposed` is removed | `PASS` (verified) |
| **10a. OMP config isolation** | `tests/test_omp_manager.ts` | A temporary-home run leaves the project `.omp/mcp.json` byte-identical, so a sandboxed suite cannot leave delegated agents without the Konoha MCP server | `PASS` (verified) |
| **11. Web dashboard route answers** | `tests/test_web_ui.ts` | `/api/v1/code/status` lists the indexed root and `/api/v1/code/search` returns a real hit from a fixture index, not a vacuous 200 | `PASS` (34.9 s, sandboxed runner) |
| **12. Web build** | `npx svelte-check --threshold error`, `npx vite build` | 69 files, 0 errors, 0 warnings; the production build exits 0 | `PASS` (verified) |
| **13. The retired server stays retired** | `tests/test_fresh_install_mcp.ts`, `tests/test_mcp_surface.ts` | No client config declares `semble`; the deployed `.agents/skills/konoha/**` mirror is byte-identical to `src/templates/skills/konoha/**` | `PASS` (verified) |
| **14. Zero-AI-Slop gate** | `npx aislop scan src` | Score 100 with zero non-informational findings | `PASS` (100/100) |

## Section 41: Code Intelligence Hardening, Legacy Agents Upgrade & `2.2.*` Yamanaka Skip Gates (v2.2.23)

> [!NOTE]
> All Yamanaka 3D feature suites (`tests/test_yamanaka_*.js` in `tests/run_all.ts` and `tests/e2e/yamanaka_3d_studio.spec.ts` in Playwright) are automatically skipped across all `2.2.*` versions (`/^2\.2\./`) because Yamanaka 3D is a planned post-`2.2` feature. UI visibility checks (`agent_activity_and_ui.spec.js` and `web_ui_e2e.spec.js`) continue to verify Yamanaka/3D Studio navigation remains hidden.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Capability-gated semantic fallback (`searchAsync` & `relatedAsync`)** | `tests/test_code_intel_hardening.ts` & Docker clean-room HTTP QA | `searchAsync` and `relatedAsync` check `getRuntimeStatus().available`; when `KONOHA_SEMANTIC_SEARCH=0`, they return HTTP `200` with FTS/lexical hits, `semantic_status: 'disabled'`, `degraded: false`, and `semantic_applied: false`; when runtime ONNX is unavailable offline (`KONOHA_SEMANTIC_SEARCH != 0`), they return `semantic_status: 'degraded'`, `degraded: true`, and `semantic_applied: false` | `PASS` (verified 2026-11-14) |
| **2. Index resilience on embedding error** | `tests/test_code_intel_hardening.ts` & Docker offline `indexRepositoryAsync` | Embedding failures inside `_embedPendingChunks` degrade to `semantic_skipped` with reason while leaving the indexed root `fresh`; parse/write errors still mark `failed` | `PASS` (verified 2026-11-14) |
| **3. Out-of-range `code_context` window accuracy** | `tests/test_code_intel_hardening.ts` & `tests/test_code_intel_search.ts` | Requesting lines past EOF (e.g., `900–920` of a short file) returns `text: ""`, `outOfRange: true`, and `truncated: false` rather than dumping the entire file | `PASS` (verified 2026-11-14) |
| **4. Incomplete-walk pruning & `ftsAvailable()` auto-repair** | `tests/test_code_intel_hardening.ts`, `tests/test_code_intel_migration.ts`, Docker DB recovery QA | `_pruneVanished` retains files outside skipped/`maxFiles` bounds; `store.ftsAvailable()` probes live `code_chunks_fts` and `setupSchema()` re-creates dropped FTS table/triggers on v7 DBs without data loss | `PASS` (verified 2026-11-14) |
| **5. Concurrent MCP dispatch, edge graph parity & bounded `_vectorSlabs`** | `tests/test_code_intel_hardening.ts` & `tests/test_code_intel_graph.ts` | Only `WORKFLOW_GRAPH_TOOLS` (`sannin`) serialize in `src/file_tools_mcp.ts`; sync `indexRepository` and async `indexRepositoryAsync` emit identical `code_edges`; `_vectorSlabs` enforces bounded eviction; `applyGeninCodeIndexBounds` & path containment hold | `PASS` (verified 2026-11-14) |
| **6. Legacy `agents` table upgrade without `icon` or `PK(name)`** | `tests/test_seed_preserves_model_tier.ts` & Docker v6→v7 upgrade QA (`bin/cli.ts init --yes --no-embed`) | `_ensureAgentsColumns()` in `packages/kernel/src/db_schema.ts` backfills missing `agents` columns (including `icon`, `model_tier`, `cursor_fallback_model`, `enable_mcp_tools`) and unique index on `name` before `seedAgents` runs `ON CONFLICT(name)`, preserving existing rows with zero `Failed to seed agents` errors | `PASS` (verified 2026-11-14) |
| **7. Compact `runSannin` spawn directives (`< 3 KB`) across all 8 clients** | `tests/test_spawn_directive_task_text.ts` & `tests/test_e2e_install_upgrade_reinstall.ts` | `buildSpawnDirective` omits duplicate `--task` text when a native client tool call already embeds `taskArg`, keeping `runSannin` payloads under 3 KB while retaining `--task` for CLI fallbacks (`pi` / non-native) | `PASS` (verified 2026-11-14) |
| **8. Version-gated `2.2.*` Yamanaka skip & Playwright Web UI E2E** | `pnpm test:e2e` (`yamanaka_3d_studio.spec.js` skipped under `/^2\.2\./`; `hybrid_search.spec.js` 15s cold-ONNX wait) | Planned `yamanaka_3d_studio.spec.js` (2 tests) skipped automatically across all `2.2.*` releases; all non-Yamanaka Web UI E2E tests pass cleanly (`tests/test_yamanaka_*.js` skipped in `tests/run_all.ts` across `2.2.*`) | `PASS` (verified 2026-11-14) |
| **9. Supply-chain & Anti-Slop gates** | `tests/test_dependency_audit.ts`, `node scripts/lint.ts`, `npx aislop scan --changes`, `pnpm pack --dry-run` | Local `pnpm audit` reports `0 advisories` for the root and `apps/web`; linter `0 errors / 0 warnings`; `aislop` `100/100 Healthy`; tarball excludes `PLAN.md` and `.omp/` | `PASS` (verified 2026-11-19) |

## Section 42: Headed Browser QA & Provenance-Aware Native Knowledge Brain (Issues #11 & #12)

> [!NOTE]
> **Current status — rows 1-8 below.** They record the implementation on `feat/live-browser-workspace-docs` (PR #24): headed QA runs on the host's own Playwright. Rows 5-7 cover Issue #12 and are unaffected by the browser work.

> [!WARNING]
> **Historical record — not current status.** This section was written against PR #16 at commit `61e73b7f`, before that PR merged as `dff1dd68` on 2026-11-17T00:20:54Z. Its original note reported issues `#11`, `#12`, `#13` open with `closingIssuesReferences: []`, `reviewDecision: ""`, `ubuntu-latest` shard 7/8 failing on `browser` help currency, macOS and Windows unverified, and `Socket Security: Pull Request Alerts` failing on transitive dependencies of `@huggingface/transformers@4.3.2`. It is kept as history only: #12 and #13 closed on merge. `konoha browser`, the Docker browser workspace, and the `noVNC` viewer it names were removed on this branch, so none of it is a QA instruction and none of its `PASS` results validate the current implementation.

> [!IMPORTANT]
> **Historical.** `agent-browser` appears in this file only in historical records. Rows that cite `agent-browser <version>` as the verification tool predate 2.2.23 and record what was run at the time. Headed QA now runs the project's own Playwright with a visible window on the host. The short-lived container workspace and its `noVNC` viewer were removed in 2.2.23: they added a Docker requirement and a version-skew preflight to reach the same Chromium the host already had, and `playwright_ui` / `:9323` never had a listener to expose. Rows that cite `agent-browser` elsewhere (Section 27 rows 4 and 19, and the Section 36 Web UI & SvelteKit App matrix row) are likewise pre-2.2.23 records.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. QA runs without Docker** | `tests/test_qa_local_browser.ts` | `docker` is shadowed by a `PATH` shim that records every invocation; a real Playwright suite then runs through `qa_e2e_run` | Suite reports `passed` with `totals.passed === 1`, the shim marker stays empty, and `headed === false` under `CI=1` | `PASS` (verified) |
| **2. Removed container surface** | `tests/test_qa_local_browser.ts` | Assert the browser-workspace modules, image files, and `_buildContainerQaExec` export are gone, and that `konoha browser status` exits non-zero | Modules and image files absent; CLI command unresolvable | `PASS` (verified) |
| **3. Activity API unchanged apart from `browser_sessions`** | `tests/test_qa_local_browser.ts` | Unauthenticated `GET /api/v1/activity/live` → `401`; token → `200` with `graph.nodes` and no `browser_sessions`; `POST /api/v1/activity/ping` without CSRF → `403` | Auth and CSRF gates intact, no session payload | `PASS` (verified) |
| **4. Headed render + preview** | `tests/test_qa_local_browser.ts` | `runLiveBrowserMonitor` against a local page, then `verifyInteractiveExperienceWithPlaywright` | `browser_launch` reports `opened`, no `workspace_session`, 3 viewports checked, WebGL `true`; a missing system browser returns `{ opened: false, error }` instead of an unhandled spawn error | `PASS` (verified 2026-11-19) |
| **5. Schema v7→v8→v9 migration & traceability** | `tests/test_memory_brain_migration_and_api.ts`, `tests/test_schema_migrations_and_lifecycle.ts`, `tests/test_schema_traceability.ts` | `CURRENT_SCHEMA_VERSION = 9` (`45` raw / `33` declared tables), `memory_audit_events` & `memory_relations` created cleanly in savepoint, existing `persona_memories` backfilled, single `user_version` writer invariant preserved | `PASS` (verified) |
| **6. Provenance, corrections, graph & provider boundary** | `tests/test_memory_brain_lifecycle_and_graph.ts` | Unified `remember`/`recall` across domains, correction/supersession/withdrawal/verify/restore with append-only audit log, secret/transient boundary rejection, deterministic evidence-backed graph excluding inferred claims from confirmed facts, and optional `GBrainMemoryAdapter` isolation | `PASS` (verified) |
| **7. Retrieval benchmark, semantic status & reversible maintenance** | `tests/test_memory_brain_retrieval_and_maintenance.ts` | Confirmed phrase/AND hits outrank inferred partial hits (`MRR=1`, `stale_leaks=0`); `recallAsync` reports `semantic_applied: false` for lexical-only retrieval; `KONOHA_SEMANTIC_SEARCH` reports `semantic_status: 'disabled'` (`degraded: false`) when off and `'degraded'` (`degraded: true`) when offline and uncached; conservative maintenance dryRun/apply/revert never alters confirmed facts | `PASS` (verified) |
| **8. Headed Chromium really launches** | `tests/test_qa_surface.ts` | Linux: `Xvfb` started by the test, `CI` unset, `qa_e2e_run({ headed: true })` on a throwaway project. The spec asserts `KONOHA_PW_HEADED === '1'` and CDP `Browser.getVersion().product` starting with `Chrome/` (a headless shell reports `HeadlessChrome/`), then clicks a button and reads the DOM. A second leg with `CI=1` asserts `headed === false` and `HeadlessChrome/`. The `docker` shim marker stays empty in both legs; macOS and Windows report `SKIP` | `PASS` (headed launch and click verified locally and on the Ubuntu CI leg, which provides `Xvfb`; a missing `Xvfb` under `CI` fails the suite rather than skipping it) |

---


---

## Section 43: Supply-Chain & Dynamic-Execution Hardening (v2.2.23)

Authoritative verification matrix for the `v2.2.23` Socket alert remediation: `lodash` removal, dynamic-execution elimination, document-engine ingress boundaries, deterministic packaging, and the narrowed `socket.yml` suppressions.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. `lodash` is absent from the tree and the tarball** | `tests/test_dependency_posture.ts` | No `node_modules/lodash`; `pnpm-lock.yaml` has zero `lodash@` resolutions; `tar -tzf konoha-mcp-2.2.23.tgz \| grep -c node_modules/lodash` returns `0` | `PASS` |
| **2. Native OOXML output replaces both libraries** | `tests/test_native_ooxml_writers.ts` | Both generated files unpack as ZIPs with the required SpreadsheetML and PresentationML parts, escaped text, merged cells, frozen panes, auto filters, formulas and inline PNG media; LibreOffice converts each to PDF | `PASS` |
| **3. The prebuilt browser bundles are gone** | `tests/test_dependency_posture.ts`, `tests/test_package_tarball_files.ts` | `node_modules/pptxgenjs/`, `node_modules/xlsx-populate/`, `node_modules/jszip/`, and `node_modules/image-size/` are absent from disk and from the packed tarball | `PASS` |
| **4. Zero dynamic execution in the runtime** | `tests/test_no_dynamic_execution.ts` | every runtime file free of `eval(`, `new Function(`, and `node:vm` code generation; emitted hook payloads declare `checkCommandGuardrails` as a function expression | `PASS` |
| **5. Emitted guardrails still enforce** | `tests/test_no_dynamic_execution.ts` | Generated Claude Code, Command Code, and Pi hook payloads deny the native read tool, block `rm -rf /`, and pass benign commands through | `PASS` |
| **6. Presentation images are buffers, never paths** | `tests/test_document_engine_security.ts` | `addInlineImage` rejects a non-Buffer, a sub-8-byte payload, and a wrong magic number; exactly one `addImage` call site exists in the engine | `PASS` |
| **7. Spreadsheet formula blocklist covers both DDE halves and OLE** | `tests/test_document_engine_security.ts` | `DDE(`, `REGISTER(`, `REGISTER.`, `WEBSERVICE(`, `ENCODEURL(`, `HYPERLINK(`, `CALL(`, `DDEREFERENCE(`, and `SQL.REQUEST(` are rejected; the link-operator form `=cmd|' /C calc'!A0` is rejected on its bare `|`; `=Sheet2!A1+1` and `="a|b"` still pass | `PASS` |
| **8. Install scripts stay denied** | `tests/test_dependency_posture.ts` | `allowBuilds` keeps `onnxruntime-node: false` and `protobufjs: false`, so the unverified CUDA EP download from NuGet never runs | `PASS` |
| **9. Releases are reproducible** | `tests/test_dependency_posture.ts`, `.github/workflows/publish.yml` | `publish.yml` runs `pnpm install --frozen-lockfile`; `docx`, `playwright`, and `hash-wasm` are exact pins | `PASS` |
| **10. Socket suppressions narrowed, not widened** | `tests/test_dependency_audit.ts` | `socket.yml` contains no `usesEval: false`; `pnpm-lock.yaml` and `patches/**` are not in `projectIgnorePaths`; the rules govern the optional integration only | `PASS` |
| **11. Redistributed licenses ship and are accurately attributed** | `tests/test_package_tarball_files.ts`, `NOTICE` | Tarball ships `LICENSE` and `NOTICE`; `NOTICE` states that nothing is redistributed, and names no retired package (`adler-32`, `cfb`, `crc-32`) | `PASS` |
| **12. Installed tree still produces documents (historical v2.2.27 tarball record)** | `tests/test_global_install.ts` (`KONOHA_RUN_INSTALL_TEST=1`) | Historical v2.2.27 check: fresh global install of `konoha-mcp-2.2.27.tgz` writes a PPTX and an XLSX from the native OOXML writers, bundles no dependency, and reinstalls idempotently | `PASS` (v2.2.27 tarball evidence; v2.2.28 native OOXML & unbundled tarball checks covered by `tests/test_native_ooxml_writers.ts` and `tests/test_package_tarball_files.ts`) |
| **13. Version metadata stays synchronized** | `node scripts/bump_version.ts --check` | All `25` managed files and `33` discovered claims synchronized at `2.2.28` across `28` files, including drawio version labels and `scripts/lib/data.json` | `PASS` |

## Section 44: Guardrail Denial & Human-in-the-Loop Resolution (v2.2.23)

Authoritative verification matrix for the `PreToolUse` guardrail's human decision path: named remediation per denial code, a three-way menu, a scoped and expiring risk acceptance, and an append-only audit trail. The hook contract itself stays non-interactive and fail-closed.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. A denial names the route that satisfies it** | `tests/test_project_konoha_mcp_guardrail.ts` (test 9) | `describeGuardrailRemediation('KONOHA_MCP_REQUIRED_READ')` returns the route that names `read_file_range` rather than the generic fallback; the table defines eleven codes, one per denial the guard emits | `PASS` |
| **2. An accepted risk is scoped, expiring, and audited** | `tests/test_project_konoha_mcp_guardrail.ts` (tests 9-11) | Acceptance writes the exception and one `risk_accepted` audit line, the next identical call returns `RISK_ACCEPTED`, a different code or tool stays denied, and an expired entry is pruned on read and ignored | `PASS` |
| **3. Blocking writes nothing and the hook stays fail-closed** | `tests/test_project_konoha_mcp_guardrail.ts` (tests 10, 12) | Blocking creates no exception store and no audit line; `--hitl` with no controlling terminal exits `2`, briefs on stderr, and records nothing | `PASS` |
| **4. The interactive menu never accepts by default** | `tests/test_project_konoha_mcp_guardrail.ts` (test 13) | EOF and a missing terminal resolve to block, a justification under 8 characters is refused, and an accepted risk returns the recorded exception id | `PASS` |
| **5. A piped payload still prompts on the controlling terminal** | `tests/test_project_konoha_mcp_guardrail.ts` (test 14) | With the denial JSON on stdin, the menu renders from `/dev/tty` (or `CONIN$`/`CONOUT$`), choice `1` exits `2` and writes nothing, and choice `2` records one exception scoped to the denied tool; `KONOHA_GUARD_NO_TTY=1` forces the fail-closed branch deterministically | `PASS` |
| **6. A failed database salvage names its reason** | `tests/test_db_recovery.ts` (test 9) | A garbage image returns `ok:false` with a non-empty `reason` that describes the underlying sqlite failure instead of a placeholder, a target-side failure is also described, and a table rejected by a binary-patched DDL is recorded in `rejectedObjects` without sinking its salvageable sibling | `PASS` |
| **7. The deployed plugin copy still resolves `src/`** | `tests/test_project_konoha_mcp_guardrail.ts` (tests 6, 7) | The tracked `.agents/plugins/konoha-mcp-guard/scripts/konoha_project_mcp_guard.ts` is a regular file byte-identical to the generator's output, every path under `.agents/` is a regular file rather than a symlink, and running the copy with `--hitl` and no controlling terminal exits `2` with the fail-closed briefing rather than a bare `Cannot find module` error | `PASS` |
| **8. The gated agent cannot mint its own exception** | `tests/test_project_konoha_mcp_guardrail.ts` (test 15) | A `Write` and an `rtk cp` naming `guardrail-exceptions.json` or `guardrail-audit.jsonl` are denied `GUARDRAIL_STATE_WRITE_DENIED`; an unconditional rule refuses to be recorded and is not covered by a forged store entry; an entry past the one-hour ceiling is pruned; a requested TTL is clamped; an ordinary write to `src/` stays allowed | `PASS` |
| **9. A schema row no build can parse is neutralised, not fatal** | `tests/test_db_recovery.ts` (test 8) | `createSchemaNeutralizedProbe` reproduces the source byte-for-byte except for the two bytes it comments out, the probe salvages the healthy sibling's rows while the poisoned table and its trigger stay absent, the staging probe is unlinked afterwards, a reason naming no object yields `null`, an object name that is not a bare identifier yields `null`, and a record with no separator is not repaired by reaching into the next row | `PASS` |


## Section 45: Code-Intel First-Use Indexing & the Resident Supervisor (v2.2.23)

Authoritative verification matrix for auto-indexing a root named for the first time, the async/read-only split, and the advisor charter that a row-less supervisor needs.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. A named-but-unindexed directory is indexed on first query** | `tests/test_code_intel_tools.ts` (auto-index leg) | `code_status` reports the root absent, `code_search` answers from it, `code_status` then reports one root | ✅ |
| **2. A directory that does not exist names what is indexed** | `tests/test_code_intel_tools.ts` (auto-index leg) | Error reads `root not indexed: <path> (indexed roots: …)` instead of a bare refusal | ✅ |
| **3. The async path never takes the blocking indexer** | `tests/test_code_intel_tools.ts` (async leg) | `indexRepository` is replaced by a throwing stub; `code_search_async` and `code_symbol_async` still return hits | ✅ |
| **4. `code_status` stays read-only** | `tests/test_code_intel_tools.ts` (auto-index leg), `src/code_intel/query.ts#status` | A root cleared by `code_remove` is not resurrected by a status call | ✅ |
| **5. A resident supervisor with no `agents` row still gets its charter** | `tests/test_advisor_realtime_monitor.ts` (charter leg) | Spawned advisor carries title, purpose, constraints, and instructions; the table stays at 9 rows | ✅ |
| **6. The sannin briefing carries an executable advisor spawn call** | `tests/test_cross_client_workflow_matrix.ts` (spawn-call leg) | Instructions name `spawn_call` or the CLI fallback for every client, not just `--idle` prose | ✅ |
| **7. A row left by an unfinished pass is retried, not answered from** | `tests/test_code_intel_tools.ts` (never-finished leg) | A root whose row is `stale` with `indexed_at NULL` still returns hits, and the row becomes `fresh` | ✅ |
| **8. A completed partial pass is reported as incomplete** | `tests/test_code_intel_tools.ts` (`index_incomplete` leg) | `code_search` on a `stale` root returns `index_incomplete: true` through `_formatSearchResponse` | ✅ |
| **9. A read-only session does not index on a read** | `tests/test_code_intel_tools.ts` (read-only legs) | `KONOHA_READONLY=1` and a detected `@genin` both return `root not indexed: …` and leave `code_status` empty | ✅ |
| **10. Concurrent first-use queries share one index pass** | `tests/test_code_intel_tools.ts` (dedupe leg) | Three parallel `code_search_async` calls reach the indexer exactly once | ✅ |
| **11. The advisor CLI fallback starts a process** | `tests/test_cross_client_workflow_matrix.ts` (fallback leg) | `advisor_spawn_directive.cli_fallback` carries `--execute` for every client that cannot spawn natively | ✅ |
| **12. An LSP override path containing spaces resolves** | `tests/test_code_intel_lsp.ts` (`testOverridePathWithSpaces`) | The quoted and array forms both resolve a `Program Files`-style interpreter path, and so does the quoted `KONOHA_LSP_COMMAND_OVERRIDE` form; the unquoted form reports `server binary missing` instead of silently resolving a prefix | ✅ |
| **13. A compiled `dist/bin` that escapes `dist/` never installs** | `tests/test_runtime_bundle_isolation.ts` | A planted `require('../../../src/platform_utils')` is reported, fails `assertRuntimeImportsSelfContained`, and is pruned by the runtime mirror; the synced tree then boots the CLI and the MCP server with no repo `src/` | ✅ |
| **14. A locked temp tree does not abort the suite** | `tests/test_genin_unified_retrieval.ts` (`finally`) | Cleanup retries, then reports the path it could not remove and lets the recorded result stand | ✅ |
| **15. A search after an aborted pass reads the tables the rollback left** | `tests/test_code_intel_hardening.ts#testContextAndPruningAndFtsRepair` | Pinning `options.rootResolved` keeps the search from re-indexing: the original symbol is still found, the aborted edit is not | ✅ |
| **16. The sannin payload stays under budget on the longest client** | `tests/test_e2e_install_upgrade_reinstall.ts` (payload leg) | Worst of the ten clients is under 3 400 bytes; the instruction points at `advisor_spawn_directive.spawn_call` instead of repeating it | ✅ |
| **17. A dead field is deleted, not documented as carried** | `tests/test_subagent_spawning_p0.ts` (per-client `supported_native`) | The startup descriptor keeps `supported_native` because a test asserts it; the markdown `directive` string no caller read is gone. A field nothing reads is not "carried". |

## Section 46: Open-Harness Spawning, Runtime Generative UI, Chunin Research & External Skill Import (v2.2.28)

Verification ledger for the `v2.2.28` feature additions on `feat/v2.2.28`, distinguishing `tests/run_all.ts`-executed suites from withheld `UNRELEASED_PREFIXES` suites (`test_yamanaka_*`).

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Uniform 8-client open-harness spawn** | `tests/test_uniform_harness_subagent_spawn.ts` | `buildSpawnDirective` uses one open-harness path (`OPEN_HARNESS_CLIENTS` from `HARNESS_BINARIES`), folds `agy` alias into `antigravity`, keeps fallback `--client <name>`, and skips blocking child spawns unless `KONOHA_AUTO_SPAWN=1` or injected spawner | Covered in CI (`tests/run_all.ts`) |
| **2. Opt-in runtime Generative UI streaming (`kui-1`)** | `tests/test_generative_ui_stream.ts`, `docs/architecture/GENERATIVE-UI-DSL.md` | `src/mcp/generative_ui/` (`dsl.ts`, `schema.ts`, `tokens.ts`, `renderer.ts`, `renderer_html.ts`, `router_stream.ts`, `index.ts`) validates chunked NDJSON frames with Zod, blocks `XSS_PAYLOAD` / `DISALLOWED_URL`, streams progressively via `onProgress.contentDelta` through Konoha's model router only, renders `GENERATIVE_UI_TARGETS` (`nextjs`, `sveltekit`, `nuxt`, `angular`) with per-framework Phosphor packages, root/child `list`/`table`/`button[action]` parity, and `KonohaGenerativeView` reserved-identifier fallback, and leaves `build_from_text` / `build_from_source` unchanged | Covered in CI (`tests/run_all.ts`) |
| **3. Chunin gap-driven deep research & cited reports** | `tests/test_chunin_deep_research_report.ts` (9 checks) | `runDeepResearchLoop` (`breadth` 1..5, `depth` 1..3, `nextBreadth = ceil(breadth / 2)`), `identifyGaps` (`>= 60%` `contentWords` coverage filter), `buildGapQueries`, `renderResearchReport` / `citedIndices` over collected `learnings`, honest empty-run report, and surfaced `errors`. **Caller boundary**: `chunin_knowledge.ts` only re-exports it while live MCP `chunin` routes through `runNodeSkillTool` in `src/file_tools_router.ts`, so `includeReport` has no MCP caller yet | Covered in CI (`tests/run_all.ts`) |
| **4. External skill format normalization & Guardian gate** | `tests/test_external_skill_install.ts` | `src/workflow/skill_import_layouts.ts` detects `repo-skills`, `claude-skills`, `hermes-skills` (`~/.hermes/skills/<name>`), and `single-skill` trees under allowlist/symlink/size bounds; `src/workflow/skill_import_installer.ts` + `konoha skill import` run `skill_guardian` before writing to the active skill root | Covered in CI (`tests/run_all.ts`) |
| **5. Yamanaka asset handoff & Headless Forma 3D PBR/material specs** | `tests/test_yamanaka_asset_handoff.ts`, `tests/test_yamanaka_forma_pipeline.ts` | `src/mcp/three_asset/asset_handoff.ts` (`manifest.json` 1.0.0), geometry/CSG/relief/extrusion/headless Forma 3D and `studio3d/` updates verified offline. **QA policy boundary**: `test_yamanaka_asset_handoff.ts` and `test_yamanaka_forma_pipeline.ts` are withheld from `tests/run_all.ts` by `UNRELEASED_PREFIXES = ['test_yamanaka_']` under `/^2\.2\./`; Yamanaka stays excluded from automated QA | Withheld from CI (`UNRELEASED_PREFIXES`) |

## Section 47: 6-Harness Interactive Enforcement, Stop/Settle Gate & Jonin Skill Preview Recovery (v2.2.29)

Verification ledger for the Issue `#57` fixes on `feat/v2.2.29` across interactive `/konoha` hooks, parent `spawn_pending` write locking, `Stop`/`session_stop`/`agent_before_settle` Gate 2 guards, and Jonin skill preview length.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Interactive Claude & Command Code session + Stop gate** | `tests/test_ownership_and_hook_scoping.ts` | Non-`/konoha` transcripts exit `0` untouched; `/konoha` active workflows (`~/.konoha/runtime/active_sessions.json`) enforce native/bash guardrails, deny parent inline `Edit`/`Write`/`write_file` during `spawn_pending`, allow in-flight `Agent`/`Task` child writes (`PreToolUse`/`PostToolUse`), block `Stop` before Gate 2 (`stop_hook_active` loop-guarded), and allow `awaiting_human` + `complete` | Covered in CI (`tests/run_all.ts`) |
| **2. Pi `/konoha` command & OMP `konoha-blocker.ts` deployment** | `tests/test_ownership_and_hook_scoping.ts`, `tests/test_omp_manager.ts` | `src/pi_blocker_template.ts` registers `/konoha`, `konohaEvaluateWriteGuard`, and `agent_before_settle`; `src/omp_manager.ts` deploys `~/.omp/agent/extensions/konoha-blocker.ts` (`src/omp_blocker_template.ts`) with `session_stop`, `konohaEvaluateWriteGuard`, and `code_search` (zero retired `semble`) | Covered in CI (`tests/run_all.ts`) |
| **3. OpenCode `plugins/konoha.ts` enforcement plugin** | `tests/test_opencode_lazy_tool_surface.ts` | `ensureOpenCodeSetup` writes `~/.config/opencode/plugins/konoha.ts` (`src/opencode_plugin_template.ts`) enforcing `tool.execute.before`, `chat.message`, `command.execute.before`, and `konohaEvaluateWriteGuard` | Covered in CI (`tests/run_all.ts`) |
| **4. Jonin skill preview & `full_sdlc` routing recovery** | `tests/test_build_spec_framework_parity.ts`, `tests/test_command_routing_and_spawning.ts` | `fetchSkillPreview` (`260` chars, stripped frontmatter) embeds `jonin-skill/reference-style-design` (`>= 180` chars) inside `< 12000 B` `buildFromText` payloads; `_loadSkillsContent` strips frontmatter and loads `320`-char previews within `8,000` B; website nouns & expanded `/konoha` template stay on `full_sdlc` | Covered in CI (`tests/run_all.ts`) |

## Section 48: Self-Upgrade Owning-PM Resolution, Neutral CWD & Tarball Hardening (v2.2.30)

Verification ledger for the `konoha upgrade --yes` fix on `feat/2.2.30` across `bin/commands/upgrade.ts`, `bin/lib/upgrade_pm.ts`, `bin/lib/upgrade_registry.ts`, and `bin/lib/runtime_mcp.ts`.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Neutral CWD & caller workspace isolation** | `tests/test_upgrade_failure_reporting.ts`, `tests/test_e2e_install_upgrade_reinstall.ts` | `resolveNeutralPmCwd` selects `os.tmpdir()` (falling back to `os.homedir()`) and `buildPmSpawnEnv` clears inherited `INIT_CWD`, `npm_config_local_prefix`, `npm_lifecycle_*`, and `npm_package_json` while setting `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` and `npm_config_min_release_age=0` / `npm_config_minimum_release_age=0` | Covered in CI (`tests/run_all.ts`) |
| **2. Owning-PM ordering & pnpm bin-dir safety** | `tests/test_upgrade_failure_reporting.ts` | `detectOwningPackageManager` orders `npm`/`pnpm`/`yarn` candidates with the owning PM first across Stage 1 registry specs, Stage 2 validated direct `.tgz` URLs, and Stage 3 `github:andycungkrinx91/konoha#<tag>` fallbacks; `resolvePnpmBinDir` rejects relative, `%`-expanded, or shell-metacharacter paths and syncs Windows `Path`/`PATH` | Covered in CI (`tests/run_all.ts`) |
| **3. Registry `.tgz` URL, semver tag & cache guards** | `tests/test_upgrade_failure_reporting.ts` | `buildRegistryTarballUrl` accepts case-insensitive `.tgz` tarballs while blocking `.tar.gz`, `%`, and unsafe URLs; `upgrade_registry.ts` validates strict semver tags, `http:`/`https:` host URLs, and malformed `.version_cache.json` files without silent failures | Covered in CI (`tests/run_all.ts`) |
| **4. Runtime mirror symlink & MCP probe bounds** | `tests/test_upgrade_failure_reporting.ts`, `tests/test_runtime_bundle_isolation.ts` | `isUnderRuntimeMirror` checks `realpathSync` targets, `purgePackageCaches` falls back safely when `tmpdir()` is unavailable, and `smokeTestKonohaFilesMcp` bounds launcher spawns with `timeout` + `SIGKILL` | Covered in CI (`tests/run_all.ts`) |

## Section 49: Zero-Leakage Credential Vault (v2.2.33)

Verification ledger for Phases 1–4 of the Zero-Leakage Credential Vault across primitives, kernel crypto/store, domain broker/policy, MCP (`vault_list`/`vault_run`), human-only CLI/TUI, Web UI `/vault`, local LXC container test, and Playwright E2E.

| # | Test Case / Feature | Verification Method | Expected Result | Status |
|---|---|---|---|---|
| **1. Phase 1 always-on 8-client secret perimeter & exact scrubber** | `tests/test_vault_perimeter_phase1.ts` | Always-on Tier A hooks deploy across all 8 clients (including Codex `hooks.json` + `konoha-vault.rules`), block `.env*`/`*.pem`/`~/.ssh/*`/`~/.konoha/.vault_*`/`konoha.db` even outside `/konoha`, and `scrubExactSecrets` removes raw/URL/Base64/hex/PEM secret variants | Covered in CI (`tests/run_all.ts`) |
| **2. Phase 2 `enc:v3:` AAD, 3-tier key provider, schema `v12`, atomic rekey** | `tests/test_crypto_vault.ts`, `tests/test_vault_kernel_phase2.ts`, `tests/test_schema_traceability.ts`, `tests/test_schema_migrations_and_lifecycle.ts` | All 7 kinds CRUD with zero metadata leakage; raw SQL row-swap/rename/kind/key_version tamper fails closed; missing `.vault_key`/`.vault_salt` fails closed on `enc:v3:`; passphrase lock/unlock/TTL, mock `os_keychain`, atomic rekey rollback, schema `v11 -> v12` (`56` base / `40` declared), and backup/restore round-trip | Covered in CI (`tests/run_all.ts`) |
| **3. Phase 3 Vault broker, policy, SSRF guard, ephemeral injection & scrubbing** | `tests/test_vault_broker_phase3.ts` | Pre-decryption host/tool/command policy + HITL gate, SSRF loopback/metadata block, ephemeral `0600` SSH/kubeconfig cleanup in `finally`, env scrub, and two-way exact secret scrubbing on stdout/stderr | Covered in CI (`tests/run_all.ts`) |
| **4. Phase 4 MCP (`vault_list`/`vault_run`), human-only CLI & live-session-only Web API** | `tests/test_vault_phase4_mcp_cli_api.ts` | MCP exposes 60 canonical tools (`vault_list` metadata-only, `vault_run` brokered, zero secret-read MCP tool); CLI blocks argv secret flags & enforces 7-gate `view --reveal`; `/api/v1/vault/*` rejects `.session_token`-only auth with `403` and serves live browser sessions + SSE HITL | Covered in CI (`tests/run_all.ts`) |
| **5. Local LXC SSH + HTTP brokered execution** | `rtk node scripts/test_vault_lxc.ts` | Real SSH key + HTTP token brokered execution against a disposable local LXC container with zero raw secret leakage in stdout, stderr, or `vault_audit` | On-demand local LXC test |
| **6. Web UI `/vault` Playwright E2E** | `rtk pnpm exec playwright test tests/e2e/vault.spec.ts` | Login, navigate to `/vault`, create/import/manage/rotate/delete credentials, verify zero plaintext in DOM/API responses, audit log display, passphrase lock/unlock, and live SSE HITL toast approve/deny | Standalone Playwright E2E |
