/**
 * bin/commands/upgrade.js — Automated In-Place Upgrader from npm Registry.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { swallow } = require("@konoha/kernel");

const { HOME, SKILLS_DB_DIR, UI_PORT, INSTALLER_TIMEOUT_MS } = require("../lib/paths");
const { FIXED_INSTALLER_TIMEOUT_MS } = require("@konoha/primitives");
import { writeUpgradePendingMarker, clearUpgradePendingMarker, readUpgradePendingMarker } from "./upgrade_marker.js";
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
import { extractPackageManagerError, formatUpgradeTimeoutHandling, isPackageManagerTimeout } from '../lib/upgrade_pm_error.js';
import { fetchJsonUrl, getLatestVersion, resolveTargetVersion } from '../lib/upgrade_registry.js';
import {
  appendPnpmAllowBuildFlag,
  buildInstallRetryAttempts,
  buildPmSpawnEnv,
  collectPlatformGlobalRootHints,
  buildResilientPmInstallArgs,
  buildRegistryTarballUrl,
  detectOwningPackageManager,
  parsePnpmGlobalBinDirFromError,
  resolveNeutralPmCwd,
  resolvePmCommand,
  spawnPmSync
} from '../lib/upgrade_pm.js';
import type { InstallAttempt, PmCandidate } from '../lib/upgrade_pm.js';

/** The progress bar surface the upgrade steps drive. */
interface UpgradeBar { update: (n: number, s?: string) => void; stopPulse: () => void; logStep: (msg: string) => void; startPulse: (label?: string) => void; finish: (s?: string) => void; fail: (reason?: string) => void; }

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

function buildPackageManagerCandidates(pkgTarget: string, isWin: boolean, existingGlobalRoot: string | null = null): PmCandidate[] {
  const pmCandidates: PmCandidate[] = [];
  const neutralCwd = resolveNeutralPmCwd();
  const spawnEnv = buildPmSpawnEnv();

  const pnpmResolved = resolvePmCommand('pnpm', isWin, spawnEnv, neutralCwd);
  const npmResolved = resolvePmCommand('npm', isWin, spawnEnv, neutralCwd);
  const yarnResolved = resolvePmCommand('yarn', isWin, spawnEnv, neutralCwd);

  const pnpmCmd = pnpmResolved || (isWin ? 'pnpm.cmd' : 'pnpm');
  const npmCmd = npmResolved || (isWin ? 'npm.cmd' : 'npm');
  const yarnCmd = yarnResolved || (isWin ? 'yarn.cmd' : 'yarn');

  const scriptPath = (process.argv[1] || '').toLowerCase();
  const owningPm = detectOwningPackageManager({
    scriptPath,
    globalPkgRoot: existingGlobalRoot,
    konohaHome: SKILLS_DB_DIR
  });

  const buildPnpmArgs = () => appendPnpmAllowBuildFlag(buildResilientPmInstallArgs('pnpm', pkgTarget), pnpmCmd, isWin, spawnEnv, neutralCwd);
  const addPnpm = () => { if (pnpmResolved && !pmCandidates.some(c => c.name === 'pnpm')) pmCandidates.push({ name: 'pnpm', cmd: pnpmCmd, args: buildPnpmArgs() }); };
  const addNpm = () => { if (npmResolved && !pmCandidates.some(c => c.name === 'npm')) pmCandidates.push({ name: 'npm', cmd: npmCmd, args: buildResilientPmInstallArgs('npm', pkgTarget) }); };
  const addYarn = () => { if (yarnResolved && !pmCandidates.some(c => c.name === 'yarn')) pmCandidates.push({ name: 'yarn', cmd: yarnCmd, args: buildResilientPmInstallArgs('yarn', pkgTarget) }); };

  if (owningPm === 'npm') addNpm();
  else if (owningPm === 'yarn') addYarn();
  else if (owningPm === 'pnpm') addPnpm();

  addNpm();
  addPnpm();
  addYarn();

  if (pmCandidates.length === 0) {
    pmCandidates.push({ name: 'npm', cmd: npmCmd, args: buildResilientPmInstallArgs('npm', pkgTarget) });
    pmCandidates.push({ name: 'pnpm', cmd: pnpmCmd, args: buildPnpmArgs() });
  }
  return pmCandidates;
}

// A root-owned global prefix (`/usr/lib/node_modules`, `/usr/bin`) makes the
// package manager fail with EACCES on the final rename. That is a distinct
// failure from "package not found", and the recovery differs: it needs sudo or
// a user-writable prefix, not a different package name.
const PERMISSION_DENIED_RE = /EACCES|EPERM|permission denied|operation not permitted|access is denied/i;

