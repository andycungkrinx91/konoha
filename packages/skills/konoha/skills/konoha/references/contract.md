# Konoha Contract — Canonical Repository Rules (27)

Approved by the user 2026-11-10. This file is the source of truth for
`konoha.get_skill('konoha/contract')`. It lives at
`src/templates/skills/konoha/references/contract.md` and is indexed into SQLite
by `konoha migrate` (FTS5 + RAG retrieval). The file is the source of truth;
the index is the cache. If `get_skill` returns anything different, re-run
`konoha migrate` and report it.

Assembled from three verified sources: the 11 rules in the user's 17-section
template (Section 14, "in particular"), the 7 rules in the `AGENTS.md`
runtime contract block, and the Cardinal Maintenance Invariants in
`src/templates/skills/konoha/SKILL.md` — with 6 documented merges (aislop
gate, 700-line limit, Konoha mandatory, code intelligence mandatory, RTK mandatory,
Zero-AI-Slop & Kage Gate, and token savings preservation). The count is 27 because that is how many distinct
verifiable rules exist. No rule here is invented.

## Rules

1. Default password remains `konohagakure`.
2. `PLAN.md` must follow the original audit-first creation requirement and must not be committed.
3. `.omp/plans` must not be committed.
4. Official Konoha skills must match the actual codebase.
5. Manual documentation, diagrams, and asset review is mandatory.
6. Cross-platform compatibility across the 3 local CI legs must be verified as far as the host allows: (1) Linux (`pnpm test:sandbox [-- --shard=I/N]` Debian + `pnpm ci:act` / `pnpm ci:act:shard` Ubuntu `act`), (2) Windows (`docker/windows-vm/oem/run-ci.cmd [-Shard I/N]` / `retest.cmd` via `dockur/windows`), and (3) macOS — either a native/`macos-latest` run, Apple `container`, or a `dockur/macos` guest, or, on a host that cannot provide a macOS kernel, the documented symlinked-`HOME` proxy from `docs/CI.md`. Run `node scripts/sandbox_preflight.ts` to see which legs this host can actually provide. A leg the host cannot provide must be reported as `proxy-verified`, `UNAVAILABLE`, or `BLOCKED` with its reason — never as a native pass. Only a GitHub `macos-latest` run, a native macOS host run, or a `dockur/macos` guest with at least 4 GB allocatable RAM closes the macOS leg natively.
7. Aislop gate: shipped code must pass `rtk npx aislop scan --changes` with score 100/100 Healthy, 0 errors, 0 warnings.
8. Maximum 700 lines per file/script (`.ts`, `.js`, `.py`, `.svelte`; enforced by `scripts/lint.ts`).
9. The local dependency audit is mandatory after dependency changes: `rtk node tests/test_dependency_audit.ts` (`pnpm audit --json` over the root and `apps/web` workspaces, no account or token). The Socket.dev scan is opt-in only (`pnpm audit:socket` with `SOCKET_CLI_API_TOKEN`) and never blocks CI.
10. SecurityCompliance must match actual implementation.
11. Local commit author: `andycungkrinx91 <andy.silva270114@gmail.com>`.
12. Konoha is mandatory: use bounded file tools and Konoha skill lookup (`find_skill`, `get_skill`); no raw `cat`/`grep`.
13. `code_search` is mandatory for repository code search (`code_search`, `code_symbol`, with absolute repo root).
14. RTK is mandatory for shell commands: always prefix with `rtk <command>`.
15. Resume safety: restore the Konoha / `code_search` / RTK workflow on session resume.
16. HITL Gates: Gate 1 (`pending_plan_approval`) and Gate 2 (`pending_human_signoff`) render the picker on EVERY client and submit the human's reply verbatim via `sannin({ task_dir, choice, refinement })`. The gate payload's `picker` block names the control: `transport: native_tool` → call `picker.tool` with `picker.call` first, then render `picker.preview` or `picker.url` only if that tool is unavailable (OMP `ask`, Claude `AskUserQuestion`, Antigravity `ask_question` with intact `picker.url`); `transport: chat_choice` → print numbered options in the conversation and wait for the human's reply, then resume; never open a browser page for approval. Printing a numbered list for the human to retype is the text fallback, never the picker. Fail closed, never bypass.
17. @advisor review: delivery needs @advisor approval.
18. Zero-AI-Slop & Kage Gate: 100/100 score and ≥98% confidence gate before delivery, with `ai_slop_clean: true`, zero hidden/swallowed errors (never hide, suppress, swallow, or skip errors or warnings; capture verbatim and fix root causes immediately instead of bypassing or faking success), and zero security findings.
19. Global-only, append-only client configs: never write `.omp`, `.codex`, `.cursor`, `.claude`, `.agents`, or `.gitignore` rules (such as `/PLAN.md`) into user project directories; all client configs live under the user home with automatic date-stamped backups and syntax-aware append-only merging. Konoha never deletes external `agents/` or `conversations/` directories.
20. Output hygiene: never emit the section-sign glyph `§` (U+00A7) in anything Konoha generates, including documents, PDFs, reports, summaries, commit messages, PR bodies, and chat replies. Write `Section 4` or link the heading anchor; hand-authored cross-references in `docs/MANUAL.md` are the only tolerated use, and model artifacts are never rewritten for this rule.
21. Ownership-aware skill sync: all 17 canonical skills (plus their references and `SOUL.md`) are synchronized from `src/templates/skills` across the ten global skill directories of the eight supported clients; fresh installs skip pre-existing user files, upgrades apply targeted line diff-and-patch while preserving user customizations, and a file recorded as `created_by_konoha` with no user keys is replaced wholesale.
22. Scoped execution, always-on secret perimeter & fail-closed redaction: workflow hooks and read-bypass blockers activate only inside Konoha-managed contexts (`/konoha <prompt>` or `/<subagent-name> <prompt>`), while Tier A secret-file guardrails stay always-on across all 8 supported clients (blocking raw reads of `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, `~/.konoha/.vault_*`, and `~/.konoha/konoha.db`); agents use only `vault_list` and `vault_run` with zero agent secret-read path. All Konoha MCP tool results, subagent outputs, and disk artifacts pass through the shared fail-closed credential sanitizer (`packages/primitives/src/result_sanitizer.ts`) with session quarantine latching (`leak_latch.ts`), PostToolUse/`tool_result` redaction hooks (honoring per-client limits in `client_redaction_capabilities.ts`), and on-demand `konoha leak-check` scanning. External skills are indexed in-place into the SQLite Project Knowledge RAG with strict project isolation.
23. Extension isolation: the obsolete `andycungkrinx91.konoha-bridge-master-universal` extension directory is eliminated; all IDEs use direct MCP configuration.
24. Draw.io zero-collision rule: never introduce overlapping cells or bounding-box collisions in Draw.io diagram pages (`tests/test_diagram_sync.ts`).
25. Single-source version synchronization: keep all 27 managed repository targets strictly synchronized via `scripts/bump_version.ts`.
26. Release governance: on branch `master`, all discovered tests pass before release commits. Local host verification runs via `tests/run_all.ts` in strict `host-isolated` mode (lock/lease-protected `os.tmpdir()` golden seed and ephemeral per-suite `konoha_suite_*` snapshots, `pnpm test:parallel`), while container isolation (`pnpm test:sandbox`, Docker by default or Apple `container` via `KONOHA_SANDBOX_RUNTIME=container`) verifies Linux container parity; missing/stopped container runtimes exit non-zero instead of silently falling back, and every unavailable OS leg from Rule 6 is reported honestly as `BLOCKED`, `UNAVAILABLE`, or `proxy-verified` (and verified on GitHub `.github/workflows/cross-platform.yml` after an owner-authorized push).
27. Token savings telemetry preservation: never modify or disrupt the token savings telemetry flow logic (`src/tools_savings_logger.ts`); baseline bytes are dynamically computed from the actual `SUM(byte_size)` of retrieved skill candidates in SQLite FTS5.

## Message Format

Every human and agent message uses `konoha/task-format`: `**Feedback` / `**Task` /
`**Rules` inbound, `**Result` / `**Evidence` / `**Blockers` / `**Next` outbound.

## Note

A numbered rendering of the live runtime contract (e.g. N rules from
`buildAgentContract()` / `getClientContract()`, count derived at render time)
is a different artifact from this 27-rule canonical list. Never substitute its
count for the 27.
