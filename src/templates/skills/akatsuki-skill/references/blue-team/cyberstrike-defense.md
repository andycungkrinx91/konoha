---
name: akatsuki-skill/blue-team/cyberstrike-defense
description: Source-verified Blue-Team defensive dossier for CyberStrikeus/CyberStrike (explicitly disambiguated from Sycun/CyberStrikeAI) covering Bun/TS monorepo architecture, tier gates, loopback auth bypass, unauthenticated OOB management API, replay governor, telemetry, Konoha MCP mapping, and manual remediation.
---

# CyberStrike Blue-Team Defensive Dossier

## 1. Purpose and scope

Use this dossier strictly in Blue Mode to review authorized CyberStrike deployments, isolate operator hosts, and investigate suspected traffic. This document covers **only** `CyberStrikeus/CyberStrike` (`https://github.com/CyberStrikeus/CyberStrike`, `AGPL-3.0`). It is unrelated to `Sycun/CyberStrikeAI`, which is a separate repository with different source code, licensing, and runtime architecture; no link to `Sycun/CyberStrikeAI` appears in checked README or package metadata (`source-verified`). Zero upstream code, prompts, or offensive recipes are copied here.

## 2. Research provenance

| Field | Value | Epistemic Label |
|---|---|---|
| Canonical URL | `https://github.com/CyberStrikeus/CyberStrike` (`packages/cyberstrike/package.json` v`2.0.0`) | `source-verified` |
| Branch and Commit SHA | `main`, `ef4b181dcb08637ff4df3605496d7ac06d232d11` | `source-verified` |
| Branch Drift Note | `AGENTS.md:3` states the default branch is `dev`; this snapshot pins `main` | `source-verified` |
| Commit Date (UTC) | `2026-12-24T18:07:28Z` (`ignore: update download stats 2026-12-24`) | `source-verified` |
| Static Research Date | `2026-12-26` | `source-verified` |
| Status | Active Bun `1.3.9` monorepo (`package.json`) | `source-verified` |
| License and Notices | `AGPL-3.0` (`LICENSE`, Copyright 2026 Cyberstrike `cyberstrike.io`; `AGPL-3.0-only` in `packages/cyberstrike/package.json`) | `source-verified` |
| Disambiguation | Distinct from `Sycun/CyberStrikeAI`; do not share IOCs, configs, or licenses across the two projects | `source-verified` |
| Posture | Reference-only defensive research; zero repository files executed, installed, built, or imported | `source-verified` |

## 3. Project architecture

CyberStrike uses an OpenCode-style Bun/TypeScript monorepo (`package.json`, `effect@4.0.0-beta.83`, `ai@6.0.168`, `hono@4.10.7`, `drizzle-orm`, `solid-js`). Workspaces include:

- **Core CLI and server (`packages/cyberstrike`)**: yargs CLI (`src/index.ts`), Hono HTTP/WebSocket server (`src/server/server.ts`, default `http://localhost:4096`), Drizzle SQLite persistence (`cyberstrike.db`), MCP routes, cloud inventory, OOB server, and HTTP replay governor.
- **Agents (`packages/cyberstrike/src/agent/agent.ts`)**: `cyberstrike` (primary, full access), `general` (subagent), `triage` (restricted subagent limited to read/grep/glob/list, `triage_vulnerability`, `web_get_session_context`, `http_replay`), and `explore` (codebase search subagent). Additional methodology prompts sit under `src/agent/prompt/vuln/`.
- **Tier gate (`packages/cyberstrike/src/tier/tier.ts`)**: `CYBERSTRIKE_TIER` selects `free` (default), `pro`, or `enterprise`; unknown values fall back to `free`.
- **Cloud and extension packages**: `packages/brain` (Pro/Enterprise relay, playbooks, wallet), `packages/aws`, `packages/azure`, `packages/gcp`, `packages/hackbrowser` (Chromium extension and HAR ingest), `packages/http-recorder`, `packages/app`, `packages/desktop` (Electron), `packages/console`, `packages/containers`, `packages/re`, `packages/vortex`, and `packages/web`.

## 4. Implemented methodology

