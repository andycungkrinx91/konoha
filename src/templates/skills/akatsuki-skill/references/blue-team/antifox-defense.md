---
name: akatsuki-skill/blue-team/antifox-defense
description: Source-verified Blue-Team defensive dossier for AntiFox-AI/antifox (v2.3.0) focused on deltas over artex-defense.md, including honeypot countermeasures, provenance isolation, direct-Docker gateway sandboxing, proxy ACL vs flag-comment drift, env scrubbing, RBAC, and operator-led remediation.
---

# AntiFox Blue-Team Defensive Dossier (Deltas Over ARTEX)

Use this reference in Blue Mode alongside [`artex-defense.md`](./artex-defense.md), which covers baseline dual-graph mechanics, planner loops, and MITM recording (`BaaRai/ARTEX` `389ee96`). Here, we document verified AntiFox deltas exclusively. Inline tags mark non-source claims (`doc-claim`, `inference`, `hypothesis`, or `unknown`); untagged technical rows reflect pinned `a767cfb` source directly.

## 1. Purpose and Scope

AntiFox (`v2.3.0`) forked from ARTEX `v0.1.1` (by `@Autumn-27`) per `README.en.md:129` (`doc-claim`). While sharing the Go + Next.js + PostgreSQL + MITM `:8788` dual-graph lineage documented in `artex-defense.md`, AntiFox invests in report delivery, RBAC, LLM pooling, self-updates, and three-layer honeypot countermeasures (`source-verified`). This dossier documents those deltas and defensive implications without repeating baseline ARTEX tables or copying offensive/prompt text.

## 2. Research Provenance

| Field | Verified Value |
|---|---|
| Upstream Repository | `https://github.com/AntiFox-AI/antifox` |
| Default Branch | `main` |
| Pinned Commit SHA | `a767cfb01aa6f0eb613914475efe77d691f4952c` |
| Commit Date (UTC) | `2026-12-20T19:58:09Z` (committer local `2026-12-21T03:58:09+08:00`) |
| Static Research Date | `2026-12-26` |
| Fork Base & Version | `v2.3.0` (`CHANGELOG.md`); cites ARTEX `v0.1.1` (`@Autumn-27`) (`README.en.md:129`, `doc-claim`) |
| Upstream License | `AGPL-3.0` (`LICENSE`, `source-verified`) |
| Related Reference | [`artex-defense.md`](./artex-defense.md) (baseline `BaaRai/ARTEX` `389ee96` dossier) |
| Reference Posture | Reference-only static audit. Zero upstream code, prompts, or prose copied, bundled, or executed. |

## 3. Project Architecture (Verified Deltas vs ARTEX)

Unlike `BaaRai/ARTEX` (which isolates Docker socket ownership inside `artex-runner` and adds Landlock + JEPA sidecars), AntiFox ships a single Go binary (`cmd/antifox/main.go`, `go 1.26.3`, `go.mod`) that embeds the UI, invokes the `docker` CLI directly for opt-in sandboxes, and adds delivery/RBAC/anti-pot subsystems (`source-verified`).

| Delta Subsystem | Source Path and Key Symbols | Difference vs `artex-defense.md` Baseline |
|---|---|---|
| Provenance Isolation (Always On) | `agent/provenance.go:controlSecret`, `untrustedOutputTool`; `engine/harness/provenance.go:ControlMarker`, `Sanitize` | 24-byte process secret signs control messages; strips secret/markers on graph writes and outbound inputs; fails open on RNG error. |
| Anti-Pot Sandbox (Opt-In) | `server/sandbox.go:DockerSandbox`, `createGateway`, `firewallScript`, `MCPDockerArgs`; `server/sandbox_lifecycle.go` | No `artex-runner`; invokes `docker` CLI directly when `task.AntiPot` is enabled (off by default). Spawns `antifox-task-<id>` sharing `antifox-gw-<id>` netns. |
| Cognitive Anti-Pot & Tarpit | `agent/deception.go`, `agent/tools.go:805`, `db/exploration.go:275`, `guard/guard.go:36,93`, `server/engine.go:74,129` | Adds `report_suspected_pot`, `PotAlerts` intel storage, HITL continue latch (`potDecidedContinue`), and signed PreToolUse tarpit blocks. |
| Secret Env Scrubbing | `server/envscrub.go:scrubSecretEnv`, `isSecretEnvKey` | Denylist strips `ANTIFOX_PG_DSN`, `*PASSWORD*`, `*PASSWD*`, `*SECRET*`, `*TOKEN*`, `*APIKEY*`, `*API_KEY*`, `*CREDENTIAL*`, `*PRIVATE_KEY*`, `*_KEY`, `*_DSN`. |
| RBAC & Login Limiter | `db/rbac.go`, `server/rbac.go`, `server/rbac_enforce.go`, `server/loginlimiter.go` | Permission matrix plus memory-only lockout (`user=10`, `ip=30`, `15m` window/cooldown). |
| LLM Pool Failover | `llmpool/pool.go:Pool`, `RankActive` | Ordered failover rotating equal-`Rank` profiles and skipping undersized `WindowTokens`. |
| Hardcoded Self-Update | `selfupdate/selfupdate.go:Repo`, `ExitRestart`; `cmd/antifox/main.go:49-55` | Fixed `Repo="AntiFox-AI/antifox"`, SHA-256 + smoke test, exit `75` swap, rollback after `3` failures. |
| Evidence Delivery & Reports | `report/pybuilder/report_builder.py`, `db/finding_{enrichment,evidence,traffic}.go`, `db/project_docs.go` | Structured reproduction, packet linking, project docs RAG, and `python-docx` export. |
| Multilingual & Sync | `scripts/*i18n*`, `server/sync_scopesentry.go` | Five-language UI (zh/zh-TW/en/ja/ko) and ScopeSentry sync. |

