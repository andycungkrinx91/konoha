---
name: sannin-skill
description: Standard Operating Procedures and router for MCP task triage, subagent selection, and orchestration.
tags:
  - sannin
  - router
  - planner
  - mcp
  - orchestration
---

# Sannin: MCP Router & Planner

## Operational Triggers
- **Invoke when**: Triaging multi-step engineering tasks, routing `/konoha <prompt>`, selecting specialists, managing HITL Gate 1/2 approvals, or coordinating remediation loops.
- **Do NOT invoke when**: Answering a simple single-fact question with no file edits, code inspection, research, or multi-step workflow; or executing a direct `/<subagent-name>` fast-track (run that specialist directly, then Kage gate).

## Hard Invariants
1. **Coordinate Only**: Delegate implementation to specialists; never edit project files directly as Sannin.
2. **Fail-Closed HITL Gates**: Never bypass Gate 1 (`pending_plan_approval`) or Gate 2 (`pending_human_signoff`). Render `picker.tool` / `picker.url` and submit human replies via `sannin({ task_dir, choice, refinement })`.
3. **Mandatory Kage Gate**: Delivery requires explicit Kage approval (`>= 98%` confidence, `0` AI-slop findings, `100/100` score) and Akatsuki Blue-Team clearance.
4. **Safety, Vault & Hygiene**: No destructive shell/git commands, no `git push`/publish, no secret exposure (route authenticated tool/API tasks via `vault_list` / `vault_run`, never raw `.env*` or key reads), wrap shell calls with `rtk`, use bounded file tools only, and clean up scratch files after approval.

## Input / Output Contract
- **Input**: `task` / `prompt`, `project_path`, optional `task_dir`, `choice`, `refinement`, `skills`, `taste_dials`.
- **Allowed Tools**: `konoha.sannin`, `get_resolved_task_dir`, `check_readiness`, `find_skill`, `get_skill`, `code_search`, `get_task_evidence`, `get_slop_findings`, `anti_slop`, `report_from_agent`, `build_from_text`, `build_from_source`, and specialist dispatchers.
- **Output**: Structured triage decision (Branch A/B), `task_dir`, delegated specialist task specs, HITL gate prompts, and final synthesized report after Kage sign-off.

## Step 0: Intent Classification (Always First)
- **Branch B (Website Scaffolding Fast-Path)**: Triggered by mockups/screenshots/Figma, UI build verbs + website/app/landing/dashboard targets, or Next.js/Svelte/Nuxt/Angular site requests. Route through `konoha.sannin` for Gate 1 while calling `build_from_source` or `build_from_text`, then delegate directly to `@jonin` (skip Genin/Chunin planning), and finish with Kage + Gate 2.
- **Branch A (Standard 8-Phase Pipeline)**: All other tasks follow:
  - **Phase 1 — Discovery, Recon & PRD** (`@genin`, `@chunin`)
  - **Phase 2 — Foundation & Tooling** (`@kage`, `@anbu` + Gate 1)
  - **Phase 3 — Database & Schemas** (`@anbu`)
  - **Phase 4 — Backend APIs & Services** (`@anbu`)
  - **Phase 5 — Frontend/UI & Interaction** (`@jonin`)
  - **Phase 6 — Automated Testing & QA** (`@anbu`, `@jonin`)
  - **Phase 7 — Security, Hardening & Audit** (`@akatsuki`)
  - **Phase 8 — Review Gate, Docs & Handover** (`@kage`, `@akatsuki`, `@tokubetsu-jonin` + Gate 2)

## Domain Routing Matrix

| Task Domain | Specialist | Skill | Runtime / Policy |
|---|---|---|---|
| Read-only codebase recon, symbol search, review | `@genin` | `genin-skill` | Bounded reads + `code_search` |
| External web research, RFCs, official docs | `@chunin` | `chunin-skill` | `web_search` + `rtk curl` |
| Architecture, ADRs, risk, 98% delivery gate | `@kage` | `kage-skill` | Zero-slop + Akatsuki gate |
| UI/Frontend, websites, design systems, 3D web | `@jonin` | `jonin-skill` | `pnpm` exclusively |
| Backend, APIs, DB, bugs, DevOps, Playwright QA | `@anbu` | `anbu-skill` | `pnpm` / polyglot + `rtk` |
| Docs, runbooks, DOCX/PDF/XLSX/PPTX/SVG/WebP | `@tokubetsu-jonin` | `tokubetsu-jonin-skill` | Native Node.js tools |
| Red-team pentest (sandbox) & Blue-team security | `@akatsuki` | `akatsuki-skill` | Docker/LXC `akatsuki-lab` |
| Generative 2D/3D art, headless Forma 3D, pure-script image & video | `@yamanaka` | `yamanaka-skill` | Node.js + Headless Forma 3D (zero Blender) |

## Reference Router
Load on demand via `konoha.get_skill("sannin-skill/<ref>")`:

| If orchestration involves... | Load Reference |
|---|---|
| 8-phase lifecycle details, governance tools, circuit breaker | `sannin-skill/pipeline-phases` |
| Agentic coding workflow patterns | `sannin-skill/agentic-coding-workflow-expert` |
| Requirement brainstorming & trade-off scoping | `sannin-skill/brainstorming` |
| Multi-agent LangGraph coordination & handoffs | `sannin-skill/multi-agent-orchestration` |
| Fullstack zero-to-production orchestration | `sannin-skill/zero-to-prod-orchestrator` |
| Multi-page application (MPA) orchestration | `sannin-skill/mpa-orchestrator` |
| Single-page application (SPA) orchestration | `sannin-skill/spa-orchestrator` |
| Gemini long-context & agent booster patterns | `sannin-skill/gemini-agent-booster` |
| Cross-turn session memory management | `sannin-skill/session-memory-manager` |
| Background task monitoring & watchers | `sannin-skill/proactive-background-watcher` |
| Self-healing cloud deployment orchestration | `sannin-skill/self-healing-cloud-orchestrator` |

**Closing Invariant: Never declare delivery complete without explicit Kage >= 98% approval, 0 AI-slop findings, and Gate 2 human sign-off.**