1. **Skill-backed planning**: README cites `7,600+` methodology files (`doc-claim`); `.cyberstrike/skill/` actually includes sizable benchmark trees such as CIS AWS checks (`source-verified`).
2. **Delegation and defaults**: `cyberstrike` dispatches `general`, `explore`, or specialist prompts with permissive defaults (`"*": "allow"`, `doom_loop: "ask"`, `external_directory: { "*": "ask" }`, `question: "deny"` in `packages/cyberstrike/src/agent/agent.ts:110-126`).
3. **Governed HTTP replay**: `Governor.DEFAULTS` (`src/replay/governor.ts:17-31`) caps rate (`5` RPS start), concurrency (`20` max), retries (`2`), body size (`5 MiB`), failures (`5`), and total requests (`5000`).
4. **Draft triage**: Restricted `triage` subagent (`agent.ts:165-225`) replays HTTP evidence before marking `triaged`, `rejected`, or `duplicate`; doubtful items remain `draft`.
5. **Callback validation**: `cyberstrike oob` logs DNS/HTTP hits for `*.CYBERSTRIKE_OOB_DOMAIN`.

## 5. Source-level execution map

| Layer | File Path and Symbol | Key Behavior / Boundary |
|---|---|---|
| CLI Entrypoint | `packages/cyberstrike/src/index.ts:1-89` | Registers `run`, `serve`, `web`, `oob`, `brain`, `hackbrowser`, `mcp`, `github`, `export`, `import`; sets `AGENT=1`, `CYBERSTRIKE=1` |
| Agent Registry | `packages/cyberstrike/src/agent/agent.ts:110-226` | Defines `cyberstrike`, `general`, `triage`, `explore` plus permission merges and `tier` metadata |
| Tier Gate | `packages/cyberstrike/src/tier/tier.ts:10-30` (`Tier.active`) | Reads `CYBERSTRIKE_TIER`; defaults unrecognized values to `free` |
| HTTP Server | `packages/cyberstrike/src/server/server.ts:58-60,115-145,692-744` | Hono API/UI on `:4096`, optional mDNS; Basic auth skipped when password unset or for non-proxied loopback |
| OOB Listener | `packages/cyberstrike/src/oob/server.ts:11-112` (`OobServer.start`) | UDP DNS `:53`, HTTP `:80`, management API `:8053` (`GET /i/:token`, no handler auth) |
| Brain Client | `packages/cyberstrike/src/cli/cmd/brain.ts:6-59` | Connects to `wss://brain.cyberstrike.io/v1/ws` (override `CYBERSTRIKE_BRAIN_URL`) with `CYBERSTRIKE_LICENSE` |
| Replay Governor | `packages/cyberstrike/src/replay/governor.ts:14-60` (`Governor.DEFAULTS`) | Pure rate, concurrency, budget, and circuit-breaker primitives |
| Session Share | `packages/cyberstrike/src/share/share-next.ts:12-60` (`ShareNext`) | Opt-out via `CYBERSTRIKE_DISABLE_SHARE`; requires `config.enterprise?.url` |
| SQLite Store | `packages/cyberstrike/src/storage/db.ts:1-60` | Drizzle ORM on `bun:sqlite` storing sessions/data at XDG `cyberstrike/cyberstrike.db` |
| Global Paths | `packages/cyberstrike/src/global/index.ts:1-54` | XDG data, config, state, cache, log, and bin dirs; `CYBERSTRIKE_TEST_HOME` override |
| Runtime Flags | `packages/cyberstrike/src/flag/flag.ts:6-57` (`Flag`) | Controls autoupdate, models fetch, external skills, Exa search, server auth, and auto-share |

## 6. Execution surface analysis

