---
name: akatsuki-skill/blue-team/bugtraceai-defense
description: Source-limited Blue-Team defensive dossier for the BugTraceAI umbrella monorepo covering uninitialized submodule boundaries, bootstrap installer supply-chain risks, documented multi-service architecture, Konoha MCP mapping, and operator-led remediation.
---

# BugTraceAI Blue-Team Defensive Dossier

## 1. Purpose and Scope

Use this reference in **Blue Mode** only. It covers defensive review and hardening around the `BugTraceAI/BugTraceAI` umbrella repository. **Status: `source_limited`.** All six runtime component repositories sit as uninitialized Git submodules here, restricting direct code checks to umbrella scripts, workflows, licensing files, and Starlight docs. Component runtime behaviors carry `[doc-claim]` tags rather than source-verified proof. Zero exploit payloads or offensive recipes appear below.

## 2. Research Provenance

| Field | Value |
|---|---|
| Upstream URL | `https://github.com/BugTraceAI/BugTraceAI` |
| Branch | `master` |
| Pinned Commit SHA | `016697fb84b076c6fe1d5f8d582d341dcf53766f` |
| Commit Date (UTC) | `2026-10-19T10:28:01Z` (committer local `2026-10-19T12:28:01+02:00`) |
| Research Date | `2026-12-26` |
| Repository Status | **`source_limited`**: 73 umbrella files; 6 submodules uninitialized `[source-verified]` |
| License and Notices | `Apache-2.0` (`LICENSE`, `NOTICE`: Copyright 2026 Albert Corzo, Portions Copyright 2026 Ricardo Sánchez). `LICENSE-HISTORY.md` cites earlier `AGPL-3.0` releases. |
| Reference Posture | Static, reference-only defensive research. Zero upstream code, installers, or docs were built or executed. |

### Uninitialized Submodule Gitlinks (Not Inspected)

| Submodule Path | Upstream Repository (`.gitmodules`) | Pinned Gitlink SHA (`git ls-tree HEAD`) |
|---|---|---|
| `BugStore` | `https://github.com/BugTraceAI/BugStore` | `48d024b60c85d3f195b3f141f7bdcf0a90d8159cb6` |
| `BugTraceAI-API` | `https://github.com/BugTraceAI/BugTraceAI-API` | `fd667c338170cd2bc6512af7d06659781f776cee` |
| `BugTraceAI-CLI` | `https://github.com/BugTraceAI/BugTraceAI-CLI` | `3cde00eca1d5aa9d5390ed68f5f71038d71a38de` |
| `BugTraceAI-Launcher` | `https://github.com/BugTraceAI/BugTraceAI-Launcher` | `c6da2ec053deac8f6393ee98daab1a1284b91333` |
| `BugTraceAI-WEB` | `https://github.com/BugTraceAI/BugTraceAI-WEB` | `5f5bd4518d45f20e89bb2989a8fa48fa8126562d2b2` |
| `reconftw-mcp` | `https://github.com/BugTraceAI/reconftw-mcp` | `2384fd22c8ad4ca9508998b85c2a79159380d698` |

## 3. Project Architecture

Direct inspection covers `install.sh`, `scripts/launcher-bootstrap.sh`, `.github/workflows/{deploy-docs,sync-votes}.yml`, licensing files, and `Documentation/`. Umbrella docs (`architecture.md`, `bugtraceai-web.md`) claim four core services sharing `BTAI_SHARED_NETWORK` `[doc-claim]`:

| Component | Documented Stack (`Documentation/`) | Status |
|---|---|---|
| `BugTraceAI-API` | FastAPI REST + Streamable HTTP/SSE MCP server, Python engine, mounted `reports/` and `config/` | `[doc-claim]` |
| `BugTraceAI-CLI` | FastAPI REST/WebSocket + HTTP MCP, SQLite (`bugtrace.db`), LanceDB, Go fuzzers (XSS/SSRF/IDOR/LFI), Playwright/Chromium | `[doc-claim]` |
| `BugTraceAI-WEB` | React/Vite + Express/TypeScript + Prisma/PostgreSQL behind Nginx proxying `/api/`, `/cli-api/`, `/btai-api/` | `[doc-claim]` |
| `BugTraceAI-Launcher` | Bash wizard + Docker Compose + generated env files + `.launcher-state` | `[doc-claim]` |
| `reconftw-mcp` / `BugStore` | External MCP bridge and deliberately vulnerable training app | `[doc-claim]` |

## 4. Implemented Methodology

