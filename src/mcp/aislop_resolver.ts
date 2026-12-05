/**
 * src/mcp/aislop_resolver.ts — Cross-platform intact `aislop` resolution & env builder.
 */
'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync, SpawnSyncOptionsWithStringEncoding } from 'child_process';
import { getWorkspaceRoot, swallow } from '@konoha/kernel';
import { OptionalAislopConfig as AislopResolvedConfig } from '../aislop_config_optional';

export const AISLOP_PACKAGE = 'aislop@latest';

export interface AislopIndexResolveOptions {
  home?: string | null;
  cacheRoots?: string[];
  skipSystemFallback?: boolean;
}

function getLocalSearchRoots(projectPath?: string): string[] {
  return [
    projectPath,
    path.resolve(__dirname, '..', '..'),
    path.resolve(__dirname, '..', '..', '..'),
    process.cwd(),
    getWorkspaceRoot()
  ].filter((d): d is string => Boolean(d && d.trim()));
}

function candidatePkgDirsFromBin(binPath: string): string[] {
  let resolved = binPath;
  try {
    resolved = fs.realpathSync(binPath);
  } catch (err) {
    swallow(err, 'aislop_resolver.realpathBin');
  }
  const dirs = new Set<string>();
  for (const p of new Set([binPath, resolved])) {
    const d = path.dirname(p);
    dirs.add(path.resolve(d, '..'));
    dirs.add(path.resolve(d, '..', 'aislop'));
    dirs.add(path.join(d, 'node_modules', 'aislop'));
    dirs.add(path.resolve(d, '..', 'node_modules', 'aislop'));
    dirs.add(path.resolve(d, '..', 'lib', 'node_modules', 'aislop'));
  }
  return Array.from(dirs);
}

function findDepPackageDir(startRealDir: string, dep: string): string | null {
  const segs = dep.split('/');
  for (let cur = startRealDir; ; cur = path.dirname(cur)) {
    const pkgDir = path.join(cur, 'node_modules', ...segs);
    if (fs.existsSync(path.join(pkgDir, 'package.json'))) return pkgDir;
    if (path.dirname(cur) === cur) return null;
  }
}

/**
 * Verifies an `aislop` package directory has `dist/index.js`, `package.json`,
 * and every declared runtime dependency (such as `wcwidth`) present on disk.
 */
export function isAislopInstallIntact(aislopPkgDir: string): boolean {
  const pkgJsonPath = path.join(aislopPkgDir, 'package.json');
  if (!fs.existsSync(path.join(aislopPkgDir, 'dist', 'index.js')) || !fs.existsSync(pkgJsonPath)) {
    return false;
  }
  try {
    const realDir = fs.realpathSync(aislopPkgDir);
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { dependencies?: Record<string, string> };
    for (const dep of Object.keys(pkg.dependencies || {})) {
      const depDir = findDepPackageDir(realDir, dep);
      if (!depDir) return false;
      const depPkg = JSON.parse(fs.readFileSync(path.join(depDir, 'package.json'), 'utf8')) as { main?: unknown };
      if (typeof depPkg.main === 'string' && depPkg.main.trim()) {
        const mainEntry = depPkg.main.trim();
        const entryCandidates = [mainEntry, `${mainEntry}.js`, path.join(mainEntry, 'index.js')];
        if (!entryCandidates.some((rel) => fs.existsSync(path.resolve(depDir, rel)))) return false;
      }
    }
    return true;
  } catch (err) {
    swallow(err, 'aislop_resolver.isAislopInstallIntact');
    return false;
  }
}

function isBinIntactOrExternal(binPath: string): boolean {
  const pkgDirs = candidatePkgDirsFromBin(binPath);
  const hasPkgMeta = pkgDirs.some((d) => fs.existsSync(path.join(d, 'package.json')));
  return !hasPkgMeta || pkgDirs.some((d) => isAislopInstallIntact(d));
}

function buildNpxCommand(isWin: boolean, preferOffline: boolean): { scanCmd: string; scanArgs: string[] } {
  const tail = preferOffline
    ? ['-y', '--prefer-offline', AISLOP_PACKAGE, 'scan', '--json']
    : ['-y', AISLOP_PACKAGE, 'scan', '--json'];
  if (isWin) {
    const nodeDir = path.dirname(process.execPath);
    const npxCli = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if (fs.existsSync(npxCli)) return { scanCmd: process.execPath, scanArgs: [npxCli, ...tail] };
    const npxCmd = path.join(nodeDir, 'npx.cmd');
    if (fs.existsSync(npxCmd)) return { scanCmd: npxCmd, scanArgs: tail };
  }
  return { scanCmd: isWin ? 'npx.cmd' : 'npx', scanArgs: tail };
}

