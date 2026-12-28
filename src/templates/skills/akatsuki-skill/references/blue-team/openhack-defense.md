---
name: akatsuki-skill/blue-team/openhack-defense
description: Source-verified Blue-Team defensive dossier for openhackai/OpenHack covering its Bun/TypeScript code scanner, isolated ph4 pentest containers with allowlisting egress proxy, strict loopback dashboard security, telemetry opt-out, and manual hardening.
---

# OpenHack Blue-Team Defensive Dossier

## 1. Purpose and Scope

Use this reference in **Blue Mode** only. It supports defenders reviewing authorized staging assessments, auditing local OpenHack deployments, and hardening target systems. Every statement separates static source evidence from documentation claims, inferences, hypotheses, and unknowns. Zero upstream code, prompts, payloads, or attack recipes are reproduced.

## 2. Research Provenance

| Field | Value | Basis |
|---|---|---|
| Canonical URL | `https://github.com/openhackai/OpenHack` | code |
| Branch | `main` | code |
| Pinned Commit SHA | `15d379be32ffd6c5f88b6736a0ea2f73575ac936` | code |
| Commit Date (UTC) | `2026-12-26T14:39:50Z` (PR #149 `feat/dashboard-redesign`) | git |
| Research Date | `2026-12-26` | log |
| Status | Active Bun/TS + Python repo (`@openhack/local` `2.1.1`, `package.json:2-3`, 314 files) | code |
| License & Notices | `AGPL-3.0-only` (`package.json:4`, `LICENSE`); `THIRD_PARTY_NOTICES.md`, `licenses/BUN-LICENSE.md` | code |
| Discovery Link Caveat | Referral link `https://lnkd.in/dGKWGYYQg` returned HTTP 404 and is absent from the repository tree. | negative check |
| Posture | Read-only static review. Zero builds, runs, installs, or copied code/prompts. | policy |

Labels used below: `source-verified` (pinned files), `doc-claim` (unconfirmed docs), `inference` (multi-signal deduction), `hypothesis` (untested theory), `unknown` (missing evidence).

## 3. Project Architecture

OpenHack pairs a Bun `>=1.3.0` / TypeScript / React local application (`package.json:19-50`) with a containerized Python 3.12 dynamic testing engine called `ph4` (`src/harnesses/pentest/engine/src/ph4/`).

| Component | Source Path and Key Symbols | Role and Trust Boundary |
|---|---|---|
| Local Workspace & CLI | `src/core/workspace.ts:LocalWorkspace`; `src/cli/index.ts` | Coordinates static code scans, chats, credentials, optional account state, and pentest runs under `~/.openhack` (`workspace.ts:23-55`, `files.ts:6-7`). |
| Loopback Dashboard | `src/server/index.ts:startDashboard`; `src/server/security.ts:localRequestError`, `mutationRequestError` | Binds `127.0.0.1`, validates Host/Origin/`Sec-Fetch-Site`, requires `X-OpenHack-Client: dashboard` + JSON on mutations, and sets CSP headers (`server/index.ts:116-117`, `security.ts:2-37`). |
| Code-Scanning Harness | `src/harnesses/code-scanning/scanner.ts`; `store.ts:Store` | Runs LLM-assisted static analysis bounded by `DEFAULT_SCAN_USD = 50` and auto-resume limits (`workspace.ts:12-15`). |
| Pentest Runner & Service | `src/harnesses/pentest/docker.ts:Docker`; `pentests.ts:LocalPentests`; `ph4/service/server.py:Service` | Orchestrates Docker images and optional queued HTTP job service (`PH4_SERVICE_KEY`, `x-api-key` constant-time check, `service/server.py:3,366-367`). |
| Isolated Agent & Proxy | `src/harnesses/pentest/engine/src/ph4/sandbox.py:Sandbox`; `engine/docker/egress_proxy.py` | Creates an `--internal` Docker network connecting an unprivileged read-only agent container (`uid 10001`) solely through a read-only allowlisting egress proxy (`uid 10002`, `sandbox.py:70-95`, `proxy.Dockerfile:4-5`). |
| Swarm Coordinator | `src/harnesses/pentest/engine/src/ph4/swarm.py:Swarm` | Assigns coarse weakness-family intents via exclusive graph leases and shares notes under `/work/shared/` (`swarm.py:8-46`). |
| Telemetry & Updates | `src/core/telemetry.ts:telemetryAllowed`; `src/core/updates.ts` | Sends install/update ping only in standalone builds; checks GitHub Releases unless `OPENHACK_NO_UPDATE_CHECK=1` (`telemetry.ts:14,38-46`, `updates.ts:12-13,99`). |

## 4. Implemented Methodology

All six phases below are `source-verified`:
1. **Static Code Scan**: `LocalWorkspace` invokes `scanner.ts` to map code structure, run role-specific model passes, merge findings, and persist locally.
2. **Containerized Dynamic Run**: `ph4.pentest:run` builds internal network `ph4-<id>-net`, launches `ph4-<id>-proxy` and `ph4-<id>-agent`, and copies optional source into `/work` (`sandbox.py:44-108`).
3. **Coarse Swarm Dispatch**: `Swarm` creates one intent per weakness family (`access control`, `injection`, `authentication and sessions`, `server-side requests and files`, `client-side`, `swarm.py:46-65`). Workers acquire exclusive leases and share notes under `/work/shared/`.
4. **Egress & Rate Control**: HTTP/S traffic routes through `egress_proxy.py` on port `3128`, validating `ALLOW_HOSTS`, pacing via token-bucket `MAX_RPS` (`SIGUSR1`/`SIGUSR2`), rewriting host headers, and stamping `X-OpenHack-Engagement: <id>` (`egress_proxy.py:62-83,309-320`).
5. **Review & Deduplication**: `pentest.py` calls `review_findings`, `match_findings` against `known_issues`, and `duplicates` (`pentest.py:769,861,880`). `guardrails.py:refuse_damage` screens destructive commands.
6. **Reporting & Resume**: Emits `events.jsonl`, `transcript.jsonl`, `proxy-log.jsonl`, `report.json`, and `report.md` (`pentest.py:5-6,988,1039-1040`). `LocalPentests` merges resumed runs using `0o600` mode (`pentests.ts:537-574`).

## 5. Source-Level Execution Map

```text
bin/openhack -> src/cli/index.ts -> src/core/workspace.ts:LocalWorkspace
  -> src/server/index.ts:startDashboard (127.0.0.1, localRequestError + CSP)
  -> [static] src/harnesses/code-scanning/scanner.ts -> store.ts (~/.openhack)
  -> [dynamic] src/harnesses/pentest/pentests.ts:LocalPentests
       -> runner.Dockerfile (mounts host docker.sock) -> python3 -m ph4.pentest
            -> ph4/sandbox.py:Sandbox.start
                 -> docker network create --internal ph4-<id>-net
                 -> ph4-<id>-proxy (egress_proxy.py :3128, ALLOW_HOSTS, X-OpenHack-Engagement)
                 -> ph4-<id>-agent (uid 10001, read-only, cap-drop ALL, HTTP_PROXY=proxy:3128)
            -> ph4/swarm.py + ph4/loop.py + ph4/review.py
            -> outputs: events.jsonl, transcript.jsonl, proxy-log.jsonl, report.{json,md}
```

| Boundary | Exact File and Line | Verified Default |
|---|---|---|
| Dashboard Bind & CSRF | `src/server/index.ts:116-117`; `src/server/security.ts:2-37` | `127.0.0.1`; rejects non-loopback Host, foreign Origin, cross-site fetches, and missing `X-OpenHack-Client: dashboard` header. |
| Agent Sandbox Hardening | `src/harnesses/pentest/engine/src/ph4/sandbox.py:85-95` | `--read-only`, `--cap-drop ALL`, `no-new-privileges:true`, `--memory 7600m`, `--pids-limit 4096`, `--user 10001:10001`, `nosuid` tmpfs mounts, `NO_PROXY=`. |
| Proxy Hardening | `src/harnesses/pentest/engine/src/ph4/sandbox.py:71-81`; `egress_proxy.py:72-83,318` | `--read-only`, `--cap-drop ALL`, `no-new-privileges:true`, `--memory 256m`, `--pids-limit 256`, `host-gateway` only when `engagement.is_local`. |
| Pinned Tooling | `src/harnesses/pentest/engine/docker/agent.Dockerfile:10-46` | Chromium via Playwright `1.*`, `sqlmap`, `jwt_tool`, `ffuf` `2.1.0`, and SecLists pinned by commit/version. |
| Account Gate | `src/core/workspace.ts:23-28`; `src/core/account.ts:22-26` | Hosted account disabled unless `OPENHACK_ACCOUNT=1`; defaults to `https://app.openhack.com` (HTTPS enforced except localhost). |

## 6. Execution Surface Analysis

Each surface below reflects static inspection (`source-verified`):
- **Process / Subprocess**: Bun invokes Docker via `spawn(command, args)` without a shell (`docker.ts:26-30`). The runner container calls `docker` CLI to manage sibling proxy and agent containers (`runner.Dockerfile:1-10`).
- **Filesystem / Temp**: State lives in `$OPENHACK_HOME` (default `~/.openhack`, `files.ts:6-7`). Credentials write atomically to `credentials.json` (`credentials.ts:65`). Agents touch only `nosuid` tmpfs mounts (`/tmp`, `/work`, `/home/agent`, `sandbox.py:88-90`).
- **Browser / HTTP**: Playwright Chromium runs inside the agent forced via `HTTP_PROXY=http://proxy:3128` (`agent.Dockerfile:9-11`, `sandbox.py:28,83-84`).
- **DNS / Network / Egress**: Internal Docker bridge blocks direct egress from the agent. Only `egress_proxy.py` reaches allowlisted destinations. Host/runner processes call LLM APIs, `telemetry.openhack.com/v1/event` (standalone only), `api.github.com`, and `OPENHACK_APP_URL` when enabled (`telemetry.ts:14`, `updates.ts:12`, `account.ts:22`).
- **Container / Mounts / Caps**: `runner.Dockerfile:2-3` mounts host `docker.sock` to spawn sibling containers; the agent itself gets zero socket or host mounts.
- **Env / Secrets / Credentials**: `PH4_SERVICE_KEY`, `PH4_MODEL_API_KEY`, `PH4_CONTROL_TOKEN`, `~/.openhack/credentials.json`, and `/work/credentials.json` test accounts inside agent tmpfs (`pentest.py:576`).
- **Database / Persistence**: `ph4/service/server.py:95-106` uses SQLite for job queues; CLI runs use JSON/JSONL with `O_NOFOLLOW` reads (`files.ts`).
- **LLM Provider / Telemetry**: Supports OpenAI-compatible/Anthropic endpoints plus external Codex/Claude CLIs (`THIRD_PARTY_NOTICES.md:11`). Telemetry transmits install/update UUID, version, OS, and arch solely in standalone non-CI opted-in builds (`telemetry.ts:9-11,38-46`).

## 7. Observable Forensic Evidence

| Artifact | Code Origin | Generated Evidence | Required Telemetry | Gap / Missing Capability |
|---|---|---|---|---|
| Egress Proxy Log | `ph4/pentest.py:988`; `egress_proxy.py:188,320` | `proxy-log.jsonl` (allow/refuse/pace decisions, rewritten hosts) | Run output folder / Docker logs | Deleted if run output folder or container is purged. |
| Run & Transcript Logs | `ph4/pentest.py:473,695` | `events.jsonl`, `transcript.jsonl` | Run output folder | May contain sensitive test data and findings. |
| Reports | `ph4/pentest.py:1039-1040` | `report.json`, `report.md` | Run output folder | Findings remain agent assertions until verified against target logs. |
| Target Request Header | `egress_proxy.py:72,82-83` | `X-OpenHack-Engagement: <id>` | Target reverse-proxy / WAF log | Only present on HTTP traffic through `egress_proxy.py`; spoofable by unrelated clients. |
| Container Labels | `ph4/sandbox.py:52-53` | `ph4.job=<id>` label; `ph4-<hex>-{net,proxy,agent}` names | Docker daemon audit | Empty label when `PH4_JOB_ID` is unset. |

Correlate UTC timestamps across `events.jsonl`, `proxy-log.jsonl`, `ph4.job` container labels, `X-OpenHack-Engagement` proxy logs (when corroborated), and LLM provider request IDs.

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was the run authorized? Was `runner.Dockerfile` mounted with `docker.sock` on a shared host? Did `engagement.is_local` enable `host-gateway` rewriting?
2. **Evidence Preservation**: Copy `~/.openhack/` (excluding raw key exposure in tickets), run directories (`events.jsonl`, `transcript.jsonl`, `proxy-log.jsonl`, `report.{json,md}`), and Docker inspect output for `ph4-*` containers.
3. **Timeline Reconstruction**: Normalize to UTC and align `events.jsonl`, `proxy-log.jsonl`, target reverse-proxy logs, and LLM gateway billing logs.
4. **Confidence Classification**: Label statements `source-verified`, `doc-claim`, `inference`, `hypothesis`, or `unknown`.
5. **False Positives & Attribution Limits**: `sqlmap`, `ffuf`, `jwt_tool`, and Playwright Chromium are standard tools. Even `X-OpenHack-Engagement` is trivial to copy and must never be used alone for attribution.

## 9. Detection and Correlation Guidance

High-level behavioral categories: **Reconnaissance**, **Discovery**, and **Execution** (contained multi-worker testing and proxy-paced HTTP probes).

Require **at least three corroborated signals** across independent layers; an isolated User-Agent or header never proves attribution:
- **Host / Container**: Paired `ph4-<id>-agent` and `ph4-<id>-proxy` containers on an `--internal` network (`ph4-<id>-net`) with `cap-drop ALL`, `no-new-privileges`, and `runner` holding `docker.sock`.
- **Disk / Config**: Presence of `~/.openhack/credentials.json`, `telemetry.json`, and run folders holding `proxy-log.jsonl` and `transcript.jsonl`.
- **Network / Target Edge**: Evenly paced HTTP/S bursts (single-token bucket, zero burst) carrying `X-OpenHack-Engagement`, interspersed with `ffuf` discovery and Chromium navigation from one egress address.
- **Blind Spots**: Standalone telemetry disables under CI or `DO_NOT_TRACK`; source checkouts send zero telemetry; `host-gateway` targets bypass external firewalls; spoofed headers create false attribution.

## 10. Mitigation and Hardening

| Layer | Configuration / Control | Isolation & Impact |
|---|---|---|
| Runner & Docker Socket | Run `runner.Dockerfile` only on dedicated disposable VMs or rootless Docker hosts because mounting `docker.sock` grants host-daemon authority (`runner.Dockerfile:2-3`). | High host-blast-radius reduction; minor VM setup overhead. |
| Telemetry & Updates | Set `OPENHACK_TELEMETRY=0`, `DO_NOT_TRACK=1`, and `OPENHACK_NO_UPDATE_CHECK=1` in air-gapped or restricted environments (`telemetry.ts:42-43`, `updates.ts:99`). | Zero scanning impact; removes outbound install/update pings. |
| Service & Keys | Keep `ph4.service.server` behind TLS with strong `PH4_SERVICE_KEY`; restrict `~/.openhack/` file permissions (`0600`/`0700`); purge `/work` test credentials after runs (`pentest.py:576`). | Standard ops effort; prevents unauthorized job submission. |
| Target Controls | Enforce route-level authorization, rate limiting, and anomaly alerting against paced multi-worker requests; never treat `X-OpenHack-Engagement` as authentication. | Preserves availability and avoids bypass via header spoofing. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Preserve `events.jsonl`, `proxy-log.jsonl`, `transcript.jsonl`, `report.json`, Docker audit logs, and target WAF logs in UTC.
2. **Reporting**: Distinguish confirmed target-side impact from unverified `report.json` entries; record the HTTP 404 referral link caveat.
3. **Plan**: Recommend operator-approved target fixes, `docker.sock` isolation, credential rotation, and telemetry policy settings.
4. **Heal (Strictly Operator-Led Manual)**: Operators manually apply target patches, rotate test and LLM credentials, remove lingering `ph4-*` containers/networks, and tighten runner isolation. Konoha never performs unattended production mutations.
5. **Post-Forensic**: Collect fresh Docker inventory (zero `ph4-*` leftovers), fresh target access logs, and verification replay results.
6. **Post-Reporting**: Publish final report with epistemic tags and remaining unknowns.

## 12. Konoha Capability Mapping

| Defensive Task | Verified Konoha MCP Tool(s) | Gap / Requirement |
|---|---|---|
| Inspect `events.jsonl`, `proxy-log.jsonl`, `report.{json,md}`, or configs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Accessible text files only; SQLite job queue needs operator export. |
| Verify code-scanning or pentest findings in target source | `code_index`, `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Local indexed source only. |
| Audit secret exposure and Blue-Mode final gate | `vault_list`, `vault_run`, `akatsuki`, `anti_slop`, `docs_ai_detector` | Static checks only; never reveal credentials. |
| Advisory lookup & refs | `web_search`, `get_skill`, `find_skill` | Reuses `akatsuki-skill/blue-team/{autonomous-pentester-defense,agent-execution-surface-defense,six-stage-blue-team-lifecycle,config-hardening,secret-leakage-audit}`. |
| Collect live Docker socket, WAF, DNS, or SIEM telemetry | None (unsupported) | **Operator-supplied exports required**. Konoha provides no monitoring daemon or collector. |

## 13. Limitations and Unknowns

- **Referral link gap**: `https://lnkd.in/dGKWGYYQg` returned HTTP 404 and could not be matched to upstream announcements; provenance relies solely on the cloned GitHub commit.
- **Uninspected modules**: Review centered on core workspace, dashboard guards, telemetry, updates, Docker/sandbox, `egress_proxy.py`, `swarm.py`, `pentest.py`, and `service/server.py` across 314 files. Frontend TSX under `web/src/` and `src/providers/` adapters received no exhaustive walkthrough.
- **Runtime unknowns**: Zero Bun builds, standalone bundles, or containers ran. Cloudflare sandbox comments (`agent.Dockerfile:49`) remain unchecked.
- **Telemetry gaps**: Live host, daemon, target proxy, and LLM vendor records were absent.

## 14. References

Commit-pinned base (`15d379be32ffd6c5f88b6736a0ea2f73575ac936`):
- [package.json](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/package.json#L1-L58) | [telemetry.ts](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/core/telemetry.ts#L1-L57) | [security.ts](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/server/security.ts#L1-L37) | [server/index.ts](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/server/index.ts#L100-L120)
- [egress_proxy.py](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/harnesses/pentest/engine/docker/egress_proxy.py#L50-L90) | [sandbox.py](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/harnesses/pentest/engine/src/ph4/sandbox.py#L40-L120) | [pentest.py](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/harnesses/pentest/engine/src/ph4/pentest.py#L470-L1047) | [swarm.py](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/harnesses/pentest/engine/src/ph4/swarm.py#L1-L65)
- [runner.Dockerfile](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/harnesses/pentest/engine/docker/runner.Dockerfile#L1-L20) | [agent.Dockerfile](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/harnesses/pentest/engine/docker/agent.Dockerfile#L1-L60) | [service/server.py](https://github.com/openhackai/OpenHack/blob/15d379be32ffd6c5f88b6736a0ea2f73575ac936/src/harnesses/pentest/engine/src/ph4/service/server.py#L360-L425)

Additional audited paths at the same commit: `THIRD_PARTY_NOTICES.md`, `src/core/{account,updates,files,workspace}.ts`, `src/harnesses/pentest/{docker,pentests}.ts`, `src/harnesses/pentest/engine/docker/proxy.Dockerfile`.
