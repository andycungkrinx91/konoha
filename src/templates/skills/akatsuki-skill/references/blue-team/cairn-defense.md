---
name: akatsuki-skill/blue-team/cairn-defense
description: Source-verified Blue-Team defensive dossier for Cavalon-io/cairn covering its Blackboard fact-intent graph, unauthenticated FastAPI control plane, host-network Kali worker containers, local CLI execution mode, forensic gaps, and operator-led remediation.
---

# Cairn Blue-Team Defensive Dossier

Use this dossier exclusively in Blue Mode. It supports staging audits, target-side triage, and manual containment against suspected Cairn activity. Untagged claims in source tables reflect pinned commit `8e7e0ea`; exceptions (`doc-claim`, `inference`, `hypothesis`, `unknown`) carry inline labels.

## 1. Purpose and Scope

Cairn is a general-purpose state-space search engine demonstrated primarily on penetration testing (`source-verified`). This dossier documents Cairn's control plane, worker dispatch model, container and host execution boundaries, forensic footprint, multi-signal detection guidance, Konoha MCP mapping, and manual mitigation workflow. It omits offensive recipes, exploit templates, and target-side payload instructions.

## 2. Research Provenance

| Field | Verified Value |
|---|---|
| Upstream Repository | `https://github.com/Cavalon-io/cairn` |
| Default Branch | `main` |
| Pinned Commit SHA | `8e7e0ea67552383851dfcabfba0c4e9c8d007878` |
| Commit Date (UTC) | `2026-09-07T15:22:56Z` (local `2026-09-07T23:22:56+08:00`) |
| Static Research Date | `2026-12-26` |
| Version | `0.2.1` (`cairn/pyproject.toml`) |
| Upstream License | `AGPL-3.0` (`LICENSE`, GNU Affero General Public License v3) |
| Notices / Attribution | No separate `NOTICE`; `pyproject.toml` names author `leixiao` |
| Reference Posture | Reference-only static audit. Zero upstream code, prompts, or prose copied, bundled, or executed. |

## 3. Project Architecture

Cairn separates graph storage from task scheduling and agent execution (`source-verified`). It defines no fixed offensive persona roles; instead, identical worker backends execute three task types over a shared SQLite graph (`origin`, `goal`, `facts`, `intents`, `hints`).

Every table below reflects pinned `8e7e0ea` source.

| Component | Source Path and Key Symbols | Role and Trust Boundary |
|---|---|---|
| FastAPI Graph Server | `cairn/src/cairn/server/app.py`, `db.py` | Serves REST endpoints and static UI on port `8000`; holds SQLite DB with zero auth middleware. |
| Graph Services & Routers | `cairn/src/cairn/server/services.py`, `routers/*.py` | Manages projects, facts, intents, hints, settings, and YAML export. |
| Dispatcher Loop | `cairn/src/cairn/dispatcher/scheduler/loop.py:DispatcherLoop` | Polls server API, claims intents/reason locks, spawns worker tasks, and cleans containers. |
| Container Runtime | `cairn/src/cairn/dispatcher/runtime/containers.py:ContainerManager` | Uses `docker.from_env()` to run one `cairn-dispatch-<project_id>` Kali container per project. |
| Local Host Runtime | `cairn/src/cairn/dispatcher/runtime/local_backend.py:LocalBackend`, `local_process.py:LocalProcess` | Runs agent CLIs directly on the dispatcher host in process groups without container isolation. |
| Worker Adapters | `cairn/src/cairn/dispatcher/workers/adapters/{claudecode,codex,pi}.py` | Wraps `claude`, `codex`, `pi`, and `mock` CLIs with health checks and session resume. |
| Worker Container Image | `container/Dockerfile`, `dispatch.example.yaml` | `kalilinux/kali-rolling:latest` with preinstalled scanners, PoC repos, and CLI agent packages. |

### State Transitions

