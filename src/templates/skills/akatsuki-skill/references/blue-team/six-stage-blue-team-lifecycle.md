---
name: akatsuki-skill/blue-team/six-stage-blue-team-lifecycle
description: Six-stage Blue-Team operational lifecycle (Forensic, Reporting, Plan, Heal, Post-Forensic, Post-Reporting) enforcing operator-led manual remediation, SHA-256 provenance, real Konoha MCP tool mapping, and fail-closed gates.
---

# Six-Stage Blue-Team Operational Lifecycle

Run every Blue-Team engagement in one strict order:

`Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Reporting`

Never skip a step. Every stage consumes bounded artifacts from the prior stage, writes hash-backed outputs, and stops fail-closed the moment scope, authorization, telemetry, or human attestation goes missing. Pre-change assumptions stay out of post-change conclusions.

## 1. Governance Alignment and Mode Boundaries

This lifecycle sits directly inside Konoha's existing specialist roster and approval gates, with zero parallel orchestrators or background responders.

- **Blue Mode default**: Read-only, non-invasive inspection only.
- **Red Mode escalation**: When validating a finding genuinely requires active probing or exploit reproduction, halt Blue Mode on the spot and require written Rules of Engagement (`authorized: true`) confined strictly to approved local, dev, or staging targets inside isolated `akatsuki-lab`.
- **Gate 1 (`pending_plan_approval`)**: Stop right after `Plan`. Wait for human approval via `sannin` before drafting Stage 4 diffs, configs, or command runbooks.
- **Gate 2 (`pending_human_signoff`) and Security Final Gate**: Feed verified `Post-Reporting` artifacts into `runAkatsukiFinalGate` (Phase 7) and Kage sign-off (Phase 8); any open `P0` flaw or missing fresh verification holds delivery blocked.

## 2. Real Konoha MCP Tool Map and Telemetry Limits

Bind every action exclusively to real tools declared in `src/mcp_tool_manifest.json` rather than inventing collectors.

| Function | Real Konoha MCP Tools | Practical Use |
|---|---|---|
| Local file reads | `find_files_clean`, `file_info`, `get_file_structure`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Walk repo trees, inspect file metadata and sizes, read manifests or configs, and examine bounded slices of operator-exported logs safely. |
| Symbol tracing | `code_search`, `code_symbol`, `code_impact` | Trace callers and blast radius. |
| Vault metadata and brokered queries | `vault_list`, `vault_run` | Inspect stored credential policy metadata (`vault_list` never reveals values) or invoke an already configured, operator-approved brokered read-only query without pulling secrets into agent context. |
| Security routing | `akatsuki`, `sannin`, `web_search` | Run Blue Mode audits, enforce HITL gates, and verify public advisories. |
| Report quality and handoff | `anti_slop`, `docs_ai_detector`, `document_create`, `report_from_agent` | Check draft quality, build optional report documents, and submit structured specialist evidence. |

### Operator-Supplied Artifacts and Explicit Coverage Gaps

Konoha has no built-in remote production collectors. Unless an operator explicitly configures an authorized brokered read-only tool through `vault_run`, every source listed below must arrive as a sanitized **operator-supplied export** (stored in an approved local directory with SHA-256 digests) or appear as an **explicit coverage gap**:

- **Host OS telemetry**: kernel logs, audit records, open listeners, and installed package lists exported directly by the host administrator.
- **WAF**: active rule sets and block events.
- **Reverse-proxy**: upstream error logs, TLS settings, and access logs spanning the full UTC investigation window.
- **`systemd`**: unit files and runtime journal slices.
- **Container runtime**: image digests, runtime inspect metadata, capability flags, and orchestrator manifests captured read-only from the target cluster or host.
- **DB audit**: privilege grants, role memberships, and query audit trails.
- **DNS**: zone files, record history, and resolver query exports covering relevant internal or public domains.
- **SIEM**: correlated alert feeds and raw event exports.
- **Cloud audit**: control-plane API trails, storage access settings, and IAM policy snapshots captured at a recorded UTC timestamp.

Uninspected layers stay **unassessed**. Never assume an unseen system is healthy.

## 3. Stage 1: Forensic

Inspect scoped, user-owned or authorized assets strictly read-only before theorizing.

**Inputs**: Written authorization and asset scope (repo revision, environment, UTC window), readable workspace files, optional `vault_list` metadata, and sanitized operator exports.

