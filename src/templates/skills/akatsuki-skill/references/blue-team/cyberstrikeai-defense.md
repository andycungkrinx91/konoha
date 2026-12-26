---
name: akatsuki-skill/blue-team/cyberstrikeai-defense
description: Source-verified Blue-Team defensive dossier for Sycun/CyberStrikeAI (distinct from CyberStrikeus/CyberStrike) covering its Go + Pi runtime, default-enabled C2 module, SQLite audit tables, processguard isolation, forensic indicators, and operator-led hardening.
---

# CyberStrikeAI Blue-Team Defensive Dossier

Use this reference in Blue Mode only. It supports defensive review of authorized deployments, incident triage, and manual hardening. Every claim carries an explicit epistemic tag (`source-verified`, `doc-claim`, `inference`, `hypothesis`, or `unknown`).

## 1. Purpose and Scope

`Sycun/CyberStrikeAI` is an open-source Go + React + Pi cybersecurity agent workbench (`source-verified`). This dossier covers its fork lineage, architecture, default configurations (including a default-on C2 flag), execution boundaries, forensic artifacts, multi-signal detection guidance, Konoha MCP mapping, and operator-led remediation. It excludes implant templates, beacon source, and offensive usage instructions.

## 2. Research Provenance

| Field | Verified Value |
|---|---|
| Upstream Repository | `https://github.com/Sycun/CyberStrikeAI` |
| Default Branch | `main` |
| Pinned Commit SHA | `7df31d1939772e2c6defd7faf46bcc1eed9f8010` |
| Commit Date (UTC) | `2026-12-26T08:30:05Z` (committer local `2026-12-26T16:30:05+08:00`) |
| Static Research Date | `2026-12-26` |
| Upstream License | `Apache-2.0` (`LICENSE`, `Copyright 2025 Ed1s0nZ` at `LICENSE:189`, `source-verified`) |
| Fork Lineage | Forked from `AIPentest/CyberStrikeAI` after upstream moved closed-source (`README.md:17`, `doc-claim`); `internal/update/update.go:41` still sets `DefaultRepoURL` to `https://github.com/AIPentest/CyberStrikeAI.git` (`source-verified`). |
| Disambiguation | **Unrelated to `CyberStrikeus/CyberStrike`.** Zero matches for `CyberStrikeus` exist in this repository (`source-verified`). |
| Reference Posture | Reference-only static audit. Zero upstream code, prompts, or prose copied, bundled, or executed. |

## 3. Project Architecture

CyberStrikeAI compiles a Go 1.26.12 backend (`go.mod`) serving a React 19 + Semi Design frontend (`web/`), orchestrating a pooled Node.js Pi 1.10.0 worker (`runtime/pi/src/worker.ts`) while retaining tool execution on the host (`internal/agentruntime/pi.go`, `source-verified`).

Table entries below reflect pinned `7df31d1` source directly; non-source items (`doc-claim`, `inference`, `hypothesis`, or `unknown`) carry inline tags.

| Component | Source Path and Key Symbols | Role and Trust Boundary |
|---|---|---|
| Server Entry & CLI | `cmd/server/main.go`, `cmd/mcp-stdio/main.go` | Bootstraps HTTPS/HTTP API, updates, backups, and isolation probes. |
| Pi Agent Runtime | `internal/agentruntime/pi.go:ResolveWorker`, `runtime/pi/src/worker.ts` | Pools Node Pi workers while host keeps tool execution. |
| Deep Assessments | `internal/deepassessment/{engine,graph,intents,receipts,scope_guard,store}.go` | Drives long-running assessments over attack-surface graph, intents, and fact receipts. |
| Security Executor | `internal/security/executor.go:Executor`, `auth_manager.go:AuthManager` | Dispatches YAML recipes (`tools/*.yaml`), stores SHA-256 session digests, and kills idle shells. |
| Process Isolation | `internal/processguard/guard.go:Configure`, `Group` | Cross-platform containment via Linux cgroups, Windows job objects, or Unix watchdog (`auto`, `required`, `process_group`). |
| Optional Docker Backend | `internal/sandbox/manager.go:Manager` | Calls `docker` CLI with per-conversation `0700` dirs when enabled. |
| Guard Rails | `internal/promptguard/envelope.go:Envelope`, `internal/toolguard/toolguard.go` | Nonce-tags untrusted output; blocks `.gov`, `.edu`, and destructive paths by regex. |
| Built-in C2 Subsystem | `internal/c2/{types,listener,manager,crypto}.go` | Abstract listener registry (`tcp_reverse`, `http_beacon`, `https_beacon`, `websocket`), AES-256-GCM, SQLite backing. |
| Plugin Hub & Gateway | `internal/pluginhub/{manager,lifecycle}.go`, `llmgateway/gateway.go` | Manifest approval (`admin_confirm`) and loopback LLM proxy. |
| Update & Audit | `internal/update/update.go`, `internal/audit/` | Self-update (`git`/`go build`) plus SQLite operational audit. |

