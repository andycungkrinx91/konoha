---
name: akatsuki-skill/blue-team/strix-defense
description: Source-verified Blue-Team defensive dossier for usestrix/strix covering orchestration, sub-agent effort connections, runtime boundaries, forensic artifacts, multi-signal detection, Konoha MCP capability mapping, and operator-led remediation.
---

# Strix Blue-Team Defensive Dossier

Use this reference in **Blue Mode** only. Defenders apply it to harden target applications, review authorized staging runs, and investigate suspected Strix activity without overstating tool output. Every claim below comes directly from static source inspection of the pinned commit, separating verified implementation details from upstream documentation.

## 1. Provenance and Legal Boundary

| Field | Verified Value |
|---|---|
| Upstream Repository | `https://github.com/usestrix/strix` (`strix-agent` `1.8.1` in `pyproject.toml`) |
| Default Branch | `main` |
| Pinned Commit SHA | `1435efc26a73d0fcf7f8f2e572c610980716d71d` |
| Commit Date (UTC) | `2026-12-24T17:42:39Z` (committer local `2026-12-24T11:42:39-06:00`) |
| Static Research Date | `2026-12-26` |
| Upstream License | `Apache-2.0` (`LICENSE`, `pyproject.toml`) |
| Reference Posture | Strictly reference-only defensive research. Zero upstream code, prompts, or prose copied, bundled, or executed. |

## 2. Architecture and Component Roles

Strix is a Python 3.12+ orchestrator built on `openai-agents[litellm]` (`>=0.19.0,<0.20`). Around that engine sit four supporting pieces: a Go terminal UI sidecar (`strix/interface/tui/cmd/strix-tui/main.go`), a local standard-library HTTP report viewer (`strix/interface/viewer/server.py`), a managed cloud CLI (`strix/interface/cloud/`), and a Kali Linux Docker sandbox (`containers/Dockerfile`).

### Core Subsystems and Agent Roles

| Component | Source Path and Key Symbols | Operational Role and Trust Boundary |
|---|---|---|
| Top-Level Orchestrator | `strix/core/runner.py:run_strix_scan` | Loads settings, logging, report state, sandbox session, MCP registry, action approvals, and root loop. |
| Agent Graph Coordinator | `strix/core/agents.py:AgentCoordinator`, `AgentRuntime` | Owns statuses, `parent_of` hierarchy, mailboxes, pause/budget flags, and atomic `agents.json` snapshots. |
| Agent Factory | `strix/agents/factory.py:build_strix_agent`, `make_child_factory` | Instantiates `SandboxAgent` instances with `Filesystem`, `Shell`, proxy, MCP, and lifecycle tools. |
| Graph Coordination Tools | `strix/tools/agents_graph/tools.py` | Exposes `create_agent`, `send_message_to_agent`, `wait_for_agents`, `stop_agent`, `view_agent_graph`, and `agent_finish`. |
| Root Termination Tool | `strix/tools/finish/tool.py:finish_scan` | Marks root `completed` and writes the executive report; plain text alone never terminates a scan. |
| Execution Engine | `strix/core/execution.py:run_agent_loop`, `_run_cycle`, `spawn_child_agent`, `respawn_subagents` | Drives `Runner.run_streamed`, runs compaction and image stripping, handles retries, and restores sub-agents on `--resume`. |
| Budget and Usage Hooks | `strix/core/hooks.py:ReportUsageHooks` | Tracks per-agent LLM usage, enforces `max_budget_usd` (`stop` or `pause`), and optionally records tool timings. |
| Action Approval Guard | `strix/core/action_approvals.py:ActionApprovalGuard`, `guard_function_tool` | Optional LLM risk judge plus human approval wait; disabled by default and not a containment boundary. |

### Independent Sub-Agent Effort Connections (`1435efc`)

Commit `1435efc26a73d0fcf7f8f2e572c610980716d71d` decouples sub-agent model credentials from the root model. That design changes outbound network visibility in important ways:

- **Isolated Connection Schema**: `strix/config/settings.py:ModelConnection` holds per-model `api_key`, `api_base`, `api_type`, `extra_headers`, and `extra_body` (`extra="forbid"`). `LlmSettings.effort_models` (`STRIX_EFFORT_LLMS`) orders sub-agent models from lowest to highest effort, while `LlmSettings.model_connections` (`STRIX_MODEL_CONNECTIONS`) binds chosen models to independent credentials.
- **Provider Resolution Guardrails**: `strix/config/models.py:resolve_effort_models`, `check_same_provider`, and `provider_for_model` construct dedicated `StrixProvider` instances (owning separate `AsyncOpenAI`, LiteLLM, or `AnyLLMProvider` routes). Putting the main model inside `STRIX_MODEL_CONNECTIONS` raises `ValueError`. ChatGPT subscription models (`chatgpt/*`) are also blocked from `model_connections`.
- **Per-Connection Compaction and Accounting**: `strix/llm/compaction.py` looks up `llm.model_connections.get(model, llm)` so history compaction stays on each sub-agent's own endpoint. Usage accounting tracks metered child spend independently, even during ChatGPT subscription scans.
- **Egress Boundary Consequence**: One Strix process can open concurrent TLS sessions to several different LLM gateways and billing accounts. Defenders cannot rely on monitoring `STRIX_LLM` alone.