/**
 * Resolves the CLI fallback command for `aislop` scanning. When `forceFreshNpx`
 * is true, bypasses potentially broken shims and omits `--prefer-offline`.
 */
export function resolveScanCommand(
  isWin: boolean,
  projectPath?: string,
  forceFreshNpx = false
): { scanCmd: string; scanArgs: string[] } {
  if (forceFreshNpx) return buildNpxCommand(isWin, false);

  const binNames = isWin ? ['aislop.cmd', 'aislop.exe', 'aislop'] : ['aislop'];
  for (const rootDir of getLocalSearchRoots(projectPath)) {
    for (const binName of binNames) {
      const localBin = path.join(rootDir, 'node_modules', '.bin', binName);
      if (fs.existsSync(localBin) && isBinIntactOrExternal(localBin)) {
        return { scanCmd: localBin, scanArgs: ['scan', '--json'] };
      }
    }
  }

  try {
    const whichCmd = isWin ? 'where.exe' : 'which';
    const whichOpts: SpawnSyncOptionsWithStringEncoding = {
      encoding: 'utf-8',
      timeout: 2000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    };
    const aislopWhich = spawnSync(whichCmd, ['aislop'], whichOpts);
    const lines = aislopWhich.status === 0
      ? aislopWhich.stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      : [];
    const binPath = isWin
      ? (lines.find((l) => /\.(cmd|exe|bat)$/i.test(l) && isBinIntactOrExternal(l)) || lines.find(isBinIntactOrExternal))
      : lines.find(isBinIntactOrExternal);
    const hasIntact = Boolean(binPath && fs.existsSync(binPath));
    const hasRtk = spawnSync(whichCmd, ['rtk'], whichOpts).status === 0;
    if (hasRtk && hasIntact) return { scanCmd: 'rtk', scanArgs: ['aislop', 'scan', '--json'] };
    if (hasIntact && binPath) return { scanCmd: binPath, scanArgs: ['scan', '--json'] };
  } catch (err) {
    swallow(err, 'aislop_resolver.resolveScanCommand');
  }
  return buildNpxCommand(isWin, true);
}

function collectHomes(resolveOpts: AislopIndexResolveOptions): string[] {
  const homes = new Set(
    [resolveOpts.home, process.env.HOME, process.env.USERPROFILE, os.homedir()]
      .filter((h): h is string => Boolean(h && h.trim()))
  );
  if (!resolveOpts.skipSystemFallback) {
    try {
      const u = os.userInfo().homedir;
      if (u) homes.add(u);
    } catch (err) {
      swallow(err, 'aislop_resolver.collectHomes');
    }
  }
  return Array.from(homes);
}

function collectNpmCacheRoots(isWin: boolean, resolveOpts: AislopIndexResolveOptions): string[] {
  if (Array.isArray(resolveOpts.cacheRoots) && resolveOpts.cacheRoots.length > 0) {
    return Array.from(new Set(resolveOpts.cacheRoots.filter((r) => Boolean(r && r.trim()))));
  }
  const roots = new Set<string>();
  for (const envCache of [process.env.npm_config_cache, process.env.NPM_CONFIG_CACHE, process.env.npm_config_devdir]) {
    if (envCache && envCache.trim()) roots.add(envCache.trim());
  }
  if (!resolveOpts.skipSystemFallback) {
    if (process.env.LOCALAPPDATA) roots.add(path.join(process.env.LOCALAPPDATA, 'npm-cache'));
    if (process.env.XDG_CACHE_HOME) roots.add(path.join(process.env.XDG_CACHE_HOME, 'npm'));
  }
  for (const h of collectHomes(resolveOpts)) {
    roots.add(path.join(h, '.npm'));
    if (isWin) roots.add(path.join(h, 'AppData', 'Local', 'npm-cache'));
  }
  return Array.from(roots);
}

function pickFirstIntactIndex(candidatePkgDirs: string[]): string | null {
  const hit = candidatePkgDirs.find((d) => isAislopInstallIntact(d));
  return hit ? path.join(hit, 'dist', 'index.js') : null;
}

/**
 * Finds the newest intact `aislop/dist/index.js` across local node_modules,
 * global npm/bun installs, and npx cache roots, skipping broken extracts.
 */
