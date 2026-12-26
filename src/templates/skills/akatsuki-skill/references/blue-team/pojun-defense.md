---
name: akatsuki-skill/blue-team/pojun-defense
description: Source-verified Blue-Team defensive dossier for chu0119/Pojun covering its Go monolith architecture, planner and loop-guard workflow, egress and honeyguard boundaries, forensic artifacts, multi-signal detection, Konoha MCP mapping, and operator-led remediation.
---

# Pojun Blue-Team Defensive Dossier

## 1. Purpose and Scope

This dossier supports **Blue Mode** defense, forensic review, and hardening around `chu0119/Pojun`. Defenders apply it to audit authorized staging deployments, interpret Pojun execution boundaries, and investigate suspected activity without over-claiming attribution from single network markers. It stays strictly defensive: zero C2 setup steps, persistence recipes, evasion guidance, or exploit payloads appear below. Baseline claims reflect static inspection of commit `7bd23d7` unless labeled `[doc-claim]`, `[inference]`, `[hypothesis]`, or `[unknown]`.

## 2. Research Provenance

| Field | Value |
|---|---|
| Upstream URL | `https://github.com/chu0119/Pojun` |
| Branch | `main` |
| Pinned Commit SHA | `7bd23d7e9cc6fba6bd605b42ff235ec947772c1d` |
| Commit Date (UTC) | `2026-12-24T03:16:39Z` (committer local `2026-12-24T11:16:39+08:00`) |
| Research Date | `2026-12-26` |
| Repository Status | Full source available (1,733 tracked files) `[source-verified]` |
| License and Notices | `AGPL-3.0` (`LICENSE`) |
| Reference Posture | Static, reference-only defensive research. Zero upstream code, prompts, or prose were copied, built, installed, or executed. |

## 3. Project Architecture

Pojun builds as a Go 1.26 monolith (`go.mod`, line 3) embedding a Next.js static UI via `go:embed` with `-tags embedui` (`Dockerfile`, lines 10-25). A companion host helper (`pojun-hostd`, `hostd/server.go`) handles tooling checks and self-upgrades. The README describes a multi-agent autonomous testing platform backed by PostgreSQL `[doc-claim]`, while `cmd/pojun/main.go` (lines 1-3, 99) also wires SQLite stores inside the data directory.

| Subsystem | Source Path / Key Symbols | Role and Trust Boundary |
|---|---|---|
| Control Plane CLI | `cmd/pojun/main.go:run`, `isLoopbackListenAddr`, `warnIfExposed` | Binds `127.0.0.1:8787` by default; warns on exposed binds. |
| HTTP API and Auth | `server/server.go`, `server/auth.go` (`jwtKeyFilename`, `jwtTTL`) | Console/API, ScopeSentry sync (lines 1402-1406), JWT auth (7-day TTL, bcrypt 8-rune min, 72-byte cap), and opt-in OTLP init (line 250). |
| Planner and Loop Guard | `agent/planner.go:Planner`, `agent/chat_loop_guard.go:chatLoopState` | Event-driven `norma` planner (`go.mod`, line 6); aborts repeated chat tool loops. |
| Finding Quality Gates | `agent/finding_recorder.go:validateFindingEvidence`, `agent/tools_merge.go:mergeFindings`, `db/finding_keys.go:queryMergeCandidateIDs` | Enforces rune floors (200/120) and verification tiers; merges same-task duplicates with mandatory audit `reason` notes. |
| Recording Proxy and TLS | `cmd/pojun/main.go` (`-proxy`, `-tls`), `tlsmgr/manager.go` (`ModeOff`, `ModeSelfSigned`, `ModeImport`, `ModeACME`) | Local capture proxy on `127.0.0.1:8788`; certs saved under `<data>/tls`. |
| Egress and Redirect Layer | `egress/tproxy_firewall.go:applyRedirectRules`, `egress-guard/README.md`, `docker-compose.egress-guard.yml` | Linux `POJUN_TPROXY` chain plus optional `dnsmasq` + `ipset` guard container. |
| Honeypot Guard | `honeyguard/honeyguard.go` | Static artifact-risk inspection and quarantine dir blocks. |
| Approval Interceptor | `intercept/intercept.go:WithConvID` | Links operator approvals to `ConvIDKey`. |
| Companion Packages | `hostd/`, `mihomo/`, `notify/`, `selfupdate/`, `vulnintel/`, `mcp-servers/`, `c2/` | Helper daemon, proxy, webhooks, updater, templates, MCP, `c2/` boundary. |

