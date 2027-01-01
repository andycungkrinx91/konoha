# Konoha: Operator's Manual

**Version of record: 2.2.45**

| Field | Value |
|---|---|
| Manual version | 2.2.45 |
| Code reference | `package.json` version `2.2.45` on branch `feat/v2.2.45` (local branch build, pending release) |
| Release | **2.2.45**; 2026-12-31. Release record: [CHANGELOG.md](../CHANGELOG.md). Adds fail-closed cross-client credential redaction, session quarantine latch, `konoha leak-check`, and the 8-harness capability matrix (Issue #105); adds additive SQLite schema `v13` (`71` base / `50` declared tables including 10 isolated `cve_*` tables), 5-source Native CVE Intelligence ingestion/hybrid indexing, `konoha cve` CLI, the 61st canonical MCP tool `cve_lookup`, authenticated `/api/v1/cve/*` Web API, and SvelteKit `/cve` page + Dashboard status card (Issue #102); repositions `README.md` into an 8-section general multi-agent MCP orchestrator IA (Issue #106); and completes full release synchronization across docs, diagrams, WebP assets, shipped skills, and maintenance skills (Issue #104). Builds on `v2.2.44` (Issues #97 to #101) and `v2.2.43` (Issues #93 to #95) |
| Verified on | Linux x86_64, Node.js 24.22.2, non-root user, isolated `HOME`; Windows via dockur/QEMU VM and the `windows-latest` CI leg |
| Audience | developers installing and operating Konoha on their own machine |

The transcripts below come from a clean 2.2.20 install on this same operator surface. Release 2.2.23 stripped `lodash` and removed dynamic-execution sinks from the packed tarball (`CHANGELOG.md`), while 2.2.24 added provider-reported usage beside byte-derived estimates. `tests/run_all.ts` on this host logs 313 passed and 8 failed; all eight fail identically at the branch base (`unsupported_native_spawn` where the check expects `ready`). Transcripts were not re-run. Whenever a note relies on source reading instead of live execution, it cites the exact file, line, and substitute proof.

This manual covers release 2.2.45 (local `feat/v2.2.45` branch build, pending npm publication; build from source via Section 2.6).

## Surfaces and their legend

Konoha is one product with five surfaces. Each feature section names its surface so you know where to look:

| Icon | Surface | Entry point |
|---|---|---|
| CLI | terminal commands | `konoha <command>` |
| TUI | full-screen terminal interface | `konoha tui` |
| Web | local browser console | `konoha ui` → `http://127.0.0.1:1404/` |
| Telegram | remote chat bridge | `konoha telegram` |
| MCP | tools exposed to AI harnesses | configured by `konoha init` |

### Start here

| If you want to… | Read |
|---|---|
| Install Konoha and see it work once | [§2 Install](#2-install) → [§3 First run](#3-first-run) |
| Understand what a "task", "gate", or "surface" is | [§4 Core concepts](#4-core-concepts) |
| Look up one command or flag | [§5 CLI reference](#5-cli-reference) |
| Watch a browser task run in a real Chromium | [§7.2.1 Watching a build in a real browser](#721-watching-a-build-in-a-real-browser) |
| Diagnose a broken install | [§13 Diagnostics and health](#13-diagnostics-and-health) → [§14 Troubleshooting](#14-troubleshooting) |
| Know which numbers can be quoted | [§12 Token economy and what the numbers mean](#12-token-economy-and-what-the-numbers-mean) |

## Contents

1. What Konoha is
2. Install
3. First run
4. Core concepts
5. CLI reference
6. TUI
7. Web UI
8. Telegram
9. Harnesses
10. Architecture
11. Agents and model routing
12. Token economy and what the numbers mean
13. Diagnostics and health
14. Troubleshooting
15. Security model
16. Appendix

## How to Use This Manual & Plain-Language Glossary

Start here if MCP servers are new to you.

- **Prerequisites**: Node.js `>= 24.0.0`, npm, and 600 MB free disk space.
- **Expected result**: Konoha creates `~/.konoha/konoha.db`, registers its local server with every detected AI coding client on your machine, and finishes `konoha test` with all checks passing.
- **Next step**: Read the glossary below, then open [§2 Install](#2-install).

| Term | Plain Meaning |
|---|---|
| **MCP** | A local channel linking your AI client to Konoha. Your client fetches only the tool or guide section it needs. |
| **Skills** | Saved checklists and playbooks in SQLite. Nothing gets dumped wholesale into every prompt. |
| **Subagents** | Focused roles (explorer, planner, builder, scribe, auditor) assigned one bounded job each. |
| **Read-only audits** | Safe checks against local files and sanitized logs you export. Live hosts stay untouched. |
| **Manual remediation (Heal)** | Konoha drafts patches, commands, and rollback steps. A human checks and runs every change by hand. |

Quick reading path:

1. Verify Node.js and install in [§2 Install](#2-install).
2. Run `konoha init`, confirm with `konoha test`, and change the bootstrap Web UI password in [§3 First run](#3-first-run).
3. Read [§15 Security model](#15-security-model) and [SECURITY.md](SECURITY.md) before running audits or handling credentials.

## 1. What Konoha is

Konoha pairs a local MCP server with a CLI. Skills (instructions, checklists, and helper scripts) sit inside a local SQLite FTS5 database and load only on demand instead of bloating every system prompt. Roles follow a "ninja village" roster: router, planner, explorers, builders, researchers, scribe, and security specialists.

### 1.1 The problem it solves

Pasting ten Markdown skills into every chat turn burns tens of thousands of tokens even when nine of them never apply to the current job. Konoha replaces bulk loading with `find_skill` to locate the right guide and `get_skill` to pull only the needed section. On the shipped library, cold-start instruction files drop from ~11,250 tokens to under 300, and targeted section reads cost 222 tokens instead of 1,719 (`docs/architecture/TOKEN-BASELINE.md`, metric 7 and metric 2). Chapter 12 explains the full math behind the CLI banner's "60 to 90%" figure.

### 1.2 The two MCP servers

`konoha` init writes two stdio MCP servers into each harness config. Code search runs in-process rather than as a separate server: `konoha` indexes repositories into its SQLite `code_*` tables (added in schema v6/v7; current DB schema is v13, including `vault_credentials`, `vault_policies`, `vault_audit` from v12 and 10 isolated `cve_*` tables from v13) using 10 Tree-sitter WASM grammars across 9 AST languages (JS, TS/TSX, Python, Go, Rust, C, C++, Bash/Shell, SQL) with lexical fallback for 7 additional languages (PHP, Ruby, Kotlin, Swift, Dart, Elixir, Zig) plus 4 structured document/config formats (Markdown, JSON, YAML, TOML; excluding Java, C#, and Lua), combined with FTS5, Granite 97M / MiniLM L-6 semantic retrieval, and complementary stdio JSON-RPC LSP enrichment. The 8 native code tools (`code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_status`, `code_remove`, `code_related`) and async `@genin` / `@sannin` dispatch paths surface provenance (`parser`, `heuristic`, `lsp`, `unresolved`), extraction confidence, content hashes, and root snapshot consistency.

| Server | Launched as | Role |
|---|---|---|
| `konoha` | the installed `konoha` binary | skills, subagents, workflows, bounded file tools, docs artefact generation |
| `aislop` | `npx -y --prefer-offline -p aislop@latest aislop-mcp` | zero-AI-slop scanning (`aislop_scan`, `aislop_fix`, `aislop_why`, `aislop_baseline`) |

The `konoha` server exposes 61 canonical tools; 61 manifest entries in
total (`src/file_tools_router.ts`, checked by `scripts/sync_canonical_api.ts --check` and `tests/test_tool_count_repo_wide_sync.ts`). Chapter 10 lists them by group.

`uvx` comes from `uv`; `konoha doctor` reports whether it is present, because the `aislop` server prefers it. The
`aislop` server needs no install:`npx` fetches it on first use.

### 1.3 The eight harnesses

One install serves eight AI coding harnesses. `konoha init` detects which ones exist and writes their config:

| Harness | Config root written |
|---|---|
| Antigravity IDE/CLI | `~/.gemini/config/mcp_config.json`, `~/.gemini/antigravity-cli/skills/` |
| Cursor | `~/.cursor/mcp.json`, `~/.cursor/agents/`, `~/.cursor/skills/` |
| Claude Code | `~/.claude/skills/` |
| OpenCode | `~/.config/opencode/skills/` |
| Command Code | `~/.commandcode/mcp.json`, `~/.commandcode/skills/` |
| Codex | `~/.codex/config.toml`, `~/.codex/skills/` |
| Pi | `~/.pi/agent/mcp.json`, `~/.pi/agent/skills/` |
| OMP | `~/.omp/agent/mcp.json`, `~/.omp/agent/skills/` |

Skills are also mirrored into the harness-neutral `~/.agents/skills/` and into `~/.agents/agents.yaml`, which is what
the subagent definitions and `konoha agent` read. Chapter 9 covers per-client details and verification.

A fresh install mirrors 17 skills into all ten skill roots:

```
genin-skill  akatsuki-skill  anbu-skill  antislop  antislop-code  antislop-copywriting
antislop-human  antislop-layoutmobile  antislop-ui  chunin-skill  i-have-adhd
jonin-skill  kage-skill  konoha  sannin-skill  tokubetsu-jonin-skill  yamanaka-skill
```

Ten roots, seventeen skills each; visible with `konoha status`.

### 1.4 What lives where

| Path | Contents |
|---|---|
| `~/.konoha/konoha.db` | SQLite FTS5 database: skills, embeddings, tool telemetry, memories, task history |
| `~/.konoha/apps/web` | extracted prebuilt Web UI, versioned (`build/` ships with the package) |
| `~/.konoha/backups/` | timestamped, SHA-256-verified copies of harness configs taken before every write |
| `~/.konoha/tmp/<harness>/<session>/` | per-task working directories: `contract.jsonl`, `kage_review.json`, `status.json` |
| `~/.agents/` | harness-neutral skills and `agents.yaml` |
| systemd user unit / launchd agent | optional boot-time daemon for the Web UI, created only by `konoha service install`; absent on a default install |

All state stays on your machine. Outbound network traffic occurs only when you explicitly trigger registry lookups, web searches, Telegram alerts, or initial package downloads for auxiliary MCP servers.

### 1.5 What this manual does not cover

- The Web UI `/3d` route. It exists in the router (`Tools3DSetup` uses headless Forma 3D with zero Blender dependency); see [YAMANAKA-3D-WORKFLOW.md](YAMANAKA-3D-WORKFLOW.md).
- Yamanaka 3D and 2D pure-script studio pipelines beyond the CLI surface (see the note below, [YAMANAKA-2D-WORKFLOW.md](YAMANAKA-2D-WORKFLOW.md), and [YAMANAKA-3D-WORKFLOW.md](YAMANAKA-3D-WORKFLOW.md)).
- Anything released after 2.2.45.
- Fixes for defects found during verification. Chapter 13 records the defects; the manual documents behaviour as it
  is, not as it should be.

#### Yamanaka 2D/3D pure-script studio, headless Forma 3D and audio/TTS

Yamanaka includes the **Pure-Script 2D & 3D Creative Studio** (`2d_image`, `2d_video`, `3d_image`, `3d_video` across 7 cinematic styles, zero Blender) plus the 2D storyboard and anime video workflow under `/yamanaka`, alongside headless Forma 3D synthesis under `/3d/maker` and `/3d/setup`. Its audio mastering stage, `sai_audio_master` (`src/workflow/yamanaka/anime_story/audio_master.ts`), runs multi-speaker TTS through `edge-tts` with `piper` as the offline fallback, translates dialogue when requested, and outputs `mix.wav` plus optional `dub_<lang>.wav`. Callers pass `audioLanguage` (`ja` | `en` | `id`) and `dubLanguage` (`none` | `id` | `en` | `ja`); full node graphs, SSE events, and presets live in [YAMANAKA-2D-WORKFLOW.md](YAMANAKA-2D-WORKFLOW.md) and [YAMANAKA-3D-WORKFLOW.md](YAMANAKA-3D-WORKFLOW.md).

## 2. Install

- **Prerequisites**: Node.js `>= 24.0.0` and npm.
- **Expected output**: Running `konoha version` after install prints the local release banner with zero missing-runtime errors or engine warnings.
- **Next step**: Open [§3 First run](#3-first-run).

### 2.1 Requirements

| Requirement | Version | Needed for | Check |
|---|---|---|---|
| Node.js | **>= 24.0.0** (hard `engines` gate) | everything | `node -v` |
| npm | any version bundled with Node 24 | installing the package, launching the `aislop` server via `npx` | `npm -v` |
| `uv` / `uvx` | current | optional; the `aislop` server prefers `uvx` when present | `uvx --version` |
| git | any | installing 2.2.45 from source | `git --version` |
| disk | ~600 MB free | 386 MB installed package + 193 MB `~/.konoha` after `init` | `df -h ~` |

Measured on a clean 2.2.22 install: unpacked package **386 MB**, `~/.konoha` after `init` **193 MB** (16.3 MB of that
is the SQLite database), packed tarball **114.3 MB**.

Node 23 or older fails the engine gate at install time. There is no shim for older runtimes in 2.2.45.

### 2.2 The install rule

Install globally with npm, then run `konoha`. Do not use `npx i -g`: `npx` runs a package instead of installing it,
and `i -g` inside it is a mistake that npm happens to tolerate poorly. The two correct forms are:

```bash
# ephemeral one-shot execution, no global install:
npm exec --yes --package=konoha-mcp@latest -- konoha --version
# or: pnpm dlx konoha-mcp --version

# persistent global install (no install-time GPU provider downloads; runtime-only ONNX EP auto-selection with CPU fallback):
npm i -g konoha-mcp@latest
# or explicitly suppress install-time CUDA NuGet download (does not disable runtime EP discovery):
# ONNXRUNTIME_NODE_INSTALL=skip npm i -g konoha-mcp@latest
konoha init
```

When testing a release branch before npm publication (such as `feat/v2.2.45` pending release), neither registry form resolves to the unreleased version; use Section 2.6.

### 2.3 Linux (non-root)

A non-root global install needs a prefix npm can write to. Usually `~/.local`, which is already on `PATH` on most
distributions.

```bash
node -v                       # must print v24.x or newer
npm config set prefix "$HOME/.local"
ONNXRUNTIME_NODE_INSTALL=skip npm i -g konoha-mcp@latest
konoha version
```

If `konoha` is not found afterwards, `$HOME/.local/bin` is missing from `PATH`:

```bash
export PATH="$HOME/.local/bin:$PATH"     # add to ~/.bashrc or ~/.zshrc to persist
```

`EACCES` on a global install means npm is writing to a root-owned prefix. Fix the prefix as above; do not run the
install with `sudo`. This manual's verification install (recorded at 2.2.40) used an isolated `HOME` plus `npm i -g --prefix <dir>`, which
is the same mechanism without touching an existing npm setup:

```bash
HOME=/tmp/knh/home npm i -g --prefix /tmp/knh/prefix konoha-mcp-2.2.40.tgz
# added 39 packages in 12s
# /tmp/knh/prefix/bin/konoha -> ../lib/node_modules/konoha-mcp/bin/cli.ts
```

39 packages, no lifecycle-script failure, no permission escalation.

### 2.4 macOS

Identical to Linux, with one difference in packaging: Apple Silicon and Intel both use the same tarball, and there is
no native build step, so no Xcode command line tools are required. If npm's default prefix (`/usr/local` or
`/opt/homebrew`) is not writable, use the same `npm config set prefix "$HOME/.local"` pattern.

The Web UI service option uses launchd instead of systemd; `konoha service install` selects the platform
automatically (6.5).

### 2.5 Windows

Windows path handling lives in `src/deploy_utils.ts:48`. When `process.platform === 'win32'`, Konoha probes `npm.cmd root -g` with `shell: true, windowsHide: true`, and standard global installs land directly in `%APPDATA%\npm` on the user's default `PATH`:

```powershell
node -v
$env:ONNXRUNTIME_NODE_INSTALL='skip'
npm i -g konoha-mcp@latest
konoha version
```

Verification scope, stated plainly: **this manual's last full Linux Docker verification run was recorded at 2.2.32 inside Docker (`konoha-sandbox:local`, including ONNX compute fallback, memory/retrieval hardening, docs, and manifest suites), alongside the prior Windows dockur/QEMU VM and `windows-latest` CI leg coverage; it has not been re-executed as a new Docker run for 2.2.45.** The Windows commands above were executed there, not on
physical Windows hardware and not on Docker Desktop for Windows, so confirm with `konoha status` after installing and
report anything that differs.

What does back those platforms is the CI matrix, not this manual alone: `.github/workflows/cross-platform.yml` runs the
install, lint, sharded suite (`windows-latest`: 20 shards, `ubuntu-latest`: 10 shards, `macos-latest`: 5 shards), and fresh-install smoke step on `ubuntu-latest`, `windows-latest`, and `macos-latest` for every push, pull
request, and manual dispatch (`workflow_dispatch`). Locally, all three environments have a verification path: Linux (`pnpm test:sandbox` / `pnpm ci:act`), Windows (`docker/windows-vm/oem/run-ci.cmd` via `scripts/windows-ci.ps1`), and macOS (`KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox` for the clean-room container gate on Apple silicon, plus native replay on a Mac or the symlinked-`HOME` proxy on Linux; see `docs/CI.md`).

### 2.6 Installing 2.2.45 from source

Before the next release is published to npm, build and install `2.2.45` (from local branch `feat/v2.2.45`, pending release) from a clone:

```bash
git clone <repo> konoha && cd konoha
git checkout feat/v2.2.45              # local branch, pending release
pnpm pack                             # produces konoha-mcp-2.2.45.tgz
npm install -g ./konoha-mcp-2.2.45.tgz
konoha version                        # Current Version: 2.2.45
```

`pnpm pack` uses the package's own `files` list and bundles zero third-party packages (`bundleDependencies` is empty; token counting uses standard runtime dependency `js-tiktoken@1.0.21` replacing retired `gpt-tokenizer`). `package.json` declares zero install lifecycle scripts (`preinstall`/`install`/`postinstall`) and solely the Option A root override `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` (downstream `npm`/`pnpm` consumers ignore published `overrides`); Konoha's zero-network `dist/src/postinstall_sanitize.js` (`playwright-core/bin/reinstall_msedge_*.ps1` cleanup) runs via custom installers (`scripts/install.sh`, `scripts/install.ps1`, printing post-install `Next:` steps), `src/deploy_installer.ts`, idempotent lazy `bin/cli.ts` startup, and `bin/commands/upgrade.ts` (unconditional `stderr` failure reporting in both) across both `npm` and `pnpm` (`npm pack` fails on a pnpm-installed workspace).

When upgrading an already-published release in place, `konoha upgrade --yes` orders `npm`, `pnpm`, and `yarn` with the owning package manager first and isolates spawns in `os.tmpdir()` (`npm_config_min_release_age=0`). For Yarn (Issue #98, `bin/lib/upgrade_pm_roots.ts`), Classic Yarn v1 resolves global installs via `yarn global dir` (plus `node_modules`) and cleans caches with `yarn cache clean`; Yarn Berry v2+ skips `yarn global dir` and uses `yarn cache clean --all`, while `YARN_GLOBAL_FOLDER` and `npm_config_global_folder` supply cross-platform root hints and post-upgrade verification prefers the package manager that performed the install (`pickGlobalPackageCandidate`). It tries `konoha-mcp@<version>` across candidate PMs first. If every candidate fails on the registry spec, it retries those PMs against the validated direct npm `.tgz` tarball, then falls back to `github:andycungkrinx91/konoha#<tag>` (for example, `#v2.2.30`). On an unpublished branch commit, `konoha upgrade` aborts cleanly without touching the existing install (12.1 shows the exact output).

### 2.7 Verify the install

```bash
konoha version       # prints the version banner
konoha status        # skill roots and database health
konoha test          # exercises the MCP tool surface end to end
```

`konoha status` on a healthy fresh install lists ten skill roots with seventeen skills each. `konoha test` ends with
`All tests passed`.

One caveat about `konoha version`: it also compares against the npm registry dist-tag, and when your installed release is ahead of the latest published npm release,
the message "You are already running the latest version" means the registry is not newer than your local install, not that both versions are equal (see Chapter 13).

## 3. First run

- **Prerequisites**: Completed installation from [§2 Install](#2-install) with `konoha` on your `PATH`.
- **Expected output**: `konoha init` builds `~/.konoha/konoha.db`, registers your detected AI tools, and `konoha test` ends with `All tests passed`.
- **Next step**: Log in to the local Web UI if you use it and replace the bootstrap password right away (Section 3.4).

### 3.1 What `konoha init` does

The installer performs seven steps, in its own words:

1. Checks requirements (Node.js >= 24, uv for Python tools).
2. Creates the `~/.konoha` directory structure.
3. Copies runtime and migration files.
4. Discovers skills directories (`~/.agents/skills`).
5. Seeds canonical subagent skills and builds their vector embeddings (`~/.konoha/konoha.db`).
6. Registers Konoha and Aislop MCP tools with your AI coding assistants.
7. Configures multi-agent team rules (Antigravity, Cursor, Claude Code, OpenCode, Codex, Pi, OMP).

Step 5 is the slow one on first run: embedding the seeded skill corpus into SQLite is most of the wall time.
Embedding uses one thread per physical core, so a full rebuild uses the machine without oversubscribing it.
There is no flag or environment variable for this, and the thread count does not depend on whether stdout is a
terminal; ONNX Runtime would otherwise take one thread per logical core, and on an SMT chip those hyperthreads
compete for the same execution units. Measured on a 16-thread Ryzen 9 5900HX over 600 real skill chunks, 4
threads embedded at 204 chunks/s, 8 at 243, 12 at 227 and 16 at 202, so the physical core count is both the
fastest and the politest setting. The ratio comes from /proc/cpuinfo on Linux, so a 4-vCPU virtual machine
without SMT still gets all four threads instead of half of them; macOS and Windows have no cheap topology
query and are capped at eight.

Re-running `init` on an existing install does the same work against the runtime it finds, plus one thing that only matters the second time: it runs the migration pass, so a legacy opt-in cyber pack from an earlier release is purged rather than left behind. It never starts or restarts the Web UI; that is `konoha ui start`, always by hand.

### 3.2 Options

| Flag | Effect |
|---|---|
| `-h`, `--help` | print installer help (safe, does no work) |
| `-y`, `--yes` | auto-approve every prompt; also implied by `CI=true` |
| `--force` | purge package caches, stop the running Web UI, refresh runtime files |
| `--client=<name>` | limit configuration to specific clients: `cursor`, `claude`, `opencode`, `omp`, `codex`, `pi`, `antigravity`, `commandcode`, `all` |
| `--no-project` | skip project-level writes (always enforced; Konoha configures global user harness settings only) |
| `--with-red-team` | opt in to the cyber pack (offensive and dual-use reference material, fetched from a release asset and SHA-256 verified) |
| `--no-embed` | skip vector embedding; search stays keyword-only until you run `konoha migrate` |

`--client=<name>` implies non-interactive mode: naming clients is treated as consent, so the confirmation prompt is
skipped. `--yes` does the same without narrowing the client set.

### 3.3 A real first run

```bash
konoha init --yes
```

Measured on a clean install: **166.82 s** end to end. What it produced:

- ten skill roots, seventeen skills each, plus `~/.agents/agents.yaml`
- `~/.konoha/konoha.db`, 16.3 MB, measured in that 2.2.20 install (`CURRENT_SCHEMA_VERSION = 13` on the current v2.2.45 tree includes the 10 isolated `cve_*` tables from v13 plus `vault_credentials`, `vault_policies`, and `vault_audit` from v12 alongside `memory_audit_events`, `memory_relations`, `provider_usage`, `chunin_knowledge`, `chunin_knowledge_fts`, and `sdlc_contracts` for `71` base tables: `50` declared + `21` FTS5 shadow tables, including native code intelligence)
- harness configs for Antigravity, Cursor and OMP among others, each written with a SHA-256-verified backup of the
  previous file
- the prebuilt Web UI extracted to `~/.konoha/apps/web`
- a Web UI listener started at `http://127.0.0.1:1404/` (in that 2.2.20 run; in 2.2.45, `konoha ui start` is strictly manual per Section 5.6)

If you want a narrow install that touches only one harness:

```bash
konoha init --yes --client=cursor
```

Re-running `init` on a configured machine is non-destructive: existing configs are merged, not replaced, and every
touched file is backed up first. `--force` is the option that discards and refreshes.

### 3.4 The first credential

The Web UI does not ask you to create an account. On first login it accepts a bootstrap password and then forces you
to replace it:

```
bootstrap password: konohagakure
```

The flow, as observed against the running server:

| Step | Request | Observed result |
|---|---|---|
| Pre-login probe | `GET /api/v1/auth/status` | `{"authenticated":false,"is_bootstrap":true,"needs_initial_setup":true,"requires_password_change":false}` |
| Login | `POST /api/v1/auth/login` with `{"password":"konohagakure"}` | `200`, body includes `"is_bootstrap":true,"requires_password_change":true` |
| Forced change | `POST /api/v1/auth/change-password` | the only API reachable while the bootstrap flag is set |

Bootstrap mode locks down almost the entire HTTP surface (`src/web_server.ts:103`). Until you set a custom password, every endpoint except login, logout, and change-password is blocked, unauthenticated `GET /` requests return a `307` login redirect, and cookies expire after 12 hours (43,200,000 ms).

Change the password immediately after the first login. `konohagakure` is public knowledge; it protects nothing.

### 3.5 Post-install checks

```bash
konoha status
```

Expect a healthy database report across ten skill roots. Each root should list all seventeen seeded skills; if any client root is missing because its harness arrived later, run `konoha init --client=<name>` to register it.

```bash
konoha test
```

Runs the MCP tool surface end to end and prints a per-tool PASS line, ending with `All tests passed`. Measured at
**3.72 s**. One cosmetic defect: the summary line reads `Total indexed: undefined entries` (13.2). The tests
themselves still pass; the counter is broken, not the data.

### 3.6 Changing the listening port

The Web UI port is the `ui_port` configuration value, defaulting to `1404` (`bin/lib/paths.ts:70`). Set it before
starting the UI if 1404 is taken; chapter 5 covers the `config` command, and chapter 12 covers stopping and
restarting the listener.

## 4. Core concepts

Eight ideas carry the rest of this manual. Each maps to a table in `~/.konoha/konoha.db`.

### 4.1 Skills and references

A **skill** is a named, versioned set of instructions. A **reference** is a document that belongs to a skill; the
material the skill points at when it needs detail.

A fresh 2.2.22 database contains 17 skills and 213 references, stored in one `skills` table discriminated by `type`.
References are addressed hierarchically, `<skill>/<reference>`:

```
anbu-skill                             (type: skill)
anbu-skill/api-design-expert           (type: reference)
akatsuki-skill/red-team-offensive      (type: reference)
konoha                                 (type: skill - the runtime contract itself)
```

Retrieval operates over 3,421 pre-split rows in `skill_chunks`. Indexing those chunks in both FTS5 (`skills_fts`) and the vector table lets queries finish in milliseconds, though building the embeddings accounts for most of `init`'s two-and-a-half-minute runtime.

Plain Markdown mirrors also remain on disk. Because each harness skill root receives standard skill folders during setup, harnesses that read local files directly still function even when MCP is disabled.

### 4.2 Agents

Konoha ships nine agent definitions, seeded into the `agents` table and mirrored to `~/.agents/agents.yaml`:

| Agent | Role |
|---|---|
| `sannin` | router: classifies a task, picks one agent or a parallel wave, tracks the gate state |
| `genin` | read-only codebase exploration |
| `kage` | architecture and review; owns the plan and the final verdict |
| `chunin` | external research and evidence synthesis |
| `jonin` | frontend and UI implementation |
| `anbu` | backend, DevOps, debugging |
| `tokubetsu-jonin` | documentation and artefact generation |
| `akatsuki` | red-team and blue-team security work |
| `yamanaka` | generative 3D |

Every subagent pairs a dedicated skill with a shared archetype. Specifically, Konoha combines the agent's primary skill (such as `jonin-skill`) with its row in `soul_archetypes` to form a deterministic prompt prefix that upstream model providers can cache across turns, driving the savings measured in chapter 11.

### 4.3 Workflows and human gates

Multi-step work runs as a workflow with two mandatory human checkpoints:

| Gate | Internal state | What it means | Allowed replies |
|---|---|---|---|
| Gate 1 | `pending_plan_approval` | a plan exists; nothing is executed yet | approve, reject and regenerate, or supply your own choice |
| Gate 2 | `pending_human_signoff` | work is done; a verdict is owed | approve, or send it back for remediation |

Gates fail closed: an agent cannot approve its own plan, and routing a task is explicitly not authorisation to pass
Gate 1 (`src/mcp/workflow_runner.ts`). If a harness cannot render the prompt, the workflow stops rather than
proceeding.

Each gate payload carries a `picker` block naming the control the active harness provides along with an OMP-style `preview`, so gates render as a picker rather than a numbered list. OMP receives a native `ask` call carrying an HTML radio form (`{ html, i }`), `Claude` receives `AskUserQuestion`, and Antigravity receives `ask_question`, which the IDE renders as its own approval card with unnumbered 1 to 3 options (numbered 1 to 4 with `Write-in...` by the UI). For a native question tool the agent calls it first and prints the review preview or signed `picker.url` only when that tool is missing, so a working client never sends the human to a browser tab. Antigravity key data: the `ask_question` renderer exists in the installed IDE bundle (`resources/app/out/jetskiAgent/main.js`), but whether a given MCP-driven agent session exposes it cannot be checked without the running IDE. Harnesses without a question tool get `transport: chat_choice`: the gate prints numbered options in the conversation and waits for the human's reply, which resumes through `sannin({ task_dir, choice, refinement })`. A loopback page at `/api/v1/hitl/picker` still exists for headless or scripted use, but no client is handed a browser link as its approval surface. Both routes run inside the MCP process (`src/mcp/hitl_picker_server.ts`) on the port above `ui_port`, so links work with `konoha ui` stopped and never make the dashboard report a phantom instance. Harnesses lacking a question tool use this form rather than an invented tool name that would fail at runtime. Per-gate HMAC signatures of the task directory (keyed by the session token) keep the master token out of transcripts, scope each link to one directory containing `status.json`, and resume every transport through `sannin({ task_dir, choice, refinement })`.

Workflow surfaces by harness (Brief, Plan approval, Todo):

| Client | Plan approval control | Todo control | Notes |
|:---|:---|:---|:---|
| Antigravity | native `ask_question` card | `task_boundary` + `task.md` (`update_steps` on CLI) | IDE renders the question card; CLI uses `update_steps` |
| OMP | native `ask` HTML form | `todo_write` | full native surface |
| Claude Code | native `AskUserQuestion` | `TodoWrite` | full native surface |
| OpenCode | numbered prompt in the chat | `todowrite` | `/konoha` runs under the `konoha-workflow` agent |
| Codex | numbered prompt in the chat | `update_plan` | plan payload is a status list, not an interactive dialog |
| Cursor | numbered prompt in the chat | `TodoWrite` plus `TODO.md` artifact | no question API; chat is the native surface, and the tool name is unverified |
| Command Code | numbered prompt in the chat | `TodoWrite` plus `TODO.md` artifact | same caveat as Cursor |
| Pi | numbered prompt in the chat | `todo_write` | no prompt directory, so `/konoha` comes from the extension, not a command file |

The brief travels with execution: the graph writes `status.brief` (objective plus validation criteria), `formatBriefBlock` renders it, every gate envelope carries it, and `_dispatchExecutePhase` returns it in the payload next to the slice task so dispatch appends the block to the spawn prompt. Tests assert the rendering, the payload field, and persistence after approval; they do not assert the recorded directive string, which some resume paths build before the brief node runs. A harness without a todo tool still receives the markdown checklist and `TODO.md`, and no client is promised a dialog its API does not provide.

Each workflow gets an isolated task directory:

```
~/.konoha/tmp/<client>/<session>/scratch/tasks/<task_id>/
  status.json  contract.jsonl  kage_review.json
```

Legacy file-based IPC (`prompt.md`, `delegate.md`, `delegated.md`, `result.md`, `plan.md`, `finding.md`, `findings.md`, `final_report.md`) is retired. Task inputs arrive via `<USER_REQUEST>`, JSONL transcripts, and structured MCP arguments, while agent completions and workflow contracts persist in `contract.jsonl` and SQLite tables (`sdlc_contracts`, `sdlc_tasks`). Terminal completion contracts are recorded into `contract.jsonl` and SQLite, replacing legacy markdown reports.

### 4.4 Tasks, telemetry and savings

Every tool call is recorded in `tool_calls`: name, payload size, timestamps. That table is the basis of
`konoha savings`, which reports token spend per task and the delta against the pre-optimisation baseline. A fresh
install that has only run `konoha test` shows a dozen rows; real work accumulates quickly.

`sdlc_tasks` holds workflow state, `active_sessions` the live ones, and `validation_results` the outcome of
certification runs. All of it is local; nothing is uploaded.

### 4.5 Scope: global harness config and project database metadata

Konoha writes harness configuration, rules, commands, and `aislop` policies solely in your global user directories (`~/.cursor/`, `~/.codex/`, `~/.claude/`, `~/.config/opencode/`, `~/.commandcode/`, `~/.pi/agent/`, `~/.omp/agent/`, `~/.gemini/`, `~/.konoha/`). Project working trees are never modified by client setup.

Per-repository context is tracked only inside SQLite (`projects`, `project_contexts`, and `project_memories` tables via `konoha project` or MCP tools), keeping repositories free of injected harness or linter files.

### 4.6 Memory

Two memory tables extend the prompt beyond static skills:

| Memory | Tools | Lifetime |
|---|---|---|
| persona | `save_persona_memory`, `query_persona_memory`, `list_persona_memories`, `delete_persona_memory` | per agent; lets an agent keep decisions across sessions |
| project | `save_project_context`, `get_project_context`, `query_project_memory` | per repository |

Memories are searchable (FTS5, `persona_memories_fts`) and inspectable without SQL: the Web UI has a `/persona`
route, and the CLI's `data` command family can export them (5.4).

### 4.7 Token budgets

Every read tool is bounded by construction. There is no "read the whole repository" tool and no unbounded grep:
results carry a count cap, and `get_skill` accepts `section` and `token_budget` so you can ask for a slice of a skill
rather than the whole thing. Measured effect: a targeted section read costs 222 tokens against 1,719 for the full
document; an 87% reduction (chapter 11).

This is the mechanic behind the product's headline claim. If you skip it and load whole skills, Konoha is just a
folder of Markdown with extra steps.

### 4.8 The remaining subsystems, in one line each

| Subsystem | Command | Detail |
|---|---|---|
| queue | `konoha queue` | durable prompt queue with retry and backoff |
| bridge | `konoha bridge` | exposes local models and remote bridges to the harness (`status`, `list`, `models`) |
| mode | `konoha mode` | switches the active execution mode (pipeline, direct, and per-client variants) |
| service | `konoha service` | long-running workers and daemons |
| webhook | `konoha webhook` | outbound notifications on task state change |
| embed | `konoha embed` | rebuilds vector embeddings for the skill corpus |
| migrate | `konoha migrate` | schema and corpus migration between versions |
| data / db | `konoha data`, `konoha db` | export, import, integrity check, salvage |
| soul | `konoha soul` | inspect the archetype definitions agents are built from |

Each has its own entry in chapter 5.

## 5. CLI reference

Running `konoha help` displays the CLI banner and command catalog. Most individual subcommands also accept `konoha <command> --help` for usage flags, apart from the two exceptions documented in section 5.9 (`tui` and `doctor`).

Global options, valid anywhere: `--force` (clean re-installation, used with `init`), `--skills-dir <path>` and
`--clean` (used with `migrate`).

### 5.1 Command catalog

| Command | Purpose | Subcommands / notable flags |
|---|---|---|
| `agent` | configure ninja subagents | `list`, `create`, `delete`, `status`, `skill`, `models`, `--tui` |
| `akatsuki` | red-team / blue-team lab | `status`, `init`, `tools` |
| `auth` | web console credentials | `konoha auth reset` |
| `bridge` | bridge router to local and remote models | `status`, `list`, `create`, `delete`, `enable`, `disable`, `start`, `stop`, `restart`, `models` |
| `clean` | reclaim `~/.konoha` space | removes stale backups and dead PIDs |
| `config` | CLI configuration | `list`, `get`, `set`, `unset`, `backup`, `backups`, `restore` |
| `data` | session history, knowledge brain, DB size | `view`, `memory`, `add`, `search`, `delete`, `correct`, `withdraw`, `history`, `graph`, `maintain`, `revert`, `export`, `prune`, `vacuum`, `backup`, `rebuild-fts`, `check`, `restore` |
| `db` | integrity, backup, and recovery | `check`, `backup`, `restore` |
| `detect-ai` | AI fingerprints in a site or project | `konoha detect-ai <target> [--json]` |
| `detect-docs` | Local structure/format and writing-pattern heuristic flags (not authorship or ZeroGPT proof) | `konoha detect-docs <file_path> [--json]` |
| `doctor` | environment diagnostics | detects and fixes integration issues |
| `embed` | rebuild vector embeddings | implies `--rebuild-embeddings` |
| `help` / `-h` | this catalog | None |
| `init` | first-time setup | see 3.2 |
| `migrate` | re-index the skills database | `--skills-dir`, `--clean`, `--rebuild-embeddings` |
| `mode` | HITL vs YOLO | HITL asks at both gates; YOLO skips them unless `KONOHA_HITL_MODE=enabled` |
| `project` | project workspaces, stacks, invariants | None |
| `queue` | background prompt queue and worker | None |
| `reinstall` | clean re-install, replace config | implies `--force` |
| `run-agent` | run one subagent through the CLI bridge | mandatory Kage review; `--parallel --agents a,b` |
| `savings` | token savings | `Today`, `7 days`, `All time` |
| `search` | keyless web search | SearXNG, DuckDuckGo, Wikipedia |
| `service` | OS daemon for the Web UI | systemd / launchd |
| `skill` | manage skills | `list`, `search`, `add`, `remove` |
| `soul` | the Ninja's Soul doctrine | tenets and archetypes |
| `status` | install health, DB size, loaded skills | None |
| `task` | SDLC governance tasks | `list`, `show`, `plan`, `brief`, `todo`, `slop`, `delete`, `clear` |
| `telegram` | bot reporting and remote prompting | see chapter 8 |
| `test` | verify the MCP server | None |
| `tui` | full-screen interface | chapter 6 |
| `ui` | local Web UI on port 1404 | `start`, `build` |
| `uninstall` | remove Konoha | keeps custom skill files |
| `upgrade` | upgrade from the npm registry | `--yes`, `--force` |
| `vault` | zero-leakage credential vault & TUI | `list`, `run`, `add`, `view`, `delete`, `import`, `rotate`, `rekey`, `unlock`, `lock`, `policy`, `audit`, `doctor` |
| `version` / `-v` | version, plus a registry freshness check | None |
| `webhook` / `webhooks` | outbound notifications | Bearer, API Key, JWT |
| `yamanaka` | 2D anime and 3D asset presets | `"<prompt>" --preset <name> --mode 2d\|3d --list-presets --run` |

### 5.2 `skill`

```bash
konoha skill list                 # installed skills with byte sizes
konoha skill search golang        # search the public registry
konoha skill add <name>           # install from the registry
konoha skill import <path|url> [skill-name]  # normalize external repo/Claude/Hermes/single skill & Guardian scan
konoha skill remove <name>
```

`add` writes into the local database and mirrors the skill into every configured harness root; it does not touch
existing custom skill files. `import` (`src/workflow/skill_import_installer.ts`, `src/workflow/skill_import_layouts.ts`, `bin/commands/skill.ts`) detects `repo-skills`, `claude-skills`, `hermes-skills` (`~/.hermes/skills/<name>`), or `single-skill` layouts, normalizes into staging within extension, escaping-symlink, size, and file-count bounds, and runs `skill_guardian` before installing into the active skill root. `search` needs network access; `list` never does.

### 5.3 `agent`

```bash
konoha agent list                 # roster with enabled state
konoha agent list --tui           # same, inside the TUI
konoha agent skill genin          # interactively assign skills to one agent
konoha agent models               # interactively choose models per agent
konoha agent status               # runtime status per agent
konoha agent create               # write a new agent definition
konoha agent delete <name>
```

`konoha agent models` and `konoha agent skill` are interactive: they print a menu and wait for input, so they do not
complete under a non-interactive shell. Chapter 6 covers the TUI equivalents.

### 5.4 `config`, `data`, `db`

```bash
konoha config list                # every key, current value, source
konoha config get ui_port
konoha config set ui_port 1500
konoha config unset ui_port       # back to default

konoha data view                  # session history, memory counts, database size
konoha data backup                # online SQLite backup + paired .vault_salt/.vault_key sidecars
konoha db check                   # SQLite integrity check
konoha db backup                  # online SQLite backup ([path] [--to <bcp>] [--force])
konoha db restore                 # recovery from snapshot, restoring paired vault sidecars
```

`config set` writes to the user config file; `unset` restores the shipped default rather than deleting the key
concept. The Web UI exposes the same values on `/settings`.

### 5.5 `task`, `mode`, `project`

```bash
konoha task list                  # recent SDLC tasks, DoR readiness, review mode
konoha task show <id>             # task summary, plan/brief/todo snapshot, evidence
konoha task plan <id>             # full recorded PLAN.md / status.json plan text
konoha task brief <id>            # synthesized execution brief and criteria
konoha task todo <id>             # agent TODO slices and completion counts
konoha task slop <id>             # anti-slop delivery gate findings
konoha mode                       # switch HITL / YOLO
konoha project                    # registered workspaces, detected stacks, invariants
```

`mode` decides whether the gates in 4.3 run. HITL asks at Gate 1 and Gate 2; an explicit YOLO skips both and records
the auto-approval, while `KONOHA_HITL_MODE=enabled` forces them back even in YOLO. Routine confirmations follow the same
choice.

What YOLO (`hitl_mode = disabled`) does and does not do:

| Behavior | HITL (`enabled`) | YOLO (`disabled`) |
|:---|:---|:---|
| Routine confirmations | asked | skipped |
| Gate 1 (Plan Approval) | pauses | skipped |
| Gate 2 (Delivery Sign-Off) | pauses | skipped |
| `KONOHA_HITL_MODE=enabled` | enforces | overrides YOLO and enforces |

Regression coverage: `tests/test_yolo_surface.ts` (mode set on a bare database, persistence, YOLO skipping Gate 1,
restoring HITL, YOLO skipping both gates, and HITL still pausing with a client
picker, and `KONOHA_HITL_MODE=enabled` outranks YOLO).

### 5.6 `ui` and `service`

```bash
konoha ui start                  # foreground; Ctrl+C stops it
konoha ui build                  # compile the SvelteKit bundle
konoha service install           # optional boot-time OS service
konoha service status
```

Port defaults to 1404 and follows the `ui_port` config value. `konoha ui` has exactly two subcommands, `start` and
`build`: the server runs in the foreground and the terminal owns its lifetime. A second `start` on a port that is
already listening exits 1 rather than running a duplicate.
Observed `konoha service status` on a working install with no OS service registered:

```
○ NOT INSTALLED  OS daemon service unit is not registered.
  Supported platform: Linux (systemd --user)
  Port 1404 listener: ACTIVE (started by `konoha ui start`)
```

That combination is normal: the UI can be running manually while no boot-time unit exists.

The server holds the SvelteKit handler in memory, so replacing the runtime under it does not change what it serves.
After `konoha ui build` or an upgrade, Ctrl+C and `konoha ui start` again. Nothing starts it implicitly, not `init`,
not `upgrade`.

### 5.7 `savings`, `search`, `clean`

```bash
konoha savings                    # Today / 7 days / All time
konoha search "mcp server design" # keyless: SearXNG, DuckDuckGo, Wikipedia
konoha clean                      # stale backups, dead PIDs, disk reclaim
```

`savings` reads the `tool_calls` table (4.4); it reports what actually happened on this machine, not a marketing
figure. `search` needs no API key and falls back across three providers in order.

### 5.8 `run-agent`

```bash
konoha run-agent --agents jonin,tokubetsu-jonin --parallel
konoha run-agent <agent>
```

Executes the agent out of process and routes the result through Kage review before returning. `--parallel` fan-out is
the CLI equivalent of dispatching multiple subagents at once; each branch must stay inside its assigned file set.

### 5.9 Two help commands that do not print help

Two subcommands ignore the `--help` flag completely. Invoking `konoha tui --help` opens the interactive TUI immediately, while `konoha doctor --help` triggers a full diagnostic and repair run that migrates skills and unpacks the Web UI (recorded as defects D4 and D5).

### 5.10 `upgrade` and `uninstall`

```bash
konoha upgrade --yes              # registry upgrade, backs up configs first
konoha uninstall                  # remove the MCP server, keep skill files
```

`upgrade` checks the installed version against the registry first and orders `npm`/`pnpm`/`yarn` with the owning package manager first under neutral `os.tmpdir()` isolation (`npm_config_min_release_age=0`). Under Issue #98 (`bin/lib/upgrade_pm_roots.ts`), Yarn Classic v1 probes `yarn global dir` and runs `yarn cache clean`, whereas Yarn Berry v2+ skips `yarn global dir` and runs `yarn cache clean --all`; post-upgrade verification scopes candidate selection to the installing package manager (`installedPm`). It falls back from registry specs to validated direct `.tgz` URLs and `github:andycungkrinx91/konoha#<tag>`. Before delegating to the package manager, it saves a
SHA-256 verified backup of each affected config file at
`~/.konoha/backups/configs/<client>/global/<ts>-<sha>-<file>.bak`. If no installer can install the requested version, the command
exits 1 cleanly with no changes (see Section 12.1 for full output).

### 5.11 `yamanaka`

```bash
konoha yamanaka --list-presets
konoha yamanaka "Rain-slick roofs lit by warm lanterns" --preset cinematic --mode 2d
konoha yamanaka "Weathered brass mug on an oak desk" --preset product_shot --mode 3d --run
```

`konoha yamanaka` pairs one of the five built-in presets (`product_shot`, `character`, `room`, `logo_3d`, `cinematic`) with your prompt to configure either `2d` or `3d` generation parameters cleanly (`--list-presets` prints the full table, and `--run` launches the 3D graph directly). All flags share one parser. Details live in [YAMANAKA-2D-WORKFLOW.md](YAMANAKA-2D-WORKFLOW.md) and [YAMANAKA-3D-WORKFLOW.md](YAMANAKA-3D-WORKFLOW.md).

### 5.12 `vault`

```bash
konoha vault                      # interactive TUI (requires TTY)
konoha vault list [--kind <k>] [--host <h>] [--json]
konoha vault run <alias> --tool <tool> [--target <host>] [--cwd <dir>] [--timeout-ms <ms>] [--inject-mode env|stdin] [-- <args...>]
konoha vault add <alias> --kind <ak_sk|ssh_key|token|api_key|username_password|kubeconfig|secret> [--hosts a,b] [--tools t1,t2] [--approval policy] [--stdin]
konoha vault import --from <ssh|kubeconfig|aws> <path> --name <alias> [--hosts a,b] [--approval policy]
konoha vault view <alias> [--reveal] [--json]
konoha vault rotate <alias> [--stdin]
konoha vault rekey
konoha vault policy set <alias> --approval <always_allow|policy|always_ask> --hosts <csv> --tools <csv>
konoha vault unlock [--ttl-min <n>] [--init] | lock
konoha vault audit [--cred <alias>] [--limit <n>] [--json]
konoha vault delete <alias> [--yes]
konoha vault doctor [--json]
```

`konoha vault` manages encrypted credentials stored in `vault_credentials` (`enc:v3:` AAD). Passing secrets on the command line (`--secret`, `--password`, `--passphrase`, `--token`, `--api-key`, `--private-key`, `--key`, `--secret-key`, `--value`, `-p`) is rejected immediately so secrets never enter shell history or process listings; enter values interactively via the masked TTY prompt or pipe JSON over `--stdin`.

`konoha vault view <alias>` prints non-secret metadata only (alias, kind, allowed hosts/tools, policies). `konoha vault view <alias> --reveal` requires all 7 anti-exfiltration gates to pass: interactive TTY, no `--json`, no CI env (`CI`, `KONOHA_NON_INTERACTIVE`), no coding-agent/harness env (`KONOHA_MANAGED_CONTEXT`, `KONOHA_AGENT`, `CLAUDECODE`, `CODEX_SANDBOX`, etc.), no active Konoha workflow session, explicit alias re-typing, and passphrase re-verification when passphrase mode is active. For Terraform, `kubectl`, `helm`, `aws`, `ssh`, `gh`, `docker`, and `vault_list` / `vault_run` MCP recipes, see [VAULT-GUIDE.md](VAULT-GUIDE.md).

## 6. TUI

`konoha tui` is the subagent console. It is not a separate application: the command is a thin alias for
`konoha agent list --tui` (`bin/cli.ts:131`).

### 6.1 What you see

A single table of nine subagents, one row each, with the skills currently assigned to that agent:

```
Subagents List
════════════════════════════════════════════════════════════
│ Subagent           │ Title                                        │ Active Skills        │
│ ✧ @sannin          │ MCP Router & Orchestrator                    │ sannin-skill, antislop
│ ⚑ @genin           │ Codebase Exploration                         │ genin-skill, i-have-adhd, antislop, antislop-human, antislop-code
│ ◎ @kage            │ Village Leader & Architect                   │ kage-skill, i-have-adhd, antislop, antislop-human, antislop-code
│ ▫ @chunin          │ Research & Intel                             │ chunin-skill, i-have-adhd, antislop, antislop-human, antislop-code
│ ♦ @jonin           │ UI & Frontend Specialist                     │ jonin-skill, i-have-adhd, antislop, antislop-ui, antislop-human, antislop-layoutmobile, antislop-code
│ ♠ @anbu            │ Backend Specialist, Bug Fixing & DevOps      │ anbu-skill, i-have-adhd, antislop, antislop-human, antislop-code
│ ⬡ @tokubetsu-jonin │ Technical Writing & Scribe                   │ tokubetsu-jonin-skill, i-have-adhd, antislop, antislop-copywriting, antislop-human, antislop-code
│ ⚔ @akatsuki        │ Red-Team & Blue-Team Security Specialist     │ akatsuki-skill, i-have-adhd, antislop, antislop-human, antislop-code
│ ❖ @yamanaka        │ Generative 3D & Spatial Subsystem Specialist │ yamanaka-skill, i-have-adhd, antislop, antislop-human
```

The right column is the useful part: it shows exactly what each agent will load, which is how you audit a
misbehaving agent without reading YAML.

### 6.2 Keys

| Key | Action |
|---|---|
| `j` or `↓` | move down |
| `k` or `↑` | move up |
| `Enter` | open the selected agent's detail view |
| `m` | toggle HITL mode for the current project |
| `Esc` | leave the list view; from the list, quit |
| `q`, `Backspace`, `Esc` | from the detail view, back to the list |
| `Ctrl-C` | exit immediately |

The detail view shows title, keywords, active skills and the delegation envelope for that agent. `m` is a real mode
switch, not a display toggle: it writes the project's `hitl_mode` setting through `sdlc_manager`, the same value
`konoha mode` changes (5.5). HITL then asks at both gates; YOLO skips them unless `KONOHA_HITL_MODE=enabled`.

### 6.3 When the TUI is unavailable

The console requires a TTY with raw-mode support. Redirected input, a CI runner, or an MCP call has no raw mode, so
use the non-interactive equivalents instead:

```bash
konoha agent list                 # same data, plain text
konoha agent status
konoha skill list
```

### 6.4 The other interactive screens

Two `agent` subcommands are menu-driven rather than full-screen, and behave the same way: they render a numbered list
and wait for a keypress. Neither completes in a non-interactive shell.

```bash
konoha agent skill genin          # assign or remove skills for one agent
konoha agent models               # pick the model per agent
```

Assigning a skill writes the agent record and re-mirrors the agent's prompt through `agents.yaml`; it does not delete
the skill itself.

### 6.5 `--help` is a trap here

Passing `--help` to `konoha tui` opens the interface immediately. Because no dedicated help screen exists for this subcommand (defect D4), run `konoha help` when you only want the top-level command summary.

## 7. Web UI

Port 1404 serves a prebuilt SvelteKit single-page console. Beyond exposing the same configuration controls as the CLI, the browser interface charts historical token telemetry, live subagent activity, and vector chunk coverage.

### 7.1 Starting and reaching it

```bash
konoha ui start
konoha ui build
```

Nothing starts it for you: run `konoha ui start` in a terminal and leave it running. `http://127.0.0.1:1404/` binds to
loopback only; there is no remote exposure without a bridge or tunnel (chapter 10 covers `/remote` and Telegram).

Before login, `GET /` answers `307`: a redirect to the login page, not an empty dashboard. The app also polls a
health endpoint every 10 seconds and holds an SSE connection for live updates, so a running UI shows database and
agent state changing without a manual refresh.

### 7.2 The nineteen routes

| Route | Menu label | What it does |
|---|---|---|
| `/dashboard` | Dashboard | aggregate health: database, skill counts, recent activity |
| `/activity` | Agent Activity (Live) | live stream of agent and tool calls |
| `/clients` | Client IDEs | which harnesses are configured, and what was written where |
| `/bridges` | LLM Bridges | bridge router to local and remote model endpoints |
| `/vault` | Vault (Secrets) | zero-leakage credential aliases, policy rules, passphrase lock/unlock, redacted audit log, and live SSE HITL approvals |
| `/remote` | Remote Access (Telegram) | Telegram bot configuration and session pairing |
| `/savings` | Token Savings (Telemetry) | the same numbers as `konoha savings`, charted |
| `/agents` | Ninja Agents | the nine agents, their skills, models and status |
| `/skills` | Skills & Vectors (FTS5) | skill corpus, chunk counts, embedding state |
| `/persona` | Persona & Memory | per-agent memories, searchable |
| `/context` | Workspace Context | per-project invariants and stacked detection |
| `/search` | Web Search (SearXNG) | keyless web search from the browser |
| `/code` | Code Intelligence | native WASM AST, FTS5, and Granite/MiniLM hybrid code search with per-repository `root` / `root_hash` isolation |
| `/detector` | AI Detector (Web & Docs) | scan a site or document for AI fingerprints |
| `/tasks` | SDLC Tasks | workflow tasks, gate state, readiness |
| `/doctor` | Health & Doctor | diagnostics, the same checks as `konoha doctor` |
| `/docs` | Documentation | browse the shipped Markdown documentation |
| `/settings` | Settings & Auth | password change, port, preferences |
| `/skill` | (detail view) | one skill: content, references, byte and line counts |

Logging out is triggered from the sidebar menu. Posting to `/logout` clears the active session immediately; otherwise, the console stays unlocked without an idle timeout until the 12-hour cookie expires.

`/yamanaka`, `/3d`, `/3d/setup` and `/3d/maker` appear in navigation under a **Beta** badge (`apps/web/src/lib/shared/ui/navConfig.ts`, `apps/web/src/components/BottomDock.svelte`), with `/yamanaka` offering the preset-first studio deck (`product_shot`, `character`, `room`, `logo_3d`, `cinematic` from `GET /api/v1/yamanaka/presets`), while the subsystem remains experimental in `v2.2.*` (`tests/test_yamanaka_*.ts` and `tests/e2e/yamanaka_3d_studio.spec.ts` skip under `/^2\.2\./`). Out of scope for this manual; see [docs/architecture/SCOPE.md](architecture/SCOPE.md), [YAMANAKA-2D-WORKFLOW.md](YAMANAKA-2D-WORKFLOW.md), and [YAMANAKA-3D-WORKFLOW.md](YAMANAKA-3D-WORKFLOW.md).

### 7.2.1 Watching a build in a real browser

Headed QA runs in your own Chromium, so there is nothing to show inside `/activity`: the window is the browser you
already have. `qa_e2e_run({ headed: true })` starts it, `CI=1` keeps pipelines headless, and the Jonin preview opens
the page with your system browser rather than launching a second instance.
`docs/QA-AUTOMATION.md` covers execution, artifacts, and the headed flag; `docs/TROUBLESHOOTING.md` covers the
`qa_blocked` and no-window cases.

### 7.3 Authentication and the bootstrap gate

The login page is the only unauthenticated content. The session is a cookie plus a CSRF token, both with a 12-hour
lifetime. During bootstrap (before the password has ever been changed) the server accepts `konohagakure` and
blocks every route except login, logout and change-password (`src/web_server.ts:103`). The UI detects that state and
opens the password modal instead of the dashboard.

Practical sequence:

1. `konoha ui start`
2. open `http://127.0.0.1:1404/`
3. log in with `konohagakure`
4. change the password in the modal that appears
5. confirm `/settings` shows the new credential in effect

If the password is lost, reset it from the shell without touching the database:

```bash
konoha auth reset
```

### 7.4 Theme and preferences

The UI carries a theme state that persists across reloads and applies to every route, including the login page.
Preferences that matter operationally (the listening port and the password) are written server-side and therefore
visible to the CLI as well: `konoha config get ui_port` shows the same value `/settings` edits.

### 7.5 What the UI can do that the CLI cannot

Three things, and they are why the console exists:

- **See history.** `/activity` and `/savings` render `tool_calls` over time; the CLI only prints current totals.
- **Compare agents.** `/agents` puts skills, models and status side by side across all nine.
- **Read the corpus.** `/skills` and `/skill` show chunk counts and embedding coverage per skill, which is the
  fastest way to diagnose a search that returns nothing useful.

## 8. Telegram

The bot is how Konoha reports work while you are away from the desk, and (in two-way mode) how you send it work
from a phone.

### 8.1 Subcommands

```bash
konoha telegram status
konoha telegram config --token <BOT_TOKEN> --chat-id <CHAT_ID> --mode one_way
konoha telegram test
konoha telegram enable
konoha telegram disable
konoha telegram start-poller
konoha telegram stop-poller
```

`config` accepts short forms and two extra flags:

| Flag | Meaning |
|---|---|
| `--token`, `-t` | Bot API token from BotFather |
| `--chat-id`, `-c` | authorised recipient; only this chat is served |
| `--mode`, `-m` | `one_way` (alerts only) or `two_way` (alerts plus inbound prompting) |
| `--transport` | `polling` is the only accepted value today |
| `--enable` / `--disable` | set the enabled flag in the same call |

Running `disable` also halts the background poller. By contrast, `start-poller` and `stop-poller` toggle inbound message listening independently, letting you keep outbound task notifications active while inbound commands stay off.

### 8.2 What `status` tells you

```
Telegram Bot Integration Status
Enabled:       Yes [ACTIVE]
Mode:          One-Way (Alerts Only)
Transport:     polling
Bot Token:     1234567890...
Chat ID:       123456789
Poller:        Stopped
Last Notified: 2026-11-10T09:12:44.000Z
```

The token is truncated to the first ten characters on display. `Last Notified` is the fastest way to answer "did the
alerts ever work".

### 8.3 Storage and secrets

Settings live in the `telegram_config` table, one row (`id = 1`), not in environment variables and not in a
`.env` file. The bot token and the webhook secret are encrypted with the local vault before storage
(`src/telegram/config.ts:55-56`, `vault.encryptSecret`), protected by `~/.konoha/.vault_key` or `KONOHA_MASTER_KEY` paired with per-install `~/.konoha/.vault_salt` (see 15.4). Reading the database therefore does not reveal the token.

Guard the BotFather token like any production secret. Anyone who obtains it can impersonate your bot, so revoke leaked tokens in BotFather immediately and run `konoha telegram config --token <new>`.

### 8.4 One-way versus two-way

| | `one_way` | `two_way` |
|---|---|---|
| Outbound alerts on task events | yes | yes |
| Inbound prompts executed by an agent | no | yes |
| Poller required | no | yes |
| Attack surface | write-only notification channel | remote command channel |

Two-way mode turns your chat into a remote execution surface. The server enforces a single authorised `chat_id`, so
a stranger who finds the bot cannot prompt it, but the operational rule still applies: run two-way only while you
need it, and `konoha telegram stop-poller` when you are done. `konoha telegram disable` is the blunt version and
stops both directions.

### 8.5 Where the messages come from

Task state transitions drive every outbound alert. Whenever a plan finishes, a gate blocks for approval, or validation fails, the workflow runner emits an event that can feed both generic HTTP webhooks (5.1) and Telegram (`docs/TELEGRAM_INTEGRATION_GUIDE.md` covers `/remote` pairing).

## 9. Harnesses

Konoha does not replace your coding client; it registers itself as an MCP server inside each one and writes the
rules that keep the client honest. Eight clients are supported, plus the shared `~/.agents` corpus.

### 9.1 What gets written, per client

| Client | MCP registration | Rules file | Notes |
|---|---|---|---|
| Cursor | `~/.cursor/mcp.json` | `~/.cursor/rules/` | also `cli-config.json`, `hooks.json` |
| Claude Code | `~/.claude.json` (`mcpServers`) | `~/.claude/CLAUDE.md` | `settings.json` carries permission config |
| Codex | `~/.codex/config.toml` | `~/.codex/CODEX.md` and `AGENTS.md` | TOML, not JSON |
| OpenCode | `~/.config/opencode/opencode.json` | `~/.opencode/AGENTS.md` | `~/.config/opencode/plugins/konoha.ts` enforcement plugin; `~/.opencode/` also holds a mirror |
| Command Code | `~/.commandcode/mcp.json` | `~/.commandcode/AGENTS.md` | `settings.json` (`PreToolUse`, `PostToolUse`, `Stop`, `SessionStart`) |
| Antigravity | `~/.gemini/antigravity-ide/mcp_config.json` | `~/.gemini/GEMINI.md` | status reports `~/.gemini/config/mcp_config.json` |
| Pi | `~/.pi/agent/mcp.json` | `~/.pi/agent/AGENTS.md` | `extensions/konoha-blocker.ts` registers `/konoha`, `write`/`edit` guard, and `agent_before_settle` |
| OMP | `~/.omp/agent/mcp.json` | `~/.omp/agent/AGENTS.md` | `extensions/konoha-blocker.ts` (`session_stop` + `write`/`edit` guard) and contract in `AGENTS.md` |
| shared | None | `~/.agents/AGENTS.md` | `agents.yaml`, `rules/`, `skills/` |

Every client also receives `SOUL.md` (15.7 KB in a fresh install) and a `skills/` and `agents/` directory. That
duplication is deliberate: each client must work with no network and no cross-reads.

### 9.2 The shared corpus

The canonical agent corpus lives under `~/.agents/`. Inside that directory, `agents.yaml` (25.8 KB after init) declares the nine subagents, `skills/` stores the Markdown seeds, and `rules/` holds client fragments copied from package `src/templates` before SQLite indexing.

`~/.agents/.upgraded_v1.1.1` is a migration marker. Do not delete it; without it a later upgrade re-runs a migration
that is already applied.

### 9.3 Verification after init

`konoha status` is the primary check: it prints an environment table, then one row per client with the config path it
read and the command it found. A healthy install looks like this (paths abbreviated):

```
✔ Cursor IDE / CLI
   Config Path: ~/.cursor/mcp.json
   Status:      Healthy (Konoha MCP Registered)
   Command:     cmd: node /home/<you>/.konoha/dist/src/file_tools_launcher.js
```

The registered command is always `node <globalRoot>/dist/src/file_tools_launcher.js`. If a client shows `konoha` in its tool
list but no tools appear, the path in that file is wrong or the file does not exist; fix the path, restart the
client, and do not reinstall.

Secondary checks, in increasing cost:

```bash
konoha status        # ~1 s, config presence and agent table
konoha doctor        # ~120 s on a cold install; deep runtime checks
konoha test          # ~4 s; exercises the MCP tool surface itself
```

The Web UI `/clients` route shows the same registration data without running diagnostics.

### 9.4 Adding a client later

```bash
konoha init --client=codex
```

Selecting a single client updates only that target harness. Passing `--client=all` refreshes every detected harness, `CI=true` forces non-interactive execution without `--yes`, and every modified file is backed up under `~/.konoha/backups/configs/<client>/global/<timestamp>-<sha>-<file>.bak` (older `.back` siblings in `$HOME` come from earlier installers). Remove those older `.back` files once the updated configuration is verified.

### 9.5 Slash commands (`/konoha` and the agent shorthands)

Init also writes a `/konoha` prompt file into every client whose prompt directory it can confirm; a local template the client expands with your argument, not a server route:

| Client | Prompt file |
|---|---|
| Claude | `~/.claude/commands/konoha.md` |
| Cursor | `~/.cursor/commands/konoha.md` |
| OpenCode | `~/.config/opencode/command/konoha.md` |
| Command Code | `~/.commandcode/commands/konoha.md` |
| Codex and OMP | `~/.codex/prompts/konoha.md` (one file serves both) |

A client whose config root is absent is skipped and named in `konoha doctor` under *Slash Command Coverage*;
nothing is created for it. File-based command deployment reports Pi and Antigravity as unsupported because neither uses a Markdown prompt directory; Pi registers `/konoha` directly through its managed `extensions/konoha-blocker.ts` extension (`pi.registerCommand`), and Antigravity loads commands from installed plugins. A `konoha.md` you wrote yourself is never
overwritten; the deployer leaves it alone and says so. Ownership is the `generated_by: konoha` line in the file's
frontmatter, not the body text, so editing the body does not turn your own copy into a user-owned file, and quoting
the template in a file of your own does not make it Konoha's.

`--client=<name>` narrows command deployment across those user directories. Pi and Antigravity have no prompt directory Konoha can write to, so selecting only one of them installs no command and says why.

### 9.6 Global-only configuration policy

Konoha configures every coding harness strictly under your home directory and passes per-harness `aislop` configuration (`config.yml` and `.aislopignore`) from there via environment variables rather than writing `.aislop/`, `.cursor/`, `.opencode/`, or instruction files into target repositories.

### 9.7 The MCP servers

`konoha status` reports two registrations per client:`konoha` and `aislop`. Claude's `~/.claude.json`
carries both, and Antigravity receives 61 canonical tool schemas under `~/.gemini/antigravity-cli/mcp/konoha/`.
They play different roles:

| Server | Role |
|---|---|
| `konoha` | agents, skills, task dirs, file tools, documents, diagrams |
| `aislop` | lint and AI-slop scoring, called by the review gate |

If a client shows fewer than expected, the missing entry failed its own binary check during install; `konoha status`
names the server it could not reach. Restart the client before concluding anything; several clients cache their tool
list for the lifetime of the process.

## 10. Architecture

### 10.1 Two trees, one binary name

The repository you clone is a strict TypeScript pnpm monorepo (`packages/{contracts,primitives,kernel,domain,adapters,motion,skills}` and `apps/{cli,mcp-server,web}`:`282` `.ts` files in `packages/` and `73` `.ts` + `138` `.svelte` files in `apps/`, alongside `src/` and `bin/` compatibility shims). `konoha` runs the deployed tree under `~/.konoha`, which is a copy plus
generated state:

```
~/.konoha/
├── dist/
│   ├── bin/        compiled CLI entry (cli.js) and command modules
│   └── src/        compiled runtime entrypoints (`file_tools_launcher.js`, `file_tools_mcp.js`, `server.js`, `migrate.js`, `mcp_tool_manifest.json`)
├── packages/       compiled workspace runtime packages (`contracts`, `primitives`, `kernel`, `domain`, `adapters`)
├── apps/           compiled CLI (`apps/cli`), MCP server (`apps/mcp-server`), and built UI (`apps/web`)
├── migrations/     SQL migrations
├── assets/ patches/ runtime assets, Tree-sitter grammars, and dependency patches
├── backups/        config backups, SQLite snapshots (+ `.vault_salt`/`.vault_key` sidecars), and quarantined `legacy-runtime-<timestamp>/` dirs
├── tmp/            scratch space
├── .vault_key      vault encryption key (mode `0600`)
├── .vault_salt     per-install scrypt KDF salt for `KONOHA_MASTER_KEY` (mode `0600`)
└── konoha.db       SQLite database, plus -wal and -shm
```

`konoha reinstall` refreshes the code in this tree; your database and `~/.agents` survive it. See 12 for the
uninstall asymmetry.

### 10.2 Transport and protocol

Konoha ships without an external MCP SDK. Instead, `src/mcp/protocol.ts` speaks newline-delimited JSON-RPC 2.0 directly over standard input and output through Node's built-in `readline` module, handling four core methods:

| Method | Behaviour |
|---|---|
| `initialize` | negotiates a protocol version from the manifest list |
| `notifications/initialized` | flips the server into the usable state |
| `tools/list` | returns all canonical tools declared in the manifest |
| `tools/call` | dispatches by name through `tool_dispatch.ts` (`src/mcp/tool_dispatch.ts`) |

Calls before `initialize` are rejected with JSON-RPC error `-32002`. Supported protocol versions come from
`src/mcp_tool_manifest.json`: `2024-11-05`, `2024-10-07`, `2025-03-26`, `2025-11-25`, `2025-06-18`, plus `0.1.0` and
`1.0.0`.

The manifest declares **60** canonical tools, and `tools/list` serves all **60**.

### 10.3 Dispatch

`executeTool` in `src/mcp/tool_dispatch.ts` is the single choke point. Three things happen before a tool body runs:

1. argument validation against the manifest schema (`validateManifestArguments`);
2. classification: bounded file tools and skill-read tools are marked so the workflow layer can require retrieval
   before reading;
3. gate check: workflow tools consult the task ledger and refuse out-of-order calls.

That is why a tool can exist, appear in `tools/list`, and still fail with a message about a gate.

### 10.4 Subsystem map

| Directory | Files | Size | Responsibility |
|---|---|---|---|
| `src/mcp/` | 88 | 936 KB | protocol, dispatch, agents, skills, memory, gates, documents |
| `src/workflow/` | 52 | 491 KB | SDLC runner, gate ledger, remediation contracts |
| `src/bridge/` | 29 | 228 KB | relay to LLM endpoints and external agents |
| `src/web/` | 12 | 172 KB | HTTP API controllers, auth, SSE |
| `src/telegram/` | 5 | 74 KB | bot config, poller, message formatting |
| `src/mcp_clients/` | 4 | 71 KB | per-client adapters written by init |
| `src/file_tools/` | 7 | 36 KB | bounded read/grep/info |
| `src/queue/` | 2 | 23 KB | ingest queue for client tasks |

Sizes are from a 2.2.22 checkout and are here to set expectations, not as a contract.

```mermaid
---
title: Konoha Runtime Process & MCP Dispatch Topology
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
flowchart LR
  C["8 clients<br/>stdio JSON-RPC"] --> P["protocol.ts<br/>initialize · tools/list · tools/call"]
  P --> D["tool_dispatch.ts<br/>validate · classify · gate"]
  D --> M["mcp/<br/>agents · skills · memory · docs"]
  D --> W["workflow/<br/>SDLC + gate ledger"]
  D --> F["file_tools/<br/>bounded reads"]
  M --> DB[("konoha.db<br/>SQLite WAL + FTS5 + 384-dim vectors")]
  W --> DB
  U["Web UI :1404"] --> A["web/<br/>HTTP + SSE"]
  A --> DB
  T["Telegram poller"] --> A
  B["bridge/"] --> L["LLM endpoints"]
  B --> DB

  linkStyle default stroke:#334155,stroke-width:2px;

  classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
  classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
  classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
  classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

  class C,U,T,L blueShape;
  class P,M,F,A,B orangeShape;
  class DB greenShape;
  class D,W redShape;
```

### 10.5 Data layer

`node:sqlite` from Node 24, no native module to compile. WAL mode, 71 base tables (50 declared + 21 FTS5 shadow tables, excluding extension-owned `_sqliteai_vector` when loaded) in a fresh v13 install, and three storage
patterns you will meet:

- **Relational tables**: persistent state (`skills`, `skill_chunks`, `agents`, `soul_archetypes`, `projects`, `persona_memories`, `sdlc_tasks`, `sdlc_contracts`, `tool_calls`, `telegram_config`)
- **FTS5 (`skills_fts`)**: lexical index over all 3,421 seeded skill chunks
- **Vector index**: 384-dimensional IBM Granite 97M multilingual ONNX embeddings with MiniLM cross-encoder reranking (`KONOHA_SEMANTIC_SEARCH=1` by default, or `0` for FTS5-only mode)

Run `konoha embed` (an alias for `konoha migrate --rebuild-embeddings`) to regenerate vectors from scratch, or pass `--skip-embeddings` during migration when installing over a metered connection.

### 10.6 Process model

Every client spawns its own `node file_tools_launcher.js`. Nothing coordinates them, so the database must tolerate
concurrent writers; WAL does, and short transactions keep contention invisible in practice. Two consequences worth
knowing:

- long `konoha test` runs and the MCP servers touch the same tables; avoid mutating commands during a run;
- `~/.konoha/tmp/` is shared scratch. A crashed run can leave files there; they are safe to clear between runs.

Nothing else reaps these processes, so each server exits on its own terms (`packages/kernel/src/mcp_orphan_guard.ts`):

| Entry point | Exit trigger | Knob |
|---|---|---|
| stdio server | spawning client died (`ppid` became 1) | `mcp_orphan_parent_poll_ms`, 30 s |
| stdio server | no `readline` line for the idle budget | `mcp_stdio_idle_timeout_ms`, 4 h |
| bridge daemon | a newer live daemon claimed `bridge.pid` | `mcp_daemon_superseded_poll_ms`, 30 s |

Standard input is not a sufficient signal. The server's original exit is the readline `close` event, which needs the
client's stdin to close; a client that dies while inherited stdio or another holder keeps the pipe open leaves the
server running with no client behind it. The parent poll covers that on Linux and macOS, where a dead parent reparents
the child to init. Windows does not reparent, so the idle budget is the safety net there. Daemon mode has no stdin at
all (it is spawned detached and its spawner exits by design) so supersession of `bridge.pid` is its only exit.

## 11. Agents and model routing

### 11.1 An agent is a row, not a process

Each of the nine agents is one record in `~/.agents/agents.yaml`, copied into the `agents` table at init. No agent is
running code; they are prompts plus metadata, loaded on demand.

| Field | Meaning |
|---|---|
| `name`, `icon`, `title` | identity; the icon is what the TUI renders |
| `purpose` | one-line job description used in the roster |
| `skills` | skill names loaded when the agent activates |
| `delegateWhen` | the sentence the router matches against a task |
| `delegationKeywords` | longer match list, also what `konoha status` prints |
| `constraints`, `workflow`, `instructions` | the prompt body |
| `model` | `null` means inherit the client's model |
| `enable_mcp_tools` | whether the agent may call the MCP surface |

Cards for the nine are spread across 4.2 and the live TUI dump; this chapter covers the mechanics.

### 11.2 Model resolution

In a fresh install every agent shows `inherit`, verified live:

```
konoha agent models
```

prints nine rows, all `inherit`, and the tip that interactive configuration requires a TTY. The resolution order
inside the runner is:

1. `agents.model_tier` for `sannin`, if set;
2. `agents.model_tier` for `kage`, if `sannin` is empty;
3. the literal fallback `Gemini 3.1 Pro (High)`.

`model_tier` is a separate column from `model`, and it is the one the subagent runner reads when composing a spawn
directive. Cursor has its own `cursor_fallback_model`, defaulting to `inherit` when absent.

### 11.3 Setting a model

```bash
konoha agent models config kage --model <model-id>
```

Without a TTY this is the only form that works; in a TTY `konoha agent models` opens a picker. Two rough edges exist in
2.2.22 and are recorded rather than worked around:

- `konoha agent models --help` tries to resolve `--help` as an agent name and prints `✗ Subagent "@--help" not found.`
- model changes apply to the database record; a client already running with a fixed model is not retargeted mid-session.

### 11.4 Routing

Task routing starts with the `sannin` orchestrator. Given a prompt, `sannin` matches `delegateWhen` and `delegationKeywords` to select the target specialist, and `src/mcp/lazy_subagent.ts` returns a harness-native subagent spawn directive (task, context, constraints, worktree isolation, and attached skills) rather than relying on retired `prompt.md` / `result.md` files. When native spawning is unavailable in a harness (for instance Pi without `pi-subagents`), it fails closed with an explicit `UNSUPPORTED_NATIVE_SPAWN` error instead of silently emulating it.

Nine agent tools appear in the MCP manifest (`sannin` router + eight spawnable specialists: `kage`, `jonin`, `anbu`, `akatsuki`, `yamanaka`, `chunin`, `tokubetsu_jonin`, `genin`) alongside `report_from_agent` for recording task outcomes in the ledger. Outside MCP, `konoha run-agent --agent <agent>` (or `--parallel --agents <list>`) spawns real child processes directly (`src/mcp/subagent_spawner.ts`) with workspace `cwd`, permission guards (`KONOHA_READONLY=1`), timeout termination (`SIGTERM`/`SIGKILL`), cancellation cleanup, and concurrent fan-out.

Version `2.2.28` adds three internal subsystem enhancements alongside the CLI skill importer:

- **Opt-in Runtime Generative UI (`src/mcp/generative_ui/`, `docs/architecture/GENERATIVE-UI-DSL.md`)**: validates streamed `kui-1` NDJSON frames through Zod with XSS and URL allowlists, routes inference only through Konoha's model router via progressive `onProgress.contentDelta` streaming, renders `nextjs`, `sveltekit`, `nuxt`, and `angular` targets (`GENERATIVE_UI_TARGETS`) with per-framework Phosphor icon packages, glassmorphic tokens, root/child `list`, `table`, and `button` `action` parity, and falls back to `KonohaGenerativeView` when `componentName` is a reserved word or invalid identifier (`build_from_text` and `build_from_source` remain untouched).
- **Chunin Gap-Driven Deep Research (`src/mcp/chunin_research_loop.ts`, `chunin_research_gaps.ts`, `chunin_research_report.ts`)**: clamps `breadth` (1..5) and `depth` (1..3) with `nextBreadth = ceil(breadth / 2)`, filters gaps with `< 60%` content-word coverage, records search errors instead of swallowing them, and formats citation-backed Markdown reports (`includeReport`). Honest gap: `src/mcp/chunin_knowledge.ts` only re-exports `runDeepResearchLoop`, while the live MCP `chunin` tool still routes via `runNodeSkillTool` in `src/file_tools_router.ts`, so `includeReport` has no MCP caller yet.
- **Yamanaka Asset Handoff (`src/mcp/three_asset/asset_handoff.ts`)**: writes `manifest.json` (`1.0.0`) with GLB geometry, scale, and PBR material specs alongside promoted 3D assets (`studio3d/ThreeViewportScene.svelte` and headless Forma 3D pipeline). Yamanaka unit suites (`tests/test_yamanaka_*.ts`, including `tests/test_yamanaka_asset_handoff.ts` and `tests/test_yamanaka_forma_pipeline.ts`) stay withheld from `tests/run_all.ts` by `UNRELEASED_PREFIXES`.

### 11.5 Editing an agent

```bash
konoha agent list                 # table, no TUI
konoha agent status               # which agents exist and their skill counts
konoha agent skill kage           # menu-driven skill attachment
```

`konoha agent skill <agent>` opens a numbered list of the seeded skills and toggles attachment. The write goes to
`~/.agents/agents.yaml` first (a backup of the previous file is taken) and is then mirrored into the `agents` table
best-effort. Editing the YAML by hand is equally valid; the CLI reloads on mtime change. When the two disagree, the
YAML is what the next command reads, and the database catches up on the next save.

### 11.6 What a delegation looks like on the wire

`buildSpawnDirective` pairs the active harness's native subagent invocation with the CLI process fallback, failing closed with `UNSUPPORTED_NATIVE_SPAWN` if the harness lacks native subagent support:

| Client | Tool call it emits |
|---|---|
| OMP | `task(context="…", tasks=[{name:"<agent>", task:"…", agent:"<agent>"}])` |
| Cursor | `Task(subagent_type="<agent>", description="…", prompt="…")` |
| Claude Code | `Agent(subagent_type="<agent>", description="…", prompt="…")` |
| Command Code | `Task(subagent_type="<agent>", description="…", prompt="…")` |
| OpenCode | `task(subagent_type="<agent>", description="…", prompt="…")` |
| Codex | `spawn_agent(agent_type="<agent>", message="…")` |
| Pi | `subagent(agent="<agent>", task="…")` *(only when `pi-subagents` is installed; otherwise `UNSUPPORTED_NATIVE_SPAWN`)* |
| Antigravity | `invoke_subagent({ TypeName: "<agent>", Role: "<agent> specialist", Prompt: "…", Workspace: "share"\|"inherit" })` *(`inherit` for read-only `@genin`/`@chunin`/`@advisor`/`@kage` or pre-isolated `worktree_path`)* |

Every form is followed by the same sentence: report structured outcomes via `konoha.report_from_agent`. The
CLI fallback is
`rtk node ~/.konoha/bin/cli.ts run-agent --agent <agent> --task "<task>" --execute` (plus `--cwd <worktree>` when a worktree path exists). `--execute` is what makes it a real child process: it resolves the installed harness binary (`omp`, `claude`, `codex`, `cursor-agent`, `opencode`, `command-code`, `agy`, `pi`), runs it headlessly with timeout and abort cleanup, and returns the child's `child_pid`. Without `--execute` the same command only prints another spawn directive, which is useful for inspection and useless as a fallback.

Client identity is inferred, so `--client` is only needed to override it. OMP exports PI's variable names verbatim (`PI_SESSION_FILE`, `PI_CODING_AGENT_DIR`) and no `OMP_*` marker of its own, so detection reads the state directory those variables point at: a path under `~/.omp/` is OMP, a path under `~/.pi/` is Pi. A session that resolves to `pi` without the `pi-subagents` extension still fails closed with `UNSUPPORTED_NATIVE_SPAWN`; passing `--client cli --execute` selects the installed harness instead.

The harness binary is resolved to its absolute path on `PATH` (`PATHEXT`-aware on Windows) before spawning. On Windows the npm/pnpm-installed CLIs are `.cmd` shims, and Node refuses to spawn those without a shell, so `--execute` routes them through `ComSpec /d /s /c` with an unquoted command line. When a Windows `.cmd`/`.bat` prompt contains `\r`/`\n` or exceeds `2000` bytes, `buildHarnessCommand` sets `useStdinPrompt: true` so the child reads it from `stdin` instead of letting `cmd.exe` flatten lines; short single-line prompts pass as arguments.

Three rules constrain what can be delegated:

- `sannin` is not spawnable; a request for it is rewritten to `kage`.
- The spawnable set is `genin`, `kage`, `chunin`, `jonin`, `anbu`, `tokubetsu-jonin`, `akatsuki`, `yamanaka`.
- Red skills are `@akatsuki`-only. A spawn that requests one for any other agent returns an authorization-denied result
  instead of a directive, naming the offending skill.

`buildParallelSpawnDirective` applies the same checks to a batch and drops empty or `sannin` entries rather than
failing the batch.

What this means operationally: if a delegation appears to do nothing, the MCP call succeeded and the client ignored the
instruction. Check `tool_calls` for the router entry, then check the client's own subagent mechanism.

## 12. Token economy and what the numbers mean

The banner claims 60 to 90% reduction. This chapter is the accounting behind it, so you can tell a real saving from a
pretty bar.

### 12.1 The measurement

Every MCP tool call writes a row to `tool_calls` with `returned_bytes` and `bytes_saved`. The saving is not measured
against a live context; it is measured against the size of what a *full* library read would have cost:

```
baseline bytes = SUM(skills.byte_size)      # 2,172 KB in a fresh install
saving         = baseline_bytes - returned_bytes
percent        = saving / (saving + returned)
```

`konoha savings` prints that per period and per call type. Live output on a 12-call install:

```
Today  12 calls  292.8 KB  [████████░░] 79% ~75.0k tokens (thought: 0)
Tiktoken Accuracy (cl100k_base): 4.078 bytes/token (±1.91% vs /4 heuristic, healthy)
```

Two consequences follow directly:

- **The percentage depends on how big your skill library is.** A 2.1 MB library makes a 400-byte answer look like a
  99% saving. The same answer against a 200 KB library looks like 50%.
- **The baseline is hypothetical.** It is what the alternative would have cost, not context you had loaded. Read the
  figure as "retrieval avoided reading the library", never as "your bill dropped 79%".

### 12.2 Deliberate conservatism

The report is optionally pessimistic, which is the right direction for a metric you cannot audit:

| Hygiene rule | Effect |
|---|---|
| `list_skills` and `optimize_report` rows with a library baseline above 400 KB are zeroed | a listing call is not a retrieval saving |
| legacy `get_skill` rows are sanitised on read | pre-fix rows recorded inflated baselines |
| missing skills table | baseline 0, all percentages 0; unknown, never fabricated |

That is why a fresh database can show 0% rather than a flattering number.

### 12.3 Reading the report

```
konoha savings
```

| Section | What it answers |
|---|---|
| Konoha MCP Savings | calls, bytes, percent, tokens per period |
| By Call Type | which tools carried the saving (top 10) |
| Tiktoken Accuracy | bytes-per-token health check for the estimator |

Every ratio comes from `tool_calls`, so the numbers are measured rather than estimated. Code search savings are part of
the `code_search` / `code_symbol` / `code_context` rows; there is no second, unverified source to reconcile.

### 12.4 The numbers worth quoting

From `docs/architecture/TOKEN-BASELINE.md`, measured against the same corpus:

| Path | Before | After | Change |
|---|---|---|---|
| Cold start context | 11,250 tokens | ~288 | −97.4% |
| Skill retrieval per task | 1,719 tokens | 222 | −87.1% |
| Retrieval cost | 700.2 | 474.2 | −32.3% |
| Telemetry overhead | 4,850 | 1,420 | −70.7% |

These are the defensible figures: they compare two measured runs, not a hypothetical baseline. The 60 to 90% banner is the
range across those paths.

### 12.5 Where the saving actually comes from

Three mechanisms, in order of contribution:

1. **On-demand skill retrieval**: the harness queries SQLite for matching chunks by intent instead of loading the entire skill library into the system prompt.
2. **Bounded file tools**: `read_file_head`, `read_file_range`, `get_file_structure`, and `token_efficient_grep` enforce line and match caps by contract.
3. **Structured delegation**: subagent directives pass a scoped task and skill list rather than replaying the full conversation transcript.

Nothing in that list depends on the model or the client. What changes per client is only whether the client honours the
instruction (11.6).

### 12.6 Auditing the ledger yourself

```sql
SELECT tool, COUNT(*), SUM(returned_bytes), SUM(bytes_saved)
FROM tool_calls GROUP BY tool ORDER BY 3 DESC;
```

`tool_calls` is a real table with real per-call rows, so this is the check available when a report looks too good. If
`SUM(bytes_saved)` is dominated by one tool type, or by rows where `returned_bytes` was tiny against a large baseline,
you are looking at the sizing effect described in 12.1 rather than a retrieval strategy that worked.

### 12.7 The constant tax, measured

Alongside savings, Konoha adds a fixed context budget to every request regardless of tool usage, which
`node scripts/measure_context_budget.ts` prints and `--check` enforces against regressions:

| Term | Size | When it is paid |
|---|---|---|
| MCP tool manifest (60 tools) | 32,720 B / ~7,220 tok | once per session, in the client's tool list |
| Client contract head | 1,014 B / ~267 tok | every turn (worst of eight clients) |
| Subagent contract | 2,242 B / ~590 tok | once per delegated child |
| `konoha` skill entry | 7,329 B / ~1,929 tok | only when loaded |

Those token columns are **estimates** at 3.8 bytes/token; the script labels every derived number `(est)` and prints
the method in its header, so a byte count is never mistaken for a provider reading. When the database holds a
provider-reported usage row it is printed separately under `MEASURED — provider-reported usage`; when it does not,
the script says so instead of promoting an estimate.

The main-agent floor is ~7,831 tokens before any conversation, or ~9,760 with the skill loaded; each delegated child
adds its own ~590. Everything else is on demand: the twelve `konoha/*` references, the skill library, and file reads.

Two properties matter more than the numbers:

- **The head is byte-stable.** `tests/test_prefix_determinism.ts` hashes each client contract twice and rejects
  dates, clock times, uuids, pids and request ids. A volatile byte in the prefix defeats provider prompt caching for
  the whole conversation, which costs far more than the prefix itself.
- **The entry fits its own digest.** Skills are served through an 8,000-byte cap. A 40 KB `SKILL.md` was silently cut
  to 8 KB, so a load returned a fifth of the rules with no indication that anything was missing. The entry is now
  7,329 B and names its references, so one load is complete.

Run it before and after any change to prompts, contracts, or the manifest. Growth that cannot be justified against a
measured saving is the regression this chapter exists to catch.

## 13. Diagnostics and health

Run `konoha status`, `konoha test`, and `konoha doctor` in order to answer these three diagnostic questions:

| Command | Question | Cost |
|---|---|---|
| `konoha status` | what is installed and registered | fast, read-only |
| `konoha test` | does the MCP surface answer | ~4 s, spawns the server |
| `konoha doctor` | is anything missing or misconfigured, and can it be repaired | slow (2 minutes on a cold install) |

### 13.1 `konoha test`

`konoha test` runs a 15-check protocol smoke matrix against the live MCP server rather than unit tests (measured at 3.60 s, all `OK`):

```
⚡ Initialize: OK            ⚡ Read File Head: OK
⚡ List Tools: OK            ⚡ Read File Range: OK
⚡ Find Skill (genin-skill): OK     ⚡ Token Efficient Grep: OK
⚡ Find Skill (security): OK        ⚡ Get File Structure: OK
⚡ List Skills: OK           ⚡ Find Files Clean: OK
⚡ Get Skill (jonin-skill): OK
⚡ Get Skill (konoha): OK
⚡ Build from Source: OK
⚡ Build from Text: OK
⚡ File Tools List: OK
```

It then runs the repository's own JavaScript suites and prints `All tests passed`. Two things to read carefully:

- `Total indexed: undefined entries` is a known display bug in the `list_skills` summary line (defect D2); ignore it, because the underlying RPC call succeeded.
- Running `konoha test` outside a git checkout skips the JavaScript test files while still executing all 15 MCP protocol checks.

`konoha test` is the command to run after any upgrade, and the one to paste into a bug report.

### 13.2 `konoha doctor`

Doctor checks, in order:

| Group | What it verifies | Repair |
|---|---|---|
| Runtime files | compiled modules under `~/.konoha/dist/src/` (`file_tools_mcp.js`, `file_tools_router.js`, `file_tools_launcher.js`, `tools_savings_logger.js`, `mcp_tool_manifest.json`, `file_tools_launcher.sh`, `server.js`, `migrate.js`), workspace `packages/`/`apps/`, plus `konoha.db` | restores from package templates and compiled artifacts |
| MCP config | `mcp_config.json` parses and registers `konoha`, `aislop` | re-registers via the Antigravity manager |
| Client integrations | `GEMINI.md`, `agents.yaml`, Cursor, Claude Code, Command Code, OpenCode, Codex, OMP, Antigravity, Pi | reports only |
| 3D toolchain | the Yamanaka headless Forma 3D engine: `forma-3d` / `forma-mcp`, Three.js, Manifold-3D | reports only; install or refresh from `/3d/setup` or `konoha init` |
| RTK | `rtk` binary on `PATH` | reports only |
| SDLC governance | enabled bridges for cross-provider review; `antislop` attached to `kage` | restores the skill |

Verdicts are `HEALTHY`, `REPAIRED`, `WARNING`, `FAILED`, `NOT INSTALLED`, `INFO`, `ACTIVE`. One `FAILED` sets exit code 1;
`NOT INSTALLED` for a client you do not use is normal and does not. When runtime repairs happen, doctor verifies the MCP startup smoke test inline (setting exit code 1 if it fails); run `konoha test` afterwards for full suite verification, so `konoha doctor && echo ok` stays fast and reliable as a health gate.

Two behaviours to know before relying on it:

- `konoha doctor --help` executes doctor instead of printing help (D5). Expect a full run.
- Doctor reads the Antigravity config from `~/.gemini/config/mcp_config.json` while init writes
  `~/.gemini/antigravity-ide/mcp_config.json` (D11). If doctor disagrees with `status` about Antigravity, this is why.

### 13.3 Web health endpoint

`GET /api/v1/health` is public; the only data surface reachable before login. Sample response recorded at `v2.2.40`:

```
{"status":"healthy","version":"2.2.40","uptime":7703,"node":"v24.22.2","platform":"linux"}
```

Authenticated callers get the same object plus skill and agent counts. Content served while the UI is still at the
password gate therefore tells you the version and nothing else.

One observation, not a defect you can trigger normally: the handler resolves the packaged version (`getCliVersion()`) from `package.json` (`2.2.45`) when
the server version is unset. A correctly deployed 2.2.45 server reports `2.2.45`.

### 13.4 A diagnostic sequence that answers most questions

```bash
konoha version              # 2.2.45: trusts the local tree, not the registry
konoha status               # per-client registration and skill counts
konoha test                 # protocol + file tools + suites
konoha doctor               # config and file repairs
```

If `version` disagrees with `package.json`, the path you are running is not the install you think. If `status` shows a
client as `NOT INSTALLED` but the client is running, the detection path is wrong for that client; compare the path it
prints with the path the client actually reads. If `status` is healthy and the client still sees no tools, restart the
client: 9.6.

### 13.5 Running the repository suite

While `konoha test` exercises the installed runtime, the repository's own test suites run inside a container so they never touch your host:

```bash
pnpm test:sandbox             # install + lint + full suite + fresh-install smoke
pnpm test:sandbox -- --lint   # fast path: install + lint only
pnpm test                     # refuses on a workstation; the guard is the sandbox
pnpm ci:act                   # replay the CI checks job locally (lint + smoke)
```

The sandbox engine is Docker. On an Apple-silicon Mac running macOS 26 you can point the same image at [Apple's `container`](https://github.com/apple/container) instead of Docker Desktop:

```bash
container system start                                  # once per boot
KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox
```

That still runs a **Linux** guest, so it reproduces the clean room (including `--shard=I/N` slices) but not macOS host behaviour; the `/var` → `/private/var` symlink and case-insensitive APFS. Native macOS host semantics require either a real Mac running `CI=true pnpm test` or the `macos-latest` CI leg (`docs/CI.md`).

The runner discovers every `tests/test_*.ts` (plus `*.test.ts` and `verify_*.ts`), builds one golden seed, and copies it per suite with `HOME`, `USERPROFILE`, and `KONOHA_DB_PATH` redirected at the copy:`USERPROFILE` matters because `os.homedir()` ignores `HOME` on Windows. A suite that needs your real `~/.konoha` is a defect in the suite. Details and the isolation contract are in `docs/QA-AUTOMATION.md` and `docs/CI.md`.

## 14. Troubleshooting

Symptom first. Every entry names the observed message, the cause, and the recovery.

| Symptom | Cause | Fix |
|---|---|---|
| `You are already running the latest version` on a newer checkout | the check compares against the npm registry, and your build is ahead of it | nothing to fix; compare `package.json` to the registry instead |
| `Couldn't find any versions for "konoha-mcp" that matches "2.2.22"` | upgrade targets an unpublished version and fails closed | `npm install -g konoha-mcp@2.2.22` still works from a local tarball |
| `konoha` not on `PATH` after global install | prefix directory not exported | add the prefix's `bin` to `PATH`; verify with `command -v konoha` |
| `~/.konoha/bin/konoha` is a dangling symlink | older installer left the link after the target moved | remove the link, run `konoha reinstall` |
| `Total indexed: undefined entries` | 2.2.22 formatting defect in the `list_skills` summary | ignore; the call succeeded |
| `konoha doctor --help` starts a full run | argument parsing treats `--help` as no-op (D5) | expect a run; use 13.2 to interpret output |
| Antigravity shows `NOT INSTALLED` in doctor but works | doctor reads `~/.gemini/config/mcp_config.json`, init writes `~/.gemini/antigravity-ide/mcp_config.json` | check the file init actually wrote (D11) |
| Client shows no tools, `status` healthy | client caches the tool list per process | restart the client |
| `Server is not initialized` (`-32002`) | a call arrived before `initialize` | restart the client; a raw JSON-RPC probe must send `initialize` first |
| `code_search` returns `degraded: true` | FTS5 is unavailable/missing, or semantic search is enabled (`KONOHA_SEMANTIC_SEARCH != 0`) and offline/uncached (`semantic_status: 'degraded'`) | inspect `reason`, `semantic_status`, and `semantic_applied` in the response: upgrade Node to >= 24 (or run `setupSchema` to repair `code_chunks_fts`), pre-populate `HF_HOME` cache if offline, or set `KONOHA_SEMANTIC_SEARCH=0` for intentional lexical mode (`semantic_status: 'disabled'`, `degraded: false`) |
| `code_symbol` returns `ambiguous: true` across repos | multiple indexed repositories define the same symbol name, even at identical relative paths | inspect `root` and `root_hash` on each entry in `symbols`, then re-run `code_symbol` / `code_search` / `code_impact` with an explicit `root` path to scope to one repository |
| Embedding generation stalls or burns bandwidth | first run downloads ONNX models | `konoha migrate --skip-embeddings`, or `KONOHA_SEMANTIC_SEARCH=0` |
| `EACCES` on global install | installing into a root-owned prefix | use a user-owned prefix, never `sudo` |
| Web UI unreachable | different port configured or process died | read `ui_port` from `~/.konoha/config.json`; `curl 127.0.0.1:<port>/api/v1/health` |
| Web UI serves an old build after `konoha ui build` | the server cached the previous handler at startup | Ctrl+C the terminal, then `konoha ui start` again |
| 3D toolchain reports `forma-3d` offline or degraded | `forma-3d` binary not yet installed in `~/.konoha/tools/forma` or disabled via `KONOHA_FORMA_DISABLE=1` | Click Install/Verify on `/3d/setup` or re-run `konoha init`; the headless Three.js + Manifold-3D watertight fallback remains active automatically |
| Web UI redirects `307` to the gate | unauthenticated request, by design | log in; first run uses the bootstrap password |

### 14.1 Upgrade that refuses to run

Observed on 2.2.22, upgrade aborts before touching anything and prints:

```
Couldn't find any versions for "konoha-mcp" that matches "2.2.22"
```

Cause: the version you are running is not published, so the registry lookup resolves nothing. The command is fail-closed:
configs were already backed up, nothing was modified, which is why the recovery is simply to install the exact version:

```bash
npm install -g konoha-mcp@2.2.22
konoha version
```

Backups live at `~/.konoha/backups/configs/<client>/global/<timestamp>-<sha>-<file>.bak`, each verified by SHA-256 before
the rewrite. If a later upgrade half-applies, that directory is the restore source. `konoha upgrade --force` adds
`--force --prefer-online --no-cache` to the package-manager install; it bypasses a cached tarball but does not invent an
unpublished version.

### 14.2 First-run login problems

The bootstrap password is `konohagakure`, and it is only valid until you change it.

| Observation | Meaning |
|---|---|
| `POST /api/v1/auth/login {"password":"konohagakure"}` → `200` with `is_bootstrap: true` | first-run path, password change required |
| `/api/v1/auth/status` before login → `needs_initial_setup: true` | no session yet, server healthy |
| `307` on `GET /` | gate redirect, expected |
| login returns `401` after you set a password | bootstrap password retired; use the one you set |

The password change is enforced by the UI at `PasswordChangeModal`, not by rejecting the session, so a bootstrap session
that never opens the UI stays usable. Set the password.

### 14.3 Reinstall residue

`konoha reinstall` refreshes `~/.konoha` and the installed package. Two artifacts are expected and not errors:

- a `konoha-mcp/` directory left beside the installed package in the global prefix on some prefixes;
- `.bak` and `.back` siblings next to each rewritten client config.

Deleting `konoha-mcp/` is safe; deleting the config backups removes your restore path.

### 14.4 When semantic search is disabled or offline

Semantic embeddings (`onnx-community/granite-embedding-97m-multilingual-r2-ONNX`) and cross-encoder reranking (`Xenova/ms-marco-MiniLM-L-6-v2`) run through `@huggingface/transformers` and use its native Hugging Face `FileCache` rather than a Konoha-managed model directory.

If `KONOHA_SEMANTIC_SEARCH` is enabled (the default) and the ONNX runtime or model weights cannot load, low-level embedding helpers raise `EmbeddingRuntimeUnavailableError` instead of fabricating hash vectors. `packages/kernel/src/vector_pipeline.ts#getRuntimeStatus()` exposes runtime readiness so code-intelligence queries (`code_search`, `code_related`, and `/api/v1/code/{search,related}`) degrade cleanly to FTS5/lexical and structural graph results (`degraded: true`, `semantic_applied: false`, and `reason`), while `code_index` marks `semantic_skipped: true` and keeps the indexed root `fresh`. To opt out explicitly and run pure FTS5 / lexical retrieval with zero model downloads:

```bash
export KONOHA_SEMANTIC_SEARCH=0
```

In air-gapped or metered environments where pre-populated Hugging Face cache weights exist, point standard Hugging Face environment variables at that cache (`HF_HOME` or `HF_HUB_CACHE` / `HUGGINGFACE_HUB_CACHE`) and enable offline loading (`HF_HUB_OFFLINE=1` or `TRANSFORMERS_OFFLINE=1`).

### 14.5 Windows

Installation is verified in the dockur/QEMU Windows VM and by the `windows-latest` CI leg, not on physical Windows
hardware or on Docker Desktop for Windows, and path handling differs from POSIX (`src/deploy_utils.ts:48`). A failure
outside those two environments is a plausible new find rather than a surprise; report it with the output of
`konoha doctor`.

### 14.6 Reporting a defect

Attach three outputs to any bug report. Specifically, include the verbatim output of `konoha version`, `konoha test`, and the failing command so maintainers can separate MCP protocol failures from harness-side configuration issues.

## 15. Security model

Konoha executes with your local user account privileges, and its security model reflects that boundary directly, including where isolation does not exist.

### 15.1 Trust boundary

| Surface | Reachability | Boundary |
|---|---|---|
| MCP server | stdio only, spawned per client | no listening socket |
| Web UI | `127.0.0.1:1404` by default | loopback; `HOST` env overrides |
| Telegram | outbound to the Bot API | token-gated, encrypted at rest |
| Client configs | files under `$HOME` | file permissions |

The MCP server never opens a port. Every call arrives over stdin from a client process you already trust. That is why
tool authorisation is an argument check, not a network check.

The Web UI binds `127.0.0.1` unless `HOST` is set. Loopback is not a boundary against local processes; anything running
as your user can reach it. It stops remote access, nothing more.

### 15.2 Web authentication

| Property | Value |
|---|---|
| Password hash | Argon2id when `hash-wasm` is present, salted scrypt otherwise (`N`/`r`/`p` recorded in the hash string) |
| Verification | timing-safe compare |
| Password transport | stdin to the hashing subprocess, never argv |
| Session TTL | 12 h (`KONOHA_SESSION_TTL_MS` overrides) |
| Session secret | 16 random bytes, hex, persisted mode `0600` |
| Login rate limit | 5 failures → 30 s lockout, per IP |
| Cookie | `konoha-web-token`, `SameSite=Strict`, `Max-Age=43200` |
| CSRF endpoint | `/api/v1/csrf` and `/api/v1/token`, GET, loopback host *and* loopback IP or `403` |

The cookie is deliberately not `HttpOnly`: the Svelte client reads it to attach the token. That decision moves the risk
to XSS. The UI loads no third-party scripts, but `app.html` does fetch fonts from `fonts.googleapis.com`, and the server
does not set a Content-Security-Policy header; a gap worth knowing before you expose the UI beyond loopback.

Public endpoints, reachable before login: `/api/v1/health`, `/api/v1/csrf`, `/api/v1/token`, `/api/v1/auth/login`,
`/api/v1/auth/status`, `/api/v1/auth/session`, `/api/v1/auth/setup-password`. Everything else requires the session token.

Two environment variables weaken the model and exist for automation only: `KONOHA_DISABLE_RATE_LIMIT=1` and pointing
`KONOHA_AUTH_FILE` elsewhere. Do not set either on a shared host.

### 15.3 First run

The bootstrap password `konohagakure` is valid until you change it. The login response says so explicitly:
`is_bootstrap: true`, `requires_password_change: true`. Treat an unchanged bootstrap password as an open door on any host
another person can reach, and change it on first login.

### 15.4 Secrets at rest

| Secret | Storage |
|---|---|
| Web password | `~/.konoha/web_auth.json`, mode `0600` |
| Web session secret | `~/.konoha/` token file, mode `0600` |
| Telegram bot token, webhook secret | `telegram_config` table, AES-256-GCM encrypted (`enc:v2:`) |
| Vault key | `~/.konoha/.vault_key`, 32 random bytes (64 hex chars), mode `0600` |
| Vault salt | `~/.konoha/.vault_salt`, 32 random bytes (64 hex chars), mode `0600` |
| Vault key override | `KONOHA_MASTER_KEY`, stretched via scrypt (`N = 16384`, `r = 8`, `p = 1`) with `.vault_salt` |

Whoever reads `.vault_key` (or combines `KONOHA_MASTER_KEY` with `~/.konoha/.vault_salt`) and the database can decrypt stored credentials. Every host draws its own random 32-byte mode-`0600` `.vault_salt` beside `.vault_key`, isolating installations that share `KONOHA_MASTER_KEY`. Older `enc:v1:` rows and legacy fixed-salt payloads decrypt on read and upgrade on write. Keep both files private.

A missing `.vault_salt` under `KONOHA_MASTER_KEY` never triggers silent regeneration once `enc:v2:` secrets exist in `config.json` or SQLite (`bridges`, `webhooks`, `telegram_config`, or sibling tables): startup throws an error naming that `.vault_salt` path and pointing to `konoha db restore <backup>`, while decryption rejects any mismatched salt freshly created on an empty home. Inspect the named path first.

Snapshots created by `konoha db backup [path] [--to <bcp>] [--force]`, `konoha data backup`, or pre-migration hooks copy `.vault_salt` and `.vault_key` alongside the snapshot as `<backup>.vault_salt` and `<backup>.vault_key` in mode `0600`, and `konoha db restore [path] [--from <bcp>] [--force]` or `konoha data restore` validates those non-symlink 64-hex files, swaps both atomically with rollback on failure, and clears cached keys. Recovery runs directly from the CLI or manual file copy:

```bash
konoha db restore --from ~/.konoha/backups/<snapshot>.db --force
```

Stop running Konoha processes first, restore via that command (or copy the backed-up 64-hex `.vault_salt` and `.vault_key` beside `konoha.db` with `chmod 0600`), and restart active services so cached keys reload.

Masked display strings never overwrite stored credentials: if a configuration update passes a value containing `***` or an ellipsis, the writer preserves the existing secret unchanged.

### 15.5 Backups contain credentials

`~/.konoha/backups/configs/` holds copies of client MCP configs, and those configs can carry tokens. Database snapshots
under `~/.konoha/backups/` also store paired `<backup>.vault_salt` and `<backup>.vault_key` sidecars in mode `0600`,
and the `.db` snapshot itself holds encrypted secret columns. Protect the entire backup directory and keep paired
sidecars out of shared storage or repositories.

### 15.6 What the manual will not tell you

Authenticated Web UI screens are documented from route names and navigation labels only. Page contents are behind your
session, and reproducing them here would mean reproducing your data. That is a documentation limit, not a redaction.

### 15.7 Scope

This is an operator's description of the mechanisms in 2.2.44, not a security audit. The audit artefact for the release
lives in `docs/SecurityCompliance/`, and the interesting findings there concern dependencies rather than this design.

### 15.8 Autonomous pentester defense and the six-stage lifecycle (Issue #93)

Autonomous AI pentesters move fast. They chain headless browsers, container shells, and API probes against exposed apps and sandboxes. Under `akatsuki-skill/blue-team/*`, Konoha ships read-only defensive dossiers audited against five open-source projects: Strix, ARTEX, Shannon, PentestGPT, and PentAGI. All five stay reference-only. Zero upstream code, prompts, or exploit scripts ship inside Konoha.

Every Blue-Team audit follows six ordered stages:

`Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Reporting`

| Stage | What Happens | Human Control |
|---|---|---|
| **1. Forensic** | Read scoped files and sanitized operator exports read-only, hash each artifact with SHA-256, log UTC timestamps, and record coverage gaps. | Operator supplies scope and sanitized exports. |
| **2. Reporting** | Separate direct facts, config values, and runtime logs from inferred risk and confirmed impact. | Operator reviews grounded findings. |
| **3. Plan** | Rank fixes (`P0`, `P1`, `P2`) with validation checks, rollback steps, and named owners. | Pauses at Gate 1 (`pending_plan_approval`). |
| **4. Heal** | Draft local diffs, config snippets, annotated commands, and rollback notes only. | **Strictly manual.** A human reviews and runs every change; Konoha never mutates live servers, firewalls, databases, or keys. |
| **5. Post-Forensic** | Verify closure using fresh `PEVD-*` evidence collected after the operator's UTC apply time. Structured `remediation_records` fail automatically in `runAkatsukiFinalGate` when stale or unconfirmed; raw exports must be checked manually for freshness. | Operator exports fresh post-change proof and verifies timestamps. |
| **6. Post-Reporting** | Publish the before/after closeout record. | Feeds Gate 2 (`pending_human_signoff`). |

- **Required inputs**: Written scope, readable repo files, and sanitized operator exports with SHA-256 digests. Keep private keys, passwords, and `.env*` files out of forensic folders.
- **Hard limits**: Konoha has no built-in remote production collector. Inspecting live hosts requires either sanitized local exports or an approved read-only `vault_run` query; uninspected layers stay unassessed, never presumed safe.
- **Diagrams**: Editable Page `21 Blue-Team Workflow` in `docs/diagrams/konoha-architecture.drawio` and `docs/diagrams/konoha-infrastructure-architecture.drawio`, animated projection `assets/konoha-flow-21-blue-team-workflow.webp`, and Mermaid companion in `docs/ALL-WORKFLOW-DIAGRAMS.md` (Section 22).

![Blue-Team Six-Stage Lifecycle and Defense Corpus](../assets/konoha-flow-21-blue-team-workflow.webp)

### 15.9 Post-quantum readiness for user infrastructure (Issue #94)

Konoha separates its own platform controls from your infrastructure:

- **Issue #90 (Konoha platform)**: Hardens Konoha's own outbound TLS 1.3 hybrid preference (`X25519MLKEM768`), 256-bit Web tokens, and Vault v3 AES-256-GCM storage.
- **Issue #94 (User infrastructure)**: Runs a read-only readiness review (`akatsuki-skill/blue-team/pqc-infrastructure-readiness`) across eight layers you operate: TLS/network edges, SSH, VPN, PKI/certificates, app/API crypto, databases/brokers, code signing/artifacts, and storage/backups/KMS.

Passing Konoha's Issue #90 checks stops at Konoha's process wall. Your own servers and apps still need direct inspection.

- **Required inputs**: Local configs, lockfiles, safe KMS/HSM algorithm metadata, and sanitized handshake captures hashed with SHA-256. Never supply private keys, passphrases, or raw secrets.
- **What cannot be proven**: A configured curve list, an installed OpenSSL 3.5+ package, a vendor post, or Konoha's local Node.js probe proves nothing about live peer negotiation. Unseen layers stay `Unknown`.
- **Triage and rollout**: Harvest-Now-Decrypt-Later (HNDL) public key-exchange exposure (`P0` on long-confidentiality internet traffic) ranks first, separate from future signature forgery and symmetric margin checks. Staged roadmaps target NIST FIPS 203 (`ML-KEM` hybrid KEX), FIPS 204 (`ML-DSA`), and FIPS 205 (`SLH-DSA`) without breaking legacy peers or weakening classical TLS, applied strictly via operator-led manual Heal. Full controls live in [SECURITY.md](SECURITY.md).

## 16. Appendix

### 16.1 Paths

| Path | Contents |
|---|---|
| `~/.konoha/` | runtime root: `dist/{bin,src}/`, `packages/`, `apps/`, `migrations/`, `assets/`, `patches/` |
| `~/.konoha/konoha.db` (+ `-wal`, `-shm`) | SQLite database, 56 base tables (40 declared) in schema v12 |
| `~/.konoha/config.json` | overrides for 16.2 |
| `~/.konoha/web_auth.json` | password hash, mode `0600` |
| `~/.konoha/.vault_key` | AES vault key for stored secrets, mode `0600` |
| `~/.konoha/.vault_salt` | per-install 32-byte scrypt salt for `KONOHA_MASTER_KEY`, mode `0600` |
| `~/.konoha/backups/` | DB snapshots (`+ .vault_salt`, `.vault_key`), `configs/<client>/global/`, and `legacy-runtime-<timestamp>/` quarantine |
| `~/.konoha/tmp/` | scratch space |
| `~/.agents/agents.yaml` | agent roster (authoritative) |
| `~/.agents/skills/` | skill roots picked up by migrate |
| `~/.gemini/config/mcp_config.json` | Antigravity MCP registration (as read by doctor) |
| `~/.gemini/antigravity-ide/mcp_config.json` | where init writes it (D11) |
| `~/.claude.json` | Claude Code MCP servers |
| `~/.cursor/`, `~/.codex/`, `~/.config/opencode/`, `~/.commandcode/`, `~/.pi/`, `~/.omp/` | per-client registration |

### 16.2 Configuration keys

`~/.konoha/config.json`, read at call time (no caching), so `konoha config set` takes effect immediately. The 73 keys
declared in `bin/lib/config_defaults.ts` are the compiled defaults; the table lists the ones you are likely to tune.
`konoha config list` prints only the keys actually present in the file; a key you never set still reads its default
from code, and `konoha config get <key>` shows which of the two answered.

| Key | Default | Meaning |
|---|---|---|
| `ui_port` | `1404` | Web UI |
| `gateway_port` | `19999` | model gateway |
| `bridge_port` | `1313` | bridge router |
| `nine_router_port` | `20128` | 9router integration |
| `migrate_time_budget_seconds` | `1800` | embedding backfill and migrate budget (1800s) |
| `install_timeout_ms` | `3600000` | installer package-manager timeout (3600s) |
| `install_build_migrate_timeout_ms` | `3600000` | install/upgrade/build watchdog (3600s) |
| `inference_timeout_ms` | `900000` | model call |
| `stream_timeout_ms` | `300000` | streamed call |
| `git_timeout_ms` | `30000` | git operations |
| `url_timeout_ms` | `20000` | URL probes |
| `probe_timeout_ms` | `1500` | liveness probe |
| `aislop_gate_timeout_ms` | `180000` | anti-slop scan |
| `live_glb_poll_timeout_ms` | `15000` | 3D live preview |
| `sqlite_busy_timeout_ms` | `5000` | lock wait |
| `notify_dedupe_ttl_ms` | `180000` | notification dedupe |
| `mcp_orphan_parent_poll_ms` | `30000` | stdio/daemon orphan poll interval |
| `mcp_stdio_idle_timeout_ms` | `14400000` | stdio server idle exit (4 h) |
| `mcp_daemon_superseded_poll_ms` | `30000` | bridge daemon supersession poll |
| `minimum_confidence` | `98` | Kage gate threshold |
| `skill_top_k` | `5` | skills returned per query |
| `skill_candidate_k` | `25` | rerank candidates |
| `semantic_top_k` | `10` | vector hits before rerank |

Inspect and change with `konoha config list`, `konoha config get <key>`, `konoha config set <key> <value>`,
`konoha config unset <key>`.

### 16.3 Environment variables

| Variable | Effect |
|---|---|
| `HOST` | Web UI bind address (default `127.0.0.1`) |
| `KONOHA_BOOTSTRAP_PASSWORD` | overrides the first-run password seed |
| `KONOHA_SESSION_TTL_MS` | session lifetime (default 12 h) |
| `KONOHA_AUTH_FILE` | alternate credential file |
| `KONOHA_DISABLE_RATE_LIMIT` | `1` disables login lockout; tests only |
| `KONOHA_MASTER_KEY` | vault key override, scrypt-stretched with `~/.konoha/.vault_salt` |
| `KONOHA_SEMANTIC_SEARCH` | `0` disables vector search, leaving FTS5 |
| `KONOHA_HOME` | alternate runtime root |
| `KONOHA_CLIENT` | forces client identity for setup paths |
| `NODE_ENV` | `test` disables rate limiting |
| `FORCE_COLOR` | colour output in pipes |

### 16.4 Defect register

Observed in 2.2.22, carried into 2.2.23 and recorded rather than fixed. None blocks normal operation.

| ID | Defect |
|---|---|
| D1 | `konoha version` says "already running the latest" when your build is ahead of the registry |
| D2 | `konoha test` prints `Total indexed: undefined entries` |
| D3 | `konoha upgrade` cannot resolve an unpublished target version |
| D4 | `konoha tui --help` launches the TUI |
| D5 | `konoha doctor --help` executes doctor |
| D6 | upgrade aborts before modifying anything (fail-closed; recovery in 14.1) |
| D7 | `~/.konoha/bin/konoha` can be a dangling symlink after reinstall |
| D8 | `doctor` and `status` disagree on some sector counts |
| D9 | Akatsuki lab ships incomplete container definitions |
| D10 | a `konoha-mcp/` directory can remain in the global prefix after reinstall |
| D11 | Antigravity config path written by init differs from the one doctor reads |
| D12 | `konoha agent models --help` reports `Subagent "@--help" not found` |

### 16.5 Glossary

| Term | Meaning |
|---|---|
| Agent / ninja | a configured subagent persona with a model and skill list |
| Skill | reusable instruction bundle, indexed in SQLite, retrieved by intent |
| Reference | sub-document of a skill, chunked separately |
| Chunk | embedded unit of a skill or reference (3,421 on a fresh install) |
| Manifest | `mcp_tool_manifest.json`, the tool contract advertised over MCP |
| Gate | mandatory checkpoint requiring human approval before work continues |
| Kage gate | delivery review gate: anti-slop score and confidence threshold |
| Bounded file tool | MCP read tool that truncates by contract |
| Baseline | hypothetical full-library byte count used by the savings report |
| Bridge | second-opinion provider route for cross-review |

### 16.6 Version provenance

This manual documents release **2.2.45** (`package.json` version on local branch `feat/v2.2.45`, pending release; covers Issues #105, #102, #106, and #104); prior releases `konoha-mcp@2.2.38` (`v2.2.38` tag) through `2.2.44` precede `2.2.45`. The per-command evidence was produced on Linux against a fresh global install under a scratch prefix, on the 2.2.20 tree; current-release evidence is backed by the repository test suites and the CI matrix (`docs/CI.md`).

Known limitations, stated rather than papered over:

- Windows is verified on a local dockur/QEMU VM and by the `windows-latest` CI leg (`scripts/windows-ci.ps1` mirrors the
  latter); it is not verified on physical Windows hardware or on Docker Desktop for Windows.
- macOS is exercised by the `macos-latest` CI leg (`KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox` runs the clean-room container gate on Apple silicon). No macOS host was available here, so the defects that leg surfaced were reproduced through their Linux-observable cause (a symlinked `HOME`) and fixed, and `macos-latest` CI is the real host confirmation. Treat native macOS behaviour as CI-backed rather than locally executed on Apple hardware.
- Authenticated Web UI page contents are described from routes and navigation, not screenshots.
- Benchmark percentages are quoted from `docs/architecture/TOKEN-BASELINE.md` and the live `konoha savings` output; read
  12.1 before quoting them.
