---
name: akatsuki-skill/blue-team/redcell-defense
description: Source-verified Blue-Team defensive dossier for martian56/redcell covering its FastAPI/worker/LangGraph stack, Docker-socket and root Kali session boundaries, forensic storage layers, detection guidance, Konoha MCP mapping, and operator-led remediation.
---

# Redcell Blue-Team Defensive Dossier

## 1. Purpose and Scope

Apply this reference in **Blue Mode** only. It guides hardening reviews, Docker-socket risk checks, and incident triage around `martian56/redcell`. Zero exploit payloads, evasion recipes, credential attacks, or offensive playbooks appear below. Facts come from static inspection of commit `76483da` unless marked `[doc-claim]`, `[inference]`, `[hypothesis]`, or `[unknown]`.

## 2. Research Provenance

| Field | Value |
|---|---|
| Upstream URL | `https://github.com/martian56/redcell` |
| Branch | `main` |
| Pinned Commit SHA | `76483dac89f2115b9a8ef840fee18df47ec86807` |
| Commit Date (UTC) | `2026-12-26T11:44:20Z` (committer local `2026-12-26T15:44:20+04:00`) |
| Research Date | `2026-12-26` |
| Repository Status | Full source available (846 tracked files) `[source-verified]` |
| License and Notices | `MIT` (`LICENSE`, Copyright (c) 2026 martian56) |
| Reference Posture | Static, reference-only defensive research. Zero upstream code, prompts, or prose were copied, built, installed, or executed. |

## 3. Project Architecture

Redcell pairs a Bun-managed JS/React frontend (`apps/web`, `packages/api-client`, `package.json`, lines 4-5) with a `uv`-managed Python 3.12+ backend (`packages/core`, `apps/api`, `apps/worker`, `pyproject.toml`, lines 7-20). Supporting services provide PostgreSQL (`pgvector/pgvector:pg16`), Redis (`redis:7-alpine`), SeaweedFS S3 (`chrislusf/seaweedfs:3.97`), Caddy, and ephemeral Kali or mobile containers.

| Subsystem | Source Path / Key Symbols | Role and Trust Boundary |
|---|---|---|
| Core Library | `packages/core/redcell_core/` (`config.py`, `security.py`, `engine/`) | Settings, bcrypt/JWT cookies, Alembic migrations, LangGraph engine. |
| API Server | `apps/api/app/main.py`, `kali.py`, `updater.py`, `routers/` | FastAPI REST/WS control plane inspecting Kali images via `/var/run/docker.sock`. |
| Worker | `apps/worker/worker/tasks.py` (`run_engagement`, `plan_turn`, `operate_shell`, `generate_report`) | Drives `LiveRunner` or `Simulator` jobs, retests, embeddings, reports. |
| Kali Image | `docker/kali/Dockerfile`, `rc-browserd`, `rc-browser`, `rc-browser-netlog` | Runs as root (`WORKDIR /root`) with `chisel`, Playwright CDP client, bounded netlog. |
| Mobile Path | `execution.py:644`, `docker/mobile/` | Optional `redroid` Android container launched `--privileged` on `127.0.0.1:5555`. |
| Secrets Init | `docker-compose.yml:74-98` (`init-secrets`) | Writes Fernet `secret_key`, `jwt_secret`, S3 keys, `s3.json`, and initial `admin_password` under `/run/redcell`. |

## 4. Implemented Methodology

1. **Dual Run Modes**: `apps/worker/worker/tasks.py` (lines 42-52) claims queued runs (`runs_repo.claim`). Live runs lazily load `litellm`/`langgraph` via `LiveRunner(bus, run_id)`; `sim` replays canned outputs without touching tools.
2. **Orchestrator Loop**: `packages/core/redcell_core/engine/runner.py` (lines 1-84) coordinates planning, delegation (`MAX_CONCURRENT_EXECUTORS`, `MAX_EXEC_STEPS`), gating (`GatingMixin`), coverage (`CoverageMixin`), callbacks (`ReverseShellMixin`), VPN (`vpn.py`), browser/mobile helpers, and compaction (`compact_idle_run`).
3. **Retest Workers**: `tasks.py` (lines 19-33, 91-100) schedules up to `RETEST_CONCURRENCY=5` checks, classifying `reproducible`, `fixed`, or `inconclusive` replies with negation filtering.
4. **Reports & Vectors**: `generate_report` writes PDF, SARIF, narrative, or text exports; `reindex_embeddings` refreshes `pgvector` using an idle-evicted embedder (`REDCELL_EMBED_IDLE_SECONDS=300`).