Only the bootstrap installer is verified from source; scanning pipelines remain `[doc-claim]`:

1. **Umbrella Bootstrap (`install.sh`, `scripts/launcher-bootstrap.sh`)**: `install.sh` (line 6) calls `scripts/launcher-bootstrap.sh full`. That helper downloads `VERSION` and `install.sh` from `https://raw.githubusercontent.com/BugTraceAI/BugTraceAI-Launcher/main`, enforces `>= 3.3.14` (`launcher_version_at_least`, lines 32-50), runs `bash -n` (line 77), sets `BUGTRACEAI_LAUNCHER_INITIAL_PROFILE`, and runs the fetched script (line 82) without hash or signature verification.
2. **Six-Phase Pipeline**: `scanning-pipeline.md` describes YAML login (env substitution, TOTP), recon, strategy, specialists, consolidation, validation, and reporting `[doc-claim]`.
3. **Queues & Validation**: `queue-and-event-system.md` outlines per-specialist queues (`xss`, `sqli`, `ssrf`, `idor`, `lfi`, `rce`, `xxe`, `jwt`, `openredirect`, `prototype_pollution`, `csti`, `mass_assignment`) feeding an event bus `[doc-claim]`. `validation-system.md` notes an `L0-L6` ladder handing `NEEDS_CDP_VALIDATION` items to Chromium CDP plus Vision AI screenshots (`VALIDATED_CONFIRMED`, `VALIDATED_FALSE_POSITIVE`, `MANUAL_REVIEW_RECOMMENDED`) `[doc-claim]`.

## 5. Source-Level Execution Map

```text
Umbrella checkout (source-verified boundary):
  install.sh [lines 1-13]
    -> scripts/launcher-bootstrap.sh full [lines 1-82]
         -> GET https://raw.githubusercontent.com/BugTraceAI/BugTraceAI-Launcher/main/VERSION
         -> launcher_version_at_least(actual, "3.3.14")
         -> GET https://raw.githubusercontent.com/BugTraceAI/BugTraceAI-Launcher/main/install.sh
         -> bash -n "$bootstrap_file" [syntax only, NO hash/sig check]
         -> bash "$bootstrap_file" (BUGTRACEAI_LAUNCHER_INITIAL_PROFILE=full)

Submodule boundary (NOT inspected - doc-claim only):
  BugTraceAI-Launcher -> Docker Compose -> WEB (Nginx) + CLI (SQLite/LanceDB/Playwright) + API (FastAPI/MCP)
```

| Verification Point | File and Lines | Confirmed Detail |
|---|---|---|
| Entry script | `install.sh:5-13` | Runs `launcher-bootstrap.sh full`. |
| Version floor | `scripts/launcher-bootstrap.sh:12-15` | Enforces `>= 3.3.14` against floating `https://raw.githubusercontent.com/BugTraceAI/BugTraceAI-Launcher/main/VERSION`. |
| Integrity | `scripts/launcher-bootstrap.sh:72-82` | `bash -n` only; zero hash or signature check. |
| Temp files | `scripts/launcher-bootstrap.sh:16-18` | `mktemp` cleaned via `EXIT` trap. |
| Docs CI | `.github/workflows/deploy-docs.yml:1-45` | `npm install --legacy-peer-deps` + Starlight build on `master` pushes touching `Documentation/**`. |
| License | `LICENSE-HISTORY.md:1-15` | Apache-2.0 now; earlier AGPL-3.0 history noted. |

## 6. Execution Surface Analysis

- **Subprocess**: Bootstrap invokes `curl`/`wget`, allocates `/tmp` scripts, and executes remote `bash`. Runtime binaries (Go fuzzers, Chromium, `reconftw-mcp`) remain uninspected `[unknown]`.
- **Disk & Temp**: Verified `/tmp/bugtraceai-launcher-version.*` and `/tmp/bugtraceai-bootstrap.*` (deleted via `trap`). Documented stores: `BugTraceAI-CLI/bugtrace.db`, LanceDB, API `reports/`/`config/`, WEB Postgres, `.launcher-state` `[doc-claim]`.
- **Browser & HTTP**: CDP checks and AIrepeater workbench appear in docs `[doc-claim]`; real launch flags and UIDs remain `[unknown]`.
- **Network & Ports**: Bootstrap fetches `raw.githubusercontent.com`. Operator-selected ports bind via `WEB_PORT`, `CLI_PORT`, `MCP_PORT`, `BTAI_PORT`, and `BTAI_MCP_PORT` (`bugtraceai-launcher.md`) `[doc-claim]`. `README.md` lists OpenRouter, Anthropic, Z.ai, Bedrock (beta), and Ollama `[doc-claim]`.
- **Container Caps**: `cap_add`, `privileged`, `read_only`, `docker.sock` mounts, and cgroups stay unverifiable here `[unknown]`.
- **Env Vars**: `BUGTRACEAI_LAUNCHER_INITIAL_PROFILE` is verified (`launcher-bootstrap.sh`, line 81). `.env.docker`/`.env` appear in `INSTALLATION.md` `[doc-claim]`.
- **Databases**: SQLite, LanceDB, PostgreSQL `[doc-claim]`.
- **Telemetry**: `privacy-policy.md` describes direct AI provider calls; hidden beacons cannot be excluded absent submodule code `[unknown]`.