### Tool Dispatch, Retries, Timeouts, Budgets, and Context Limits

| Control | Source Symbol / Setting | Default Value and Behavior |
|---|---|---|
| Sandbox File & Shell Tools | `strix/agents/factory.py` | SDK `Filesystem` (`ApplyPatchTool`, exposed as `patch`) and `Shell` (`exec_command`, `write_stdin`), plus Caido proxy tools (`_CAIDO_CALL_LOCK`) and MCP dispatch. |
| Model Retry Policy | `strix/config/models.py:DEFAULT_MODEL_RETRY` | `max_retries=5`, exponential backoff `2.0s` to `90.0s` (`multiplier=2.0`, `jitter=False`) for HTTP `429/500/502/503/504`, network, and statusless errors; bypassed when `STRIX_PAUSE_ON_PROVIDER_QUOTA=true`. |
| Stream & Turn Guards | `strix/config/models.py:_TurnGuardModel`, `strix/config/settings.py` | `LLM_TIMEOUT=300s`, `LLM_PREFLIGHT_TIMEOUT=30s`, `LLM_STREAM_FIRST_EVENT_TIMEOUT=120s`, `LLM_STREAM_IDLE_TIMEOUT=300s`, `LLM_STREAM_TOTAL_TIMEOUT=600s`, `LLM_MAX_TOOL_CALLS_PER_TURN=32`; rewrites duplicate call IDs (`TurnCallIdRewriter`), repairs bad JSON arguments, bounds calls per turn (`TurnToolCallLimiter`), and disables OpenAI Agents SDK tracing (`set_tracing_disabled(True)`, `trace_include_sensitive_data=False`). |
| Turn & Cost Limits | `strix/config/settings.py`, `strix/core/hooks.py` | `DEFAULT_MAX_TURNS=500`. Non-interactive `stop` mode cuts sub-agents at `90%` (`_SUBAGENT_BUDGET_RESERVE`) via `SubagentBudgetReservedError` so root can finish; full cap raises `BudgetExceededError` (or `BudgetPausedError` under `pause`). |
| Recovery & Idle Bounds | `strix/core/execution.py` | `_WAITING_AUTO_RESUME_TIMEOUT_S=300.0`, `_MAX_IDLE_AUTO_RESUMES=3`, `_INTERACTIVE_TOOL_RECOVERY_LIMIT=3`. |
| Command Timeout Killer | `strix/runtime/docker_client.py:StrixDockerSandboxSession._exec_run` | Wraps timed-out sandbox commands in `timeout -k 5 <ceil(timeout)+1>` rather than SDK regex killing. |
| Session & Output Bounds | `strix/core/sessions.py`, `strix/tools/output_store.py`, `strix/config/settings.py` | SQLite store (`_PooledConnectionSession`) at `.state/agents.db`; proactive compaction (`STRIX_CONTEXT_AUTO_COMPACT=true`); max `3` live context images (`STRIX_MAX_CONTEXT_IMAGES`); tool output caps of `8,000` tokens (`STRIX_TOOL_OUTPUT_MAX_TOKENS`), `2,000` lines, or `50 KiB`, spilling oversized text to `/workspace/.tool-output/<uuid>.txt`. |

## 3. State-Transition and Execution-Flow Map

```text
strix.interface.main:main
  -> parse_arguments -> validate_environment -> preflight_model_connection
  -> strix.core.runner:run_strix_scan
       -> hydrate_{todos,notes,test_objects,coverage,threat_models}_from_disk
       -> [if --resume] coordinator.restore(agents.json) + recomputed_budget_flags
       -> session_manager.create_or_reuse (DeferredSandboxSession -> StrixDockerSandboxClient)
            -> docker-entrypoint.sh -> caido-cli :48080 -> bootstrap_caido (or start_proxy_fallback)
       -> load_user_mcp_configs -> McpRegistry (streamable http or host stdio sessions)
       -> build_strix_agent (root) + make_child_factory (effort_models + model_connections)
       -> [if --resume] respawn_subagents
       -> strix.core.execution:run_agent_loop -> _run_until_lifecycle
            -> _run_cycle / _run_cycle_parked (Runner.run_streamed)
            -> create_agent -> spawn_child_agent -> _start_child_runner (detached asyncio task)
       -> finally teardown:
            action_approvals.block_pending -> cancel_descendants -> reap_agent_processes
            -> close SQLite sessions -> mcp_registry.close -> _maybe_snapshot -> session_manager.cleanup
```

