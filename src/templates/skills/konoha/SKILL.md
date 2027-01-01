---
name: konoha
description: Runtime guide for the Konoha MCP Tools Orchestrator across 8 coding clients (Antigravity IDE/CLI, Cursor, Claude, OpenCode, Command Code, Codex, Pi/pi.dev, OMP), covering the contract, task format, tool block, and per-agent usage.
tags:
  - konoha
  - orchestrator
  - mcp
  - engineering
  - website-builder
  - fts5
---

# 🍃 Konoha MCP Tools Orchestrator Skill (v2.2.45)

> **MANDATORY `/konoha` EXECUTION WORKFLOW (DO NOT SKIP):**
> Whenever this skill or `/konoha <prompt>` is invoked on ANY client (Antigravity, Claude Code, Cursor, OpenCode, Command Code, Codex, Pi, OMP), execute these steps immediately in order — NEVER answer or edit code inline by skipping Sannin:
>
> 1. **Load Skills First:** Call `konoha.find_skill` and `konoha.get_skill` for the task domain BEFORE planning or editing code.
> 2. **Triage via `konoha.sannin`:** Call `konoha.sannin({ prompt: "/konoha <user request>", project_path: "<workspace root>" })` (ALWAYS preserve the `/konoha ` prefix). For website/UI builds, also call `konoha.build_from_text` (or `build_from_source`) after Gate 1.
> 3. **Fail-Closed HITL Gates (Gate 1 & Gate 2):** Whenever `konoha.sannin` returns `status: "awaiting_human"` (or `hitlPending: true` / `hitl_gate`), STOP immediately, invoke `picker.tool` with `picker.call` (or display `picker.preview` / `picker.url`), wait for the user's answer, and resume ONLY via `konoha.sannin({ task_dir, choice, refinement })` with the user's exact answer verbatim.
> 4. **Mandatory Lazy Spawning & Delegation:** Whenever `konoha.sannin` returns `status: "spawn_pending"`, you MUST spawn EVERY listed specialist using its exact `spawn_directive` (client native subagent tool: `Agent` / `Task` / `task` / `spawn_agent` / `subagent` / `define_subagent`+`invoke_subagent`, or CLI fallback `rtk konoha run-agent ... --execute`). NEVER write project code inline while `spawn_pending` is active.
> 5. **Bounded Tools & RTK:** Use `konoha.code_search`, `konoha.find_files_clean`, `konoha.read_file_head`, `konoha.read_file_range`, and `konoha.token_efficient_grep` (never raw `cat`/`grep`/`find`/`ls`). On Claude Code, if a `mcp__konoha__*` tool is deferred, load it via `ToolSearch` instead of falling back to native `Read`. Prefix shell commands with `rtk <cmd>`.
> 6. **Report, Anti-Slop & Gate 2:** Record specialist evidence via `konoha.report_from_agent({ task_dir, agent_name, status, summary, validation })`, run `aislop_scan` / `konoha.anti_slop` (scan-only, 0 actionable findings, 100/100; fix manually), then call `konoha.sannin({ task_dir })` for Kage review (>=98% confidence) and Gate 2 delivery sign-off before concluding.

Runtime guide for the **Konoha MCP Tools Orchestrator**, native Tree-sitter + FTS5 + Granite/MiniLM code-intelligence engine, and multi-agent coordination server.

