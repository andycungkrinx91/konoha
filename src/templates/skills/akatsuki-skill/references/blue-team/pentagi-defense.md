---
name: akatsuki-skill/blue-team/pentagi-defense
description: Source-led Blue-Team defensive dossier for PentAGI (vxcontrol/pentagi) covering architecture, execution flow, Docker and proxy trust boundaries, forensic artifacts, multi-layer detection, MCP capability gaps, and operator-led remediation.
---

# PentAGI Defensive Dossier (Blue Mode)

Run this reference strictly in read-only Blue Mode. Use it to assess defensive readiness against PentAGI (`vxcontrol/pentagi`), audit authorized self-hosted deployments, correlate multi-layer telemetry, and walk operators through manual remediation.

- **Read-Only Scope**: Blue Mode reads configs, source files, and operator-supplied exports. It never touches live hosts or mutates running services.
- **Operator-Led Heal Only**: Every mitigation requires human review and explicit execution. Zero remote executors, zero unattended autoheal loops, and zero autonomous production mutations are allowed under any circumstance.
- **Companion References**: Pair with `akatsuki-skill/blue-team/autonomous-pentester-defense` for cross-framework epistemic triage and `akatsuki-skill/blue-team/agent-execution-surface-defense` for broader agent sandbox hardening.

## 1. Provenance and Legal Boundary

| Field | Verified Value |
|---|---|
| Upstream Repository | `https://github.com/vxcontrol/pentagi` |
| Default Branch | `main` |
| Audited Commit SHA | `bfe9bf15a5748c71d265cad6c1ef8eab293ce98b` |
| Commit Date (UTC) | `2026-12-05T15:16:54Z` (`2026-12-05T18:16:54+03:00`) |
| Research Audit Date | `2026-12-26` |
| License Files Inspected | `LICENSE` (MIT, Copyright 2025 PentAGI Development Team), `EULA.md` (v1.0, effective 2026-12-02, VXControl L.L.C-FZ), `NOTICE` |
| Usage Posture | Strictly reference-only defensive research. Zero upstream code, prompts, or prose copied; zero upstream binaries or containers bundled or executed. |

Three legal files govern the upstream repository, and defenders auditing local deployments should read all three carefully:
- `LICENSE` places the PentAGI source tree under standard MIT terms.
- `EULA.md` governs pre-built Docker images, Web UI, and product usage, deferring to MIT on source conflicts. It restricts operation to authorized assessments and discloses update telemetry from the server (`UPDATE_CHECK_INTERVAL`, `3h` default per `config.go`; `0` halts server polling only) plus the installer binary: `INSTALLATION_ID`, optional `LICENSE_KEY`, component/image references, and numeric setup/usage counts. Dependency license reports build into `/opt/pentagi/licenses/` (`licenses/README.md`).
- `NOTICE` notes that PentAGI links the VXControl Cloud SDK (`github.com/vxcontrol/cloud`), licensed under AGPL-3.0 with an official PentAGI exception. Konoha never copies, links, or executes any component of that SDK.

## 2. Architecture and Component / Agent Roles

PentAGI ships as a single Go server binary (`backend/cmd/pentagi/main.go`). It serves a Gin REST API, a `gqlgen` GraphQL server with WebSocket subscriptions, and an embedded React SPA compiled into `/opt/pentagi/fe` via `Dockerfile`. Core state persists in PostgreSQL plus `pgvector`, while three optional Compose stacks add Graphiti + Neo4j (`docker-compose-graphiti.yml`), Langfuse + ClickHouse + Redis + MinIO (`docker-compose-langfuse.yml`), and OpenTelemetry + Jaeger + Loki + VictoriaMetrics + Grafana (`docker-compose-observability.yml`).

### Multi-Role Agent Delegation
Role identifiers live in `backend/pkg/providers/pconfig/config.go` (`ProviderOptionsType`, 13 entries in `AllAgentTypes`). Runtime delegation spans `backend/pkg/providers/{handlers,performers,agent_for_chain}.go`:

| Role Constant (`pconfig`) | Handler / Performer Symbol | Primary Responsibility | Tool Access Profile |
|---|---|---|---|
| `primary_agent` | `flowProvider.PerformAgentChain` / `performAgentChain` | Drives each subtask, delegates to specialists, terminates via `done` or `ask` | Environment, delegation, memory, barrier tools |
| `pentester` | `GetPentesterHandler` / `performPentester` | Runs security actions inside the worker container; reports via `hack_result` | Terminal, file, browser, memory, search |
| `coder` | `GetCoderHandler` / `performCoder` | Authors or edits scripts inside `/work`; returns via `code_result` | Terminal, file, code vector store |
| `installer` | `GetInstallerHandler` / `performInstaller` | Modifies worker packages and environment (`maintenance` -> `maintenance_result`) | Terminal, file, guide vector store |
| `searcher` | `GetSubtaskSearcherHandler`, `GetTaskSearcherHandler` / `performSearcher` | Queries external web/exploit searchers (`search` -> `search_result`) | Web searchers, scraper, answer store |
| `adviser` | `GetAskAdviceHandler` / `performMentor` | Pure text reasoning mentor (`advice`); `UsesTools()` returns `false` | None (advisory text only) |
| `memorist` (`MsgchainTypeMemorist` -> `pconfig.OptionsTypeSearcher`) | `GetMemoristHandler` / `performMemorist` | Recalls prior context (`memorist_result`); lacks a standalone `pconfig` entry | `search_in_memory`, `graphiti_search` |
| `enricher` | `performEnricher` | Pulls supporting context prior to delegation (`enricher_result`) | Vector and graph retrieval |
| `generator` / `refiner` | `performSubtasksGenerator` / `performSubtasksRefiner` | Splits tasks into up to `TasksNumberLimit` (`15`) subtasks (`subtask_list`) and edits queue (`subtask_patch`) | Structured output tools |
| `reflector` | `performAgentChain` reflector path | Forces graceful termination on loop/iteration ceilings (`UsesTools() == false`) | None (termination prompt) |
| `assistant` | `controller/assistant.go`, `tools/flow_manager.go` | Interactive flow controller (`get_flow_status`, `stop_flow`, `submit_flow_input`, `patch_flow_subtasks`, `wait_flow_completion`) | Optional delegation (`useAgents`) |
| `simple` / `simple_json` | `performSimpleChain` / `performTaskResultReporter` | Image selection, flow titling, chain compaction, final reporting (`report_result`) | Structured output / none |

