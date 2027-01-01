# 🍃 Konoha QA Testing & Verification SOPs (v2.2.45)

Operational runbook and testing matrix for verifying Konoha `v2.2.45` TypeScript core & CLI (`src/`, `bin/`), `@konoha/contracts` port compliance, fail-closed cross-client credential redaction & session quarantine (`#105`), additive schema `v13` Native CVE Intelligence (`#102`), README repositioning (`#106`), Yarn Classic v1 / Berry v2+ upgrade root verification (`#98`), neutral local doc heuristic scanning (`#99`), Post-Quantum TLS/session/vault readiness, autonomous pentester and plan-only user-PQC Blue-Team skill parity (`#93`/`#94`/`#100`/`#101`), Gate 1 unmarked-`PLAN.md` diagnostic/outline handling, Svelte 5 / SvelteKit 3 Web Console (`apps/web/`, including `/vault` and `/cve`), LangGraph/HITL pickers, code intelligence, hybrid memory/retrieval, ONNX compute fallback, Draw.io diagrams, and animated WebP assets.

---

## ▶️ Fast Static & Local Verification Gates

| Check | Command | Scope |
|---|---|---|
| **Typecheck** | `rtk pnpm typecheck` | All TypeScript configs (`noEmit`). |
| **Workspace & CLI Build** | `rtk pnpm build:ts` | Builds workspace packages, `src/` -> `dist/src/`, and `bin/` -> `dist/bin/`, then verifies runtime bundle import containment without leaving legacy `.js` shims. |
| **Layer Boundaries** | `rtk pnpm check:layers` | Validates `.ts` package and domain imports (`scripts/check_layers.ts --enforce`). |
| **Web UI Check** | `rtk pnpm --dir apps/web run check` | SvelteKit sync plus `svelte-check --threshold error`. |
| **Static Lint** | `rtk node scripts/lint.ts` | Checks `.ts`/`.js`/`.py`/`.svelte` line limits (700 max). |
| **Aislop** | `AISLOP_NO_HISTORY=1 rtk npx aislop scan --changes` | Target score 100/100 Healthy with 0 issues across changed files. |
| **Version Sync** | `rtk node scripts/bump_version.ts --check` | Matches all 27 managed files, discovered active claims, and all 36 tracked `.webp` assets (`scripts/lib/rendered_assets_manifest.json`) against `package.json`. |

---

## 🐳 Mandatory Cross-Platform Sandbox Matrix

| Gate | Command | Scope |
|---|---|---|
| **1. Linux — Debian container sandbox (mandatory)** | `pnpm test:sandbox` (or `pnpm test:sandbox -- --shard=I/N`) | Builds `konoha-sandbox:local` (Debian Bookworm) and runs install, lint, full suite, and fresh-install smoke inside it without touching host `HOME` or `~/.konoha`. |
| **1b. Linux — Ubuntu `act` CI workflow** | `pnpm ci:act` / `pnpm ci:act:shard` | `act` against `.github/workflows/cross-platform.yml` (`ubuntu-latest` → `catthehacker/ubuntu:act-latest`). |
| **2. Windows — Local `dockur/windows` QEMU VM** | `docker/windows-vm/oem/run-ci.cmd [-Shard I/N]` / `retest.cmd` | Drives `scripts/windows-ci.ps1` inside the Windows 11 guest (`docker/windows-vm/compose.yml`) in one pass by default. |
| **3. macOS — Apple `container` sandbox + native CI** | `KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox [-- --shard=I/N]` | Clean-room container pass plus native `macos-latest` CI for `/var` → `/private/var`, APFS, and `.dmg` checks (`docs/CI.md`). |
| **Full suite directly on host** | refused by default | `tests/run_all.ts` exits 1 before discovery unless `KONOHA_SANDBOX_CONTAINER=1` or `CI=true` is set (`tests/test_sandbox_guard.ts`, `tests/test_runner_isolation.ts`). Single test files run directly via `rtk node tests/test_<name>.ts`. |

