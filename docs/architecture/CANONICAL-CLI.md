# Konoha Canonical CLI Specification

**Document Version:** 1.7.0 (Konoha v2.2.45)  
**Date:** 2026-11-16  
**Status:** Authoritative CLI Command Reference

---

## 0. Runtime Prerequisite

`konoha` requires **Node.js >= 24.0.0**. `packages/kernel/src/sqlite_driver.ts` loads `node:sqlite`, which ships only in Node 24 and later. `apps/cli/src/cli.ts` (`@konoha/cli`, invoked via the root `bin/cli.ts` shim) checks the major version before requiring any runtime module and exits 1 with `Konoha requires Node.js >= 24.0.0 (found <v>).` when the requirement is unmet. Do not document a lower floor.

Package manager for development and builds: `pnpm@12.16.1`, pinned through `package.json#packageManager`.

---

## 1. Primary Commands

The Konoha CLI (`konoha` or `node bin/cli.ts`, backed by `@konoha/cli` in `apps/cli/`) exposes strictly one canonical command per operation. Dispatch order is `dispatchCoreCommand` → `dispatchServiceCommand` → `dispatchAgentCommand` in `apps/cli/src/cli.ts` (shimmed by `bin/cli.ts`); an unhandled command prints `Unknown command: <cmd>` and exits 1.

