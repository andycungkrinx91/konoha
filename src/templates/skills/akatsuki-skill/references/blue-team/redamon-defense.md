---
name: akatsuki-skill/blue-team/redamon-defense
description: Source-verified Blue-Team defensive dossier for samugit83/redamon covering LangGraph/Fireteam orchestration, docker-broker isolation, Kali sandbox capabilities, Neo4j/Postgres persistence, default-on OSV/SCA feeds, forensic logs, detection, Konoha MCP mapping, and manual remediation.
---

# RedAmon Blue-Team Defensive Dossier

## 1. Purpose and scope

Use this dossier in Blue Mode to review authorized self-hosted RedAmon deployments, evaluate host and container trust boundaries, and investigate suspected activity. Claims below originate from static inspection of the pinned commit and distinguish `source-verified` implementation details from `doc-claim` statements, inferences, and unknowns. Zero upstream code, prompts, or offensive instructions are copied here.

## 2. Research provenance

| Field | Value | Epistemic Label |
|---|---|---|
| Canonical URL | `https://github.com/samugit83/redamon` (`VERSION`: `8.0.7`) | `source-verified` |
| Branch and Commit SHA | `master`, `c0dc5f833dc84e791175e0072c5b0001efd95eb7` | `source-verified` |
| Commit Date (UTC) | `2026-12-18T18:00:57Z` (local `2026-12-18T19:00:57+01:00`) | `source-verified` |
| Static Research Date | `2026-12-26` | `source-verified` |
| Status | Active multi-container platform (`docker-compose.yml`, `redamon.sh`) | `source-verified` |
| License and Notices | `MIT` (`LICENSE`, Copyright 2026 Samuele Giampieri); `THIRD-PARTY-LICENSES.md` and `TRADEMARKS.md` present | `source-verified` |
| Posture | Reference-only defensive research; zero files executed, installed, built, or imported | `source-verified` |

## 3. Project architecture

RedAmon separates orchestration, scanning, persistence, and UI across dedicated Docker services (`docker-compose.yml`):

- **Agent service (`redamon-agent`, `agentic/`)**: FastAPI server (`agentic/api.py`) running a LangGraph `StateGraph(AgentState)` ReAct loop (`agentic/orchestrator.py:487-688`) with nodes `initialize`, `think`, `execute_tool`, `execute_plan`, `await_approval`, `process_approval`, `await_question`, `process_answer`, `await_tool_confirmation`, `process_tool_confirmation`, `deploy_fireteam`, `fireteam_collect`, `process_fireteam_confirmation`, and `generate_response`. Checkpointing defaults to `AsyncPostgresSaver` (`PERSISTENT_CHECKPOINTER: "true"`, `docker-compose.yml:918`).
- **Control plane (`recon-orchestrator`)**: Holds the real `/var/run/docker.sock` (`docker-compose.yml:507`) on isolated network `orchestrator-net` (`172.29.0.0/16`). Spawns per-user `kali-sandbox` containers (`recon_orchestrator/sandbox_manager.py`), ephemeral `recon` / `trufflehog-scanner` jobs, `codefix-sandbox`, and `supply-chain-analyzer`.
- **Docker broker (`redamon-docker-broker`)**: Proxies `/var/run/docker.sock` to a filtered socket on named volume `redamon_broker_socket:/var/run/broker` (`docker-compose.yml:430-489`), enforcing image/volume/network allowlists and ceilings (`BROKER_TOOL_MEM_BYTES=3g`, `BROKER_TOOL_PIDS=512`, `BROKER_MAX_CONTAINERS=48`).
- **Data stores**: PostgreSQL 16 (`redamon-postgres`, loopback `127.0.0.1:5432`) and Neo4j 5.26 Community (`redamon-neo4j`, loopback `127.0.0.1:7474` and `:7687`, APOC restricted to allowlisted procedures; `docker-compose.yml:88-96`).
- **Vulnerability stack and proxy**: Greenbone/GVM (`gvmd`, `gvm-ospd`), optional `capture-proxy` (`mitmdump` on loopback `127.0.0.1:8888`, `pentest-net` `172.28.0.0/16`), Next.js `webapp` (`:3000`), and optional `plugins` profile (`plugins-net` internal-only with `gateway_mode_ipv4: isolated`).

## 4. Implemented methodology

Assessments follow a phase-aware LangGraph workflow (`source-verified`):

