# Socket.dev Supply-Chain Remediation & Dependency Posture (`feat/v2.2.40`, 2026-12-19)

> **Scope:** First-party Socket.dev remediation on `feat/v2.2.40` (against the `konoha-mcp@2.2.39` baseline), retirement of `gpt-tokenizer@4.1.0` in favor of `js-tiktoken@1.0.21`, zero-`postinstall` dependency sanitization across `npm` and `pnpm`, and complete disposition of every alert reported on `konoha-mcp@2.2.39`.
> **Related Baselines:** [socket_investigation_2.2.35_2026-12-15.md](socket_investigation_2.2.35_2026-12-15.md) and [supply_chain_parity_2.2.37_2026-12-16.md](supply_chain_parity_2.2.37_2026-12-16.md) (both preserved unmodified).

---

## 1. Executive Summary

Diffing `v2.2.35` (`100/100/96/100/100` Socket profile) against `konoha-mcp@2.2.39` traced the Socket.dev score drop to first-party changes introduced in `v2.2.37`–`v2.2.39` (`package.json#scripts.postinstall`, `package.json#bundleDependencies`, root `package.json#overrides`, and CSS/URL escaping gaps in `src/mcp/generative_ui/renderer.ts`) plus the upstream `gpt-tokenizer@4.1.0` package (`gpt-tokenizer/src/scraper/modelScrape.node.ts`).

On `feat/v2.2.40`, Konoha resolves every actionable first-party and replaceable dependency finding without disturbing confirmed benign false positives or the local offline ONNX semantic engine:

1. Hardened `src/mcp/generative_ui/renderer.ts` and `src/mcp/generative_ui/renderer_html.ts` with `JSON.stringify` CSS literal emission, `</style` escaping, and defense-in-depth `sanitizeKuiNodeUrls` URL allowlisting.
2. Removed `package.json#scripts.postinstall`, root `package.json#overrides`, and `package.json#bundleDependencies`.
3. Replaced `gpt-tokenizer@4.1.0` with `js-tiktoken@1.0.21` (`MIT`, pure JS, zero `eval`/`vm`/network/scraper sinks, `0.00%` divergence on the golden `cl100k_base` corpus).
4. Preserved cross-PM `playwright-core/bin/reinstall_msedge_*.ps1` sanitization across `npm` and `pnpm` without any npm lifecycle hook via custom installers, runtime deploy, idempotent lazy CLI startup, and in-place upgrade cleanup.

---

## 2. First-Party `konoha-mcp` Fixes

### 2.1 Generative UI Renderer Hardening (`src/mcp/generative_ui/`)
- **Angular CSS literal escaping (`src/mcp/generative_ui/renderer.ts`):** `buildAngularComponent` now emits `styles: [${JSON.stringify(escapeStyleTagContent(tokens.cssStylesheet))}]` instead of a template literal. Backticks, backslashes, `${...}` sequences, and `</style` boundaries can no longer break out of the style string.
- **HTML / SFC `<style>` boundary escaping (`src/mcp/generative_ui/renderer_html.ts`, `src/mcp/generative_ui/renderer.ts`):** `escapeStyleTagContent()` escapes `</style` tags (`css.replace(/<\/style/gi, '<\\/style')`) across SvelteKit, Nuxt, and HTML preview `<style>` blocks.
- **Defense-in-depth URL allowlisting (`src/mcp/generative_ui/renderer_html.ts`, `src/mcp/generative_ui/renderer.ts`):** `sanitizeKuiUrl` and `sanitizeKuiNodeUrls` delegate to `validateSafeUrl` (`src/mcp/generative_ui/schema.ts`), scrubbing unsafe URL schemes from `hero.primaryAction.href`, `hero.slides[].imageUrl`, `card.href`, `media.src`, `button.href`, and `list.items[].href` inside both `renderGenerativeUi` and `renderHtmlPreviewDocument` (`tests/test_generative_ui_stream.ts`).