| Command | Arguments / Flags | Description |
|---|---|---|
| `konoha agent` | `<subcommand> [args]` | Configure 9 official Ninja subagents (list, create, toggle skills, models config, delete, status) |
| `konoha akatsuki` | `<subcommand> [options]` | Manage Akatsuki red-team security controls, lab sandbox, and tool isolation |
| `konoha auth` | `reset` | Reset local Web console administrative password to default (`konohagakure`) |
| `konoha bridge` | `<subcommand> [options]` | Manage Konoha Bridge Router (status, list, create, delete, enable, disable, start, stop, restart, models) |
| `konoha clean` | `[--no-vacuum]` | Clean stale runtime artifacts, dead PIDs, old backups, and reclaim disk space in `~/.konoha/` |
| `konoha code` | `<status\|index> [path] [options]` | Inspect native AST + FTS5 code-intelligence roots (`status`) or index a repository (`index`) |
| `konoha config` | `<list\|get\|set\|unset\|backup\|backups\|restore> [args]` | Manage global config in `~/.konoha/config.json` and client configuration backups/restores |
| `konoha cve` | `<lists\|get\|search\|status\|indexer> [args]` | Query local Native CVE Intelligence database (`v13`) and manage 5-source authoritative feed indexing |
| `konoha data` | `<subcommand> [options]` | Manage SQLite session history, Schema v8 knowledge brain (correct, withdraw, history, graph, maintain, revert), backup, and FTS5 |
| `konoha db` | `<check\|restore> [path] [options]` | Verify SQLite database integrity and recover from verified backups or table salvage |
| `konoha detect-ai` | `<target> [--json]` | Scan website URL or project files for AI fingerprints (Human-Built Index) |
| `konoha detect-docs` | `<target> [--json]` | Scan documents or text with local structure and writing-pattern heuristics |
| `konoha dev`, `konoha run dev` | `[dir] [--port <n>] [--url <url>] [--no-open] [--once] [--json]` | Launch the project's `dev` server (`pnpm`/`npm`/`yarn`/`bun`), stream logs, wait for HTTP readiness, and auto-open browser unless suppressed |
| `konoha doctor` | None | Run self-healing diagnostics on environment and configurations |
| `konoha embed` | `[options]` | Rebuild vector embeddings for all skills (calls `migrate` with implied `--rebuild-embeddings`) |
| `konoha help` | `[-h] [--help]` | Show interactive educational help menu |
| `konoha init` | `[-y\|--yes] [--force] [--client=<name>] [--no-project] [--with-red-team] [--no-embed]` | Initialize MCP servers, database tables, and configure detected coding clients in global user directories only (`--no-project` is always enforced); unconditionally runs `cleanStaleRuntimeFiles()` and `installFileTools(true)` with forced full replacement (no legacy skip or `HOME/.agents/skills` template fallback), runs the migration pass, and stops a UI listener it owns when `--force` is set |
| `konoha leak-check` | `[path] [--json]` | Scan local files, logs, or task artifacts for exposed credentials using the fail-closed sanitizer (`#105`) |
| `konoha migrate` | `[--clean] [--rebuild-embeddings] [--skip-embeddings] [--skills-dir <path>] [--force]` | Ingest and index agent skills into SQLite FTS5 (strictly non-destructive: preserves existing user skills; `--clean` is an explicit opt-in) |
| `konoha mode` | `[hitl|safe|yolo|autonomous] [options]` | Switch HITL gate mode vs YOLO intent per project workspace |
| `konoha project` | `<subcommand> [options]` | Manage persistent project workspaces, detected stacks, and invariants (including `hitl_mode`) |
| `konoha queue` | `<subcommand> [args]` | Background task prompt queue and execution worker |
| `konoha reinstall` | `[options]` | Shorthand for `konoha init --force` (clean reinstallation of MCP servers and configurations) |
| `konoha run-agent` | `<agent> [options]` | Run a specialist subagent out of process with Kage review (`--parallel --agents a,b`) |
| `konoha savings` | None | Display token savings metrics and visual reduction percentages |
| `konoha search` | `<query> [--num=<n>] [--depth=<d>] [--json]` | Zero-API-key multi-source web search (SearXNG, DuckDuckGo, Wikipedia) |
| `konoha service` | `<install\|uninstall\|start\|stop\|restart\|status>` | Manage the boot-time OS service (systemd / launchd) that runs `konoha ui start` |
| `konoha skill` | `<subcommand> [args]` | Manage skills (list installed, search public registry, add/remove, embed/unembed) |
| `konoha soul` | `[--json]` | Display Ninja's Soul doctrine, tenets, and archetype spirits |
| `konoha status` | None | Display system health, client configurations, and database stats |
| `konoha task` | `<list\|show\|plan\|brief\|todo\|slop\|delete\|clear> [options]` | Native SDLC governance tasks, plan/brief/todo inspection, readiness gates, and audits |
| `konoha telegram` | `<subcommand> [options]` | Manage Telegram bot task reporting and two-way remote prompting |
| `konoha test` | None | Run integration diagnostics against the MCP server |
| `konoha tui` | None | Launch interactive terminal UI for subagent and system management (`konoha agent list --tui`) |
| `konoha ui` | `<start\|build> [options]` | Run the local Web Configuration UI in the foreground (`start`, blocking) or rebuild its bundle (`build`); port 1404 |
| `konoha uninstall` | None | Safely remove Konoha MCP server (leaves custom skill files intact) |
| `konoha upgrade` | `[--yes\|-y] [--force]` | Upgrade the global Konoha installation in place with forced package-manager flags (`--force`, plus `--prefer-online --no-cache` on npm), followed by `runForcedRuntimeSync()` (cache purge, runtime cleanup, file-tools install, CLI sync, DB migration, template skill sync) and stale mirror pruning. Exits 1 when no package manager can install the target or when `PATH` version verification fails |
| `konoha vault` | `<subcommand> [options]` | Manage Zero-Leakage Credential Vault secrets, policies, brokered execution (`run`), passphrase locking, audit logs, and TUI (`list`, `run`, `add`, `view`, `delete`, `import`, `rotate`, `rekey`, `unlock`, `lock`, `policy`, `audit`, `doctor`) |
| `konoha version` | `[-v] [--version]` | Display installed CLI version and check npm registry for updates |
| `konoha webhook` | `<subcommand> [options]` | Manage outbound SDLC event webhooks (list, add, test, enable, disable, delete) |
| `konoha yamanaka` | `"<prompt>" [--preset <name>] [--mode 2d\|3d] [--list-presets] [options]` | Generate 2D anime or 3D assets with curated studio presets (`product_shot`, `character`, `room`, `logo_3d`, `cinematic`) |

---

## 2. Command Sub-Namespaces

### 2.1 Web UI (`konoha ui`)
- `konoha ui start [--port <port>] [--host <host>] [--no-open]`: Run the administrative UI in the foreground on port 1404; the terminal blocks until `Ctrl+C`. A second `start` on a port that is already listening exits 1 instead of running a duplicate.
- `konoha ui build`: Build the SvelteKit UI with Vite and the Node adapter.
- `konoha service <install|uninstall|start|stop|restart|status>`: Manage the OS-level background user service (`systemd` on Linux, `launchd` on macOS).

### 2.2 Bridge Router (`konoha bridge`)

