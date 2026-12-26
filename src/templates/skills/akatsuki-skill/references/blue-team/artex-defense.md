---
name: akatsuki-skill/blue-team/artex-defense
description: Source-led blue-team defensive dossier for ARTEX (BaaRai/ARTEX, AGPL-3.0 reference-only), detailing architecture, execution flow, sandbox and egress boundaries, forensic artifacts, multi-signal detection, MCP capability gaps, and operator-led remediation.
---

# ARTEX Defensive Dossier (Blue-Team Reference)

Use this reference in **Blue Mode** (read-only, non-invasive).
It documents how ARTEX behaves at runtime based on direct static inspection of the upstream repository.
Defenders can use it to spot multi-layer behavioral footprints, audit authorized assessment deployments, map Konoha MCP collection boundaries, and guide operator-led remediation with zero automated production mutation.

## 1. Provenance and Legal Boundary

Every technical statement in this dossier traces back to one pinned upstream revision audited directly from source.

| Provenance Field | Verified Value |
|---|---|
| **Upstream Repository** | `https://github.com/BaaRai/ARTEX` (default branch `main`) |
| **Pinned Commit SHA** | `389ee96bd42d27d3b9ce2ace51028809eb23c1e0` |
| **Commit Timestamp (UTC)** | `2026-12-25T21:55:46Z` (`2026-12-25T22:55:46+01:00`) |
| **Research Audit Date** | `2026-12-26` |
| **Upstream License** | `AGPL-3.0` (`LICENSE`); UI `web/LICENSE` (`MIT`); `knowledge/NOTICE` (MITRE ATT&CK, OWASP WSTG `CC-BY-SA-4.0`, MITRE CWE) |
| **Konoha Adoption Posture** | Strictly reference-only. Copy zero upstream code, prompts, or prose. |

Legal boundaries stay non-negotiable.
Never bundle, invoke, or redistribute ARTEX binaries, Dockerfiles, or scripts inside Konoha.
Never place copyleft license tokens in Konoha's `README.md`, `LICENSE`, `NOTICE`, or `package.json`.

### Upstream Drift Snapshot (`389ee96b` -> `5bac165c`)

Sections 2-12 describe pinned `389ee96bd42d27d3b9ce2ace51028809eb23c1e0`. Later `origin/main` commits on `2026-12-26` reached `5bac165cc848283c5313dd2837e41a674eef1192` (zero SQL migrations):

| Commit | UTC | Delta vs `389ee96b` |
|---|---|---|
| `abd3de2f` | `04:34:07Z` | `agent/attack_state.go`, `db/attack_state.go`: bounded per-host view (`16` hosts, `4,000` bytes, no capability secrets). `agent/auth_select.go`: `14/20` `recent_facts` slots reserved against flooding. |
| `256e94ae` | `04:34:10Z` | `cmd/artex-exec-wrap/main.go`: `signal.Notify` precedes `cmd.Start` (kills early-stopped groups, exit `143`). `sandbox/upstream.go`, `cmd/artex-egress-proxy/main.go`: opt-in `ARTEX_EGRESS_UPSTREAM_PROXY` (`needs-upstream-proxy` guard, pinned IPs, blocks loopback/metadata/management, logs `upstream_proxy`/`upstream_proxy_error`, skips SOCKS5 ADB). |
| `c1458550` | `04:34:30Z` | `agent/source_leads.go`, `sourceintel/leads.go` (`sourcemap.go`, `dataflow.go`): binds sinks/missing auth to live routes (max `3` in `unlocked_chains`, never writes findings). |
| `707d37ce` | `12:41:37Z` | Opt-in `ARTEX_DEFERRED_BUILTIN_TOOLS` (`agent/deferred_builtin.go`, `intercept/deferrable_builtin.go`); lazy skill-gated MCP (`server/mcp_lazy.go`); `synchronous=NORMAL` batched traffic commits plus `FULL` delete/archive handle (`traffic/write_batch.go`, `traffic/write_lock.go`); `IntentWake`/`SKIP LOCKED` (`db/intent_wake.go`). |
| `ffd7c98e` | `13:33:02Z` | Bounded `traffic/observer_state.go` (`64 MiB`/task, `128 MiB` global, `64` tasks, `(host,port)` keyed); `lead_flow.go` (`OBJECT_CROSS_ACCOUNT`, `AI_SURFACE`, `TIMING_ANOMALY`); `stream_signals.go` (WebSocket/SSE); compressed tail source-maps; `#<seq> bytes=<len>` framing (`server/stream_evidence.go`). |
| `5bac165c` | `13:33:06Z` | Five Ghidra tools (`ghidra_summary`, `ghidra_imports`, `ghidra_xrefs`, `ghidra_jobs`, `ghidra_cancel` in `agent/tools_ghidra.go`); Dreamer `1500`-char/`20`-fact/`derived_from` expansion with SQL-boundary multiline credential masking; decoded-text quote verification; per-host stall escalation. |

## 2. Architecture and Component Roles

ARTEX separates control-plane state from untrusted tool execution across dedicated Go binaries, a Next.js console (`web/`), PostgreSQL 16 (`db/schema.sql`), an embedded SQLite traffic index (`traffic/traffic.go`), and disposable Docker containers managed by a single socket daemon.

