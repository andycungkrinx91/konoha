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

function collectPackageDirs(rootDir: string, pkgName: string): string[] {
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) return [];
  const rootRealpath = fs.realpathSync(resolvedRoot);

  const seen = new Set<string>();
  const dirs: string[] = [];

  const addIfPresent = (candidate: string | null) => {
    if (!candidate || !fs.existsSync(candidate)) return;
    const canonical = fs.realpathSync(candidate);
    if (!isStrictlyInside(canonical, rootRealpath)) return;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      dirs.push(canonical);
    }
  };

  addIfPresent(path.join(resolvedRoot, 'node_modules', pkgName));
  if (pkgName === 'playwright-core') {
    addIfPresent(path.join(resolvedRoot, 'node_modules', 'playwright', 'node_modules', 'playwright-core'));
  }

  const searchPaths = [resolvedRoot];
  if (pkgName === 'playwright-core') {
    const playwrightDir = tryResolvePackageDir('playwright', searchPaths);
    if (playwrightDir && fs.existsSync(playwrightDir)) {
      const playwrightReal = fs.realpathSync(playwrightDir);
      if (isStrictlyInside(playwrightReal, rootRealpath)) {
        searchPaths.push(playwrightReal);
      }
    }
  }
  addIfPresent(tryResolvePackageDir(pkgName, searchPaths));

  return dirs;
}

interface RemovalFailure {
  targetPath: string;
  reason: string;
}

function removeIfPresent(targetPath: string, removed: string[], failures: RemovalFailure[]): void {
  const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!stat) return;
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
    for (const relSegments of PLAYWRIGHT_CORE_REMOVALS) {
      removeIfPresent(path.join(pwCoreDir, ...relSegments), removed, failures);
    }
  }

  for (const gptTokDir of collectPackageDirs(baseRoot, 'gpt-tokenizer')) {
    for (const relSegments of GPT_TOKENIZER_REMOVALS) {
      removeIfPresent(path.join(gptTokDir, ...relSegments), removed, failures);
    }
  }

  if (failures.length > 0) {
    const detail = failures.map((f) => `${f.targetPath}: ${f.reason}`).join('; ');
    throw new Error(`Failed to sanitize installed dependencies: ${detail}`);
  }

  return { removed };
}

if (require.main === module) {
  sanitizeInstalledDependencies();
}