- `konoha bridge list`: List all configured bridges, models, and provider endpoints.
- `konoha bridge status`: Display router status, active ports, and sidecar availability.
- `konoha bridge create`: Add a bridge.
- `konoha bridge enable <name>`: Enable routing to a configured bridge.
- `konoha bridge disable <name>`: Temporarily disable a bridge.
- `konoha bridge delete <name>`: Remove a bridge configuration.
- `konoha bridge start`: Start the proxy gateway listening on port 19999.
- `konoha bridge stop`: Terminate running proxy gateway process.
- `konoha bridge restart`: Restart the proxy gateway process.
- `konoha bridge models`: Display available models served across all active bridges. Run `konoha bridge status` first.

### 2.3 SDLC Governance (`konoha task`)

- `konoha task list [--status <status>] [--limit <n>]`: List tasks
- `konoha task show <task_id>`: Display task metadata, plan/brief/todo summary, DoR checks, and validation evidence
- `konoha task plan <task_id>`: Print recorded `PLAN.md` / `status.json` action plan and artifact path
- `konoha task brief <task_id>`: Show synthesized execution brief, objective, and criteria
- `konoha task todo <task_id>`: List workflow TODO slices (`todo`/`todos`), agent owners, and completion state
- `konoha task slop <task_id>`: View Delivery Gate findings
- `konoha task delete <id> [--all] [--status <s>]`: Delete one task or bulk-delete matching tasks by status
- `konoha task clear [--status <s>] [--project <p>]`: Clear tasks from SQLite so stale task records never linger across sessions.

### 2.4 Agent Management (`konoha agent`)

- `konoha agent list [--tui]`: List all 9 official ninja subagents and their assigned skills.
- `konoha agent create <agent-name> [options]`: Create a custom subagent (`--title`, `--purpose`, `--instructions`, `--keywords`).
- `konoha agent skill [agent-name]`: Toggle skills.
- `konoha agent models [config] [agent-name]`: Interactively configure a bridge-served model (or `--model <id>`).
- `konoha agent delete <agent-name>`: Permanently delete an agent and prune its historical statistics.
- `konoha agent status`: Display runtime call frequency and prompt hook status. Read-only.

### 2.5 Skill Management (`konoha skill`)

- `konoha skill list`: List all custom skills currently installed in the village.
- `konoha skill search <query>`: Find skills on `skills.sh`.
- `konoha skill add <name|url> [name]`: Install a skill from registry or Git repository.
- `konoha skill import <path|url> [skill-name]`: Import and normalize `repo-skills`, `claude-skills`, `hermes-skills` (`~/.hermes/skills/<name>`), or `single-skill` trees in staging under symlink/byte bounds and enforce `skill_guardian` before installation.
- `konoha skill remove <name>`: Uninstall a skill from local environment.
- `konoha skill <name> embed <agent>` (or `embed <skill> <agent>`): Embed an installed skill into a specific subagent.
- `konoha skill <name> unembed <agent>`: Remove an embedded skill from a specific subagent.
- **Rule Invariant:** `konoha skilladd` is prohibited. Never use it.

### 2.6 Inbound Prompt Queue (`konoha queue`)

- `konoha queue list`: List recent tasks.
- `konoha queue next`: Print next pending prompt for execution.
- `konoha queue run`: Process and execute next pending prompt.
- `konoha queue start-worker`: Run autonomous background queue worker.
- `konoha queue complete <id> [summary]`: Mark prompt task as completed.
- `konoha queue cancel <id>`: Cancel a pending task.
- `konoha queue help`: Help.

### 2.7 Project Workspaces & Context (`konoha project`)
- `konoha project context [path]`: View detected stack, package manager, and architectural invariants.
- `konoha project list`: List all tracked project workspaces.
- `konoha project memory [path]`: List persistent memories and episodic learnings for a workspace.
- `konoha project add [path] <summary>`: Save architectural invariants or rules for a project.
- `konoha project set <dor-mode|review-mode|hitl-mode> <val> [path]`: Configure SDLC DoR gate mode, review mode, or HITL approval gates.
- `konoha project delete <path|hash>`: Remove a project workspace profile.
- `konoha project delete-memory <id>`: Remove a single episodic learning item by ID.
- `konoha project prune [path]`: Prune all episodic learnings for a project workspace.

### 2.8 Database & Knowledge Brain (`konoha data`, `konoha db`)

