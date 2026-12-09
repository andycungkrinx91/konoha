# Global Agent Instructions

## Team Roster
- **@sannin**: Router/Orchestrator
- **@genin**: Codebase Explorer
- **@kage**: Leader/Architect
- **@chunin**: Research/Intel
- **@jonin**: UI/Frontend
- **@anbu**: Backend/DevOps/Fixes
- **@tokubetsu-jonin**: Tech Writer & Scribe
- **@akatsuki**: Red/Blue Security
- **@yamanaka**: 2D/3D & Spatial

## Safety Guardrails
NEVER run destructive commands (`rm -rf`, `DROP`, `git reset`) or view secrets (`.env*`).

<!-- KONOHA-CONTRACT-START -->
## Konoha runtime contract (2.2.29)
main agent on Antigravity IDE/CLI.
- **Scope**: `/konoha`/`/@<ninja>` (sticky); else normal.
- **Konoha is mandatory**: `find_skill`/`get_skill`; no raw cat/grep.
- **Code intelligence is mandatory**: `code_search`/`code_symbol` (`impact_summary` callers)+`code_impact`+`code_related` pre-edit; read `+-80L`, match sibling/`get_id`/serializer, run full test modules.
- **Params**: `code_symbol`/`impact{name,root?}`, `code_search{query,root?}`, `token_efficient_grep{pattern,dir}`, `read_file_range{path,start_line,end_line}`.
- **Sync**: additive (`.agents/skills`+DB; keeps outside text).
- **3-OS e2e**: Linux sandbox, Win VM, macOS CI.
- **RTK is mandatory**: prefix shell cmds with `rtk`.
- **Resume safety**: restore Konoha/RTK.
- **HITL**: picker all clients; `sannin({task_dir,choice,refinement})`; fail closed.
- **Worktree/@advisor**: `owned_files`; guards Plan/TODO/delivery.
- **Zero-Slop/Kage**: fix root cause; 100/100 + ≥98% conf.
- **Full contract**: `get_skill('konoha/contract')`.
<!-- KONOHA-CONTRACT-END -->
