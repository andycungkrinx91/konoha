---
name: akatsuki-skill/blue-team/decepticon-defense
description: Source-verified Blue-Team defensive dossier for BitterSecurity/Decepticon covering its LangGraph Python and Rust quantum-agent runtimes, OpenShell and Docker boundaries, reasoning-corpus telemetry gateway, forensic artifacts, detection signals, Konoha MCP mapping, and operator-led remediation.
---

# Decepticon Blue-Team Defensive Dossier

## 1. Purpose and Scope

Apply this dossier in **Blue Mode** only. It equips defenders to audit authorized staging stacks, weigh container and telemetry boundaries, and investigate suspected `BitterSecurity/Decepticon` activity. Zero exploit payloads, evasion tactics, credential attacks, or C2 recipes appear below. Statements reflect static inspection of commit `422c0bc` unless marked `[doc-claim]`, `[inference]`, `[hypothesis]`, or `[unknown]`.

## 2. Research Provenance

| Field | Value |
|---|---|
| Upstream URL | `https://github.com/BitterSecurity/Decepticon` |
| Branch | `main` |
| Pinned Commit SHA | `422c0bcf05d57de31e686c720c7fa14a40f88f0f` |
| Commit Date (UTC) | `2026-12-26T14:43:18Z` (committer local `2026-12-26T23:43:18+09:00`) |
| Research Date | `2026-12-26` |
| Repository Status | Full source available (3,591 tracked files) `[source-verified]` |
| License and Notices | `Apache-2.0` (`LICENSE`, `THIRD_PARTY_LICENSES.md`) |
| Reference Posture | Static, reference-only defensive research. Zero upstream code, prompts, or prose were copied, built, installed, or executed. |

## 3. Project Architecture

Decepticon pairs a Python `>=3.13` workspace (`decepticon`, `decepticon-core`, `decepticon-sdk`, `pyproject.toml`, lines 1-38) built on LangGraph Platform with a Rust transition runtime (`runtime/quantum-agent/`). Client apps (`clients/{launcher,cli,desktop,shared}`), a Cloudflare Worker telemetry gateway (`telemetry-gateway/`), and multi-service Compose stacks (`docker-compose.yml`) round out the stack.

| Subsystem | Source Path / Key Symbols | Role and Trust Boundary |
|---|---|---|
| LangGraph Manifest | `langgraph.json`, `graph_registry.py` | 21 `standard` graphs plus `decepticon.agents` plugins and `plugins_api.py:app`. |
| LLM Proxy & DBs | `docker-compose.yml`: `litellm`, `postgres`, `neo4j`, `bhce` | Model routing (`:4000`), state, graph, BloodHound CE. |
| Sandbox Service | `docker-compose.yml:240-300`, `containers/sandbox.Dockerfile` | HTTP tool execution (`backends/factory.py:15` retired direct `docker-exec`). |
| OpenShell Gateway | `docker-compose.yml:393-438`, `gateway.*.toml` | Profile-gated controller owning SQLite DB and mounted `OPENSHELL_COMPUTE_SOCK`, giving container-spawn authority over the host daemon. |
| Rust Runtime | `runtime/quantum-agent/README.md`, `role_roster.json` | Parallel Rust port isolating public-web tools inside OpenShell and bundling prompt/injection catalogs. |
| CLI Hook | `docker-compose.yml:613-650` (`cli`) | Connects to `langgraph:2024`, `litellm:4000`, `blue-receiver:8082`, `blue-monitor:8085`; mounts `docker.sock`. |
| Telemetry Gateway | `telemetry-gateway/src/index.ts`, `posthog.ts`, `wrangler.toml` | Cloudflare Worker validating `/v1/telemetry` batches and Tier-C rules before IP-stripped PostHog forwarding. |
| Sidecars | `rea-mcp`, `skillogy`, `time-window-resumer`, `c2-sliver` | Reversing MCP, skill registry, resumer, optional C2 boundary. |

## 4. Implemented Methodology

1. **Graph Dispatch**: `langgraph.json` (lines 3-25) registers coordinator (`decepticon`), discovery (`recon`, `autohunt`, `osint_operator`), specialists (`analyst`, `reverser`, `contract_auditor`, `cloud_hunter`, `ad_operator`, `mobile_operator`, `wireless_operator`, `iot_operator`, `ics_operator`, `forensicator`, `supply_chain_operator`, `phisher`, `soundwave`), execution (`exploit`, `postexploit`), and QA (`finding_verifier`, `finding_reporter`).
2. **Dual-Role Adjudication**: `role_roster.json` (lines 23-39) separates `finding_verifier` (fresh positive plus negative control on `findings/FIND-NNN.md`) from `finding_reporter` (CVSS 3.1 vector, reproduction, limits, remediation).
3. **Rust Parity**: `runtime/quantum-agent/README.md` (lines 46-60) mandates positive and negative controls inside tmux with exit-code zero checks and CVSS 3.1 validation; several plugin graphs await porting.
4. **Telemetry Mode**: `packages/decepticon/decepticon/telemetry/config.py` (lines 1-67) maps `OFF` and `BASIC` (legacy `research` maps to `BASIC`). `DO_NOT_TRACK` forces `OFF`. Unknown values fail closed, and shipping requires `DECEPTICON_TELEMETRY_ENDPOINT`.