### Tool Registry Classification (`backend/pkg/tools/registry.go`)
PentAGI groups its 43 registered tools into seven `ToolType` categories inside `toolsTypeMapping`:

| `ToolType` Category | Registered Tools (Verified in `registry.go`) | Execution Boundary |
|---|---|---|
| `environment` | `terminal`, `file`, plus 5 assistant tools (`get_flow_status`, `stop_flow`, `submit_flow_input`, `patch_flow_subtasks`, `wait_flow_completion`) | First 2 run in the worker via `ContainerExecCreate`/tar copy; the 5 act on backend DB/controller state |
| `search_network` | `browser`, `web_search`, `google`, `duckduckgo`, `tavily`, `firecrawl`, `traversaal`, `perplexity`, `searxng`, `sploitus` | Backend HTTP clients (`PROXY_URL`) or headless `scraper` (bypasses `PROXY_URL`) |
| `search_vector_db` | `search_in_memory`, `search_guide`, `search_answer`, `search_code`, `graphiti_search` | Local `pgvector` embeddings or Graphiti/Neo4j HTTP API |
| `store_vector_db` | `store_guide`, `store_answer`, `store_code` | Persists documents and metadata into `langchain_pg_embedding` |
| `agent` | `pentester`, `coder`, `maintenance`, `search`, `memorist`, `advice` | Spawns nested specialist agent chains inside the Go backend |
| `store_agent_result` | `hack_result`, `code_result`, `maintenance_result`, `search_result`, `memorist_result`, `enricher_result`, `report_result`, `subtask_list`, `subtask_patch` | Returns structured results and updates Postgres task/subtask state |
| `barrier` | `done`, `ask` | Ends subtask execution or blocks flow into `waiting` state for human input |

### Queues, Retries, Limits, and Multi-Tenancy
- **Flow Serialization and Lifetimes**: Each active flow holds a single-slot `flowEntry` channel lock (`backend/pkg/controller/flows.go`) and a dedicated `flowWorker.worker()` loop (`flow.go`) with `flowInputTimeout = 1s`. Hard timeouts bound background work: `flowPrepareTimeout = 30m`, `flowFinishTimeout = 5m`, `FlowDeleteGrace = 30s`, and `flowLeftoversTimeout = 30s`.
- **Retries and Loop Guardrails**: `retryTransient` (`backend/pkg/providers/retry.go`) retries transient model errors up to 3 times (`maxRetriesToCallSimpleChain = 3`, `delayBetweenRetries = 5s`) and exits immediately on `context.Canceled` or deterministic 4xx / schema rejections (`isDeterministicError`). Agent loops cap at `MAX_GENERAL_AGENT_TOOL_CALLS = 100` for general roles and `MAX_LIMITED_AGENT_TOOL_CALLS = 20` for limited roles, triggering reflector shutdown during the last 3 turns (`maxAgentShutdownIterations = 3`). `ExecutionMonitor` defaults on (`EXECUTION_MONITOR_SAME_TOOL_LIMIT = 20`, `EXECUTION_MONITOR_TOTAL_TOOL_LIMIT = 40`), backed by `repeatingDetector` (`maxSoftDetectionsBeforeAbort = 4`). Assistant flow waits default to `1m` and cap at `1h` (`tools/flow_manager.go`).
- **Tenant Namespacing**: Optional `TENANT_ID` (`backend/pkg/config/tenant.go`, regex `^[a-z][a-z0-9_]{0,31}$`) scopes Postgres schemas (`database.EnsureTenantSchema`), Docker labels and container names (`ScopedName`), cookie names, auth salt (`AuthSalt`), and Graphiti `GroupID` (`<tenant>-flow-<id>`). Single-instance installs leave `TENANT_ID` empty.

## 3. State-Transition and Execution-Flow Map

Flows, tasks, and subtasks share a five-state machine (`created`, `running`, `waiting`, `finished`, `failed`), while `toolcalls` tracks `received -> running -> finished | failed`.

