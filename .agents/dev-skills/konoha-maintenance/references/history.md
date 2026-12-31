# 🍃 Konoha Change History That Constrains Maintenance (v2.2.17 → v2.2.45)

Read this before "fixing" the install, migrate, or upgrade path. Each row already shipped as a bug once.

| Trap | Do not | Guard |
|---|---|---|
| Schema/version conflation | Derive `user_version` from the app version | `packages/kernel/src/db_schema.ts` is the only writer (`CURRENT_SCHEMA_VERSION = 13`); `konoha doctor` prints `schema 13, app <version>` |
| Shelling out to migration | `spawnSync(process.execPath, [...migrate.js...])` and trust `status === 0` | in-process `runMigration()`, `tests/test_install_migrate.ts` |
| Silent budget truncation | Cap the embedding pass below the caller's timeout | `migrate_time_budget_seconds` 1800 / `install_build_migrate_timeout_ms` 1800000 |
| `konoha embed` as a recovery hint | Recommend it for partial coverage | it implies `--rebuild-embeddings` → `DELETE FROM skill_chunks` then re-embeds everything (`packages/kernel/src/vector_search.ts`). Recovery is `konoha migrate` |
| Shorter cyber-pack dir list | Hardcode client skill dirs | deduped union of `DEFAULT_SKILLS_DIRS` + `getGlobalHarnessSkillTargets()` |
| Flat runtime mirror | `require('../bin/lib/...')` from a `src/` module | `packages/kernel/src/config_access.ts` |
| Transitive `image-size` CVE | Trust a patch to hold forever | retired with `pptxgenjs`; the native OOXML writers use no image parser (`tests/test_native_ooxml_writers.ts`) |
| Patched dependency, unpatched consumer | Assume `pnpm-workspace.yaml#patchedDependencies` reaches users | `bundleDependencies` is empty (`gpt-tokenizer` replaced by `js-tiktoken@1.0.21`, `cfb` retired in `v2.2.27`); `playwright-core` `.ps1` sanitized via `scripts/install.{sh,ps1}`, `src/deploy_installer.ts`, `bin/cli.ts`, and `bin/commands/upgrade.ts` (`tests/test_package_tarball_files.ts`, `tests/test_published_tarball_parity.ts`) |
| Install-script shim | Add `postinstall` back | zero install lifecycle scripts in `package.json`; `tests/test_dependency_posture.ts`, `tests/test_global_install.ts` |
| PATH-blind upgrade report | Compare the package root with itself | `bin/lib/upgrade_verify.ts` |
| Doc-level pins | Let docs drift from code | `PROMPT_CEILING_BYTES` (`src/mcp/memory_subagent_runner.ts`), `tests/test_workflow_advisor_loop.ts` |
| Over-claiming the token ceiling | Quote 8192 as the harness budget | `token_guard.ts` bounds Konoha's internal LangGraph payload only |
| Cyber-pack residue survives upgrade | Leave legacy rows/copies behind | `purgeLegacyResidue` runs from `src/migrate.ts`; `tests/test_cyber_pack_surface.ts` |
| Stdin EOF as the only MCP exit | Rely on `readline` `close` to end a stdio server | `startStdioOrphanGuard` (`ppid === 1` poll) + `mcp_stdio_idle_timeout_ms`; `tests/test_mcp_orphan_guard.ts` |
| "Already started" treated as current | Report success when a UI listener already holds the port | `konoha ui start` exits 1 with `already running`; `tests/test_ui_manual_only.ts` |
| Missing workspace package in the runtime mirror | Hardcode the mirror list | `resolveWorkspaceMirrorTargets()` in `src/deploy_installer.ts`; `tests/test_runtime_bundle_isolation.ts` |
| Custom model cache or downloader | Reintroduce a bespoke Konoha model cache directory | `@huggingface/transformers` owns model loading and native `FileCache` (`HF_HOME`); `tests/test_bundled_models.test.ts` |
| Full `setupSchema` in hot paths | Call `db.setupSchema(conn)` inside repeated API handlers/loops | Use `db.ensureSchema(conn)` for runtime fast-path |
| `new Function` in an emitted payload | Compile a guardrail checker with `new Function(source)()` | embed it verbatim as a function expression; `tests/test_no_dynamic_execution.ts` |
| Caret on a patched or bundled dep | Let `^1.21.0` resolve to unpatched bytes | exact pins + `--frozen-lockfile` in `publish.yml`; `tests/test_dependency_posture.ts` |
| Reaching for a library instead of the format | Add `pptxgenjs`/`xlsx-populate` back for one helper | the native writers in `packages/domain/src/workflow/tokubetsu-scribe/ooxml_*.ts`; `tests/test_native_ooxml_writers.ts` |
| Shipping a browser build | Let a library `dist/*.bundle.js` ship in the tarball | no deck/workbook library is bundled; checked on the packed tree (`tests/test_package_tarball_files.ts`) |
| `addImage({ path })` | Pass a filesystem path or URL into the writer | `addInlineImage(slide, buffer)` (`doc_engine_presentation.ts`) is the only call site; the native writer accepts PNG data URIs only |
| Suppressing a Socket alert as a "fix" | Add `usesEval: false` or ignore `pnpm-lock.yaml` / `patches/**` | remove the sink instead; `tests/test_dependency_audit.ts` |
| Splicing only the first contract block | Replace only the first `KONOHA-CONTRACT-START`…`END` span | `buildManagedContract` strips **every** span first; `tests/test_omp_manager.ts` |
| Procedure in per-turn addendum | Put scaffolding commands in `buildOmpWorkflowAddendum` | `tests/test_lightweight_contracts.ts` (`≤ 4200 B`) |
| Writing to `~/.omp/AGENTS.md` | Treat it as OMP's user context file | native path is `~/.omp/agent/AGENTS.md` |
| Quoting cache-hit rate from `tool_calls` | Read NULL token columns as recorded cache hits | measure payload bytes via `src/tools_savings_logger.ts` |
| Narrowing agent-file ownership to frontmatter | Detect Konoha-owned agents by `generated_by: konoha` alone | `packages/domain/src/agent_file_safety.ts`, `tests/test_deploy_safety.ts` |
| Auto-detecting project from `cwd` under temp `HOME` | Let `ensureOmpSetup` write `cwd/.omp/mcp.json` | compare against `os.userInfo().homedir`, never `process.env.HOME` (`src/omp_manager.ts`) |
| Prompting from inside a hook | Make `PreToolUse` wait for `/dev/tty` | hooks stay fail-closed; interactive `--hitl` runs in `scripts/konoha_project_mcp_guard.ts` |
| Root `package.json#overrides` in published manifest | Mirror unrelated pnpm workspace overrides into root `package.json#overrides` | On `feat/v2.2.41` (Option A), root `package.json#overrides` restores solely `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` to close the un-overridden npm lockfile chain; all other workspace overrides stay exclusively in `pnpm-workspace.yaml#overrides` (`npm` and `pnpm` ignore published `overrides` for downstream consumers; `tests/test_dependency_posture.ts`, `tests/test_pnpm_config_migration.ts`) |

