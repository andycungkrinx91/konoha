/**
 * Shared install/deploy helpers for Konoha CLI and Cursor bootstrap.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  loadBinLib,
  fileExists,
  ensureDir,
  parseNodeVersion,
  isNodeVersionCompatible,
  checkNodeCandidate,
  resolveCompatibleNode,
  resolveCompatibleNodeEnv,
  writeNodeExecPathRecord,
  writePythonCmdRecord,
  spawnCommandSync,
  swallow
} from '@konoha/kernel';
import { pruneObsoleteStandaloneSkills, backupOnce, resolveSoulSource, syncSoulAcrossClients } from '@konoha/domain';
import {
  KONOHA_CANONICAL_TOOLS,
  buildKonohaFilesMcpEntry,
  installFileTools,
  cleanKonohaRuntimeDir
} from './deploy_installer';

interface DeployUtilsPathsLib {
  HOME: string;
  PROJECT_ROOT: string;
  SKILLS_DB_DIR: string;
  FILE_TOOLS_MCP_PATH: string;
  FILE_TOOLS_LAUNCHER_JS: string;
  FILE_TOOLS_LAUNCHER_PATH: string;
  FILE_TOOLS_NODE_PATH_FILE: string;
  FILE_TOOLS_PYTHON_CMD_FILE: string;
  FILE_TOOLS_PY_DIR: string;
  SRC_DIR: string;
}

const {
  HOME,
  PROJECT_ROOT,
  SKILLS_DB_DIR,
  FILE_TOOLS_MCP_PATH,
  FILE_TOOLS_LAUNCHER_JS,
  FILE_TOOLS_LAUNCHER_PATH,
  FILE_TOOLS_NODE_PATH_FILE,
  FILE_TOOLS_PYTHON_CMD_FILE,
  FILE_TOOLS_PY_DIR,
  SRC_DIR
} = loadBinLib<DeployUtilsPathsLib>('paths');

export interface WebUiCandidate {
  dir: string;
  hasSources: boolean;
  hasBuild: boolean;
}

export interface FingerprintContext {
  root: string;
  stack: string[];
  maxMtime: number;
  count: number;
  totalSize: number;
}

let cachedNpmGlobalRoot: string | null = null;
const cachedResolvedWebUiByKey = new Map<string, string>();

function probeNpmGlobalRoot(): string {
  if (cachedNpmGlobalRoot !== null) return cachedNpmGlobalRoot;
  try {
    const res = spawnCommandSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], { encoding: 'utf-8', timeout: 8000 });
    cachedNpmGlobalRoot = ((res.stdout || '') + '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  } catch (err) {
    swallow(err, 'deploy_utils:probe_npm_global_root');
    cachedNpmGlobalRoot = '';
  }
  return cachedNpmGlobalRoot;
}

interface ParsedWebPkg {
  name?: string;
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}

function readWebPackageJson(dir: string): ParsedWebPkg | null {
  const pkg = path.join(dir, 'package.json');
  if (!fs.existsSync(pkg)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkg, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as ParsedWebPkg) : null;
  } catch (err) {
    swallow(err, 'deploy_utils:read_web_pkg');
    return null;
  }
}

function hasNextJsMarkers(dir: string, parsedPkg: ParsedWebPkg): boolean {
  if (parsedPkg.dependencies?.next || parsedPkg.devDependencies?.next) return true;
  if (['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.cjs'].some((f) => fs.existsSync(path.join(dir, f)))) {
    return true;
  }
  const buildScript = typeof parsedPkg.scripts?.build === 'string' ? parsedPkg.scripts.build : '';
  return /\bnext\s+build\b/i.test(buildScript);
}

function hasSvelteKitMarkers(dir: string, parsedPkg: ParsedWebPkg): boolean {
  if (parsedPkg.devDependencies?.['@sveltejs/kit'] || parsedPkg.dependencies?.['@sveltejs/kit']) return true;
  if (['svelte.config.js', 'svelte.config.mjs', 'svelte.config.ts'].some((f) => fs.existsSync(path.join(dir, f)))) {
    return true;
  }
  for (const viteCfg of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']) {
    const cfgPath = path.join(dir, viteCfg);
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const content = fs.readFileSync(cfgPath, 'utf8');
      if (/@sveltejs\/kit|\bsveltekit\s*\(/i.test(content)) return true;
    } catch (err) { swallow(err, 'deploy_utils:read_vite_cfg'); }
  }
  return false;
}

function isKonohaWebUiSourceDir(dir: string): boolean {
  const parsed = readWebPackageJson(dir);
  if (!parsed || parsed.name !== 'konoha-web') return false;
  if (hasNextJsMarkers(dir, parsed)) return false;
  const buildScript = typeof parsed.scripts?.build === 'string' ? parsed.scripts.build.trim() : '';
  if (!buildScript || !fs.existsSync(path.join(dir, 'src', 'routes'))) return false;
  return hasSvelteKitMarkers(dir, parsed);
}

function isKonohaWebUiBuildDir(dir: string): boolean {
  if (!fs.existsSync(path.join(dir, 'build', 'handler.js'))) return false;
  const parsed = readWebPackageJson(dir);
  if (parsed) {
    if (parsed.name !== 'konoha-web' || hasNextJsMarkers(dir, parsed)) return false;
    return true;
  }
  return (
    fs.existsSync(path.join(dir, 'build', 'build-meta.json')) ||
    fs.existsSync(path.join(dir, 'build', 'adapter-node.js'))
  );
}

function checkWebUiCandidate(dir: string): WebUiCandidate | null {
  if (!fs.existsSync(dir)) return null;
  const hasSources = isKonohaWebUiSourceDir(dir);
  const hasBuild = isKonohaWebUiBuildDir(dir);
  if (hasSources || hasBuild) return { dir, hasSources, hasBuild };
  return null;
}

function collectWebUiCandidate(dir: string, qualifying: WebUiCandidate[]): void {
  try {
    const q = checkWebUiCandidate(dir);
    if (q) qualifying.push(q);
  } catch (err) { swallow(err, 'deploy_utils:check_web_ui'); }
}

function appendGlobalWebUiCandidates(candidates: string[]): void {
  if (filterQualifyingWebUi(candidates).length > 0) return;
  const globalRoot = probeNpmGlobalRoot();
  if (!globalRoot) return;
  candidates.push(
    path.join(globalRoot, "konoha-mcp", "apps", "web"),
    path.join(globalRoot, "konoha", "apps", "web"),
    path.join(globalRoot, 'Konoha', 'apps', 'web'),
    path.join(globalRoot, "konohagakure", "apps", "web")
  );
}

function filterQualifyingWebUi(candidates: readonly string[]): WebUiCandidate[] {
  const qualifying: WebUiCandidate[] = [];
  const seen = new Set<string>();
  for (const rawDir of candidates) {
    const dir = path.resolve(rawDir);
    if (!seen.has(dir)) {
      seen.add(dir);
      collectWebUiCandidate(dir, qualifying);
    }
  }
  return qualifying;
}

function selectWebUiCandidate(qualifying: readonly WebUiCandidate[], preferSources?: boolean): string | null {
  if (qualifying.length === 0) return null;
  if (preferSources) {
    const withSources = qualifying.find((c) => c.hasSources);
    return withSources ? withSources.dir : null;
  }
  const withBuild = qualifying.find((c) => c.hasBuild);
  return withBuild ? withBuild.dir : qualifying[0].dir;
}

const _deployRoot = path.basename(path.resolve(__dirname, '..')) === 'dist'
  ? path.resolve(__dirname, '..', '..')
  : path.resolve(__dirname, '..');

function resolveWebUiDir(opts: { preferSources?: boolean; cwd?: string; homeDir?: string } = {}): string | null {
  const effectiveCwd = path.resolve(opts.cwd || process.cwd());
  const effectiveHome = path.resolve(opts.homeDir || process.env.HOME || process.env.USERPROFILE || HOME);
  const cacheKey = `${Boolean(opts.preferSources)}:${effectiveHome}:${effectiveCwd}`;
  const cached = cachedResolvedWebUiByKey.get(cacheKey);
  if (cached && fs.existsSync(cached)) {
    if (opts.preferSources ? isKonohaWebUiSourceDir(cached) : isKonohaWebUiBuildDir(cached)) {
      return cached;
    }
    cachedResolvedWebUiByKey.delete(cacheKey);
  }

  // Always prefer Konoha's own repository/installed Web UI before inspecting cwd so an
  // unrelated frontend project (e.g. a Next.js app in cwd) can never be mistaken for Konoha UI.
  const candidates = [
    path.join(_deployRoot, 'apps', 'web'),
    path.join(PROJECT_ROOT, 'apps', 'web'),
    path.join(effectiveHome, '.konoha', 'apps', 'web'),
    path.resolve(effectiveCwd, 'apps', 'web'),
    path.resolve(effectiveCwd)
  ];

  appendGlobalWebUiCandidates(candidates);
  const qualifying = filterQualifyingWebUi(candidates);
  const selected = selectWebUiCandidate(qualifying, opts.preferSources);
  if (selected) cachedResolvedWebUiByKey.set(cacheKey, selected);
  return selected;
}

function copyFile(src: string, dest: string): void {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

/** `overwrite` (default) replaces directly; `backup` preserves `<dest>.konoha-backup`. */
function copyIfDifferent(src: string, dest: string, options: { strategy?: 'overwrite' | 'backup' } = {}): boolean {
  if (!fileExists(src)) return false;
  if (!fileExists(dest)) {
    copyFile(src, dest);
    return true;
  }
  let filesEqual = false;
  try {
    const a = fs.readFileSync(src);
    const b = fs.readFileSync(dest);
    filesEqual = a.equals(b);
  } catch (readErr) {
    require('@konoha/kernel').swallow(readErr, 'deploy_utils:copyIfDifferent_compare');
  }
  if (!filesEqual) {
    if (options.strategy === 'backup') backupOnce(dest);
    copyFile(src, dest);
    return true;
  }
  return false;
}

