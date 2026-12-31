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
1. **Blue-Team Security Final Gate**: Run SAST + Zero-Hidden-Errors error-suppression audit (`auditErrorSuppression` for empty catches, unhandled/swallowed promise rejections, silenced logs, bypassed error checks/fake happy paths, and suppressed build/test/runtime warnings) on changed/target files -> audit secrets (`.env*`, keys, tokens, Vault 7-gate `--reveal` locks, `konoha vault doctor` / `audit`) -> verify 0 High/Critical CVEs (`pnpm audit`/`pip audit`/`cargo audit`, optionally enriched with read-only local `konoha.cve_lookup` evidence while keeping the fixed 6-stage `Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Report` lifecycle, operator-led manual Heal, and `matched` / `not matched` / `unresolved` verdicts) -> run Skill Guardian (`skill_guardian.ts`, score `< 30`, 0 critical) -> emit `security_reviewed: true` or block.
2. **Red-Team RoE & Lab Workflow**: Verify written RoE & local/dev scope -> initialize `akatsuki-lab` via `konoha.akatsuki_init` -> execute non-destructive validation inside container (including failure-injection probes to expose suppressed errors or fake-success bypasses) -> purge artifacts and confirm cleanup.

## Domain Routing & References
Load via `konoha.get_skill("akatsuki-skill/<ref>")`:

- **Core**: `akatsuki-skill/blue-team-defense`, `akatsuki-skill/red-team-offensive`, `akatsuki-skill/autonomous-red-teamer`, `akatsuki-skill/anthropic-cybersecurity-skills`, `akatsuki-skill/skill-guardian`, `akatsuki-skill/zero-trust-secret-vault`, `akatsuki-skill/i-have-adhd`
- **Blue-Team 6-Gate & Ops (39)**: `akatsuki-skill/blue-team/sast-static-analysis`, `akatsuki-skill/blue-team/secret-leakage-audit`, `akatsuki-skill/blue-team/dependency-cve-audit`, `akatsuki-skill/blue-team/skill-guardian-perimeter`, `akatsuki-skill/blue-team/config-hardening`, `akatsuki-skill/blue-team/security-final-gate`, `akatsuki-skill/blue-team/blue-team-operations`, `akatsuki-skill/blue-team/cve-applicability-analysis`, `akatsuki-skill/blue-team/autonomous-pentester-defense`, `akatsuki-skill/blue-team/agent-execution-surface-defense`, `akatsuki-skill/blue-team/six-stage-blue-team-lifecycle`, `akatsuki-skill/blue-team/strix-defense`, `akatsuki-skill/blue-team/artex-defense`, `akatsuki-skill/blue-team/shannon-defense`, `akatsuki-skill/blue-team/pentestgpt-defense`, `akatsuki-skill/blue-team/pentagi-defense`, `akatsuki-skill/blue-team/pqc-infrastructure-readiness`, `akatsuki-skill/blue-team/extended-pentest-harness-registry`, `akatsuki-skill/blue-team/pentest-harness-archetype-defense`, `akatsuki-skill/blue-team/airecon-defense`, `akatsuki-skill/blue-team/antifox-defense`, `akatsuki-skill/blue-team/bugtraceai-defense`, `akatsuki-skill/blue-team/cairn-defense`, `akatsuki-skill/blue-team/cyberstrike-defense`, `akatsuki-skill/blue-team/cyberstrikeai-defense`, `akatsuki-skill/blue-team/decepticon-defense`, `akatsuki-skill/blue-team/hexstrike-ai-defense`, `akatsuki-skill/blue-team/luan1aoagent-defense`, `akatsuki-skill/blue-team/neurosploit-defense`, `akatsuki-skill/blue-team/openhack-defense`, `akatsuki-skill/blue-team/pentest-swarm-ai-defense`, `akatsuki-skill/blue-team/pentestcode-defense`, `akatsuki-skill/blue-team/pojun-defense`, `akatsuki-skill/blue-team/redamon-defense`, `akatsuki-skill/blue-team/redcell-defense`, `akatsuki-skill/blue-team/sapper-v2-defense`, `akatsuki-skill/blue-team/scopeweaver-defense`, `akatsuki-skill/blue-team/t3mp3st-defense`, `akatsuki-skill/blue-team/xalgorix-defense`
- **Red-Team Audit Domains (14, Claude-BugHunter CC BY 4.0)**: `akatsuki-skill/red-team/xss-audit`, `akatsuki-skill/red-team/sqli-audit`, `akatsuki-skill/red-team/ssrf-audit`, `akatsuki-skill/red-team/idor-audit`, `akatsuki-skill/red-team/api-security-audit`, `akatsuki-skill/red-team/cloud-iam-audit`, `akatsuki-skill/red-team/bug-hunting-methodology`, `akatsuki-skill/red-team/auth-oauth-jwt-audit`, `akatsuki-skill/red-team/csrf-cors-session-audit`, `akatsuki-skill/red-team/rce-ssti-deserialization-audit`, `akatsuki-skill/red-team/business-logic-race-audit`, `akatsuki-skill/red-team/llm-ai-rag-security-audit`, `akatsuki-skill/red-team/k8s-cicd-supply-chain-audit`, `akatsuki-skill/red-team/triage-validation-evidence-hygiene`
- **Curated Lab Tools (20)**: `akatsuki-skill/tools/nmap`, `akatsuki-skill/tools/whatweb`, `akatsuki-skill/tools/httpx`, `akatsuki-skill/tools/katana`, `akatsuki-skill/tools/ffuf`, `akatsuki-skill/tools/feroxbuster`, `akatsuki-skill/tools/nuclei`, `akatsuki-skill/tools/nikto`, `akatsuki-skill/tools/sqlmap`, `akatsuki-skill/tools/wpscan`, `akatsuki-skill/tools/droopescan`, `akatsuki-skill/tools/searchsploit`, `akatsuki-skill/tools/testssl`, `akatsuki-skill/tools/tshark`, `akatsuki-skill/tools/zap`, `akatsuki-skill/tools/trivy`, `akatsuki-skill/tools/curl_probe`, `akatsuki-skill/tools/metasploit`, `akatsuki-skill/tools/msfvenom`, `akatsuki-skill/tools/burpsuite`

*Upstream methodology provenance*: `14-red-team-ops`, `red-team-engagement`, `red-team`, `ai-powered-pentesting` (`skills.sh`, MIT); [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (Copyright (c) 2026 Sachin Sharma; skill/doc content licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), code MIT; adapted for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external perimeter, OSINT, CAPTCHA-bypass, and upstream installer scripts excluded).

**Closing Invariant: Fail closed on missing RoE, host offensive execution, scanner errors, or any unresolved High/Critical security finding.**
