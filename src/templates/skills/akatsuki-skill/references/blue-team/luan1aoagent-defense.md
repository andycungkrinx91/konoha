---
name: akatsuki-skill/blue-team/luan1aoagent-defense
description: Source-verified Blue-Team defensive dossier for SanMuzZzZz/LuaN1aoAgent covering its v2 TypeScript Planner-Executor-Observer runtime, L2 task-bridge isolation, gateway-tun and scope DNS controls, forensic stores, detection guidance, Konoha MCP mapping, and operator-led remediation.
---

# LuaN1aoAgent Blue-Team Defensive Dossier

## 1. Purpose and Scope

Use this dossier in **Blue Mode** only. It supports container-boundary audits, authorized staging reviews, and forensic triage for `SanMuzZzZz/LuaN1aoAgent` v2. Zero exploit payloads, evasion recipes, or offensive instructions appear below. Every claim reflects static inspection of commit `78c1d38` unless labeled `[doc-claim]`, `[inference]`, `[hypothesis]`, or `[unknown]`.

## 2. Research Provenance

| Field | Value |
|---|---|
| Upstream URL | `https://github.com/SanMuzZzZz/LuaN1aoAgent` |
| Branch | `main` |
| Pinned Commit SHA | `78c1d38948c77788a89a8a49923bd200d0c6789c` |
| Commit Date (UTC) | `2026-12-04T08:30:43Z` |
| Research Date | `2026-12-26` |
| Repository Status | Full source available (220 tracked files) `[source-verified]` |
| License and Notices | `AGPL-3.0-only` (`package.json`, `LICENSE`) |
| Reference Posture | Static, reference-only defensive research. Zero upstream code, prompts, or prose were copied, built, installed, or executed. |

## 3. Project Architecture

LuaN1aoAgent v2 (`luaniao-security-agent` `2.0.0`, `package.json`) replaces the Python v1 runtime with a TypeScript architecture built atop `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`, wired to Go `traffic-proxy`, `gateway-tun`, and `socks-connector` binaries, Python capture and DNS services, and a React/Vite web UI. Three roles split work: Planner, Executor, and Observer. Observer runs in two separate modes, Supervisor and Projector.

| Subsystem | Source Path / Key Symbols | Role and Trust Boundary |
|---|---|---|
| CLI | `src/cli.ts:run` | Bootstraps runtime; requires Docker for `--proxy`. |
| Role Sessions | `src/agents.ts:createPlannerAgentSession`, `createExecutorAgentSession`, `observerToolsForMode` | Spawns independent Pi sessions across Planner, Executor, Supervisor, and Projector so hidden model history stays isolated between roles. |
| Executor Container | `src/executor-sandbox-docker.ts:createDockerRunArgs`, `executor-image/Dockerfile` | Read-only Debian sandbox (`1000:1000`, `cap-drop ALL`, `4g` RAM, `2` CPUs) running `luanniao-exec-*`. |
| Network Bridge | `src/connectivity/network-sandbox-manager.ts:gatewaySpec` | Unaddressed L2 bridge (`inhibit_ipv4=true`) plus `luanniao-gateway-*`. |
| Scope DNS | `network-image/scope_dns.py` | RCODE `5` outside scope; TTL clamped `1..300s`. |
| Egress Broker | `src/connectivity/host-egress-broker.ts` (`BROKER_MAGIC`, `BROKER_PORT_BASE`) | Authenticated `LNDB1` TCP relay binding host ports `47610..48109` (below the macOS ephemeral range). |
| Traffic Proxy | `traffic-proxy/main.go` | Go MITM proxy (`127.0.0.1:8080`), Unix socket, ECDSA CA. |
| Stores & Web UI | `src/stores/execution-log.ts`, `graph-store.ts`, `web-server.ts`, `web-security.ts` | SQLite WAL (`state.sqlite`), JSONL mirrors, and role-gated viewer (`analyst` capabilities). |

## 4. Implemented Methodology

1. **Scope First**: `src/cli.ts` (lines 77-81) accepts explicit scope or invokes `inferScopeFromGoal`. `scope_submit` ends extraction (`src/agents.ts`, line 281). Gateways refuse to start before scope exists (`network-sandbox-manager.ts`, lines 383-386).
2. **Budgets & Repairs**: `src/controller.ts` sets `maxTurns: 12` default, `10` min, and `2` repair tries (lines 153-160). Mutating active tasks triggers `ActiveTaskMutationError`; premature stops raise `IncompletePlannerTerminalDecisionError`.
3. **Containerized Execution**: Executors attach to `luanniao-task-*` bridges pointing DNS at the Gateway. `browser_render` (`src/tools/browser-tools.ts`) drives headless Chromium and warns that dialogs or console logs fail to prove impact absent DOM mutation.
4. **Graph Projection**: `observerRole` (`src/agents.ts`, line 345) runs `supervisor` control checks or `projector` updates into `SQLiteGraphStore`. README lists terminating tools `planner_submit`, `task_result_submit`, `control_submit`, and `graph_delta_submit` `[doc-claim]`.
5. **L2 Bridge Fix (`78c1d389`)**: Replacing Docker `--internal` with `inhibit_ipv4=true`, `enable_ip_masquerade=false`, and `enable_icc=true` stops Linux/WSL2 `br_netfilter` from dropping routed Gateway frames (`network-sandbox-manager.ts`, lines 912-922).

