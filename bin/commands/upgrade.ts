/**
 * bin/commands/upgrade.js — Automated In-Place Upgrader from npm Registry.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const { SKILLS_DB_DIR, UI_PORT, INSTALL_BUILD_MIGRATE_TIMEOUT_MS } = require("../lib/paths");
import { writeUpgradePendingMarker, clearUpgradePendingMarker, readUpgradePendingMarker } from "./upgrade_marker.js";
const { getConfigValue } = require("../lib/config_defaults");
const { C, log, warn, error, header, getCliVersion } = require("../lib/format");
const { fileExists, confirmPrompt, KonohaProgressBar } = require("../lib/prompt");
const { reconcileGlobalCommand, purgePackageCaches } = require("../lib/runtime");
const { buildWinCmdInvocation, hasTornLegacyRuntime, repairGlobalShimsSafely } = require("../lib/runtime_shims");
const { collectUpgradeChoices } = require("../lib/upgrade_prompts");
const { cmdInit: defaultCmdInit } = require("./init");
const { executePreInstallBackup, runTransactionalDatabaseMigration } = require("../lib/install_lifecycle");
const { stopActiveKonohaDaemons } = require("../lib/runtime_lifecycle");
const { assertPathVersionMatches, resolveUpgradeTargetOverride, runForcedRuntimeSync: defaultRunForcedRuntimeSync, assertForcedRuntimeSync: defaultAssertForcedRuntimeSync, syncMigratedClientPaths: defaultSyncMigratedClientPaths, assertClientPathMigration: defaultAssertClientPathMigration, expandGlobalPackageRoots, parseSemver, semverCompare, isAlreadyCurrentRegistryRelease } = require("../lib/upgrade_verify");
import type { PostUpgradeDeps } from '../lib/upgrade_verify.js';
import { messageOf } from '../lib/cli_types.js';
import { extractPackageManagerError } from '../lib/upgrade_pm_error.js';

/** The npm registry document the upgrade reads for candidate tags. */
interface NpmRegistryDoc { version?: string; 'dist-tags'?: { latest?: string; [tag: string]: string | undefined }; [key: string]: unknown; }
/** One package-manager fallback candidate. */
interface PmCandidate { cmd: string; args: string[]; [key: string]: unknown; }
/** The progress bar surface the upgrade steps drive. */
interface UpgradeBar { update: (n: number, s?: string) => void; stopPulse: () => void; logStep: (msg: string) => void; startPulse: (label?: string) => void; finish: (s?: string) => void; fail: (reason?: string) => void; }

async function fetchJsonUrl(url: string, userAgent = 'Konoha-CLI-Updater'): Promise<NpmRegistryDoc> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': userAgent,
        'Accept': 'application/json'
      },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as NpmRegistryDoc;
  } finally {
    clearTimeout(timeoutId);
  }
}

const getGithubData = fetchJsonUrl;

function readCachedVersion(cachePath: string): string | null {
  if (!fileExists(cachePath)) return null;
  try {
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (cached && cached.version && (Date.now() - (cached.timestamp || 0) < 3600000)) {
      return cached.version;
    }
  } catch { /* intentional best-effort fallback */ }
  return null;
}

async function collectCandidateTags(): Promise<Set<string>> {
  const candidateTags = new Set<string>();
  try {
    const npmLatest = await fetchJsonUrl(`${getConfigValue('npm_registry_url')}/konoha-mcp/latest`);
    if (npmLatest?.version) candidateTags.add(String(npmLatest.version));
  } catch { /* fallback */ }
  if (candidateTags.size > 0) return candidateTags;

  try {
    const npmPkg = await fetchJsonUrl(`${getConfigValue('npm_registry_url')}/konoha-mcp`);
    if (npmPkg?.['dist-tags']?.latest) candidateTags.add(String(npmPkg['dist-tags'].latest));
  } catch { /* fallback */ }
  if (candidateTags.size > 0) return candidateTags;

  try {
    const releases = await getGithubData(`${getConfigValue('github_api_url')}/repos/andycungkrinx91/konoha/releases`);
    const releaseList = Array.isArray(releases) ? releases : [];
    for (const r of releaseList) {
      if (r?.tag_name) candidateTags.add(String(r.tag_name));
    }
  } catch { /* fallback */ }

  return candidateTags;
}