Note on `c2/` and `server/c2_*`: this repository ships `c2/native/`, `c2/protocol/`, `server/c2_native_api.go`, and `server/c2_relay.go`. Those modules widen post-access listener and relay risk inside any deployment; this dossier records only that boundary presence and omits operational usage guidance.

## 4. Implemented Methodology

1. **Startup and Storage**: `cmd/pojun/main.go:run` parses `-addr`, `-data`, `-proxy`, and `-tls`, flags non-loopback binds, and attaches PostgreSQL (`POJUN_PG_DSN`) alongside local SQLite stores under `data/`.
2. **Event-Driven Planning**: `agent/planner.go:Planner` reads exploration state, applies optional scope-guard settings (`scopeGuard`, `scopeInheritWrites`), tracks active intents, and emits frontier work.
3. **Chat Loop Guard**: `agent/chat_loop_guard.go` normalizes tool-call JSON keys (`normalizeLoopInput`) and tracks consecutive repeats (`recordCall`, `recordError`). `chatLoopSoft=3` appends corrective guidance; `chatLoopHard=8` cancels the turn. Meta-tools (`TodoWrite`, `TodoRead`, `TaskList`, `TaskOutput`, `TaskStop`) remain exempt (`chatLoopExempt`, lines 34-40).
4. **Evidence Floor and Deduplication**: `agent/finding_recorder.go:validateFindingEvidence` mandates 200 runes for `critical` and 120 runes for `high` findings (lines 15-26), paired with `EvidenceGrade` (`EvidenceNone`, `EvidenceVersion`, `EvidenceBehavior`, `EvidenceReplay`, lines 33-40). `db/finding_keys.go:queryMergeCandidateIDs` combines weak keys with semantic duplicate hints, and `merge_findings` consolidates active same-task records (`agent/tools_merge.go`, lines 23-31).
5. **Honeypot Defense and Approvals**: `honeyguard/honeyguard.go:Policy` defaults to `Enabled=true`, `Mode=audit` (logs without blocking), and `QuarantineMode=block` (denies quarantine-dir execution). Interactive approvals correlate through `intercept.ConvIDKey`.
6. **Self-Update Loop**: `selfupdate/selfupdate.go` stages upgrades beside the binary, exits with code `75` (`ExitRestart`), performs SHA-256 plus startup checks, and rolls back after `maxAttempts=3` consecutive crashes.

## 5. Source-Level Execution Map

```text
cmd/pojun/main.go:main -> run
  -> warnIfExposed(-addr) [default 127.0.0.1:8787]
  -> server.BuildVersion = version
  -> server/server.go -> telemetry.Init(ctx) [line 250, opt-in OTLP]
       -> HTTP routes + server/auth.go (JWT + bcrypt) + /api/sync/scopesentry/*
       -> agent/planner.go:Planner (norma provider + optional proxy 127.0.0.1:8788)
            -> agent/chat_loop_guard.go (soft=3, hard=8)
            -> agent/finding_recorder.go (200/120 rune floor, EvidenceGrade)
            -> agent/tools_merge.go:merge_findings -> db/finding_keys.go:queryMergeCandidateIDs
            -> honeyguard/honeyguard.go (audit default, quarantine block)
            -> intercept/intercept.go (ConvIDKey approval state)
  -> selfupdate/selfupdate.go -> ExitRestart (75) supervised by start script
```

| Verification Point | File and Lines | Confirmed Detail |
|---|---|---|
| Default bind and proxy | `cmd/pojun/main.go:47,98-103` | `127.0.0.1:8787` console; `127.0.0.1:8788` recording proxy; `-tls=auto` |
| Auth parameters | `server/auth.go:24-33` | `jwt.key`, `auth.password_hash`, `jwtTTL=7d`, `minPasswordRunes=8`, `maxPasswordBytes=72` |
| OTLP opt-in | `server/server.go:250` | `telemetry.Init(ctx)` activates only with explicit `OTEL_TRACES_EXPORTER=otlp` / endpoint |
| Loop guard bounds | `agent/chat_loop_guard.go:27-30` | `chatLoopSoft=3`, `chatLoopHard=8` |
| Evidence thresholds | `agent/finding_recorder.go:18-25` | `critical >= 200` runes, `high >= 120` runes |
| Transparent redirect | `egress/tproxy_firewall.go:22-35` | `iptables -t nat` chain `POJUN_TPROXY` hooked at `OUTPUT` position 1 |
| Hardened Compose profile | `docker-compose.hardened.yml:30-42` | `user: "10001:10001"`, `cap_drop: [ALL]`, `cap_add: [NET_BIND_SERVICE, NET_RAW]`, `read_only: true` |