function tryInstallCandidate(pm: PmCandidate, args: string[], spawnOptions: Record<string, unknown>, isWin = false): InstallAttempt {
  try {
    const res = isWin
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', buildWinCmdInvocation(pm.cmd, args)], { encoding: 'utf8', stdio: spawnOptions.stdio, timeout: spawnOptions.timeout, cwd: spawnOptions.cwd, env: spawnOptions.env, windowsVerbatimArguments: true, windowsHide: true })
      : spawnSync(pm.cmd, args, spawnOptions);
    if (res.status === 0) return { success: true };
    const raw = `${(res.stderr ?? '').toString()}\n${(res.stdout ?? '').toString()}`;
    const errMsg = extractPackageManagerError(res);
    return { success: false, error: errMsg, rawOutput: raw, permissionDenied: PERMISSION_DENIED_RE.test(raw), timedOut: isPackageManagerTimeout(res, errMsg) };
  } catch (err) {
    const msg = messageOf(err);
    return { success: false, error: msg, rawOutput: msg, permissionDenied: PERMISSION_DENIED_RE.test(msg), timedOut: isPackageManagerTimeout({ error: err }, msg) };
  }
}

function runCandidateWithRetries(
  pm: PmCandidate,
  args: string[],
  label: string,
  spawnOptions: Record<string, unknown>,
  isWin: boolean,
  recordFailure: (entryLabel: string, result: InstallAttempt) => void
): boolean {
  let currentArgs = args;
  let currentOpts = spawnOptions;
  let currentLabel = label;
  const seenKeys = new Set<string>();
  const makeKey = (a: string[], opts: Record<string, unknown>) => {
    const envObj = (opts.env || {}) as NodeJS.ProcessEnv;
    return JSON.stringify([a, envObj.PNPM_HOME || '', envObj.PATH || '', envObj.ONNXRUNTIME_NODE_INSTALL || '']);
  };
  seenKeys.add(makeKey(currentArgs, currentOpts));

  for (let attempt = 0; attempt <= 3; attempt += 1) {
    const result = tryInstallCandidate(pm, currentArgs, currentOpts, isWin);
    if (result.success) return true;
    recordFailure(currentLabel, result);

    const retryVariants = buildInstallRetryAttempts(pm, currentArgs, result, {
      isWin,
      spawnEnv: (currentOpts.env || process.env) as NodeJS.ProcessEnv,
      cwd: typeof currentOpts.cwd === 'string' ? currentOpts.cwd : undefined
    });
    const nextVariant = retryVariants.find((v) => {
      const nextOpts = v.env ? { ...currentOpts, env: v.env } : currentOpts;
      return !seenKeys.has(makeKey(v.args, nextOpts));
    });
    if (!nextVariant) return false;
    currentArgs = nextVariant.args;
    currentOpts = nextVariant.env ? { ...currentOpts, env: nextVariant.env } : currentOpts;
    currentLabel = `${label} (${nextVariant.labelSuffix})`;
    seenKeys.add(makeKey(currentArgs, currentOpts));
  }
  return false;
}

