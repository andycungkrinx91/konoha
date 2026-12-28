# Shannon Defensive Dossier (Blue-Team Reference)

## 1. Provenance and Legal Boundary

- **Upstream Repository**: `https://github.com/KeygraphHQ/shannon` (`KeygraphHQ/shannon`)
- **Audited Branch and Commit**: `main` at `3bee258345c4cb22fab4f74dab96a68a84b04847`
- **Commit Timestamp (UTC)**: `2026-12-21T06:46:00Z` (`chore(ci): start beta releases at 4.0.0 (#565)`)
- **Research Date**: `2026-12-26`
- **Upstream License**: `AGPL-3.0` (`LICENSE`), strictly reference-only for defensive study
- **Third-Party Notices (`THIRD_PARTY_NOTICES.md`, `LICENSES/`)**:
  - **Pi** (`https://github.com/earendil-works/pi`, `MIT`, `LICENSES/MIT-Pi.txt`): agent execution harness integrated inside `apps/worker/`.
  - **Mantis** (`https://github.com/google/mantis`, upstream commit `876a0c8c6b92c92f34e0041b7dbbc0e4cccddc52`, retrieved `2026-08-25`, `Apache-2.0`, `LICENSES/Apache-2.0.txt`): origin of Capella agentic SAST prompts under `apps/worker/prompts/partials/` and `apps/worker/prompts/sast/capella/`.
- **Clean-Room Rule**: Konoha copies zero upstream code, prompts, or prose. It also never bundles, runs, or redistributes Shannon binaries or container images. Every claim below comes from direct static inspection of the pinned commit.

---

## 2. Architecture and Component Roles

Shannon is a `pnpm@10.33.0` and Turborepo TypeScript monorepo divided across two runtime boundaries:

1. **Host CLI (`apps/cli/`)**: Manages provider credentials, checks host prerequisites, boots the local Temporal compose stack, launches one ephemeral worker container per scan, tails logs, queries workflow status, and stops or wipes local state.
2. **Containerized Temporal Worker (`apps/worker/`)**: Runs a combined Temporal worker and client (`apps/worker/src/temporal/worker.ts`) polling a unique per-scan task queue, starts `pentestPipeline`, awaits terminal completion, and exits.

### Temporal Orchestration, Queues, Retries, Timeouts, and Heartbeats

Both `docker-compose.yml` and `apps/cli/infra/compose.yml` deploy `temporalio/temporal:1.10.1` (`shannon-temporal`) in dev mode backed by SQLite (`/home/temporal/temporal.db` on volume `temporal-data`), binding `127.0.0.1:7233` (gRPC) and `127.0.0.1:8233` (Web UI) on network `shannon-net`.

| Activity Group | Source Symbol & File | Timeout / Heartbeat | Retry Policy & Cancellation |
| :--- | :--- | :--- | :--- |
| **Pentest Agents** | `agentActs`, `testActs` (`workflows.ts`), `HEARTBEAT_INTERVAL_MS = 2000` (`activities.ts`) | 2h default (`SHANNON_AGENT_TIMEOUT_HOURS`, max 12h; 30m in testing) / 5m heartbeat | `PRODUCTION_RETRY`: 1m to 8m backoff, 5 attempts, `TRY_CANCEL`; non-retryable on auth, config, target, or cyber-access errors |
| **Preflight & Auth Gate** | `preflightActs`, `authValidationActs` (`workflows.ts`) | 2m / 2m (preflight); 10m / 10m (auth) | `SHORT_RETRY`: 10s to 1m backoff, 3 attempts, `TRY_CANCEL` |
| **Git & Report Deterministic Ops** | `deterministicActs`, `finalReportActs`, `surfaceReportActs` (`workflows.ts`) | 2m or 10m / no heartbeat | 1s initial backoff, 3 to 5 attempts, `WAIT_CANCELLATION_COMPLETED` to avoid torn git commits |
| **Class Reconciliation** | `RECONCILIATION_ACTIVITY_PROFILES`, `reconciliationClassDeadlineFrom` (`reconcile-activity-types.ts`) | 12h class budget; deterministic 2m (no HB), model stages 30m / 5m HB | Deterministic 5 attempts; model stages (`enrichClassSastObservations`, `formClassExploitTasks`) 3 attempts, `WAIT_CANCELLATION_COMPLETED` |
| **Capella SAST Child** | `CAPELLA_ACTIVITY_POLICIES`, `CAPELLA_CHILD_WORKFLOW_TIMEOUT_MS` (`capella/temporal/activity-types.ts`) | 15h child cap (scales with audit workers); per-stage 5m (`export`) to 4h (`research`), 5m HB (1m on `export`) | 1m to 5m backoff, 2 to 3 attempts, `WAIT_CANCELLATION_COMPLETED` |

