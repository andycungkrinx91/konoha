'use strict';

import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadKernel } from './workspace_bridge.js';

const { dbFacade: db, slicePreservingHeadMiddleTail } = loadKernel();

type Statement = ReturnType<Database['prepare']>;
type DbOrPath = string | Database | null;

interface ProjectStackInfo {
  project_name: string;
  framework: string;
  styling: string;
  package_manager: string;
  language: string;
  dependencies: string[];
  [key: string]: unknown;
}

interface ProjectProfileRecord {
  project_hash?: string;
  project_path?: string;
  project_name?: string;
  framework?: string;
  styling?: string;
  package_manager?: string;
  context_summary?: string;
  tech_stack?: unknown;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

interface PruneProjectsOptions {
  keepCurrent?: boolean;
  currentHash?: string;
  deleteAssociatedMemories?: boolean;
}

interface RefreshOutcome {
  updated?: { project_hash: string; framework: string; styling: string };
  skipped?: { project_hash: string; reason: string };
}

let overriddenDbPath = '';

function getDefaultDbPath(): string {
  return overriddenDbPath || db.DB_PATH;
}

function getDb(dbPath: DbOrPath = null): Database {
  if (dbPath && typeof dbPath === 'object' && typeof dbPath.prepare === 'function') {
    return Object.create(dbPath, { close: { value: () => {}, writable: true } }) as Database;
  }
  const target = typeof dbPath === 'string' && dbPath ? dbPath : getDefaultDbPath();
  return db.getConnection(target, false);
}

function computeProjectHash(projectPath: string | null | undefined): string {
  if (!projectPath || !String(projectPath).trim()) return '';
  const trimmed = String(projectPath).trim();
  try {
    let canonical = path.resolve(trimmed);
    if (fs.existsSync(canonical)) canonical = fs.realpathSync(canonical);
    return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').substring(0, 12);
  } catch (_) {
    return crypto.createHash('sha256').update(trimmed, 'utf8').digest('hex').substring(0, 12);
  }
}

function _detectPackageManager(canonical: string): string {
  if (fs.existsSync(path.join(canonical, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(canonical, 'bun.lockb')) || fs.existsSync(path.join(canonical, 'bun.lock'))) return 'bun';
  if (fs.existsSync(path.join(canonical, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(canonical, 'package-lock.json'))) return 'npm';
  return 'pnpm';
}

function _detectNodeFramework(allDeps: Record<string, string>): string {
  if ('next' in allDeps) {
    const ver = allDeps.next || '';
    return ver ? `Next.js (${ver})` : 'Next.js';
  }
  if ('@sveltejs/kit' in allDeps || 'svelte' in allDeps) return 'SvelteKit';
  if ('nuxt' in allDeps || 'nuxt3' in allDeps) return 'Nuxt 3';
  if ('@angular/core' in allDeps) return 'Angular';
  if ('astro' in allDeps) return 'Astro';
  if ('vue' in allDeps) return 'Vue';
  if ('react' in allDeps) return 'React';
  if ('express' in allDeps) return 'Express.js';
  if ('hono' in allDeps) return 'Hono';
  return 'Unknown';
}

function _detectNodeStyling(allDeps: Record<string, string>): string {
  if ('tailwindcss' in allDeps) {
    const twVer = allDeps.tailwindcss || '';
    if ('@tailwindcss/postcss' in allDeps || twVer.startsWith('^4') || twVer.startsWith('4.')) {
      return 'Tailwind CSS v4 (@theme directives)';
    }
    return 'Tailwind CSS';
  }
  if ('@emotion/react' in allDeps || '@emotion/styled' in allDeps) return 'Emotion CSS';
  if ('styled-components' in allDeps) return 'Styled Components';
  if ('unocss' in allDeps) return 'UnoCSS';
  return 'Standard CSS';
}

function _detectNodeDependencies(allDeps: Record<string, string>): string[] {
  const keywords = [
    'react', 'vue', 'svelte', 'angular', 'next', 'nuxt', 'tailwind',
    'prisma', 'drizzle', 'fastapi', 'flask', 'express', 'hono', 'zod',
    'trpc', 'lucide', 'motion', 'three', 'vitest', 'jest', 'playwright'
  ];
  const depKeys = Object.keys(allDeps);
  const filtered = depKeys.filter((k) => keywords.some((kw) => k.toLowerCase().includes(kw)));
  return filtered.length ? filtered.slice(0, 15) : depKeys.slice(0, 10);
}

function _detectNodeStack(canonical: string, stackInfo: ProjectStackInfo): void {
  const pkgJsonPath = path.join(canonical, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) return;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
      name?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    if (pkg.name) stackInfo.project_name = pkg.name;
    const allDeps: Record<string, string> = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
    stackInfo.dependencies = _detectNodeDependencies(allDeps);
    const fw = _detectNodeFramework(allDeps);
    if (fw !== 'Unknown') stackInfo.framework = fw;
    stackInfo.styling = _detectNodeStyling(allDeps);
  } catch (_) {
    /* intentional best-effort fallback */
  }
}

function _detectPythonStack(canonical: string, stackInfo: ProjectStackInfo): void {
  if (!fs.existsSync(path.join(canonical, 'pyproject.toml')) && !fs.existsSync(path.join(canonical, 'requirements.txt'))) {
    return;
  }
  stackInfo.language = 'Python';
  if (stackInfo.framework !== 'Unknown') return;
  const reqPath = path.join(canonical, 'requirements.txt');
  if (!fs.existsSync(reqPath)) return;
  try {
    const content = fs.readFileSync(reqPath, 'utf8').toLowerCase();
    if (content.includes('fastapi')) stackInfo.framework = 'FastAPI';
    else if (content.includes('django')) stackInfo.framework = 'Django';
    else if (content.includes('flask')) stackInfo.framework = 'Flask';
  } catch (_) {
    /* intentional best-effort fallback */
  }
}

function _matchSegmentEntries(base: string, seg: string): string[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  if (seg === '*') {
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(base, e.name));
  }
  if (seg.includes('*')) {
    const escaped = seg.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const re = new RegExp(`^${escaped}$`);
    return entries.filter((e) => e.isDirectory() && re.test(e.name)).map((e) => path.join(base, e.name));
  }
  return [path.join(base, seg)];
}

function _expandWorkspacePattern(canonical: string, pattern: string): string[] {
  const clean = pattern.replace(/^\.?\//, '').replace(/\/+$/, '');
  if (!clean || clean.startsWith('!')) return [];
  if (!clean.includes('*')) {
    const dir = path.join(canonical, clean);
    return fs.existsSync(dir) ? [dir] : [];
  }
  const segments = clean.split('/');
  let bases = [canonical];
  for (const seg of segments) {
    const next: string[] = [];
    for (const base of bases) next.push(..._matchSegmentEntries(base, seg));
    bases = next;
  }
  return bases.filter((b) => {
    try { return fs.statSync(b).isDirectory(); } catch (_) { return false; }
  });
}

function _readWorkspaceGlobs(canonical: string): string[] {
  const globs: string[] = [];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(canonical, 'package.json'), 'utf8')) as {
      workspaces?: string[] | { packages?: string[] };
    };
    const ws = pkg.workspaces;
    if (Array.isArray(ws)) globs.push(...ws);
    else if (ws && Array.isArray(ws.packages)) globs.push(...ws.packages);
  } catch (_) {
    /* no root manifest */
  }
  try {
    const yaml = fs.readFileSync(path.join(canonical, 'pnpm-workspace.yaml'), 'utf8');
    const block = yaml.match(/packages\s*:\s*\n((?:\s*-\s*.+\n?)+)/);
    if (block) {
      for (const line of block[1].split(/[\r\n]+/)) {
        const item = line.replace(/^\s*-\s*/, '').replace(/['"]/g, '').trim();
        if (item) globs.push(item);
      }
    }
  } catch (_) {
    /* no workspace yaml */
  }
  return globs;
}

function _collectContainerPackages(canonical: string, push: (pkgPath: string) => void): void {
  for (const container of ['apps', 'packages', 'libs', 'services']) {
    const containerDir = path.join(canonical, container);
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(containerDir, { withFileTypes: true }); } catch (_) { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(containerDir, entry.name, 'package.json');
      if (fs.existsSync(pkgPath)) push(pkgPath);
    }
  }
}