## 5. Source-Level Execution Map

```text
src/cli.ts:run
  -> loadLocalEnvFile -> parseCliOptions -> bootstrapAgentRuntime
  -> [if --proxy] assert EXECUTOR_SANDBOX_MODE === "docker"
  -> normalizeScope / inferScopeFromGoal -> scope_submit
  -> controller (src/controller.ts)
       -> src/agents.ts:createPlannerAgentSession
       -> src/agents.ts:createExecutorAgentSession
            -> src/executor-sandbox-docker.ts:createDockerRunArgs (luanniao-exec-*)
            -> src/tools/browser-tools.ts:browser_render (headless Chromium)
       -> src/connectivity/network-sandbox-manager.ts
            -> luanniao-net-* (control) + luanniao-task-* (L2 bridge, inhibit_ipv4=true)
            -> luanniao-gateway-* (gateway-tun, mitmproxy 12.2.1, chisel 1.10.1, scope_dns.py)
            -> src/connectivity/host-egress-broker.ts (LNDB1, ports 47610..48109)
       -> src/agents.ts:observerToolsForMode (supervisor / projector)
       -> src/stores/execution-log.ts (state.sqlite WAL) + graph-store.ts
```

| Verification Point | File and Lines | Confirmed Detail |
|---|---|---|
| Proxy gate | `src/cli.ts:58-60` | `--proxy` fails outside `docker` mode. |
| Turn budgets | `src/controller.ts:153-160` | `maxTurns` 12 default / 10 min; 2 repairs. |
| Executor profile | `src/executor-sandbox-docker.ts:145-158,736-739` | `1000:1000`, `cap-drop ALL`, `no-new-privileges`, `read-only`, `pids-limit 512`, `4g` RAM, `2` CPUs. |
| Gateway caps | `src/connectivity/network-sandbox-manager.ts:399-418` | `host.docker.internal`, `/dev/net/tun`, `NET_ADMIN`, `SETUID`, `SETGID`, `CHOWN`, `DAC_OVERRIDE`, `1g` RAM, `1` CPU. |
| Bridge flags | `src/connectivity/network-sandbox-manager.ts:912-922` | `inhibit_ipv4=true`, `enable_ip_masquerade=false`, `enable_icc=true`. |
| Broker pool | `src/connectivity/host-egress-broker.ts:4,14-15` | Magic `LNDB1`, port base `47610`, pool `500`. |
| Traffic proxy | `traffic-proxy/main.go:28-36` | `127.0.0.1:8080`, `quota=1GiB`, `capture=1MiB`, `header=64KiB`, `exchange-cap=100000`. |

## 6. Execution Surface Analysis

