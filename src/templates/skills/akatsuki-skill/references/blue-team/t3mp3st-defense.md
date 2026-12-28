---
name: akatsuki-skill/blue-team/t3mp3st-defense
description: Source-verified Blue-Team defensive dossier for elder-plinius/T3MP3ST covering its Admiral/General/Operator hierarchy, loopback Express guard vs Docker bind, approval gating opt-in, MCP stdio server, egress/persistence, and manual hardening.
---

# T3MP3ST Blue-Team Defensive Dossier

## 1. Purpose and Scope

Use this reference in **Blue Mode** only. It supports defenders hardening targets, auditing authorized staging deployments, and investigating suspected T3MP3ST activity. Every claim separates static source evidence from documentation claims, inferences, hypotheses, and unknowns. Zero upstream code, prompts, payloads, or exploit strings are reproduced.

## 2. Research Provenance

| Field | Value | Basis |
|---|---|---|
| Canonical URL | `https://github.com/elder-plinius/T3MP3ST` | code |
| Branch | `main` | code |
| Pinned Commit SHA | `29824d5625ede419ac8cdae418c8f4c72c6270f7` | code |
| Commit Date (UTC) | `2026-09-08T03:04:14Z` (`v1.0.0` checkpoint, #217) | git |
| Research Date | `2026-12-26` | log |
| Status | Node.js 22 / TypeScript (`1.0.0`, `package.json:2-3`, 1,836 files) | code |
| License & Notices | `LICENSE`: GNU AGPL-3.0; `README.md:332`: `AGPL-3.0`; `package.json:141`: `AGPL-3.0-or-later`. | code |
| Execution Constraint | Zero scripts inside the clone (including `npm run verify-claims`) were executed. | policy |
| Posture | Read-only static review. Zero builds, runs, installs, or copied code/prompts. | policy |

Labels used below: `source-verified` (pinned files), `doc-claim` (unconfirmed docs), `inference` (multi-signal deduction), `hypothesis` (untested theory), `unknown` (missing evidence).

## 3. Project Architecture

T3MP3ST is a Node.js 22 / TypeScript multi-agent security testing platform exposing a CLI (`src/cli.ts`), an Express HTTP API (`src/server.ts`, port `3333`), a stdio MCP server (`src/mcp-server.ts`), an optional Kali Linux+ tools container (`tools/Dockerfile`), and optional Supabase remote persistence (`src/persistence/supabase.ts`).

| Component | Source Path and Key Symbols | Role and Trust Boundary |
|---|---|---|
| Admiral (Intake Officer) | `src/admiral/index.ts:Admiral`, `briefToDirective` | Turns natural-language operator briefs into structured mission directives without executing tools (`admiral/index.ts:53-55,178,239`). |
| Op General (Planner) | `src/general/index.ts:OpGeneral` | Plans campaigns, assigns specialist archetypes, tracks sitreps, and adapts execution (`general/index.ts:66,107,299-315`). |
| Decomposition Orchestrator | `src/orchestration/orchestrator.ts:DecompositionOrchestrator` | Coordinates task decomposition and emits lifecycle events (`orchestrator.ts:95`). |
| Specialist Agent Loop | `src/agent/index.ts:AgentLoop`, `createAgentLoop`, `runAgentTask` | Executes role-scoped tool allowlists with shared pack-board coordination (`agent/index.ts:38,123,527-532,681-692`). |
| Arsenal & Approval Gate | `src/arsenal/index.ts:SPICY_BUILTIN_TIERS`; `approval.ts` | Wraps CLI probes via `execFile` (`arsenal/index.ts:9,3361,3380`). Credential and active-injection built-ins ship ungated unless `T3MP3ST_GATE_BUILTINS=1` (`arsenal/index.ts:574-587`). |
| Express Control Server | `src/server.ts:isLoopbackHostname`, `isLoopbackOrigin`, `isSameOriginAsHost` | Default binds `127.0.0.1:3333` (`0.0.0.0` when `DOCKER=true`). Protects against browser CSRF via Origin/Host checks, without Bearer-token auth (`server.ts:169-260`). |
| MCP Server | `src/mcp-server.ts:StdioServerTransport` | Exposes `security_recon` over local `stdio` (`mcp-server.ts:11,52,190,209`). |
| Evidence, DFIR & Deception | `src/evidence/gate.ts:gateLiveFinding`; `dfir/toolkit.ts:DfirToolkit`; `deception/honeytokens.ts:HoneytokenManager` | Tracks live-finding gates, read-only acquisition/containment preview digests, and honeytoken lifecycle audits (`gate.ts:33`, `toolkit.ts:24-30`, `honeytokens.ts:16`). |

## 4. Implemented Methodology

All phases below are `source-verified` except where noted:
1. **Mission Intake & Gate**: `Admiral` drafts briefs and defers launch to operator confirmation (`admiral/index.ts:99,239`). `/api/mission-gate` and `/api/approvals/*` track approval state (`server.ts:5021-5144,5293`).
2. **Planning & Decomposition**: `OpGeneral` builds `OpPlan` allocations across specialist archetypes (`general/index.ts:66,107`). `DecompositionOrchestrator` turns hypotheses into work orders (`/api/hypotheses/:id/decompose`, `server.ts:5542`).
3. **Tool Dispatch**: `AgentLoop` invokes allowlisted probes via `execFileAsync` (`arsenal/index.ts:3380`) plus optional Playwright Chromium (`arsenal/browser.ts:52-73`). Credential and active-injection built-ins ship ungated unless `T3MP3ST_GATE_BUILTINS=1` (`arsenal/index.ts:578-587`).
4. **Evidence Gating & Retest**: `gateLiveFinding` (`evidence/gate.ts:33`) checks live findings before promotion; `mission/recovery.ts` handles recovery.
5. **Reporting & Alerts**: `writeMissionReport` outputs timestamped Markdown under `reports/` (`auto-report.ts:77-83`). `integrations/alerts.ts` targets Slack, Discord, and SIEM webhooks (`alerts.ts:5,152-153`).
6. **External Claims Verification**: `package.json:26` defines `verify-claims`, and `README.md:21` cites `27/27` (`doc-claim`). Neither script nor badge was run or confirmed.

## 5. Source-Level Execution Map

```text
src/cli.ts OR src/server.ts (Express :3333, HOST=127.0.0.1 or 0.0.0.0 if DOCKER=true)
  -> CORS & CSRF Origin/Referer/Host guards (no Bearer auth by default)
  -> src/admiral/index.ts (MissionBrief -> Directive)
  -> src/general/index.ts:OpGeneral + src/orchestration/orchestrator.ts
  -> src/agent/index.ts:AgentLoop (role tool allowlist + pack board)
       -> src/arsenal/index.ts (execFile probes; SPICY_BUILTIN_TIERS ungated unless opt-in)
       -> src/arsenal/browser.ts (optional Playwright Chromium)
       -> src/net/proxy.ts (outbound proxy, bypass list, IP check endpoints)
  -> src/reporting/auto-report.ts (reports/<name>-<ts>.md)
  -> src/persistence/supabase.ts (optional LocalFirstPersistence -> SUPABASE_URL)
  -> src/integrations/alerts.ts (Slack/Discord/SIEM webhooks) + Telegram route
```

| Boundary | Exact File and Line | Verified Default |
|---|---|---|
| API Bind & Auth | `src/server.ts:169-260`; `Dockerfile:33-36`; `docker-compose.yml:15-16` | `127.0.0.1:3333` host default; `DOCKER=true` switches bind to `0.0.0.0`, while Compose publishes `127.0.0.1:3333:3333`. Requests without `Origin`/`Referer` are permitted; no Bearer-token auth implemented (`server.ts:176,255-260`). |
| Spicy Built-ins Gate | `src/arsenal/index.ts:574-587`; `approval.ts:25` | Credential and active-injection built-ins ship ungated unless `T3MP3ST_GATE_BUILTINS=1`. |
| LLM Provider Defaults | `src/config/index.ts:143-214,1055` | Supports OpenRouter, Venice, Anthropic, OpenAI, xAI, LiteLLM (`localhost:4000/v1`), Gemini, DeepSeek (`api.deepseek.com`), HuggingFace, NanoGPT, Novita, and Ollama (`localhost:11434/api`). |
| App & Tools Containers | `Dockerfile:3-43`; `tools/Dockerfile:14-55` | App uses pinned `node:22-alpine` digest running `npm run server`. Optional Kali tools image installs `radare2`, `gdb`, `nmap`, `sqlmap`, `ffuf`, `feroxbuster`, `semgrep`, `pip-audit`, and Go tools. |
| Outbound IP Check | `src/net/proxy.ts:107-114,316-317` | Loopback bypass list (`T3MP3ST_PROXY_BYPASS`); external IP checks target `https://ifconfig.co/json` and `https://api.ipify.org?format=json`. |

## 6. Execution Surface Analysis

Each surface below reflects static inspection (`source-verified`):
- **Process / Subprocess**: Runs probes through `child_process.execFile` (`arsenal/index.ts:9,3380`). `mcp-server.ts` serves over `stdio` within the caller's environment (`mcp-server.ts:209`).
- **Filesystem / Temp**: Reads `~/.t3mp3st/.env` (`config/index.ts:760,800`), writes Markdown reports into `./reports/` (`auto-report.ts:77-83`), and mounts `./reports` plus `./evidence` (`docker-compose.yml:13-14`).
- **Browser / HTTP**: Optional `playwright` import drives headless Chromium (`arsenal/browser.ts:52-73`). Express serves `/api/events` SSE (`server.ts:4846`) and mutating POST routes.
- **DNS / Network / Egress**: Calls LLMs (`config/index.ts:150-214`), `ifconfig.co`/`api.ipify.org` (`net/proxy.ts:316-317`), `hooks.slack.com`, `discord.com`/`discordapp.com` (`alerts.ts:152-153`), Telegram (`server.ts:6329`), and optional `SUPABASE_URL` (`supabase.ts:32`).
- **Container / Mounts / Caps**: `docker-compose.yml` mounts `./reports` and `./evidence` without `docker.sock` or extra Linux caps. `Dockerfile:1-43` omits a non-root `USER` directive.
- **Env / Secrets / Credentials**: Holds keys in `~/.t3mp3st/.env` or Compose `.env` (`docker-compose.yml:9`), including `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_BOT_TOKEN`, `SLACK_WEBHOOK_URL`, and `DISCORD_WEBHOOK_URL`. Comments warn against forwarding server keys to arbitrary hosts (`server.ts:7227-7228`).
- **Database / Persistence**: Local JSON/file storage plus optional `SupabasePersistenceAdapter` uploading bounded snapshots (`supabase.ts:32-105`).
- **LLM Provider / Telemetry**: No built-in PostHog or Scarf beacons appeared in core modules; webhooks fire solely when configured.

## 7. Observable Forensic Evidence

| Artifact | Code Origin | Generated Evidence | Required Telemetry | Gap / Missing Capability |
|---|---|---|---|---|
| Mission Reports | `src/reporting/auto-report.ts:77-83` | `reports/<safeName>-<timestamp>.md` | Host / volume disk | No cryptographic signing verified on auto-report Markdown. |
| Evidence Volume | `docker-compose.yml:14` | `./evidence/` artifacts | Host / volume disk | Live container contents vary by tool adapter. |
| API & SSE Logs | `src/server.ts:4846-5573` | Requests to `/api/approvals/*`, `/api/hypotheses/*`, `/api/work-orders/*`, `/api/events` | Reverse proxy / process logs | Origin-less local requests bypass CSRF guard without Bearer auth. |
| Remote Snapshots | `src/persistence/supabase.ts:53-105` | Snapshot objects in Supabase | Supabase audit logs | Requires operator-supplied cloud export. |
| Alert & IP Egress | `src/integrations/alerts.ts:152-153`; `net/proxy.ts:316-317` | Webhook posts to Slack/Discord/Telegram; IP lookup calls | Egress firewall / DNS logs | Disabled when webhook env vars are absent. |

Correlate UTC timestamps across `reports/*-<ms>.md`, alert webhook timestamps, egress proxy/DNS logs, and LLM provider request logs.

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was the server bound to `0.0.0.0` outside Compose's loopback port mapping? Was `T3MP3ST_GATE_BUILTINS=1` set? Were Supabase or chat webhooks active?
2. **Evidence Preservation**: Snapshot `reports/`, `evidence/`, container inspect output, and metadata for `~/.t3mp3st/.env` (never copy secret values into tickets). Hash exported artifacts.
3. **Timeline Reconstruction**: Normalize timestamps to UTC. Align report filenames (epoch ms), Slack/Discord alert timestamps (`occurredAt`), target WAF logs, and external IP lookup requests.
4. **Confidence Classification**: Classify every item as `source-verified`, `doc-claim` (e.g., `27/27` badge), `inference`, `hypothesis`, or `unknown`.
5. **False Positives & Attribution Limits**: `nmap`, `sqlmap`, `ffuf`, `feroxbuster`, `radare2`, and `semgrep` are widely used defensive and research tools. Network scans alone cannot attribute traffic to T3MP3ST.

## 9. Detection and Correlation Guidance

High-level behavioral categories: **Reconnaissance**, **Discovery**, and **Command and Control / Exfiltration** (LLM gateway, webhook alerts, and optional Supabase snapshots).

Require **at least three corroborated signals** across independent layers; an isolated User-Agent or header never proves attribution:
- **Host / Container**: Node 22 container running `t3mp3st` on port `3333` with `DOCKER=true` and `./reports`/`./evidence` mounts, or host `stdio` MCP process named `t3mp3st-chef-specials` (`mcp-server.ts:190`).
- **Disk / Config**: Presence of `~/.t3mp3st/.env` and timestamped Markdown files matching `<name>-<epoch_ms>.md` under `reports/`.
- **Network / Egress**: Calls to `ifconfig.co/json` or `api.ipify.org` paired with multi-provider LLM traffic (OpenRouter, DeepSeek, Venice, NanoGPT, Novita), optional Slack/Discord/Telegram webhooks, and active target probing.
- **Blind Spots**: Local Ollama inference eliminates cloud LLM egress; disabled webhooks leave no alerting trace; origin-less loopback requests generate minimal auth audit trails.

## 10. Mitigation and Hardening

| Layer | Configuration / Control | Isolation & Impact |
|---|---|---|
| API & Auth | Keep `docker-compose.yml` bound to `127.0.0.1:3333` (`docker-compose.yml:16`). Never expose `T3MP3ST_HOST=0.0.0.0` without placing a TLS reverse proxy enforcing authentication in front (`server.ts:175-182`). | Minimal friction; prevents unauthorized remote API execution. |
| Tool Gating | Set `T3MP3ST_GATE_BUILTINS=1` in staging runs so credential and active-injection built-ins require approval (`arsenal/index.ts:578-587`). | Adds approval pauses; reduces accidental intrusive probing. |
| Container & Secrets | Run app container as a non-root user, drop unused capabilities, and restrict `~/.t3mp3st/.env` modes (`0600`). Do not place production `SUPABASE_SERVICE_ROLE_KEY` on shared assessment hosts. | Standard hardening; limits container breakout impact. |
| Egress & Containment | Restrict egress to approved targets and LLM endpoints; block unintended webhooks. Contain suspected unauthorized runs by stopping the `t3mp3st` container and rotating LLM, Telegram, Slack/Discord, and Supabase keys. | Clean rollback by restoring approved config snapshots. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Collect `reports/`, `evidence/`, container inspect records, egress DNS/proxy logs, and target WAF logs in UTC.
2. **Reporting**: Separate confirmed target-side impact from unverified auto-reports and `doc-claim` benchmark badges.
3. **Plan**: Propose operator-reviewed hardening (reverse-proxy auth, `T3MP3ST_GATE_BUILTINS=1`, non-root container, key rotation).
4. **Heal (Strictly Operator-Led Manual)**: Operators manually edit configs, rotate keys, patch targets, and redeploy under formal change control. Konoha performs zero autonomous production mutation.
5. **Post-Forensic**: Collect fresh port-bind checks, container user verification, approval-gate checks, and clean target WAF logs.
6. **Post-Reporting**: Close incident records with explicit epistemic labels and unresolved unknowns.

## 12. Konoha Capability Mapping

| Defensive Task | Verified Konoha MCP Tool(s) | Gap / Requirement |
|---|---|---|
| Inspect exported `reports/`, configs, Dockerfiles, or Compose YAML | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Accessible text files only; never read `.env` secret values directly. |
| Verify reported findings in target source | `code_index`, `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Indexed local source only. |
| Audit secret exposure and Blue-Mode final gate | `vault_list`, `vault_run`, `akatsuki`, `anti_slop`, `docs_ai_detector` | Static analysis only. |
| Advisory lookup & refs | `web_search`, `get_skill`, `find_skill` | Reuses `akatsuki-skill/blue-team/{autonomous-pentester-defense,agent-execution-surface-defense,six-stage-blue-team-lifecycle,config-hardening,secret-leakage-audit}`. |
| Collect live Supabase, Telegram, Slack, WAF, or Docker telemetry | None (unsupported) | **Operator-supplied exports required**. Konoha provides no monitoring daemon or collector. |

## 13. Limitations and Unknowns

- **Uninspected modules**: Core orchestration, API origin/auth guards, MCP server, arsenal approval, proxy, alerts, persistence, reporting, DFIR/honeytoken interfaces, config, and Dockerfiles were checked across 1,836 tracked files; `src/server.ts` exceeds 7,900 lines and was sampled selectively at high-risk routes.
- **Skipped scripts**: Zero repo scripts (`npm run verify-claims`, benchmarks, smoke suites) ran. The `verify-claims 27/27` badge remains an unconfirmed `doc-claim`.
- **License mismatch**: `package.json:141` specifies `AGPL-3.0-or-later`, whereas `README.md:332` writes `AGPL-3.0`; verify legal obligations before reuse.
- **Telemetry gaps**: Target WAF, Supabase cloud, webhook, and LLM gateway logs were absent.

## 14. References

Commit-pinned base (`29824d5625ede419ac8cdae418c8f4c72c6270f7`):
- [package.json](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/package.json#L1-L141) | [Dockerfile](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/Dockerfile#L1-L43) | [docker-compose.yml](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/docker-compose.yml#L1-L22) | [tools/Dockerfile](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/tools/Dockerfile#L1-L55)
- [server.ts](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/src/server.ts#L169-L260) | [mcp-server.ts](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/src/mcp-server.ts#L11-L209) | [admiral/index.ts](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/src/admiral/index.ts#L53-L239) | [general/index.ts](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/src/general/index.ts#L66-L315)
- [arsenal/index.ts](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/src/arsenal/index.ts#L574-L590) | [alerts.ts](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/src/integrations/alerts.ts#L5-L153) | [supabase.ts](https://github.com/elder-plinius/T3MP3ST/blob/29824d5625ede419ac8cdae418c8f4c72c6270f7/src/persistence/supabase.ts#L32-L105)

Additional audited paths at the same commit: `src/orchestration/orchestrator.ts:95`, `src/agent/index.ts:38-692`, `src/arsenal/browser.ts:52-73`, `src/config/index.ts:143-214`, `src/net/proxy.ts:107-317`, `src/reporting/auto-report.ts:77-87`, `src/evidence/gate.ts:33`, `src/dfir/toolkit.ts:24-30`, `src/deception/honeytokens.ts:16`.