function executePackageInstall(pmCandidates: PmCandidate[], pkgTarget: string, targetTag: string, isWin: boolean, pbar: UpgradeBar): { ok: boolean; error?: string | null; permissionDenied?: boolean; timedOut?: boolean } {
  const neutralCwd = resolveNeutralPmCwd();
  const spawnEnv = buildPmSpawnEnv();
  const spawnOptions: Record<string, unknown> = {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: INSTALLER_TIMEOUT_MS,
    env: spawnEnv,
    ...(neutralCwd ? { cwd: neutralCwd } : {}),
    windowsHide: true
  };
  const errors: string[] = [];
  let permissionDenied = false;
  let timedOut = false;
  const recordFailure = (label: string, result: InstallAttempt) => {
    if (result.error) errors.push(`${label}: ${result.error}`);
    permissionDenied = permissionDenied || Boolean(result.permissionDenied);
    timedOut = timedOut || Boolean(result.timedOut);
  };

  for (const pm of pmCandidates) {
    if (runCandidateWithRetries(pm, pm.args, String(pm.name || pm.cmd), spawnOptions, isWin, recordFailure)) {
      pbar.stopPulse();
      pbar.logStep(`Konoha installed via ${pm.name}`);
      return { ok: true };
    }
  }

  // A local tarball has no registry counterpart and no GitHub tag to fall back
  // to; rewriting it into a git URL would install something the caller never
  // asked for. Report the package-manager failure instead.
  if (/\.tgz$/i.test(pkgTarget)) {
    const lastError = errors.length > 0 ? errors.join('; ') : null;
    pbar.stopPulse();
    pbar.logStep(lastError ? `Package manager note (${lastError})` : 'Package manager could not install the local tarball');
    return { ok: false, error: lastError, permissionDenied, timedOut };
  }

  const registryTarballUrl = buildRegistryTarballUrl(pkgTarget);
  if (registryTarballUrl) {
    for (const pm of pmCandidates) {
      const tarballArgs = pm.args.map(a => a === pkgTarget ? registryTarballUrl : a);
      if (runCandidateWithRetries(pm, tarballArgs, `${String(pm.name || pm.cmd)} (tarball fallback)`, spawnOptions, isWin, recordFailure)) {
        pbar.stopPulse();
        pbar.logStep(`Konoha installed from registry tarball via ${pm.name}`);
        return { ok: true };
      }
    }
  }

  const safeGitTag = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(targetTag || '').trim())
    ? String(targetTag).trim()
    : null;
  const gitPkgTarget = safeGitTag ? `github:andycungkrinx91/konoha#${safeGitTag}` : null;
  if (gitPkgTarget) {
    for (const pm of pmCandidates) {
      const fallbackArgs = pm.args.map(a => a === pkgTarget ? gitPkgTarget : a);
      const result = tryInstallCandidate(pm, fallbackArgs, spawnOptions, isWin);
      if (result.success) {
        pbar.stopPulse();
        pbar.logStep(`Konoha ${safeGitTag} installed from GitHub fallback via ${pm.name}`);
        return { ok: true };
      }
      recordFailure(`${String(pm.name || pm.cmd)} (github fallback)`, result);
    }
  }

  const lastError = errors.length > 0 ? errors.join('; ') : null;
  pbar.stopPulse();
  pbar.logStep(lastError ? `Package manager install failed (${lastError})` : 'Package manager install failed');
  return { ok: false, error: lastError, permissionDenied, timedOut };
}

function readCandidateFromPkgDir(pkgDir: string): { dir: string; version: string } | null {
  const pkgJson = path.join(pkgDir, 'package.json');
  if (!fileExists(pkgJson)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
    if (parsed && parsed.version && (fileExists(path.join(pkgDir, 'dist', 'bin', 'cli.js')) || fileExists(path.join(pkgDir, 'bin', 'cli.js')))) {
      return { dir: pkgDir, version: String(parsed.version).trim() };
    }
  } catch (err) { swallow(err, 'upgrade:read_candidate_pkg'); }
  return null;
}

function collectValidGlobalRoot(out: string | undefined, roots: Set<string>): void {
  const cleanOut = String(out || '').trim().split(/\r?\n/).filter(Boolean).pop();
  if (!cleanOut || !(path.posix.isAbsolute(cleanOut) || path.win32.isAbsolute(cleanOut))) return;
  const hasPkg = expandGlobalPackageRoots([cleanOut]).some((r: string) =>
    fileExists(path.join(r, 'konoha-mcp', 'package.json')) || fileExists(path.join(r, 'konoha', 'package.json'))
  );
  if (hasPkg) roots.add(cleanOut);
}

function probePmGlobalRoot(
  baseCmd: 'pnpm' | 'npm',
  isWin: boolean,
  baseEnv: NodeJS.ProcessEnv,
  neutralCwd: string | undefined,
  roots: Set<string>
): void {
  const resolvedCmd = resolvePmCommand(baseCmd, isWin, baseEnv, neutralCwd) || baseCmd;
  try {
    const res = spawnPmSync(resolvedCmd, ['root', '-g'], isWin, { cwd: neutralCwd, env: baseEnv, timeout: 30000 });
    collectValidGlobalRoot(res.stdout, roots);
    if (res.status === 0 || baseCmd !== 'pnpm') return;
    const parsedBinDir = parsePnpmGlobalBinDirFromError(`${res.stderr ?? ''}\n${res.stdout ?? ''}`);
    if (!parsedBinDir) return;
    const retryEnv = buildPmSpawnEnv(baseEnv, parsedBinDir);
    const retryRes = spawnPmSync(resolvedCmd, ['root', '-g'], isWin, { cwd: neutralCwd, env: retryEnv, timeout: 30000 });
    collectValidGlobalRoot(retryRes.stdout, roots);
  } catch (err) { swallow(err, 'upgrade:probe_global_root'); }
}