### 2.2 Zero Lifecycle Scripts, Zero Bundled Dependencies & Root Override Scope (`package.json`)
- **Zero install hooks:** Removed `package.json#scripts.postinstall`. The published manifest declares zero `preinstall`, `install`, or `postinstall` scripts (`tests/test_dependency_posture.ts`).
- **Zero root `package.json#overrides` (`feat/v2.2.40`; superseded for `globalthis` on `feat/v2.2.41`):** Removed root `overrides` from `package.json` in `v2.2.40` because npm ignores `overrides` declared in published dependency manifests for downstream consumers while triggering Socket manifest-provenance alerts. Note that `pnpm-workspace.yaml#overrides` (which pinned `@socketregistry/globalthis@1.0.7` in `v2.2.40`) only governs local workspace installs, not published `npm` scans or downstream consumers. See Section 6 for the `feat/v2.2.41` Option A restoration of `"globalthis": "npm:@socketregistry/globalthis@1.0.9"`.
- **Zero `bundleDependencies`:** Removed `package.json#bundleDependencies` so zero third-party `node_modules/` directories are redistributed inside `konoha-mcp-*.tgz`. `NOTICE` documents the unbundled posture (`tests/test_package_tarball_files.ts`, `tests/test_tarball_copyleft_scan.ts`).

### 2.3 `gpt-tokenizer@4.1.0` Replaced by `js-tiktoken@1.0.21`
- **Implementation (`src/token_sampler.ts`):** Switched pure-JS `cl100k_base` token counting from `gpt-tokenizer` to `js-tiktoken/lite` + `js-tiktoken/ranks/cl100k_base` (`encoder.encode(text, [], []).length`), preserving the explicit fallback chain (pure-JS -> Python `tiktoken` -> byte heuristic).
- **Supply-chain footprint:** `js-tiktoken@1.0.21` (`MIT`, exact pin in `package.json#dependencies`) is pure JavaScript with zero `eval`, `Function`, `node:vm`, network, or scraper modules, and was already present in the production graph via `@langchain/core@1.5.6`.
- **Cleanup & parity:** Removed `gpt-tokenizer` from `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml#patchedDependencies`, and `src/postinstall_sanitize.ts`, and deleted the retired `gpt-tokenizer@4.1.0` patch. Verified `0.00%` divergence against `tests/fixtures/tiktoken_golden_corpus.json` (`tests/test_token_sampler.ts`) and zero dynamic-execution sinks across every compiled JS file in `node_modules/js-tiktoken` (`tests/test_dependency_posture.ts`).

---

## 3. Zero-`postinstall` Sanitization of `playwright-core/bin/reinstall_msedge_*.ps1`