---

## v2.2.25: Installer Mirror, Supply Chain & Release Bump

- `src/deploy_installer.ts` walks `src/` with a denylist instead of a 7-entry allowlist (`tests/test_runtime_mirror_requires.ts`) and uses EPERM-safe zero-symlink directory copy via `syncRuntimeSubdirectories` (`tests/test_mirror_surface.ts`).
- `scripts/bump_version.ts --check` requires `docs/MANUAL.md` table rows (`tests/test_manual_book.ts`).
- `@napi-rs/canvas` and `gifenc` belong in root `dependencies` (`tests/test_manifest_invariants.ts`).

---

## v2.2.26: TypeScript Layers, Tarball CLI, GPU Telemetry, HITL `plan.md` & Service Repair

| Trap | Cause | Guard |
|---|---|---|
| False layer inversions across shims | `audit_src_boundaries.ts` scanned compiled `.js` shims and `import type` lines | Scan canonical `.ts` sources (`scripts/check_layers.ts --enforce`), keep `pnpm check:layers` at 0 violations (`tests/test_check_layers.ts`) |
| Packed CLI crashed with `MODULE_NOT_FOUND` on `../../src/...` | `npm`/`pnpm pack` omits dev symlinks while compiled `dist/bin/**/*.js` kept `bin/` depths; `bin/` modules also assumed `__dirname/..` == root | Unified Pure TS compilation into `dist/src/` + `dist/bin/` (`package.json#bin.konoha = "dist/bin/cli.js"`); use `PROJECT_ROOT`/`BIN_DIR`/`requireSrcModule` (`bin/lib/paths.ts`); `tests/test_tarball_package_cli.ts` |
| `konoha upgrade` missed `pnpm` v11+ installs & loaded stale manifests | `locateGlobalPackageRoot` skipped hashed global dirs, and stale `dist/mcp_tool_manifest.json` (`60`) shadowed `src/mcp_tool_manifest.json` (`58`) | `expandGlobalPackageRoots` + `pruneStaleDistArtifacts` (`bin/lib/upgrade_verify.ts`), prune deprecated schemas in `antigravity_manager.ts`/`codex_manager.ts`, drop `semble` in `common.ts`/`omp_manager.ts`; `tests/test_tarball_package_cli.ts` |
| Web UI `/api/v1/system/metrics` stalled Playwright >5s | Synchronous `spawnSync('nvidia-smi')` froze Node's HTTP event loop during heavy WebGL rendering | Non-blocking `getGpuTelemetryAsync` (`execFile` + deduplication + SWR cache) pre-warmed in `src/web_server.ts`; `tests/test_gpu_telemetry_async.ts` |
| Gate 1 re-render dropped `plan.md` / stripped newline | Re-renderers passed short `status.plan` stubs and `buildGate1Prompt` called `writePlanArtifact` with `.trim()`med text even when `source === 'plan.md'` | Pass `undefined` from re-renderers so `plan.md` outranks stubs; skip `writePlanArtifact` when `resolved.source === 'plan.md'`; `tests/test_hitl_picker_binding.ts`, `tests/test_hitl_compaction_and_todos.ts` |
| `konoha-ui.service` crash-looped on `ui daemon` | Old systemd unit ran retired `ui daemon` and `ui_service.ts` resolved `cli.js` from `__dirname` (`dist/bin/cli.js`) | Resolve `BIN_DIR/cli.js` in `bin/lib/ui_service.ts` and repair broken existing units (`ui daemon` → `ui start`) in `bin/commands/doctor_services.ts`; `tests/test_ui_cross_platform_lifecycle.ts` |