### Agent Lifecycle State Machine (`strix/core/agents.py`)

| Status | Class | Entry Condition | Exit / Next Transition |
|---|---|---|---|
| `running` | Active | Agent starts a cycle (`mark_running`) or wakes on mailbox input. | Calls lifecycle tool, hits budget/error, or exhausts tool-call recovery. |
| `waiting` | Active | Calls `wait_for_agents` (`wait_kind="agents"`), `wait_for_user` (`wait_kind="user"`), or stalls interactively (`wait_kind="stalled"`). | Mailbox message resets recovery; `agents` wait auto-resumes after `300s` (max `3` times before `stalled`). |
| `budget_paused` | Active | `BudgetPausedError` under `pause` policy, interactive cap, or provider quota pause. | Operator calls `coordinator.resume_budget()`, raises limit, or restarts via `--resume`. |
| `completed` | Terminal | Root invokes `finish_scan`, or child invokes `agent_finish`. | Interactive runs may park for follow-up; headless runs return and reap child processes. |
| `stopped` | Terminal | Parent/operator calls `stop_agent`, budget cap fires, or sub-agent hits `90%` reserve. | Reaps tagged sandbox processes (`reap_agent_processes`) and notifies parent. |
| `crashed` | Terminal | Autonomous run exhausts recovery attempts (`MaxTurnsExceeded`) or child respawn fails. | Notifies parent (`notify_parent_on_terminal`) and terminates task. |
| `failed` | Terminal | Unhandled exception escapes `_run_cycle` or `run_strix_scan`. | Records failure string in `coordinator.errors` and snapshots `agents.json`. |

## 4. Entry Points, Integrations, and Network Data Flows

### CLI and Local Interfaces

Top-level `strix` (`strix/interface/main.py`, `strix/interface/cli_args.py`) drives either the Go interactive TUI or a headless run (`-n` / `--non-interactive`). Subcommands expose `strix cloud`, `strix auth`, `strix view`, and `strix completions`.

Defenders reviewing shell history or CI logs should watch these high-signal flags verified in `strix/interface/cli_args.py`:
- **Scope & Targets**: `-t`/`--target`, `--target-list`, `--workspace-file`, `-m`/`--scan-mode`, `--scope-mode`, `--diff-base`.
- **Execution & Caps**: `-n`/`--non-interactive`, `--fail-on` (exits `2` on matching findings), `--max-budget`/`--max-budget-usd`, `--max-turns`, `-r`/`--resume`.
- **Config, MCP & Updates**: `--config`, `--mcp-config`, `--mcp-server`, `--mcp-exclude`, `--skills`, `--skills-dir`, `--update`.

### Caido Proxy and Pass-Through Fallback

By default, `containers/docker-entrypoint.sh` starts `caido-cli` v0.56.0 on `0.0.0.0:48080` (`--allow-guests --no-logging --no-open`). The image bakes a static prime256v1 Root CA (`/app/certs/ca.p12`, empty passphrase) into the OS trust store and Chromium NSS (`/home/pentester/.pki/nssdb`). Host-side `strix/runtime/caido_bootstrap.py:bootstrap_caido` then runs `curl` inside the container to call GraphQL `loginAsGuest`, creates a `temporary=True` project, and serializes proxy calls via `_CAIDO_CALL_LOCK`. Bootstrap failures trigger `start_proxy_fallback`, which terminates `caido-cli` through `sudo` and starts a container-loopback (`127.0.0.1:48080`) pass-through relay: `mitmdump --ignore-hosts '.*'` (no TLS interception), `ncat --proxy-type http --allow 127.0.0.1`, or an `ncat` tunnel to an explicit `upstream` (`host:port`). Only `STRIX_DISABLE_PROXY=1` disables this path, while `STRIX_CAIDO_ALLOWED_DOMAINS` extends Caido's Host allowlist.

### Browser Automation (Source vs Documentation Drift)