### Agent Harness and Roles

- **Pi Execution Engine (`apps/worker/src/ai/pi/pi-executor.ts`)**: Wraps `@earendil-works/pi-coding-agent` (`runPiPrompt`) with built-in tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`), custom `todo_write` and `glob` (`session-tools.ts`), delegated child sessions (`task-tool.ts`), bounded bash timeouts (`BASH_TIMEOUT_EXTENSION_DIR`), and optional `code_path` deny rules via `@gotgenes/pi-permission-system` (`permission-system.ts`).
- **Capella Read-Only Confinement (`apps/worker/src/ai/sast/capella/tools/confinement.ts`, `repository-tools.ts`)**: Capella SAST sessions receive zero shell access. They invoke only confined `read`, `find`, and `grep` tools backed by `RepositoryConfinement`, enforcing realpath symlink checks, binary rejection, depth/entry/byte caps, and policy deny globs.

| Agent / Component | Source Registry | Browser Access (`browser-agents.ts`) | Primary Deliverable (`session-manager.ts`) |
| :--- | :--- | :--- | :--- |
| `validate-authentication` | `validate-authentication.ts` | Yes (`playwright-cli`) | `.shannon/auth-state.json` (transient) |
| `pre-recon` | `AGENTS['pre-recon']` | No (source only) | `pre_recon_deliverable.md` |
| `recon` | `AGENTS['recon']` | Yes | `recon_deliverable.md` |
| `injection-vuln`, `xss-vuln`, `auth-vuln`, `ssrf-vuln`, `authz-vuln` | `AGENTS['<class>-vuln']` | Yes | `<class>_analysis_deliverable.md` |
| `injection-exploit`, `xss-exploit`, `auth-exploit`, `ssrf-exploit`, `authz-exploit` | `AGENTS['<class>-exploit']` | Yes | `<class>_exploitation_evidence.md` |
| `miscellaneous-exploit` | `AGENTS['miscellaneous-exploit']` | No (overflow queue) | `miscellaneous_exploitation_evidence.md` |
| `report` | `AGENTS['report']` | No | `comprehensive_security_assessment_report.md`, `report.json` |
| `capellaWorkflow` (child) | `capella/temporal/workflow.ts` | No (confined repo tools) | `.shannon/capella/` artifacts + internal CWE SARIF |

---

## 3. State-Transition and Execution-Flow Map

```text
CLI start (apps/cli/src/commands/start.ts)
  -> spawnWorker (apps/cli/src/docker.ts) -> worker.ts -> pentestPipeline (workflows.ts)
    -> [1] runPreflightValidation -> runCyberAccessVerification
           -> syncPlaywrightStealthConfig -> runAuthenticationValidation
           (early exit if --validate-model or --validate-auth)
    -> [2] initDeliverableGit -> syncCodePathDenyRules
           -> initializeDurableScanState / loadResumeState
    -> [3] Optional Child Workflow: executeChild(capellaWorkflow, "<workflowId>-capella")
           architecture -> threat-model -> plan -> research -> dedupe -> review
           -> (if survivors > 0: critic -> confirm -> calibrate) -> export
           (overlaps steps 4-5 unless SHANNON_MAX_CONCURRENCY forces serial first)
    -> [4] Sequential Recon: runPreReconAgent -> runReconAgent
    -> [5] Parallel Vulnerability-Exploitation Lanes (runWithConcurrencyLimit, max 6)
           5 core classes (ALL_VULN_CLASSES: injection, xss, auth, ssrf, authz):
             run<Class>VulnAgent -> await Capella -> reconcileClass (prepare -> enrich
             -> form -> materialize -> publish) -> checkExploitationQueue
             -> conditional run<Class>ExploitAgent (if exploit=true & non-empty)
           + miscellaneous lane (awaits Capella SARIF -> runMiscellaneousExploitAgent)
    -> [6] Finalize: renumberClassFindings -> assembleReportActivity
           -> compactReportFindings -> runReportAgent -> finalizeReportOutputs
           -> surfaceReportOutputs -> logWorkflowComplete (deletes auth-state.json)
    -> Terminal Status: completed | partial | cancelled | failed
