# Supply Chain Parity & Consumer Dependency Audit (`konoha-mcp@2.2.37`, 2026-12-16)

> **Scope:** Issue #73 (published-consumer dependency parity across `npm`, `pnpm`, and `npx` / `npm exec`) and Issue #74 (`ONNXRUNTIME_NODE_INSTALL=skip` no-provider-download contract).
> **Related Baseline:** [socket_investigation_2.2.35_2026-12-15.md](socket_investigation_2.2.35_2026-12-15.md) (preserved unmodified).

---

## 1. Executive Summary

Prior to `v2.2.37`, workspace-only controls in `pnpm-workspace.yaml` (`overrides`, `allowBuilds`, `patchedDependencies`) did not propagate to downstream `npm install -g konoha-mcp` or `npx` / `npm exec` consumers. In `v2.2.37`, Konoha closes this gap with deterministic tarball and postinstall controls verified by `tests/test_published_tarball_parity.ts` against isolated `npm` and `pnpm` consumer projects installed from a `pnpm pack` `.tgz` artifact.

---

## 2. Published-Consumer Controls & Parity Evidence

### 2.1 `gpt-tokenizer@4.1.0` Bundled Without `gpt-tokenizer/src/scraper`
- **Mechanism:** `package.json` declares `"bundleDependencies": ["gpt-tokenizer"]` and `patches/gpt-tokenizer@4.1.0.patch` strips `gpt-tokenizer/src/scraper/`.
- **Tarball & Consumer Verification:** Packing via `pnpm pack` embeds the patched `node_modules/gpt-tokenizer/` directly inside `konoha-mcp-2.2.37.tgz`. Both isolated `npm install` and `pnpm add --ignore-scripts` consumer trees contain zero `gpt-tokenizer/src/scraper` paths (`tests/test_published_tarball_parity.ts`, `tests/test_package_tarball_files.ts`, `tests/test_dependency_posture.ts`).

### 2.2 `playwright-core/bin/reinstall_msedge_*.ps1` Sanitization
- **Mechanism:** `package.json` declares `"postinstall": "node dist/src/postinstall_sanitize.js"` (`src/postinstall_sanitize.ts`), a zero-network, zero-eval local cleanup script that removes `playwright-core/bin/reinstall_msedge_beta_win.ps1`, `reinstall_msedge_dev_win.ps1`, and `reinstall_msedge_stable_win.ps1`.
- **Runtime Defense-in-Depth:** `src/deploy_installer.ts` invokes `sanitizeInstalledDependencies()` during runtime deployment so installations completed with `--ignore-scripts` (or `pnpm` without build approval) are also sanitized at runtime init/deploy.
- **Consumer Verification:** `tests/test_published_tarball_parity.ts` confirms zero `playwright-core/bin/reinstall_msedge_*.ps1` files remain in the isolated `npm` consumer `node_modules` tree.

### 2.3 `picomatch` Dev-Only Scope (`apps/web`)
- **Mechanism:** `picomatch@4.0.7` (patched in workspace) is reachable only through `apps/web` dev/build tooling (`vite` / `@tailwindcss/vite`), not from root `konoha-mcp` runtime `dependencies`.
- **Consumer Verification:** `tests/test_published_tarball_parity.ts` walks `node_modules` in both isolated `npm` and `pnpm` consumer installs and confirms `picomatch` is completely absent (`[]`).

### 2.4 `pnpm-workspace.yaml` 72-Override Classification
All `72` overrides in `pnpm-workspace.yaml` are classified by consumer reachability:
- **4 overrides in production dependency tree:** `globalthis` (via `global-agent` under `onnxruntime-node`, also pinned in root `package.json#overrides`), plus the workspace-scoped patches/pins for `gpt-tokenizer@4.1.0` (bundled via `bundleDependencies`), `playwright-core` (sanitized via `postinstall_sanitize` + `deploy_installer`), and `onnxruntime-node` (neutralized via `ONNXRUNTIME_NODE_INSTALL=skip`).
- **68 overrides dev-only:** Reachable only through workspace `devDependencies` (`apps/web`, test runners, linters, typecheckers, or build tooling) and never installed into published `konoha-mcp` consumer trees.

### 2.5 `ONNXRUNTIME_NODE_INSTALL=skip` No-Provider-Download Contract
- **Mechanism:** `scripts/install.sh`, `scripts/install.ps1`, `bin/lib/upgrade_pm.ts`, and `src/deploy_installer.ts` enforce `ONNXRUNTIME_NODE_INSTALL=skip` (and `ONNXRUNTIME_NODE_INSTALL_CUDA=skip`) so `onnxruntime-node` never downloads unverified CUDA Execution Provider binaries from NuGet during install/upgrade/deploy.
- **Runtime Separation:** `ONNXRUNTIME_NODE_INSTALL=skip` only suppresses install-time CUDA NuGet downloads. At runtime, `packages/kernel/src/vector_pipeline.ts` discovers supported Execution Providers from the installed ONNX Runtime backend, probes session initialization + representative inference, and falls back deterministically to CPU (`tests/test_onnx_provider_selection.ts`, `tests/test_onnx_compute_install.ts`).

---

## 3. Residual Caveat: `pnpm` v10+ `--allow-build`

- Under `pnpm` v10+, lifecycle scripts (`postinstall`) for dependencies are skipped by default unless explicitly permitted (e.g., `pnpm add --allow-build=konoha-mcp` or `pnpm approve-builds`).
- When a `pnpm` consumer installs `konoha-mcp` without approving `postinstall` (or with `--ignore-scripts`):
  1. `gpt-tokenizer@4.1.0` remains clean because it is bundled (`bundleDependencies: ["gpt-tokenizer"]`) and requires no install script.
  2. `picomatch` remains absent because it is dev-only.
  3. `playwright-core/bin/reinstall_msedge_*.ps1` is not removed at `pnpm add` time if `postinstall` was skipped, and is instead cleaned when `sanitizeInstalledDependencies()` runs during `src/deploy_installer.ts` runtime setup (or immediately if the consumer permits `--allow-build=konoha-mcp`).

---

## 4. Verification Commands

```bash
rtk node tests/test_published_tarball_parity.ts
rtk node tests/test_package_tarball_files.ts
rtk node tests/test_dependency_posture.ts
rtk node tests/test_onnx_compute_install.ts
rtk node tests/test_onnx_provider_selection.ts
```