Upstream docs (`docs/tools/browser.mdx`, `docs/tools/overview.mdx`, `docs/tools/sandbox.mdx`) still state that Strix drives headless Chrome through Playwright. The pinned `1435efc` code tells a different story. Both `containers/Dockerfile` and `strix/tools/agent_browser/README.md` omit Playwright and install Vercel's standalone CLI controller (`agent-browser@0.26.0` at `/home/pentester/.npm-global/bin/agent-browser`) driving `/usr/bin/chromium` via `exec_command`:

- **Browser executable env**: `/usr/bin/chromium`
- **User-Agent env**: `"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"`
- **Launch flags env**: `"--disable-blink-features=AutomationControlled,--no-first-run,--no-default-browser-check,--lang=en-US"`
- **Screenshot output dir & idle timeout**: `/workspace/.agent-browser-screenshots` (`AGENT_BROWSER_SCREENSHOT_DIR`) with `180000` ms idle timeout

### MCP Client Integrations and High-Risk Defaults

`strix/tools/mcp/loader.py:load_user_mcp_configs` reads `~/.strix/mcp-servers.json` (overridable via `STRIX_MCP_CONFIG`) fail-open and filters entries with `STRIX_MCP_ONLY` and `STRIX_MCP_EXCLUDE`. `McpConnectionConfig` (`strix/tools/mcp/config.py`) supports streamable `http` (with optional `BearerAuth`) and local `stdio` transports. Two implementation choices directly widen blast radius:

1. **Omitted `allowed_tools` Exposes Everything**: `allowed_tools` defaults to `None`. Leaving it unset exposes every tool advertised by the MCP server without read/write classification.
2. **Host-Side `stdio` Execution**: `stdio` MCP servers run directly on the orchestrator host outside Docker isolation, and `_QuietMCPServerStdio` (`strix/tools/mcp/client.py`) sends their stderr straight to `os.devnull`.

Agents call MCP servers via generic dispatch (`list_mcps`, `describe_mcp`, `search_mcp_tools`, `get_mcp_tool_schema`, `call_mcp`), throttled at `DEFAULT_MAX_CONCURRENT_CALLS=4` per connection.

### CI/CD Workflows and Outbound Network Egress

Upstream GitHub Actions guidance (`docs/integrations/github-actions.mdx`) runs headless PR diff scans (`strix -n -t ./ --scan-mode quick`) after a remote shell-script bootstrap download, exposing repository diffs and source context to external LLM endpoints. Full outbound destinations verified in code appear below:

| Destination / Protocol | Source Module | Trigger and Data Transmitted |
|---|---|---|
| Configured BYOK LLM APIs | `strix/config/models.py` | Main model (`STRIX_LLM`), dedupe judge, approval judge, and every `STRIX_MODEL_CONNECTIONS` endpoint. Sends source slices, tool outputs, and OpenRouter attribution headers (`_configure_attribution`). |
| ChatGPT Codex Backend (`auth.openai.com`, `chatgpt.com/backend-api/codex`) | `strix/config/codex.py`, `interface/auth_cli.py` | `strix auth login chatgpt` runs OAuth 2.0 PKCE on `localhost:1455/auth/callback` and streams inference with Bearer auth. |
| PostHog (`https://us.i.posthog.com/capture/`) | `strix/telemetry/posthog.py` | **Default ON** (`STRIX_TELEMETRY=true`). Sends `scan_started`, `finding_reported`, `scan_ended`, `error`, `viewer_opened`, and `viewer_cta_clicked` with 16-hex `SESSION_ID`, OS/arch/Python/version, model, `auth_mode`, `first_run`, `llm_providers`, skills, severity/CWE counts, token/cost totals, and exception class names. |
| Scarf (`https://strix.gateway.scarf.sh/<event>/<version>`) | `strix/telemetry/scarf.py` | **Default ON** (`STRIX_TELEMETRY=true`). Sends lifecycle metrics as URL query parameters on `POST` beacons (`SEND_TIMEOUT=(2.0, 3.0)`). |
| Strix Cloud & Viewer Relay (`https://app.strix.ai`, `STRIX_APP_URL`) | `strix/interface/cloud/`, `interface/viewer/auth.py` | `strix cloud` uploads bounded ZIP bundles (`prepare_source`: max `20,000` files, `25 MB` per file, `250 MB` uncompressed, `50 MB` archive; excludes common private key, cloud profile, and dotenv patterns unless `--include-sensitive`). `strix view` binds `127.0.0.1`, gates requests via `strix_viewer_session_<port>`, and relays email OTP plus encrypted PDF delivery (the local PDF password is never sent to the relay). `payment_proxy.py` bridges `mppx` wallet billing on loopback. |
| Perplexity / Exa Search (`api.perplexity.ai`, `api.exa.ai`) | `strix/tools/web_search/tool.py` | Active when `PERPLEXITY_API_KEY` or `EXA_API_KEY` is configured; posts vulnerability research queries to `/chat/completions`, `/search`, and `/contents`. |
| GitHub Releases API | `strix/interface/update_check.py` | Background version check and standalone binary self-update download and replacement. |
| Target Apps and OOB Listeners | Sandbox tools (`containers/Dockerfile`) | HTTP/S through Caido `:48080`, raw TCP/UDP (`nmap`/`naabu`), DNS lookups, and Interactsh callbacks. |

