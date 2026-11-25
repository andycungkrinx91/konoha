# 🍃 Konoha QA Testing & Verification SOPs (v2.2.26)

Operational runbook and testing matrix for verifying Konoha `v2.2.26` TypeScript core & CLI (`src/`, `bin/`), `@konoha/contracts` port compliance, Svelte 5 / SvelteKit 3 Web Console (`apps/web/`), LangGraph/HITL pickers, code intelligence, Draw.io diagrams, and animated WebP assets.

---

## ▶️ Fast Static & Local Verification Gates

| Check | Command | Scope |
|---|---|---|
| **TypeScript Typecheck** | `rtk pnpm typecheck` | Checks `packages/contracts/src/**/*.ts` and `packages/motion/src/**/*.ts` (`noEmit`). |
| **TypeScript Build + `dist/bin` Rewrite** | `rtk pnpm build:ts` | Compiles `src/` (`dist/`) and `bin/` (`dist/bin/`), links dev roots, and runs `scripts/mirror_bin_runtime.js` for symlink-free tarball resolution. |
| **ADR-0001 Layer Boundaries** | `rtk pnpm check:layers` | Runs `node scripts/check_layers.js --enforce` against `.ts` imports (`0` violating edges). |
| **SvelteKit / Svelte 5 Typecheck** | `rtk pnpm --dir apps/web run check` | Runs `svelte-kit sync && svelte-check --threshold error` across `apps/web/src/`. |
| **Static Lint & 700-Line Cap** | `rtk node scripts/lint.js` | Validates `.ts`, `.js`, `.py`, and `.svelte` files in `bin/`, `src/`, `tests/`, `scripts/`, `apps/web/src/` (`0` errors, `0` warnings). |
| **Zero-AI-Slop Scoped Scan** | `rtk npx aislop scan --changes` | Must score **100 / 100 Healthy** (`0` issues) on changed files. |
| **Version Synchronization** | `rtk node scripts/bump_version.js --check` | Verifies all **25** managed files and **29** discovered version claims match `package.json`. |

---

## 🐳 Mandatory Cross-Platform Sandbox Matrix

| Gate | Command | Scope |
|---|---|---|
| **1. Linux — Debian container sandbox (mandatory)** | `pnpm test:sandbox` (or `pnpm test:sandbox -- --shard=I/N`) | Builds `konoha-sandbox:local` (Debian Bookworm) and runs install, lint, full suite, and fresh-install smoke inside it without touching host `HOME` or `~/.konoha`. |
| **1b. Linux — Ubuntu `act` CI workflow** | `pnpm ci:act` / `pnpm ci:act:shard` | `act` against `.github/workflows/cross-platform.yml` (`ubuntu-latest` → `catthehacker/ubuntu:act-latest`). |
| **2. Windows — Local `dockur/windows` QEMU VM** | `docker/windows-vm/oem/run-ci.cmd [-Shard I/N]` / `retest.cmd` | Drives `scripts/windows-ci.ps1` inside the Windows 11 guest (`docker/windows-vm/compose.yml`) in one pass by default. |
| **3. macOS — Apple `container` sandbox + native CI** | `KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox [-- --shard=I/N]` | Clean-room container pass plus native `macos-latest` CI for `/var` → `/private/var`, APFS, and `.dmg` checks (`docs/CI.md`). |
| **Full suite directly on host** | refused by default | `tests/run_all.js` exits 1 before discovery unless `KONOHA_SANDBOX_CONTAINER=1` or `CI=true` is set (`tests/test_sandbox_guard.js`, `tests/test_runner_isolation.js`). Single test files run directly via `rtk node tests/test_<name>.js`. |

---

## 🧪 Core QA Verification Matrix (`v2.2.26`)

