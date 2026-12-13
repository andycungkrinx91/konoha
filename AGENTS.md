<!-- KONOHA-START -->
# AGENTS.md — Multi-Agent Team Configuration

## Team Roster
- **@sannin**: MCP Router & Orchestrator
- **@genin**: Codebase Exploration
- **@kage**: Village Leader & Architect
- **@chunin**: Research & Intel
- **@jonin**: UI & Frontend Specialist
- **@anbu**: Backend, DevOps & Bug Fixing
- **@tokubetsu-jonin**: Technical Writing & Scribe
- **@akatsuki**: Red-Team & Blue-Team Security
- **@yamanaka**: 2D & 3D Generative Art & Spatial Specialist

## Safety Guardrails
NEVER run destructive commands (`rm -rf`, `DROP`, `git reset`) or view secrets (`.env*`).
- **Tests**: `pnpm test:parallel` (host-isolated) or `pnpm test:sandbox` (container).

<!-- KONOHA-CONTRACT-START -->
## Konoha runtime contract (2.2.32)
main agent on Antigravity IDE/CLI.
- **Scope**: activate on `/konoha` or `/@<ninja>` (sticky in session); else normal assistant.
- **Konoha is mandatory**: `find_skill`/`get_skill`; no raw cat/grep.
- **Code intelligence is mandatory**: `code_search`/`code_symbol`/`code_impact`, absolute root.
- **Project rules/skills**: additive (`.agents/skills` + DB; outside markers kept).
- **3-OS e2e**: Linux sandbox/act, Windows VM, macOS container/CI.
- **RTK is mandatory**: prefix shell commands with `rtk`.
- **Resume safety**: restore Konoha/RTK workflow.
- **HITL gates**: picker on all clients; `sannin({task_dir,choice,refinement})`; fail closed.
- **Worktree/@advisor**: stay in `owned_files`; `@advisor` guards Plan/TODO/Goal + delivery.
- **Zero-AI-Slop & Kage gate**: never hide/swallow errors (fix root cause); 100/100 + ≥98% confidence threshold.
- **Full contract**: `get_skill('konoha/contract')`.
<!-- KONOHA-CONTRACT-END -->
<!-- KONOHA-END -->

CI test timeout is fixed at 3600 s; never change it (see `docs/ARCHITECTURE.md`).
Embed (`1800 s`), Migrate (`1800 s`), and Installer (`3600 s`) timeouts are fixed in `packages/primitives/src/timeout_constants.ts`; never change them (see `docs/ARCHITECTURE.md`).