function copyRecursiveIfDifferent(src: string, dest: string): void {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(src);
  } catch (err) {
    swallow(err, 'deploy_utils:stat_copy_src');
    return;
  }
  if (stats.isDirectory()) {
    ensureDir(dest);
    for (const entry of fs.readdirSync(src)) {
      copyRecursiveIfDifferent(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    copyIfDifferent(src, dest);
  }
}

function checkSkillEntry(skillsDir: string, entry: fs.Dirent): string | null {
  if (entry.isDirectory() && fileExists(path.join(skillsDir, entry.name, 'SKILL.md'))) {
    return entry.name;
  }
  if (entry.isFile() && entry.name.endsWith('-skill.md')) {
    return entry.name;
  }
  return null;
}

function listSkillEntries(skillsDir: string): string[] {
  if (!fileExists(skillsDir)) return [];
  const entries: string[] = [];
  try {
    const items = fs.readdirSync(skillsDir, { withFileTypes: true });
    for (const item of items) {
      const match = checkSkillEntry(skillsDir, item);
      if (match) entries.push(match);
    }
  } catch (err) { swallow(err, 'deploy_utils:list_skill_entries'); }
  return entries;
}

function isIgnoredFingerprintName(dir: string, root: string, name: string): boolean {
  if (name === '__pycache__' || name.endsWith('.pyc') || name.endsWith('.pyo') || name === '.DS_Store') return true;
  if (dir !== root) return false;
  return name === '.claude' || name === '.cursor' || name === 'CLAUDE.md' || name === '.git';
}

function processFingerprintEntry(dir: string, entry: fs.Dirent, context: FingerprintContext): void {
  if (isIgnoredFingerprintName(dir, context.root, entry.name)) return;
  const p = path.join(dir, entry.name);
  try {
    const st = fs.statSync(p);
    if (entry.isDirectory()) {
      context.stack.push(p);
      return;
    }
    context.count++;
    context.totalSize += st.size;
    if (st.mtimeMs > context.maxMtime) context.maxMtime = st.mtimeMs;
  } catch (err) { swallow(err, 'deploy_utils:fingerprint_entry'); }
}

function treeFingerprint(root: string): string {
  if (!fs.existsSync(root)) return '0:0:0';
  const context: FingerprintContext = { root, stack: [root], maxMtime: 0, count: 0, totalSize: 0 };
  while (context.stack.length) {
    const dir = context.stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      processFingerprintEntry(dir, entry, context);
    }
  }
  return `${context.maxMtime.toFixed(0)}:${context.count}:${context.totalSize}`;
}

