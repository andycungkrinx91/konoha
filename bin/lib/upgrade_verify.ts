
/**
 * bin/lib/upgrade_verify.js — the "did the upgrade actually take?" gate.
 *
 * `konoha upgrade` can install a new package and still leave `konoha` on PATH
 * resolving to an older copy (a ~/.local/bin shim ahead of the npm prefix, a
 * stale nvm shim). Reporting success in that state is the 2.2.19 defect, so the
 * version a fresh shell would run is spawned and compared against the package
 * that was installed.
 */

import type { Dirent } from 'fs';
import { messageOf } from './cli_types.js';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { fileExists } = require('./prompt');
const { error, warn } = require('./format');
const { swallow } = require('@konoha/kernel');
const { SKILLS_DB_DIR } = require('./paths') as { SKILLS_DB_DIR: string };
const { runtimeMcpBootFailure } = require('./runtime_boot_probe') as typeof import('./runtime_boot_probe.js');
const { pruneRemovedMirrorFiles, pruneStaleDistArtifacts, verifyRuntimeSyncParity } = require('./mirror_prune') as typeof import('./mirror_prune.js');

function syncMigratedClientPaths(
  logFn?: (msg: string) => void,
  upgradeRoot?: string
): { migrated: string[]; skipped: string[]; errors: string[] } {
  const resolvedRoot = upgradeRoot || process.env.KONOHA_UPGRADE_SOURCE_ROOT || '';
  const upgradedClientsMod = resolvedRoot ? path.join(resolvedRoot, 'dist', 'bin', 'commands', 'doctor_clients.js') : '';
  const doctorClientsMod = upgradedClientsMod && fileExists(upgradedClientsMod)
    ? upgradedClientsMod
    : '../commands/doctor_clients';
  const { migrateLegacyClientConfigPaths } = require(doctorClientsMod) as {
    migrateLegacyClientConfigPaths: () => { migrated: string[]; skipped: string[]; errors: string[] };
  };
  const result = migrateLegacyClientConfigPaths();
  if (result.migrated.length > 0 && typeof logFn === 'function') {
    logFn(`Migrated ${result.migrated.length} legacy client config(s) to dist/bin and dist/src`);
  }
  if (result.errors.length > 0) {
    warn(`Client config path migration errors: ${result.errors.join('; ')}`);
  }
  return result;
}

function assertClientPathMigration(result: { errors: string[] }): void {
  if (result.errors.length > 0) {
    throw new Error(`Client config path migration failed: ${result.errors.join('; ')}`);
  }
}

/** First `konoha` a fresh shell resolves, or null. */
function resolvePathKonoha(isWin = process.platform === 'win32') {
  const name = isWin ? 'konoha.cmd' : 'konoha';
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const rawDir of dirs) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

/**
 * Version that PATH's `konoha` reports, spawned as its own process.
 * `path: null` means nothing named konoha is on PATH — after an install that
 * just succeeded that is a failure, not a neutral case.
 */
