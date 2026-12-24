# Secure Configuration & Hardening Audit Reference

The Secure Configuration and Hardening Audit workflow evaluates application/API resilience, container configurations, network port listeners, outbound egress boundaries, file permissions, web server options, and authentication configurations for Blue-Mode compliance.

- **Non-Invasive Blue Mode**: Audit configurations and issue operator-approved hardening recommendations with explicit rollback steps only. Never auto-mutate hosts, firewalls, or live services.
- **Cryptographic Scope Boundary**: Cryptographic algorithm, TLS stack, token-signing, Crypto Vault, and post-quantum implementation changes are tracked under **Issue #90**. This reference covers defensive configuration review, monitoring, and resilience controls only.

## Source
- Primary: `https://www.skills.sh/agentsecops/secopsagentkit/detection-sigma`
- Reference: `src/workflow/akatsuki/blue_workflows.ts` (Phase 6)

## When to Use
- Production Deployment Verification: verify web auth defaults, cookie attributes, session timeouts, and safe error envelopes.
- Application & API Hardening: verify server-side authorization, input/output validation, GraphQL ceilings, SSRF egress blocks, and rate limits.
- Container & Sandbox Hardening: audit Dockerfile/Compose security options (non-root UID, `--read-only`, `--cap-drop=ALL`, `no-new-privileges`, no host Docker socket).
- Network Listener Auditing: ensure administrative APIs and bridges bind strictly to `127.0.0.1` rather than public interfaces.

## Key Host & Service Hardening Controls
1. **Local Binding Invariant**: Services (Web UI port `1404`, LLM Bridge Gateway port `19999`) must bind strictly to `127.0.0.1`.
2. **Timing-Safe Auth Verification**: Web auth tokens and tunnel PINs must be validated using constant-time comparisons (`crypto.timingSafeEqual`) to prevent timing attacks.
3. **Memory-Hard Password Hashing**: User passphrases use Argon2id with 64MB memory cost, 3 iterations, and 4 lanes.
4. **HTTP Security Headers**: `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Strict-Transport-Security`.

## Prioritized Application & API Resilience Hardening

Audit controls in priority order so automated and human-led probing fails at structural boundaries rather than relying on edge filters:

### P0 — Authorization, Identity & SSRF Boundaries
1. **Server-Side Object & Tenant Authorization**:
   - Enforce RBAC/ABAC/RLS and object-level ownership checks server-side on every REST handler, GraphQL resolver, Server Action, and RPC endpoint.
   - Derive actor and tenant identity strictly from verified server session context; reject client-supplied `user_id`, `tenant_id`, or `role` overrides and enforce strict allowlist schemas against mass assignment.
2. **Authentication & Session Configuration Review**:
   - Verify `HttpOnly`, `Secure`, and `SameSite=Lax|Strict` cookie flags, short access-token TTLs, session rotation on privilege escalation, and lockout/MFA posture on privileged accounts.
   - Route any cryptographic primitive, TLS cipher, token-signing, Vault, or post-quantum implementation changes to **Issue #90**.
