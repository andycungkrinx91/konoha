/**
 * bin/lib/upgrade_pm_roots.ts — Cross-platform global package-root hints,
 * ownership classification, Yarn-version-aware parsing, and cache cleanup.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { swallow } = require('@konoha/kernel');

export type PmName = 'npm' | 'pnpm' | 'yarn';

export const UNSAFE_PATH_CHARS_RE = /[\0\r\n"&|<>^%]/;

export function isAbsoluteCrossPlatformPath(candidate: string): boolean {
  return path.posix.isAbsolute(candidate) || path.win32.isAbsolute(candidate);
}

export function parsePmMajorVersion(stdout: unknown): number | null {
  const match = String(stdout || '').trim().match(/(?:^|\r?\n)\s*v?(\d+)\.\d+/m);
  return match ? Number.parseInt(match[1], 10) : null;
}

export function joinNodeModulesDir(baseDir: string, isWin: boolean): string {
  const cleaned = baseDir.length > 1 ? baseDir.replace(/[\\/]+$/, '') : baseDir;
  if (/[\\/]node_modules$/i.test(cleaned)) return cleaned;
  const targetPath = (isWin || /^[A-Za-z]:[\\/]/.test(cleaned)) ? path.win32 : path.posix;
  return targetPath.join(cleaned, 'node_modules');
}

export function parseYarnGlobalDirOutput(stdout: unknown, isWin: boolean): string | null {
  const lines = String(stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!UNSAFE_PATH_CHARS_RE.test(line) && isAbsoluteCrossPlatformPath(line)) {
      return joinNodeModulesDir(line, isWin);
    }
  }
  return null;
}

/** Classic Yarn v1 rejects `--all`; Berry v2+ requires `--all` to wipe the global cache. */
export function resolveYarnCacheCleanArgs(stdout: unknown): string[] | null {
  const major = parsePmMajorVersion(stdout);
  if (major === null) return null;
  return major >= 2 ? ['cache', 'clean', '--all'] : ['cache', 'clean'];
}