---

## v2.2.27 to v2.2.28: Native OOXML, Open-Harness Spawning, Chunin Research & External Skill Import

| Area | Constraint | Guard |
|---|---|---|
| Derived runtime mirrors & `dist/bin` isolation | Never hardcode the mirror list; never allow `dist/bin` requires outside `dist/` | `resolveWorkspaceMirrorTargets()` (`src/deploy_installer.ts`), `assertRuntimeImportsSelfContained()`, `tests/test_runtime_bundle_isolation.ts` |
| Uniform 8-client open-harness spawn | Derive `OPEN_HARNESS_CLIENTS` from `HARNESS_BINARIES`; never reintroduce Antigravity vs non-Antigravity splits | `src/mcp/subagent_spawner_harness.ts`, `tests/test_uniform_harness_subagent_spawn.ts` |
| Chunin deep research (`includeReport`) | Live MCP `chunin` still routes via `runNodeSkillTool`; do not claim MCP exposure until wired | `src/mcp/chunin_research_loop.ts`, `tests/test_chunin_deep_research_report.ts` |
| External skill import & Yamanaka handoff | Normalize & Guardian-scan in staging before active install; keep `test_yamanaka_*` withheld via `UNRELEASED_PREFIXES` | `src/workflow/skill_import_installer.ts`, `tests/test_external_skill_install.ts`, `src/mcp/three_asset/asset_handoff.ts` |

---

## v2.2.29 to v2.2.30: Interactive Harness Enforcement & Self-Upgrade Isolation

| Trap | Cause | Guard |
|---|---|---|
| Interactive `/konoha` bypass & premature `Stop` | Client hooks checked only child env vars and lacked parent `spawn_pending` write locks and `Stop`/`session_stop`/`agent_before_settle` Gate 2 guards | `packages/domain/src/workflow/sannin-orchestrator/active_sessions.ts`, `src/{pi_blocker_template,omp_blocker_template,opencode_plugin_template}.ts`, `tests/test_ownership_and_hook_scoping.ts` |
| `konoha upgrade --yes` failed in user workspaces or fresh releases | Global `pnpm`/`npm` inherited caller `cwd`/`INIT_CWD`/`npm_config_local_prefix` (hitting project `engines`/`.npmrc`), hit package-manager `min-release-age` cooldowns, retried wrong PMs first, or accepted unvalidated `.tar.gz`/URL inputs | `bin/lib/upgrade_pm.ts` (`resolveNeutralPmCwd`, `buildPmSpawnEnv`, `detectOwningPackageManager`, `buildRegistryTarballUrl`), `bin/lib/upgrade_registry.ts`, `bin/commands/upgrade.ts`, `tests/test_upgrade_failure_reporting.ts` |

