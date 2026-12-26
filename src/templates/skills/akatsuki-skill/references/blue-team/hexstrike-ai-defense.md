---
name: akatsuki-skill/blue-team/hexstrike-ai-defense
description: Source-verified Blue-Team defensive dossier for 0x4m4/hexstrike-ai covering its hardcoded 0.0.0.0 unauthenticated Flask API, shell=True command execution, uncontained /tmp/hexstrike_files operations, FastMCP bridge, forensic artifacts, and operator-led remediation.
---

# HexStrike AI Blue-Team Defensive Dossier

Use this reference in Blue Mode only. It supports defensive review of authorized test hosts, incident investigation, and manual hardening. Every statement carries an explicit epistemic tag (`source-verified`, `doc-claim`, `inference`, `hypothesis`, or `unknown`).

## 1. Purpose and Scope

HexStrike AI (`v6.0.0`) is a two-script Python platform pairing a FastMCP stdio bridge (`hexstrike_mcp.py`) with a monolithic Flask HTTP execution server (`hexstrike_server.py`) (`source-verified`). This dossier maps its architecture, high-risk execution defaults (including an unused `HEXSTRIKE_HOST` variable and hardcoded `0.0.0.0` bind), forensic footprint, multi-signal detection guidance, Konoha MCP mapping, and manual mitigation workflow. It omits exploit templates, web-shell snippets, and payload code.

## 2. Research Provenance

| Field | Verified Value |
|---|---|
| Upstream Repository | `https://github.com/0x4m4/hexstrike-ai` |
| Default Branch | `master` |
| Pinned Commit SHA | `d689933ff579d839c676c82b231f8e98326c5f04` |
| Commit Date (UTC) | `2026-08-03T14:33:01Z` (committer local `2026-08-03T18:33:01+04:00`) |
| Static Research Date | `2026-12-26` |
| Upstream License | `MIT` (`LICENSE`, `Copyright (c) 2026 Muhammad Osama (0x4m4)`, `source-verified`) |
| Attribution / Owner | `README.md` attributes ownership to OTT Cybersecurity LLC (`doc-claim`) |
| Reference Posture | Reference-only static audit. Zero upstream code, prompts, or prose copied, bundled, or executed. |

## 3. Project Architecture

The repository contains `14` tracked files, concentrated in `hexstrike_server.py` (`17,289` lines, `156` Flask `@app.route` handlers) and `hexstrike_mcp.py` (`5,470` lines, `151` `@mcp.tool` definitions) (`source-verified`).

All rows below come directly from pinned `d689933` source; non-source items (`doc-claim`, `inference`, `hypothesis`, or `unknown`) carry inline tags.

| Component | Source Path and Key Symbols | Role and Trust Boundary |
|---|---|---|
| MCP Bridge | `hexstrike_mcp.py:HexStrikeClient` | Calls `:8888`. |
| Flask API Server | `hexstrike_server.py:app` | Unauthenticated HTTP API exposing arbitrary shell execution, uncontained file CRUD, cache clearing, process management, and scanner wrappers. |
| Command Execution | `hexstrike_server.py:EnhancedCommandExecutor`, `EnhancedProcessManager`, `execute_command` | Runs `subprocess.Popen(..., shell=True)` (`300s` timeout). |
| File Operations | `hexstrike_server.py:FileOperationsManager` | `/tmp/hexstrike_files` CRUD (`100 MiB`). |
| Cache & Telemetry | `hexstrike_server.py:HexStrikeCache`, `TelemetryCollector` | Memory-only MD5 LRU cache (`1000` entries, `3600s` TTL) and `psutil` stats. |
| Intelligence & Recovery | `IntelligentDecisionEngine`, `IntelligentErrorHandler`, `CVEIntelligenceManager`, `TechnologyDetector`, `RateLimitDetector` | Heuristic target classification, tool parameter tuning, error-type retry suggestions, fallback scanner selection, and public NVD/GitHub vulnerability lookups. |
| Workflow Managers | `BugBountyWorkflowManager`, `CTFWorkflowManager`, `CTFTeamCoordinator`, `PythonEnvironmentManager` | Workflow templates and `pip`. |

### State Transitions

Execution runs synchronously or asynchronously inside `EnhancedProcessManager` / `ProcessPool` without persistent DB backing (`source-verified`). Processes track PID, running/paused/terminated states via `/api/processes/*` (`hexstrike_server.py:9291-9415`), while `EnhancedCommandExecutor` marks timed-out runs as `success = True` if any stdout or stderr text was captured (`hexstrike_server.py:6945`, `source-verified`).

## 4. Implemented Methodology

