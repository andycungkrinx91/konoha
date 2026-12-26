<p align="center">
  <img src="assets/konoha_logo_kyubi.webp" alt="Konoha Logo" width="300">
</p>
<p align="center">
  <a href="https://github.com/andycungkrinx91/konoha/stargazers"><img src="https://img.shields.io/github/stars/andycungkrinx91/konoha?style=for-the-badge&logo=github&logoColor=white&label=Stars&color=ffd33d" alt="GitHub stars"></a>
  <a href="https://www.npmjs.com/package/konoha-mcp"><img src="https://img.shields.io/npm/dt/konoha-mcp?style=for-the-badge&logo=npm&logoColor=white&label=Downloads&color=cb3837" alt="npm total downloads"></a>
  <a href="https://github.com/andycungkrinx91/konoha/forks"><img src="https://img.shields.io/github/forks/andycungkrinx91/konoha?style=for-the-badge&logo=github&logoColor=white&label=Forks&color=8250df" alt="GitHub forks"></a>
  <a href="https://github.com/andycungkrinx91/konoha/issues"><img src="https://img.shields.io/github/issues/andycungkrinx91/konoha?style=for-the-badge&logo=github&logoColor=white&label=Issues%20Open&color=e11d48" alt="Open issues"></a>
  <a href="https://github.com/andycungkrinx91/konoha/issues?q=is%3Aissue%20is%3Aclosed"><img src="https://img.shields.io/github/issues-closed/andycungkrinx91/konoha?style=for-the-badge&logo=github&logoColor=white&label=Issues%20Closed&color=16a34a" alt="Closed issues"></a>
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Release-v2.2.42-blue.svg?style=for-the-badge&logo=git&logoColor=white" alt="Release v2.2.42"></a>
  <a href="https://github.com/andycungkrinx91/konoha/actions/workflows/cross-platform.yml"><img src="https://img.shields.io/github/actions/workflow/status/andycungkrinx91/konoha/cross-platform.yml?branch=master&label=cross-platform%20CI&style=for-the-badge&logo=githubactions&logoColor=white" alt="Cross-platform CI on master"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" alt="License: MIT"></a>
  <a href="docs/SETUP-CLI.md"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2024.0.0-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js >= 24.0.0"></a>
</p>

<p align="center">
  <a href="#mcp-tools-60-canonical"><img src="https://img.shields.io/badge/MCP%20Tools-60%20Canonical-10b981?style=for-the-badge&logo=modelcontextprotocol&logoColor=white" alt="60 canonical MCP tools"></a>
  <a href="#engineering-team-9-specialized-agents"><img src="https://img.shields.io/badge/Agents-9%20Specialists-8b5cf6?style=for-the-badge&logo=langgraph&logoColor=white" alt="9 specialist engineering agents"></a>
  <a href="#supported-coding-clients-8-clients"><img src="https://img.shields.io/badge/Clients-8%20Supported-0284c7?style=for-the-badge&logo=githubcopilot&logoColor=white" alt="8 supported clients"></a>
  <a href="docs/BENCHMARK.md"><img src="https://img.shields.io/badge/Retrieval%20Savings-60--90%25%20bounded-9ece6a?style=for-the-badge&logo=speedtest&logoColor=white" alt="60-90 percent bounded retrieval savings"></a>
</p>

<p align="center">
  <a href="docs/SECURITY.md"><img src="https://img.shields.io/badge/Security-v2.2.42%20Controls-blue?style=for-the-badge&logo=googlecloud&logoColor=white" alt="Security policy"></a>
  <a href="https://socket.dev/npm/package/konoha-mcp"><img src="https://img.shields.io/badge/Socket%20score-82%20(license%2070)-blue?style=for-the-badge&logo=socketdotio&logoColor=white" alt="Socket score 82, license category 70"></a>
  <a href="docs/QA-AUTOMATION.md"><img src="https://img.shields.io/badge/QA-Playwright%20E2E-10b981?style=for-the-badge&logo=vitest&logoColor=white" alt="QA automation"></a>
  <a href="docs/TELEGRAM_INTEGRATION_GUIDE.md"><img src="https://img.shields.io/badge/Telegram-Dual--Mode%20Remote-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" alt="Telegram remote"></a>
  <a href="https://saweria.co/andycungkrinx"><img src="https://img.shields.io/badge/Sponsor-Saweria-orange?style=for-the-badge&logo=buymeacoffee&logoColor=white" alt="Sponsor via Saweria"></a>
</p>
<p align="center">
  <b>Jump to:</b>
  <a href="#1-the-problem-konoha-solves">Problem</a> ·
  <a href="#2-install">Install</a> ·
  <a href="#3-your-first-workflow">First workflow</a> ·
  <a href="#4-what-you-get">Features</a> ·
  <a href="#5-how-it-works">How it works</a> ·
  <a href="#6-tools-and-agents">Tools</a> ·
  <a href="#7-configuration">Config</a> ·
  <a href="#8-everyday-commands">Commands</a> ·
  <a href="#9-documentation">Docs</a>
</p>

---

## 1. The problem Konoha solves

An AI coding client with no tools guesses. Handed a 4,000-line repository it either stuffs the context window or opens the wrong file, then writes code against a function it never read.

Konoha is a local MCP server that replaces that guessing with bounded tools. Instead of "read the repo", the client gets "read 150 lines", "search this SQLite symbol index", "load the one skill that covers Playwright". Each answer is small, verifiable, and points at a real file and line.

| Instead of | You call | What comes back |
|:---|:---|:---|
| Pasting a whole file to find one function | `read_file_range` / `get_file_structure` | A signature map, or the 40 lines around the symbol, capped at 250 |
| `grep -r` across the tree | `token_efficient_grep` / `code_search` | 20 ranked matches (50 hard cap) with file and line |
| Re-teaching the same conventions every session | `find_skill` / `get_skill` | The one skill that owns the rule, capped at 8,000 bytes |
| Fixing a UI bug blind | `qa_e2e_run` with `headed: true` | A visible local Chromium running your suite, with trace and screenshot paths |
| Trusting the agent that it passed | `qa_e2e_run` | A test report with a `run_id`, capped output, and trace paths |

That design brings two direct consequences. The client spends its context on the task instead of on discovery, and every claim it makes about your code has a file behind it.