---

## v2.2.31: Telegram Two-Way Boot Recovery, LangChain Specialist Chains, Planner Guard & Headless Forma Yamanaka

| Trap | Cause | Guard |
|---|---|---|
| Post-v2.2.26 Telegram two-way silence & immediate CLI worker exit | Phase 5 extraction dropped `web_server.ts` boot-time `startPoller()` / `queueWorker` / `telegram/notifier` wiring; `worker.ts` unref'd the CLI timer and hardcoded `agy`; `setTelegramEnabled` ran `UPDATE` without upsert; `hitl:custom:<taskId>` replies fell through to `/run` | `packages/adapters/src/http/web_server.ts` (`startTelegramBackgroundRuntime`), `packages/adapters/src/telegram/{config,poller,poller_gates}.ts`, `packages/domain/src/queue/worker.ts` (`resolveClientCliInvocation`), `bin/commands/{queue,telegram}.ts`, `tests/test_telegram_integration.ts` |
| Stale workspace `PLAN.md` hijacking & stubbed specialist chains | `gate1_plan_compiler.ts` ingested unrelated workspace `PLAN.md` unconditionally, `applyGate1RefinementToStatus` kept stale `status.plan`, and specialist graphs lacked `@langchain/core` `RunnableSequence` execution | `src/mcp/gate1_plan_compiler.ts` (`workspacePlanMatchesPrompt`, `extractPromptRequirementClauses`), `src/mcp/gate1_refinement_router.ts`, `src/mcp/langgraph/agent_chains.ts`, `src/mcp/workflow_sannin_routing.ts`, `tests/test_agent_langgraph_workflows.ts` |
| Blender coupling in Yamanaka & SQLite CHECK constraint drift | Legacy `nodeRefineBlender` blocked headless 3D/2D workflows while upgraded user SQLite DBs kept legacy CHECK enums | Replaced with headless Forma 3D `nodeRefineForma` (`src/workflow/yamanaka/graph.ts`), pure-script 4-mode `creative_studio.ts`, legacy CHECK-compatible storage mapping in `db_3d_schema.ts` / `db_3d_promotion.ts`, HTTP 410 retirement of `/api/v1/3d/setup/blender/*`, `tests/test_yamanaka_forma_pipeline.ts`, `tests/test_yamanaka_web_api.ts` |

---

## v2.2.32: ONNX Compute Auto-Detection (Issue #62) & Hardened Hybrid Memory/Retrieval

| Trap | Cause | Guard |
|---|---|---|
| `onnxruntime-node` postinstall failed on CPU-only Linux x64 hosts | Transitive `onnxruntime-node` postinstall downloaded NuGet CUDA binaries by default and reset/failed without NVIDIA CUDA 12+; `konoha-mcp` must keep zero install hooks (`tests/test_global_install.ts`) | `packages/kernel/src/onnx_compute.ts` (`detectCudaCapability`, `applyOnnxComputeInstallEnv`, `forceOnnxCpuInstallEnv`, `isOnnxCudaPostinstallError`), automatic CPU fallback retries in `bin/lib/upgrade_pm.ts` & `src/deploy_installer.ts`, `scripts/install.{sh,ps1}`, `bin/commands/doctor_runtime.ts`, `tests/test_onnx_compute_install.ts` |
| Broken FTS5 recall, no-op cross-encoder rerank & lost-in-the-middle memory drift | Inverted `WHERE`/`MATCH ?` placeholders & non-`rowid` FTS join broke agent-scoped & hyphenated `tokubetsu-jonin` recall; `rerank()` omitted `index`; `recallAsync()` never scanned `persona_memories.embedding`; `compactConversationHistory()` could split `assistant(tool_calls)`/`tool` pairs | `packages/domain/src/memory_brain.ts`, `packages/domain/src/memory_brain_semantic.ts`, `packages/kernel/src/vector_pipeline.ts`, `packages/domain/src/persona_memory_soul.ts` (`orderForZeroLostInTheMiddle`), `packages/adapters/src/bridge/request_budget.ts`, `tests/test_memory_retrieval_hardening.ts` |

