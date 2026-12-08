# AGENTS.md — Multi-Agent Team Configuration

## Team Roster
- **@sannin**: Router & Orchestrator
- **@genin**: Codebase Explorer
- **@kage**: Leader & Architect
- **@chunin**: Research & Intel
- **@jonin**: UI & Frontend
- **@anbu**: Backend, DevOps & Fixes
- **@tokubetsu-jonin**: Tech Writing & Scribe
- **@akatsuki**: Red/Blue Security
- **@yamanaka**: 2D/3D Generative & Spatial

## Safety Guardrails
NEVER run destructive commands (`rm -rf`, `DROP`, `git reset`) or view secrets (`.env*`).

<!-- KONOHA-CONTRACT-START -->
## Konoha runtime contract (2.2.28)
main agent on Antigravity IDE/CLI.
- **Scope**: `/konoha` or `/@<ninja>` (sticky); else normal assistant.
- **Konoha is mandatory**: `find_skill`/`get_skill`; no raw cat/grep.
- **Code intelligence is mandatory**: `code_search`/`code_symbol`/`code_impact`, abs root.
- **MCP params**: `code_symbol{name,root?}`, `code_impact{name,root?}`, `code_search{query,root?}`, `token_efficient_grep{pattern,dir}`, `read_file_range{path,start_line,end_line}`.
- **Project sync**: additive (`.agents/skills`+DB; keeps outside markers).
- **3-OS e2e**: Linux sandbox, Windows VM, macOS CI.
- **RTK is mandatory**: prefix shell cmds with `rtk`.
- **Resume safety**: restore Konoha/RTK workflow.
- **HITL**: picker all clients; `sannin({task_dir,choice,refinement})`; fail closed.
- **Worktree/@advisor**: `owned_files` only; `@advisor` guards Plan/TODO/Goal/delivery.
- **Zero-Slop & Kage**: fix root cause (no swallowed errors); 100/100 + ≥98% conf.
- **Full contract**: `get_skill('konoha/contract')`.
<!-- KONOHA-CONTRACT-END -->