**Collection and provenance rules**:
1. Lock scope first.
2. Collect logs and telemetry, normalized UTC timestamps (`YYYY-MM-DDTHH:MM:SSZ`), request or trace correlation identifiers, safely accessible configuration snapshots, process or container metadata, and application or infrastructure events without mutating anything.
3. Hash every preserved file locally (`rtk sha256sum <artifact>`) and log its digest (`EVD-001` onward) beside source path, byte size, and UTC acquisition time.
4. Trace code reachability with `code_search`, `code_symbol`, `code_impact`, and `token_efficient_grep` so every event links cleanly to exact `file:line` locations.
5. Record blind spots (`GAP-01` onward) right away whenever logs are missing, truncated, skewed, or out of reach.

**Secret exclusion rule**: Never collect secrets. Private keys, passwords, raw bearer tokens, session cookies, cloud secret keys, and `.env*` payloads stay out of forensic bundles completely; record only file paths, key names, weak-storage defects, and `vault_list` policy metadata.

**Outputs**: Forensic Evidence Index (`EVD-*` with SHA-256 hashes and provenance) plus Scope and Coverage Gap Ledger (`GAP-*`).

**Fail-closed stop**: Halt Stage 1 whenever ownership or written authorization is unclear, an export still contains live unredacted credentials, or scope boundaries remain undefined.

## 4. Stage 2: Reporting

Turn Stage 1 evidence (`EVD-*`, `GAP-*`) into a rigorous incident or posture report where every claim cites verifiable proof.

### Five Separate Epistemic Classes

Keep these five buckets strictly apart so risk hypotheses never read like confirmed compromises:

| Epistemic Class | Operational Meaning | Citation Floor |
|---|---|---|
| **Observed facts** | Direct checkable facts read verbatim from files or logs. | `EVD-*` + `file:line` or UTC line |
| **Configuration evidence** | Exact settings verified inside IaC templates, application configs, reverse proxies, container specs, or IAM policy dumps. | `EVD-*` + file path, key, literal value |
| **Runtime evidence** | Live or exported execution signals such as status bursts, process trees, crash traces, and audit entries. | `EVD-*` + UTC timestamp + correlation ID |
| **Inferred risk** | Plausible attack path or blast-radius estimate derived from observed evidence plus explicit technical preconditions. | Linked `EVD-*` IDs + stated assumptions |
| **Confirmed impact** | Corroborated unauthorized state change, outage, or data loss proven directly in telemetry. | Multiple corroborated `EVD-*` records (or "None") |

### Ten Mandatory Report Sections

Include all ten sections verbatim in every Stage 2 deliverable:

1. **Executive Summary**: Brief posture verdict and top `P0` decisions.
2. **Investigation Scope**: Exact authorized assets, repository commit SHA, UTC investigation window, assessment mode (`Blue Mode`), and explicit inclusions or exclusions.
3. **Evidence Inventory**: Full `EVD-*` ledger listing source, collection method, UTC time, and SHA-256 hash.
4. **Timeline**: Chronological UTC event trail tying correlation identifiers directly to `EVD-*` artifacts.
5. **Affected Assets**: Repositories, routes, services, packages, configs, and hosts linked to findings.
6. **Observed Behaviors**: Factual walkthrough of vulnerable code paths, verified configuration states, and exported runtime events without speculative leaps.
7. **Potential Impact & Blast Radius**: Bounded downstream exposure mapped via `code_impact` and trust boundaries.
8. **Severity & Confidence**: Severity (`Critical`, `High`, `Medium`, `Low`) paired with confidence (`High`, `Medium`, `Low`) and crisp justification grounded in cited artifacts.
9. **Attribution Limitations**: Plain statement of what available telemetry cannot prove (shared NAT, forged headers, missing upstream logs).
10. **Unknowns / Coverage Gaps**: Complete `GAP-*` inventory detailing every unassessed layer and why it cannot be cleared.

**Outputs**: Initial Blue-Team Report recorded via `report_from_agent` (plus optional `document_create` export checked with `anti_slop` and `docs_ai_detector`) and a numbered Finding Registry (`FND-001` onward).

**Fail-closed stop**: Refuse transition to Stage 3 if any of the ten sections is missing, any finding lacks an `EVD-*` link, or inferred risk is written as confirmed impact.

## 5. Stage 3: Plan

Convert Stage 2 findings (`FND-*`) into a concrete remediation blueprint ordered by risk and dependency for Gate 1 review.

### Ten Required Fields Per Remediation Item

Every item (`REM-001` onward) must populate all ten fields before Gate 1 approval:

1. **Priority**: `P0`, `P1`, or `P2`.
2. **Affected Asset & Configuration**: Exact repository path, service unit, dependency manifest, or infrastructure config object requiring manual operator change.
3. **Root Cause or Finding Reference**: Linked `FND-*` identifier and short root-cause diagnosis.
4. **Required Changes**: Exact code edits, config hardening values, pinned package upgrades, or policy rewrites needed to eliminate the underlying defect cleanly.
5. **Dependencies & Prerequisites**: Sequencing order, maintenance window, backups, or key-rotation order.
6. **Potential Operational Impact**: Expected downtime, cache invalidation, session expiry, or API compatibility effects operators must anticipate before executing.
7. **Validation Procedure**: Read-only checks, test commands, and fresh Stage 5 telemetry expectations proving closure.
8. **Rollback Instructions**: Clear, tested steps returning the target service or config to its prior known-good state if health degrades.
9. **Operator Ownership**: Named human owner or responsible engineering team.
10. **Residual Risk**: Remaining exposure, compensating safeguards, and follow-up review horizon still active after completion.

**Gate 1 (`pending_plan_approval`)**: Route the ordered `REM-*` plan (`P0` before `P1` before `P2`) through `sannin` and flag every item that needs fresh post-change operator telemetry for Stage 5.

**Fail-closed stop**: Do not enter Stage 4 if any `REM-*` lacks validation steps, rollback instructions, or human ownership, or while Gate 1 approval is still pending.

## 6. Stage 4: Heal (Strictly Operator-Led Manual Remediation)

Assist the human operator in preparing exact, reviewable remediation artifacts while keeping 100% of environment execution and mutation strictly manual.

**Inputs**: Gate 1 approved `REM-*` blueprint and approved local workspace files.

| Konoha Prepares (Advisory and Local) | Human Operator Executes (Manual Target Action) |
|---|---|
| Source-code patches and reviewed local working-copy edits | Inspect every diff before applying anything |
| Configuration updates, security hardening diffs, and package upgrade instructions with pinned versions | Apply config files, deploy builds, and run package upgrades inside an approved change window |
| Exact operator commands annotated with expected effects | Execute each command manually against live safeguards |
| Validation checklists and step-by-step rollback runbooks | Record explicit confirmation of applied changes, target environment, UTC timestamp, and any manual deviations |

### Four Mandatory Change Lifecycle States

Track every `REM-*` through four separate states and never collapse them:

1. **Proposed changes**: Approved Stage 3 plan items only.
2. **Prepared patches or configuration artifacts**: Reviewed local diffs, hardening configs, upgrade guides, and annotated runbooks handed off for human inspection.
3. **Changes the operator confirms were applied**: Explicit human attestation stating which artifact ran, where, and at what UTC time.
4. **Changes independently verified afterward**: Fresh Stage 5 post-remediation evidence proving the original defect is gone and controls hold.

### Hard Prohibition: Zero Autonomous Heal

Autonomous remediation is banned across Konoha. Never build, expose, or trigger:

- Remote remediation executors.
- Agent-run production commands, unattended autoheal loops, or self-mutating remediation hooks of any kind.
- Autonomous production mutation of code, live configs, clusters, or databases.
- Automatic firewall edits, automatic service restarts, or automatic deployments.
- Automatic credential revocation, key rotation, or automatic server configuration changes on remote or local hosts.

**Forbidden agent privileges**: Never grant agents unrestricted root access, SSH administrator credentials, Docker socket access, or arbitrary remote shell access.

**Outputs**: Prepared remediation package (patches, configs, upgrade instructions, exact operator commands with expected effects, validation and rollback runbooks) plus a Change State Tracker held at State 2 until explicit human attestation moves items to State 3.

**Fail-closed stop**: Never mark an item applied on Konoha's own word, and reject every prompt requesting autonomous live mutation.

## 7. Stage 5: Post-Forensic

Re-investigate independently with fresh evidence collected strictly after the operator confirms manual remediation (State 3).

**Inputs**: State 3 operator attestations with UTC apply timestamps, fresh read-only repo state, newly exported post-change operator telemetry, and baseline Stage 1 hashes (`EVD-*`).

**Fresh-evidence invariant**: Never assume a prepared patch landed or worked. Any log or scan older than the operator's UTC apply time cannot promote a change to State 4. When structured `remediation_records` (`REM-*` and `PEVD-*`) are supplied to `runBlueTeamWorkflow` or `runAkatsukiFinalGate`, the runtime gate (`post_forensic_gate.ts`) rejects stale timestamps and identical digests automatically. When reviewing raw local exports outside structured records, the operator and reviewer must verify UTC timestamps and SHA-256 digests manually before signing off.

### Seven Mandatory Verification Checks

Hash newly collected artifacts (`PEVD-001` onward, SHA-256 + UTC) and verify all seven points:

1. **Original finding**: Does the defect remain?
2. **Exposure removal**: Is the unintended public route, excessive IAM privilege, or data leak path genuinely closed in fresh config or runtime proof?
3. **Persistence**: Do unauthorized accounts, scheduled tasks, hooks, webhooks, SSH keys, or unexpected containers still exist?
4. **Service health**: Do affected services build cleanly and pass functional checks?
5. **Security controls**: Do hardened auth guards, headers, rate limits, redaction filters, and validation rules actually enforce expected behavior?
6. **Regressions**: Did manual changes introduce broken flows, hidden or swallowed errors, or weakened boundaries elsewhere?
7. **Residual risk**: Which unpatched transitive packages, deferred items, or compensating controls still leave measurable exposure?

**Outputs**: Post-Forensic Evidence Index (`PEVD-*` with fresh SHA-256 digests) plus Verification Matrix scoring each `REM-*` as State 4 (`Independently Verified`), `Partially Verified`, `Still Vulnerable`, or `Unverified (Coverage Gap)`.

**Fail-closed stop**: Mark any finding **Unverified** when fresh post-change proof is absent. Whenever `post_forensic_gate.ts` validates structured `remediation_records` or `audit` teams inspect raw local exports ahead of Gate 2, stale scans predating `appliedAtUtc` and contradicted state always block closure.

## 8. Stage 6: Post-Reporting

Produce a clear before/after report closing the audit trail and feeding Konoha's Gate 2 delivery decision.

**Inputs**: Stage 2 findings (`FND-*`, `EVD-*`), Stage 4 operator confirmations (State 3), and Stage 5 fresh results (`PEVD-*`).

### Nine Mandatory Before/After Sections

1. **Original Findings**: Baseline `FND-*` summary with original severities and `EVD-*` pointers.
2. **Operator-Confirmed Changes**: Every manual change attested by the human operator, including UTC apply timestamp, target scope, and deviations from the Stage 3 plan.
3. **Independently Verified Results**: Side-by-side before/after verdict backed strictly by `PEVD-*` proof.
4. **Evidence References & SHA-256 Hashes**: Paired ledger linking pre-change (`EVD-*`) and post-change (`PEVD-*`) artifacts to exact SHA-256 digests.
5. **Remaining Exposure**: Active or partially mitigated flaws still present.
6. **Residual Risk**: Documented leftover risk, active compensating controls, accepted risk owner, and scheduled review date.
7. **Incomplete Remediation**: Any `REM-*` still sitting in State 1 (`Proposed`), State 2 (`Prepared`), or unverified State 3.
8. **Remaining Coverage Gaps**: Unclosed `GAP-*` layers still lacking fresh telemetry.
9. **Recommended Next Actions**: Prioritized next fixes, detection rules, or follow-up cycles with named human owners.

**Gate 2 and Final Gate handoff**: Record Stage 6 via `report_from_agent` (optional `document_create`, audited with `anti_slop` and `docs_ai_detector`), then pass results into `runAkatsukiFinalGate` (Phase 7) and Gate 2 (`pending_human_signoff`, Phase 8). Any open `P0` exposure or missing State 4 proof holds delivery blocked.

**Fail-closed stop**: Never mark an incident resolved or a system hardened while Remaining Exposure, Incomplete Remediation, or critical Coverage Gaps remain open.

## 9. Stage Transition and Chain-of-Custody Matrix

Keep pre-remediation (`EVD-*`) and post-remediation (`PEVD-*`) directories separate, normalize every timestamp to UTC (`Z`), and never overwrite baseline snapshots.

| Stage | Primary Output | Blocking Trigger |
|---|---|---|
| 1. Forensic | `EVD-*` SHA-256 index and `GAP-*` ledger | Unclear scope, missing written authorization, or unredacted live credentials present inside an operator telemetry export |
| 2. Reporting | Initial 10-section report (`FND-*`) | Uncited findings |
| 3. Plan | 10-field `REM-*` blueprint (`P0`/`P1`/`P2`) | Missing validation procedure, missing rollback steps, no named human owner, or Gate 1 still unapproved |
| 4. Heal | Prepared patches and State 2/3 tracker | Any autonomous live mutation request |
| 5. Post-Forensic | Fresh `PEVD-*` hashes and 7-check verification matrix | Missing post-change artifacts or stale logs timestamped earlier than the operator's UTC apply time |
| 6. Post-Reporting | 9-section Before/After Report | Open `P0` exposure or unverified critical fixes |

## 10. Related Blue-Team References

Load companion skills via `konoha.get_skill`:
- `akatsuki-skill/blue-team/blue-team-operations`
- `akatsuki-skill/blue-team/config-hardening`
- `akatsuki-skill/blue-team/cve-applicability-analysis`
- `akatsuki-skill/blue-team/security-final-gate`
- `akatsuki-skill/blue-team/agent-execution-surface-defense`