---

## v2.2.33: Zero-Leakage Credential Vault, Sannin Routing Precision, Hybrid Skill Ranking & Token Economy

| Trap | Cause | Guard |
|---|---|---|
| Plaintext secrets leaked into chat, argv, or child env | Agents tried reading `.env*`/keys directly, CLI accepted secret flags, or child env inherited `AWS_*`/`KUBECONFIG`/`SSH_AUTH_SOCK` | Always-on 8-client Tier A secret perimeter, `AES-256-GCM` `enc:v3` AAD storage, pre-decryption policy & SSRF guard, allowlist-only child env, ephemeral zero-wipe injector, 7-gate `--reveal` lock, live-session-strict `/api/v1/vault/*`, `konoha vault run`, `tests/test_vault_*.ts`, `docs/VAULT-GUIDE.md` |
| `@tokubetsu-jonin` / `i-have-adhd` crowded out routing & skill retrieval | Duplicate `agents.yaml` keywords + hard `type = 'skill'` hoisting in `vector_search.ts` & `skills_search.ts` pushed generic discipline skills over `type = 'reference'` domain matches | Deduplicated keyword scoring + engineering mutation precedence (`workflow_sannin_routing.ts`, `gate1_plan_compiler.ts`), stop-word + coverage + hyphenated-slug hybrid ranking (`vector_fts.ts`, `skills_search.ts`), `tests/test_sannin_router.ts`, `tests/test_skill_retrieval.ts` |
| Every-turn hook spam, KV cache bust & bloated Gate/Contract envelopes | Re-injecting `REMINDER`/`SELF_NUDGE`, mutating `systemPrompt`, `!isContract` truncation bypass (`23 KB`), and duplicate `plan`/checklist copies burned context on turns 2..N | One-shot Turn-1 reminders (`active_sessions.ts`, `workflow_hook_snippet.ts`, `prompt_hook.ts`), static `systemPrompt` across OpenCode/OMP/Pi, `4.5 KB` `konoha/contract` digest + `full: true`, compacted Gate 1/2 & `spawn_pending`, `tests/test_token_envelope_budget.ts`, `tests/test_hook_token_budget.ts` |

---

## v2.2.34: Code Intelligence Repository Isolation (Issue #65) & `anbu-skill` Template Hardening

| Trap | Cause | Guard |
|---|---|---|
| Unscoped `code_*` queries bled across repositories & collapsed identical relative paths | `code_search`, `code_symbol`, `code_context`, `code_impact`, and `code_related` omitted `root`/`root_hash`, `findSymbol` collapsed distinct roots with identical `rel_path`, `impact()` BFS crossed repo boundaries, and async LSP enrichment resolved against the first root | Propagate `root` / `root_hash` across all 5 read/impact tools, count ambiguity across distinct `file_id` / `${root_hash}:${rel_path}`, filter `impact()` `FrontierTarget` + `visited`/`seenSites` by `root_hash`, anchor `_resolveRootForLsp` (`_resolveAnchoredRootPath`), `tests/test_code_intel_isolation.ts` |
| `anbu-skill` triggered `agent-trust-hub` critical checks | `production_readiness_scanner.py` used `shell=True`, references had conflicting external author links, and `ai-prompt-engineering-expert.md` included unescaped injection delimiters | Enforce `shell=False` argument lists, remove external author URLs, sanitize prompt-injection fixtures, `scripts/audit_skill_privileged_patterns.ts` |

---

## v2.2.35: Mandatory Severity-Based Bug Triage in Konoha Maintenance (Issue #66)

| Trap | Cause | Guard |
|---|---|---|
| Unclassified, speculative, or scope-creeping bug fixes during QA/CI | Defect notes lacked uniform `P0` to `P3` / `Needs Investigation` labels, omitted reproduction/log evidence, or triggered opportunistic refactors and gate weakening | `.agents/dev-skills/konoha-maintenance/SKILL.md` + `references/triage.md` enforce mandatory `P0` to `P3` / `Needs Investigation` triage, 7 required evidence fields, surgical scope control, active `P0`/`P1` blocking, out-of-band escalation for unrelated `P0`/`P1`, backlog tracking for `P2`/`P3`, and post-fix regression reruns (`tests/test_maintenance_skill_contract.ts`) |

