---
name: konoha-maintenance
description: Maintainer-only guide for developing, extending, and debugging the Konoha MCP Tools Orchestrator (TypeScript, @konoha/contracts / backend controllers, SvelteKit Web UI) and its shipped runtime skill. Excluded from client/global skill sync.
tags:
  - konoha
  - maintenance
  - engineering
  - internal
---

# Konoha Maintenance (Developer-Only, v2.2.42)

Maintainer guide for the Konoha MCP Tools Orchestrator and shipped `konoha` runtime skill. Stored in `.agents/dev-skills/`, so `sync_skills.ts` and global client installers exclude it from every client skill tree (`src/templates/skills/`, `.agents/skills/`, `packages/skills/`).

## v2.2.42 Codebase Stack

- **Core, CLI, Scripts & Tests (`src/`, `bin/`, `scripts/`, `tests/`, `dist/`):** 100% Pure TypeScript across `src/`, `bin/`, `scripts/`, `tests/`, `packages/`, and `apps/` (`0` tracked `.js`/`.cjs`/`.mjs` files; live counts tracked in `docs/architecture/SCOPE.md`; Node.js `>=24` runs `.ts` scripts/tests natively via type stripping), compiling via `pnpm build:ts` to `dist/src/` and `dist/bin/` (`package.json#bin.konoha = "dist/bin/cli.js"`), backed by `node:sqlite` (`PRAGMA user_version = 12`, `56` raw / `40` declared tables including `vault_credentials`, `vault_policies`, `vault_audit`) and `@langchain/langgraph`.
- **Workspace Monorepo & Layering (`packages/*`, `apps/*`):** ADR-0001/ADR-0002 pnpm workspace packages (`adapters`, `contracts`, `domain`, `kernel`, `motion`, `primitives`, plus `skills`) and app composition roots (`cli`, `mcp-server`, `web`) — `9` workspace packages / `19` workspace edges, `28` cross-domain edges, and `533` source files (`.svelte: 147, .ts: 386`) / `1,907` AST source edges (`172` cross-package, `35` exact-expression exceptions) via `scripts/check_workspace_source_boundaries.ts` + `scripts/workspace_source_exceptions.ts` (`pnpm check:layers --enforce`, `0` violations, Issue #67). Active HTTP/SSE/HITL implementation lives in `packages/adapters/src/http/` (`src/web_server.ts` is the entry/facade, `127.0.0.1:1404`), including live-session-only `/api/v1/vault/*` (`vault_controller.ts`, `vault_hitl_queue.ts`), the domain Vault broker (`packages/domain/src/vault/`), and Post-Quantum TLS 1.3 `X25519MLKEM768` preference (`packages/kernel/src/tls_post_quantum.ts`, Issue #90).
- **Web Console (`apps/web/`):** Svelte 5 (`^5.59.2`) + SvelteKit 3 (`^3.4.1`, `@sveltejs/adapter-node`) + Tailwind CSS v4 + Vite 8 + Three.js (`0.187.0`), verified via `pnpm --dir apps/web run check`, `pnpm build:web`, and Playwright E2E.
- **Verification Pipeline:** `rtk node scripts/sandbox_preflight.ts && pnpm build:ts && pnpm build:web && pnpm lint && pnpm typecheck && pnpm check:layers && pnpm sync:skills && rtk node scripts/generate_benchmark.ts --check && pnpm --dir apps/web run check && rtk npx aislop scan --changes`, then run every available local 3-OS CI leg: Linux (`pnpm test:sandbox` / `pnpm ci:act`), Windows VM (`docker/windows-vm/oem/run-ci.cmd` or `retest.cmd` scoped to affected suites), and macOS (native `CI=true pnpm test`, `dockur/macos` at `>= 4 GB` RAM, or symlinked-`HOME` proxy per `docs/CI.md`). Report any unrunnable leg honestly as `BLOCKED`, `UNAVAILABLE`, or `proxy-verified` with its reason (never as a native pass).

## Runtime vs Maintenance Split

The shipped runtime skill lives in `src/templates/skills/konoha/` alongside `contract.md`, `task-format.md`, `mcp-tools-block.md`, and `peragent-usage.md`. Everything referenced below stays excluded from client/global skill sync and never enters template or canonical skill trees.

## Maintainer Workflow

1. **Discover before editing** — `code_search` / `code_symbol` / `code_impact` against the absolute repo root; skills through Konoha MCP (`find_skill` / `get_skill`), never raw `cat`/`grep`.
2. **Every shell command behind RTK** — `rtk node tests/…`, `rtk git …`, `rtk pnpm …`. RTK is mandatory in this repo, not optional.
3. **Messages use `konoha/task-format`** — `**Feedback` / `**Task` / `**Rules` in; `**Result` / `**Evidence` / `**Blockers` / `**Next` out. The shipped skill serves it; do not fork the format.
4. **Edit shipped content only in `src/templates/skills`**, then run `node scripts/sync_skills.ts` and keep `.agents/skills` + `packages/skills` byte-identical. Deployed client copies are regenerated, never hand-edited.
5. **Triage every verified defect by severity (Issue #66)** — classify confirmed findings from implementation, review, manual QA, full regression, or cross-platform CI as `P0 — Critical`, `P1 — High`, `P2 — Medium`, `P3 — Low`, or `Needs Investigation` (never silently ignore or downgrade; never mark speculative notes as confirmed bugs without evidence). Record all 7 required evidence fields, keep fixes surgical without rewriting working code or weakening CI/release gates, block active acceptance on active `P0`/`P1`, escalate unrelated `P0`/`P1` separately, track `P2`/`P3` as backlog issues, and pair every fix with a regression test + full verification rerun. See [triage](references/triage.md).

## Load Maintenance References

| Need | Reference |
|---|---|
| 39 cardinal invariants + guard files | [invariants](references/invariants.md) |
| Severity-based bug triage & scope control (Issue #66) | [triage](references/triage.md) |
| Past shipped traps (v2.2.17 → v2.2.42) | [history](references/history.md) |
| LangGraph StateGraph / worktrees / HITL | [workflow](references/workflow.md) |
| Architecture map (TS, contracts, Svelte) | [architecture](references/architecture.md) |
| Benchmark evidence | [benchmark](references/benchmark.md) |
| Test inventory | [test](references/test.md) |
| Code-intel/guardrail/spawn contracts | [codeintel-contracts](references/codeintel-contracts.md) |
| Docs conventions | [docs](references/docs.md) |
| `src/` boundary audit + modularization plan (issue #25) | [architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md](../../../../docs/architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md) |

After changing shipped templates, keep `.agents/skills` parity with `src/templates/skills` for shipped skills and prove maintenance skill is excluded from sync.
