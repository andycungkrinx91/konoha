---
name: akatsuki-skill/blue-team/neurosploit-defense
description: Source-verified Blue-Team defensive dossier for JoasASantos/NeuroSploit covering its Rust harness, Node web console, MCP profiles, hash-chained audit logs, unredacted OpenSearch shipping, sandbox flags, and operator-led hardening.
---

# NeuroSploit Blue-Team Defensive Dossier

Use this dossier in Blue Mode only. It guides defensive review of authorized deployments, target-side triage, and manual hardening. Every claim carries an epistemic tag (`source-verified`, `doc-claim`, `inference`, `hypothesis`, or `unknown`).

## 1. Purpose and Scope

NeuroSploit is a Rust-based multi-model autonomous penetration-testing harness paired with a Node.js web console, PostgreSQL schema, optional Neo4j graph store, and stdio MCP wrapper (`source-verified`). This reference examines its architecture, execution boundaries, audit and log-shipping artifacts, detection indicators, Konoha MCP mapping, and manual mitigation workflow. It omits exploit payloads, phishing templates, C2 task recipes, and evasion routines.

## 2. Research Provenance

| Field | Verified Value |
|---|---|
| Upstream Repository | `https://github.com/JoasASantos/NeuroSploit` |
| Default Branch | `main` |
| Pinned Commit SHA | `0e5f566db4024e26b3ca57584c7ad9ebb8a876ea` |
| Commit Date (UTC) | `2026-12-25T04:12:19Z` (committer local `2026-12-25T01:12:19-03:00`) |
| Static Research Date | `2026-12-26` |
| Crate Version | `4.7.0` (`neurosploit-rs/Cargo.toml`); `lib.rs:1` says `v4.6.0` and `app/src/main.rs:27` says `v4.3.3` (`source-verified` drift) |
| Upstream License | `MIT` (`LICENSE`, `Copyright (c) 2026 Joas A Santos & Red Team Leaders`, `source-verified`) |
| Reference Posture | Reference-only static audit. Zero upstream code, prompts, or prose copied, bundled, or executed. |

## 3. Project Architecture

NeuroSploit splits orchestration across a Cargo workspace (`neurosploit-rs/crates/harness`, `neurosploit-rs/app`), a Node.js HTTP/SSE console (`web/server.js`), an external `agents_md/` library (`532` `.md` files tracked via `git ls-files`; README badge states `486`, `source-verified` drift), PostgreSQL (`db/schema.sql`), and optional Neo4j (`docker-compose.neo4j.yml`).

Table rows below reflect pinned `0e5f566` source; non-source items (`doc-claim`, `inference`, `hypothesis`, or `unknown`) carry inline tags.

| Component | Source Path and Key Symbols | Role and Trust Boundary |
|---|---|---|
| Rust CLI & TUI | `neurosploit-rs/app/src/main.rs:Cmd`, `mcp.rs`, `repl.rs`, `tui.rs` | Drives `run`, `whitebox`, REPL, MCP server, and `c2cli`, `phishcli`, `adcli`, `opscli`, `economycli`. |
| Harness Core | `neurosploit-rs/crates/harness/src/lib.rs` | Runs recon, agent dispatch, multi-model voting, replay checks, chaining, and reporting. |
| Sandbox Wrapper | `neurosploit-rs/crates/harness/src/sandbox.rs:Sandbox`, `SandboxConfig` | Wraps `docker` or `podman` with bridge networking, `no-new-privileges`, `/work`, and named caches. |
| Network Guard | `neurosploit-rs/crates/harness/src/netguard.rs:normalize_host`, `parse_ip_any` | Canonicalizes decimal, hex, octal, and mapped IPv6 addresses before scope checks. |
| Hash-Chained Audit | `neurosploit-rs/crates/harness/src/audit.rs:AuditRecord` | Appends SHA-256 hash-chained JSONL referencing evidence hashes and grant IDs. |
| Traffic & Log Shipping | `traffic_store.rs`, `logship.rs` | Writes `<run>/traffic/exchanges.jsonl` (`256 KiB` cap) and optionally ships unredacted logs to OpenSearch. |
| Noise Governor | `noise_governor.rs:GovernorConfig` | Paces requests (`200ms` base, `30s` max) with jitter. |
| MCP Profiles | `mcp_profiles.rs:Profile` | Enum holds `16` named presets (`Web`, `MobileAndroid`, `BurpSuite`, `CobaltStrike`, `SliverC2`, `AdaptixC2`, `HavocC2`, `MythicC2`, `Cloud`, `Ad`, etc.) plus `Custom`; README badge states `12`. |
| C2 & Phishing Modules | `crates/harness/src/c2/types.rs:C2Policy`, `crates/harness/src/phish/` | `C2Policy` defaults off (`internal_only: true`, persistence/lateral/public disabled). |
| Web Console | `web/server.js` | Spawns `neurosploit`, streams SSE, signs JWTs via `NS_JWT_SECRET`, falls back from Postgres to files. |
| MCP Wrapper | `mcp/bin/neurosploit-mcp` | Locates binary and runs `neurosploit mcp` over stdio JSON-RPC. |