---

## v2.2.36: Deterministic Gate 1 `PLAN.md` Ownership, AST Source Boundaries & Socket Audit (Issues #67 & #70)

| Trap | Cause | Guard |
|---|---|---|
| Stale `PLAN.md` from a prior task or session hijacked a new Gate 1 prompt (any repo or language) | `ensureCompiledGate1Plan` used lexical overlap heuristics on unmarked `PLAN.md`; `resolveGate1Plan` and `todoNode` fell back to any workspace `PLAN.md`; managed headers omitted a prompt hash; `buildGate1Prompt` linked unmarked `PLAN.md` as `workspace_plan_path` | Deterministic ownership via `computePromptHash` + `isWorkspacePlanOwnedByTask` (`Task ID` + `Prompt Hash` SHA-256) in `src/mcp/workspace_plan.ts`, enforced in `gate1_plan_compiler.ts`, `gate_payload.ts`, `workflow_gates.ts`, and `langgraph/nodes/todo.ts` (`tests/test_gate1_workspace_plan_md.ts`) |
| Workspace manifest-only `check_layers` missed relative cross-package imports bypassing `package.json` | `scripts/check_layers.ts` checked legacy `src/` + declared manifest deps only, never walking `packages/*/src/**` or `apps/*/src/**` source ASTs; full `--json` edge dumps also risked pipe truncation | `scripts/check_workspace_source_boundaries.ts` (TypeScript compiler API) + `scripts/workspace_source_exceptions.ts` (35 exact-expression exceptions, zero wildcards) + compact CLI `--json` (`tests/test_workspace_source_boundaries.ts`, `tests/test_check_layers.ts`) |
| Unverified attribution of Socket score deltas and silent pnpm-vs-npm patch gap | `pnpm-workspace.yaml` holds `72` overrides, `allowBuilds`, and `3` `patchedDependencies` (`gpt-tokenizer`, `picomatch` CVE-2026-112366, `playwright-core`) that `npm install -g` ignores (superseded in `v2.2.40`: `gpt-tokenizer` was retired in favor of `js-tiktoken@1.0.21`, leaving `2` `patchedDependencies`: `picomatch@4.0.7` and `playwright-core@1.64.1`); unauthenticated `socket.dev` queries return Cloudflare HTTP 403 | `docs/SecurityCompliance/socket_investigation_2.2.35_2026-12-15.md` records byte-level tarball parity, pnpm-vs-npm exposure, and HTTP 403 limits without speculative policy edits |

---

## v2.2.42: Post-Quantum Cryptography Readiness (Issue #90) & Autonomous Pentester Blue-Team Defense (Issue #91)

| Trap | Cause | Guard |
|---|---|---|
| Claiming hybrid post-quantum TLS when OpenSSL/peer falls back to classical ECDHE | Reporting `hybrid_pq` solely from requested `ecdhCurve` without inspecting negotiated socket / runtime capability | `packages/kernel/src/tls_post_quantum.ts` prefers TLS 1.3 `X25519MLKEM768` across 6 outbound HTTPS/HTTP2 paths (`network_guard.ts`, `webhook_manager.ts`, `vault/http_injector.ts`, `bridge/request_retry.ts`, `bridge/sidecar/rpc.ts`, `skill_manager.ts`) and classifies `hybrid_pq` vs `classical_fallback` honestly (`tests/test_post_quantum_readiness.ts`) |
| Breaking existing persisted 128-bit `~/.konoha/web_token` files during 256-bit token upgrade | Rejecting `32`-char hex tokens when upgrading token generation to `32` bytes (`64` hex chars) | `packages/kernel/src/session_token.ts` (`TOKEN_FILE_NAME = 'web_token'`) mints 256-bit hex tokens while `packages/adapters/src/http/web/api_auth.ts` and `packages/adapters/src/http/web/controllers/common.ts` validate both persisted 128-bit and new 256-bit hex tokens via length-checked `crypto.timingSafeEqual` (`tests/test_post_quantum_readiness.ts`) |
| Importing or copying AGPL-3.0 / offensive autonomous pentester code into Konoha skills | Pulling prompts, scripts, or attack templates from Strix, ARTEX, Shannon, PentestGPT, or PentAGI into `akatsuki-skill` | All 5 projects stay strictly `reference-only` (`scripts/upstream_skills_manifest.json`, `16` tracked entries, full commit SHAs, zero copied code/prompts/text; AGPL-3.0 unbundled/unadapted), backing defensive-only Blue Team references in the `707`-file verified skill corpus (`tests/test_upstream_skills_manifest.ts`, `tests/test_skill_language_policy.ts`) |

