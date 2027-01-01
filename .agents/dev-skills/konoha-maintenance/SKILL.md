---
name: konoha-maintenance
description: Maintainer-only guide for developing, extending, and debugging the Konoha MCP Tools Orchestrator (TypeScript, @konoha/contracts / backend controllers, SvelteKit Web UI) and its shipped runtime skill. Excluded from client/global skill sync.
tags:
  - konoha
  - maintenance
  - engineering
  - internal
---

# Konoha Maintenance (Developer-Only, v2.2.45)

Maintainer guide for the Konoha MCP Tools Orchestrator and shipped `konoha` runtime skill. This skill lives inside `.agents/dev-skills/`, so `sync_skills.ts` and global client installers keep it excluded from client/global skill sync (`src/templates/skills/`, `.agents/skills/`, `packages/skills/`).

## v2.2.45 Codebase Stack

- **Core, CLI, Scripts & Tests (`src/`, `bin/`, `scripts/`, `tests/`, `dist/`):** Pure TypeScript across `src/`, `bin/`, `scripts/`, `tests/`, `packages/`, and `apps/` (`0` tracked `.js`/`.cjs`/`.mjs` files; live counts tracked in `docs/architecture/SCOPE.md`). Node.js `>=24` runs `.ts` scripts and tests directly via type stripping, and `pnpm build:ts` compiles runtime files to `dist/src/` and `dist/bin/` (`package.json#bin.konoha = "dist/bin/cli.js"`). Persistence runs on `node:sqlite` (`PRAGMA user_version = 13`, `71` raw / `50` declared tables including `vault_credentials`, `vault_policies`, `vault_audit` from v12 and 10 isolated `cve_*` tables from v13) paired with `@langchain/langgraph`.
- **Workspace Monorepo & Layering (`packages/*`, `apps/*`):** ADR-0001/ADR-0002 pnpm workspace packages (`adapters`, `contracts`, `domain`, `kernel`, `motion`, `primitives`, plus `skills`) and app composition roots (`cli`, `mcp-server`, `web`). `scripts/check_layers.ts --enforce` (`pnpm check:layers`) checks `9` workspace packages, `19` workspace edges, `28` cross-domain edges, and `562` source files (`.svelte: 152, .ts: 410`) across `2,002` AST source edges (`182` cross-package, `35` exact-expression exceptions via `scripts/check_workspace_source_boundaries.ts` and `scripts/workspace_source_exceptions.ts`, `0` violations, Issue #67). Active HTTP, SSE, and HITL routing lives in `packages/adapters/src/http/` (`src/web_server.ts` acts as the entry facade on `127.0.0.1:1404`), including live-session-only `/api/v1/vault/*` (`vault_controller.ts`, `vault_hitl_queue.ts`), authenticated `/api/v1/cve/*` (`cve_controller.ts`), the domain Vault broker (`packages/domain/src/vault/`), fail-closed credential redaction & session quarantine (`packages/primitives/src/result_sanitizer*.ts`, `packages/kernel/src/{leak_latch,leak_scanner,client_redaction_capabilities}.ts`), and Post-Quantum TLS 1.3 `X25519MLKEM768` preference (`packages/kernel/src/tls_post_quantum.ts`, Issue #90).
- **Fail-Closed Redaction (#105), Native CVE Intelligence (#102) & Blue-Team Corpus (`v2.2.45`):** Exposes `61` canonical MCP tools (including `cve_lookup`), `konoha leak-check`, `konoha cve {lists|get|search|status|indexer}`, SvelteKit `/cve` + Dashboard card, and 8-harness PostToolUse/`tool_result` hooks with honest capability limits (`Cursor` `mcp_only`; `Command Code` `advisory_only`). Shipped templates hold `729` verified skill files (`rtk node scripts/audit_skill_languages.ts --strict`), including `39` defensive Blue-Team references under `src/templates/skills/akatsuki-skill/references/blue-team/` (`36` manifest sources / `80` files in `scripts/upstream_skills_manifest.json`). Issue #93 adds 5 source-led dossiers (`strix-defense.md`, `artex-defense.md`, `shannon-defense.md`, `pentestgpt-defense.md`, `pentagi-defense.md`, re-audited via detached clones on `2026-12-26`: `0` drift on 4 baselines, `ARTEX` kept pinned at `389ee96b` with 6-commit drift `5bac165c`, `ARTEX` `400` warn / `1,600` hard stop, `PentAGI` `7` `PROXY_URL` bypass/partial paths), upgraded `autonomous-pentester-defense.md`, and `six-stage-blue-team-lifecycle.md` enforcing strictly operator-led manual Heal. Issue #100 adds `extended-pentest-harness-registry.md`, `pentest-harness-archetype-defense.md`, and 20 dedicated `<slug>-defense.md` dossiers (`19` `verified`, `bugtraceai-defense.md` `source_limited`, all `NO_PATTERN_FLAGS` score `0`; `tests/test_extended_pentest_harnesses_v2_2_44.ts`). Issue #101 narrows `pqc-infrastructure-readiness.md` strictly to plan-only assessment (no Heal, Post-Forensic, or Post-Reporting execution; `tests/test_pqc_plan_only_skill.ts`). Issue #98 adds Yarn Classic v1 vs Berry v2+ root/cache handling and PM-scoped post-upgrade verification in `bin/lib/upgrade_pm_roots.ts` (`tests/test_upgrade_yarn_global_root.ts`). Issue #99 replaces unsupported authorship and ZeroGPT labels in `docs_ai_detector` / `konoha detect-docs` with neutral local heuristic signals (`NO_PATTERN_FLAGS`, `PATTERN_FLAGS_FOUND`, `REVIEW_REQUIRED`, `flagged_paragraph_ratio`, separate `structure_findings` and `writing_pattern_findings`; `tests/test_docs_ai_detector.ts`). Issue #97 reconciles `docs/MANUAL.md` / `MANUAL.pdf`. Gate 1 enriches `unmarked_user_plan_exists` diagnostics (first heading + `.gitignore` match note) and keeps compact `#### Plan Summary` outlines in native-tool `hitl_picker.ts` previews.
- **Web Console (`apps/web/`):** Svelte 5 (`^5.61.1`) + SvelteKit 3 (`^3.5.3`, `@sveltejs/adapter-node`) + Tailwind CSS v4 + Vite 8 + Three.js (`0.187.0`), verified via `pnpm --dir apps/web run check`, `pnpm build:web`, and Playwright E2E.
- **Verification Pipeline:** Run `rtk node scripts/sandbox_preflight.ts && pnpm build:ts && pnpm build:web && pnpm lint && pnpm typecheck && pnpm check:layers && pnpm sync:skills && rtk node scripts/generate_benchmark.ts --check && pnpm --dir apps/web run check && rtk npx aislop scan --changes`. Then execute every available local 3-OS CI leg: Linux (`pnpm test:sandbox` / `pnpm ci:act`), Windows VM (`docker/windows-vm/oem/run-ci.cmd` or `retest.cmd` scoped to affected suites), and macOS (native `CI=true pnpm test`, `dockur/macos` at `>= 4 GB` RAM, or the symlinked-`HOME` proxy per `docs/CI.md`). Report any unrunnable leg honestly as `BLOCKED`, `UNAVAILABLE`, or `proxy-verified` with its exact reason, never as a native pass.

## Runtime vs Maintenance Split

The shipped runtime skill lives in `src/templates/skills/konoha/` alongside `contract.md`, `task-format.md`, `mcp-tools-block.md`, and `peragent-usage.md`. Everything referenced below stays excluded from client/global skill sync and never enters template or canonical skill trees.

## Maintainer Workflow

1. **Discover before editing:** Run `code_search`, `code_symbol`, and `code_impact` against the absolute repo root. Load skills through Konoha MCP (`find_skill` / `get_skill`), never raw `cat` or `grep`.
2. **Run every shell command behind RTK:** Prefix commands with `rtk` (`rtk node tests/...`, `rtk git ...`, `rtk pnpm ...`). RTK is mandatory in this repository.
3. **Keep `konoha/task-format` intact:** Use `**Feedback`, `**Task`, and `**Rules` inbound, and `**Result`, `**Evidence`, `**Blockers`, and `**Next` outbound. Do not fork the shipped format.
4. **Edit shipped content only in `src/templates/skills`:** Regenerate `.agents/skills` and `packages/skills` via `node scripts/sync_skills.ts` (`pnpm sync:skills`) so mirrors stay byte-identical. Never hand-edit deployed client copies.
5. **Apply severity-based bug triage to every verified defect (Issue #66):** Classify confirmed findings from implementation, review, manual QA, full regression, or cross-platform CI as `P0` (Critical), `P1` (High), `P2` (Medium), `P3` (Low), or `Needs Investigation`. Never ignore or downgrade a finding silently, and never log speculative guesses as confirmed bugs without evidence. Record all 7 required evidence fields, keep fixes surgical without rewriting working code or weakening CI/release gates, block active acceptance on active `P0`/`P1`, escalate unrelated `P0`/`P1` separately, track `P2`/`P3` as backlog issues, and pair every fix with a regression test plus a full verification rerun. See [triage](references/triage.md).

## Load Maintenance References

| Need | Reference |
|---|---|
| 41 cardinal invariants + guard files | [invariants](references/invariants.md) |
| Severity-based bug triage & scope control (Issue #66) | [triage](references/triage.md) |
| Past shipped traps (v2.2.17 to v2.2.45) | [history](references/history.md) |
| LangGraph StateGraph / worktrees / HITL | [workflow](references/workflow.md) |
| Architecture map (TS, contracts, Svelte) | [architecture](references/architecture.md) |
| Benchmark evidence | [benchmark](references/benchmark.md) |
| Test inventory | [test](references/test.md) |
| Code-intel/guardrail/spawn contracts | [codeintel-contracts](references/codeintel-contracts.md) |
| Docs conventions | [docs](references/docs.md) |
| `src/` boundary audit + modularization plan (issue #25) | [architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md](../../../../docs/architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md) |

After changing shipped templates, verify `.agents/skills` parity with `src/templates/skills` and confirm this maintenance skill stays excluded from sync.
