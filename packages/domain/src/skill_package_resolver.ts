import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { resolveDomainRepoRoot } from './repo_root.js';

export const SCOPE = '@konoha';
export const NAME_PREFIX = 'skill-';

export interface SkillPackageInfo {
  name: string;
  version: string;
  canonicalName: string;
  skillsDir: string;
  packageDir: string;
  provenance: string;
  skipped?: undefined;
}

export interface SkillPackageSkipped {
  skipped: string;
}

export type ReadSkillPackageResult = SkillPackageInfo | SkillPackageSkipped;

interface PackageManifest {
  name?: string;
  version?: string;
  konoha?: {
    skill?: unknown;
    canonicalName?: unknown;
  };
  dependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  konohaSkillPackages?: unknown;
}

function readJson(filePath: string): PackageManifest | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as PackageManifest;
  } catch {
    return null;
  }
}

export function readSkillPackage(packageDir: string): ReadSkillPackageResult {
  const manifestPath = path.join(packageDir, 'package.json');
  const manifest = readJson(manifestPath);
  if (!manifest) return { skipped: `no readable package.json at ${manifestPath}` };

  const konoha = manifest.konoha;
  if (!konoha || konoha.skill !== true) {
    return { skipped: `${manifest.name || packageDir} is not a konoha skill package` };
  }
  if (typeof konoha.canonicalName !== 'string' || !konoha.canonicalName.trim()) {
    return { skipped: `${manifest.name || packageDir} declares konoha.skill but no konoha.canonicalName` };
  }

  const canonicalName = konoha.canonicalName.trim();
  const skillsDir = path.join(packageDir, 'skills');
  const skillFile = path.join(skillsDir, canonicalName, 'SKILL.md');
  if (!fs.existsSync(skillFile)) {
    return { skipped: `${manifest.name || packageDir} has no skills/${canonicalName}/SKILL.md` };
  }

  const name = manifest.name || packageDir;
  const version = manifest.version || '0.0.0';
  return {
    name,
    version,
    canonicalName,
    skillsDir,
    packageDir,
    provenance: `pkg:${name}@${version}`
  };
}

function nodeModulesDirs(roots: string[]): string[] {
  const found = new Set<string>();
  for (const root of roots) {
    let current = path.resolve(root);
    for (let depth = 0; depth < 6; depth++) {
      const candidate = path.join(current, 'node_modules');
      if (fs.existsSync(candidate)) found.add(candidate);
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return [...found];
}

function declaredSkillPackages(roots: string[]): string[] {
  const names = new Set<string>();
  for (const root of roots) {
    const manifest = readJson(path.join(path.resolve(root), 'package.json'));
    if (!manifest) continue;
    const fields = ['dependencies', 'optionalDependencies', 'devDependencies'] as const;
    for (const field of fields) {
      for (const name of Object.keys(manifest[field] || {})) {
        if (name.startsWith(`${SCOPE}/${NAME_PREFIX}`)) names.add(name);
      }
    }
    const extra = Array.isArray(manifest.konohaSkillPackages) ? manifest.konohaSkillPackages : [];
    for (const name of extra) {
      if (typeof name === 'string') names.add(name);
    }
  }
  return [...names];
}

export function resolveSkillPackages(
  options: { roots?: string[] } = {}
): { packages: SkillPackageInfo[]; skipped: string[] } {
  const roots =
    Array.isArray(options.roots) && options.roots.length
      ? options.roots.map((r) => path.resolve(r))
      : [process.cwd(), resolveDomainRepoRoot(), path.resolve(__dirname, '..'), path.join(os.homedir(), '.konoha')];

  const packages = new Map<string, SkillPackageInfo>();
  const skipped: string[] = [];

  const consider = (packageDir: string): void => {
    const result = readSkillPackage(packageDir);
    if ('skipped' in result && result.skipped) {
      if (!result.skipped.endsWith('is not a konoha skill package')) skipped.push(result.skipped);
      return;
    }
    const info = result as SkillPackageInfo;
    if (!packages.has(info.name)) packages.set(info.name, info);
  };

  for (const name of declaredSkillPackages(roots)) {
    for (const nodeModules of nodeModulesDirs(roots)) {
      const packageDir = path.join(nodeModules, ...name.split('/'));
      if (fs.existsSync(packageDir)) consider(packageDir);
    }
  }

  for (const nodeModules of nodeModulesDirs(roots)) {
    const scopedDir = path.join(nodeModules, SCOPE);
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(scopedDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (!entry.name.startsWith(NAME_PREFIX)) continue;
      consider(path.join(scopedDir, entry.name));
    }
  }

  return { packages: [...packages.values()], skipped };
}

export function getSkillPackageDirs(options: { roots?: string[] } = {}): string[] {
  return resolveSkillPackages(options).packages.map((p) => p.skillsDir);
}