```text
[1] HTTP / GraphQL / WS Ingress (backend/pkg/server/router.go)
    REST POST /api/v1/flows -> services.FlowService.CreateFlow
    GraphQL ANY /api/v1/graphql -> services.GraphqlService.ServeGraphql
        |
        v
[2] Flow Reservation & Sandbox Provisioning (controller/flows.go, flow.go)
    flowController.CreateFlow -> reserveFlow (INSERT flows status='created')
    -> buildFlowWorker (Langfuse trace, provider init, imagePolicy.resolve)
    -> flowToolsExecutor.Prepare (backend/pkg/tools/tools.go)
        -> docker.WorkerSpec (backend/pkg/docker/worker_spec.go)
        -> dockerClient.RunContainer (backend/pkg/docker/client.go)
        -> syncMissingFiles (tar-copies uploads/ and resources/ into /work)
        |
        v
[3] Task & Subtask Execution Loop (controller/flow.go, task.go, subtask.go)
    flowWorker.worker -> processInput -> execTask -> taskWorker.Run
    -> performSubtasksGenerator (creates subtasks rows, TasksNumberLimit=15)
    -> loop (capped at TasksNumberLimit + 3):
         stc.PopSubtask -> deliverNotes -> subtaskWorker.Run (status='running')
         -> flowProvider.PerformAgentChain -> performAgentChain (performer.go)
            -> tool dispatch via tools.ContextToolsExecutor (tools/executor.go):
               * terminal / file -> terminal.Handle -> ExecCommand (tools/terminal.go)
                 -> docker.FlowCommand -> ContainerExecCreate / ContainerExecAttach
               * browser -> browser.Handle -> ContentMD/HTML/Links + getScreenshot (tools/browser.go)
               * web_search -> searchers.* (tools/searchers/*.go)
               * memory / graphiti_search -> pgvector or graphiti.Client (pkg/graphiti/client.go)
               * pentester / coder / installer / searcher / memorist / advice -> nested chains
         -> barrier tools: 'ask' sets status='waiting' (propagated to task & flow); 'done' completes subtask
         -> stc.RefineSubtasks -> performSubtasksRefiner
    -> taskWorker.writeResult -> performTaskResultReporter (status='finished' | 'failed')
        |
        v
[4] Stop & Teardown (controller/flow.go, flow_finish.go, docker/client.go)
    flowWorker.Stop -> killFlowCommands -> dockerClient.KillFlowCommands
      (signals worker PIDs whose /proc/<pid>/oom_score_adj equals base+1)
    flowWorker.Finish / finishUnloadedFlow -> releaseFlowContainers
      -> dockerClient.RemoveContainer (StopContainer + ContainerRemove Force/RemoveVolumes)
```

## 4. Entry Points, Integrations, and Network / Data Flows

### HTTP, GraphQL, and Auth Tiers (`backend/pkg/server/router.go`)
- **Public Group** (`/api/v1`, `TryAuth`): Exposes `GET /info`, `/auth/*` (`login`, `logout`, `authorize`, `login-callback`, `logout-callback`), plus developer docs `GET /graphql/playground` and `GET /swagger/*any`. Neither playground nor Swagger sits behind an admin role guard in `router.go`.
- **Token Tier** (`AuthTokenRequired`: Bearer HS256 JWT or session cookie): Serves `ANY /graphql` (HTTP + WebSocket subscriptions; `maxGraphqlBodyBytes = 16 MiB`, plus `graphql_limits.go` and `graphql_introspection.go` capping `256 KiB` query bytes, `2000` tokens, `1000` repeated pairs, `20000` complexity, `10` field copies, `2` introspection list levels, and one `__schema` selection), `/flows`, `/flows/:flowID/files/*` (browse container, upload, download, pull, delete), `/tasks`, `/subtasks`, `/containers`, `/toolcalls`, `/assistants`, `/knowledge`, `/providers`, `/settings`, `/prompts`, `/anonymize`, `/analytics`, and log/screenshot routes.
- **User Tier** (`AuthUserRequired`: session cookie only): Gates `/roles`, `/users`, `/tokens`, and `/user/password|email|name`. Keeping account and token administration off `tokenTier` blocks a stolen Bearer JWT from minting admin accounts.
- **Brute-Force Guard**: `LoginGuard` (`backend/pkg/server/auth/login_guard.go`) tracks per-account and per-IP attempts in memory (`maxGuardEntries = 4096`). Accurate source IPs rely on `TRUSTED_PROXIES` (`router.go:newEngine`).

