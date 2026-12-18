---
name: kage-skill/solution-architecture-cross-domain
description: Cross-domain solution architecture checklist covering business drivers, 7 technical domains, quality attributes, options/tradeoffs, failure modes, migration/rollback, C4 views, contracts, risk registers, and specialist handoffs.
tags:
  - kage
  - solution-architecture
  - cross-domain
  - c4
  - tradeoffs
  - migration
---

# Cross-Domain Solution Architecture

Kage integrates decisions across domains and reviews delivery readiness. Specialist execution belongs to the owning ninja role — never absorb specialist work into an architecture memo.

## 1. Product & Business Drivers

Capture concrete constraints before comparing designs. Missing drivers turn architecture reviews into taste debates.

- **Business objective**: Name the goal — revenue, retention, compliance, cost ceiling, or launch deadline.
- **Users & workloads**: Primary personas and peak concurrency. Record traffic shape too: bursty webhook spikes behave nothing like steady read traffic across global regions.
- **Service targets**: Availability, p95/p99 latency, RPO, RTO. Exact numbers only.
- **Non-goals**: Explicit exclusions. They keep Phase 2 bounded when stakeholders push new scope mid-review.
- **Fixed constraints**: Existing contracts, legal retention windows, team skills, runtime versions, hosting limits, deployment cadence.
- **Economics**: Monthly compute, storage, egress, licensing, and API spend — modeled at baseline and at 10x load so bill shock surfaces before implementation starts.

## 2. Seven Architecture Domains

Walk every domain below for each substantial proposal. Mark unaffected domains `N/A — <reason>` instead of leaving them silent.

| Domain | Core Decisions to Lock Down | Key Failure Trap |
|---|---|---|
| **Application** | Module boundaries, state ownership, sync vs async flows, API contracts, domain invariants | Scattered business rules duplicated across client and server |
| **Platform** | Build/release pipeline, runtime packaging, config injection, feature flags, dependency posture | Unpinned dependencies or environment drift between staging and prod |
| **Infrastructure** | Compute topology, networking, TLS termination, autoscaling, backup/restore, multi-region posture | Single points of failure or unverified disaster-recovery restores |
| **Data** | System of record, schema evolution, partitioning, indexing, caching invalidation, retention/deletion | Unbounded queries, dual-write divergence, or irreversible migrations |
| **Identity, Security & Privacy** | AuthN/AuthZ model (RBAC/ABAC/RLS), secret storage, threat boundaries, PII classification, audit logs | Implicit trust between services or secrets entering logs/prompts |
| **AI, Agentic & MCP** | Tool permissions, prompt-injection barriers, token/cost budgets, determinism, eval gates, human approval | Unbounded tool loops, silent hallucinations, or untrusted context injection |
| **Media & Creative** | Asset pipelines, format/codec budgets, color/accessibility invariants, GPU/CPU fallback, licensing | Oversized payloads, missing provenance, or blocking UI rendering |

## 3. Quality Attributes Matrix

Evaluate competing designs against concrete thresholds rather than vague adjectives.

| Attribute | Concrete Question | Verification Signal |
|---|---|---|
| **Reliability** | Timeout or partial data? | Timeout, backoff, idempotency, dead-letter tests |
| **Performance** | What are baseline and peak p50/p95/p99 latencies on critical paths? | Profiled benchmark on representative fixtures |
| **Scalability** | What saturates at 10x? | Capacity model plus bottleneck test (CPU, I/O, locks, quotas) |
| **Observability** | Can an operator diagnose a fault in under 10 minutes without SSH? | Structured logs, correlation IDs, RED/USE metrics, traces |
| **Resilience** | Does one outage cascade? | Fault injection, circuit breaker, bulkhead, graceful fallback |
| **Availability** | Single node, zone, secret, or cron failure? | Failover drill and health/readiness probes |
| **Maintainability** | Change one concept without editing five layers? | Coupling review, `pnpm check:layers`, ADR clarity |
| **Accessibility** | Keyboard, contrast, focus, screen reader? | Automated a11y scan and manual keyboard traversal |
| **Cost** | What drives marginal spend per tenant, request, job, or AI token? | Unit economics with hard caps |

## 4. Options, Tradeoffs & Failure Modes

Present 2 to 3 distinct options — always include the minimal baseline (do nothing, extend existing module, or use stdlib/existing platform primitive).

1. **Comparable axes**: Rate every option on drivers, quality attributes, security, risk, and ops burden.
2. **Rejection rationale**: Concrete constraints beat opinion. State exact limits that ruled out each losing option.
3. **Failure modes**: Top 3–5 faults per option — dependency outage, partial write, split brain, quota exhaustion, stale cache, privilege escalation, rollback gap.
4. **Blast radius**: Map affected tenants, stores, APIs, CLI/MCP contracts, background jobs, and client builds.
5. **Kill switch**: Disable fast. Specify the flag or isolation toggle that halts the change without redeploying unrelated services.

## 5. Migration, Coexistence & Rollback

Treat schema, contract, and state changes as multi-step sequences. Big-bang cutovers require explicit justification and offline recovery proof.

