---
name: akatsuki-skill/blue-team/airecon-defense
description: Source-verified Blue-Team defensive dossier for pikpikcu/airecon covering its httpx OpenAI-compatible proxy, host-networked Kali container, Playwright CDP defaults, scope guard, forensic logs, detection layers, and operator-led remediation.
---

# AIRecon Blue-Team Defensive Dossier

## 1. Purpose and Scope

Use this reference in **Blue Mode** only. It supports defenders hardening target services, auditing authorized staging assessments, and reviewing suspected AIRecon activity. Every claim separates static source evidence from documentation claims, inferences, hypotheses, and unknowns. Zero upstream code, prompts, payloads, or exploit steps are reproduced.

## 2. Research Provenance

| Field | Value | Basis |
|---|---|---|
| Canonical URL | `https://github.com/pikpikcu/airecon` | code |
| Branch | `main` | code |
| Pinned Commit SHA | `e5bb22b5089f21c73472461795abfe6b1f3f9b8f` | code |
| Commit Date (UTC) | `2026-11-12T23:49:13Z` (PR #130 `airecon-openai`) | git |
| Research Date | `2026-12-26` | log |
| Status | Active beta (`1.7.1-beta`, `pyproject.toml:4`, `airecon/_version.py:8`) | code |
| License & Notices | `MIT`, Copyright (c) 2026 pikpikcu (`LICENSE:1-3`, `pyproject.toml:6`) | code |
| Posture | Read-only static review. Zero execution, installs, or copied prose/prompts. | policy |

Labels used below: `source-verified` (pinned files), `doc-claim` (unconfirmed README/docs), `inference` (multi-signal deduction), `hypothesis` (untested theory), `unknown` (missing evidence).

## 3. Project Architecture

AIRecon is a Python 3.12+ client-proxy framework built on FastAPI, uvicorn, SSE, Textual, Playwright, and `httpx` (`pyproject.toml:18-36`). Instead of importing the heavyweight `openai` SDK, it sends `/v1/chat/completions` (`openai`) or `/v1/messages` (`anthropic`) requests over `httpx` (`pyproject.toml:28-31`, `airecon/proxy/config.py:76-77`). Keep that wire change in mind when auditing outbound traffic.

| Component | Source Path and Key Symbols | Role and Trust Boundary |
|---|---|---|
| CLI Launcher | `airecon/__main__.py:main` | Dispatches `start`, `proxy`, `status`, `clean`, and `--list`. Passes `--proxy-url` defaulting to `http://127.0.0.1:3000` (`airecon/__main__.py:80,186`). |
| FastAPI Proxy Server | `airecon/proxy/server.py:app`, `run_server` | Serves SSE chat, file analysis, shell, MCP, scope, model, and session endpoints on `proxy_host:proxy_port` (`127.0.0.1:32445`, `airecon/proxy/config.py:127-131`). |
| Pipeline & Agent Graph | `airecon/proxy/agent/pipeline.py:PipelinePhase`, `PipelineEngine`; `agent_graph.py:AgentGraph` | Sequences `RECON`, `ANALYSIS`, `EXPLOIT`, `REPORT`, and `COMPLETE` (`pipeline.py:36-41`). Coordinates role nodes and iteration caps. |
| Subagent Runner | `airecon/proxy/agent/subagent.py:SubagentCoordinator`, `ParallelAgentRunner` | Manages parallel worker execution inside the same proxy process. |
| Docker Sandbox Engine | `airecon/proxy/docker.py:DockerEngine` | Launches one `airecon-sandbox-active` container with `--network host` and executes commands via `docker exec` (`docker.py:442-461`). |
| Caido & Browser Clients | `airecon/proxy/caido_client.py:CaidoClient`; `browser.py` | Bootstraps Caido GraphQL (`127.0.0.1:48080/graphql`) via guest login and drives headless Chromium CDP (`caido_client.py:28,75-88`). |
| Scope & Audit Guard | `airecon/proxy/scope.py:get_scope_guard`, `audit_log` | Evaluates allowlist/denylist rules (`scope_enforcement` defaults to `warn`) and appends JSONL audit records (`scope.py:48-63,143-171`). |
| Memory, MCP & Reporting | `airecon/proxy/memory.py:get_memory_db`; `mcp.py`; `reporting.py` | Stores SQLite state, calls HTTP/SSE or host `stdio` MCP tools, and writes vulnerability reports with `cvss` scoring (`memory.py:13`, `mcp.py:17`, `reporting.py:23`). |

State moves from session creation through phase-gated iteration budgets (`pipeline_recon_max_iterations` through `pipeline_report_max_iterations`, `config.py:450-462`) and finishes at `COMPLETE`, optionally writing `COMPLETE.json` and firing `notify_webhook_url` (`config.py:252-261`, `notify.py:28-35`).

## 4. Implemented Methodology

All six phases below are `source-verified` against pinned files:
1. **Startup & Planning**: `airecon start` launches the TUI plus proxy server, initializes `~/.airecon/sessions`, and prepares `airecon-sandbox-active` with `docker_auto_build=True` (`config.py:137`, `session.py:28`, `docker.py:437`).
2. **Delegation & Phase Gates**: `PipelineEngine` applies phase tool maps, transition rules, confidence cutoffs, and iteration caps (`pipeline.py:204-298`). `AgentGraph` models `recon`, `analyzer`, `exploiter`, and `reporter` nodes (`config.py:526-538`).
3. **Discovery & Testing**: Tasks execute inside Kali or via `browser.py`, `fuzzer.py`, `caido_client.py`, `semgrep.py`, and `web_search.py` (SearXNG `localhost:8080`, DuckDuckGo fallback; `config.py:235`, `web_search.py:188-231`).
4. **Validation & Retries**: `verification.py` and `validators.py` check findings prior to output. Timeouts apply `llm_timeout=180`, `command_timeout=900`, and `agent_idle_hard_timeout` (`config.py:71,132,388,422`).
5. **Failure Recovery**: `DockerEngine._should_recover_container` and `_log_container_postmortem` inspect crashed containers (`docker.py:788-867`). CLI-config drift exists: `--proxy-url` defaults to port `3000` (`__main__.py:80,186`) while `proxy_port` defaults to `32445` (`config.py:131`).
6. **Reporting**: `reporting.py` writes Markdown and `cvss` scores under `<workspace>/<target>/vulnerabilities/` (`reporting.py:279,306-325`).

## 5. Source-Level Execution Map

```text
airecon/__main__.py:main
  -> argparse subcommands (start | proxy | status | clean)
  -> airecon/proxy/server.py:run_server -> uvicorn (127.0.0.1:32445 default)
       -> FastAPI routes: /api/chat (SSE), /api/file-analyze (SSE), /api/shell,
          /api/scope, /api/mcp/{list,add,tools/{name},enable,disable}, /api/sessions
       -> airecon/proxy/scope.py:get_scope_guard -> audit_log (~/.airecon/audit/audit.jsonl)
       -> airecon/proxy/docker.py:DockerEngine.start_container (docker run --network host)
            -> airecon/containers/docker-entrypoint.sh (non-recursive /workspace chown + sleep infinity)
       -> airecon/proxy/caido_client.py:CaidoClient (loginAsGuest -> 127.0.0.1:48080/graphql)
       -> airecon/proxy/browser.py (Chromium CDP :browser_cdp_port, bind 0.0.0.0)
       -> airecon/proxy/mcp.py (HTTP/SSE or host stdio subprocess)
       -> airecon/proxy/llm.py (httpx -> openai_base_url, Bearer or x-api-key)
       -> airecon/proxy/reporting.py + notify.py (COMPLETE.json + optional webhook POST)
```

| Boundary | Exact File and Line | Verified Default |
|---|---|---|
| Proxy Bind & CORS | `airecon/proxy/server.py:653-658,2324-2331`; `config.py:127-131` | `127.0.0.1:32445`; CORS regex allows `http(s)://(localhost\|127.0.0.1)(:\d+)?`, wildcard methods/headers, no API key middleware found. |
| Shell Route | `airecon/proxy/server.py:1319-1360` | Checks `_find_blocked_shell_command` and `scope_guard`; rejects only when `mode == "block"`. |
| LLM Endpoint | `airecon/proxy/config.py:43-79`; `llm.py:372-374` | `http://localhost:20128/v1`; sends `Bearer` token or Anthropic `x-api-key`. |
| Container Launch | `airecon/proxy/docker.py:446-461` | `--network host`, `--cap-add=NET_RAW`, `--cap-add=NET_ADMIN`, `--memory=16g`, `--memory-swap=16g`. |
| CDP Launch | `airecon/proxy/config.py:314-316`; `browser.py:329-337` | Binds `0.0.0.0` with `--disable-web-security`, `--remote-allow-origins="*"`, `--ignore-certificate-errors`. |
| Container Sudo | `airecon/containers/Dockerfile:13-15,55,305` | User `pentester` has passwordless `sudo`; `nmap` gets raw/admin/bind capabilities; `caido-cli` `v0.48.0`. |

## 6. Execution Surface Analysis

Each surface below reflects static inspection (`source-verified`):
- **Process / Subprocess**: Host invokes `docker` via `asyncio.create_subprocess_exec` (`docker.py:463`) and spawns host `stdio` MCP children inheriting `os.environ.copy()` (`mcp.py:293-304`). Inside Kali, commands run as `pentester` with passwordless `sudo` (`Dockerfile:15`).
- **Filesystem / Temp**: Logs land in `$AIRECON_LOG_DIR/airecon` (default `<tmp>/airecon`, mode `0o700`) containing `debug.log`, `error.log`, `ai_log_reasoning.log`, and `http_proxy.log` (`logger.py:8-22`). Workspace falls back across `./workspace`, `~/.airecon/workspace`, or `<tmp>/airecon-workspace` (`config.py:1131-1133`), mounted rw to `/workspace`. Screenshots save under `<workspace>/screenshots` (`browser.py:1309`).
- **Browser / HTTP**: Lazy Chromium CDP disables web security and certificate checks while listening on `0.0.0.0` (`config.py:315`, `browser.py:329-337`). `docker-entrypoint.sh:8-17` comments out auto-start so Chromium launches on demand.
- **DNS / Network / Egress**: `--network host` shares the host namespace (`docker.py:452-453`), exposing loopback services and skipping bridge isolation. Caido serves `127.0.0.1:48080/graphql` (`config.py:307`). Search calls local SearXNG (`localhost:8080`) or DuckDuckGo (`web_search.py:92,174`). Optional POST webhooks hit `notify_webhook_url` (`notify.py:28-35`).
- **Container / Mounts / Caps**: Grants `NET_RAW` and `NET_ADMIN` without `pids-limit`, `cpus`, `read-only`, or `cap-drop ALL` (`docker.py:446-461`). Host daemon access exists on the orchestrator, yet `docker.sock` stays unmounted inside the sandbox.
- **Env / Secrets / Credentials**: Settings live in `~/.airecon/config.yaml` (`__main__.py:57`), MCP entries in `~/.airecon/mcp.json` (`mcp.py:17`), and full parent env copies reach `stdio` MCP subprocesses (`mcp.py:293`).
- **Database / Persistence**: SQLite memory DB under `~/.airecon/memory` (`memory.py:13,84`); JSON state under `~/.airecon/sessions` (`session.py:28`) and workspace snapshots (`session_persistence.py:24-29`).
- **LLM Provider / Telemetry**: Traffic goes to `openai_base_url` with `openai_api_key`. No built-in PostHog or Scarf beacon module appears in `airecon/proxy/`.

## 7. Observable Forensic Evidence

| Artifact | Code Origin | Generated Evidence | Required Telemetry | Gap / Missing Capability |
|---|---|---|---|---|
| Scope Audit Log | `airecon/proxy/scope.py:166-171` | `~/.airecon/audit/audit.jsonl` with command, host, `in_scope`, `reason`, `mode` | Host filesystem snapshot | Truncates commands at 500 chars (`server.py:1346`); can be disabled via `audit_log_enabled`. |
| Runtime Logs | `airecon/logger.py:8-13` | `debug.log`, `error.log`, `ai_log_reasoning.log`, `http_proxy.log` | Host temp dir collection | Ephemeral temp dirs may rotate or purge; HTTP request logging needs `AIRECON_DEBUG` (`server.py:660`). |
| Workspace Reports | `airecon/proxy/reporting.py:279`; `config.py:259` | `<workspace>/<target>/vulnerabilities/` and `COMPLETE.json` | Host disk / bind mount | No signed manifest or immutable audit chain. |
| SQLite Memory & Sessions | `memory.py:13`; `session.py:28` | `~/.airecon/memory`, `~/.airecon/sessions` | Offline file copy | Binary SQLite requires operator export to text/JSON. |
| Container Lifecycle | `docker.py:442,450` | Container name `airecon-sandbox-active` | Docker daemon audit | Host-network traffic shares host IP; no per-run container label observed in `docker.py:446-461`. |

Correlation joins UTC timestamps across `audit.jsonl`, `debug.log`, `COMPLETE.json`, reverse-proxy access logs, and LLM gateway request IDs.

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was an assessment authorized? Did `--network host` expose host-local services? Which `openai_base_url`, MCP servers, and `notify_webhook_url` were configured?
2. **Evidence Preservation**: Copy `~/.airecon/{audit/audit.jsonl,config.yaml,mcp.json,sessions,memory}`, `$AIRECON_LOG_DIR/airecon/`, and `<workspace>/<target>/` before stopping services. Hash archives immediately and keep secrets redacted.
3. **Timeline Reconstruction**: Normalize timestamps to UTC. Align `audit.jsonl` entries with Docker daemon start/stop events, target WAF/proxy logs, and LLM gateway logs.
4. **Confidence Classification**: Label each statement as `source-verified` (pinned repo), `doc-claim` (`docs/` or `README.md`), `inference` (multi-signal correlation), `hypothesis` (unproven theory), or `unknown` (missing logs).
5. **False Positives & Attribution Limits**: Kali binaries (`nmap`, `nuclei`, `sqlmap`, `ffuf`) and headless Chromium are shared across many security tools and human testers. Never attribute traffic to AIRecon without host artifacts or three independent signals.

## 9. Detection and Correlation Guidance

High-level behavioral categories: **Reconnaissance**, **Execution**, and **Command and Control / Exfiltration** (LLM gateway and webhook egress).

Require **at least three corroborated signals** across independent layers; an isolated User-Agent or header never proves attribution:
- **Network / Target Edge**: Rapid alternation between discovery crawls, automated fuzzing, and headless Chromium loads from a single source IP, paired with proxy-mediated replay patterns.
- **Host / Container**: Docker daemon event creating `airecon-sandbox-active` with host networking and raw/admin capabilities, plus creation of `~/.airecon/audit/audit.jsonl` and `$TMPDIR/airecon/ai_log_reasoning.log`.
- **Egress / Control Plane**: Concurrent host connections to port `20128`, `48080`, `8080` (SearXNG), external LLM endpoints, or `notify_webhook_url` following completion.
- **Blind Spots**: Disabled `audit_log_enabled`, custom `AIRECON_LOG_DIR`, host-networked traffic blended with legitimate host traffic, and unlogged MCP `stdio` child processes.

## 10. Mitigation and Hardening

| Layer | Configuration / Control | Isolation & Impact |
|---|---|---|
| Scope & API | Set `scope_enforcement: "block"` and explicit `scope_allowlist`/`scope_denylist` (`config.py:206-221`). Keep `proxy_host: "127.0.0.1"`. Do not expose FastAPI beyond loopback because no auth middleware was found (`server.py:653-658`). | Low operational cost; blocks accidental out-of-scope targets and local browser CSRF drift. |
| Container | Replace `--network host` with an isolated Docker bridge network, drop unnecessary caps, add `--pids-limit`, `--cpus`, and read-only target mounts (`docker.py:446-461`). Disable passwordless `sudo` for non-admin runs (`Dockerfile:15`). | Breaks raw host-LAN discovery; preserves web/staging testing safety. |
| Browser & MCP | Override `browser_cdp_bind_address` to `127.0.0.1` (`config.py:315`). Avoid untrusted `stdio` MCP entries in `~/.airecon/mcp.json` since they inherit full host env (`mcp.py:293`). | Prevents LAN exposure of CDP and limits credential bleed. |
| Logging & Containment | Enable `audit_log_enabled` and `AIRECON_DEBUG` on staging hosts; forward logs off-host. Contain suspected rogue runs by stopping `airecon-sandbox-active`, revoking LLM keys, and rotating webhook tokens. | Moderate log volume; verify zero stray `airecon` processes remain. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Collect `audit.jsonl`, `debug.log`, `COMPLETE.json`, Docker daemon logs, and target WAF/proxy logs in UTC.
2. **Reporting**: Summarize confirmed target-side impact separately from unverified AIRecon findings; cite file hashes and redactions.
3. **Plan**: Propose prioritized hardening steps (API auth, network isolation, scope `block` mode, secret rotation) for operator sign-off.
4. **Heal (Strictly Operator-Led Manual)**: Operators manually edit configs, revoke keys, tighten firewall/container rules, and redeploy under change control. Konoha never executes unattended production mutation.
5. **Post-Forensic**: Collect fresh container inspect output, proxy logs, and WAF telemetry after changes to confirm no lingering processes or out-of-scope probes.
6. **Post-Reporting**: Close the incident dossier with explicit epistemic labels and remaining unknowns.

## 12. Konoha Capability Mapping

| Defensive Task | Verified Konoha MCP Tool(s) | Gap / Requirement |
|---|---|---|
| Inspect exported `audit.jsonl`, logs, `COMPLETE.json`, or configs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Text files in accessible workspaces only; SQLite files need operator export. |
| Verify claimed target findings in source | `code_index`, `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Static indexed source only; no live target inspection. |
| Audit secret exposure and Blue-Mode gates | `vault_list`, `vault_run`, `akatsuki`, `anti_slop`, `docs_ai_detector` | No secret value printing; static checks only. |
| Check public advisories / load refs | `web_search`, `get_skill`, `find_skill` | Reuses `akatsuki-skill/blue-team/{autonomous-pentester-defense,agent-execution-surface-defense,six-stage-blue-team-lifecycle,config-hardening,secret-leakage-audit}`. |
| Collect live Docker, WAF, DNS, firewall, or SIEM telemetry | None (unsupported) | **Operator-supplied exports required**. Konoha provides no monitoring daemon or live log collector. |

## 13. Limitations and Unknowns

- **Source coverage gaps** (`unknown`): Only core orchestration, server, Docker, scope, MCP, browser, logger, memory, reporting, and container files were read; all 514 files (including `fuzzer.py` internals, `adaptive_learning.py`, and skill markdown packs) were not exhaustively audited.
- **Unverified runtime behavior** (`unknown`): No container was built, started, or tested; actual Caido `v0.48.0` runtime flags and Playwright CDP startup behavior remain statically inferred.
- **CLI-config drift** (`source-verified`): Port `3000` in `__main__.py:80` vs `32445` in `config.py:131` was observed statically; end-to-end startup precedence was not executed.
- **Missing telemetry** (`unknown`): Target-side logs, host Docker daemon audits, and external LLM gateway records were unavailable.

## 14. References

Commit-pinned base (`e5bb22b5089f21c73472461795abfe6b1f3f9b8f`):
- [LICENSE](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/LICENSE) | [pyproject.toml:1-36](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/pyproject.toml#L1-L36) | [__main__.py:43-186](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/__main__.py#L43-L186) | [logger.py:8-60](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/logger.py#L8-L60)
- [config.py:43-348](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/proxy/config.py#L43-L348) | [server.py:653-2337](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/proxy/server.py#L653-L2337) | [docker.py:437-495](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/proxy/docker.py#L437-L495)
- [scope.py:48-171](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/proxy/scope.py#L48-L171) | [mcp.py:17-515](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/proxy/mcp.py#L17-L515) | [browser.py:329-443](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/proxy/browser.py#L329-L443)
- [caido_client.py:28-137](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/proxy/caido_client.py#L28-L137) | [Dockerfile:13-347](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/containers/Dockerfile#L13-L347) | [docker-entrypoint.sh:1-48](https://github.com/pikpikcu/airecon/blob/e5bb22b5089f21c73472461795abfe6b1f3f9b8f/airecon/containers/docker-entrypoint.sh#L1-L48)