### State Transitions

Deep assessments track intents, receipts, and graph mutations inside SQLite (`internal/database/schemas/application.sql`, `source-verified`). Built-in C2 sessions record `active`, `sleeping`, `dead`, and `killed`, while tasks transition across `queued`, `sent`, `running`, `success`, `failed`, and `cancelled` (`internal/c2/types.go`, `source-verified`).

## 4. Implemented Methodology

1. **Interactive & Multi-Agent Modes**: `config.example.yaml:384-396` configures `single`, `deep`, `plan_execute`, and `supervisor` orchestration modes backed by markdown agent profiles (`agents/*.md`) and Pi workers (`source-verified`).
2. **Goal-Driven Deep Assessments**: The engine pairs an attack-surface graph with an intent queue, receipt-backed facts, coverage tracking, and acceptance checks (`internal/deepassessment/`, `source-verified`).
3. **Batch Queues & Robots**: List-driven queues (`batch_task_queues`, `batch_tasks`) and messaging integrations (WeCom, DingTalk, Feishu/Lark, Discord, Slack via `go.mod`) dispatch tasks remotely (`source-verified`).
4. **HITL & Tool Guard**: `internal/toolguard/toolguard.go` blocks matching regex arguments before execution, while `internal/hitl/` gates non-whitelisted tools (`config.example.yaml:273`). Both explicitly note limitations against obfuscated or redirected calls (`source-verified`).
5. **Failure & Timeout Handling**: External MCP servers cap at `2` concurrent calls per server (`16` global) and trip a circuit breaker after `3` consecutive failures with a `60s` cooldown (`internal/config/config.go:2495-2499`). Idle shell output terminates after `300s` (`source-verified`).

## 5. Source-Level Execution Map

| Entry / Flow | Exact Path and Line Reference | Boundary Note |
|---|---|---|
| Main Startup | `cmd/server/main.go:27-115` | Parses `--https`, `--http`, `--reset-admin-password`, `--check-process-isolation`, `--update`, `--update-rollback`, and `--restore-backup`. |
| Default Network Bind | `internal/config/config.go:2470` | `Server.Host` defaults to `"0.0.0.0"`, `Port: 8080`. HTTP MCP stays off (`127.0.0.1:8081`). |
| C2 Default-On Drift | `internal/config/config.go:51,2570-2581`, `config.example.yaml:477-478` | `EnabledEffective()` returns `true` if omitted, and `config.example.yaml` enables C2 despite `SECURITY.md` warning against it. |
| Update Repo Drift | `internal/update/update.go:41`, `config.example.yaml:4` | Blank `update.repo` falls back to `AIPentest/CyberStrikeAI.git` instead of `Sycun/CyberStrikeAI`. |
| Pi Worker Dispatch | `internal/agentruntime/pi.go:ResolveWorker` | Loads `runtime/pi/dist/worker.js` or `.builds/<fingerprint>/dist/worker.js`; host runs tools unless Docker sandbox is toggled. |
| Process Guard | `internal/processguard/guard.go:39-60` | Defaults `mode: "auto"`, `MaxProcesses: 256`, `MemoryMaxBytes: 2 GiB`. Only `required` fails closed. |
| Docker Sandbox | `internal/sandbox/manager.go:61-75` | Calls host `docker` CLI; rejects unauthenticated or malformed conversation IDs. |
| Tool/Prompt Guards | `internal/toolguard/toolguard.go:57-90`, `internal/promptguard/envelope.go` | Regex pre-exec filters plus nonce-framed untrusted tool outputs. |