### State Transitions (Anti-Pot Additions)

Suspected decoy reports write to exploration fact nodes (`PotAlerts`, `db/exploration.go:288`) rather than the findings table (`source-verified`). On the first suspected honeypot, HITL approval records `potDecidedContinue` (`server/engine.go:74,129`) so subsequent alerts log passively without pausing the task (`source-verified`). Out-of-scope egress raises a HITL approval entry in `intercept_pending` (`server/egress_scope.go:27`, `source-verified`).

## 4. Implemented Methodology (Anti-Pot & Delivery Deltas)

1. **Layered Decoy Defense**: Always-on provenance isolation wraps `WebFetch`, `Bash`, `WebSearch`, `traffic_search`, `traffic_get`, and all `mcp__*` outputs (`agent/provenance.go:38-44`, `source-verified`).
2. **Cognitive Classification**: For `task.AntiPot`, `deceptionAwareBlock` instructs agents to flag seven decoy classes (`too-easy-loot`, `exec-on-process`, `hidden-chars`, `time-sink`, `induce-giveup`, `induce-halt`, `canary`) via `report_suspected_pot` without abandoning the real target (`agent/tools.go:805`, `source-verified`).
3. **Loopback Rewriting**: `sandboxLocalTargetRewrite` rewrites `localhost`, `127.x`, and `::1` URLs in anti-pot task goals to `host.docker.internal` (`agent/deception.go:7-15`, `source-verified`).
4. **In-Place Delivery**: Enriches confirmed findings and renders `.docx` reports through `python-docx` subprocess (`Dockerfile:29`, `report/pybuilder/report_builder.py`, `source-verified`).

## 5. Source-Level Execution Map

| Entry / Delta Flow | Exact Path and Line Reference | Boundary Note |
|---|---|---|
| Binary Startup | `cmd/antifox/main.go:49-63` | Runs `selfupdate.Bootstrap()` before DB/ports open. Defaults `-addr :8787` and `-proxy 0.0.0.0:8788`. |
| Proxy Auth Drift | `cmd/antifox/main.go:62` vs `traffic/traffic.go:177-184,240` | Flag text promises Basic auth, **yet `traffic.go` implements none**; any loopback, RFC1918, or link-local IP connects freely. |
| Sandbox Creation | `server/sandbox.go:141-295`, `server/sandbox_lifecycle.go:17-58` | Spawns `antifox-gw-<id>` (`NET_ADMIN`, default-drop OUTPUT) and `antifox-task-<id>` (`cap-drop ALL`, `2048m`, `pids 512`, `Sealed: true`). |
| MCP Containerization | `server/sandbox.go:53-81` (`MCPDockerArgs`) | Runs stdio MCP inside `container:antifox-gw-<id>` netns with injected proxy/CA env. |
| Tarpit & Shell Guard | `guard/guard.go:36,61-106` | Signed `PreToolUse` tarpit block plus destructive/exfil shell regexes. |
| Env Filter | `server/envscrub.go:1-45` | Installed as `tool.EnvFilter`; comment notes DB DSN leakage happened in prior counter-exploitation tests. |
| RBAC Gate | `server/rbac_enforce.go:1-50` | Maps HTTP methods to `<module>:read|write|delete` (fallback `:write` when `:delete` missing). |