function readPathKonohaVersion(isWin = process.platform === 'win32') {
  const cliPath = resolvePathKonoha(isWin);
  if (!cliPath) return { path: null, version: null, error: 'no konoha executable on PATH' };
  try {
    const res = isWin
      ? spawnSync(`"${cliPath}" --version`, { encoding: 'utf8', timeout: 60000, shell: true, windowsHide: true })
      : spawnSync(cliPath, ['--version'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    const out = `${res.stdout || ''}${res.stderr || ''}`;
    // `konoha --version` prints a banner and an update check; only the labelled
    // line is this binary's version. A bare semver match could pick up the
    // "Latest:" version from the registry response instead.
    const labelled = out.match(/Current Version:\s*v?(\d+\.\d+\.\d+)/);
    if (labelled) return { path: cliPath, version: labelled[1] };
    return { path: cliPath, version: null, error: `exit ${res.status}, no "Current Version" line` };
  } catch (err) {
    return { path: cliPath, version: null, error: messageOf(err) };
  }
}

function failUpgradeVerification(
  reason: string,
  cleanTarget: string,
  onPath: { path?: string | null; version?: string | null }
): void {
  error(`Upgrade verification failed: ${reason}`);
  error(`  PATH resolves 'konoha' to: ${onPath.path || '<not found on PATH>'}`);
  error(`  Expected: ${cleanTarget}`);
  error(`Re-run: npm install -g konoha-mcp@${cleanTarget}`);
  process.exit(1);
}

/**
 * Throws-by-exiting unless the PATH binary reports the version the package
 * install produced. Returns the probe result on success.
 */
function assertPathVersionMatches(
  installedVersion: string,
  cleanTarget: string,
  isWin = process.platform === 'win32'
): Record<string, unknown> | null {
  const onPath = readPathKonohaVersion(isWin);
  if (onPath.path === null) {
    failUpgradeVerification('no konoha executable could be found on PATH after the install.', cleanTarget, onPath);
  }
  if (onPath.version === null) {
    failUpgradeVerification(
      `PATH 'konoha' at ${onPath.path} did not report a version (${onPath.error || 'no output'}).`,
      cleanTarget,
      onPath
    );
  }
  if (onPath.version !== installedVersion) {
    failUpgradeVerification(
      `PATH 'konoha' reports v${onPath.version} but the installed package is v${installedVersion}.`,
      cleanTarget,
      onPath
    );
  }
  return onPath;
}

/**
 * `KONOHA_UPGRADE_TARGET=<path/to/konoha-mcp-x.y.z.tgz>` points the upgrade at a
 * local tarball instead of the registry. It exists so the upgrade path can be
 * exercised end-to-end against an unpublished build; with it unset the upgrade
 * behaves exactly as before.
 *
 * Returns null when unset. Exits on a path that does not exist: a typo must not
 * silently fall through to a registry upgrade of a different version.
 */
function resolveUpgradeTargetOverride() {
  const raw = process.env.KONOHA_UPGRADE_TARGET;
  if (!raw) return null;
  const tarballPath = path.resolve(raw);
  if (!fileExists(tarballPath)) {
    error(`KONOHA_UPGRADE_TARGET does not exist: ${tarballPath}`);
    process.exit(1);
  }
  let targetVer = '';
  let extractError = '';
  try {
    const res = spawnSync('tar', ['-xzOf', tarballPath, 'package/package.json'], {
      encoding: 'utf8', timeout: 30000, windowsHide: true
    });
    if (res.status !== 0) {
      extractError = `tar exited ${res.status}`;
    } else {
      const parsed = JSON.parse(res.stdout);
      if (parsed && /\d+\.\d+\.\d+/.test(String(parsed.version || ''))) targetVer = String(parsed.version).trim();
      else extractError = 'package/package.json has no version';
    }
  } catch (err) {
    extractError = messageOf(err);
  }
  // The override's whole purpose is to verify a specific build. Guessing the
  // version from the running CLI would compare the tarball against itself.
  if (!targetVer) {
    error(`KONOHA_UPGRADE_TARGET is not a readable konoha-mcp tarball (${extractError || 'unknown error'}): ${tarballPath}`);
    process.exit(1);
  }
  return { tarballPath, targetVer, targetTag: `v${targetVer}` };
}

interface ForcedRuntimeSyncDeps {
  cleanKonohaRuntimeDir?: (opts: { silent?: boolean; vacuumDatabase?: boolean }) => { errors?: string[] } | void;
  installFileTools?: (silent?: boolean) => boolean;
  installCliRuntime?: (opts: { sourceRoot: string; throwOnError?: boolean }) => void;
  runMigration?: (opts: Record<string, unknown>) => Promise<{ ok?: boolean; missingRequired?: string[] }>;
  syncTemplateSkillsOrThrow?: () => void;
  deployKonohaCommands?: (() => unknown) | null;
  syncMigratedClientPaths?: (logFn?: (msg: string) => void, upgradeRoot?: string) => { migrated: string[]; skipped: string[]; errors: string[] };
  probeRuntimeMcpBoot?: typeof import('./runtime_boot_probe.js').probeRuntimeMcpBoot;
  writeAutoSetupMarkers?: (cliVer?: string) => void;
}

interface PostUpgradeDeps {
  locateGlobalPackageRoot?: (isWin: boolean, targetVer: string, preferredPm?: 'npm' | 'pnpm' | 'yarn' | null) => string | null;
  prepareUpgradeSourceRoot?: (globalPkgRoot: string | null) => void;
  runForcedRuntimeSync?: typeof runForcedRuntimeSync;
  assertForcedRuntimeSync?: typeof assertForcedRuntimeSync;
  cmdInit?: (args: string[], opts: Record<string, unknown>) => Promise<unknown> | unknown;
  syncMigratedClientPaths?: typeof syncMigratedClientPaths;
  assertClientPathMigration?: typeof assertClientPathMigration;
  deployOptionalRtkAndRepairShims?: (
    pbar: unknown,
    rtk: boolean,
    globalPkgRoot: string | null,
    mcpChoices: { injectConfigs?: boolean; aislop?: boolean } | null
  ) => void;
  repairGlobalShims?: (pkgRoot?: string | null) => void;
  readInstalledVersion?: (preferredRoot: string | null) => { version: string | null; source: string; error?: string };
  assertPathVersionMatches?: typeof assertPathVersionMatches;
}

/**
 * Clean stale runtime caches/artifacts, sync CLI + file-tools runtime files,
 * run SQLite migrations, and refresh template skills from the package root.
 */
async function runForcedRuntimeSync(
  globalPkgRoot: string,
  purgePackageCaches?: (opts?: { silent?: boolean }) => void,
  options: {
    migrateClientPaths?: boolean;
    skipEmbeddings?: boolean;
    explicitRecovery?: boolean;
    logStep?: (msg: string) => void;
    logSink?: (line: string) => void;
    deps?: ForcedRuntimeSyncDeps;
  } = {}
): Promise<{ ok: boolean; missingRequired?: unknown; reason?: string; migratedConfigs?: string[]; migrationErrors?: string[] }> {
  const failures: string[] = [];
  const deps = options.deps || {};
  if (typeof purgePackageCaches === 'function') {
    purgePackageCaches({ silent: true });
  }
  const cleanKonohaRuntimeDir = deps.cleanKonohaRuntimeDir || require('../../src/deploy_utils').cleanKonohaRuntimeDir;
  const cleanResult = cleanKonohaRuntimeDir({ silent: true, vacuumDatabase: true });
  if (Array.isArray(cleanResult?.errors) && cleanResult.errors.length > 0) {
    failures.push(`Runtime cleanup failed: ${cleanResult.errors.join('; ')}`);
  }
  const prevUpgradeSourceRoot = process.env.KONOHA_UPGRADE_SOURCE_ROOT;
  if (globalPkgRoot) process.env.KONOHA_UPGRADE_SOURCE_ROOT = globalPkgRoot;
  try {
    try {
      const installCliRuntime = deps.installCliRuntime || require('./runtime').installCliRuntime;
      installCliRuntime({ sourceRoot: globalPkgRoot, throwOnError: true });
    } catch (err) {
      const reason = messageOf(err);
      swallow(err, 'upgrade_verify.installCliRuntime');
      failures.push(`CLI runtime sync failed: ${reason}`);
    }
    const installFileTools = deps.installFileTools || require('../../src/deploy_installer').installFileTools;
    const fileToolsInstalled = installFileTools(true);
    if (fileToolsInstalled === false) {
      failures.push('File-tools installation failed: file_tools_mcp.js missing after sync');
    }
  } finally {
    if (prevUpgradeSourceRoot === undefined) delete process.env.KONOHA_UPGRADE_SOURCE_ROOT;
    else process.env.KONOHA_UPGRADE_SOURCE_ROOT = prevUpgradeSourceRoot;
  }
  if (!deps.installCliRuntime && !deps.installFileTools && globalPkgRoot && fileExists(path.join(globalPkgRoot, 'dist', 'src'))) {
    const parity = verifyRuntimeSyncParity(globalPkgRoot, SKILLS_DB_DIR);
    if (!parity.ok) failures.push(`Runtime parity check failed (${parity.mismatches.length} mismatch(es)): ${parity.mismatches.slice(0, 5).join(', ')}`);
  }

  let migrationResult: { ok: boolean; missingRequired?: unknown; reason?: string; migratedConfigs?: string[]; migrationErrors?: string[] } = { ok: false };
  try {
    const runMigration = deps.runMigration || require('../../src/migrate').runMigration;
    const result = (!options.skipEmbeddings && typeof options.logSink !== 'function')
      ? await runMigration({ requireSkill: ['genin-skill'] })
      : await runMigration({
          requireSkill: ['genin-skill'],
          ...(options.skipEmbeddings ? { skipEmbeddings: true } : {}),
          ...(typeof options.logSink === 'function' ? { logSink: options.logSink } : {})
        });
    migrationResult = {
      ok: Boolean(result && result.ok !== false),
      missingRequired: result ? result.missingRequired : undefined
    };
    if (!migrationResult.ok) failures.push('SQLite migration reported failure');
    if (Array.isArray(result?.missingRequired) && result.missingRequired.length > 0) {
      failures.push(`Required migrated files are missing: ${result.missingRequired.join(', ')}`);
    }
  } catch (err) {
    migrationResult = { ok: false, reason: messageOf(err) };
    failures.push(`SQLite migration failed: ${migrationResult.reason}`);
  }

  try {
    const syncTemplateSkillsOrThrow = deps.syncTemplateSkillsOrThrow || require('./runtime_lifecycle').syncTemplateSkillsOrThrow;
    syncTemplateSkillsOrThrow();
  } catch (err) {
    const reason = messageOf(err);
    swallow(err, 'upgrade_verify.syncTemplateSkills');
    failures.push(`Template skill sync failed: ${reason}`);
  }
  try {
    const bootFailure = runtimeMcpBootFailure(SKILLS_DB_DIR, {
      probe: deps.probeRuntimeMcpBoot,
      ...(options.explicitRecovery ? { explicitRecovery: true } : {})
    });
    if (bootFailure) failures.push(bootFailure);
  } catch (err) {
    const reason = messageOf(err);
    swallow(err, 'upgrade_verify.probeRuntimeMcpBoot');
    failures.push(`Runtime MCP server failed to boot: ${reason}`);
  }
  try {
    let deployCommands: (() => unknown) | undefined;
    if ('deployKonohaCommands' in deps) {
      deployCommands = deps.deployKonohaCommands || undefined;
    } else {
      const cmdModPath = globalPkgRoot && fileExists(path.join(globalPkgRoot, 'dist', 'src', 'client_commands.js'))
        ? path.join(globalPkgRoot, 'dist', 'src', 'client_commands')
        : '../../src/client_commands';
      const cmdMod = require(cmdModPath) as { deployKonohaCommands?: () => unknown };
      deployCommands = cmdMod.deployKonohaCommands;
    }
    if (typeof deployCommands !== 'function') {
      failures.push('Konoha command deployment failed: deployKonohaCommands export missing');
    } else {
      deployCommands();
    }
  } catch (err) {
    const reason = messageOf(err);
    swallow(err, 'upgrade_verify.deployKonohaCommands');
    failures.push(`Konoha command deployment failed: ${reason}`);
  }
  if (options.migrateClientPaths !== false) {
    try {
      const syncPaths = deps.syncMigratedClientPaths || syncMigratedClientPaths;
      const pathMigration = syncPaths(options.logStep, globalPkgRoot);
      migrationResult.migratedConfigs = pathMigration.migrated;
      migrationResult.migrationErrors = pathMigration.errors;
      failures.push(...pathMigration.errors.map((item) => `Client config path migration failed: ${item}`));
    } catch (err) {
      const reason = messageOf(err);
      swallow(err, 'upgrade_verify.migrateLegacyClientConfigPaths');
      failures.push(`Client config path migration failed: ${reason}`);
    }
  }
  const ok = migrationResult.ok && failures.length === 0;
  if (ok) {
    try {
      const writeMarkers = deps.writeAutoSetupMarkers || require('./runtime_lifecycle').writeAutoSetupMarkers;
      let syncedVer: string | undefined;
      try {
        syncedVer = (JSON.parse(fs.readFileSync(path.join(globalPkgRoot, 'package.json'), 'utf8')) as { version?: string }).version || undefined;
      } catch (err) { swallow(err, 'upgrade_verify.readSyncedPackageVersion'); }
      writeMarkers(syncedVer);
    } catch (err) {
      swallow(err, 'upgrade_verify.writeAutoSetupMarkers');
    }
  }
  return {
    ...migrationResult,
    ok,
    reason: failures.length > 0 ? failures.join('; ') : migrationResult.reason
  };
}

/**
 * Boot the freshly synced runtime MCP server and require a real `tools/list`
 * answer. A version string cannot see a missing workspace package, so this is
 * the only check that proves the runtime require chain is intact.
 */
function assertForcedRuntimeSync(result: { ok: boolean; reason?: string }): void {
  if (!result.ok) {
    throw new Error(`Forced runtime sync failed: ${result.reason || 'one or more required steps failed'}`);
  }
}

/**
 * Expand global root directories to include pnpm v11+/v12 hashed global
 * stores (`<root>/<hash>/node_modules`), where `pnpm root -g` omits the
 * per-package `node_modules` subdirectory.
 */
function expandGlobalPackageRoots(baseRoots: Iterable<string>): string[] {
  const expanded = new Set<string>();
  const skipNames = new Set(['.pnpm', 'node_modules', 'konoha', 'konoha-mcp']);
  for (const rootDir of baseRoots) {
    if (!rootDir) continue;
    expanded.add(rootDir);
    let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }> = [];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (skipNames.has(entry.name)) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const hashedModules = path.join(rootDir, entry.name, 'node_modules');
      if (fileExists(hashedModules)) expanded.add(hashedModules);
    }
  }
  return Array.from(expanded);
}