Removing `package.json#scripts.postinstall` does not re-expose consumers to `playwright-core/bin/reinstall_msedge_{beta,dev,stable}_win.ps1`. The zero-network, zero-eval, zero-`child_process` sanitizer (`src/postinstall_sanitize.ts`, compiled to `dist/src/postinstall_sanitize.js`, exporting `sanitizeInstalledDependencies`) enforces host-project ownership boundaries (never touching a host project's own declared `playwright` / `playwright-core` dependency) and executes across four deterministic paths covering both `npm` and `pnpm`:

1. **Custom POSIX installer (`scripts/install.sh`):** `sanitize_installed_package` locates the global `npm` or `pnpm` package root and executes `node "${pkg_root}/dist/src/postinstall_sanitize.js" "${pkg_root}"` immediately after install.
2. **Custom Windows installer (`scripts/install.ps1`):** Resolves `$PkgRoot` for `npm` or `pnpm` and runs `node <PkgRoot>\dist\src\postinstall_sanitize.js <PkgRoot>` immediately after install.
3. **Runtime deployment (`src/deploy_installer.ts`):** Invokes `sanitizeInstalledDependencies(destDir)` during `konoha init` / runtime deployment.
4. **Idempotent lazy CLI startup & upgrade (`bin/cli.ts`, `bin/commands/upgrade.ts`):**
   - `bin/cli.ts#sanitizeInstalledDependenciesBestEffort()` runs automatically on CLI invocation outside a workspace checkout (`!fs.existsSync(path.join(pkgRoot, 'pnpm-workspace.yaml'))`), ensuring bare `npm install -g konoha-mcp`, `npm install konoha-mcp`, `pnpm add -g konoha-mcp`, and `pnpm add --ignore-scripts` installs strip the three PowerShell files on first run (`konoha --version` or any subcommand) with zero npm lifecycle scripts.
   - `bin/commands/upgrade.ts#prepareUpgradeSourceRoot()` invokes `sanitizeInstalledDependencies(globalPkgRoot)` before syncing the upgraded runtime.

### Consumer Tarball Parity (`tests/test_published_tarball_parity.ts`)
Packing `konoha-mcp` with `pnpm pack`, installing the `.tgz` into both an isolated `npm install --no-audit --no-fund` consumer and an isolated `pnpm add --ignore-scripts` consumer (with `ONNXRUNTIME_NODE_INSTALL=skip`), and running `konoha --version` confirms across both package managers:
- `konoha --version` exits `0`.
- `picomatch`: `[]` (strictly dev-only in `apps/web`).
- `gpt-tokenizer`: `[]` (completely retired).
- `playwright-core/bin/reinstall_msedge_{beta,dev,stable}_win.ps1`: `[]` (cleaned automatically on first CLI run without `scripts.postinstall`).

---

## 4. Alert Disposition Matrix (`konoha-mcp@2.2.39` -> `feat/v2.2.40`)

| Socket.dev Alert | Package / Path | Classification | Disposition on `feat/v2.2.40` | Rationale & Guard |
|---|---|---|---|---|
| `Install scripts` (High) | `konoha-mcp@2.2.39` (`scripts.postinstall`) | Actionable first-party score regression | **Fixed** | Removed `package.json#scripts.postinstall`; sanitization preserved via `scripts/install.{sh,ps1}`, `src/deploy_installer.ts`, `bin/cli.ts`, and `bin/commands/upgrade.ts` (`tests/test_dependency_posture.ts`, `tests/test_published_tarball_parity.ts`, `tests/test_custom_installer_sanitization.ts`). |
| `AI-detected code anomaly #2` (Medium) | `konoha-mcp@2.2.39` (`package.json` `postinstall` + `overrides`) | Actionable first-party manifest anomaly | **Fixed** | Removed `scripts.postinstall`, root `overrides`, and `bundleDependencies` from `package.json` in `v2.2.40`; workspace pins stayed in `pnpm-workspace.yaml` (superseded for `globalthis` only by Option A on `feat/v2.2.41`, see Section 6; `tests/test_dependency_posture.ts`). |
| `AI-detected code anomaly #1` (Medium, 0.97 conf) | `konoha-mcp@2.2.39` (`dist/src/mcp/generative_ui/renderer.js`) | Actionable first-party escaping / URL defense gap | **Fixed** | Switched Angular CSS output to `JSON.stringify(escapeStyleTagContent(tokens.cssStylesheet))`, added `escapeStyleTagContent` for `</style`, and enforced `sanitizeKuiNodeUrls` inside `renderGenerativeUi` and `renderHtmlPreviewDocument` (`tests/test_generative_ui_stream.ts`). |
| `AI-detected security risk` (High, 0.74 impact) | `gpt-tokenizer@4.1.0` (`gpt-tokenizer/src/scraper/modelScrape.node.ts`) | Replaceable upstream risk | **Replaced** | Replaced with `js-tiktoken@1.0.21` (`MIT`, pure JS, zero sinks, `0.00%` golden `cl100k_base` divergence); deleted `gpt-tokenizer` patch and lockfile entries (`tests/test_token_sampler.ts`, `tests/test_dependency_posture.ts`). |
| `Shell access`, `Dynamic require` | `@napi-rs/canvas@1.2.1` | Confirmed benign false positive | **Preserved** | Standard NAPI-RS platform binary loader (`MIT`, `0` install scripts); alternatives (`@resvg/resvg-js`, `@resvg/resvg-wasm`, `skia-canvas`) introduce `MPL-2.0` copyleft or postinstall binary downloads. |
| `URL strings` | `@cfworker/json-schema@4.1.9` | Confirmed benign false positive | **Preserved** | Static dummy base URL (`https://github.com/cfworker`) inside `@langchain/core` transitive dependency. |
| `Debug access` | `@langchain/langgraph@1.8.1` | Confirmed benign false positive | **Preserved** | Standard `node:async_hooks` (`AsyncLocalStorage`) context propagation in Konoha's core StateGraph workflow engine. |
| `Install scripts`, `Network`, `Filesystem`, `Eval`, `Trivial`, `Copyleft/Non-permissive LGPL-3.0`, `Unmaintained`, `AI anomalies` | `@huggingface/transformers@4.3.2` transitive graph (`onnxruntime-node`, `@img/sharp-*`, `@emnapi/runtime`, `@protobufjs/aspromise`) | Local offline ONNX semantic runtime boundary | **Preserved** | Already present in `v2.2.35` (`100/100/96/100/100`). Required for offline Granite 97M embeddings and MiniLM cross-encoder reranking; browser cache and `sharp` image decode paths are unreachable in Node text-only inference; `onnxruntime-node` and `protobufjs` stay denied in `pnpm-workspace.yaml#allowBuilds`, and `ONNXRUNTIME_NODE_INSTALL=skip` blocks install-time NuGet CUDA binary downloads across install, upgrade, and deploy paths. Preserving this graph protects local semantic recall and installer/upgrade/reinstall stability (`docs/SECURITY.md` Section 12.6, `tests/test_dependency_posture.ts`, `tests/test_onnx_compute_install.ts`). |

---

## 5. Verification Commands

```bash
rtk node tests/test_dependency_posture.ts
rtk node tests/test_docs_currency_and_ai_detector.ts
rtk node tests/test_docs_freshness_and_index.ts
rtk node tests/test_manual_book.ts
rtk node tests/test_client_skills_sync.ts
rtk node scripts/generate_benchmark.ts --check
rtk pnpm lint
```

---

## 6. 2.2.41 Follow-Up (Option A)

On `feat/v2.2.41`, removing all root `package.json#overrides` in `v2.2.40` was revisited after npm lockfile resolution exposed `@huggingface/transformers@4.3.2 -> onnxruntime-node@1.30.0 -> global-agent@4.1.11 -> globalthis@1.0.4`. That un-overridden chain pulled six packages that `@socketregistry/*` already covers: `globalthis@1.0.4`, `define-properties@1.2.1`, `es-define-property@1.0.1`, `gopd@1.2.0`, `has-property-descriptors@1.0.2`, and `object-keys@1.1.1`. (The workspace `pnpm-lock.yaml` had already masked this path via `pnpm-workspace.yaml#overrides`.)

Option A restores a single root override in `package.json` aligned with `pnpm-workspace.yaml#overrides`:

```json
"overrides": {
  "globalthis": "npm:@socketregistry/globalthis@1.0.9"
}
```

- **Kept absent:** `scripts.postinstall` (plus `preinstall` and `install`) and `bundleDependencies` stay removed. Zero lifecycle scripts ship, and zero third-party `node_modules/` directories are bundled.
- **Consumer scope limit:** Both `npm` and `pnpm` ignore `overrides` inside installed dependency manifests for downstream consumers. Option A governs `konoha-mcp`'s own root resolution only; downstream app authors scanning their own lockfile can optionally add `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` in their own root `package.json#overrides` or `pnpm-workspace.yaml#overrides`.
- **Sanitizer failure visibility and installer guidance:** `bin/commands/upgrade.ts` and `bin/cli.ts` print `playwright-core` sanitizer failures unconditionally to `stderr`, and `scripts/install.sh` plus `scripts/install.ps1` print post-install `Next:` steps (`konoha init --yes` if skipped, `konoha doctor`, `konoha status`).