async function getLatestVersion(options: { bypassCache?: boolean } = {}): Promise<string | null> {
  const bypassCache = Boolean(options && options.bypassCache);
  const cachePath = path.join(SKILLS_DB_DIR, '.version_cache.json');
  if (bypassCache) {
    try {
      if (fileExists(cachePath)) fs.unlinkSync(cachePath);
    } catch { /* best-effort */ }
  } else {
    const cachedVersion = readCachedVersion(cachePath);
    if (cachedVersion) return cachedVersion;
  }

  const candidateTags = await collectCandidateTags();
  const sorted = Array.from(candidateTags)
    .filter(name => /v?\d+\.\d+\.\d+/.test(name))
    .sort((a, b) => semverCompare(b, a));

  if (sorted.length > 0) {
    try {
      fs.writeFileSync(cachePath, JSON.stringify({ version: sorted[0], timestamp: Date.now() }), 'utf8');
    } catch { /* best-effort */ }
    return sorted[0];
  }
  throw new Error('No release or version found on npm registry or GitHub');
}

function cmdUpgradeHelp() {
  log(`
${C.cyan}konoha upgrade${C.reset} — Upgrade Konoha CLI to the latest release from npm registry

${C.bold}USAGE${C.reset}
  konoha upgrade [options]

${C.bold}OPTIONS${C.reset}
  ${C.cyan}--yes, -y${C.reset}    Non-interactive confirmation.
  ${C.cyan}--force, -f${C.reset}  Force clean reinstallation from npm registry.

${C.bold}EXAMPLES${C.reset}
  konoha upgrade
  konoha upgrade --yes
  konoha upgrade --force --yes
`);
}

function buildPackageManagerCandidates(pkgTarget: string, isWin: boolean): PmCandidate[] {
  const pmCandidates: PmCandidate[] = [];
  const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';
  const npmCmd = isWin ? 'npm.cmd' : 'npm';
  const yarnCmd = isWin ? 'yarn.cmd' : 'yarn';

  const checkCmd = (c: string): boolean => {
    try {
      const res = isWin
        ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', buildWinCmdInvocation(c, ['--version'])], { encoding: 'utf-8', windowsVerbatimArguments: true, timeout: 30000, windowsHide: true })
        : spawnSync(c, ['--version'], { encoding: 'utf-8', timeout: 30000 });
      return res.status === 0;
    } catch { return false; }
  };

  const scriptPath = (process.argv[1] || '').toLowerCase();
  const pnpmAvailable = checkCmd(pnpmCmd);
  const npmAvailable = checkCmd(npmCmd);
  const yarnAvailable = checkCmd(yarnCmd);

  const addPnpm = () => {
    if (pnpmAvailable && !pmCandidates.some(c => c.name === 'pnpm')) {
      pmCandidates.push({ name: 'pnpm', cmd: pnpmCmd, args: ['add', '--global', '--force', pkgTarget] });
    }
  };
  const addNpm = () => {
    if (npmAvailable && !pmCandidates.some(c => c.name === 'npm')) {
      pmCandidates.push({ name: 'npm', cmd: npmCmd, args: ['install', '--global', '--force', '--prefer-online', '--no-cache', pkgTarget] });
    }
  };
  const addYarn = () => {
    if (yarnAvailable && !pmCandidates.some(c => c.name === 'yarn')) {
      pmCandidates.push({ name: 'yarn', cmd: yarnCmd, args: ['global', 'add', pkgTarget, '--force'] });
    }
  };

  if (scriptPath.includes('npm')) addNpm();
  else if (scriptPath.includes('yarn')) addYarn();
  else if (scriptPath.includes('pnpm')) addPnpm();

  addPnpm();
  addNpm();
  addYarn();

  if (pmCandidates.length === 0) {
    pmCandidates.push({ name: 'pnpm', cmd: pnpmCmd, args: ['add', '--global', '--force', pkgTarget] });
    pmCandidates.push({ name: 'npm', cmd: npmCmd, args: ['install', '--global', '--force', '--prefer-online', '--no-cache', pkgTarget] });
  }
  return pmCandidates;
}

// A root-owned global prefix (`/usr/lib/node_modules`, `/usr/bin`) makes the
// package manager fail with EACCES on the final rename. That is a distinct
// failure from "package not found", and the recovery differs: it needs sudo or
// a user-writable prefix, not a different package name.
const PERMISSION_DENIED_RE = /EACCES|EPERM|permission denied|operation not permitted|access is denied/i;