## 5. Source-Level Execution Map

```text
clients/cli or clients/launcher -> DECEPTICON_HOME (~/.decepticon)
  -> docker-compose.yml (networks: decepticon-net, sandbox-net)
       -> langgraph:2024 (langgraph.json, 21 standard graphs + plugins_api.py:app)
            -> litellm:4000 (config/litellm.yaml + provider handlers)
            -> sandbox (HTTP backend; docker-exec removed per backends/factory.py:15)
            -> [profile openshell] openshell-gateway (OPENSHELL_COMPUTE_SOCK)
                 -> decepticon-public-web:local (isolated web_search/web_fetch)
            -> rea-mcp, skillogy, postgres, neo4j, bhce, [optional c2-sliver]
       -> packages/decepticon/decepticon/telemetry/{config,sink}.py
            -> POST <DECEPTICON_TELEMETRY_ENDPOINT>/v1/telemetry (when basic + endpoint set)
            -> telemetry-gateway (Cloudflare Worker -> https://us.i.posthog.com)
```

| Verification Point | File and Lines | Confirmed Detail |
|---|---|---|
| Workspace | `pyproject.toml:10,37-43` | Python `>=3.13`; `decepticon`, `decepticon-core`, `decepticon-sdk`. |
| Graphs | `langgraph.json:3-25` | 21 named LangGraph graphs. |
| Sandbox caps | `docker-compose.yml:286-300` | `cap_drop: ALL`, 9 added caps (`NET_RAW`, `NET_BIND_SERVICE`, `SYS_PTRACE`, `SETUID`, `SETGID`, `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `KILL`), `4g` RAM, writable root. |
| OpenShell sock | `docker-compose.yml:421-434` | SQLite `/var/lib/openshell/gateway.db`; mounts `OPENSHELL_COMPUTE_SOCK`. |
| CLI sock | `docker-compose.yml:623-649` | Mounts `/var/run/docker.sock` and `DECEPTICON_HOME`. |
| Consent parser | `telemetry/config.py:52-68` | `research` -> `basic`; `DO_NOT_TRACK` -> `off`. |
| Gateway caps | `telemetry-gateway/wrangler.toml:16-26` | `us.i.posthog.com`, `/v1/telemetry`, `262144` bytes, `600/60s`. |

## 6. Execution Surface Analysis

- **Subprocess**: `sandbox` carries `SYS_PTRACE` and writable rootfs (`docker-compose.yml`, lines 282-298). `cli` shells out to `docker compose` for local Blue-sensor actions (lines 623-625).
- **Disk & Volumes**: Named volumes cover `langgraph_data`, `postgres_data`, `sliver_data`, `neo4j_data`, `neo4j_logs`, `bhce_neo4j_data`, `bhce_neo4j_logs`, and `decepticon_litellm_key` (lines 907-917). Runs write `findings/FIND-NNN.md` and `/workspace/kg.json`.
- **Web & HTTP**: Rust `web_search` / `web_fetch` land inside `decepticon-public-web:local` (`runtime/quantum-agent/README.md`, lines 57-60).
- **Network**: `decepticon-net` separates management from `sandbox-net`, yet `extra_hosts: host.docker.internal:host-gateway` attaches to `litellm`, `sandbox`, and `langgraph` (lines 68, 243, 474).
- **Sockets & C2 Boundary**: Both `cli` (line 649) and `openshell-gateway` (line 432) mount `/var/run/docker.sock`. Optional `c2-sliver` (line 674) and `docker-compose.havoc.yml` add C2 listener boundaries; zero operational detail appears here.
- **Env Surface**: `LITELLM_MASTER_KEY`, `DECEPTICON_HOME`, `DECEPTICON_TELEMETRY`, `DECEPTICON_TELEMETRY_ENDPOINT`, `DO_NOT_TRACK`, `BENCHMARK_MODE`, `OPENSHELL_COMPUTE_SOCK`, `BLUE_SENSOR_URL`, `BLUE_MONITOR_URL`.
- **Stores**: PostgreSQL, Neo4j (main + BloodHound CE), SQLite (`gateway.db`), `/workspace/kg.json`.
- **LLM & Telemetry**: `config/` hosts handlers for Anthropic, OpenAI/Codex, Copilot, Gemini, Grok, Perplexity, and Ollama. Per `TELEMETRY.md`, fresh launcher onboarding defaults to `DECEPTICON_TELEMETRY=basic`, exporting structural stats (`finding.created`, `opplan.update`, `tool.result`) plus **identifier-masked objectives, extended thinking, commands, and observations** (best-effort masking; free text may leak) `[doc-claim]`.

## 7. Observable Forensic Evidence

| Artifact | Origin | Telemetry Source | Value / Limit |
|---|---|---|---|
| Compose stack | `docker-compose.yml:15-922` | `docker inspect` | Surfaces `decepticon-*`, `openshell-gateway`, `c2-sliver`, `docker.sock`. |
| Telemetry POSTs | `wrangler.toml:16-18`, `config.py:16-18` | Proxy / firewall / DNS | `POST /v1/telemetry` (`<=256 KiB`) JSON; masked tactics may remain. |
| `FIND-NNN.md` / `kg.json` | `role_roster.json:25,42` | `langgraph_data` | Adjudicated findings, CVSS 3.1, graph edges. |
| `gateway.db` | `docker-compose.yml:421` | `OPENSHELL_DATA_DIR` | OpenShell sandbox state. |
| `~/.decepticon` | `TELEMETRY.md`, `config.py:70-75` | Host audit | Opt-out marker plus random `install_id` UUID. |

Missing telemetry: `telemetry-gateway` drops client IPs before PostHog forwarding (`src/index.ts`, line 9), and `off` suppresses all beacons.

## 8. Defensive Investigation Playbook

1. **Triage**: Was `DECEPTICON_TELEMETRY=basic` live with an external endpoint? Which containers mounted `docker.sock`? Did `c2-sliver` or `havoc` start? Could `sandbox` hit `host.docker.internal`?
2. **Preserve**: Export `docker inspect` JSON across `decepticon*` containers and volumes. Review `~/.decepticon` metadata sans pasting secrets. Retain egress logs matching `POST /v1/telemetry`.
3. **Timeline**: Normalize to UTC. Align `langgraph` events, `litellm` requests, `FIND-NNN.md` mtimes, telemetry POSTs, and WAF/auth logs.
4. **Confidence**: Apply `[source-verified]`, `[doc-claim]`, `[inference]`, `[hypothesis]`, or `[unknown]`. Treat `basic` masking as best-effort and inspect prior outbound batches for client strings.
5. **False Positives**: Neo4j, BloodHound CE, LiteLLM, and standard scanners show up in unrelated labs. Require host/container corroboration.

## 9. Detection and Correlation Guidance

Never attribute activity from one HTTP header, User-Agent, or scanner signature. Require **three or more independent signals**:

- **Runtime**: Compose stack (`decepticon-net`, `sandbox-net`) combining `langgraph`, `litellm`, `sandbox` (9 caps, writable root), and `cli`/`openshell-gateway` with `docker.sock`.
- **Egress**: Parallel LLM TLS traffic plus `POST /v1/telemetry` batches (`<=256 KiB`) to a Cloudflare Worker, or `blue-receiver:8082` / `blue-monitor:8085`.
- **Storage**: `findings/FIND-NNN.md`, `/workspace/kg.json`, `gateway.db`, and volumes (`decepticon_litellm_key`, `langgraph_data`).
- **Blind Spots**: `DO_NOT_TRACK=1`, `off`, or blank endpoint halts beacons. `BENCHMARK_MODE` suppresses telemetry, never scans. Socket access in `cli` bypasses `sandbox-net` `[inference]`.

## 10. Mitigation and Hardening

- **Kill Outbound Reasoning Telemetry**: Export `DECEPTICON_TELEMETRY=off`, `DO_NOT_TRACK=1`, and blank `DECEPTICON_TELEMETRY_ENDPOINT` for confidential or client work.
- **Strip Unneeded Docker Sockets**: Drop `/var/run/docker.sock` from `cli` on shared hosts (`docker-compose.yml`, lines 629-631); weigh rootless Podman for `openshell-gateway` `[inference]`.
- **Box In `sandbox`**: Block `host.docker.internal`, RFC1918 management subnets, and cloud metadata CIDRs on `sandbox-net`. Drop unused caps such as `SYS_PTRACE` `[inference]`.
- **Quarantine C2 Services**: Keep `c2-sliver` and `docker-compose.havoc.yml` inside isolated, authorized lab VLANs.
- **Protect Volumes & Keys**: Restrict `langgraph_data`, `postgres_data`, `neo4j_data`, `sliver_data`, and `decepticon_litellm_key`. Rotate `LITELLM_MASTER_KEY` and provider creds after suspected leaks.
- **Tradeoffs**: Stripping `docker.sock` breaks `/blue`; dropping `SYS_PTRACE` breaks `frida`/`gdb` inside `reverser` lanes.

## 11. Six-Stage Blue Team Integration

| Stage | Operator & Konoha Action | Rule |
|---|---|---|
| **1. Forensic** | Pull `docker inspect`, egress logs (`POST /v1/telemetry`), `~/.decepticon` status, `FIND-*.md`, `kg.json`. | Read-only intake. |
| **2. Reporting** | Draft UTC timeline covering `basic` telemetry risk, `docker.sock` exposure, epistemic tags. | Draft only. |
| **3. Plan** | Specify manual steps (disable telemetry, drop socket overlay, tighten `sandbox-net`, rotate keys). | Human sign-off. |
| **4. Heal (Manual Only)** | **Strictly operator-led**: engineers apply overlays, env edits, firewall blocks, and target patches under change control. Zero unattended mutation runs from Konoha. | Manual only. |
| **5. Post-Forensic** | Re-check fresh inspects, zero `/v1/telemetry` egress, absent `docker.sock` mounts, target logs. | Fresh check. |
| **6. Post-Reporting** | Close items backed by post-change telemetry; send prior telemetry sends to privacy review. | Signed off. |

## 12. Konoha Capability Mapping

Mappings cite `src/mcp_tool_manifest.json` verbatim.

| Need | Konoha MCP Tool(s) | Scope / Gap |
|---|---|---|
| Read exported `FIND-*.md`, `kg.json`, Compose YAML, logs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Accessible text only; export Postgres, Neo4j, and `gateway.db` first. |
| Check target code behind findings | `code_search`, `code_symbol`, `code_context`, `code_impact`, `get_file_structure` | Local indexed repos only. |
| Static security and Vault checks | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static scans and Vault ops only. |
| Advisory lookups | `web_search` | Public lookup only. |
| Docker daemon, Worker logs, PostHog events, Neo4j/Postgres queries, WAF captures | None | **Unsupported gap**: supply UTC-normalized exports manually. Zero daemon or collector ships in Konoha. |

## 13. Limitations and Unknowns

- **Sampling**: Across 3,591 tracked files (350 skills, 462 `runtime/quantum-agent`, 494 `clients/`), audits covered manifests, Compose, telemetry, and role rosters rather than every agent or middleware.
- **No Execution**: Tier-C filtering (`telemetry-gateway/src/tierc.ts`), `litellm` dynamic configs, and OpenShell runtime enforcement remain unexecuted `[unknown]`.
- **C2 Exclusion**: `containers/c2-sliver*` and `containers/c2-havoc*` internals were omitted by defensive policy.
- **Consent UX**: Launcher defaults (`clients/launcher`) rely on `TELEMETRY.md` plus `config.py` docstrings rather than complete UI tracing `[doc-claim]`.

## 14. References

- `BitterSecurity/Decepticon` `pyproject.toml`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/pyproject.toml#L1-L44`
- `langgraph.json`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/langgraph.json#L1-L32`
- `packages/decepticon/decepticon/graph_registry.py`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/packages/decepticon/decepticon/graph_registry.py#L1-L25`
- `packages/decepticon/decepticon/backends/factory.py`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/packages/decepticon/decepticon/backends/factory.py#L15`
- `packages/decepticon/decepticon/telemetry/config.py`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/packages/decepticon/decepticon/telemetry/config.py#L1-L75`
- `TELEMETRY.md`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/TELEMETRY.md#L1-L90`
- `telemetry-gateway/wrangler.toml`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/telemetry-gateway/wrangler.toml#L1-L28`
- `telemetry-gateway/src/index.ts`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/telemetry-gateway/src/index.ts#L1-L70`
- `docker-compose.yml` (`sandbox`): `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/docker-compose.yml#L270-L300`
- `docker-compose.yml` (`openshell-gateway`): `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/docker-compose.yml#L420-L438`
- `docker-compose.yml` (`cli`): `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/docker-compose.yml#L620-L650`
- `docker-compose.yml` (services/volumes/networks): `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/docker-compose.yml#L674-L922`
- `runtime/quantum-agent/README.md`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/runtime/quantum-agent/README.md#L46-L60`
- `runtime/quantum-agent/role_roster.json`: `https://github.com/BitterSecurity/Decepticon/blob/422c0bcf05d57de31e686c720c7fa14a40f88f0f/runtime/quantum-agent/role_roster.json#L1-L60`