- **Process and subprocess**: Primary agent has `"*": "allow"` default access to shell (`src/tool/bash.ts`), patch/edit, `attack-script.ts`, `ci-audit.ts`, `cloud-audit.ts`, `ebpf.ts`, and `ensure-tools.ts` (`source-verified`).
- **Filesystem and temp artifacts**: Writes `cyberstrike.db`, logs, and downloaded binaries under XDG directories (`~/.local/share/cyberstrike/{log,bin}`, `~/.config/cyberstrike`, `~/.local/state/cyberstrike`, `~/.cache/cyberstrike` with `CACHE_VERSION = "21"` purge on mismatch; `src/global/index.ts:36-54`). Repository tree contains `packages/cyberstrike/cookies.txt` and `headers.txt` (contents deliberately unread).
- **Browser and HTTP**: `packages/hackbrowser` supplies a Chromium extension (`extension/manifest.json`, `background.js`, `capture-patch.js`) and HAR ingest (`src/har-ingest.ts`). HTTP replay engine (`src/replay/`) uses `fetch` and raw sockets.
- **DNS, network, egress, and proxy**: Optional `cyberstrike oob` binds UDP `:53`, TCP `:80`, and TCP `:8053`. mDNS discovery can advertise server presence when enabled (`server.ts:737-744`). Note `apiServer` on `:8053` checks only the `/i/:token` regex without authentication (`src/oob/server.ts:95-103`).
- **Container, mounts, and capabilities**: `packages/containers/` holds base/build Dockerfiles (`base`, `bun-node`, `rust`). No default `docker-compose.yml` enforcing container isolation for CLI runs exists at repo root (`source-verified`).
- **Env, secrets, and credentials**: `CYBERSTRIKE_SERVER_PASSWORD`, `CYBERSTRIKE_LICENSE`, cloud credentials (Bedrock, Azure, GCP), and LLM keys reside in env or local files. Basic auth skips `WWW-Authenticate` and trusts loopback peers lacking `x-forwarded-for` or `cf-connecting-ip` (`server.ts:121-135`).
- **Database and persistence**: SQLite `cyberstrike.db` stores sessions, messages, parts, and share records (`src/share/share.sql.ts`, `src/storage/schema.sql.ts`).
- **LLM provider and telemetry**: README lists `150+` providers (`doc-claim`). Code references `https://api.cyberstrike.io`, `https://cyberstrike.io/zen`, `wss://brain.cyberstrike.io/v1/ws`, `models.dev` (opt-out `CYBERSTRIKE_DISABLE_MODELS_FETCH`), and optional Exa (`CYBERSTRIKE_ENABLE_EXA`). `@sentry/solid` appears in root `package.json` catalog for UI/desktop builds (`source-verified`).

## 7. Observable forensic evidence

| Artifact | Producer / Path | Telemetry Needed | Correlation Key | Gap |
|---|---|---|---|---|
| Local DB and logs | XDG `cyberstrike/cyberstrike.db` and `log/` | Host filesystem snapshot | session ID, message ID, UTC time | Requires offline SQLite export; mutable local files |
| CLI process markers | `AGENT=1`, `CYBERSTRIKE=1` (`src/index.ts:77-78`) | Process/EDR audit | PID, start time, env keys | Easily unset or masked if wrapped |
| OOB callbacks | `OobStore` (`src/oob/server.ts`) | DNS/HTTP logs on OOB host | subdomain token, source IP | Ephemeral in-memory/host-side store unless logged externally |
| Brain WebSocket | `wss://brain.cyberstrike.io/v1/ws` | Proxy/TLS/DNS egress logs | SNI, destination IP, timestamp | Encrypted payload; Pro/Enterprise only |
| API / share traffic | `api.cyberstrike.io`, `models.dev`, `config.enterprise?.url` | Firewall/proxy egress logs | SNI, path, UTC time | Disabled when flags/config suppress fetch/share |

## 8. Defensive investigation playbook

1. **Triage questions**: Confirm the software is `CyberStrikeus/CyberStrike` and not `Sycun/CyberStrikeAI`. Check `CYBERSTRIKE_TIER`, whether `CYBERSTRIKE_SERVER_PASSWORD` was set, whether `cyberstrike oob` exposed `:8053`, and whether `brain connect` opened an external WebSocket.
2. **Evidence collection**: Capture XDG `cyberstrike/` files, active process command lines and listening sockets (`:4096`, `:8053`, `:53`, `:80`), browser extension inventory (`hackbrowser`), and proxy/DNS logs before stopping processes.
3. **Timeline reconstruction**: Align UTC timestamps across `cyberstrike.db` sessions, target WAF/API logs, DNS/OOB hits, and outbound TLS connections to LLM endpoints or `cyberstrike.io` services.
4. **Confidence tiers**: Mark `server.ts`, `oob/server.ts`, and `tier.ts` behaviors as `source-verified`; mark README provider/skill counts as `doc-claim`; require target-side logs before claiming confirmed impact.
5. **False positives and attribution limits**: Because CyberStrike shares OpenCode-derived config/UI patterns (`hono`, `models.dev`, XDG layout), generic OpenCode traces or standalone HTTP bursts never prove CyberStrike alone.