interface InstallAttempt {
  success: boolean;
  error?: string;
  permissionDenied?: boolean;
}

function tryInstallCandidate(pm: PmCandidate, args: string[], spawnOptions: Record<string, unknown>, isWin = false): InstallAttempt {
  try {
    const res = isWin
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', buildWinCmdInvocation(pm.cmd, args)], { encoding: 'utf8', stdio: spawnOptions.stdio, timeout: spawnOptions.timeout, windowsVerbatimArguments: true, windowsHide: true })
      : spawnSync(pm.cmd, args, spawnOptions);
    if (res.status === 0) return { success: true };
    const raw = `${(res.stderr ?? '').toString()}\n${(res.stdout ?? '').toString()}`;
    return {
      success: false,
      error: extractPackageManagerError(res),
      permissionDenied: PERMISSION_DENIED_RE.test(raw)
    };
  } catch (err) {
    const msg = messageOf(err);
    return { success: false, error: msg, permissionDenied: PERMISSION_DENIED_RE.test(msg) };
  }
}

function executePackageInstall(pmCandidates: PmCandidate[], pkgTarget: string, targetTag: string, isWin: boolean, pbar: UpgradeBar): { ok: boolean; error?: string | null; permissionDenied?: boolean } {
  const spawnOptions = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: INSTALL_BUILD_MIGRATE_TIMEOUT_MS, windowsHide: true };
  const errors: string[] = [];
  let permissionDenied = false;
  const recordFailure = (label: string, result: InstallAttempt) => {
    if (result.error) errors.push(`${label}: ${result.error}`);
    permissionDenied = permissionDenied || Boolean(result.permissionDenied);
  };

  for (const pm of pmCandidates) {
    const result = tryInstallCandidate(pm, pm.args, spawnOptions, isWin);
    if (result.success) {
      pbar.stopPulse();
      pbar.logStep(`Konoha installed via ${pm.name}`);
      return { ok: true };
    }
    recordFailure(String(pm.name || pm.cmd), result);
  }

  // A local tarball has no registry counterpart and no GitHub tag to fall back
  // to; rewriting it into a git URL would install something the caller never
  // asked for. Report the package-manager failure instead.
  if (pkgTarget.endsWith('.tgz')) {
    const lastError = errors.length > 0 ? errors.join('; ') : null;
    pbar.stopPulse();
    pbar.logStep(lastError ? `Package manager note (${lastError})` : 'Package manager could not install the local tarball');
    return { ok: false, error: lastError, permissionDenied };
  }

  const gitPkgTarget = `github:andycungkrinx91/konoha#${targetTag}`;
  for (const pm of pmCandidates) {
    const fallbackArgs = pm.args.map(a => a === pkgTarget ? gitPkgTarget : a);
    const result = tryInstallCandidate(pm, fallbackArgs, spawnOptions, isWin);
    if (result.success) {
      pbar.stopPulse();
      pbar.logStep(`Konoha ${targetTag} installed from GitHub fallback via ${pm.name}`);
      return { ok: true };
    }
    recordFailure(`${String(pm.name || pm.cmd)} (github fallback)`, result);
  }

  const lastError = errors.length > 0 ? errors.join('; ') : null;
  pbar.stopPulse();
  pbar.logStep(lastError ? `Package manager install failed (${lastError})` : 'Package manager install failed');
  return { ok: false, error: lastError, permissionDenied };
}

function readCandidateFromPkgDir(pkgDir: string): { dir: string; version: string } | null {
  const pkgJson = path.join(pkgDir, 'package.json');
  if (!fileExists(pkgJson)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
    if (parsed && parsed.version && (fileExists(path.join(pkgDir, 'dist', 'bin', 'cli.js')) || fileExists(path.join(pkgDir, 'bin', 'cli.js')))) {
      return { dir: pkgDir, version: String(parsed.version).trim() };
    }
  } catch { /* ignore unreadable package.json */ }
  return null;
}

