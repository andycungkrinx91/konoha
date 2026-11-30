# Kubernetes, CI/CD & Supply-Chain Security Audit Reference

Authorized red-team and defensive configuration audit reference for Kubernetes RBAC/Pod security, CI/CD workflow injection (`CWE-78`, `CWE-829`), and Software Supply-Chain posture inside isolated `akatsuki-lab` or read-only repository/cluster audits.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-k8s`, `hunt-cicd`, `hunt-cloud-misconfig`, `supply-chain-attack-recon`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## High-Value Audit Vectors
1. **CI/CD Workflow Injection & Token Over-Privilege**:
   - Audit GitHub Actions / GitLab CI for untrusted `pull_request_target` checkouts, unescaped `${{ github.event.* }}` interpolation inside `run:` blocks, unpinned third-party actions (tag vs full commit SHA), and overly broad `permissions:` (`write-all`).
2. **Container & Kubernetes Posture**:
   - Check for `privileged: true`, `hostNetwork`/`hostPID`, `hostPath` root mounts, `runAsUser: 0`, mounted default ServiceAccount tokens, and wildcard RBAC verbs (`*` on `secrets`, `pods/exec`, `roles`).
3. **Dependency & Artifact Supply-Chain Integrity**:
   - Verify lockfile enforcement (`--frozen-lockfile`), exact version pinning on sensitive/patched packages, absence of unreviewed postinstall scripts, and provenance/license checks for vendored upstream assets and skills.

## Root-Cause Remediation Controls
- Pin external CI actions to full commit SHAs, pass untrusted event fields via environment variables (never inline `${{ ... }}` in shell), and declare minimal `permissions:`.
- Enforce non-root containers, read-only root filesystems, dropped Linux capabilities, and least-privilege Kubernetes RBAC.
- Pin upstream dependencies and vendored skills with auditable manifests and run offline lockfile + CVE audits in CI.