- **Process & Binaries**: Executor image (`executor-image/Dockerfile`, lines 6-39) packs `chromium`, `curl`, `wget`, `nmap`, `nc`, `git`, `node`, `python3`, `imagemagick`, `tesseract-ocr`, `openssh-client`, `sshpass`, `iptables`, and `iproute2` under UID `1000`. `network-image/Dockerfile` adds `mitmproxy==12.2.1`, `httpx==0.28.1`, SHA-256-checked `chisel` `1.10.1`, `gateway-tun`, and `socks-connector` with system UIDs `mitm` (101) and `relay` (102).
- **Filesystem & Temp**: Workspace binds to `/workspace`. `/tmp` uses executable tmpfs (`rw,exec,nosuid,nodev,size=512m`), while CA certs sit read-only at `/etc/luanniao/traffic-proxy-ca.crt`. Gateways mount `<runtimeDir>/traffic/flows/<task>`, `<runtimeDir>/traffic/ca`, and `/run` tmpfs (`64m`).
- **Browser & HTTP**: Headless Chromium trusts injected CA env vars (`SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, `src/executor-sandbox-docker.ts`, lines 189-192).
- **DNS & Egress**: `ScopeDnsProxy` refuses unmatched DNS (RCODE `5`) unless `allow_unmatched` is enabled (`network-image/scope_dns.py`, lines 48-50). Target traffic flows via `LNDB1` host broker (`LUANNIAO_DIRECT_BROKER_TOKEN`, `LUANNIAO_LOCAL_DIRECT_DENY_PORTS`).
- **Container Caps**: Executors enforce zero added caps (`CapAdd=[]`, `ReadonlyRootfs=true`, `Privileged=false`). Gateways carry `NET_ADMIN`, `SETUID`, `SETGID`, `CHOWN`, `DAC_OVERRIDE`, `/dev/net/tun`, `host.docker.internal:host-gateway`, and `net.ipv4.ip_forward=1`.
- **Env & Secrets**: `buildContainerEnvironment` strips host env vars from Executors, leaving `PATH`, `HOME`, `TMPDIR`, `LANG`, and CA paths. Gateways get broker token, authorized CIDRs, and domain lists.
- **Persistence**: `ExecutionLog` writes `state.sqlite` (`WAL` mode) plus JSONL mirrors (`src/stores/execution-log.ts`, lines 29-35).
- **LLM & Telemetry**: Model routing stays on the host (`src/llm-config.ts`). Zero PostHog, Scarf, Sentry, or OTel exporters appeared inside `src/`.

## 7. Observable Forensic Evidence

| Artifact | Origin | Telemetry Source | Forensic Note |
|---|---|---|---|
| `luanniao.*` labels | `src/executor-sandbox-docker.ts:140-144` | `docker inspect` | Exposes `managed`, `role`, `runtime_dir`, `run_ref`, `task_ref`. |
| Names | `network-sandbox-manager.ts:128-130,371-376` | Docker events | `luanniao-exec-*`, `luanniao-gateway-*`, `luanniao-task-*`. |
| `state.sqlite` | `src/stores/execution-log.ts:29-35` | `<runtimeDir>` | Event timeline, epochs, roles, JSONL mirror, and artifact refs persisted in SQLite WAL mode. |
| Flow captures | `traffic-proxy/ca.go` | `traffic/flows/` | HTTP exchanges plus ECDSA CA. |
| `LNDB1` broker | `host-egress-broker.ts:4,14-15` | Socket logs | Gateway-to-host relay traffic across `47610..48109`. |
| `--jsonl` stdout | `src/cli.ts:85-92` | CI transcript | `runtimeDir`, `resumed`, `userGoal`, `scopeSummary`. |

Missing telemetry: deleting `<runtimeDir>` without host firewall capture discards full causal history `[inference]`.

## 8. Defensive Investigation Playbook

1. **Triage**: Did runs require `EXECUTOR_SANDBOX_MODE=docker`? Check `LUANNIAO_AUTHORIZED_CIDRS`, `LUANNIAO_AUTHORIZED_DOMAINS`, and `allow_unmatched`.
2. **Preserve**: Capture `docker inspect` before reaping. Snapshot `<runtimeDir>` read-only (`state.sqlite` with `-wal`/`-shm`, JSONL, `traffic/flows/`, `traffic/ca/`). Record sockets on `47610..48109`.
3. **Timeline**: Convert timestamps to UTC. Join `run_ref`, `task_id`, `epoch_id`, and `event:<uuid>` with Gateway flows and target reverse-proxy logs.
4. **Confidence**: Tag claims `[source-verified]`, `[doc-claim]`, `[inference]`, `[hypothesis]`, or `[unknown]`. Treat graph vuln nodes as unconfirmed until verified in target code and live logs.
5. **False Positives**: Generic utilities (`chromium`, `nmap`, `curl`, `python3`) appear everywhere. Target HTTP logs alone never identify LuaN1aoAgent.

## 9. Detection and Correlation Guidance

Never attribute activity from a single User-Agent or header. Demand **three or more independent signals**:

- **Docker Runtime**: `luanniao-exec-<20-hex>`, `luanniao-gateway-<16-hex>`, or `luanniao-connect-<16-hex>` carrying `luanniao.managed=true`, paired with bridge options `inhibit_ipv4=true` and `enable_ip_masquerade=false`.
- **Broker Sockets**: Loopback/host-gateway TCP listener inside `47610..48109` exchanging `LNDB1` frames from Gateways.
- **Controller Disk**: Host Node.js process updating `state.sqlite` (WAL) and `traffic/flows/<task>` beside `traffic-proxy` or `gateway-tun`.
- **Blind Spots**: `--no-proxy` skips Gateway containers and `LNDB1` sockets. Teardown erases `/tmp`, though `/workspace` and `traffic/flows/` remain.

## 10. Mitigation and Hardening

- **Require Docker**: Enforce `EXECUTOR_SANDBOX_MODE=docker`; ban host-fallback execution on untrusted goals.
- **Tighten DNS Scope**: Keep `ScopeDnsProxy` default-deny (`allow_unmatched=false`) with exact CIDRs and hosts.
- **Firewall Gateways**: Block internal management ports (beyond `LUANNIAO_LOCAL_DIRECT_DENY_PORTS`) and cloud metadata CIDRs on the host `[inference]`. Gateways intentionally carry `NET_ADMIN`, `DAC_OVERRIDE`, and `/dev/net/tun`.
- **Lock Web UI**: `src/web-security.ts` (lines 61-65) comments that records lack per-owner ACLs, letting any authenticated role holder view the `RuntimePathPolicy` root. Bind locally behind auth; skip multi-tenant sharing.
- **Executable `/tmp`**: `/tmp` mounts with `exec` (`src/executor-sandbox-docker.ts`, line 151) for script builds. Isolate staging targets accordingly.
- **Impact Tradeoff**: Stricter firewall rules or `noexec` on `/tmp` break legitimate PoC builds; test changes in staging first.

## 11. Six-Stage Blue Team Integration

| Stage | Operator & Konoha Action | Rule |
|---|---|---|
| **1. Forensic** | Pull Docker inspects, `<runtimeDir>`, sockets (`47610..48109`), and target logs. | Read-only intake. |
| **2. Reporting** | Draft UTC timeline covering Gateway caps, shared web ACLs, and scope adherence. | Draft only. |
| **3. Plan** | Specify manual hardening steps (allowlists, bridge firewall, loopback web, cleanup). | Human sign-off. |
| **4. Heal (Manual Only)** | **Strictly operator-led**: engineers apply firewall changes, web binds, patches, and key rotations under change control. Konoha never runs unattended production mutations. | Manual only. |
| **5. Post-Forensic** | Re-check live `luanniao-*` state, listeners (`47610..48109`, `8080`), firewall, and target logs. | Fresh check. |
| **6. Post-Reporting** | Close items backed by post-change telemetry; keep gaps marked `[unknown]`. | Signed off. |

## 12. Konoha Capability Mapping

Mappings below cite `src/mcp_tool_manifest.json` verbatim.

| Need | Konoha MCP Tool(s) | Scope / Gap |
|---|---|---|
| Read exported JSONL, configs, and source | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Accessible text files only; export `state.sqlite` to JSON/CSV first. |
| Check target code and blast radius | `code_search`, `code_symbol`, `code_context`, `code_impact`, `get_file_structure` | Local indexed repos only. |
| Static security and Vault checks | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static scans and Vault ops only. |
| Advisory lookups | `web_search` | Public lookup only. |
| Docker daemon events, `br_netfilter`, live `LNDB1` captures, WAF/SIEM, cloud trails | None | **Unsupported gap**: supply UTC-normalized exports manually. Zero daemon or collector ships in Konoha. |

## 13. Limitations and Unknowns

- **Uninspected Files**: Deep line-by-line review excluded all 48 `web/` frontend files, 53 `test/` files, and most `gateway-tun/*.go` implementation code beyond package headers, build definitions, and Docker wiring.
- **No Runtime Run**: Dynamic `iptables`/`nftables` rules, `mitmproxy` captures, and WSL2/macOS bridge behavior stay `[unknown]`.
- **Auth Internals**: `src/web-auth.ts` internals escaped full line review.
- **Benchmarks**: README states v1 benchmark figures do not apply to v2 `[doc-claim]`.

## 14. References

- `SanMuzZzZz/LuaN1aoAgent` `package.json`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/package.json`
- `src/cli.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/cli.ts#L11-L92`
- `src/controller.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/controller.ts#L126-L160`
- `src/agents.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/agents.ts#L120-L360`
- `src/executor-sandbox-docker.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/executor-sandbox-docker.ts#L124-L203`
- `src/connectivity/network-sandbox-manager.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/connectivity/network-sandbox-manager.ts#L370-L430`
- `src/connectivity/network-sandbox-manager.ts` (L2 bridge): `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/connectivity/network-sandbox-manager.ts#L912-L922`
- `src/connectivity/host-egress-broker.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/connectivity/host-egress-broker.ts#L1-L17`
- `network-image/Dockerfile`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/network-image/Dockerfile#L1-L52`
- `network-image/scope_dns.py`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/network-image/scope_dns.py#L14-L70`
- `executor-image/Dockerfile`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/executor-image/Dockerfile#L1-L41`
- `traffic-proxy/main.go`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/traffic-proxy/main.go#L27-L70`
- `src/stores/execution-log.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/stores/execution-log.ts#L22-L38`
- `src/web-security.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/web-security.ts#L29-L65`
- `src/tools/browser-tools.ts`: `https://github.com/SanMuzZzZz/LuaN1aoAgent/blob/78c1d38948c77788a89a8a49923bd200d0c6789c/src/tools/browser-tools.ts#L45-L60`