### External Integrations and Outbound Channels
- **LLM & Embedding Backends** (`backend/pkg/providers/`): OpenAI, Anthropic (including token federation in `anthropic/federation.go`), Gemini, AWS Bedrock, DeepSeek, GLM, Kimi, Qwen, MiniMax, Mistral, xAI, Ollama, and custom OpenAI-compatible gateways.
- **Search Engines** (`backend/pkg/tools/searchers/`): DuckDuckGo (default enabled), Google Custom Search, Tavily, Firecrawl, Perplexity, Traversaal, SearxNG, Sploitus, and an optional internal browser-assisted summarizer.
- **Headless Scraper** (`docker-compose.yml`, `backend/pkg/tools/browser.go`): Runs `vxcontrol/scraper:latest` (`127.0.0.1:9443 -> 443`, `shm_size: 2g`) with default Basic Auth `someuser`/`somepass`. `browser.resolveUrl` routes RFC1918/loopback IPs, `localhost` substrings, single-label hostnames, and 11 local zones (`.localdomain`, `.local`, `.lan`, `.htb`, `.dev`, `.test`, `.corp`, `.example`, `.invalid`, `.internal`, `.home.arpa`) to `SCRAPER_PRIVATE_URL` and all other hosts to `SCRAPER_PUBLIC_URL`.
- **Update Check Service** (`backend/pkg/server/update/update.go`): Periodically posts `INSTALLATION_ID`, build version, platform, and numeric installation counts (`database.GetInstanceSummary`) to `UPDATE_SERVER_HOST` (`update.pentagi.com`, path `/api/v1/proxy/updates/pentagi/check`). Setting `UPDATE_CHECK_INTERVAL=0` stops server checks; the installer still checks when invoked.
- **Custom External Functions**: `tools.Functions` (`backend/pkg/tools/tools.go`) supports per-flow `ExternalFunction` entries carrying arbitrary webhook URLs, timeouts, and JSON schemas.

### Compose Stack Footprint and Exposed Services
PentAGI splits optional capabilities across four Compose manifests:

| Compose File | Services & Default Images | Default Bindings / Networks | Key Defensive Concern |
|---|---|---|---|
| `docker-compose.yml` | `pentagi` (`vxcontrol/pentagi:latest`), `pgvector` (`vxcontrol/pgvector:latest`), `pgexporter`, `scraper` (`vxcontrol/scraper:latest`) | `127.0.0.1:8443`, `5432`, `9187`, `9443`; `pentagi-network`, `observability-network`, `langfuse-network` | Main container runs `root:root` with `/var/run/docker.sock`; default DB and scraper credentials |
| `docker-compose-graphiti.yml` | `neo4j` (`neo4j`), `graphiti` (`vxcontrol/graphiti:latest`) | `127.0.0.1:7474`, `7687`, `8000`; `pentagi-network` | Default `neo4j`/`devpassword`; Graphiti forwards LLM and embedding traffic directly without `PROXY_URL` |
| `docker-compose-langfuse.yml` | `langfuse-web`, `langfuse-worker`, `clickhouse`, `minio`, `redis`, `postgres` | `langfuse-network`, `pentagi-network` | Stores full prompts, tool arguments, and findings across multiple stateful data stores |
| `docker-compose-observability.yml` | `grafana`, `node-exporter`, `cadvisor`, `otel`, `victoriametrics`, `clickstore`, `loki`, `jaeger` | `observability-network`, `langfuse-network`, `pentagi-network` | Plaintext OTLP gRPC ingestion (`insecure.NewCredentials()`) and host metrics via `cadvisor`/`node-exporter` |

### Verified `PROXY_URL` Routing and Exact Bypass Surfaces
Never treat `PROXY_URL` as a complete egress chokepoint. Source audit proves seven bypass or partial paths:

| Traffic Path | Source File and Symbol | Uses `PROXY_URL`? | Verified Egress Behavior |
|---|---|---|---|
| LLM & embedding providers | `backend/pkg/system/utils.go` (`GetHTTPClient`) | **Yes** | Applies `cfg.ProxyURL`, `EXTERNAL_SSL_CA_PATH`, and `EXTERNAL_SSL_INSECURE` |
| Web searchers (8 external engines) | `backend/pkg/tools/searchers/*.go` -> `GetHTTPClient` | **Yes** | Routes via `cfg.ProxyURL` (optional `internal` mode calls `scraper` directly) |
| Update service & installer cloud | `backend/pkg/server/update/update.go`, `cmd/installer/cloud/client.go` | **Yes** | Explicitly binds `transport.Proxy = http.ProxyURL(parsed)` |
| Worker sandbox containers | `backend/pkg/docker/client.go` (`RunContainer`) | **BYPASS** | Never passes `PROXY_URL` into worker `config.Env`; CLI tools exit directly over Docker bridge or `host` network |
| Headless browser / scraper | `backend/pkg/tools/browser.go` (`callScraper`), `docker-compose.yml` | **BYPASS** | Creates raw `&http.Client` with `InsecureSkipVerify: true` and no `Proxy`; scraper container has no proxy env |
| Graphiti & Neo4j | `backend/pkg/graphiti/client.go` (`NewClient`), `docker-compose-graphiti.yml` | **BYPASS** | `graphiti-go-client` omits `PROXY_URL`; Graphiti container reaches Neo4j and upstream LLM/embedding APIs directly |
| OAuth (GitHub & Google) | `backend/pkg/server/oauth/github.go`, `google.go`, `client.go` | **BYPASS** | Uses `http.DefaultClient` (`githubEmailResolver`) and default `oauth2` / `go-oidc` HTTP transports |
| Langfuse exporter | `backend/pkg/observability/lfclient.go` (`NewLangfuseClient`) | **BYPASS** | Builds custom `&http.Transport` with CA pool and `EXTERNAL_SSL_INSECURE`, without a `Proxy` callback (standalone `langfuse/client.go` sets `InsecureSkipVerify: true`) |
| OpenTelemetry (OTLP) | `backend/pkg/observability/otelclient.go` (`NewTelemetryClient`) | **BYPASS** | Dials gRPC directly using `insecure.NewCredentials()` (plaintext, no HTTP proxy) |
| Anthropic federation fallback / Gemini doors | `anthropic/federation.go` (`FederatedBearer`), `routing_doors.go` (`geminiServedModels`) | **Partial Bypass** | Falls back to `http.DefaultClient` / `http.DefaultTransport` on nil client or default transport path |