export function cleanYarnCache(
  yarnCmd: string,
  spawnOpts: { stdio?: unknown; timeout?: number; env?: NodeJS.ProcessEnv; cwd?: string; windowsHide?: boolean; shell?: boolean }
): boolean {
  const verRes = spawnSync(yarnCmd, ['--version'], { ...spawnOpts, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
  if (verRes.status !== 0) return false;
  const cleanArgs = resolveYarnCacheCleanArgs(verRes.stdout);
  if (!cleanArgs) return false;
  const cleanRes = spawnSync(yarnCmd, cleanArgs, spawnOpts);
  return cleanRes.status === 0;
}

/**
 * Collect cross-platform candidate directories that contain or parent global
 * `npm`, `pnpm`, and `yarn` (Classic v1) packages on Linux, macOS, and Windows.
 */
export function collectPlatformGlobalRootHints(
  isWin: boolean,
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath
): string[] {
  const targetPath = isWin ? path.win32 : path.posix;
  const hints: string[] = [];
  const pnpmHome = (env.PNPM_HOME || '').trim();
  if (pnpmHome) {
    hints.push(targetPath.join(pnpmHome, 'global'), pnpmHome);
  }
  const npmPrefix = (env.npm_config_prefix || env.NPM_CONFIG_PREFIX || '').trim();
  if (npmPrefix) {
    hints.push(isWin ? targetPath.join(npmPrefix, 'node_modules') : targetPath.join(npmPrefix, 'lib', 'node_modules'));
  }
  const yarnGlobalFolder = (env.YARN_GLOBAL_FOLDER || env.npm_config_global_folder || '').trim();
  if (yarnGlobalFolder && !UNSAFE_PATH_CHARS_RE.test(yarnGlobalFolder) && isAbsoluteCrossPlatformPath(yarnGlobalFolder)) {
    hints.push(joinNodeModulesDir(yarnGlobalFolder, isWin));
  }

  if (isWin) {
    const localAppData = env.LOCALAPPDATA || targetPath.join(homeDir, 'AppData', 'Local');
    const appData = env.APPDATA || targetPath.join(homeDir, 'AppData', 'Roaming');
    hints.push(
      targetPath.join(localAppData, 'pnpm', 'global'),
      targetPath.join(localAppData, 'pnpm-global'),
      targetPath.join(appData, 'npm', 'node_modules'),
      targetPath.join(localAppData, 'npm', 'node_modules'),
      targetPath.join(localAppData, 'Yarn', 'Data', 'global', 'node_modules'),
      targetPath.join(localAppData, 'Yarn', 'config', 'global', 'node_modules'),
      targetPath.resolve(execPath, '..', 'node_modules')
    );
  } else {
    const xdgDataHome = (env.XDG_DATA_HOME || '').trim();
    const xdgConfigHome = (env.XDG_CONFIG_HOME || '').trim();
    if (xdgDataHome && !UNSAFE_PATH_CHARS_RE.test(xdgDataHome) && isAbsoluteCrossPlatformPath(xdgDataHome)) {
      hints.push(targetPath.join(xdgDataHome, 'yarn', 'global', 'node_modules'));
    }
    if (xdgConfigHome && !UNSAFE_PATH_CHARS_RE.test(xdgConfigHome) && isAbsoluteCrossPlatformPath(xdgConfigHome)) {
      hints.push(targetPath.join(xdgConfigHome, 'yarn', 'global', 'node_modules'));
    }
    hints.push(
      targetPath.join(homeDir, '.local', 'share', 'pnpm', 'global'),
      targetPath.join(homeDir, 'Library', 'pnpm', 'global'),
      targetPath.join(homeDir, '.config', 'yarn', 'global', 'node_modules'),
      targetPath.join(homeDir, '.local', 'share', 'yarn', 'global', 'node_modules'),
      targetPath.join(homeDir, '.yarn', 'global', 'node_modules'),
      '/usr/local/share/.config/yarn/global/node_modules',
      targetPath.resolve(execPath, '..', '..', 'lib', 'node_modules')
    );
  }
  return Array.from(new Set(hints));
}

export function classifyPmFromPath(candidatePath: string | null | undefined): PmName | null {
  if (!candidatePath) return null;
  const norm = String(candidatePath).replace(/\\/g, '/').toLowerCase();
  if (/\/\.pnpm\/|\/share\/pnpm\/|\/local\/pnpm\/|\/library\/pnpm\/|\/pnpm\/global\/|\/pnpm-global\//.test(norm)) return 'pnpm';
  if (/\/\.?yarn\//.test(norm)) return 'yarn';
  if (/\/npm\/|\/node_modules\/(?:konoha-mcp|konoha)\b/.test(norm)) return 'npm';
  return null;
}

export function detectOwningPackageManager(opts: {
  scriptPath?: string;
  globalPkgRoot?: string | null;
  konohaHome?: string;
}): PmName | null {
  const scriptLower = String(opts.scriptPath || '').toLowerCase();
  if (scriptLower.includes('pnpm')) return 'pnpm';
  if (scriptLower.includes('yarn')) return 'yarn';
  if (scriptLower.includes('npm')) return 'npm';

  const fromPkgRoot = classifyPmFromPath(opts.globalPkgRoot);
  if (fromPkgRoot) return fromPkgRoot;

  if (opts.konohaHome) {
    try {
      const pkgRootFile = path.join(opts.konohaHome, '.package_root');
      if (fs.existsSync(pkgRootFile)) {
        const recorded = fs.readFileSync(pkgRootFile, 'utf8').trim();
        const fromRecorded = classifyPmFromPath(recorded);
        if (fromRecorded) return fromRecorded;
      }
    } catch (err) { swallow(err, 'upgrade_pm:read_package_root'); }
  }
  return null;
}

export function pickGlobalPackageCandidate(
  candidates: Array<{ dir: string; version: string }>,
  targetVer: string,
  preferredPm: PmName | null,
  compareSemver: (a: string, b: string) => number
): string | null {
  if (candidates.length === 0) return null;
  const scoped = preferredPm ? candidates.filter((c) => classifyPmFromPath(c.dir) === preferredPm) : [];
  const pool = scoped.length > 0 ? scoped : candidates;
  const cleanTarget = String(targetVer || '').replace(/^v/, '');
  const exact = cleanTarget ? pool.find((c) => c.version === cleanTarget) : null;
  if (exact) return exact.dir;
  return [...pool].sort((a, b) => compareSemver(b.version, a.version))[0].dir;
}