### State Transitions

Database `runs.status` transitions among `running`, `completed`, `failed`, and `cancelled` across modes `exploit`, `recon`, `container`, `mobile`, `infra`, `chain`, and `full` (`db/schema.sql:76-85`, `source-verified`). Interactive REPL sessions enforce a launch-time `--capability-token` ceiling (`app/src/main.rs:50-55`, `source-verified`).

## 4. Implemented Methodology

`README.md` describes a seven-step pipeline: recon, agent selection, parallel exploitation, wire verification, cross-model voting (`--vote-n`, default `3` in `app/src/main.rs:279`), attack chaining (`--chain-depth`, default `2`), and reporting (`doc-claim`, modules present in `lib.rs`). `--quick` applies an economy preset capping voters, chaining, recon, and agents (`main.rs:287-291`). `--offline` runs a self-test without live keys (`main.rs:292`). `--subscription` delegates execution to local CLIs (Claude, Codex, Gemini, Grok, OpenCode, Hermes) (`main.rs:294-296`, `source-verified`).

## 5. Source-Level Execution Map

| Entry / Flow | Exact Path and Line Reference | Boundary Note |
|---|---|---|
| Rust CLI Entry | `neurosploit-rs/app/src/main.rs:270-315` | Global `--capability-token`, `--session-in-scope`; `run` takes `--model`, `--mcp-profile`, `--creds`, `--focus`, `--objective`. |
| Web Server Spawn | `web/server.js:250,450,1977,2821,3019,3078,3206,3358` | Calls `child_process.spawn(BIN, ...)` and `spawn('claude', ...)` (`:1375`) with merged env overrides. |
| Web Auth & Bind | `web/server.js:457,3433,3546-3693,5842-5850` | Defaults `127.0.0.1:4173`; `Dockerfile` sets `0.0.0.0:8787`; auth returns HTTP `503` without `NS_JWT_SECRET`. |
| Container Creation | `crates/harness/src/sandbox.rs:210-255` | `--rm --network bridge --security-opt no-new-privileges`, `-v <w>:/work`, named cache volumes (`neurosploit-tools-bin:/usr/local/bin`). |
| Compose Socket Mount | `docker-compose.yml` | Mounts `/var/run/docker.sock` inside `neurosploit` alongside `no-new-privileges:true`. |
| Log Shipping | `crates/harness/src/logship.rs:1-45` | Off unless `OPENSEARCH_URL` is set; skips redaction intentionally on ingest. |

## 6. Execution Surface Analysis

