<p align="center">
  <img src="assets/konoha_logo_kyubi.webp" alt="Konoha Logo" width="280">
</p>
<p align="center">
  <a href="https://github.com/andycungkrinx91/konoha/stargazers"><img src="https://img.shields.io/github/stars/andycungkrinx91/konoha?style=for-the-badge&logo=github&logoColor=white&label=Stars&color=ffd33d" alt="GitHub stars"></a>
  <a href="https://www.npmjs.com/package/konoha-mcp"><img src="https://img.shields.io/npm/dt/konoha-mcp?style=for-the-badge&logo=npm&logoColor=white&label=Downloads&color=cb3837" alt="npm total downloads"></a>
  <a href="https://github.com/andycungkrinx91/konoha/forks"><img src="https://img.shields.io/github/forks/andycungkrinx91/konoha?style=for-the-badge&logo=github&logoColor=white&label=Forks&color=8250df" alt="GitHub forks"></a>
  <a href="https://github.com/andycungkrinx91/konoha/issues"><img src="https://img.shields.io/github/issues/andycungkrinx91/konoha?style=for-the-badge&logo=github&logoColor=white&label=Issues%20Open&color=e11d48" alt="Open issues"></a>
  <a href="https://github.com/andycungkrinx91/konoha/issues?q=is%3Aissue%20is%3Aclosed"><img src="https://img.shields.io/github/issues-closed/andycungkrinx91/konoha?style=for-the-badge&logo=github&logoColor=white&label=Issues%20Closed&color=16a34a" alt="Closed issues"></a>
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Release-v2.2.45-blue.svg?style=for-the-badge&logo=git&logoColor=white" alt="Release v2.2.45"></a>
  <a href="https://github.com/andycungkrinx91/konoha/actions/workflows/cross-platform.yml"><img src="https://img.shields.io/github/actions/workflow/status/andycungkrinx91/konoha/cross-platform.yml?branch=master&label=cross-platform%20CI&style=for-the-badge&logo=githubactions&logoColor=white" alt="Cross-platform CI on master"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" alt="License: MIT"></a>
  <a href="docs/SETUP-CLI.md"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2024.0.0-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js >= 24.0.0"></a>
</p>

<p align="center">
  <a href="#mcp-tools-61-canonical"><img src="https://img.shields.io/badge/MCP%20Tools-61%20Canonical-10b981?style=for-the-badge&logo=modelcontextprotocol&logoColor=white" alt="61 canonical MCP tools"></a>
  <a href="#engineering-team-9-specialized-agents"><img src="https://img.shields.io/badge/Agents-9%20Specialists-8b5cf6?style=for-the-badge&logo=langgraph&logoColor=white" alt="9 specialist engineering agents"></a>
  <a href="#supported-coding-clients-8-clients"><img src="https://img.shields.io/badge/Clients-8%20Supported-0284c7?style=for-the-badge&logo=githubcopilot&logoColor=white" alt="8 supported clients"></a>
  <a href="docs/BENCHMARK.md"><img src="https://img.shields.io/badge/Retrieval%20Savings-60--90%25%20bounded-9ece6a?style=for-the-badge&logo=speedtest&logoColor=white" alt="60-90 percent bounded retrieval savings"></a>
</p>

<p align="center">
  <b>Jump to:</b>
  <a href="#1-what-konoha-is">What it is</a> ·
  <a href="#2-what-konoha-can-do">Capabilities</a> ·
  <a href="#3-the-specialist-team">9 agents</a> ·
  <a href="#4-how-konoha-works">How it works</a> ·
  <a href="#5-supported-clients-and-quick-start">Quick start</a> ·
  <a href="#6-capability-guides-and-example-workflows">Guides</a> ·
  <a href="#7-quality-reliability-and-security">Quality &amp; security</a> ·
  <a href="#8-documentation-community-and-contribution">Docs &amp; credits</a>
</p>

---

## 1. What Konoha is

**Konoha** is a local-first **autonomous multi-agent MCP tools orchestrator**. It connects **8 AI coding clients** to **9 specialized agents**, **61 canonical MCP tools**, a **local SQLite FTS5 + code-intelligence index**, a **LangGraph.js state-machine orchestrator**, and **Gate 1 / Gate 2 human approval gates**.

**Does Konoha replace your AI coding assistant?** No. Konoha is not an AI model and not a chat app. You keep using your existing coding assistant (Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, or OMP). Konoha runs locally on your machine and connects over the **Model Context Protocol (MCP)**.

Without structured local tools, coding assistants read whole files, lose project conventions across sessions, and edit code without verifying builds or tests. Konoha replaces guesswork with bounded file reads, symbol-level code search, lazy specialist skill loading, explicit human checkpoints, and verified build and test evidence.