1. **Scope and guardrails**: `agentic/orchestrator_helpers/hard_guardrail.py:1-55` applies a non-disableable domain check blocking government, military, education, and intergovernmental domains across Python and TypeScript mirrors. A soft LLM guardrail sits beside it (`agentic/api.py:272`).
2. **Planning and Fireteam delegation**: The main agent steps through informational, exploitation, and post-exploitation phases (`agentic/orchestrator.py:67-76`), optionally deploying parallel Fireteam specialist graphs (`fireteam_deploy_node`, `fireteam_collect_node`).
3. **Human approval safety**: `agentic/orchestrator.py:61-65` defines `_NO_ANSWER` so a fresh user message can never inadvertently satisfy an old checkpointed approval or tool-confirmation request.
4. **Specialized pipelines**: Dedicated modules cover CypherFix triage and code-fix (`agentic/cypherfix_triage/`, `agentic/cypherfix_codefix/`), code intelligence (`agentic/code_intel/`), and supply-chain analysis (`agentic/supply_chain_tools.py`).
5. **Auth and rate controls**: `agentic/llm_guard.py:1-35` enforces `X-Internal-Key` (`INTERNAL_API_KEY` or `SCANNER_API_KEY`) with token-bucket rate limits and rolling daily per-user call caps. Fail-closed master-key dependencies guard routes (mitigating GHSA-8whg-rvcr-r88r).

## 5. Source-level execution map

| Layer | File Path and Symbol | Key Behavior / Boundary |
|---|---|---|
| Orchestrator Graph | `agentic/orchestrator.py:487-688` (`AgentOrchestrator`) | LangGraph `StateGraph` with approval, question, tool-confirmation, and Fireteam edges |
| Agent FastAPI | `agentic/api.py:272,371,590,712-1800` | Guardrail, RoE parse, report summary, `/llm/*`, `/jev/*`, session stop routes with auth dependencies |
| Inbound LLM Guard | `agentic/llm_guard.py:1-45` (`require_internal_auth`) | Constant-time `X-Internal-Key` check plus rate/spend limits; paired with fail-closed master-key check |
| Hard Guardrail | `agentic/orchestrator_helpers/hard_guardrail.py:1-55` | Deterministic TLD/domain blocklist (`.gov`, `.gob`, `.gouv`, `.go.cc`, UN bodies) |
| Logging & Redaction | `agentic/logging_config.py:1-75` (`RedactingFilter`) | Per-run rotating logs under `/redamon-logs`; rewrites token shapes in message, args, and tracebacks |
| Sandbox Contract | `recon_orchestrator/sandbox_contract.py:495-526` | `CAP_ADD=("NET_ADMIN","NET_RAW")`, `SECURITY_OPT=("seccomp=unconfined",)`, default DNS `8.8.8.8`/`8.8.4.4` (`KALI_SANDBOX_DNS`) |
| Container Spawner | `recon_orchestrator/container_manager.py:1441-1504,2883-2941,5315-5324` | Spawns `recon` and `trufflehog` with `network_mode="host"`, `cap_add=["NET_RAW"]`, broker socket env |
| Compose Topology | `docker-compose.yml:430-525,824-960,1062-1115,1301-1360` | Defines `docker-broker`, `recon-orchestrator`, `agent`, `webapp`, `capture-proxy`, networks |
| Standalone MCP | `mcp/docker-compose.yml:1-55` | Development-only loopback compose exposing ports `8000,8002-8005,8013,4444` with bearer auth |

## 6. Execution surface analysis