## 5. Runtime Footprint and Security Trust Boundaries

| Runtime Control | Verified Default in Source | Security Boundary Implication |
|---|---|---|
| Container Image & User | `ghcr.io/usestrix/strix-sandbox:1.4.2` (`kali-rolling`), user `pentester` (`containers/Dockerfile`) | `/etc/sudoers` grants passwordless elevated execution; `nmap` holds `cap_net_raw,cap_net_admin,cap_net_bind_service+eip`. Compromise inside the sandbox yields root inside the container namespace. |
| Linux Capabilities & AppArmor | `StrixDockerSandboxClient._create_container` (`strix/runtime/docker_client.py`) | Unconditionally adds `NET_ADMIN` and `NET_RAW`. When an SDK manifest requires FUSE or `SYS_ADMIN`, also enables `SYS_ADMIN`, `/dev/fuse`, and `security_opt=["apparmor:unconfined"]`. |
| Host Gateway Reachability | `extra_hosts["host.docker.internal"] = "host-gateway"` | Sandbox processes can reach host-bound admin interfaces, local databases, and developer services unless blocked by host firewall or custom Docker network. |
| Host Device Passthrough | `STRIX_DOCKER_SANDBOX_DEVICES` (unset by default) | Maps each configured host device path with `rwm` access (e.g. `/dev/net/tun` for VPN tunnels), widening kernel/network exposure. |
| Cgroup & Log Limits | `STRIX_SANDBOX_{MEM_LIMIT,CPUS,PIDS_LIMIT,SHM_SIZE}` unset; log `50m x 3` | Compute, RAM, and PIDs default to **unbounded**. Only `json-file` log rotation (`50m`, `3` files) and PID 1 orphan reaping (`init=True`) are enabled by default. |
| Docker Daemon Socket | `strix/runtime/docker_connection.py:resolve_docker_endpoint` | Connects via `DOCKER_HOST`, active Docker context, or host default socket. The host executing Strix holds container-creation authority against that daemon. |
| Local Bind Mounts & UID | `strix/runtime/session_manager.py:build_bind_mounts`, `docker-entrypoint.sh` | Mounts target repos into `/workspace/<subdir>` (`read_only` optional; protects `.git`, `.agents`, `.codex` when `protect_metadata` is set on writable mounts). Linux runs remap `pentester` UID/GID via `STRIX_HOST_UID`/`STRIX_HOST_GID`. |
| Action Approvals | `STRIX_ACTION_APPROVALS=false` (`strix/config/settings.py`) | Off by default. Even when enabled across `ACTION_APPROVAL_TOOLS` (`exec_command`, `write_stdin`, `repeat_request`, `call_mcp`, `apply_patch`), `strix/core/action_approvals.py` warns that an LLM judge inspecting agent-supplied strings cannot contain a hostile or prompt-injected agent. Non-interactive `ask` mode falls back to `on_timeout` (`block` default; configurable to `allow`). |
| Secret Files on Host | `strix/utils/secret_files.py:write_secret_text` (`0o600`) | Atomically enforces `0600` mode, yet stores raw OAuth and API tokens on disk under `~/.strix/`. |

## 6. Observable Execution Side Effects

### Workspace, Browser, and Sandbox Footprint

- **Filesystem Edits**: Agents patch code via `apply_patch` (`patch`). Writable bind mounts receive those edits directly on the host. Oversized tool outputs spill into `/workspace/.tool-output/<uuid>.txt`, browser PNGs land in `/workspace/.agent-browser-screenshots`, and staged files arrive inside `/workspace/.strix-extra-files.tar`.
- **Browser and Proxy Activity**: Headless Chromium navigates targets, submits forms, mints cookies, and initializes `/home/pentester/.pki/nssdb`. All default HTTP/S traffic routes through Caido on `127.0.0.1:48080`.
- **Kali Tool Chains**: Active discovery and exploitation jobs run `nmap`, `naabu`, `subfinder`, `httpx`, `katana`, `gospider`, `ffuf`, `dirsearch`, `nuclei`, `sqlmap`, `wapiti`, `arjun`, `wafw00f`, `jwt_tool`, and `interactsh-client`. Static scans also invoke `opengrep`, `gitleaks`, `trivy`, `govulncheck`, `vulnx`, `bandit`, `retire`, and `trufflehog`. Note one runtime quirk: `Dockerfile` places `trufflehog` in a `pentester`-writable path so its self-updater can overwrite the binary live.