| Service / Role | Verified Source & Image Files | Runtime Function and Isolation Role |
|---|---|---|
| **Control Panel (`artex`)** | `cmd/artex/main.go`, `server/engine.go`, `server/manager.go`, `Dockerfile` | Runs the HTTP/UI server (`:8787`), recording MITM proxy (`:8788`), LLM provider clients, and task engine. Holds DB credentials, JWT/secret keys, and API keys, and never mounts `docker.sock`. |
| **Planner + N Workers** | `agent/planner.go`, `agent/worker.go`, `server/engine.go` | `Engine.Run` launches 1 `plannerLoop`, 1 `claimSweepLoop`, and N `workerLoop` goroutines (`Manager.Workers()` defaults `defaultWorkers = 3`). |
| **Retester, Dreamer & Compactor** | `agent/retester.go`, `agent/dreamer.go`, `agent/compaction.go` | Dedicated finding re-verification (`ARTEX_CLEAN_ROOM_RETEST`, off by default), offline reflection (`Dreamer.Reflect`), and exploration graph digestion (`Compactor.OnPlannerRound`, `minor`, `major`). |
| **Sandbox Runner (`artex-runner`)** | `cmd/artex-runner/main.go`, `sandbox/runner.go`, `sandbox/docker.go`, `Dockerfile.runner` | Sole Docker socket holder (`/var/run/docker.sock`); listens on `:8789` over `runner-net` with Bearer `ARTEX_RUNNER_TOKEN`. |
| **Per-Task Worker (`artex-worker`)** | `cmd/artex-exec-wrap/main.go`, `landlock/worker_policy.go`, `Dockerfile.worker` | Disposable UID `10001` container holding `nmap`, `ffuf` v2.3.0, `curl`, `python3`, `frida` `17.23.2`, `tmux`, and ADB helpers; runs every command under `artex-exec-wrap` and Landlock. |
| **Per-Task Egress Proxy (`artex-egress-<id>`)** | `cmd/artex-egress-proxy/main.go`, `sandbox/proxy.go`, `sandbox/policy.go`, `Dockerfile.egress-proxy` | UID `10001` HTTP CONNECT (`:3128`) and SOCKS5 (`:1080`) allowlist proxy with DNS pinning and `ARTEX_NEVER_CIDRS`. |
| **Android / REA MCP (`artex-mcp-rea`)** | `Dockerfile.mcp-rea`, `cmd/artex-mcp-bridge/main.go`, `sandbox/adbfilter.go` | Task-scoped Node 24 + OpenJDK 21 container running Frida `17.23.2`, `jadx-headless-mcp` `0.7.1`, and an ADB shim over private Unix socket `/tmp/artex-mcp.sock`. |
| **JEPA Sidecar (`artex-jepa`)** | `Dockerfile.jepa`, `docker-compose.jepa.yml`, `jepa/engine.go`, `jepa_service/src/jepa_service/serve.py` | Opt-in CPU PyTorch world model on `:8790` inside isolated `jepa-internal`. Scores transitions (`holdNoopProb = 0.95`, `holdBlockProb = 0.90`) with bearer auth and zero outbound network access. |
| **Host Egress Guard (`egress-guard`)** | `docker-compose.egress.yml`, `egress-guard/` | Opt-in Linux host-network container (`NET_ADMIN`, `NET_RAW`) driving `DOCKER-USER` iptables and dnsmasq on `172.31.250.0/24`. |

### Adversarial Gates, Loop Guards, Retries, and Budgets

Deterministic Go guards sit in front of LLM tool execution and task completion.
They do not make an engagement risk-free, yet they produce predictable telemetry patterns defenders can recognize.

| Control Mechanism | Source File & Symbol | Verified Default & Effect |
|---|---|---|
| **Asset Insertion Gate** | `db/asset_intercept.go` (`EvaluateAssetGate`) | Always applies block rules; enforces task allowlist only when configured. |
| **Stateful Target Guard** | `intercept/stateful_guard.go` (`StatefulTargetGuard`) | `ARTEX_STATEFUL_GUARD=on` by default; enforces per-target leases and approval checks. |
| **Proof & Frontier Gates** | `agent/goal_gate.go` (`validateGoalProof`), `agent/discovery_gate.go` (`hasCompleteDiscoveryCoverageForClaim`), `agent/frontier_gate.go` (`evaluateFrontierCompletenessGate`, `ComputeUncoveredBlindSpots`) | Rejects premature task completion while uncovered routes or proof fences stay open. |
| **Anti-Poll & Fail-Loop** | `agent/antipoll.go` (`newPollLoopDetector`), `agent/failloop.go` (`newFailLoopDetector`) | Halts repetitive polling or identical failing tool calls automatically. |
| **Untrusted Boundary** | `agent/untrusted_boundary.go` (`untrustedBoundaryEnabled`) | ON by default; wraps tool output in nonce-tagged delimiters (`ARTEX_UNTRUSTED_BOUNDARY=0` disables). |
| **Worker Retries & Stalls** | `server/engine.go` (`retryableWorkerModelError`, `modelErrorRetries = 2`, `modelErrorRetryBackoff = 3s`) | Retries transient LLM provider failures twice after 3s backoff; skips deterministic NOA budget errors. LLM calls default to 5m header and 3m stream-idle timeouts. |
| **Hierarchical Budgets** | `agent/budget.go` (`NewBudgetWithCost`, `EffectiveBudget`, `ErrTaskBudgetExhausted`) | Defaults to `0` (`Unlimited`) unless `ARTEX_TASK_BUDGET_*` or `ARTEX_INTENT_BUDGET_*` are set; reserves `BudgetMarginPercent = 5` (floor `20,000` tokens / `2` turns) for wrap-up. |

