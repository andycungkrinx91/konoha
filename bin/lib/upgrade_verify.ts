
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
const { swallow } = require('../../src/swallowed_error');

function syncMigratedClientPaths(logFn?: (msg: string) => void): { migrated: string[]; skipped: string[]; errors: string[] } {
  const { migrateLegacyClientConfigPaths } = require('../commands/doctor_clients') as {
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

/** First `konoha` a fresh shell resolves, or null. */
function resolvePathKonoha(isWin = process.platform === 'win32') {
  const name = isWin ? 'konoha.cmd' : 'konoha';
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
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

/**
 * Clean stale runtime caches/artifacts, sync CLI + file-tools runtime files,
 * run SQLite migrations, and refresh template skills from the package root.
 */
async function runForcedRuntimeSync(
  globalPkgRoot: string,
  purgePackageCaches?: (opts?: { silent?: boolean }) => void,
  options: { migrateClientPaths?: boolean; logStep?: (msg: string) => void } = {}
): Promise<{ ok: boolean; missingRequired?: unknown; reason?: string; migratedConfigs?: string[]; migrationErrors?: string[] }> {
  if (typeof purgePackageCaches === 'function') {
    purgePackageCaches({ silent: true });
  }
  const deployUtils = require('../../src/deploy_utils');
  deployUtils.cleanKonohaRuntimeDir({ silent: true, vacuumDatabase: true });
  const { installFileTools } = require('../../src/deploy_installer');
  installFileTools(true);
  try {
    const { installCliRuntime } = require('./runtime');
    installCliRuntime({ sourceRoot: globalPkgRoot });
  } catch (err) { swallow(err, 'upgrade_verify.installCliRuntime'); }

  let migrationResult: { ok: boolean; missingRequired?: unknown; reason?: string; migratedConfigs?: string[]; migrationErrors?: string[] } = { ok: false };
  try {
    const result = await require('../../src/migrate').runMigration({ requireSkill: ['genin-skill'] });
    migrationResult = {
      ok: Boolean(result && result.ok !== false),
      missingRequired: result ? result.missingRequired : undefined
    };
  } catch (err) {
    migrationResult = { ok: false, reason: messageOf(err) };
  }

  try {
    require('./runtime_lifecycle').syncTemplateSkills();
  } catch (err) { swallow(err, 'upgrade_verify.syncTemplateSkills'); }
  try {
    const cmdModPath = globalPkgRoot && fileExists(path.join(globalPkgRoot, 'src', 'client_commands.js'))
      ? path.join(globalPkgRoot, 'src', 'client_commands')
      : '../../src/client_commands';
    const cmdMod = require(cmdModPath) as { deployKonohaCommands?: () => unknown };
    if (typeof cmdMod.deployKonohaCommands === 'function') cmdMod.deployKonohaCommands();
  } catch (err) { swallow(err, 'upgrade_verify.deployKonohaCommands'); }
  if (options.migrateClientPaths !== false) {
    try {
      const pathMigration = syncMigratedClientPaths(options.logStep);
      migrationResult.migratedConfigs = pathMigration.migrated;
      migrationResult.migrationErrors = pathMigration.errors;
    } catch (err) { swallow(err, 'upgrade_verify.migrateLegacyClientConfigPaths'); }
  }
  return migrationResult;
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

function _pruneMissingDirEntries(srcDir: string, destDir: string, root: string): number {
  let removed = 0;
  let entries: Dirent[];
  try {
    entries = fs.readdirSync(destDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'tmp') continue;
    const destItem = path.join(destDir, entry.name);
    const srcItem = path.join(srcDir, entry.name);
    if (!fs.existsSync(srcItem)) {
      fs.rmSync(destItem, { recursive: true, force: true });
      removed += 1;
      continue;
    }
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      removed += _pruneMissingDirEntries(srcItem, destItem, root);
    }
  }
  if (path.resolve(destDir) !== path.resolve(root)) {
    try {
      if (fs.readdirSync(destDir).length === 0) fs.rmdirSync(destDir);
    } catch (err) {
      swallow(err, 'upgrade_verify#pruneEmptyDir');
    }
  }
  return removed;
}

/**
 * Remove stale files or directories inside a synced runtime mirror (`~/.konoha/src`
 * or `~/.konoha/dist`) that were deleted in the newer source package.
 */
function pruneRemovedMirrorFiles(srcDir: string, destDir: string): number {
  if (!fileExists(srcDir) || !fileExists(destDir)) return 0;
  if (path.resolve(srcDir) === path.resolve(destDir)) return 0;
  return _pruneMissingDirEntries(srcDir, destDir, destDir);
}

/**
 * Remove stale dist/package.json or dist/src leftovers in a synced runtime dir
 * when the packed source package omits dev-only symlinks.
 */
function pruneStaleDistArtifacts(srcDist: string, destDist: string): void {
  for (const rel of ['package.json', 'mcp_tool_manifest.json']) {
    if (!fileExists(path.join(srcDist, rel))) {
      try { fs.rmSync(path.join(destDist, rel), { force: true }); } catch { /* best-effort */ }
    }
  }
  if (!fileExists(path.join(srcDist, 'src'))) {
    try { fs.rmSync(path.join(destDist, 'src'), { recursive: true, force: true }); } catch { /* best-effort */ }
  }
}

export {
  resolvePathKonoha,
  readPathKonohaVersion,
  failUpgradeVerification,
  assertPathVersionMatches,
  resolveUpgradeTargetOverride,
  syncMigratedClientPaths,
  runForcedRuntimeSync,
  expandGlobalPackageRoots,
  pruneRemovedMirrorFiles,
  pruneStaleDistArtifacts
};