1. **Tool Selection**: FastMCP (`alwaysAllow: []`).
2. **Analysis & Planning**: `/api/intelligence/analyze-target`, `select-tools`, `optimize-parameters`, and `create-attack-chain` emit heuristic tool lists (`hexstrike_server.py:9539-9673`).
3. **Execution & Caching**: Tool routes and `/api/command` call `execute_command` -> `HexStrikeCache` -> `EnhancedCommandExecutor`.
4. **Error Recovery**: `execute_command_with_recovery` (`:8664`) matches regex `ErrorType` signatures, rewrites flags, or substitutes alternative binaries when a command fails unexpectedly.
5. **CVE Intelligence**: `CVEIntelligenceManager` queries NVD/GitHub (`:5969,6410,6475,6531`), sleeping `6s` between unauthenticated NVD calls (`:5984`).

## 5. Source-Level Execution Map

| Surface / Endpoint | Exact Path and Line Reference | Boundary Note |
|---|---|---|
| Logging Setup Override | `hexstrike_server.py:79`, `6643` | Line 79 configures `FileHandler('hexstrike.log')`; `setup_logging()` at line 6643 clears root handlers and replaces them with stdout-only (`source-verified`). |
| Unused Host Env & `0.0.0.0` Bind | `hexstrike_server.py:99`, `17289` | `API_HOST = os.environ.get('HEXSTRIKE_HOST', '127.0.0.1')` is ignored; line 17289 calls `app.run(host="0.0.0.0", port=API_PORT, debug=DEBUG_MODE)` (`source-verified`). |
| Generic Command API | `hexstrike_server.py:9137` (`POST /api/command`) | Passes caller-supplied `command` string straight to `execute_command` -> `subprocess.Popen(..., shell=True)` (`:5272`, `:6876`) with zero auth (`source-verified`). |
| File CRUD API | `hexstrike_server.py:8928-9005`, `9162-9215` | Joins `self.base_dir / filename` directly with no `resolve()` boundary check; `delete_file` invokes `shutil.rmtree` (`source-verified`). |
| Payload/Process/Cache APIs | `hexstrike_server.py:9226-9415` | Unauthenticated access to payload generation, cache clear, host telemetry, and PID pause/resume/kill (`source-verified`). |
| Tool Route Surface | `hexstrike_server.py:10041-11827+` | Wraps `nmap`, `gobuster`, `nuclei`, `prowler`, `trivy`, `sqlmap`, `metasploit`, `hydra`, `ffuf`, `netexec`, `amass`, `masscan`, `responder`, and cloud/K8s tools (`source-verified`). |
| MCP Bridge Entry | `hexstrike_mcp.py:143-150`, `267`, `5419-5426` | Connects via `requests.Session` (`DEFAULT_HEXSTRIKE_SERVER="http://127.0.0.1:8888"`, `timeout=300`) with zero auth headers or TLS pinning (`source-verified`). |

## 6. Execution Surface Analysis

- **Process and Subprocess**: Arbitrary shell strings execute via `shell=True` (`hexstrike_server.py:5274,6878`), and `PythonEnvironmentManager` runs `pip install` (`:5726`, `source-verified`).
- **Filesystem and Temp Artifacts**: Creates `/tmp/hexstrike_files` (`hexstrike_server.py:8931`), and `FileHandler('hexstrike.log')` opens a CWD-relative log at import time (`:79`, `source-verified`). Unbounded path traversal via `../` or absolute paths allows host file modification or recursive deletion through `/api/files/*` (`source-verified`).
- **Browser and HTTP**: Imports `selenium` (`webdriver.Chrome`), `beautifulsoup4`, `aiohttp`, `requests`, and `mitmproxy` (`requirements.txt`, `hexstrike_server.py:55-68`, `source-verified`).
- **Network, DNS, and Egress**: Hardcoded `0.0.0.0:8888` HTTP listener exposes unauthenticated remote command execution to any reachable network peer (`source-verified`). Outbound requests hit NVD (`services.nvd.nist.gov`) and GitHub API (`api.github.com`) (`source-verified`). No proxy allowlist or CIDR blocklist exists (`source-verified`).
- **Containers, Caps, and Docker Socket**: Repository ships zero `Dockerfile` or `docker-compose.yml` (`source-verified`). Execution happens directly on the host OS unless the operator wraps it externally.
- **Environment and Secrets**: Only `HEXSTRIKE_PORT`, `HEXSTRIKE_HOST` (unused), and `DEBUG_MODE` are read directly (`hexstrike_server.py:98-99,6663`). No auth token, API key, or secret store exists for the HTTP API (`source-verified`).
- **Database and Persistence**: Zero database engine. Cache and telemetry live purely in Python memory (`HexStrikeCache`, `TelemetryCollector`, `source-verified`).
- **LLM Provider and Telemetry**: Zero direct LLM SDK integration; external AI clients connect over FastMCP (`hexstrike_mcp.py`). No third-party analytics beacon was found (`source-verified`).