## 3. State-Transition and Execution-Flow Map

Tracing a task from admission to teardown shows exactly where commands run, where outputs spill, and where boundaries terminate.

| Stage | State Transition | Exact Source Path & Call Chain |
|---|---|---|
| **1. Admission** | `created -> running` or `paused` | `Engine.Run` (`server/engine.go`) checks `ARTEX_SANDBOX` (`required` default) and pings `sandboxClient.Health` (5s timeout). Runner outage pauses the task with zero local fallback; `ARTEX_SANDBOX=off` logs `sandbox=off`. |
| **2. Planning** | `graph_mutated -> open intents` | `plannerLoop` (`server/engine.go`) wakes on debounced graph changes, invokes `Planner` (`agent/planner.go`) with passive leads, unhealthy hosts, and egress denials, then writes `open` intents. |
| **3. Claim & Tool RAG** | `open -> running` | `workerLoop` (`server/engine.go`) claims an intent under `WorkerSessionID` (`exp<id>-worker-i<intentID>` in `agent/worker.go`). If `ARTEX_TOOL_RAG=on` (off by default), `projectTools` (`agent/toolrag.go`) trims non-core tools to `toolRAGDefaultK = 12` while keeping `toolRAGCore`, deferred MCP tools, and `agent.OperatorTool` custom tools (`server/assembly.go`, `server/customtool.go`). |
| **4. Sandboxed Exec** | `exec_request -> locked argv` | `sandboxBashTool` (`agent/filetools.go`) calls `RunnerServer.handleExec` (`POST /v1/tasks/{id}/exec` in `sandbox/runner.go`). `artex-exec-wrap` (`cmd/artex-exec-wrap/main.go`) applies `--lockdown=enforce|required` via `landlock.WorkerPolicy()` and runs argv in its own process group (`SIGTERM -> 5s -> SIGKILL`, exit `124`). |
| **5. Egress & Capture** | `worker -> proxy -> recorder -> target` | `EgressProxy` (`sandbox/proxy.go`, `:3128`) checks `deny_rules`, `ARTEX_NEVER_CIDRS`, and task allowlists with DNS pinning. With capture enabled, `CaptureChain` sends allowed requests over `capture-net` to `artex:8788` tagged `artex-capture` (`<directPort>:<token>[:<taskID>[:<callToken>[:<host>]]]`). `traffic/capture.go` loops marked connections back to the task proxy's direct leg so `EgressPolicy` dials the pinned target IP. |
| **6. Spill Readback (`389ee96`)** | `oversized output -> confined Read/Grep` | Oversized outputs spill into `<base>/spill/tasks/<taskID>` or `<base>/spill/sessions/<sessionID>` (`TaskSpillDir`, `SessionSpillDir` in `agent/spill.go`). `spillDirCall` and `confinedFileTool.Call` (`agent/filetools.go`) open spill files read-only through `os.Root` under `RunAsFileToolIdentity` (`agent/filetools_identity.go`). `Read` paginates lines over `confinedMaxLineLen = 2000` bytes via `col_offset` (`colOffsetSchema`, `lineWindow`), while `agent/grep_output.go` prints `first match at col_offset=<N>`. |
| **7. Evidence & Retest** | `exchange -> snapshot -> verdict` | Exchanges stream to `jepa/engine.go` (opt-in) and `evidence/store.go` SHA-256 blobs. `Retester` (`agent/retester.go`) replays recorded exchanges plus a mandatory `negative_control`; clean-room mode (`CleanRoomRules`) hides prior findings and accepts only `reproduced` or `inconclusive`. |

Note two specific `389ee96` guardrails.
First, worker-local MCP spill files under `/workspace/.artex-mcp-output` remain explicitly refused by panel `Read`, `Grep`, and `LS` tools.
Second, `server/assembly.go` and `server/customtool.go` enforce per-agent custom tool eligibility even during catalog-failure fallback paths before wrapping tools with `agent.OperatorTool`.

## 4. Entry Points, Integrations, and Network/Data Flows