---

## 🧪 Core QA Verification Matrix (`v2.2.45`)

| Verification Target | Command | Expected Pass Criteria |
|---|---|---|
| **Version Consistency** | `rtk node tests/test_version_consistency.ts` | 27/27 managed repository targets + discovered active claims + 36 rendered `.webp` assets + security compliance report synchronized at `v2.2.45`. |
| **Contracts & Layer Rules** | `rtk node tests/test_contracts_ports.ts` & `test_check_layers.ts` | Zero-runtime `@konoha/contracts` ports satisfied; 0 ADR-0001 layer violations. |
| **Pure TS Guard & Tarball CLI** | `rtk node tests/test_zero_legacy_js_guard.ts` & `test_tarball_package_cli.ts` | Zero legacy `.js` shims in `src/`/`bin/`/`scripts/`/`tests/`; unpacked tarball runs from unified `dist/bin/cli.js` + `dist/src/`; `pnpm` v11+ root discovery & stale manifest cleanup pass. |
| **HITL Picker & Compaction** | `rtk node tests/test_hitl_picker_binding.ts`, `test_hitl_compaction_and_todos.ts`, `test_mcp_sannin_transport.ts` | OMP-style Antigravity `ask_question` preview, byte-exact `plan.md` preservation, signed Web Picker `:1405`, and strict byte-shrinking compaction pass. |
| **UI Service & Lifecycle** | `rtk node tests/test_ui_manual_only.ts`, `test_ui_cross_platform_lifecycle.ts`, `test_gpu_telemetry_async.ts` | `ui start`/`build` manual-only invariants, stale `ui daemon` service-unit repair, and non-blocking GPU telemetry pass. |
| **Compact `use_skills` & Discipline Skills** | `rtk node tests/test_use_skills_compact.ts` | 5-skill bundle `<= 6,400 bytes`, all 6 execution specialists retain `i-have-adhd`, all 8 retain `antislop*`. |
| **Parallel Subagents & Spawn Contracts** | `rtk node tests/test_langgraph_parallel_and_konoha.ts` & `test_spawn_harness_contracts.ts` | All 8 specialists spawn across 8 clients, `@sannin` router-only, parallel worktrees & Windows `.cmd`/POSIX spawn paths pass. |
| **Agent Deploy & OMP Isolation** | `rtk node tests/test_deploy_safety.ts` & `test_omp_manager.ts` | Contract-managed agents upgrade cleanly; temp `HOME` never touches repo `.omp/`. |
| **Real-Time Idle `@advisor`** | `rtk node tests/test_advisor_realtime_monitor.ts` | `0 tokens` when idle (`IDLE_OK`), `<= 8,192 tokens` cap, `INTERRUPT_CORRECTION` on drift/breach. |
| **Maintenance Skill & Parity** | `rtk node tests/test_maintenance_skill_contract.ts`, `test_dev_skill_routing.ts`, `test_skill_retrieval.ts`, `test_archetype_skill_budgets.ts`, `test_client_skills_sync.ts`, `test_skill_language_policy.ts`, `test_upstream_skills_manifest.ts` | `konoha-maintenance` resolves via repo root, excluded from `src/templates/skills` and `.agents/skills`, 41 numbered invariants + mandatory `P0`–`P3` bug triage (`references/triage.md`, Issue #66) intact, byte/pointer budgets verified, `.agents/skills` & `packages/skills` byte-identical to templates, `729`-file skill corpus & `36` tracked upstream manifest sources (`80` files) pass offline check. |
| **Fail-Closed Redaction & Native CVE (#105/#102)** | `rtk node tests/test_issue_105_redaction_core.ts`, `test_issue_105_cross_client_hooks.ts`, `test_issue_102_cve_core.ts`, `test_issue_102_cve_surfaces.ts`, `test_schema_traceability.ts` | Shared fail-closed sanitizer, session quarantine latch, `konoha leak-check`, 8-harness PostToolUse hooks & capability matrix (`Cursor` `mcp_only`, `Command Code` `advisory_only`), additive schema `v13` (`71` base / `50` declared tables), 5-source ingestion, isolated hybrid indexer with CPU fallback, `konoha cve`, sanitized 61st MCP tool `cve_lookup`, and authenticated `/api/v1/cve/*` + `/cve` Web UI pass. |
| **Post-Quantum, Extended Pentest, Yarn & Doc Scanner (#90/#93/#94/#98/#99/#100/#101)** | `rtk node tests/test_post_quantum_readiness.ts`, `test_blue_team_v2_2_43_skills.ts`, `test_pqc_plan_only_skill.ts`, `test_extended_pentest_harnesses_v2_2_44.ts`, `test_upgrade_yarn_global_root.ts`, `test_docs_ai_detector.ts` | TLS 1.3 `X25519MLKEM768` preference + `hybrid_pq`/`classical_fallback`, 256-bit tokens + Vault v3 compat, 5 dossiers + 6-stage lifecycle + `post_forensic_gate.ts`, plan-only user PQC skill (`#101`), 25-watchlist extended research (`#100`), Yarn v1/Berry root/cache & PM-scoped verification (`#98`), neutral doc scanner (`#99`, 20/20 checks). |
| **ONNX Compute & Memory Hardening** | `rtk node tests/test_onnx_compute_install.ts` & `test_memory_retrieval_hardening.ts` | CUDA 12+ / CPU fallback env & upgrade retries, FTS5 `rowid` joins, hybrid recall, live MiniLM rerank, U-curve ordering, and atomic tool-call compaction pass. |
| **Docs, Manual, Diagrams & WebP** | `rtk node tests/test_docs_currency_and_ai_detector.ts`, `test_scope_doc_sync.ts`, `test_docs_freshness_and_index.ts`, `test_manual_book.ts`, `test_diagram_sync.ts`, `test_all_assets_webp.ts` | 61 canonical tools matched, `SCOPE.md` (`447` discovered / `430` executed suites per `tests/run_all.ts`, `526` tracked `.ts` files in `tests/`, `28` cross-domain edges), zero broken links, `MANUAL.pdf` newer than `MANUAL.md`, 0 Draw.io collisions across 21+20 pages, 36 tracked animated `.webp` assets (+ `konoha_logo_kyubi.webp` = 37 `.webp` files on disk). |
| **Konoha Goals & Latency Guardrails** | `rtk node scripts/measure_context_budget.ts --check` & `rtk node tests/test_konoha_goals_guardrails.ts` | Manifest `<= 33,000 B` (`32,550 B` / `7,295` `cl100k_base` tok across `61` tools, `<= 7,600` cap), compact Gate 1 above `300` chars across 8 clients, zero duplicate Antigravity/Codex rule mirrors, `@konoha/domain` barrel and `vector_pipeline.js` absent from `read_file_head` `require.cache`, warm dispatch `< 15 ms`, cognitive/timeout/Vault invariants intact. |
| **Playwright Web UI E2E** | `rtk pnpm test:e2e` (excluding `yamanaka_3d_studio.spec.ts`) | All non-Yamanaka SvelteKit E2E specs pass against live `web_server.ts` / `apps/web/build`. |

---

## 📐 Draw.io Zero-Collision Rule & Sync SOP

When editing `docs/diagrams/konoha-architecture.drawio` or `docs/diagrams/konoha-infrastructure-architecture.drawio`:
1. **Never alter existing `mxGeometry` coordinates** unless doing a dedicated layout refactor.
2. Edit the `value="..."` attribute of existing cells in-place to keep 0 geometric collisions.
3. Every cell MUST have a globally unique `id="..."`.
4. Validate immediately with `rtk node tests/test_diagram_sync.ts`.