---

## 2. What Konoha can do

Konoha covers six day-to-day engineering and delivery domains from one unified local MCP server:

| Domain | What Konoha provides | Representative tools & entry points |
|:---|:---|:---|
| **Software engineering & code intelligence** | Bounded file reads, Tree-sitter WASM symbol indexing, SQLite FTS5 + local vector hybrid search, caller/impact tracing, and multi-stack frontend/backend implementation. | `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `read_file_head`, `read_file_range`, `token_efficient_grep` |
| **Project knowledge, skills, research & docs** | Local SQLite FTS5 skill registry with lazy retrieval, persistent project and persona memory, keyless multi-engine web research, and verified technical writing. | `find_skill`, `get_skill`, `use_skills`, `save_project_context`, `query_project_memory`, `web_search`, `docs_ai_detector` |
| **Planning, orchestration, gates & QA** | LangGraph.js task state machine, `@sannin` routing, `@kage` planning and `@advisor` drift checks, Gate 1 plan approval, Gate 2 delivery approval, and visible Playwright E2E checks. | `sannin`, `kage`, `report_from_agent`, `get_task_evidence`, `check_readiness`, `qa_codify`, `qa_e2e_run`, `anti_slop` |
| **Office documents, presentations & diagrams** | Local publication-grade DOCX, PDF, XLSX, PPTX, Draw.io/Mermaid diagrams, and animated WebP flow generation. | `document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `diagram_export`, `animation_export` |
| **Creative media & 3D studio (`Beta`)** | Layered 2D anime storyboards with TTS audio (`edge-tts` / `piper`) and headless Forma 3D CAD/mesh synthesis with Three.js/Manifold fallback (zero Blender). | `yamanaka`, Web UI `/yamanaka` and `/3d/maker` |
| **Defensive security, CVE intelligence & credential vault** | Fail-closed credential redaction, local encrypted credential vault, read-only `@akatsuki` Blue Mode reviews, optional local CVE intelligence database, and isolated Red Mode lab. | `vault_list`, `vault_run`, `cve_lookup`, `akatsuki`, `konoha leak-check`, `konoha cve`, `konoha vault` |

---

## 3. The specialist team

<a id="engineering-team-9-specialized-agents"></a>
<a id="ninja-specialist-team-9-agents"></a>

Konoha organizes work across **9 specialist agents** with explicit tool permissions and role boundaries stored in `packages/domain/src/soul_seeds.ts` and `src/templates/agents.yaml`. Your coding client chooses the underlying AI model; Konoha enforces each role's scope.

| Agent | Role | Everyday tasks | Safety boundaries |
|:---:|:---|:---|:---|
| <img src="apps/web/static/ninjas/01_sannin_front.webp" height="64" alt="@sannin" /><br><code>@sannin</code> | Workflow Router | Triages requests, assigns specialists, drives Gate 1 and Gate 2 pickers, and compiles final evidence. | Router-only (`SANNIN_ROUTER_ONLY_ERROR` on code execution); never edits source files. |
| <img src="apps/web/static/ninjas/02_genin_front.webp" height="64" alt="@genin" /><br><code>@genin</code> | Codebase Explorer | Finds symbols, callers, and blast radius using local code search and bounded file reads. | Strictly read-only; delivers verified `file:line` maps with zero file edits. |
| <img src="apps/web/static/ninjas/05_chunin_front.webp" height="64" alt="@chunin" /><br><code>@chunin</code> | Research Analyst | Checks vendor docs, dependency versions, breaking changes, and keyless `web_search` results. | External research only; cites primary URLs and marks unverified claims. |
| <img src="apps/web/static/ninjas/06_jonin_front.webp" height="64" alt="@jonin" /><br><code>@jonin</code> | Frontend Engineer | Builds responsive UI components and states across Next.js 16.3, SvelteKit, Nuxt 4.3, and Angular 20+ (Tailwind v4). | Covers loading, empty, and error states; verifies builds and browser checks. |
| <img src="apps/web/static/ninjas/07_anbu_front.webp" height="64" alt="@anbu" /><br><code>@anbu</code> | Backend & QA Engineer | Builds APIs, SQLite migrations, Docker/CI pipelines, bug fixes, and Playwright E2E checks (`qa_codify`, `qa_e2e_run`). | Escalates security audits to `@akatsuki`; rejects hidden errors and unverified fixes. |
| <img src="apps/web/static/ninjas/08_tokubetsu_front.webp" height="64" alt="@tokubetsu-jonin" /><br><code>@tokubetsu-jonin</code> | Technical Writer | Writes user docs, runbooks, release notes, and office files (DOCX, PDF, XLSX, PPTX, SVG, animated WebP). | Verifies paths and commands against live code; passes `docs_ai_detector` (`NO_PATTERN_FLAGS`, local heuristic only; not authorship proof). |
| <img src="apps/web/static/ninjas/03_kage_front.webp" height="64" alt="@kage" /><br><code>@kage</code> | Principal Architect | Plans architecture changes, runs the `@advisor` drift guard, and enforces the final delivery review. | Blocks sign-off without real test logs, `aislop 100/100`, and `>= 98%` review confidence. |
| <img src="apps/web/static/ninjas/09_akatsuki_front.webp" height="64" alt="@akatsuki" /><br><code>@akatsuki</code> | Security Engineer | Runs Blue Mode code, CVE (`cve_lookup`), secret-leak, and PQC readiness audits; optional Red Mode runs only in isolated `akatsuki-lab`. | Blue Mode default; Red Mode requires written authorization and never touches production hosts. |
| <img src="apps/web/static/ninjas/04_yamanaka_front.webp" height="64" alt="@yamanaka" /><br><code>@yamanaka</code> | 2D & 3D Studio Engineer | Creates layered 2D anime storyboards with TTS audio (`edge-tts`/`piper`) and headless Forma 3D CAD/mesh assets (zero Blender). | Checks watertight 3D meshes (`0` non-manifold edges) or distinct 2D scenes (`experimental` `Beta`). |