```

### Verified Guard and Transition Symbols

- **Host Guards**: `blockSudo()` rejects root or sudo runs. `blockNativeWindows()` blocks native Windows in `apps/cli/src/index.ts`, requiring WSL2.
- **Preflight DNS Pinning**: `runPreflightChecks()` (`apps/worker/src/services/preflight.ts`) pins resolved target IPs via `pinnedLookup()`. It blocks `169.254.0.0/16` metadata ranges while explicitly permitting RFC1918 and loopback addresses for local app scanning.
- **Child Signals and Queries**: `pentestPipeline` serves live `getProgress` queries and revalidates `capellaStageProgress` signals inside `recordCapellaStage()`.
- **Partial vs Hard Failure**: Isolated lane failures or non-tolerable Capella coverage reductions append durable `partialReasons` and finish with status `partial`. Total failure across all 5 core lanes, or any unattributable rejection, causes `aggregatePipelineResults()` to throw a non-retryable `PipelineFailedError`.
- **Canonical Finalization**: `finalizeReport()` (`apps/worker/src/services/report-finalization.ts`) commits `report.json`, `comprehensive_security_assessment_report.md`, `report.sarif` (`committed`, `absent`, or `render_failed`), and `report_finalization_manifest.json` (recording `pdf` as `derived_uncommitted`) in one git checkpoint before invoking Typst (`renderReportPdf`). `surfaceReportOutputs()` (`report-output-surface.ts`) atomically copies verified outputs to the run root and optional `/app/output`.

---

## 4. Entry Points, Integrations, and Network/Data Flows

### CLI Command Surface (`apps/cli/src/index.ts`)

| Command | Mode & Effect | Operational Footprint |
| :--- | :--- | :--- |
| `setup` | Interactive credential setup (NPX mode) | Writes `~/.shannon/config.toml` |
| `start` | Launches scan (`--url`, `--repo`, `--workspace`, `--config`, `--models-config`, `--output`, `--follow`, `--validate-model`, `--validate-auth`, `--pipeline-testing`, `--keep-container`) | Starts `shannon-temporal` if needed and spawns `shannon-worker-*` container |
| `start --exp-php2shell` | Direct host CLI probe (`apps/cli/src/exp-php2shell/run.ts`) | Bypasses Docker and Temporal; sends multipart HTTP traffic to crash one PHP worker |
| `stop [<ws>\|--all]` | Halts one or all running scan containers | Stops worker containers; keeps `shannon-temporal` running |
| `reset` | Full infrastructure teardown (`stopInfra(true)`) | Runs `docker compose down -v`, wiping `temporal-data` SQLite DB |
| `logs`, `status`, `scans` | Inspection commands (`--json` on `status`/`scans`/`version`) | Tails `.shannon/workflow.log` and queries Temporal at `127.0.0.1:7233` |
| `build` | Local mode image rebuild | Compiles worker image from local `Dockerfile` |

### Integrations, Plugins, Config, and Egress

- **Browser, Shell, and MFA Tools**: `BROWSER_AGENTS` invoke `@playwright/cli@0.1.1` against headless Chromium. Main agents also call `curl`, Python 3, Node 22, and `/usr/local/bin/generate-totp` (`apps/worker/src/scripts/generate-totp.ts`, RFC 6238 HMAC-SHA1) via Pi's `bash` tool.
- **YAML Target Config (`apps/worker/configs/example-config.yaml`)**: Controls `exploit` (default `true`), `agentic_sast.enabled` (default `false`), `authentication` (`form` or `sso`, `login_url`, plaintext `username`/`password`/`totp_secret`/optional `email_login`, natural-language `login_flow`), `rules.avoid` / `rules.focus` (`url_path`, `subdomain`, `domain`, `method`, `header`, `parameter`, `code_path`), and `report` filters (`sarif`, `min_severity`, `min_confidence`).
- **Plugins and CI/CD**: Ships Claude and Cursor plugin manifests (`.claude-plugin/marketplace.json`, `.cursor-plugin/marketplace.json`, `plugins/shannon/skills/shannon/SKILL.md`). While `README.md` links the external `KeygraphHQ/shannon-action` repository, no `shannon-action` workflow exists in HEAD `3bee258345c4cb22fab4f74dab96a68a84b04847`; `.github/workflows/` holds only `plugin-docs-check.yml`, `release.yml`, `release-beta.yml`, `rollback.yml`, and `rollback-beta.yml`. CI runs use `start --follow`, exiting `0` on completed workflow and `1` on workflow failure regardless of finding count.
- **Egress and OOB Channels**: Prompt policy (`apps/worker/prompts/shared/_exploit-scope.txt`) constrains exploitation proof to in-band request/response channels, and Shannon bundles no OOB listener. On the wire, however, the container holds unrestricted egress on `shannon-net` to LLM APIs (Anthropic, OpenAI, AWS Bedrock, OpenRouter, or `SHANNON_AI_BASE_URL`), the target URL, `host.docker.internal`, and forwarded `/etc/hosts` entries.

---

## 5. Runtime Footprint and Security Trust Boundaries

- **Container Image (`Dockerfile`, `entrypoint.sh`)**: Multi-stage Chainguard Wolfi image (`cgr.dev/chainguard/wolfi-base:latest`) shipping Node 22, Python 3, Chromium, `@playwright/cli@0.1.1`, Typst `0.14.2`, and `LABEL shannon.worker-protocol="workflow-id-v1"`. System git sets `user.name "Pentest Agent"`, `user.email "agent@localhost"`, and `safe.directory '*'`. `entrypoint.sh` starts as root, remaps `pentest` (UID/GID 1001) and chowns `/app/sessions`, `/app/workspaces`, `/tmp/.claude`, and `/tmp/.pi` when `SHANNON_HOST_UID` differs from `1001`, then drops to `pentest` via `exec su -m pentest`. `/app`, `/tmp/.cache`, `/tmp/.config`, and `/tmp/.npm` are `chmod 777`.
- **Unconfined Syscall Profile (`spawnWorker` in `apps/cli/src/docker.ts`)**: Spawns workers with `--security-opt seccomp=unconfined` and `--shm-size 2gb` for Chromium's sandbox. Seccomp is container-wide, so every process inside the container (including agent `bash` subshells) runs without Docker's default syscall filter.
- **Host Name Forwarding**: Adds `--add-host host.docker.internal:host-gateway` on Linux (non-Podman) and forwards host `/etc/hosts` via `forwardEtcHostsFlags()` (enabled by default through `SHANNON_FORWARD_HOSTS=true`). It skips `169.254.*`, `0.0.0.0`, `255.255.255.255`, link-local, and multicast while rewriting `127.*` and `::1` to `host-gateway`.

| Mount / Resource | Mode | Container Path | Trust Boundary Implication |
| :--- | :--- | :--- | :--- |
| Target repository (+ worktree `.git`) | `:ro` | `<repo.containerPath>` | Full source tree readable by worker and LLM prompts; direct container writes blocked. |
| Workspace audit root | RW | `/app/workspaces` | Stores `session.json`, `workflow.log`, `agents/`, Capella artifacts, and final reports. |
| Repo shadow overlays (4 mounts) | RW | `<repo>/.shannon/{deliverables,scratchpad,.playwright-cli}`, `<repo>/.playwright` | Maps writable workspace dirs inside the `:ro` repo mount. |
| Config, models, local prompts | `:ro` | Custom mount / `/app/models.json` / `/app/apps/worker/prompts` | YAML config may expose plaintext target passwords, TOTP seeds, and mailbox secrets. |
| Customer output & Pi auth | RW | `/app/output` and `PI_AUTH_CONTAINER_PATH` | Worker surfaces customer reports and can update host Pi OAuth credential files. |

- **Secrets and Cleanup**: `apps/cli/src/env.ts` enforces exactly one configured provider per scan (`SHANNON_AI_MODEL`, `SHANNON_AI_API_KEY`, `SHANNON_AI_BASE_URL`, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `AWS_BEARER_TOKEN_BEDROCK`, `AWS_REGION`, `SHANNON_USE_PI_AUTH`, `~/.shannon/config.toml`, or `.env`). Workers default to `--rm` unless `--keep-container` is supplied. On completion, `logWorkflowComplete` removes `.shannon/auth-state.json`, while `shannon stop` keeps `shannon-temporal` alive and `shannon reset` wipes `temporal-data`.

---

## 6. Observable Execution Side Effects

- **Target Mutations (`exploit=true` default, `docs/safety.md`)**: Exploitation agents actively mutate live targets. Side effects include new test accounts, altered or deleted database rows, hijacked test sessions, SQL/command/template injection execution, stored XSS payloads, webhook/SSRF triggers, and repeated TOTP logins. `--exp-php2shell` intentionally crashes one PHP worker process.
- **White-Box Repository Reads**: `pre-recon`, `*-vuln`, and Capella inspect source files across the mounted repo. `code_path` avoids are enforced inside the worker (`pi-permission-system` or `RepositoryConfinement`), not by hiding files at mount time; if `@gotgenes/pi-permission-system` is unresolvable, `pi-executor.ts` logs a warning and skips enforcement.
- **Stealth Browser Fingerprint (`apps/worker/src/ai/playwright-config-writer.ts`)**: `writePlaywrightStealthConfig()` launches headless Chromium with `--disable-blink-features=AutomationControlled`, removes `--enable-automation`, deletes `navigator.webdriver`, spoofs `navigator.plugins` and `window.chrome.runtime`, sets viewport `1920x1080` and locale `en-US`, and uses User-Agent `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36`.
- **Disk and Git Outputs**: Writes git commits under `.shannon/deliverables/`, browser state under `.shannon/.playwright-cli/`, and surfaced Markdown, PDF, and SARIF 2.1.0 files at the workspace root and optional `--output`.

---

## 7. Telemetry and Forensic Artifacts

### Workspace Artifact Layout (`apps/worker/src/paths.ts`, `audit/utils.ts`)

```text
<workspaces>/<workspace>/                    # ./workspaces/ (local) or ~/.shannon/workspaces/ (NPX)
  Security-Assessment-Report.md              # Surfaced Markdown report (atomic copy)
  Security-Assessment-Report.pdf             # Surfaced Typst PDF (provenance-verified)
  report.sarif                               # Surfaced SARIF 2.1.0 (exploit=true unless disabled)
  .shannon/
    session.json                             # Workflow IDs, agent metrics, resume history, partialReasons
    startup-error.json                       # Pre-workflow failure details (before Temporal registration)
    workflow.log                             # Closed-field combined trace + Pi tool invocations
    auth-state.json                          # Transient authenticated browser state (deleted at end)
    agents/<slug>.log                        # Per-agent fan-out logs (actor-projection.ts)
    capella/                                 # Stage artifacts + internal CWE-keyed Capella SARIF
    deliverables/                            # Git repo (Pentest Agent <agent@localhost>)
      report.json                            # Canonical structured findings
      report_finalization_manifest.json      # SHA-256 receipts for committed artifacts
      error.log                              # JSONL error records appended by pi-executor.ts
      *_deliverable.md, *_evidence.md        # Per-agent intermediate markdown deliverables
    scratchpad/, .playwright/, .playwright-cli/