## 9. Detection and correlation guidance

Never rely on one header, port, or User-Agent. Require at least three independent corroborated signals across distinct layers (high-level behavioral categories: network probing, browser-assisted replay, and external control egress):

- **Target-side network and application**: Replay pairs near default governor ceilings (5 RPS starting rate, scaling concurrency toward 20).
- **Operator-host runtime**: Bun binary exporting `CYBERSTRIKE=1`, maintaining XDG `cyberstrike/cyberstrike.db`, exposing an optional `:4096` Hono listener (mDNS possible), or carrying `hackbrowser` Chromium extension manifests alongside `capture-patch.js` hooks.
- **Egress**: TLS sessions to `api.cyberstrike.io`, `cyberstrike.io/zen`, `wss://brain.cyberstrike.io/v1/ws`, or `models.dev`.
- **Blind spots**: Disabling models fetch or share flags erases two beacons, local Ollama removes cloud egress, and loopback peers skip Basic auth silently without leaving rejection traces.

## 10. Mitigation and hardening

- **Server and OOB auth**: Always set `CYBERSTRIKE_SERVER_PASSWORD` when running `serve`/`web`, place it behind a TLS proxy that sets `X-Forwarded-For`, and keep `CYBERSTRIKE_OOB_API_PORT` (`8053`) bound strictly to loopback or firewall-blocked (`CYBERSTRIKE_OOB_API_PORT=0` when in-process).
- **Least privilege and isolation**: Run CyberStrike inside a disposable container or VM with restricted host mounts and egress firewall rules rather than directly on a developer workstation holding SSH keys or cloud profiles. Tighten `agent` permissions via config so shell and external directory access prompt or deny.
- **Telemetry and egress control**: Set `CYBERSTRIKE_DISABLE_AUTOUPDATE=1`, `CYBERSTRIKE_DISABLE_MODELS_FETCH=1`, and `CYBERSTRIKE_DISABLE_SHARE=1` in restricted environments. Disable mDNS unless required. Audit tracked repo artifacts before adopting forks (`cookies.txt`, `headers.txt`).
- **Containment and impact**: Terminate `cyberstrike brain disconnect` or kill the listener process, revoke `CYBERSTRIKE_LICENSE` and LLM/cloud keys, and inspect target logs for replayed session tokens. Setting strict auth breaks unauthenticated local scripts until headers are added.

## 11. Six-stage Blue Team integration

1. **Forensic**: Preserve XDG `cyberstrike.db`, `log/`, listening port snapshots, and target/egress logs in UTC. Do not run `cyberstrike` binaries during evidence collection.
2. **Reporting**: Distinguish `CyberStrikeus/CyberStrike` from `Sycun/CyberStrikeAI`, separate `triage` agent statuses from independently verified target impact, and redact secrets.
3. **Plan**: Prepare manual change tickets for host isolation, server password enforcement, `:8053` firewalling, token rotation, and target app patches.
4. **Heal (strictly operator-led manual)**: Operators manually update configs, firewall rules, cloud IAM grants, and application code. Konoha Blue Mode never runs automated remote remediation or mutates production systems.
5. **Post-Forensic**: Collect fresh port scans, egress logs, and target access logs confirming stopped replay traffic, closed `:8053`, and revoked tokens.
6. **Post-Reporting**: Close incident tickets with epistemic tags and document any gaps (such as encrypted Brain WebSocket contents or unread fixture files).

## 12. Konoha capability mapping