## 5. Source-Level Execution Map

```text
caddy -> web (nginx) + api (FastAPI, /var/run/docker.sock, redcell_secrets:ro)
  -> Redis queue -> worker (apps/worker/worker/tasks.py, /var/run/docker.sock)
       -> run_engagement -> [live] LiveRunner (packages/core/redcell_core/engine/runner.py)
            -> LangGraph + LiteLLM (llm_num_retries=2, llm_timeout_seconds=120.0)
            -> Kali session container (docker/kali/Dockerfile, root, NET_ADMIN + /dev/net/tun if VPN)
                 -> rc-browserd -> rc-browser-netlog (CDP :9222 -> /tmp/rc-netlog.json)
            -> [mobile] redroid (--privileged, 127.0.0.1:5555)
            -> callback listener (REDCELL_CALLBACK_HOST, ports 4444..4464)
            -> postgres (pgvector) + seaweedfs (:8333, buckets: uploads/loot/reports/public)
```

| Verification Point | File and Lines | Confirmed Detail |
|---|---|---|
| API & worker sock | `docker-compose.yml:120,146` | Both mount `/var/run/docker.sock`. |
| Host gateway | `docker-compose.yml:124,150` | Both map `host.docker.internal:host-gateway`. |
| Callback pool | `docker-compose.yml:29-31`, `config.py:58-60` | `host.docker.internal`, ports `4444..4464`. |
| VPN flags | `execution.py:87` | `--cap-add NET_ADMIN --device /dev/net/tun`. |
| Mobile flags | `execution.py:644` | `redroid` uses `--privileged -p 127.0.0.1:5555:5555`. |
| Session JWT | `security.py:16-44`, `config.py:77,113` | `rc_session` HS256, `httponly`, `samesite=lax`, TTL `168h`. |
| Updater sock | `apps/api/app/updater.py:116` | Spawns `docker:cli` with `/var/run/docker.sock`. |
| Netlog cap | `docker/kali/rc-browser-netlog:14-17` | CDP `:9222`, `500` items flushed every `0.25s` to `/tmp/rc-netlog.json`. |

## 6. Execution Surface Analysis

- **Subprocess**: Kali containers run as `root` (`WORKDIR /root`, no `USER`, `docker/kali/Dockerfile`, lines 69-70) with `chisel` and Playwright CDP. Default plugins pull `martian56/redcell-skills` (line 25 of Compose).
- **Volumes & Temp**: Named volumes span `redcell_pg`, `redcell_data` (`/var/lib/redcell`, `known_hosts`), `redcell_seaweed` (`uploads`, `loot`, `reports`, `public`), `redcell_secrets` (`/run/redcell`), `caddy_data`, and `caddy_config`. Netlog writes `/tmp/rc-netlog.json`.
- **Browser**: Playwright attaches over CDP (`http://localhost:9222`) to apt Chromium.
- **Network**: Worker listens on `4444..4464` (`host.docker.internal`), supports OpenVPN/WireGuard (`NET_ADMIN`, `/dev/net/tun`), and ships `chisel`.
- **Sockets & Privileged**: `api`, `worker`, and `updater` all consume `/var/run/docker.sock`. Mobile `redroid` runs `--privileged`.
- **Credentials**: `init-secrets` logs the initial `admin_password` plaintext banner (`docker-compose.yml:88-95`). Postgres falls back to `redcell`/`redcell` (lines 38-39). Dev mode sets `_DEV_ADMIN_PASSWORD="admin"` in `.redcell-dev-secrets` (`config.py:9-10`). `REDCELL_GITHUB_TOKEN` fetches plugins.
- **Stores**: PostgreSQL (`pgvector`), Redis queue, SeaweedFS S3 (`presign_ttl_seconds=600`).
- **LLM & Telemetry**: Lazy `litellm` imports (`tasks.py:48`). Zero PostHog, Scarf, Sentry, or OTel exporters appeared inside `packages/` or `apps/`.

