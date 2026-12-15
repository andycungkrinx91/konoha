# ADR-0001 — v3 layer rules for the Konoha monorepo

> **Historical snapshot, paths reflect the tree at that date** (Context and Phase 0 baseline record the `2026-11-22` pre-migration tree; active TypeScript checkers live at `scripts/audit_src_boundaries.ts` and `scripts/check_layers.ts`).

- **Status:** Accepted, Enforced in v2.2.30 and extended to AST source-level workspace imports in v2.2.36 (Issue #67) (`pnpm check:layers` runs `scripts/check_layers.ts --enforce` + `scripts/check_workspace_source_boundaries.ts` + `scripts/workspace_source_exceptions.ts`; 28 `src/` cross-domain edges + 19 workspace manifest edges + 1,423 source edges across 385 files in `packages/{contracts,primitives,kernel,domain,adapters,motion}` and `apps/{cli,mcp-server,web}`, 0 violating edges, 35 exact-expression legacy host-loader exceptions)
- **Date:** 2026-11-22
- **Issue:** #37 (Konoha v3 migration plan, §3.1)
- **Supersedes:** the `src/`-internal conventions proposed in
  `docs/architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md` §5

## Context

`scripts/audit_src_boundaries.js` measures the current tree at 351 runtime JS
files, 109 of them at the `src/` root, connected by 1332 resolved relative
requires. The root is not a folder of loose scripts: it is an unnamed shared
infrastructure layer with 105 incoming edges from `mcp`, 67 from `web` and 47
from `mcp_clients`, plus 37 outgoing edges back into `mcp`. Because nothing
names that layer, nothing forbids the next module from depending on anything.

Two consequences follow. First, moving root files first would break seven
domains at once. Second, the `mcp <-> workflow` cycle (45/39 edges) cannot be
broken by reordering files, because both sides genuinely require each other.

A rule set is therefore required *before* any file moves, and it must be
enforceable by a script rather than by convention.

## Decision

Every package in the v3 workspace belongs to exactly one layer. Dependencies
may only point down this list:

```
apps -> adapters -> domain -> kernel -> primitives -> contracts
```

Stated as five enforceable rules, plus the app exception:

| # | Layer | May depend on | Must never depend on |
|---|---|---|---|
| 1 | `contracts` | nothing | everything else |
| 2 | `primitives` | nothing | any other layer |
| 3 | `kernel` | `contracts`, `primitives` | `domain`, `adapters`, `apps` |
| 4 | `domain` | `contracts`, `primitives`, `kernel` | `adapters`, `apps` |
| 5 | `adapters` | `contracts`, `primitives`, `kernel`, `domain` | `apps` |
| — | `apps` | anything | — (composition roots) |

Same-layer edges are permitted: they are internal cohesion, not a boundary
crossing.

Layer contents, per issue #37 §3:

- `contracts` — types, ports and DTOs. Zero runtime.
- `primitives` — leaf utilities: yaml, url, token sampler, path safety.
- `kernel` — infrastructure: db, sqlite, config, platform, vault, circuit breaker.
- `domain` — one folder per bounded context: agents, skills, memory, tasks,
  workflow, codeintel, delivery, integrations.
- `adapters` — mcp, bridge (WhatsApp/Telegram/webhook), http, persistence.
- `apps` — `web`, `cli`, `mcp-server`.

## Enforcement

`scripts/check_layers.ts` reads the graph from
`scripts/audit_src_boundaries.ts --json`, maps each current `src/` domain onto
its target layer through a provisional table, and reports every cross-layer edge
as allowed or forbidden.

**Phase 0 is warn-only.** The script exits 0 on violations and is wired into the
`checks` CI job as a report, because the tree has not moved yet. Phase 1 flips
it to `--enforce` in the same commit that creates the first real packages.

The provisional domain-to-layer map is a hypothesis, not a measurement:

| Current domain | Provisional layer | Reason |
|---|---|---|
| `(root)` | `kernel` | shared infrastructure by in-degree |
| `file_tools` | `primitives` | path safety, no outgoing src edges |
| `workflow`, `code_intel`, `queue` | `domain` | use cases over infrastructure |
| `mcp`, `mcp_clients`, `web`, `bridge`, `telegram` | `adapters` | transports and harnesses |

A domain missing from this table is reported as `unclassified` and fails the
gate, so a new top-level `src/` folder cannot slip in without a layer decision.

## Phase 0 baseline (measured, not estimated)

`node scripts/check_layers.js` at `feat/v2.2.26`: 33 cross-domain edges, 10
violating edges carrying 112 requires, 0 unclassified. The violations are the
expected pre-migration state:

| Requires | Edge | Rule broken |
|---|---|---|
| 39 | `workflow -> mcp` | 4 (domain into adapters) |
| 37 | `(root) -> mcp` | 3 (kernel into adapters) |
| 10 | `(root) -> web` | 3 |
| 8 | `(root) -> mcp_clients` | 3 |
| 6 | `(root) -> bridge` | 3 |
| 5 | `(root) -> code_intel` | 3 (kernel into domain) |
| 4 | `(root) -> workflow` | 3 |
| 1 | `code_intel -> mcp` | 4 |
| 1 | `(root) -> queue` | 3 |
| 1 | `queue -> telegram` | 4 |

These numbers are the Phase 0 gate's own output and move only when Phase 1 does.

## Consequences

- The layer rules are checkable today, on the tree as it stands, without a
  single `src/` move. That is the whole point of doing Phase 0 first.
- The gate cannot pass in Phase 0 and is not expected to. A green `--enforce`
  run is a Phase 1 acceptance criterion, not a Phase 0 one.
- `config_access.js` stays a facade. Rule 3 does not force static imports into
  `kernel` modules; replacing that facade with static imports would recreate a
  worse cycle (see `docs/architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md`).
- Any new `src/` domain requires a layer decision in the same commit, or CI
  reports it as unclassified.
- The map is provisional. Phase 1 derives the real layers from `packages/*`
  `package.json` files and deletes the table; until then the table is the only
  place a layer assignment can be wrong, which keeps that risk in one file.