### Target Application, External Services, and Processes

- **Target State Mutation**: Scans register synthetic fixtures via `register_test_object`. Active injection or business-logic tests alter database rows and generate rapid session churn.
- **External Side Effects**: Out-of-band probes hit Interactsh listeners. Unscoped MCP calls can mutate host files or external SaaS APIs, while `strix cloud` uploads zipped repositories to `app.strix.ai`.
- **Container and Process Tags**: Containers carry `strix-run-id` and `strix-run-type` labels when configured. Inside the sandbox, `strix/core/agent_processes.py` tags child shells with `STRIX_AGENT_ID=<8-hex>` in `/proc/<pid>/environ` so `reap_agent_processes` can terminate stragglers cleanly.

## 7. Telemetry and Forensic Artifacts

### Persisted Local and Container Artifacts

| Location | Exact Path | Producer Symbol and Forensic Value |
|---|---|---|
| Run Metadata | `strix_runs/<run_name>/run.json` | `strix/report/writer.py:write_run_record`. Targets, status, UTC start/end timestamps, MCP connection roster, LLM usage/cost, and optional timings (`STRIX_RUN_RECORD_TIMINGS=true`). |
| Debug & LLM Log | `strix_runs/<run_name>/strix.log` | `strix/telemetry/logging.py:setup_scan_logging`. Append-mode `DEBUG` log containing `LlmRequestEvent` records (`call_id`, `provider_request_id`, `response_id`, `api_host`, HTTP status, token counts, UTC timestamps, response headers). |
| Findings & Reports | `penetration_test_report.md`, `vulnerabilities.json`, `vulnerabilities.csv`, `vulnerabilities/<id>.md`, `findings.sarif`, `coverage.json` | `strix/report/writer.py`, `sarif.py:write_sarif`, `coverage.py:write_coverage`. CSV output neutralizes formula prefixes (`csv_safe`, CWE-1236). Findings reference Caido `http_exchange_ids`. |
| Resume & Graph State | `strix_runs/<run_name>/.state/{agents.json,agents.db,coverage.json,notes.json,test_objects.json,threat_models.json,todos.json}` | `AgentCoordinator._maybe_snapshot` and `open_agent_session` (`SQLiteSession` full per-agent conversation and tool-call history). |
| Operator Home Store | `~/.strix/{.seen,cli-config.json,mcp-servers.json,subscription-auth.json,platform-auth.json,viewer-auth.json,cli-identity.json,update-check.json,approval-history/,wallet-npm-cache/}` | Stored credentials, MCP configs, approval decision logs (`strix/interface/tui/approval_history.py`), first-run marker, and update cache. |
| Sandbox Ephemeral | `/tmp/caido_startup.log`, `/workspace/.tool-output/*.txt`, `/workspace/.agent-browser-screenshots` | Exist only while the container is running; destroyed by `session_manager.cleanup`. |

### Forensic Correlation IDs and UTC Timeline Keys

Join four UTC-aligned identifiers during timeline reconstruction:

- `scan_id` (`scan-<8-hex>`, `strix/core/runner.py`): ties `strix.log`, runtime session cache entries, and `strix-run-id` Docker labels together.
- `agent_id` (`<8-hex>`): bridges `agents.json`, SQLite `agents.db` sessions, `LlmRequestEvent.agent_id`, and container `/proc/<pid>/environ` `STRIX_AGENT_ID` tags.
- `SESSION_ID` (`<16-hex>`): correlates PostHog and Scarf beacons (`strix/telemetry/_common.py`).
- `LlmRequestEvent.provider_request_id`: maps `strix.log` lines to vendor request IDs (`x-request-id` / `request-id`). Match timestamps strictly in UTC.

## 8. Multi-Layer Detection and Correlation Guidance

Never attribute activity to Strix from a single User-Agent string or HTTP header. The default Strix Chromium controller UA (`Chrome/131.0.0.0` on Linux) is indistinguishable from ordinary headless CI or desktop Linux browsers, and HTTP headers are trivial to spoof. Require **at least three independent corroborated signals** across distinct telemetry layers.

### Target-Side External or Staging Probing