- **Process and Subprocess**: `web/server.js` spawns `neurosploit` binaries and external CLIs directly. `sandbox.rs` runs `sh -lc` inside long-lived `sleep infinity` containers via `exec`.
- **Filesystem and Temp Artifacts**: Writes run history and `<run>/traffic/exchanges.jsonl` under `./runs` (`docker-compose.yml`, `traffic_store.rs`). Named Docker volumes cache binaries in `/usr/local/bin` across runs (`sandbox.rs:116-127`), introducing cross-engagement carryover risk.
- **Browser and HTTP**: Optional Playwright MCP (`--mcp`) captures traffic through CDP; external proxies chain via `--intercept` (`traffic_store.rs:6-8`).
- **Network, DNS, and Egress**: `sandbox.rs` uses `--network bridge` without a default egress deny firewall. `netguard.rs` normalizes alternate IP spellings prior to scope checks.
- **Containers, Caps, and Docker Socket**: `Dockerfile` drops to UID `10001:10001`; `docker-compose.yml` mounts `/var/run/docker.sock` into the web/harness container so sibling containers launch. `Dockerfile.kali` bundles `proxychains4`, `sqlmap`, `ffuf`, `metasploit-framework`, `awscli`, and `kubectl`.
- **Environment and Secrets**: `docker-compose.yml` passes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `POSTGRES_PASSWORD`, `NS_JWT_SECRET`, and `NS_DEFAULT_PASSWORD`.
- **Database and Persistence**: PostgreSQL `db/schema.sql` stores `users` (bcrypt, `admin|operator|viewer`), `sessions`, `targets`, `assets`, `runs`, `findings`, `skill_usage`, `credentials`, `reports`, `config`, and `activity_log`. Neo4j (`docker-compose.neo4j.yml`) binds `127.0.0.1:7474` and `7687`.
- **LLM Provider and Telemetry**: Supports multi-provider API pools and local CLI subscriptions (`README.md`, `main.rs`). Optional OpenSearch shipping sends unredacted events to `OPENSEARCH_URL` (`logship.rs:28-50`).

## 7. Observable Forensic Evidence

| Artifact | Origin / Path | Required Telemetry | Correlation & Limits |
|---|---|---|---|
| Hash-Chained Audit | `crates/harness/src/audit.rs:AuditRecord` | Run directory export | UTC `timestamp`, `agent`, `hypothesis`, `action`, `target`, `policy_decision`, `operator`, `tool`, `result`, `evidence_hash`, grant ID, `seq`, `prev_hash`, `hash`. |
| Traffic JSONL | `<run>/traffic/exchanges.jsonl` | Run directory export | Flat entries capped at `256 KiB` per body (`traffic_store.rs:17`). |
| PostgreSQL Tables | `db/schema.sql` | DB read-only dump | Stores `runs.run_id` (`ns-<ts>-<target>`), `findings`, plaintext-column `credentials`, and `activity_log`. |
| OpenSearch Index | `logship.rs` (`ns-{project}` template) | External cluster | Unredacted operational artifacts whenever `OPENSEARCH_URL` is configured. |
| Web Console Auth | `web/server.js:3546-3693` | Node stdout / proxy | JWT cookie `ns_token` or `Bearer` auth; launch throttles on `/api/exploit` and `/api/repl`. |

Missing capabilities: `logship.rs` skips redaction, `credentials` table exists without schema-level envelope encryption, and shared tool-cache Docker volumes can retain binaries across runs (`source-verified`).

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Did the operator pass `--sandbox` or run directly on the host? Was `/var/run/docker.sock` mounted? Was `OPENSEARCH_URL` enabled (unredacted export risk) with `OPENSEARCH_VERIFY_TLS=false`? Were C2 or phishing CLIs invoked?
2. **Evidence Collection**: Preserve `./runs` (including `traffic/exchanges.jsonl` and audit JSONL), PostgreSQL dumps of `runs`/`findings`/`activity_log` (redact secrets), Neo4j exports if used, and container inspect output (`source-verified` paths).
3. **Timeline Reconstruction**: Verify SHA-256 hash-chain continuity (`seq`, `prev_hash`, `hash`) in `AuditRecord` logs first; align UTC timestamps with `runs.started_at`, `runs.finished_at`, `exchanges.jsonl` epoch seconds (`at`), and target-side logs.
4. **Confidence Classification**: Separate `source-verified` module capabilities from `inference` about live execution and `unknown` gaps (uninspected `c2/` or `phish/` behavior, missing OpenSearch indexes).
5. **False Positives**: Authorized assessments, Kali container labs, or local Claude/Codex subscriptions trigger overlapping host signals without NeuroSploit involvement.
6. **Attribution Limits**: NeuroSploit invokes common security binaries and browser automation. Target traffic alone rarely proves NeuroSploit specifically (`inference`).