3. **SSRF & Outbound Egress Boundaries**:
   - Enforce outbound allowlists at the network/egress-proxy layer rather than trusting application environment variables alone.
   - Enable DNS pinning (resolve once, validate IP, connect to pinned IP) to defeat DNS rebinding, and disable automatic HTTP redirects to untrusted targets.
   - Block loopback (`127.0.0.0/8`, `::1/128`), RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/cloud metadata (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`), CGNAT/Tailscale (`100.64.0.0/10`), NAT64 (`64:ff9b::/96`), and 6to4 (`2002::/16`).

### P1 — Input/Output, GraphQL, Secrets & Rate Controls
4. **Input/Output Validation & GraphQL Ceilings**:
   - Validate request bodies, path params, headers, and file MIME/magic bytes against strict schemas; require parameterized DB queries and context-aware output encoding.
   - For GraphQL APIs: disable production schema introspection unless explicitly authorized, enforce maximum query depth, query complexity/cost budgets, alias and batching caps, and persisted-query allowlists for public clients.
5. **Secret Handling & Telemetry Redaction**:
   - Keep secrets out of source, container layers, logs, error payloads, and LLM prompts; inject runtime secrets through brokered vaults (`konoha.vault_run`) and verify automated log scrubbing (`redactSecrets` / `scrubExactSecrets`).
6. **Rate Limiting & Abuse Controls**:
   - Apply tiered per-identity and per-IP rate limits on authentication, password reset, search, GraphQL, and mutative endpoints.
   - Add burst dampening and `404`/enumeration throttling; keep any authorized staging allowlists narrowly scoped with mandatory UTC expiry and zero permanent bypasses.

### P2 — Error Envelopes, Runtime Least-Privilege & Defense-in-Depth
7. **Safe Error Envelopes (Zero-Hidden-Errors Compatible)**:
   - Return opaque error envelopes containing a correlation ID (`X-Request-ID`) externally without leaking stack traces, SQL syntax errors, or internal filesystem paths.
   - Log full structured error context internally — never swallow exceptions or return fake happy paths.
8. **Least-Privilege Runtime Execution**:
   - Run services and worker containers as non-root UIDs with `--read-only` root filesystems, `--cap-drop=ALL`, `no-new-privileges`, seccomp/AppArmor/Landlock profiles, and minimal base images.
   - Never mount host `/var/run/docker.sock` into application or untrusted worker containers.
9. **WAF as Defense-in-Depth Invariant**:
   - Treat WAF rules and virtual patches strictly as temporary blast-radius reduction while engineering fixes the root cause in application code or configuration.
   - Every WAF virtual patch or temporary allowlist entry must carry a named owner, linked remediation ticket, and hard expiration date.

## Configuration Audit Checklist & Rollback Readiness

Verify every hardening change in staging before proposing production rollout, and attach an explicit rollback step to each operator recommendation:

| Control Area | Verification Evidence (Read-Only) | Common Drift / Failure Mode | Operator Rollback Guidance |
|---|---|---|---|
| **Loopback & Port Listeners** | Socket listener listing (`ss -ltnp`), reverse-proxy upstream config | Admin/gateway listener bound to `0.0.0.0` without tunnel PIN | Restore prior listener bind config and verify health check |
| **Object & Tenant Authz** | Route/resolver middleware audit + negative cross-tenant unit test | New endpoint or Server Action missing ownership/RLS predicate | Revert route policy commit only after re-closing exposed route via feature flag |
| **Auth & Session Settings** | Response `Set-Cookie` audit, session TTL config, IdP policy export | Missing `Secure`/`HttpOnly`/`SameSite`, overly long refresh TTL | Roll back cookie/session config via staged env config; force re-login if compromised |
| **GraphQL & API Input Limits** | Schema introspection check, gateway depth/complexity/batch config | Introspection enabled in prod; unbounded alias batching | Relax threshold incrementally only for verified persisted operations |
| **SSRF & Egress Policy** | Egress proxy ACL, DNS-pinning config, blocked-CIDR negative test | `PROXY_URL` bypassed by worker/scraper; missing NAT64/CGNAT/metadata deny | Restore prior ACL revision while keeping metadata/RFC1918 denies intact |
| **Secrets & Error Envelopes** | Secret scanner output, sample `4xx`/`5xx` payload inspection | Stack trace, SQL error, or bearer token echoed in API error body | Revert serializer/error-handler commit; rotate any exposed secret immediately |
| **Container Runtime** | Dockerfile/Compose/K8s manifest (`USER`, `readOnlyRootFilesystem`, `cap_drop`) | `root` user, writable rootfs, host `/var/run/docker.sock` mount | Re-deploy previous immutable image digest; add narrow writable `tmpfs` mount if needed |
| **Rate Limits & WAF Overrides** | Gateway quota rules, active allowlist table with UTC expiry | Permanent staging allowlist left active; missing `404`-storm cap | Delete expired allowlist entry immediately; adjust quota window without disabling protection |

## Audit Workflow
```bash
# 1. Verify loopback port binding (read-only socket inspection)
ss -ltnp

# 2. Run security hardening and Akatsuki centralization checks
node tests/test_security_hardening.ts
node tests/test_akatsuki_security_centralization.ts
```

## Fail-Closed Notes
- Listening on public interfaces (`0.0.0.0`) without tunnel PIN protection constitutes a critical delivery blocker.
- Missing server-side object/tenant authorization, unrestricted cloud-metadata egress, or unredacted secrets in error responses block delivery until remediated at root cause.
- Any cryptographic, TLS, token-signing, Crypto Vault, or post-quantum implementation change must be tracked and implemented under **Issue #90** rather than ad-hoc config edits.

## Cross-References
- `akatsuki-skill/blue-team/autonomous-pentester-defense` — Five-bucket epistemic triage, behavioral multi-signal detections, and authorized staging readiness.
- `akatsuki-skill/blue-team/agent-execution-surface-defense` — Eight-boundary containment matrix for autonomous agent execution surfaces.
- `akatsuki-skill/blue-team/blue-team-operations` — General posture inventory, SIEM/EDR correlation, threat hunting, and CI supply-chain hardening.
- `akatsuki-skill/blue-team/secret-leakage-audit` — Secret scanning, exact-secret redaction, and Crypto Vault perimeter checks.
