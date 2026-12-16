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

function collectPackageDirs(rootDir: string, pkgName: string): string[] {
  const seen = new Set<string>();
  const dirs: string[] = [];

  const addIfPresent = (candidate: string | null) => {
    if (!candidate || !fs.existsSync(candidate)) return;
    let canonical = path.resolve(candidate);
    try {
      canonical = fs.realpathSync(candidate);
    } catch {
      // Keep resolved path when realpath fails on broken links.
    }
    if (!seen.has(canonical)) {
      seen.add(canonical);
      dirs.push(canonical);
    }
  };

  let cur = path.resolve(rootDir);
  while (true) {
    addIfPresent(path.join(cur, 'node_modules', pkgName));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const searchPaths = [path.resolve(rootDir)];
  if (pkgName === 'playwright-core') {
    const playwrightDir = tryResolvePackageDir('playwright', searchPaths);
    if (playwrightDir) searchPaths.push(playwrightDir);
  }
  addIfPresent(tryResolvePackageDir(pkgName, searchPaths));

  return dirs;
}

function removeIfPresent(targetPath: string, removed: string[]): void {
  const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!stat) return;
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
    removed.push(targetPath);
  } catch {
    // Best-effort cleanup; do not abort install on read-only package stores.
  }
}

export function sanitizeInstalledDependencies(rootDir?: string): { removed: string[] } {
  const baseRoot = rootDir ? path.resolve(rootDir) : resolveDefaultPackageRoot();
  const removed: string[] = [];

  for (const pwCoreDir of collectPackageDirs(baseRoot, 'playwright-core')) {
    for (const relSegments of PLAYWRIGHT_CORE_REMOVALS) {
      removeIfPresent(path.join(pwCoreDir, ...relSegments), removed);
    }
  }

  for (const gptTokDir of collectPackageDirs(baseRoot, 'gpt-tokenizer')) {
    for (const relSegments of GPT_TOKENIZER_REMOVALS) {
      removeIfPresent(path.join(gptTokDir, ...relSegments), removed);
    }
  }

  return { removed };
}

if (require.main === module) {
  sanitizeInstalledDependencies();
}
