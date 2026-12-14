# Cursor IDE & Cursor CLI Setup Guide

Konoha **v2.2.33** supports **Cursor IDE** and **Cursor CLI** alongside Antigravity, Claude Code, OpenCode, Command Code, Codex, Pi, and OMP. The same `konoha` + `aislop` MCP stack and nine ninja subagents work across all environments.

## RTK (Rust Token Killer) — Token-Optimized Shell

If you have [`rtk`](https://github.com/rtk-ai/rtk) installed on your system (`cargo install --git https://github.com/rtk-ai/rtk`), Konoha will automatically deploy an RTK rule to `~/.cursor/rules/rtk.mdc` on `konoha init`. This rule instructs the agent to prefix all shell commands with `rtk` to minimize token consumption:

```bash
rtk git status
rtk pnpm test
rtk pnpm build
rtk node scripts/lint.ts
```

Meta commands like `rtk gain` show token savings, and `rtk discover` finds missed RTK opportunities. RTK cuts up to 90% of bash output on common operations, and if `rtk` is absent, Konoha skips it. Done.

## Prerequisites

- **Cursor IDE** or **Cursor CLI** installed
- **Node.js** ≥ 24.0.0 (via nvm, Homebrew, or system package; uses built-in `node:sqlite` with FTS5, zero external native compilation)
- Agent skills in `~/.agents/skills/` (with `SKILL.md` files) — `~/.agents/skills/` is the canonical local skill source indexed in SQLite; `konoha init` also synchronizes Konoha-owned skill files across global client skill directories including `~/.cursor/skills/`.

### Cross-Platform Notes

Status: **Linux x64 and Windows 11 x64 (`docker/windows-vm`) verified at 2.2.32**; macOS container sandbox (`KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox`) and `.github/workflows/cross-platform.yml` (`macos-latest`, `windows-latest`, `ubuntu-latest`) cover the full 3-OS matrix (see `docs/CI.md`).

| OS | Node.js 24+ Install | Cursor Setup |
|----|-----------------|--------------|
| **Linux** | `curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -` | Standard install |
| **macOS** | `brew install node` or `nvm install 24` | Standard install |
| **Windows (native)** | [nodejs.org](https://nodejs.org/) or `nvm install 24` + `nvm use 24` | Standard install |
| **Windows (WSL)** | Same as Linux | Run Cursor inside WSL for full integration |

## Step 1: Install Konoha (Auto-Setup)

Three modes — pick one:

```bash
# Persistent global install (allowlist transitive embedding scripts for npm 11+), then wire Cursor:
npm config set allow-scripts=onnxruntime-node,protobufjs --location=user
npm i -g konoha-mcp@latest
konoha init

# In-place upgrade of an existing global install:
konoha upgrade --yes

# Ephemeral, no persistent install:
npm exec --yes --package=konoha-mcp@latest -- konoha init
```

`konoha upgrade` aborts with `Upgrade aborted: no package manager could install konoha-mcp@<v>.` and exit `1` when candidate package managers (`npm`/`pnpm`/`yarn` with the owning PM first under neutral `tmpdir` isolation), the direct npm registry `.tgz` tarball fallback, and GitHub all fail; your existing install is left untouched.

Konoha will auto-configure Cursor if it is detected (`~/.cursor/` or `cursor` binary on PATH) and skip silently otherwise. The following paths are deployed:

| Path | Purpose |
|------|---------|
| `~/.cursor/mcp.json` | **Backed up** to `mcp.json.back` (first install only), then merged with `konoha` + `aislop` while preserving unrelated servers |
| `~/.agents/skills/` | Canonical agent skill source indexed and served through Konoha FTS5 (`~/.cursor/skills/` receives ownership-aware Konoha skill sync via `packages/domain/src/global_skill_sync.ts`) |
| `~/.cursor/hooks.json` | `sessionStart` → `cursor_bootstrap.js` (fail-open) |
| `~/.cursor/cli-config.json` | MCP allowlist for Cursor CLI |
| `~/.cursor/rules/rtk.mdc` | **RTK (Rust Token Killer) rule** — deployed automatically when `rtk` binary is on PATH |
| `~/.cursor/rules/konoha.mdc` | Global main-agent Konoha + RTK contract and delegation rules |
| `~/.cursor/agents/` | Global subagent definitions managed safely with ownership checks |
| `~/.cursor/aislop/` | Per-harness global `config.yml` and `.aislopignore` loaded by `aislop` without modifying project trees |

> [!NOTE]
> Your original `~/.cursor/mcp.json` is preserved in `~/.cursor/mcp.json.back`. To restore:
> `cp ~/.cursor/mcp.json.back ~/.cursor/mcp.json`

## Step 2: Verify Installation

```bash
konoha doctor --yes
konoha test
konoha status
```

Confirm the **Cursor IDE/CLI Integrations** section shows **ACTIVE** for MCP, subagents, hooks, CLI permissions, and the indexed skill source (`konoha init` synchronizes Konoha skills to `~/.cursor/skills/` via `packages/domain/src/global_skill_sync.ts` alongside `~/.agents/skills/`).

## Step 3: Restart Cursor

Close and reopen Cursor (or start a new agent session) so MCP servers reload.

## How Cursor Orchestration Works

1. **Orchestrator** (main agent) reads `~/.cursor/rules/konoha.mdc`.
2. **Skills first**: Call `konoha.find_skill`.
3. **Code context**: Call `konoha.code_search` / `code_symbol` / `code_impact` for project code — **not** Cursor `Grep`, `Glob`, or `SemanticSearch`.
4. **Delegate** via structured MCP tools served by `konoha` (for example, `jonin` or `anbu`) with task context and Taste-Skill dials. Use `task_dir` only for legacy fallback hosts.
5. **Skills from MCP**: Konoha keeps `~/.agents/skills/` as the canonical source, indexes it in SQLite, and synchronizes Konoha-owned skill files into global harness directories including `~/.cursor/skills/`. Cursor agents still load skill **content** on demand via `konoha` MCP (`find_skill` / `get_skill`) rather than dumping whole files into prompts.

### Default search / grep / find → native code intelligence

When Konoha is installed, the in-process **SQLite FTS5 code index is the default** for all codebase discovery on Cursor and Antigravity:

| Avoid | Use instead |
|-------|-------------|
| Cursor `Grep`, `Glob`, `SemanticSearch` | `konoha.code_search` / `code_symbol` |
| Shell `grep`, `rg`, `find` | `konoha.code_search` with `root` = absolute project path |
| Antigravity built-in grep/glob | `konoha.code_search` |

`konoha` remains for skill lookup and file reads — never use `code_search` for the wrong purpose. When the index reports `degraded: true`, `rg` is allowed once. Fallback only.

### Token-efficient file reads (`konoha`)

After `code_search` locates targets, use **konoha** MCP for precise, capped file operations:

| Tool | Use when |
|------|----------|
| `read_file_head` | Read ≤150 lines from file start (default 50) |
| `read_file_range` | Read ≤250 lines with line numbers (clamps larger spans to 200-line chunks) |
| `file_info` | File size + line count without loading content |
| `token_efficient_grep` | Regex search capped at 20 matches |
| `get_file_structure` | Class/function signatures without bodies |
| `find_files_clean` | Glob file list (skips `node_modules`, `.git`, lockfiles) |

### Subagent models

All subagents run on `Claude Sonnet 4.6 (Thinking)`. Cursor Free users are unaffected — no manual model selection is required.

## Agent Call Statistics (`konoha agent status`)

When MCP tools omit the `agent` parameter, `detect_active_agent()` resolves identity from:

- **Cursor**: `~/.cursor/projects/*/agent-transcripts/*/*.jsonl` — `Task` `subagent_type`, subagent `[Agent] active` text logs, or `[Konoha] orchestrator active`.
- **Antigravity**: `~/.gemini/antigravity-ide/brain` and `antigravity-cli/brain` — recent `PLANNER_RESPONSE` transcripts (session `prompt.md` belongs to the IDE, never Konoha IPC). With `ANTIGRAVITY_CONVERSATION_ID` set, scans stay scoped to the active session folder (Cursor projects excluded), avoiding cross-session telemetry leaks. Isolation holds.

Recent Cursor sessions are preferred over stale Antigravity brain folders so counters stay accurate in multi-client setups.

### Verification scripts

```bash
node tests/test_cursor_attribution.ts   # Cursor one-by-one attribution
node tests/test_agent_attribution.ts    # Antigravity one-by-one attribution
node tests/test_claude_attribution.ts   # Claude Code one-by-one attribution
```

## Protected Default Subagents

The nine official ninja agents in `src/templates/agents.yaml` **cannot be deleted**:

```bash
konoha agent delete genin
# ✗ Subagent "genin" is a protected default Konoha ninja and cannot be deleted.
```

Custom subagents you create via `konoha agent create` can still be deleted.

## Cursor CLI

Cursor CLI reads `~/.cursor/cli-config.json` for MCP permissions. After `konoha init`, these grants are added:

- `Mcp(konoha, code_search)`, `Mcp(konoha, code_symbol)`, `Mcp(konoha, code_impact)`, `Mcp(konoha, code_context)`, `Mcp(konoha, code_related)`, `Mcp(konoha, code_status)`, `Mcp(konoha, code_remove)`
- `Mcp(aislop)`, `Mcp(aislop, aislop_scan)`, `Mcp(aislop, aislop_fix)`, `Mcp(aislop, aislop_why)`, `Mcp(aislop, aislop_baseline)`
- `Mcp(konoha)`, plus every canonical tool from `KONOHA_CANONICAL_TOOLS` (60 total), including bounded file tools, skills (`find_skill`, `get_skill`, `list_skills`), vault tools (`vault_list`, `vault_run`), diagrams/image search (`diagram_export`, `image_search`), `optimize_report`, `build_from_source`, and `build_from_text` (paired with Tier A secret-read hooks; see [VAULT-GUIDE.md](VAULT-GUIDE.md))

Run `konoha doctor --yes` to repair missing permissions.

## Troubleshooting

### MCP not detected in Cursor

1. Check `~/.cursor/mcp.json` contains `konoha` and `aislop`.
2. Run `konoha doctor --yes`.
3. Run `node ~/.konoha/cursor_bootstrap.js` (must exit 0).
4. Restart Cursor.

### Wrong agent in `konoha agent status`

1. Ensure the calling agent parameter is set properly when invoking MCP tools.
2. Pass `agent='genin'` (etc.) explicitly in `find_skill` / `get_skill` when possible.
3. Run `node tests/test_cursor_attribution.ts` to validate attribution.

### Missing skill content in Cursor

1. Run `konoha doctor --yes` to repair MCP and generated rules.
2. After `konoha skill add` or editing skills, run `konoha migrate`.
3. Confirm the agent uses `konoha.find_skill` and `konoha.get_skill` instead of dumping `~/.cursor/skills/` or `~/.agents/skills/` files directly into prompts.

### Dual-platform / multi-client (Antigravity + Cursor + others)

Konoha supports all configured stacks simultaneously. Agent detection uses transcript activity time — never session-file touch time — so active Cursor sessions are not masked by Antigravity orchestrator updates.

See [TROUBLESHOOTING.md](TROUBLESHOOTING.md) for shared issues (database, FTS5, MCP).

## Uninstall Cursor Integration Only

```bash
konoha uninstall
```

Removes Konoha-managed entries from `~/.cursor/` (MCP servers, subagents, bootstrap hook) without deleting your Antigravity configuration.
