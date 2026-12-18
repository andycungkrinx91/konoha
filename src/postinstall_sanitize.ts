import * as fs from 'node:fs';
import * as path from 'node:path';

const PLAYWRIGHT_CORE_REMOVALS = [
  ['bin', 'reinstall_msedge_beta_win.ps1'],
  ['bin', 'reinstall_msedge_dev_win.ps1'],
  ['bin', 'reinstall_msedge_stable_win.ps1']
] as const;

const GPT_TOKENIZER_REMOVALS = [
  ['src', 'scraper']
] as const;

function resolveDefaultPackageRoot(): string {
  let cur = __dirname;
  for (let i = 0; i < 5; i += 1) {
    if (fs.existsSync(path.join(cur, 'package.json'))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(__dirname, '..', '..');
}

function tryResolvePackageDir(pkgName: string, searchPaths: string[]): string | null {
  try {
    const pkgJson = require.resolve(`${pkgName}/package.json`, { paths: searchPaths });
    return path.dirname(pkgJson);
  } catch {
    return null;
  }
}

function isStrictlyInside(targetPath: string, rootPath: string): boolean {
  const rel = path.relative(rootPath, targetPath);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const HOST_DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies'
] as const;

const KONOHA_PACKAGE_NAMES = new Set(['konoha-mcp', 'konoha', 'konoha-runtime']);

function readManifestSafe(pkgJsonPath: string): Record<string, unknown> | 'missing' | null {
  if (!fs.lstatSync(pkgJsonPath, { throwIfNoEntry: false })) {
    return 'missing';
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function hostProjectDeclaresPackage(hostProjectDir: string, pkgName: string): boolean {
  const manifest = readManifestSafe(path.join(hostProjectDir, 'package.json'));
  if (manifest === 'missing') return false;
  if (manifest === null) return true;
  if (typeof manifest.name === 'string' && KONOHA_PACKAGE_NAMES.has(manifest.name)) {
    return false;
  }

  for (const field of HOST_DEPENDENCY_FIELDS) {
    const depMap = manifest[field];
    if (!depMap || typeof depMap !== 'object' || Array.isArray(depMap)) continue;
    if (Object.prototype.hasOwnProperty.call(depMap, pkgName)) return true;
    if (pkgName === 'playwright-core' && Object.prototype.hasOwnProperty.call(depMap, 'playwright')) {
      return true;
    }
  }
  return false;
}

function readPnpmVirtualStoreDir(modulesYamlPath: string): string | null {
  if (!fs.lstatSync(modulesYamlPath, { throwIfNoEntry: false })) return null;
  try {
    const raw = fs.readFileSync(modulesYamlPath, 'utf8');
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const val = (parsed as Record<string, unknown>).virtualStoreDir;
        if (typeof val === 'string' && val.trim()) return val.trim();
      }
    } catch {
      const match = raw.match(/^\s*virtualStoreDir\s*:\s*['"]?([^\r\n'"]+)['"]?\s*$/m);
      if (match && match[1].trim()) return match[1].trim();
    }
  } catch {
    return null;
  }
  return null;
}

function resolveTransitiveInBoundary(
  anchorPaths: string[],
  pkgName: string,
  boundaryRealpath: string,
  addIfPresent: (candidate: string | null, boundaryRealpath: string) => void
): boolean {
  let foundAny = false;
  const record = (candidate: string | null) => {
    if (!candidate || !fs.existsSync(candidate)) return;
    const canonical = fs.realpathSync(candidate);
    if (!isStrictlyInside(canonical, boundaryRealpath)) return;
    addIfPresent(canonical, boundaryRealpath);
    foundAny = true;
  };

  for (const anchor of anchorPaths) {
    if (!anchor || !fs.existsSync(anchor)) continue;
    if (pkgName === 'playwright-core') {
      const pwDir = tryResolvePackageDir('playwright', [anchor]);
      if (pwDir && fs.existsSync(pwDir)) {
        const pwReal = fs.realpathSync(pwDir);
        if (isStrictlyInside(pwReal, boundaryRealpath)) {
          record(tryResolvePackageDir('playwright-core', [pwReal, pwDir]));
          record(path.join(pwReal, 'node_modules', 'playwright-core'));
          record(path.join(path.dirname(pwDir), 'playwright-core'));
        }
      }
      record(path.join(anchor, 'node_modules', 'playwright', 'node_modules', 'playwright-core'));
      record(path.join(path.dirname(anchor), 'playwright', 'node_modules', 'playwright-core'));
    }
    record(tryResolvePackageDir(pkgName, [anchor]));
    record(path.join(anchor, 'node_modules', pkgName));
    record(path.join(path.dirname(anchor), pkgName));
  }

  return foundAny;
}

function collectFromPnpmVirtualStore(
  pnpmStoreDir: string,
  owningStoreDir: string,
  anchorCandidates: string[],
  pkgName: string,
  addIfPresent: (candidate: string | null, boundaryRealpath: string) => void
): void {
  if (!fs.existsSync(pnpmStoreDir) || !fs.existsSync(owningStoreDir)) return;
  if (hostProjectDeclaresPackage(owningStoreDir, pkgName)) return;

  const owningStoreReal = fs.realpathSync(owningStoreDir);
  const pnpmStoreReal = fs.realpathSync(pnpmStoreDir);
  if (!isStrictlyInside(pnpmStoreReal, owningStoreReal)) return;

  const validAnchors: string[] = [];
  for (const candidate of anchorCandidates) {
    if (!candidate || !fs.existsSync(candidate)) continue;
    const real = fs.realpathSync(candidate);
    if (real === owningStoreReal || isStrictlyInside(real, owningStoreReal)) {
      validAnchors.push(real);
      if (candidate !== real) validAnchors.push(candidate);
    }
  }
  const storeHoistedNm = path.join(pnpmStoreReal, 'node_modules');
  if (fs.existsSync(storeHoistedNm)) {
    validAnchors.push(storeHoistedNm);
  }

  const foundViaAnchors = resolveTransitiveInBoundary(
    Array.from(new Set(validAnchors)),
    pkgName,
    pnpmStoreReal,
    addIfPresent
  );
  if (foundViaAnchors) return;

  // Fallback for minimal `.pnpm` store layouts without top-level `konoha-mcp` or hoisted symlinks.
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(pnpmStoreReal, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'node_modules') continue;
    const entryNm = path.join(pnpmStoreReal, entry.name, 'node_modules');
    if (!fs.existsSync(entryNm)) continue;
    addIfPresent(path.join(entryNm, pkgName), pnpmStoreReal);
    if (pkgName === 'playwright-core') {
      const entryPwDir = path.join(entryNm, 'playwright');
      if (fs.existsSync(entryPwDir)) {
        const entryPwReal = fs.realpathSync(entryPwDir);
        if (isStrictlyInside(entryPwReal, pnpmStoreReal)) {
          addIfPresent(tryResolvePackageDir('playwright-core', [entryPwReal, entryPwDir]), pnpmStoreReal);
          addIfPresent(path.join(entryPwReal, 'node_modules', 'playwright-core'), pnpmStoreReal);
        }
      }
      addIfPresent(path.join(entryNm, 'playwright', 'node_modules', 'playwright-core'), pnpmStoreReal);
    }
  }
}

function collectFromPnpmGlobalLinksStore(
  resolvedRoot: string,
  rootRealpath: string,
  pkgName: string,
  addIfPresent: (candidate: string | null, boundaryRealpath: string) => void
): void {
  const parentNm = path.dirname(resolvedRoot);
  if (path.basename(parentNm) === 'node_modules' && path.basename(resolvedRoot) === 'konoha-mcp') {
    const prefixDir = path.dirname(parentNm);
    if (!hostProjectDeclaresPackage(prefixDir, pkgName)) {
      const prefixReal = fs.realpathSync(prefixDir);
      const modulesYaml = path.join(parentNm, '.modules.yaml');
      if (fs.existsSync(modulesYaml) && isStrictlyInside(fs.realpathSync(modulesYaml), prefixReal)) {
        const virtualStoreRel = readPnpmVirtualStoreDir(modulesYaml);
        if (virtualStoreRel) {
          const virtualStoreAbs = path.resolve(parentNm, virtualStoreRel);
          if (fs.existsSync(virtualStoreAbs)) {
            const virtualStoreReal = fs.realpathSync(virtualStoreAbs);
            if (isStrictlyInside(virtualStoreReal, prefixReal) && isStrictlyInside(rootRealpath, virtualStoreReal)) {
              resolveTransitiveInBoundary([rootRealpath, resolvedRoot], pkgName, virtualStoreReal, addIfPresent);
            }
          }
        }
      }
    }
  }

  // Handle direct realpath invocation inside pnpm v11+ `<store>/links/@/konoha-mcp/<ver>/<hash>/node_modules/konoha-mcp`.
  const linksNm = path.dirname(rootRealpath);
  const linksHashDir = path.dirname(linksNm);
  const linksVerDir = path.dirname(linksHashDir);
  const linksPkgDir = path.dirname(linksVerDir);
  const linksScopeDir = path.dirname(linksPkgDir);
  const linksRoot = path.dirname(linksScopeDir);
  if (
    path.basename(rootRealpath) === 'konoha-mcp' &&
    path.basename(linksNm) === 'node_modules' &&
    path.basename(linksPkgDir) === 'konoha-mcp' &&
    path.basename(linksScopeDir) === '@' &&
    path.basename(linksRoot) === 'links'
  ) {
    const storeParent = path.dirname(linksRoot);
    if (fs.existsSync(path.join(storeParent, 'index.db')) || fs.existsSync(path.join(storeParent, 'files'))) {
      const virtualStoreReal = fs.realpathSync(linksRoot);
      if (isStrictlyInside(rootRealpath, virtualStoreReal)) {
        resolveTransitiveInBoundary([rootRealpath], pkgName, virtualStoreReal, addIfPresent);
      }
    }
  }
}

function collectDirectPackageDirs(
  resolvedRoot: string,
  rootRealpath: string,
  pkgName: string,
  addIfPresent: (candidate: string | null, boundaryRealpath: string) => void
): void {
  if (hostProjectDeclaresPackage(resolvedRoot, pkgName)) return;

  addIfPresent(path.join(resolvedRoot, 'node_modules', pkgName), rootRealpath);
  if (pkgName === 'playwright-core') {
    addIfPresent(
      path.join(resolvedRoot, 'node_modules', 'playwright', 'node_modules', 'playwright-core'),
      rootRealpath
    );
  }

  const searchPaths = [resolvedRoot];
  if (pkgName === 'playwright-core') {
    const playwrightDir = tryResolvePackageDir('playwright', searchPaths);
    const playwrightReal = playwrightDir && fs.existsSync(playwrightDir) ? fs.realpathSync(playwrightDir) : null;
    if (playwrightReal && isStrictlyInside(playwrightReal, rootRealpath)) {
      searchPaths.push(playwrightReal);
    }
  }
  addIfPresent(tryResolvePackageDir(pkgName, searchPaths), rootRealpath);

  const directPnpmStore = path.join(resolvedRoot, 'node_modules', '.pnpm');
  if (fs.existsSync(directPnpmStore)) {
    collectFromPnpmVirtualStore(
      directPnpmStore,
      resolvedRoot,
      [resolvedRoot, path.join(resolvedRoot, 'node_modules', 'konoha-mcp')],
      pkgName,
      addIfPresent
    );
  }
}

function collectParentHoistedPackageDirs(
  resolvedRoot: string,
  rootRealpath: string,
  pkgName: string,
  addIfPresent: (candidate: string | null, boundaryRealpath: string) => void
): void {
  const parentNodeModules = path.dirname(resolvedRoot);
  if (
    path.basename(parentNodeModules) !== 'node_modules' ||
    path.basename(resolvedRoot) !== 'konoha-mcp' ||
    !fs.existsSync(parentNodeModules)
  ) {
    return;
  }

  const hostProjectDir = path.dirname(parentNodeModules);
  if (hostProjectDeclaresPackage(hostProjectDir, pkgName)) return;

  const parentNodeModulesReal = fs.realpathSync(parentNodeModules);
  addIfPresent(path.join(parentNodeModules, pkgName), parentNodeModulesReal);
  if (pkgName === 'playwright-core') {
    addIfPresent(
      path.join(parentNodeModules, 'playwright', 'node_modules', 'playwright-core'),
      parentNodeModulesReal
    );
  }

  const siblingPnpmStore = path.join(parentNodeModules, '.pnpm');
  if (fs.existsSync(siblingPnpmStore)) {
    collectFromPnpmVirtualStore(siblingPnpmStore, hostProjectDir, [resolvedRoot, rootRealpath], pkgName, addIfPresent);
  }
}

function collectEnclosingPnpmEntryDirs(
  resolvedRoot: string,
  rootRealpath: string,
  pkgName: string,
  addIfPresent: (candidate: string | null, boundaryRealpath: string) => void
): void {
  const roots = rootRealpath === resolvedRoot ? [resolvedRoot] : [resolvedRoot, rootRealpath];
  for (const candidateRoot of roots) {
    const entryNodeModules = path.dirname(candidateRoot);
    const entryDir = path.dirname(entryNodeModules);
    const pnpmStoreDir = path.dirname(entryDir);
    const storeParentNm = path.dirname(pnpmStoreDir);
    const owningStoreDir = path.dirname(storeParentNm);
    if (
      path.basename(candidateRoot) !== 'konoha-mcp' ||
      path.basename(entryNodeModules) !== 'node_modules' ||
      path.basename(pnpmStoreDir) !== '.pnpm' ||
      path.basename(storeParentNm) !== 'node_modules' ||
      !fs.existsSync(pnpmStoreDir)
    ) {
      continue;
    }
    collectFromPnpmVirtualStore(pnpmStoreDir, owningStoreDir, [resolvedRoot, rootRealpath], pkgName, addIfPresent);
  }
}

function collectPackageDirs(rootDir: string, pkgName: string): string[] {
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) return [];
  const rootRealpath = fs.realpathSync(resolvedRoot);

  const seen = new Set<string>();
  const dirs: string[] = [];

  const addIfPresent = (candidate: string | null, boundaryRealpath: string) => {
    if (!candidate || !fs.existsSync(candidate)) return;
    const canonical = fs.realpathSync(candidate);
    if (!isStrictlyInside(canonical, boundaryRealpath)) return;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      dirs.push(canonical);
    }
  };

  collectDirectPackageDirs(resolvedRoot, rootRealpath, pkgName, addIfPresent);
  collectParentHoistedPackageDirs(resolvedRoot, rootRealpath, pkgName, addIfPresent);
  collectEnclosingPnpmEntryDirs(resolvedRoot, rootRealpath, pkgName, addIfPresent);
  collectFromPnpmGlobalLinksStore(resolvedRoot, rootRealpath, pkgName, addIfPresent);

  return dirs;
}