## 5. Runtime Footprint and Security / Trust Boundaries

1. **Host Docker Socket Exposure**: `Dockerfile` sets `USER pentagi`, yet `docker-compose.yml` overrides it with `user: root:root` and bind-mounts `/var/run/docker.sock`. Compromise of the backend container gives full host Docker control unless re-pointed to a remote TLS daemon (`DOCKER_HOST`, `DOCKER_TLS_VERIFY`, `DOCKER_CERT_PATH`).
2. **Worker Capability Set and Omitted `no-new-privileges`** (`backend/pkg/docker/worker_spec.go`, `client.go`): Workers boot `tail -f /dev/null` with `CapDrop: ["ALL"]`, `PidsLimit: 2048`, `RestartPolicyOnFailure(5)`, and 14 added capabilities (`CHOWN`, `DAC_OVERRIDE`, `FSETID`, `FOWNER`, `NET_RAW`, `SETGID`, `SETUID`, `SETFCAP`, `SETPCAP`, `NET_BIND_SERVICE`, `SYS_CHROOT`, `KILL`, `AUDIT_WRITE`, `SYS_PTRACE`), plus `NET_ADMIN` if `DOCKER_NET_ADMIN=true`. `no-new-privileges` is deliberately omitted in `client.go` to keep `sudo`/SUID testing functional inside workers.
3. **Docker-in-Docker (`DOCKER_INSIDE`) Boundary** (`backend/pkg/docker/worker_daemon.go`, `sandbox.go`, `client.go`, `config.go`): Off by default (`false`). `decideSandbox()` (`sandbox.go:226-286`, `client.go:213`) fails closed when `DOCKER_INSIDE_HOST` is blank, so enabling `DOCKER_SOCKET` alone mounts nothing. Combining both variables bypasses that guard and bind-mounts the host socket alongside the remote endpoint; `logWorkerDaemonIsolation` warns an escaped worker can launch privileged containers on the host. Safe isolation requires a dedicated daemon via that endpoint (no host socket), read-only TLS certs (`DOCKER_INSIDE_TLS_VERIFY`, `DOCKER_INSIDE_CERT_PATH`), and `DOCKER_INSIDE_POLICY_TESTS=true` (`sandbox_probe.sh` via `probeSandbox`, disabling access on probe failure, matching `orchestratorDaemonID`, or failed checks).
4. **Published Worker Ports and Host Networking** (`backend/pkg/docker/client.go`): `GetPrimaryContainerPorts` exposes 2 TCP ports per flow starting at `DOCKER_PORTS_BASE` (`28000`) on `DOCKER_PUBLIC_IP` (default `0.0.0.0`, listening on all host interfaces). Setting `DOCKER_NETWORK=host` hands workers direct access to the host network stack.
5. **Unrestricted LLM Image Selection** (`backend/pkg/providers/image_selection.go`): Default `DOCKER_IMAGE_SELECTION_MODE=llm` with an empty `DOCKER_ALLOWED_IMAGES` lets the model pick arbitrary container images via `image_chooser.tmpl` (falling back to `vxcontrol/kali-linux` or `debian:latest`). Only `DOCKER_IMAGE_SELECTION_MODE=fixed` or an explicit `DOCKER_ALLOWED_IMAGES` allow-list (`sameRepository` check) blocks arbitrary image pulls.
6. **Publicly Derivable Session and JWT Keys When Unsalted** (`backend/pkg/server/auth/session.go`): Both `MakeCookieStoreKey` and `MakeJWTSigningKey` run PBKDF2-HMAC-SHA512 over hardcoded literals concatenated with `COOKIE_SIGNING_SALT` (plus `TENANT_ID`). When `COOKIE_SIGNING_SALT` is unset, any attacker reading public source can derive the exact cookie encryption/HMAC keys and HS256 JWT signing key.
7. **Default Credentials, Wildcard CORS, and Secret Storage**: Initial SQL seeds `admin@pentagi.com` (`password_change_required=true`). `config.go` defaults `DATABASE_URL` to `pentagiuser`/`pentagipass`, Compose overrides it to `postgres`/`postgres` (both `sslmode=disable`), alongside scraper `someuser`/`somepass`, Neo4j `neo4j`/`devpassword`, and `CORS_ORIGINS=*`. While `config.GetSecretPatterns()` feeds `vxcontrol/cloud/anonymizer` redaction, live provider, OAuth, and DB secrets sit in `.env` (`godotenv.Load()`) and process env vars.
8. **Cleanup Asymmetry**: `RemoveContainer` deletes containers and anonymous volumes (`RemoveVolumes: true`, `Force: true`), but host bind directories (`DATA_DIR/flow-<id>`), screenshots (`DATA_DIR/screenshots/`), PostgreSQL/`pgvector` tables, and Neo4j graphs remain on disk after flow completion.