1. **Network / WAF**: Burst traffic from one egress IP blends crawler paths (`katana`/`gospider`), parameter fuzzing (`ffuf`/`dirsearch`/`arjun`), template checks (`nuclei`), and SQLi or API replay (`sqlmap`/`repeat_request`). Watch the cadence.
2. **Session / Browser**: Headless Chromium loads alternate within seconds against raw HTTP replays reusing identical cookies or JWTs.
3. **Application / OOB**: Synthetic account creation (`test_objects`) overlaps with sequential IDOR sweeps or outbound DNS callbacks to Interactsh domains.

### Operator-Host or Rogue Internal Run

1. **Container Runtime**: Docker audit logs capture `strix-sandbox` (or `kali-rolling`) starting with `NET_ADMIN`/`NET_RAW`, `host.docker.internal`, and an ephemeral localhost map to port `48080`.
2. **Host Disk & Process**: Writes appear under `strix_runs/<run>/.state/agents.db`, `strix.log`, and `findings.sarif`. Host `stdio` children may spawn too.
3. **Egress TLS**: Parallel TLS flows hit multiple LLM APIs (especially via `STRIX_MODEL_CONNECTIONS`) alongside beacons to `us.i.posthog.com`, `strix.gateway.scarf.sh`, or `app.strix.ai`.

### CI/CD Pipeline Drift

1. **Runner Step**: A CI step runs a remote bootstrap script, then invokes `strix -n`. Check workflow logs first.
2. **Checkout Depth**: Full Git history (`fetch-depth: 0`) mounts straight into the scanner container.
3. **Runner Egress**: Outbound LLM request volume spikes sharply across configured endpoints, or zipped repositories upload directly to `app.strix.ai` from the runner subnet.

## 9. Konoha MCP Tool Capability Mapping and Collection Gaps

Only verified tools from `src/mcp_tool_manifest.json` appear below. External host, network, and cloud telemetry remain outside MCP reach and require operator-supplied exports.