---

## v2.2.43: Five-Project Blue-Team Dossiers, Post-Forensic Runtime Gate, User PQC Readiness & ASD-STE100 Docs (Issues #93, #94 & #95)

| Trap | Cause | Guard |
|---|---|---|
| Test-only TS imports breaking CI before `packages/*/dist` exists & test-only lifecycle checks | `tests/*.ts` using `import type ... from '@konoha/*'` resolves via `tsconfig.tests.json` (`erasableSyntaxOnly: true`) into `packages/*/src/` (`import = require(...)`), and keeping `REM-*`/`PEVD-*` transition checks only in tests leaves `runAkatsukiFinalGate` blind to stale scans | Never use ESM `import ... from '@konoha/*'` in `tests/*.ts` (use local interfaces + `require(...)`); enforce structured `REM-*`/`PEVD-*` freshness and operator apply order in `packages/domain/src/workflow/akatsuki/post_forensic_gate.ts`, wired into `blue_workflows.ts`, `review_gate.ts`, and `workflows.ts`, with procedural manual checks documented for unmodeled exports (`tests/test_blue_team_v2_2_43_skills.ts`) |
| Conflating Konoha's Issue #90 self-test with user-infrastructure PQC readiness | Treating `packages/kernel/src/tls_post_quantum.ts` (`X25519MLKEM768` outbound check) or configured cipher lists as proof of remote server/HSM PQC compliance | `pqc-infrastructure-readiness.md` enforces hard `#90` vs `#94` separation across 8 user layers, 4 risk domains, zero-secret collection, FIPS 203/204/205 migration guards, and strictly manual Stage 4 Heal (`tests/test_blue_team_v2_2_43_skills.ts` Groups C & D) |
| Stale version strings and fixture counts across non-flow WebP demos & `docs/MANUAL.pdf` | Running only flow WebP generators skipped `demo*.webp`/`testing.webp` and left old release dates and `.js` test names in `scripts/lib/data.json` | Track all `35` canonical `assets/*.webp` files in `scripts/lib/rendered_assets_manifest.json`, rebuild TS/Web + all 6 asset generators via `scripts/bump_version.ts`, and keep core user guides in plain ASD-STE100 English (`tests/test_version_consistency.ts`, `tests/test_all_assets_webp.ts`) |

---

## v2.2.44: Manual Reconciliation, Yarn Global Roots, Neutral Doc Scanner, Extended Pentest Watchlist, Plan-Only PQC & Gate 1 Diagnostic (Issues #97 to #101)