function copyFastEntry(
  dir: string,
  entry: fs.Dirent,
  options: { srcRoot: string; destRoot: string; walk: (d: string) => void }
): void {
  const { srcRoot, destRoot, walk } = options;
  if (entry.name === '__pycache__' || entry.name.endsWith('.pyc') || entry.name.endsWith('.pyo') || entry.name === '.DS_Store') {
    return;
  }
  if (dir === srcRoot && (entry.name === '.claude' || entry.name === '.cursor' || entry.name === 'CLAUDE.md' || entry.name === '.git')) {
    return;
  }
  const s = path.join(dir, entry.name);
  const d = path.join(destRoot, path.relative(srcRoot, s));
  if (entry.isDirectory()) {
    ensureDir(d);
    walk(s);
  } else {
    copyIfDifferent(s, d);
  }
}

function copySkillsDirFast(srcRoot: string, destRoot: string, precomputedSrcFp: string | null = null): void {
  if (!fs.existsSync(srcRoot)) return;
  ensureDir(destRoot);
  const srcFp = precomputedSrcFp || treeFingerprint(srcRoot);
  const fpMarker = `${destRoot}.fingerprint`;
  let destFp: string | null = null;
  try { destFp = fs.readFileSync(fpMarker, 'utf-8').trim(); } catch (err) { swallow(err, 'deploy_utils:read_fp_marker'); }
  if (srcFp === destFp) return;

  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { swallow(err, 'deploy_utils:walk_skills_dir'); return; }
    for (const entry of entries) {
      copyFastEntry(dir, entry, { srcRoot, destRoot, walk });
    }
  };
  walk(srcRoot);
  removeNestedSkillDirForEachSkill(destRoot);
  try { fs.writeFileSync(fpMarker, srcFp, 'utf-8'); } catch (err) { swallow(err, 'deploy_utils:write_fp_marker'); }
}

