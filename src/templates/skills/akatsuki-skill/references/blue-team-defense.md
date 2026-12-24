# Blue-Team Defensive Security Workflow

The Blue-Team Defender workflow is a comprehensive, non-invasive security audit executed by Akatsuki.

## Operational Lifecycle

1. **Scope & Asset Identification**:
   - Discover modified and sensitive code paths (controllers, auth handlers, database queries, parsers).
   - Enumerate external dependencies (`package.json`, `requirements.txt`, `go.mod`, `Cargo.toml`).

2. **Defensive Inspections**:
   - **Secret Scanning**: Check for exposed credentials, API keys, tokens, `.env` files.
   - **Static Analysis & Sanitization**: Verify parameterized queries, HTML encoding, boundary validation.
   - **Zero-Hidden-Errors & Suppression Audit**: Actively flag empty `catch` blocks, ignored/swallowed promise rejections, silenced logs or `stderr`, bypassed error checks, fake happy-path fallback returns, and suppressed build/test/runtime warnings (`high`/`critical` severity).
   - **Skill Guardian Perimeter**: Evaluate all local skills and scripts against `src/workflow/kage-reviewer/skill_guardian.ts`.
   - **Supply Chain / CVE Audit**: Run package dependency audit to ensure 0 High / 0 Critical CVEs, and triage every hit via `akatsuki-skill/blue-team/cve-applicability-analysis` (`./blue-team/cve-applicability-analysis.md`).
   - **Defensive Operations & Telemetry Review**: For broader posture, config, logging/detection, threat-hunting, incident response, ATT&CK mapping, and agentic CI supply-chain assessments, load `akatsuki-skill/blue-team/blue-team-operations` (`./blue-team/blue-team-operations.md`).
   - **Autonomous Pentester & Agent Execution-Surface Readiness**: For defensive readiness against autonomous pentesting agents, five-bucket PoC-vs-proof triage, multi-signal detections, and 8-boundary agent containment, load `akatsuki-skill/blue-team/autonomous-pentester-defense` and `akatsuki-skill/blue-team/agent-execution-surface-defense`.

3. **Classification & Evidence**:
   - Classify findings into Critical, High, Medium, Low with reproducible evidence.
   - Keep observed evidence, scanner output, inferred risk, and unknowns/coverage limits strictly separated.
   - Provide concrete remediation patches for identified defects.

4. **Structured Report**:
   - Output structured findings report including residual risk and gate decision.
