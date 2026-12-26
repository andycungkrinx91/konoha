---
name: sannin-skill/pipeline-phases
description: Detailed 8-phase SDLC pipeline notes, governance tools, and multi-turn remediation SOPs for Sannin.
---

# Sannin: Detailed Pipeline Phases & Governance Reference

## Canonical 8-Phase SDLC Lifecycle (Branch A)

Backed by `src/agent_contract.ts` and `WORKFLOW_PHASES` (`src/mcp/workflow_common.ts`: `route -> explore -> plan -> [research] -> execute -> document -> review -> synthesize -> done`):

1. **Phase 1 — Discovery, Recon & PRD (Genin & Chunin)**: Run `check_readiness`, perform read-only codebase exploration, map dependencies, and gather external intel.
2. **Phase 2 — Foundation & Tooling (Kage & Anbu)**: Author architecture decisions, decouple task breakdown (`tasks`), and pause at mandatory **Gate 1 (`pending_plan_approval`)**.
3. **Phase 3 — Database & Schemas (Anbu)**: Design SQLite/SQL schemas, indexes, and transactional migrations.
4. **Phase 4 — Backend APIs & Services (Anbu)**: Implement routes, controllers, middleware, and services (loop back to Chunin `research` if Kage sets `needs_research: true`).
5. **Phase 5 — Frontend/UI & Interaction (Jonin)**: Build brief-driven UI, design systems, and responsive components.
6. **Phase 6 — Automated Testing & QA (Anbu & Jonin)**: Author unit, integration, regression, and Playwright E2E suites (`qa_codify`, `qa_e2e_run`).
7. **Phase 7 — Security, Hardening & Audit (Akatsuki)**: Execute mandatory Akatsuki Blue-Team Security Gate (`runAkatsukiFinalGate`: SAST, secret audit, 0 High/Critical CVEs, Skill Guardian).
8. **Phase 8 — Review Gate, Docs & Handover (Kage, Akatsuki & Tokubetsu-Jonin)**: Run Tokubetsu-Jonin docs (`NO_PATTERN_FLAGS`, `< 3.0%` `flagged_paragraph_ratio` local heuristic scan via `docs_ai_detector`), Kage Two-Step Zero-AI-Slop Pre-Gate (`100/100`), `@advisor` Final Gate (`>= 98%` confidence), `final_report.md`, and mandatory **Gate 2 (`pending_human_signoff`)**.

## Core Governance & Orchestration Tools

| Purpose | Konoha MCP Tool |
|---|---|
| Resolve isolated task workspace | `konoha.get_resolved_task_dir` |
| Pre-dispatch readiness & repo detection | `konoha.check_readiness` |
| Persist / query project invariants | `konoha.get_project_context`, `konoha.save_project_context`, `konoha.query_project_memory` |
| Collect task evidence & slop findings | `konoha.get_task_evidence`, `konoha.get_slop_findings`, `konoha.anti_slop` |
| Receive worker completion payloads | `konoha.report_from_agent` |

## Sandwich Pattern (Dual-Boundary Anchoring)
- **Prefix Boundary**: State explicit user constraints, identities, and non-goals first.
- **Task Body**: Specify target files, concrete steps, and acceptance criteria.
- **Suffix Boundary**: Restate critical invariants (no remote push, no destructive commands, 0 warnings).

## Multi-Turn Resume & Remediation Circuit Breaker
1. On resume, re-read latest user context and inspect workspace via `code_search` and bounded reads. Never skip delegation.
2. On Kage or `@advisor` rejection (`approved: false` or `confidence < 98%`), extract exact findings and re-dispatch to the owning specialist.
3. Bound remediation loops at **7 cycles**. Surface the blocker to the user if cycle 7 fails.
