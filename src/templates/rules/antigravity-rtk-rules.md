# RTK - Rust Token Killer (Google Antigravity)

**Usage**: Token-optimized CLI proxy for shell commands.

## Mandatory Execution Rule

1. **Force-Run Non-Read Commands First with RTK**: ALWAYS run test, build, git, lint, and container shell commands with `rtk <command>` first (e.g. `rtk git status`, `rtk cargo test`, `rtk pnpm test`, `rtk eslint .`, `rtk docker ps`).
2. **Never Use RTK for File Reading / Search**: NEVER run `cat`, `head`, `tail`, `grep`, `rg`, `find`, `fd`, `ag`, `ack`, `less`, `more`, `bat`, `wc`, or `zcat` in the shell (even with `rtk` — they are blocked by `guardrails/read-bypass`). Always use Konoha MCP bounded file tools (`konoha.find_files_clean` on the workspace root when a path is missing/unknown, `read_file_head`, `read_file_range`, `file_info`, `get_file_structure`, `token_efficient_grep`) or `konoha.code_search`.
3. **Direct Shell / Bash Fallback**: When RTK is not installed, not supported, or encounters an unrecognized non-read command/syntax, execute via direct shell/bash (`sh` / `bash`).

## Rule

Always prefix non-read shell commands with `rtk` to minimize token consumption.

Examples:

```bash
rtk git status
rtk cargo test
rtk pnpm test
rtk vitest run
rtk eslint .
rtk docker ps
rtk gh pr list
```

## Meta Commands

```bash
rtk gain              # Show token savings
rtk gain --history    # Command history with savings
rtk discover          # Find missed RTK opportunities
rtk proxy <cmd>       # Run raw (no filtering, for debugging)
```

## Why

RTK filters and compresses command output before it reaches the LLM context, cutting up to 90% of the bash output on common operations. Always force-run `rtk <cmd>` first, falling back to direct shell/bash when unsupported.