/**
 * Resolve nested package locations for monorepos. Honours the package manager
 * workspace globs when present; otherwise scans well-known container directories.
 * Returns absolute paths of package.json files beneath the workspace root.
 */
function _resolveWorkspacePackages(canonical: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (pkgPath: string): void => {
    if (seen.has(pkgPath)) return;
    seen.add(pkgPath);
    found.push(pkgPath);
  };
  for (const pattern of _readWorkspaceGlobs(canonical)) {
    for (const dir of _expandWorkspacePattern(canonical, pattern)) {
      const pkgPath = path.join(dir, 'package.json');
      if (fs.existsSync(pkgPath)) push(pkgPath);
    }
  }
  if (found.length === 0) _collectContainerPackages(canonical, push);
  return found;
}

/**
 * Fall back to workspace packages when the root manifest carries no framework or
 * styling signal, which is normal for monorepo roots that only orchestrate apps.
 */
function _mergeWorkspaceStack(canonical: string, stackInfo: ProjectStackInfo): void {
  if (stackInfo.framework !== 'Unknown' && stackInfo.styling !== 'Standard CSS') return;
  const packages = _resolveWorkspacePackages(canonical);
  if (packages.length === 0) return;
  let framework: string | null = null;
  let styling: string | null = null;
  const deps = new Set(stackInfo.dependencies || []);
  for (const pkgPath of packages) {
    let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null = null;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
    } catch (_) { continue; }
    const allDeps: Record<string, string> = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
    if (!framework) {
      const fw = _detectNodeFramework(allDeps);
      if (fw !== 'Unknown') framework = fw;
    }
    if (!styling) {
      const st = _detectNodeStyling(allDeps);
      if (st !== 'Standard CSS') styling = st;
    }
    for (const d of _detectNodeDependencies(allDeps)) deps.add(d);
    if (framework && styling) break;
  }
  if (framework) stackInfo.framework = framework;
  if (styling) stackInfo.styling = styling;
  stackInfo.dependencies = Array.from(deps);
}