- **Process and subprocess**: Ephemeral containers invoke external scanners (`nmap`, `masscan`, `nuclei`, `katana`, `httpx`, `trufflehog`, `wcvs`, `openvas`). Standalone `kali-sandbox` includes Metasploit progress and listener ports (`mcp/docker-compose.yml:36-42`).
- **Filesystem and temp artifacts**: Shared scratch mount `/tmp/redamon` passes through `docker-broker` as the default writable host prefix (`docker-compose.yml:446,480`). Agent logs write to `./logs:/redamon-logs:rw`, workspace files to `./agentic/agent-workspace:/workspace`, and CypherFix worktrees to named volumes `cypherfix-repos` and `cypherfix-work`.
- **Browser and HTTP**: Playwright MCP runs on port `8005` in standalone mode (`mcp/docker-compose.yml:40`). `capture-proxy` runs `mitmdump` with `read_only: true`, `cap_drop: [ALL]`, blocks `10.214.0.0/16` (`CAPTURE_BLOCKED_IPS`), and fails closed until `/spool/.capture-config.json` exists (`docker-compose.yml:1301-1350`).
- **DNS, network, egress, and proxy**: `kali-sandbox` pins `8.8.8.8`/`8.8.4.4` unless `KALI_SANDBOX_DNS` overrides it. `agent` sets `sysctls: net.ipv4.ip_forward: "0"` so attached sandboxes cannot route through it into `redamon-network` (`docker-compose.yml:924-927`), yet also adds `host.docker.internal:host-gateway`. `agent` (`${AGENT_PORT:-8090}:8080`) and `webapp` (`${WEBAPP_PORT:-3000}:3000`) publish on all interfaces unless restricted.
- **Container, mounts, and capabilities**: `recon-orchestrator` holds the real `/var/run/docker.sock`. `docker-broker` also mounts `/var/run/docker.sock` to serve the filtered socket. `gvm-ospd` runs `NET_ADMIN`, `NET_RAW`, `seccomp=unconfined`, and `apparmor=unconfined` (`docker-compose.yml:285-290`). `recon` and `trufflehog-scanner` run `network_mode="host"` (`recon_orchestrator/container_manager.py:1441,5315`).
- **Env, secrets, and credentials**: `webapp` defaults `AUTH_SECRET`, `INTERNAL_API_KEY`, and `SCANNER_API_KEY` to `changeme` if unset, `INTERNAL_KEY_ALLOWLIST_ENFORCE` defaults to `false`, and all five `RBAC_*_ENABLED` switches default to `false` (`docker-compose.yml:1096-1112`). `POSTGRES_PASSWORD` and `NEO4J_PASSWORD` fail compose interpolation when unset.
- **Database and persistence**: Neo4j stores graph nodes/edges; PostgreSQL stores RBAC, chat checkpoints, scan schedules, and optional ingested HTTP traffic (`CAPTURE_PROXY_FTS=false` default).
- **LLM provider and telemetry**: Supports OpenAI, Anthropic, Google, Bedrock, Tavily, and local Ollama (`agentic/requirements.txt`). Outbound feed refreshes `OSV_DB_AUTO_REFRESH=true` (8 ecosystems, 24h TTL) and `SCA_INTEL_AUTO_REFRESH=true` (`supplychainattack.org`, 24h TTL) run lazily on scan spawn (`docker-compose.yml:764-795`). `kb-refresh` stays off unless enabled (`docker-compose.yml:970-980`). `DOTNET_CLI_TELEMETRY_OPTOUT=1` is set in `agentic/Dockerfile:132`. No PostHog, Scarf, or Sentry SDK beacons appeared in checked `agentic/` or `recon_orchestrator/` files.

## 7. Observable forensic evidence

| Artifact | Producer / Path | Telemetry Source | Correlation Key | Gap |
|---|---|---|---|---|
| Per-run agent/triage/codefix logs | `agentic/logging_config.py` under `/redamon-logs` (`./logs`) | Host volume export | `route_key`, session ID, UTC time | Disabled/console-only if mount not writable; redacted tokens cannot be reversed |
| Neo4j graph state | `redamon-neo4j` (`neo4j_data`, `neo4j_logs`) | Graph export / Cypher dump | project ID, scan run | Mutable graph; overwritten or deleted by project cleanup |
| PostgreSQL checkpoints & RBAC | `redamon-postgres` (`AsyncPostgresSaver`) | DB dump | thread ID, `user_id`, timestamp | Binary serialized checkpoint blobs need offline decoding |
| Capture proxy spool/bodies | `capture_spool`, `capture_bodies` volumes | Volume snapshot | timestamp, flow ID | Disabled unless `capture` profile active |
| Docker lifecycle audit | `redamon-docker-broker` & host Docker daemon | Daemon/container audit log | container name, image, network | `json-file` logs rotate at `10m x 3` (`docker-compose.yml:21-25`) |
| External feed fetches | `OSV_DB_AUTO_REFRESH`, `SCA_INTEL_AUTO_REFRESH` | Firewall/DNS egress logs | GCS bucket / `supplychainattack.org` | Only triggers lazily during scan spawn |

## 8. Defensive investigation playbook