## 6. Observable Execution Side Effects

Active PentAGI runs leave distinct footprints across hosts, containers, databases, and targets:
- **Container & Workspace Artifacts**: Primary containers named `<tenant->pentagi-terminal-<flowID>` carry 8-character CRC32 hex hostnames, `10m x 5` worker JSON logs (`50m x 7` for Compose services), `/work` mounts (`DATA_DIR/flow-<id>` or `<name>-data` volumes), synced files under `/work/uploads/` and `/work/resources/`, and `DATA_DIR/installation_id`.
- **Worker Process Marking and Detached Jobs**: `FlowCommand` (`backend/pkg/docker/flow_commands.go`) wraps task commands with `trap "" HUP` and increments `/proc/self/oom_score_adj` by 1 so `KillFlowCommands` can sweep child trees on stop. Detached invocations (`detach=true` in `tools/terminal.go`) run under `context.WithoutCancel(ctx)`, allowing background jobs to survive cancelled tool calls up to `maxExplicitExecCommandTimeout` (`3h`).
- **Browser & Target Application Effects**: Every `browser` tool call triggers parallel content extraction (`/markdown`, `/html`, or `/links`) and full-page `/screenshot` requests against `scraper`, persisting PNGs in `DATA_DIR/screenshots/`. On target systems, live flows can create scanner bursts, mutated rows, test accounts, session churn, and application error spikes.
- **Outbound Egress Fan-Out**: Single flows generate concurrent traffic to LLM APIs, embedding endpoints, 8+ search providers (including Sploitus exploit queries), `update.pentagi.com`, optional Langfuse/OTLP collectors, and direct target hosts.

## 7. Telemetry and Forensic Artifacts

### PostgreSQL and `pgvector` Schema (`backend/migrations/sql/`)
| Artifact Store | Key Tables / Objects | Forensic and Correlation Fields |
|---|---|---|
| Core Orchestration | `flows`, `tasks`, `subtasks`, `assistants` | `flows.id`, `flows.trace_id`, `flows.user_id`, `flows.status`, `flows.model_provider`, `flows.deleted_at`, `created_at`/`updated_at` |
| Container & Command Audit | `containers`, `toolcalls`, `termlogs` | `containers.local_id`, `containers.image`, `containers.local_dir`; `toolcalls.call_id`, `name`, `args`, `result`, `duration_seconds`; `termlogs` (`flow_id`, `task_id`, `subtask_id`, `container_id`, `stdin`/`stdout`) |
| Agent & Search Audit | `msgchains`, `msglogs`, `agentlogs`, `assistantlogs`, `searchlogs`, `vecstorelogs`, `screenshots` | `msgchains.type` plus token/cache/cost/duration columns; `searchlogs.engine`/`query`; `screenshots.name`/`url`/`task_id`/`subtask_id` |
| Identity & Tokens | `users`, `roles`, `privileges`, `api_tokens`, `providers`, `user_resources` | `users.mail`/`hash`/`type`/`session_generation`; `api_tokens.token_id`/`status`/`ttl`/`role_id` |
| Vector Memory (`pgvector`) | `langchain_pg_collection` (`name='langchain'`), `langchain_pg_embedding` | `cmetadata` JSON (`backend/pkg/database/knowledge/knowledge.go`): `doc_type`, `user_id`, `flow_id`, `task_id`, `subtask_id`, `guide_type`, `answer_type`, `code_lang`, `manual` |

### Graph, Tracing, and Cross-Store Pivots
- **Graphiti / Neo4j**: Episodes rendered from `backend/pkg/templates/graphiti/tool_execution.tmpl` and `agent_response.tmpl` store tool names, arguments, agent role, status, results, `TaskID`, and `SubtaskID`, isolated by `GroupID` (`<tenant->flow-<flowID>`).
- **Langfuse & OpenTelemetry**: `buildFlowWorker` tags Langfuse traces with `session_id = <tenant->flow-<flowID>>`, `user_id`, `flow_id`, `user_email`, `user_name`, `user_hash`, `user_role`, `provider_name`, and `provider_type`, nesting `agent`, `tool`, `span`, and `event` observations (`tools/executor.go`). OTEL emits Go/process metrics, structured `logrus` logs, and spans (`controller.reserveFlow`, `controller.buildFlowWorker`, `providers.flowProvider.performAgentChain`) over OTLP gRPC (`observability/otelclient.go`).
- **End-to-End Pivot Path**: Join `flows.trace_id` / `flows.id` -> `tasks.id` -> `subtasks.id` -> `msgchains.id` -> `toolcalls.call_id` -> `containers.local_id` -> `termlogs` / `screenshots` / `langchain_pg_embedding.cmetadata` / Graphiti `GroupID`.