## 6. Execution Surface Analysis

- **Process and Subprocess**: Invokes `docker` CLI directly from the main server process, plus `python-docx` (`report_builder.py`), Playwright/Chromium, and `nmap` (`Dockerfile`, `server/sandbox.go`).
- **Filesystem and Temp Artifacts**: Mounts `./data:/app/data` (SQLite, `jwt.key`) and `./skills:/app/skills` (`docker-compose.yml`). Anti-pot tasks create fresh `m.dir/sandbox/task-<id>` dirs bind-mounted identically inside containers with `.antifox-ca.pem` (`server/sandbox_lifecycle.go:38-45`).
- **Browser and HTTP**: Installs `@playwright/mcp`, `@playwright/cli`, and Chromium (`Dockerfile:24-27`), retaining ARTEX's `go-mitmproxy` capture surface (`go.mod`).
- **Network, DNS, and Egress**: Gateway sidecar drops non-target IPv4/IPv6 egress except loopback (embedded DNS `127.0.0.11`), established flows, MITM proxy, target IPs, and `HostGatewayPorts` (`server/sandbox.go:230-300`). Compose publishes `8787:8787` and keeps `:8788` unpublished (`CMD -proxy 127.0.0.1:8788`).
- **Containers, Caps, and Docker Socket**: `antifox-gw-<id>` holds `NET_ADMIN` while `antifox-task-<id>` drops caps. Default `docker-compose.yml` omits `/var/run/docker.sock`, so anti-pot sandboxes fail unless operators run natively or mount it.
- **Environment and Secrets**: `scrubSecretEnv` uses a name-based denylist (`server/envscrub.go:26-41`), letting custom secret names leak through. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and `ANTIFOX_PG_DSN` sit in Compose env.
- **Database and Persistence**: Uses `pgvector/pgvector:pg16` with delta tables `task_project_docs`, `llm_profile_health`, `rbac_*`, `audit_logs`, `finding_{enrichment,evidence,traffic}`, `report_{settings,templates}`, `reports`, and `knowledge_*` (`db/schema.sql:288-800`).
- **LLM Provider and Telemetry**: Rotates Anthropic/OpenAI profiles via `llmpool` with custom session headers (`CHANGELOG.md`, `llmpool/pool.go`). Zero third-party product analytics beacons were found.

## 7. Observable Forensic Evidence

| Artifact | Origin / Path | Required Telemetry | Correlation & Limits |
|---|---|---|---|
| RBAC & Login Audit | PostgreSQL `audit_logs`, `rbac_users`, `server_logs` | DB read-only export | Tracks RBAC events and login lockouts (`loginlimiter.go` keeps counters in memory only, reset on restart, `source-verified`). |
| Anti-Pot Intel | `exploration_nodes` (`PotAlerts`), `intercept_pending` | DB read-only export | Records `signal`, `target`, verbatim decoy `evidence`, and egress HITL approvals (`source-verified`). |
| Delivery Evidence | `finding_enrichment`, `finding_evidence`, `finding_traffic`, `reports` | DB + volume export | Links reproduction steps to captured packet IDs and generated `.docx` files (`source-verified`). |
| Anti-Pot Containers | `antifox-gw-<id>`, `antifox-task-<id>` | Docker daemon audit logs | Sidecar logs `[antifox-gw] egress firewall applied` (`server/sandbox.go:303`); `sandbox/task-<id>/.antifox-ca.pem` on host (`source-verified`). |
| Self-Update State | `selfupdate/` staging & exit `75` | Process supervisor / systemd logs | Exit code `75` (`EX_TEMPFAIL`) precedes atomic binary swap; `3` failed starts trigger rollback (`source-verified`). |