## 9. Detection and Correlation Guidance

Do not rely on `neurosploit-console` (`web/server.js:1490`) or browser headers alone. Corroborate three separate layers covering high-level discovery, execution, and egress behavior before escalating.

- **Operator Host**: `neurosploit` processes mounting `neurosploit-tools-bin:/usr/local/bin` alongside `/var/run/docker.sock` activity, loopback Postgres/Neo4j traffic, and multi-provider LLM bursts form a clear composite footprint.
- **Target Edge and App**: Jittered probing (`base_delay_ms: 200`) fanning across unrelated vulnerability families mirrors parallel specialist agents, especially when followed swiftly by repeated confirmation replays (`inference`).
- **Blind Spots**: Unredacted `OPENSEARCH_URL` exports widen exposure. External `--intercept` proxies move traffic off disk, `sandbox.rs` omits egress allowlists, and version strings disagree across `Cargo.toml`, `lib.rs`, and `main.rs`.

## 10. Mitigation and Hardening

| Layer | Manual Operator Action | Operational Impact |
|---|---|---|
| Container & Socket | Isolate the control host; avoid mounting `/var/run/docker.sock` on shared systems; pass `without_tool_cache` equivalent or prune `neurosploit-*` volumes between engagements. | Slightly slower tool setup per run. |
| Network & Egress | Keep `NS_BIND_ADDR=127.0.0.1` and Neo4j loopback-only; place a firewall or egress allowlist proxy in front of `--network bridge` sandboxes. | Blocks unintended off-scope egress. |
| Secrets & Logging | Leave `OPENSEARCH_URL` unset unless access-controlled and TLS-verified (`OPENSEARCH_VERIFY_TLS=true`); rotate API keys after runs; encrypt or restrict `./runs` and PostgreSQL `credentials` backups (`0700`). | Requires manual log access control. |
| Policy Ceilings | Keep `C2Policy.enabled: false`, `allow_persistence: false`, and `allow_lateral: false`; enforce explicit `--capability-token` grants for authorized staging tests. | Restricts high-risk modules. |
| Target Defenses | Enforce strict route authorization, rate limiting, and correlated request logging so automated replays hit deterministic `403`/`429` limits. | Standard production baseline. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Collect hash-chained audit logs, `exchanges.jsonl`, DB metadata, and target-side logs read-only.
2. **Reporting**: Deliver evidence-backed findings flagging unredacted log shipping, socket exposure, and epistemic tags.
3. **Plan**: Draft change-controlled hardening items (egress controls, volume pruning, secret rotation) for approval.
4. **Heal (strictly operator-led manual)**: Operators manually approve and execute config edits, container cleanup, key rotation, and target patches. Konoha never performs autonomous mutation.
5. **Post-Forensic**: Collect fresh post-change telemetry confirming removed socket/volume residue, revoked credentials, and halted probing.
6. **Post-Reporting**: Record unresolved `unknown` gaps (e.g., external OpenSearch retention) and collect operator sign-off.

## 12. Konoha Capability Mapping

Only real tools from `src/mcp_tool_manifest.json` are listed below.

| Defensive Task | Konoha MCP Tool(s) | Status / Explicit Gap |
|---|---|---|
| Inspect exported audit JSONL, `exchanges.jsonl`, Compose, and Rust/JS source | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Supported locally on workspace files. |
| Review target source code for verified flaws | `code_search`, `code_symbol`, `code_impact`, `code_context`, `get_file_structure` | Supported on indexed local roots. |
| Static security audit, prose hygiene, advisory lookup | `akatsuki`, `anti_slop`, `docs_ai_detector`, `web_search` | Supported read-only. |
| Pre-registered Vault actions | `vault_list`, `vault_run` | Scoped to operator-configured Vault entries. |
| Reused Akatsuki references | `six-stage-blue-team-lifecycle.md`, `agent-execution-surface-defense.md`, `config-hardening.md` | Cross-reference in Blue Mode. |
| Live PostgreSQL, Neo4j, OpenSearch, Docker socket events, WAF/SIEM ingestion | None in `src/mcp_tool_manifest.json` | Unsupported gap. Operator must provide redacted UTC exports manually. No monitoring daemon exists. |