Konoha serves ALL 61 canonical tools through standard MCP protocols across 8 supported AI coding clients (Antigravity, Cursor, Claude, OpenCode, Command Code, Codex, Pi, OMP). All 61 canonical MCP tools (61 total in manifest) are formally declared in `src/mcp_tool_manifest.json` and dispatched via `src/mcp/tool_dispatch.ts` across 9 specialists:
- Deep Research (@chunin): Web research, documentation lookup, and evidence synthesis.
- Code Exploration (@genin): Read-only codebase exploration, symbol search, and architecture review.
- Architecture & Quality Gates (@kage): Architecture decisions, security audits, and delivery review gate.
- MCP Router & Orchestrator (@sannin): Request classification, triage, and multi-agent coordination.
- UI & Frontend (@jonin): Component architecture, design match, and taste-skill frontend builds.
- Backend & DevOps (@anbu): Backend services, bug fixing, DevOps, and infrastructure deployment.
- Technical Writing & Scribe (@tokubetsu-jonin): Publication-grade documentation, diagrams, and reports.
- Security Specialist (@akatsuki): Blue-team defensive security auditing, local CVE triage (`cve_lookup`), and sandboxed red-team verification.
- 2D & 3D Generative Art Specialist (@yamanaka): Headless Forma 3D watertight synthesis (zero Blender) and unlocked pure-script 2D/3D cinematic image & video generation across Web UI and all 8 clients.

---

## 🔒 Working Rules

1. **Tool boundaries** — repository discovery through `code_search`/`code_symbol`/`code_impact`; skills through Konoha MCP (`find_skill`/`get_skill`); file I/O and workspace listing through the bounded tools (`find_files_clean` on `dir="."` when a path is missing/unknown, `read_file_range`, `read_file_head`, `token_efficient_grep`); every shell command behind RTK (`rtk <command>`).
2. **Client configs are global-only and append-only** — config lives under `~/.<client>`, is backed up under `~/.konoha/backups/configs/<client>/<scope>/`, and is merged by `packages/kernel/src/config_merger.ts`. Never write `.omp`, `.codex`, `.cursor`, `.claude`, `.agents`, or `.gitignore` rules into a user project.
3. **Message format** — every human and agent message uses `konoha/task-format`: `**Feedback` / `**Task` / `**Rules` in, `**Result` / `**Evidence` / `**Blockers` / `**Next` out.
4. **HITL gates fail closed** — Gate 1 (`pending_plan_approval`) and Gate 2 (`pending_human_signoff`) render the picker on every client and submit the human's reply verbatim via `sannin({ task_dir, choice, refinement })`.
5. **Resume safety** — on every new or resumed session, re-read the contract, repeat skill discovery, and restore the Konoha/RTK workflow before acting.
6. **Zero-Leakage Vault & Fail-Closed Redaction** — agents call `vault_list` / `vault_run` only (never read `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, `~/.konoha/.vault_*`, or `konoha.db`). Konoha sanitizes all MCP/subagent/disk outputs fail-closed (`#105`), latches sessions on leak, and scans files via `konoha leak-check`.

## 📚 Load On Demand

| Need | Call |
|---|---|
| Canonical repository rules the runtime enforces | `get_skill("konoha/contract")` |
| Feedback/Task/Rules and Result/Evidence/Blockers/Next envelopes | `get_skill("konoha/task-format")` |
| MCP tool block every subagent must follow | `get_skill("konoha/mcp-tools-block")` |
| Per-agent tool permissions, worktrees, compact skill loading | `get_skill("konoha/peragent-usage")` |
| Zero-Leakage Vault for DevOps/HTTP CLIs (`vault_list`, `vault_run`, Web UI `/vault`) | `docs/VAULT-GUIDE.md` |

Maintenance, architecture, invariants, benchmark evidence, test inventory, and the host-aware local 3-OS CI gate (`scripts/sandbox_preflight.ts`, Linux sandbox/`ci:act`, Windows VM, macOS native or honest `proxy-verified`/`BLOCKED` reporting) are maintainer-only: they live in the repository at `.agents/dev-skills/konoha-maintenance/` and are not shipped to client skill directories.

## 🚀 Quick Commands

```bash
rtk konoha doctor            # runtime, schema, and client health
rtk konoha version           # installed version
rtk konoha migrate           # reindex skills and docs into SQLite FTS5
rtk konoha ui start          # local web UI (/vault, /cve)
rtk konoha vault list        # list encrypted credential aliases (metadata only)
rtk konoha vault run <name> --tool <t> -- <args...>  # brokered execution without secret leaks
rtk konoha leak-check        # scan local files/artifacts for exposed credentials
rtk konoha cve status        # inspect local CVE intelligence store (schema v13)
```
