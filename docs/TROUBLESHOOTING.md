# Troubleshooting

Use this guide to fix setup, client connection, database, bridge, indexing, skill, and agent errors. Start with the quick checks below if this is your first run.

## First-Run Quick Checks

Run these three commands first. They verify Node.js, local runtime health, and client wiring in under 30 seconds:

```bash
node --version
konoha status
konoha doctor --yes
```

Find your symptom in the table below and run the matching fix:

| Symptom | Cause | Exact fix | Expected result |
|---|---|---|---|
| `konoha: command not found` | Your shell did not load `nvm` or the global npm `bin` directory on `PATH`. | Run `source ~/.nvm/nvm.sh` (Linux/macOS), `& "$env:NVM_DIR\nvm.ps1"` (PowerShell), or `npm i -g konoha-mcp@latest`. | `which konoha` (or `where konoha` on Windows) prints a path and `konoha --version` prints the release version. |
| `Konoha requires Node.js >= 24.0.0` | Active Node.js is older than `24.0.0` and lacks built-in `node:sqlite`. | Run `nvm install 24 && nvm use 24`, or install Node 24 LTS from [nodejs.org](https://nodejs.org/). | `node --version` prints `v24.x.x` or higher, and `konoha --version` exits `0`. |
| `Runtime not initialized. Run "konoha init --yes" first.` | The CLI is installed, but `~/.konoha/` has no runtime files or database yet. | Run `konoha init --yes` (or `konoha init --client=all` to wire coding clients too). | Setup creates `~/.konoha/dist/src/` and `~/.konoha/konoha.db`, then prints `Installation Complete!`. |
| Client does not list `konoha` or `aislop` | Client config is not synced yet, or your editor still holds an old config in memory. | Run `konoha doctor --yes`, then close and reopen your coding client completely. | `/mcp` (or `agy inspect`, `codex mcp list`, `cmd mcp list`) lists both `konoha` and `aislop`. |
| `signal: terminated` or port `19999` / `1404` busy | A leftover Node process still holds port `19999` (bridge) or `1404` (Web UI). | Free the port (`fuser -k 19999/tcp` on Linux/macOS, or `Get-NetTCPConnection -LocalPort 19999 \| ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }` in PowerShell) and restart your editor. | The port frees up and your coding client connects to `konoha` without errors. |
| Skills or code search return zero results | Skills are not migrated into SQLite yet, or the workspace has not been indexed. | Run `konoha migrate` for skills, and call `code_index({ root: "/absolute/path/to/repo" })` for code search. | `konoha status` lists indexed skills, and `code_status({})` reports indexed files and symbols. |

---

## Cross-Platform Install Issues

### ❌ `konoha` Command Not Found (nvm PATH Issue)

If `konoha` works in one shell but not another, your nvm PATH isn't being loaded. This is common on:
- **macOS**: Fresh terminal with nvm not in profile
- **Linux**: SSH sessions without interactive shell
- **Windows**: PowerShell without nvm-windows loaded

**Fix:**
```bash
# Linux/macOS
source ~/.nvm/nvm.sh
which konoha

# Windows PowerShell
& "$env:NVM_DIR\nvm.ps1"
where konoha
```

**Permanent fix for macOS/Linux:** Ensure this is in `~/.bashrc` or `~/.zshrc`:
```bash
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
nvm use stable
```

**Windows (nvm-windows):** Add to PowerShell profile:
```powershell
# Edit ~/.powershell/Microsoft.PowerShell_profile.ps1
nvm list
nvm use stable
```

---

### ❌ "Node.js is required but not found or outdated"

Konoha runs on a 100% pure Node.js runtime and requires **Node.js ≥ 24.0.0**. Python is not required or used.

The concrete failure is `bin/cli.ts` exiting before any runtime module loads:

```
Konoha requires Node.js >= 24.0.0 (found v22.x.x).
Install Node 24: https://nodejs.org/
```

Exit code is `1`. `engines.node` is `>=24.0.0` and must stay that way: `packages/kernel/src/sqlite_driver.ts` requires the built-in `node:sqlite`, which only ships in Node 24+. Do not widen it to `>=20`.

To install or update Node.js:
* **Linux/macOS (via nvm)**: `nvm install 24 && nvm use 24`
* **Windows (via nvm-windows)**: `nvm install 24` and `nvm use 24`
* Or download the LTS installer from the [official Node.js downloads page](https://nodejs.org/).

To verify your Node.js installation:
```bash
node --version  # Must be >= 24.0.0
```

---

### ❌ Stale legacy runtime mirrors or missing modules after upgrading to `v2.2.26` (`~/.konoha/dist/src/`)

- **Cause**: Pre-`v2.2.26` releases mirrored `src/` and subsystem directories directly under `~/.konoha/` (`mcp/`, `file_tools/`, `workflow/`, `src/`, `bin/`, and root `.js` entrypoints). Current releases deploy compiled TypeScript code under `~/.konoha/dist/src/` and workspace `packages/` / `apps/`, and prune pure legacy flat directories in `LEGACY_FLAT_RUNTIME_DIRS` (`src/deploy_runtime_prune.ts`) once `dist/src/` is present. Any legacy directory holding unexpected non-mirror user files is quarantined into `~/.konoha/backups/legacy-runtime-<timestamp>/` instead of deleted.
- **Fix**: run `konoha clean --no-vacuum` (or `konoha reinstall`), then `konoha doctor --yes` so stale root mirrors are pruned and client configs point at `~/.konoha/dist/src/file_tools_launcher.js`. Verify `~/.konoha/dist/src/file_tools_mcp.js` loads (`node -e "require(require('os').homedir()+'/.konoha/dist/src/file_tools_mcp.js')"`). If user files were quarantined during upgrade, inspect `~/.konoha/backups/legacy-runtime-<timestamp>/`.

---

### ❌ `Runtime not initialized. Run "konoha init --yes" first.`

- **Cause**: the package is installed but `~/.konoha` has no runtime yet. `bin/cli.ts` detects `Cannot find module '…/.konoha/…'` and replaces the raw stack with this message.
- **Fix**: `konoha init --yes`. Install mode notes: `npm i -g konoha-mcp@latest` (preceded by `npm config set allow-scripts=onnxruntime-node,protobufjs --location=user` if npm 11+ prompts for transitive scripts, or `npm install -g ./konoha-mcp-<version>.tgz` from a packed tarball) runs zero Konoha install lifecycle scripts:`playwright-core/bin/reinstall_msedge_*.ps1` cleanup runs automatically via custom installers (`scripts/install.sh`, `scripts/install.ps1`), `src/deploy_installer.ts`, lazy `bin/cli.ts` startup, and `bin/commands/upgrade.ts`, while `konoha init --yes` initializes `~/.konoha`.

---

### ❌ `npm error code EALLOWSCRIPTS` or npm 11+ `install-scripts` warning during a global install

- **Cause**: 2.2.19 and earlier declared a guidance-only `konoha-mcp` lifecycle script that caused stock npm to abort before linking the CLI; 2.2.20 to 2.2.36 shipped no lifecycle script, `v2.2.37` to `v2.2.39` temporarily invoked `postinstall_sanitize` via `scripts.postinstall`, and `feat/v2.2.40` removed `package.json#scripts.postinstall` again so `konoha-mcp` itself declares zero install lifecycle scripts. Transitive dependencies (`onnxruntime-node`, `protobufjs`) still carry separate postinstall scripts that npm 11+ flags (`allowScripts`) unless permitted.
- **Fix**: permit `onnxruntime-node,protobufjs` in user npm config (or pass `--allow-scripts=onnxruntime-node,protobufjs` one-shot) and install `konoha-mcp@latest`. Konoha's zero-network `dist/src/postinstall_sanitize.js` (`playwright-core` Windows `.ps1` cleanup) runs without any npm lifecycle hook via custom installers (`scripts/install.sh`, `scripts/install.ps1`), `src/deploy_installer.ts`, idempotent lazy `bin/cli.ts` startup, and `bin/commands/upgrade.ts`:
  ```bash
  npm config set allow-scripts=onnxruntime-node,protobufjs --location=user
  npm i -g konoha-mcp@latest
  # Or one-shot without persisting user npm config:
  # npm install -g --allow-scripts=onnxruntime-node,protobufjs konoha-mcp@latest
  konoha init --yes   # or: konoha upgrade
  ```
- **Note**: `konoha-mcp` declares zero `preinstall`/`install`/`postinstall` scripts on `feat/v2.2.40` and `feat/v2.2.41`. Running `konoha --version`, `konoha init --yes`, `konoha upgrade`, or `scripts/install.sh` / `scripts/install.ps1` invokes `postinstall_sanitize` automatically across both `npm` and `pnpm`. Both `bin/cli.ts` and `bin/commands/upgrade.ts` report sanitizer failures unconditionally to `stderr`, and the custom installers print `Next:` steps (`konoha init --yes` if skipped, `konoha doctor`, `konoha status`). Transitive `onnxruntime-node,protobufjs` warnings under npm 11+ are resolved by the `allow-scripts` step above.

---

### ❌ `Upgrade aborted: no package manager could install konoha-mcp@<version>.`

- **Cause**: candidate package managers (`npm`, `pnpm`, `yarn` ordered with the owning PM first under neutral `tmpdir` `cwd` isolation, `min-release-age=0`, and `--ignore-scripts` / `PNPM_HOME` retries), the validated direct npm registry `.tgz` URL fallback, and the `github:` fallback all failed to install the target; usually a missing/blocked package manager, unreachable registry, or non-writable global prefix.
- **Behavior**: the command exits `1`, leaves the existing installation and configuration modified by nothing, and does not continue into the runtime lifecycle. An `unverified` version read (`konoha --version` failing) also aborts the run rather than reporting a version it never confirmed.
- **Fix**: install directly, then re-run:
  ```bash
  npm config set allow-scripts=onnxruntime-node,protobufjs --location=user
  npm i -g konoha-mcp@latest
  konoha upgrade --yes
  ```
- **Windows / interrupted upgrade**: `~/.konoha/.upgrade_pending.json` marks an in-flight upgrade. If you see `Upgrade to <target> was interrupted. Re-run "konoha upgrade --yes".`, the previous run was killed mid-install (Windows cannot replace a running package, so it hits `EBUSY`). Startup still proceeds normally; just re-run the upgrade.

---

### ❌ `Upgrade verification failed: PATH 'konoha' reports v<old> but the installed package is v<new>.`

- **Cause**: the package install succeeded, but the `konoha` a shell would run is a different copy; a `~/.local/bin/konoha` shim, a pnpm or nvm shim, or another `bin` dir earlier on `PATH`. 2.2.19 printed "successfully upgraded" in this state while `konoha version` still reported the old version.
- **Behavior**: 2.2.20 and later exit `1` and name the winning path under `PATH resolves 'konoha' to:` instead of reporting a version it never confirmed. The same failure fires when nothing named `konoha` is on `PATH` after the install, or when the resolved binary prints no `Current Version:` line.
- **Fix**: find the shadowing copy and remove or update it, then re-run:
  ```bash
  which -a konoha        # every copy, in PATH order; the first one wins
  npm config set allow-scripts=onnxruntime-node,protobufjs --location=user
  npm i -g konoha-mcp@latest
  konoha upgrade --yes
  ```
  If the first entry is a shim you maintain, repoint it at the npm-installed CLI. Do not "fix" this by reordering `PATH` permanently; the next shell will just shadow it again.

---

### ❌ MCP tool returns `{"error":"invalid_arguments","message":"...","tool":"..."}`

- **Cause**: the `arguments` value could not be parsed into a JSON object, and the tool is not a delegation tool. Konoha returns a JSON-RPC *tool* error (`isError: true`) instead of a transport error so the client shows exactly what failed.
- **Not affected**: delegation tools (`genin`, `kage`, `jonin`, `anbu`, `chunin`, `tokubetsu_jonin`, `sannin`, `akatsuki`) accept bare prose and wrap it as `{ "task": "<text>" }`. `null`, `undefined`, and `{}` are treated as empty argument sets.
- **Fix**: send `arguments` as a JSON object. A JSON *string* works when it parses to an object; arrays and scalars are rejected.

---

### ❌ `File not found: <skill>/<reference>` from a `skill://` URI

- **Cause**: clients may request `<skill>/<file>` as well as `<skill>/references/<file>`; a tree installed only under `references/` fails the bare form.
- **Fix**: run `konoha migrate` (or `konoha doctor --yes`). Entry-point `.md` files are mirrored next to `SKILL.md` as well as under `references/`, and both URI forms resolve through the same lookup. Do not hand-create alias files:`src/templates/skills` and the installed tree must stay in exact parity.
- Path traversal requests (`../x`, `C:\x`, `..%2F`) are rejected with `invalid_skill_path` and never throw across the MCP boundary.

---

### ⚠️ `pnpm test:sandbox` refuses to run or fails immediately

- **Cause**: the gate needs a reachable Docker daemon; it builds `konoha-sandbox:local` from `docker/sandbox.Dockerfile` and runs the suite with the repository bind-mounted read-only at `/src`.
- **`Docker daemon is not reachable. Start Docker Desktop or the docker service.`**: Docker is not running or the CLI cannot talk to it. Start it, then re-run. The script never falls back to running the suite on the host; a host run would pass while the container path stays broken.
- **`Sandbox failed. Host working tree untouched; volumes kept for the next run.`**: a suite inside the container failed. Read the suite output above that line. The host `HOME`, `/tmp`, and working tree are unchanged, so nothing leaked out of the sandbox.
- **A stale pnpm store or Playwright browser set**: the two named volumes outlive the container. Reset them with `docker volume rm konoha-sandbox-pnpm-store konoha-sandbox-ms-playwright`; the next run repopulates them. Do not prune every volume on the machine.
- **Fast path**: `pnpm test:sandbox -- --lint` skips the suite, and `--no-build` reuses the existing image when only test files changed.
- **On Apple-silicon macOS without Docker Desktop**: `KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox` runs the same image through [Apple's `container`](https://github.com/apple/container). `The container CLI is not installed` means the signed package is missing; `The container runtime is not reachable` means `container system start` has not run since boot. Its volumes are named identically and are reset with `container volume delete <name>`; the run gets `--memory 4g` (`KONOHA_SANDBOX_MEMORY` overrides) because each `container` instance is a VM capped at 1 GiB. It is still a Linux guest; macOS host semantics only surface in a native `pnpm test`.

---

### ⚠️ `qa_blocked` / `playwright-not-installed` during QA

- **Cause**: Playwright is a **hard requirement for QA only**, and Konoha does not ship its own copy for QA. `qa_codify` and `qa_e2e_run` both shell out to the target project's runner (`pnpm exec playwright`), so the project must resolve Playwright and have its browser binary installed.
- **Effect**: `qa_codify` returns `{ ok: false, error: 'qa_blocked', reason: 'playwright-not-installed', fix: 'pnpm exec playwright install chromium' }` and emits no spec. `qa_e2e_run` returns the same reason before running any test. Every non-QA feature keeps working; this never blocks `konoha init`, `upgrade`, or `doctor`.
- **Fix**: in the target project, run `pnpm add -D @playwright/test` (if absent) then `pnpm exec playwright install chromium`. On Linux CI images add `--with-deps` for the shared libraries.
- **Do not** install Playwright globally or via `npx`: a second copy diverges from the project's pinned browser build and fails with version-skew errors that look like product bugs.

---

### 🖥️ Headed QA shows no window, or `qa_e2e_run` reports `qa_blocked`

- **`qa_blocked` / `playwright-not-installed`**: the target project has no working `@playwright/test`. Konoha runs the project's own Playwright on the host; the fix is the install, not a shorter path. In the target project: `pnpm add -D @playwright/test`, then `pnpm exec playwright install chromium`.
- **No window appears**: `CI` is set (headed is dropped on purpose) or the run is headless. Unset `CI` and pass `headed: true`. Under `KONOHA_HEADLESS_TEST=1` the Jonin preview also skips opening the system browser.
- **WebGL looks blank**: local Chromium renders WebGL with the host GPU, and falls back to its own software rasterizer where no driver is available. A blank canvas on a headless server is a driver problem, not a Konoha one.
- **`last_failed` finds nothing**: Playwright records `.last-run.json` in its output dir, which lives under `~/.konoha/tmp/qa/<run_id>/` per run. Pass `grep` to select tests, or point the project's output dir at a persistent path.
- **Artifacts location**: report, traces, and screenshots are host paths under `~/.konoha/tmp/qa/<run_id>/` and the project's `test-results/`. Nothing is remapped, because nothing ran outside the host.

---

### ⚠️ `The "pnpm" field in package.json is no longer read` / `ignored: "pnpm.auditConfig"`

- **Cause**: pnpm 12 no longer reads the `package.json#pnpm` block, and the `package.json#overrides` copy that duplicated the YAML was dead config (pnpm reads `pnpm-workspace.yaml#overrides`). Both were removed in 2.2.19.
- **Current state**: `pnpm-workspace.yaml` carries `overrides` and **no `audit:` key at all**, no ignore list, no suppressions. CVE-2026-93753 is not suppressed (pnpm 12 has no CVE-level suppression), `GHSA-gcqx-w48m-w2h4` (`deepmerge`) was withdrawn upstream on 2026-11-16 and resolves to 4.1.2 anyway, and `GHSA-fc5q-39xc-vjpf` is fixed in the tree by a patch rather than waived.
- **`GHSA-fc5q-39xc-vjpf` is patched, not ignored**: a repeated extglob whose body holds a bare wildcard compiled to nested unbounded quantifiers (`+(*a)` became `(?:[^/]*?a)+`) and backtracked exponentially on a short crafted string; 779 ms at 26 characters. `patches/picomatch@4.0.7.patch` makes `analyzeRepeatedExtglob` treat such a body as risky, so the extglob is emitted as literal text, and `tests/test_picomatch_redos_patch.ts` pins both the timings and the unchanged semantics of 20 realistic globs. Upstream published nothing past 4.0.7 and **withdrew the advisory on 2026-11-18**, so `pnpm audit --json` now reports no advisories at all while the resolved version string stays 4.0.7. The patch stays as defence in depth, and `tests/test_dependency_audit.ts` gates on *unapproved* advisories instead of pinning an exact set. Vendoring the package or overriding it to a git URL was rejected: `pnpm audit` does not evaluate `file:` dependencies at all, so a vendored copy at the vulnerable 4.0.7 still audits clean, which hides the package from the gate instead of fixing it.
- **Single root `package.json#overrides` entry (Option A, `feat/v2.2.41`)**: after `feat/v2.2.40` removed all root overrides, `feat/v2.2.41` restored solely `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` in `package.json#overrides` (matching `pnpm-workspace.yaml#overrides`) to eliminate the 6 un-overridden `@socketregistry/*`-overridable packages pulled via `@huggingface/transformers@4.3.2 -> onnxruntime-node@1.30.0 -> global-agent@4.1.11` in `konoha-mcp`'s own root resolution (`tests/test_dependency_posture.ts`, `tests/test_pnpm_config_migration.ts`). `pnpm-workspace.yaml` holds all other workspace overrides. Because `npm` and `pnpm` ignore `overrides` inside installed dependency manifests for downstream consumers, downstream apps scanning their own lockfile can optionally add `"globalthis": "npm:@socketregistry/globalthis@1.0.9"` to their own root `package.json#overrides` or `pnpm-workspace.yaml#overrides`. Do not re-add `package.json#pnpm` or unrelated root overrides.
- **Fix**: if you see the warning, you are on an old checkout. Pull 2.2.19+, run `pnpm install --frozen-lockfile`, and verify with `pnpm config get audit` → `undefined` (no `audit` key) plus `pnpm audit --json` → no advisories. That clean result is a withdrawn advisory, not a removed patch: `GHSA-fc5q-39xc-vjpf` was withdrawn upstream on 2026-11-18, and `patches/picomatch@4.0.7.patch` stays as defence in depth. See `docs/SECURITY.md` Section 9.1.

---

### ❌ "Server not installed" or "Database not found"

Starting with version `2.0.0`, Konoha features self-healing capabilities. Running any `konoha` command (or executing the `konoha doctor` command) will automatically bootstrap and repair missing files.

Alternatively, you can manually re-run the full installer script to verify all files are correctly created and configured:
```bash
npm exec --yes --package=konoha-mcp@latest -- konoha init --yes
# or, if konoha is installed globally:
konoha init --yes
```

---

### 🔌 MCP Server Not Detected in Antigravity

1. Check that the configuration file exists:
   ```bash
   # Linux/macOS
   rtk cat ~/.gemini/config/mcp_config.json

   # Windows (PowerShell)
   rtk cat $env:USERPROFILE\.gemini\config\mcp_config.json
   ```

2. Verify the `konoha` entry matches:
   ```json
   {
     "mcpServers": {
       "konoha": {
         "command": "node",
         "args": ["/home/youruser/.konoha/file_tools_launcher.js"]
       }
     }
   }
   ```

   On Windows:
   ```json
   {
     "mcpServers": {
       "konoha": {
         "command": "node",
         "args": ["C:/Users/youruser/.konoha/file_tools_launcher.js"]
       }
     }
   }
   ```

3. **Restart Antigravity IDE/CLI** so it reloads MCP configs on startup.
4. For CLI, run `agy mcp list` to verify `konoha` loaded cleanly without errors. Done.

---

### 🔌 MCP Server Not Detected in Cursor

1. Check that the configuration file exists:
   ```bash
   rtk cat ~/.cursor/mcp.json
   ```

2. Verify `konoha` and `aislop` entries are present (installed by `konoha init` or `konoha doctor --yes`).

3. Run the bootstrap hook manually (must exit 0):
   ```bash
   node ~/.konoha/cursor_bootstrap.js
   echo $?   # should print 0
   ```

4. **Restart Cursor**: open a new agent session after MCP config changes.

5. Run `konoha doctor --yes` to auto-repair Cursor MCP, subagents, hooks, and CLI permissions. See [SETUP-CURSOR.md](SETUP-CURSOR.md) for full Cursor setup.

---

### 💥 MCP Crashes with "signal: terminated" or "signal: killed" (Port 19999 Collision)

If you see `signal: terminated` or `signal: killed` when Antigravity / Cursor / Claude Code tries to load the `konoha` MCP server, it is likely due to a **Proxy Gateway Port Collision**.

The Konoha MCP server runs a background Bridge Gateway on port **19999**. If an orphaned Node process from a previous crashed session is still running and occupying port 19999, the new MCP server will instantly crash with `EADDRINUSE 127.0.0.1:19999`. The IDE MCP client catches this immediate exit and throws `signal: terminated`, placing the server in a permanent failed state for that session.

**How to fix:**
1. Kill any process holding port 19999:

   **Linux/macOS:**
   ```bash
   fuser -k 19999/tcp
   # OR
   lsof -i :19999
   kill -9 $(lsof -t -i :19999)
   ```

   **Windows (PowerShell):**
   ```powershell
   Get-NetTCPConnection -LocalPort 19999 -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
   # OR
   netstat -ano | findstr :19999
   taskkill /PID <pid> /F
   ```

2. **Restart your IDE / CLI Session completely** to clear the cached failed state of the MCP client.

---


### 🔌 MCP Server Not Detected in Claude Code

1. Check `~/.claude.json` for `mcpServers`:
   ```bash
   # Linux/macOS
   grep -A 20 mcpServers ~/.claude.json
   ```
2. Verify both `konoha` and `aislop` entries are present (installed by `konoha init` when the CLI is detected).
3. Run `/mcp` inside a Claude Code session to confirm `konoha` and `aislop` are connected.
4. If missing, run `konoha doctor --yes` to repair `~/.claude.json`, then restart Claude Code. Done.

**If the Claude Code CLI is not installed at all:** Konoha skips auto-setup by design. Install the CLI, then run `konoha init` (or `konoha doctor --yes` once it is installed) to merge the Konoha MCP entries; `docs/templates/claude-code.mcp.yaml` is the manual fallback for the global `~/.claude.json` → `mcpServers` entry.

Full walkthrough: [SETUP-MCP-CLIENTS.md](SETUP-MCP-CLIENTS.md).

---

### 📂 Working in the Konoha repo: skill not found

Project-local skills live in `.agents/skills/` (including `konoha`). Lookup reads that tree directly, so a fresh clone resolves project skills before any migration. After `git pull`:

```bash
konoha migrate
```

Run it to pick up ranked FTS5 search and reranking; it is not required for the skill to be found. Then agents should use `find_skill("konoha maintenance")` instead of reading `SKILL.md` directly. Confirm indexing with `konoha status` (expect `konoha` skill in the list). If `status` reports zero entries but `find_skill` still returns the skill, that is the dual-source path working as designed, not a fault.

---

### 📁 `konoha` MCP Not Working

**Symptoms:** Cursor shows `konoha` with **0 tools** or "not connected".

1. Verify files are installed:
   ```bash
   ls ~/.konoha/file_tools_mcp.js ~/.konoha/file_tools_launcher.js ~/.konoha/file_tools_router.js
   ```

2. Repair and refresh Cursor MCP config:
   ```bash
   konoha doctor --yes
   ```

3. **Cursor global** `~/.cursor/mcp.json` should use the cross-platform JS launcher:
   ```bash
   grep -A5 konoha ~/.cursor/mcp.json
   ```
   Expected: `"command": "node"` with `file_tools_launcher.js`.

4. Smoke test (Linux/macOS/Git Bash):
   ```bash
   node ~/.konoha/file_tools_launcher.js <<< '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
   ```
   **Windows (PowerShell):**
   ```powershell
   '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | node $env:USERPROFILE\.konoha\file_tools_launcher.js
   ```
   Expected: JSON listing **61 canonical tools**.

5. **Restart Cursor** after repair.

6. Run `konoha test`: expects all MCP integration tests to pass, plus `tests/test_*.ts` standalone suites.

**Common errors:**
- `Refused: requested span is N lines (max 500)`: narrow `read_file_range` window.
- `Showing 20 of 137 matches. Refine: add a term or path filter.`: expected; the footer always reports `showing X of Y`, and `token_efficient_grep` caps at 20 matches (hard cap 50). Narrow the pattern, add a `path` filter, or raise the limit.

---

### 🤖 Codex MCP Configuration Not Detected

1. Verify `~/.codex/config.toml` exists and contains `[mcp_servers.konoha]` and `[mcp_servers.aislop]`:
   ```bash
   rtk cat ~/.codex/config.toml
   ```

2. Run `konoha doctor --yes` or `konoha init --yes` to auto-repair the Codex TOML configuration and runtime contracts.

3. Restart Codex session to reload MCP servers from `config.toml`.

---

### 🧹 Zero-AI-Slop Gate (`aislop` MCP) Issues

1. **Workflow Delivery Blocked by Kage Review**:
   - **Symptom**: `run_mcp_workflow` returns `status: "blocked"`, or the Kage Reviewer Confidence Gate Report indicates `ai_slop_findings > 0` or `ai_slop_clean: false`.
   - **Reason**: The Zero-AI-Slop Gate is a hard pre-gate. Even with 100% test passing and 100% confidence, unsuppressed `ai-slop/*` findings prevent final delivery.
   - **Fix**: Re-delegate the flagged files to execution agents (`jonin` or `anbu`) to run `aislop_fix` or manually correct code hygiene issues until `aislop_scan` returns 0 findings and `kage_review.json` has `ai_slop_findings: 0` and `ai_slop_clean: true`.

2. **Missing `aislop` MCP Server**:
   - **Symptom**: Agent cannot call `aislop_scan` or `aislop_fix`, or `konoha doctor` reports `aislop` missing.
   - **Fix**: Run `konoha doctor --yes` to auto-register `aislop` across all installed clients (`Antigravity`, `Cursor`, `Claude Code`, `OpenCode`, `Command Code`, `Codex`, `Pi`, `OMP`). Ensure Node.js and `npx` are installed and available on PATH.

3. **Role Boundary Violations**:
   - **Symptom**: `genin` or `kage` attempts to call `aislop_fix` or `aislop_baseline`.
   - **Reason**: `genin` and `kage` are strictly read-only, while only execution agents (`jonin`, `anbu`) may run code modification tools such as `aislop_fix`. Read-only rule.

4. **`aislop` MCP Handshake Failure or npm 404 (`aislop-mcp`)**:
   - **Symptom**: `npm error 404 Not Found - GET https://registry.npmjs.org/aislop-mcp` or `handshaking with MCP server failed: connection closed: initialize response` during client startup.
   - **Reason**: Attempting to execute `npx aislop-mcp` prompts npm to search for a non-existent package named `aislop-mcp`. The binary `aislop-mcp` is packaged inside `aislop`.
   - **Fix**: Update MCP client configuration arguments to `args: ["-y", "-p", "aislop@latest", "aislop-mcp"]`. In `~/.codex/config.toml`, ensure `command = "npx"` and `args = ["-y", "-p", "aislop@latest", "aislop-mcp"]`. Run `konoha upgrade --yes` or `konoha doctor --yes` to automatically repair all 8 client configurations.

---

### 📊 `konoha agent status` Shows Wrong Counts

Agent attribution when the `agent` MCP parameter is omitted is resolved by `detectActiveAgent()` in `src/mcp/client_detection.ts`:

- **Antigravity**: Scans `~/.gemini/antigravity-ide/brain` and `antigravity-cli/brain` using recent `PLANNER_RESPONSE` transcripts (ignores `VIEW_FILE` noise). If `ANTIGRAVITY_CONVERSATION_ID` is set, scans stay isolated to the active session folder (Cursor projects excluded) so telemetry never leaks across sessions. Clean isolation.
- **Cursor**: Scans `~/.cursor/projects/*/agent-transcripts/` for `Task` `subagent_type`, subagent `[Agent] active` logs, or `[Konoha] orchestrator active`.
- **Claude Code**: Scans `~/.claude/projects/*/*.jsonl` for assistant message blocks containing subagent `[Agent] active` activation strings or Task delegation.

**Fixes:**
1. Pass `agent='genin'` (etc.) explicitly in `find_skill` / `get_skill` when possible.
2. Ensure subagents log `[<Icon> <AgentName>] active` at response start (e.g. `[🍃 Genin] active`, `[🌀 Kage] active`).
3. Run verification:
   ```bash
   node tests/test_agent_attribution.ts
   node tests/test_cursor_attribution.ts
   node tests/test_claude_attribution.ts
   ```

Unregistered names (`orchestrator`, `null`, tests) appear under **Direct Tool Calls**; this is expected.

---

### 🔍 FTS5 Search Returns No Results

1. Check if the skills have been indexed:
   ```bash
   konoha status
   ```

2. If "Total entries: 0" is displayed, re-run migration:
   ```bash
   konoha migrate
   ```

3. Confirm that skill files exist at `~/.agents/skills/`:
   ```bash
   ls ~/.agents/skills/*/SKILL.md
   ```

---

### 🧭 Code Search Returns Nothing or `degraded: true`

`code_search` answers from the FTS5 index inside `~/.konoha/konoha.db`, not from disk, so an empty result usually means the root was never indexed.

1. Check indexed roots with `code_status`, which reports `files`, `symbols`, `chunks`, `status`, and any `error` that stopped a failed run:
   ```
   code_status({})
   ```

2. Index the repository once (omitting `root` indexes the current working directory):
   ```
   code_index({ root: "/absolute/path/to/repo" })
   ```

3. A response carrying `degraded: true` means either SQLite FTS5 is unavailable/missing or semantic search is enabled (`KONOHA_SEMANTIC_SEARCH != 0`) while the embedding/rerank runtime is unavailable (for example offline mode without cached ONNX models, reporting `semantic_status: 'degraded'`). Intentional opt-out (`KONOHA_SEMANTIC_SEARCH=0`) runs lexical FTS5 retrieval with `semantic_status: 'disabled'` and `degraded: false`. When FTS5 is absent, search falls back to an unranked `LIKE` scan; slower and unordered, everything else unchanged. `code_status` reports `fts_available` and `semantic.available`; Node.js 24 bundles FTS5 on all supported platforms.

4. A file that clearly defines a symbol but returns no `code_symbol` hit is either outside the 16 supported code languages (JavaScript, TypeScript, Python, Go, Rust, C, C++, shell, SQL, PHP, Ruby, Kotlin, Swift, Dart, Elixir, Zig; note that `java`, `csharp`, and `lua` are intentionally excluded, while Markdown/JSON/YAML/TOML are indexed only as structured docs/config chunks without code symbol extraction) or was skipped by the filters:`node_modules`, `.git`, `dist`, `build`, `vendor`, binaries, `.min.js`, and any file over 1 MiB are never indexed.

---

### 🧷 `[konoha deploy] N client deployment(s) incomplete: …`

Init and `konoha doctor` now name every client whose configuration failed to write instead of swallowing the error.
The line goes to stderr and repeats the client plus the underlying message:

```
[konoha deploy] 1 client deployment(s) incomplete: codex: EACCES: permission denied, open '/home/<you>/.codex/config.toml'
```

Inspect the reported client name first. Each one is independent; the rest of the deploy already succeeded, so fix only that
target and re-run `konoha init --client=<client>`. For a permission error, inspect ownership and mode before
changing anything (`rtk ls -l <path>`), back the file up, and fix the owner or mode only if it is a file you
created. Do not re-run the full install for a single client.

---

### 🧟 A subagent profile will not update, and `~/.claude/agents/` holds `.konoha-proposed` files

Konoha never overwrites an agent profile it does not own. When the file on disk is missing its
`generated_by: konoha` marker, the deployer parks its own copy beside the live one as `<name>.md.konoha-proposed`
and leaves the existing file in place. The live file therefore keeps winning, and an old profile stays in service.

`konoha doctor` reports these under **Agent Profile Conflicts**, with a three-way verdict:

| Verdict | Meaning | Action |
|---|---|---|
| `identical` | parked copy matches the live file | none |
| `stale` | the live file is Konoha's own and differs from the parked copy; the parked copy is leftover | none; the residue is safe to remove |
| `foreign` | the live file was written by something else, or could not be read | decide: keep it, or delete it and re-run `konoha init` |

Compare the two files before deciding: `rtk diff <name>.md <name>.md.konoha-proposed`.

Konoha will not delete either file for you. Inspect with `rtk grep -n generated_by ~/.claude/agents/<name>.md`:
a Konoha-owned profile carries the marker on line 1.

---

### 🚫 `/konoha` does not appear in a client's command menu

`konoha doctor` prints **Slash Command (/konoha)** with the clients that have Konoha's prompt file installed, and
**Slash Command Coverage** with the ones that do not. Doctor only reads: it reports what is on disk and never
writes a command file, so a WARNING there is fixed by `konoha init`. A missing entry means one of three things:

1. **The client's config root does not exist**: the deployer writes nothing into a home config directory it cannot confirm.
   Start the client once so it creates its global config directory under `$HOME`, then re-run `konoha init`.
2. **The client is unsupported**: Pi and Antigravity have no prompt directory Konoha can write to. Pi loads
   commands only through its extension packaging.
3. **You own the file**: a `konoha.md` without Konoha's marker is left untouched and reported as user-owned.
   Delete it or merge your content, then re-run `konoha init`.

Codex and OMP share `~/.codex/prompts/konoha.md`; that single file is expected, not a missing OMP entry.

---

### 🥷 Agent Still Loading SKILL.md Files Directly

The agent's instructions must be updated. Check the following:

1. `~/.gemini/GEMINI.md`: should contain `konoha` reference rules rather than "Load and follow".
2. IDE User Rules: should match `GEMINI.md`.
3. If needed, re-run `konoha init --client=all` to regenerate both files cleanly. Done.

---

### 🚫 "Permission denied" Errors

On Linux/macOS, ensure the files are readable:
```bash
chmod 644 ~/.konoha/file_tools_mcp.js ~/.konoha/file_tools_launcher.js ~/.konoha/file_tools_router.js
chmod 644 ~/.konoha/konoha.db
```

---

### 🚫 MCP tools/call returns `{"error":"Unknown tool: get_file_structure"}` (or `file_info`, `read_file_head`, ...) (`fixed in v2.0.0-beta.7`)

- **Cause**: The client's `konoha` MCP entry pointed at `~/.konoha/server.js`, whose tool manifest advertises the bounded file tools but whose dispatcher did not implement them (they live in `file_tools_router.js`). Pi's initial registration hit exactly this.
- **Fix**: Two-layer:
  1. `src/mcp/tool_dispatch.ts` now delegates the six bounded file tools to `file_tools_router.dispatchTool`, so `server.js` serves every tool it advertises (verified live via JSON-RPC).
  2. `src/pi_manager.ts` registers Pi's `konoha` entry against `~/.konoha/file_tools_launcher.js` (the same topology as Antigravity/Cursor/Claude Code), which serves all 61 canonical tools.
- **If it persists**: re-run `konoha init --client=pi` (or `konoha init --client=all`), fully restart the client, and verify `~/.pi/agent/mcp.json` (or the client's MCP config) points `konoha` at `file_tools_launcher.js`.

---

### ℹ️ Pi reports `[Skill conflicts] ... ✗ skipped` on startup (`informational, no action needed`)

- **Cause**: Konoha seeds packaged skills into the global `~/.agents/skills/` and indexes them into `~/.konoha/konoha.db`.
- **Behavior**: Pi automatically resolves the active skill set without duplicating context.
- **Action**: None. The warnings are informational.
- **Workflow note**: if Pi "executes tasks by itself" instead of using the Konoha workflow, ensure the runtime contract is deployed:`konoha doctor --yes` should show `✔ Pi (pi.dev)`, and `~/.pi/agent/AGENTS.md` must contain the `Konoha Workflow Mandate (Pi)` section (re-run `konoha init --client=pi` to deploy it). The mandate instructs Pi to route through `sannin` with structured task arguments and use Konoha MCP skill tools instead of the native `/skill:` mirrors.

---

### 🚫 Resumed sessions stop using the Konoha workflow (`fixed in v2.0.0-beta.7`)

- **Cause**: Contracts/rules are injected at session **start**; on `--resume`/`--continue` the existing conversation history dominated and nothing re-engaged the Konoha workflow mechanically.
- **Fix**: Claude Code runs the Konoha **workflow reminder** on `UserPromptSubmit` and `SessionStart` (`resume|compact|clear`), gated by `hook-base` so it activates for `/konoha` / `/@<ninja>` invocations and stays sticky across subsequent turns and resumed sessions while passing non-Konoha prompts through untouched. Pi/Codex re-read the deployed `AGENTS.md` (contract + Workflow Mandate) on startup; Cursor's `konoha.mdc` uses `alwaysApply: true`; Antigravity's per-prompt `prompt_hook` emits scoped workflow reminders without writing session files.
- **If it persists**: re-run `konoha init --client=claude` (or `konoha init --client=all`), fully restart the client, and confirm `~/.claude/settings.json` contains a `UserPromptSubmit` entry with `workflow_reminder.js`. Hooks re-arm it.

---

### 🚫 `File not found: <workspace>/prompt.md` (or `plan.md`, ...) (`retired: file-based IPC removed`)

- **Cause**: Legacy file-based IPC artifacts (`prompt.md`, `delegate.md`, `delegated.md`, `finding.md`, `findings.md`, lowercase `plan.md`, `result.md`, `final_report.md`) are retired and rejected by Konoha runtime guardrails. Live workflow state travels through structured MCP tool arguments (`sannin`, `report_from_agent`, `get_task_evidence`), persistent SQLite LangGraph checkpoints (`KonohaCheckpointSaver`), append-only JSONL records in `contract.jsonl` (mirrored to SQLite `sdlc_contracts`), and the active task-status projection `status.json` inside the **task directory** (`~/.konoha/tmp/<client>/<session>/scratch/tasks/<task_id>/`), never via retired markdown files in the workspace root. (Uppercase managed workspace `PLAN.md` is a separate Gate 1 human-review artifact, not legacy file-based IPC.)
- **Fix**: never create or read `prompt.md`, `delegate.md`, `delegated.md`, `finding.md`, `findings.md`, lowercase `plan.md`, `result.md`, or `final_report.md`. Pass task instructions via structured MCP arguments and report completion via `report_from_agent`. Use `get_resolved_task_dir` and `get_task_evidence` to inspect live structured state (`status.json` as the active task-status projection, `contract.jsonl` / `sdlc_contracts`, and `kage_review.json` when reviewing).

---

### 🪞 Cursor Skills Mirror Missing or Stale

Konoha does not create `~/.cursor/skills/` mirrors or symlinks. Skills are indexed in SQLite and Cursor loads content through Konoha MCP.

**Symptoms:** Cursor cannot find a newly added skill.

**Fix:**
1. Run `konoha doctor --yes` to repair MCP and generated rules.
2. Run `konoha migrate` after adding or editing a skill, to refresh the FTS5 index. An unmigrated skill still resolves from `.agents/skills`, so this step buys ranking rather than access.
3. Verify the session calls `konoha.find_skill` and `konoha.get_skill`; do not create a filesystem mirror.
4. On Cursor session start: `cursor_bootstrap.js` self-heals MCP, generated rules, and RTK state (fail-open).

---

### 🍎 macOS-Specific Issues

* **`~/.konoha` paths that work on Linux fail on macOS**: `os.tmpdir()`, `os.homedir()`, and any caller-supplied path may
  resolve through `/var` → `/private/var`, and APFS is case-insensitive by default. Two paths that name the same
  directory can differ as strings, so a containment check (`startsWith(allowedRoot)`) rejects a legitimate path and a
  cache key derived from the string misses.
  - **Symptom**: `build_from_source` returns `Source directory outside workspace: <path>`, or a sandbox test reports two
    identical project hashes for different projects.
  - **Fix**: resolve real paths before comparing:`src/mcp/build_spec_common.ts` applies `fs.realpathSync` to both the
    workspace and `~/.konoha` before building `allowedRoots`. Anything comparing `HOME`-derived paths must do the same.
* **Headless Forma 3D 3D Toolchain & Pure-Script Studio (Zero Blender)**: Legacy Blender LTS / `dcc-mcp-blender` installation is retired. `konoha init`, `/3d/setup`, and `/yamanaka` run **headless Forma 3D** (`forma-3d` / `forma-mcp`) and **Pure-Script 2D/3D Studio** (`Three.js` + `Manifold-3D`) with zero manual `.dmg` mounts or Blender binary dependencies. Check toolchain health via `/3d/setup` or `konoha doctor`.
* **`EACCES` on `~/.konoha` after a GUI install**: a daemon started from a terminal inherits that shell's TCC grants, so
  the same command may succeed in Terminal and fail from a launch agent. Check with `ls -leO@ ~/.konoha`.

---

### 💻 Windows-Specific Issues

* **Paths**: Windows file paths use backslashes by default. The installer handles this automatically, but if you manually edit `mcp_config.json`, use forward slashes or double backslashes:
  ```json
  {
    "command": "node",
    "args": ["C:/Users/youruser/.konoha/file_tools_launcher.js"]
  }
  ```

* **Pure Node.js Runtime**: Konoha runs 100% pure Node.js (`file_tools_launcher.js` / `server.js`) via built-in `node:sqlite`. No Python installation, Python processes, or Python bridges are needed.
* **nvm-windows**: Konoha works with [nvm-windows](https://github.com/coreybutler/nvm-windows). If `konoha` is missing after switching Node versions, re-run:
  ```powershell
  nvm use <version>
  npm config set allow-scripts=onnxruntime-node,protobufjs --location=user
  npm i -g konoha-mcp@latest
  ```
* **Antigravity on Windows**: Antigravity IDE/CLI primarily supports macOS and Linux. Windows users should use [WSL2](https://learn.microsoft.com/en-us/windows/wsl/install) for full integration. Native Windows support is limited.
* **Cursor on Windows**: Works natively on Windows; ensure `node` is on PATH.
* **`konoha upgrade` Freezes or Hangs**:
  - **Symptom**: `konoha upgrade` hangs indefinitely while setting up client extensions.
  - **Reason**: Remote `git clone` or network operations hanging or blocked on Windows without pre-bundled extensions, or child processes waiting on interactive stdin.
  - **Fix**: As of `v2.0.0-beta.3`, Konoha uses in-process upgrade execution with pre-bundled VSIX prioritization, non-blocking `stdio: ['ignore', 'pipe', 'pipe']`, and a 180s safeguard timeout.
* **`Token Efficient Grep: FAILED` with Proxy Gateway Output on Port 20000**:
  - **Symptom**: Running `konoha test` displays `✗ Token Efficient Grep: FAILED - [gateway] Proxy Gateway running on http://127.0.0.1:20000`.
  - **Reason**: The test runner subprocess inherited `KONOHA_DAEMON=1` from the environment, triggering an attempt to spawn the local proxy gateway server during unit tests. Additionally, unnormalized Windows backslashes with trailing separators caused python argument parsing failures.
  - **Fix**: `bin/cli.ts test` sanitizes the test environment (`delete testEnv.KONOHA_DAEMON`), path separators are normalized to forward slashes with trailing separators stripped, and Python launcher resolution prioritizes `py -3`.
* **`Failed to initialize skills database: spawnSync py -3 ENOENT` on Windows**:
  - **Symptom**: During `konoha upgrade`, `konoha init`, or `konoha migrate` on Windows, execution fails with `✗ Failed to initialize skills database: spawnSync py -3 ENOENT`.
  - **Reason**: Windows systems using the Python launcher (`py.exe`) returned `'py -3'` from detection. Passing this string directly into `child_process.spawnSync` caused Node to look for an executable literally named `py -3.exe`.
  - **Fix**: Resolved in `v2.0.0-beta.4` by introducing `spawnPythonSync` and `normalizeCommand` in `src/platform_utils.ts`, ensuring commands with prefix arguments are automatically separated into the base executable (`py`) and prefix arguments (`-3`).
* **`konoha upgrade` or `init` Still Displays Previous Version Due to Git/Package Caches**:
  - **Symptom**: After running `konoha upgrade` or `konoha init --force`, the version displayed remains on an older pre-release (e.g. `2.0.0-beta.3`).
  - **Reason**: Global package managers (`pnpm`, `npm`) cache git checkouts in their global store links (e.g. `pnpm/store/v11/links/@/Konoha/`), or reuse dirty temporary git repositories.
  - **Fix**: As of `v2.0.0-beta.4`, Konoha automatically runs `purgePackageCaches` during `init --force` and Stage 1 of `upgrade`. It runs `pnpm store prune`, cleans npm/yarn caches, severs stale global store hardlinks with unlinking, and enforces `--prefer-online --no-cache`.
* **Excessive Token Consumption / Prompt Loop in IDE (`retired: file-based IPC removed`)**:
  - **Symptom**: Legacy agents re-read `prompt.md` repeatedly on every tool call, consuming thousands of tokens.
  - **Reason**: Retired file-based IPC pattern; session context now arrives as structured MCP arguments.
  - **Fix**: Never write or read `prompt.md` / `delegate.md` / `result.md`. The session prompt hook emits no files; ephemeral notifications fire once for fresh user inputs awaiting an initial response, and preview limits in `find_skill` were reduced to 500 characters.
* **`Token Efficient Grep: FAILED - Path outside workspace` or Timeout on Windows (`v2.0.0-beta.5`)**:
  - **Symptom**: On Windows systems, running `konoha test` displays `✗ Token Efficient Grep: FAILED - [gateway] Proxy Gateway running on http://127.0.0.1:20002` or `Path outside workspace: D:\...`.
  - **Reason**: On Windows NTFS drives, Node `realpathSync` produces extended prefix paths (`\\?\D:\...`). Python's `os.path.commonpath` threw `ValueError: Paths don't have the same drive` comparing `d:` and `\\?\d:`. Furthermore, Windows command-line argument quoting rules under `py.exe` corrupted backslashes in JSON payloads, and scanning 4,700+ reference files in `src/templates/skills` caused 60-second timeouts.
  - **Fix**: Resolved in `v2.0.0-beta.5` by introducing `stripWinExtendedPrefix` and `_strip_win_prefix` across Node and Python runtimes, adding an `os.path.relpath` fallback, transporting JSON payloads safely via child process `stdin` with `PYTHONIOENCODING=utf-8`, and adding `'references'` and build caches to `SKIP_DIR_NAMES`.
* **`Failed to initialize skills database: spawnSync python3 ETIMEDOUT` during `konoha upgrade --force` (`v2.0.0-beta.5`)**:
  - **Symptom**: At Stage 5 (Seeding Default Subagent Skills to SQLite FTS5), the upgrade aborts with `✗ Failed to initialize skills database: spawnSync python3 ETIMEDOUT` and exits 1.
  - **Reason**: The Stage 5 retry only re-ran the migration with `--skip-embeddings` when that flag was *not already present*; but `konoha upgrade` always passes `--skip-embeddings` internally, so a timeout (typically from re-indexing hundreds of reference `.md` files in large skill trees on a slow or loaded machine) had no fallback and hard-exited.
  - **Fix**: Resolved in `v2.0.0-beta.5` with a three-attempt progressive fallback chain: (1) full migration, (2) unconditional retry with `--skip-embeddings`, (3) `--skills-only --skip-embeddings` which seeds only `SKILL.md` entries and defers reference indexing to a later `konoha migrate`. The SQLite schema verification is now the sole completion gate, so upgrade/init succeed with a `Reference indexing deferred` warning instead of failing. Additionally, `migrate.py` enforces a `KONOHA_MIGRATE_TIME_BUDGET` (default 150s) that defers remaining non-required skills gracefully and always exits 0.
* **`Error auto-migrating project skills ... FOREIGN KEY constraint failed` in server logs**:
  - **Symptom**: The MCP server logs `[mcp konoha] Error auto-migrating project skills from <dir>: FOREIGN KEY constraint failed` during initialization, and project-scoped skills are never ingested into `skills.db`.
  - **Reason**: `src/server.py:_migrate_skill` deleted parent `skills` rows without first removing dependent `skill_chunks` rows. With `PRAGMA foreign_keys=ON` (enforced by `src/db.py`), any chunk row referencing the deleted skill name aborted the whole per-directory transaction.
  - **Fix**: Resolved in `v2.0.0-beta.5` by applying dependent-rows-first deletion at all four delete sites in `_migrate_skill` (matching the canonical pattern already used in `src/migrate.py` since beta.2). If the error persists after upgrading, run `konoha init --force` to redeploy the fixed `server.py` to `~/.konoha/`.
* **`The value of "timeout" is out of range. It must be an unsigned integer. Received NaN` on `konoha migrate --rebuild-embeddings` (`v2.2.3`)**:
  - **Symptom**: Running `konoha migrate --rebuild-embeddings` or `konoha embed` aborts with `✗ Migration failed: The value of "timeout" is out of range. It must be an unsigned integer. Received NaN` followed by `↯ Migration timed out; run "konoha migrate" again to finish remaining references.`
  - **Reason**: `MIGRATION_TIMEOUT_MS` was omitted from the exports of `bin/lib/paths.ts`, evaluating to `undefined` in `bin/commands/migrate.ts`. The expression `Math.max(MIGRATION_TIMEOUT_MS, 300000)` produced `NaN`, causing Node.js `child_process.spawnSync` to throw `ERR_OUT_OF_RANGE`.
  - **Fix**: Resolved in `v2.2.3` by exporting `MIGRATION_TIMEOUT_MS = 180000` from `bin/lib/paths.ts` and adding defensive normalization (`Number.isFinite(raw) && raw > 0 ? raw : 180000`) across `migrate.js`, `init.js`, `doctor.js`, and `runtime.js`, allocating 600s for dense vector embedding generation. The hardcoded 180000 literal is superseded in 2.2.32: `MIGRATION_TIMEOUT_MS` and `DEFAULT_MIGRATION_TIMEOUT_MS` now resolve from `install_build_migrate_timeout_ms` (`1800000` ms / `1800 s` default) through `bin/lib/config_defaults.ts`.
* **`↯ Migration timed out; run "konoha migrate" again to finish remaining references` on a large skill tree**:
  - **Symptom**: `konoha migrate`, `konoha embed`, or the migrate stage of `konoha upgrade` stops partway and asks to be re-run, even though the surrounding step waited 15 to 30 minutes.
  - **Reason**: earlier releases capped the embedding pass below `INSTALL_BUILD_MIGRATE_TIMEOUT_MS` (`1800000` ms), or stalled inside long ONNX inference passes without batched progress yielding.
  - **Fix**: in 2.2.32+ the default migration/upgrade timeout budget is `1800 s` (`1800000` ms) and `konoha embed` enforces a bounded ONNX worker timeout (`EmbedOptions.chunkTimeoutMs`). On an especially slow or large tree, override with `KONOHA_MIGRATE_TIME_BUDGET=1800 konoha migrate`; `konoha migrate` is resumable and indexes only missing chunks.

* **Severe Token-Burn on Website & Mockup Build Requests (`build_from_text` / `build_from_source`)**:
  - **Symptom**: A single call to `build_from_text` or `build_from_source` returned over 100 KB (~26,000 tokens), causing context overflow and burning API quotas.
  - **Reason**: `_load_skill_content_for_build` dumped the full raw markdown of 5 full framework skills (~90 KB) into the response, accompanied by 2-space indented JSON formatting.
  - **Fix**: Resolved in `v2.0.0-beta.5` by replacing raw markdown dumps with token-efficient SOP previews (≤400 chars) that direct agents to load full reference manuals on demand via `konoha.get_skill`, cutting build payload sizes down to ~15 KB (an 85.2% direct context reduction saving ~22,000 tokens per request).

* **`Execution error: a.instructions.includes is not a function` in `konoha status` (`v2.0.0-beta.6`)**:
  - **Symptom**: Running `konoha status` fails to list subagents and displays `Subagents (Naruto Ninja Ranks): ✗ Execution error: a.instructions.includes is not a function`.
  - **Reason**: The lightweight YAML parser in `bin/lib/yaml_utils.js` and `src/db_agents.ts` treated unindented following keys (e.g. `instructions:\ntools:`) as empty object dictionaries `{}` or arrays `[]` rather than empty strings `""` when evaluating empty scalar YAML fields.
  - **Fix**: Resolved in `v2.0.0-beta.6` by fixing empty scalar termination logic in `bin/lib/yaml_utils.js` and `src/db_agents.ts`, and adding defensive type guards `(typeof a.instructions === 'string' ? a.instructions : '')` in `src/agent_manager.ts`.
* **High CLI Latency & Slow Execution on Every `konoha <command>` (`v2.0.0-beta.6`)**:
  - **Symptom**: Commands like `konoha status`, `konoha list`, or `konoha test` take 7 to 10 seconds to respond even when idle.
  - **Reason**: `needsReferenceLoadingUpgrade()` checked if instructions were non-empty but lacked the check for `'exact reference names'`, causing `sannin` to continuously detect an upgrade needed on every single CLI run. This triggered full multi-client re-deploy loops, repeated SQLite queries, and expensive child-process spawning on every invocation.
  - **Fix**: Resolved in `v2.0.0-beta.6` by adding strict check for `'exact reference names'` in `needsReferenceLoadingUpgrade()`, replacing `konoha agent list-compact` child processes with direct YAML parsing (<0.5ms), adding an in-memory mtime cache to `_getDbSkills()`, and caching auto-setup state in `.auto_setup_state.json`. CLI response time dropped from 7.7s to 0.28s (a 27x speedup).
* **Missing Global Binary after `konoha upgrade` on Linux / Mac (`v2.0.0-beta.6`)**:
  - **Symptom**: Running `konoha upgrade` succeeds, but subsequent commands fail with `bash: /home/<user>/.local/share/pnpm/konoha: No such file or directory`.
  - **Reason**: `addPnpm` prematurely ran `pnpm remove --global konoha` which deleted existing global binary symlinks, and passed the invalid `--prefer-online` npm flag to pnpm.
  - **Fix**: Resolved in `v2.0.0-beta.6` by preserving existing binaries during pnpm global installation, removing `--prefer-online`, and introducing automated post-upgrade global symlink reconciliation.
* **`MCP server connection closed unexpectedly: signal: terminated` during startup / migration (`v2.0.0-beta.7`)**:
  - **Symptom**: When Antigravity or another MCP host launches `konoha`, the server crashes or closes with `signal: terminated`.
  - **Reason**: Background skill auto-migration in `src/migrate.ts` output status messages (e.g. `✓ references/...`) via `console.log` directly onto `process.stdout`. In MCP stdio mode, `stdout` is strictly reserved for JSON-RPC messages; raw plaintext corrupts the stream and causes host disconnect.
  - **Fix**: Resolved in `v2.0.0-beta.7` by routing all non-protocol diagnostics and auto-migration logs to `process.stderr` whenever running in MCP server or client mode, keeping `process.stdout` 100% clean for JSON-RPC frames.
* **`Forbidden: Invalid or missing X-Konoha-Web-Token CSRF header` in Web UI (`v2.0.0-beta.7`)**:
  - **Symptom**: Saving bridges, embedding skills, or editing persona memories in the Web UI returns HTTP 403 Forbidden.
  - **Reason**: All state-mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) require the session CSRF token to prevent cross-site request forgery attacks.
  - **Fix**: Resolved in `v2.0.0-beta.7` by issuing the session token as an `HttpOnly` + `SameSite=Strict` cookie (`konoha-web-token`) and exposing the CSRF token through `GET /api/v1/csrf`; the Web UI (`apps/web/src/lib/api.ts`) fetches the token at runtime, keeps it in memory only, and attaches it via `X-Konoha-Web-Token` on all API mutations. The token is no longer injected into `index.html`, so it never leaks through the served HTML.
* **`ENOENT: no such file or directory` when running `konoha ui start` / `ui build` from installed runtime (`v2.0.0-beta.7`)**:
  - **Symptom**: Running `konoha ui start` from an arbitrary directory fails with `spawn ENOENT`.
  - **Reason**: The CLI resolved `apps/web` relative to the installed runtime location (`~/.konoha/bin/cli.ts`), pointing to a non-existent `$HOME/apps/web`.
  - **Fix**: Resolved in `v2.0.0-beta.7` by pre-building the Web UI production distribution (`apps/web/build`), copying it into `~/.konoha/apps/web/build` during `init`, and introducing `resolveWebUiDir()` in `src/deploy_utils.ts`.
* **Pi (pi.dev) free-running multi-step work without sannin router (`v2.0.0-beta.7`)**:
  - **Symptom**: The Pi coding agent does not route tasks through the `sannin` structured workflow.
  - **Reason**: Pi lacked the Konoha runtime contract and workflow mandate in its global context file.
  - **Fix**: Resolved in `v2.0.0-beta.7` by deploying the full Konoha runtime contract + Pi Workflow Mandate in `~/.pi/agent/AGENTS.md`.
* **Workflow Abandoned on Session Resume across coding clients (`v2.0.0-beta.7`)**:
  - **Symptom**: When resuming an existing conversation with `--resume` or `--continue`, agents bypassed the Konoha workflow.
  - **Reason**: Contracts are loaded at session start, but session resume lacked a re-engagement trigger.
  - **Fix**: Resolved in `v2.0.0-beta.7` by registering `src/workflow/sannin-orchestrator/workflow_reminder.js` as UserPromptSubmit and SessionStart hooks (`resume|compact|clear`) for Claude Code and Command Code.
* **Pi (pi.dev) `[Skill conflicts]` warning at startup (`v2.0.0-beta.7`)**:
  - **Symptom**: Running `pi` in a project with `.agents/skills` prints `[Skill conflicts]` collisions between global user skills (`~/.agents/skills`) and project local skills (`.agents/skills`).
  - **Reason**: Pi scans both global and local skill directories; identical mirror copies on disk have different physical file paths, causing Pi to log collision diagnostics.
  - **Fix**: Resolved in `v2.0.0-beta.7` by updating `konoha-blocker.ts` in `~/.pi/agent/extensions/` to monkeypatch `DefaultResourceLoader.prototype.getSkills` and `updateSkillsFromPaths`, filtering out benign collision diagnostics while keeping all skills fully accessible.
* **Orphaned `konoha` MCP servers pile up in `ps` (`v2.2.20`)**:
  - **Symptom**: `ps aux | grep file_tools_launcher` shows several `konoha` MCP processes, each holding over a gigabyte, after switching clients or restarting an IDE.
  - **Reason**: the server's only exit was the stdio `readline` `close` event. A client that dies without closing its stdin (inherited stdio, or another process holding the pipe write end) left the server running with no client behind it; daemon mode had no exit at all, so one accumulated per `init` or gateway restart.
  - **Fix**: resolved in `2.2.20` by `packages/kernel/src/mcp_orphan_guard.ts`. The stdio server exits when its parent disappears (`ppid` becomes 1, polled every `mcp_orphan_parent_poll_ms` = 30 s) or after `mcp_stdio_idle_timeout_ms` = 4 h with no request line; the bridge daemon exits when a newer live daemon claims `bridge.pid` (`mcp_daemon_superseded_poll_ms` = 30 s). Windows does not reparent children, so the idle budget is the safety net there. Killing the leftovers manually is still safe: `konoha clean` prunes dead PIDs.
* **Web UI keeps serving the previous build after `npm install -g` + `konoha init` (`v2.2.20`)**:
  - **Symptom**: The runtime under `~/.konoha` is current (`konoha version` is right), but the browser still loads the old UI, and `/` references asset hashes that no longer exist on disk.
  - **Reason**: the daemon caches the SvelteKit handler in-process at startup. `init` treated an active port as "already started" and skipped the restart, so the old build stayed in memory.
  - **Fix**: Ctrl+C the terminal and run `konoha ui start` again. The server caches the SvelteKit handler at startup, so nothing short of a restart picks up a new bundle. `init` and `upgrade` never start or restart it.
* **Web UI Port 1404 Process Duplication or Warnings on New Terminal Tabs (`v2.0.0-beta.7`)**:
  - **Symptom**: Opening new terminal tabs or running `konoha ui start` when already running shows `warn` warnings or leaves orphaned daemon processes in `ps aux`.
  - **Reason**: `cmdUiStart` logged active instances as warnings instead of informational status, and dead PID files were not cleaned up if processes exited abruptly.
  - **Fix**: `konoha ui start` probes the port before binding and exits 1 with `already running` when a listener is present, so a duplicate cannot start. `cmdUiStop` prunes dead PID files and cleans orphaned listeners.
* **SDLC Task Delivery Deadlock in Long-Running Persistent Sessions (`v2.0.0-beta.7`)**:
  - **Symptom**: Sannin routes a task, execution succeeds, but the Kage delivery review gate returns `status: "blocked"` with `Kage review did not approve all completed tasks` even though all current tasks passed validation.
  - **Reason**: The SDLC task completion check in `workflowReviewApproved` queried `listTasks({ sessionId })` across the entire session table. In persistent clients (Antigravity CLI/IDE with a long-lived conversation ID), leftover or unverified tasks from earlier prompts in that same session falsely blocked the active workflow from completing.
  - **Fix**: Resolved in `v2.0.0-beta.7` by strictly scoping Kage's SDLC delivery gate to the root task container (checking for non-failure/non-blocked status while excluding it from self-deadlock) and the subtasks belonging specifically to the active workflow (`status.tasks`).
* **Web UI `/agents` Missing Embedded & Official Skills (`v2.0.0-beta.7`)**:
  - **Symptom**: In the SvelteKit Web UI `/agents` page, subagent cards do not show their official skills or embedded reference capabilities.
  - **Reason**: The skills list was querying without agent name mapping and default pagination in `GET /api/v1/skills` truncated the returned list at 100 items.
  - **Fix**: Resolved in `v2.0.0-beta.7` by introducing `getSkillsForAgent` helper, rendering active embedded skills with badges and smooth inside-card scrolling (`max-h-56 overflow-y-auto`), and increasing the API default pagination limit to 500.
* **Fragmented Savings Telemetry in TUI & UI (`v2.0.0-beta.7`)**:
  - **Symptom**: Running `konoha savings` displayed cluttered per-client provider invocation tables that distracted from visual token reduction metrics.
  - **Reason**: Legacy provider breakdown tables duplicated client stats rather than aggregating into the core token optimization metric.
  - **Fix**: Resolved in `v2.0.0-beta.7` by removing the "Client Provider Breakdown (Invocations & Tokens)" section from both TUI and Web UI, unifying all counters into a single all-in-one counter: Visual Savings (Tokens & Thought Reasoning), calculated relative to the measured skill-library baseline (baseline shown as unavailable when nothing is indexed) and the unified live metric derived from Konoha MCP tool-call telemetry.
* **Definition-of-Readiness (DoR) Gate Blocks Dispatch**:
  - **Symptom**: Sannin returns `status: "blocked", phase: "dor"` with message `Definition-of-Readiness (DoR) check failed in enforced mode`.
  - **Reason**: The project has `dor_mode: enforced`, and the prompt contains fewer than 5 words, unresolved placeholder tokens (`TODO`, `FIXME`, `???`), non-existent file paths without creation intent, or lacks clear domain action keywords.
  - **Fix**: Either provide more specific details in the prompt (e.g. mention the target file or feature), or switch the project to advisory mode via `konoha project set dor-mode advisory`.

---

### 🧾 `ERROR: Web UI provenance unknown at …/apps/web/build (no build-meta.json)` (fixed after 2.2.23)

- **Symptom**: `konoha init` prints `Web UI application installed to ~/.konoha/apps/web` and then fails, or the Web UI reports a version it cannot back up:
  ```
  ERROR: Web UI provenance unknown at /home/user/.konoha/apps/web/build (no build-meta.json);
  reported version 2.2.23 is unverified.
  ```
- **Reason**: two fail-open paths, both reading the wrong file for provenance. `resolveWebBuildSource()` accepted any candidate that had `handler.js` because the version check was written as `declared && currentVersion && declared !== currentVersion`, so a build with **no** `build-meta.json` skipped the comparison entirely and was installed. Then `installWebUiRuntime()` compared versions using the **destination** `apps/web/package.json`, which `copyTree` copies verbatim from the source manifest; it always carries the release version, so the install looked up to date and the on-demand build never fired.
- **Fix**: a build is a source only when its own `build-meta.json` declares a string `version` that matches the release; `handler.js` proves the tree was compiled, not which source produced it, and the copied manifest proves nothing. When no candidate qualifies, `konoha init` builds the Web UI on demand with `pnpm run build:web`, which writes the metadata, and only prints `v<version>` after re-reading it at both source and destination. A rejected sync removes the unverified destination so an absent build is served instead of a mislabelled one.
- **Verify**:
  ```bash
  cat ~/.konoha/apps/web/build/build-meta.json
  ```
  It must contain a `version` equal to `konoha --version`. If the file is missing, rebuild:
  ```bash
  cd <konoha-checkout>/apps/web && pnpm run build:web
  ```
- **Do not** hand-write `build-meta.json`: the installer trusts it, so a fabricated file defeats the check it exists to make.

---

### ⚠️ Optional Socket audit reports `SKIPPED` or `UNVERIFIED`

- **Symptom**: `pnpm audit:socket` prints `SKIPPED: SOCKET_CLI_API_TOKEN is not set …` or `RESULT: UNVERIFIED` with a reason.
- **Meaning**: the optional Socket.dev integration did not verify anything. It is not part of mandatory CI, which runs `pnpm audit --json` over the root and `apps/web` workspaces (`tests/test_dependency_audit.ts`).
- **Resolution**: export `SOCKET_CLI_API_TOKEN` (with `full-scans:create` and `packages:list`) and re-run, or ignore it; the local gate already covers the pnpm-resolved tree.

---

### 📉 Socket license score dropped from 100 to 90

- **Symptom**: `npx socket package score npm konoha-mcp@2.2.23 --json` reports `data.self.score.license === 90` and the deep score reports `70`; `konoha-mcp@2.2.19` reported `100`. Overall and vulnerability scores are unaffected. The number is sometimes reported as "92"; that figure does not reproduce against the published package; the measured values are 90 shallow and 70 deep.
- **Cause**: `@huggingface/transformers@4.3.2` (added in `2.2.22`) hard-depends on `sharp`, which pulls the platform-specific prebuilt libvips packages `@img/sharp-libvips-*@1.3.4` under `LGPL-3.0-or-later`. Socket flags them `copyleftLicense` and `nonpermissiveLicense` (severity `low`). `sharp` itself is Apache-2.0; the deep score drops further because its tree carries the LGPL binaries. `pnpm.overrides` cannot change this; every `sharp` release depends on the same libvips family.
- **Not the cause**: bundled document engines. Since `v2.2.27`, native OOXML writers replaced `pptxgenjs` and `xlsx-populate`, so `bundleDependencies` is empty and the tarball redistributes no packages (`cfb` and its `adler-32` / `crc-32` closure had no runtime `require` left; see `docs/SECURITY.md` Section 12.6; previously in `v2.2.23`, the 19-package closure was also permissive throughout). `marked` and `playwright` score `license: 80` in isolation with no license-category alert at all, so their contribution is not a licence defect.
- **Compliance position**: no LGPL code is redistributed. The `@img/*` packages are installed by the consumer's package manager from their own tarballs, one per platform (`optional: true` in `pnpm-lock.yaml`), and are not in `bundleDependencies`. `docs/SECURITY.md` Section 12.6 records this alongside the `MPL-2.0` `lightningcss` build tooling; `NOTICE` stays limited to redistributed components because `NOTICE` ships in the npm tarball and listing non-redistributed `LGPL-3.0-or-later` / `MPL-2.0` identifiers there causes SPDX/Socket scanners to flag `konoha-mcp` itself (dropping the Socket license score from 90 to 70 in 2.2.24). `sharp` is imported unconditionally by `@huggingface/transformers`, so `--omit=optional` is not a workaround: it removes the embedding backend.
- **Guard**: `tests/test_dependency_posture.ts` fails when a copyleft-licensed package outside `COPYLEFT_ALLOWLIST` appears in `node_modules/.pnpm`, when an allowlist entry matches nothing, when `docs/SECURITY.md` stops explaining one, or when a non-redistributed copyleft SPDX identifier appears in `NOTICE`. The allowlist names the whole `@img/sharp-` family, because the publisher declares the licence per platform: `@img/sharp-win32-x64@0.35.5` states `Apache-2.0 AND LGPL-3.0-or-later` while `@img/sharp-linux-x64@0.35.5` states `Apache-2.0` for the same libvips payload, so a `libvips`-only entry passes on Linux and fails the Windows runner. Each family pins the exact expressions reviewed for it, so a new package arriving under an allowlisted prefix with an unreviewed licence still fails. Packages are identified by realpath, so the `@img` link pnpm creates inside `sharp`'s store entry is inspected once instead of being counted as a second package. It deliberately does not assert the Socket license number; that score is computed server-side from a mutable alert set and would make CI flaky.
- **The only way back to 100**: drop the `@huggingface/transformers` embedding backend, which is the sole reason `sharp` is in the tree.

---

### 🔐 Web UI login offers the default passphrase instead of first-run setup (fixed in 2.2.20; affects ≤ 2.2.19)

- **Symptom**: The login card shows two tabs ("Passphrase Sign-In" selected by default, plus "First-Run Setup"), a `default passphrase (konohagakure)` badge, and a hint line naming the default value. Clicking "First-Run Setup" and submitting it in 2.2.19 or earlier returns `401 Unauthorized` from a real browser.
- **Reason**: `apps/web/src/components/Login.svelte` defaulted `isSetupMode` to `false` and rendered the provisioning constant, so the sign-in form was the landing view and the default value was displayed. `POST /api/v1/auth/setup-password` was also not reachable by an unauthenticated browser request (the API auth middleware rejected it before the controller).
- **Fix**: The landing view is now chosen from `GET /api/v1/auth/status` (`is_bootstrap: true` ⇒ two-field set-new-password form only) and the default value is no longer rendered anywhere; `setup-password` is reachable from the browser with the required `X-Konoha-Web-Token` CSRF header while bootstrap is active. The bootstrap session gate and the default credential itself are unchanged.
- **Recovery**: On 2.2.20+ set the new password on the login page and sign in with it. If the account is locked out, run `konoha auth reset` to restore the bootstrap credential (`is_bootstrap: true`) and reload the page; the setup form returns.

---

### 🗄️ Database Corruption

If the SQLite database becomes corrupted, remove it and rebuild the index:
```bash
rm ~/.konoha/konoha.db ~/.konoha/skills.db 2>/dev/null
konoha migrate
```

---

### 🛡️ VPS Provider False Positive (malware / offensive-tooling alert)

- **Symptom**: a VPS provider suspends or flags the host after installing Konoha, citing offensive security tooling or "cyber attack" files.
- **Reason**: releases before 2.2.19 shipped an 817-skill cybersecurity library inside the package and indexed it under the backend/DevOps skill. Backend work does not need offensive tooling, so the default install looked like a penetration-testing kit to scanners.
- **2.2.19+ behaviour**: the library is not shipped and not indexed. A fresh install contains 0 pack files and 0 cyber rows; `@anbu` handles backend, bugfix, and DevOps, and escalates security work to `@akatsuki`.
- **Verify**:
  ```bash
  konoha doctor --vps
  ```
  Every check must print `PASS`. `cyber rows` is the one that flags a pre-2.2.19 install.
- **Fix (upgrade path)**: the library is opt-in and red-only. Install it deliberately with `konoha akatsuki cyber-pack install --confirm`, or purge legacy rows from an older install with:
  ```bash
  konoha doctor --clean-cyber-pack
  ```
  `--clean-cyber-pack` snapshots the database to `~/.konoha/backups/` before deleting anything and prints the exact row/chunk counts removed. `--restore-anbu` restores the ANBU skill itself and never restores the pack.
- **Report a new false positive**: include the provider's exact alert text, the flagged absolute paths, and `konoha doctor --vps` output. See [VPS-INSTALL.md](VPS-INSTALL.md).

---

### 🧪 Checking the MCP Server Manually

**konoha MCP (Node):**
```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | node ~/.konoha/file_tools_launcher.js
```

*Expected output:* A JSON response containing `protocolVersion` and `serverInfo` (initialize) or a `tools` array (tools/list).

## API Rate Limits and Errors

If a task execution encounters rate limits or API errors, the coordinator will fall back to Direct Tool Calls (executing edits, reads, and commands directly) to complete the task. All subagents use `Claude Sonnet 4.6 (Thinking)` since v2.0.0; there is no separate fallback tier.

## Bridge Gateway Troubleshooting

### Port Already in Use

```bash
# Linux/macOS - Check if something is already on port 19999
lsof -i :19999
# Kill the process if needed
kill -9 $(lsof -t -i :19999)
```

```powershell
# Windows (PowerShell) - Check if something is already on port 19999
Get-NetTCPConnection -LocalPort 19999 -ErrorAction SilentlyContinue
# Kill the process if needed
Get-NetTCPConnection -LocalPort 19999 -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```

### Gateway Won't Start

1. Free port 19999 first.
2. Check that `node >= 24.0.0` is installed:
   ```bash
   node --version
   ```
3. Verify bridge configuration is valid (`konoha bridge list`):
   ```bash
   konoha bridge list
   ```

### Request Times Out / No Response

1. Check if the bridge is reachable:
   ```bash
   curl http://127.0.0.1:19999/healthz
   ```
2. Verify the target bridge is enabled:
   ```bash
   konoha bridge status
   ```
3. Check the bridge's target URL is accessible:
   ```bash
   curl -X POST http://localhost:11437/v1/chat/completions -H "Content-Type: application/json" -d '{"model":"llama3.1","messages":[{"role":"user","content":"hi"}]}'
   ```

### Streaming Produces Garbled / Corrupted Output

- This is handled automatically by the gateway (HTML entity escaping, null byte stripping)
- If you still see framing issues, ensure your client supports SSE `text/event-stream` content type
- Check the gateway logs at `~/.konoha/` for error output

### Error: "Invalid JSON" or "[object Object]"

- Ensure your client sends a properly formatted JSON body
- Messages should be an array of objects with `role` and `content`
- If you see `"[object Object]"` in the request, your serialization is incorrect; this is a client error

---

### Anthropic `/v1/messages` requests fail with 400/500 on OpenAI bridges

The gateway **converts Anthropic-format requests to OpenAI** before proxying to upstream bridges (since most bridges speak OpenAI). The conversion handles:

- `system` parameter → leading `{role:"system"}` message
- Content blocks (`text`, `image`, `tool_use`, `tool_result`) → OpenAI multipart content or `tool_calls`/`role:"tool"` messages
- `tools` (Anthropic `input_schema`) → OpenAI function-calling schema
- Streaming responses are coalesced and re-emitted as Anthropic `message_start` / `content_block_*` / `message_delta` / `message_stop` events

If requests still fail after the gateway conversion:
1. Confirm the upstream bridge is reachable: `curl http://127.0.0.1:<bridge-port>/v1/chat/completions`
2. Verify the bridge returns valid OpenAI-format: send a hand-rolled `{"model":"...","messages":[{"role":"user","content":"hi"}]}` to that bridge
3. The gateway's `count_tokens` endpoint returns `{input_tokens: 0}` as a mock. This is intentional; clients like Claude CLI only use it as a budget preflight and accept 0.

---

### Stale Antigravity / Sidecar Bridge

If Antigravity IDE was shut down but its bridge remains registered as `AVAILABLE`:

1. Run `konoha bridge status`: sidecar-gated bridges show `AWAITING SIDECAR` when the IDE is closed.
2. If you still see `AVAILABLE` on a dead session, run `konoha bridge delete antigravity` and recreate via `konoha bridge create` after restarting Antigravity.
3. Alternatively, disable temporarily: `konoha bridge disable antigravity`

### Bridge Returns Rate Limit Errors

The gateway does not rotate globally to another bridge after a rate limit. It forwards the upstream status to the caller; retry behavior belongs to supported sidecar paths or the client. You can:

1. Check bridge status: `konoha bridge status`
2. Disable a failing bridge: `konoha bridge disable <bridge-name>`
3. Remove and recreate: `konoha bridge delete <bridge-name>` then `konoha bridge create`

### External Antigravity Extension

Automated VSIX installation and directory syncing for the legacy `konoha-bridge` checkout (`~/.antigravity-ide/extensions/andycungkrinx91.konoha-bridge-master-universal/`) were eliminated in `v2.2.1`. During `konoha init` and `konoha upgrade`, Konoha only prunes stale legacy registry entries via `syncAntigravityExtensionRegistry` and never installs extensions into VS Code, Cursor, or other IDEs. If you manually run an external Antigravity extension on `127.0.0.1:1313`, Konoha’s embedded aggregate gateway still owns `127.0.0.1:19999` and bridge activation remains explicit. Legacy path only:

1. Check the extension API on port `1313`: `curl -s http://localhost:1313/v1/models | jq .`
2. Run `konoha bridge list`.
3. Explicitly enable the `antigravity-extension` record with `konoha bridge enable <name>`.

On headless or non-Antigravity machines, the embedded Konoha bridge remains the active fallback.

### ⚠️ Claude Code Settings Warning: Invalid Permission Rule

If Claude Code logs a warning such as:
```
Settings Warning
~/.claude/settings.json
├ permissions.allow: Invalid permission rule "mcp:konoha:*" was skipped: Wildcard tool name "mcp:konoha:*" is not supported...
```
**Cause:** Claude Code requires permission rules to follow `mcp__<server>__*` (double underscores) and rejects colon wildcards (`mcp:konoha:*`) or bare command wildcards (`rtk *`).

**Fix:** Run `konoha doctor --yes` or `node bin/cli.ts init --yes --force` so Konoha prunes legacy invalid entries and writes valid syntax (`mcp__konoha__*`, `mcp__aislop__*`, `Bash(...)`). Run doctor.

---

### ⚠️ OpenCode Configuration Invalid: V2 Permissions Not Supported by OpenCode V1

If OpenCode fails to load with:
```
Configuration is invalid at ~/.config/opencode/opencode.json
↳ V2 permissions are not supported by OpenCode V1. Use V1 "permission" rules or run opencode2.
```
**Cause:** OpenCode V1 expects a singular `"permission"` dictionary (`read: "allow"`, `edit: "allow"`, `bash: "allow"`, etc.) rather than the V2 plural `"permissions"` or root `"autoApprove"` properties.

**Fix:** Run `konoha doctor --yes`. Konoha will rewrite `~/.config/opencode/opencode.json` with the schema-compliant V1 singular `"permission"` dictionary.

---

### ⚠️ Windows Antigravity IDE Scans App Installation Directory Instead of Project

If running `get_file_structure` with `{"dir_path": "."}` on Windows outputs IDE binaries (`Antigravity IDE.exe`, `dxcompiler.dll`, `resources.pak`, `vulkan-1.dll`):
**Cause:** Electron child processes on Windows inherit `C:\Users\<user>\AppData\Local\Programs\Antigravity IDE\` as `process.cwd()` when no explicit `rootUri` is provided during MCP initialize.

**Fix:** Konoha incorporates strict `isIdeInstallationDirectory` guards in `file_tools_router.js` and `src/file_tools/common.ts`. Access to IDE program directories is permanently blocked, and `detectWorkspaceRoot()` automatically resolves the real project directory from session cache (`last_conversations.json`, `projects.json`) or `WORKSPACE_ROOT`. Run `konoha doctor --yes` to ensure all latest file tools are synced to `~/.konoha/`.

---

### 🌐 Web Configuration UI Issues (`konoha ui`) (v2.0.2)

1. **Port 1404 Already in Use**:
   - **Symptom**: `EADDRINUSE 127.0.0.1:1404` when executing `konoha ui start`.
   - **Fix**: The server runs in the terminal that started it, so Ctrl+C there releases the port. If the terminal is gone, `konoha ui start` will tell you the port is busy; find the owner with `lsof -i :1404` (Linux/macOS) or `netstat -ano | findstr :1404` (Windows) and stop it. `konoha init --force` and `konoha uninstall` also stop a listener they own.
   - Alternatively, bind to a custom port: `konoha ui start --port 1500`.

2. **UI Daemon Fails to Start or Exits Immediately**:
   - Check whether the port answers: `curl 127.0.0.1:1404/api/v1/health`.
   - Check daemon logs: `~/.konoha/ui/daemon-1404.log`.
   - Rebuild pre-built assets if missing: `konoha ui build`.

3. **Browser Does Not Launch Automatically**:
   - Navigate to `http://127.0.0.1:1404/` manually; `konoha ui start` opens it unless `--no-open` is passed.
   - On Windows, detached daemon execution uses `cmd.exe /c start ""` with `windowsHide: true`.

---

### 🔐 Zero-Leakage Credential Vault Issues

1. **`VAULT_LOCKED` when calling `vault_run` or `konoha vault` operations**:
   - **Cause**: Passphrase mode is active and the RAM KEK has not been unlocked yet, or the auto-lock TTL expired and wiped the key from memory.
   - **Fix**: Run `konoha vault unlock` in an interactive terminal or click **Unlock Vault** on `http://127.0.0.1:1404/vault`.

2. **`VAULT_HITL_REQUIRED` blocks an agent `vault_run` call**:
   - **Cause**: The credential uses `approval_mode = always_ask` or matches a `vault_policies` rule with `require_hitl = 1`.
   - **Fix**: Approve or deny the live request from the floating Vault HITL toast or `/vault` → **Pending Approvals** tab in the Web UI. To adjust recurring rules, run `konoha vault policy set <alias> --approval policy --tools <csv> --hosts <csv>`.

3. **`403 Forbidden` on `/api/v1/vault/*` with `~/.konoha/.session_token`**:
   - **Cause**: Vault HTTP endpoints require a live browser login session cookie plus `X-Konoha-Web-Token` CSRF header; `.session_token`-only bearer calls are rejected intentionally so local coding agents cannot call Vault management APIs.
   - **Fix**: Sign in at `http://127.0.0.1:1404/` in a browser and manage credentials from `/vault`, or use `konoha vault` from your own interactive terminal.

4. **`Crypto vault key unavailable or corrupted` after losing `.vault_key` or `.vault_salt`**:
   - **Cause**: `vault_credentials` holds `enc:v3:` ciphertexts, so Konoha fails closed instead of silently generating a new key that would render existing rows unreadable.
   - **Fix**: Restore the paired database and key sidecars from backup via `konoha db restore <backup.db> --force`, then verify with `konoha vault doctor`.

---

### 🧠 ONNX Runtime Execution Provider (EP) Diagnostics (`v2.2.37+`, Issue #74)

1. **`ONNXRUNTIME_NODE_INSTALL=skip` is set; does that disable GPU/accelerator Execution Providers at runtime?**
   - **No.** `ONNXRUNTIME_NODE_INSTALL=skip` only suppresses install-time CUDA NuGet downloads in `onnxruntime-node` so installs remain deterministic and offline-safe.
   - At runtime, `packages/kernel/src/vector_pipeline.ts` queries the installed Transformers.js / ONNX Runtime backend for supported devices (`_discoverSupportedDevices`), probes candidate Execution Providers with session initialization and representative inference, caches the verified provider, and falls back deterministically to `cpu` for both embedding and reranking.
   - **Verify active EP & fallback diagnostics**: Run `konoha doctor` (which checks `getRuntimeStatus()` via `checkOnnxComputeMode`) or inspect `executionProvider` / `executionProviderFallbacks` returned by `getRuntimeStatus()` in `packages/kernel/src/vector_pipeline.ts`.

2. **Accelerated EP falls back to `cpu` during embedding or reranking**:
   - **Cause**: The candidate EP either failed session initialization or failed the representative inference probe (e.g., missing/incompatible local GPU driver or unsupported op), so `vector_pipeline.ts` recorded the fallback reason and switched to `cpu`.
   - **Fix**: Check `getRuntimeStatus().executionProviderStatus` for `attemptedCandidates`, `selectedProvider`, and `fallbacks`. CPU fallback is intentional and keeps semantic search/reranking functional without failing the workflow.

---

### 📋 Workflow `PLAN.md`, Gate 1 & Gate 2 Cleanup Issues (`v2.2.37+`, Issue #75)

1. **Managed `PLAN.md` is missing or rejected at Gate 1 (`workspace_plan_path: null`)**:
   - **Cause**: An unmarked user-authored `PLAN.md` exists in the workspace root (`workspace_plan_reason: "unmarked_user_plan_exists"`, preserved untouched by Gate 1 ownership checks in `src/mcp/workspace_plan.ts` and `src/mcp/gate1_plan_compiler.ts`), or a prior task's managed `PLAN.md` had a mismatched `Task ID` / `Prompt Hash` (`<!-- KONOHA-GATE1-PLAN -->`). When unmarked, the diagnostic note quotes the existing file's first Markdown heading (bounded, symlink/hardlink-safe read), notes if `.gitignore` matches `PLAN.md` (honoring `!PLAN.md` negation), and states that the new Gate 1 plan was written only to `contract.jsonl`; native-tool pickers keep the compact `#### Plan Summary` outline visible.
   - **Fix**: Review or move any unrelated user-authored `PLAN.md` (or add `<!-- KONOHA-GATE1-PLAN -->` on line 1 if you want Konoha to manage it), or inspect the task-scoped plan inside the active task directory (`get_resolved_task_dir`). Progressive `PLAN.md` enrichment happens before Gate 1, and TODO checklists are derived only after Gate 1 approval.

2. **Managed `PLAN.md` or task-scoped TODO artifacts remain after Gate 2 sign-off**:
   - **Cause**: The workflow exited or errored before `completeNode` (`src/mcp/langgraph/nodes/complete.ts`) invoked `cleanupCompletedTaskArtifacts()` (`src/mcp/workflow_common.ts`), or the `PLAN.md` file was user-authored (unmarked) rather than Konoha-managed.
   - **Fix**: Complete Gate 2 sign-off via `sannin({ task_dir, choice: ... })` so `cleanupCompletedTaskArtifacts()` removes the managed workspace `PLAN.md`, task-scoped `TODO.md` / `walkthrough_todos.json`, and active-session registry entry (`src/client_detection.ts`). Unmarked user-authored `PLAN.md` files are never deleted automatically.

---

## Getting Help

1. Run `konoha status` for diagnostics and `konoha test` for server health.
2. Run `konoha doctor --yes` for auto-repair across all supported clients.
3. Check logs under `~/.konoha/` for error output. Done.