export function resolveAislopIndexEntry(
  isWin: boolean,
  projectPath?: string,
  resolveOpts: AislopIndexResolveOptions = {}
): string | null {
  const localRoots = getLocalSearchRoots(projectPath);
  const localPkgDirs = localRoots.map((r) => path.join(r, 'node_modules', 'aislop'));
  if (!resolveOpts.skipSystemFallback) {
    try {
      localPkgDirs.unshift(path.dirname(require.resolve('aislop/package.json', { paths: [__dirname, ...localRoots] })));
    } catch (err) {
      swallow(err, 'aislop_resolver.resolveRequireAislop');
    }
  }
  const localHit = pickFirstIntactIndex(localPkgDirs);
  if (localHit) return localHit;

  if (!resolveOpts.skipSystemFallback) {
    const globalPkgDirs: string[] = [];
    try {
      const res = spawnSync(isWin ? 'where.exe' : 'which', ['aislop'], {
        encoding: 'utf-8',
        timeout: 2000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      if (res.status === 0 && res.stdout.trim()) {
        for (const line of res.stdout.trim().split(/\r?\n/)) {
          if (line.trim()) globalPkgDirs.push(...candidatePkgDirsFromBin(line.trim()));
        }
      }
    } catch (err) {
      swallow(err, 'aislop_resolver.resolvePathAislop');
    }
    const nodeDir = path.dirname(process.execPath);
    for (const pfx of [
      process.env.npm_config_prefix,
      process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
      nodeDir,
      path.dirname(nodeDir)
    ].filter((d): d is string => Boolean(d))) {
      globalPkgDirs.push(path.join(pfx, 'node_modules', 'aislop'), path.join(pfx, 'lib', 'node_modules', 'aislop'));
    }
    for (const h of collectHomes(resolveOpts)) {
      globalPkgDirs.push(
        path.join(h, '.bun', 'install', 'global', 'node_modules', 'aislop'),
        path.join(h, '.npm-global', 'lib', 'node_modules', 'aislop')
      );
    }
    const globalHit = pickFirstIntactIndex(globalPkgDirs);
    if (globalHit) return globalHit;
  }

  try {
    const candidates: Array<{ idx: string; mtime: number }> = [];
    for (const cacheRoot of collectNpmCacheRoots(isWin, resolveOpts)) {
      const npxDir = path.join(cacheRoot, '_npx');
      if (!fs.existsSync(npxDir)) continue;
      for (const entry of fs.readdirSync(npxDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pkgDir = path.join(npxDir, entry.name, 'node_modules', 'aislop');
        if (!isAislopInstallIntact(pkgDir)) continue;
        const idx = path.join(pkgDir, 'dist', 'index.js');
        candidates.push({ idx, mtime: fs.statSync(idx).mtimeMs });
      }
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    if (candidates.length > 0) return candidates[0].idx;
  } catch (err) {
    swallow(err, 'aislop_resolver.resolveNpxCache');
  }
  return null;
}

/**
 * Builds execution env for `aislop`, optionally isolating npm cache variables
 * to a clean temp directory when recovering from a corrupted shared `_npx` cache.
 */
export function buildAislopEnv(resolvedCfg: AislopResolvedConfig, isolatedCacheDir?: string): NodeJS.ProcessEnv {
  // npm/npx live beside the running node binary on every platform, and Windows
  // CI strips them from PATH often enough that `npm audit` fails with ENOENT.
  const nodeDir = path.dirname(process.execPath);
  const inheritedPath = process.env.PATH || '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: inheritedPath ? `${nodeDir}${path.delimiter}${inheritedPath}` : nodeDir,
    NO_COLOR: '1',
    AISLOP_NO_HISTORY: '1',
    AISLOP_NO_TELEMETRY: '1',
    AISLOP_NO_UPDATE_NOTIFIER: '1',
    AISLOP_CONFIG_DIR: resolvedCfg.configDir || undefined,
    AISLOP_CONFIG_PATH: resolvedCfg.configPath || undefined,
    AISLOP_IGNORE_PATH: resolvedCfg.ignorePath || undefined
  };
  if (isolatedCacheDir) {
    for (const key of Object.keys(env)) {
      if (/^npm_config_cache$/i.test(key) || /^npm_config_prefer_offline$/i.test(key)) {
        delete env[key];
      }
    }
    env.npm_config_cache = isolatedCacheDir;
    env.NPM_CONFIG_CACHE = isolatedCacheDir;
  }
  return env;
}