// A previous installer could re-copy a skill into itself; remove only a byte-identical duplicate.
function removeNestedSkillDirForEachSkill(destRoot: string): void {
  let skills: fs.Dirent[];
  try { skills = fs.readdirSync(destRoot, { withFileTypes: true }); } catch (err) { swallow(err, 'deploy_utils:read_nested_skills'); return; }
  for (const skill of skills) {
    if (!skill.isDirectory()) continue;
    removeNestedSkillDir(path.join(destRoot, skill.name));
  }
}

function removeNestedSkillDir(skillDir: string): boolean {
  const nested = path.join(skillDir, path.basename(skillDir));
  if (path.resolve(nested) === path.resolve(skillDir)) return false;
  if (!fileExists(nested)) return false;
  if (!isMirrorDuplicate(skillDir, nested)) return false;
  try {
    fs.rmSync(nested, { recursive: true, force: true });
    return true;
  } catch (err) {
    swallow(err, 'deploy_utils:remove_nested_skill');
    return false;
  }
}

function isMirrorDuplicate(root: string, dupRoot: string): boolean {
  const walk = (base: string, rel: string): boolean => {
    const dir = path.join(base, rel);
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { swallow(err, 'deploy_utils:mirror_dup_readdir'); return false; }
    for (const entry of entries) {
      const childRel = path.join(rel, entry.name);
      if (entry.isDirectory()) {
        if (!walk(base, childRel)) return false;
        continue;
      }
      const a = path.join(root, childRel);
      const b = path.join(dupRoot, childRel);
      if (!fileExists(b)) return false;
      try {
        if (!fs.readFileSync(a).equals(fs.readFileSync(b))) return false;
      } catch (err) {
        swallow(err, 'deploy_utils:mirror_dup_readfile');
        return false;
      }
    }
    return true;
  };
  return walk(dupRoot, '');
}

function mirrorSkillsDirectory(): number { return 0; }
function syncCursorSkillsFromAgents(): number { return 0; }

const GLOBAL_GIT_EXCLUDE_PATTERNS = [
  '.codex/', '.cursor/', '.claude/', '.gemini/',
  '.opencode/', '.commandcode/', '.pi/', '.agents/', 'CLAUDE.md'
];

const OBSOLETE_KONOHA_GLOBAL_EXCLUDES = new Set([
  '.omp/', '.omp/.', '.omp/plans/', '.omp/plans', '/.omp/plans/', '/PLAN.md', 'PLAN.md'
]);

