# Red-Team Offensive Security Workflow

The Red-Team workflow executes authorized ethical security assessments to verify defenses against real-world adversarial techniques.

## Authorization & Safety Contract (Fail-Closed)

- **Explicit Written Authorization Required**:
  - The request context must explicitly state authorization (e.g. `authorized: true`, `permission: 'granted'`, or explicit authorization directive).
  - If authorization is missing or ambiguous, Akatsuki immediately halts and returns `status: "blocked"`.
- **Authorized Target Boundary**:
  - Restricted strictly to `localhost`, `127.0.0.1`, isolated dev containers, or explicitly designated local test environments.
  - External or production systems are strictly forbidden.
- **Zero Real Secret Exfiltration**:
  - Never view, store, or exfiltrate real credentials or personal data.
- **Zero Destructive Actions**:
  - Never delete user data (`DROP TABLE`, `rm -rf`), never wipe disks, never kill external services.
- **Zero-Hidden-Errors & Failure Injection Probes**:
  - Actively probe fault paths to catch swallowed exceptions (empty `catch` blocks, ignored promise rejections, silenced logs), bypassed error checks, fake happy-path returns, and suppressed build/test/runtime errors.
  - Treat any hidden or swallowed error as a severe integrity defect and fail closed until fixed at root cause.
- **Clean Post-Assessment State**:
  - Delete all mock test accounts, temporary test scripts, and test payloads immediately after proving exploitability.

## Domain Audit Playbooks (Claude-BugHunter MIT)
Load the domain-specific playbook via `konoha.get_skill("<ref>")` when executing authorized assessments in `akatsuki-lab`:
- `akatsuki-skill/red-team/bug-hunting-methodology`: Mode confirmation, multi-perspective threat modeling, Zero-Hidden-Errors discipline, and cookie/PII evidence redaction.
- `akatsuki-skill/red-team/xss-audit`: Reflected, Stored, DOM & Blind XSS verification (unique canary markers, HTML/URL encoding false-positive gates, OOB browser confirmation).
- `akatsuki-skill/red-team/sqli-audit`: SQLi & NoSQLi differential probing, raw ORM fragments, search/filter vectors, bounded sandbox confirmation.
- `akatsuki-skill/red-team/ssrf-audit`: Cloud IMDS / DNS rebinding, OOB-Or-It-Didn't-Happen gate, single-parameter attribution with negative controls.
- `akatsuki-skill/red-team/idor-audit`: Horizontal/vertical BOLA differential tests across REST/GraphQL and tenant boundaries.
- `akatsuki-skill/red-team/api-security-audit`: Mass assignment, server-side prototype pollution, parameter pollution, JWT, GraphQL, and CORS origin reflection checks.
- `akatsuki-skill/red-team/cloud-iam-audit`: AWS/Azure/GCP/Cognito RUM credential fingerprints, IAM privilege-escalation matrix, Trust/Bucket posture, LocalStack verification.
