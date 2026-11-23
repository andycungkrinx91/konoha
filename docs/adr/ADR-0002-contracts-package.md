# ADR-0002 — `packages/contracts` as a separate, runtime-free package

- **Status:** Accepted, Phase 0 (package not created yet)
- **Date:** 2026-11-22
- **Issue:** #37 (Konoha v3 migration plan, §3.2)

## Context

Two goals from issue #37 depend on the same artefact: a TypeScript-capable
domain, and a NestJS-ready composition root. Three services work alongside each
other: the CLI (invoked by the coding harness to trigger calls into the NestJS
backend), the Web UI (`apps/web/`), and the Phase P6 NestJS backend serving both.
All three need types that outlive the current CommonJS runtime — ports
(interfaces) and DTOs that the MCP adapter, the HTTP surface, the CLI and a
future NestJS provider all agree on.

Today those shapes live implicitly inside `src/` modules as JSDoc, and every
consumer reaches into the implementation to get them. That is why `mcp` and
`workflow` require each other: `mcp` needs a workflow type and gets the whole
module instead.

The placement decision is load-bearing, and both obvious alternatives are wrong:

- **Contracts inside `domain`** — the TypeScript migration would have to move
  them a second time, and `adapters` would depend on a domain package purely to
  name a type.
- **Contracts inside `adapters`** — the domain would then import its own
  adapter, which is precisely the rule ADR-0001 forbids.

## Decision

`packages/contracts` is a separate workspace package at the bottom of the layer
graph.

- **Zero runtime.** It exports types, JSDoc typedefs and constants only. No
  `require`, no side effects, no I/O. ADR-0001 rule 1 states it depends on
  nothing; this ADR adds that nothing may depend on it at runtime either.
- **TypeScript from day one.** Contracts are written as `.ts` and consumed by
  the CommonJS runtime through declaration files, so the current code and the
  future domain share one definition. Nothing else in the tree converts yet.
- **Every port lives here.** A port is an `interface` describing what a bounded
  context needs, not how it is obtained. `TaskRepository`, `GatePort`,
  `WorkflowPort`, `SkillIndex` and their DTOs.
- **Ownership of change.** A contract change is a cross-context event. It is
  reviewed as an interface change, never as an implementation detail.

## Enforcement

- `scripts/check_layers.js` classifies `contracts` as a layer that may depend on
  nothing, and flags any edge out of it.
- A `tsc --noEmit` job over `packages/contracts` (added in Phase 1 with the
  package) is the type-level gate; the layer check is the dependency-level gate.
  Neither replaces the other.
- The zero-runtime rule is checked by asserting the package has no `require` and
  no `main` side effects, not by review alone.

## Consequences

- The domain can be migrated to TypeScript package by package without a second
  move of its types, and a NestJS `@Injectable()` backend service later
  satisfies an existing interface instead of defining a new one while serving
  both CLI/harness triggers and the Web UI.
- Breaking the `mcp <-> workflow` cycle becomes mechanical: `mcp` receives a
  `WorkflowPort` from the composition root rather than requiring `workflow`.
- One more package to keep in sync during Phase 1. Accepted: the alternative is
  a second relocation of every type in Phase 3.
- Contracts cannot be used as a hiding place for helpers. Anything with a
  behaviour belongs in `primitives` or `kernel`.