| Verification Target | Command | Expected Pass Criteria |
|---|---|---|
| **Version Consistency** | `rtk node tests/test_version_consistency.js` | 25/25 managed repository targets + 29 discovered claims verified at `v2.2.26`. |
| **Contracts & Layer Rules** | `rtk node tests/test_contracts_ports.js` & `test_check_layers.js` | Zero-runtime `@konoha/contracts` ports satisfied; 0 ADR-0001 layer violations. |
| **TS Shims & Tarball CLI** | `rtk node tests/test_ts_migration_shims.js` & `test_tarball_package_cli.js` | Every `.ts`/`.js` shim compiles & matches exports; unpacked tarball runs without `dist/src` symlinks; `pnpm` v11+ root discovery & stale manifest cleanup pass. |
| **HITL Picker & Compaction** | `rtk node tests/test_hitl_picker_binding.js`, `test_hitl_compaction_and_todos.js`, `test_mcp_sannin_transport.js` | OMP-style Antigravity `ask_question` preview, byte-exact `plan.md` preservation, signed Web Picker `:1405`, and strict byte-shrinking compaction pass. |
| **UI Service & Lifecycle** | `rtk node tests/test_ui_manual_only.js`, `test_ui_cross_platform_lifecycle.js`, `test_gpu_telemetry_async.js` | `ui start`/`build` manual-only invariants, stale `ui daemon` service-unit repair, and non-blocking GPU telemetry pass. |
| **Compact `use_skills` & Discipline Skills** | `rtk node tests/test_use_skills_compact.js` | 5-skill bundle `<= 6,400 bytes`, all 6 execution specialists retain `i-have-adhd`, all 8 retain `antislop*`. |
| **Parallel Subagents & Spawn Contracts** | `rtk node tests/test_langgraph_parallel_and_konoha.js` & `test_spawn_harness_contracts.js` | All 8 specialists spawn across 8 clients, `@sannin` router-only, parallel worktrees & Windows `.cmd`/POSIX spawn paths pass. |
| **Agent Deploy & OMP Isolation** | `rtk node tests/test_deploy_safety.js` & `test_omp_manager.js` | Contract-managed agents upgrade cleanly; temp `HOME` never touches repo `.omp/`. |
| **Real-Time Idle `@advisor`** | `rtk node tests/test_advisor_realtime_monitor.js` | `0 tokens` when idle (`IDLE_OK`), `<= 8,192 tokens` cap, `INTERRUPT_CORRECTION` on drift/breach. |
| **Maintenance Skill & Parity** | `rtk node tests/test_maintenance_skill_contract.js`, `test_dev_skill_routing.js`, `test_skill_pointer_budget.js`, `test_skill_tree_parity.js` | `konoha-maintenance` resolves via repo root, excluded from `src/templates/skills` and `.agents/skills`, 35 numbered invariants intact, `.agents/skills` & `packages/skills` byte-identical to templates. |
| **Docs, Manual, Diagrams & WebP** | `rtk node tests/test_docs_currency.js`, `test_docs_index.js`, `test_manual_book.js`, `test_diagram_sync.js`, `test_all_assets_webp.js` | 58 canonical tools matched, zero broken links, `MANUAL.pdf` newer than `MANUAL.md`, 0 Draw.io collisions across 19+18 pages, 34 valid `.webp` assets. |
| **Playwright Web UI E2E** | `rtk pnpm test:e2e` (excluding `yamanaka_3d_studio.spec.js`) | All non-Yamanaka SvelteKit E2E specs pass against live `web_server.ts` / `apps/web/build`. |

---

## 📐 Draw.io Zero-Collision Rule & Sync SOP

When editing `docs/diagrams/konoha-architecture.drawio` or `docs/diagrams/konoha-infrastructure-architecture.drawio`:
1. **Never alter existing `mxGeometry` coordinates** unless doing a dedicated layout refactor.
2. Edit the `value="..."` attribute of existing cells in-place to keep 0 geometric collisions.
3. Every cell MUST have a globally unique `id="..."`.
4. Validate immediately with `rtk node tests/test_diagram_sync.js`.
