---
name: akatsuki-skill/blue-team/sapper-v2-defense
description: Source-verified Blue-Team defensive dossier for N1nEmAn/sapper-v2 covering its MITNC-1.0 license terms, flock-guarded fact graph, commander/worker tmux orchestration, TSecBench arena client, forensic footprint, and manual hardening.
---

# Sapper v2 Blue-Team Defensive Dossier

## 1. Purpose and Scope

Use this reference in **Blue Mode** only. It supports defenders investigating suspected Sapper v2 activity, reviewing authorized benchmark or staging runs, and verifying license and runtime constraints. Every claim separates static source evidence from documentation claims, inferences, hypotheses, and unknowns. Zero upstream code, prompts, KB entries, or payloads are reproduced.

## 2. Research Provenance

| Field | Verified Value | Epistemic Label |
|---|---|---|
| Canonical URL | `https://github.com/N1nEmAn/sapper-v2` | source-verified |
| Branch | `master` | source-verified |
| Pinned Commit SHA | `6dba614d6e671f1a5f519e8cdb1ccc40fd72a583` | source-verified |
| Commit Date (UTC) | `2026-12-22T04:13:28Z` (`MITNC-1.0` license badge, PR #16) | source-verified |
| Research Date | `2026-12-26` | source-verified |
| Status | Pure-stdlib Python CLI (`__version__ = "1.0.0"`, `lib/sapper.py:38`, 106 tracked files) | source-verified |
| License and Notices | `LicenseRef-MITNC-1.0` ("MIT + NO CLAUDE License", Copyright (c) 2026 N1nEmAn, `LICENSE:1-88`). GitHub API returns `NOASSERTION` due to custom terms. | source-verified |
| Reference Posture | Static read-only defensive research. Zero execution, installation, or copying of upstream code, prompts, datasets, or prose. | source-verified |

**License Note (Verbatim Inspection of `LICENSE:1-88`)**: Section 2 excludes Anthropic, PBC, its Affiliates (over 50% voting control), personnel acting for them, and crawlers, scrapers, models, or automated systems operated by or for them (including Claude and Claude Code) from any copyright, patent, TDM, training, evaluation, or benchmarking license. Notice flow-down applies to redistributions and derivatives. Independent third-party users retain use rights for non-Anthropic purposes without granting rights to Anthropic. Unintentional breach by a non-Excluded party carries a 30-day cure period after written notice. **Internal Repo Contradiction** (`source-verified`): `docker/Dockerfile:71` installs `@anthropic-ai/claude-code`, `lib/_settings_patch.py:3-6` modifies `.claude/settings.json`, and `DISCLAIMER.md:6` still refers to the "MIT license".

## 3. Project Architecture

Sapper v2 is a pure-standard-library Python engagement fact graph (`lib/sapper.py`, 4,726 lines) paired with Bash/tmux orchestration containers targeting TSecBench-style CTF benchmarks (`docker/Dockerfile:1-104`, `docker/Dockerfile.commander:1-53`).

| Component | Source Path and Key Symbols | Role and Trust Boundary |
|---|---|---|
| Fact Graph Store | `lib/sapper.py:Store`, `locked`, `atomic_write_json` | One JSON file per node under `.sapper/{facts,intents,hints}` with `fcntl.flock` locking (`sapper.py:41,119-189,790`). |
| Offline Knowledge Base | `lib/kb.py:KnowledgeBase`; `kb/entries/kb001.json..kb056.json` | 56 token-overlap-indexed JSON entries supporting air-gapped runs (`kb.py:5-65`). |
| Arena Platform Client | `lib/arena.py:ArenaClient` | Stdlib `urllib` client for `/openapi/v1/challenges` authenticated by `BENCHMARK_TOKEN` (`arena.py:39-100`). |
| Hook & Settings Patch | `lib/sapper-hook.py:sessionstart`; `lib/_settings_patch.py` | Injects up to 6,000 chars of graph state into session hooks and edits `<project>/.claude/settings.json` (`sapper-hook.py:104-120`, `_settings_patch.py:37-53`). |
| Commander / Worker TUI | `docker/commander/{entrypoint,worker,watchdog}.sh` | Boots tmux panes running interactive CLI agents with `bypassPermissions` and key rotation via `rotated.env` (`entrypoint.sh:47-105`, `watchdog.sh:145-331`, `worker.sh:200,398`). |
| Local Viewer | `lib/sapper.py:cmd_view`; `lib/view_template.html` | Serves read-only graph UI over `ThreadingTCPServer` (default `127.0.0.1`), warning on non-loopback bind (`sapper.py:3644-3666,4550`). |

State is stored directly in graph structure (`facts/`, `intents/`, `hints/`, terminal `goal` fact) rather than a centralized FSM (`sapper.py:15,40`).

## 4. Implemented Methodology

1. **Initialization** (source-verified): `sapper init` creates `.sapper/project.json` and terminal `goal.json` under exclusive `flock` (`sapper.py:140-189,1570`).
2. **Typed Facts & Hyperedge Intents** (source-verified): Typed facts (`host`, `service`, `cred`, `vuln`, `loot`, `flag`, `note`) carry scalar `key=value` maps (`sapper.py:51-99`). Intents link prerequisite facts to produced outcomes (`sapper.py:5-7`).
3. **Fleet / Commander Dispatch** (source-verified): `docker/commander/entrypoint.sh` launches a commander TUI in tmux window 0 plus `watchdog.sh`, capping live workers at `SAPPER_MAX_WORKERS=8` (`watchdog.sh:37`, `SPEC.md:25,88`). Workers run either default CLI or pinned `@openai/codex@0.42.0` (`Dockerfile.commander:32-33`).
4. **Key Rotation & Retries** (source-verified): On quota/auth errors, `watchdog.sh:94-161` rotates credentials from `SAPPER_KEY_POOL` JSON and writes `$ROOT/rotated.env`.
5. **Flag Ledger & Completion** (source-verified): `cmd_flag` records and deduplicates flags; `watchdog.sh:185-214` submits unsubmitted flag facts via `ArenaClient.submit_flag` on global deadline (`SAPPER_TOTAL_MINUTES=470`, `Dockerfile:17`).
6. **Peer Messaging** (source-verified): `sapper peers` and `sapper send` relay messages across tmux windows listed in `.sapper/ai-peers.json` and append to `.sapper/ai-channel.txt` (`sapper.py:43-44,4248-4272`).

## 5. Source-Level Execution Map

```text
install.sh -> symlink ~/.local/bin/sapper -> lib/sapper.py
  -> sapper init / fact / intent / hint / flag / kb / arena / view / auto / fleet / sweep
docker/Dockerfile (kalilinux/kali-rolling -> user agent)
  -> docker/Dockerfile.tmux (adds tmux + tmux-drive.sh)
  -> docker/Dockerfile.commander (adds @openai/codex@0.42.0 + codex config.toml)
       -> docker/commander/entrypoint.sh -> checks BENCHMARK_* & ANTHROPIC_*
       -> tmux window 0: CLI agent (--dangerously-skip-permissions)
       -> background: watchdog.sh (key rotation -> rotated.env, deadline, finish_flags)
       -> worker.sh spawns up to 8 worker panes -> ArenaClient (/openapi/v1/challenges)
```

| Boundary | Exact File and Line | Verified Default |
|---|---|---|
| Base Image | `docker/Dockerfile:11,26,64-66` | `kalilinux/kali-rolling:latest` using `mirrors.tuna.tsinghua.edu.cn/kali` and repo-bundled `docker/nuclei.zip`. |
| Bypass Mode | `docker/Dockerfile:91`; `entrypoint.sh:47-51,105`; `worker.sh:200,398` | Sets `defaultMode: "bypassPermissions"`, runs `--dangerously-skip-permissions` as non-root `agent`. |
| Codex Wire | `docker/Dockerfile.commander:32-41`; `config.toml:6-14` | Pins `@openai/codex@0.42.0` (`chat` wire) pointing at `https://api.deepseek.com/v1`. |
| Mandatory Env | `docker/commander/entrypoint.sh:24-37,63-82` | Requires `BENCHMARK_BASE_URL`, `BENCHMARK_TOKEN`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`. Optional `DEEPSEEK_BASE_URL` routes to `https://api.deepseek.com/anthropic`. |
| Viewer Bind | `lib/sapper.py:3644-3666,4550` | Loopback `127.0.0.1` default; warns without blocking remote access. |

## 6. Execution Surface Analysis

- **Process / Subprocess** (source-verified): Launches interactive CLI sessions inside tmux windows, runs Kali tools (`nmap`, `masscan`, `sqlmap`, `hydra`, `ffuf`, `gobuster`, `nuclei`, `impacket-scripts`, `responder`, `pwntools`, `Dockerfile:37-78`), and calls `xdg-open`/`open` in `cmd_view` (`sapper.py:3669-3675`).
- **Filesystem / Temp** (source-verified): Persists `.sapper/{project.json,facts/,intents/,hints/,ai-peers.json,ai-channel.txt,.lock}`, `$SAPPER_ROOT/rotated.env` (default `/work/runs/rotated.env`), and `.claude/settings.json` backups (`<path>.bak`, `_settings_patch.py:24`).
- **Browser / HTTP** (source-verified): No headless Chromium or Playwright dependency appears in `Dockerfile`. HTTP traffic uses `curl`, `requests`, `urllib` (`lib/arena.py`), and installed web tools.
- **DNS / Network / Egress / Proxy** (source-verified): Connects to `BENCHMARK_BASE_URL/openapi/v1/challenges`, `ANTHROPIC_BASE_URL`, `api.deepseek.com`, and target hosts. `Dockerfile.commander:15-16` unsets `http_proxy`/`https_proxy` during image build to bypass a local port `7890` proxy.
- **Container / Mounts / Caps / Docker Socket** (source-verified): Runs unprivileged as user `agent` (`Dockerfile:93,102`) because the wrapped CLI refuses root permission bypass (`Dockerfile:91`). No `docker.sock` mount appears in the Dockerfiles.
- **Env / Secrets / Credentials** (source-verified): `SAPPER_KEY_POOL` holds JSON arrays of `{base_url, token, model}`; `watchdog.sh:145-150` writes raw rotated API tokens into plaintext `$ROOT/rotated.env`.
- **Database / Persistence** (source-verified): No SQL database; pure filesystem JSON files with `fcntl.flock` (`sapper.py:181-189`).
- **LLM Provider / Telemetry** (source-verified vs doc-claim): Outbound LLM requests route through `ANTHROPIC_BASE_URL` or `DEEPSEEK_BASE_URL`. `DISCLAIMER.md:27-32` claims a "decentralized accountability tracer" is under internal development (`doc-claim`), and zero tracer implementation was observed in inspected source files.

## 7. Observable Forensic Evidence

| Artifact | Code Origin | Generated Evidence | Required Telemetry | Gap / Missing Capability |
|---|---|---|---|---|
| Fact Graph | `lib/sapper.py:119-189` | `.sapper/project.json`, `facts/*.json`, `intents/*.json`, `hints/*.json` | Host / container disk copy | Contains typed credentials (`cred` facts) and flags in plaintext JSON. |
| Rotation Env | `docker/commander/watchdog.sh:145-150` | `/work/runs/rotated.env` | Container disk export | Stores plaintext API tokens; ephemeral if container is deleted. |
| Peer Log | `lib/sapper.py:44,4249` | `.sapper/ai-channel.txt`, `ai-peers.json` | Host / container disk copy | Records outbound messages only; replies may stay inside tmux buffers. |
| Hook Patch | `lib/_settings_patch.py:24,37-53` | `.claude/settings.json` + `.bak` referencing `sapper-hook.py` | Host file integrity / disk | Only present where `sapper setup` was opted in. |
| Build & Registry | `docker/Dockerfile:26,64` | `sapper-agent:{latest,tmux,commander}` image layers; TUNA mirror and bundled `nuclei.zip` | Image manifest / Docker audit | No cryptographic provenance verification on bundled `nuclei.zip` observed. |

Correlate UTC `created_at` fields inside `.sapper/facts/*.json`, `ai-channel.txt`, gateway billing logs, and target access logs.

## 8. Defensive Investigation Playbook

1. **Triage Questions**: Was this a benchmark/staging run? Was `bypassPermissions` enabled outside an isolated container? Did `rotated.env` or `cred` facts expose live secrets?
2. **Evidence Preservation**: Snapshot `.sapper/`, `/work/runs/rotated.env` (restricted permissions), `.claude/settings.json`, and container image digests before teardown. Hash archives and avoid exposing raw tokens in tickets.
3. **Timeline Reconstruction**: Sort UTC `created_at` timestamps from `project.json` and `facts/*.json` alongside target proxy/WAF logs and LLM gateway request logs.
4. **Confidence Classification**: Tag each claim `source-verified`, `doc-claim` (e.g., accountability tracer), `inference`, `hypothesis`, or `unknown`.
5. **False Positives & Attribution Limits**: Bundled Kali tools (`nmap`, `sqlmap`, `ffuf`, `nuclei`, `hydra`) are common across benchmarks and pentests. Never attribute activity from network scans alone without host graph or container artifacts.

## 9. Detection and Correlation Guidance

High-level behavioral categories: **Execution**, **Discovery**, and **Command and Control / Exfiltration** (LLM gateway rotation and benchmark API traffic).

Require **at least three corroborated signals** across independent layers; an isolated User-Agent or header never proves attribution:
- **Host / Container**: Unprivileged `agent` container running tmux sessions launching `claude --dangerously-skip-permissions` or pinned `codex` alongside `/opt/sapper/lib/sapper.py` and `/work/runs/rotated.env`.
- **Disk / Config**: Presence of `.sapper/{project.json,facts,intents}` plus `.claude/settings.json` hook lines invoking `sapper-hook.py`.
- **Network / Egress**: Parallel requests from up to 8 worker sessions to target web/network ports coupled with `POST /openapi/v1/challenges/*` or DeepSeek/GLM gateway failover patterns.
- **Blind Spots**: Air-gapped KB lookups leave no web search egress; tmux pane output disappears on container exit; the documented accountability tracer does not exist in this commit.

## 10. Mitigation and Hardening

| Layer | Configuration / Control | Isolation & Impact |
|---|---|---|
| Container & Auth | Never run `bypassPermissions` on developer hosts. Isolate containers on restricted networks without RFC1918/metadata access; pin verified `nuclei` binary hashes instead of repo-bundled `docker/nuclei.zip` (`Dockerfile:64`). | Low impact on benchmarks; mitigates supply-chain and unintended host mutation risk. |
| Secrets | Remove plaintext `$ROOT/rotated.env` after runs (`watchdog.sh:145`); restrict file modes to `0600`; rotate all tokens in `SAPPER_KEY_POOL` and `BENCHMARK_TOKEN`. | Zero feature loss; closes plaintext token persistence. |
| Viewer & Hooks | Keep `sapper view` bound to `127.0.0.1` (`sapper.py:4550`); audit `.claude/settings.json` hooks via `sapper teardown --purge` (`install.sh:35`). | Stops unintended LAN graph exposure and prompt context injection. |
| License Compliance | Escalate `LicenseRef-MITNC-1.0` terms to legal counsel before any organizational use, redistribution, or model tooling integration. | Legal guardrail only; blocks inadvertent license breach. |

## 11. Six-Stage Blue Team Integration

1. **Forensic**: Preserve `.sapper/`, `rotated.env` (access-restricted), image digests, and target logs in UTC.
2. **Reporting**: Separate confirmed target changes from agent `vuln` facts; flag `MITNC-1.0` license caveats and missing tracer proof.
3. **Plan**: Recommend operator-approved container isolation, secret rotation, hook cleanup, and binary hash verification.
4. **Heal (Strictly Operator-Led Manual)**: Operators manually purge hooks/graphs, rotate leaked tokens, tighten network rules, and rebuild pinned images. Konoha performs zero autonomous production mutations.
5. **Post-Forensic**: Collect fresh filesystem checks (no `sapper-hook.py` hooks, no `rotated.env`), key revocation confirmations, and clean target logs.
6. **Post-Reporting**: Finalize dossier with epistemic labels and open unknowns.

## 12. Konoha Capability Mapping

| Defensive Task | Verified Konoha MCP Tool(s) | Gap / Requirement |
|---|---|---|
| Inspect `.sapper/` JSON, `ai-channel.txt`, Dockerfiles, or hooks | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Accessible text files only; container-internal files require operator export. |
| Verify target code weaknesses cited in `vuln` facts | `code_index`, `code_search`, `code_symbol`, `code_impact`, `get_file_structure` | Indexed static source only. |
| Audit secret exposure and Blue-Mode final gate | `vault_list`, `vault_run`, `akatsuki`, `anti_slop`, `docs_ai_detector` | Static checks only; never reveal token values. |
| Reference lookup | `get_skill`, `find_skill`, `web_search` | Reuses `akatsuki-skill/blue-team/{autonomous-pentester-defense,agent-execution-surface-defense,six-stage-blue-team-lifecycle,secret-leakage-audit,config-hardening}`. |
| Capture live tmux buffers, container traffic, or WAF logs | None (unsupported) | **Operator-supplied exports required**. Konoha includes no monitoring daemon or collector. |

## 13. Limitations and Unknowns

- **Source coverage gaps** (`unknown`): Only core `lib/*.py`, Dockerfiles, `entrypoint.sh`, `config.toml`, `install.sh`, `DISCLAIMER.md`, `LICENSE`, and selected `watchdog.sh`/`worker.sh` functions were audited; all 56 `kb/entries/*.json` files, `templates/*.md`, `BATTLE-REPORT.md`, and the full 4,726-line `lib/sapper.py` were not read line by line.
- **Unverified runtime behavior** (`unknown`): No container image was built and `docker/nuclei.zip` was not unpacked or hash-verified.
- **Accountability tracer** (`doc-claim`): Mentioned in `DISCLAIMER.md:27-32`, unverified and absent in inspected source files.
- **Legal interpretation** (`unknown`): Enforceability of `MITNC-1.0` and interaction with bundled `@anthropic-ai/claude-code` requires qualified legal review.

## 14. References

- `LICENSE` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/LICENSE))
- `DISCLAIMER.md#L1-L40` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/DISCLAIMER.md#L1-L40))
- `install.sh#L1-L60` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/install.sh#L1-L60))
- `lib/sapper.py#L38-L189` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/lib/sapper.py#L38-L189))
- `lib/sapper.py#L3635-L3675` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/lib/sapper.py#L3635-L3675))
- `lib/arena.py#L37-L101` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/lib/arena.py#L37-L101))
- `lib/kb.py#L1-L65` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/lib/kb.py#L1-L65))
- `lib/sapper-hook.py#L104-L120` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/lib/sapper-hook.py#L104-L120))
- `lib/_settings_patch.py#L1-L100` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/lib/_settings_patch.py#L1-L100))
- `docker/Dockerfile#L1-L104` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/docker/Dockerfile#L1-L104))
- `docker/Dockerfile.tmux#L1-L16` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/docker/Dockerfile.tmux#L1-L16))
- `docker/Dockerfile.commander#L1-L53` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/docker/Dockerfile.commander#L1-L53))
- `docker/commander/codex-home/config.toml#L1-L14` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/docker/commander/codex-home/config.toml#L1-L14))
- `docker/commander/entrypoint.sh#L24-L105` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/docker/commander/entrypoint.sh#L24-L105))
- `docker/commander/watchdog.sh#L29-L331` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/docker/commander/watchdog.sh#L29-L331))
- `docker/commander/worker.sh#L200-L398` ([blob](https://github.com/N1nEmAn/sapper-v2/blob/6dba614d6e671f1a5f519e8cdb1ccc40fd72a583/docker/commander/worker.sh#L200-L398))