function locateGlobalPackageRoot(isWin: boolean = process.platform === 'win32', targetVer = ''): string | null {
  const roots = new Set<string>();
  const neutralCwd = resolveNeutralPmCwd();
  const baseEnv = buildPmSpawnEnv();

  probePmGlobalRoot('pnpm', isWin, baseEnv, neutralCwd, roots);
  probePmGlobalRoot('npm', isWin, baseEnv, neutralCwd, roots);

  const homeDir = process.env.HOME || process.env.USERPROFILE || HOME;
  for (const hint of collectPlatformGlobalRootHints(isWin, homeDir)) {
    if (!fileExists(hint)) continue;
    if (/[\\/]node_modules$/i.test(hint)) {
      roots.add(hint);
    } else {
      collectValidGlobalRoot(hint, roots);
    }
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
    const realOrResolved = (p: string) => {
      try { return fs.realpathSync(p); } catch { return path.resolve(p); }
    };
    const rel = path.relative(realOrResolved(SKILLS_DB_DIR), realOrResolved(candidate));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch (err) {
    swallow(err, 'upgrade:is_under_runtime_mirror');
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
      } catch (err) { swallow(err, 'upgrade:rtk_deploy'); }
    }
    try { const f = (require('../../src/forma_installer') as { refreshForma: (s?: boolean) => { ok: boolean; reason: string } }).refreshForma(true); if (f.ok) pbar.logStep(`Forma 3D ready (${f.reason})`); } catch (err) { swallow(err, 'upgrade:forma_refresh'); }
    try {
      const { checkPython } = require('../lib/prompt');
      const { registerMcp } = require('../lib/runtime_mcp');
      const python = checkPython() || 'python3';
      registerMcp(python, true, mcpChoices);
    } catch (err) { swallow(err, 'upgrade:register_mcp'); }
  }

  try {
    const { installCliRuntime } = require('../lib/runtime');
    installCliRuntime({ sourceRoot: globalPkgRoot });
  } catch (err) { swallow(err, 'upgrade:sync_runtime'); }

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
    const { sanitizeInstalledDependencies } = require('../../src/postinstall_sanitize') as {
      sanitizeInstalledDependencies?: (rootDir?: string) => { removed: string[] };
    };
    if (typeof sanitizeInstalledDependencies === 'function') sanitizeInstalledDependencies(globalPkgRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[upgrade:sanitize] WARNING: dependency sanitization failed; flagged playwright-core scripts may remain: ${msg}\n`
    );
  }
  try {
    const { installCliRuntime } = require('../lib/runtime');
    installCliRuntime({ sourceRoot: globalPkgRoot });
  } catch (err) { swallow(err, 'upgrade:prepare_source_root'); }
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

async function runInitOrSyncStep(params: { pbar: UpgradeBar; injectConfigs: boolean; globalPkgRoot: string | null; migrateClientPaths?: boolean; deps?: PostUpgradeDeps; explicitRecovery?: boolean }): Promise<void> {
  const { pbar, injectConfigs, globalPkgRoot, migrateClientPaths = true, deps = {}, explicitRecovery = false } = params;
  const { runForcedRuntimeSync = defaultRunForcedRuntimeSync, assertForcedRuntimeSync = defaultAssertForcedRuntimeSync, cmdInit = defaultCmdInit, syncMigratedClientPaths = defaultSyncMigratedClientPaths, assertClientPathMigration = defaultAssertClientPathMigration } = deps;
  if (!injectConfigs) {
    pbar.logStep('Syncing Konoha runtime and SQLite database (no client config injection; use "konoha init --client=<name>" to append client configs)');
    // No resolvable package root means there is nothing to sync; skip the step
    // rather than run the install against an empty source.
    if (globalPkgRoot) {
      const syncResult = await withUpgradeStep('runtime install', () => runForcedRuntimeSync(globalPkgRoot, purgePackageCaches, {
        migrateClientPaths,
        ...(explicitRecovery ? { explicitRecovery: true } : {}),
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

async function runPostUpgradeInit(pbar: UpgradeBar, targetTag: string, choices: { injectConfigs?: boolean; migrateClientPaths?: boolean; rtk?: boolean; aislop?: boolean; explicitRecovery?: boolean } = {}, isWin = process.platform === 'win32', deps: PostUpgradeDeps = {}): Promise<void> {
  const { injectConfigs = false, migrateClientPaths = true, rtk = true, aislop = true, explicitRecovery = false } = choices;
  const { syncMigratedClientPaths = defaultSyncMigratedClientPaths, assertClientPathMigration = defaultAssertClientPathMigration } = deps;
  const cleanTarget = String(targetTag || '').replace(/^v/, '');
  const globalPkgRoot = (deps.locateGlobalPackageRoot ?? locateGlobalPackageRoot)(isWin, cleanTarget);
  (deps.prepareUpgradeSourceRoot ?? prepareUpgradeSourceRoot)(globalPkgRoot);
  const repairShims = () => (deps.repairGlobalShims ?? ((root?: string | null) => repairGlobalShimsSafely(warn, root)))(globalPkgRoot);
  if (globalPkgRoot && fileExists(path.join(globalPkgRoot, 'dist', 'bin', 'cli.js'))) repairShims();
  let shimsSyncedAfterInstall = false;

  pbar.update(2, `${C.cyan}[Stage 3/7]${C.reset} Verifying Node.js, uv, and runtime dependencies...`);
  try {
    await runInitOrSyncStep({ pbar, injectConfigs, globalPkgRoot, migrateClientPaths, deps, explicitRecovery });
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
    for (const line of (backupSummary.summaryLines || [])) pbar.logStep(line.trim());
    const dbMig = runTransactionalDatabaseMigration();
    if (!dbMig?.ok) {
      pbar.stopPulse();
      error(`Database migration failed: ${dbMig?.reason || 'unknown database error'}`);
      if (dbMig?.recoveryHint) warn(dbMig.recoveryHint);
      process.exit(1);
    }
    if (dbMig.recovered && dbMig.recoveryNotice) pbar.logStep(dbMig.recoveryNotice);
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
  const resolved = override ? null : await resolveTargetVersion(localVer, warn);
  const targetVer = (override ? override.targetVer : resolved!.targetVer) || '';
  const targetTag = override ? override.targetTag : resolved!.targetTag;
  const cleanTarget = targetVer.replace(/^v/, '');
  const pkgTarget = override ? override.tarballPath : `konoha-mcp@${cleanTarget}`;

  const existingPkgRoot = override ? null : locateGlobalPackageRoot(isWin, cleanTarget);
  const existingInstalled = (existingPkgRoot && !forceReinstall && resolved?.latestKnown)
    ? readInstalledVersion(existingPkgRoot)
    : null;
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
    await runPostUpgradeInit(pbar, targetTag, { ...choices, explicitRecovery: autoYes }, isWin);
    return;
  }

  const pmCandidates = buildPackageManagerCandidates(pkgTarget, isWin, existingPkgRoot);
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
      const globalRoot = existingPkgRoot || locateGlobalPackageRoot(isWin, cleanTarget);
      error('');
      error('  Cause: the global install prefix is not writable by this user, or a');
      error('  running process holds a lock on the existing Konoha files.');
      if (globalRoot) error(`  Global prefix: ${globalRoot}`);
      if (isWin) {
        error('  Recovery (pick one):');
        error('    Close running Konoha/IDE terminals, then run in an Administrator terminal:');
        error(`    npm install -g ${pkgTarget}`);
        error('    # or configure a user-owned prefix on PATH:');
        error(`    npm config set prefix "%LOCALAPPDATA%\\npm" && npm install -g ${pkgTarget}`);
      } else {
        error('  Recovery (pick one):');
        error(`    sudo npm install -g ${pkgTarget}`);
        error('    # or install into a user-owned prefix and put it first on PATH:');
        error(`    npm config set prefix "$HOME/.local" && npm install -g ${pkgTarget}`);
      }
      error(`  Then re-run: konoha upgrade --yes`);
    } else {
      if (pkgInstall.error) error(`  Last error: ${pkgInstall.error}`);
      if (pkgInstall.timedOut) error(`  ${formatUpgradeTimeoutHandling(pkgInstall.error)}`);
      if (isWin && /EBUSY|resource busy|used by another process/i.test(String(pkgInstall.error || ''))) {
        error('  Files appear locked by a running process; close Konoha/IDE terminals, then:');
      }
      error('  Recovery: install directly, then re-run this command:');
      error(`    pnpm add -g ${pkgTarget} --fetch-timeout=${FIXED_INSTALLER_TIMEOUT_MS} --network-concurrency=1`);
      error(`    # or via npm:`);
      error(`    npm install -g ${pkgTarget} --fetch-timeout=${FIXED_INSTALLER_TIMEOUT_MS} --maxsockets=1`);
      error('    konoha upgrade --yes');
    }
    process.exit(1);
  }

  await runPostUpgradeInit(pbar, targetTag, { ...choices, explicitRecovery: autoYes }, isWin);
}

export { withUpgradeStep, runPostUpgradeInit, cmdUpgrade, writeUpgradePendingMarker, readUpgradePendingMarker, clearUpgradePendingMarker, cmdUpgradeHelp, locateGlobalPackageRoot, readInstalledVersion, buildPackageManagerCandidates, executePackageInstall, parseSemver, semverCompare, fetchJsonUrl, getLatestVersion };