/**
 * Detect infrastructure-as-code stacks (Helm, Terraform, Kubernetes, Docker,
 * build/CI pipelines). These workspaces legitimately have no package.json or
 * Python manifest, so without this branch they report a misleading "Unknown".
 */
function _detectInfraStack(canonical: string, stackInfo: ProjectStackInfo): void {
  if (stackInfo.framework !== 'Unknown') return;
  const has = (rel: string): boolean => {
    try { return fs.existsSync(path.join(canonical, rel)); } catch (_) { return false; }
  };
  const hasDir = (rel: string): boolean => {
    try { return fs.statSync(path.join(canonical, rel)).isDirectory(); } catch (_) { return false; }
  };
  let hasTf = false;
  try { hasTf = fs.readdirSync(canonical).some((f) => f.endsWith('.tf') || f.endsWith('.tfstate')); } catch (_) { /* unreadable workspace */ }

  const signals = [
    hasDir('helmfile.d') || has('helmfile.yaml') || has('helmfile.yml'),
    hasDir('chart') || has('Chart.yaml'),
    hasTf,
    hasDir('k8s') || hasDir('kubernetes') || hasDir('manifests'),
    has('Dockerfile') || has('docker-compose.yml') || has('docker-compose.yaml'),
    hasDir('.buildkite') || has('Jenkinsfile') || hasDir('jenkinsfile') || hasDir('.github'),
    hasDir('rundeck-job') || hasDir('cloud-script')
  ];
  if (signals.filter(Boolean).length === 0) return;

  if (hasDir('helmfile.d') || has('helmfile.yaml') || has('helmfile.yml') || has('Chart.yaml') || hasDir('chart')) {
    stackInfo.framework = 'Helm / Kubernetes';
    stackInfo.language = 'YAML / IaC';
  } else if (hasTf) {
    stackInfo.framework = 'Terraform';
    stackInfo.language = 'HCL / IaC';
  } else if (has('docker-compose.yml') || has('docker-compose.yaml')) {
    stackInfo.framework = 'Docker Compose';
    stackInfo.language = 'YAML / IaC';
  } else if (has('Dockerfile')) {
    stackInfo.framework = 'Docker';
    stackInfo.language = 'YAML / IaC';
  } else if (hasDir('.buildkite') || has('Jenkinsfile') || hasDir('jenkinsfile')) {
    stackInfo.framework = 'CI Pipeline';
    stackInfo.language = 'YAML / IaC';
  }
  if (stackInfo.styling === 'Standard CSS') stackInfo.styling = 'Not applicable';
}