| Trap | Cause | Guard |
|---|---|---|
| Yarn v1 vs Berry v2+ root/cache errors during `konoha upgrade` | Calling `yarn global dir` on Berry v2+ or passing `--all` to Classic v1 `yarn cache clean` fails; post-upgrade verification picked the highest semver across PMs instead of the PM that ran the install | `bin/lib/upgrade_pm_roots.ts` probes `yarn global dir` on Classic v1 only, chooses `cache clean` (v1) vs `cache clean --all` (v2+), adds `YARN_GLOBAL_FOLDER`/`npm_config_global_folder` hints, and `pickGlobalPackageCandidate` prefers `installedPm` (`tests/test_upgrade_yarn_global_root.ts`) |
| Over-claiming authorship or ZeroGPT scores from local document heuristics | Emitting `HUMAN_WRITTEN` / ZeroGPT risk percentages implied external statistical verification | `docs_ai_detector.ts`, `bin/commands/detect.ts`, `doc_quality_gate.ts`, and `Detector.svelte` emit neutral labels (`NO_PATTERN_FLAGS`, `PATTERN_FLAGS_FOUND`, `REVIEW_REQUIRED`), `flagged_paragraph_ratio`, and separate `structure_findings` vs `writing_pattern_findings` (`tests/test_docs_ai_detector.ts`) |
| Treating PQC readiness skill as an execution workflow or duplicating baseline pentest dossiers | Allowing Heal/Post-Forensic steps inside `pqc-infrastructure-readiness.md` or mixing fork/lookalike repos (`AntiFox` vs `ARTEX`, `CyberStrikeAI` vs `CyberStrike`) | Issue #101 locks `pqc-infrastructure-readiness.md` strictly to plan-only (`tests/test_pqc_plan_only_skill.ts`); Issue #100 adds 20 dedicated `<slug>-defense.md` dossiers (`19` `verified`, `bugtraceai-defense.md` `source_limited`) plus 5 `#93` detached-clone re-audits (`36` sources / `80` files, `729` skill files, `39` Blue-Team refs, `ARTEX` `400` warn / `1,600` stop, `PentAGI` `7` `PROXY_URL` paths; `tests/test_extended_pentest_harnesses_v2_2_44.ts`) |
| Opaque unmarked `PLAN.md` rejection hiding Gate 1 preview outline | Users could not tell why Gate 1 skipped writing `PLAN.md`, and native-tool pickers dropped `#### Plan Summary` when `plan_path` existed | `src/mcp/workspace_plan.ts` emits bounded symlink/hardlink-safe first-heading and `.gitignore` hints (honoring `!PLAN.md`) plus explicit `contract.jsonl`-only notice; `src/mcp/hitl_picker.ts` keeps the compact outline when `workspace_plan_reason === 'unmarked_user_plan_exists'` (`tests/test_gate1_workspace_plan_md.ts`) |
| `docs/MANUAL.md` metadata and source-install drift across patch bumps | Only 3 header rows were managed in `bump_version.ts`, leaving `feat/v2.2.42` and `2.2.40` prose stale | Issue #97 reconciled intro scope, Section 2.6, Yarn upgrade prose, `detect-docs` row, and closing provenance to `v2.2.44` while preserving historical `2.2.20`/`2.2.32`/`2.2.40` evidence caveats |

---

## v2.2.45: Fail-Closed Cross-Client Redaction, Native CVE Intelligence, README Repositioning & Release Sync (Issues #105, #102, #106 & #104)

| Trap | Cause | Guard |
|---|---|---|
| Relying only on Vault exact-value scrubbing for non-vault tool results or claiming uniform native shell redaction on Cursor / Command Code | Vault `scrubExactSecrets` only knows stored vault secrets, while Cursor `postToolUse` supports `updated_mcp_tool_output` only (`mcp_only`) and Command Code `PostToolUse` is `advisory_only` | Shared fail-closed sanitizer (`packages/primitives/src/result_sanitizer*.ts`) + session quarantine latch (`packages/kernel/src/leak_latch.ts`) + `konoha leak-check` scrub all Konoha MCP/subagent/disk boundaries, and `packages/kernel/src/client_redaction_capabilities.ts` surfaces explicit unprotected-path warnings (`tests/test_issue_105_redaction_core.ts`, `tests/test_issue_105_cross_client_hooks.ts`) |
| Coupling CVE storage to skill/memory tables or bypassing MCP/Web sanitization | Mixing vulnerability feeds into `skills_fts` or exposing unauthenticated `/api/v1/cve/indexer/*` mutations risks index pollution and CSRF/prompt injection | Additive schema `v13` (`71` base / `50` declared tables including 10 isolated `cve_*` tables in `packages/kernel/src/cve_schema_ddl.ts`), 5-source ingestion (`cve_v5`, `nvd`, `cisa_kev`, `first_epss`, `osv`), isolated FTS5/vector hybrid indexer with CPU fallback, sanitized 61st MCP tool `cve_lookup`, and authenticated + CSRF-protected `/api/v1/cve/*` routes (`tests/test_issue_102_cve_core.ts`, `tests/test_issue_102_cve_surfaces.ts`, `tests/test_schema_traceability.ts`) |
| Leading `README.md` with security-only framing before product identity or leaving `60`-tool / `v12` pins stale | Prior README put Security & PQC ahead of orchestration and the 9-agent roster; adding `cve_lookup` moved canonical tool count `60 -> 61` across manifest, token budget gate, diagrams, and docs | Repositioned `README.md` into an 8-section general multi-agent MCP orchestrator IA (#106) and synced all 61-tool / v13 / 2.2.45 surfaces (`tests/test_tool_count_repo_wide_sync.ts`, `tests/test_token_budget_gate.ts`, `tests/test_scope_doc_sync.ts`, `tests/test_version_consistency.ts`) |