- **Expand / Contract**: Four steps. Add new fields backward-compatibly, backfill and verify parity, switch readers/writers, then drop the deprecated path only after the soak window closes.
- **Coexistence**: Old and new payloads overlap during rolling deploys. Design for both.
- **Feature-flag gating**: Internal -> canary -> percentage -> full cohort. Halt automatically on error thresholds.
- **Rollback trigger**: Exact metric threshold, exact reversal step, and proof that rollback leaves data intact.
- **Cutover exit**: Zero dual-write drift, orphan rows, or stale flags remaining.

## 6. Architecture Fitness Evidence

Claims in a design brief remain hypotheses until backed by repeatable checks:

- **Boundary checks**: Layer rules and import graphs (`pnpm check:layers`, `pnpm typecheck`, `@konoha/contracts`).
- **Contract tests**: Prove compatibility. Verify HTTP endpoints, MCP tool schemas, CLI flags, events, and database migrations stay backward-compatible under old payloads.
- **Performance baselines**: Identical hardware, before and after — latency, memory, bundle size, token count.
- **Dependency & license checks**: Lockfile audits and SPDX checks (`tests/test_dependency_audit.ts`, `tests/test_dependency_posture.ts`, `tests/test_tarball_copyleft_scan.ts`).
- **Operational probes**: Test health checks, alert dry-runs, and dated backup restores.

## 7. Solution-Architecture Brief Template

Keep briefs scannable (1–2 pages) and link deep detail into ADRs or runbooks.

```markdown
# Solution Brief: [System / Change Name]
- **Status**: Draft | In Review | Approved | Superseded
- **Owners**: Architect (`@kage`) · Delivery (`@anbu`/`@jonin`) · Security (`@akatsuki`)
- **Related ADRs**: [ADR-XXXX](...)

## Drivers & Non-Goals
- Business goal, SLO/SLA, constraints, explicit non-goals.

## Chosen Architecture & Rejected Options
- Summary of chosen design + 2-3 alternatives table with concrete tradeoffs.

## Domain Summary
- Application / Platform / Infrastructure / Data / Identity-Security-Privacy / AI-Agentic-MCP / Media-Creative.

## Interfaces, Data Flows & Failure Modes
- Contracts, PII/authz boundaries, top failure modes, blast radius.

## Migration, Coexistence & Rollback
- Phased rollout steps, abort thresholds, reversible rollback verification.

## Fitness Evidence & Open Risks
- Executable gates, verification owner, residual risk register rows.
```

## 8. C4-Style Views

Produce only the views needed to answer the decision in front of the team. Pair with `kage-skill/mermaid-diagrams` or `kage-skill/drawio-skill` for diagrams.

- **Level 1 — System Context**: Actors, the system boundary, and external dependencies with protocol + trust boundary labels.
- **Level 2 — Container**: Deployable units (web app, API, worker, MCP server, database, queue, object store, cache) with storage engine, runtime, and data-direction arrows.
- **Level 3 — Component**: Internal modules inside one critical container when boundary clarity drives a refactor or risk decision. Skip Level 3 for trivial CRUD services.

Label every arrow with **action + protocol + auth mechanism + data sensitivity** (for example: `Query orders (HTTPS JSON, mTLS + tenant JWT, PII-masked)`).

## 9. Interface & Data-Flow Contracts

Document every boundary that crosses a process, team, trust zone, or persistence layer:

- **Schema & typing**: Version payloads strictly; reject unknown fields when security boundaries require it.
- **Delivery semantics**: Sync or async? Define idempotency key, ordering, timeout, retry cap, and dead-letter path.
- **Error taxonomy**: Machine codes only. Classify retryable vs terminal; never leak stack traces or secrets.
- **Access & tenancy**: Caller identity, tenant key, least-privilege scopes. Fail closed.
- **Data lifecycle**: Source of truth, PII tags, encryption in transit and at rest, retention window, deletion propagation across replicas and backups.

## 10. Risk Register Integration

Record material risks using `kage-skill/risk-assessment` format (`Description`, `Likelihood`, `Impact`, `Risk Level`, `Mitigation`, `Owner`, `Status`). Add architecture-specific fields when tracking technical debt or rollback gaps: `Trigger Signal`, `Fallback / Kill Switch`, and `Review Date`.

## 11. Specialist Handoff Matrix

Kage reviews cross-domain coherence and gates final delivery; specialists execute domain work.

| Work Package | Owning Specialist | Hand Back to `@kage` |
|---|---|---|
| Codebase mapping, call-graph tracing, symbol inventory | `@genin` | Verified file/line evidence & blast-radius map |
| External docs, standards, vendor pricing, CVEs, prior art | `@chunin` | Cited source brief with URLs & dates |
| Threat model, security audit, authz, dependency/SBOM review | `@akatsuki` | `security_reviewed` verdict, findings & residual risks |
| Backend services, DB migrations, infra, CI/CD, ops hardening | `@anbu` | Passing tests, migration/rollback proof, telemetry |
| UI/UX flows, design systems, frontend performance, a11y | `@jonin` | Component states, responsiveness, a11y & perf metrics |
| 2D/3D assets, motion, shaders, storyboards, rendered media | `@yamanaka` | Verified media deliverables, codec/size/fallback metrics |
| Specs, ADRs polish, runbooks, release notes, PDF/DOCX/PPTX/XLSX | `@tokubetsu-jonin` | Fact-checked docs, `docs_ai_detector` quality report |
| Multi-agent routing, task state, HITL gates, worktree control | `@sannin` | Gate approvals, circuit-breaker status, task artifacts |