Projects transition between `active`, `stopped`, and `completed`, with explicit `reopen` reverting `completed` (`server/routers/projects.py:166,257,303`, `source-verified`). Intents move from open (unclaimed) to claimed (`worker` + `last_heartbeat_at`) to concluded (`to_fact_id`, or `'goal'` on completion) (`server/db.py`, `source-verified`). Expired heartbeats release claims via `expire_workers` (`server/services.py`, `source-verified`).

## 4. Implemented Methodology

Cairn runs an OODA-style Blackboard loop over HTTP (`doc-claim` in `docs/specs/server-protocol.md`; mechanics verified in `dispatcher/scheduler/loop.py`):

1. **Startup checks**: `DispatcherLoop.run_startup_healthchecks` probes model endpoints or local CLI binaries on `PATH` (`loop.py:118-176`).
2. **Bootstrap phase**: When `bootstrap_enabled` is true, `_dispatch_initial_project` queues a `dispatcher.bootstrap` intent and executes `run_bootstrap_task` (`loop.py:340,430`).
3. **Reason phase**: After graph mutations, `_dispatch_reason` grabs the project `reason` mutex (`/projects/{id}/reason/claim`) and runs `run_reason_task`, yielding completion, new intents (capped by `reason.max_intents`), or no-op (`loop.py:366`).
4. **Explore phase**: `_dispatch_explore` claims one open intent, fetches the YAML graph export, and runs `run_explore_task` to emit a `fact` (`loop.py:488`).
5. **Conclude fallback and retry**: `bootstrap.py:234` and `explore.py:241` invoke `_try_conclude_fallback` to resume sessions after timeouts or malformed output; unhealthy workers back off `5s` (`UNHEALTHY_RETRY_AFTER_SECONDS`, `loop.py:28`).

## 5. Source-Level Execution Map

| Stage | Entry Point / Call Chain | Config & Boundary Notes |
|---|---|---|
| CLI Server | `cairn/src/cairn/cli.py:serve` -> `db.configure` -> `uvicorn.run(app)` | Defaults `--host 127.0.0.1 --port 8000`; `docker-compose.yaml` overrides `--host 0.0.0.0 --no-access-log`. |
| CLI Dispatcher | `cairn/src/cairn/cli.py:dispatch` -> `DispatcherLoop(config_path).run()` | Requires YAML config (`dispatch.yaml`) passed via `--config`. |
| Server API | `routers/projects.py:44,77,124,147,154,166,191,219,240,257,303`; `intents.py:28,74,96,118`; `hints.py:10`; `export.py:154`; `settings.py:9,16` | Zero authentication, bearer token, CORS, or RBAC middleware across `cairn/src/cairn/server/*.py` and `routers/*.py`. |
| Container Exec | `ContainerManager.ensure_running` -> `build_exec_process` (`timeout -k 5s`) -> `ManagedProcess` | Uses `container.put_archive` for text injection (`containers.py:194-269`); mounts `/var/run/docker.sock` in `docker-compose.yaml`. |
| Local Exec | `LocalBackend` -> `LocalProcess.start` (`subprocess.Popen(..., start_new_session=True)`) | Inherits dispatcher `os.environ` merged with `common_env` (`dispatch.local.example.yaml`); kills process group on timeout (`local_process.py`). |
| CLI Invocation | `ClaudeCodeDriver`: `claude --dangerously-skip-permissions -p`; `CodexDriver`: `codex exec --dangerously-bypass-approvals-and-sandbox`; `PiDriver`: `pi --mode json` | Approval and sandbox checks are disabled inside `claudecode.py` and `codex.py`. Local `pi` disables extensions/skills and limits tools to `read,write,edit,bash,grep,find,ls` (`pi.py`). |

## 6. Execution Surface Analysis