## 6. Execution Surface Analysis

- **Process and Host Tooling**: `Dockerfile` (lines 55-100) installs CLI utilities (`nmap`, `masscan`, `sqlmap`, `hydra`, `whatweb`, `nikto`, `ffuf`, `john`, `socat`, `proxychains4`, `nuclei`, `kerbrute`, `waybackurls`, `killwxapkg`) plus global Node packages (`@playwright/mcp@latest`, `@playwright/cli@latest`, `playwright@latest`) and Chromium. `pojun-hostd` executes host installs and upgrades (`hostd/server.go`).
- **Filesystem and Temp Artifacts**: `docker-compose.yml` bind-mounts `./data:/app/data` (housing `jwt.key`, SQLite stores, TLS certs under `<data>/tls`) and `./skills:/app/skills`. Self-updater stages `pojun.new` and `pojun.old` next to the binary (`selfupdate/selfupdate.go`, lines 44-48).
- **Browser and HTTP**: Ships `chromedp` (`go.mod`, line 9) alongside Playwright MCP/Chromium (`Dockerfile`, lines 98-100); routes target requests through `127.0.0.1:8788` when enabled.
- **Network, DNS, and Egress**: `docker-compose.egress-guard.yml` (lines 60, 74-76) and `docker-compose.yml` comments (lines 7-12) define Linux-only host-network `egress-guard` using `NET_ADMIN` with `dnsmasq` at `172.31.250.1` and `ipset` allowlists. Absent `egress-guard`, container egress stays unrestricted `[inference]`. `egress/tproxy_firewall.go` mutates `nat/OUTPUT` via `POJUN_TPROXY` on Linux. Reverse-listener port ranges appear commented out in `docker-compose.yml` (line 61).
- **Containers, Caps, and Mounts**: Default `docker-compose.yml` omits `user:`, `read_only`, and `cap_drop`, leaving `mem_limit`/`cpus`/`pids_limit` commented (lines 70-77). Only `docker-compose.hardened.yml` applies UID `10001:10001`, `cap_drop: ALL`, `no-new-privileges:true`, `read_only: true`, and `/tmp:size=1g`. Default Compose mounts zero `/var/run/docker.sock`.
- **Credentials and Env Vars**: `docker-compose.yml` (lines 43-52) accepts `POJUN_PG_DSN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `POJUN_LLM_PROVIDER`, `POJUN_LLM_MODEL`, `POJUN_LLM_BASE_URL`, `POJUN_LLM_PROXY`, `POJUN_UPDATE_PROXY`, and `POJUN_BIND_IP`. `jwt.key` sits on disk under `./data`.
- **Databases and State**: PostgreSQL (`postgres:16-alpine`, `pgdata` volume) plus SQLite under `./data` (`cmd/pojun/main.go`, line 99; `docker-compose.yml`, lines 15-28).
- **LLM Providers and Telemetry**: Supports Anthropic, OpenAI, or compatible gateways (`POJUN_LLM_BASE_URL`). OTLP export activates only with explicit `OTEL_TRACES_EXPORTER=otlp` and an endpoint (`server/server.go`, line 250). Static inspection found zero default PostHog, Scarf, or Sentry beacons across `cmd/`, `server/`, `agent/`, or `config/`. Outbound alerts exist in `notify/` (webhook, email, Telegram, DingTalk, Feishu, WeCom).

## 7. Observable Forensic Evidence

| Artifact / Signal | Code Origin | Required Telemetry Source | Forensic Value and Limits |
|---|---|---|---|
| Console exposure warning | `cmd/pojun/main.go:65-78` | Container stdout / journald / stderr | Flags non-loopback console bind plus listen address. |
| `jwt.key` and SQLite stores | `server/auth.go:24`, `docker-compose.yml:63-65` | Host filesystem snapshot / auditd | Tracks operator keys and task history; handle as sensitive data. |
| `egress-guard` DNS/policy logs | `docker-compose.egress-guard.yml:60` | Host bind `./egress-guard/logs` | Captures blocked/allowed egress lookups when override runs. |
| `POJUN_TPROXY` nat chain | `egress/tproxy_firewall.go:22-35` | Linux `iptables-save` / auditd | Confirms active transparent proxy hooks on Linux hosts. |
| `honeyguard` alert records | `honeyguard/honeyguard.go:30-45` | App logs / DB audit rows | Surfaces commands matching suspicious target-artifact patterns. |
| Self-update staged binaries | `selfupdate/selfupdate.go:44-48` | Binary dir FIM / exit code `75` | Signals in-place upgrade attempt or rollback. |
| Outbound LLM / notify / update egress | `docker-compose.yml:44-52`, `notify/` | Egress proxy / firewall / DNS logs | Correlates API hosts and webhook alerts; bodies stay opaque absent gateway logs `[inference]`. |

Missing telemetry: without `egress-guard`, proxy logging, or OTLP export enabled, network targets and full LLM prompt traces are not captured centrally by default `[inference]`.

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was this run authorized under written staging RoE? Did `docker-compose.hardened.yml` and `egress-guard` apply? Were `c2/` APIs or external `notify/` channels enabled? Did `POJUN_BIND_IP` expose port `8787` beyond loopback?
2. **Preserve Evidence**: Capture `docker inspect` JSON, container stdout logs, `iptables -t nat -S POJUN_TPROXY`, `./egress-guard/logs`, and read-only snapshots of `./data` (restrict permissions before sharing because `jwt.key` and target captures reside there). Hash `pojun`, `pojun-hostd`, and any `pojun.new`/`pojun.old` files.
3. **Timeline Reconstruction**: Normalize all logs to UTC. Align task creation, `honeyguard` audit alerts, `merge_findings` reasons, egress-guard denials, reverse-proxy target hits, and process exit `75` restarts.
4. **Confidence Classification**: Classify every finding as `[source-verified]`, `[doc-claim]`, `[inference]`, `[hypothesis]`, or `[unknown]`. Treat scanner findings inside Pojun's DB as unverified claims until reproduced in target code and logs.
5. **False Positives and Attribution Limits**: Bundled tools (`nmap`, `nuclei`, `sqlmap`, `ffuf`, `playwright`) are common across security suites. Do not attribute target-side probes to Pojun without host, container, or operator-side corroboration.

## 9. Detection and Correlation Guidance

Never attribute activity to Pojun from an isolated User-Agent, HTTP header, or single scanner signature. Require **at least three independent corroborated signals** across distinct layers:

- **Host and Container Layer**: Container running `ghcr.io/chu0119/pojun` or Go binary executing `pojun` and `pojun-hostd`, writing `./data/jwt.key` and binding `8787`/`8788`, optionally creating `iptables` chain `POJUN_TPROXY`.
- **Network and Egress Layer**: Simultaneous outbound flows from one source to LLM APIs (`api.anthropic.com`, `api.openai.com`, or custom base URL), GitHub Releases (self-update / `nuclei` template sync), and configured `notify/` webhooks alongside target scans.
- **Target Application Layer**: High-frequency blended scanner probes (`nmap`, `nuclei`, `sqlmap`, `ffuf`) paired with headless Chromium rendering and ScopeSentry or MCP sync calls.
- **Blind Spots**: `POJUN_BIND_IP` behind a reverse proxy obscures direct port `8787` exposure. Disabled proxy (`-proxy=""`) eliminates local `8788` recording. Unpinned Docker tags (`:latest` in `docker-compose.yml:33`) and dynamic `nuclei` downloads (`Dockerfile:86-92`) drift binary hashes over time.

## 10. Mitigation and Hardening

- **Deployment Profile**: Adopt `docker-compose.hardened.yml` (`user: "10001:10001"`, `cap_drop: [ALL]`, `no-new-privileges:true`, `read_only: true`, `/tmp` tmpfs) and uncomment `mem_limit`, `cpus`, and `pids_limit`. Drop `NET_RAW` unless SYN scanning is authorized `[inference]`.
- **Network Isolation**: Keep `POJUN_BIND_IP=127.0.0.1` behind an authenticated HTTPS reverse proxy. On Linux, attach `docker-compose.egress-guard.yml` with narrow `scope-domains.txt` and `scope-cidrs.txt`, blocking RFC1918 host services and cloud metadata CIDRs.
- **Honeypot and Guard Policy**: Raise `POJUN_HONEYPOT_GUARD` modes to `block` or `ask` instead of default `audit` for high-risk execution patterns; retain `QuarantineMode=block` (`honeyguard/honeyguard.go:38-45`).
- **Supply Chain and Secrets**: Pin image digests rather than `:latest`. Restrict `selfupdate` (`POJUN_UPDATE_PROXY`) on regulated hosts `[inference]`. Lock down `./data/jwt.key` and rotate `POSTGRES_PASSWORD`, LLM keys, and notification tokens after any suspected leak.
- **Logging and Containment**: Turn on external firewall egress logs plus optional internal OTLP export. Keep `c2/` relay ports and reverse-listener ranges off routable networks.
- **Operational Impact**: Strict `egress-guard` allowlists block unapproved template updates and external lookups. Switching `honeyguard` to `block` pauses legitimate artifact analysis until manually approved.

## 11. Six-Stage Blue Team Integration

| Stage | Operator and Konoha Workflow | Mutation Rule |
|---|---|---|
| **1. Forensic** | Pull host exports, `./egress-guard/logs`, `docker inspect`, and target WAF logs; read exported text with Konoha MCP tools. | Read-only intake. |
| **2. Reporting** | Build UTC timeline with epistemic tags, flagging unhardened Compose gaps, exposed `8787`, and `c2/` boundary risk. | Draft only. |
| **3. Plan** | Draft prioritized hardening steps (hardened profile, egress allowlist, key rotation, digest pinning) with rollback notes. | Operator sign-off. |
| **4. Heal (Manual Only)** | **Strictly operator-led manual remediation**: engineers apply Compose overrides, firewall rules, secret rotations, and target fixes under change control. Zero unattended production mutation runs from Konoha. | Manual execution. |
| **5. Post-Forensic** | Re-check fresh `docker inspect`, `iptables`, listening sockets (`8787`, `8788`), egress logs, and target logs. | Fresh verification. |
| **6. Post-Reporting** | Record residual risks, update disposition, and close items backed by post-change evidence. | Record locked. |

## 12. Konoha Capability Mapping

Every tool below matches `src/mcp_tool_manifest.json`.

| Defensive Need | Verified Konoha MCP Tool(s) | Scope / Explicit Gap |
|---|---|---|
| Search exported logs, Compose overrides, or JSON configs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Text files inside accessible workspaces; binary SQLite/PostgreSQL dumps demand operator JSON/CSV export. |
| Trace reported vulnerabilities in target code | `code_search`, `code_symbol`, `code_context`, `code_impact`, `get_file_structure` | Local indexed repos only; zero live target probing. |
| Security review, Vault hygiene, and dossier QA | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static checks and Vault ops; zero background daemon. |
| Cross-check CVEs and vendor advisories | `web_search` | Public advisories only. |
| Live Docker audits, `iptables`/`ipset` dumps, `egress-guard` streams, WAF/SIEM, DNS logs, PostgreSQL queries | None (no Konoha MCP tool exists) | **Unsupported gap**: operators export UTC-normalized telemetry manually. Konoha ships zero monitoring daemon or collector. |

## 13. Limitations and Unknowns

- **Uninspected Packages**: Full review excluded 286 `web/` files, 190 `skills/` files, `eval/`, `vulnintel/`, `mcp-servers/`, and `c2/` protocol internals (omitted by defensive scope).
- **Dynamic Behavior**: Runtime tool invocations, `pojun-hostd` privilege behavior on macOS/Windows, and `norma` provider request logs remain unexecuted `[unknown]`.
- **Doc vs Code Drift**: `README.en.md` mentions Go 1.24+ and PostgreSQL, whereas `go.mod` targets Go `1.26.11` and `cmd/pojun/main.go` retains SQLite initialization alongside PostgreSQL.
- **Field Baseline Metrics**: Engagement counts inside `README.en.md` remain unverified `[doc-claim]`.

## 14. References

- `chu0119/Pojun` `cmd/pojun/main.go` (`run`, `isLoopbackListenAddr`, `warnIfExposed`): `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/cmd/pojun/main.go#L44-L113`
- `go.mod`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/go.mod#L1-L28`
- `agent/chat_loop_guard.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/agent/chat_loop_guard.go#L27-L80`
- `agent/finding_recorder.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/agent/finding_recorder.go#L15-L45`
- `agent/tools_merge.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/agent/tools_merge.go#L23-L45`
- `db/finding_keys.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/db/finding_keys.go#L741-L744`
- `server/server.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/server/server.go#L250`
- `server/auth.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/server/auth.go#L23-L40`
- `honeyguard/honeyguard.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/honeyguard/honeyguard.go#L28-L45`
- `egress/tproxy_firewall.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/egress/tproxy_firewall.go#L14-L45`
- `docker-compose.yml`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/docker-compose.yml#L14-L80`
- `docker-compose.hardened.yml`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/docker-compose.hardened.yml#L29-L45`
- `docker-compose.egress-guard.yml`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/docker-compose.egress-guard.yml#L59-L80`
- `selfupdate/selfupdate.go`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/selfupdate/selfupdate.go#L33-L48`
- `Dockerfile`: `https://github.com/chu0119/Pojun/blob/7bd23d7e9cc6fba6bd605b42ff235ec947772c1d/Dockerfile#L10-L100`