function locateGlobalPackageRoot(isWin: boolean = process.platform === 'win32', targetVer = ''): string | null {
  const roots = new Set<string>();
  const runRootCmd = (cmd: string) => {
    try {
      // PowerShell does not apply PATHEXT to a name that already carries an
      // extension, so `npm.cmd.cmd` would not exist. Use the extension-less name
      // and let the shell resolve it.
      const res = isWin
        ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', buildWinCmdInvocation(cmd, ['root', '-g'])], { encoding: 'utf-8', timeout: 30000, windowsVerbatimArguments: true, windowsHide: true })
        : spawnSync(cmd, ['root', '-g'], { encoding: 'utf-8', timeout: 30000 });
      const out = ((res.stdout || '') + '').trim().split(/\r?\n/).filter(Boolean).pop();
      // A root that never contained konoha-mcp (a stale store path, a pnpm home
      // with no install) is not the installation; check the package is there.
      if (
        out &&
        expandGlobalPackageRoots([out]).some((r: string) =>
          fileExists(path.join(r, 'konoha-mcp', 'package.json')) || fileExists(path.join(r, 'konoha', 'package.json'))
        )
      ) {
        roots.add(out);
      }
    } catch { /* best-effort */ }
  };

  runRootCmd('pnpm');
  runRootCmd('npm');

  if (!isWin) {
    const execLib = path.resolve(process.execPath, '..', '..', 'lib', 'node_modules');
    if (fileExists(execLib)) roots.add(execLib);
  }

  const candidates = [];
  for (const rootDir of expandGlobalPackageRoots(roots)) {
    for (const pkgName of ['konoha-mcp', 'konoha']) {
      const candidate = readCandidateFromPkgDir(path.join(rootDir, pkgName));
      if (candidate) candidates.push(candidate);
    }
  }

  if (candidates.length === 0) return null;
  const cleanTarget = String(targetVer || '').replace(/^v/, '');
  const exact = cleanTarget && candidates.find(c => c.version === cleanTarget);
  if (exact) return exact.dir;

  candidates.sort((a, b) => semverCompare(b.version, a.version));
  return candidates[0].dir;
}

function resolveInstalledCliPath(preferredRoot: string | null): string | null {
  if (preferredRoot) {
    const explicitDist = path.join(preferredRoot, 'dist', 'bin', 'cli.js');
    const explicit = fileExists(explicitDist) ? explicitDist : path.join(preferredRoot, 'bin', 'cli.js');
    // An explicit root is a promise about where the install lives. Falling back
    // to this repo's own CLI would report a version for a package that was never
    // installed, so honour the caller and fail loudly instead.
    return fileExists(explicit) ? explicit : null;
  }
  try {
    const shimReport = reconcileGlobalCommand();
    if (shimReport && shimReport.sourceCli && fileExists(shimReport.sourceCli)) {
      // ~/.konoha is the runtime mirror, which the post-upgrade sync refreshes
      // regardless of whether the npm package replacement succeeded. Using it as
      // the verification target would report success for a failed upgrade, so it
      // is never acceptable here.
      if (!isUnderRuntimeMirror(shimReport.sourceCli)) return shimReport.sourceCli;
    }
  } catch (err) {
    warn(`Global CLI shim reconciliation failed: ${messageOf(err)}`);
  }
  // No package root and no shim outside the runtime mirror means the global
  // package could not be located. Returning this repo's own CLI here would report
  // a version for a package that was never installed, so fail closed instead.
  return null;
}