function detectProjectStack(workspacePath: string): ProjectStackInfo {
  const stackInfo: ProjectStackInfo = {
    project_name: '',
    framework: 'Unknown',
    styling: 'Standard CSS',
    package_manager: 'pnpm',
    language: 'TypeScript / JavaScript',
    dependencies: []
  };

  if (!workspacePath || !fs.existsSync(workspacePath) || !fs.statSync(workspacePath).isDirectory()) {
    return stackInfo;
  }

  let canonical = path.resolve(workspacePath);
  try { canonical = fs.realpathSync(canonical); } catch (_) { /* intentional best-effort fallback */ }

  stackInfo.project_name = path.basename(canonical);
  stackInfo.package_manager = _detectPackageManager(canonical);

  _detectNodeStack(canonical, stackInfo);
  _detectPythonStack(canonical, stackInfo);
  _mergeWorkspaceStack(canonical, stackInfo);
  _detectInfraStack(canonical, stackInfo);

  return stackInfo;
}

function initMemoryTables(conn: Database): void {
  (db.ensureSchema || db.setupSchema)(conn);
}

function saveOrUpdateProject(
  projectPath: string,
  contextSummary = '',
  techStack: Partial<ProjectStackInfo> | null = null,
  dbPath: DbOrPath = null
): string {
  if (typeof projectPath !== 'string' || !projectPath.trim()) return '';

  const trimmed = projectPath.trim();
  let canonical = path.resolve(trimmed);
  try { if (fs.existsSync(canonical)) canonical = fs.realpathSync(canonical); } catch (_) { /* intentional best-effort fallback */ }

  const pHash = computeProjectHash(canonical);
  const now = new Date().toISOString();
  const detected = detectProjectStack(canonical);
  if (techStack) Object.assign(detected, techStack);

  const conn = getDb(dbPath);
  try {
    initMemoryTables(conn);
    const tx = conn.transaction(() => {
      const existing = conn.prepare('SELECT * FROM projects WHERE project_hash = ?').get(pHash);
      const trimmedSummary = contextSummary && typeof contextSummary === 'string' ? contextSummary.trim() : '';
      const safeSummary = trimmedSummary.length > 1000
        ? slicePreservingHeadMiddleTail(trimmedSummary, 1000, {
            tailMarker: `\n...[truncated: ${trimmedSummary.length}->1000 chars]...\n`
          })
        : trimmedSummary;
      if (existing) {
        const newSummary = safeSummary || String(existing.context_summary || '');
        conn.prepare(`
          UPDATE projects
          SET project_path = ?, project_name = ?, framework = ?, styling = ?, package_manager = ?,
              context_summary = ?, tech_stack = ?, updated_at = ?
          WHERE project_hash = ?
        `).run(
          canonical,
          detected.project_name || String(existing.project_name || ''),
          detected.framework || String(existing.framework || ''),
          detected.styling || String(existing.styling || ''),
          detected.package_manager || String(existing.package_manager || ''),
          newSummary,
          JSON.stringify(detected),
          now,
          pHash
        );
      } else {
        conn.prepare(`
          INSERT INTO projects (project_hash, project_path, project_name, framework, styling, package_manager, context_summary, tech_stack, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          pHash,
          canonical,
          detected.project_name || path.basename(canonical),
          detected.framework || 'Unknown',
          detected.styling || 'Standard CSS',
          detected.package_manager || 'pnpm',
          safeSummary,
          JSON.stringify(detected),
          now,
          now
        );
      }
    });
    tx();
    return pHash;
  } finally {
    conn.close();
  }
}

function _refreshSingleProjectRow(conn: Database, row: Record<string, unknown>): Record<string, unknown> | null {
  const projectPath = typeof row.project_path === 'string' ? row.project_path : '';
  if (!projectPath) return null;
  try { if (!fs.existsSync(projectPath)) return null; } catch (_) { return null; }
  const detected = detectProjectStack(projectPath);
  const rowFramework = String(row.framework || 'Unknown');
  const rowStyling = String(row.styling || 'Standard CSS');
  const framework = detected.framework === 'Unknown' ? rowFramework : detected.framework;
  const styling = detected.styling === 'Standard CSS' ? rowStyling : detected.styling;
  if (framework === rowFramework && styling === rowStyling) return null;
  const now = new Date().toISOString();
  conn.prepare('UPDATE projects SET framework = ?, styling = ?, package_manager = ?, updated_at = ? WHERE project_hash = ?')
    .run(framework, styling, detected.package_manager, now, String(row.project_hash || ''));
  return Object.assign({}, row, { framework, styling, package_manager: detected.package_manager, updated_at: now });
}

function _parseProjectRow(row: Record<string, unknown>): ProjectProfileRecord {
  const res: ProjectProfileRecord = Object.assign({}, row);
  if (typeof res.tech_stack === 'string') {
    try { res.tech_stack = JSON.parse(res.tech_stack || '{}'); } catch (_) { /* intentional best-effort fallback */ }
  }
  return res;
}

const _STACK_PROBE_CACHE = new Map<string, number>();
const STACK_PROBE_TTL_MS = 5 * 60 * 1000;

function getProjectProfile(projectPathOrHash: string, dbPath: DbOrPath = null): ProjectProfileRecord | null {
  if (typeof projectPathOrHash !== 'string' || !projectPathOrHash.trim()) return null;

  const target = projectPathOrHash.trim();
  const pHash = target.includes('/') || target.includes('\\') || fs.existsSync(target) ? computeProjectHash(target) : target;

  const conn = getDb(dbPath);
  try {
    initMemoryTables(conn);
    let row = conn.prepare('SELECT * FROM projects WHERE project_hash = ? OR project_path = ?').get(pHash, target);
    if (row && (row.framework === 'Unknown' || row.styling === 'Standard CSS')) {
      const probeKey = `${String(row.project_hash || pHash)}::${String(row.updated_at || '')}`;
      const lastProbed = _STACK_PROBE_CACHE.get(probeKey) || 0;
      if (Date.now() - lastProbed > STACK_PROBE_TTL_MS) {
        _STACK_PROBE_CACHE.set(probeKey, Date.now());
        row = _refreshSingleProjectRow(conn, row) || row;
      }
    }
    return row ? _parseProjectRow(row) : null;
  } finally {
    conn.close();
  }
}

function listProjects(limit: number | string = 50, dbPath: DbOrPath = null): ProjectProfileRecord[] {
  let effLimit = typeof limit === 'number' ? limit : Number(limit) || 50;
  let effDbPath = dbPath;
  if (typeof limit === 'string' && (limit.includes('/') || limit.includes('\\') || limit.endsWith('.db'))) {
    effDbPath = limit;
    effLimit = 50;
  }
  const conn = getDb(effDbPath);
  try {
    initMemoryTables(conn);
    const rows = conn.prepare('SELECT * FROM projects ORDER BY updated_at DESC LIMIT ?').all(effLimit);
    return rows.map(_parseProjectRow);
  } finally {
    conn.close();
  }
}

function _deleteProjectAssociatedMemories(conn: Database, pHash: string): void {
  conn.prepare('DELETE FROM persona_memories WHERE project_hash = ?').run(pHash);
  try {
    conn.prepare(`
      DELETE FROM memory_relations
      WHERE project_hash = ?
         OR source_memory_id NOT IN (SELECT id FROM persona_memories)
         OR target_memory_id NOT IN (SELECT id FROM persona_memories)
    `).run(pHash);
  } catch { /* memory_relations may not exist on pre-v8 DB */ }
}

function deleteProject(projectPathOrHash: string, deleteAssociatedMemories = true, dbPath: DbOrPath = null): boolean {
  if (typeof projectPathOrHash !== 'string' || !projectPathOrHash.trim()) return false;
  const target = projectPathOrHash.trim();
  const pHash = target.includes('/') || target.includes('\\') || fs.existsSync(target) ? computeProjectHash(target) : target;

  const conn = getDb(dbPath);
  try {
    initMemoryTables(conn);
    const tx = conn.transaction(() => {
      const res = conn.prepare('DELETE FROM projects WHERE project_hash = ? OR project_path = ?').run(pHash, target);
      if (deleteAssociatedMemories) _deleteProjectAssociatedMemories(conn, pHash);
      return res.changes > 0;
    });
    return tx();
  } finally {
    conn.close();
  }
}

function _deleteAssociatedMemories(conn: Database, options: PruneProjectsOptions): void {
  if (options.deleteAssociatedMemories === false) return;
  if (options.keepCurrent && options.currentHash) {
    conn.prepare("DELETE FROM persona_memories WHERE project_hash != ? AND project_hash != ''").run(options.currentHash);
  } else {
    conn.prepare("DELETE FROM persona_memories WHERE project_hash IS NOT NULL AND project_hash != ''").run();
  }
  try {
    conn.prepare(`
      DELETE FROM memory_relations
      WHERE source_memory_id NOT IN (SELECT id FROM persona_memories)
         OR target_memory_id NOT IN (SELECT id FROM persona_memories)
    `).run();
  } catch { /* memory_relations may not exist on pre-v8 DB */ }
}

function pruneAllProjects(options: PruneProjectsOptions = {}, dbPath: DbOrPath = null): { deleted: number } {
  const conn = getDb(dbPath);
  try {
    initMemoryTables(conn);
    let sql = 'DELETE FROM projects WHERE 1=1';
    const params: string[] = [];
    if (options.keepCurrent && options.currentHash) {
      sql += ' AND project_hash != ?';
      params.push(options.currentHash);
    }
    const tx = conn.transaction(() => {
      const res = conn.prepare(sql).run(...params);
      _deleteAssociatedMemories(conn, options);
      return { deleted: Number(res.changes || 0) };
    });
    return tx();
  } finally {
    conn.close();
  }
}

function _refreshSingleProject(row: Record<string, unknown>, stmt: Statement, now: string, onlyStale: boolean): RefreshOutcome {
  const projectPath = typeof row.project_path === 'string' ? row.project_path : '';
  const projectHash = String(row.project_hash || '');
  const rowFramework = String(row.framework || 'Unknown');
  const rowStyling = String(row.styling || 'Standard CSS');
  if (!projectPath || !fs.existsSync(projectPath)) {
    return { skipped: { project_hash: projectHash, reason: 'path_missing' } };
  }
  if (onlyStale && rowFramework !== 'Unknown' && rowStyling !== 'Standard CSS') {
    return { skipped: { project_hash: projectHash, reason: 'already_detected' } };
  }
  const detected = detectProjectStack(projectPath);
  const framework = detected.framework === 'Unknown' ? rowFramework : detected.framework;
  const styling = detected.styling === 'Standard CSS' ? rowStyling : detected.styling;
  if (framework === rowFramework && styling === rowStyling) {
    return { skipped: { project_hash: projectHash, reason: 'no_change' } };
  }
  stmt.run(framework, styling, detected.package_manager, detected.project_name || null, now, projectHash);
  return { updated: { project_hash: projectHash, framework, styling } };
}

function _applyProjectRefresh(
  stmt: Statement,
  rows: Record<string, unknown>[],
  opts: { now: string; onlyStale: boolean },
  updated: Array<{ project_hash: string; framework: string; styling: string }>,
  skipped: Array<{ project_hash: string; reason: string }>
): void {
  const { now, onlyStale } = opts;
  for (const row of rows) {
    const res = _refreshSingleProject(row, stmt, now, onlyStale);
    if (res.updated) updated.push(res.updated);
    else if (res.skipped) skipped.push(res.skipped);
  }
}

function refreshProjectStacks(
  options: { onlyStale?: boolean } = {},
  dbPath: DbOrPath = null
): { updated: number; skipped: number; details: Array<{ project_hash: string; framework: string; styling: string }> } {
  const onlyStale = options.onlyStale !== false;
  const conn = getDb(dbPath);
  try {
    initMemoryTables(conn);
    const rows = conn.prepare('SELECT project_hash, project_path, framework, styling FROM projects').all();
    const now = new Date().toISOString();
    const updated: Array<{ project_hash: string; framework: string; styling: string }> = [];
    const skipped: Array<{ project_hash: string; reason: string }> = [];
    const stmt = conn.prepare('UPDATE projects SET framework = ?, styling = ?, package_manager = ?, project_name = ?, updated_at = ? WHERE project_hash = ?');
    const tx = conn.transaction(() => _applyProjectRefresh(stmt, rows, { now, onlyStale }, updated, skipped));
    tx();
    return { updated: updated.length, skipped: skipped.length, details: updated };
  } finally {
    conn.close();
  }
}

export = {
  get DB_PATH(): string {
    return getDefaultDbPath();
  },
  set DB_PATH(val: string) {
    overriddenDbPath = val;
  },
  getDefaultDbPath,
  getDb,
  computeProjectHash,
  detectProjectStack,
  initMemoryTables,
  saveOrUpdateProject,
  getProjectProfile,
  listProjects,
  deleteProject,
  pruneAllProjects,
  refreshProjectStacks
};