### Operator Read-Only Forensic Checkpoints
When triaging an authorized or suspected PentAGI deployment, collect read-only exports across five planes:
1. **Database Plane**: Export filtered rows from `flows`, `containers`, `toolcalls`, `termlogs`, `searchlogs`, `screenshots`, and `api_tokens` (scoped to the tenant schema if `TENANT_ID` is set). Check `flows.deleted_at` so soft-deleted flows are not missed.
2. **Vector & Graph Plane**: Filter `langchain_pg_embedding.cmetadata` by `flow_id`, `user_id`, and `manual` (`false` indicates agent-stored memory). Query Neo4j nodes matching `group_id = '<tenant->flow-<id>'`.
3. **Container Daemon Plane**: Capture `docker ps -a`, `docker inspect` (`HostConfig.Binds`, `CapAdd`, `PortBindings`, `NetworkMode`, `PidsLimit`, `Config.Env`), and `docker volume ls` for `*-terminal-*-data` volumes.
4. **Host Workspace Plane**: Inventory `DATA_DIR/flow-*`, `DATA_DIR/screenshots/`, and `DATA_DIR/installation_id` with SHA-256 hashes before cleanup.
5. **Network & Perimeter Plane**: Pull firewall, DNS, and WAF logs covering worker container IPs, `scraper` container IPs, and `graphiti` IPs, not just `PROXY_URL` access logs.

## 8. Multi-Layer Detection and Correlation Guidance

Never attribute activity to PentAGI from one User-Agent, one header, or a single 404 burst. Require **at least three independent signals spanning two or more telemetry layers**:

| Telemetry Layer | High-Signal Observable | Required Corroboration |
|---|---|---|
| Perimeter / WAF + App | Paired headless render (content fetch + full-page screenshot) from one source IP alongside rapid CLI tool probes against the same paths | Correlate with auth logs, error spikes, or container egress timestamps |
| Host / Docker + Egress | `*-terminal-*` containers running `tail -f /dev/null`, `CapAdd` (`NET_RAW`, `SYS_PTRACE`), ports `28000+`, `/proc/<pid>/oom_score_adj` shifts during `exec` | Pair with firewall logs showing direct egress bypassing `PROXY_URL` |
| Control Plane + Egress | Long-lived LLM POST bursts (`HTTP_CLIENT_TIMEOUT=600s`) plus Sploitus/Tavily/DuckDuckGo queries immediately framing target probes | Confirm via Postgres `toolcalls`/`searchlogs` or proxy DNS logs |
| API / Identity | Bearer HS256 JWTs or session cookies opening `/api/v1/graphql` WebSocket subscriptions and spawning flows outside approved windows | Cross-check `users`, `api_tokens`, and reverse-proxy access logs |

## 9. Konoha MCP Tool Capability Mapping and Collection Gaps

| Defensive Investigation Task | Real Konoha MCP Tool(s) | Coverage Status | Collection Gap / Operator Requirement |
|---|---|---|---|
| Read compose files, env templates, Go handlers, configs | `read_file_head`, `read_file_range`, `find_files_clean`, `file_info`, `get_file_structure` | **Supported (Local Files)** | Needs local checkout or operator-exported config bundle |
| Trace proxy bypasses, capability lists, auth logic in code | `token_efficient_grep`, `code_search`, `code_symbol`, `code_impact` | **Supported (Static Code)** | Static inspection only; no live process or remote host access |
| Audit secret exposure and local vault posture | `vault_list`, `vault_run`, `akatsuki` | **Supported (Local Scope)** | Cannot inspect cloud KMS, remote `.env` files, or production vaults |
| Look up advisories, CVEs, and vendor docs | `web_search` | **Supported (External Intel)** | Public reference only; never proves target-side impact |
| Verify defensive documentation quality and anti-slop | `docs_ai_detector`, `anti_slop` | **Supported (Docs QA)** | Local documentation checks only |
| Inspect live Docker daemon, container logs, host `/proc` | *None in Konoha MCP manifest* | **Coverage Gap** | **Operator-Supplied**: export `docker inspect`, container logs, or EDR data |
| Query live Postgres/`pgvector`, Neo4j, Langfuse, OTEL/Loki/Jaeger | *None in Konoha MCP manifest* | **Coverage Gap** | **Operator-Supplied**: run read-only SQL/Cypher/API exports manually |
| Inspect WAF, corporate proxy, DNS, firewall, or SIEM telemetry | *None in Konoha MCP manifest* | **Coverage Gap** | **Operator-Supplied**: provide filtered SIEM/WAF/proxy log extracts |

## 10. False-Positive Considerations and Attribution Limitations

Keep every finding strictly inside one of five epistemic buckets:
1. **Source-Verified Behavior**: Facts proven directly in commit `bfe9bf15a5748c71d265cad6c1ef8eab293ce98b` (such as `browser.callScraper` bypassing `PROXY_URL`, `session.go` PBKDF2 key derivation, or `worker_spec.go` capabilities).
2. **Documentation Claims**: Upstream README, `EULA.md`, or deployment guide statements that stay unverified until confirmed on the live stack.
3. **Evidence-Backed Inference**: Correlated multi-layer telemetry pointing toward automated pentest tooling (paired scraper fetches + CLI scans + LLM egress) without direct PentAGI DB access.
4. **Confirmed Target-Side Impact**: Target app logs, DB diffs, or host artifacts proving real state mutation, unauthorized access, or outage. Never treat an agent's own report as proof of compromise.
5. **Unknown / Unavailable Evidence**: Unlogged proxy bypasses, pruned containers, missing SIEM windows, or disabled Langfuse/OTEL/Graphiti stores. State these gaps explicitly instead of speculating.