interface RemovalFailure {
  targetPath: string;
  reason: string;
}

function hasSymlinkSegment(pkgRealpath: string, relSegments: readonly string[]): boolean {
  let cursor = pkgRealpath;
  for (let i = 0; i < relSegments.length - 1; i++) {
    cursor = path.join(cursor, relSegments[i]);
    const st = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!st) return false;
    if (st.isSymbolicLink()) return true;
  }
  return false;
}

function removeIfPresent(
  pkgRealpath: string,
  relSegments: readonly string[],
  removed: string[],
  failures: RemovalFailure[]
): void {
  const targetPath = path.join(pkgRealpath, ...relSegments);
  const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!stat) return;
  if (hasSymlinkSegment(pkgRealpath, relSegments)) {
    failures.push({ targetPath, reason: 'Refused to remove through symlinked intermediate directory' });
    return;
  }
  const parentReal = fs.realpathSync(path.dirname(targetPath));
  if (parentReal !== pkgRealpath && !isStrictlyInside(parentReal, pkgRealpath)) {
    failures.push({ targetPath, reason: `Parent escapes package root (${parentReal})` });
    return;
  }
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
    removed.push(targetPath);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    failures.push({ targetPath, reason });
  }
}

export function sanitizeInstalledDependencies(rootDir?: string): { removed: string[] } {
  const baseRoot = rootDir ? path.resolve(rootDir) : resolveDefaultPackageRoot();
  const removed: string[] = [];
  const failures: RemovalFailure[] = [];

  for (const pwCoreDir of collectPackageDirs(baseRoot, 'playwright-core')) {
    const pwReal = fs.realpathSync(pwCoreDir);
    for (const relSegments of PLAYWRIGHT_CORE_REMOVALS) {
      removeIfPresent(pwReal, relSegments, removed, failures);
    }
  }

  for (const gptTokDir of collectPackageDirs(baseRoot, 'gpt-tokenizer')) {
    const gptReal = fs.realpathSync(gptTokDir);
    for (const relSegments of GPT_TOKENIZER_REMOVALS) {
      removeIfPresent(gptReal, relSegments, removed, failures);
    }
  }

  if (failures.length > 0) {
    const detail = failures.map((f) => `${f.targetPath}: ${f.reason}`).join('; ');
    throw new Error(`Failed to sanitize installed dependencies: ${detail}`);
  }

  return { removed };
}

if (require.main === module) {
  sanitizeInstalledDependencies(process.argv[2]?.trim() || undefined);
}