/** Every `require('./x')`/`require('../x')` specifier in a compiled file. */
function collectRelativeRequires(code: string): string[] {
  const specifiers: string[] = [];
  const pattern = /require\(\s*(['"])(\.[^'"]*)\1\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) specifiers.push(match[2]);
  return specifiers;
}

/**
 * Compiled files under `dist/bin` that require a path outside `dist/`.
 *
 * The runtime mirror at `~/.konoha` ships `dist/` and `packages/*`, never a repo
 * `src/`. A compiled `dist/bin` file that still asks for `../../../src/x` — the
 * shape left behind by a stale pre-migration build — throws MODULE_NOT_FOUND on
 * every CLI command, which is how `konoha upgrade` died at stage 3/7.
 */
function listRuntimeJsFiles(binDir: string): string[] {
  const files: string[] = [];
  const stack = [binDir];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  }
  return files;
}

function escapingSpecifiers(file: string, distDir: string): string[] {
  let code: string;
  try {
    code = fs.readFileSync(file, 'utf8');
  } catch (err) { swallow(err, 'upgrade_verify.escapingSpecifiers'); return []; }
  return collectRelativeRequires(code).filter((specifier) => {
    const rel = path.relative(distDir, path.resolve(path.dirname(file), specifier));
    return rel.startsWith('..') || path.isAbsolute(rel);
  });
}

/**
 * POSIX-formatted relative path. `path.relative` returns `bin\\lib\\x.js` on
 * Windows, which would make the offender list platform-dependent and break the
 * shipped-artifact assertion in `tests/test_runtime_bundle_isolation.ts`.
 */
function toPosixRelative(from: string, to: string): string {
  return path.relative(from, to).replace(/\\/g, '/');
}

function findEscapingRuntimeRequires(distDir: string): Array<{ file: string; specifier: string }> {
  const binDir = path.join(distDir, 'bin');
  if (!fileExists(binDir)) return [];
  const offenders: Array<{ file: string; specifier: string }> = [];
  for (const file of listRuntimeJsFiles(binDir)) {
    for (const specifier of escapingSpecifiers(file, distDir)) {
      offenders.push({ file: toPosixRelative(distDir, file), specifier });
    }
  }
  return offenders;
}

/**
 * Fail closed when a compiled `dist/bin` would not start from the deployed tree.
 * Called after the mirror prune, so a healed runtime passes and only a genuinely
 * broken build or package can raise.
 */
function assertRuntimeImportsSelfContained(distDir: string): void {
  const offenders = findEscapingRuntimeRequires(distDir);
  if (offenders.length === 0) return;
  const sample = offenders.slice(0, 5).map((entry) => `${entry.file} -> ${entry.specifier}`).join('; ');
  throw new Error(
    `dist/bin is not self-contained: ${offenders.length} compiled file(s) require a path outside dist/ (${sample}). ` +
      'Run pnpm build:ts from the current source tree; a stale dist/ from before the src/ shim retirement must not ship.'
  );
}

interface Semver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number> | null;
}

function parseSemver(v: unknown): Semver {
  if (!v) return { major: 0, minor: 0, patch: 0, prerelease: [] as string[] };
  const clean = String(v).trim().replace(/^v/, '');
  const [main, ...preParts] = clean.split('-');
  const pre = preParts.length > 0 ? preParts.join('-') : null;
  const [major = '0', minor = '0', patch = '0'] = main.split('.');
  return {
    major: parseInt(major, 10) || 0,
    minor: parseInt(minor, 10) || 0,
    patch: parseInt(patch, 10) || 0,
    prerelease: pre ? pre.split('.').map((part) => {
      const num = parseInt(part, 10);
      return isNaN(num) ? part : num;
    }) : null
  };
}

function semverCompare(v1: string, v2: string): number {
  const p1 = parseSemver(v1);
  const p2 = parseSemver(v2);

  if (p1.major !== p2.major) return p1.major > p2.major ? 1 : -1;
  if (p1.minor !== p2.minor) return p1.minor > p2.minor ? 1 : -1;
  if (p1.patch !== p2.patch) return p1.patch > p2.patch ? 1 : -1;

  if (!p1.prerelease && p2.prerelease) return 1;
  if (p1.prerelease && !p2.prerelease) return -1;
  if (!p1.prerelease && !p2.prerelease) return 0;

  const pre1 = p1.prerelease as Array<string | number>;
  const pre2 = p2.prerelease as Array<string | number>;
  const len = Math.max(pre1.length, pre2.length);
  for (let i = 0; i < len; i++) {
    const id1 = pre1[i];
    const id2 = pre2[i];
    if (id1 === undefined) return -1;
    if (id2 === undefined) return 1;
    if (id1 === id2) continue;

    const isNum1 = typeof id1 === 'number';
    const isNum2 = typeof id2 === 'number';
    if (isNum1 && isNum2) return id1 > id2 ? 1 : -1;
    if (isNum1 && !isNum2) return -1;
    if (!isNum1 && isNum2) return 1;
    return String(id1).localeCompare(String(id2)) > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Skip package-manager reinstallation only when registry/release lookup verified
 * no newer version exists and the matching global package is already installed
 * on disk (never skipped for local tarball overrides, `--force`, or offline runs).
 */
function isAlreadyCurrentRegistryRelease(input: {
  hasOverride: boolean;
  forceReinstall: boolean;
  latestKnown: boolean;
  latestVer: string | null;
  cleanTarget: string;
  installedSource: string | null;
  installedVersion: string | null;
}): boolean {
  if (input.hasOverride || input.forceReinstall) return false;
  if (!input.latestKnown || !input.latestVer || !input.cleanTarget) return false;
  if (input.installedSource !== 'installed' || input.installedVersion !== input.cleanTarget) return false;
  return semverCompare(input.latestVer, input.cleanTarget) <= 0;
}

function readPackageVersionStrict(pkgPath: string): string | null {
  if (!fileExists(pkgPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version.trim() : null;
  } catch (err) { swallow(err, 'upgrade_verify.readPackageVersionStrict'); return null; }
}

function resolveTransitionSourceRoot(): string | null {
  const { DIST_BIN_DIR, PROJECT_ROOT } = require('./paths') as { DIST_BIN_DIR?: string; PROJECT_ROOT?: string };
  const candidates = [
    process.env.KONOHA_UPGRADE_SOURCE_ROOT,
    process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT,
    DIST_BIN_DIR ? path.resolve(DIST_BIN_DIR, '..', '..') : '',
    PROJECT_ROOT || ''
  ].filter(Boolean) as string[];
  for (const cand of candidates) {
    const resolved = path.resolve(cand);
    if (fileExists(path.join(resolved, 'dist', 'bin', 'cli.js')) && fileExists(path.join(resolved, 'package.json'))) {
      return resolved;
    }
  }
  return null;
}

const SKIP_TRANSITION_COMMANDS = new Set(['help', '--help', '-h', 'uninstall', 'clean', 'init', 'reinstall', 'upgrade']);

function shouldRunLegacyUpgradeTransition(command?: string, wantsHelp = false): boolean {
  if (wantsHelp || (command && SKIP_TRANSITION_COMMANDS.has(command))) return false;
  const { SKILLS_DB_DIR, DB_PATH } = require('./paths') as { SKILLS_DB_DIR: string; DB_PATH: string };
  if (!fileExists(SKILLS_DB_DIR)) return false;
  const hasDistCli = fileExists(path.join(SKILLS_DB_DIR, 'dist', 'bin', 'cli.js'));
  const hasLegacyFlatLayout = fileExists(path.join(SKILLS_DB_DIR, 'src'))
    || fileExists(path.join(SKILLS_DB_DIR, 'bin', 'cli.js'))
    || fileExists(path.join(SKILLS_DB_DIR, 'file_tools_mcp.js'))
    || fileExists(path.join(SKILLS_DB_DIR, 'file_tools_launcher.js'))
    || fileExists(path.join(SKILLS_DB_DIR, 'server.js'));
  const hasUpgradeSourceEnv = Boolean(process.env.KONOHA_UPGRADE_SOURCE_ROOT || process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT);
  const missingSyncedTemplates = hasUpgradeSourceEnv
    && !fileExists(path.join(SKILLS_DB_DIR, 'dist', 'templates', 'skills', 'genin-skill', 'SKILL.md'));
  if (hasDistCli && !hasLegacyFlatLayout && !missingSyncedTemplates) return false;
  const runtimePresent = fileExists(path.join(SKILLS_DB_DIR, 'package.json'))
    || fileExists(path.join(SKILLS_DB_DIR, 'bin', 'cli.js'))
    || hasLegacyFlatLayout
    || fileExists(DB_PATH);
  if (!runtimePresent) return false;
  if (process.env.KONOHA_UPGRADE_SOURCE_ROOT || process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT) return true;
  if (!command || command === 'version' || command === '--version' || command === '-v') return false;
  const mirrorVer = readPackageVersionStrict(path.join(SKILLS_DB_DIR, 'package.json'));
  const runningVer = readPackageVersionStrict(path.join(resolveTransitionSourceRoot() || '', 'package.json'));
  return Boolean(mirrorVer && runningVer && semverCompare(mirrorVer, runningVer) <= 0);
}

async function runWithQuietStdout<T>(quiet: boolean, fn: () => Promise<T>): Promise<T> {
  if (!quiet) return fn();
  const origWrite = process.stdout.write.bind(process.stdout);
  (process.stdout as { write: typeof process.stdout.write }).write = ((chunk: unknown, ...rest: unknown[]) => {
    const enc = typeof rest[0] === 'string' ? rest[0] as BufferEncoding : undefined;
    const cb = typeof rest[rest.length - 1] === 'function' ? rest[rest.length - 1] as () => void : undefined;
    if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) {
      if (enc) process.stderr.write(chunk, enc, cb);
      else process.stderr.write(chunk, cb);
      return true;
    }
    return true;
  }) as typeof process.stdout.write;
  try {
    return await fn();
  } finally {
    process.stdout.write = origWrite;
  }
}

/**
 * Complete the v2.2.25 -> v2.2.26 migration when an older v2.2.25 upgrader
 * replaced global node_modules without syncing dist/, workspace mirrors,
 * migrated client configs, or ~/.local/bin global shims.
 */
async function ensureLegacyUpgradeRuntimeTransition(options: {
  command?: string;
  args?: readonly string[];
  quietStdout?: boolean;
} = {}): Promise<{ transitioned: boolean; sourceRoot?: string }> {
  const args = options.args || [];
  const wantsHelp = args.some((a) => a === 'help' || a === '--help' || a === '-h');
  if (!shouldRunLegacyUpgradeTransition(options.command, wantsHelp)) {
    return { transitioned: false };
  }
  const sourceRoot = resolveTransitionSourceRoot();
  if (!sourceRoot) {
    throw new Error('Legacy Konoha runtime detected without a resolvable compiled v2.2.26 package root.');
  }
  const runtime = require('./runtime') as {
    purgePackageCaches?: (opts?: { silent?: boolean }) => void;
    reconcileGlobalCommand: () => { failed?: Array<{ path: string; error: string }> };
    writeAutoSetupMarkers: (ver?: string) => void;
  };
  await runWithQuietStdout(Boolean(options.quietStdout), async () => {
    const syncResult = await runForcedRuntimeSync(sourceRoot, runtime.purgePackageCaches, {
      migrateClientPaths: true,
      skipEmbeddings: Boolean(options.quietStdout || options.command === 'embed' || options.command === 'migrate'),
      logSink: options.quietStdout ? () => {} : undefined
    });
    assertForcedRuntimeSync(syncResult);
    const shimReport = runtime.reconcileGlobalCommand();
    if (Array.isArray(shimReport?.failed) && shimReport.failed.length > 0) {
      const detail = shimReport.failed.map((f) => `${f.path}: ${f.error}`).join('; ');
      throw new Error(`Global shim repair failed during transition: ${detail}`);
    }
    const ver = readPackageVersionStrict(path.join(sourceRoot, 'package.json'));
    if (ver && typeof runtime.writeAutoSetupMarkers === 'function') runtime.writeAutoSetupMarkers(ver);
  });
  return { transitioned: true, sourceRoot };
}

export type { ForcedRuntimeSyncDeps, PostUpgradeDeps };
export {
  resolvePathKonoha,
  readPathKonohaVersion,
  failUpgradeVerification,
  assertPathVersionMatches,
  resolveUpgradeTargetOverride,
  syncMigratedClientPaths,
  assertClientPathMigration,
  runForcedRuntimeSync,
  assertForcedRuntimeSync,
  expandGlobalPackageRoots,
  pruneRemovedMirrorFiles,
  pruneStaleDistArtifacts,
  verifyRuntimeSyncParity,
  collectRelativeRequires,
  findEscapingRuntimeRequires,
  assertRuntimeImportsSelfContained,
  parseSemver,
  semverCompare,
  isAlreadyCurrentRegistryRelease,
  resolveTransitionSourceRoot,
  shouldRunLegacyUpgradeTransition,
  ensureLegacyUpgradeRuntimeTransition
};
