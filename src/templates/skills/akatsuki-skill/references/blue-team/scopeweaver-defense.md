---
name: akatsuki-skill/blue-team/scopeweaver-defense
description: Source-verified Blue-Team defensive dossier for cskwork/scopeweaver covering Go/Next.js multi-agent orchestration, ARTEX lineage, plaintext go-mitmproxy recording, intercept policy gaps, forensic artifacts, multi-signal detection, Konoha MCP mapping, and operator-led remediation.
---

# ScopeWeaver Blue-Team Defensive Dossier

## 1. Purpose and scope

Use this dossier strictly in Blue Mode to review authorized staging deployments, harden target applications, and investigate suspected ScopeWeaver activity. Every material statement comes from static inspection of the pinned commit below and distinguishes verified code behavior from documentation claims, inferences, hypotheses, and unknowns. No upstream code, prompts, or offensive recipes are reproduced here.

## 2. Research provenance

| Field | Value | Epistemic Label |
|---|---|---|
| Canonical URL | `https://github.com/cskwork/scopeweaver` (`go.mod` module `github.com/cskwork/scopeweaver`) | `source-verified` |
| Branch and Commit SHA | `main`, `83a13036bee55e9b773a1497c0faebeabc100df1` | `source-verified` |
| Commit Date (UTC) | `2026-12-25T11:36:45Z` (local `2026-12-25T20:36:45+09:00`, Merge PR #137) | `source-verified` |
| Static Research Date | `2026-12-26` | `source-verified` |
| Status | Active self-hosted backend (`version = "dev"` default in `cmd/scopeweaver/main.go`) | `source-verified` |
| License and Notices | `AGPL-3.0` (`LICENSE`); vendored/modified `github.com/Autumn-27/norma v0.4.3` (Apache-2.0) in `third_party/norma/`, `shadcn 4.12.0` MIT stylesheet (`THIRD_PARTY_NOTICES.txt`), AegisHook `CallDetail.vue` reuse (`README.md`) | `source-verified` |
| Lineage Note | Retains legacy `ARTEX` identifiers (`ARTEX_LLM_*`, `POSTGRES_USER:-artex`, JWT `Subject: "ARTEX"`, `artex_token` cookie) | `source-verified` |
| Posture | Reference-only defensive research; repository files were never executed, installed, built, or imported | `source-verified` |

## 3. Project architecture

ScopeWeaver runs a single Go 1.26.3 backend (`cmd/scopeweaver/main.go`) paired with an embedded static Next.js frontend (`-tags embedui` in `Dockerfile`), a PostgreSQL 16 graph store (`SCOPEWEAVER_PG_DSN`), and a local SQLite plus blob traffic recorder (`traffic/traffic.go`). Built-in agents are seeded in `db/db.go:184-208` as `goals` (objective decomposition), `planner` (frontier intent loop), `mainagent` (human steering interface), `worker` (executes one intent and writes facts back), `auto` (platform assistant for tasks, skills, tools, MCP rows), and `pentest` (standalone assessment agent with interactive shell enabled by default). An editable `retester` conversation agent (`agent/retester.go:4`) handles isolated finding re-checks.

State transitions execute inside `server/engine.go` with per-task lifecycle locks (`server/manager.go:24-66`). Delete barriers, pause flags, and deadline contexts keep concurrent workers consistent. PostgreSQL persists task graphs (`explorations`, `exploration_nodes`, `exploration_edges`, `exploration_anchors`, `task_scope`, `findings`, `finding_retests`, `intercept_rules`, `intercept_pending` in `db/schema.sql`), while cold-graph folding (`agent/coldgraph.go:45-183`) ages settled nodes past configurable round thresholds. Every tool handler passes through `guardPanic` (`agent/assembly.go:64-86`) and `guard.Guard` PreToolUse/PostToolUse hooks (`guard/guard.go:48-77`).

## 4. Implemented methodology

Task execution follows a graph-driven loop (`source-verified`):

1. **Goal and scope setup**: `goals` decomposes the task objective into verifiable subgoals while `asset_intercept_rules` and `task_scope` store allow/block rules (`db/db.go:286-312`).
2. **Planning and delegation**: `planner` reviews graph overviews and `TriggerEvent` batches (`agent/planner.go:164-322`), scheduling exploration intents for `worker` slots.
3. **Execution and interception**: `worker` runs tool calls under `guard.Guard.applyIntercept` (`guard/guard.go:81-99`). Matched rules return `allow`, `deny`, or `ask` (channel wait via `intercept/intercept.go:87-118`). Unmatched calls pass straight through unless optional model fallback approval is turned on.
4. **Recording and retesting**: Findings bind to traffic snapshots (`finding_traffic_bindings`, `traffic_evidence_snapshots` in `db/schema.sql:1159-1176`). The `retester` agent (`agent/retester.go:4`) requires comparable prerequisites before saving `reproduced`, `fixed`, or `inconclusive`; only a completed `fixed` verdict flips disposition automatically.
5. **Retries and failures**: `server/llmpool.go` and `server/llmretry.go` manage provider health and retries, `guardPanic` converts tool panics into model errors, and `selfupdate` rolls back a swapped binary if startup fails before `SettleDelay` (`cmd/scopeweaver/main.go:70-108`).

## 5. Source-level execution map

| Layer | File Path and Symbol | Key Behavior / Boundary |
|---|---|---|
| Entrypoint | `cmd/scopeweaver/main.go:47-146` (`run`) | Flags `-addr` (`:8787`), `-data` (`data/` next to binary), `-proxy` (`127.0.0.1:8788`); runs `selfupdate.Bootstrap()`, opens stores, starts HTTP server |
| Docker Override | `Dockerfile:44-46` | Overrides `CMD ["-addr", ":8787", "-proxy", ":8788"]`, binding proxy on all container interfaces unless compose restricts host publish |
| Auth Middleware | `server/auth.go:101-134` (`extractToken`, `requireAuth`) | HS256 JWT (7-day TTL, 32-byte `jwt.key` outside `dataDir`); exempts `/api/auth/*` and `/api/health`; accepts Bearer header, cookies, or `?token=` query param |
| Tool Assembly | `agent/assembly.go:40-86` (`AugmentTools`, `guardPanic`) | Appends visible skills/MCP (`mcp__server__tool`), applies DB overrides, wraps calls in panic recovery |
| Safety Hook | `guard/guard.go:57-99` (`preToolUse`, `applyIntercept`) | Records shell inputs for `Bash`, `shell_open`, `shell_send`; delegates gating to DB `intercept_rules` (no hard-coded RoE blocker) |
| Intercept Engine | `intercept/intercept.go:141-275` (`defaultEnabledTools`) | Default gated set: `Bash`, `WebFetch`, `web_search`, `shell_open`, `shell_send`, `Write`, `Edit`, `MultiEdit` |
| Traffic Proxy | `traffic/traffic.go:37-115,376` (`indexSchema`, `ftsSchema`) | `go-mitmproxy v1.9.2` plaintext capture (no redaction), 256 KiB inline cutoff, SQLite trigram FTS5, CA at `<dir>/_ca/mitmproxy-ca-cert.pem` |
| LLM Policy | `config/llm.go:26-74` (`ResolveLLM`, `LocalLLMPolicy`) | Env overrides `config.json`; `SCOPEWEAVER_LOCAL_LLM_ONLY` (fallback `ARTEX_LOCAL_LLM_ONLY`) fails closed on malformed bool |
| Remote MCP | `mcphttp/client.go:34-60` (`Client`, `ToolName`) | Streamable HTTP (`2025-06-18`) and legacy SSE (`2024-11-05`) MCP client using `Authorization` headers from row env map |
| Notifications | `notify/notify.go:11-26` | Stateless adapters: `dingtalk`, `feishu`, `wecom`, `webhook`, `telegram`, `email` |
| Self-Update | `selfupdate/github.go:16-59` (`Repo`, `allowedHosts`) | Hard-coded `cskwork/scopeweaver` GitHub releases; host allowlist + TLS verification; restart code `75` (`selfupdate.ExitRestart`) |
| HTTP Routes | `server/server.go:714-768,940-945` (`Handler`) | Auth, health, logs, self-update, task/archive/intercept CRUD, ScopeSentry MCP sync routes |

## 6. Execution surface analysis

- **Process and subprocess**: Runtime container (`Dockerfile:26-34`) installs `ripgrep`, `curl`, `wget`, `vim`, `git`, `jq`, `unzip`, `dnsutils`, `iputils-ping`, `netcat-openbsd`, `inetutils-telnet`, `whois`, `nmap`, Node 20, `@playwright/mcp`, `@playwright/cli`, and Chromium. Agents invoke shell tools (`Bash`, `shell_open`, `shell_send`) directly inside the runtime process namespace without a nested container sandbox (`source-verified`).
- **Filesystem and temp artifacts**: Persistent data lives under `data/` (traffic SQLite index, content-addressed blobs, `_ca/` proxy keypair), `skills/`, and `jwt.key` next to the binary (`server/auth.go:46-75`, mode `0600`). Deleting a task or chat removes its execution history (`doc-claim`, `README.md:107-111`).
- **Browser and HTTP**: Playwright MCP (`["@playwright/mcp","--headless"]`) is seeded into PostgreSQL on startup (`db/db.go:258`). Outbound HTTP runs through `go-mitmproxy` when configured; `traffic/upstream_bridge.go:181` sets `InsecureSkipVerify: true` to match `go-mitmproxy` upstream routing behavior (`source-verified`).
- **DNS, network, egress, and proxy**: `docker-compose.yml:47-52` maps `host.docker.internal:host-gateway`, publishes `8787:8787` on all host interfaces, and binds `127.0.0.1:8788:8788` for the proxy. Declared company/task scope does not enforce network egress; only external firewalls or enforced proxies stop out-of-scope packets (`doc-claim` in `README.md:62-67`, corroborated by `guard/guard.go:4-7`).
- **Container, mounts, and capabilities**: No `privileged: true`, `cap_add`, or `/var/run/docker.sock` mount appears in `docker-compose.yml:1-66`. Writable host binds `./data:/app/data` and `./skills:/app/skills` are mounted directly (`source-verified`).
- **Env, secrets, and credentials**: Provider keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OLLAMA_API_KEY`), `SCOPEWEAVER_PG_DSN`, `jwt.key`, and MCP auth headers sit in environment, disk, or PostgreSQL `mcp_servers`. Notice `docker-compose.yml:27` uses `sslmode=disable` for internal PostgreSQL traffic.
- **Database and persistence**: PostgreSQL stores graph state, prompts, `llm_records`, `llm_usage`, `findings`, `intercept_pending`, and `tool_usage` (`db/schema.sql`, `db/commands.go`, `db/llm_usage.go`). SQLite stores plaintext HTTP bodies (`traffic/traffic.go:1-4`).
- **LLM provider and telemetry**: Supports cloud providers and optional local Ollama profile (`OLLAMA_NO_CLOUD: "1"`, `docker-compose.yml:62`). No PostHog, Scarf, or Sentry beacons were found in checked `config/`, `server/`, `agent/`, or `cmd/` files (`source-verified`).

## 7. Observable forensic evidence

| Artifact | Producer / Path | Telemetry Needed | Correlation Key | Gap |
|---|---|---|---|---|
| Traffic captures | `traffic/traffic.go` SQLite `exchanges`, `exchange_bodies`, blob store | Host filesystem snapshot of `data/` | `exchange_id`, `ts`, `host` | Plaintext (no redaction); cleared if volume wiped |
| Tool execution records | `db/schema.sql:931` (`tool_usage`), `guard/guard.go:24-30` | PostgreSQL export | `task_id`, `agent_name`, `ts` | `guard.AuditEntry` is in-memory; deleting task deletes DB rows |
| Approval records | `intercept/intercept.go`, `GET /api/intercept/export?format=json` | DB or API export | record ID, `task_id`, decision source | Unmatched calls leave no approval record (`README.md:99-103`) |
| LLM call metadata | `db/commands.go:157` (`llm_records`), `db/llm_usage.go:33` | PostgreSQL export | `exp<id>-worker-i<id>` session key (`agent/worker.go:99`) | Raw upstream request IDs depend on provider logs |
| Runtime logs | `server.StartLogCapture` (`cmd/scopeweaver/main.go:64`) | Container stdout/stderr or `/api/logs/history` | UTC timestamps, task ID | In-memory sink resets on process restart |
| Auth access traces | `server/auth.go:111` (`?token=` SSE query param) | Reverse-proxy access logs | HTTP path, timestamp, client IP | Query JWTs risk leaking into proxy logs |

## 8. Defensive investigation playbook

1. **Triage questions**: Was the run authorized under written scope? Did `SCOPEWEAVER_LOCAL_LLM_ONLY` restrict LLM egress? Were `intercept_rules` narrowed or disabled? Which tasks executed `Bash` or `shell_send`?
2. **Evidence preservation**: Snapshot `./data`, PostgreSQL dumps, `config.json`, `jwt.key` metadata (never print secret bytes), container stdout logs, and firewall/WAF logs before restarting or deleting tasks.
3. **Timeline reconstruction**: Align UTC timestamps across reverse-proxy logs, `traffic` SQLite `exchanges.ts`, PostgreSQL `tool_usage`/`activity`/`findings`, and `intercept_pending` decisions. Use `exp<explorationID>-worker-i<intentID>` to group worker actions.
4. **Confidence tiers**: Mark code defaults as `source-verified`; mark operator-unconfirmed README statements as `doc-claim`; require independent target-side logs before elevating agent findings to confirmed impact.
5. **False positives and attribution limits**: Standard utilities (`nmap`, `curl`, `playwright`) and `go-mitmproxy` leaf certs resemble ordinary assessment rigs. External traffic alone never proves ScopeWeaver ran; verify host artifacts or egress patterns.

## 9. Detection and correlation guidance

Isolated headers, User-Agent strings, or single tool fingerprints never prove attribution. Require at least three independent corroborated signals across distinct layers (high-level behavioral categories: network reconnaissance activity, application probing, and egress orchestration):

- **Target-side network and application**: Bursts blend `nmap` or `dnsutils` discovery with headless Chromium navigation and parameterized HTTP probes from one egress IP.
- **Operator-host runtime**: Container runs `/app/scopeweaver` binding `:8787` and `:8788`, keeping a persistent `_ca/mitmproxy-ca-cert.pem` alongside SQLite trigram indexes inside `data/` and PostgreSQL connections (`:5432`, default user `artex`).
- **Egress**: Look for LLM TLS sessions (absent if `local_llm_only` holds), GitHub release checks, optional ScopeSentry MCP polling, and DingTalk/Feishu/WeCom/Telegram/SMTP alerts.
- **Blind spots**: Passing `-proxy ""` kills SQLite HTTP capture. Task deletion erases `tool_usage` and `intercept_pending`, and calls outside the enabled tool list bypass approval records altogether.

## 10. Mitigation and hardening

- **Configuration and auth**: Restrict `:8787` behind a TLS reverse proxy bound to loopback or VPN instead of public `0.0.0.0:8787`. Strip `?token=` query strings from access logs and rotate `jwt.key` if leaked. Require PostgreSQL TLS (`sslmode=verify-full`) outside isolated networks.
- **Isolation and permissions**: Do not treat `task_scope` or `asset_intercept_rules` as a network boundary. Place the container on an egress-filtered Docker network denying RFC1918, cloud metadata endpoints, and `host.docker.internal`. Mount `./skills` read-only unless authoring skills. Enable `SCOPEWEAVER_LOCAL_LLM_ONLY=true` with explicit `SCOPEWEAVER_LOCAL_LLM_ALLOWED_CIDRS` for sensitive engagements.
- **Logging and monitoring**: Enable model fallback approval for unmatched shell calls where policy requires review. Export `GET /api/intercept/export?format=json` and PostgreSQL snapshots externally before any task deletion because tables are mutable (`README.md:94-97`).
- **Containment and operational impact**: Stop the container (`docker compose stop scopeweaver`) and revoke active LLM/MCP tokens on suspected misuse. Strict egress filtering and TLS enforcement may block Playwright updates or external ScopeSentry sync until allowlisted.

## 11. Six-stage Blue Team integration

1. **Forensic**: Collect exported `tool_usage`, `intercept` records, PostgreSQL dumps, and target WAF/proxy logs in UTC. Do not run ScopeWeaver binaries during triage.
2. **Reporting**: Map confirmed target issues separately from unverified agent claims using epistemic labels and sanitized evidence (redact plaintext proxy bodies containing tokens).
3. **Plan**: Draft change-controlled fixes for app authorization gaps, container egress rules, PostgreSQL TLS, and token rotation.
4. **Heal (strictly operator-led manual)**: Operators apply code patches, firewall rules, and secret rotations manually under change control. Konoha Blue Mode never mutates live production hosts or invokes automated remote patching.
5. **Post-Forensic**: Collect fresh post-change proxy, firewall, and container logs; verify zero orphan `scopeweaver` processes or stale `jwt.key`/MCP tokens remain.
6. **Post-Reporting**: Close findings only after fresh evidence confirms mitigation effectiveness; document retained gaps and archival location of exported approval trails.

## 12. Konoha capability mapping

| Blue-Team Activity | Real Konoha MCP Tools (`src/mcp_tool_manifest.json`) | Limits and Operator-Supplied Inputs |
|---|---|---|
| Review exported JSON/CSV logs and configs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Readable workspace text files only; binary SQLite or PostgreSQL dumps must be exported as text/JSON first |
| Validate reported findings in target source | `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Local indexed repositories only; cannot observe live services |
| Security review, hygiene, and doc checks | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static review and Vault metadata; no secret printing |
| Public advisory lookup | `web_search` | Advisory metadata only; cannot prove live exploitability |
| Live monitoring, packet capture, DB/cloud audit | None (unsupported) | **Gap**: Konoha provides no monitoring daemon, log collector, or packet sniffer. Operators supply WAF, SIEM, firewall, and DB exports |

Reused Akatsuki references: `blue-team/six-stage-blue-team-lifecycle.md`, `blue-team/agent-execution-surface-defense.md`, `blue-team/config-hardening.md`, `blue-team/secret-leakage-audit.md`, `blue-team/security-final-gate.md`.

## 13. Limitations and unknowns

- **Source coverage gaps**: `third_party/norma/`, `web/src/`, `skills/`, and `adapters/opencode-sdk/` were skipped; default destructive-command regexes seeded by `intercept_rules` V1-V3 remain `unknown`.
- **Unverified runtime behavior**: Static-only rules forbid executing `/tmp/konoha-research-100/scopeweaver`. Dynamic Playwright startup, `go-mitmproxy` TLS edge cases, and self-update rollback timing were not tested live.
- **Missing telemetry**: Without prior external archival, task deletion wipes traffic rows and restarts clear the in-memory `guard.AuditEntry` slice permanently.

## 14. References

- `cmd/scopeweaver/main.go:47-146`: [main.go#L47-L146](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/cmd/scopeweaver/main.go#L47-L146)
- `Dockerfile:1-46`: [Dockerfile#L1-L46](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/Dockerfile#L1-L46)
- `docker-compose.yml:1-66`: [docker-compose.yml#L1-L66](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/docker-compose.yml#L1-L66)
- `config/config.go:1-60`: [config.go#L1-L60](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/config/config.go#L1-L60)
- `config/llm.go:26-74`: [llm.go#L26-L74](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/config/llm.go#L26-L74)
- `agent/assembly.go:40-86`: [assembly.go#L40-L86](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/agent/assembly.go#L40-L86)
- `agent/retester.go:4`: [retester.go#L4](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/agent/retester.go#L4)
- `guard/guard.go:48-99`: [guard.go#L48-L99](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/guard/guard.go#L48-L99)
- `intercept/intercept.go:141-275`: [intercept.go#L141-L275](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/intercept/intercept.go#L141-L275)
- `server/auth.go:46-134`: [auth.go#L46-L134](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/server/auth.go#L46-L134)
- `server/server.go:714-768`: [server.go#L714-L768](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/server/server.go#L714-L768)
- `traffic/traffic.go:37-115`: [traffic.go#L37-L115](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/traffic/traffic.go#L37-L115)
- `traffic/upstream_bridge.go:181`: [upstream_bridge.go#L181](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/traffic/upstream_bridge.go#L181)
- `db/db.go:184-312`: [db.go#L184-L312](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/db/db.go#L184-L312)
- `mcphttp/client.go:34-60`: [client.go#L34-L60](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/mcphttp/client.go#L34-L60)
- `notify/notify.go:11-26`: [notify.go#L11-L26](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/notify/notify.go#L11-L26)
- `selfupdate/github.go:16-59`: [github.go#L16-L59](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/selfupdate/github.go#L16-L59)
- `THIRD_PARTY_NOTICES.txt:1-40`: [THIRD_PARTY_NOTICES.txt#L1-L40](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/THIRD_PARTY_NOTICES.txt#L1-L40)
- Official docs: [README.md](https://github.com/cskwork/scopeweaver/blob/83a13036bee55e9b773a1497c0faebeabc100df1/README.md) (scope and approval-record caveats)