```

### Forensic Field Reference

| Layer | Artifact | Verified Fields & Source Symbol |
| :--- | :--- | :--- |
| **SARIF 2.1.0** | `report.sarif` | `renderSarif` (`sarif-renderer.ts`): `tool.driver.name = "Shannon"`, `automationDetails.id = "shannon/exploit/<workspace>"`, rules `shannon/{injection,xss,auth,authz,ssrf,miscellaneous}`, taxonomy `OWASP Top Ten 2025`, `webRequest`, `locations`, `properties` (`findingId`, `parameter`, `status`, `authState`, `prerequisites`, `sastRuleId`), `runs[0].properties` (`target`, `assessmentDate`, `model`). |
| **Capella SARIF** | `.shannon/capella/` | `validateCapellaSarif` (`sarif-profile.ts`): bare `CWE-<num>` rule IDs, `codeFlows`, explicit prohibition of `proofOfConcept` properties. |
| **Execution Traces** | `workflow.log`, `agents/<slug>.log` | `WorkflowLogger` (`workflow-logger.ts`), `TraceEmitter` (`trace-emitter.ts`): ISO timestamps, phase markers, serialized Pi tool call names/arguments, slow (>5s bash / >10s other), failed, and collector count outcomes. |
| **Temporal & Docker** | `temporal-data` (`/home/temporal/temporal.db`), Docker labels | Workflow IDs (`<workflowId>`, `<workflowId>-capella`), container labels `shannon.workspace`, `shannon.task-queue`, `shannon.workflow-id`, image label `shannon.worker-protocol`. |

---

## 8. Multi-Layer Detection and Correlation Guidance

Never attribute activity to Shannon from a single User-Agent string, isolated 4xx/5xx spike, or lone payload. Because `writePlaywrightStealthConfig()` strips `navigator.webdriver` and mimics Chrome 124 on Linux, single-header rules create high false positives and miss `curl`, Python, and `--exp-php2shell` traffic. Require correlation across at least two independent layers:

| Signal Layer | Weak Alone (Do Not Alert Solo) | High-Confidence Multi-Layer Correlation |
| :--- | :--- | :--- |
| **App & Auth** | Chrome 124 Linux UA or single login | Time-clustered probes spanning Injection, XSS, Auth, Authz, and SSRF against routes matching internal source endpoints, paired with programmatic TOTP logins and shared session reuse across concurrent requests. |
| **Host & Container** | Headless Chromium or Node 22 binary | `shannon-temporal` on `127.0.0.1:7233`/`8233` plus `shannon-worker-*` containers carrying `shannon.workspace`/`shannon.workflow-id` labels, `seccomp=unconfined`, and `--shm-size 2gb`, or host CLI `--exp-php2shell` aligned with target PHP worker restarts. |
| **Network & Egress** | Outbound TLS to an LLM API | Sustained 30 to 90+ minute dual egress from one runner host to both the target app (or `host.docker.internal` / `/etc/hosts` target) and LLM providers (`api.anthropic.com`, `api.openai.com`, Bedrock, OpenRouter, or gateway). |
| **Workspace Files** | Generic `.sarif` or `.playwright/` dir | `.shannon/deliverables/` git commits by `Pentest Agent <agent@localhost>`, `.playwright/scripts/stealth.js`, `report_finalization_manifest.json`, and `report.sarif` containing `shannon/exploit/<workspace>`. |

---

## 9. Konoha MCP Tool Capability Mapping and Collection Gaps

All mappings below use only verified tools declared in Konoha's `src/mcp_tool_manifest.json`:

| Defensive Activity | Konoha MCP Tools | Explicit Collection Gap / External Boundary |
| :--- | :--- | :--- |
| **Discover workspace & repo artifacts** (`.shannon/`, `.playwright/`, `report.sarif`) | `find_files_clean`, `file_info`, `get_file_structure` | Scoped to local workspace paths; cannot inspect outside directories or removed `--rm` container overlays. |
| **Inspect logs, SARIF, manifests, configs** | `read_file_head`, `read_file_range`, `token_efficient_grep` | Cannot query live Temporal SQLite DB inside Docker volumes unless exported by the operator. |
| **Audit target sinks or repo prompt-injection lures** | `code_search`, `code_symbol`, `code_impact` | Static code graph only; cannot inspect live memory, HTTP bodies, or database state. |
| **Security gates & local checks** | `akatsuki`, `vault_list`, `vault_run`, `anti_slop`, `docs_ai_detector` | `vault_run` runs only operator-approved local checks; zero autonomous production mutation. |
| **External advisory lookups** | `web_search` | Konoha MCP lacks live WAF, reverse-proxy, SIEM, EDR, NetFlow, Docker daemon, DB audit, and cloud IAM/metadata connectors; all live infrastructure telemetry must be operator-supplied. |

---

## 10. False-Positive Considerations and Attribution Limitations

Separate every defensive finding cleanly across five evidentiary tiers:

1. **Source-Verified Behavior**: Controls verified directly in `KeygraphHQ/shannon` HEAD `3bee258345c4cb22fab4f74dab96a68a84b04847` (e.g., `seccomp=unconfined`, Chrome 124 stealth script, `auth-state.json` removal on completion, `--exp-php2shell` host execution).
2. **Documentation Claims**: Operational rules in `docs/safety.md` or `plugins/shannon/skills/shannon/SKILL.md` (written authorization checks, non-production guidance, 1 to 1.5 hour runtime). These are guidance, not worker-enforced locks.
3. **Evidence-Backed Inference**: Attributing observed traffic to Shannon when white-box route coverage, stealth Chromium traits, sustained LLM egress, and host workspace artifacts align in time.
4. **Confirmed Target-Side Impact**: Requires operator-supplied target application logs, database audit trails, or crash records proving actual account creation, row mutation, or worker restarts.
5. **Unknown or Unavailable Evidence**: Missing stdout/stderr from `--rm` containers, wiped `temporal-data` after `shannon reset`, dropped `workflow.log` entries when `TraceEmitter` swallows I/O errors, or unmonitored external LLM gateways.

Frequent false positives include legitimate Playwright QA suites on Linux CI runners, unrelated Pi-based coding agents, and authorized multi-class DAST scans hitting staging routes.

---

## 11. Coverage Gaps and Blind Spots

- **Ephemeral Container Teardown**: Default `--rm` discards worker container stdout/stderr on exit unless `--keep-container` or centralized Docker log forwarding is configured.
- **Transient Auth and Wipeable History**: `logWorkflowComplete` deletes `.shannon/auth-state.json`, erasing captured session cookies, and `shannon reset` removes `temporal-data` via `docker compose down -v`.
- **Off-Pipeline Host Probe**: `--exp-php2shell` runs outside Docker and Temporal, creating zero `.shannon/` logs unless `--output` is passed.
- **Prompt Injection Inside Unconfined Worker**: Malicious repositories can steer Pi agents (`docs/safety.md` caveat). Because agents hold `bash` access inside a `seccomp=unconfined` container with LLM keys, target YAML secrets, RW Pi OAuth files, and `host.docker.internal` / `/etc/hosts` reachability, untrusted repos create host-adjacent lateral exposure.
- **Silent Trace Drops**: `TraceEmitter.enqueue()` swallows write failures so tracing never aborts an agent run; an empty or clean `workflow.log` does not guarantee zero shell commands ran.
- **Scope Blind Spots**: Proof-by-exploitation skips non-exploitable code flaws, SCA/dependency CVEs, infrastructure misconfigurations, and out-of-band attack chains outside the 5 core classes plus Capella overflow.

---

## 12. Defensive Mitigation and Verification Playbook (Operator-Led Manual Heal Only)

**Strict Heal Boundary**: Operators execute every containment, remediation, and rollback step manually. Konoha provides zero remote executors, zero unattended autoheal daemons, and zero autonomous production mutation capabilities in any mode.

### Phase 1: Operator Containment and Credential Hygiene
1. Halt any unauthorized or mis-targeted scan manually (`shannon stop <workspace>` or `docker stop <container>`) only after capturing `docker inspect`, `docker logs`, and `<workspace>/.shannon/` evidence.
2. Rotate exposed target test accounts, TOTP seeds, mailbox credentials, LLM provider API keys, and host Pi OAuth tokens (`~/.pi/`, `~/.shannon/config.toml`).
3. Isolate test runners: block cloud metadata (`169.254.169.254/32`) at host and VPC firewall layers, set `SHANNON_FORWARD_HOSTS=false` unless required, isolate staging databases from production VPCs, and run authorized assessments inside disposable VMs (`docs/safety.md`) to bound `seccomp=unconfined`.

### Phase 2: Manual Target Remediation
1. Validate every finding in `report.sarif` and `report.json` manually against source code and live target logs before writing patches. Never treat LLM-generated report prose as confirmed ground truth.
2. Fix confirmed root causes through standard code review and CI: parameterized queries and argv-array command execution (Injection), context-aware output encoding (XSS), session rotation with `HttpOnly`/`Secure`/`SameSite` cookies and MFA throttling (Auth), server-side object-level authorization in the data layer (Authz), and DNS-pinned egress allowlists blocking loopback/private/link-local ranges with redirects disabled (SSRF).
3. Upgrade PHP to a fixed release if `--exp-php2shell` or worker crash logs indicate exposure.

### Phase 3: Validation, Rollback, and Fresh Post-Forensic Verification
1. Snapshot target databases and runtime configs before deploying fixes so every change maintains a tested rollback path.
2. Execute targeted unit, integration, and security regression tests in staging after patching.
3. Complete a **fresh post-forensic verification** before closing the incident:
   - Re-scan local workspaces with `find_files_clean`, `token_efficient_grep`, and `code_search` for leftover `.shannon/` or `.playwright/` artifacts and leaked credentials.
   - Confirm via operator `docker ps -a` that zero stray `shannon-worker-*` or `shannon-temporal` containers remain.
   - Review fresh operator-supplied target DB, authentication, and WAF logs to verify zero residual test users, injected webhooks, altered rows, or active sessions remain.

---

## 13. Operator Evidence Collection Checklist

Before tearing down containers or rotating state after a suspected or authorized scan, collect evidence in this order:

1. **Container Metadata**: Export `docker ps -a`, full `docker inspect` JSON (labels, mounts, network aliases, security options), and stdout/stderr logs.
2. **Temporal Snapshot**: Preserve workflow history before cleanup. Query loopback port `8233`, or archive the `temporal-data` SQLite file prior to any `shannon reset`.
3. **Workspace Archive**: Copy the complete `<workspace>/` tree (including hidden `.shannon/` and `.playwright/` folders) read-only into an immutable forensic case folder and record SHA-256 digests of `report.json`, `report.sarif`, and `report_finalization_manifest.json`.
4. **Target Exports**: Gather WAF logs, reverse-proxy traces, auth/MFA audit tables, database write journals, and PHP-FPM crash dumps across the scan window plus 30 minutes of padding.
5. **Network Flows**: Pull runner DNS and NetFlow logs.
6. **Closure Gate**: Reconcile every target mutation against an approved ticket or PR, verify no stray containers remain, and classify remaining gaps under Section 10's five evidentiary tiers.