### Control Plane, Authentication, and Traffic Capture
Three local interfaces govern control-plane traffic:
- **Panel API and Web UI (`:8787`)**: `cmd/artex/main.go` defaults to `-addr 127.0.0.1:8787` (`ARTEX_BIND_ADDR` in Compose). `server/auth.go` signs 7-day JWTs (`jwtTTL`) with a 32-byte key stored at `/app/keys/jwt.key` outside `/app/data`, enforces bcrypt password limits (`minPasswordRunes = 12`, `maxPasswordBytes = 72`), and encrypts stored secrets using `keys/secret.key` or `ARTEX_SECRET_KEY`.
- **Recording MITM Proxy (`:8788`)**: `traffic/capture.go` wraps `go-mitmproxy` on `127.0.0.1:8788`. It caps tunnels (`4 * proxyguard.MaxOpen`), blocks `TRACE`/`TRACK` with `405` (`traffic/request_guard.go`, `internal/proxyguard/proxyguard.go`), and tags internal hops (`artex-capture`, `artex-task`, `artex-host`, `artex-pin`).
- **External Ingest (`POST /api/traffic/ingest`)**: `server/server.go` (`perm.Authenticated`) routes to `ingestTraffic` (`server/traffic_ingest.go`), capping requests at `32 MiB`, `maxIngestBatch = 50`, and `256 KiB` per body; `extension/background.js` pushes `chrome.debugger` batches (`FLUSH_AT = 10`).

### Noise Governor, Backoff, and 404-Storm Detection
`egress/egress.go` defaults to `off` (strict passthrough).
Named profiles pace panel HTTP clients (`WebFetch`, custom HTTP tools, enrich probes) and paced proxy clients: `quiet` (2 RPS, burst 4, 1 per host), `balanced` (5 RPS, burst 10, 2 per host), and `aggressive` (20 RPS, burst 40, 4 per host).
Prompt guidance reinforces those caps.
`agent/noise_profile.go` injects matching CLI flags for `nmap`, `nuclei`, `httpx`, `katana`, `ffuf`, `dalfox`, and `sqlmap`, though raw scanners and proxy-bypassing tools are not enforced by the proxy itself.
Separately, `egress/backoff.go` (`ARTEX_TARGET_BACKOFF`, on by default) pauses per host on `429`/`503` up to `backoffMaxHold = 30s`, while `traffic/recon.go` (`ARTEX_NOT_FOUND_STORM`, default `400`) warns after `400` consecutive 404 misses and stops continuing commands at `4 * threshold` (`1,600`).

### Per-Task Egress Proxy Rules and Specialized Channels
- **Hard-Denied CIDRs (`sandbox/never.go`, `sandbox/policy.go`)**: No scope opens `0.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `::/128`, `::1/128`, `fe80::/10`, `::ffff:0:0/96`, cloud metadata IPs (`169.254.169.254`, `168.63.129.16`, `100.100.100.200`, `192.0.0.192`, `fd00:ec2::254`, `fd00:ec2::23`, `fd20:ce::254`), management overlays (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`), NAT64 (`64:ff9b::/96`), 6to4 (`2002::/16`), `egress-net`, `capture-net`, task subnets, or bridge gateways. `deny_rules` precede allowlists on names and IPs. Tunnels cap at `1024` (`proxy_busy` / `503`) with a 15m idle close.
- **Shared Browser**: Disabled unless `ARTEX_SHARED_BROWSER` is set. `server/browser_proxy.go` (`browserProxyForTask`, `browserResolveAllowedTarget`) binds a task-dedicated loopback proxy with DNS pinning that blocks local, metadata, and gateway addresses.
- **Android Static & ADB**: `agent/android_ingest_tool.go` ingests APK/DEX metadata (`android/`). Live ADB requires exact `ARTEX_ADB_ENDPOINTS` (`ip:port`, never CIDR) plus a pinned `ARTEX_ADB_SERIAL`; `sandbox/adbfilter.go` (`relayADBFiltered`) filters SOCKS5 ADB streams, refusing `host:kill`, `host:forward`, and unapproved serials.
- **BBOT Ingest**: `agent/bbot_ingest_tool.go` imports scanner `output.json`. `SECURITY.md` notes a deliberate trust gap: `scope_distance` from BBOT is trusted directly, so non-blocked in-scope hosts enter the asset graph whenever no task allowlist exists.
- **Wire Tools (`wire/`)**: `wire/rawhttp.go` (`MaxRawSequence = 4`; permits `TRACE`/`TRACK`), `wire/race.go`, `wire/chunked.go`, and `wire/waf_evasion.go` (`MaxWAFVariants = 24` charset, chunk-extension, multipart, JSON-escape, and HPP probes) bypass `net/http` normalization.
- **MCP, OOB & JEPA**: `cmd/artex-mcp-server/main.go` serves external IDEs over stdio JSON-RPC against `:8787` with redirects off. Remote HTTP MCP calls traverse `mcphttp/ssrf.go` (`isBlockedDialIP`), refusing loopback, link-local, metadata, NAT64, and 6to4 while allowing RFC1918 LAN targets (`ARTEX_MCP_ALLOW_LOCAL` exempts loopback only). `oob/listener.go` (`StartFromEnv`) is opt-in; DNSLog polling lives in `server/dnslog.go`. In `docker-compose.jepa.yml`, only `jepa-fetch` reaches external networks, enforcing HTTPS (`<= 512 MiB`) and SHA-256 verification.

### Egress Bypass Boundaries
Task `EgressPolicy` does not govern every outbound connection:
1. Setting `ARTEX_SANDBOX=off` disables per-task container and proxy enforcement completely.
2. Outbound LLM APIs, `POST /api/llm/models`, notification webhooks, `ARTEX_LLM_PRIVATE_ENDPOINTS`, `ARTEX_NOTIFY_PRIVATE_ENDPOINTS`, remote MCP servers, external browsers, and DeepSeek server-side `web_search_20250305` bypass task egress proxies.
3. Opt-in `ARTEX_SANDBOX_INTERACTIVE_SHELL` (`tmux` PTY) preserves container and proxy isolation, yet bypasses Bash-only argv inspection and shell-pipe guards.

