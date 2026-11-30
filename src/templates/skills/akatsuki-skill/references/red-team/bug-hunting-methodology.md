# Structured Bug-Hunting Methodology, Zero-Hidden-Errors & Evidence Hygiene

Operational discipline for Akatsuki authorized security audits: engagement-mode framing, multi-perspective threat reasoning, strict Zero-Hidden-Errors reporting, and evidence redaction.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`bb-methodology` and `evidence-hygiene`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## 1. Phase 0 — Engagement Mode & Scope Confirmation (Mandatory First)
Confirm mode and written authorization before inspecting any target:
| Mode | Deliverable Expectation | Fail-Closed Rule |
|---|---|---|
| **Red-Team Assessment** | Hygiene observations, recon coverage, controlled non-destructive chains, and teardown proof | Block missing RoE, host offensive runs, or external targets |
| **Pentest (Signed Scope)** | Reproducible impact-verified vulnerabilities + positive control tests within scope | Block out-of-scope hosts/endpoints |
| **Blue-Team Code / Security Gate** | SAST, Error-Suppression audit (`auditErrorSuppression`), CVEs, secrets, Skill Guardian | Block on any unresolved High/Critical finding |

## 2. Multi-Perspective Threat Modeling Matrix
Analyze target systems across all 6 perspectives before running probes:
1. **Horizontal Boundary**: Can Peer A (`user_a`) read or mutate Peer B (`user_b`) resources (`hunt-idor`)?
2. **Vertical Boundary**: Can standard roles invoke privileged/admin routes or tamper role attributes (`mass assignment`)?
3. **Trust Boundaries & Client Disabling**: Re-submit requests directly bypassing UI validation, hidden fields, or client-side role cookies.
4. **Developer & Version Asymmetry**: Audit sibling routes (`v1` vs `v2`), legacy mobile endpoints, parameter-name drift (`userId` vs `user_id`), and raw ORM glue.
5. **State & Concurrency**: Race conditions on coupon/quota/invite acceptance and post-revocation token reuse.
6. **Chaining**: Combine low-signal disclosures (internal IDs, CloudWatch RUM `guestRoleArn`, SSRF) into concrete architectural risk paths.

## 3. Zero-Hidden-Errors Verification Discipline
- Never suppress, swallow, or mask failed scanner checks, non-zero exit codes, HTTP error traces, or parsing failures (`konoha-maintenance-rules.md` Section 9).
- Report negative controls cleanly: document tested inputs that returned safe encoding, `403`, or zero OOB callbacks alongside confirmed findings.
- Retract any candidate hypothesis that fails OOB or differential confirmation (never stretch WAF noise into a false vulnerability claim).

## 4. Evidence Hygiene & Redaction Protocol
- **Always Redact**: Live session cookies (`Cookie` / `Set-Cookie`), `Authorization` Bearer/JWT secrets, API keys, private keys, and real users' PII (emails, phones, addresses, full names) in saved screenshots, HAR logs, and PDF reports (`akatsuki_redteam_report.pdf`).
- **Keep Visible for Triage**: Synthetic test account IDs/roles, trace correlation IDs (`x-request-id`), endpoint routes, status codes, and exact reproducible diffs.
- **Post-Assessment Cleanup**: Delete all temporary scratch scripts, mock test accounts, and container artifacts (`cleanup_confirmed: true`) immediately after verification.