function isKonohaRepository(projectRoot: unknown): boolean {
  if (!projectRoot || typeof projectRoot !== 'string') return false;
  try {
    const resolved = path.resolve(projectRoot);
    const pkgPath = path.join(resolved, 'package.json');
    if (!fs.existsSync(pkgPath)) return false;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { name?: unknown };
    const name = String((pkg && pkg.name) || '').trim().toLowerCase();
    return (name === 'konoha' || name === 'konoha-mcp') &&
      (fs.existsSync(path.join(resolved, 'src', 'agent_contract.ts')) ||
        fs.existsSync(path.join(resolved, 'dist', 'src', 'agent_contract.js')));
  } catch (err) {
    swallow(err, 'deploy_utils:is_konoha_repo');
    return false;
  }
}

function sanitizePollutedProjectGitignore(projectRoot: unknown): {
  ok: boolean; modified: boolean; skipped?: string; path?: string; error?: string;
} {
  if (!projectRoot || typeof projectRoot !== 'string') return { ok: true, modified: false };
  const resolvedRoot = path.resolve(projectRoot);
  if (isKonohaRepository(resolvedRoot)) {
    return { ok: true, modified: false, skipped: 'konoha_repository' };
  }
  const gitignorePath = path.join(resolvedRoot, '.gitignore');
  if (!fileExists(gitignorePath)) return { ok: true, modified: false };

  try {
    const original = fs.readFileSync(gitignorePath, 'utf-8');
    let updated = original;
    const pollutedBlockRegex = /\r?\n?(?:# Consolidated Plan Ignore Block \(Mandatory Konoha Invariant\)\r?\n)?\/PLAN\.md\r?\nPLAN\.md\r?\n\/\.omp\/plans\/\r?\n\.omp\/plans\/\r?\n\.omp\/plans\r?\n\.omp\/(?:\.|)\r?\n?/g;
    updated = updated.replace(pollutedBlockRegex, '\n');

    const pollutedLines = new Set([
      '# Consolidated Plan Ignore Block (Mandatory Konoha Invariant)',
      '/PLAN.md', 'PLAN.md', '/.omp/plans/', '.omp/plans/', '.omp/plans', '.omp/', '.omp/.'
    ]);
    updated = updated.split(/\r?\n/).filter((line) => !pollutedLines.has(line.trim())).join('\n');

    if (updated !== original) {
      const normalized = updated.replace(/\n{3,}/g, '\n\n').trimEnd();
      fs.writeFileSync(gitignorePath, normalized ? `${normalized}\n` : '', 'utf-8');
      return { ok: true, modified: true, path: gitignorePath };
    }
    return { ok: true, modified: false, path: gitignorePath };
  } catch (err: unknown) {
    return { ok: false, modified: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function resolveGlobalGitExcludesPath(homeDir?: string): string {
  const effectiveHome = homeDir || process.env.HOME || process.env.USERPROFILE || HOME || os.homedir();
  if (!homeDir) {
    try {
      const res = spawnSync('git', ['config', '--global', '--get', 'core.excludesFile'], {
        encoding: 'utf-8',
        timeout: 4000,
        windowsHide: true
      });
      const configured = ((res.stdout || '') + '').trim();
      if (configured) {
        return configured.startsWith('~/')
          ? path.join(effectiveHome, configured.slice(2))
          : path.resolve(effectiveHome, configured);
      }
    } catch (err) { swallow(err, 'deploy_utils:resolve_git_excludes'); }
  }
  return path.join(effectiveHome, '.config', 'git', 'ignore');
}

function ensureGlobalGitExcludes(homeDir?: string): {
  ok: boolean; path?: string; added: number; removed: number; error?: string;
} {
  try {
    const excludesPath = resolveGlobalGitExcludesPath(homeDir);
    ensureDir(path.dirname(excludesPath));
    const existing = fileExists(excludesPath) ? fs.readFileSync(excludesPath, 'utf-8') : '';
    const rawLines = existing ? existing.split(/\r?\n/) : [];
    const cleanedLines: string[] = [];
    let removedObsolete = 0;
    for (const line of rawLines) {
      if (OBSOLETE_KONOHA_GLOBAL_EXCLUDES.has(line.trim())) {
        removedObsolete++;
        continue;
      }
      cleanedLines.push(line);
    }
    const existingSet = new Set(cleanedLines.map((l) => l.trim()).filter(Boolean));
    const missing = GLOBAL_GIT_EXCLUDE_PATTERNS.filter((pattern) => !existingSet.has(pattern));
    if (missing.length === 0 && removedObsolete === 0) {
      return { ok: true, path: excludesPath, added: 0, removed: 0 };
    }
    const nextLines = [...cleanedLines.filter((l, idx) => !(idx === cleanedLines.length - 1 && l === '')), ...missing];
    fs.writeFileSync(excludesPath, nextLines.length > 0 ? `${nextLines.join('\n').trimEnd()}\n` : '', 'utf-8');
    return { ok: true, path: excludesPath, added: missing.length, removed: removedObsolete };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), added: 0, removed: 0 };
  }
}

function pruneWorkspacePollution(_workspaceRoot?: unknown, _options: Record<string, unknown> = {}): {
  removed: string[]; skipped: boolean; reason: string;
} {
  // Ownership boundary invariant: Konoha NEVER deletes harness dirs inside user workspaces.
  return { removed: [], skipped: true, reason: 'protected_user_workspace' };
}

export interface ClientSkillSyncOptions {
  silent?: boolean;
  home?: string;
  sourceSkillsDir?: string;
  skipGuardian?: boolean;
  projectRoot?: string | null;
}

/** Sync packaged or primary `.agents/skills` cleanly without importing harness managers. */
function syncAllClientSkills(options: ClientSkillSyncOptions = {}): { synced: number; targets: string[] } {
  const silent = options.silent !== false;
  const effectiveHome = options.home || process.env.HOME || process.env.USERPROFILE || HOME;
  const sourceSkillsDir = options.sourceSkillsDir || (
    [
      path.join(__dirname, 'templates', 'skills'),
      path.join(__dirname, '..', 'templates', 'skills'),
      path.join(__dirname, '..', '..', 'src', 'templates', 'skills'),
      path.join(__dirname, '..', 'src', 'templates', 'skills'),
      path.join(effectiveHome, '.agents', 'skills'),
      path.join(__dirname, '..', '..', '.agents', 'skills'),
      path.join(__dirname, '..', '.agents', 'skills')
    ].find((dir) => fs.existsSync(dir)) || path.join(__dirname, '..', '..', '.agents', 'skills')
  );

  if (!fs.existsSync(sourceSkillsDir)) return { synced: 0, targets: [] };

  const targetDirs = [
    path.resolve(effectiveHome, '.agents', 'skills')
  ].filter((dir) => fs.existsSync(path.dirname(dir)));

  const sourceFp = treeFingerprint(sourceSkillsDir);
  const syncedTargets: string[] = [];
  for (const target of targetDirs) {
    try {
      copySkillsDirFast(sourceSkillsDir, target, sourceFp);
      syncedTargets.push(target);
    } catch (err) { swallow(err, 'deploy_utils:sync_client_skills'); }
  }

  if (!silent) {
    process.stderr.write(`✓ Synchronized skills to ${syncedTargets.length} mirror location(s)\n`);
  }

  return { synced: syncedTargets.length, targets: syncedTargets };
}

export {
  HOME,
  SRC_DIR,
  SKILLS_DB_DIR,
  FILE_TOOLS_MCP_PATH,
  FILE_TOOLS_LAUNCHER_JS,
  FILE_TOOLS_LAUNCHER_PATH,
  FILE_TOOLS_NODE_PATH_FILE,
  resolveWebUiDir,
  isKonohaWebUiSourceDir,
  isKonohaWebUiBuildDir,
  FILE_TOOLS_PYTHON_CMD_FILE,
  FILE_TOOLS_PY_DIR,
  fileExists,
  ensureDir,
  copyFile,
  copyIfDifferent,
  copyRecursiveIfDifferent,
  listSkillEntries,
  mirrorSkillsDirectory,
  removeNestedSkillDirForEachSkill,
  syncCursorSkillsFromAgents,
  resolveSoulSource,
  syncSoulAcrossClients,
  ensureGlobalGitExcludes,
  isKonohaRepository,
  sanitizePollutedProjectGitignore,
  pruneWorkspacePollution,
  syncAllClientSkills,
  writeNodeExecPathRecord,
  writePythonCmdRecord,
  buildKonohaFilesMcpEntry,
  KONOHA_CANONICAL_TOOLS,
  treeFingerprint,
  copySkillsDirFast,
  pruneObsoleteStandaloneSkills,
  installFileTools,
  cleanKonohaRuntimeDir,
  parseNodeVersion,
  isNodeVersionCompatible,
  checkNodeCandidate,
  resolveCompatibleNode,
  resolveCompatibleNodeEnv
};
