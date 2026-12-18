---
name: kage-skill/architecture-analysis-and-adr
description: Evidence-based current-state architecture analysis and Architecture Decision Record (ADR) lifecycle, authoring discipline, templates, and review triggers.
tags:
  - kage
  - architecture-analysis
  - adr
  - decision-records
  - governance
---

# Architecture Analysis & ADR Discipline

> Upstream Pin: `magnus919/agent-skills` (`software-architecture`, `software-architecture-analysis`, `adr-authoring`) | Commit `61f5575c8b8b5958ea8347d93887aee7125a292b` (2026-12-17) | License `MIT` | `Copyright (c) 2026 Magnus Hedemark` | https://github.com/magnus919/agent-skills

Selective Konoha adaptation of current-state analysis and ADR authoring practices. Existing Konoha architecture conventions (`docs/adr/`, layer enforcement via `pnpm check:layers`, and Kage Confidence Gate rules) take precedence.

## 1. Evidence-Based Current-State Analysis

Never propose a redesign from memory, filenames, or outdated diagrams. Build a grounded baseline first and tag every claim by certainty:

- **Verified fact**: Observed directly in source files, runtime config, schemas, tests, logs, or git history (cite path and line range).
- **Inferred pattern**: Reasonable conclusion drawn from multiple facts; label explicitly as inferred.
- **Open unknown**: Unverified runtime behavior, external quota, traffic distribution, or undeployed branch; route to `@genin` (codebase) or `@chunin` (external) before locking irreversible choices.

### Investigation Sequence
1. **Locate entrypoints & boundaries**: Delegate broad tracing to `@genin` — find composition roots, API/MCP/CLI surfaces, queues, schedulers, persistence stores, and external integrations.
2. **Reconcile docs vs code**: Compare `docs/ARCHITECTURE.md`, existing `docs/adr/*`, and diagrams against actual imports and runtime handlers. Code wins whenever they diverge; record the drift.
3. **Trace hot paths & churn**: Run targeted git history (`git log --oneline -n 30 -- <area>`) to separate actively changing subsystems from stable code. High churn plus tight coupling marks the highest-leverage analysis target.
4. **Inspect operational signals**: Review tests, CI checks, error handling, retry/timeout settings, secret boundaries, observability hooks, and deployment scripts.
5. **Map dependency direction & seams**: Verify whether domain logic depends inward on pure contracts or leaks infrastructure, filesystem, network, or framework types outward.

### Common Structural Findings

| Finding | Evidence Signal | Architectural Risk |
|---|---|---|
| **Boundary leak** | Domain modules import HTTP, ORM, CLI, or filesystem drivers directly | Slow tests, painful swap-outs, unintended side effects |
| **Hidden shared state** | Multiple modules mutate one global map, singleton DB, or temp directory without coordination | Race conditions, order-dependent tests, cross-tenant leakage |
| **Shotgun change** | One logical feature change touches 5+ unrelated files across layers | High defect rate, slow reviews, fragile rollbacks |
| **Speculative abstraction** | Single-implementation interface or plugin bus with zero second consumer | Indirection tax with no leverage |
| **Diagram/doc drift** | Docs describe retired endpoints, deleted paths, or old sync behavior | Wrong onboarding assumptions and flawed incident response |
| **Silent failure path** | Empty catch blocks, ignored exit codes, or unverified async fire-and-forget | Outages masked until downstream data diverges |
| **Unbounded resource path** | Unpaginated queries, missing timeouts, unlimited retries, or uncapped LLM context | Latency spikes, OOMs, runaway cost |

### Analysis Output Format
1. **Executive takeaway**: Highest-impact architectural constraint or finding in 2–4 sentences.
2. **Observed topology**: Verified containers, dependency directions, and runtime stores (C4-style view if helpful).
3. **Findings ranked by risk**: Severity, file/line evidence, failure scenario, and affected quality attributes.
4. **Unknowns & verification plan**: Questions still open and which specialist (`@genin`, `@chunin`, `@akatsuki`, `@anbu`) resolves each.
5. **Sequenced recommendations**: Immediate containment, near-term boundary fix, and deferred strategic options — never bundle all three into one PR.

## 2. ADR Lifecycle

An Architecture Decision Record captures one hard-to-reverse decision, why it beat alternatives, and what makes it worth revisiting.