### Subagent routing

- `@sannin` task triage, dispatch, and final synthesis. `@genin` read-only codebase exploration. `@kage` architecture planning, drift guard, and delivery review.
- `@chunin` primary-source technical research. `@jonin` frontend UI engineering (SvelteKit, Next.js 16.3, Nuxt 4.3, Angular 20+; Tailwind v4). `@anbu` backend APIs, DevOps, and Playwright E2E QA.
- `@tokubetsu-jonin` documentation and office artifacts. `@akatsuki` defensive security review and CVE triage by default, isolated red-team verification only when authorized. `@yamanaka` 2D anime/TTS audio (`sai_audio_master`) and headless Forma 3D CAD/mesh asset pipelines (Three.js/Manifold fallback, zero Blender).

File-based IPC (`prompt.md` / `delegate.md` / `result.md`) is retired; dispatch rejects task references to those files.

---

## 4. How Konoha works

When you ask for a non-trivial change, Konoha runs a deterministic LangGraph.js pipeline and pauses twice for explicit human approval:

```text
You:  The /login page flashes white before the theme loads.
      Fix it, and prove it with a test.
```

1. **Triage (`@sannin`)**: Classifies the task, creates a task record in SQLite, and selects the required specialists.
2. **Explore (`@genin`)**: Searches symbols and reads bounded line ranges read-only, returning verified `file:line` maps.
3. **Plan (`@kage`)**: Drafts an execution plan naming target files, risks, and test commands, with lazy skill loading via `find_skill` / `get_skill`.
4. **Human Gate 1**: Execution pauses. You approve the plan, request revisions, or stop before any source file changes.
5. **Execute (`@jonin` / `@anbu` / `@tokubetsu-jonin` / `@akatsuki` / `@yamanaka`)**: Edits only approved files, runs real builds/linters/tests, and logs structured evidence via `report_from_agent`.
6. **Review (`@kage`)**: Checks live test output, `aislop` `100/100`, and the `>= 98%` delivery confidence bar.
7. **Human Gate 2**: You accept delivery or trigger a bounded fix loop (7 iterations max).

<img src="assets/konoha-orchestration-flow.webp" alt="Konoha orchestrator task artifact flow: user prompt into the LangGraph.js StateGraph orchestrator, six dispatch steps with Konoha skill lookups and native code search, the Akatsuki security gate, and the final response" width="100%">

<details>
<summary><b>Architecture details: 61 canonical MCP tools, support tiers, and Mermaid diagrams</b></summary>

<a id="mcp-tools-61-canonical"></a>

#### MCP tools: 61 canonical