- **Process and Subprocess**: Container mode runs `sleep infinity` then `docker exec` wrapping `timeout -k 5s` (`containers.py:55,179-192`). Local mode spawns host CLIs with `start_new_session=True` (`local_process.py`).
- **Filesystem and Temp Artifacts**: Server stores SQLite WAL state at `~/.local/share/cairn/cairn.db` (`server/db.py:8`), bind-mounted from `./datas/cairn/` in Compose. Container mode writes prompt snapshots via `put_archive` (`containers.py:194`). Local mode creates `<workspace_root>/<project_id>/` and defaults `completed_action: keep` (`dispatch.local.example.yaml`).
- **Browser and HTTP**: `container/Dockerfile` installs `@playwright/cli@latest` and Chromium alongside `katana`, `nuclei`, `dalfox`, `dirsearch`, and `nikto`.
- **Network, DNS, and Egress**: `dispatch.example.yaml` defaults `network_mode: "host"`, granting worker containers full host network access and loopback reachability. No egress allowlist proxy or CIDR filter exists in `cairn/src/cairn/`.
- **Containers, Caps, and Docker Socket**: `docker-compose.yaml` mounts `/var/run/docker.sock:/var/run/docker.sock` directly into `cairn-dispatcher`. `container/Dockerfile` grants passwordless `sudo` to `kali`. `cap_add` is commented out in `dispatch.example.yaml` yet passed straight to Docker if configured (`containers.py:60`).
- **Environment and Secrets**: Worker `env` keys (`ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `PI_API_KEY`, `TSEC_AGENT_TOKEN`) sit in plaintext `dispatch.yaml` and are injected into containers or host subprocesses.
- **Database and Persistence**: SQLite tables `settings`, `projects`, `facts`, `intents`, `intent_sources`, `hints`, `counters`, and `scoped_counters` (`server/db.py:12-80`). Zero encryption at rest.
- **LLM Provider and Telemetry**: Health checks POST `ping` payloads to `ANTHROPIC_BASE_URL/v1/messages`, `CODEX_BASE_URL/responses`, or `PI_BASE_URL` (`adapters/{claudecode,codex,pi}.py`). `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` is set in `container/Dockerfile:83`. No third-party product analytics beacon was found in `cairn/src/cairn/`.

## 7. Observable Forensic Evidence

| Artifact | Producer / Origin | Telemetry Requirement | Correlation & Limits |
|---|---|---|---|
| `cairn.db` (WAL) | `server/db.py:8` | Host volume `./datas/cairn/` read-only copy | Holds `project_id` (`proj_001`), fact IDs (`f001`), intent IDs (`i001`), `creator`, `worker`, UTC timestamps (`created_at`, `concluded_at`, `last_heartbeat_at`). |
| Dispatcher Stdout Log | `dispatcher/logging.py` | Container logs or terminal capture | Uses `StreamHandler` only; no built-in file sink (`source-verified`). Local timestamps use configured `TZ` (`Asia/Shanghai` in `Dockerfile`), not guaranteed UTC. |
| Worker Containers | `containers.py:21` | Docker daemon audit logs / `docker ps -a` | Named `cairn-dispatch-<project_id>`; `completed_action: "stop"` leaves stopped containers for post-run review (`dispatch.example.yaml`). |
| Container Tool Repos | `container/Dockerfile` | Container filesystem diff | Contains `/home/kali/knowledges`, `/home/kali/tools`, `/home/kali/pocs`, and `/home/kali/workspace/.agents` (`source-verified`). |
| HTTP Access Logs | Uvicorn | Reverse proxy or server flags | Compose explicitly passes `--no-access-log` (`docker-compose.yaml:24`), removing API request trails unless fronted by a proxy (`source-verified`). |

Missing capabilities: no immutable audit log, no request signing, no outbound HTTP capture proxy, and no prompt/response archive inside `cairn-server` (`source-verified`).

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was an authorized engagement active? Which `project_id` and `worker` names existed? Did workers run in `container` mode (`network_mode: host`) or unsandboxed `local` mode? Was port `8000` reachable beyond loopback?
2. **Evidence Preservation**: Snapshot `./datas/cairn/cairn.db` (plus `-wal` and `-shm` files), `dispatch.yaml` (redact API keys before sharing), Docker inspect output for `cairn-dispatch-*`, and dispatcher stdout logs (`source-verified` paths).
3. **Timeline Reconstruction**: Parse UTC timestamps from `projects.created_at`, `intents.created_at`, `intents.concluded_at`, and `hints.created_at`. Cross-check against dispatcher logs (normalizing `TZ=Asia/Shanghai` to UTC) and target-side proxy/auth logs.
4. **Confidence Classification**: Separate `source-verified` configuration facts from `inference` about target activity and `unknown` gaps (missing `--no-access-log` HTTP logs or deleted containers under `completed_action: remove`).
5. **False Positives**: CI runners using `playwright-cli`, developer boxes hosting `claude`/`codex`/`pi`, or standalone Kali images trigger isolated matches without Cairn involvement.
6. **Attribution Limits**: Cairn delegates scanning to standard binaries (`katana`, `nuclei`, `naabu`, `nikto`, `dirsearch`, `dalfox`). Target traffic alone cannot prove Cairn orchestrated a run (`inference`).

## 9. Detection and Correlation Guidance

Never attribute an incident from an isolated User-Agent, HTTP header, or tool banner. Demand corroboration across three independent telemetry layers before naming Cairn, focusing on high-level discovery, execution, and egress anomalies.

- **Authorized Operator Host**: Docker daemon creation of `cairn-dispatch-proj_*` containers using `network_mode: host` stands out sharply when paired with outbound TLS flows toward LLM endpoints and parallel `claude --dangerously-skip-permissions` or `codex exec --dangerously-bypass-approvals-and-sandbox` invocations.
- **Target Edge and Application**: Automated crawling and template sweeps sometimes shift abruptly into erratic, hypothesis-driven API probes; compare edge logs against origin auth events in UTC (`inference`).
- **Blind Spots**: `completed_action: remove` deletes container disks. Worse, `--no-access-log` strips FastAPI request logs completely, while `TZ=Asia/Shanghai` skews naive timestamp joins and `execution: local` bypasses Docker altogether.

## 10. Mitigation and Hardening

| Layer | Manual Operator Action | Operational Impact |
|---|---|---|
| API Exposure | Bind `cairn serve` to `127.0.0.1` or place behind an authenticated TLS reverse proxy with access logging enabled; drop `--no-access-log`. | Minimal; operators access UI via VPN or SSH tunnel. |
| Container Network | Replace `network_mode: "host"` in `dispatch.yaml` with an isolated bridge network and firewall denying RFC1918, loopback, and cloud metadata CIDRs. | Blocks host-local targets unless explicitly routed. |
| Host Privileges | Avoid `execution: local` on sensitive workstations; dedicate a disposable VM for `cairn-dispatcher` holding `/var/run/docker.sock`; remove unneeded `cap_add`. | Slightly higher provisioning effort. |
| Secrets & Retention | Restrict `dispatch.yaml` and `./datas/cairn/` permissions to `0700`/`0600`; rotate keys after runs; archive then purge stopped `cairn-dispatch-*` containers and SQLite DBs. | Requires explicit closeout checklist. |
| Target Defenses | Apply strict authorization checks, rate limits, WAF parity, and centralized request-ID logging so automated exploration hits deterministic `403`/`429` boundaries. | Standard production hygiene. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Collect `cairn.db`, dispatcher stdout, container inspect metadata, and target-side logs in read-only mode.
2. **Reporting**: Produce an evidence-backed report tagging every claim with its epistemic class and recording `Asia/Shanghai` to UTC normalization.
3. **Plan**: Propose scoped remediation actions (port binding, network isolation, credential rotation, target authz fixes) for operator approval.
4. **Heal (strictly operator-led manual)**: Operators manually approve, edit configs, rotate keys, isolate containers, and deploy target fixes under change control. Konoha never mutates production automatically.
5. **Post-Forensic**: Collect a fresh post-change snapshot verifying zero orphaned `cairn-dispatch-*` containers, closed port `8000` exposure, and stopped unauthorized traffic.
6. **Post-Reporting**: Close out remaining `unknown` gaps (e.g., purged containers or missing proxy logs) and obtain explicit operator sign-off.

## 12. Konoha Capability Mapping

Only real tools registered in `src/mcp_tool_manifest.json` are listed below.

| Defensive Task | Konoha MCP Tool(s) | Status / Explicit Gap |
|---|---|---|
| Read exported YAML configs, logs, Dockerfiles, and source | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Supported on local workspace files. |
| Audit target application code for reported flaws | `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Supported on indexed local roots. |
| Static security/slop review and advisory lookup | `akatsuki`, `anti_slop`, `docs_ai_detector`, `web_search` | Supported read-only. |
| Secret inventory checks via Vault | `vault_list`, `vault_run` | Scoped to operator-configured Vault entries. |
| Reused Akatsuki references | `six-stage-blue-team-lifecycle.md`, `agent-execution-surface-defense.md`, `config-hardening.md` | Cross-reference in Blue Mode. |
| Live SQLite queries on `cairn.db`, Docker daemon events, WAF/SIEM logs, egress pcap | None in `src/mcp_tool_manifest.json` | Unsupported gap. Operator must supply redacted JSON/CSV exports manually. No monitoring daemon exists. |

## 13. Limitations and Unknowns

- **Runtime behavior unverified**: Static audit only. Neither Docker builds, live CLI invocations, nor layers inside `ghcr.io/oritera/cairn-worker-container:latest` were pulled, executed, or inspected (`unknown`).
- **Third-party skill file**: `container/.agents/skills/tsec-actions/SKILL.md` was inventoried strictly by path (`unknown` full instructions).
- **Dynamic API traffic**: Exact wire headers emitted by `claude`, `codex`, and `pi` fluctuate across upstream vendor releases (`unknown`).
- **Build mirror risk**: `Dockerfile` and `cairn/pyproject.toml` pin `mirrors.aliyun.com/pypi/simple`; package integrity over that mirror remains unaudited.

## 14. References

- [`LICENSE`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/LICENSE) (AGPL-3.0)
- [`cairn/pyproject.toml`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/pyproject.toml) (`0.2.1`, Python `>=3.12`)
- [`docker-compose.yaml`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/docker-compose.yaml) (`--host 0.0.0.0 --no-access-log`, `/var/run/docker.sock`)
- [`container/Dockerfile`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/container/Dockerfile#L1-L90) (`kali` NOPASSWD sudo, tools, `TZ=Asia/Shanghai`)
- [`dispatch.example.yaml`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/dispatch.example.yaml) (`network_mode: "host"`, `completed_action: "stop"`)
- [`dispatch.local.example.yaml`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/dispatch.local.example.yaml) (`execution: local`, `completed_action: keep`)
- [`cairn/src/cairn/cli.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/cli.py) (`serve`, `dispatch`)
- [`cairn/src/cairn/server/app.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/server/app.py) (FastAPI app, zero auth middleware)
- [`cairn/src/cairn/server/db.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/server/db.py#L8-L80) (SQLite WAL schema)
- [`cairn/src/cairn/server/routers/projects.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/server/routers/projects.py#L44-L305) (project endpoints)
- [`cairn/src/cairn/dispatcher/scheduler/loop.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/dispatcher/scheduler/loop.py#L43-L488) (`DispatcherLoop`)
- [`cairn/src/cairn/dispatcher/runtime/containers.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/dispatcher/runtime/containers.py#L20-L269) (`ContainerManager`)
- [`cairn/src/cairn/dispatcher/runtime/local_process.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/dispatcher/runtime/local_process.py) (`LocalProcess`)
- [`cairn/src/cairn/dispatcher/workers/adapters/claudecode.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/dispatcher/workers/adapters/claudecode.py) (`ClaudeCodeDriver`)
- [`cairn/src/cairn/dispatcher/workers/adapters/codex.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/dispatcher/workers/adapters/codex.py) (`CodexDriver`)
- [`cairn/src/cairn/dispatcher/workers/adapters/pi.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/dispatcher/workers/adapters/pi.py) (`PiDriver`)
- [`cairn/src/cairn/dispatcher/logging.py`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/cairn/src/cairn/dispatcher/logging.py) (`DispatcherLogFormatter`)
- [`docs/specs/server-protocol.md`](https://github.com/Cavalon-io/cairn/blob/8e7e0ea67552383851dfcabfba0c4e9c8d007878/docs/specs/server-protocol.md) (design specification)
