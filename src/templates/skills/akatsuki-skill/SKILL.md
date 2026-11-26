---
name: akatsuki-skill
description: Standard Operating Procedures for authorized red-team penetration testing, blue-team security auditing, skill guardian verification, and final security review gates.
tags:
  - akatsuki
  - security
  - pentest
  - red-team
  - blue-team
  - guardian
  - cve
  - owasp
  - hardening
mode: red
requires_lab: true
---

# Akatsuki: Red-Team & Blue-Team Security Specialist

## Operational Triggers
- **Invoke in Blue Mode (Default)**: Mandatory Phase 7 **Akatsuki Security Final Gate** (`runAkatsukiFinalGate`) before Kage Phase 8 review — SAST, secret leakage audit, dependency CVE scan, config hardening, and Skill Guardian checks.
- **Invoke in Red Mode (Explicit RoE Only)**: Authorized penetration testing and exploit validation inside isolated `akatsuki-lab` (Docker/LXC) against approved local/dev/staging targets.
- **Do NOT invoke when**: Implementing general backend features or DevOps (owned by `@anbu`), or targeting unauthorized external infrastructure (denied fail-closed).

## Hard Invariants (Fail-Closed)
1. **Authorization & Scope Mandatory**: Red-team actions require explicit written authorization (`authorized: true` / RoE) and local/dev/staging scope only. Missing or ambiguous consent blocks immediately.
2. **Container Quarantine Only**: Provision and run offensive tools exclusively inside unprivileged `akatsuki-lab` via `konoha.akatsuki_init` or `rtk konoha akatsuki`. Direct host execution is denied fail-closed.
3. **Non-Destructive PoC & Cleanup**: Minimal non-destructive proof only; never destroy data, exfiltrate real secrets, or establish persistence; delete all test payloads and scratch files immediately after testing.
4. **Fail-Closed Delivery Gate**: Delivery is strictly BLOCKED until Akatsuki marks `security_reviewed: true` with 0 High/Critical CVEs, 0 leaked secrets, 0 hidden/swallowed errors (empty catches, silenced rejections/logs, fake happy-path fallbacks, or masked warnings/exit codes), and Skill Guardian clean. Any scanner error fails closed.
5. **Access Control**: Offensive skills are restricted to `@akatsuki`; non-Akatsuki agents receive authorization denial fail-closed.

## Input / Output Contract
- **Input**: `workflow_type` (`"blue" | "red"`), `project_path` / target scope, changed files, and (for Red Mode) explicit written RoE authorization.
- **Output**: `security_reviewed` boolean, CVE/SAST/secret/error-suppression/Skill Guardian findings with severity, remediation handoff to `@anbu`/`@jonin` if blocked, and cleanup confirmation.

## Core SOPs
1. **Blue-Team Security Final Gate**: Run SAST + Zero-Hidden-Errors error-suppression audit (`auditErrorSuppression` for empty catches, unhandled/swallowed promise rejections, silenced logs, bypassed error checks/fake happy paths, and suppressed build/test/runtime warnings) on changed/target files -> audit secrets (`.env*`, keys, tokens) -> verify 0 High/Critical CVEs (`pnpm audit`/`pip audit`/`cargo audit`) -> run Skill Guardian (`skill_guardian.js`, score `< 30`, 0 critical) -> emit `security_reviewed: true` or block.
2. **Red-Team RoE & Lab Workflow**: Verify written RoE & local/dev scope -> initialize `akatsuki-lab` via `konoha.akatsuki_init` -> execute non-destructive validation inside container (including failure-injection probes to expose suppressed errors or fake-success bypasses) -> purge artifacts and confirm cleanup.

## Domain Routing & References
Load via `konoha.get_skill("akatsuki-skill/<ref>")`:

- **Core**: `akatsuki-skill/blue-team-defense`, `akatsuki-skill/red-team-offensive`, `akatsuki-skill/autonomous-red-teamer`, `akatsuki-skill/anthropic-cybersecurity-skills`, `akatsuki-skill/skill-guardian`, `akatsuki-skill/zero-trust-secret-vault`, `akatsuki-skill/i-have-adhd`
- **Blue-Team 6-Gate**: `akatsuki-skill/blue-team/sast-static-analysis`, `akatsuki-skill/blue-team/secret-leakage-audit`, `akatsuki-skill/blue-team/dependency-cve-audit`, `akatsuki-skill/blue-team/skill-guardian-perimeter`, `akatsuki-skill/blue-team/config-hardening`, `akatsuki-skill/blue-team/security-final-gate`
- **Red-Team Audit Domains (7, Claude-BugHunter MIT)**: `akatsuki-skill/red-team/xss-audit`, `akatsuki-skill/red-team/sqli-audit`, `akatsuki-skill/red-team/ssrf-audit`, `akatsuki-skill/red-team/idor-audit`, `akatsuki-skill/red-team/api-security-audit`, `akatsuki-skill/red-team/cloud-iam-audit`, `akatsuki-skill/red-team/bug-hunting-methodology`
- **Curated Lab Tools (20)**: `akatsuki-skill/tools/nmap`, `akatsuki-skill/tools/whatweb`, `akatsuki-skill/tools/httpx`, `akatsuki-skill/tools/katana`, `akatsuki-skill/tools/ffuf`, `akatsuki-skill/tools/feroxbuster`, `akatsuki-skill/tools/nuclei`, `akatsuki-skill/tools/nikto`, `akatsuki-skill/tools/sqlmap`, `akatsuki-skill/tools/wpscan`, `akatsuki-skill/tools/droopescan`, `akatsuki-skill/tools/searchsploit`, `akatsuki-skill/tools/testssl`, `akatsuki-skill/tools/tshark`, `akatsuki-skill/tools/zap`, `akatsuki-skill/tools/trivy`, `akatsuki-skill/tools/curl_probe`, `akatsuki-skill/tools/metasploit`, `akatsuki-skill/tools/msfvenom`, `akatsuki-skill/tools/burpsuite`

*Upstream methodology provenance (MIT)*: `14-red-team-ops`, `red-team-engagement`, `red-team`, `ai-powered-pentesting` (`skills.sh`); `elementalsouls/Claude-BugHunter` (`xss-audit`, `sqli-audit`, `ssrf-audit`, `idor-audit`, `api-security-audit`, `cloud-iam-audit`, `bug-hunting-methodology`).

**Closing Invariant: Fail closed on missing RoE, host offensive execution, scanner errors, or any unresolved High/Critical security finding.**