## 6. Execution Surface Analysis

- **Process and Subprocess**: Tool YAML templates execute via `internal/security/executor.go` under `processguard`, alongside interactive PTY shells (`github.com/creack/pty`). Self-update invokes `git` and `go build -o ... ./cmd/server` (`internal/update/build.go:47`).
- **Filesystem and Temp Artifacts**: Persists `data/conversations.db`, `data/knowledge.db`, `tmp/workspace`, `tmp/reduction`, `tmp/c2`, `chat_uploads`, `data/workflow-checkpoints`, `data/conversation_artifacts`, and `log/diagnostic-*.log` (`config.example.yaml:98-120,2508-2509`).
- **Browser and HTTP**: Ships `api-schema-analyzer`, `dalfox`, `ffuf`, `gobuster`, `katana`, `dirsearch`, and Playwright recipes (`tools/`).
- **Network, DNS, and Egress**: Separates testing proxies from LLM API egress (`README.md:30`, `doc-claim`). Cyberspace search keys (`FOFA_API_KEY`, `ZOOMEYE_API_KEY`, `QUAKE_API_KEY`, `SHODAN_API_KEY`) appear in `docker-compose.yml`. Built-in C2 binds listener ports whenever enabled.
- **Containers, Caps, and Mounts**: `docker-compose.yml` publishes `${CSAI_BIND_HOST:-0.0.0.0}:8080`, adds `host.docker.internal:host-gateway`, grants `NET_RAW`, allocates `shm_size: "256m"`, and omits `docker.sock`.
- **Environment and Secrets**: API keys, plugin tokens, TLS certs, and `CSAI_BACKUP_PASSPHRASE` protect sensitive state (`cmd/server/main.go`, `config.example.yaml`).
- **Database and Persistence**: SQLite (`internal/database/schemas/application.sql`) tracks 40+ tables including `audit_logs`, `assets`, `attack_chain_nodes`, `c2_*`, `conversations`, `hitl_interrupts`, `project_facts`, `plugin_*`, and `asm_*`.
- **LLM Provider and Telemetry**: Supports OpenAI-compatible and Anthropic Messages channels (`config.example.yaml:132-139`), plus optional embeddings (`knowledge.enabled: false` in example YAML vs `true` in `config.go:2533`). Zero product analytics beacons appeared in inspected configs.

## 7. Observable Forensic Evidence

| Artifact | Origin / Path | Required Telemetry | Correlation & Limits |
|---|---|---|---|
| Operational Audit Log | SQLite `audit_logs` (`internal/audit/`) | DB read-only export | On by default (retention `15d` example / `90d` code); omits chat bodies and per-tool args. |
| Diagnostic Logs | `log/diagnostic-*.log` | Host volume `./docker-data/log` | Daily `warn`+ files kept `14d` (`config.example.yaml:73-77`). |
| Tool & Assessment State | `data/conversations.db` (`project_fact_receipts`, `hitl_interrupts`, `plugin_runtime_logs`, `asm_tasks`) | DB snapshot | Links conversations, receipts, approvals, and queues. |
| C2 Artifacts & Tables | `tmp/c2` and `c2_{events,files,listeners,payload_artifacts,profiles,sessions,tasks}` | Disk + DB export | Retains `30d` when `storage.auto_clean` stays off. |
| Workspaces & Uploads | `tmp/workspace`, `tmp/reduction`, `chat_uploads` | Disk volume export | Retains spilled outputs and uploads. |