## 5. Runtime Footprint and Security/Trust Boundaries

### Container Network and Privilege Matrix (`docker-compose.yml`, `docker-compose.jepa.yml`)

| Container | Network Attachment | UID / Capabilities | Critical Mounts & Secret Boundary |
|---|---|---|---|
| `postgres` | `default` | Image default (`scram-sha-256`) | `pgdata:/var/lib/postgresql/data`; unreachable from task workers |
| `artex` | `default`, `runner-net`, `capture-net` | `no-new-privileges:true`; file tools drop to executor UID/GID via `RunAsFileToolIdentity` | `./data:/app/data`, `./keys:/app/keys`, `./skills:/app/skills`; detached from `egress-net`; never mounts `docker.sock` |
| `artex-runner` | `runner-net` (`internal: true`) | `cap_drop: ALL`, `cap_add: [CHOWN]`, `no-new-privileges:true` | Sole holder of `/var/run/docker.sock`; mounts `./data/tasks`, `./data/egress-audit`, `./skills:ro`; `/app/keys` deliberately unmounted |
| `artex-worker` | `artex-task-<id>` (`internal: true`) | UID/GID `10001:10001`, `--read-only`, `cap_drop: ALL`, `no-new-privileges:true`, `2 GiB` default RAM | `/app/data/tasks/<id>:/workspace:rw`, `/app/skills:ro`, optional `/mnt/extra/*:ro`, optional capture CA RO; `ARTEX_WORKER_KVM` widens risk via `/dev/kvm` |
| `artex-egress-<id>` | `artex-task-<id>`, `egress-net`, optional `capture-net` | UID/GID `10001:10001`, `--read-only`, `cap_drop: ALL`, `no-new-privileges:true` | Audit log dir `/app/data/egress-audit/<id>` (never mounted into worker) |
| `artex-jepa` | `jepa-internal` (`internal: true`, `inhibit_ipv4: true`) | UID/GID `10002:10002`, `--read-only`, `cap_drop: ALL`, `pids_limit: 256`, `mem_limit: 2g` | `jepa-model:/data/jepa:ro`; `jepa-train` runs `0:10002`, `cap_drop: ALL`, `network_mode: none` to read root-owned `./data/jepa` |

Operator extra mounts (`ARTEX_WORKER_EXTRA_BINDS`) fail closed unless `ARTEX_WORKER_EXTRA_BIND_ROOTS` is set and identity-mounted read-only into `artex-runner` so symlink resolution proves the source never enters `/app/keys`.

### Landlock Policy and Kernel Blind Spots (`landlock/worker_policy.go`, `docs/LANDLOCK.md`)

| Worker Path | Landlock Rights | Key Caveat / Blind Spot |
|---|---|---|
| `/workspace`, `/home/exec` | Read, Write, Execute | Writable working space; bind-mount misconfigurations beneath allowed trees are invisible to Landlock. |
| `/tmp` | Read, Write (no Execute) | Docker also mounts `noexec`; Kubernetes `emptyDir` relies on Landlock alone. |
| `/usr`, `/bin`, `/sbin`, `/lib*`, `/opt`, `/app/skills`, `/mnt/extra` | Read, Execute | `/usr/local/lib/artex-pycache` inherits Execute from `/usr`; Docker mounts pycache subtrees `noexec`, Kubernetes `emptyDir` does not. |
| `/etc`, `/proc`, `/sys`, `/dev`, `/run`, `/var` | Read only | Only explicit device paths (`/dev/null`, `/dev/pts`, `/dev/kvm`, etc.) get Write. |

Three runtime caveats matter to defenders.
First, `ARTEX_LANDLOCK` defaults to `enforce`, which degrades to unconfined execution with a stderr notice on kernels older than Linux `5.13`; only `required` fails closed (exit `126`).
Second, ABI 1 (5.13 to 5.18) lacks `REFER` (`EXDEV` on cross-directory rename), and ABI `< 3` lacks `TRUNCATE`.
Third, ARTEX does not enable Landlock ABI 4 to 6+ controls (TCP connect/bind, ioctl, abstract UNIX/signal scopes, UDP), leaving those primitives to container namespaces and seccomp.

### Temp Files, Spills, and Process Cleanup
Server spill files (`./data/spill/tasks/<id>`, `./data/spill/sessions/<id>` when executor privilege drop is active, or `cmd-output/` under the run directory otherwise), evidence staging files (`evidence/.staging/body-*`, reaped with unreferenced blobs after 24h), and paused worker containers (`ARTEX_PAUSED_SANDBOX_IDLE_WAIT`, default `30m`) remain on disk until pruned or reaped.
During task kill, `artex-exec-wrap --kill-uid` and `--kill-exec` scan `/proc` directly to terminate all worker descendants without requiring `CAP_KILL`.

## 6. Observable Execution Side Effects

Live ARTEX runs leave measurable footprints across target systems and operator hosts.

