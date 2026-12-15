# Socket.dev Score Delta & Quality 96 Investigation (`konoha-mcp@2.2.35`, Issue #70)

**Date:** 2026-12-15
**Issue:** [#70 — Investigate Socket score changes and Quality 96 in v2.2.35](https://github.com/andycungkrinx91/konoha/issues/70)
**Status:** Inconclusive — investigation progress for #70 (Issue #70 remains open; live Socket.dev queries returned HTTP 403).
**Scope:** Investigation and remediation plan only. No dependency, packaging, or `socket.yml` policy changes were made.
**Evidence Sources:** Published npm registry metadata (`npm view konoha-mcp@2.2.{34,35} --json`), unpacked published tarballs (`konoha-mcp-2.2.34.tgz` and `konoha-mcp-2.2.35.tgz`), repository `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `patches/`, `socket.yml`, and `git diff 37ff98e0..0ff74d31`.

> **Access limitation:** Direct HTTP requests to `socket.dev` (`api/npm/package-info/score` and `npm/package/konoha-mcp/overview/2.2.{34,35}`) returned **HTTP 403** with a Cloudflare challenge (`Just a moment...`). No `SOCKET_CLI_API_TOKEN` is configured in this environment, so Socket's internal alert instances, scanner rule versions, scan timestamps, and exact 4-point Quality breakdown could **not** be queried directly. Unverified items are explicitly labeled below rather than guessed.

---

## 1. Score Dimension Comparison (`2.2.34` → `2.2.35`)

Only **Supply Chain Security** changed unexpectedly to `100` in the user-observed Socket report for `konoha-mcp@2.2.35`. The other four dimensions stayed at their prior values.

| Dimension | Reported Status (`2.2.34` → `2.2.35`) | Score in `2.2.35` | Verified Cause |
|---|---:|---:|---|
| Supply Chain Security | **Changed unexpectedly** (rose to `100`) | `100` | **Not explained by published tarball or repo policy diff** (see §2–§3); requires authenticated Socket API breakdown |
| Vulnerability | Unchanged | `100` | No dependency or lockfile changes |
| Quality | Unchanged (still `96`, `-4` pts) | `96` | Exact 4-point breakdown gated by Cloudflare 403; artifact-side contributors listed in §6 |
| Maintenance | Unchanged | `100` | Active release cadence unchanged |
| License | Unchanged | `100` | `MIT` license and `NOTICE` unchanged |

---

## 2. Supply Chain Security Delta (Evidence-Backed Analysis — Cause Unresolved)

We ruled out every tarball-level and repository-level cause:

1. **No dependency or lockfile changes:** `git diff 37ff98e0..0ff74d31 -- package.json pnpm-lock.yaml pnpm-workspace.yaml .socket.yml socket.json` changed only `"version": "2.2.34"` → `"2.2.35"` in `package.json`.
2. **No `socket.yml` change and not shipped in tarball:** `socket.yml` stayed untouched between `2.2.34` and `2.2.35` and is absent from the published npm tarball (`hasSocketYml: false`).
3. **Issue #66 is unrelated:** PR #69 (`0ff74d31`) added `.agents/dev-skills/konoha-maintenance/references/triage.md` and updated maintainer-only skill/test files. None of those files ship inside `konoha-mcp`. Issue #66 did **not** cause the Supply Chain Security score change.
4. **Identical provenance and toolchain:** Both published versions report identical `_npmVersion` (`11.19.1`), `_nodeVersion` (`24.22.3`), signing keyid (`SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U`), and SLSA v1 provenance attestations (`https://slsa.dev/provenance/v1`).
5. **No runtime/install-script delta:** Both tarballs contain `0` install lifecycle scripts (`preinstall`, `install`, `postinstall`, `prepare`), identical `dependencies`, `devDependencies`, `overrides`, `scripts`, `engines`, `os`, and `bin`.

**Unresolved root cause (requires authenticated Socket lookup):** Because the published `2.2.34` and `2.2.35` artifacts are functionally identical, the Supply Chain Security delta came from an input **outside** the `konoha-mcp` tarball diff—for example, Socket scanner rule/weight updates, transitive-package re-evaluation or cached alert expiration between the `2.2.34` and `2.2.35` scan runs, or a difference in how Socket linked GitHub `socket.yml` suppressions during the `2.2.35` scan. Confirming which exact rule stopped firing requires running `KONOHA_SOCKET_OPTIONAL_AUDIT=1 SOCKET_CLI_API_TOKEN=... pnpm audit:socket` or exporting the `2.2.34` and `2.2.35` alert JSON from a browser session.

---

## 3. Published npm Artifact Audit (`2.2.34` vs `2.2.35`)

| Artifact Property | `konoha-mcp@2.2.34` | `konoha-mcp@2.2.35` | Delta |
|---|---:|---:|---:|
| Compressed tarball size | `130,320,080 B` (124.28 MiB) | `130,395,239 B` (124.35 MiB) | `+75,159 B` |
| Unpacked size | `233,011,149 B` (222.22 MiB) | `233,090,387 B` (222.29 MiB) | `+79,238 B` |
| File count | `2,959` | `2,959` | `0` |
| Added files | — | `6` | SvelteKit hashed outputs (`app.CNh9q27I.js`, `0.C96w0CeQ.js`, `.br`, `.gz`) |
| Removed files | — | `6` | Prior SvelteKit hashed outputs (`app.BJwfbuFW.js`, `0.CB1sQVge.js`, `.br`, `.gz`) |
| Modified files | — | `43` | `README.md` (`+183 B`), `package.json` (`0 B`), `apps/web/package.json` (`0 B`), `apps/web/build/*`, 22 `assets/*.webp` diagrams, `packages/domain/dist/agent_contract.js` (`0 B`), 4 `src/templates/*` version strings (`0 B`) |
| `*.min.{js,css}` files | `0` | `0` | `0` |
| Install lifecycle scripts | `[]` | `[]` | `0` |
| `socket.yml` included | `false` | `false` | unchanged |
| `bin/cli.js` prepack bridge | `true` | `true` | unchanged (`scripts/pack_v25_bridge.ts`) |
| `patches/*.patch` included | `3` | `3` | `gpt-tokenizer@4.1.0`, `picomatch@4.0.7`, `playwright-core@1.64.1` |

### Critical `pnpm` vs `npm` Consumer Gap Confirmed

- `pnpm-workspace.yaml` defines **72 `overrides`** (mostly `@socketregistry/*` replacements plus `adm-zip`, `sharp`, `source-map-js`, `tar-stream`, `uuid`, `devalue`, `hash.js`), **`allowBuilds: { onnxruntime-node: false, protobufjs: false }`**, and **3 `patchedDependencies`**.
- `package.json` copies only **1** override (`"globalthis": "npm:@socketregistry/globalthis@1.0.7"`), and npm ignores root `overrides` when installing a package transitively or globally (`npm install -g konoha-mcp`).
- The 3 `.patch` files under `patches/` ship inside the tarball, **but npm never applies `pnpm-workspace.yaml` patches**:
  - `patches/gpt-tokenizer@4.1.0.patch`: deletes `src/scraper/*` (`modelScrape.browser.js`, `modelScrape.node.ts`).
  - `patches/picomatch@4.0.7.patch`: mitigates **CVE-2026-112366 / GHSA-fc5q-39xc-vjpf** ReDoS in `lib/parse.js`.
  - `patches/playwright-core@1.64.1.patch`: deletes `bin/reinstall_msedge_{beta,dev,stable}_win.ps1`.
- Likewise, `allowBuilds` denying `onnxruntime-node` and `protobufjs` install scripts applies **only** to pnpm workspace installs, not `npm install -g konoha-mcp`.

### Largest Payload Buckets in `konoha-mcp@2.2.35` (`222.29 MiB` Unpacked)

| Bucket | Size (MiB) | Share | Notes |
|---|---:|---:|---|
| `assets/models` | `140.22` | 63.1% | Granite 97M ONNX (`93.32 MiB`) + `tokenizer.json` (`24.13 MiB`) + MiniLM ONNX (`22.07 MiB`) |
| `apps/web` | `28.21` | 12.7% | Pre-built SvelteKit server/client + `.br`/`.gz` + duplicate `rasenshuriken/scene.bin` (`3.07 MiB`) + `dist.js.map` (`3.02 MiB`) |
| `assets/grammars` | `12.59` | 5.7% | Bundled Tree-sitter WASM grammars (`cpp` `3.28 MiB`, `sql` `2.36 MiB`, `tsx` `1.38 MiB`, etc.) |
| `assets/rasenshuriken` | `6.69` | 3.0% | 3D asset duplicate of `apps/web/build/client/rasenshuriken/` |
| `src/templates` | `6.58` | 3.0% | Shipped skill and client templates |
| `dist/src` | `3.93` | 1.8% | Compiled runtime JS/d.ts |
| `assets/*.webp` (top diagrams) | `~15+` | ~7% | `konoha_logo_kyubi.webp` (`2.31 MiB`), `demo.webp` (`1.36 MiB`), `demo-web.webp` (`1.02 MiB`), plus flow WebPs |

---

## 4. Before/After Socket Findings & Alert Counts

Exact per-rule Socket alert counts for `2.2.34` and `2.2.35` could **not** be fetched because `socket.dev` returned Cloudflare HTTP 403. Observed repository-level diff between `2.2.34` and `2.2.35` is strictly:

| Finding Category | `2.2.34` → `2.2.35` Repo/Tarball Delta | Status |
|---|---|---|
| Direct dependencies (`16` prod, `3` dev) | `0` added, `0` removed, `0` version changes | Unchanged |
| `socket.yml` suppressions (`envVars`, `urlStrings`, `networkAccess`, `gptSecurity`, `gptAnomaly`, `newAuthor`) | `0` changes | Unchanged |
| `usesEval` / `dynamicCodeExecution` | Not suppressed in `socket.yml`; `tests/test_no_dynamic_execution.ts` guards shipped code | Unchanged |
| `installScripts` (root package) | `0` lifecycle scripts in both versions | Unchanged |
| Live Socket alert counts per rule | **Unobtainable** (Cloudflare HTTP 403, no `SOCKET_CLI_API_TOKEN`) | Unverified |

---

## 5. Dependency-Alert Triage Table (Known `2.2.34` Runtime/Transitive Surface)

Line numbers and exact Socket alert IDs from the `2.2.34` scan UI are unavailable without Socket API access; rows below map each alert family referenced in Issue #70 to the actual dependency graph in `package.json` / `pnpm-lock.yaml` / `patches/`.

| Package & Version | Path | Alert Family | Required by Runtime? | Disposition | Evidence & Proposed Action |
|---|---|---|---|---|---|
| `onnxruntime-node@1.30.0` | `@huggingface/transformers@4.3.2` → `onnxruntime-node` | `installScripts`, native binary download, shell/fs | Local ONNX embedding runtime (prebuilt binding used; postinstall downloads CUDA EP without checksum) | **Actionable (npm consumers)** | Blocked in pnpm via `allowBuilds: { onnxruntime-node: false }`, but **not** blocked for `npm install -g`. Document `--ignore-scripts` or evaluate moving model runtime optional. |
| `protobufjs@7.6.6` | transitive (`pnpm-lock.yaml:2292`) | `installScripts`, dynamic code / eval heuristic | Indirect dependency | **Actionable (verify necessity)** | Blocked in pnpm via `allowBuilds: { protobufjs: false }`, not effective for npm installs. Audit owning parent path and confirm whether upstream update eliminates postinstall. |
| `gpt-tokenizer@4.1.0` | direct (`package.json:151`) | `networkAccess`, `urlStrings`, scraper code | Tokenizer only (`src/scraper/*` unused at runtime) | **Actionable (npm consumers)** | `patches/gpt-tokenizer@4.1.0.patch` deletes `src/scraper/*` for pnpm only; npm installs still receive scraper files. Check newer upstream version or replace with minimal BPE loader. |
| `picomatch@4.0.7` | transitive (`pnpm-lock.yaml:1391`) | ReDoS (`CVE-2026-112366` / `GHSA-fc5q-39xc-vjpf`) | Glob matching in build/runtime tooling | **Actionable (npm consumers)** | `patches/picomatch@4.0.7.patch` protects pnpm only. Upgrade parent dependency once fixed upstream release ships so npm installs are protected too. |
| `playwright@1.64.1` / `playwright-core@1.64.1` | direct (`package.json:155`) | `shellAccess`, `.ps1` scripts, `networkAccess`, `envVars`, `fs` | Browser automation / E2E / WebP rendering | **Benign (patch gap for npm)** | `patches/playwright-core@1.64.1.patch` removes `bin/reinstall_msedge_*_win.ps1` in pnpm only; consider making browser tooling optional if CLI/MCP-only users do not need it. |
| `konoha-mcp` (`dist/src`, `src/templates`) | root package | `envVars`, `networkAccess`, `urlStrings`, `gptSecurity`, `gptAnomaly`, `debug` | Core MCP/CLI contract (provider keys, Ollama/ONNX, URLs) | **Benign (by design)** | Documented in `socket.yml` and `docs/SECURITY.md`. Keep suppressions narrowly scoped; do **not** suppress `usesEval`. |
| `web-tree-sitter@0.27.2`, `hash-wasm@4.13.0`, `manifold-3d@3.2.1` | direct (`package.json:152-157`) | WASM / large binary assets | Native code-intel, hashing, 3D geometry | **Benign (verify checksums)** | Core runtime capabilities; track upstream updates and keep exact pins. |
| `sharp >=0.35.4`, `adm-zip >=0.6.0`, `tar-stream >=3.2.2`, `uuid >=11.1.1`, `devalue >=6.0.2`, `source-map-js >=1.2.2` | `pnpm-workspace.yaml` overrides | Vulnerability/maintenance overrides | Build/runtime transitives | **Unresolved for npm** | Pinned via pnpm overrides only; verify npm-resolved tree with a clean `npm install --package-lock-only` dry-run in a separate task. |
| Unmaintained / trivial / copyleft / minified / `dynamicRequire` alerts | transitive graph | Quality / supply-chain heuristics | Mixed | **Unresolved** | Exact package/line list unavailable until Socket alert JSON is exported; `konoha-mcp` itself ships `0` `*.min.{js,css}` files. |

---

## 6. Quality 96 Investigation (Missing 4 Points)

Socket's exact 4-point deduction breakdown is **not confirmed** because Socket returned Cloudflare HTTP 403. Zero filler or artificial code splits are proposed. Based solely on verified contents of `konoha-mcp-2.2.35.tgz`, plausible legitimate Quality contributors to verify against Socket's UI are:

1. **Extreme package size (`222.29 MiB` unpacked / `124.35 MiB` compressed):** `assets/models` (`140.22 MiB`, 63.1%) plus `apps/web` (`28.21 MiB`) and `assets/*.webp` docs/marketing diagrams (`~15+ MiB`).
2. **Duplicate and non-runtime files shipped in tarball:**
   - `assets/rasenshuriken/` (`6.69 MiB`) duplicates `apps/web/build/client/rasenshuriken/` (including `3.07 MiB` `scene.bin`).
   - `apps/web/build/server/chunks/dist.js.map` (`3.02 MiB` source map) ships in production.
   - `patches/*.patch` ships passively even though npm does not execute `pnpm-workspace.yaml` patches.
   - `assets/demo.webp`, `assets/demo-web.webp`, and flow diagram `.webp` files inflate npm download size when README images could be referenced from GitHub/release URLs (if acceptable to offline users).
3. **Unapplied pnpm overrides/patches & `devDependencies` overlap:** `@playwright/test` (`devDependencies`) duplicates `playwright` (`dependencies`).

Retaining Quality `96` is acceptable if bundled offline ONNX models and local Tree-sitter grammars are deliberate product trade-offs.

---

## 7. Prioritized Remediation Plan (For Separate Review — Not Applied Here)

| Priority | Action | Expected Impact | Risk | Verification / Regression Test |
|---|---|---|---|---|
| **P1** | Export exact `2.2.34` and `2.2.35` Socket JSON scores/alerts using `SOCKET_CLI_API_TOKEN` or browser UI | Closes the unresolved Supply Chain delta and confirms exact `-4` Quality deduction | Low (read-only) | Attach JSON diff and exact rule IDs to Issue #70 |
| **P1** | Audit `npm install -g konoha-mcp@2.2.35` resolved tree vs `pnpm-lock.yaml` (confirm exposure to unpatched `gpt-tokenizer`, `picomatch`, `playwright-core`, `onnxruntime-node`, `protobufjs`) | Eliminates silent pnpm-vs-npm security gap | Low (audit) | Clean isolated `npm` dry-run audit + `tests/test_dependency_audit.ts` |
| **P2** | Upgrade upstream deps once patched releases exist so `picomatch` (`CVE-2026-112366`) and `gpt-tokenizer` scraper code no longer rely on pnpm-only patches | Fixes npm consumers without relying on `pnpm-workspace.yaml` | Medium (API/behavior) | `tests/test_picomatch_redos_patch.ts`, `tests/test_dependency_posture.ts`, full `pnpm test:parallel` |
| **P2** | Exclude `apps/web/build/**/*.map` and deduplicate `assets/rasenshuriken/` vs `apps/web/build/client/rasenshuriken/` in `package.json` `"files"` (after checking runtime readers) | Cuts ~10 MiB unnecessary tarball bloat and removes shipped server sourcemaps | Low–Medium | `tests/test_tarball_package_cli.ts`, Web UI smoke test |
| **P3** | Evaluate lazy/on-demand download for `assets/models/` (`140.22 MiB`) and excluding README-only flow `.webp` files from npm tarball (while keeping local repo/docs assets intact) | Major tarball size drop (`>150 MiB`), likely Quality improvement if size penalized | High (impacts offline installs) | Offline install & embedding test + `tests/test_tarball_package_cli.ts` |

---

## 8. Unresolved Questions / Evidence Not Obtainable

Issue #70 remains open and this Socket score investigation remains **inconclusive**. Because direct HTTP requests to `socket.dev` returned **HTTP 403** (Cloudflare challenge) and no `SOCKET_CLI_API_TOKEN` is configured, all three core evidence requirements remain outstanding:

1. **Exact Supply Chain Security score-change cause:** exact Socket **Supply Chain Security** rule(s) or inputs that changed, disappeared, were suppressed, or were recalculated between `konoha-mcp@2.2.34` and `konoha-mcp@2.2.35`.
2. **Actual Socket alerts and relevant scan metadata:** Socket.dev **scan timestamps**, **scanner/rule engine versions**, **per-rule alert counts** for `konoha-mcp@2.2.34` and `konoha-mcp@2.2.35`, and exact transitive package names, file paths, and line numbers for the `2.2.34` alert families cited in Issue #70 (`eval`, `dynamic require`, `unmaintained`, `trivial`, copyleft license findings).
3. **Precise explanation for the 4-point Quality deduction:** exact Socket **Quality 96** breakdown (whether caused by package size, transitive unmaintained/trivial alerts, or another metric).