Missing capabilities: `audit_logs` explicitly omits raw prompts and every tool call (`config.example.yaml:78`), and `storage.auto_clean` defaults off (`source-verified`), meaning unpruned data accumulates until cleaned manually.

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was `c2.enabled` explicitly set to `false`? Was `update.repo` pointed at `Sycun/CyberStrikeAI` or left unset (pointing at `AIPentest/CyberStrikeAI.git`)? Were messaging bots or HTTP MCP enabled?
2. **Evidence Collection**: Snapshot `config.yaml` (redact keys), `data/conversations.db`, `data/knowledge.db`, `log/diagnostic-*.log`, and `tmp/` metadata (`source-verified` paths). Capture active listener sockets and Docker container inspect output.
3. **Timeline Reconstruction**: Join `audit_logs`, `hitl_interrupts`, `c2_events`, `c2_tasks`, and `plugin_operations` timestamps in UTC against reverse-proxy logs and target origin logs. Note `TZ=Asia/Shanghai` in `docker-compose.yml` for `diagnostic-*.log` filenames (`source-verified`).
4. **Confidence Classification**: Distinguish `source-verified` default-on settings from `inference` about target-side probing and `unknown` gaps (unlogged chat/tool args in `audit_logs`).
5. **False Positives**: Authorized internal ASM scanners, CI runs using `nmap`/`ffuf`/`nuclei`, and unrelated `CyberStrikeus/CyberStrike` references must not be conflated with `Sycun/CyberStrikeAI`.
6. **Attribution Limits**: Wrapped CLI scanners produce standard upstream wire footprints. Without host artifacts or correlated session behavior, target traffic alone cannot prove CyberStrikeAI origin (`inference`).

## 9. Detection and Correlation Guidance

Never attribute an incident from one User-Agent, header, or banner. Require corroboration across independent network, app, and host telemetry spanning high-level execution, discovery, and command-and-control anomalies.

- **Authorized Operator Host**: Unexpected listeners or `c2_listeners` rows on a chat-only box (`EnabledEffective() == true`) signal drift when paired with `CAP_NET_RAW`, pooled Node Pi workers, and `git`/`go build` self-update runs.
- **Target Edge and App**: Multi-stage recon (`nmap`, `dirsearch`, `katana`, `dalfox`, `ffuf`) transitioning swiftly into structured API schema probes and login anomalies warrants UTC cross-checks (`inference`).
- **Blind Spots**: `audit_logs` omits raw tool calls. Regex filters miss encoded URLs or HTTP redirects, `auto_clean: false` retains artifacts indefinitely, and blank `update.repo` silently points back at legacy upstream.

## 10. Mitigation and Hardening

| Layer | Manual Operator Action | Operational Impact |
|---|---|---|
| C2 & Exposure | Explicitly set `c2.enabled: false` unless authorized; bind `server.host` to `127.0.0.1` behind TLS reverse proxy; keep `mcp.enabled: false` or assign random auth header. | Disables unused C2 listeners and public exposure. |
| Update Integrity | Explicitly pin `update.repo: https://github.com/Sycun/CyberStrikeAI` (or disable updates in air-gapped hosts); monitor `--update` usage. | Prevents fallback to legacy upstream repo. |
| Containment | Set `processguard` `mode: "required"` on Linux with cgroups; enable `sandbox.enabled: true` for untrusted tasks; remove `NET_RAW` when raw scanning is unnecessary. | Fails closed on hosts lacking cgroup support. |
| Governance | Keep high-risk tools (`exec`, `c2_*`, `manage_webshell_*`) out of `hitl.tool_whitelist`; enforce strong passwords, HTTPS, and IP/VPN restrictions (`SECURITY.md`). | Adds manual approval latency. |
| Data Hygiene | Restrict `data/`, `config.yaml`, `chat_uploads/`, and `tmp/` to `0700`/`0600`; enable encrypted backups (`CSAI_BACKUP_PASSPHRASE`); purge expired C2 and workspace artifacts at closeout. | Minimal overhead. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Collect redacted configs, SQLite exports, `diagnostic-*.log`, and target telemetry read-only.
2. **Reporting**: Document verified configuration drift (`c2.enabled`, `update.repo`, `0.0.0.0:8080`) with epistemic tags.
3. **Plan**: Draft change-controlled hardening steps for operator review.
4. **Heal (strictly operator-led manual)**: Operators manually edit `config.yaml`, disable C2, rotate tokens/keys, restrict firewall exposure, and update target controls. Konoha never runs autonomous mutation.
5. **Post-Forensic**: Collect a fresh post-change snapshot confirming zero unwanted C2 listeners, pinned `update.repo`, and halted unauthorized traffic.
6. **Post-Reporting**: Record resolved controls, remaining `unknown` gaps, and final operator approval.

## 12. Konoha Capability Mapping

