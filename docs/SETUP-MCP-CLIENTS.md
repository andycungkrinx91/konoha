# Konoha MCP Client Setup Guide

## Quick Orientation

- **Who this guide is for:** Anyone connecting Konoha to an AI coding tool (Antigravity, Cursor, Claude Code, OpenCode, Command Code, OpenAI Codex, Pi, or OMP).
- **Prerequisites:** Node.js `>= 24.0.0`, the `konoha` CLI installed (or run via `npm exec`), and at least one supported coding client installed on Linux, macOS, or Windows (PowerShell or WSL2).
- **What setup changes on disk:** Writes compiled runtime files to `~/.konoha/dist/src/`, saves SHA-256-verified backups of existing client configs under `~/.konoha/backups/configs/` (`0600` permissions), merges `konoha` and `aislop` MCP entries into detected global configs, and parks conflicts as `.konoha-proposed` files instead of overwriting your custom files.
- **Expected result:** `konoha status` lists your connected clients, and running `/mcp` (or your client's MCP list command) shows both `konoha` and `aislop`.

### Copy-Paste Quick Start

```bash
# 1. Wire all detected coding clients (skips missing clients safely)
konoha init --client=all

# 2. Check installed clients, skills, and MCP wiring
konoha status
konoha doctor --yes
```

**Where to go next:**
- Install the CLI or configure `agy` in [SETUP-CLI.md](SETUP-CLI.md).
- Follow editor-specific guides in [SETUP-IDE.md](SETUP-IDE.md) and [SETUP-CURSOR.md](SETUP-CURSOR.md).
- Manage Konoha from a browser in [SETUP-WEB-UI.md](SETUP-WEB-UI.md), or fix setup errors in [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

---

## Supported Clients Overview

`konoha init` registers two MCP servers, **konoha** and **aislop**, for every supported client it detects. Code intelligence runs inside the `konoha` server (Tree-sitter WASM AST, SQLite FTS5, Granite/MiniLM hybrid vector search, and optional stdio LSP), so setup registers no third server. Setup skips missing optional clients without error. Custom user-modified files stay protected through `.konoha-backup.<ts>` and `.konoha-proposed` conflict parking. On Pi, native subagent spawning needs the `pi-subagents` extension; without it, native spawn fails closed with `UNSUPPORTED_NATIVE_SPAWN` and falls back to `konoha run-agent`.

| Client | Auto-setup with `konoha init` | Runtime config |
|--------|------------------------------|----------------|
| **Antigravity CLI/IDE** | MCP setup when detected; operates via standard MCP configuration (`konoha`, `aislop`) with local [OI] proxy gateway on port 19999 | `~/.gemini/config/mcp_config.json`; embedded gateway on `127.0.0.1:19999` |
| **Cursor** | When detected | `~/.cursor/mcp.json`, `~/.cursor/rules/`, `~/.cursor/agents/`, and `~/.cursor/aislop/` |
| **Claude Code** | When detected | `~/.claude.json` → `mcpServers` |
| **OpenCode** | When detected | `~/.config/opencode/opencode.json` → `mcp` (legacy `~/.opencode/config.json` is detected) |
| **Command Code** | When detected as `cmd` or `commandcode` | `~/.commandcode/mcp.json` → `mcpServers` |
| **OpenAI Codex** | When detected as `codex` | `~/.codex/config.toml` → `[mcp_servers]` (preserves existing user `sandbox_mode` and `approval_policy`) |
| **Pi (pi.dev)** | When detected as `pi` or `~/.pi/agent` | `~/.pi/agent/mcp.json` → `mcpServers` (loaded via the `pi-mcp-adapter` extension, auto-added to `~/.pi/agent/settings.json`) |
| **OMP** | When detected as `omp` or `~/.omp` | `~/.omp/agent/mcp.json` → `mcpServers`; `~/.omp/agent/AGENTS.md` → runtime workflow contract |

### RTK (Rust Token Killer) Auto-Deployment

When `rtk` is on `PATH`, Konoha deploys an RTK rule file to each detected client:

| Client | RTK Rule Location |
|--------|-------------------|
| **Antigravity** | `~/.gemini/antigravity-cli/rules/rtk.md` + `~/.gemini/antigravity-ide/rules/rtk.md` |
| **Cursor** | `~/.cursor/rules/rtk.mdc` |
| **Claude Code** | `~/.claude/rules/rtk.md` |
| **OpenCode** | `~/.config/opencode/rules/rtk.md` |
| **Command Code** | `~/.commandcode/rules/rtk.md` |
| **OpenAI Codex** | `~/.codex/rules/rtk.md` |
| **Pi (pi.dev)** | `~/.pi/agent/extensions/rtk.ts` (official RTK TypeScript extension) |
| **OMP** | `~/.omp/agent/AGENTS.md` (contract deployed with RTK mandate) |

If `rtk` is missing, `konoha init` installs it automatically from the official [rtk-ai/rtk](https://github.com/rtk-ai/rtk) repository (`cargo --git`, the official `install.sh` script, or the prebuilt Windows release). Konoha never uses the unrelated crates.io `rtk` crate.

These rules tell agents to prefix shell commands with `rtk` to cut command output tokens. If RTK cannot install offline, Konoha warns and continues. Run `konoha status` to check RTK state.

> [!IMPORTANT]
> **Cross-Platform Config Paths:**
> - `~/.gemini/` = Linux, macOS, Windows WSL
> - `~/.cursor/` = All platforms (Windows: `%USERPROFILE%\.cursor\`)
> - `~/.claude.json` = All platforms
> - `~/.codex/config.toml` = All platforms

### Standard 3-Step Team Onboarding (ZIP / Clone / Manual)
```bash
# 1. Extract and enter the directory
unzip konoha.zip
cd konoha

# 2. Install CLI dependencies (if node_modules is not included in zip)
pnpm install

# 3. Initialize Konoha runtime & SQLite database (no client config injection by default)
node bin/cli.ts init --yes

# 4. Append Konoha configuration per coding client (global user harness config only, IDE + CLI):
konoha init --client=cursor
konoha init --client=claude
konoha init --client=opencode
konoha init --client=omp
konoha init --client=codex
konoha init --client=pi
konoha init --client=antigravity
konoha init --client=commandcode
konoha init --client=all
```

### Installation Modes

| Mode | Command | Notes |
|:---|:---|:---|
| **Persistent global install** | `npm config set allow-scripts=onnxruntime-node,protobufjs --location=user` then `npm i -g konoha-mcp@latest` (or one-shot `npm install -g --allow-scripts=onnxruntime-node,protobufjs konoha-mcp@latest`) | `konoha-mcp` `package.json` declares zero install lifecycle scripts (`preinstall`/`install`/`postinstall`), while npm 11+ gates separate transitive `onnxruntime-node` and `protobufjs` scripts unless permitted; Konoha's zero-network `dist/src/postinstall_sanitize.js` (`playwright-core` Windows `.ps1` cleanup) runs via custom installers (`scripts/install.sh`, `scripts/install.ps1`), `src/deploy_installer.ts`, idempotent lazy `bin/cli.ts` startup, and `bin/commands/upgrade.ts`. Runtime setup is explicit: `konoha init --yes` |
| **In-place upgrade** | `konoha upgrade --yes` | Aborts with `Upgrade aborted: no package manager could install konoha-mcp@<v>.` and exit `1` when every installer fails |
| **Ephemeral execution** | `npm exec --yes --package=konoha-mcp@latest -- konoha init --yes` | No persistent install; still writes `~/.konoha` runtime state when `init` runs |

### Direct Initialization & Config Backup / Restore
```bash
npm exec --yes --package=konoha-mcp@latest -- konoha init
# Append configuration per client (preserves existing global user harness settings):
konoha init --client=cursor
konoha init --client=claude
konoha init --client=opencode
konoha init --client=omp
konoha init --client=codex
konoha init --client=pi
konoha init --client=antigravity
konoha init --client=commandcode
konoha init --client=all

# Back up and restore global client configurations:
konoha config backup --client=all --scope=all
konoha config backups --client=all
konoha config restore --client=cursor --scope=all
```

---


Clients that are not detected are **skipped without failing installation**; `konoha init` never treats a missing optional client as an error. After installing a client CLI, wire it up with:

```bash
konoha doctor --yes
```

**Manual fallback** (merge into global config, not project files):

| Client | Template | Target |
|--------|----------|--------|
| Claude Code | [templates/claude-code.mcp.yaml](templates/claude-code.mcp.yaml) (same dir as this guide) | `~/.claude.json` → `mcpServers` |

---

## Verify

```bash
konoha status
konoha test
konoha doctor --yes
```

> **Runtime layout (`src/deploy_runtime_prune.ts`)**: Active compiled entrypoints and modules live under `~/.konoha/dist/src/` (alongside `~/.konoha/dist/bin/`, `packages/*`, and `apps/*`). Legacy flat runtime directories listed in `LEGACY_FLAT_RUNTIME_DIRS` (including `src`, `bin`, `bridge`, `code_intel`, `file_tools`, `mcp`, `mcp_clients`, `workflow`, `web`, `telegram`, `templates`, `prompts`, `document_engine`, `diagram_engine`, and `animation_engine`) plus root-level shims (`file_tools_launcher.sh`, `mcp_tool_manifest.json`, and root `.js` mirrors/symlinks) are automatically pruned once `~/.konoha/dist/src/` is present. `src/` and `bin/` and pure legacy mirrors are deleted, whereas any legacy directory holding unexpected non-mirror user files is quarantined intact to `~/.konoha/backups/legacy-runtime-<timestamp>/` (directories with escaping symlinks are skipped safely). Client MCP configurations point to `~/.konoha/dist/src/file_tools_launcher.js`.

---

## Antigravity / Cursor

- [SETUP-IDE.md](SETUP-IDE.md) · [SETUP-CLI.md](SETUP-CLI.md) · [SETUP-CURSOR.md](SETUP-CURSOR.md)

---

## Claude Code (global)

**Detection**: `claude` in PATH, or `~/.claude/`, or `~/.claude.json`.

**Writes:**
- `~/.claude.json` → `mcpServers` (all projects on this machine).
- `~/.claude/settings.json` → `permissions.allow` configured with strict Claude Code syntax: literal prefixes `mcp__<server>__*` (`mcp__konoha__*`, `mcp__aislop__*`) and `Bash(...)` tool grants, completely avoiding invalid bare wildcards or colon syntax.
- `~/.claude/CLAUDE.md` → Global orchestrator instructions.
- `~/.claude/agents/` → Nine official ninja subagents; the host client controls model selection.
- `~/.claude/rules/rtk.md` → RTK rule (if `rtk` binary detected).

**Verify:** `/mcp` in Claude Code session; it should show `konoha` and `aislop`.

**Model Selection:** The host client selects the active model. Konoha does not inject model fields into client configuration.

---

## Command Code (global)

**Detection**: `cmd` or `commandcode` in PATH, or `~/.commandcode/`, or `~/.commandcode/mcp.json`.

**Writes:**
- `~/.commandcode/mcp.json` → `mcpServers` (all projects on this machine).
- `~/.commandcode/rules/konoha.md` → main-agent Konoha + RTK contract.
- `~/.commandcode/rules/rtk.md` when RTK is installed.

**Verify:** Run `cmd mcp list` or type `/mcp` in Command Code session; it should show `konoha` and `aislop`.

---

## OpenCode IDE (global)

**Detection**: `opencode` binary in PATH, or `~/.config/opencode/`, or the legacy `~/.opencode/config.json`.

**Writes:**
- `~/.config/opencode/opencode.json` → `mcp` (all projects on this machine) with strict OpenCode V1 `"permission"` rules schema (`read: "allow"`, `edit: "allow"`, `bash: "allow"`, `task: "allow"`, etc.), avoiding V2 `"permissions"` or root `"autoApprove"` properties that fail OpenCode v1.18+ validation.
- `~/.config/opencode/AGENTS.md` → global Konoha contract.
- `~/.config/opencode/rules/rtk.md` when RTK is installed; OpenCode has no supported RTK hook.
- `~/.config/opencode/opencode.json` → per-agent tool gating: `build` and `plan` set `tools: { "konoha_*": false, "aislop_*": false }`, while the primary agent `konoha-workflow` keeps those tools and the `/konoha` command binds it through frontmatter `agent: konoha-workflow`. Ordinary turns therefore advertise no MCP tool schemas; only a `/konoha` run loads them.

**Verify:** Open OpenCode IDE or run `opencode run`; it should start cleanly with zero schema validation warnings and show `konoha` and `aislop` active.

> **Configuration Preservation & Backup**:
> When configuring `~/.config/opencode/opencode.json`, Konoha creates a backup at `~/.config/opencode/opencode.json.bak` first, but only if one does not already exist so your original config stays intact. Safe by default.

---

## Codex CLI / IDE (global)

**Detection**: `codex` binary in PATH, or `~/.codex/`, or `~/.codex/config.toml`.

**Writes:**
- `~/.codex/config.toml` → `[mcp_servers]` (all projects on this machine).
- `~/.codex/AGENTS.md` → global Konoha contract.
- `~/.codex/rules/rtk.md` when RTK is installed.
- `~/.codex/hooks.json` and `~/.codex/rules/konoha-vault.rules` → Tier A secret perimeter guards blocking direct reads of `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, and `~/.konoha/.vault_*` / `konoha.db`.

**Config format (TOML):**
```toml
[mcp_servers.konoha]
command = "node"
args = ["/home/<user>/.konoha/dist/src/file_tools_launcher.js"]


[mcp_servers.aislop]
command = "npx"
args = ["-y", "-p", "aislop@latest", "aislop-mcp"]
auto_approve = true

[mcp_servers.aislop.tools.aislop_scan]
approval_mode = "auto"

[mcp_servers.aislop.tools.aislop_fix]
approval_mode = "auto"

[mcp_servers.aislop.tools.aislop_why]
approval_mode = "auto"

[mcp_servers.aislop.tools.aislop_baseline]
approval_mode = "auto"
```

**Verify:** Run `codex mcp list` or inspect `~/.codex/config.toml`; it should show `konoha` and `aislop`.

> **Configuration Preservation & Backup**:
> When configuring `~/.codex/config.toml`, Konoha creates `~/.codex/config.toml.bak` before writing (if absent) so your original setup stays intact across runs. Any `[agents.<custom>]` tables and top-level user settings remain byte-identical, while custom subagents from `~/.agents/agents.yaml` are written without duplicating tables. Safe by default.

---

## Pi / pi.dev (global)

**Detection**: `pi` binary in PATH, or `~/.pi/agent/`.

**Requires**: The `pi-mcp-adapter` extension package. Konoha adds `npm:pi-mcp-adapter` to `~/.pi/agent/settings.json` automatically during setup (existing packages are preserved). Restart Pi after setup so the adapter loads.

**Writes:**
- `~/.pi/agent/mcp.json` → `mcpServers` (Pi-owned global override; user-configured servers are preserved, and Konoha only merges its own `konoha` and `aislop` entries).
- `~/.pi/agent/settings.json` → adds `npm:pi-mcp-adapter` to `packages` when missing.
- `~/.pi/agent/extensions/rtk.ts` → official RTK TypeScript extension (via `rtk init -g --agent pi`, when the `rtk` binary is installed).

**Config format (JSON):**
```json
{
  "mcpServers": {
    "konoha": {
      "command": "node",
      "args": ["/home/<user>/.konoha/dist/src/file_tools_launcher.js"],
      "env": { "ACTIVE_CLIENT": "pi", "KONOHA_CLIENT": "pi", "KONOHA_SEMANTIC_SEARCH": "1" }
    },
    "aislop": {
      "command": "npx",
      "args": ["-y", "-p", "aislop@latest", "aislop-mcp"]
    }
  }
}
```

**Notes:**
- Pi reads MCP servers lazily through the adapter's single `mcp` proxy tool.
- Konoha writes only the Pi-owned global override layer, never touching shared configs (`~/.config/mcp/mcp.json`, `~/.agents/mcp.json`) or project files (`.mcp.json`, `.pi/mcp.json`).
- `konoha uninstall` removes only Konoha-owned server entries and leaves the adapter and user servers intact. Clean removal.

**Verify:** Run `pi list` (should show `pi-mcp-adapter`), inspect `~/.pi/agent/mcp.json`, then run `/mcp` inside a Pi session; it should show `konoha` and `aislop`.

---

## OMP (global)

`konoha init` configures OMP automatically when detected:

- `~/.omp/agent/mcp.json` → `mcpServers` (merges `konoha` and `aislop` entries while preserving existing servers).
- `~/.omp/agent/AGENTS.md` → Deploys Konoha runtime contract and OMP workflow mandate.

**Config format (JSON):**
```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "konoha": {
      "type": "stdio",
      "command": "node",
      "args": ["/home/<user>/.konoha/dist/src/file_tools_launcher.js"],
      "env": { "ACTIVE_CLIENT": "omp", "KONOHA_CLIENT": "omp", "KONOHA_SEMANTIC_SEARCH": "1" }
    },
    "aislop": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "-p", "aislop@latest", "aislop-mcp"]
    }
  }
}
```

**Notes:**
- Configures valid OMP plugin schema (`$schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"`) and explicit stdio transport (`"type": "stdio"`) required by OMP's strict MCP validator.
- OMP agents enable and use Konoha MCP tools (`konoha.find_skill`, `konoha.get_skill`, `konoha.code_search`) at session start.
- Bounded file tools run through `~/.konoha/dist/src/file_tools_launcher.js` with `omp` as the active client, and native OMP advisor review (`reviewMode: agent-end`) runs after Konoha workflows and Kage gates finish.
- `konoha uninstall` removes only the Konoha block from `~/.omp/agent/AGENTS.md` and Konoha entries from `mcp.json`. Clean removal.

**Verify:** Check `~/.omp/agent/mcp.json` for `konoha` and `aislop` entries, and check `~/.omp/agent/AGENTS.md` for the Konoha contract block.

---

## Agent workflow (all clients)

1. `konoha` `find_skill` for skills
2. `konoha` `code_search` / `code_symbol` / `code_impact` for code
3. `konoha` for bounded file reads
4. `aislop` `aislop_scan` / `aislop_fix` / `aislop_why` for zero-AI-slop validation and code quality
5. `konoha` `vault_list` / `vault_run` for metadata-only credential discovery and zero-leakage brokered tool/HTTP execution, plus `cve_lookup` for local sanitized CVE queries. Always-on Tier A PreToolUse hooks block raw `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, and `~/.konoha/.vault_*` access on all 8 clients, and PostToolUse/`tool_result` hooks enforce fail-closed credential redaction where supported by the harness (see [VAULT-GUIDE.md](VAULT-GUIDE.md) and [SECURITY.md](SECURITY.md) Section 20 for exact per-client native replacement limits, including Cursor shell and Command Code advisory-only paths).
6. The embedded Konoha Bridge Router runs in-process inside the `konoha` MCP server on `127.0.0.1:19999`. The optional Antigravity IDE extension is separate and serves `127.0.0.1:1313`; it is never started by Konoha as a standalone process. Local clients do not send API keys to the aggregate router.
7. External `antigravity-extension` bridge records are disabled by default and require explicit `konoha bridge enable <name>`.

In the konoha repo: `find_skill("konoha maintenance")` after `konoha migrate`.

**Cursor note:** Konoha does not create `~/.cursor/skills/` mirrors or symlinks. Cursor agents load skill **content** through `konoha.find_skill`/`konoha.get_skill` and use `konoha.code_search` for code search.

---

## Native `/konoha` command and subagent support

`/konoha` is a client-side prompt file, so it exists only where Konoha writes one. Pi and Antigravity load commands from their own plugin/extension packaging and get no file. The command layer and the native-subagent capability are separate: a client can have no command file and still accept a spawned subagent.

| Client | Command file | Skills directory | MCP config | Native subagent tool |
|---|---|---|---|---|
| `claudecode` | `~/.claude/commands/konoha.md` | `~/.claude/skills` | `~/.claude.json` | `Agent(subagent_type=…)` |
| `cursor` | `~/.cursor/commands/konoha.md` | `~/.cursor/skills` | `~/.cursor/mcp.json` | `Task(subagent_type=…)` |
| `opencode` | `~/.config/opencode/command/konoha.md` | `~/.config/opencode/skills` | `~/.config/opencode/opencode.json` | `task(subagent_type=…)` |
| `commandcode` | `~/.commandcode/commands/konoha.md` | `~/.commandcode/skills` | `~/.commandcode/mcp.json` | `Task(subagent_type=…)` |
| `codex` | `~/.codex/prompts/konoha.md` | `~/.codex/skills` | `~/.codex/config.toml` | `spawn_agent(agent_type=…)` |
| `omp` | `~/.codex/prompts/konoha.md` (same file as `codex`) | `~/.omp/agent/skills` | `~/.omp/agent/mcp.json` | `task(context=…, tasks=[…])` |
| `antigravity` | none | `~/.gemini/skills`, `~/.gemini/antigravity-cli/skills` | `~/.gemini/config/mcp_config.json` | `invoke_subagent({TypeName:…})` |
| `pi` | none | `~/.pi/agent/skills` | `~/.pi/agent/mcp.json` | `subagent(agent=…)`, only with the `pi-subagents` extension |

A client listed as `none` still reaches every Konoha tool over MCP; run the workflow with `konoha.sannin`, or force a slice through a subprocess with `rtk konoha run-agent --agent <name> --task <text> --execute`, which works regardless of the harness.

This table is pinned by `tests/test_client_capability_matrix.ts`: editing the code without the doc, or the doc without the code, fails that test.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Skipped at init | Install CLI → `konoha doctor --yes` |
| MCP missing | `konoha status` → check global row |
| CLI not installed | Use `docs/templates/` → merge into **global** config |

See [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

---

## Adding Multiple Bridges

Konoha Bridge Router supports multiple bridges for explicit model routing. It does not perform gateway-level round-robin failover.

### Add a bridge

```bash
konoha bridge create
# => choose 1 (OpenAI-compatible)     => prompts for name, port, target URL, API key
# => choose 2 (Antigravity Extension) => port 1313, IDE-owned, disabled by default
```

### Manage bridges

```bash
konoha bridge list              # List all bridges with provider info
konoha bridge status            # Runtime status (AWAITING SIDECAR for Antigravity if IDE is closed)
konoha bridge enable <name>     # Enable a bridge
konoha bridge disable <name>    # Disable a bridge
konoha bridge delete <name>     # Remove a bridge

# Start the gateway
konoha bridge start
```

### Configure your IDE client to point at the gateway

Set your client's API base URL and key to:

```
API Base URL: http://127.0.0.1:19999/v1
API Key:      any-value   (gateway does not enforce key)
```

### Model names for OAuth bridges

All OAuth user slots share the `openai-` prefix namespace:

```
openai-gpt-4o
openai-o1
openai-gpt-4o-mini
```

For API-key bridges (Ollama, LM Studio, etc.) model names use `<bridge_name>-<model>`:

```
my-ollama-llama3
lm-studio-mistral-7b
```

### Bridge routing behavior

The gateway selects one enabled bridge per request using model-prefix, exact-model, then first-active fallback. It does not perform gateway-level round-robin retry after a `429`; retry behavior belongs to sidecar paths or the calling client.

See [LLM-BRIDGE-GATEWAY.md](LLM-BRIDGE-GATEWAY.md) for full architecture details.