`src/mcp_tool_manifest.json` lists 61 entries: 61 canonical tools (with zero deprecated aliases).
The unified `konoha` server exposes 61 canonical tools over MCP, including the eight `code_*` code-intelligence tools (`code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, `code_remove`), the two zero-leakage credential vault tools (`vault_list`, `vault_run`), and the native local CVE lookup tool (`cve_lookup`).

- **Orchestration and specialists**: `sannin`, `kage`, `jonin`, `anbu`, `chunin`, `tokubetsu_jonin`, `genin`, `akatsuki`, `yamanaka`, `akatsuki_init`, `report_from_agent`, `get_task_evidence`, `get_slop_findings`, `check_readiness`, `anti_slop`.
- **Skills and memory**: `find_skill`, `get_skill`, `use_skills` (single `<= 8,000 B`, multi `<= 4,800 B` total), `list_skills`, `optimize_report`, `migrate_skills`, `get_project_context`, `save_project_context`, `query_project_memory`, `save_persona_memory`, `query_persona_memory`, `list_persona_memories`, `delete_persona_memory`.
- **Bounded file I/O**: `read_file_head` (150-line cap), `read_file_range` (250-line cap), `file_info`, `token_efficient_grep` (20-match default, 50 hard cap), `get_file_structure`, `find_files_clean`.
- **Code intelligence**: `code_index`, `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, `code_remove` (Tree-sitter WASM AST, SQLite FTS5, hybrid Granite/MiniLM vectors, optional root-anchored LSP).
- **UI, QA, documents, vault, CVE, and utilities**: `build_from_source`, `build_from_text`, `qa_codify`, `qa_e2e_run`, `website_ai_detector`, `docs_ai_detector`, `document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `diagram_export`, `animation_export`, `vault_list`, `vault_run`, `cve_lookup`, `get_resolved_task_dir`, `get_soul`, `web_search`.
- **Companion quality gate**: `aislop` adds `aislop_scan`, `aislop_fix`, and `aislop_why` (Konoha maintenance runs `aislop_scan` / `npx aislop scan` in scan-only mode).

#### Support tiers

- **`core`**: Ships on every install. Covers all 61 canonical MCP tools, `@sannin` orchestration with HITL gates, 8 `code_*` code-intelligence tools, fail-closed credential redaction, and the manual-start Web UI (`127.0.0.1:1404`, including `/vault` and `/cve`).
- **`optional`**: Disabled or empty until you opt in: local CVE feed sync (`konoha cve indexer sync`), Telegram remote bot (`telegram_config.enabled = 0`), LLM bridge router (empty `bridges`), office/WebP export, SearXNG search, and the isolated Akatsuki Red-Team lab (`mode: 'blue'` default).
- **`experimental`**: Yamanaka 2D & 3D Studio (`/yamanaka`, `/3d/maker`, `src/mcp/three_asset/asset_handoff.ts`), labeled `Beta` in `v2.2.*` ([2D workflow](docs/YAMANAKA-2D-WORKFLOW.md) · [scope ledger](docs/architecture/SCOPE.md)).

#### Editable architecture diagrams

- Canonical editable diagrams: [docs/diagrams/konoha-architecture.drawio](docs/diagrams/konoha-architecture.drawio) (21 tabs) and [docs/diagrams/konoha-infrastructure-architecture.drawio](docs/diagrams/konoha-infrastructure-architecture.drawio) (20 tabs).
- Blue-Team lifecycle animation: `assets/konoha-flow-21-blue-team-workflow.webp` (Page `21 Blue-Team Workflow`).
- Full diagram catalog and Mermaid workflows: [docs/diagrams/README.md](docs/diagrams/README.md) and [docs/ALL-WORKFLOW-DIAGRAMS.md](docs/ALL-WORKFLOW-DIAGRAMS.md).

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

</details>

---

## 5. Supported clients and quick start

<a id="supported-coding-clients-8-clients"></a>

Konoha runs on **Linux**, **macOS**, and **Windows** and integrates with **8 AI coding clients**:

| Client | Dedicated guide |
|:---|:---|
| Antigravity (IDE & CLI) | [IDE setup](docs/SETUP-IDE.md) |
| Cursor | [Cursor setup](docs/SETUP-CURSOR.md) |
| Claude Code, Codex, OpenCode, Command Code, Pi (`pi.dev`), OMP | [All 8 MCP clients](docs/SETUP-MCP-CLIENTS.md) |

### Prerequisites

1. **Node.js `>= 24.0.0`**: Required for Node's built-in `node:sqlite` FTS5 engine. Older versions exit immediately.
2. **One supported AI client**: Any of the 8 clients above.
3. **Docker (optional)**: Needed only for isolated container test suites or the optional Red-Team security lab, never for everyday coding, UI builds, or Playwright checks.

### Four-step setup

```bash
# 1. Install Konoha globally (or run ephemerally with: npm exec --yes --package=konoha-mcp@latest -- konoha --version)
npm i -g konoha-mcp@latest

# 2. Initialize ~/.konoha, SQLite FTS5, and the local skill index (use --no-embed on headless hosts)
konoha init --yes

# 3. Connect your AI coding client (replace cursor with your client name, or use all)
konoha init --client=cursor

# 4. Verify health and indexed skills
konoha test
konoha status
```

**What success looks like.** `konoha test` exits with code `0` and prints `Total indexed: <N> entries`. `konoha status` reports a healthy `~/.konoha` runtime, SQLite database (`user_version = 13`), and your registered client.

### Try your first prompt

Open your AI coding client in any project repository and enter:

```text
/konoha Find where login or app configuration is handled in this project.
```

Konoha routes the request to read-only explorer `@genin`, which searches the local code index and returns exact file paths and line numbers without modifying files.

### Everyday commands

| Goal | Command |
|:---|:---|
| Check installation health | `konoha status` · `konoha doctor` · `konoha test` |
| Browse or import skills | `konoha skill list` · `konoha skill search <query>` · `konoha skill import <path\|url> [name]` |
| Inspect running tasks | `konoha task list` · `konoha task show <id>` · `konoha task slop <id>` |
| View measured token savings | `konoha savings` (shows `no_data` until real calls are recorded) |
| Search or maintain local memory | `konoha data memory` · `konoha data search <q>` · `konoha data maintain` |
| Rebuild vector embeddings | `konoha embed` (implies `--rebuild-embeddings`) |
| Back up or restore client configs | `konoha config backup --client=all` · `konoha config restore --client=<name>` |
| Scan local files for leaked secrets | `konoha leak-check [path] [--json]` |
| Query local CVE intelligence | `konoha cve lists <CRITICAL\|HIGH\|MEDIUM\|LOW>` · `konoha cve get <CVE-ID>` · `konoha cve search <q>` · `konoha cve status` |
| Manage encrypted credentials | `konoha vault` (TUI) · `konoha vault list\|add\|view\|delete\|import\|audit` |
| Start the local Web UI | `konoha ui start` -> `http://127.0.0.1:1404/` (`/vault`, `/cve`) |
| Run visible browser QA | `qa_e2e_run({ project_path: ".", headed: true })` |
| Upgrade or clean disk space | `konoha upgrade` · `konoha clean` |

Note on implied flags: `konoha embed` implies `--rebuild-embeddings`; `konoha reinstall` implies `--force`.

<details>
<summary><b>Advanced: per-client config paths, guardrails, source install, and troubleshooting</b></summary>

#### What `konoha init` changes on disk

- Creates `~/.konoha/` for runtime files, the local SQLite database (`konoha.db`), and the skill index.
- Creates a timestamped backup before appending Konoha to your client's MCP config without erasing existing entries.
- Mirrors specialist skills into standard client folders (including `~/.agents/skills`, `~/.cursor/skills`, `~/.claude/skills`, `~/.codex/skills`, and `~/.omp/agent/skills`).
- Declares zero `postinstall` scripts and zero `bundleDependencies`; no GPU driver binaries download during install.

#### Client config paths and guardrails (Linux paths; macOS/Windows use platform equivalents)

| Client | MCP config path | Guardrail & hook registration |
|:---|:---|:---|
| Antigravity | `~/.gemini/config/mcp_config.json` | `antigravity_tool_sanitize_hook.js` (PreToolUse DENY-3 + PostToolUse sanitizer) |
| Cursor | `~/.cursor/mcp.json` | `cli-config.json` permissions + `hooks.json` (`afterMCPExecution` / `postToolUse` redaction) |
| Claude | `~/.claude.json`, `~/.claude/` | `konoha-bash-guard.js` PreToolUse (`^Bash$`) + `konoha-post-tool-redact.js` PostToolUse |
| OpenCode | `~/.config/opencode/opencode.json` | `permission.mcp = 'allow'` + `tool.execute.after` plugin sanitizer |
| Command Code | `~/.commandcode/mcp.json` | `konoha-native-blocker-cc.js` PreToolUse (`PostToolUse` unsupported; see Section 7) |
| Codex | `~/.codex/config.toml` | `hooks.json` (PreToolUse + PostToolUse) + `konoha-vault.rules` + TOML MCP registration |
| Pi (`pi.dev`) | `~/.pi/agent/mcp.json` | `konoha-blocker.ts` extension (`tool_call` + `tool_result` sanitizer) |
| OMP | `~/.omp/agent/mcp.json` | Runtime workflow contract + `konoha-guard.ts` (`tool_call` + `tool_result` sanitizer) |

RTK rules deploy alongside client configs (`~/.cursor/rules/rtk.mdc`, `~/.claude/rules/rtk.md`, `~/.config/opencode/rules/rtk.md`, `~/.commandcode/rules/rtk.md`, `~/.codex/rules/rtk.md`, `~/.pi/agent/extensions/rtk.ts`, `~/.gemini/.../rules/rtk.md`, `~/.omp/agent/AGENTS.md`). Konoha resolves only the official [rtk-ai/rtk](https://github.com/rtk-ai/rtk) binary.

#### Install from source

```bash
git clone https://github.com/andycungkrinx91/konoha.git
cd konoha
pnpm install                     # pnpm 12.16.1, pinned in packageManager
node bin/cli.ts init --client=all
```

#### Quick fixes if setup fails

- **`konoha` command not found**: Add your Node version manager (`nvm`/`volta`) to the PATH your client sees. See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).
- **Client does not see Konoha**: Restart the client, verify its config path in [docs/SETUP-MCP-CLIENTS.md](docs/SETUP-MCP-CLIENTS.md), and run `konoha doctor`.
- **Server / VPS install**: Run `konoha doctor --vps` first and follow [docs/VPS-INSTALL.md](docs/VPS-INSTALL.md).
- **Windows / package notes**: `konoha upgrade` sets `ONNXRUNTIME_NODE_INSTALL=skip` with a 1800 s fetch timeout and CPU fallback. Windows `.ps1` sanitization for `playwright-core` runs automatically on the first `konoha` command. Root `package.json#overrides` pins `"globalthis": "npm:@socketregistry/globalthis@1.0.9"`.

</details>

---

## 6. Capability guides and example workflows

Konoha keeps detailed manuals in dedicated topic guides under `docs/` rather than duplicating them here:

| Workflow or subsystem | Guide |
|:---|:---|
| Complete user manual (Markdown + PDF) | [Operator's Manual](docs/MANUAL.md) ([PDF](docs/MANUAL.pdf)) |
| CLI setup, commands & server deployment | [CLI Setup](docs/SETUP-CLI.md) · [Canonical CLI](docs/architecture/CANONICAL-CLI.md) · [VPS Install](docs/VPS-INSTALL.md) |
| Connecting all 8 coding clients | [MCP Clients](docs/SETUP-MCP-CLIENTS.md) · [Cursor](docs/SETUP-CURSOR.md) · [Antigravity IDE](docs/SETUP-IDE.md) |
| Adding, authoring & syncing skills | [Adding Skills](docs/ADDING-SKILLS.md) · [Skill Language Policy](docs/SKILL-LANGUAGE-POLICY.md) |
| Local Web UI (`127.0.0.1:1404`, `/vault`, `/cve`) | [Web UI Setup](docs/SETUP-WEB-UI.md) |
| Playwright E2E QA & verification matrix | [QA Automation](docs/QA-AUTOMATION.md) · [QA Test Checklist](docs/QA-TEST-CHECKLIST.md) |
| Optional integrations (LLM Bridge, Telegram, SearXNG) | [LLM Bridge Gateway](docs/LLM-BRIDGE-GATEWAY.md) · [Telegram Guide](docs/TELEGRAM_INTEGRATION_GUIDE.md) · [SearXNG Setup](docs/SETUP-SEARXNG.md) |
| Experimental 2D & 3D studio (`Beta`) | [Yamanaka 2D Workflow](docs/YAMANAKA-2D-WORKFLOW.md) · [Yamanaka 3D Workflow](docs/YAMANAKA-3D-WORKFLOW.md) |
| Architecture, ERD & workflow diagrams | [System Architecture](docs/ARCHITECTURE.md) · [Database ERD](docs/DATABASE-ERD.md) · [Workflow Diagrams](docs/ALL-WORKFLOW-DIAGRAMS.md) |

**Optional integrations at a glance.**
- **Local Web UI (`127.0.0.1:1404`)**: Started manually with `konoha ui start`. Includes Dashboard overview (with CVE index status card), `/vault` (passphrase lock, policies, redacted audit log, SSE HITL approval banner), `/cve` (CVE Intelligence browser & indexer controls), tasks, persona, measured savings, skills, detectors, docs, and doctor checks.
- **LLM Bridge Router (`127.0.0.1:19999`)**: Routes one enabled bridge per request via `<bridge>-<model>` prefixes (no gateway-level round-robin or retry). Automated VSIX sync into `~/.antigravity-ide/extensions/andycungkrinx91.konoha-bridge-master-universal/` was retired in `v2.2.1` (Konoha only prunes stale legacy registry entries).
- **Telegram remote & SearXNG**: Disabled by default (`telegram_config.enabled = 0`); Telegram restricts `/run`, `/session`, `/status`, and `/savings` to numeric `chat_id` allowlists, and SearXNG gives `@chunin` keyless search.

---

## 7. Quality, reliability, and security

Konoha treats verification, trust boundaries, and secret hygiene as engineering defaults across every workflow:

- **Quality gates**: Every delivery passes real builds, tests, `aislop` `100/100` static scan (scan-only), and `@kage`'s `>= 98%` review bar before Gate 2 sign-off.
- **Always-on Tier A guardrails**: Across all 8 clients (even outside `/konoha` sessions), PreToolUse guards block raw reads of `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, `~/.konoha/.vault_*`, and `~/.konoha/konoha.db`. Inside `/konoha` sessions, hooks also block destructive shell commands and bare `cat`/`grep`/`find` bypasses.
- **Fail-closed credential redaction & session quarantine (`v2.2.45`)**: Every Konoha MCP tool result, subagent output (`stdout`/`stderr`/JSONL), and persisted task artifact passes through a shared fail-closed credential sanitizer (`packages/primitives/src/result_sanitizer.ts`). If an unredacted credential hits a protected boundary, the session quarantine latch blocks subsequent outbound/network tools until an operator clears it, and `konoha leak-check` scans local files or task artifacts on demand.
  - **Honest per-client limits**: Konoha enforces fail-closed redaction on every Konoha-owned MCP boundary and installs PostToolUse/`tool_result` redaction hooks on clients that support output rewriting (Claude Code, Codex, Antigravity, OpenCode, Pi, OMP, and Cursor MCP results). Native shell tool output in **Cursor**, **Command Code** (no PostToolUse API), and older client builds without PostToolUse mutation cannot be rewritten by Konoha after execution; use `vault_run` and `konoha leak-check` on those paths. Full 8-harness capability matrix: [docs/SECURITY.md](docs/SECURITY.md) and [docs/VAULT-GUIDE.md](docs/VAULT-GUIDE.md).
- **Local encrypted credential vault**: Stores tool secrets encrypted at rest (Vault v3 AES-256-GCM + scrypt) and executes vault-scoped commands via `vault_run` with exact-value secret scrubbing so raw credentials never enter model prompts. Guide: [docs/VAULT-GUIDE.md](docs/VAULT-GUIDE.md).
- **Defensive Blue Team & optional native CVE intelligence**: `@akatsuki` runs read-only Blue Mode by default (Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Reporting, with strictly manual human-applied Heal). Optional local CVE intelligence (`konoha cve`, `cve_lookup`, Web UI `/cve`) indexes authoritative feeds (`cve_v5`, `nvd`, `cisa_kev`, `first_epss`, `osv`) into isolated SQLite v13 `cve_*` tables for offline/local triage.
  - **Explicit limits**: Konoha never attributes traffic from a single header or IP, never auto-patches production hosts, and Konoha's own outbound TLS 1.3 `X25519MLKEM768` preference never proves remote user infrastructure is post-quantum ready.

---

## 8. Documentation, community, and contribution

- **Documentation hub**: Start at [docs/README.md](docs/README.md) (indexes every live guide, architecture spec, and compliance report).
- **Honest note on measured benchmarks**: Bounded file and skill lookups save **60 to 90%** of lookup tokens compared to reading full files. Reproducible measurements live in [docs/BENCHMARK.md](docs/BENCHMARK.md) and [docs/architecture/TOKEN-BASELINE.md](docs/architecture/TOKEN-BASELINE.md). That range covers bounded retrieval only, not whole-session billing.
- **Contributing and 3-OS verification**: Issues and pull requests are welcome at [github.com/andycungkrinx91/konoha](https://github.com/andycungkrinx91/konoha). Before opening a PR, run the narrowest test suite (`rtk node tests/<suite>.ts`), then verify on available OS targets:
  1. **Linux**: `pnpm test:sandbox` (or `pnpm ci:act` for the Ubuntu workflow).
  2. **Windows**: `docker/windows-vm/oem/run-ci.cmd` or `retest.cmd` inside `dockur/windows`.
  3. **macOS**: `KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox`, or follow the native macOS and symlinked-`HOME` replay steps in [docs/CI.md](docs/CI.md).

If Konoha saves you time or context budget, consider supporting development:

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
- **Extended watchlist research subjects (reference-only; NOT bundled, NOT adapted, NOT integrated; Issue #100 dedicated dossiers & archetype defense):**
  - [Cavalon-io/cairn](https://github.com/Cavalon-io/cairn) (strictly reference-only, pinned `8e7e0ea67552383851dfcabfba0c4e9c8d007878`, `2026-09-07T15:22:56Z`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).
  - [Sycun/CyberStrikeAI](https://github.com/Sycun/CyberStrikeAI) (`Apache-2.0`, reference-only, pinned `7df31d1939772e2c6defd7faf46bcc1eed9f8010`, `2026-12-26T08:30:05Z`; distinct from `CyberStrikeus/CyberStrike`).
  - [JoasASantos/NeuroSploit](https://github.com/JoasASantos/NeuroSploit) (`MIT`, reference-only, pinned `0e5f566db4024e26b3ca57584c7ad9ebb8a876ea`, `2026-12-25T04:12:19Z`).
  - [0x4m4/hexstrike-ai](https://github.com/0x4m4/hexstrike-ai) (`MIT`, reference-only, pinned `d689933ff579d839c676c82b231f8e98326c5f04`, `2026-08-03T14:33:01Z`).
  - [AntiFox-AI/antifox](https://github.com/AntiFox-AI/antifox) (strictly reference-only, pinned `a767cfb01aa6f0eb613914475efe77d691f4952c`, `2026-12-20T19:58:09Z`; secondary development of `BaaRai/ARTEX`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).
  - [cskwork/scopeweaver](https://github.com/cskwork/scopeweaver) (strictly reference-only, pinned `83a13036bee55e9b773a1497c0faebeabc100df1`, `2026-12-25T11:36:45Z`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).
  - [samugit83/redamon](https://github.com/samugit83/redamon) (`MIT`, reference-only, pinned `c0dc5f833dc84e791175e0072c5b0001efd95eb7`, `2026-12-18T18:00:57Z`).
  - [CyberStrikeus/CyberStrike](https://github.com/CyberStrikeus/CyberStrike) (strictly reference-only, pinned `ef4b181dcb08637ff4df3605496d7ac06d232d11`, `2026-12-24T18:07:28Z`; distinct from `Sycun/CyberStrikeAI`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).
  - [xalgorix/xalgorix](https://github.com/xalgorix/xalgorix) (`Apache-2.0`, reference-only, pinned `9b6912357af0b9f27994fc590a88d3ea700d0237`, `2026-12-26T14:03:32Z`).
  - [s0ld13rr/pentestcode](https://github.com/s0ld13rr/pentestcode) (`MIT`, reference-only, pinned `6565a0cd60e3c807dcc1863b1bccbebd45c45d2c`, `2026-12-01T07:04:20Z`).
  - [chu0119/Pojun](https://github.com/chu0119/Pojun) (strictly reference-only, pinned `7bd23d7e9cc6fba6bd605b42ff235ec947772c1d`, `2026-12-24T03:16:39Z`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).
  - [SanMuzZzZz/LuaN1aoAgent](https://github.com/SanMuzZzZz/LuaN1aoAgent) (strictly reference-only, pinned `78c1d38948c77788a89a8a49923bd200d0c6789c`, `2026-12-04T08:30:43Z`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).
  - [BitterSecurity/Decepticon](https://github.com/BitterSecurity/Decepticon) (`Apache-2.0`, reference-only, pinned `422c0bcf05d57de31e686c720c7fa14a40f88f0f`, `2026-12-26T14:43:18Z`).
  - [BugTraceAI/BugTraceAI](https://github.com/BugTraceAI/BugTraceAI) (`Apache-2.0`, reference-only, `source_limited`, pinned `016697fb84b076c6fe1d5f8d582d341dcf53766f`, `2026-10-19T10:28:01Z`).
  - [martian56/redcell](https://github.com/martian56/redcell) (`MIT`, reference-only, pinned `76483dac89f2115b9a8ef840fee18df47ec86807`, `2026-12-26T11:44:20Z`).
  - [pikpikcu/airecon](https://github.com/pikpikcu/airecon) (`MIT`, reference-only, pinned `e5bb22b5089f21c73472461795abfe6b1f3f9b8f`, `2026-11-12T23:49:39Z`).
  - [Armur-Ai/Pentest-Swarm-AI](https://github.com/Armur-Ai/Pentest-Swarm-AI) (strictly reference-only, pinned `9e486044cef74e4b384f40cb322ed84aff2110ca`, `2026-12-26T09:54:44Z`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).
  - [N1nEmAn/sapper-v2](https://github.com/N1nEmAn/sapper-v2) (strictly reference-only, custom `MITNC-1.0` / `LicenseRef-MITNC-1.0` `MIT` + NO CLAUDE clause, API reports `NOASSERTION`, pinned `6dba614d6e671f1a5f519e8cdb1ccc40fd72a583`, `2026-12-22T04:13:28Z`).
  - [openhackai/OpenHack](https://github.com/openhackai/OpenHack) (strictly reference-only, pinned `15d379be32ffd6c5f88b6736a0ea2f73575ac936`, `2026-12-26T14:39:50Z`; referral link `lnkd.in/dGKWGYYQg` returned HTTP 404; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).
  - [elder-plinius/T3MP3ST](https://github.com/elder-plinius/T3MP3ST) (strictly reference-only, pinned `29824d5625ede419ac8cdae418c8f4c72c6270f7`, `2026-09-08T03:04:14Z`; exact upstream copyleft license recorded in `scripts/upstream_skills_manifest.json`).

**License**

Konoha is licensed under the MIT License. See LICENSE and NOTICE.

You are free to use, modify, and distribute konoha, including in commercial and proprietary products, provided the copyright notice and permission notice in LICENSE are retained.

Versions up to v2.2.19 and v2.2.26+ onward are licensed under MIT. Prior releases v2.2.20 through v2.2.25 were released under the Apache License 2.0 and remain available under Apache-2.0.