| Surface | Observable Side Effect | Primary Upstream Driver |
|---|---|---|
| **Network Probing** | Parallel `ffuf`, `httpx`, `katana`, `nuclei`, and `nmap` sweeps; `RawHTTP` pipelining (`MaxRawSequence = 4`); HTTP/2 synchronized race bursts; deterministic WAF differential probes | `Dockerfile.worker`, `wire/rawhttp.go`, `wire/race.go`, `wire/waf_evasion.go` |
| **Browser & Mobile** | Chrome `chrome.debugger` tab capture batches (`FLUSH_AT = 10`); opt-in Playwright/shared browser sessions; static APK/DEX extraction; pinned-serial ADB/Frida sessions | `extension/background.js`, `server/browser_proxy.go`, `agent/android_ingest_tool.go`, `Dockerfile.mcp-rea` |
| **Target App & DB State** | Synthetic user registration, session churn, consumed single-use CSRF tokens, HTTP `400`/`415`/`500` parser errors, DB syntax/timeout logs, and paired exploit-plus-control retest traffic | `agent/worker.go`, `agent/retester.go`, `traffic/capture.go` |
| **Host & Containers** | Ephemeral `artex-task-<id>` Docker bridges and worker/proxy/REA containers; host writes under `./data/tasks/`, `./data/spill/`, `./data/egress-audit/`, PostgreSQL tables, SQLite traffic indices, and optional `./data/jepa` archives | `sandbox/docker.go`, `agent/spill.go`, `evidence/store.go`, `db/schema.sql` |

## 7. Telemetry and Forensic Artifacts

| Forensic Source | Exact Location / Table / Struct | Key Fields & Correlation Identifiers |
|---|---|---|
| **Task Egress JSONL** | `/app/data/egress-audit/<id>/egress.jsonl` + stdout (`sandbox.EgressLogEntry` in `sandbox/policy.go`) | `task_id`, `ts` (UTC RFC3339Nano), `host`, `port`, `resolved_ip`, `protocol` (`capture-https-connect`, `capture-http`, `socks5`), `decision` (`allow`, `deny`, `proxy_busy`, `capture_error`), `bytes` |
| **PostgreSQL Control Plane** | `db/schema.sql`: `tasks`, `explorations`, `exploration_nodes`, `exploration_edges`, `activity`, `findings`, `finding_retests`, `finding_traffic_bindings`, `traffic_evidence_snapshots`, `intercept_pending`, `target_gate_exemption_log`, `tool_usage`, `server_logs`, `task_scope`, `task_scope_egress`, `task_path_scope`, `task_credentials`, `coverage_frontier`, `task_archives` | Task lifecycle, approved vs blocked scopes, target-gate exemptions, per-tool audit counts, finding retest verdicts, and mandatory `negative_control` entries |
| **SQLite Traffic Store** | `traffic/traffic.go`: `exchanges`, `exchange_bodies`, `blob_refs`, `stream_messages`, `exchange_rewrites`, `raw_tcp_streams`, `raw_udp_datagrams`, `ex_fts_pending` | `id` (`exchange_id`), `ts` (Unix epoch seconds), `host`, `method`, `url_template`, `status`, `task_id`, `duration_ms`, `incomplete`, `wire_error`, WebSocket/SSE frames, rewrite rule traces |
| **Evidence Blobs** | `<evidence_dir>/blobs/<hash[:2]>/<sha256>.bin` (`evidence/store.go`, verified via `cmd/artex-evidence-verify/main.go`) | Immutable SHA-256 request/response bodies preserved independently of disposable traffic retention |
| **Spill & Transcript Stores** | `<base>/spill/tasks/<taskID>/`, `<base>/spill/sessions/<sessionID>/` (`agent/spill.go`, or `cmd-output/` without privilege drop), worker `/workspace/.artex-mcp-output` | Oversized tool outputs, worker transcripts (`exp<id>-worker-i<intentID>`), supervised exec IDs (`newBashExecID`) |
| **Opt-in OTel & JEPA** | `telemetry/telemetry.go` (`github.com/Autumn-27/artex`, cap `16384` chars), `./data/jepa` | OTLP/HTTP GenAI traces (off unless `OTEL_EXPORTER_OTLP_*` is set); numeric transition logs when `ARTEX_JEPA_RECORD=true` |

## 8. Multi-Layer Detection and Correlation Guidance

Never attribute activity to ARTEX from one `User-Agent` or static header.
`ARTEX_TARGET_USER_AGENT` is optional, and browsers or custom HTTP stacks send ordinary headers.
Require at least two independent signals across edge/WAF, application/API, database/IdP, and host/network telemetry within `< 2s` UTC clock skew.

### Rule 1: Multi-Worker 404 Sweep Plus Synchronized Backoff
Combine edge/WAF logs with application router metrics.
Look for one source IP or ASN generating concurrent bursts of unique `404`/`405` paths (often warning near `400` and stopping near `1,600` consecutive misses per `ARTEX_NOT_FOUND_STORM` and `notFoundStopFactor = 4`) where all concurrent workers pause together for 1s to 30s immediately after `429`/`503` answers (`egress.Backoff`), then pivot quickly to discovered `200`/`302` routes.