- `konoha data view`: Show disk size and stats.
- `konoha data memory [agent]`: List saved persona rules, preferences, and episodic memories per agent.
- `konoha data add <agent> <txt>`: Save a persistent rule or preference for an agent persona.
- `konoha data search <query>`: Search saved knowledge and memories across agents.
- `konoha data delete <id>`: Remove a saved memory item by ID.
- `konoha data correct <id> <text>`: Correct/supersede a memory while preserving audit history.
- `konoha data withdraw <id>`: Withdraw or invalidate a memory without losing audit history.
- `konoha data history <id>`: View provenance, audit timeline, and supersession chain.
- `konoha data graph <id>`: Traverse deterministic knowledge relations and evidence.
- `konoha data maintain [--apply]`: Run conservative memory maintenance (dry-run by default).
- `konoha data revert <id>`: Revert a reversible audit event or maintenance run.
- `konoha data export`: Export indexed skills and database knowledge to a Markdown report.
- `konoha data backup [path]`: Non-blocking online SQLite database snapshot via `VACUUM INTO`, also copying `.vault_salt` and `.vault_key` sidecars as `<backup>.vault_salt` and `<backup>.vault_key` (mode `0600`).
- `konoha data rebuild-fts`: Rebuild all FTS5 full-text search indexes (`skills_fts`, `persona_memories_fts`).
- `konoha data prune [--retention <days>]`: Clean old sessions and prune `tool_calls` older than the retention period (default 90 days) while preserving memories; `konoha data prune` deletes immediately with no confirmation or automatic backup, so run `konoha data backup` first. The cumulative "alltime" count in `getAgentStats()` counts only data recorded since the last prune.
- `konoha data vacuum`: Defragment and compress SQLite database file.
- `konoha data check` / `konoha data restore [path]`: Integrity verification and recovery aliases delegating to `packages/kernel/src/db_recovery.ts` (restoring paired `.vault_salt` / `.vault_key` sidecars alongside the database).
- `konoha db check [path]`: Run `PRAGMA integrity_check` and quick check on target DB.
- `konoha db backup [path] [--to <bcp>] [--force]`: Create an online SQLite backup (`VACUUM INTO`) paired with `.vault_salt` and `.vault_key` sidecars (mode `0600`).
- `konoha db restore [path] [--from <backup>] [--force]`: Restore database from verified backup or salvage damaged tables, atomically restoring paired `.vault_salt` and `.vault_key` sidecars (mode `0600`) when present.

### 2.9 Web Search (`konoha search`)
- `konoha search <query> [--num=<n>] [--depth=standard|deep] [--json]`: Multi-source web search via SearXNG, DuckDuckGo, and Wikipedia.
- `konoha search status`: Display active search chain, elected instances, and log size.
- `konoha search prune`: Prune cached instances and query logs.

### 2.10 Remote Notifications (`konoha telegram`)

- `konoha telegram status`: Show status.
- `konoha telegram config [options]`: Configure bot token, chat ID, and mode (`--token`, `--chat-id`, `--mode <one_way|two_way>`).
- `konoha telegram test`: Send verification test message.
- `konoha telegram enable` / `konoha telegram disable`: Toggle Telegram notifications.
- `konoha telegram start-poller` / `konoha telegram stop-poller`: Manage two-way inbound polling listener.

### 2.11 Akatsuki Security (`konoha akatsuki`)
- `konoha akatsuki status`: Display Akatsuki security status, engine, and lab isolation.
- `konoha akatsuki mode <blue|red>`: Switch the lab engine mode. Blue is defensive-only; Red enables offensive probes strictly inside the isolated `akatsuki-lab`.
- `konoha akatsuki env <docker|lxc>`: Select the lab container backend.
- `konoha akatsuki redteam <enable|disable>`: Toggle Red-Team offensive execution in the isolated sandbox (disable fails closed).

### 2.12 Execution Mode (`konoha mode`)
- `konoha mode [hitl|safe|yolo|autonomous] [--project <path>] [--json]`: Switch HITL gate mode vs YOLO intent per project workspace.

### 2.13 Outbound Webhooks (`konoha webhook`)

- `konoha webhook list`: List webhooks.
- `konoha webhook add <name> <url> [options]`: Add a new outbound webhook (`--auth`, `--token`, `--header`).
- `konoha webhook test <id>`: Dispatch immediate test payload to webhook.
- `konoha webhook delete <id>`: Remove a webhook integration.
- `konoha webhook enable <id>` / `disable <id>`: Toggle webhook delivery.