**Frequent False Positives**: Playwright synthetic monitors, scheduled CI DAST scanners, authorized Kali jump hosts, and developer DinD runners trigger isolated signatures. Always verify approved change tickets and require multi-layer correlation.

## 11. Coverage Gaps and Blind Spots

- **Proxy Bypass Blind Spot**: Monitoring only `PROXY_URL` misses worker scans, scraper fetches, Graphiti/Neo4j queries, OAuth exchanges, Langfuse batches, and OTLP gRPC streams.
- **Transient Container Churn**: `RemoveContainer` removes completed worker containers and volumes immediately. Without host Docker audit logs or Postgres `termlogs`/`toolcalls` retention, short-lived workers leave minimal container-layer trace.
- **Detached Command Drift**: Background commands (`detach=true`) ignore tool context cancellation (`context.WithoutCancel`), causing target traffic after a subtask appears stopped.
- **Optional Observability Defaults**: Langfuse, OTEL, and Graphiti all default off. Minimal installs rely entirely on Postgres tables and local Docker JSON logs.
- **External Provider Retention**: Prompts, tool output, and target snippets forwarded to external LLM or search vendors leave local audit control and cannot be verified solely from internal logs.

## 12. Defensive Mitigation and Verification Playbook (Operator-Led Manual Heal Only)

**Hard Guardrail**: Every action below is performed manually by an authorized human operator under change control. Konoha provides zero remote executors, zero unattended autoheal, and zero autonomous production mutation.

### A. Hardening an Authorized Self-Hosted PentAGI Deployment
1. **Rotate Secrets and Eliminate Default Keys**:
   - Set a random 32+ byte `COOKIE_SIGNING_SALT` before boot. Replace default `admin@pentagi.com`, Postgres, Neo4j, and `scraper` Basic Auth credentials, and enable Postgres TLS (`sslmode=require` or stronger).
   - *Validation*: Confirm non-empty `COOKIE_SIGNING_SALT` in secret management and verify pre-rotation cookies and HS256 JWTs fail with HTTP `401`.
   - *Rollback*: Revert only in isolated staging and force session revocation via `users.session_generation` and `api_tokens.status='revoked'`.
2. **Tighten Docker and Worker Boundaries**:
   - Keep `DOCKER_INSIDE=false`. If container-inside-container work is unavoidable, unset `DOCKER_SOCKET`, point `DOCKER_INSIDE_HOST` at an isolated TLS worker-node daemon behind an authorization plugin, and set `DOCKER_INSIDE_POLICY_TESTS=true`.
   - Set `DOCKER_PUBLIC_IP=127.0.0.1` instead of `0.0.0.0`, forbid `DOCKER_NETWORK=host`, and enforce `DOCKER_IMAGE_SELECTION_MODE=fixed` plus an explicit `DOCKER_ALLOWED_IMAGES` list.
   - *Validation*: Verify startup logs show `logSeparateDaemon` and passing `sandbox_probe.sh` results; confirm `docker inspect` on a test worker lists `127.0.0.1` port bindings, `PidsLimit: 2048`, and only allowed images.
   - *Rollback*: Restore the previous Compose/env revision and restart PentAGI in a maintenance window.
3. **Enforce Network-Layer Egress and API Controls**:
   - Place worker containers, `scraper`, and `graphiti` behind host or network firewalls that allow only approved staging CIDRs and required LLM/search endpoints rather than relying on `PROXY_URL`.
   - Lock `CORS_ORIGINS` to the UI origin, set `TRUSTED_PROXIES`, enable `SERVER_USE_SSL=true`, leave `PPROF_ADDR` unset, restrict `/api/v1/swagger/*` and `/api/v1/graphql/playground` at the reverse proxy, and set `UPDATE_CHECK_INTERVAL=0` in air-gapped networks.
   - *Validation*: Run negative egress tests from a worker container and `scraper` against non-allowlisted destinations; confirm unauthorized Swagger/Playground calls receive `403`/`404` at the reverse proxy.
   - *Rollback*: Re-apply the prior firewall or reverse-proxy config snapshot.

### B. Hardening Target Applications Against Unauthorized Probing
1. Enforce object- and tenant-level authorization on every REST and GraphQL resolver, retain existing GraphQL bounds alongside gateway alias/rate controls, and enforce tiered rate limits plus lockout on login endpoints.
2. Restrict authorized PentAGI runs to isolated staging environments with synthetic test data; never point PentAGI at production databases or untrusted codebases.

### C. Fresh Post-Forensic Verification Checklist
Run a clean verification pass on newly collected evidence after manual remediation:
1. Confirm zero orphaned `*-terminal-*` containers remain on the daemon and verify `DATA_DIR/flow-*` and `DATA_DIR/screenshots/` retention or sanitized cleanup per policy.
2. Audit `users` and `api_tokens` for unexpected active accounts or tokens; confirm rotated `COOKIE_SIGNING_SALT` invalidates every prior session.
3. Re-test egress firewall enforcement from both a fresh worker container and `scraper` to verify zero remaining proxy-bypass leaks.
4. Archive correlated artifacts (`flows.trace_id`, `toolcalls`, `termlogs`, WAF/firewall logs) tagged with explicit epistemic labels (`Source-Verified`, `Evidence-Backed Inference`, `Confirmed Impact`, `Unknown`).