| Status | Meaning | Edit Rule |
|---|---|---|
| **Proposed** | Draft under review; stakeholders have not signed off | Edit freely until decision locks |
| **Accepted** | Active architectural constraint binding future work | Immutable decision body; add addendum only for factual links or status change |
| **Deprecated** | No longer recommended for new systems; legacy consumers remain | Note deprecation date, rationale, and replacement target |
| **Superseded** | Replaced by a newer accepted ADR | Link `Superseded by ADR-XXXX` in header; preserve original record |
| **Rejected** | Evaluated and explicitly turned down | Keep in archive to prevent relitigating the same proposal |

### When to Write an ADR
Write an ADR when a choice meets at least one threshold:
- Hard or costly to reverse once data, clients, or teams adopt it.
- Introduces a new cross-cutting boundary, runtime dependency, storage engine, protocol, or security model.
- Overrides an existing accepted ADR or repository convention.
- Resolves a recurring design debate where future engineers need to know why the losing option was rejected.

Skip ADRs for routine bug fixes, local variable renames, minor library patches, or easily reversible internal helpers.

## 3. ADR Authoring Discipline

1. **One decision per ADR**: Split compound proposals so one disputed choice does not block another.
2. **State forces neutrally**: Document constraints, SLOs, team capabilities, and cost ceilings honestly before naming the winner.
3. **Include real alternatives**: List 2–3 viable options (including status quo or simplest baseline). Strawman options destroy record credibility.
4. **Own negative consequences**: Every accepted option trades something away. An ADR listing zero downsides is incomplete.
5. **Define concrete review triggers**: Specify measurable events (traffic threshold, error rate, cost ceiling, regulatory shift, EOL date) that reopen the decision.
6. **Never rewrite history**: When facts change, write a new ADR and mark the old one `Superseded by ADR-XXXX`.

## 4. ADR Template

```markdown
# ADR-XXXX: [Short Imperative Decision Title]

- **Status**: Proposed | Accepted | Deprecated | Superseded by ADR-YYYY | Rejected
- **Date**: YYYY-MM-DD
- **Deciders**: [Roles / Owners]
- **Scope**: [Affected packages, services, or docs]
- **Supersedes / Related**: [Links or None]

## Context
State the current architecture, verified facts (file paths, metrics, incidents), and constraints forcing a decision now.

## Decision Drivers
- [Driver 1: e.g., Isolate domain logic from transport and storage]
- [Driver 2: e.g., Keep p99 under 120 ms at 1,000 req/s]
- [Driver 3: e.g., Preserve zero-downtime migration and rollback]

## Considered Options
1. **Option A — [Name]** (Baseline / Do nothing)
2. **Option B — [Name]**
3. **Option C — [Name]**

### Tradeoff Matrix
| Criterion | Option A | Option B | Option C |
|---|---|---|---|
| Reliability / Resilience | | | |
| Security & Privacy | | | |
| Performance / Scalability | | | |
| Maintainability / Complexity | | | |
| Cost & Operational Burden | | | |

## Decision
We adopt **Option [X]** because [concrete link back to decision drivers].

Rejected alternatives:
- **Option [Y]**: Rejected because [specific verified constraint].
- **Option [Z]**: Rejected because [specific verified constraint].

## Consequences
### Positive
- [Concrete benefit]

### Negative / Accepted Risks
- [Concrete cost, complexity, or deferred limitation + mitigation owner]

## Rollout, Rollback & Fitness Checks
- **Migration**: [Expand/contract, feature flag, coexistence window]
- **Rollback**: [Exact abort trigger + reversal step]
- **Fitness check**: [Executable test, lint/layer rule, or metric proving compliance]

## Review Triggers
Reopen this ADR if any trigger occurs:
- [Measurable condition, e.g., latency exceeds threshold for 30 days, major dep EOL, regulatory change]
```

## 5. Repository Integration & Review Checklist

In Konoha, accepted ADRs live in `docs/adr/` (for example `ADR-0001-v3-layer-rules.md` and `ADR-0002-contracts-package.md`). Before approving an ADR at Kage Gate:

- File name follows `ADR-NNNN-kebab-title.md` with sequential numbering.
- Every factual claim cites verified repo paths, tool outputs, or `@chunin` research URLs.
- At least 2 viable options compared with explicit rejection reasons.
- Negative consequences, rollback path, fitness check, and measurable review triggers are populated.
- Cross-domain impacts routed to `@akatsuki` (security/privacy), `@anbu` (ops/migrations), `@jonin` (UI/UX), `@yamanaka` (media/3D), and `@tokubetsu-jonin` (docs) as needed.
- Zero conflict with existing accepted ADRs — or an explicit `Supersedes` link reopening the earlier record.