### Rule 2: Deterministic WAF Differential and Raw Wire Probing
Inspect edge/WAF logs alongside origin parser errors.
`wire/waf_evasion.go` sends bounded variant families against one endpoint: exotic charsets (`IBM037`, `IBM500`, `UTF-16BE`, `UTF-16LE`), chunk extensions, quoted multipart boundaries, JSON unicode escapes, and paired benign-first vs blocked-first HTTP Parameter Pollution.
When those probes coincide with backend `400`/`415`/`500` parser errors, `TRACE`/`TRACK` attempts, or HTTP/2 synchronized bursts (`wire/race.go`), confidence rises sharply.

### Rule 3: Clean-Room Retest Negative-Control Pairing
Check API audit logs around suspicious exploit probes.
`agent/retester.go` rejects `reproduced` and `fixed` verdicts without a matching `negative_control`.
As a result, verification traffic often shows an exploit request followed immediately by a clean baseline request to the identical method, host, and path without the trigger payload.

### Rule 4: Host-Side ARTEX Deployment Drift
On hosts authorized to run ARTEX, correlate Docker daemon events (`artex-task-*` bridge/container churn) with `egress.jsonl` denials targeting metadata or management CIDRs (`169.254.169.254`, `100.64.0.0/10`), `sandbox=off` activity entries, Landlock downgrade stderr notices, or sudden authenticated spikes hitting `POST /api/traffic/ingest`.

### Recommended Cross-Layer Correlation Pivot
Start at the edge.
Extract the source IP, session cookie hash, and `X-Request-ID` from any `404` storm, exotic charset probe, or synchronized `429` pause.
Pivot next into application router, parser error, and IdP or DB audit logs within `< 2s` UTC skew to verify whether requests touched sensitive routes or mutated rows.
On authorized hosts, join `task_id` and `ts` against `/app/data/egress-audit/<id>/egress.jsonl`, SQLite `exchanges`, and PostgreSQL `activity` or `finding_retests` to distinguish approved tasks from external attackers.

## 9. Konoha MCP Tool Capability Mapping and Collection Gaps

Map every collection step strictly to real tools in `src/mcp_tool_manifest.json`.
Never invent MCP tools to claim live access to SIEMs, WAF consoles, or remote hosts.

| Defensive Task | Real Konoha MCP Tool(s) | Collection Status / Explicit Gap |
|---|---|---|
| Inspect source trees, Dockerfiles, Compose files, configs | `find_files_clean`, `read_file_head`, `read_file_range`, `file_info`, `get_file_structure` | **Supported locally** on repository and workspace files |
| Trace route handlers, authz gates, symbol impact | `code_search`, `code_symbol`, `code_impact`, `token_efficient_grep` | **Supported locally** (requires indexed absolute root) |
| Static security audit, secret scan, prose hygiene | `akatsuki`, `anti_slop`, `docs_ai_detector` | **Supported locally** (read-only analysis) |
| Advisory lookup or pre-registered Vault commands | `web_search`, `vault_list`, `vault_run` | **Scoped** to external docs and operator-configured Vault entries |
| Live WAF/CDN/Nginx logs, SIEM queries, VPC/DNS logs | None in `src/mcp_tool_manifest.json` | **Coverage Gap (Operator-Supplied)**: export redacted UTC logs manually |
| Live Postgres/SQLite queries, Docker events, eBPF/`auditd` | None in `src/mcp_tool_manifest.json` | **Coverage Gap (Operator-Supplied)**: capture read-only snapshots manually |

## 10. False-Positive Considerations and Attribution Limitations

Every analytical finding belongs in one exact epistemic bucket.
Never promote an inference or an unverified upstream doc note into proven compromise.

| Epistemic Category | Definition & Allowed Claim Strength | Concrete ARTEX Example |
|---|---|---|
| **1. Source-Verified Behavior** | Mechanics read directly in pinned `389ee96` Go/Python/JS/Docker files. | `sandbox/never.go` CIDR list, `agent/spill.go` spill paths, `wire/waf_evasion.go` variants. |
| **2. Documentation Claims** | Statements in `README.md`, `SECURITY.md`, or `docs/` not yet re-tested live. | Upstream operational guidance or benchmark caveats prior to local verification. |
| **3. Evidence-Backed Inference** | Multi-layer telemetry consistent with ARTEX patterns when the caller binary is unobserved. | Synchronized `429` backoff + `IBM037` differential probes from an external IP. |
| **4. Confirmed Target-Side Impact** | Unauthorized data access, privilege escalation, or state mutation proven in target audit records. | Corroborated cross-tenant read or synthetic admin row in IdP/DB logs. |
| **5. Unknown / Unavailable Evidence** | Missing origin logs, uncaptured TLS payloads, absent DB trails, or uninspected hosts. | CDN-cached `404` responses omitted from origin; never report missing data as "clean." |

Benign lookalikes are common.
CI security gates, Playwright/Cypress E2E suites, broken SPA deployments causing 404 storms, load tests, and authorized engagements under active Rules of Engagement (RoE) frequently trigger individual rules.
Confirm active RoE schedules and approved source IPs before escalating.

## 11. Coverage Gaps and Blind Spots

Even mature telemetry stacks miss parts of an ARTEX run.
Record these gaps explicitly rather than assuming silence means safety.