Only real tools from `src/mcp_tool_manifest.json` appear below.

| Defensive Task | Konoha MCP Tool(s) | Status / Explicit Gap |
|---|---|---|
| Review exported `config.yaml`, `docker-compose.yml`, logs, and Go/TS source | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Supported locally on workspace files. |
| Trace target code flaws and blast radius | `code_search`, `code_symbol`, `code_impact`, `code_context`, `get_file_structure` | Supported on indexed local roots. |
| Static security audit, prose check, CVE lookup | `akatsuki`, `anti_slop`, `docs_ai_detector`, `web_search` | Supported read-only. |
| Operator-configured Vault checks | `vault_list`, `vault_run` | Scoped to registered Vault entries. |
| Reused Akatsuki references | `six-stage-blue-team-lifecycle.md`, `agent-execution-surface-defense.md`, `config-hardening.md` | Cross-reference in Blue Mode. |
| Live SQLite queries, C2 network capture, SIEM/EDR/WAF ingestion, messaging-bot logs | None in `src/mcp_tool_manifest.json` | Unsupported gap. Operator must provide redacted UTC exports manually. No monitoring daemon exists. |

## 13. Limitations and Unknowns

- **Large codebase sampling**: Out of 1,912 tracked files, static review prioritized entry points, config defaults, security guards, sandbox, processguard, update, C2 interfaces, DB schema, and Compose manifests (`source_limited` for individual `internal/handler/*` routes, `tools/*.yaml` recipes, and `web/` components).
- **Upstream transition**: Closed-source transition history of `AIPentest/CyberStrikeAI` and provenance of `internal/pluginhub/catalog/*.yaml` remain `doc-claim` or `unknown` without external verification.
- **No runtime execution**: Dynamic Pi worker behavior, TLS self-signed cert generation, and plugin gateway runtime enforcement were not executed (`unknown`).

## 14. References

- [`LICENSE`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/LICENSE#L189) (Apache-2.0, `Copyright 2025 Ed1s0nZ`)
- [`README.md`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/README.md#L17) (fork lineage vs `AIPentest/CyberStrikeAI`)
- [`SECURITY.md`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/SECURITY.md#L1-L80) (deployment hardening guidance)
- [`go.mod`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/go.mod) (Go 1.26.12 dependencies)
- [`cmd/server/main.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/cmd/server/main.go#L27-L115) (CLI flags and env vars)
- [`config.example.yaml`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/config.example.yaml#L3-L485) (`update.repo`, audit, storage, `c2.enabled: true`)
- [`docker-compose.yml`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/docker-compose.yml) (`0.0.0.0:8080`, `NET_RAW`, volumes)
- [`internal/config/config.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/config/config.go#L2465-L2582) (defaults and `C2Config.EnabledEffective`)
- [`internal/config/operations.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/config/operations.go#L16-L23) (`SandboxConfig`)
- [`internal/update/update.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/update/update.go#L41) (`DefaultRepoURL`)
- [`internal/update/build.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/update/build.go#L47) (`go build` update step)
- [`internal/agentruntime/pi.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/agentruntime/pi.go) (`ResolveWorker`, host tool execution)
- [`internal/processguard/guard.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/processguard/guard.go#L1-L80) (`Options`, `Configure`)
- [`internal/sandbox/manager.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/sandbox/manager.go#L1-L80) (`Manager`, `docker` CLI backend)
- [`internal/promptguard/envelope.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/promptguard/envelope.go) (`Envelope`, `Neutralize`)
- [`internal/toolguard/toolguard.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/toolguard/toolguard.go#L1-L95) (`DefaultConfig`, regex guard)
- [`internal/c2/types.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/c2/types.go#L1-L85) (`ListenerType`, `SessionStatus`, `TaskStatus`)
- [`internal/security/auth_manager.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/security/auth_manager.go#L1-L60) (`AuthManager`)
- [`internal/security/executor.go`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/security/executor.go#L1-L60) (`Executor`)
- [`internal/database/schemas/application.sql`](https://github.com/Sycun/CyberStrikeAI/blob/7df31d1939772e2c6defd7faf46bcc1eed9f8010/internal/database/schemas/application.sql) (SQLite tables)
