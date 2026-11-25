# ADR-0002 — `packages/contracts` as a separate, runtime-free package

- **Status:** Accepted, Implemented in v2.2.26 (`packages/contracts/` in-tree with `DbPort`, `GatePort`, `SkillIndexPort`, `TaskStorePort`, `ToolRegistryPort`; optional `apps/api` NestJS daemon remains Phase P6 target)
- **Date:** 2026-11-22
- **Issue:** #37 (Konoha v3 migration plan, §3.2)

## Context

Two goals from issue #37 depend on the same artefact: a TypeScript-capable
domain, and an OpenBot-mirrored Dual-Mode / Dual-Transport architecture with a
NestJS-ready composition root:

- **Primary Runner — Pure TypeScript Core / CLI / `stdio` MCP (`src/` + `bin/`):**
  Self-contained engine on the local harness machine supporting ultra-fast
  `stdio` MCP (`<5-30ms`) and local CLI/harness calls for file tools, AST/code
  intel, skills, and local subagent delegation with zero HTTP overhead when
  NestJS is disabled.
- **Optional HTTP Daemon — NestJS Backend (`apps/api`, Phase P6, enable/disable):**
  When enabled in full daemon mode ("11-12 like OpenBot"), mirrors OpenBot
  Server as a persistent daemon (managing the 9-agent roster, states, isolated
  workspaces + shared folder, single-writer SQLite, warm ONNX embeddings,
  Bridge provider gateway, routines/scheduler, HITL waits, async per-agent
  turn/message queue + steer, Process Supervisor child kill-trees, and live
  SSE/WS Web UI streaming) while exposing the **same shared TypeScript MCP
  tools over reusable HTTP / Streamable-HTTP endpoints** (`/mcp` /
  `/api/v1/mcp/tools/:toolName`) alongside the Web UI (`apps/web/`), LLM Bridge
  proxy, 2D/3D GPU generators, and AI detectors without touching local folders on
  remote client machines.

All entrypoints need types and tool contracts (`ToolRegistryPort`,
`TaskRepository`, `GatePort`, `WorkflowPort`, `SkillIndex`, `DbPort`) that
outlive CommonJS shims — shared once between superfast `stdio` MCP, the CLI,
the HTTP / Streamable-HTTP NestJS surface, and the Web UI.

Today those shapes live implicitly inside `src/` modules as JSDoc. Every
consumer reaches into the implementation to get them, which is why `mcp` and
`workflow` require each other: `mcp` needs one workflow type and pulls in the
whole module instead. That cycle breaks once types move out.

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
  context needs, not how it is obtained: `ToolRegistryPort`, `TaskRepository`,
  `GatePort`, `WorkflowPort`, `SkillIndex`, `DbPort` and their DTOs.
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
  move of its types, and an optional enable/disable OpenBot-mirrored NestJS
  `@Injectable()` daemon later satisfies an existing interface instead of
  defining a new one while serving reusable HTTP / Streamable-HTTP MCP endpoints,
  Bridge proxy, 2D/3D jobs, AI detectors, and the Web UI alongside the primary
  superfast `stdio` TypeScript CLI/MCP runner.
- Breaking the `mcp <-> workflow` cycle becomes mechanical: `mcp` receives a
  `WorkflowPort` from the composition root rather than requiring `workflow`.
- One more package to keep in sync during Phase 1. Accepted: the alternative is
  a second relocation of every type in Phase 3.
- Contracts cannot be used as a hiding place for helpers. Anything with a
  behaviour belongs in `primitives` or `kernel`.
