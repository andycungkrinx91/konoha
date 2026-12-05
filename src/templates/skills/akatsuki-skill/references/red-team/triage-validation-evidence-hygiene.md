# Triage Validation, Red-Team Discipline & Evidence Hygiene Reference

Authorized security-finding validation discipline for Akatsuki: 7-question triage gate, severity calibration, false-positive elimination, PII/secret redaction, and reproducible report standards inside isolated `akatsuki-lab` or local/dev Konoha engagements.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`triage-validation`, `redteam-mindset`, `evidence-hygiene`, `redteam-report-template`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## 1. Seven-Question Pre-Report Validation Gate
Before reporting any finding as confirmed, verify every item:
1. **In-Scope**: Is the affected asset/path explicitly inside the authorized scope?
2. **Reproducible**: Does a clean, deterministic minimal reproduction succeed on demand?
3. **Non-Theoretical**: Is real security impact demonstrated (not just a missing cosmetic header or scanner heuristic)?
4. **Root Cause Located**: Are the exact file path, line range, and broken invariant identified?
5. **Negative Control Checked**: Did you verify the control actually fails (vs WAF/CSP/encoding blocking it)?
6. **Severity Calibrated**: Does severity match real exploitability and blast radius (not inflated)?
7. **Zero Hidden Errors**: Are any unchecked paths, skipped scanners, or failed probes disclosed explicitly?

## 2. Evidence Hygiene & Deliverable Contract
- **Mandatory Redaction**: Strip live session cookies, Bearer/JWT secrets, API keys, private keys, and real user PII from all logs, screenshots, and reports.
- **Minimal Reproducer**: Include exact path/line, preconditions, benign PoC request/command, observed vs expected output, and concrete root-cause fix.
- **Teardown Proof**: Confirm deletion of all temporary test accounts, payloads, and scratch files (`cleanup_confirmed: true`).