Missing capabilities: `loginlimiter.go` drops lockout state on restart; `controlSecret` is process-scoped (not per-task); `envscrub.go` is denylist-only; no Basic credential protects `:8788` despite `main.go:62` text (`source-verified`).

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was `-proxy` bound to `0.0.0.0:8788` (default CLI) or `127.0.0.1:8788` (Compose)? Was `task.AntiPot` enabled? Did `antifox` run with `docker.sock` access? Were any unexpected `selfupdate` exit `75` restarts logged?
2. **Evidence Collection**: Export PostgreSQL delta tables (`audit_logs`, `finding_evidence`, `intercept_pending`, `exploration_nodes` pot alerts), host `./data/sandbox/task-*` remnants, Docker logs for `antifox-gw-*`/`antifox-task-*`, and supervisor logs (`source-verified` paths).
3. **Timeline Reconstruction**: Combine UTC timestamps across `audit_logs`, `intercept_pending`, `finding_traffic`, and Docker container start/stop events alongside baseline ARTEX keys from `artex-defense.md`.
4. **Confidence Classification**: Tag source-verified AntiFox deltas separately from `inference` about target traffic and `unknown` gaps (e.g., deleted per-task containers or unlogged proxy clients on RFC1918 LAN).
5. **False Positives**: Baseline `BaaRai/ARTEX` deployments share ports `8787`/`8788`, MITM recording, and dual-graph table names; never misattribute shared ARTEX traits strictly to AntiFox.
6. **Attribution Limits**: AntiFox's scanners (`nmap`, Playwright) match standard tooling. Differentiating AntiFox from ARTEX externally requires host-side deltas or corroborated operator artifacts (`inference`).

## 9. Detection and Correlation Guidance

Isolated headers, User-Agents, or port `8787`/`8788` hits never confirm AntiFox. Corroborate multiple layers covering high-level execution, egress, and deception anomalies.

- **Authorized Operator Host**: Paired `antifox-gw-<id>` plus `antifox-task-<id>` containers logging `[antifox-gw] egress firewall applied`, `python-docx` runs (`report_builder.py`), and supervisor exit-`75` restarts distinguish AntiFox cleanly.
- **Network / Proxy Drift**: Native launches binding `0.0.0.0:8788` leave an unauthenticated proxy reachable from every RFC1918 and Docker peer (`traffic/traffic.go:240`).
- **Target Side**: Apply baseline multi-signal rules from `artex-defense.md`. Note `guard.go` stops repeating identical tarpit responses (`inference`).
- **Blind Spots**: One `controlSecret` spans all tasks in a process, denylist scrubbing misses custom env names, sandboxes default off, and `loginlimiter` clears on restart.

## 10. Mitigation and Hardening

| Layer | Manual Operator Action | Operational Impact |
|---|---|---|
| Proxy & API Exposure | Always override `-proxy 127.0.0.1:8788` and `-addr 127.0.0.1:8787` (do not rely on the `main.go:62` Basic-auth claim); front `:8787` with TLS reverse proxy. | Blocks LAN open-proxy abuse. |
| Sandbox & Secrets | Enable `task.AntiPot` for untrusted targets on a dedicated Docker host; migrate `scrubSecretEnv` workflows to minimal env allowlists; restrict `./data` and `./skills` to `0700`. | Requires Docker host availability. |
| RBAC & Updates | Enforce strong passwords, mandatory initial admin password change, and strict RBAC roles; monitor `selfupdate` GitHub Release checks and exit-`75` restarts. | Standard admin discipline. |
| Target Defenses | Combine baseline `artex-defense.md` mitigations (WAF parity, per-route authz, SSRF egress blocks, UTC request IDs) with rate limits and monitoring for decoy-route hits. | Standard production hygiene. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Collect delta DB tables, supervisor logs, Docker `antifox-gw-*`/`antifox-task-*` state, and target-side logs read-only alongside `artex-defense.md` baseline items.
2. **Reporting**: Highlight verified deltas (proxy ACL drift, denylist env scrub, default-off sandbox) with epistemic tags.
3. **Plan**: Propose manual operator remediations (`-proxy 127.0.0.1:8788`, env allowlisting, RBAC tightening) for approval.
4. **Heal (strictly operator-led manual)**: Operators manually approve and apply flag overrides, firewall rules, secret rotation, container cleanup, and target fixes. Konoha never runs autonomous mutation.
5. **Post-Forensic**: Gather fresh logs confirming closed `:8788` LAN reachability, zero lingering `antifox-gw-*`/`antifox-task-*` containers, and stopped unauthorized probing.
6. **Post-Reporting**: Close out remaining `unknown` items and record operator sign-off.

## 12. Konoha Capability Mapping

Only real tools from `src/mcp_tool_manifest.json` are listed below.