## 7. Observable Forensic Evidence

| Artifact | Origin / Path | Required Telemetry | Correlation & Limits |
|---|---|---|---|
| CWD Log File | `hexstrike.log` (`hexstrike_server.py:79`) | Host filesystem snapshot | Created at module load; may stay sparse or unpopulated if `setup_logging()` replaces root handlers (`:6643`, `source-verified`). |
| Temp File Store | `/tmp/hexstrike_files/` (`:8931`) | Host filesystem snapshot | Holds files created/modified through `/api/files/*` (`source-verified`). |
| Listening Socket | TCP `0.0.0.0:8888` (default) | Host socket inventory / firewall | Plain HTTP Flask dev server (`werkzeug`), zero TLS (`source-verified`). |
| Process Tree | `python3 hexstrike_server.py` & `hexstrike_mcp.py` | EDR / process logs | Spawns `/bin/sh -c` children (`shell=True`) invoking installed scanners (`source-verified`). |
| Outbound Lookups | `services.nvd.nist.gov`, `api.github.com` | DNS / egress proxy logs | Periodic `6s`-paced NVD REST queries alongside GitHub search API hits (`source-verified`). |

Missing capabilities: no audit log, no caller identity, no request IDs, no immutable execution history, and no database persistence (`source-verified`).

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was `hexstrike_server.py` exposed on a non-loopback interface (`0.0.0.0:8888`)? Was `DEBUG_MODE` enabled (exposing Werkzeug debugger)? Did unauthorized peers hit `/api/command` or `/api/files/*`?
2. **Evidence Collection**: Preserve `hexstrike.log`, `/tmp/hexstrike_files/`, `python3` stdout logs, process listings, active TCP `8888` connections, and host shell history (`source-verified` paths).
3. **Timeline Reconstruction**: Correlate local log timestamps from `hexstrike.log` and stdout (note: naive `datetime.now().isoformat()` local time, not guaranteed UTC) with firewall ingress to port `8888`, egress to NVD/GitHub, and target-side logs.
4. **Confidence Classification**: Distinguish `source-verified` unauthenticated defaults from `inference` about remote misuse and `unknown` gaps (zero persisted request logs).
5. **False Positives**: Generic Flask dev servers on port `8888`, local Jupyter instances, or standalone `nmap`/`nuclei`/`sqlmap` runs frequently mimic single signals.
6. **Attribution Limits**: HexStrike wraps standard open-source security binaries. Target network logs alone cannot identify HexStrike AI (`inference`).

## 9. Detection and Correlation Guidance

Never attribute an incident from one banner, User-Agent, or port `8888` scan. Corroborate signals across three distinct telemetry layers (network, host, and application) focusing on high-level execution, exposure, and discovery anomalies before escalating.

- **Operator Host**: Plain HTTP calls reaching `0.0.0.0:8888` alongside a Flask server spawning `/bin/sh -c` scanners, writing under `/tmp/hexstrike_files/`, and polling `services.nvd.nist.gov` every `6s` strongly indicate HexStrike.
- **Target Edge and App**: Multi-tool bursts (`nmap`, `gobuster`, `ffuf`, `nuclei`, `sqlmap`) switching rapidly between substitute scanners mirror `execute_command_with_recovery` (`inference`).
- **Blind Spots**: Missing caller identity conceals abusers. Root handler resets drop file logging, restart wipes the MD5 cache, and `DEBUG_MODE=1` opens Werkzeug console risk.

## 10. Mitigation and Hardening

| Layer | Manual Operator Action | Operational Impact |
|---|---|---|
| Network Containment | **Do not expose port `8888`.** Block inbound TCP `8888` via host firewall or run strictly inside a disposable, isolated VM with loopback-only reverse proxy auth. (Setting `HEXSTRIKE_HOST=127.0.0.1` has zero effect at line `17289`.) | Requires local SSH tunnel or VM isolation. |
| Authentication & Patching | Before authorized use, operators must enforce reverse-proxy mTLS/auth, fix `app.run` host binding in local forks, disable `DEBUG_MODE`, and restrict `/api/command` and `/api/files/*`. | Blocks unauthenticated LAN takeover. |
| Host Sandboxing | Run inside a rootless, read-only container with `--cap-drop ALL`, memory/PID limits, and egress allowlists rather than directly on a developer host. | Standard isolation overhead. |
| MCP Governance | Keep `alwaysAllow: []` in `hexstrike-ai-mcp.json` so every MCP tool call prompts for human confirmation. | Adds manual review step per tool. |
| Target Defenses | Enforce authentication, input validation, strict path containment, rate limits, and centralized logging with UTC request IDs. | Standard production baseline. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Capture `hexstrike.log`, `/tmp/hexstrike_files/`, socket state, process trees, and firewall/target logs read-only.
2. **Reporting**: Record verified unauthenticated `0.0.0.0:8888`, `shell=True`, and path-traversal exposures with epistemic labels.
3. **Plan**: Draft containment actions (stop exposed server, firewall port `8888`, inspect host for tampering, rotate reachable host credentials) for approval.
4. **Heal (strictly operator-led manual)**: Operators manually stop exposed services, apply firewall blocks, rotate secrets, sanitize `/tmp/hexstrike_files/`, and patch target systems. Konoha never runs autonomous remediation.
5. **Post-Forensic**: Collect fresh socket, process, and network logs proving port `8888` is closed and unauthorized probing stopped.
6. **Post-Reporting**: Document residual `unknown` risks (no historical caller log existed) and record operator sign-off.