function isUnderRuntimeMirror(candidate: string): boolean {
  try {
    const rel = path.relative(path.resolve(SKILLS_DB_DIR), path.resolve(candidate));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function readInstalledVersion(preferredRoot: string | null = null): { version: string | null; source: string; error?: string } {
  try {
    const cliPath = resolveInstalledCliPath(preferredRoot);
    if (!cliPath) {
      return { version: null, source: 'unverified', error: 'no installed CLI found under the requested root' };
    }
    const res = spawnSync(process.execPath, [cliPath, '--version'], {
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true
    });

    if (res.status === 0 && res.stdout) {
      const match = res.stdout.match(/Current Version:\s*v?(\d+\.\d+\.\d+)/) || res.stdout.match(/\d+\.\d+\.\d+/);
      if (match) {
        return { version: match[1] || match[0], source: 'installed' };
      }
    }
    return {
      version: null,
      source: 'unverified',
      error: `konoha --version exited ${res.status}${res.stderr ? `: ${String(res.stderr).trim().slice(0, 200)}` : ''}`
    };
  } catch (err) {
    return { version: null, source: 'unverified', error: messageOf(err) };
  }
}

function deployOptionalRtkAndRepairShims(pbar: UpgradeBar, rtk: boolean, globalPkgRoot: string | null, mcpChoices: { injectConfigs?: boolean; aislop?: boolean } | null): void {
  if (mcpChoices && mcpChoices.injectConfigs) {
    if (rtk) {
      try {
        const antigravityManager = require('../../src/antigravity_manager');
        antigravityManager.ensureRtkInstalled(false);
        antigravityManager.deployAntigravityRtkRule(true);
        pbar.logStep('RTK rules deployed');
      } catch { /* best-effort */ }
    }
    try { const f = (require('../../src/forma_installer') as { refreshForma: (s?: boolean) => { ok: boolean; reason: string } }).refreshForma(true); if (f.ok) pbar.logStep(`Forma 3D ready (${f.reason})`); } catch { /* best-effort */ }
    try {
      const { checkPython } = require('../lib/prompt');
      const { registerMcp } = require('../lib/runtime_mcp');
      const python = checkPython() || 'python3';
      registerMcp(python, true, mcpChoices);
    } catch { /* best-effort */ }
  }

  try {
    const { installCliRuntime } = require('../lib/runtime');
    installCliRuntime({ sourceRoot: globalPkgRoot });
  } catch { /* best-effort */ }

  try {
    const shimReport = reconcileGlobalCommand(globalPkgRoot || undefined);
    const shimsTouched = [...new Set([...shimReport.updated, ...shimReport.created])];
    if (shimsTouched.length > 0) {
      pbar.logStep(`Global command 'konoha' → ${shimReport.sourceCli} (${shimsTouched.length} shim(s) repaired)`);
    }
    if (Array.isArray(shimReport.failed) && shimReport.failed.length > 0) {
      warn(`Could not repair ${shimReport.failed.length} shim(s): ${shimReport.failed.map((f: { path: string; error: string }) => `${f.path} (${f.error})`).join('; ')}`);
    }
  } catch (shimErr) {
    warn(`Global command shim check failed: ${messageOf(shimErr)}`);
  }
}

function prepareUpgradeSourceRoot(globalPkgRoot: string | null): void {
  if (!globalPkgRoot) return;
  process.env.KONOHA_UPGRADE_SOURCE_ROOT = globalPkgRoot;
  try {
    const { installCliRuntime } = require('../lib/runtime');
    installCliRuntime({ sourceRoot: globalPkgRoot });
  } catch { /* best-effort */ }
}

/**
 * Names the failed upgrade step in the error the CLI prints, so a partial
 * upgrade reports which stage broke instead of a generic refresh failure.
 */
async function withUpgradeStep<T>(step: string, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const wrapped = new Error(`Upgrade step failed: ${step}: ${detail}`);
    (wrapped as Error & { cause?: unknown }).cause = err;
    throw wrapped;
  }
}

async function runInitOrSyncStep(pbar: UpgradeBar, injectConfigs: boolean, globalPkgRoot: string | null, migrateClientPaths = true, deps: PostUpgradeDeps = {}): Promise<void> {
  const { runForcedRuntimeSync = defaultRunForcedRuntimeSync, assertForcedRuntimeSync = defaultAssertForcedRuntimeSync, cmdInit = defaultCmdInit, syncMigratedClientPaths = defaultSyncMigratedClientPaths, assertClientPathMigration = defaultAssertClientPathMigration } = deps;
  if (!injectConfigs) {
    pbar.logStep('Syncing Konoha runtime and SQLite database (no client config injection; use "konoha init --client=<name>" to append client configs)');
    // No resolvable package root means there is nothing to sync; skip the step
    // rather than run the install against an empty source.
    if (globalPkgRoot) {
      const syncResult = await withUpgradeStep('runtime install', () => runForcedRuntimeSync(globalPkgRoot, purgePackageCaches, {
        migrateClientPaths,
        logStep: (msg: string) => pbar.logStep(msg)
      }));
      await withUpgradeStep('runtime install verification', () => assertForcedRuntimeSync(syncResult));
    }
    return;
  }
  await withUpgradeStep('client configuration (skill sync, command deploy)', () => cmdInit(['--yes', '--force'], {
    onProgress: (stepNum: number, stepTitle: string, stepDetail: string) => {
      const stageNum = Math.min(6, 2 + stepNum);
      pbar.update(stageNum - 1, `${C.cyan}[Stage ${stageNum}/7]${C.reset} ${stepTitle}: ${stepDetail}`);
    },
    onStepComplete: (stepTitle: string) => pbar.logStep(stepTitle)
  }));
  if (migrateClientPaths) {
    await withUpgradeStep('client-path migration', () => assertClientPathMigration(syncMigratedClientPaths((msg: string) => pbar.logStep(msg))));
  }
}

async function runPostUpgradeInit(pbar: UpgradeBar, targetTag: string, choices: { injectConfigs?: boolean; migrateClientPaths?: boolean; rtk?: boolean; aislop?: boolean } = {}, isWin = process.platform === 'win32', deps: PostUpgradeDeps = {}): Promise<void> {
  const { injectConfigs = false, migrateClientPaths = true, rtk = true, aislop = true } = choices;
  const { syncMigratedClientPaths = defaultSyncMigratedClientPaths, assertClientPathMigration = defaultAssertClientPathMigration } = deps;
  const cleanTarget = String(targetTag || '').replace(/^v/, '');
  const globalPkgRoot = (deps.locateGlobalPackageRoot ?? locateGlobalPackageRoot)(process.platform === 'win32', cleanTarget);
  (deps.prepareUpgradeSourceRoot ?? prepareUpgradeSourceRoot)(globalPkgRoot);
  const repairShims = () => (deps.repairGlobalShims ?? ((root?: string | null) => repairGlobalShimsSafely(warn, root)))(globalPkgRoot);
  if (globalPkgRoot && fileExists(path.join(globalPkgRoot, 'dist', 'bin', 'cli.js'))) repairShims();
  let shimsSyncedAfterInstall = false;

  pbar.update(2, `${C.cyan}[Stage 3/7]${C.reset} Verifying Node.js, uv, and runtime dependencies...`);
  try {
    await runInitOrSyncStep(pbar, injectConfigs, globalPkgRoot, migrateClientPaths, deps);
    if (!globalPkgRoot && migrateClientPaths) {
      await withUpgradeStep('client-path migration', () => assertClientPathMigration(syncMigratedClientPaths((msg: string) => pbar.logStep(msg))));
    }
    await withUpgradeStep('rtk and aislop deploy', () => (deps.deployOptionalRtkAndRepairShims ?? deployOptionalRtkAndRepairShims)(pbar, rtk, globalPkgRoot, { aislop, injectConfigs }));
    shimsSyncedAfterInstall = true;
    pbar.logStep(`Web UI bundle is ready; run "konoha ui start" to serve it on port ${UI_PORT}`);

    const installed = (deps.readInstalledVersion ?? readInstalledVersion)(globalPkgRoot);

    // Without a located package root the version can only come from the runtime
    // mirror or the running process's own CLI — neither proves the npm package
    // was replaced. Treat that as unverified instead of reporting success.
    const verifiedFromPackage = Boolean(globalPkgRoot) && installed.source === 'installed';

    if (installed.source === 'unverified' || !installed.version || !verifiedFromPackage) {
      // The package install succeeded but the result could not be verified, so
      // the runtime may be partially replaced. Keep the marker: unlike a clean
      // package-manager failure, this state needs the recovery warning on the
      // next CLI start.
      pbar.stopPulse();
      error(`Upgrade verification failed: ${installed.error || (globalPkgRoot ? 'konoha --version produced no version' : 'the global package root could not be located, so the upgrade cannot be confirmed')}`);
      error('  Run "konoha --version" to confirm. If it still reports the previous');
      error(`  version, re-run "konoha upgrade --yes" or install directly:`);
      error(`    npm install -g konoha-mcp@${cleanTarget}`);
      delete process.env.KONOHA_UPGRADE_SOURCE_ROOT;
      process.exit(1);
    }

    // A package manager can exit 0 without replacing anything: a prefix it cannot
    // write, a store hit, a reinstall that resolved to the already-installed copy.
    // Reporting that as success is the Debian defect where the banner printed the
    // version the user already had. The target is the only acceptable answer.
    if (installed.version !== cleanTarget) {
      pbar.stopPulse();
      error(`Upgrade verification failed: the installed package reports v${installed.version}, but v${cleanTarget} was requested.`);
      error(`  Package root: ${globalPkgRoot}`);
      error('  The package manager exited successfully without replacing the package.');
      error('  Recovery:');
      error(`    npm install -g konoha-mcp@${cleanTarget}`);
      error('    konoha upgrade --yes');
      delete process.env.KONOHA_UPGRADE_SOURCE_ROOT;
      process.exit(1);
    }

    // The package on disk reports the new version, but the `konoha` a shell will
    // actually run may still be an older copy (a ~/.local/bin shim ahead of the
    // npm prefix, a stale nvm shim). Reporting success there is the 2.2.19
    // false-success defect, so spawn the PATH-resolved binary and gate on it.
    // The pre-upgrade version (`localVer`) is only diagnostic context; whether
    // the upgrade worked is decided by what PATH now reports.
    (deps.assertPathVersionMatches ?? assertPathVersionMatches)(installed.version, cleanTarget, isWin);

    pbar.finish(`Konoha has been successfully upgraded to v${installed.version}!`);
    log(`\n  ⚡ ${C.bold}Installed Version:${C.reset} ${C.green}v${installed.version}${C.reset}`);
    log(`  ⚡ ${C.bold}Verified Version:${C.reset}  ${C.green}v${installed.version}${C.reset} (fresh shell match)`);
    log(`  ⚡ ${C.bold}Platform:${C.reset}          ${C.cyan}${process.platform} (${process.arch})${C.reset}\n`);

    clearUpgradePendingMarker();
  } catch (err) {
    pbar.stopPulse();
    const failedStep = messageOf(err);
    error(failedStep.startsWith('Upgrade step failed:') ? failedStep : `Failed to refresh Konoha configuration: ${failedStep}`);
    if (readUpgradePendingMarker()) error('Recovery marker retained: fix the failed step, then re-run "konoha upgrade --yes".');
    process.exit(1);
  } finally {
    if (!shimsSyncedAfterInstall) repairShims();
    delete process.env.KONOHA_UPGRADE_SOURCE_ROOT;
  }
}

async function resolveTargetVersion(
  localVer: string | null
): Promise<{ targetVer: string | null; targetTag: string; latestKnown: boolean; latestVer: string | null }> {
  let targetVer = localVer;
  let targetTag = `v${localVer}`;
  let latestKnown = false;
  let latestVer: string | null = null;
  try {
    const latest = await getLatestVersion({ bypassCache: true });
    if (latest) {
      const cleanLatest = latest.replace(/^v/, '');
      const cleanLocal = String(localVer).replace(/^v/, '');
      latestKnown = true;
      latestVer = cleanLatest;
      if (semverCompare(cleanLatest, cleanLocal) >= 0) {
        targetVer = cleanLatest;
        targetTag = latest.startsWith('v') ? latest : `v${latest}`;
      }
    }
  } catch (err) {
    warn(`Latest version lookup failed (${messageOf(err)}); using local version ${targetTag}`);
  }
  return { targetVer, targetTag, latestKnown, latestVer };
}

async function cmdUpgrade(args: string[] = []): Promise<void> {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdUpgradeHelp();
    return;
  }
  header('🔄 Upgrading Konoha');
  log(`  Preparing to upgrade Konoha to the latest version...`);

  const autoYes = args && (args.includes('--yes') || args.includes('-y'));
  const doUpgrade = autoYes ? true : await confirmPrompt('Proceed with upgrading Konoha and modify ~/.gemini configurations?', true);

  if (!doUpgrade) {
    warn('Upgrade aborted.');
    return;
  }

  // A fresh, confirmed attempt supersedes any marker left by a previous run, so
  // stale "interrupted" notices do not accumulate across attempts. Force reinstall
  // if recovering from an interrupted upgrade so torn files are replaced.
  const recoveringInterrupted = Boolean(readUpgradePendingMarker());
  clearUpgradePendingMarker();

  const choices = await collectUpgradeChoices(args);

  log('');
  const pbar = new KonohaProgressBar({ total: 7, width: 28, title: 'Upgrade' });

  pbar.start(`${C.cyan}[Stage 1/7]${C.reset} Backing up client configurations & detecting package manager...`);
  try {
    const backupSummary = executePreInstallBackup({ projectRoot: process.cwd() });
    for (const line of (backupSummary.summaryLines || [])) {
      pbar.logStep(line.trim());
    }
    runTransactionalDatabaseMigration();
  } catch (backupErr) {
    pbar.stopPulse();
    error(`Pre-upgrade configuration backup verification failed: ${messageOf(backupErr)}`);
    process.exit(1);
  }
  const isWin = process.platform === 'win32';
  purgePackageCaches({ silent: true });

  const localVer = getCliVersion();
  const forceReinstall = Boolean((args && (args.includes('--force') || args.includes('-f'))) || recoveringInterrupted || hasTornLegacyRuntime(SKILLS_DB_DIR));
  const override = resolveUpgradeTargetOverride();
  const resolved = override ? null : await resolveTargetVersion(localVer);
  const targetVer = (override ? override.targetVer : resolved!.targetVer) || '';
  const targetTag = override ? override.targetTag : resolved!.targetTag;
  const cleanTarget = targetVer.replace(/^v/, '');
  const pkgTarget = override ? override.tarballPath : `konoha-mcp@${cleanTarget}`;

  const existingPkgRoot = (!override && !forceReinstall && resolved?.latestKnown)
    ? locateGlobalPackageRoot(isWin, cleanTarget)
    : null;
  const existingInstalled = existingPkgRoot ? readInstalledVersion(existingPkgRoot) : null;
  if (isAlreadyCurrentRegistryRelease({
    hasOverride: Boolean(override),
    forceReinstall,
    latestKnown: Boolean(resolved?.latestKnown),
    latestVer: resolved ? resolved.latestVer : null,
    cleanTarget,
    installedSource: existingInstalled ? existingInstalled.source : null,
    installedVersion: existingInstalled ? existingInstalled.version : null
  })) {
    pbar.update(1, `${C.cyan}[Stage 2/7]${C.reset} Konoha v${cleanTarget} is already up to date (published: v${resolved!.latestVer}); skipping redundant download...`);
    pbar.logStep(`Already running Konoha v${cleanTarget} (latest published: v${resolved!.latestVer}); verifying runtime and client configurations`);
    await runPostUpgradeInit(pbar, targetTag, choices, isWin);
    return;
  }

  const pmCandidates = buildPackageManagerCandidates(pkgTarget, isWin);
  pbar.logStep(`Target: ${C.green}${pkgTarget}${C.reset} | Package Manager: ${C.bold}${pmCandidates[0].name}${C.reset}`);

  const sourceLabel = override ? 'local tarball' : 'npm registry';
  pbar.update(1, `${C.cyan}[Stage 2/7]${C.reset} Fetching ${pkgTarget} from ${sourceLabel} via ${pmCandidates[0].name}...`);
  pbar.startPulse(`${C.cyan}[Stage 2/7]${C.reset} Downloading and installing Konoha package via ${pmCandidates[0].name}...`);

  if (isWin) await stopActiveKonohaDaemons();
  if (isWin) writeUpgradePendingMarker(cleanTarget);

  const pkgInstall = executePackageInstall(pmCandidates, pkgTarget, targetTag, isWin, pbar);
  if (!pkgInstall.ok) {
    // Every package manager and the GitHub fallback failed. Continuing would run
    // the post-upgrade lifecycle against the old package and then report success.
    // Clear the marker: this is a clean, reported failure, not an interrupted one.
    clearUpgradePendingMarker();
    pbar.stopPulse();
    error(`Upgrade aborted: no package manager could install ${pkgTarget}.`);
    error('  Your existing installation and configuration were not modified.');
    if (pkgInstall.permissionDenied) {
      const globalRoot = locateGlobalPackageRoot(isWin, cleanTarget);
      error('');
      error('  Cause: the global npm prefix is not writable by this user, so the');
      error('  package manager could not replace the installed files.');
      if (globalRoot) error(`  Global prefix: ${globalRoot}`);
      error('  Recovery (pick one):');
      error(`    sudo npm install -g ${pkgTarget}`);
      error('    # or install into a user-owned prefix and put it first on PATH:');
      error(`    npm config set prefix "$HOME/.local" && npm install -g ${pkgTarget}`);
      error(`  Then re-run: konoha upgrade --yes`);
    } else {
      if (pkgInstall.error) error(`  Last error: ${pkgInstall.error}`);
      if (isWin && /EBUSY|resource busy|used by another process/i.test(String(pkgInstall.error || ''))) {
        error('  Files appear locked by a running process; close Konoha/IDE terminals, then:');
      }
      error('  Recovery: install directly, then re-run this command:');
      error(`    npm install -g ${pkgTarget}`);
      error('    konoha upgrade --yes');
    }
    process.exit(1);
  }

  await runPostUpgradeInit(pbar, targetTag, choices, isWin);
}

export { withUpgradeStep, runPostUpgradeInit, cmdUpgrade, writeUpgradePendingMarker, readUpgradePendingMarker, clearUpgradePendingMarker, cmdUpgradeHelp, locateGlobalPackageRoot, readInstalledVersion, executePackageInstall, parseSemver, semverCompare, fetchJsonUrl, getLatestVersion };
