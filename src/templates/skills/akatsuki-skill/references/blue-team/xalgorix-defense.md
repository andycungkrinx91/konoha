---
name: akatsuki-skill/blue-team/xalgorix-defense
description: Source-verified Blue-Team defensive dossier for xalgorix/xalgorix covering Go single-binary architecture, privileged Docker default, root auto-install, Verifier gating, public Interactsh OOB default, Gemini BLOCK_NONE, forensic artifacts, detection, Konoha MCP mapping, and manual remediation.
---

# Xalgorix Blue-Team Defensive Dossier

## 1. Purpose and scope

Use this dossier in Blue Mode to review authorized Xalgorix deployments, tighten container and dashboard boundaries, and investigate suspected activity. Every claim below comes from static inspection of the pinned commit and distinguishes `source-verified` code facts from `doc-claim` notes, inferences, and unknowns. Zero upstream code, prompts, or offensive recipes are reproduced here.

## 2. Research provenance

| Field | Value | Epistemic Label |
|---|---|---|
| Canonical URL | `https://github.com/xalgorix/xalgorix` (`go.mod` module `github.com/xalgord/xalgorix/v4`) | `source-verified` |
| Branch and Commit SHA | `main`, `9b6912357af0b9f27994fc590a88d3ea700d0237` | `source-verified` |
| Commit Date (UTC) | `2026-12-26T14:03:32Z` (local `2026-12-26T19:33:32+05:30`, docs PR #1050) | `source-verified` |
| Static Research Date | `2026-12-26` | `source-verified` |
| Status | Active Go `1.26.0` single-binary engine (`toolchain go1.26.12` in `go.mod`) | `source-verified` |
| License and Notices | `Apache-2.0` (`LICENSE`) | `source-verified` |
| Posture | Reference-only defensive research; zero repository files executed, installed, built, or imported | `source-verified` |

## 3. Project architecture

Xalgorix compiles into a single Go binary (`cmd/xalgorix/main.go`) serving five layers (`docs/ARCHITECTURE.md`, `source-verified` against package layout):

- **Runtime (`cmd/xalgorix`)**: Parses flags for web mode (default port `9137`), direct scan mode, service lifecycle (`--start`, `--stop`, `--restart`), and stdio MCP server mode (`cmd/xalgorix/mcp.go`).
- **Web platform (`internal/web`)**: Embeds a React dashboard (`//go:embed static/*`), exposes REST and WebSocket endpoints, manages scan queues, schedules, retention, auth sessions (`xalgorix_session`, 24-hour TTL; `internal/web/auth_session.go:29-31`), and optional Discord/Telegram notifications (`internal/web/notify.go`).
- **Agent core (`internal/agent`)**: Drives a 22-phase autonomous loop (`docs/ARCHITECTURE.md`, `internal/agent/agent.go`, `agent_prompt.go`), delegates to up to three specialist lanes (`internal/tools/agentsgraph`), and routes candidate findings (`low` and above) through an independent `Verifier` (`internal/agent/verifier.go:1-25`).
- **Tooling and MCP (`internal/tools`, `internal/mcpserver`)**: Exposes shell, HTTP, Rod browser (`github.com/go-rod/rod`), notes, OOB, and reporting tools. `mcpserver.Run` (`internal/mcpserver/server.go:34-52`) serves those tools over stdio without calling any LLM.
- **Safety, reporting, and persistence**: `internal/scopeguard`, `internal/sandbox`, `internal/scanheaders`, `internal/oob`, `internal/reporting` (PDF via `go-pdf/fpdf`), and `internal/storage/atomic.go`.

## 4. Implemented methodology

1. **Recon and specialist fan-out**: After initial discovery, the coordinator splits non-overlapping lanes (authorization/logic, server-side behavior, client/API/source) unless `XALGORIX_DISABLE_AUTO_DELEGATE` disables delegation (`internal/config/config.go:29-30`, `docs/ARCHITECTURE.md`).
2. **Scope and rate guards**: `internal/scopeguard/scopeguard.go` keeps `AllowLocalTargets=false` by default and always blocks the dashboard's own listener port. `internal/agent/agent_guard.go:17-34` blocks hash-cracking commands when no auth context is available while explicitly permitting default-credential login checks (`doc-claim` rationale in comment).
3. **Independent finding verification**: Every actionable candidate (`low`+; `info` exempt) enters `Verifier` (`internal/agent/verifier.go:6-20`), which uses read-only re-testing tools under a 3-minute wall-clock cap and cannot call `report_vulnerability` or spawn agents.
4. **Out-of-band confirmation**: Zero-config default polls ProjectDiscovery public `interactsh` servers (`oast.pro`, `oast.live`) every 5 seconds with client-side RSA/AES decryption (`internal/oob/interactsh.go:3-31`); self-hosted HTTP listener is opt-in via `XALGORIX_OOB_PUBLIC_URL` (`internal/oob/server.go:11-16`).
5. **LLM content safety setting**: `XALGORIX_GEMINI_SAFETY` defaults to `BLOCK_NONE` on native Gemini API calls (`internal/config/config.go:60-76`).

## 5. Source-level execution map

| Layer | File Path and Symbol | Key Behavior / Boundary |
|---|---|---|
| Binary Entrypoint | `cmd/xalgorix/main.go:31-75,1048,1100` | Default port `9137`, crash log `/tmp/xalgorix-crash.log` (`0600`), `User-Agent: xalgorix/<version>` on update/internal calls |
| Config Loader | `internal/config/config.go:20-76,294,513,744-745,919` | `XALGORIX_*` env vars; `AllowAutoInstall` defaults to `os.Getuid()==0`; data root `~/.xalgorix/data/` |
| Compose Runtime | `docker-compose.yml:26-49` | Sets `privileged: true` by default, publishes `"9137:9137"` (all interfaces), volume `xalgorix-data:/data` |
| Container Image | `Dockerfile:1-80` | Kali rolling running as `root`; installs Go security binaries (`httpx`, `dnsx`, `subfinder`, `katana`, `ffuf`, `dalfox`, `gosec`, `gitleaks`, `naabu`) |
| Verifier Agent | `internal/agent/verifier.go:1-38` | Bounded independent re-tester; cannot self-confirm or recurse |
| Scope Guard | `internal/scopeguard/scopeguard.go:1-40` | Blocks self-listener and local targets unless `AllowLocalTargets` or `AllowLoopbackPorts` opt-in |
| Auth Guard | `internal/agent/agent_guard.go:17-34` | Blocks hash cracking in unauthenticated runs; allows default-credential checks |
| Scan Headers | `internal/scanheaders/scanheaders.go:1-40` | Applies custom authorization headers to target traffic only, never LLM/Discord/Telegram/dashboard |
| OOB Oracle | `internal/oob/interactsh.go:1-33`, `server.go:11-40` | Public `interactsh` default; self-hosted HTTP listener binds `0.0.0.0:<XALGORIX_OOB_PORT>` |
| MCP Server | `internal/mcpserver/server.go:34-52` | Stdio MCP server exposing tools with no internal LLM calls |
| Web Auth | `internal/web/auth_session.go:29-42` | In-memory 32-byte random session tokens (`xalgorix_session`, 24h TTL) |
| Redaction | `internal/agent/agent.go:266,2903,3165` | Redacts operator-supplied auth secrets from emitted telemetry, logs, and PDF reports |

## 6. Execution surface analysis

- **Process and subprocess**: When running as `root` (including the official Kali image), `AllowAutoInstall` defaults to `true` (`internal/config/config.go:744`), allowing the LLM-driven terminal to run `apt`, `go`, `cargo`, `pip`/`pipx`, and `npm` at runtime (`Dockerfile:5-11`). `AllowAutoInstallSudo` defaults to `false`.
- **Filesystem and temp artifacts**: Active data writes to `~/.xalgorix/data/` (`XALGORIX_DATA_DIR`, legacy migration from `~/xalgorix-data/` via `internal/web/legacy_import.go:15-29`). Fatal panics append stack traces and heap stats to `/tmp/xalgorix-crash.log` (`0600`, `cmd/xalgorix/main.go:67`).
- **Browser and HTTP**: Drives Chromium via `github.com/go-rod/rod`. Applies `internal/scanheaders` to HTTP client, `httpx`, `nuclei`, `curl`, and `wget` (`scanheaders.go:4-8`).
- **DNS, network, egress, and proxy**: **Doc-vs-compose drift**: `docs/ARCHITECTURE.md` states the default dashboard bind is `127.0.0.1:9137`, whereas `docker-compose.yml:38-39` publishes `"9137:9137"` across all host interfaces (`source-verified`). Optional self-hosted OOB binds `0.0.0.0:<XALGORIX_OOB_PORT>`.
- **Container, mounts, and capabilities**: `docker-compose.yml:26` sets `privileged: true` by default (`source-verified`), granting full Linux capabilities, host device access, and disabled seccomp/AppArmor unless the operator manually switches to the commented least-privilege block (`NET_ADMIN`, `NET_RAW`, `SYS_PTRACE`).
- **Env, secrets, and credentials**: Docker startup prints a generated admin password to container logs if `XALGORIX_PASSWORD` is unset (`docker-compose.yml:40-41`). `XALGORIX_API_KEYS` supports rotating multiple provider keys (`config.go:27-28`).
- **Database and persistence**: Atomic flat-file JSON and PDF outputs under `XALGORIX_DATA_DIR` (`findings.json`, `scan.json`, `report.pdf`); no PostgreSQL or Neo4j server required.
- **LLM provider and telemetry**: Supports OpenAI, Anthropic, Gemini (`BLOCK_NONE` default), Ollama, and OAuth PKCE/device profiles (`internal/auth/`). Outbound traffic reaches LLM APIs, public `interactsh` (`oast.pro`/`oast.live`), and optional Discord/Telegram webhooks (`internal/web/notify.go`). No PostHog, Scarf, or Sentry SDK references appeared in checked `internal/` or `cmd/` files (`source-verified`).

## 7. Observable forensic evidence

| Artifact | Producer / Path | Telemetry Needed | Correlation Key | Gap |
|---|---|---|---|---|
| Scan & finding files | `XALGORIX_DATA_DIR/<date>/<scan-id>/` (`findings.json`, `scan.json`, `report.pdf`) | Host or volume snapshot | `scan-id`, UTC date | Flat files mutable/deletable by retention rules |
| Fatal crash log | `/tmp/xalgorix-crash.log` (`0600`) | Host filesystem snapshot | RFC3339 timestamp | Only written on unhandled panic |
| First-run admin password | Docker stdout log (`docker-compose.yml:5`) | Container log archive | container start time | Secret exposure risk in shared log aggregators |
| Scan telemetry summary | `scanTelemetrySummary` (`internal/agent/completion.go:257`) | Scan log / WS event archive | scan ID, status, reasons | Redacted auth values cannot be recovered |
| Update/internal HTTP UA | `cmd/xalgorix/main.go:1048,1100` (`xalgorix/<version>`) | Egress proxy logs | UA + timestamp + dest host | Only on engine self-requests, not all tool calls |
| OOB callbacks | Public `interactsh` or self-hosted `:XALGORIX_OOB_PORT` | DNS/HTTP egress logs | token path / subdomain | Public `interactsh` server logs are outside defender control |

## 8. Defensive investigation playbook

1. **Triage questions**: Was the container launched with `privileged: true`? Was `:9137` reachable off-host? Did `AllowAutoInstall` install unpinned packages at runtime? Were custom `scanheaders` configured? Was public `interactsh` allowed?
2. **Evidence collection**: Capture `docker inspect` (redacting env secrets), `xalgorix-data` volume contents, `/tmp/xalgorix-crash.log`, target WAF/reverse-proxy logs, and DNS/egress logs before restarting or deleting the container.
3. **Timeline reconstruction**: Correlate UTC timestamps across `scan.json`, target HTTP logs (checking any operator-supplied authorization headers), DNS lookups to `oast.pro`/`oast.live`, and container package-manager events.
4. **Confidence tiers**: `privileged: true`, `AllowAutoInstall` default, `BLOCK_NONE`, and `xalgorix/<version>` UA are `source-verified`; README/cloud marketing claims are `doc-claim`; target impact requires target-side logs.
5. **False positives and attribution limits**: `httpx`, `nuclei`, `ffuf`, `naabu`, `dalfox`, and public `interactsh` are widely used outside Xalgorix. Never declare Xalgorix solely from a generic scanner signature or spoofable header.

## 9. Detection and correlation guidance

Isolated headers or `User-Agent: xalgorix/<version>` never establish attribution. Require at least three independent corroborated signals across distinct layers (high-level behavioral categories: network reconnaissance, privileged container behavior, and callback egress):

- **Target-side network and application**: Discovery probes overlap with Rod browser loads and delayed `Verifier` re-testing waves.
- **Operator-host container layer**: Privileged Kali container listening on `:9137`, storing `~/.xalgorix/data/` or `xalgorix-data`, and spawning `apt`, `go`, `cargo`, `pip`, or `npm` installs under uid 0 with `AllowAutoInstall` active.
- **Egress**: LLM TLS, 5-second `interactsh` polls, optional webhooks.
- **Blind spots**: Custom `XALGORIX_OOB_PUBLIC_URL` replaces public OAST, disabling auto-install removes package-manager noise, and custom authorization headers stay optional or easily spoofed.

## 10. Mitigation and hardening

- **Container privileges and auto-install**: Replace `privileged: true` in `docker-compose.yml:26` with the minimum capabilities required (or non-privileged container where raw sockets are unnecessary). Explicitly set `XALGORIX_ALLOW_AUTO_INSTALL=false` and `XALGORIX_AUTO_INSTALL_SUDO=false` to block runtime package installation.
- **Network and dashboard binding**: Change `"9137:9137"` to `"127.0.0.1:9137:9137"` behind an authenticated TLS reverse proxy. Keep `AllowLocalTargets=false` on shared hosts. Restrict outbound egress to approved targets, LLM gateways, and internal OOB relays (disabling public `interactsh` if policy forbids third-party OAST).
- **Secrets and safety defaults**: Pass explicit `XALGORIX_PASSWORD` via secret management rather than relying on log-printed bootstrap passwords. Review `XALGORIX_GEMINI_SAFETY` if organizational policy prohibits `BLOCK_NONE`.
- **Containment and impact**: Stop the container, rotate exposed LLM keys and webhook URLs, and inspect `/tmp/xalgorix-crash.log` and `xalgorix-data` permissions (`0700`). Removing `privileged: true` disables interface manipulation, VPN tunnels, and `ptrace` debuggers (`docker-compose.yml:27-36`).

## 11. Six-stage Blue Team integration

1. **Forensic**: Freeze `xalgorix-data`, `docker inspect`, container stdout (masking initial password), `/tmp/xalgorix-crash.log`, and target/egress logs in UTC.
2. **Reporting**: Separate `Verifier`-checked findings from confirmed target impact; redact secrets.
3. **Plan**: Open manual tickets to remove `privileged: true`, bind `:9137` to loopback, disable auto-install, and patch target vulnerabilities.
4. **Heal (strictly operator-led manual)**: Operators manually revise compose manifests, env vars, egress rules, and code under change control. Konoha Blue Mode never runs automated remote remediation or mutates production hosts.
5. **Post-Forensic**: Pull fresh logs confirming non-privileged loopback posture.
6. **Post-Reporting**: Close findings after verification and archive records of removed runtime packages and rotated credentials.

## 12. Konoha capability mapping

| Blue-Team Activity | Real Konoha MCP Tools (`src/mcp_tool_manifest.json`) | Limits and Operator-Supplied Inputs |
|---|---|---|
| Review exported `findings.json`, `scan.json`, compose, crash logs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Readable workspace text/JSON files only |
| Check reported vulnerabilities against target source | `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Local indexed repositories only |
| Static security audit and hygiene gates | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static review and Vault metadata; zero secret viewing |
| Check referenced CVEs or Go module advisories | `web_search` | Public advisory lookup only |
| Docker runtime audit, Interactsh monitoring, SIEM/WAF logs | None (unsupported) | **Gap**: Konoha has no monitoring daemon or collector. Operators supply exported logs and `docker inspect` JSON |

Reused Akatsuki references: `blue-team/six-stage-blue-team-lifecycle.md`, `blue-team/agent-execution-surface-defense.md`, `blue-team/config-hardening.md`, `blue-team/secret-leakage-audit.md`, `blue-team/security-final-gate.md`.

## 13. Limitations and unknowns

- **Source coverage gaps**: `internal/tools/`, `internal/web/handlers_router.go`, and Kubernetes Helm templates under `deploy/chart/` were skipped during line-by-line review; chart defaults remain `unknown`, and prompt text stays omitted intentionally.
- **Unverified runtime behavior**: Static-only rules blocked running Rod, `interactsh` timers, or live package installs.
- **Third-party visibility**: Public `interactsh` callbacks remain outside defender control without target DNS, proxy, or firewall egress telemetry.

## 14. References

Commit-pinned GitHub permalinks at `9b6912357af0b9f27994fc590a88d3ea700d0237`:

- [LICENSE](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/LICENSE#L1-L25) (Apache-2.0) | [go.mod](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/go.mod#L1-L25) (module `github.com/xalgord/xalgorix/v4`)
- [Dockerfile](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/Dockerfile#L1-L80) (root Kali image) | [docker-compose.yml](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/docker-compose.yml#L1-L50) (`privileged: true`, `:9137`)
- [main.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/cmd/xalgorix/main.go#L31-L75) (port, crash log) | [config.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/config/config.go#L20-L76) (`BLOCK_NONE`) | [L744-L745](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/config/config.go#L744-L745) (`AllowAutoInstall`)
- [verifier.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/agent/verifier.go#L1-L38) | [agent_guard.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/agent/agent_guard.go#L17-L34) | [scopeguard.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/scopeguard/scopeguard.go#L1-L40)
- [scanheaders.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/scanheaders/scanheaders.go#L1-L40) | [interactsh.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/oob/interactsh.go#L1-L33) | [oob/server.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/oob/server.go#L1-L40)
- [mcpserver/server.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/mcpserver/server.go#L34-L52) | [auth_session.go](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/internal/web/auth_session.go#L29-L42) | [ARCHITECTURE.md](https://github.com/xalgorix/xalgorix/blob/9b6912357af0b9f27994fc590a88d3ea700d0237/docs/ARCHITECTURE.md)

Supplementary inventory verified via `git ls-files`: `internal/auth/driver_pkce.go`, `internal/auth/driver_device.go`, `internal/har/har.go`, `internal/proxy/egress_linux.go`, `internal/reporting/risk.go`, `internal/reporting/severity.go`, `internal/web/legacy_import.go`, and `internal/web/retention.go`. Static linters in root include `.golangci.yml`, `.govulncheck.yaml`, and `.semgrep.yml`.