| Defensive Task | Konoha MCP Tool(s) | Status / Explicit Gap |
|---|---|---|
| Inspect Go deltas, Compose, Dockerfiles, and exported JSON/logs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Supported locally on workspace files. |
| Trace target app authz and reported defects | `code_search`, `code_symbol`, `code_impact`, `code_context`, `get_file_structure` | Supported on indexed local roots. |
| Static security/slop checks and advisory lookups | `akatsuki`, `anti_slop`, `docs_ai_detector`, `web_search` | Supported read-only. |
| Operator-configured Vault checks | `vault_list`, `vault_run` | Scoped to registered Vault entries. |
| Reused Akatsuki references | `artex-defense.md`, `six-stage-blue-team-lifecycle.md`, `agent-execution-surface-defense.md` | Cross-reference in Blue Mode. |
| Live PostgreSQL/pgvector queries, Docker events, LAN proxy ACL tests, WAF/SIEM logs | None in `src/mcp_tool_manifest.json` | Unsupported gap. Operator must supply redacted UTC exports manually. No monitoring daemon exists. |

## 13. Limitations and Unknowns

- **Codebase sampling**: Out of `517` tracked files (`187` under `web/`, `61` under `skills/`), review focused on anti-pot, provenance, sandbox, env scrubbing, guard, proxy ACL, RBAC, login limiter, LLM pool, self-update, schema deltas, Compose, Dockerfile, and `main.go` (`source_limited` for `web/`, `skills/`, `knowledge/`, `enrich/`, and `report/*.go` internals).
- **External image**: `ghcr.io/antifox-ai/antifox-kali:latest` contents were referenced in `sandbox_lifecycle.go:22` without pulling or auditing the built image (`unknown`).
- **Lineage scope**: AntiFox's divergence history since ARTEX `v0.1.1` vs `BaaRai/ARTEX` `389ee96` was verified only where both dossiers intersect; commit-by-commit git diff across repositories was not run (`unknown`).
- **No runtime execution**: Anti-pot iptables scripts, smoke-test self-updates, and `python-docx` rendering were not executed (`unknown`).

## 14. References

- [`artex-defense.md`](./artex-defense.md) (baseline `BaaRai/ARTEX` dossier)
- [`LICENSE`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/LICENSE) (AGPL-3.0)
- [`README.en.md`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/README.en.md#L129-L160) (ARTEX `v0.1.1` lineage and deltas)
- [`CHANGELOG.md`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/CHANGELOG.md#L1-L60) (`v2.3.0` release notes)
- [`go.mod`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/go.mod#L1-L25) (`module antifox`, `go 1.26.3`)
- [`cmd/antifox/main.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/cmd/antifox/main.go#L49-L65) (`selfupdate.Bootstrap`, `-addr`, `-proxy` flag drift)
- [`traffic/traffic.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/traffic/traffic.go#L177-L240) (source-IP ACL, zero Basic auth)
- [`agent/provenance.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/agent/provenance.go#L1-L45) (`controlSecret`, `untrustedOutputTool`)
- [`engine/harness/provenance.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/engine/harness/provenance.go) (`ControlMarker`, `Sanitize`)
- [`agent/deception.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/agent/deception.go#L1-L35) (`sandboxLocalTargetRewrite`, `deceptionAwareBlock`)
- [`agent/tools.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/agent/tools.go#L805) (`report_suspected_pot`)
- [`guard/guard.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/guard/guard.go#L36-L106) (`SetTarpitCheck`, `preToolUse`)
- [`server/sandbox.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/server/sandbox.go#L1-L305) (`DockerSandbox`, `MCPDockerArgs`, `firewallScript`)
- [`server/sandbox_lifecycle.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/server/sandbox_lifecycle.go#L1-L65) (`sandboxImage`, `Sealed: true`)
- [`server/egress_scope.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/server/egress_scope.go#L27) (HITL egress approval)
- [`server/envscrub.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/server/envscrub.go#L1-L45) (`scrubSecretEnv`)
- [`server/loginlimiter.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/server/loginlimiter.go#L1-L60) (dual-dimension lockout)
- [`server/rbac_enforce.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/server/rbac_enforce.go#L1-L50) (CRUD RBAC checks)
- [`llmpool/pool.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/llmpool/pool.go#L1-L55) (`Pool`, `RankActive`)
- [`selfupdate/selfupdate.go`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/selfupdate/selfupdate.go#L1-L55) (`Repo`, `ExitRestart=75`)
- [`db/schema.sql`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/db/schema.sql#L288-L800) (PostgreSQL delta tables)
- [`docker-compose.yml`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/docker-compose.yml) (`pgvector`, unpublished `:8788`)
- [`Dockerfile`](https://github.com/AntiFox-AI/antifox/blob/a767cfb01aa6f0eb613914475efe77d691f4952c/Dockerfile) (`python-docx`, `CMD -proxy 127.0.0.1:8788`)
