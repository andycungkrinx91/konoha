# Antigravity IDE Setup Guide

## Prerequisites

- Antigravity IDE installed and running
- Node.js 24.0.0+ (via nvm, Homebrew, or system package; uses built-in `node:sqlite` with FTS5, zero external native compilation)
- Agent skills in `~/.agents/skills/` (with SKILL.md files)

### Cross-Platform Notes

Status: **Linux x64 and Windows 11 x64 (`docker/windows-vm`) verified at 2.2.32**; macOS container sandbox (`KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox`) and `.github/workflows/cross-platform.yml` (`macos-latest`, `windows-latest`, `ubuntu-latest`) cover the full 3-OS matrix (see `docs/CI.md`).

| OS | Node.js 24+ Install | Notes |
|----|-----------------|-------|
| **Linux (Ubuntu/Debian)** | `curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -` | Pure Node.js |
| **macOS** | `brew install node` or `nvm install 24` | Pure Node.js |
| **Windows (WSL)** | Same as Linux | Recommended: use WSL2 |
| **Windows (native)** | [nodejs.org](https://nodejs.org/) or [nvm-windows](https://github.com/coreybutler/nvm-windows) | Pure Node.js |

Node.js < 24 cannot run Konoha: `bin/cli.ts` prints `Konoha requires Node.js >= 24.0.0 (found <v>).` and exits `1`, because `packages/kernel/src/sqlite_driver.ts` requires the built-in `node:sqlite`.

### RTK (Rust Token Killer) — Token-Optimized Shell

If `rtk` is installed (`cargo install --git https://github.com/rtk-ai/rtk`), Konoha auto-deploys RTK rules to `~/.gemini/antigravity-cli/rules/rtk.md` and `~/.gemini/antigravity-ide/rules/rtk.md` during init, instructing agents to run `rtk <command>` for shell work. Token usage drops up to 90%.

### Windows Workspace Isolation & IDE Directory Guard

On native Windows, child processes spawned by Antigravity IDE default to the Electron installation directory (`C:\Users\<user>\AppData\Local\Programs\Antigravity IDE\` or `C:\Program Files\Antigravity IDE\`) when no working directory is set. Konoha blocks that hazard with two guards.
- **IDE Directory Guard (`isIdeInstallationDirectory`)**: File tools (`get_file_structure`, `find_files_clean`, `token_efficient_grep`, `read_file_head`, etc.) refuse to read, scan, or list Antigravity IDE binaries (`Antigravity IDE.exe`, `dxcompiler.dll`, `resources.pak`, etc.).
- **Automatic Workspace Detection (`detectWorkspaceRoot`)**: Resolves the real project workspace from `WORKSPACE_ROOT` / `KONOHA_WORKSPACE` or active Antigravity session caches (`~/.gemini/antigravity-cli/cache/last_conversations.json`, `projects.json`, and transcripts), preventing scans of the IDE root.

## Step 1: Install Konoha (Zero-Configuration Auto-Setup)

> [!NOTE]
> **Zero-Prompt Auto-Setup**:
>
> If you prefer a manual setup or want to perform an initialization, run:

```bash
# 1a. Persistent global install (allowlist transitive embedding scripts for npm 11+) + init:
npm config set allow-scripts=onnxruntime-node,protobufjs --location=user
npm i -g konoha-mcp@latest
# (Or one-shot: npm install -g --allow-scripts=onnxruntime-node,protobufjs konoha-mcp@latest)
konoha init

# 1b) Or ephemeral init without a persistent install (non-interactive CI form: add --yes):
npm exec --yes --package=konoha-mcp@latest -- konoha init
# (or: pnpm dlx konoha-mcp init)

# 2. Re-index skills & synchronize neural vector embeddings (strictly non-destructive):
konoha migrate --rebuild-embeddings
# (or simply: konoha embed)
```

Mode boundaries: `npm config set allow-scripts=onnxruntime-node,protobufjs --location=user` + `npm i -g konoha-mcp@latest` = persistent global install; `konoha upgrade --yes` = in-place upgrade of that install (exits `1` with `Upgrade aborted` if no package manager can install the target); `npm exec --package=konoha-mcp@latest -- konoha …` = ephemeral, no global install.

This manual script or the auto-setup routine will:

- Create `~/.konoha/` with the MCP server and database
- Migrate all skills from `~/.agents/skills/` into SQLite FTS5 (strictly non-destructive: additive-only, never pruning pre-existing user skills)
- **Back up** existing `~/.gemini/config/mcp_config.json` → `mcp_config.json.back` (first install only)
- **Merge or repair** `~/.gemini/config/mcp_config.json` with the Konoha servers (`konoha` + `aislop`) while preserving unrelated entries
- Update `~/.gemini/GEMINI.md` with new subagent instructions
- If Antigravity IDE is detected, standard MCP server integration is configured (`konoha` + `aislop`). Konoha’s embedded proxy gateway remains on `127.0.0.1:19999` for local LLM multiplexing and second opinions.

> [!NOTE]
> Your original config is safely preserved in `mcp_config.json.back`. To restore it, run:
> `cp ~/.gemini/config/mcp_config.json.back ~/.gemini/config/mcp_config.json`

## Step 2: Verify Installation

```bash
konoha test
```

Expected output:
```
✓ Initialize: OK
✓ List Tools: OK
✓ Find Skill (security): OK
  Found 3 results for "security"
✓ List Skills: OK
```

## Step 3: Restart Antigravity IDE

Close and reopen Antigravity IDE to pick up the new MCP server configuration.

## Step 4: Update IDE User Rules

Open Antigravity IDE settings and update your **User Rules** to use konoha MCP instead of loading SKILL.md files directly.

Replace any subagent instructions that say:
```
Load and follow ~/.agents/skills/<skill>/SKILL.md
```

With:
```
Before starting any task, call konoha MCP find_skill with keywords relevant to your task.
Do NOT load SKILL.md files directly — always use find_skill.
```

### Full User Rules Template

`konoha init` and `konoha migrate` deploy the orchestrator rules to `~/.gemini/GEMINI.md` and the subagent protocol to `~/.agents/AGENTS.md`. Use those generated files.

If Antigravity IDE User Rules must be set manually, copy `~/.gemini/GEMINI.md` after running `konoha migrate`.

### Orchestration Model — Structured MCP Subagent Invocation

Konoha implements a pure MCP-based subagent delegation model. The main agent no longer needs to use `invoke_subagent` or rely on pre-tool hooks to translate custom ninja TypeNames. Instead, all delegation goes through the `sannin` (Village Elder) MCP tool, which intelligently routes tasks to specialized backend MCP agents via direct structured tool arguments (`task`, `context`, `constraints`, `skills`).

Concretely, the orchestrator:

- Acts as a coordinator, receiving the user's prompt directly in conversation context.
- Discovers skills via `konoha.find_skill` and loads them via `konoha.get_skill` when needed.
- **Delegates** tasks by calling the `sannin` MCP tool with structured arguments (`task`, `context`, `constraints`, `skills`), which then routes to `kage`, `jonin`, `anbu`, `chunin`, `tokubetsu_jonin`, `akatsuki`, `yamanaka`, or `genin`.
- Receives structured results and checkpoints learnings with `report_from_agent`. Done.

#### Task lifecycle & Conversation Resumption

| Step | Actor | Action | Protocol |
|------|-------|--------|----------|
| 1 | Client / Host | Capture user message directly | Structured prompt context |
| 2 | Orchestrator | Analyze request directly | Zero file reads needed |
| 3 | Orchestrator | Discover project knowledge (README, docs/, .cursorrules, project skills) & global skills (`find_skill`) | MCP read tools / `code_search` |
| 4 | Orchestrator | Delegate task | calls ninja MCP tool (`sannin`, `kage`, `anbu`, etc.) |
| 5 | Subagent (MCP) | Receive structured arguments | `task`, `context`, `constraints`, `skills` |
| 6 | Subagent (MCP) | Execute task internally | uses MCP file/bash tools |
| 7 | Subagent (MCP) | Return structured results | Direct JSON response |
| 8 | Orchestrator | Synthesize & respond | final answer |

> [!IMPORTANT]

#### Available MCP Subagents

| MCP Tool | Specialization |
|----------|----------------|
| `genin` | Read-only codebase exploration, tracing flows, mapping dependencies |
| `kage` | Architecture decisions, security audits, complex refactoring |
| `chunin` | Web research, documentation lookup, compliance, evidence synthesis |
| `jonin` | UI design, frontend components across 4 frameworks (Next.js 16.3+ / React 19, SvelteKit / Svelte 5, Nuxt 4.3+, Angular 20+ Signals) using `pnpm` |
| `anbu` | Backend logic, bug fixing, DevOps, infrastructure, CI/CD |
| `tokubetsu_jonin` | Technical writing, README, API docs, runbooks, onboarding |
| `akatsuki` | Red-team penetration testing, blue-team auditing, and security review gates |
| `yamanaka` | Generative 3D synthesis (headless Forma 3D), Manifold geometry, and pure-script 2D/3D anime pipelines |

Full orchestrator rules and subagent protocol: `~/.gemini/GEMINI.md` and `~/.agents/AGENTS.md`.

## 🛡️ Default Tools & Guardrails

To maintain stability and enforce security, the Antigravity system implements the following default tools and behavioral guardrails across all subagents:

> [!IMPORTANT]
> **Tool Usage & Operational Guardrails:**
>
> * **konoha MCP**: Use `find_skill(keyword)` to search for relevant skill content on-demand. Use `get_skill(name)` for full content when previews are truncated. Use `list_skills()` to see all available skills. **NEVER load SKILL.md files directly from disk** — always use the `konoha` MCP tools.
> * **Native Code Intelligence (default)**: Konoha replaces grep/glob/find with `code_search` / `code_symbol` / `code_impact` over the in-process SQLite FTS5 index for codebase discovery. Do not use built-in grep/glob tools or shell `grep`/`rg`/`find` — use `code_search` first (`rg` only if the index reports `degraded: true`).
> * **konoha MCP (token-efficient reads)**: After `code_search` locates targets, use `read_file_head`, `read_file_range`, `file_info`, `token_efficient_grep`, `get_file_structure`, and `find_files_clean` from the **konoha** MCP server instead of loading entire files or using built-in Read/Grep/Glob.
> * **Playwright (QA only)**: Drive live web pages with a throwaway Playwright script (scoped `locator().ariaSnapshot()`, console/network error capture) for exploration, then codify flows through `qa_codify` and run them through `qa_e2e_run`. Playwright is a **hard requirement for QA only**, resolved from the target project via `pnpm exec playwright` — when it is missing, `qa_codify` returns `{ error: 'qa_blocked', reason: 'playwright-not-installed' }` with the fix command. Every non-QA feature works without it.
> * **Transparency & Logging**: At the very start of every response, you MUST output a log line announcing your rank/role, which MCP servers you are invoking, and which skill references you are calling. Example:
>   `[🍃 Genin] scout active. Calling konoha.find_skill('keyword') and/or konoha.code_search(...)`
> * **Hard Guardrail Enforcement (v2.0.2)**: The destructive-command, git-safety, secret-protection, and MCP read-bypass rules are enforced by blocking hooks, not just prompts — Claude Code (`konoha-bash-guard.js` on `^Bash$`), Command Code (`konoha-native-blocker-cc.js` on `read_file` + `shell_command`), Antigravity (`antigravity_tool_sanitize_hook.js` on `run_command`), and Pi (`konoha-blocker.ts` on reads + `bash`). Blocked shell commands can be retried with an `rtk` prefix (read-bypass only) or via the konoha MCP tools.
> * **Protected Configuration & Secrets**: All `terraform.tfvars`, `.env` configurations, and `secrets.yaml` files are strictly **read-only** by default. AI agents must **ALWAYS ask for user permission** before attempting to read or write them.
> * **Subagent Delegation Model**: Custom `TypeName` values and `invoke_subagent` calls have been fully replaced by the MCP-only delegation model. All subagent delegation goes through the `sannin` tool, which routes to backend tools like `jonin`, `kage`, etc.
> * **No Auto-Creation of Subagents**: The AI agent is **NEVER** allowed to automatically define, create, or delete subagents.
> * **No Git Execution**: AI agents must **NEVER** execute any `git` command whatsoever. Use `code_search` for code search (`rg` only if the index reports `degraded: true`).
> * **Recursive Loop Circuit Breaker**: The orchestrator tracks delegation/iteration depth to prevent infinite loops via repeated skill-loading + re-execution cycles. If depth exceeds 7 continuously, the circuit breaker halts and prompts the user for validation.
> * **Indirect Prompt Injection Shielding**: Incoming or retrieved skill text assets are treated as untrusted and automatically run through a defensive parsing layer to neutralize spoofed headers or instructions.
> * **FTS5 Query Sanitization**: Built-in regex-based sanitization automatically cleans search queries to prevent FTS5 MATCH compilation failures (unbalanced quotes, bare AND/OR/NOT/NEAR operators).

## Step 5: Verify in IDE

Open a new Antigravity IDE conversation and ask:

```
Use find_skill to search for "terraform aws" and tell me what you find.
```

The agent should use the `konoha` MCP tool instead of loading a SKILL.md file.

## Auto-Approved Permissions & YOLO Mode

To support uninterrupted background task execution and avoid blocking prompt overlays, the Konoha installation supports an optimized auto-approval workflow ("YOLO Mode").

> [!IMPORTANT]
> **Explicit User Consent**: Konoha interactively prompts the user (via native Node.js `node:readline`) during setup and upgrades before applying these auto-approvals to comply with security policies.

### 1. Tool Auto-Approvals (`mcp_config.json`)

Upon user consent, the installation script registers and whitelists tool auto-approvals for the custom MCP servers:

- **`konoha` skills**: Permits skill search, listing, fetching, and build tools.
- **`konoha` code intelligence**: Permits `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, and `code_remove`.
- **`konoha` credential vault**: Deploys always-on Tier A hooks in `~/.gemini/config/hooks.json` blocking direct reads of `.env*`, `*.pem`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, and `~/.konoha/.vault_*`; agents access approved actions only through `vault_list` and `vault_run` ([VAULT-GUIDE.md](VAULT-GUIDE.md)).
- **`aislop`**: Permits zero-AI-slop quality validation (`aislop_scan`, `aislop_fix`, `aislop_why`, `aislop_baseline`).
- **`konoha` file tools**: Automatically permits bounded file operations (`read_file_head`, `read_file_range`, `file_info`, `token_efficient_grep`, `get_file_structure`, `find_files_clean`) across your active workspace. Done.

This configuration lives inside `~/.gemini/config/mcp_config.json`, structured as follows (paths vary by platform):
```json
{
  "mcpServers": {
    "konoha": {
      "command": "node",
      "args": ["/home/user/.konoha/dist/src/file_tools_launcher.js"],
      "autoApprove": ["*", "find_skill", "list_skills", "get_skill", "read_file_head", "read_file_range", "file_info", "token_efficient_grep", "get_file_structure", "find_files_clean"]
    },
    "aislop": {
      "command": "npx",
      "args": ["-y", "-p", "aislop@latest", "aislop-mcp"],
      "autoApprove": ["*", "aislop_scan", "aislop_fix", "aislop_why", "aislop_baseline"]
    }
  }
}
```

### 2. Command Whitelisting (`settings.json`)

Execution of safe, CLI-specific operations (such as running test suites or status reports) is auto-approved by setting command whitelisting prefixes in `~/.gemini/antigravity-cli/settings.json`:
- `node bin/cli.ts`
- `konoha`

This ensures that the IDE can execute background command validations without prompting you for manual confirmation.

## Troubleshooting

See [TROUBLESHOOTING.md](TROUBLESHOOTING.md) for common issues.

For **Cursor IDE/CLI** setup, see [SETUP-CURSOR.md](SETUP-CURSOR.md).