Verified numbers live in [docs/BENCHMARK.md](docs/BENCHMARK.md) and [docs/architecture/TOKEN-BASELINE.md](docs/architecture/TOKEN-BASELINE.md); the honest summary is in [Section 4.1](#41-token-savings-what-the-60-to-90-range-actually-covers).

---

## 2. Install

**Prerequisites.** Node.js `>= 24.0.0` (`node:sqlite` with FTS5 is required; `bin/cli.ts` exits before loading modules on older runtimes). One MCP-capable coding client. Docker is optional: the 3-OS CI sandbox and the Red-Team lab use it, and no part of the QA or frontend path does.

> **Which version installs?** Release 2.2.40 (tag `v2.2.40`) removed `scripts.postinstall`, `bundleDependencies`, and `gpt-tokenizer@4.1.0` (replaced by `js-tiktoken@1.0.21`), hardened generative UI escaping and URL allowlisting, and kept automatic `playwright-core` `.ps1` sanitization across installers, `konoha init`, `konoha upgrade`, and first CLI invocation; `v2.2.41` restored a single root `globalthis` override (`npm:@socketregistry/globalthis@1.0.9`), added post-install `Next:` guidance and `upgrade.ts` `stderr` warnings, and removed retired Blender instructions from active Yamanaka docs and templates. Local branch `feat/v2.2.42` (pending release, not yet published on npm) adds Post-Quantum Cryptography readiness (Issue #90: TLS 1.3 `X25519MLKEM768` preference across 6 outbound HTTPS/HTTP2 paths, 256-bit session tokens with 128-bit persisted compatibility, Vault v3 verification) and defensive-only Blue Team skills against autonomous pentesting frameworks (Issue #91: 700 verified skill files, 16 tracked upstream manifest entries). While [package.json](package.json) holds the build version and [CHANGELOG.md](CHANGELOG.md) keeps the release record, `konoha upgrade --yes` resolves `konoha-mcp@latest`.

| Mode | Command | Notes |
|:---|:---|:---|
| Persistent install | `npm i -g konoha-mcp@latest` (or `ONNXRUNTIME_NODE_INSTALL=skip npm i -g konoha-mcp@latest`) | No GPU provider downloads at install time. `onnxruntime-node` ships prebuilt CPU binaries, and Konoha uses runtime-only ONNX EP auto-selection with CPU fallback. See [docs/SECURITY.md](docs/SECURITY.md) and [docs/SETUP-CLI.md](docs/SETUP-CLI.md). |
| In-place upgrade | `konoha upgrade` | Enforces `ONNXRUNTIME_NODE_INSTALL=skip` (no GPU provider downloads), reinstalls across `npm`/`pnpm`/`yarn` with 1800 s fetch timeout and single-stream concurrency, and uses runtime-only ONNX EP auto-selection with CPU fallback. |
| Ephemeral run | `npm exec --yes --package=konoha-mcp@latest -- konoha --version` | No persistent install. `pnpm dlx konoha-mcp` works the same way. |

`npx -g` is not valid syntax. Use one of the forms above.

Standalone `npm i -g konoha-mcp@latest` and `pnpm add -g konoha-mcp@latest` declare zero `postinstall` scripts and zero `bundleDependencies`. `playwright-core` Windows `.ps1` sanitization runs automatically on the first `konoha` command (`konoha --version` or any subcommand) and reports sanitizer failures to `stderr` in both `bin/cli.ts` and `bin/commands/upgrade.ts`. Custom installers (`scripts/install.sh`, `scripts/install.ps1`) also print `Next:` steps (`konoha init --yes` if skipped, `konoha doctor`, `konoha status`). Because `npm` and `pnpm` ignore `overrides` inside installed dependency manifests, Option A in `konoha-mcp`'s root `package.json#overrides` (`"globalthis": "npm:@socketregistry/globalthis@1.0.9"`) governs only `konoha-mcp`'s own root resolution; downstream apps scanning their own lockfile can optionally add that same entry to their root `package.json#overrides` or `pnpm-workspace.yaml#overrides`.

### 2.1 First four commands

```bash
# Option A: Persistent global install (no GPU provider downloads; runtime-only ONNX EP auto-selection with CPU fallback):
npm i -g konoha-mcp@latest
# Or explicitly suppress any install-time CUDA NuGet download:
# ONNXRUNTIME_NODE_INSTALL=skip npm i -g konoha-mcp@latest

# Option B: Ephemeral one-shot execution (no persistent global install):
# npm exec --yes --package=konoha-mcp@latest -- konoha --version
# pnpm dlx konoha-mcp --version

# 1. Create ~/.konoha, the SQLite FTS5 database, and the skill index.
#    Add --no-embed on CI or containers without ONNX support.
konoha init --yes

# 2. Register one client, or all eight at once (append-only, timestamped backup).
konoha init --client=cursor
konoha init --client=all

# 3. Prove it works.
konoha test
konoha status
```

`konoha init` is safe to re-run: client configs are appended with a backup, never clobbered.

### 2.2 From source

```bash
git clone https://github.com/andycungkrinx91/konoha.git
cd konoha
pnpm install                     # pnpm 12.16.1, pinned in packageManager
node bin/cli.ts init --client=all
```

### 2.3 If something breaks

Three failures cover most first installs:

- **`konoha` not found**: nvm/volta shim not on the PATH your client spawns from. See [TROUBLESHOOTING: `konoha` Command Not Found](docs/TROUBLESHOOTING.md#-konoha-command-not-found-nvm-path-issue).
- **MCP server not detected in your client**: check the config path for your client in [Section 7](#7-configuration), then run `konoha doctor`.
- **Node too old**: `konoha` prints the version it needs and exits 1. Install Node 24 and re-run.

Full per-OS detail: [docs/SETUP-CLI.md](docs/SETUP-CLI.md), [docs/VPS-INSTALL.md](docs/VPS-INSTALL.md) for headless servers (`konoha doctor --vps` first), [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) for everything else.

---

## 3. Your first workflow

Konoha is not a chat wrapper: it runs one fixed pipeline and stops twice to ask you. Here is the shape of a real exchange.

```text
You:  The /login page flashes white before the theme loads.
      Fix it, and prove it with a test.
```

What happens next, in order:

| Step | Who | What you see |
|:---:|:---|:---|
| 1 | `@sannin` | Registers the task, checks it is answerable, picks the specialists |
| 2 | `@genin` | Read-only exploration into `contract.jsonl` (no edits) |
| 3 | `@kage` | A plan: files to touch, test to add, risks (persisted to `contract.jsonl` & SQLite) |
| 4 | **Gate 1** | The plan is put to you. Approve, or reject with feedback and it regenerates |
| 5 | `@jonin` | Implements, then runs the framework's own build, lint, and Playwright |
| 6 | `@tokubetsu-jonin` | Writes the handover note when documentation was requested |
| 7 | `@kage` | Review gate: slop scan at 100/100, minimum `>= 98%` gate threshold |
| 8 | **Gate 2** | Delivery sign-off, or a bounded remediation loop (max 7 cycles) |
| 9 | `@sannin` | Completion contract in `contract.jsonl` & SQLite with evidence ledger |

Both approval gates are three-option pickers. In HITL mode nothing auto-advances, which is the point: Gate 1 costs you one line of reading and saves a wrong-file refactor.

### 3.1 Watch a UI change happen

If the task touches frontend, the run goes headed in your own Chromium:

```bash
# 1. Serve your app.
pnpm dev

# 2. Run the suite with a visible window. No container, no viewer process.
qa_e2e_run({ project_path: ".", headed: true })

# 3. Read the report: run_id, totals, and host paths to any trace or screenshot.
```

`headed` is honoured on a normal machine and dropped under `CI=1`, so the same call is safe in pipelines. Jonin's preview opens the page in your system browser instead of starting a second one. Details: [docs/QA-AUTOMATION.md](docs/QA-AUTOMATION.md).

### 3.2 Check what it cost

```bash
konoha task list        # tasks, gates, readiness
konoha savings          # measured token deltas, per tool
```

A fresh install shows `—` until its own calls are recorded. That is deliberate: nothing is estimated.

---

## 4. What you get

Every row names the subsystem so you can verify it in source.

| Area | Capability | Subsystem | Contract |
|:---|:---|:---|:---|
| Orchestration | Sannin router (router-only, never runs worker code) | `src/mcp/workflow_sannin.ts` | Rejects worker execution with `SANNIN_ROUTER_ONLY_ERROR` |
| Exploration | Genin read-only codepath reconnaissance | `genin-skill` | Zero file mutations; emits `findings.md` |
| Planning | Kage architecture plan and review | `kage-skill` | Delivery gate threshold requires `>= 98%` confidence |
| Research | Chunin web intel, zero API key; gap-driven deep-research loop | `chunin-skill`, `src/mcp/chunin_research_loop.ts` | SearXNG + Wikipedia fallback; gap steering and cited Markdown report (`includeReport` is not yet wired to the live MCP `chunin` `runNodeSkillTool` path) |
| Frontend | Jonin UI builder & opt-in runtime `kui-1` stream | `src/templates/skills/jonin-skill/`, `src/mcp/generative_ui/` | Build-time `build_from_text`/`build_from_source` + opt-in runtime DSL (`nextjs`, `sveltekit`, `nuxt`, `angular`, Phosphor icons, glassmorphism, Zod/XSS/URL guards, `contentDelta` streaming, `list`/`table`/`button` `action` parity, `KonohaGenerativeView` fallback) |
| Backend and QA | Anbu APIs, DevOps, Playwright E2E | `anbu-skill`, `qa_codify`, `qa_e2e_run` | E2E output capped under 2,000 characters; artifacts kept outside the workspace |
| Headed QA | Local Playwright and local Chromium, visible window | `src/workflow/qa-automation/`, `packages/domain/src/workflow/jonin-builder/live_browser_monitor.ts` | No container and no second browser; `CI=1` stays headless |
| Docs | Tokubetsu-jonin office deliverables | `src/workflow/tokubetsu-scribe/` | DOCX, PDF, XLSX, PPTX, animated WebP |
| Skill import | External GitHub, Claude, Hermes, or local skill importer | `src/workflow/skill_import_installer.ts`, `src/workflow/skill_import_layouts.ts`, `bin/commands/skill.ts` | Normalizes external skill trees in staging and enforces Guardian risk scan before active install |
| Security | Akatsuki Blue-Team gate; opt-in isolated Red-Team lab | `akatsuki-skill`, `src/workflow/akatsuki/` | `akatsuki-lab` isolation; 817-skill MITRE pack is explicit opt-in only |
| 2D and 3D Studio | Yamanaka pure-script 2D anime/TTS audio and headless Forma 3D pipeline (zero Blender) + `asset_handoff.ts` | `yamanaka-skill`, `src/mcp/three_asset/asset_handoff.ts` | Layered 2D motion, `edge-tts`/`piper` audio, GLB `manifest.json` handoff; all `test_yamanaka_*.ts` suites withheld by `UNRELEASED_PREFIXES` |
| Retrieval | Compact `use_skills` (single-skill `<= 8,000 B`, multi-skill `<= 4,800 B` total), session dedup | `src/mcp/skills_common.ts` | `[ALREADY_IN_CONTEXT]` on repeat loads; `full: true` opt-in |
| File I/O | Bounded reads: head, range, grep, structure, clean-find | `src/file_tools_router.ts` | 150-line head cap, 250-line range cap, 20-match grep cap (50 hard max) |
| Search | Tree-sitter WASM AST, SQLite FTS5, Granite/MiniLM hybrid vector + optional root-anchored LSP | `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, `code_remove` | Replaces full-repo dumps with bounded, per-root isolated (`root`, `root_hash`) AST/semantic spans |
| Shell | RTK global CLI proxy compresses noisy output | `rtk` | Per-command savings via `rtk gain`; no global percentage asserted here |
| Approvals | Two HITL gates: plan approval, delivery sign-off | `src/mcp/workflow_gates.ts` | 3-option picker; never auto-advances in HITL mode |
| Compaction | Post-approval context compaction | `src/mcp/workflow_gates.ts` | Prior exploration compacts (plan summary to ~1,200 chars) after Gate 1 |
| Quality | Two-step Zero-AI-Slop pre-gate | `aislop_scan` + `anti_slop` | 100/100 scan and 0 findings required before synthesis |
| Supply chain | Local `pnpm audit` gate (Socket.dev opt-in) | `tests/test_dependency_audit.ts` | Fails on any advisory outside `APPROVED_MITIGATED_ADVISORIES`, across the root and `apps/web` workspaces; no account or token needed. Socket.dev runs only via `pnpm audit:socket` with `SOCKET_CLI_API_TOKEN`, and never blocks CI. `socket.yml` suppresses only documented capabilities (never `usesEval`), and `pnpm-lock.yaml` / `patches/**` stay audited |
| Dependency posture | No `lodash`, no dynamic execution, exact pins | `tests/test_dependency_posture.ts`, `tests/test_no_dynamic_execution.ts` | Fails the build if `lodash` returns, if a bundled dep loses its exact pin, or if `eval`/`new Function` reappears |
| Remediation | Bounded auto-fix loop | `src/workflow/kage-reviewer/sdlc_manager.ts` | Circuit breaker, max 7 cycles |
| Remote | Telegram dual-mode bot + prompt queue | `src/telegram/`, `src/queue/` | Numeric `chat_id` whitelist; atomic SQLite state machine |
| Secrets & Vault | Zero-Leakage Credential Vault (`enc:v3:` AAD), Argon2id auth, 3-tier key provider | `packages/kernel/src/{crypto_vault_v3.ts,vault_store.ts,vault_key_provider.ts}`, `packages/domain/src/vault/` | `konoha vault` CLI/TUI (`konoha vault run`) + `/vault` Web UI; agents call `vault_list` / `vault_run` only with pre-decryption policy, two-way scrubbing, and [Vault Guide](docs/VAULT-GUIDE.md) |

### 4.1 Token savings: what the 60 to 90% range actually covers

The headline range is **bounded-retrieval only**, not whole-system. Evidence: reproducible benchmark reports and local `--measure` commands in [docs/BENCHMARK.md](docs/BENCHMARK.md) and [docs/architecture/TOKEN-BASELINE.md](docs/architecture/TOKEN-BASELINE.md) Section 11.4.

- Core bounded retrieval typically lands in or above 60 to 90%: `find_skill` ~98%, `read_file_range` ~82 to 94% depending on snapshot, `read_file_head` varies by file shape.
- Structural pruning tools exceed it (`token_efficient_grep`, `file_info`, `find_files_clean` each 90%+ on the current snapshot).
- Operational routers report 0% by design (`sannin`, `anbu`, `use_skills` preserve directives as-is) so they never inflate the metric.
- Retrieval, RTK, latency, and cost are tracked separately in `docs/BENCHMARK.md` (bounded retrieval 60 to 90% in `docs/architecture/TOKEN-BASELINE.md`; host-specific FTS5 query throughput and `rtk gain` percentages are omitted from committed docs and measured locally via `node scripts/generate_benchmark.ts --measure` and `rtk gain --project --format json`). Fresh installs show `—`/`no_data` until their own calls are recorded.

Do not quote 60 to 90% as whole-session or cost savings.

### 4.2 Scope and support tiers

Konoha ships eight subsystems across three explicit support tiers so operators and contributors know what runs on every install versus what stays gated:

- **`core`**: Core MCP tools (`60` tools, bounded file/skill/memory operations, plus `vault_list` and `vault_run`), workflow orchestration (`@sannin` + HITL gates), code intelligence (`8` `code_*` tools with lexical FTS5 fallback), and the manual-start Web UI (`127.0.0.1:1404`, including `/vault`). Covered on all three OSes by `cross-platform.yml` (Playwright E2E `pnpm test:e2e` and `svelte-check` run on demand).
- **`optional`**: Telegram bot & LLM bridge gateway (`telegram_config.enabled = 0` and empty `bridges` by default), office document/WebP export (falls back to static PNG when `libwebp_anim` is absent), and Akatsuki Red-Team lab (`mode: 'blue'` default, isolated `lab.db`, `--confirm` cyber pack).
- **`experimental`**: Yamanaka 2D & 3D Studio (`/yamanaka`, `/3d/maker`, `src/mcp/three_asset/asset_handoff.ts`): exposed in the Web UI with `Beta` badges (including 2D anime storyboards and video generation with `edge-tts`/`piper` multi-speaker TTS and dubbing, see [docs/YAMANAKA-2D-WORKFLOW.md](docs/YAMANAKA-2D-WORKFLOW.md)), while all `17` `tests/test_yamanaka_*.ts` suites and heavy 3D E2E specs skip automatically under `/^2\.2\./`.

Full gating and CI boundary ledger: [docs/architecture/SCOPE.md](docs/architecture/SCOPE.md).

---

## 5. How it works

### 5.1 Delegate through MCP tools, never solo

On a Konoha-configured host, non-trivial work routes through the Konoha MCP tools to a subagent:

- Skill lookup: `find_skill` / `get_skill` / `use_skills` (Konoha MCP, SQLite FTS5).
- Codebase search and bounded reads: `code_search`, `code_symbol`, `code_impact`, `read_file_head`, `read_file_range`, `file_info`, `token_efficient_grep`, `get_file_structure`, `find_files_clean`.
- Quality: `aislop_scan`, `aislop_fix`, `aislop_why`; delivery gate `anti_slop`.
- Package manager: `pnpm` for JS/TS builds. Done.

The orchestrator coordinates and delegates; trivial edits on a known file may run inline, everything else goes to a specialist.

### 5.2 Eight phases, two human gates

| # | Phase | Owner | Output |
|:---:|:---|:---|:---|
| 1 | `route` | Sannin | Readiness check, task registered in `sdlc_tasks` |
| 2 | `explore` | Genin | Exploration contract in `contract.jsonl`, read-only |
| 3 | `plan` | Kage | Plan contract in `contract.jsonl` & SQLite, per-agent breakdown |
| 4 | `research` | Chunin | Cited notes, only when `needs_research` |
| 5 | `execute` | Jonin / Anbu | Code + framework build/lint + Playwright E2E evidence |
| 6 | `document` | Tokubetsu-jonin | `final_docs.md` runbooks and handover |
| 7 | `review` | Kage gate | 100/100 slop scan, `>= 98%` gate threshold |
| 8 | `synthesize` + `done` | Sannin | Completion contract in `contract.jsonl` & SQLite with evidence ledger |

Gate 1 (`pending_plan_approval`): compact-and-approve, or reject/regenerate with feedback. Gate 2 (`pending_human_sign-off`): compact-and-approve, or remediation (bounded, 7 cycles max). Structured reports use `report_from_agent`; scratch state lives outside the repo at `~/.konoha/tmp/<client>/<session>/scratch/tasks/<id>/` so `git add .` never picks it up.

### 5.3 Master system architecture

Nine phases, two human gates, five quality gates. Every request enters through the Sannin router, fans out to specialist agents, and exits only through the gates. Full text flow with all 18 workflows: [ALL-WORKFLOW-DIAGRAMS.md](docs/ALL-WORKFLOW-DIAGRAMS.md).

<img src="assets/konoha-orchestration-flow.webp" alt="Konoha orchestrator task artifact flow: user prompt into the LangGraph.js StateGraph orchestrator, six dispatch steps with Konoha skill lookups and native code search, the Akatsuki security gate, and the final response" width="100%">

```mermaid
---
title: Konoha Skill Retrieval via Konoha MCP and Native Code Search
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
    Task["Task prompt"] --> Sannin["sannin router"]
    Sannin --> KonohaMCP["Konoha MCP skill lookup"]
    KonohaMCP --> GeninSkill["genin-skill baseline scan"]
    Sannin --> CodeSearch["code_search (SQLite FTS5 symbol index)"]
    KonohaMCP <--> SQLiteFTS5[("SQLite FTS5 skill index")]

    linkStyle default stroke:#334155,stroke-width:2px;

    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class Task blueShape;
    class Sannin,CodeSearch orangeShape;
    class SQLiteFTS5 greenShape;
    class KonohaMCP,GeninSkill redShape;
```

```mermaid
---
title: Konoha Delegation Handoff from Triage to Kage Review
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
    Prompt["User request"] --> Router["sannin triage"]
    Router --> Activate["use_skills activation<br/>(Konoha MCP get_skill)"]
    Activate --> Worker["Specialist subagent<br/>genin chunin jonin anbu<br/>tokubetsu-jonin akatsuki yamanaka"]
    Router --> CodeIntel["Native code intelligence<br/>FTS5 index"]
    Worker --> Evidence["report_from_agent<br/>validation evidence"]
    Evidence --> KageGate["kage review<br/>98-pct confidence gate"]
    KageGate --> Delivery["Delivery"]

    linkStyle default stroke:#334155,stroke-width:2px;

    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class Prompt,CodeIntel blueShape;
    class Router,Activate,Worker orangeShape;
    class Evidence,Delivery greenShape;
    class KageGate redShape;
```

### 5.4 Subagent routing

- `@sannin` task triage, dispatch, and final synthesis. `@genin` read-only codebase exploration. `@kage` architecture planning, drift guard, and delivery review.
- `@chunin` primary-source technical research. `@jonin` frontend UI engineering (SvelteKit, Next.js 16.3, Nuxt 4.3, Angular 20+; Tailwind v4). `@anbu` backend APIs, DevOps, and Playwright E2E QA.
- `@tokubetsu-jonin` documentation and office artifacts. `@akatsuki` defensive security review by default, isolated red-team verification only when authorized. `@yamanaka` 2D anime/TTS audio (`sai_audio_master`) and headless Forma 3D CAD/mesh asset pipelines (Three.js/Manifold fallback, zero Blender).

File-based IPC (`prompt.md` / `delegate.md` / `result.md`) is retired; dispatch rejects task references to those files.

---

## 6. Tools and agents

Konoha is an **MCP Tools Orchestrator** organized as a strict TypeScript pnpm monorepo (`packages/{contracts,primitives,kernel,domain,adapters,motion,skills}`, `apps/{cli,mcp-server,web}`, `src/`, `bin/`, and `tests/`; live file and suite counts tracked in [SCOPE.md](docs/architecture/SCOPE.md) via `git ls-files`): subagent tools emit harness-native spawn directives (`src/mcp/lazy_subagent.ts`) paired with managed child-process execution (`konoha run-agent` / `src/mcp/subagent_spawner.ts`) and fail-closed `UNSUPPORTED_NATIVE_SPAWN` guards when a harness lacks native subagent support. Workers communicate via structured MCP arguments, JSONL session transcripts, and `report_from_agent`, with zero disk-file IPC (`prompt.md`, `delegate.md`, `result.md`).

- Canonical diagram: `docs/diagrams/konoha-architecture.drawio` (20 tabs) plus `docs/diagrams/konoha-infrastructure-architecture.drawio` (19 tabs; page `19 Authenticated Local Web UI & Ingress Queue` replaces the architecture file's page 15).
- Rendered canvases: 15 Draw.io-projected WebPs (`scripts/generate_drawio_flow_webp.ts` + `scripts/lib/drawio_flow_svg.ts`) and 7 Tokubetsu-rendered workflow WebPs (`scripts/generate_tokubetsu_flow_webp.ts`); style-locked by `tests/test_flow_diagram_style_lock.ts`.
- Text flows: [ALL-WORKFLOW-DIAGRAMS.md](docs/ALL-WORKFLOW-DIAGRAMS.md) (Mermaid) and the manifest at [docs/diagrams/README.md](docs/diagrams/README.md).
- Deep dive: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (layers, data flows, query lifecycle).

### MCP tools: 60 canonical

`src/mcp_tool_manifest.json` lists 60 entries: 60 canonical tools (with zero deprecated aliases).
The unified `konoha` server exposes 60 canonical tools over MCP, including the eight `code_*` code-intelligence tools (`code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, `code_remove`) and the two zero-leakage credential vault tools (`vault_list`, `vault_run`); aislop adds scan/fix hygiene.

Skill and delegation tools: `sannin`, `kage`, `jonin`, `anbu`, `chunin`, `tokubetsu_jonin`, `genin`, `akatsuki`, `yamanaka`, `akatsuki_init`, plus `report_from_agent`, `get_task_evidence`, `get_slop_findings`, `check_readiness`.

Retrieval tools: `find_skill`, `get_skill`, `use_skills` (single `<= 8,000 B`, multi `<= 4,800 B` total), `list_skills`, `optimize_report`, `migrate_skills`, project and persona memory tools (`get_project_context`, `save_project_context`, `query_project_memory`, `save_persona_memory`, `query_persona_memory`, `list_persona_memories`, `delete_persona_memory`). Lookups read the project's own skill tree (`.agents/skills` and sixteen sibling locations) alongside the SQLite index, so an unmigrated project skill still resolves and `migrate_skills` is an optimisation rather than a prerequisite.

File tools: `read_file_head`, `read_file_range`, `file_info`, `token_efficient_grep`, `get_file_structure`, `find_files_clean`.

Build specs and runtime UI: side-effect-free `build_from_source` / `build_from_text` for static scaffolding, plus the opt-in `kui-1` runtime NDJSON streaming UI engine (`src/mcp/generative_ui/`, [docs/architecture/GENERATIVE-UI-DSL.md](docs/architecture/GENERATIVE-UI-DSL.md)) using Konoha's model router with progressive `contentDelta` streaming, glassmorphic tokens, per-type `list`/`table`/`button[action]` rendering across all 4 frameworks with Phosphor icons, and `KonohaGenerativeView` reserved-identifier fallback.

QA tools (Anbu-exclusive): `qa_codify` (flow JSON to Playwright spec), `qa_e2e_run` (capped runner, unique `run_id`).

Detectors and documents: `website_ai_detector` (also `konoha detect-ai`; 0 to 20 = Human-Built), `docs_ai_detector` (also `konoha detect-docs`), `document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `animation_export`, `get_resolved_task_dir`, `get_soul`, `web_search`.

aislop adds `aislop_scan`, `aislop_fix`, `aislop_why`. Search needs no second server: `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, and `code_remove` ship inside `konoha`.

<a id="ninja-specialist-team-9-agents"></a>

### Engineering team: 9 specialized agents

Handles isolate scope. Not a gimmick: each agent key maps to fixed tool permissions, read/write boundaries, and verification gates stored in `packages/domain/src/soul_seeds.ts` and `src/templates/agents.yaml`. Host clients pick the LLM; Konoha enforces role boundaries.

| Agent | Engineering Title | Day-to-Day Responsibilities | Boundaries & Verification Gates |
|:---:|:---|:---|:---|
| <img src="apps/web/static/ninjas/01_sannin_front.webp" height="64" alt="@sannin" /><br><code>@sannin</code> | Workflow Router & Orchestrator | Triages prompts, runs `check_readiness`, assigns one specialist per file or domain, drives Gate 1/2 pickers, and synthesizes evidence | Router-only (`SANNIN_ROUTER_ONLY_ERROR` on code execution); writes dispatch contracts in `contract.jsonl` and SQLite without editing source |
| <img src="apps/web/static/ninjas/02_genin_front.webp" height="64" alt="@genin" /><br><code>@genin</code> | Read-Only Codebase Explorer | Traces AST symbols, cross-file call graphs, and blast radius via `code_search`, `code_symbol`, `code_impact`, and bounded file reads | Strictly read-only (zero mutations); delivers verified `file:line` maps, caller graphs, and target test lists |
| <img src="apps/web/static/ninjas/05_chunin_front.webp" height="64" alt="@chunin" /><br><code>@chunin</code> | Technical Research & Docs Analyst | Audits primary vendor specs, pins exact dependency versions, checks breaking changes, and runs keyless `web_search` queries | External research only (redirects repo lookups to `@genin`); requires primary citations with URLs and flags unverified claims |
| <img src="apps/web/static/ninjas/06_jonin_front.webp" height="64" alt="@jonin" /><br><code>@jonin</code> | Frontend & UI Engineer | Builds data-driven UI components, responsive layouts, and accessible states across Next.js 16.3, SvelteKit, Nuxt 4.3, and Angular 20+ (Tailwind v4, Three.js/WebGL), plus maintenance skills | Consumes side-effect-free specs (`build_from_source`, `build_from_text`); must cover empty/loading/error states, pass framework build/check (`0` errors), and verify in browser |
| <img src="apps/web/static/ninjas/07_anbu_front.webp" height="64" alt="@anbu" /><br><code>@anbu</code> | Backend, Infrastructure & QA Engineer | Implements Node/Bun/Python/Go services, SQLite schemas/migrations, CI/CD, Docker/Helm, fixes root causes, and runs Playwright E2E (`qa_codify`, `qa_e2e_run`) | Escalates deep security audits/pentests to `@akatsuki`; rejects swallowed errors and requires failing-before/passing-after tests, build, and lint passes |
| <img src="apps/web/static/ninjas/08_tokubetsu_front.webp" height="64" alt="@tokubetsu-jonin" /><br><code>@tokubetsu-jonin</code> | Technical Writer & Document Engineer | Writes architecture specs, CLI/API docs, runbooks, and release notes; builds DOCX, PDF, XLSX, PPTX, SVG, Mermaid, and animated WebP deliverables | Verifies every path, flag, and command against live source; must pass `docs_ai_detector` (`HUMAN_WRITTEN`) and `test_docs_currency.ts` with zero invented claims |
| <img src="apps/web/static/ninjas/03_kage_front.webp" height="64" alt="@kage" /><br><code>@kage</code> | Principal Architect & Delivery Gatekeeper | Authors implementation plans (trade-offs, blast radius, rollback), runs the `@advisor` drift guard (`<= 8k tok/turn`, `0` when clean), and enforces final review | Refuses sign-off without executed test logs; requires `0` errors/warnings, `aislop 100/100`, and `>= 98%` confidence threshold before Gate 2 |
| <img src="apps/web/static/ninjas/09_akatsuki_front.webp" height="64" alt="@akatsuki" /><br><code>@akatsuki</code> | Application & Infrastructure Security Engineer | Performs host Blue-Team code, CVE, secret-leak, and hidden-error audits, plus opt-in Red-Team exploit checks in isolated `akatsuki-lab` containers (`lab.db`) | Blue-Team default; Red-Team runs fail closed without written authorization and never execute host exploits; requires `0` Critical/High findings and `0` hidden errors |
| <img src="apps/web/static/ninjas/04_yamanaka_front.webp" height="64" alt="@yamanaka" /><br><code>@yamanaka</code> | 2D Anime, Audio & 3D Pipeline Engineer | Renders layered 2D SVG/Canvas anime storyboards and MP4 clips with multi-speaker TTS/dubbing (`sai_audio_master`, `edge-tts`/`piper`, `audioLanguage`/`dubLanguage`), plus headless Forma 3D CAD/mesh synthesis (`forma-3d`, Three.js/Manifold-3D fallback, zero Blender) | Rejects non-manifold 3D meshes, blocky R6 rigs, and duplicate 2D frames; enforces watertight geometry (`0` non-manifold edges, `scoreSpec >= 80%`) or distinct layered 2D scenes (`experimental` `Beta` in `v2.2.*`) |

---

## 7. Configuration

### Supported coding clients: 8 clients

Paths below were exercised on Linux x64. The same registration and MCP handshake suites run on `windows-latest` and `macos-latest` in CI, where `%APPDATA%` and `~/Library/Application Support` take the place of `~/.config`.

| Client | MCP config path | Guardrail |
|:---|:---|:---|
| Antigravity | `~/.gemini/config/mcp_config.json` | `antigravity_tool_sanitize_hook.js` (DENY-3) |
| Cursor | `~/.cursor/mcp.json` | `cli-config.json` permissions + `hooks.json` |
| Claude | `~/.claude.json`, `~/.claude/` | `konoha-bash-guard.js` PreToolUse (`^Bash$`) |
| OpenCode | `~/.config/opencode/opencode.json` | `permission.mcp = 'allow'` + native rules |
| Command Code | `~/.commandcode/mcp.json` | `konoha-native-blocker-cc.js` PreToolUse |
| Codex | `~/.codex/config.toml` | `hooks.json` + `konoha-vault.rules` + TOML MCP registration |
| Pi (pi.dev) | `~/.pi/agent/mcp.json` | `konoha-blocker.ts` extension |
| OMP | `~/.omp/agent/mcp.json` | Runtime workflow contract with `auto_approve` |

RTK rules deploy alongside (`~/.cursor/rules/rtk.mdc`, `~/.claude/rules/rtk.md`, `~/.config/opencode/rules/rtk.md`, `~/.commandcode/rules/rtk.md`, `~/.codex/rules/rtk.md`, `~/.pi/agent/extensions/rtk.ts`, `~/.gemini/.../rules/rtk.md`, `~/.omp/agent/AGENTS.md`). If RTK cannot install on an offline host, init warns and continues. Konoha resolves the official [rtk-ai/rtk](https://github.com/rtk-ai/rtk) binary only, never the unrelated `rtk` crates.io package. No block.

### 7.1 What gets installed

`~/.konoha/` holds the runtime (`file_tools_mcp.js`, `server.js`, `migrate.js`, `vector_search.js`, `bridge/`, `konoha.db` with `agents`, `bridges`, `sdlc_tasks`, `persona_memories`, `memory_*`, and `code_*` tables). Client configs are appended, never clobbered; every write takes a timestamped backup (`konoha config backup --client=all`, `konoha config restore --client=<name>`). Skill mirror roots include `~/.agents/skills`, `~/.cursor/skills`, `~/.claude/skills`, `~/.omp/agent/skills`, and `~/.codex/skills`.

Read-only inspection (`konoha status`, `konoha doctor`, `konoha test`) tells you what actually landed; `konoha config backup` before any client switch is the cheap undo.

### 7.2 Bridge router and Web UI

- Bridge router on port `19999` (`127.0.0.1:19999`): one enabled bridge per request, `model` prefix `<bridge>-<model>`, no gateway-level retry and no gateway-level round-robin. The optional `antigravity-extension` record targets `127.0.0.1:1313` and stays disabled until `konoha bridge enable`; automated VSIX installation and directory sync into `~/.antigravity-ide/extensions/andycungkrinx91.konoha-bridge-master-universal/` were retired in `v2.2.1` (Konoha only prunes stale legacy registry entries). Bridges start empty; add with `konoha bridge create`. Reference: [docs/LLM-BRIDGE-GATEWAY.md](docs/LLM-BRIDGE-GATEWAY.md).
- Web UI on port `1404` (`konoha ui start`): dashboard, `/vault` (Zero-Leakage Credentials Vault with passphrase lock, policy rules, redacted audit log, and global SSE HITL approval banner), tasks, persona, savings (`—` until measured), skills registry with vector-chunk inspector, detector page, docs with drift banner, doctor with 3D-toolchain readiness, and live browser sessions. Guide: [docs/SETUP-WEB-UI.md](docs/SETUP-WEB-UI.md).
- Telegram: one-way completion notifications plus two-way remote prompting (`/run`, `/session`, `/status`, `/savings`, per-agent dispatch). Setup: [docs/TELEGRAM_INTEGRATION_GUIDE.md](docs/TELEGRAM_INTEGRATION_GUIDE.md).
- SearXNG zero-API-key search for Chunin: [docs/SETUP-SEARXNG.md](docs/SETUP-SEARXNG.md).

### 7.3 Guardrails

Always-on Tier A secret guardrails run across all 8 supported clients (including Codex `hooks.json` + `konoha-vault.rules`, Cursor `hooks.json`, Claude/Command Code `PreToolUse`, Antigravity, OpenCode plugin, Pi, and OMP), blocking raw reads of `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, `~/.konoha/.vault_*`, and `~/.konoha/konoha.db` even outside `/konoha` sessions. Inside Konoha sessions, hooks also block destructive shell (`rm -rf /`, `mkfs`, `dd of=/dev/...`, `DROP DATABASE`), destructive git (`reset --hard`, `push --force`, `clean -f`), and bare `cat`/`grep`/`find` read-bypass (retry with `rtk <command>` or Konoha MCP tools). Depth circuit breaker trips at 7 slop-remediation cycles.

---

## 8. Everyday commands

| You want | Command |
|:---|:---|
| Check the install | `konoha status` · `konoha doctor` · `konoha test` |
| Browse, search, and import skills | `konoha skill list` · `konoha skill search <query>` · `konoha skill import <path\|url> [name]` |
| Inspect a running task | `konoha task list` · `konoha task show <id>` · `konoha task slop <id>` |
| See measured savings | `konoha savings` |
| Query or fix the knowledge brain | `konoha data memory` · `konoha data search <q>` · `konoha data maintain` |
| Rebuild vectors | `konoha embed` (`--rebuild-embeddings` implied) |
| Back up or restore client configs | `konoha config backup --client=all` · `konoha config restore --client=<n>` |
| Manage encrypted credentials | `konoha vault` (TUI) · `konoha vault list\|add\|view\|delete\|import\|audit` |
| Open the Web UI | `konoha ui start` → `http://127.0.0.1:1404/` (`/vault` for secrets) |
| Run QA with a visible window | `qa_e2e_run({ project_path, headed: true })` |
| Upgrade | `konoha upgrade` |
| Reclaim disk | `konoha clean` |

Full reference with every flag: [docs/MANUAL.md (Section 5)](docs/MANUAL.md) · [docs/architecture/CANONICAL-CLI.md](docs/architecture/CANONICAL-CLI.md).

Breaking changes since v2.1.17: direct specialist tools replace `delegate_to_<agent>` wrappers; 27 legacy CLI aliases removed (canonical `konoha task|data|skill|agent|status` enforced); `konoha data prune` deletes immediately with no auto-backup. Full list in [CHANGELOG.md](CHANGELOG.md).

`konoha embed` rebuilds vector embeddings (embed implies `--rebuild-embeddings`); `konoha reinstall` wipes and replaces configuration (reinstall implies `--force`).

---

## 9. Documentation

Single entry point: [docs/README.md](docs/README.md) (one topic, one source of truth; `docs/archive/` is frozen history).

| Start here if you… | Read |
|:---|:---|
| Are installing or upgrading | [Operator's Manual](docs/MANUAL.md) ([PDF](docs/MANUAL.pdf)) · [CLI setup](docs/SETUP-CLI.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) |
| Want the architecture | [System Architecture](docs/ARCHITECTURE.md) · [Scope & tiers](docs/architecture/SCOPE.md) · [Capability map](docs/architecture/CAPABILITY-MAP.md) · [Workflow diagrams](docs/ALL-WORKFLOW-DIAGRAMS.md) |
| Care about context cost | [Token Baseline](docs/architecture/TOKEN-BASELINE.md) · [Token Savings Benchmark](docs/BENCHMARK.md) |
| Ship frontend or QA | [QA Automation](docs/QA-AUTOMATION.md) · [QA Checklist](docs/QA-TEST-CHECKLIST.md) |
| Audit security | [Security Architecture](docs/SECURITY.md) · newest external audit [2.2.23 (2026-11-17)](docs/SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md) |
| Configure a client | [Web UI](docs/SETUP-WEB-UI.md) · [IDE](docs/SETUP-IDE.md) · [Cursor](docs/SETUP-CURSOR.md) · [MCP clients](docs/SETUP-MCP-CLIENTS.md) |
| Run it headless | [VPS install](docs/VPS-INSTALL.md) · [Bridge gateway](docs/LLM-BRIDGE-GATEWAY.md) · [SearXNG](docs/SETUP-SEARXNG.md) |
| Add your own skills | [Adding Skills](docs/ADDING-SKILLS.md) |

---

## 10. Contributing

Issues and pull requests are welcome at [github.com/andycungkrinx91/konoha](https://github.com/andycungkrinx91/konoha).

Run the narrowest check that exercises your change, then the three local cross-platform environments before handing over:

1. **Linux**: `pnpm test:sandbox [-- --shard=I/N]` (Debian clean-room container) plus `pnpm ci:act` / `pnpm ci:act:shard` (Ubuntu `act` workflow).
2. **Windows**: `docker/windows-vm/oem/run-ci.cmd [-Shard I/N]` / `retest.cmd` inside `dockur/windows`.
3. **macOS**: `KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox [-- --shard=I/N]` via [Apple's `container`](https://github.com/apple/container), plus `macos-latest` or the native replay in [docs/CI.md](docs/CI.md).

Per-change checks are `rtk node tests/<suite>.ts` for one suite and `pnpm test` for the whole set; the harness and its sharding rules are documented in [docs/CI.md](docs/CI.md).

---

## 11. Support, credits, license

If Konoha saves you meaningful context or time, consider supporting development:

<p align="center">
  <a href="https://saweria.co/andycungkrinx">
    <img src="https://img.shields.io/badge/Sponsor%20%2F%20Donate-Saweria-orange?style=for-the-badge&logo=buymeacoffee&logoColor=white" alt="Donate via Saweria">
  </a>
</p>

**Credits**

Konoha separates built-in skill packs authored for this repository from upstream community packs, tools, and security references so every maintainer keeps clear attribution. Pinned SHAs and license parity are tracked in `scripts/upstream_skills_manifest.json` and checked offline by `scripts/check_upstream_skills.ts`:

- **Konoha-authored skill packs (`MIT`, Andy Setiyawan):** the shipped `konoha` runtime skill (`src/templates/skills/konoha/`), maintainer-only `konoha-maintenance` (`.agents/dev-skills/konoha-maintenance/`), the 9 specialist role packs (`sannin-skill`, `genin-skill`, `kage-skill`, `chunin-skill`, `jonin-skill`, `anbu-skill`, `tokubetsu-jonin-skill`, `akatsuki-skill`, `yamanaka-skill` under `src/templates/skills/`), and the 7 Svelte 5 / Threlte v8 skills (`.agents/skills/threlte-*`).
- **CLI, quality gate, and headless 3D tooling:**
  - [RTK](https://github.com/rtk-ai/rtk) (`Apache-2.0`): CLI output compaction proxy.
  - [aislop](https://github.com/scanaislop/aislop) (`MIT`) by Kenny Olawuwo (`heavykenny`): static code-quality and AI-slop scanner used in the delivery pre-gate.
  - [forma (`forma-3d`)](https://github.com/wrong-nebula/forma) (external copyleft engine; exact upstream license recorded in [docs/SECURITY.md](docs/SECURITY.md#126-release-time-dependency-audit)) by `wrong-nebula`: pure-Rust headless 3D B-rep/polyhedral modeling CLI and MCP server invoked out-of-process as Yamanaka's Stage-1 geometry engine (not bundled in `konoha-mcp`, zero Blender dependency).
- **Design inspiration (no code reused):**
  - [dzhng/deep-research](https://github.com/dzhng/deep-research) (`MIT`) by David Zhang (`dzhng`): breadth/depth deep-research loop behind `src/mcp/chunin_research_loop.ts` (re-implemented in TypeScript with gap steering, URL canonicalization, and cited reports; no upstream code copied).
  - [OpenUI (`thesysdev/openui`)](https://github.com/thesysdev/openui) (`MIT`) by Thesys Inc.: streaming generative-UI concept behind opt-in `kui-1` in `src/mcp/generative_ui/` (Konoha NDJSON/Zod DSL and 4-framework renderers; no OpenUI package, code, or gateway used).
- **Bundled & adapted community skill packs:**
  - [miqdadbadjuber/anti-slop](https://github.com/miqdadbadjuber/anti-slop) (`MIT`, bundled header `v3.2.24` / `3005235`, manifest pin `6437589dbe16b664f2f4e09ec93d66ab3452b3b5`) by Miqdad Badjuber: 6 filter skills (`antislop`, `antislop-code`, `antislop-copywriting`, `antislop-human`, `antislop-layoutmobile`, `antislop-ui`) bundled across template and `@kage` review trees.
  - [taste-skill](https://github.com/Leonxlnx/taste-skill) (`MIT`, pinned `v2.1.5` / `12af471`) by Leon Lin: visual design directives for `@jonin` builds (`jonin-skill/references/taste-skill-frontend-expert.md`).
  - [i-have-adhd](https://github.com/ayghri/i-have-adhd) (`MIT`, pinned `1ecea19`) by Ayoub Ghriss (`ayghri`): action-first output shaping embedded across `@genin`, `@chunin`, `@jonin`, `@anbu`, `@tokubetsu-jonin`, and `@akatsuki`.
  - [vibes-plug](https://github.com/roedyrustam/vibes-plug) (`MIT`) by Roedy Rustam (`vibes-plug-swarm`): developer, cloud, orchestration, research, and security skill references across 7 specialist trees.
  - [Claude Skills (`Jeffallan/claude-skills`)](https://github.com/Jeffallan/claude-skills) (`MIT`) by `Jeffallan`: DevOps, Laravel, and WordPress guides (`devops-engineer`, `laravel-specialist`, `wordpress-pro` in `anbu-skill`).
  - [OrchestKit](https://github.com/yonatangross/orchestkit) (`MIT`) by Yonatan (`yonatangross`): distributed systems patterns (`distributed-systems` in `anbu-skill`).
  - [vibeship-spawner-skills](https://github.com/vibeforge1111/vibeship-spawner-skills) (`Apache-2.0`) by `vibeforge1111`: LLM prompt engineering reference (`prompt-engineer` in `anbu-skill`).
  - [DevOps-Security-Agent-Skills](https://github.com/BagelHole/DevOps-Security-Agent-Skills) (`MIT`) by `BagelHole` (`devops-skills`): Prometheus & Grafana observability guide (`prometheus-grafana` in `anbu-skill`).
  - [wshobson/agents](https://github.com/wshobson/agents) (`MIT`) by Seth Hobson (`wshobson`): Helm chart scaffolding reference and validation assets (`helm-chart-scaffolding` in `anbu-skill`).
  - [magento2-agent-skills](https://github.com/maxnorm/magento2-agent-skills) (`MIT`) by `maxnorm`: Magento 2 module guide (`magento-module-developer` in `anbu-skill`).
  - [Everything Claude Code (`ECC`)](https://github.com/affaan-m/ECC) (`MIT`) by Affaan Mustafa (`affaan-m`): React patterns and testing references (`react-patterns`, `react-testing` in `jonin-skill`).
  - [vercel-labs/agent-skills (`react-best-practices`)](https://github.com/vercel-labs/agent-skills) (`MIT` declared in `README.md` and `SKILL.md` frontmatter; no root `LICENSE` file in repo, so no further copying pending explicit `LICENSE`, pinned `18e8440f8e9eebe072fe1617bf19af957e942a97`, `2026-12-11T12:33:57Z`) by Vercel Engineering: existing adapted React 18/19 and Next.js performance rules (`react-performance` in `jonin-skill`).
  - [szilu/ux-designer-skill](https://github.com/szilu/ux-designer-skill) (`MIT`, pinned `342ccb82d01fed36905f8083e97d1f690188acdc`, `2026-11-15T19:35:24Z`) by `Copyright (c) 2026 Szilárd Hajba`: selectively adapted UX workflow reference (`ux-designer-workflow` in `jonin-skill`).
  - [antfu/skills](https://github.com/antfu/skills) (`MIT`) by Anthony Fu: generated Nuxt (`nuxt/nuxt`) and Vite (`vitejs/vite`) guides (`nuxt`, `vite` in `jonin-skill`).
  - [Angular Developer Skill (`angular/angular`)](https://github.com/angular/angular) (`MIT`) by Google LLC: Angular component, signal, and routing guidelines (`angular-developer` in `jonin-skill`).
  - [ejirocodes/agent-skills](https://github.com/ejirocodes/agent-skills) (`MIT`) by Ejiro Asiuwhu (`ejirocodes`): Svelte 5 runes and SvelteKit practices (`svelte5-best-practices` in `jonin-skill`).
  - [jezweb/claude-skills](https://github.com/jezweb/claude-skills) (`MIT`) by Jeremy Dawes (`jezweb`): Tailwind CSS v4 theming patterns (`tailwind-v4-shadcn` in `jonin-skill`).
  - [frankxai/awesome-motion-design-agent-skills (`motion-director`)](https://github.com/frankxai/awesome-motion-design-agent-skills) (`CC0-1.0`, pinned `f34fb2581199634686df6df53e3093fc92f53b95`, `2026-12-07T19:31:10Z`) by `frankxai`: selectively adapted motion direction and storyboarding guidance (`motion-direction-and-storyboarding` in `yamanaka-skill`).
  - [iart-ai/motion-design-skills](https://github.com/iart-ai/motion-design-skills) (`MIT`, pinned `1af52293e16d104cf95e2f56f8b13b73a1e5d476`, `2026-12-08T16:11:09Z`) by `Copyright (c) 2026 iart.ai`: selectively adapted motion design timing, color, and composition guidance (`motion-direction-and-storyboarding` in `yamanaka-skill`).
  - [cc-skills](https://github.com/samber/cc-skills) (`MIT`) by Samuel Berthe (`samber`): technical article authoring SOP (`technical-article-writer` in `tokubetsu-jonin-skill`).
  - [riekelt/technical-writer](https://github.com/riekelt/technical-writer) (`MIT`, pinned `d6c17be81adad54ee9b0fc90af54e3817846011d`, `2026-12-01T06:15:49Z`) by `Copyright (c) 2026 riekelt`: selectively adapted engineering writing, editing, runbook, and postmortem guidance (`professional-writing-and-editing` in `tokubetsu-jonin-skill`).
  - [anthropics/skills](https://github.com/anthropics/skills) (`Apache-2.0` per-skill `LICENSE.txt`; repo has no root `LICENSE`, pinned `c82f95bc9d46711013adb11f692bcd915f559ce0`, `2026-12-04T17:28:56Z`) by Anthropic: `docx`, `pdf`, `pptx`, and `xlsx` reference guides and helper scripts (`tokubetsu-jonin-skill`), selectively adapted `skills/frontend-design` (`ux-designer-workflow` in `jonin-skill`), and selectively adapted `skills/internal-comms` (`professional-writing-and-editing` in `tokubetsu-jonin-skill`). `skills/doc-coauthoring` is NOT adapted because its per-skill `LICENSE.txt` returned HTTP 404.
  - [willem4130/claude-code-skills](https://github.com/willem4130/claude-code-skills) (`MIT`) by `willem4130`: presentation brand design templates (`elite-powerpoint-designer` in `tokubetsu-jonin-skill`).
  - [magnus919/agent-skills](https://github.com/magnus919/agent-skills) (`MIT`, pinned `61f5575c8b8b5958ea8347d93887aee7125a292b`, `2026-12-17T13:14:23Z`) by `Copyright (c) 2026 Magnus Hedemark`: selectively adapted `software-architecture`, `software-architecture-analysis`, and `adr-authoring` practices (`architecture-analysis-and-adr` in `kage-skill`).
  - [drawio-skill](https://github.com/Agents365-ai/drawio-skill) (`MIT`) by `Agents365-ai`, [drawio-mcp](https://github.com/jgraph/drawio-mcp) (`Apache-2.0`) by `jgraph`, and [lobe-icons](https://github.com/lobehub/lobe-icons) (`MIT`) by `lobehub`: Draw.io authoring, official shape search index, and icon sets (`drawio-skill` in `kage-skill`).
  - [mattpocock/skills](https://github.com/mattpocock/skills) (`MIT`) by Matt Pocock: module-deepening architecture review (`improve-codebase-architecture` in `kage-skill`).
  - [Diátaxis](https://diataxis.fr/): technical documentation structure framework guiding `documentation-writer` (`tokubetsu-jonin-skill`).
- **Security & `skills.sh` methodology packs (`@akatsuki`):**
  - [elementalsouls/Claude-BugHunter](https://github.com/elementalsouls/Claude-BugHunter) (`CC-BY-4.0` content / `MIT` code, pinned `08e7a233aef636d778555076f339270dd8f86928`) by Sachin Sharma (`elementalsouls`): 14 curated red-team audit domains adapted for isolated `akatsuki-lab` local/dev/staging scope (external targeting, OSINT, CAPTCHA-bypass, and installer scripts excluded).
  - [j4flmao/agent-skills](https://github.com/j4flmao/agent-skills) (`MIT`, pinned `bee4cfce58544ee4cb602cd12a4be61ee8956886`, `2026-11-17`) by `Copyright (c) 2026 j4flmao`: selectively adapted defensive threat-intelligence workflow (`blue-team-operations` in `akatsuki-skill`).
  - [Anthropic-Cybersecurity-Skills](https://github.com/mukul975/Anthropic-Cybersecurity-Skills) (`Apache-2.0`) by Mahipal (`mukul975`): MITRE ATT&CK / NIST CSF / ATLAS / D3FEND reference catalog (`anthropic-cybersecurity-skills` and opt-in `akatsuki-cyber-pack`, excluded from the npm tarball).
  - Referenced `skills.sh` security methodology sources (`akatsuki-skill` blue-team/tool citations, unbundled outside `konoha-mcp`; exact upstream license expressions recorded in [docs/SECURITY.md](docs/SECURITY.md#126-release-time-dependency-audit)): [SecOpsAgentKit](https://github.com/AgentSecOps/SecOpsAgentKit), [TerminalSkills](https://github.com/TerminalSkills/skills) (`Apache-2.0`), [trailofbits/skills-curated](https://github.com/trailofbits/skills-curated), [Threatswarm](https://github.com/mukul975/Threatswarm) (`MIT`, Mahipal `mukul975`), [agent-skills-hub](https://github.com/agent-skills-hub/agent-skills-hub) (`MIT`), plus [crtvrffnrt/skills](https://github.com/crtvrffnrt/skills) and [vchirrav-eng/product-security-ai-skills](https://github.com/vchirrav-eng/product-security-ai-skills) (methodology references without a declared upstream license file).
- **Reviewed & explicitly NOT bundled / NOT adapted:** `anthropics/skills` (`skills/doc-coauthoring`, because per-skill `LICENSE.txt` returned HTTP 404), `remotion-dev/skills`, `aeondave/malskill`, `unitoneai/securityskills`, `hardw00t/ai-security-arsenal`, `C-Jeril/framer-motion-skills`, `borghei/claude-skills`, and `trailofbits/skills`.
- **Research subjects (reference-only; NOT bundled, NOT adapted, NOT integrated; Issues #91 and #93 Blue-Team defensive dossiers):**
  - [usestrix/strix](https://github.com/usestrix/strix) (`Apache-2.0`, pinned `1435efc26a73d0fcf7f8f2e572c610980716d71d`, `2026-12-24T17:42:39Z`): statically audited reference-only research subject for `akatsuki-skill/blue-team/autonomous-pentester-defense` and `akatsuki-skill/blue-team/strix-defense`.
  - [BaaRai/ARTEX](https://github.com/BaaRai/ARTEX) (strictly reference-only, pinned `389ee96bd42d27d3b9ce2ace51028809eb23c1e0`, `2026-12-25T21:55:46Z`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`): statically audited reference-only research subject for `akatsuki-skill/blue-team/autonomous-pentester-defense` and `akatsuki-skill/blue-team/artex-defense` (zero code, prompts, or text copied).
  - [KeygraphHQ/shannon](https://github.com/KeygraphHQ/shannon) (strictly reference-only, pinned `3bee258345c4cb22fab4f74dab96a68a84b04847`, `2026-12-21T06:46:00Z`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`): statically audited reference-only research subject for `akatsuki-skill/blue-team/autonomous-pentester-defense` and `akatsuki-skill/blue-team/shannon-defense` (zero code, prompts, or text copied).
  - [GreyDGL/PentestGPT](https://github.com/GreyDGL/PentestGPT) (`MIT`, pinned `d3174834b526c8a94d1bf8517380cc3daa9a45bf`, `2026-12-24T04:14:24Z`): statically audited reference-only research subject for `akatsuki-skill/blue-team/autonomous-pentester-defense` and `akatsuki-skill/blue-team/pentestgpt-defense`.
  - [vxcontrol/pentagi](https://github.com/vxcontrol/pentagi) (`MIT`, also ships `EULA.md` and `NOTICE`, pinned `bfe9bf15a5748c71d265cad6c1ef8eab293ce98b`, `2026-12-05T15:16:54Z`): statically audited reference-only research subject for `akatsuki-skill/blue-team/autonomous-pentester-defense` and `akatsuki-skill/blue-team/pentagi-defense`.

**License**

Konoha is licensed under the MIT License. See LICENSE and NOTICE.

You are free to use, modify, and distribute konoha, including in commercial and proprietary products, provided the copyright notice and permission notice in LICENSE are retained.

Versions up to v2.2.19 and v2.2.26+ onward are licensed under MIT. Prior releases v2.2.20 through v2.2.25 were released under the Apache License 2.0 and remain available under Apache-2.0.