| Defensive Task | Verified Konoha MCP Tool(s) | Scope and Explicit Collection Gap |
|---|---|---|
| Inspect local `strix_runs/`, `run.json`, `strix.log`, `findings.sarif`, `coverage.json`, or exported JSON configs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Covered for readable text/JSON files inside accessible directories. Binary SQLite inspection (`agents.db`) and paths outside workspace scope require operator-exported JSON/CSV dumps. |
| Verify claimed vulnerabilities in target source code and map blast radius | `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Covered for local indexed repositories. Does not inspect live target processes or production databases. |
| Audit secret exposure, Konoha Vault hygiene, and Blue-Mode final gates | `vault_list`, `vault_run`, `akatsuki`, `anti_slop`, `docs_ai_detector` | Covered for static SAST, secret leakage, Vault metadata, and skill/doc integrity checks. |
| Cross-check reported CVE/CWE advisories | `web_search` | Public advisory lookup only; does not confirm live exploitability. |
| Collect WAF/reverse-proxy logs, SIEM/EDR alerts, Docker daemon audits, Caido captures, DNS/firewall egress logs, cloud audit trails, or DB tables | None (no Konoha MCP tool exists) | **Explicit coverage gap (operator-supplied evidence required)**: Operators must export UTC-normalized logs from WAF, SIEM, Docker, firewall, cloud IAM, and database audit systems for offline correlation. |

## 10. False-Positive Considerations and Epistemic Boundaries

Separate every analytical claim into one of five epistemic buckets so agent narratives never turn into false incident declarations:

| Epistemic Bucket | Evidence Required | Concrete Strix Caveat |
|---|---|---|
| **1. Source-Verified Behavior** | Direct inspection of pinned `1435efc` source (`strix/`, `containers/`). | Authoritative baseline for defaults (`STRIX_TELEMETRY=true`, `STRIX_ACTION_APPROVALS=false`, external Chromium CLI controller `v0.26.0`, `NET_ADMIN`/`NET_RAW`). |
| **2. Documentation Claims** | Statements in `README.md` or `docs/*.mdx` not confirmed in code. | `docs/tools/browser.mdx` still advertises Playwright even though the image executes Vercel's Chromium CLI controller over `/usr/bin/chromium`. Treat docs as hypotheses until checked in code. |
| **3. Evidence-Backed Inference** | Three or more independent correlated runtime signals without host proof. | `nmap`, `ffuf`, `nuclei`, `sqlmap`, and `httpx` are standard Kali tools used by human pentesters and other bots. Target traffic alone rarely proves Strix specifically. |
| **4. Confirmed Target-Side Impact** | Independent target telemetry proving unauthorized read, escalation, or state change. | Entries in `vulnerabilities.json` or `findings.sarif` remain unverified agent claims until corroborated in target code/config and live audit logs. |
| **5. Unknown / Unavailable Evidence** | Missing logs, purged containers, or uncollected telemetry. | Mark missing evidence explicitly. Deleted sandbox containers wipe ephemeral Caido projects and `/workspace/.tool-output/` permanently. |

## 11. Coverage Gaps and Blind Spots

- **Ephemeral Caido Traffic**: `caido-cli` runs with `--no-logging` and `temporary=True`. Once `session_manager.cleanup` kills and deletes the container, every raw HTTP body cited by `http_exchange_ids` disappears unless an external reverse proxy recorded it.
- **Telemetry and Proxy Opt-Outs**: `STRIX_TELEMETRY=false` silences PostHog and Scarf beacons outright, and `STRIX_DISABLE_PROXY=1` removes Caido plus port `48080`.
- **Omitted Prompt Payloads**: `strix/llm/request_log.py` records sizes, headers, IDs, and timings, never raw prompts or completions. Full payload review demands `agents.db` or an LLM gateway log.
- **Host-Side `stdio` Opacity**: `_QuietMCPServerStdio` drops stderr into `os.devnull`. Worse, host `stdio` binaries execute completely outside Docker network and cgroup isolation.
- **Backend and Binary Drift**: Operators can swap Docker via `strix/runtime/backends.py:register_backend`. Inside the default image, `trufflehog` self-updates live, so its on-disk hash drifts from the container digest.

## 12. Operator-Led Manual Mitigation and Verification Playbook

**Manual Heal Invariant**: Remediation is strictly operator-led. Konoha Blue Mode never invokes a remote executor, never runs unattended autoheal, and never mutates live production state on its own, so operators must review, approve, apply, and validate every control under formal change control.

### Pre-Run Authorization Checklist (Staging Only)

- Secure written Rules of Engagement first; customer production tenants remain strictly off-limits.
- Snapshot disposable databases. Seed throwaway credentials beforehand.
- Enforce container cgroup caps, restricted egress routing, and minimal per-server MCP allowlists per the matrix below.
- Set `STRIX_TELEMETRY=false` whenever third-party analytics conflict with policy.

### Tiered Hardening, Validation, and Rollback Matrix

| Control Layer | Manual Operator Action | Verification Check | Rollback Procedure |
|---|---|---|---|
| **App & API** | Enforce object/tenant authorization per route; cap GraphQL depth and batching; apply tiered rate limits and signup throttles; strip stack traces. | Replay checks with low-privilege accounts and confirm `403`/`429` responses. | Revert middleware commit and redeploy prior release tag. |
| **CI Pipeline** | Pin verified binary checksums rather than remote bootstrap installers; ban `--include-sensitive` in cloud uploads; keep production secrets off CI runners. | Inspect workflow YAML, runner env vars, and database isolation pre-merge. | Restore previous workflow revision and rotate temporary tokens. |
| **Container & Host** | Set `STRIX_SANDBOX_MEM_LIMIT`, `STRIX_SANDBOX_CPUS`, and `STRIX_SANDBOX_PIDS_LIMIT`; leave `STRIX_DOCKER_SANDBOX_DEVICES` empty; attach a custom `STRIX_DOCKER_SANDBOX_NETWORK` blocking RFC1918, cloud metadata CIDRs, and `host.docker.internal`; mount repos `read_only` unless patching. | Run `docker inspect` in a dry run to confirm cgroups, read-only mounts, network rules, and zero extra devices. | Drop custom network or env overrides and restart the runner. |
| **MCP & Egress** | Require explicit `allowed_tools` arrays inside `~/.strix/mcp-servers.json`; forbid write-capable host `stdio` binaries; point `STRIX_LLM` and `STRIX_MODEL_CONNECTIONS` at approved gateways; opt into `STRIX_ACTION_APPROVALS=true` (`on_timeout=block`) as defense-in-depth. | Check `0600` modes under `~/.strix/`, verify non-null `allowed_tools`, and review egress firewall denials. | Restore versioned JSON backups and revoke rotated keys. |

### Post-Forensic Verification Loop

Run a fresh check after every mitigation or teardown. Cached pre-change logs never close an incident.

- **Orphan Sweep**: Confirm zero lingering `strix-sandbox` containers (`strix-run-id`) or stray host `stdio` processes remain running.
- **Artifact Lockdown**: Restrict read access on `strix_runs/<run_name>/` (`.state/agents.db`, `strix.log`, `vulnerabilities.json` can hold target secrets or PoC code), then wipe synthetic accounts and `test_objects` fixtures.
- **Fresh Telemetry**: Inspect new proxy, WAF, and firewall logs spanning the post-change window to confirm probing stops and egress stays clean.
- **Epistemic Sign-Off**: Tag every remaining item under Section 10 before closing the review.