### 2.14 Client Configuration Backup & Restore (`konoha config`)
- `konoha config backup --client=<name|all> [--scope=<global|project|all>]`: Back up client configurations under `~/.konoha/backups/configs/`.
- `konoha config backups [--client=<name|all>]`: List recorded configuration snapshots.
- `konoha config restore --client=<name|all> [--scope=<global|project|all>] [--from <snap> --to <target>]`: Restore client configuration from backup.

### 2.15 Yamanaka 2D/3D Studio (`konoha yamanaka`)
- `konoha yamanaka --list-presets [--json]`: Print the five built-in presets (`product_shot`, `character`, `room`, `logo_3d`, `cinematic`) with default mode, quality preset, target polycount, and description.
- `konoha yamanaka "<prompt>" [--preset <name>] [--mode 2d|3d] [--quality <level>] [--compute <mode>] [--polycount <n>] [--resolution <n>] [--run] [--json]`: Resolve a preset and prompt into normalized graph inputs; omit `--run` to inspect configuration cleanly, or add `--run` (`--execute`) in `3d` mode to execute `runYamanaka3DGraph`.

---

### 2.16 Real-Time Live Builder (`konoha dev`, `konoha run dev`)
- `konoha dev [dir] [options]` / `konoha run dev [dir] [options]`: Validate `package.json#dev`, auto-detect the package manager (`pnpm`, `npm`, `yarn`, or `bun`) from lockfiles and `PATH`, spawn `<pm> run dev` with `shell: false`, stream stdout/stderr while discovering local HTTP URLs, wait for HTTP readiness, and launch the local browser unless `--no-open`, `CI`, `KONOHA_DOCKER=1`, `KONOHA_HEADLESS_TEST=1`, or `NO_BROWSER=1` is set.
- Options: `--port <n>`, `--url <url>`, `--no-open`, `--once` (verify readiness and cleanly terminate the process tree), `--json`, `-h` / `--help`.

---

### 2.17 Zero-Leakage Credential Vault (`konoha vault`)
- Interactive TUI: `konoha vault` (human TTY opens Vault TUI; non-TTY prints usage).
- `konoha vault list [--kind <k>] [--host <h>] [--json]`: Metadata-only listing.
- `konoha vault run <alias> --tool <t> [--target <h>] [--cwd <dir>] [--inject-mode env|stdin] [--timeout-ms <ms>] [--method <M>] [--path <P>] [--header "K: V"] [--body <text>] [--stdin <text> | --stdin-pipe] [--env "K=V"] [--arg <val>] [--json] [-- <args...>]`: Execute brokered external CLI/HTTP calls through `runVaultBroker` (`docs/VAULT-GUIDE.md`).
- `konoha vault add <alias> --kind <k> [--hosts a,b] [--tools t1,t2] [--approval policy] [--stdin]`: Masked TTY or stdin JSON creation (secret CLI flags hard-blocked).
- `konoha vault view <alias> [--reveal] [--json]`, `delete <alias> [--yes]`, `import --from ssh|kubeconfig|aws <path> --name <alias>`, `rotate <alias> [--stdin]`, `rekey`, `unlock [--ttl-min <n>] [--init]`, `lock`, `policy set <alias> ...`, `audit [--cred <n>] [--limit <n>] [--json]`, `doctor [--json]`.

### 2.18 Local Credential Leak Scanner & Pre-Model Wrapper (`konoha leak-check`)
- `konoha leak-check [path] [--json]`: Scans local workspace files, logs, or task artifacts with the shared fail-closed credential sanitizer (`packages/primitives/src/result_sanitizer.ts` and `packages/kernel/src/leak_scanner.ts`), emitting keyed HMAC-SHA256 metadata-only findings without printing raw secret bytes.
- `konoha leak-check --wrap [--session <id>] [--mask-pii] -- <cmd...>`: Executes `<cmd...>` without shell interpolation (`packages/kernel/src/leak_wrapper.ts`), runs the sanitizer self-test, and sanitizes both `stdout` and `stderr` fail-closed before writing any output; used as the required pre-model-sanitizing wrapper on harnesses that cannot rewrite shell output natively (Cursor, Command Code).