| Blue-Team Activity | Real Konoha MCP Tools (`src/mcp_tool_manifest.json`) | Limits and Operator-Supplied Inputs |
|---|---|---|
| Review exported JSON/log artifacts and configs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Text/JSON workspace files only; export `cyberstrike.db` offline before review |
| Validate findings against target source | `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Local indexed repositories only |
| Static security audit and hygiene gates | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static review and Vault metadata; zero secret viewing |
| Check public CVEs or disambiguation notices | `web_search` | Public metadata only |
| Live monitoring, WebSocket capture, DNS/WAF collection | None (unsupported) | **Gap**: Konoha has no monitoring daemon or collector. Operators supply exported SIEM, proxy, DNS, and firewall logs |

Reused Akatsuki references: `blue-team/six-stage-blue-team-lifecycle.md`, `blue-team/agent-execution-surface-defense.md`, `blue-team/config-hardening.md`, `blue-team/secret-leakage-audit.md`, `blue-team/pentest-harness-archetype-defense.md`.

## 13. Limitations and unknowns

- **Source coverage gaps**: Tracked `cookies.txt` and `headers.txt` stay deliberately unread to prevent exposing any session values. Cloud modules (`aws`, `azure`, `gcp`), `packages/brain/src/` (`license.ts`, `playbook.ts`, `wallet.ts`), `packages/re`, `packages/vortex`, and active probe code were inventoried rather than audited line-by-line.
- **Branch drift**: `AGENTS.md` names `dev`, not `main`.
- **Runtime behavior**: Conditional UI Sentry initialization, GitHub app callbacks (`api.cyberstrike.io`), and live `hackbrowser` HAR ingestion traffic were never triggered dynamically.

## 14. References

Commit-pinned GitHub permalinks at `ef4b181dcb08637ff4df3605496d7ac06d232d11` (`Sycun/CyberStrikeAI` excluded as unrelated):

- [LICENSE](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/LICENSE#L1-L25) (AGPL-3.0) | [AGENTS.md](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/AGENTS.md#L1-L10) (`dev` branch note) | [README.md](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/README.md) (overview)
- [package.json](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/package.json#L1-L60) (root workspaces, catalog) | [packages/cyberstrike/package.json](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/package.json#L1-L60) (v2.0.0)
- [index.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/index.ts#L1-L89) (CLI, env flags) | [agent.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/agent/agent.ts#L110-L226) (four native agents)
- [tier.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/tier/tier.ts#L1-L30) (runtime tier gate) | [server.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/server/server.ts#L58-L145) (loopback auth bypass)
- [oob/server.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/oob/server.ts#L1-L115) (DNS `:53`, HTTP `:80`, API `:8053`) | [brain.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/cli/cmd/brain.ts#L1-L60) (WebSocket client)
- [governor.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/replay/governor.ts#L1-L60) (rate caps) | [share-next.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/share/share-next.ts#L1-L60) (sharing opt-out)
- [global/index.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/global/index.ts#L1-L54) (XDG cache/data) | [flag.ts](https://github.com/CyberStrikeus/CyberStrike/blob/ef4b181dcb08637ff4df3605496d7ac06d232d11/packages/cyberstrike/src/flag/flag.ts#L1-L57) (feature flags)

Additional inspected files: `storage/db.ts` wires Drizzle migrations over `bun:sqlite`. GitHub integration (`cli/cmd/github.ts:350,462`) calls `api.cyberstrike.io/get_github_app_installation` and uses `dev.cyberstrike.io` for mock shares. Monorepo packaging combines Electron (`electron-builder.config.ts`), Nix (`nix/cyberstrike.nix`), Bun (`bunfig.toml`), and SST (`infra/app.ts`, `infra/secret.ts`), while CORS allows `x-cyberstrike-directory` (`server.ts:110`). Cache version `"21"` purges stale XDG cache folders automatically (`global/index.ts:36-54`).

Root `package.json` catalog also declares `@corvu/drawer`, `@kobalte/core`, `@lydell/node-pty`, `@npmcli/arborist`, `@octokit/rest`, `@openauthjs/openauth`, `@opentui/core`, `@pierre/diffs`, `@playwright/test`, `@tailwindcss/vite`, `dompurify`, `fuzzysort`, `marked`, `remeda`, `semver`, `shiki`, and `solid-sonner`. Checked `git ls-files` paths further show `cloud/domain-discovery.ts`, `cloud/trajectory.ts`, `tool/containerhook.ts`, `tool/iachook.ts`, `server/routes/bolt.ts`, and `server/routes/methodology.ts`.
