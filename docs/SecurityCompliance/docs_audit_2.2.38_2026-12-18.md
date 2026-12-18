# Repository-Wide Live Documentation Audit (`v2.2.37` Baseline -> `v2.2.38`, Issue #84)

**Date:** 2026-12-18
**Baseline:** `konoha-mcp@2.2.37` (`d5f79b99`)
**Target Release:** `v2.2.38` (branch `feat/v2.2.38`)
**Scope:** Active documentation outside `docs/archive/`, root `NOTICE`, `README.md` (excluding the `#83` Credits subsection), `CHANGELOG.md`, `docs/MANUAL.md` / `docs/MANUAL.pdf`, and deterministic source-linked doc checks.

> **Workstream boundaries:** `#83` owns `docs/ADDING-SKILLS.md`, `README.md` Credits, `scripts/upstream_skills_manifest.json`, and `src/templates/skills/**`; `#80` owns `tests/test_global_install.ts` and the `docs/QA-TEST-CHECKLIST.md` bundle row; `#79` owns `scripts/install.sh`, `scripts/install.ps1`, and `src/postinstall_sanitize.ts`; `#78` owns `docs/SKILL-LANGUAGE-POLICY.md` and the Task Language Contract; `#82` owns per-pipeline ONNX diagnostics in `packages/kernel/src/vector_pipeline.ts` and `bin/commands/doctor_runtime.ts`. Historical compliance and Socket reports remain untouched.

---

## 1. Source-of-Truth Baseline Checked

| Surface | Verified Value | Authoritative Source |
|---|---|---|
| Package version | `2.2.37` -> `2.2.38` | `package.json` |
| Node.js engine floor | `>=24.0.0` | `package.json` (`engines.node`) |
| Package manager | `pnpm@12.16.1` | `package.json` (`packageManager`) |
| `bundleDependencies` | `["gpt-tokenizer"]` (`gpt-tokenizer@4.1.0`, `MIT`, `Copyright (c) 2023-2024 Bazyli Brzoska`) | `package.json`, `node_modules/gpt-tokenizer/LICENSE`, `patches/gpt-tokenizer@4.1.0.patch` |
| `scripts.postinstall` | Calls `dist/src/postinstall_sanitize.js` (`sanitizeInstalledDependencies()`) when present | `package.json`, `src/postinstall_sanitize.ts` |
| npm scripts count | `27` | `package.json` |
| Canonical MCP tool count | `60` | `src/mcp_tool_manifest.json` |
| Agent roster | `9` (`sannin`, `genin`, `kage`, `chunin`, `jonin`, `anbu`, `tokubetsu-jonin`, `akatsuki`, `yamanaka`) | `src/templates/agents.yaml` |
| Cross-platform CI legs | Linux (`ubuntu-latest`), Windows (`windows-latest`), macOS (`macos-latest`) | `.github/workflows/cross-platform.yml` |

---

## 2. Classification Inventory & Confirmed Discrepancies

