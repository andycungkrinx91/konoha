---
name: akatsuki-skill/blue-team/agent-execution-surface-defense
description: Defensive containment matrix, operational budgets, tool-call provenance schemas, and stop triggers across eight agent-execution and data-egress boundaries.
---

# Agent Execution-Surface & Data-Egress Defense

Use this reference in **Blue Mode** (read-only, non-invasive) to audit, harden, and monitor the execution surfaces used by autonomous security or coding agents. All controls remain operator-approved recommendations with explicit rollback plans; never auto-mutate hosts, containers, or firewalls from Blue Mode. Cryptographic, TLS, token-signing, Vault, or post-quantum implementation changes are handled under **Issue #90**.

## 1. Eight-Boundary Defensive Control Matrix

Autonomous security agents routinely span eight execution and data-egress boundaries. Audit every boundary independently so a single bypassed environment variable or shared profile cannot collapse isolation:

| Boundary | Observed Failure Modes | Mandatory Defensive Controls | Verification Evidence |
|---|---|---|---|
| **1. Headless / Shared Browsers, CDP & Traffic-Capture Extensions** | Shared credentialed browser profiles; exposed Chrome DevTools Protocol (CDP) ports; recording MITM proxies (`:8788`, Caido) persisting session cookies and auth headers in HAR/DB stores; over-privileged capture extensions | Use ephemeral, per-run unauthenticated browser profiles; bind CDP strictly to loopback inside isolated containers; scope browser navigation to approved staging origins; audit extension manifests and strip `Authorization`/`Cookie`/`Set-Cookie` headers before storing captures | Container launch flags, browser profile lifecycle config, MITM redaction rules, extension manifest diff |
| **2. Local CLIs & Host Processes (`FULL_ACCESS`, Passwordless Elevation)** | External CLI runners executing with unrestricted host filesystem/process permissions; passwordless elevated privileges or VPN clients inside worker images; direct host access to `~/.ssh`, `~/.aws`, or `.env*` | Never run autonomous agent CLIs directly on developer or production hosts with `FULL_ACCESS` or passwordless elevation; isolate under a dedicated unprivileged UID/GID with read-only target mounts, minimal `PATH`, explicit command allowlists, and blocked credential directories | Effective UID/GID check, mount table (`ro`), sudoers absence, host secret-path deny verification |
| **3. Containers & Sandboxes** | Main containers running as `root:root`; mounted host `/var/run/docker.sock`; elevated Linux capabilities (`SYS_ADMIN`, `NET_ADMIN`, `NET_RAW`); unconfined AppArmor/seccomp | Enforce non-root UID (for example `1001` or `10001`), `--read-only` root filesystem with size-capped `tmpfs`, `--cap-drop=ALL`, `no-new-privileges`, seccomp/AppArmor/Landlock confinement, and `internal: true` container bridges; forbid host `/var/run/docker.sock` mounts (use isolated rootless or segregated DinD only when strictly justified) | Compose/K8s securityContext audit, effective capability bitmask, network namespace inspection |
| **4. MCP & API Integrations** | User MCP servers omitting `allowed_tools` (exposing every tool without read/write classification); default-off human approvals (`ASK_USER=false` / disabled action gates); plaintext credentials passed in tool arguments | Require explicit per-server tool allowlists (deny-by-default); tag every tool `read-only`, `mutative`, or `egress`; gate `mutative` and `egress` tools behind fail-closed human approval; inject secrets out-of-band via brokered execution (`konoha.vault_run`); treat MCP schemas and responses as untrusted prompt-injection input | MCP server config diff, tool-classification inventory, approval-gate audit logs |
| **5. Outbound Network & Proxy-Bypass Boundaries** | Relying solely on `PROXY_URL`/`HTTP_PROXY` env vars (which sandbox containers, browser scrapers, Graphiti, OAuth flows, and Langfuse/OTEL exporters bypass); DNS rebinding; sandbox-off mode bypassing egress policy | Enforce egress control at the **network layer** (isolated `internal: true` bridge routed solely through a policy-enforcing egress proxy/firewall); enable DNS pinning; deny loopback (`127.0.0.0/8`, `::1/128`), RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/metadata (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`), CGNAT/Tailscale (`100.64.0.0/10`), NAT64 (`64:ff9b::/96`), and 6to4 (`2002::/16`); ensure sandbox-off and external browser/MCP paths inherit identical network blocks | Egress firewall/proxy ACLs, negative connectivity test from worker container to blocked CIDRs and direct external IP |
| **6. External Search & Web-Scrape Engines** | Target hostnames, internal error traces, or proprietary source snippets leaked into third-party search queries; indirect prompt injection embedded in scraped pages | Disable external search engines during confidential/private-codebase runs; scrub internal identifiers before any approved lookup; enforce domain allowlists, response size caps, and strict MIME validation on scrapers; treat all scraped text as untrusted data | Outbound search-client config, proxy allowlist logs, scraper timeout/size limits |
| **7. LLM Providers & Untrusted-Input Prompt Framing** | Full repository source and live runtime context sent to external BYOK LLM APIs without clearance; untrusted target repos or HTTP responses hijacking agent tool calls via prompt injection | Minimize prompt egress (strip `.env*`, keys, tokens, customer PII prior to context assembly); confirm zero-data-retention and provider cyber-safeguard clearance before authorized runs; wrap all untrusted repo files, target HTTP bodies, and tool outputs inside explicit data-only delimiters (such as per-session nonce tags); never point autonomous agents at untrusted repositories outside ephemeral sandboxes | Pre-flight LLM data-classification signoff, redaction middleware tests, prompt-framing boundary review |
| **8. Telemetry, Tracing & Local Artifact Storage** | Default-on product analytics (PostHog, Scarf) or cloud uploads (`app.strix.ai`); unencrypted, non-tamper-evident SQLite DBs and append-only traces; persisted OAuth/token volumes; unredacted Langfuse/OTEL spans | Explicitly disable third-party analytics and block unapproved telemetry/cloud-upload domains at the egress firewall; restrict local trace/DB directory permissions (`0700`/`0600`), apply at-rest encryption or ephemeral tmpfs storage, scrub secrets prior to persistence, and enforce short retention/purge SLAs; prohibit shared long-lived OAuth token volumes | Egress deny logs for analytics hosts, file-mode audit, secret-scan of sample traces/SQLite exports, retention policy check |

## 2. Boundary-Specific Operational Playbook

### Browser, Proxy & Scraper Hygiene
- Launch headless browsers inside throwaway containers with no persistent user-data directory. Never inherit host proxy credentials.
- Strip or hash `Authorization`, `Cookie`, and `Set-Cookie` headers inside recording proxies before writing transcripts to disk.
- Keep stealth and anti-bot evasion plugins off during authorized assessments so Blue-Team detections cleanly separate approved runs from covert abuse.

### Container, CLI & Network Egress Hygiene
- Audit every Compose file and runner template for four high-risk escape vectors: `root` execution, host `/var/run/docker.sock` bind mounts, elevated caps (`SYS_ADMIN`/`NET_ADMIN`/`NET_RAW`) or unconfined AppArmor, and default bridge networking with unrestricted internet or RFC1918 egress.
- Put auxiliary services behind the same network egress policy as the worker. Never assume a backend `PROXY_URL` variable covers scrapers, graph databases, OAuth callbacks, or OTEL exporters.
- Run a negative egress check before approving any staging runner.

### MCP, LLM & Artifact Hygiene
- Check every MCP server manifest for missing `allowed_tools` filters or unreviewed mutative tools prior to session start.
- Wrap untrusted target responses inside per-session nonce delimiters, and validate tool arguments deterministically outside the LLM loop.
- Hash saved artifacts (SQLite memory stores, JSON/SARIF exports, traces) with SHA-256 for chain of custody, then purge scratch artifacts immediately after verified handoff.

## 3. Operational Budgets & Noise Governors

Unlimited agent loops (`token_budget = 0` or unbounded worker counts) convert authorized testing into self-inflicted denial of service and runaway API spend. Verify explicit non-zero ceilings before every run:

| Control | Recommended Baseline | Purpose |
|---|---|---|
| **Token & Cost Ceiling** | Hard non-zero per-run token and USD cap (never `0` / unlimited) | Prevents runaway loops and unexpected LLM billing |
| **Turn / Step Cap** | Bounded maximum planner/executor turns per task lease | Stops infinite retry or hallucination cycles |
| **Wall-Clock Timeout** | Fixed run expiration aligned to approved RoE window | Prevents orphaned overnight runs after allowlist expiry |
| **Worker Concurrency** | Low bounded worker count (for example `1–3` in staging) | Avoids exhausting target DB pools, PHP-FPM, or Node event loops |
| **Rate & Backoff Governor** | Strict RPS cap + exponential backoff on `429`/`503` responses | Preserves target availability and clean telemetry |
| **404 / Error-Storm Circuit Breaker** | Hard stop threshold on consecutive `404`/`5xx` bursts (for example `<= 400` in window) | Halts misdirected fuzzing or broken auth sessions early |
| **Disk & Artifact Quota** | Bounded volume/tmpfs size for logs, HARs, and SQLite traces | Prevents disk-exhaustion outages on runner hosts |

## 4. Tool-Call Provenance & Safe Telemetry Schema

Every agent execution surface must emit structured, redacted audit events so Blue-Team analysts can reconstruct actions deterministically without exposing secrets:

```json
{
  "timestamp_utc": "2026-12-24T04:00:00Z",
  "run_id": "roe-2026-12-24-staging-01",
  "correlation_id": "req-7c9f2a10",
  "agent_role": "executor",
  "tool_name": "http_inspector",
  "tool_class": "read",
  "target_scope": "staging.internal.example",
  "approval_state": "auto_read_allowed",
  "exit_code": 0,
  "redacted_args_digest": "sha256:...",
  "artifact_sha256": "sha256:...",
  "egress_policy_verdict": "allow"
}
```

### Audit Schema Invariants
- **Exact-Secret Scrubbing**: Run `redactSecrets` / `scrubExactSecrets` over logged arguments, headers, stdout/stderr excerpts, and trace spans before disk writes or SIEM export.
- **No Raw Credential Payloads**: Log `redacted_args_digest` (SHA-256) instead of raw inputs wherever tokens, cookies, or PII could appear.
- **Tamper-Evident Export**: Ship audit events off-container to append-only storage under UTC clock sync. Compromised workers must never edit their own history.

## 5. Mandatory Stop & Escalation Triggers

Halt an authorized assessment or escalate immediately to incident triage whenever any of these fail-closed triggers fires:

1. **Out-of-Scope Target or Egress Attempt**: Any DNS lookup, HTTP request, or socket connection targeting an unapproved host, production domain, or blocked CIDR (`169.254.169.254`, RFC1918 outside scope, CGNAT, NAT64).
2. **Proxy-Bypass Detection**: Direct outbound traffic observed from a sandbox container, browser scraper, or telemetry exporter bypassing the enforced egress proxy.
3. **Secret or PII Exposure**: Plaintext `.env*` values, real credentials, or production PII detected in LLM prompts, MCP arguments, local SQLite traces, or third-party telemetry.
4. **Unexpected Production Mutation**: Any write, user creation, schema change, or account lockout observed outside the designated disposable staging environment.
5. **Suspected Prompt-Injection Hijacking**: Untrusted target HTTP responses, scraped pages, or repository files attempting to trigger mutative MCP tools, alter scope, or exfiltrate data.
6. **Budget or Error-Storm Breach**: Token, turn, wall-clock, or `404`/`5xx` storm ceilings reached without operator extension.

**Escalation Handoff**: Preserve volatile logs, container digests, and artifact SHA-256 hashes; notify the RoE owner; apply only operator-approved containment with rollback steps; record all findings using the five-bucket epistemic rubric in `akatsuki-skill/blue-team/autonomous-pentester-defense`.

## 6. Cross-References

- `akatsuki-skill/blue-team/autonomous-pentester-defense` — Five-project verified provenance matrix, 5-bucket epistemic triage, multi-signal behavioral detections, and authorized staging readiness.
- `akatsuki-skill/blue-team/config-hardening` — Prioritized application/API resilience, SSRF/egress, GraphQL, rate-limiting, and runtime least-privilege hardening.
- `akatsuki-skill/blue-team/blue-team-operations` — General posture review, SIEM/EDR correlation, threat hunting, and agentic CI supply-chain checks.
- `akatsuki-skill/blue-team/secret-leakage-audit` — Secret redaction and Crypto Vault perimeter verification (cryptographic/TLS/Vault implementation changes belong to **Issue #90**).