## 7. Observable Forensic Evidence

| Artifact | Origin | Telemetry Source | Note |
|---|---|---|---|
| Admin password banner | `docker-compose.yml:88-95` | `init-secrets` logs | Plaintext first-run secret printed to container stdout. |
| Socket & label | `compose:120,146`, `kali.py:16` | `docker inspect` | `io.redcell.kali.version` and `docker.sock`. |
| `rc_session` | `security.py:16` | Proxy logs | `HS256` JWT cookie, 7-day TTL. |
| Netlog | `rc-browser-netlog:15` | Container disk | `/tmp/rc-netlog.json` holds the last 500 CDP browser requests before teardown. |
| Buckets & DB | `config.py:105-108`, `compose:35,59` | Volume export | `uploads`, `loot`, `reports`, `public`. |
| Callbacks | `config.py:58-60` | Socket logs | Worker listeners on `4444..4464`. |

Missing telemetry: without SIEM forwarding or proxy logs, removing containers wipes `/tmp/rc-netlog.json` and Kali shell history `[inference]`.

## 8. Defensive Investigation Playbook

1. **Triage**: Were `REDCELL_ADMIN_PASSWORD` and `POSTGRES_PASSWORD` rotated? Did `init-secrets` logs reach shared aggregators? Could untrusted networks reach `api`/`worker`? Did `--privileged` `redroid` run?
2. **Preserve**: Dump `docker inspect` JSON for `redcell-*` and `io.redcell.kali.version` containers. Copy `/tmp/rc-netlog.json` prior to stopping sessions. Export volume metadata cleanly without pasting secrets.
3. **Timeline**: Align timestamps in UTC across run IDs, `generate_report`, listener binds (`4444..4464`), SeaweedFS writes, and target reverse-proxy hits.
4. **Confidence**: Label findings `[source-verified]`, `[doc-claim]`, `[inference]`, `[hypothesis]`, or `[unknown]`. Treat automated `reproducible` verdicts as candidates until confirmed in target code.
5. **False Positives**: Kali tools, `chisel`, `playwright`, and `pgvector` appear widely. Target probes alone never prove Redcell without host corroboration.

## 9. Detection and Correlation Guidance

Never attribute activity from a single User-Agent or header. Demand **three or more independent signals**:

- **Runtime**: Compose stack (`pgvector:pg16`, `redis:7-alpine`, `seaweedfs:3.97`, `redcell-api`, `redcell-worker`) mounting `/var/run/docker.sock`, launching `io.redcell.kali.version` containers.
- **Listeners**: Worker host bound inside `4444..4464`, local ADB `127.0.0.1:5555` (`redroid`), SeaweedFS S3 on `8333`, and outbound LLM TLS flows.
- **Disk**: Named volumes `redcell_pg`, `redcell_seaweed`, `redcell_secrets`, plus `/tmp/rc-netlog.json` in running Kali sessions.
- **Blind Spots**: `REDCELL_RUN_MODE=sim` emits zero probes. Overridden callback ranges shift listener ports. Container deletion erases `/tmp/rc-netlog.json`.

## 10. Mitigation and Hardening

- **Rotate Initial Creds**: Change `admin_password`, scrub `init-secrets` logs from aggregators, and replace default `redcell`/`redcell` Postgres creds (`docker-compose.yml:38-39,88-95`).
- **Protect Socket Access**: Keep API and Web UI off untrusted subnets: `api`, `worker`, and `updater` each carry `/var/run/docker.sock` (host-root equivalent). Enforce `REDCELL_COOKIE_SECURE=true`.
- **Harden Sessions**: Block `host.docker.internal`, RFC1918 host services, and cloud metadata CIDRs on session networks. Avoid `--privileged` `redroid` (`execution.py:644`) on shared hosts; audit VPN tunnel flags (`NET_ADMIN`, `/dev/net/tun`).
- **Pin Images & Plugins**: Replace `:latest` GHCR tags with digests (`docker-compose.yml:75,116,142,168`). Clear `REDCELL_DEFAULT_PLUGINS` unless `martian56/redcell-skills` is reviewed and pinned `[inference]`.
- **Lock Storage & TTL**: Restrict `redcell_secrets`, `redcell_seaweed` (`loot`), and `redcell_pg`; cut `jwt_ttl_hours` below `168` (`7d`) where warranted.
- **Tradeoffs**: Removing `docker.sock` halts dynamic Kali creation and updates. Dropping `--privileged` blocks `redroid`.