| Document | Status | Claim / Discrepancy | Authoritative Source | Owner & Action |
|---|---|---|---|---|
| `NOTICE` (lines 11-17) | Inaccurate — fixed | Stated `package.json` declares no `bundleDependencies` and bundles no third-party packages | `package.json` (`bundleDependencies`), `node_modules/gpt-tokenizer/LICENSE` | `#84` — Attributed `gpt-tokenizer 4.1.0` (`MIT`, Bazyli Brzoska) as the sole bundled package; zero copyleft SPDX identifiers added |
| `tests/test_package_tarball_files.ts` (lines 136-154) | Inaccurate — fixed | Asserted `"no third-party packages"` (case-insensitive regex) inside `NOTICE` | `NOTICE`, `package.json` | `#84` — Updated assertions to verify `gpt-tokenizer 4.1.0`, `Bazyli Brzoska`, no retired packages, and zero copyleft SPDX tokens |
| `docs/README.md` (lines 65, 78, 96) | Partially stale — fixed | Line 65 described `ADDING-SKILLS.md` as `skills.sh` only; line 78 labeled `MANUAL.md`/`MANUAL.pdf` as `2.2.36`; line 96 listed stale line counts for ceiling-exception docs | `docs/ADDING-SKILLS.md`, `docs/MANUAL.md`, filesystem line counts | `#84` — Updated index descriptions, manual version, ceiling counts, and added this audit entry |
| `docs/QA-TEST-CHECKLIST.md` (lines 63, 89) | Inaccurate — fixed | Described `konoha-mcp` as shipping no install-time lifecycle script | `package.json` (`scripts.postinstall`), `src/postinstall_sanitize.ts`, `tests/test_custom_installer_sanitization.ts` | `#84` — Distinguished Konoha's zero-network `postinstall_sanitize` from transitive dependency scripts and `#79` custom installers; line 65 left to `#80` |
| `docs/MANUAL.md` (lines 8-9, 245-257, 272-274) & `docs/MANUAL.pdf` | Partially stale — fixed | Referenced `feat/v2.2.37`, `2.2.32` source install block, empty `bundleDependencies`, and `2.2.29`/`2.2.30` registry note | `package.json`, `NOTICE`, `src/postinstall_sanitize.ts`, `scripts/build_manual_pdf.ts` | `#84` — Reconciled branch/source-install/bundle/lifecycle text and rebuilt `docs/MANUAL.pdf`; historical 2.2.20 transcript disclaimer preserved |
| `docs/ALL-WORKFLOW-DIAGRAMS.md` (line 3) | Partially stale — fixed | Header named `v2.2.36` | `package.json` | `#84` — Updated header to `v2.2.38` and added concise `#78`/`#79`/`#80`/`#82`/`#83`/`#84` note |
| `docs/ARCHITECTURE.md` (lines 454, 458-459, 469) | Partially stale — fixed | Items 39-41 described zero lifecycle scripts and zero bundled packages as current | `package.json`, `src/postinstall_sanitize.ts`, `NOTICE` | `#84` — Preserved historical v2.2.20/v2.2.27 context and noted `v2.2.37`/`v2.2.38` `postinstall_sanitize` and bundled `gpt-tokenizer` |
| `docs/SECURITY.md` (line 187) | Contradicted lines 200-201, 217 — fixed | Section 12.2 stated `bundleDependencies` was removed with nothing redistributed | `package.json`, `docs/SECURITY.md` Sections 12.5-12.6 | `#84` — Reconciled Section 12.2 with `v2.2.37+` `bundleDependencies: ["gpt-tokenizer"]` |
| `docs/SETUP-MCP-CLIENTS.md` (line 70) | Partially stale — fixed | Claimed Konoha ships no install-time lifecycle script | `package.json`, `src/postinstall_sanitize.ts` | `#84` — Distinguished `postinstall_sanitize` from transitive dependency scripts and `#79` custom installers |
| `docs/SETUP-CLI.md` (line 70) | Partially stale — fixed | Omitted Konoha `postinstall_sanitize` and `#79` custom-installer parity on the global install row | `package.json`, `scripts/install.sh`, `scripts/install.ps1` | `#84` — Documented trusted `postinstall_sanitize` and `#79` custom-installer execution |
| `docs/architecture/CANONICAL-CLI.md` (line 219) | Partially stale — fixed | Claimed `konoha-mcp` ships no install-time lifecycle script | `package.json`, `src/postinstall_sanitize.ts` | `#84` — Reconciled global-install lifecycle description and `#79` custom-installer fallback |
| `docs/architecture/CAPABILITY-MAP.md` (line 412) | Partially stale — fixed | Claimed zero lifecycle script and empty `bundleDependencies` | `package.json`, `packages/kernel/src/vector_pipeline.ts`, `bin/commands/doctor_runtime.ts` | `#84` — Reconciled `postinstall_sanitize`, `bundleDependencies: ["gpt-tokenizer"]`, and `#82` per-pipeline ONNX diagnostics |
| `docs/TROUBLESHOOTING.md` (lines 78, 84-85, 93) | Partially stale — fixed | Stated `2.2.20+` ships zero install hooks | `package.json`, `src/postinstall_sanitize.ts` | `#84` — Distinguished `v2.2.20`-`v2.2.36` from `v2.2.37+` `postinstall_sanitize` and `#79` custom installers |
| `docs/YAMANAKA-2D-WORKFLOW.md` (lines 176, 181) | Partially stale — fixed | Labeled `/yamanaka` as `2D-Only Studio` despite hosting the Pure-Script 2D & 3D Creative Studio | `apps/web/src/routes/yamanaka/+page.svelte`, `docs/YAMANAKA-2D-WORKFLOW.md` line 7 | `#84` — Aligned heading and description with `/yamanaka` (2D & 3D pure-script + 2D anime) vs `/3d/maker` & `/3d/setup` |
| `docs/ADDING-SKILLS.md`, `README.md` Credits, `scripts/upstream_skills_manifest.json` | Coordinated (`#83`) | Previously `skills.sh`-only title and `v2.2.18` claim; upgraded in `#83` (`26c4b4aa`) | `#83` verification logs | `#83` — Verified complete; `#84` did not edit Credits or `ADDING-SKILLS.md` |
| `docs/SKILL-LANGUAGE-POLICY.md` | Current (`#78`) | Added and verified in `#78` (`473cf734`, `26c4b4aa`) | `scripts/audit_skill_languages.ts`, `tests/test_skill_language_policy.ts` | `#78` — Current and source-verified |
| `docs/SecurityCompliance/socket_investigation_2.2.35_2026-12-15.md` | Valid historical snapshot | Records `2.2.34` vs `2.2.35` published npm tarballs (0 lifecycle scripts at that release) | Published npm tarballs | Preserved unmodified; HTTP 403 Socket lookup remains an external access limit |
| `docs/SecurityCompliance/supply_chain_parity_2.2.37_2026-12-16.md` | Valid historical snapshot | Records `v2.2.37` #73/#74 baseline | `tests/test_published_tarball_parity.ts` | Preserved unmodified |
| `docs/SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md` | Valid historical snapshot | Records `v2.2.23` audit snapshot | Archived baseline | Preserved unmodified |
| `docs/architecture/TOKEN-BASELINE.md` | Valid historical snapshot + live delta note | Keeps `v2.2.23` 58-tool baseline alongside live 60-tool delta | `src/mcp_tool_manifest.json` | Preserved unmodified |
| `docs/BENCHMARK.md`, `docs/architecture/SCOPE.md`, `docs/architecture/CANONICAL-API.md`, `docs/architecture/CANONICAL-NAMING.md`, `docs/architecture/MOTION-PIPELINE.md`, `docs/architecture/ARENA-COMBAT-RENDERER.md`, `docs/architecture/GENERATIVE-UI-DSL.md`, `docs/architecture/ARCHITECTURAL-GAPS.md`, `docs/architecture/ISSUE-13-GATE-1-NATIVE-CODE-INTELLIGENCE.md`, `docs/architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md`, `docs/adr/ADR-0001-v3-layer-rules.md`, `docs/adr/ADR-0002-contracts-package.md` | Current / valid snapshot | No lifecycle or `bundleDependencies` contradiction found during active-doc grep and link audit | `tests/test_docs_currency_and_ai_detector.ts`, `tests/test_docs_freshness_and_index.ts` | Verified unchanged |
| `docs/CI.md`, `docs/DATABASE-ERD.md`, `docs/LLM-BRIDGE-GATEWAY.md`, `docs/QA-AUTOMATION.md`, `docs/SETUP-CURSOR.md`, `docs/SETUP-IDE.md`, `docs/SETUP-SEARXNG.md`, `docs/SETUP-WEB-UI.md`, `docs/TELEGRAM_INTEGRATION_GUIDE.md`, `docs/VAULT-GUIDE.md`, `docs/VPS-INSTALL.md`, `docs/YAMANAKA-3D-WORKFLOW.md` | Current (version-managed where applicable) | No lifecycle or `bundleDependencies` contradiction found; `scripts/bump_version.ts` updates managed headers | `scripts/bump_version.ts`, `tests/test_docs_currency_and_ai_detector.ts` | Verified unchanged (platform-only steps remain unverified where no native host exists) |
| `README.md` (non-Credits), `LICENSE` | Current (version badge managed) | No contradiction in non-Credits sections | `package.json`, `LICENSE` | Version badge updated by `scripts/bump_version.ts` |