1. **Triage questions**: Which compose profiles ran (`capture`, `kb-refresh`, `plugins`, `tools`)? Were `AUTH_SECRET`, `INTERNAL_API_KEY`, and `SCANNER_API_KEY` rotated off `changeme`? Did `RBAC_*_ENABLED` remain `false`? Did any container escape `docker-broker` or use `network_mode="host"`?
2. **Evidence collection**: Preserve `./logs`, `docker inspect` JSON for all `redamon-*` containers (redacting env secrets), `docker-broker` logs, PostgreSQL/Neo4j dumps, and firewall/WAF logs before tearing down networks.
3. **Timeline reconstruction**: Correlate UTC timestamps across container start events, `redamon-logs` `projects/<pid>/agent/<key>/`, `cypherfix_triage` terminal telemetry lines (`agentic/cypherfix_triage/orchestrator.py:345`), and target access logs.
4. **Confidence tiers**: Code defaults (`CAP_ADD`, `INTERNAL_KEY_ALLOWLIST_ENFORCE=false`) are `source-verified`; README badge counts (`100+ tools`, `185,000+ rules`, `400+ models`) are `doc-claim` pending independent verification; target impact requires independent target logs.
5. **False positives and attribution limits**: RedAmon delegates scanning to standard binaries (`nmap`, `nuclei`, `httpx`, `openvas`). External probing alone cannot distinguish RedAmon from other orchestration stacks or manual operator runs.

## 9. Detection and correlation guidance

Never attribute traffic from a single header or User-Agent. Require at least three independent corroborated signals spanning distinct layers (high-level behavioral categories: network discovery, vulnerability scanning, and host container orchestration):

- **Target-side network and application**: Bursts mix discovery probes with OpenVAS template checks.
- **Operator-host container layer**: Simultaneous presence of `redamon-docker-broker`, `redamon-recon-orchestrator` (`172.29.0.0/16`), `redamon-neo4j`, `redamon-postgres`, `redamon-agent`, and ephemeral `network_mode="host"` scanner containers mounting `/var/run/broker/docker.sock` alongside `./logs` output trees and `cypherfix-work` volumes.
- **Egress**: Public DNS (`8.8.8.8`/`8.8.4.4`), LLM TLS, lazy OSV/`supplychainattack.org` pulls.
- **Blind spots**: Setting `KALI_SANDBOX_DNS=host` hides pinned resolver clues, disabling auto-refresh silences feed egress, and `10m x 3` log rotation evicts stdout rapidly.

## 10. Mitigation and hardening

- **Configuration and secrets**: Override `AUTH_SECRET`, `INTERNAL_API_KEY`, and `SCANNER_API_KEY` with unique random values (never `changeme`). Set `INTERNAL_KEY_ALLOWLIST_ENFORCE=true` and evaluate enabling `RBAC_*_ENABLED` flags for multi-user deployments.
- **Network and host isolation**: Bind `AGENT_PORT` and `WEBAPP_PORT` to `127.0.0.1` behind an authenticated TLS reverse proxy. Block `host.docker.internal`, RFC1918, and cloud metadata CIDRs on `pentest-net` and `codefix-net`. Keep `redamon-recon-orchestrator` unreachable from external interfaces.
- **Least privilege**: Evaluate whether `gvm-ospd` requires `apparmor=unconfined` and `seccomp=unconfined` in the target environment. Limit `DOCKER_BROKER_ALLOWED_RW_PREFIXES` strictly to `/tmp/redamon`. Monitor `docker-broker` allowlists and disable `OSV_DB_AUTO_REFRESH` / `SCA_INTEL_AUTO_REFRESH` in air-gapped networks.
- **Logging and containment**: Forward Docker and `/redamon-logs` logs off-host to overcome `10m x 3` rotation. Use `POST /emergency-stop-all` (master-key protected, `agentic/api.py:1624`) or stop `recon-orchestrator` and `docker-broker` during containment. Tightening RBAC and `INTERNAL_KEY_ALLOWLIST_ENFORCE` requires staging validation to avoid breaking scanner callbacks.

## 11. Six-stage Blue Team integration

1. **Forensic**: Freeze `./logs`, DB dumps, Docker inspect JSON, and target WAF/proxy logs in UTC before tearing down any ephemeral sandbox.
2. **Reporting**: Separate confirmed target impacts from Neo4j hypotheses.
3. **Plan**: File manual tickets covering secret rotation, loopback binding, RBAC rollout, egress controls, and target patches.
4. **Heal (strictly operator-led manual)**: Operators manually revise `.env`, compose overrides, firewall policies, and application code under formal change control. Konoha Blue Mode never executes unattended fixes, runs remote patching commands, or modifies production hosts directly.
5. **Post-Forensic**: Pull fresh container logs.
6. **Post-Reporting**: Close findings after verifying outcomes, documenting epistemic labels, and noting any rotated credentials or log-rotation gaps.

