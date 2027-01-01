# Konoha MCP Security Architecture & Ingress Controls (v2.2.45)

## Security Summary for Operators

Read this overview first to see what runs automatically and where you keep manual control.

- **Automatic checks**: 1 MiB request cap, loopback-only Web UI (`127.0.0.1:1404`), Argon2id login, dangerous shell-pattern blocking, secret redaction, Skill Guardian scoring, and TLS 1.3 `X25519MLKEM768` preference on outbound Node.js 24+ calls.
- **Explicit approval gates**: Multi-step work pauses at Gate 1 (`pending_plan_approval`) before edits begin and Gate 2 (`pending_human_signoff`) before closeout. Red-Mode lab checks require written Rules of Engagement (`authorized: true`) inside isolated `akatsuki-lab`; `KONOHA_ALLOW_UNSAFE_AUTONOMY=1` stays disabled by default.
- **Never touched without you**: Raw private keys, passphrases, `.env*` secrets, production hosts, firewalls, databases, and live deploys stay off-limits. Remediation (`Heal`) is prepared locally for human review and manual execution only.

| Topic | Section |
|---|---|
| Web login, loopback binding, and Telegram limits | [§2-§4 Web, local ingress, and Telegram](#2-web-authentication--http-ingress-hardening) |
| Dangerous commands and human approval gates | [§5 Autonomous worker](#5-queue-worker--autonomous-task-execution), [§14 Guardrails & HITL](#14-guardrail-denial--human-in-the-loop-resolution-v2223-hardened-v2229) |
| Supply-chain hardening and license posture | [§12 Supply chain](#12-supply-chain--dynamic-execution-hardening-v2223), [§12.6 Release-time audit](#126-release-time-dependency-audit) |
| Encrypted credential storage and backup sidecars | [§15 Crypto Vault](#15-crypto-vault-per-install-salt--backup-sidecars-v2226), [§16 Zero-Leakage Vault](#16-zero-leakage-credential-vault-v2233) |
| Post-quantum controls and Blue-Team assessments | [§17 Platform PQC](#17-post-quantum-cryptography-readiness-issue-90), [§18 Autonomous pentester defense](#18-deep-autonomous-pentester-defense--six-stage-blue-team-lifecycle-issue-93), [§19 Infrastructure PQC](#19-user-managed-infrastructure-pqc-readiness-assessment-issues-94--101) |
| Cross-client fail-closed redaction & local CVE store | [§20 Fail-Closed Redaction & Quarantine](#20-fail-closed-cross-client-credential-redaction-session-quarantine--leak-scanner-issue-105), [§21 Native CVE Intelligence Isolation](#21-native-local-cve-intelligence-isolation--sanitization-issue-102) |

---

## 1. Overview & Threat Model

Konoha MCP orchestrates eight AI coding clients: Antigravity, Cursor, Claude Code, Codex, OpenCode, Command Code, Pi, and OMP. Supply-chain and ingress controls were hardened in 2.2.1 after audit findings; every section below states the control as it stands in 2.2.45, and the version in each heading marks when that control was introduced.

---

## 2. Web Authentication & HTTP Ingress Hardening

### 2.1 Privileged Token Isolation
- **No Token on Public Status Endpoints**: `/api/v1/auth/status` and `/api/v1/auth/session` return session metadata (`authenticated`, `is_bootstrap`, `requires_password_change`) without exposing `sessionToken`.
- **Authorized Token Channels Only**: Obtain the session token only through:
  1. `POST /api/v1/auth/login`
  2. `POST /api/v1/auth/pin`
  3. Loopback-authenticated `GET /api/v1/csrf` or `GET /api/v1/token`
- **Gate Capabilities, Not the Master Token**: The HITL picker routes (`/api/v1/hitl/picker`, `/api/v1/hitl/verdict`) are the only `/api/v1/` paths exempt from session-cookie and CSRF checks. They require an HMAC-SHA256 signature of the task directory, keyed by the persisted session token and compared in constant time. Each signature is scoped to one directory, never contains the token, and serves `Referrer-Policy: no-referrer` with `Cache-Control: no-store`.
- **Health Metadata Gating**: `GET /api/v1/health` returns only minimal status (`status: "healthy"`, `version`, `uptime`) to unauthenticated callers. Authenticated sessions are required for ports, host, database paths, agent counts, and Node runtime details.

### 2.2 Request Body Size Limits
- **1 MiB Payload Cap**: All `POST`, `PUT`, `PATCH`, and `DELETE` handlers enforce `MAX_BODY_BYTES = 1048576` (`packages/adapters/src/http/web/controllers/common.ts`).
- **Early Rejection**: Headers with `Content-Length > 1 MiB` fail with `413 Payload Too Large`.
- **Stream Protection**: Chunked streams above 1 MiB abort immediately via `req.destroy()`.

---

## 3. Remote Ingress Architecture & Local Authentication

- **Local Loopback & Stdio Exclusivity**: Public tunnel subsystems (Cloudflare Tunnel, ngrok) were removed from the Konoha runtime. Ingress runs strictly over local stdio MCP processes and the authenticated local Web console on `127.0.0.1:1404`.
- **Argon2id Session Authentication**: Web UI access enforces Argon2id password hashing, session tokens, and `HttpOnly`, `SameSite: Strict` cookies. Unauthenticated endpoints reject requests without leaking tokens.

---

## 4. Telegram Bot Surface Hardening

### 4.1 Deprecation of Shell Handlers (`/sh` and `/exec`)
- Arbitrary host shell execution via Telegram (`/sh` and `/exec`) was permanently removed in v2.2.1.
- Incoming commands receive a decline notification directing operators to use governed autonomous task execution (`/run <task>`).

### 4.2 Universal HTML Escaping
- All dynamic inputs, usernames, workspace paths, session IDs, task prompts, and task summaries are escaped via `escapeHtml(...)` to eliminate HTML injection in Telegram parse mode.

---

## 5. Queue Worker & Autonomous Task Execution

### 5.1 Config-Gated Autonomy
- The `--dangerously-skip-permissions` flag passed to headless CLI workers is strictly disabled by default.
- It is enabled only when explicitly configured via environment variable:
  ```bash
  export KONOHA_ALLOW_UNSAFE_AUTONOMY=1
  ```

### 5.2 SSH Command Hygiene
- Remote SSH prompts must pass strict validation on the `key` path (`/^[~/][\w.\-/]*$/`), `host` FQDN pattern, and target path before execution.
- Bad syntax fails fast. Shell chaining, backticks, subshells (`$()`), pipes (`|`), redirects (`<`, `>`), and newlines trigger immediate rejection.
- Remote commands wrap in single quotes with escaped inner quotes (`'...'`).

### 5.3 Extended Dangerous Pattern Interception
- Guardrails reject destructive patterns including `drop table`, `chmod 777 /`, `chmod -r 777 /`, `mkfs.`, `> /dev/sd`, `curl | bash`, `curl | sh`, `wget | bash`, `wget | sh`, and forkbombs (`:(){`).

---

## 6. Document & Diagram Engine Hardening

### 6.1 Shared Chromium Launcher (`src/workflow/tokubetsu-scribe/chromium_utils.ts`)
- Sandbox stays on. Chromium launches headless with sandboxing enabled by default, falling back to `--no-sandbox` with a warning log only when container permissions require it.
- Resolution uses Playwright's bundled Chromium or `process.env.KONOHA_CHROME_PATH`, removing all hardcoded `/usr/bin/google-chrome` paths.

### 6.2 Offline Network Interception
- Render pages intercept network calls: external HTTP/HTTPS and `file:` schemes are blocked. Local system font stacks replace external Google Fonts `@import` calls.

### 6.3 Formula Injection Guard
- Spreadsheet generation validates formula strings, rejecting Excel DDE and dangerous functions: `WEBSERVICE`, `ENCODEURL`, `HYPERLINK`, `CALL`, `REGISTER.ID`/`REGISTER(...)`, `DDE`, `DDEREFERENCE`, `SQL.REQUEST`. See Section 12.4 for the v2.2.23 additions.

---

## 7. Bridge Architecture: Extension Removal vs. Proxy Gateway

- **Removed**: The external `konoha-bridge` VSIX extension feature from `https://github.com/andycungkrinx91/konoha-bridge` and its auto-install routines.
- **Preserved**: The **OpenAI-Compatible Local LLM Proxy Gateway** (`src/bridge/*`) running locally on port **19999** for token-efficient model routing remains active and protected.

---

## 8. Multi-Workflow Delegation & File Tools

- **Anti-Lost-in-the-Middle**: Dual-Boundary Anchoring (Sandwich Pattern) repeats invariants at prompt headers and tails.
- **Large File Pagination**: `read_file_range` auto-clamps spans $> 250$ lines to 200-line windows with actionable pagination metadata, eliminating exception refusals. Line-by-line stream reading bounds heap usage to $O(1)$.

---

## 9. Runtime Security & Node.js CVE Mitigation

- **Node.js Runtime Baseline (`>=24.0.0`)**: Shipped environments require Node.js `>=24.0.0` (verified on `v24.22.2`), providing built-in `node:sqlite` with FTS5 and mitigating upstream high-severity Brotli, TLS, and DNS advisories.
- **Known Advisories Are Patched, Not Waived**: Automated auditing runs `pnpm audit --json` across the root and `apps/web` manifests and fails on any advisory outside `APPROVED_MITIGATED_ADVISORIES` in `tests/test_dependency_audit.ts`. Registered advisories pass whether reported or absent, because upstream can withdraw a GHSA or publish a fix. When reported, the gate verifies that the patch file exists and its regression test exits 0. Without an `audit.ignore` list, a second advisory on the same package fails the gate. The single registered entry is a repeated-extglob ReDoS in `picomatch <=4.0.7`, fixed by `patches/picomatch@4.0.7.patch` and verified by `tests/test_picomatch_redos_patch.ts`. GitHub withdrew that advisory on 2026-11-18 with no release past 4.0.7, so it is currently unreported. The gate keeps the two workspace scopes separate and rejects zero-dependency scans.
- **Package Manager Mandate**: Scaffolding and installs use `pnpm` with non-interactive flags. Standalone `npx` or `npm` fallbacks are disabled.

### 9.1 `GHSA-fc5q-39xc-vjpf`: a withdrawn advisory with a live in-tree patch

Until 2026-11-18 this advisory was the single diagnostic `aislop scan` reported (`security/vulnerable-dependency` for `picomatch`), accepted without `.aislopignore`, `--ignore`, or baseline writes. GitHub then **withdrew** it (`withdrawn_at: 2026-11-18T15:38:56Z`, `Withdrawn Advisory:`). Both `aislop scan` and `pnpm audit` now report zero findings. Score: 100/100.

The mitigation stays regardless, because the code is unchanged and so is the risk:

1. **No upstream release fixes it.** The range is `<=4.0.7` with `patched_versions: null`; `pnpm-workspace.yaml:82` pins that release and applies `patches/picomatch@4.0.7.patch` on top.
2. **The local patch is verified.** The patched build resolves as `picomatch@4.0.7_patch_hash=30ae93f3…` and contains `analyzeRepeatedExtglob` / `repeatedExtglobRecursion` plus the `analysis.risky` gate. `tests/test_picomatch_redos_patch.ts` proves the ReDoS is gone in a child process while 20 realistic globs keep their semantics.
3. **The scanner only ever saw the version string.** `aislop` shells out to `pnpm audit`, which keys on the resolved version and cannot distinguish a patched build. Findings tracked the advisory database, not this tree.

Consequence: the advisory gate in `tests/test_dependency_audit.ts` no longer pins a set that a third party can delete. It fails on any advisory outside `APPROVED_MITIGATED_ADVISORIES`, tolerates a registered entry being absent, and re-proves the patch and its regression suite whenever it reappears. `.aislop/config.yml` sets `ci.failBelow: 100`, which is now reachable. See `docs/TROUBLESHOOTING.md` (heading "`GHSA-fc5q-39xc-vjpf` is patched, not ignored") for the mitigation history.

### 9.2 The dependency audit is local and mandatory; Socket.dev is optional

The mandatory gate runs `pnpm audit --json` from the repository root twice: once for the root manifest and once with `--filter=./apps/web`. `tests/test_dependency_audit.ts` checks `pnpm-lock.yaml` and its `apps/web` importer, verifies `metadata.totalDependencies > 0`, fails on malformed JSON, inspects pnpm's exit code against its advisory list, and rejects any advisory outside `APPROVED_MITIGATED_ADVISORIES`. Subprocess execution strips `SOCKET_CLI_API_TOKEN` and `KONOHA_SOCKET_OPTIONAL_AUDIT` and pins `cwd` to the repository root, avoiding `npx`, Socket binaries, synthesized lockfiles, or temp directories. No external calls.

No Socket account, org, token, or CLI install is required for CI. Nothing in the mandatory path resolves an organization or an account tier, and no external service response can turn a missing answer into a pass.

The Socket.dev integration is opt-in and never blocks CI:

| Outcome | Meaning | Exit code |
|---|---|---|
| `PASS` | The CLI answered and the payload proved the property | 0 |
| `FAIL` | The CLI answered with something that contradicts the property | 1 |
| `UNVERIFIED` | No answer was obtainable: no token, no permission, rate limit, network unreachable | 0, printed with its reason |
| `SKIPPED` | Not opted in, or `SOCKET_CLI_API_TOKEN` is unset | 0 |

Run it with `KONOHA_SOCKET_OPTIONAL_AUDIT=1 SOCKET_CLI_API_TOKEN=… pnpm audit:socket` (`scripts/socket_audit_optional.ts`). It runs `npx --yes socket`, checks `socket fix --all --no-apply-fixes` for an empty `data.ghsaDetails` and each direct dependency's `package score`, and pins the classifier with eleven offline fixtures (`node scripts/socket_audit_optional.ts --self-check`). A gateway 502 whose text mentions 403 maps to `api-error-502` `FAIL`, not an account limit. It never runs `socket npm audit`, which scanned an npm-resolved root subset rather than the pnpm tree.

---

## 10. Akatsuki Security Sandbox Controls & Dual-Mode Isolation

`@akatsuki` replaced the legacy BlackOps security identity and holds all offensive and defensive security duties in Konoha. `@anbu` stays focused on backend engineering, DevOps, infrastructure automation, and bug fixes, escalating security reviews to `@akatsuki`. Roles stay separate.

### 10.1 Dual-Mode Operation (`mode: blue | red`) & Governance Integration
- **Default Mode (`blue`: Defensive Security Review & SDLC Gate)**:
  - By default, `@akatsuki` operates in **Blue Mode (`mode: blue`)** as a standard, non-invasive defensive security reviewer integrated into Konoha SDLC governance (`runAkatsukiFinalGate`).
  - Blue Mode performs static application security testing (SAST) on modified files, secret/credential leakage detection (`.env*`, API tokens, private keys), dependency CVE checks (`pnpm audit` over the root and `apps/web` workspaces; the Socket CLI is opt-in and needs a token), and Skill Guardian checks (`src/workflow/kage-reviewer/skill_guardian.ts`) before `@kage` evaluates the final delivery gate.
  - Normal defensive code review is standard engineering governance, not an invasive or unauthorized activity. In Blue Mode, any offensive `akatsuki-lab` container stops and is removed (`fail-closed` safety invariant).
- **Authorized Red-Team Mode (`red`: Isolated Sandbox Assessment)**:
  - Switching to Red Mode via `konoha akatsuki mode red` or `konoha akatsuki enable` provisions an isolated, unprivileged sandbox container (`akatsuki-lab`) for authorized security assessments, penetration testing, and exploit verification within Konoha or an explicitly user-approved local/dev project scope.

### 10.2 Container Execution Engine Isolation (`env: docker | lxc`)

- **Host Execution Prohibited**: Offensive tools (`nmap`, `metasploit`, `zap`, `nuclei`, `ffuf`, `sqlmap`, `tshark`, `testssl`, `trivy`, `curl_probe`) cannot run directly on the host. Blocked at runtime.
- **Docker Sandbox Engine (Default)**: Runs inside container `akatsuki-lab` using `--security-opt=no-new-privileges:true`, `--cap-drop=ALL`, `--cap-add=NET_RAW`, non-root user `akatsuki` (UID 1000), internal bridge isolation (`internal: true`), a 2GB memory cap, and a 2 CPU core limit.
- **LXC Container Engine**: Runs inside an unprivileged system container (`security.privileged=false`) bound to isolated bridge `labbr0` with strict egress ACL rejection (`lab-egress`).

### 10.3 Authorized Scope Boundaries & Persona Gating
- **Authorized vs. Prohibited Activity**:
  - **Authorized Scope**: Defensive Blue-Mode code review of the active workspace, dependency auditing, and authorized Red-Mode testing against `localhost`, `127.0.0.1`, local containers, or explicitly user-approved project targets under written Rules of Engagement (RoE).
  - **Prohibited Activity**: Targeting unauthorized external infrastructure, destructive payloads (`rm -rf`, `DROP`), credential exfiltration, or unconsented network probing is strictly forbidden and fails closed immediately.
- **Strict Persona Access**: Dedicated security skills (`akatsuki-skill`, skills with `pentest-` or `patch-diff-exploit-` prefixes, entries in `RED_SKILLS`, or skills tagged `red-team`, `pentest`, or `offensive`) are classified red by `packages/domain/src/skill_authorization.ts` and restricted to `@akatsuki`. Calls from other Ninja agents or anonymous callers return `SKILL_AUTHORIZATION_DENIED` fail-closed. The gate runs at discovery (`find_skill`, `list_skills`), retrieval (`get_skill`), MCP dispatch, delegation (`buildSpawnDirective`), Sannin route/envelope, and inside `runRedTeamWorkflow`. At the MCP boundary, `_resolveAgentIdentity(args)` resolves caller identity rather than trusting the tool name; a missing identity is denied. Discovery returns redacted metadata (`content: '[REDACTED]'`) instead of file bodies. See [docs/security/RED-SKILL-INVENTORY.md](security/RED-SKILL-INVENTORY.md).

### 10.4 Lab Database Segregation
- **Physically Separate SQLite File**: The Akatsuki Lab stores run history, tool invocations, Kali catalog, and red-skill audit trail (`red_skill_audit`) in `~/.konoha/akatsuki-lab/lab.db` (`KONOHA_LAB_DB_ROOT` / `KONOHA_AKATSUKI_LAB_DB` overrides), opened only through `src/workflow/akatsuki/lab_db.ts#openLabDb`. The main store (`~/.konoha/konoha.db`) stays untouched by lab provisioning, execution, and teardown.
- **Enforced by Connection Boundary**: `getConnection` refuses any path under the lab root (`LAB_DB_ISOLATION_VIOLATION`); `openRawConnection` ignores `KONOHA_DB_PATH` and skips main schema, migration, and vector setup. Lab child processes pin `KONOHA_DB_PATH` to the lab file. No config flag can route a lab write onto the main connection. See [docs/security/DATABASE-ISOLATION-INVENTORY.md](security/DATABASE-ISOLATION-INVENTORY.md).
- **Audit Write Is Never an Authority**: `runRedTeamWorkflow` records each red-skill decision (`allowed`/`denied`) via `auditRedSkill` (`src/workflow/akatsuki/lab_audit.ts`) and `recordRedSkillAudit` using a caller-supplied connection or an existing-file-only open that never creates or migrates the store. A missing lab or failed write drops the row without altering the decision. Both denial and allowed paths are covered, recording the gate-resolved identity.
- **Teardown Purge**: Confirmed teardown deletes the lab file and its WAL sidecars; a failed teardown retains them for post-mortem. No backup surface exists for the lab store.

---

## 11. Bridge Payload Budget & 3D Reference-Image Ingress (v2.2.23)

### 11.1 Bridge Request Budget
- **Hard Ceilings**: `src/bridge/request_budget.ts` enforces `MAX_BODY_BYTES = 32 MiB`, `MAX_INPUT_TOKENS = 180000` (with `GEMINI_MAX_INPUT_TOKENS = 100000`, estimated at ~3.5 chars/token), and `MAX_MESSAGES = 2000` per bridge request.
- **Reject Before Read**: `rejectOversizedByHeader()` runs before buffering the body, so an oversized `Content-Length` allocates no payload memory. In-stream payloads above the transcript ceiling abort at the same boundary.
- **Cache Capability Is Never Assumed**: `src/bridge/cache_capability.ts` reports cached-token support only for recognised Anthropic, OpenAI, and Google hosts (with Anthropic's 1024-token minimum and 4-breakpoint limit). Unrecognised endpoints report `unknown`.
- **Prefix Stability**: `src/bridge/prefix_stability.ts` omits provider cache hints when the prompt prefix contains volatile material (ISO timestamps, UUIDs, epoch milliseconds, job IDs), preventing repeated cache misses that multiply billed input tokens.

### 11.2 3D Reference-Image Upload
- **Decoded Size Cap**: `POST /api/v1/3d/upload-image` accepts at most 12 MiB of decoded image data; larger payloads are refused with `413`.
- **Magic-Byte Sniffing**: The declared filename extension is ignored. Only PNG, JPEG, and WebP signatures are accepted; anything else is refused with `415`.
- **Filename Sanitisation**: the reference stem is reduced to `[a-zA-Z0-9_-]` before it is used as a filesystem name, so upload names cannot traverse directories.
- **Authenticated Only**: the route requires an authenticated Web session like every other mutating `/api/v1/*` endpoint.

---

## 12. Supply Chain & Dynamic Execution Hardening (v2.2.23)

### 12.1 Zero Dynamic Execution
- **No `eval` / `Function` in the runtime**: `src/`, `bin/`, and `scripts/` contain no `eval(`, no `new Function(`, and no `node:vm` code-generation call. `tests/test_no_dynamic_execution.ts` scans every runtime file and fails the build if one reappears.
- **Guardrail checker is embedded, not compiled**: `src/mcp_clients/command_code.ts`, `src/mcp_clients/claude_code_hooks.ts`, and `src/pi_blocker_template.ts` emit `buildGuardrailCheckerSource()` verbatim as a function expression (`const checkCommandGuardrails = function checkCommandGuardrails(command) {...}`) instead of `new Function(...)()`. One source of truth, zero runtime code generation.

### 12.2 Native OOXML Writers Replace `pptxgenjs` and `xlsx-populate`
- **Why**: two supply-chain findings only existed because Konoha delegated document output to a third-party library. `xlsx-populate@1.21.0` pulled `lodash`, whose `template()` compiles strings with `Function`; `pptxgenjs@4.0.1` pulled `image-size < 2.0.3` (CVE-2025-71330, CVE-2025-71329) and opened `addImage({ path })` as a filesystem read and an HTTPS GET. Both packages had to be patched and bundled so the patched copies reached consumers.
- **What**: `packages/domain/src/workflow/tokubetsu-scribe/ooxml_zip.ts` writes the OPC ZIP container with `node:zlib#deflateRawSync` and a local CRC-32 table. `ooxml_xlsx.ts` emits SpreadsheetML (sheets, inline strings, formulas, merged cells, frozen panes, auto filters, number formats, fonts, fills, borders, alignment) and `ooxml_pptx.ts` emits PresentationML (16:9 slide size, theme, master, layout, shapes, text runs, tables, inline PNG media). Neither reads the filesystem or the network for input, and neither loads a third-party archive or workbook library.
- **Formula hardening is unchanged**: `sanitizeFormula()` still rejects `WEBSERVICE(`, `ENCODEURL(`, `HYPERLINK(`, `CALL(`, `REGISTER[.(]`, `DDE(`, `DDEREFERENCE(`, `SQL.REQUEST(`, and any `|` outside a string literal, before the writer sees the text (`tests/test_document_engine_security.ts`).
- **Package surface**: `pptxgenjs`, `xlsx-populate`, `patches/pptxgenjs@4.0.1.patch`, `patches/xlsx-populate@1.21.0.patch`, and the now-unused `patches/jszip@3.10.2.patch` / `patches/string_decoder@1.3.0.patch` are deleted. In `v2.2.27`, the published tarball dropped from 19 redistributed packages to none after `cfb` and its `adler-32` / `crc-32` closure were removed. After `v2.2.37` to `v2.2.39` briefly bundled `gpt-tokenizer@4.1.0` (#73), `feat/v2.2.40` retired `gpt-tokenizer` in favor of standard npm dependency `js-tiktoken@1.0.21` (`MIT`), returning `bundleDependencies` to empty (zero redistributed packages inside the tarball; see `NOTICE` and Sections 12.5 and 12.6).
- **Verification**: `tests/test_native_ooxml_writers.ts` unpacks both generated files, asserts the OOXML parts and escaping, rejects non-PNG image payloads, and converts both files with LibreOffice when it is installed.

### 12.3 Presentation Image Boundary (`src/workflow/tokubetsu-scribe/doc_engine_presentation.ts`)
- The presentation engine embeds only internally rendered cover artwork, so every image passes through `addInlineImage(slide, buffer)`, which requires an in-memory PNG buffer (magic-byte checked) and emits a base64 data URI. The native writer then decodes that URI, verifies the PNG signature, and rejects any other payload type: a filesystem path, an `http*` URL, or a non-PNG media type never reaches the writer. `tests/test_document_engine_security.ts` asserts the single guarded call site and `tests/test_native_ooxml_writers.ts` asserts the rejection paths.

### 12.4 Spreadsheet Formula Blocklist
- `sanitizeFormula()` now also rejects `DDE(` and `REGISTER.`/`REGISTER(`, closing the Excel DDE command-execution vector alongside the existing `WEBSERVICE`, `ENCODEURL`, `HYPERLINK`, `CALL`, `DDEREFERENCE`, and `SQL.REQUEST` rules.
- **DDE link operator**: the same payload has a second spelling, `=cmd|' /C calc'!A0`, which names none of those functions. `|` is not an Excel operator, so any pipe outside a quoted string literal is treated as a DDE link and rejected. `Sheet2!A1` references and `="a|b"` text still pass; `tests/test_document_engine_security.ts` asserts all four directions.

### 12.5 Install Scripts & Deterministic Releases
- **Native install scripts stay denied in workspace builds**: `pnpm-workspace.yaml#allowBuilds` keeps `onnxruntime-node: false` and `protobufjs: false`. `onnxruntime-node`'s postinstall downloads CUDA EP binaries from NuGet without checksum verification; ONNX inference itself is unaffected because the JS binding ships prebuilt CPU binaries and `packages/kernel/src/vector_pipeline.ts` auto-selects existing runtime Execution Providers with CPU fallback.
- **Published-consumer dependency trust boundary (`v2.2.37` #73/#74, updated on `feat/v2.2.40` and `feat/v2.2.41`)**:
  - `gpt-tokenizer@4.1.0` (and its workspace patch and `bundleDependencies` entry) is retired in favor of pure-JS `js-tiktoken@1.0.21` (`MIT`, exact pin, zero `eval`/`vm`/network/scraper sinks, installed as a standard runtime dependency with zero `bundleDependencies`).
  - `package.json` declares zero install lifecycle scripts (`preinstall`/`install`/`postinstall`), zero `bundleDependencies`, and a single root override (Option A on `feat/v2.2.41`): `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` (matching `pnpm-workspace.yaml#overrides`). That override eliminates the 6 un-overridden `@socketregistry/*`-overridable packages (`globalthis@1.0.4`, `define-properties@1.2.1`, `es-define-property@1.0.1`, `gopd@1.2.0`, `has-property-descriptors@1.0.2`, `object-keys@1.1.1`) pulled by `@huggingface/transformers@4.3.2 -> onnxruntime-node@1.30.0 -> global-agent@4.1.11` in `konoha-mcp`'s own root resolution. Because `npm` and `pnpm` ignore `overrides` inside installed dependency manifests for downstream consumers, downstream app authors scanning their own lockfile can optionally add `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` to their own root `package.json#overrides` or `pnpm-workspace.yaml#overrides`. `dist/src/postinstall_sanitize.js` (`src/postinstall_sanitize.ts#sanitizeInstalledDependencies`, zero-network, zero-eval, zero `child_process`) strips `playwright-core/bin/reinstall_msedge_{beta,dev,stable}_win.ps1` across both `npm` and `pnpm` via custom installers (`scripts/install.sh`, `scripts/install.ps1`, which also print `Next:` steps: `konoha init --yes` if skipped, `konoha doctor`, `konoha status`), runtime deployment (`src/deploy_installer.ts`), idempotent lazy CLI startup (`bin/cli.ts`, first `konoha --version` or any subcommand), and in-place upgrades (`bin/commands/upgrade.ts`). Both `bin/cli.ts` and `bin/commands/upgrade.ts` report sanitizer failures unconditionally to `stderr`.
  - `picomatch` (`4.0.7` patched in `apps/web`) is strictly a dev/build-tooling dependency of `apps/web` (`vite` / `@tailwindcss/vite`) and is absent from the published `konoha-mcp` consumer dependency tree (`tests/test_published_tarball_parity.ts`).
  - `ONNXRUNTIME_NODE_INSTALL=skip` no-provider-download contract: Konoha install, upgrade, and deploy paths (`scripts/install.sh`, `scripts/install.ps1`, `bin/lib/upgrade_pm.ts`, `src/deploy_installer.ts`) enforce `ONNXRUNTIME_NODE_INSTALL=skip` so no unverified NuGet GPU/CUDA provider binaries are downloaded at install time. `ONNXRUNTIME_NODE_INSTALL=skip` only suppresses install-time CUDA NuGet downloads and does not disable runtime ONNX Execution Provider discovery + CPU fallback (`packages/kernel/src/vector_pipeline.ts`).
- **Frozen installs**: `.github/workflows/publish.yml` installs with `--frozen-lockfile`. Release builds cannot resolve a dependency version that is not in the committed lockfile.
- **Exact pins**: `docx`, `js-tiktoken`, `playwright`, and `hash-wasm` are pinned to exact versions, so a security-critical or patched package cannot drift between lockfile resolution and publish.
- **No browser bundles or redistributed packages in the shipped tree**: no `pptxgenjs`, `xlsx-populate`, `jszip`, or `image-size` browser bundles and zero bundled third-party `node_modules/` directories ship inside the tarball. The deleted deck/workbook bundles carried a `setImmediate` polyfill of `new Function(""+e)`; `tests/test_package_tarball_files.ts` reads the packed artefact and fails if any third-party `node_modules/` path reappears inside the tarball.
- **Socket suppressions narrowed**: `socket.yml` no longer suppresses `usesEval`, and no longer ignores `pnpm-lock.yaml` or `patches/**`, so supply-chain and patch changes are audited. `envVars`, `urlStrings`, `networkAccess`, `gptSecurity`, `gptAnomaly`, and `newAuthor` remain suppressed because those capabilities are Konoha's documented contract. The rules govern the optional integration's config; they are asserted by `tests/test_dependency_audit.ts`.

### 12.6 Release-Time Dependency Audit
- **Recorded Socket score (read 2026-11-20, `konoha-mcp@2.2.24`):** Overall **82** (Supply Chain 100, Vulnerability 100, Quality 96, Maintenance 70, License **70**). License read 90 on `2.2.23` and 70 on `2.2.24`. Socket.dev returns HTTP 403 to non-browser clients behind Cloudflare, so this score comes from a browser session on the package overview page. Because it is computed server-side for the published artefact, only a new release moves it.
- **What moved License 90 -> 70 on 2.2.24, and what keeps it there.** `NOTICE` gained a section naming the unbundled copyleft install-graph packages by SPDX identifier. Because `NOTICE` ships inside the npm tarball, Socket's SPDX scan attributed `LGPL-3.0-or-later AND MPL-2.0` to `konoha-mcp` itself (`copyleftLicense`, `nonpermissiveLicense`). Those identifiers were removed from `NOTICE` and moved here. The remaining License 70 comes from `@img/sharp-*` and `lightningcss` in the install graph, not the tarball. Recovering 90 needs a published version without the `NOTICE` tokens (already done on this branch). Reaching 100 would require removing the embedding backend or frontend build tooling.
- **The tarball gate (`tests/test_tarball_copyleft_scan.ts`).** It runs `pnpm pack`, extracts the real artefact, and fails on three conditions: (a) a packed root manifest with a non-permissive licence, (b) a bundled dependency manifest that is copyleft-only by SPDX disjunction, or (c) a raw copyleft identifier in `NOTICE`, `LICENSE`, `LICENSE.md`, `README.md`, or `package.json` without a permissive alternative on the same line. Dual-licensed expressions with a permissive `OR` branch pass that check; `v2.2.27+` ships zero copyleft-disjunction packages at all. Appending `Bundled native modules are licensed LGPL-3.0-or-later.` to `NOTICE` still fails the gate at that line.
- **Why `README.md` names external tools and packages without raw copyleft identifiers.** `README.md` ships in the tarball, so a raw copyleft identifier there fails the same rule as `NOTICE`. The README names `@img/sharp-*`, `lightningcss`, and external copyleft attributions (`forma` / `forma-3d`, plus unbundled `skills.sh` methodology citations) while pointing here for the exact SPDX expressions, keeping those tokens outside the tarball:
  - `wrong-nebula/forma` (`forma-3d` / `forma-mcp`): `GPL-3.0`, optional external 3D modeling CLI/MCP tool invoked out-of-process by `src/mcp/three_asset/forma_engine.ts`; never bundled inside `konoha-mcp`.
  - Unbundled `skills.sh` methodology references cited by `akatsuki-skill` (not shipped inside `konoha-mcp`): `AgentSecOps/SecOpsAgentKit` (`CC-BY-SA-4.0` docs / dual `CC-BY-SA-4.0` or `MPL-2.0` code) and `trailofbits/skills-curated` (`CC-BY-SA-4.0`).
- `tests/test_dependency_posture.ts` fails the build if `lodash` reappears, if `pptxgenjs`/`xlsx-populate` or their patches return, if retired `gpt-tokenizer` (or its deleted patch) reappears, if `js-tiktoken` introduces a dynamic-execution sink, if any `preinstall`/`install`/`postinstall` script, `bundleDependencies`, or any root `overrides` entry other than `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` appears in `package.json`, if a retired stream or archive package (`jszip`, `string_decoder`, `readable-stream`, `pako`, `image-size`) reappears, if an exact-pinned dependency drifts, if the publish workflow uses `--no-frozen-lockfile`, or if `onnxruntime-node` builds re-enable.
- **License attribution is part of the audit.** `feat/v2.2.40` (and `feat/v2.2.41`) declares zero `bundleDependencies` and redistributes no third-party packages inside the npm tarball (`js-tiktoken@1.0.21` is installed from npm under `MIT` as a standard dependency); `NOTICE` and `tests/test_package_tarball_files.ts` enforce this boundary and fail if a retired package reappears in `NOTICE` or if third-party `node_modules/` paths ship inside the tarball. Patched workspace files keep their original package license. Under Option A (`feat/v2.2.41`), root `package.json#overrides` holds solely `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` (matching `pnpm-workspace.yaml#overrides`, which remains the authority for all other workspace pins). Because `npm` and `pnpm` ignore `overrides` inside installed dependency manifests for downstream consumers, downstream apps scanning their own lockfile can optionally add that same `globalthis` pin to their own root manifest. Unused `isarray`, `safe-buffer`, `readable-stream`, `setimmediate`, and `image-size` overrides and stream patches remain removed. See [SecurityCompliance/socket_remediation_2.2.40_2026-12-19.md](SecurityCompliance/socket_remediation_2.2.40_2026-12-19.md).
- **Copyleft is confined to an allowlist (`tests/test_dependency_posture.ts`).** Redistributed packages stay permissive-only. Two install-graph families are copyleft and live here rather than in `NOTICE` (keeping copyleft tokens out of the tarball):
  - `@img/sharp-<platform>` (`Apache-2.0 AND LGPL-3.0-or-later` on Windows, `Apache-2.0` on Linux and macOS): reached through `sharp@0.35.5`, a hard dependency of `@huggingface/transformers@4.3.2`. Each package carries a prebuilt libvips binary for image decoding, while Konoha calls transformers for text embeddings only. Because the publisher states the licence per platform, the allowlist names the `@img/sharp-` prefix and pins the exact reviewed expressions; an unreviewed expression fails the gate. The package is host-specific and `optional: true` in the lockfile, installed from its own tarball rather than redistributed, and required unless the embedding backend is removed.
  - `lightningcss` / `lightningcss-<platform>` (`MPL-2.0`): transitive build tooling of `vite` and `@tailwindcss/vite`, both `apps/web` devDependencies. MPL-2.0 covers only lightningcss's own unmodified files. The compiled frontend bundle (`apps/web/build/`) contains no lightningcss code.

  The test walks `node_modules/.pnpm`, treats an SPDX expression as permissive when any `OR` branch is permissive (so expressions like `MIT OR GPL-3.0-or-later` or `MIT AND Zlib` pass when evaluated), and fails on any unallowlisted copyleft package, unreviewed allowlisted expression, unused allowlist entry, entry missing from `docs/SECURITY.md`, or non-redistributed copyleft SPDX identifier inside `NOTICE`. Packages are keyed by realpath so linked entries count once. This replaces a hard assertion on Socket's server-computed license score: `marked@17.0.0`, `marked@18.2.0`, `playwright@1.60.0`, `playwright@1.64.1`, and `pnpm@12.15.0` all score 80 on a shallow self-license check with no license-category alert.

---

## 13. Subagent Process Launch Hardening (v2.2.23)

Delegation runs other coding harnesses as child processes, so the launch path is an execution boundary. Seven properties are enforced; the first five have a check in `tests/test_spawn_harness_contracts.ts` that fails when the behaviour is removed, and the last two are pinned by `tests/test_deploy_safety.ts` and `tests/test_omp_manager.ts`.

- **No shell interpolation of task text on POSIX.** The harness is spawned with `shell: false` and the task arrives as a single argv element, so `$HOME`, backticks, and quotes in a task reach the child literally. The CLI fallback that a model is told to run is POSIX-quoted (`'…'` with `'\''` for embedded quotes) rather than JSON-encoded, because a shell would expand a JSON string's `$` and backticks.
- **Windows goes through `ComSpec` only for shims, with verbatim argv.** npm/pnpm install these harnesses as `.cmd` shims, and Node refuses to spawn those without a shell (EINVAL since the CVE-2024-27980 fix). A `.cmd`/`.bat` is launched as `ComSpec /d /s /c "<line>"` with `windowsVerbatimArguments`, so libuv does not re-quote the command line. Each argument is quoted and embedded quotes are doubled. `cmd.exe` treats a newline as a command separator, so on this one route newlines are flattened to spaces; a real executable (`.exe`) is spawned directly with no shell.
- **`%NAME%` expansion remains possible inside a `cmd.exe` line.** Environment expansion is a property of the shell, not of the quoting, so a Windows task string containing `%USERPROFILE%` would expand. The task text originates from the orchestrating agent in the same trust domain, not from remote input; if that assumption ever changes, the upgrade path is to pass the prompt through a temp file rather than argv.
- **Cancellation kills the tree, not the launcher.** Because the process held on Windows is `cmd.exe`, a plain `kill()` would leave the harness running. Timeout and abort escalation use `taskkill /pid <pid> /T`, with `/F` only on the escalation pass after the grace window; POSIX keeps the existing `SIGTERM`→`SIGKILL` sequence, which already reaches the child.
- **Fail-closed capability gate.** A harness is only launched when its binary resolves on `PATH`; the probe is `PATHEXT`-aware on Windows and checks the execute bit on POSIX, so a same-named non-executable file cannot be selected and turned into an `EACCES`. When nothing resolves, the spawn returns `UNSUPPORTED_NATIVE_SPAWN` with an actionable message instead of falling back to a guess.
- **Deployed agent files are overwritten only when Konoha wrote them.** Ownership is established by the `generated_by: konoha` frontmatter marker *or* the managed contract block, so an agent file Konoha deployed in an earlier release is upgraded in place instead of being treated as user-authored and parked as `.konoha-proposed`. Without the contract-block clause, every agent deployed before the marker existed kept the tool grants of the release that first wrote it, including `Write`/`Edit`/`Bash` on the read-only scout. The foreign-file path is unchanged: user-authored agents still receive a one-time `.konoha-backup` and a `.konoha-proposed` candidate, never an overwrite.
- **A sandboxed home cannot rewrite project configuration.** `ensureOmpSetup` auto-detects a project from `cwd`, which is correct for the CLI and wrong for anything running under a temporary `HOME`: a test run rewrote the repository's `.omp/mcp.json` to point at its own throwaway launcher, after which every delegated agent in that checkout started without the Konoha MCP server. The sandbox check compares `options.home` against `os.userInfo().homedir`, not `process.env.HOME`, because the environment variable is exactly what a sandbox overrides.

---

## 14. Guardrail Denial & Human-in-the-Loop Resolution (v2.2.23, hardened v2.2.29)

The project guardrail intercepts harness `PreToolUse` / extension `tool_call` / `tool.execute.before` calls and denies native reads, searches, globs, outlines, and unwrapped shell commands inside a Konoha checkout. Starting in `v2.2.29`, client hooks and plugins (`Claude Code`, `Command Code`, `Pi`, `OMP`, and `OpenCode`) also persist active `/konoha` session state in `~/.konoha/runtime/active_sessions.json` (`packages/domain/src/workflow/sannin-orchestrator/active_sessions.ts`), enforce native/bash guardrails during interactive `/konoha` chats without requiring child-only environment variables, block parent inline `Edit`/`Write` calls while `status: "spawn_pending"` (exempting active `Agent`/`Task`/`subagent` dispatches), and block premature `Stop` / `session_stop` / `agent_before_settle` exits until Gate 2 sign-off completes (while allowing `awaiting_human` HITL pauses). Each denial presents two choices: switch to the Konoha tool, or record a scoped, expiring exception. No silent bypass.

### 14.1 Hooks stay fail-closed; the prompt is a separate front end

A hook returns one non-interactive JSON answer and never prompts. `scripts/konoha_project_mcp_guard.ts` keeps its hook contract (`--harness <name>`, stdin JSON, one JSON object on stdout, exit `2` on deny with `--exit-on-deny`) and adds an opt-in interactive path behind `--hitl`.

The shipped copy at `.agents/plugins/konoha-mcp-guard/scripts/konoha_project_mcp_guard.ts` has no `src/` sibling. Both `project_konoha_mcp_guardrail` and `guardrail_hitl` therefore resolve through a candidate search (`_resolveSrcModule`) rather than a relative `require`. Without that search, `--hitl` on the deployed copy exited `2` with `Cannot find module '../src/guardrail_hitl'` and gave no briefing or alternative.

The denial payload arrives on **stdin**, so stdin is a pipe under `--hitl` and cannot answer a prompt. The menu reads `/dev/tty` (or `CONIN$`/`CONOUT$` on Windows) instead of `process.stdin`. Without a controlling terminal, the hook fails closed: the reason and alternative write to **stderr** (preserving clean JSON on stdout) and the process exits `2` with nothing recorded. `KONOHA_GUARD_NO_TTY=1` forces the no-terminal branch for automated testing and can only force a block, never an allow.

### 14.2 Denials name the alternative

Every denial carries a code, and every code maps to the Konoha route that satisfies it (`describeGuardrailRemediation`). A denial that only says "blocked" trains an agent to retry the same call; a denial that names `konoha:read_file_range` ends the loop in one step.

| Denial code | Named alternative |
|---|---|
| `KONOHA_MCP_REQUIRED_READ` | `konoha:read_file_range`, `read_file_head`, `file_info` |
| `KONOHA_MCP_REQUIRED_SEARCH` | `konoha:code_search`, `code_symbol`, `code_impact`, `token_efficient_grep` |
| `KONOHA_MCP_REQUIRED_DISCOVERY` | `konoha:find_files_clean` |
| `KONOHA_MCP_REQUIRED_STRUCTURE` | `konoha:get_file_structure`, `code_symbol` |
| `READ_ONLY_AGENT_WRITE_DENIED` | delegate the edit to `@anbu` or `@jonin` |
| `RTK_REQUIRED` | prefix the command with `rtk` |
| `RETIRED_LEGACY_MCP` | `konoha:find_skill`, `use_skills`, `build_from_source` |
| `RETIRED_LEGACY_IPC`, `SHELL_GUARDRAIL_VIOLATION` | no in-place alternative; rewrite the call |
| `SECRET_FILE_WRITE_DENIED` | no alternative by design |
| `GUARDRAIL_STATE_WRITE_DENIED` | nothing writes the store by hand; accept through the guard CLI at a human terminal |

### 14.3 The three-way menu

```mermaid
flowchart TD
  A["PreToolUse / Stop / Extension Hooks: 8 harnesses"] --> B["evaluateProjectMcpGuardrail() & active_sessions"]
  B -->|allowed| C["Allow: Konoha MCP route"]
  B -->|denied| D["Deny: code + named alternative"]
  D --> E{"HITL menu"}
  E -->|"1 Block and try another way"| F["No state written, hook exits 2"]
  E -->|"2 Accept with risk"| G["Justification required, 8+ characters"]
  E -->|"3 Cancel / no TTY"| H["Blocked, fail closed, exit 2"]
  F --> I["Agent retries via Konoha MCP"]
  I --> J["Allow: rule satisfied"]
  G --> K["Scoped exception: code + tool, 30 min TTL"]
  K --> L["Audit line in .konoha/guardrail-audit.jsonl"]
  L --> M["Allow: RISK_ACCEPTED"]
  H --> N["Call rejected, reason returned"]
```

The projection of this page is `assets/konoha-flow-19-guardrail-denial-human-in-the-loop-resolution.webp`; drawio page 19 is the editable source.

### 14.4 An accepted risk is narrow by construction

- **Scoped to one denial code and one tool.** `_exceptionCovers` compares only the code and the tool name. The target path is audited, not matched: `_extractTargetPath` returns a grep `pattern` before its `path`, which would otherwise reject the approved call. Accepting `KONOHA_MCP_REQUIRED_READ` for `Read` leaves `Glob` and `Grep` denied.
- **Time-limited.** Default TTL is 30 minutes (`--ttl-minutes` overrides). Expired entries are pruned on read.
- **Justified.** `recordGuardrailException` throws below 8 characters; `--accept-with-risk` refuses the same way.
- **Audited.** `.konoha/guardrail-audit.jsonl` is append-only and records `risk_accepted` (id, code, tool, path, harness, who, why, expiry) and `exceptions_revoked` (count).
- **Revocable.** `--revoke-exceptions` deletes the store and audits the removal; `--list-exceptions` prints active entries.
- **Not writable by the gated agent.** Both the write-tool branch and the `rtk` shell branch deny `GUARDRAIL_STATE_WRITE_DENIED` when a call names `guardrail-exceptions.json` or `guardrail-audit.jsonl`. A plain `Write` and an `rtk cp` over the same path fail identically.
- **Not available for every rule.** `NON_ACCEPTABLE_CODES` reserves `SECRET_FILE_WRITE_DENIED`, `SHELL_GUARDRAIL_VIOLATION`, `GUARDRAIL_STATE_WRITE_DENIED`, and the retired IPC paths. The menu withholds accept, `recordGuardrailException` throws, and `evaluateProjectMcpGuardrail` ignores forged entries for those codes.
- **Capped.** Any requested TTL is clamped to `MAX_EXCEPTION_TTL_MS` (one hour), and `readGuardrailExceptions` drops entries older than that ceiling regardless of the stored `expires_at`.

Both files are machine-local runtime state and are gitignored (`.konoha/guardrail-*.json`, `.konoha/guardrail-*.jsonl`), so risk acceptances never ship in a tag.

### 14.5 Non-interactive acceptance

An operator who has already decided can skip the prompt:

```bash
echo '{"tool_name":"Read","tool_input":{"file_path":"src/server.ts"},"cwd":"'$PWD'"}' \
  | node scripts/konoha_project_mcp_guard.ts --harness omp \
      --accept-with-risk --justification "auditing the guard for the CI fix" --ttl-minutes 15
```

Justification, TTL, and audit logging still apply; only the menu is skipped.

`tests/test_project_konoha_mcp_guardrail.ts` verifies all paths:
- Tests 9 to 13 verify exception writing, audit logging, scoped allow/deny, block behavior, expired-entry pruning, non-TTY exit `2`, and EOF/short-justification refusal.
- Test 14 drives the CLI under a real pty with stdin payload: choice `1` exits `2` with no writes, and choice `2` records one tool-scoped exception.
- Test 15 blocks `Write` and `rtk cp` against the store (`GUARDRAIL_STATE_WRITE_DENIED`), rejects unconditional rules and forged entries, enforces the 1-hour ceiling, and allows ordinary `src/` writes. Eleven injected mutations verify each check catches regressions.
- Test 6 runs `.agents/plugins/konoha-mcp-guard/scripts/konoha_project_mcp_guard.ts` with `--hitl` and no terminal, asserting the fail-closed briefing on stderr.

---

## 15. Crypto Vault, Per-Install Salt & Backup Sidecars (v2.2.26)

Credentials saved in SQLite (`bridges`, `webhooks`, `telegram_config`) or sibling configuration files (`config.json`) are encrypted at rest by `packages/kernel/src/crypto_vault.ts` using AES-256-GCM (`enc:v2:<salt>:<iv>:<tag>:<ciphertext>`) with per-secret 16-byte HKDF-SHA256 subkeys (`info = "konoha-vault-v2"`).

### 15.1 Key Material and Per-Install `.vault_salt`

Vault key derivation follows two modes depending on whether `KONOHA_MASTER_KEY` is set:

- **Key-file mode (default)**: when `KONOHA_MASTER_KEY` is unset, `getVaultKey()` reads `.vault_key` (32 random bytes stored as 64 hexadecimal characters, POSIX mode `0600`) in the active database directory (typically `~/.konoha/.vault_key`). If missing, it creates the file exclusively (`wx`, mode `0600`) before first encryption.
- **Master-key mode (`KONOHA_MASTER_KEY`)**: when `KONOHA_MASTER_KEY` is present, `getVaultKey()` derives a 32-byte key with `crypto.scryptSync` (`N = 16384`, `r = 8`, `p = 1`) using a per-install 32-byte random salt persisted alongside `.vault_key` at `.vault_salt` (64 hexadecimal characters, POSIX mode `0600`, resolved by `getSaltFilePath()`). Two installations configured with the same `KONOHA_MASTER_KEY` derive distinct vault keys and ciphertexts.
- **Legacy migration path**: ciphertexts written under legacy `enc:v1:` envelopes or earlier `KONOHA_MASTER_KEY` builds that used the fixed salt `'konoha-vault-salt-v1'` still decrypt on read as a fallback and re-seal under the current per-install `.vault_salt` on the next write through `encryptSecret()`.

Both `.vault_key` and `.vault_salt` protect stored secrets: losing `.vault_salt` under `KONOHA_MASTER_KEY` makes every `enc:v2:` record encrypted with that install key unreadable.

### 15.2 Fail-Closed Behavior on Lost or Mismatched `.vault_salt`

When `KONOHA_MASTER_KEY` is set and `.vault_salt` is missing, Konoha refuses to silently generate a fresh salt whenever existing `enc:v2:` secrets are already present:

- **Pre-generation scan**: before creating `.vault_salt`, `crypto_vault.ts` inspects sibling `config.json` and SQLite tables (`bridges`, `webhooks`, `telegram_config`, plus any remaining non-virtual tables, or raw `.db` / `-wal` payloads if SQLite cannot open the file).
- **Missing salt refusal**: if any `enc:v2:` value exists, `getVaultKey()` leaves the filesystem unchanged and throws an actionable error naming the exact missing path:
  `Crypto vault key unavailable or corrupted: missing vault salt file at <saltPath> while encrypted (enc:v2:) secrets already exist in <source>. Cannot derive the vault key or decrypt existing enc:v2 secrets without the original salt. Restore <saltPath> from backup (for example via \`konoha db restore <backup>\`) instead of generating a new salt.`
- **Auto-created salt mismatch**: if a salt file was newly auto-created on an empty home before encountering legacy-encrypted or restored `enc:v2:` data, `decryptSecret()` rejects the mismatch without overwriting data and names the auto-created path:
  `Crypto vault key unavailable or corrupted: vault salt file at <saltPath> was newly auto-created and does not match existing encrypted (enc:v2:) data (or the ciphertext is corrupted). Restore the original <saltPath> from backup (for example via \`konoha db restore <backup>\`).`

### 15.3 Paired Sidecar Backups and Recovery

SQLite backup and recovery (`packages/kernel/src/vault_sidecars.ts`, `packages/kernel/src/db.ts`, `packages/kernel/src/db_recovery.ts`, `packages/kernel/src/db_migration_safety.ts`) keep `.vault_salt` and `.vault_key` paired with database snapshots:

- **Creating backups**: `konoha db backup [path] [--to <bcp>] [--force]`, `konoha data backup [path]`, `backupDatabase()`, and pre-migration backups run `VACUUM INTO` and copy any existing `.vault_salt` and `.vault_key` beside the snapshot as `<backup>.vault_salt` and `<backup>.vault_key` using atomic temporary-file renames with POSIX mode `0600`.
- **Restoring backups**: `konoha db restore [path] [--from <bcp>] [--force]`, `konoha data restore [path]`, and `restoreFromVerifiedBackupFile()` resolve `<backup>.vault_salt` and `<backup>.vault_key` first (falling back to sibling `.vault_salt` / `.vault_key` in a separate backup folder), reject symlinks, non-regular files, and malformed non-64-hex sidecars before mutating live state, archive existing live sidecars beside the `.corrupt` / `.pre-restore` snapshot, write restored sidecars atomically in mode `0600`, clear the auto-created salt marker (`markSaltRestored`), and reset in-memory key caches (`resetVaultKeyCache()`). If swapping fails, both database and prior sidecars roll back.

**Recovery steps when `.vault_salt` is lost or corrupted**:

1. Stop active Konoha daemon or MCP server processes holding `konoha.db` or cached keys in memory.
2. Restore from the newest verified snapshot containing paired sidecars:
   ```bash
   konoha db restore --from ~/.konoha/backups/<snapshot>.db --force
   ```
   Confirm the output prints `Sidecars: .vault_salt, .vault_key (mode 0600)` (or whichever sidecar exists for your mode) and check `ls -l ~/.konoha/.vault_*`.
3. If restoring manually from an off-host copy without replacing `konoha.db`, copy the original regular 64-hex `.vault_salt` (and `.vault_key` if used) into `~/.konoha/`, enforce `chmod 0600 ~/.konoha/.vault_salt ~/.konoha/.vault_key`, and restart Konoha processes so cached keys clear.
4. `tests/test_crypto_vault_kdf.ts` verifies cross-install scrypt isolation, legacy salt fallback + lazy re-sealing, missing/mismatched `.vault_salt` fail-closed errors, symlink/atomic-failure protection, and CLI/kernel sidecar roundtrips.

---

## 16. Zero-Leakage Credential Vault (v2.2.33)

Konoha isolates operational credentials from AI coding agents, chat transcripts, environment dumps, and shell histories by combining encrypted SQLite storage (`vault_credentials`, `vault_policies`, `vault_audit` in schema v12) with a brokered subprocess execution runtime:

1. **Authenticated Encryption with AAD (`enc:v3:`)**: Each secret payload in `vault_credentials` is encrypted with AES-256-GCM using a unique 96-bit IV, 128-bit authentication tag, and Additional Authenticated Data (AAD) bound to `{ name, kind, keyVersion }`, preventing ciphertext transplantation across aliases or kinds.
2. **Master Key Modes (`sidecar` / `os_keychain` / `passphrase`)**:
   - **`os_keychain`**: 256-bit random master key stored in the native OS secret store (macOS Keychain, Linux Secret Service, or Windows DPAPI-sealed `~/.konoha/.vault_key.dpapi`), failing closed when unavailable or already populated.
   - **`sidecar` (headless default fallback)**: 256-bit random master key stored in `~/.konoha/.vault_key` and `~/.konoha/.vault_salt` (`0600`), alongside `~/.konoha/.vault_key_mode.json`.
   - **`passphrase` (`konoha vault unlock --init`)**: `scrypt`-derived master key verified against `~/.konoha/.vault_passphrase.json` (`timingSafeEqual`) and cached in RAM only until `konoha vault lock` or TTL expiry.
3. **Pre-Decryption Policy Engine & SSRF/Env Boundaries**: `evaluateVaultPolicy` (`packages/domain/src/vault/policy.ts`) checks expiry, `allowedTools`, `allowedHosts` (exact host, IPv4 CIDR, or wildcard), per-tool anti-exfiltration flag rules, and HITL policy (`always_allow`, `policy`, `always_ask`) before decrypting. Child processes strip inherited host credentials and dynamic linker variables (`env.ts`), enforce SSRF/DNS-rebinding/redirect checks (`ssrf.ts`), receive ephemeral `0700`/`0600` temp files or stdin/env injections that are zero-wiped (`fsync` + unlink) on exit (`injectors.ts`), scrub all secret substrings from outputs and `vault_audit` (`scrubExactSecrets`), and zero decrypted buffers (`zeroBuffers`).
4. **Surface & Client Enforcement**:
   - **MCP (`vault_list`, `vault_run`)**: `vault_list` returns metadata only; `vault_run` brokers execution without returning plaintext secrets and escalates `HITL` requests to `/vault` (failing closed with `VAULT_HITL_REQUIRED` if no human approver is connected).
   - **CLI & Reveal Lock (`konoha vault`)**: Rejects secret values in `argv` and enforces 7 fail-closed gates on `konoha vault view --reveal` (interactive TTY, no `--json`, no `CI` or agent env vars, no active workflow session, exact alias confirmation, passphrase check).
   - **Web Console (`/vault`, `/api/v1/vault/*`)**: Enforces authenticated loopback + CSRF + live-session-strict middleware (`packages/adapters/src/http/web/api_auth.ts`, `packages/adapters/src/http/web/controllers/vault_controller.ts`).
   - **8-Client Guardrails**: Tier A hooks block agent reads of `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, `~/.konoha/.vault_*`, and `~/.konoha/konoha.db` across Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, and OMP.

See [VAULT-GUIDE.md](VAULT-GUIDE.md) for operator setup, CLI flags, MCP parameters, and external DevOps tool recipes (`terraform`, `kubectl`, `helm`, `aws`, `ssh`, `gh`, `docker`, `curl`).

---

## 17. Post-Quantum Cryptography Readiness (Issue #90)

Konoha targets pragmatic harvest-now-decrypt-later (HNDL) mitigation across existing transport, session-token, and at-rest vault primitives on Node.js `>=24.0.0` without introducing breaking storage migrations or speculative asymmetric subsystems.

### 17.1 TLS/HTTPS Inventory & Termination Boundaries

| Surface | Modules | TLS / PQ Behavior |
|---|---|---|
| **Konoha-managed outbound `node:https` & `node:http2`** | `packages/kernel/src/network_guard.ts`, `packages/kernel/src/webhook_manager.ts`, `packages/adapters/src/bridge/request_retry.ts`, `packages/adapters/src/bridge/sidecar/rpc.ts`, `packages/domain/src/vault/http_injector.ts`, `src/skill_manager.ts` | Explicitly sets `ecdhCurve` via `getPreferredTlsEcdhCurve()` (`packages/kernel/src/tls_post_quantum.ts`): prefers `X25519MLKEM768:X25519:prime256v1:secp384r1` when supported by OpenSSL, falling back cleanly to `X25519:prime256v1:secp384r1` on runtimes without `X25519MLKEM768`. |
| **Outbound Node.js built-in `fetch` (Undici)** | `packages/adapters/src/telegram/{notifier,poller}.ts`, `packages/adapters/src/bridge/handlers/models.ts`, `packages/adapters/src/bridge/sidecar/raw.ts`, `packages/domain/src/cyber_pack.ts`, `src/image_search.ts`, `src/mcp/web_search_engines.ts`, `src/mcp/three_asset/model_router_chat.ts`, `bin/lib/upgrade_registry.ts`, `bin/commands/bridge.ts` | Uses Node.js default `node:tls` (`tls.DEFAULT_ECDH_CURVE = "auto"`), which prefers `X25519MLKEM768` on Node.js 24.x / OpenSSL 3.5+ and falls back to classical ECDHE when the remote server does not advertise hybrid PQ groups. |
| **Local loopback HTTP listeners (external TLS termination)** | Web UI (`packages/adapters/src/http/web_server.ts`, `127.0.0.1:1404`), HITL picker (`src/mcp/hitl_picker_server.ts`), local LLM proxy gateway & bridges (`packages/adapters/src/bridge/{gateway,server,manager}.ts`, `127.0.0.1:19999`), Threlte video server (`src/mcp/three_asset/threlte_video_server.ts`) | Bind strictly to loopback HTTP (`127.0.0.1`) and do not terminate TLS directly. Operators placing a reverse proxy in front of local listeners rely on that external proxy for TLS 1.3 hybrid PQ termination. |
| **External brokered subprocesses** | Vault subprocess injectors (`ssh`, `curl`, `kubectl`, `helm`, `aws`, `gh`, `docker`, `psql`, `mysql`) | Transport security is governed by the host binary's own TLS/OpenSSH build rather than Node.js. |

### 17.2 Verified Runtime Negotiation & Fallback Classification

`packages/kernel/src/tls_post_quantum.ts` provides `probeRuntimeTlsPqCapabilities()`, `buildPostQuantumTlsClientOptions()`, `classifyTlsKeyExchange()`, and `inspectTlsSocketKeyExchange()`.

- **Verified runtime result (`tests/test_post_quantum_readiness.ts`)**:
  - Runtime: **Node.js `v24.22.2`** with bundled **OpenSSL `3.5.9`** (`tls.DEFAULT_ECDH_CURVE = "auto"`, `tls.DEFAULT_MIN_VERSION = "TLSv1.2"`, `tls.DEFAULT_MAX_VERSION = "TLSv1.3"`).
  - Controlled local TLS 1.3 `https` and `http2` servers supporting `X25519MLKEM768`: negotiated `TLSv1.3`, cipher `TLS_AES_256_GCM_SHA384`, `ephemeralKeyInfo = { type: "TLSGroup", name: "X25519MLKEM768" }`, classified as `hybrid_pq` (`isPostQuantumProtected: true`).
  - Controlled local classical-only TLS 1.3 servers (`X25519` and `prime256v1`) and TLS 1.2 server (`prime256v1`): negotiated cleanly without breaking fallback, classified as `classical_fallback` (`isPostQuantumProtected: false`).
- **No false PQ claims**: `classifyTlsKeyExchange()` and `inspectTlsSocketKeyExchange()` classify classical groups (`X25519`, `prime256v1`, `secp384r1`, `X448`, `DH`) as `classical_fallback` and non-TLS 1.3 connections as non-PQ (`isPostQuantumProtected: false`).

### 17.3 Session Token Entropy Upgrade (`packages/kernel/src/session_token.ts`)

- `generateSessionToken()` generates **32 random bytes (256-bit, 64 lowercase hex characters)** (`SESSION_TOKEN_BYTES = 32`), upgraded from 16 bytes (128-bit, 32 hex chars) to preserve a 128-bit security margin against Grover's search.
- **Backward compatibility**: Already-persisted 128-bit (32-char) tokens stored in `~/.konoha/web_token` continue to be accepted by `readSessionToken()`, `readPersistedTokenAgeMs()`, `packages/adapters/src/http/web/api_auth.ts`, and `packages/adapters/src/http/web/controllers/common.ts` (all using length-checked `crypto.timingSafeEqual`) until normal rotation issues a 256-bit token.

### 17.4 Vault v3 Symmetric Cryptography (`packages/kernel/src/crypto_vault_v3.ts`)

- Vault v3 retains the `enc:v3:<16B-salt-hex>:<12B-iv-hex>:<16B-tag-hex>:<ciphertext-hex>` envelope with 100% backward compatibility and zero data migration.
- Secrets use 256-bit master keys (`KEY_LENGTH = 32`), per-secret HKDF-SHA256 subkey derivation, AES-256-GCM authenticated encryption, and canonical AAD binding (`konoha-vault-v3|cred=<name>|kind=<kind>|ver=<ver>`), providing ~128-bit post-quantum symmetric security margin under Grover's algorithm.

### 17.5 Application-Level PQ Algorithms (FIPS 203 / 204 / 205) & Remaining Limitations

- **Application-level audit**: A full repository audit across `packages/`, `src/`, `apps/`, and `bin/` confirmed that Konoha has no existing application-level asymmetric key-exchange or digital signature features (`createSign`, `createVerify`, `generateKeyPair`, `publicEncrypt`, `privateDecrypt`, `diffieHellman`, or asymmetric JWTs are absent from runtime code; capabilities and verifiers use symmetric HMAC-SHA256, AES-256-GCM, scrypt, and Argon2id). Adopting ML-KEM (FIPS 203), ML-DSA (FIPS 204), or SLH-DSA (FIPS 205) at the application layer is therefore deferred until a concrete feature requires asymmetric cryptography (such as signed artifact/skill verification). Node.js `v24.22.2` / OpenSSL `3.5.9` natively exposes `ml-kem-768`, `ml-dsa-65`, and `slh-dsa-sha2-128s` via `node:crypto` when future features require them.
- **Remaining limitations**:
  1. Remote peer support is required for hybrid-PQ key exchange; servers advertising only classical curves fall back to `classical_fallback`.
  2. Public-web TLS server authentication continues to rely on classical X.509 certificate chains (RSA/ECDSA) until CA ecosystems deploy post-quantum certificates; hybrid key exchange specifically protects confidentiality against HNDL interception.
  3. Brokered external CLI binaries (`ssh`, `curl`, `kubectl`, `psql`, `mysql`, `gh`, `docker`) rely on host-installed cryptographic libraries.
- **Related work**: Defensive autonomous-pentester readiness began in GitHub Issue #91 and expanded into five pinned Blue-Team dossiers plus the six-stage lifecycle in Section 18 (Issue #93). User-managed infrastructure PQC readiness assessment is documented separately in Section 19 (Issue #94).

---

## 18. Deep Autonomous Pentester Defense & Six-Stage Blue-Team Lifecycle (Issue #93)

Under `src/templates/skills/akatsuki-skill/references/blue-team/`, Konoha ships read-only defensive dossiers built from static source audits finished on `2026-12-26`. All five upstream tools stay strictly reference-only. Zero upstream code, prompts, images, hooks, or exploit chains ship inside Konoha, isolating copyleft upstream repos completely.

### 18.1 Pinned Five-Project Blue-Team Dossiers (2026-12-26 Audit)

| Project | Pinned SHA (`main`) | Dossier (`konoha.get_skill`) | Audited Surfaces |
|---|---|---|---|
| **Strix** (`usestrix/strix`) | `1435efc` (`1435efc26a73d0fcf7f8f2e572c610980716d71d`) | `akatsuki-skill/blue-team/strix-defense` | Python/Go TUI tree, host `stdio` MCP exposure, default-on telemetry beacons, `.state/agents.db`, Caido fallback |
| **ARTEX** (`BaaRai/ARTEX`) | `389ee96` (`389ee96bd42d27d3b9ce2ace51028809eb23c1e0`) | `akatsuki-skill/blue-team/artex-defense` | Go control plane, Landlock `artex-runner`, `ARTEX_NEVER_CIDRS`, wire WAF probes, `egress.jsonl`, `os.Root` spills |
| **Shannon** (`KeygraphHQ/shannon`) | `3bee258` (`3bee258345c4cb22fab4f74dab96a68a84b04847`) | `akatsuki-skill/blue-team/shannon-defense` | Node 22 worker, Temporal workflows, stealth Chrome, `seccomp=unconfined`, `--exp-php2shell` |
| **PentestGPT** (`GreyDGL/PentestGPT`) | `d317483` (`d3174834b526c8a94d1bf8517380cc3daa9a45bf`) | `akatsuki-skill/blue-team/pentestgpt-defense` | Four runtime tracks, SQLite `MemoryKernel` WAL DB, host `FULL_ACCESS` Claude/Codex, 14-invariant `audit_run` |
| **PentAGI** (`vxcontrol/pentagi`) | `bfe9bf1` (`bfe9bf15a5748c71d265cad6c1ef8eab293ce98b`) | `akatsuki-skill/blue-team/pentagi-defense` | Go binary, `PROXY_URL` bypasses, `docker.sock` risk, `vxcontrol/scraper`, `COOKIE_SIGNING_SALT` |

Cross-project comparison and attribution discipline sit in `akatsuki-skill/blue-team/autonomous-pentester-defense`.

### 18.2 Strict Six-Stage Blue-Team Operational Lifecycle

`akatsuki-skill/blue-team/six-stage-blue-team-lifecycle` enforces six ordered stages with zero skips:

`Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Reporting`

| Stage | Required Behavior & Guardrails |
|---|---|
| **1. Forensic** | Read scoped workspace files, `vault_list` metadata, and sanitized operator exports without mutating state. Hash each file with SHA-256 (`EVD-*`), log UTC timestamps, exclude raw secrets and `.env*` payloads, and record unseen telemetry in `GAP-*`. |
| **2. Reporting** | Split claims across five epistemic classes (observed facts, configuration evidence, runtime evidence, inferred risk, confirmed impact) inside ten mandatory sections. |
| **3. Plan** | Order `REM-*` work (`P0` -> `P1` -> `P2`) with rollback steps, validation checks, and named human owners; pause at Gate 1 (`pending_plan_approval`) via `sannin`. |
| **4. Heal** | **Strictly operator-led manual remediation.** Konoha drafts local patches, hardened configs, pinned upgrades, annotated commands, and rollback runbooks. A human executes every change by hand and logs the UTC apply time. Remote remediation executors, auto-heal loops, autonomous production edits, automatic firewall edits, service restarts, and automatic key rotations are prohibited. |
| **5. Post-Forensic** | Collect fresh post-change proof (`PEVD-*`, SHA-256 hashed) strictly after the operator's UTC apply time. Structured `remediation_records` passed to `runBlueTeamWorkflow` or `runAkatsukiFinalGate` fail automatically on stale timestamps, identical hashes, or skipped steps; raw operator exports require manual timestamp verification before Gate 2 sign-off. |
| **6. Post-Reporting** | Emit the nine-section before/after closeout record feeding `runAkatsukiFinalGate` (Phase 7) and Gate 2 (`pending_human_signoff`). |

- **Collector boundary**: Every step binds strictly to real tools in `src/mcp_tool_manifest.json`. Konoha includes zero built-in remote production collectors; host OS, WAF, proxy, `systemd`, container, DB, DNS, SIEM, and cloud logs must arrive as sanitized exports or approved read-only `vault_run` queries. Unseen layers stay unassessed.

### 18.3 Extended 25-Watchlist Research & Archetype Defense (Issue #100)

In `v2.2.44`, Konoha added `akatsuki-skill/blue-team/extended-pentest-harness-registry`, `akatsuki-skill/blue-team/pentest-harness-archetype-defense`, and 20 dedicated `<slug>-defense.md` dossiers (`39` Blue-Team references total across `729` verified skill files; `19` `verified`, `bugtraceai-defense.md` marked `source_limited` for 6 uninitialized submodules), plus detached-clone re-audits of all 5 `v2.2.43` baseline dossiers (`0` drift on Strix, Shannon, PentestGPT, and PentAGI; `ARTEX` kept pinned at `389ee96b` with 6-commit drift `5bac165c` recorded). The registry tracks `25` public offensive AI pentest-harness repositories audited on `2026-12-26` (`scripts/upstream_skills_manifest.json`, `36` sources / `80` files). Nothing is copied, executed, wrapped, or bundled; strong-copyleft and custom-restricted repositories remain strictly isolated (`reference-only`).

The archetype guide closes only genuine defensive gaps beyond existing dossiers across three patterns: `A1` (bidirectional MCP tool bridges and oversized tool surfaces), `A2` (blackboard/graph reasoning and non-LLM verification oracles), and `A3` (local dashboards, Docker runners, TUIs, fork-lineage drift such as `AntiFox` vs `ARTEX`, and naming disambiguation such as `Sycun/CyberStrikeAI` vs `CyberStrikeus/CyberStrike`). Provenance caveats (including the `openhackai/OpenHack` shortlink HTTP 404 and `N1nEmAn/sapper-v2` custom `MITNC-1.0` terms) stay recorded explicitly.

> **Editable Diagram & Animated Flow:** Page `21 Blue-Team Workflow` in [konoha-architecture.drawio](diagrams/konoha-architecture.drawio) and [konoha-infrastructure-architecture.drawio](diagrams/konoha-infrastructure-architecture.drawio); Mermaid workflow in [ALL-WORKFLOW-DIAGRAMS.md](ALL-WORKFLOW-DIAGRAMS.md#22-workflow-21-blue-team-six-stage-lifecycle-defense-corpus--pqc-plan-only-track).

![Blue-Team Six-Stage Lifecycle and Defense Corpus](../assets/konoha-flow-21-blue-team-workflow.webp)

---

## 19. User-Managed Infrastructure PQC Readiness Assessment (Issues #94 & #101)

`akatsuki-skill/blue-team/pqc-infrastructure-readiness` is a **strictly plan-only** assessment skill for **user-owned or explicitly authorized infrastructure**. It ends immediately after discovery, evidence-backed inventory, risk ranking, reporting, and remediation planning. Execution, Heal, Post-Forensic verification, and Post-Reporting closeout are explicitly excluded from this workflow and remain the infrastructure owner's responsibility outside Konoha (Issue #101).

### 19.1 Hard Boundary: Issue #90 vs. Issue #94

- **Issue #90 (Section 17)**: Hardens Konoha's local Node.js/OpenSSL outbound TLS (`packages/kernel/src/tls_post_quantum.ts`), 256-bit Web tokens, and Vault v3 AES-256-GCM storage.
- **Issue #94 (this section)**: Evaluates external user-managed servers, applications, reverse proxies, VPN concentrators, PKI chains, databases, message brokers, code-signing pipelines, and KMS/HSM tiers.
- **No transfer**: Local Issue #90 checks prove nothing about your own servers.

### 19.2 Eight Discovery Layers & Zero Private-Key Collection

Inspect each layer independently and mark missing coverage `Unknown` (`GAP-*`):

| Layer | Scope Inspected |
|---|---|
| **A. TLS & Network** | Public CDNs, WAFs, LBs, reverse proxies, and internal mTLS meshes (public edges kept separate from origin configs) |
| **B. SSH** | `sshd_config`, `ssh_config`, host keys, user auth keys, and classical vs. hybrid KEX (`mlkem768x25519-sha256`) |
| **C. VPN** | IPsec/IKEv2, WireGuard, OpenVPN, and TLS VPN concentrators, peer auth, and firmware ceilings |
| **D. PKI & Certificates** | Leaf/intermediate/root chains, public and internal CAs, ACME/EST/cert-manager/Vault PKI renewal, pinned roots, and chain MTU overhead |
| **E. App & API Crypto** | Linked libraries (OpenSSL, BoringSSL, Go `crypto/tls`, Java JCA/BouncyCastle, Rustls, libsodium, Node `crypto`) plus JWT/OIDC/webhook signatures |
| **F. Databases & Brokers** | PostgreSQL, MySQL, MariaDB, MongoDB, Redis, Kafka, RabbitMQ, NATS, and MQTT transport TLS and driver builds |
| **G. Code Signing & Artifacts** | Package signatures, OCI/Cosign attestations, firmware, bootloaders, and offline trust windows |
| **H. Storage, Backups & KMS/HSM** | TDE, LUKS, FileVault, BitLocker, object SSE, archives, and KMS/HSM/TPM algorithm capabilities via safe metadata calls only |

- **Zero private-key collection**: Never collect private keys, raw DEKs/KEKs, secret key material, passphrases, keystores, or `.env*` payloads; record key aliases, algorithm names, key sizes, wrapping modes, firmware builds, and policy flags only.
- **Evidence guardrails**: Config preferences, library versions, vendor claims, protocol specs, or Konoha's local runtime never establish live hybrid PQ negotiation without real peer handshake evidence.

### 19.3 HNDL Prioritization & FIPS 203/204/205 Migration Planning

- **Risk split**: Rank Harvest-Now-Decrypt-Later (HNDL) public-key exchange on external long-confidentiality channels (`P0`) separately from signature forgery (long-lived roots, firmware, code signing), symmetric encryption (`AES-256` and `ChaCha20-Poly1305` hold strong quadratic margins), and hashes/MACs (`SHA-256+`, `SHA-3`, `HMAC-SHA256+`).
- **NIST roadmap**: Stage hybrid **ML-KEM (FIPS 203)** key exchange first, then **ML-DSA (FIPS 204)** for general signatures and **SLH-DSA (FIPS 205)** for conservative roots, firmware, and offline artifacts.
- **Safety rules**: Never force PQ groups onto unsupported peers or HSMs, and never lower TLS floors or weaken classical crypto to claim PQ compliance. This workflow emits `REM-*` plans only; any approved rollout, rollback, and post-change verification occur outside this skill under the infrastructure owner's change-control process (Issue #101).

---

## 20. Fail-Closed Cross-Client Credential Redaction, Session Quarantine & Leak Scanner (Issue #105)

### 20.1 Separation of Vault Scrubbing vs. Tool-Result Sanitization

- **Vault exact-value scrubbing (`packages/domain/src/vault/broker.ts`)** scrubs known decrypted secret strings injected inside `vault_run` before stdout, stderr, errors, or audit rows leave the broker.
- **Shared fail-closed tool-result sanitizer (`packages/primitives/src/result_sanitizer.ts`, bridged via `@konoha/kernel`)** inspects arbitrary strings and nested objects/arrays across all Konoha-owned boundaries with cycle/depth limits, sibling key/value pair redaction (`name`/`key`/`field`/`env` + `value`), recursive escaped/nested JSON unescape, provider token detection (`sk-`, `sk-proj-`, `sk-ant-`, `AIza`, `gh[pousr]_`, `github_pat_`, `glpat-`, `xox[baprs]-`, `AKIA`/`ASIA`/`ABIA`/`ACCA`, `npm_`, `pypi-`, `hf_`, `sbp_`, `sb_secret_`, `SG.`, `whsec_`, `sk_live_`, `rk_live_`, `sq0csp-`, `dop_v1_`, `shpat_`/`shpca_`/`shppa_`, `lin_api_`, `dapi`), JWTs, PEM private keys, URL credentials/sensitive query params, Authorization/Cookie/Set-Cookie headers, opt-in PII masking (`maskPii: true`, OFF by default), and benign controls (zero false positives on 40-char git SHAs, `sha256:` image digests, UUIDs, and `req_`/`trace_`/`span_` IDs).
- **Fail-closed semantics (`sanitizeToolResultFailClosed`)**: Validates input shape, catches sanitizer exceptions, enforces a timeout guard, and returns a redacted fail-closed placeholder rather than leaking unverified output.
- **Keyed HMAC-SHA256 metadata findings**: Leak findings record `{ type, count, timestamp, fingerprint }` only and never store raw secret bytes.

### 20.2 Konoha-Owned Boundaries & Session Quarantine Latch

- **MCP server boundary (`src/mcp/protocol.ts`)**: Every `executeTool()` success and error payload passes through `sanitizeToolResultFailClosed` before returning over JSON-RPC.
- **Subagent execution (`src/mcp/subagent_spawner.ts`, `src/mcp/subagent_output.ts`)**: Sanitizes `raw_stdout`, `raw_stderr`, `jsonl_events`, parsed outputs, and nested values before returning or persisting.
- **Disk persistence (`src/mcp/workflow_common.ts`, `src/mcp/skills_common.ts`, `packages/domain/src/vault/broker.ts`)**: Scrubs content before writing task artifacts or vault audit records.
- **Session quarantine latch (`packages/kernel/src/leak_latch.ts`)**: Records quarantine state when a credential leak fires on a protected boundary, blocking further outbound/network calls until operator clearance.
- **Local leak scanner & pre-model wrapper (`packages/kernel/src/leak_scanner.ts`, `packages/kernel/src/leak_wrapper.ts`, `bin/commands/leak_check.ts`)**: Run `konoha leak-check [path] [--json]` to audit local files, logs, or task artifacts, or `konoha leak-check --wrap -- <cmd...>` to sanitize `stdout`/`stderr` fail-closed before any output is emitted to the model.

### 20.3 8-Harness Capability Matrix & Explicit Unprotected-Path Warnings

Source of truth: `packages/kernel/src/client_redaction_capabilities.ts`.

| Client Harness | Hook Event | Mutation Field | Native Replacement | Min Version | Unprotected Path Limit |
|---|---|---|---|---|---|
| Antigravity IDE/CLI | `PostToolUse` | `overwriteResult` | `full` (shell + MCP) | App `>= 2.38.0`, CLI `>= 1.5.21` | Builds below minimum version cannot rewrite shell output natively. |
| Claude Code | `PostToolUse` | `hookSpecificOutput.updatedToolOutput` | `full` (shell + MCP) | CLI `>= 2.0.0` | Builds below `2.0.0` cannot rewrite output natively. |
| OpenCode | `tool.execute.after` | `event.result` / `output.output` | `full` (shell + MCP) | Plugin API `>= 2.0.0` | Requires V2 Server Plugin API. |
| Pi (`pi.dev`) | `tool_result` | `{ content, details, isError }` | `full` (shell + MCP) | Current | Protected when Konoha extension is loaded. |
| OMP (Oh-My-Pi) | `tool_result` | `{ content, details }` | `full` (shell + MCP) | Current | Protected when Konoha guard extension is loaded. |
| Codex CLI | `PostToolUse` | `{ continue: false, stopReason, systemMessage }` | `whole_result_stop` (shell + MCP) | Current | Stops turn continuation and latches session on leak instead of inline text rewrite. |
| Cursor | `postToolUse` | `updated_mcp_tool_output` | `mcp_only` (**shell NOT replaceable**) | Current | **Pre-execution fail-closed refusal**: Built-in Cursor shell output cannot be retracted after execution; Konoha denies sensitive shell commands at `beforeShellExecution`/`preToolUse` and requires `konoha leak-check --wrap -- <cmd>`, `konoha vault run`, or Konoha MCP tools. |
| Command Code | `PostToolUse` | `null` | `advisory_only` (**shell & hook MCP NOT replaceable**) | Current | **Pre-execution fail-closed refusal**: PostToolUse is advisory-only and cannot retract raw shell output; Konoha denies sensitive shell commands at `PreToolUse` and requires `konoha leak-check --wrap -- <cmd>`, `konoha vault run`, or Konoha MCP tools (protected at `protocol.ts`). |

---

## 21. Native Local CVE Intelligence Isolation & Sanitization (Issue #102)

- **Additive isolated schema (`user_version = 13`)**: Ten `cve_*` tables (`cve_records`, `cve_source_records`, `cve_affected`, `cve_cvss`, `cve_references`, `cve_chunks`, `cve_fts`, `cve_chunk_embeddings`, `cve_source_checkpoints`, `cve_indexer_jobs`) extend `~/.konoha/konoha.db` (`71` base / `50` declared tables) without modifying any existing Konoha tables or rows.
- **Authoritative feed provenance**: Supports 5 explicit upstream sources (`cve_v5`, `nvd`, `cisa_kev`, `first_epss`, `osv`) synced only on explicit operator command (`konoha cve indexer sync` or authenticated `POST /api/v1/cve/indexer/sync`), with isolated FTS5/vector hybrid indexing and CPU fallback.
- **Sanitized MCP & Web boundaries**: The 61st canonical MCP tool `cve_lookup` (`src/mcp/cve_tools.ts`) passes all returned descriptions and references through fail-closed sanitization before reaching `@akatsuki` or any client. Web endpoints under `/api/v1/cve/*` (`packages/adapters/src/http/web/controllers/cve_controller.ts`) require authenticated loopback sessions, and all mutating `POST /api/v1/cve/indexer/{sync,rebuild,retry}` routes enforce CSRF protection and the 1 MiB body limit.