## 11. Six-Stage Blue Team Integration

| Stage | Operator & Konoha Action | Rule |
|---|---|---|
| **1. Forensic** | Pull `docker inspect`, `init-secrets` log checks, `/tmp/rc-netlog.json`, listeners (`4444..4464`), target logs. | Read-only intake. |
| **2. Reporting** | Draft UTC timeline covering Docker-socket, root-Kali, privileged-`redroid`, and password exposures. | Draft only. |
| **3. Plan** | Specify manual fixes (cred rotation, log purge, digests, plugin review, egress blocks, target patches). | Human sign-off. |
| **4. Heal (Manual Only)** | **Strictly operator-led**: engineers edit Compose stacks, rotate secrets, apply firewalls, and patch targets under change control. Zero unattended mutation runs from Konoha. | Manual only. |
| **5. Post-Forensic** | Re-check fresh inspects, rotated creds, clean egress, and closed `4444..4464` or `5555` ports. | Fresh check. |
| **6. Post-Reporting** | Close items backed by post-change telemetry and list residual risks. | Signed off. |

## 12. Konoha Capability Mapping

Mappings cite `src/mcp_tool_manifest.json` verbatim.

| Need | Konoha MCP Tool(s) | Scope / Gap |
|---|---|---|
| Inspect exported `rc-netlog.json`, Compose YAML, SARIF/text | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Accessible workspace text only. |
| Audit target code behind findings | `code_search`, `code_symbol`, `code_context`, `code_impact`, `get_file_structure` | Local indexed repos only. |
| Static security and Vault checks | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static scans and Vault ops only. |
| Advisory lookups | `web_search` | Public lookup only. |
| Live Docker, Postgres/Redis/SeaweedFS queries, sockets (`4444..4464`), WAF/SIEM | None | **Unsupported gap**: supply UTC-normalized exports manually. Zero daemon or collector ships in Konoha. |

## 13. Limitations and Unknowns

- **Sampling**: Review skipped 249 `apps/web/src` UI files, 159 core tests, and most `engine/run/*` mixins.
- **No Execution**: Generated `docker run` flags across `engine/kinds/*` and `vpn_keeper.py` stayed unexecuted `[unknown]`.
- **Plugins**: External repo `martian56/redcell-skills` (`REDCELL_DEFAULT_PLUGINS`) remains unfetched.
- **Helper Scripts**: Only `rc-browser-netlog` and `docker/kali/Dockerfile` were read directly; `rc-browserd` and `rc-browser` internals stay `[unknown]`.

## 14. References

- `martian56/redcell` `package.json`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/package.json`
- `pyproject.toml`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/pyproject.toml#L1-L32`
- `docker-compose.yml`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/docker-compose.yml#L1-L205`
- `packages/core/redcell_core/config.py`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/packages/core/redcell_core/config.py#L1-L120`
- `packages/core/redcell_core/security.py`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/packages/core/redcell_core/security.py#L1-L63`
- `packages/core/redcell_core/engine/runner.py`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/packages/core/redcell_core/engine/runner.py#L1-L84`
- `packages/core/redcell_core/engine/execution.py`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/packages/core/redcell_core/engine/execution.py#L87`
- `packages/core/redcell_core/engine/execution.py` (`redroid`): `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/packages/core/redcell_core/engine/execution.py#L644`
- `apps/worker/worker/tasks.py`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/apps/worker/worker/tasks.py#L1-L100`
- `apps/api/app/kali.py`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/apps/api/app/kali.py#L1-L20`
- `apps/api/app/updater.py`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/apps/api/app/updater.py#L116`
- `docker/kali/Dockerfile`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/docker/kali/Dockerfile#L54-L70`
- `docker/kali/rc-browser-netlog`: `https://github.com/martian56/redcell/blob/76483dac89f2115b9a8ef840fee18df47ec86807/docker/kali/rc-browser-netlog#L1-L60`