## 12. Konoha capability mapping

| Blue-Team Activity | Real Konoha MCP Tools (`src/mcp_tool_manifest.json`) | Limits and Operator-Supplied Inputs |
|---|---|---|
| Inspect exported `/redamon-logs`, compose overrides, or JSON dumps | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Text/JSON workspace files only; no direct Neo4j/Postgres query connector |
| Verify claimed findings in target source | `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Local indexed repositories only |
| Static security/secret checks and final gates | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static analysis and Vault metadata only |
| Check CVE/advisory claims (e.g., GHSA-8whg-rvcr-r88r) | `web_search` | Public metadata only; does not validate runtime state |
| Docker socket monitoring, SIEM, WAF, Neo4j/Postgres audit | None (unsupported) | **Gap**: No Konoha daemon or collector exists. Operators must export logs and DB snapshots |

Reused Akatsuki references: `blue-team/six-stage-blue-team-lifecycle.md`, `blue-team/agent-execution-surface-defense.md`, `blue-team/config-hardening.md`, `blue-team/secret-leakage-audit.md`, `blue-team/cve-applicability-analysis.md`.

## 13. Limitations and unknowns

- **Source coverage gaps**: `services/docker_broker/broker.py`, `webapp/src/`, `recon/`, `plugins/`, and `redamon.sh` were not fully read line-by-line; exact broker request-filtering edge cases and plugin-runner isolation details remain partially `unknown`.
- **Unverified runtime behavior**: Container startup, APOC enforcement, GVM feed sync, and `no-new-privileges` interactions noted in compose comments were not executed under static-only inspection.
- **Unchecked claims**: README marketing totals (`100+` tools, `185,000+` rules, `400+` models) remain `doc-claim` items.

## 14. References

- `VERSION:1`: [VERSION#L1](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/VERSION#L1)
- `LICENSE:1-21`: [LICENSE#L1-L21](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/LICENSE#L1-L21)
- `docker-compose.yml:21-110`: [docker-compose.yml#L21-L110](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/docker-compose.yml#L21-L110)
- `docker-compose.yml:278-295`: [docker-compose.yml#L278-L295](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/docker-compose.yml#L278-L295)
- `docker-compose.yml:424-510`: [docker-compose.yml#L424-L510](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/docker-compose.yml#L424-L510)
- `docker-compose.yml:764-795`: [docker-compose.yml#L764-L795](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/docker-compose.yml#L764-L795)
- `docker-compose.yml:824-960`: [docker-compose.yml#L824-L960](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/docker-compose.yml#L824-L960)
- `docker-compose.yml:1062-1115`: [docker-compose.yml#L1062-L1115](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/docker-compose.yml#L1062-L1115)
- `docker-compose.yml:1301-1356`: [docker-compose.yml#L1301-L1356](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/docker-compose.yml#L1301-L1356)
- `docker-compose.yml:1515-1563`: [docker-compose.yml#L1515-L1563](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/docker-compose.yml#L1515-L1563)
- `agentic/orchestrator.py:487-688`: [orchestrator.py#L487-L688](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/agentic/orchestrator.py#L487-L688)
- `agentic/api.py:272`: [api.py#L272](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/agentic/api.py#L272)
- `agentic/llm_guard.py:1-45`: [llm_guard.py#L1-L45](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/agentic/llm_guard.py#L1-L45)
- `agentic/logging_config.py:1-75`: [logging_config.py#L1-L75](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/agentic/logging_config.py#L1-L75)
- `agentic/orchestrator_helpers/hard_guardrail.py:1-55`: [hard_guardrail.py#L1-L55](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/agentic/orchestrator_helpers/hard_guardrail.py#L1-L55)
- `recon_orchestrator/sandbox_contract.py:495-526`: [sandbox_contract.py#L495-L526](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/recon_orchestrator/sandbox_contract.py#L495-L526)
- `recon_orchestrator/container_manager.py:1441-1504`: [container_manager.py#L1441-L1504](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/recon_orchestrator/container_manager.py#L1441-L1504)
- `mcp/docker-compose.yml:1-55`: [mcp/docker-compose.yml#L1-L55](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/mcp/docker-compose.yml#L1-L55)
- Official docs: [README.md](https://github.com/samugit83/redamon/blob/c0dc5f833dc84e791175e0072c5b0001efd95eb7/README.md) (deployment overview and badges)