| Blind Spot Area | Concrete Technical Gap | Defensive Implication |
|---|---|---|
| **Low-and-Slow Evasion** | `ARTEX_NOISE_PROFILE=quiet` (2 RPS with jitter) and rotating external proxies stay below static burst thresholds. | Rely on cross-layer correlation instead of raw RPS alarms. |
| **Sandbox & Proxy Bypasses** | `ARTEX_SANDBOX=off` disables `egress.jsonl`. Raw scanners (`nmap`), external browsers, remote MCP endpoints, and DeepSeek server-side search bypass recording-proxy pacing or task egress policies. | Audit host process and VPC egress logs, not proxy logs alone. |
| **Kernel & PTY Limits** | Linux `< 5.13` degrades `ARTEX_LANDLOCK=enforce` to unconfined exec. `ARTEX_SANDBOX_INTERACTIVE_SHELL` (`tmux`) bypasses Bash-only argv rules. Landlock ABI 4 to 6+ socket, ioctl, and UDP rules stay unused. | Enforce `ARTEX_LANDLOCK=required` on Linux 6.2+ and keep PTY shells off. |
| **Target Visibility & Storage** | CDN-cached `404` answers disappear from origin logs. Missing `X-Request-ID` breaks DB correlation. Local SQLite traffic stores in `./data` are unencrypted on host disk. | Log CDN edge 404s, propagate trace IDs, and restrict host volume permissions. |

## 12. Defensive Mitigation and Verification Playbook (Operator-Led Manual Heal Only)

Blue Mode authorizes **operator-led manual Heal only**.
Zero remote executor. Zero unattended autoheal. Zero autonomous production mutation.

### Target-Side Hardening (Manual Operator Action)
Apply every change through standard change control.

| Control Area | Manual Operator Remediation |
|---|---|
| **HTTP Parser & WAF Parity** | Reject `TRACE` and `TRACK`. Block ambiguous `Transfer-Encoding` or chunk extensions, enforce UTF-8 only on JSON/form endpoints (neutralizing `IBM037`/`UTF-16`), and align duplicate query/body parameter precedence across WAF and origin. |
| **Authz & Tracing** | Enforce object/tenant checks per handler. Log `429` hits. Propagate `X-Request-ID`. |
| **Outbound SSRF Controls** | Block loopback, RFC1918, link-local, cloud metadata (`169.254.169.254`, `168.63.129.16`, `100.100.100.200`, `192.0.0.192`, `fd00:ec2::254`, `fd00:ec2::23`, `fd20:ce::254`), CGNAT `100.64.0.0/10`, NAT64, and 6to4 at dialers and VPC egress firewalls. |

### Authorized ARTEX Deployment Hardening (Manual Operator Action)
Review and set these environment controls manually in `.env` and Compose manifests before an authorized run:

| Variable / Setting | Default | Defensive Setting |
|---|---|---|
| `ARTEX_SANDBOX` | `required` | Keep `required` so runner outages pause tasks rather than falling back locally. |
| `ARTEX_LANDLOCK` | `enforce` | Set `required` on Linux 6.2+ (ABI 3+) to fail closed (exit `126`). |
| `ARTEX_UNTRUSTED_BOUNDARY` | On | Keep on. |
| `ARTEX_BIND_ADDR` / `:8788` | `127.0.0.1` | Loopback only. |
| `ARTEX_TASK_BUDGET_*` / `ARTEX_INTENT_BUDGET_*` | `0` (`Unlimited`) | Set explicit token, turn, and cost ceilings per engagement before launching any multi-worker task. |
| `ARTEX_NOISE_PROFILE` / `ARTEX_TARGET_BACKOFF` | `off` / on | Use `quiet` or `balanced` for staging; keep backoff enabled. |
| `ARTEX_WORKER_KVM` / `ARTEX_SANDBOX_INTERACTIVE_SHELL` | Off | Off. |
| `ARTEX_SHARED_BROWSER` / `ARTEX_TOOL_RAG` | Off | Leave off unless formally approved, and configure explicit per-task allowlists before running `ingest_bbot`. |

Also restrict host `./data` and `./keys` directories to `0700`, rotate staging tokens, and purge residual traffic blobs after engagement closeout.

### Validation, Rollback, and Fresh Post-Forensic Verification

| Phase | Manual Operator Action | Pass / Abort Criterion |
|---|---|---|
| **Pre-Change Snapshot** | Commit WAF rules, nginx configs, firewall tables, and `.env` before editing. | Revert command tested. |
| **Staged Validation** | Replay benign malformed-charset, `TRACE`, controlled 404-burst, and metadata-URL tests in isolated staging. | Expected `403`/`405`/`429` codes plus end-to-end `X-Request-ID` linkage across edge, app, and egress logs. |
| **Rollback Trigger** | Run the saved revert immediately if normal traffic hits elevated `4xx`/`5xx`. | Error rate returns to baseline. |
| **Fresh Post-Forensic Check** | Collect a brand-new post-change UTC log window across WAF/edge, app, auth/DB, and (for ARTEX hosts) `egress.jsonl` plus container inventory. | Zero residual unauthorized sessions, synthetic test accounts, orphaned `artex-task-*` containers, or unapproved egress paths. |