### 2.19 Native CVE Intelligence (`konoha cve`)
- `konoha cve lists <CRITICAL|HIGH|MEDIUM|LOW> [--kev] [--limit <n>] [--json]`: List stored CVEs filtered by severity tier and optional CISA KEV status.
- `konoha cve get <CVE-ID> [--json]`: Show normalized CVE details, CVSS vectors, affected packages, and authoritative references.
- `konoha cve search <query> [--severity <level>] [--kev] [--limit <n>] [--json]`: Run isolated FTS5/vector hybrid search over `cve_fts` and `cve_chunk_embeddings`.
- `konoha cve status [--json]`: Report indexed CVE totals, severity counts, KEV counts, and per-source freshness.
- `konoha cve indexer <status|doctor|sync|build|rebuild|retry> [options]`: Inspect checkpoints and jobs (`status`/`doctor`), ingest authoritative feeds (`cve_v5`, `nvd`, `cisa_kev`, `first_epss`, `osv` via `sync`), build or rebuild isolated FTS5/vector chunks (`build`/`rebuild`), or retry failed jobs (`retry`) with automatic CPU fallback.

## 3. Install and Upgrade Semantics

Three install modes, never blurred:

| Mode | Invocation | Effect |
|---|---|---|
| Persistent global install | `npm config set allow-scripts=onnxruntime-node,protobufjs --location=user` then `npm i -g konoha-mcp@latest` (or one-shot `npm install -g --allow-scripts=onnxruntime-node,protobufjs konoha-mcp@latest`, or `npm install -g ./konoha-mcp-<version>.tgz` for a packed tarball) | Permits transitive `onnxruntime-node`/`protobufjs` scripts on npm 11+, then installs the CLI. `konoha-mcp` `package.json` declares zero install lifecycle scripts (`preinstall`/`install`/`postinstall`); Konoha's zero-network `dist/src/postinstall_sanitize.js` (`playwright-core` Windows `.ps1` cleanup) runs via custom installers (`scripts/install.sh`, `scripts/install.ps1`), `src/deploy_installer.ts`, idempotent lazy `bin/cli.ts` startup, and `bin/commands/upgrade.ts`. Runtime setup happens on the next `konoha init --yes` (or `konoha upgrade` on an existing tree). |
| In-place upgrade | `konoha upgrade` | Detects the package manager, installs the target version globally, re-syncs runtime and client configs, then verifies the version. |
| Ephemeral run | `npm exec --yes --package=konoha-mcp@latest -- konoha --version` | Runs the CLI without installing it. Never claims to have performed a global install. |

`konoha upgrade` failure contract:

1. **Package install fails**: candidate package managers (`npm`/`pnpm`/`yarn` ordered with the owning PM first under neutral `tmpdir` isolation, `min-release-age=0`, `--ignore-scripts`, and `PNPM_HOME` retries), the validated direct npm registry `.tgz` tarball fallback, and the GitHub fallback fail → print `Upgrade aborted: no package manager could install konoha-mcp@<v>.`, state that the existing installation was not modified, print the `npm install -g konoha-mcp@<v>` recovery, and `process.exit(1)`. The post-upgrade lifecycle does not run.
2. **Verification fails**: the package install succeeded but `<cli> --version` produced no version → print `Upgrade verification failed: ...` and `process.exit(1)`. The reported version is never assumed; there is no fallback that returns the requested target version.
3. **Interrupted on Windows**: Windows cannot replace a global package while a process from it is running. `konoha upgrade` writes `~/.konoha/.upgrade_pending.json` with `{ target, startedAt }` before replacement and clears it only after verification. Any later `konoha` start that finds the marker prints `Upgrade to <target> was interrupted. Re-run "konoha upgrade --yes".` and continues normally; the marker never blocks a command.
4. **Not initialized**: a bare `konoha` from a global install that has no `~/.konoha` runtime prints `Runtime not initialized. Run "konoha init --yes" first.` instead of a `MODULE_NOT_FOUND` stack.

---

## 4. Platform Verification Status

| Platform | Status |
|---|---|
| Linux x64 | **yes**:`ubuntu-latest` shards and the `checks`/`seed` jobs pass on run `44926621746` at `89e840ff` |
| Windows 11 x64 | **yes**:`windows-latest` shards and the `checks`/`seed` jobs pass on run `44926621746` at `89e840ff` |
| macOS arm64 | **yes**:`macos-latest` `checks`, all four shards, and the golden-seed build pass on run `44224126588` at `7f312c1f` (that run predates the move to four macOS shards); slowest shard 741 s |

Repo is public, so `macos-latest` is arm64. Do not mark the matrix green while any shard is
queued, running, or failing; see `docs/CI.md` for live matrix details. A cancelled macOS job
with `steps: 0` and a `BlobNotFound` log is a runner-acquisition failure on GitHub's side, not
a test failure; re-run it.