## 7. Observable Forensic Evidence

| Artifact | Origin | Telemetry Source | Note |
|---|---|---|---|
| Remote fetch | `launcher-bootstrap.sh:13-15,72-82` | Shell / EDR / proxy | Hits `raw.githubusercontent.com/.../BugTraceAI-Launcher/main/{VERSION,install.sh}`. |
| Temp scripts | `launcher-bootstrap.sh:16-17` | EDR `/tmp` events | Ephemeral `bugtraceai-launcher-version.*`, `bugtraceai-bootstrap.*`. |
| Ports & stores | `bugtraceai-launcher.md`, `dual-database-system.md` | Docker / disk | `.launcher-state`, `bugtrace.db`, `/cli-api/`, `/btai-api/` `[doc-claim]`. |
| Report API | `report-generation.md` | Reverse proxy | `GET /api/scans/{id}/report/{html,json,markdown}` `[doc-claim]`. |

Missing telemetry: real log schemas, labels, UAs, and beacons stay `[unknown]` without submodule source.

## 8. Defensive Investigation Playbook

1. **Triage**: Did anyone run floating `install.sh` or unverified remote pipe-to-shell bootstrap commands without checksums? Which submodule commits landed on disk? Do CLI or API ports listen beyond loopback?
2. **Preserve**: Capture `git rev-parse HEAD` inside each cloned submodule. Archive Compose files, `.launcher-state`, proxy logs, and protected DB snapshots.
3. **Timeline**: Normalize to UTC. Separate bootstrap fetches from image builds, API scan starts, LLM egress, and target reverse-proxy hits.
4. **Confidence**: Keep umbrella `Documentation/` claims tagged `[doc-claim]` until matched against checked-out submodule source.
5. **False Positives**: Generic fuzzing or headless Chromium visits never confirm BugTraceAI without host or API corroboration.

## 9. Detection and Correlation Guidance

Never attribute activity from a single User-Agent, header, or doc-claimed port. Demand **three or more independent signals**:

- **Bootstrap**: `curl`/`wget` fetching `BugTraceAI-Launcher/main/VERSION` and `install.sh` into `/tmp/bugtraceai-*`, immediately run with `bash`.
- **Service Layout**: Nginx proxying `/cli-api/` and `/btai-api/` over one Docker bridge alongside FastAPI MCP servers and SQLite/Postgres `[doc-claim]`.
- **Egress**: OpenRouter/Anthropic/Z.ai API bursts overlapping fuzzing sweeps and Chromium loads `[doc-claim]`.
- **Blind Spots**: Operator-selected ports erase fixed-port signatures. Missing submodules could contain undocumented endpoints or flags `[unknown]`.

## 10. Mitigation and Hardening

- **Skip Floating Bootstrap**: Avoid `install.sh` and unverified remote pipe-to-shell bootstrap scripts fetched from `main` in CI or regulated hosts. Pin all six submodule SHAs and inspect `BugTraceAI-Launcher` locally before running.
- **Audit Submodule Containers**: Verify real `cap_add`, `user`, `read_only`, `docker.sock` mounts, and egress policies inside CLI, API, WEB, and Launcher repos `[unknown]`.
- **Restrict Ports**: Bind `WEB_PORT`, `CLI_PORT`, `MCP_PORT`, `BTAI_PORT`, and `BTAI_MCP_PORT` to loopback or internal VLANs; block RFC1918 host services and cloud metadata CIDRs `[inference]`.
- **License Audit**: Check submodule licenses independently (`LICENSE-HISTORY.md` cites prior AGPL-3.0 history).
- **CI Hygiene**: Pin GitHub Actions to commit SHAs and review `npm install --legacy-peer-deps` (`.github/workflows/deploy-docs.yml`, line 29).
- **Tradeoffs**: Pinning halts automatic Launcher updates, shifting upgrades to scheduled manual reviews.