## 13. Limitations and Unknowns

- **Codebase sampling**: Out of `863` tracked files (`251` under `neurosploit-rs`, `532` under `agents_md/`), review focused on entry points, `sandbox.rs`, `netguard.rs`, `audit.rs`, `traffic_store.rs`, `logship.rs`, `noise_governor.rs`, `mcp_profiles.rs`, `c2/types.rs`, `web/server.js`, `db/schema.sql`, and Docker files (`source_limited` for `agents_md/*`, `evasion.rs`, `exfil.rs`, `phish/*`, and `c2/` internals).
- **Version drift**: `Cargo.toml` (`4.7.0`), `lib.rs` (`v4.6.0`), and `main.rs` (`v4.3.3`) disagree (`source-verified`); documentation claims should be checked against source.
- **No runtime execution**: Binary builds, live MCP profile hot-reload, and OpenSearch ingestion were not executed (`unknown`).

## 14. References

- [`LICENSE`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/LICENSE) (MIT)
- [`neurosploit-rs/Cargo.toml`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/Cargo.toml) (version `4.7.0`)
- [`neurosploit-rs/crates/harness/src/lib.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/lib.rs#L1-L100) (module map, `v4.6.0` header)
- [`neurosploit-rs/app/src/main.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/app/src/main.rs#L27-L315) (`Cmd`, `--capability-token`, `v4.3.3` header)
- [`neurosploit-rs/crates/harness/src/sandbox.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/sandbox.rs#L116-L255) (`Sandbox`, cache volumes, `create_argv`)
- [`neurosploit-rs/crates/harness/src/netguard.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/netguard.rs#L1-L100) (`normalize_host`, `parse_ip_any`)
- [`neurosploit-rs/crates/harness/src/audit.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/audit.rs#L1-L130) (`AuditRecord` hash chain)
- [`neurosploit-rs/crates/harness/src/traffic_store.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/traffic_store.rs#L1-L40) (`exchanges.jsonl`, `MAX_BODY`)
- [`neurosploit-rs/crates/harness/src/logship.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/logship.rs#L1-L50) (`OPENSEARCH_URL`, unredacted export)
- [`neurosploit-rs/crates/harness/src/noise_governor.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/noise_governor.rs#L1-L50) (`GovernorConfig`)
- [`neurosploit-rs/crates/harness/src/mcp_profiles.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/mcp_profiles.rs#L1-L80) (`Profile` enum)
- [`neurosploit-rs/crates/harness/src/c2/types.rs`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/neurosploit-rs/crates/harness/src/c2/types.rs#L1-L45) (`C2Policy`)
- [`web/server.js`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/web/server.js#L457-L5864) (spawn, JWT, listen defaults)
- [`mcp/bin/neurosploit-mcp`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/mcp/bin/neurosploit-mcp) (stdio wrapper)
- [`db/schema.sql`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/db/schema.sql#L14-L202) (PostgreSQL tables)
- [`Dockerfile`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/Dockerfile) (`10001:10001`, `0.0.0.0:8787`)
- [`Dockerfile.kali`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/Dockerfile.kali#L1-L40) (Kali worker toolbox)
- [`docker-compose.yml`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/docker-compose.yml) (`docker.sock`, loopback bindings)
- [`docker-compose.neo4j.yml`](https://github.com/JoasASantos/NeuroSploit/blob/0e5f566db4024e26b3ca57584c7ad9ebb8a876ea/docker-compose.neo4j.yml) (loopback Neo4j)