## 12. Konoha Capability Mapping

Only real tools from `src/mcp_tool_manifest.json` are listed below.

| Defensive Task | Konoha MCP Tool(s) | Status / Explicit Gap |
|---|---|---|
| Inspect `hexstrike.log`, MCP configs, and Python source | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Supported locally on accessible workspace files. |
| Audit target source code for reported flaws | `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Supported on indexed local roots. |
| Static security audit, prose hygiene, advisory lookup | `akatsuki`, `anti_slop`, `docs_ai_detector`, `web_search` | Supported read-only. |
| Operator-configured Vault checks | `vault_list`, `vault_run` | Scoped to registered Vault entries. |
| Reused Akatsuki references | `six-stage-blue-team-lifecycle.md`, `agent-execution-surface-defense.md`, `config-hardening.md` | Cross-reference in Blue Mode. |
| Live socket capture, EDR process trees, firewall/WAF/SIEM logs, `/tmp/hexstrike_files` outside workspace | None in `src/mcp_tool_manifest.json` | Unsupported gap. Operator must provide redacted UTC exports manually. No monitoring daemon exists. |

## 13. Limitations and Unknowns

- **Monolithic file sampling**: `hexstrike_server.py` spans `17,289` lines (`156` routes); static inspection covered imports, logging, host bind, command execution, cache, telemetry, file operations, recovery, intelligence, CVE API URLs, and route headers (`source_limited` for individual tool wrappers past line `11827`).
- **Exploit generator modules**: `AIExploitGenerator` and companion classes (`hexstrike_server.py:7027-8500`) were identified structurally only; zero code was copied or executed.
- **No runtime execution**: Flask runtime behavior, Selenium/mitmproxy integration, and MCP tool invocation failures were not tested live (`unknown`).

## 14. References

- [`LICENSE`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/LICENSE) (MIT)
- [`README.md`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/README.md#L1-L120) (`v6.0.0`, OTT Cybersecurity LLC)
- [`requirements.txt`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/requirements.txt#L1-L60) (Python dependencies)
- [`hexstrike-ai-mcp.json`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike-ai-mcp.json) (MCP config, `alwaysAllow: []`)
- [`hexstrike_server.py#L79-L99`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_server.py#L79-L99) (`FileHandler`, unused `API_HOST`)
- [`hexstrike_server.py#L5272-L5276`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_server.py#L5272-L5276) (`EnhancedProcessManager`, `shell=True`)
- [`hexstrike_server.py#L5969-L6531`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_server.py#L5969-L6531) (NVD/GitHub CVE API calls)
- [`hexstrike_server.py#L6643-L6782`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_server.py#L6643-L6782) (`setup_logging`, `HexStrikeCache`, `TelemetryCollector`)
- [`hexstrike_server.py#L6783-L6955`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_server.py#L6783-L6955) (`EnhancedCommandExecutor`, `shell=True`)
- [`hexstrike_server.py#L8928-L9005`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_server.py#L8928-L9005) (`FileOperationsManager`, `/tmp/hexstrike_files`)
- [`hexstrike_server.py#L9137-L9227`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_server.py#L9137-L9227) (`/api/command`, `/api/files/*`, `/api/payloads/generate`)
- [`hexstrike_server.py#L17284-L17289`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_server.py#L17284-L17289) (hardcoded `host="0.0.0.0"`)
- [`hexstrike_mcp.py#L143-L267`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_mcp.py#L143-L267) (`HexStrikeClient`, `setup_mcp_server`)
- [`hexstrike_mcp.py#L5416-L5470`](https://github.com/0x4m4/hexstrike-ai/blob/d689933ff579d839c676c82b231f8e98326c5f04/hexstrike_mcp.py#L5416-L5470) (`parse_args`, `main`)