---

## 3. Automated Source-Linked Regression Coverage

Added deterministic assertions to `tests/test_docs_currency_and_ai_detector.ts`:
- `package.json` `engines.node` (`>=24.0.0`) matches active docs (`docs/MANUAL.md`, `docs/architecture/CAPABILITY-MAP.md`).
- Every entry in `package.json#bundleDependencies` is named in `NOTICE` alongside `MIT` and zero non-redistributed copyleft identifiers.
- `package.json#scripts.postinstall` invokes `postinstall_sanitize`, and `docs/QA-TEST-CHECKLIST.md` distinguishes it from transitive dependency scripts.
- `src/mcp_tool_manifest.json` count (`60`) and `src/templates/agents.yaml` roster (`9` agents) agree with `docs/ARCHITECTURE.md` and `docs/README.md`.
- `docs/README.md` manual row matches `package.json` version.

---

## 4. Verification Limits & Honest Reporting

- **Native Windows & macOS execution:** Not run inside this Linux host for `#84`; doc assertions and packaging checks ran on Linux x86_64. Cross-platform CI legs are reported per `scripts/sandbox_preflight.ts` and `.github/workflows/cross-platform.yml`.
- **External Socket.dev live scores:** Blocked by Cloudflare HTTP 403 without `SOCKET_CLI_API_TOKEN`; historical Socket score references remain dated snapshots.
- **Manual transcripts (`docs/MANUAL.md`):** Historical 2.2.20 command transcripts were not re-executed during the `v2.2.38` doc reconciliation; the manual states that scope plainly.