## 11. Six-Stage Blue Team Integration

| Stage | Operator & Konoha Action | Rule |
|---|---|---|
| **1. Forensic** | Record submodule SHAs, Compose YAML, bootstrap shell/EDR logs, and target logs. | Read-only intake. |
| **2. Reporting** | Flag `source_limited` gaps, unverified bootstrap risk, and `[doc-claim]` limits. | Draft only. |
| **3. Plan** | Specify manual audits (checkout pinned commits, inspect Dockerfiles/telemetry, retire floating scripts). | Human sign-off. |
| **4. Heal (Manual Only)** | **Strictly operator-led**: engineers pin commits, rotate keys, restrict ports, and patch targets under change control. Zero unattended mutation runs from Konoha. | Manual only. |
| **5. Post-Forensic** | Verify fresh port binds, egress logs, pinned SHAs, and zero floating installers. | Fresh check. |
| **6. Post-Reporting** | Close verified items; hold uninspected submodule claims at `[unknown]`. | Signed off. |

## 12. Konoha Capability Mapping

Mappings cite `src/mcp_tool_manifest.json` verbatim.

| Need | Konoha MCP Tool(s) | Scope / Gap |
|---|---|---|
| Read umbrella scripts, docs, workflows, exported configs | `find_files_clean`, `file_info`, `read_file_head`, `read_file_range`, `token_efficient_grep` | Accessible text only. |
| Audit target code and blast radius | `code_search`, `code_symbol`, `code_context`, `code_impact`, `get_file_structure` | Local indexed repos only; empty gitlinks yield zero source. |
| Static security and Vault checks | `akatsuki`, `anti_slop`, `docs_ai_detector`, `vault_list`, `vault_run` | Static scans and Vault ops only. |
| Advisory lookups | `web_search` | Public lookup only. |
| Fetching missing submodules, live Docker/SQLite/LanceDB/Postgres state, WAF/EDR logs | None | **Unsupported gap**: supply checkouts or UTC-normalized exports manually. Zero daemon or collector ships in Konoha. |

## 13. Limitations and Unknowns

- **Submodule Gap (`source_limited`)**: None of the six runtime repos (`BugStore`, `BugTraceAI-API`, `BugTraceAI-CLI`, `BugTraceAI-Launcher`, `BugTraceAI-WEB`, `reconftw-mcp`) are populated locally.
- **Unverified Internals**: Entry points, caps, UIDs, secret handling, MCP auth, analytics beacons, and browser flags remain `[unknown]`.
- **Doc Drift**: `bugtraceai-launcher.md` cites `v2.9.2`. By contrast, `scripts/launcher-bootstrap.sh` rejects anything older than `3.3.14`.
- **Model Weights**: Hugging Face checkpoints (`CORE-Fast`, `CORE-Pro`, `CORE-Ultra`, `Apex`) stay unaudited `[doc-claim]`.

## 14. References

- `BugTraceAI/BugTraceAI` `install.sh`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/install.sh#L1-L13`
- `scripts/launcher-bootstrap.sh`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/scripts/launcher-bootstrap.sh#L1-L82`
- `.gitmodules`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/.gitmodules`
- `NOTICE`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/NOTICE`
- `LICENSE-HISTORY.md`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/LICENSE-HISTORY.md`
- `.github/workflows/deploy-docs.yml`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/.github/workflows/deploy-docs.yml#L1-L45`
- `Documentation/src/content/docs/architecture.md`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/Documentation/src/content/docs/architecture.md#L1-L80`
- `Documentation/src/content/docs/dual-database-system.md`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/Documentation/src/content/docs/dual-database-system.md#L1-L65`
- `Documentation/src/content/docs/queue-and-event-system.md`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/Documentation/src/content/docs/queue-and-event-system.md#L1-L65`
- `Documentation/src/content/docs/validation-system.md`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/Documentation/src/content/docs/validation-system.md#L1-L80`
- `Documentation/src/content/docs/report-generation.md`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/Documentation/src/content/docs/report-generation.md#L1-L65`
- `Documentation/src/content/docs/bugtraceai-launcher.md`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/Documentation/src/content/docs/bugtraceai-launcher.md#L1-L55`
- `INSTALLATION.md`: `https://github.com/BugTraceAI/BugTraceAI/blob/016697fb84b076c6fe1d5f8d582d341dcf53766f/INSTALLATION.md#L1-L80`
