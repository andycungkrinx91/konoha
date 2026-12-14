'use strict';

import crypto = require('crypto');
import fs = require('fs');
import path = require('path');
import os = require('os');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadKernel, loadKernelSwallow } from './workspace_bridge.js';

const swallow = loadKernelSwallow();

function getDb() {
  const k = loadKernel();
  return k.dbFacade || (k.loadDbFacade ? k.loadDbFacade() : null);
}

function getRuntimeState() {
  const k = loadKernel();
  if (k.runtimeState) return k.runtimeState;
  return {
    getWorkspaceRoot: (_dir?: string) => process.env.KONOHA_WORKSPACE || process.cwd(),
    isIdeInstallationDir: (_dir: string) => false
  };
}

function sanitizeFts5Query(keyword: string, options?: { exactPhraseBoost?: boolean }): string {
  const db = getDb();
  return db && typeof db.sanitizeFts5Query === 'function' ? db.sanitizeFts5Query(keyword, options) : keyword;
}

function getWorkspaceRoot(dir?: string): string {
  const rs = getRuntimeState();
  return (typeof rs.getWorkspaceRoot === 'function' ? rs.getWorkspaceRoot(dir) : null) || process.env.KONOHA_WORKSPACE || process.cwd();
}

function isIdeInstallationDir(dir: string): boolean {
  const rs = getRuntimeState();
  return typeof rs.isIdeInstallationDir === 'function' ? rs.isIdeInstallationDir(dir) : false;
}
const { isCanonicalSkill, isEmbeddedReference } = require('./canonical_skills.js');

type MigrateMod = typeof import('./migrate.js');

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const _WORKSPACE_SYNC_CACHE = new Map<string, string>();
const _SKILL_MD_EXCLUDES = new Set(['skill.md', 'readme.md', 'license.md', 'changelog.md']);

const PROJECT_SKILL_SUBDIRS: ReadonlyArray<readonly string[]> = [
  ['.agents', 'skills'], ['.agents', 'dev-skills'], ['.agent', 'skills'], ['skills'], ['.skills'],
  ['.cursor', 'skills'], ['.gemini', 'skills'], ['.gemini', 'antigravity-cli', 'skills'],
  ['.gemini', 'antigravity-ide', 'skills'],
  ['.commandcode', 'skills'], ['.claude', 'skills'], ['.codex', 'skills'],
  ['.omp', 'agent', 'skills'], ['.omp', 'skills'], ['.pi', 'agent', 'skills'], ['.pi', 'skills'],
  ['.config', 'opencode', 'skills'], ['.opencode', 'skills'], ['docs', 'skills']
];

function _normCase(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function _resolveNormDir(dirPath: string): string {
  let resolved = path.resolve(dirPath);
  try { resolved = fs.realpathSync(dirPath); } catch (err) { swallow(err, 'project_skill_indexer#resolveNormDir'); }
  const clean = resolved.replace(/[\\/]+$/, '');
  return (process.platform === 'win32' ? clean.toLowerCase() : clean) + path.sep;
}

function _isGlobalSkillMirrorLink(entryPath: string): boolean {
  try {
    if (!fs.lstatSync(entryPath).isSymbolicLink()) return false;
    const realTarget = fs.realpathSync(entryPath);
    const currentHome = process.env.HOME || process.env.USERPROFILE || HOME;
    const globalRoots = [
      path.join(currentHome, '.agents', 'skills'),
      path.join(currentHome, '.claude', 'skills'),
      path.join(currentHome, '.gemini', 'skills'),
      path.join(currentHome, '.codex', 'skills'),
      path.join(currentHome, '.pi', 'skills'),
      path.join(currentHome, '.config', 'opencode', 'skills'),
      path.join(currentHome, '.konoha')
    ];
    const targetNorm = (process.platform === 'win32' ? realTarget.toLowerCase() : realTarget) + path.sep;
    return globalRoots.some((root) => targetNorm.startsWith(_resolveNormDir(root)));
  } catch (err) {
    swallow(err, 'project_skill_indexer#isGlobalSkillMirrorLink');
    return false;
  }
}

function _checkSkillEntry(skillsDir: string, entry: string): string | null {
  if (isEmbeddedReference(entry) && !isCanonicalSkill(entry)) return null;
  const full = path.join(skillsDir, entry);
  if (_isGlobalSkillMirrorLink(full)) return null;
  if (!fs.statSync(full).isDirectory()) return null;
  const skillMd = path.join(full, 'SKILL.md');
  return (fs.existsSync(skillMd) && fs.statSync(skillMd).isFile()) ? entry : null;
}

function autoDetectSkills(skillsDir: string): string[] {
  if (!fs.existsSync(skillsDir) || !fs.statSync(skillsDir).isDirectory()) return [];
  const results: string[] = [];
  try {
    for (const entry of fs.readdirSync(skillsDir)) {
      const detected = _checkSkillEntry(skillsDir, entry);
      if (detected) results.push(detected);
    }
  } catch (err) { swallow(err, 'project_skill_indexer#autoDetectSkills'); }
  return results;
}

function _openProjectSkillsConn(): Database | null {
  try {
    const db = getDb() as {
      acquirePooledConnection?: (dbPath?: string | null, loadVector?: boolean) => Database;
      getDb: (dbPath?: string | null, loadVector?: boolean) => Database;
    } | null;
    if (!db) return null;
    const conn = typeof db.acquirePooledConnection === 'function'
      ? db.acquirePooledConnection(null, false)
      : db.getDb(null, false);
    const hasSkills = conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='skills'").get();
    if (!hasSkills) {
      const migrateModule = require('./migrate.js') as MigrateMod & { setupDb?: (conn: Database) => Database };
      if (typeof migrateModule.setupDb === 'function') migrateModule.setupDb(conn);
    }
    return conn;
  } catch (err) {
    process.stderr.write(`[mcp konoha] Warning: failed to open project skills DB: ${(err as Error).message}\n`);
    return null;
  }
}

function _isDuplicateWorkspaceSkill(
  conn: Database | null,
  normWsPrefix: string,
  skillName: string,
  cdir: string,
  seenHashes: Map<string, Set<string>>
): boolean {
  const skillMd = path.join(cdir, skillName, 'SKILL.md');
  if (!fs.existsSync(skillMd)) return false;
  let contentHash = '';
  try {
    contentHash = crypto.createHash('sha256').update(fs.readFileSync(skillMd, 'utf8'), 'utf8').digest('hex').slice(0, 16);
  } catch (err) {
    swallow(err, 'project_skill_indexer#hashSkillMd');
    return false;
  }
  const seen = seenHashes.get(skillName) || new Set<string>();
  if (seen.has(contentHash)) return true;
  seen.add(contentHash);
  seenHashes.set(skillName, seen);
  if (!conn) return false;
  try {
    const resolvedMd = _normCase(path.resolve(skillMd));
    const normPrefix = _normCase(normWsPrefix);
    const rows = conn.prepare('SELECT file_path, tags FROM skills WHERE skill_name = ?').all(skillName);
    return rows.some((r) => {
      if (typeof r.file_path !== 'string' || typeof r.tags !== 'string') return false;
      if (!r.tags.includes(`hash:${contentHash}`)) return false;
      const existingPath = _normCase(path.resolve(r.file_path));
      return existingPath !== resolvedMd && existingPath.startsWith(normPrefix) && fs.existsSync(r.file_path);
    });
  } catch (err) {
    swallow(err, 'project_skill_indexer#isDuplicateWorkspaceSkill');
    return false;
  }
}

interface DetectedCandidateDir {
  cdir: string;
  detected: string[];
}

function _appendSkillStatParts(skillDir: string, parts: string[]): void {
  const skillMd = path.join(skillDir, 'SKILL.md');
  const st = fs.statSync(skillMd, { throwIfNoEntry: false });
  if (st && st.isFile()) parts.push(`${skillMd}:${st.mtimeMs}:${st.size}`);

  const refsDir = path.join(skillDir, 'references');
  const refsStat = fs.statSync(refsDir, { throwIfNoEntry: false });
  if (refsStat && refsStat.isDirectory()) {
    for (const file of fs.readdirSync(refsDir).sort()) {
      if (!file.endsWith('.md')) continue;
      const fp = path.join(refsDir, file);
      const fst = fs.statSync(fp, { throwIfNoEntry: false });
      if (fst && fst.isFile()) parts.push(`${fp}:${fst.mtimeMs}:${fst.size}`);
    }
  }

  for (const file of fs.readdirSync(skillDir).sort()) {
    if (!file.endsWith('.md') || _SKILL_MD_EXCLUDES.has(file.toLowerCase())) continue;
    const fp = path.join(skillDir, file);
    const fst = fs.statSync(fp, { throwIfNoEntry: false });
    if (fst && fst.isFile()) parts.push(`${fp}:${fst.mtimeMs}:${fst.size}`);
  }
}

function _scanWorkspaceSkillFingerprint(
  candidateSubdirs: string[],
  resolvedWs: string
): { candidateDirs: DetectedCandidateDir[]; skillCount: number; fingerprint: string } {
  const candidateDirs: DetectedCandidateDir[] = [];
  const parts: string[] = [resolvedWs];
  let skillCount = 0;

  for (const cdir of candidateSubdirs) {
    const dirStat = fs.statSync(cdir, { throwIfNoEntry: false });
    if (!dirStat || !dirStat.isDirectory()) continue;
    parts.push(`dir:${cdir}:${dirStat.mtimeMs}:${dirStat.size}`);
    const detected = autoDetectSkills(cdir).sort();
    if (detected.length === 0) continue;
    candidateDirs.push({ cdir, detected });
    skillCount += detected.length;
    for (const skillName of detected) {
      _appendSkillStatParts(path.join(cdir, skillName), parts);
    }
  }

  const fingerprint = crypto.createHash('sha256').update(parts.join('\n'), 'utf8').digest('hex');
  return { candidateDirs, skillCount, fingerprint };
}

function _getDbFileStamp(dbPath: string | null | undefined): string {
  if (!dbPath || dbPath === ':memory:') return String(dbPath || '');
  const st = fs.statSync(dbPath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return `${dbPath}:missing`;
  return `${path.resolve(dbPath)}:${st.dev}:${st.ino}`;
}

function _getWorkspaceStampId(resolvedWs: string): string {
  const hash = crypto.createHash('sha256').update(resolvedWs, 'utf8').digest('hex').slice(0, 24);
  return `proj_skills_sync:${hash}`;
}

function _getProjectHashForWs(resolvedWs: string): string {
  let canonical = resolvedWs;
  try {
    if (fs.existsSync(canonical)) canonical = fs.realpathSync(canonical);
  } catch (err) { swallow(err, 'project_skill_indexer#getProjectHashForWs'); }
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 12);
}

function _hasAnyProjectSkillRows(conn: Database, ws: string): boolean {
  const wsHash = _getProjectHashForWs(path.resolve(ws));
  const byHash = conn.prepare("SELECT 1 FROM skills WHERE tags LIKE '%scope:project%' AND tags LIKE ? LIMIT 1").get(`%project_hash:${wsHash}%`);
  if (byHash) return true;
  const normWs = _normCase(path.resolve(ws) + path.sep);
  const rows = conn.prepare("SELECT file_path FROM skills WHERE file_path IS NOT NULL AND tags LIKE '%scope:project%'").all() as Array<{ file_path?: unknown }>;
  return rows.some((r) => typeof r.file_path === 'string' && _normCase(path.resolve(r.file_path)).startsWith(normWs));
}

function _isDbWorkspaceStampCurrent(
  conn: Database,
  resolvedWs: string,
  fingerprint: string,
  skillCount: number
): boolean {
  try {
    const hasMigrations = conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
    if (!hasMigrations) return false;
    const row = conn.prepare('SELECT checksum_sha256 FROM schema_migrations WHERE migration_id = ?').get(_getWorkspaceStampId(resolvedWs)) as { checksum_sha256?: unknown } | undefined;
    if (!row || row.checksum_sha256 !== fingerprint) return false;
    if (skillCount === 0) return !_hasAnyProjectSkillRows(conn, resolvedWs);
    return _hasAnyProjectSkillRows(conn, resolvedWs);
  } catch (err) {
    swallow(err, 'project_skill_indexer#isDbWorkspaceStampCurrent');
    return false;
  }
}

function _recordDbWorkspaceStamp(conn: Database, resolvedWs: string, fingerprint: string): void {
  try {
    const hasMigrations = conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
    if (!hasMigrations) return;
    conn.prepare(
      'INSERT OR REPLACE INTO schema_migrations (migration_id, checksum_sha256, applied_at, execution_ms) VALUES (?, ?, ?, ?)'
    ).run(_getWorkspaceStampId(resolvedWs), fingerprint, new Date().toISOString(), 0);
  } catch (err) { swallow(err, 'project_skill_indexer#recordDbWorkspaceStamp'); }
}

function _migrateSingleCandidateDir(
  entry: DetectedCandidateDir,
  migratedSkills: string[],
  conn: Database,
  normWsPrefix: string,
  seenHashes: Map<string, Set<string>>,
  migrateModule: MigrateMod
): void {
  for (const skillName of entry.detected) {
    if (_isDuplicateWorkspaceSkill(conn, normWsPrefix, skillName, entry.cdir, seenHashes)) continue;
    const cnt = migrateModule.migrateSingleSkill(skillName, entry.cdir, conn);
    if (cnt > 0) {
      migratedSkills.push(`${skillName} (${entry.cdir})`);
      process.stderr.write(`[mcp konoha] Auto-migrated project skill '${skillName}' from ${entry.cdir} into konoha.db\n`);
    }
  }
}

function _deleteSkillAndChunks(conn: Database, skillName: string): void {
  try { conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(skillName); } catch (err) { swallow(err, 'project_skill_indexer#deleteSkillChunks'); }
  conn.prepare('DELETE FROM skills WHERE name = ?').run(skillName);
}

function _pruneDeletedProjectSkillRows(conn: Database, ws: string): void {
  if (!conn || !ws) return;
  try {
    const normWs = _normCase(path.resolve(ws) + path.sep);
    const rows = conn.prepare("SELECT name, file_path, tags FROM skills WHERE file_path IS NOT NULL AND tags LIKE '%scope:project%'").all();
    for (const r of rows) {
      if (!r.file_path || typeof r.file_path !== 'string') continue;
      const resolvedFp = path.resolve(r.file_path);
      if (_normCase(resolvedFp).startsWith(normWs) && !fs.existsSync(resolvedFp)) {
        _deleteSkillAndChunks(conn, String(r.name || ''));
      }
    }
  } catch (err) { swallow(err, 'project_skill_indexer#pruneDeletedProjectSkillRows'); }
}

function _runProjectSkillSyncTransaction(
  conn: Database,
  ws: string,
  resolvedWs: string,
  scan: { candidateDirs: DetectedCandidateDir[]; fingerprint: string },
  migratedSkills: string[]
): void {
  const normWsPrefix = resolvedWs + path.sep;
  const seenHashes = new Map<string, Set<string>>();
  const migrateModule = scan.candidateDirs.length > 0 ? (require('./migrate.js') as MigrateMod) : null;

  const runSyncTx = conn.transaction(() => {
    if (migrateModule) {
      for (const entry of scan.candidateDirs) {
        _migrateSingleCandidateDir(entry, migratedSkills, conn, normWsPrefix, seenHashes, migrateModule);
      }
    }
    _pruneDeletedProjectSkillRows(conn, ws);
    _recordDbWorkspaceStamp(conn, resolvedWs, scan.fingerprint);
  });
  runSyncTx();
}

function autoMigrateProjectSkills(workspaceRoot: string | null = null): string[] {
  const ws = workspaceRoot || getWorkspaceRoot() || process.env.KONOHA_WORKSPACE || process.env.WORKSPACE_ROOT || process.cwd();
  if (!ws || isIdeInstallationDir(ws)) return [];

  let normWs = path.resolve(ws);
  const currentHome = process.env.HOME || process.env.USERPROFILE || HOME;
  let homeDir = path.resolve(currentHome);
  if (process.platform === 'win32') {
    normWs = normWs.toLowerCase();
    homeDir = homeDir.toLowerCase();
  }
  if (normWs === homeDir || normWs === path.resolve('/') || (process.platform === 'win32' && normWs.length <= 3)) {
    return [];
  }

  const candidateSubdirs = PROJECT_SKILL_SUBDIRS.map((parts) => path.join(ws, ...parts));

  const migratedSkills: string[] = [];
  const resolvedWs = path.resolve(ws);
  const scan = _scanWorkspaceSkillFingerprint(candidateSubdirs, resolvedWs);
  const dbFacade = getDb() as { DB_PATH?: string } | null;
  const activeDbPath = dbFacade && typeof dbFacade.DB_PATH === 'string' ? dbFacade.DB_PATH : '';
  const memKey = `${_normCase(resolvedWs)}::${_normCase(activeDbPath)}`;
  const dbFileStamp = _getDbFileStamp(activeDbPath);
  const cachedMemStamp = `${dbFileStamp}::${scan.fingerprint}`;

  if (_WORKSPACE_SYNC_CACHE.get(memKey) === cachedMemStamp) {
    return migratedSkills;
  }

  if (scan.skillCount === 0 && activeDbPath && activeDbPath !== ':memory:' && !fs.existsSync(activeDbPath)) {
    return migratedSkills;
  }

  const conn = _openProjectSkillsConn();
  if (!conn) return migratedSkills;

  try {
    if (!_isDbWorkspaceStampCurrent(conn, resolvedWs, scan.fingerprint, scan.skillCount)) {
      _runProjectSkillSyncTransaction(conn, ws, resolvedWs, scan, migratedSkills);
    }
    _WORKSPACE_SYNC_CACHE.set(memKey, `${_getDbFileStamp(activeDbPath)}::${scan.fingerprint}`);
  } catch (err) {
    process.stderr.write(`[mcp konoha] Error auto-migrating project skills: ${(err as Error).message}\n`);
  } finally {
    try { conn.close(); } catch (err) { swallow(err, 'project_skill_indexer#closeProjectSkillsConn'); }
  }

  return migratedSkills;
}

function _scoreKeywordRows(
  rows: Record<string, unknown>[],
  keyword: string,
  coreTokens: string[]
): Record<string, unknown>[] {
  const k = loadKernel();
  const explicitDiscipline = typeof k.queryExplicitlyTargetsDisciplineSkill === 'function'
    ? k.queryExplicitlyTargetsDisciplineSkill(keyword)
    : false;
  const isDiscipline = typeof k.isSoulBoundDisciplineSkill === 'function'
    ? k.isSoulBoundDisciplineSkill
    : (n: string) => /^(?:i-have-adhd|antislop(?:-|$))/.test(n.toLowerCase());

  let maxBm25 = 0;
  for (const r of rows) {
    const mag = Math.max(0, -Number(r.rank || 0));
    if (mag > maxBm25) maxBm25 = mag;
  }
  const denom = Math.max(1, coreTokens.length);
  const cleanTokens = String(keyword || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, ' ')
    .split(/[\s-]+/)
    .filter(Boolean);
  const exactSlug = cleanTokens.join('-');
  const exactSpace = cleanTokens.join(' ');
  return rows
    .map((r) => {
      const name = String(r.name || '');
      const skillName = String(r.skill_name || '');
      const nameLower = name.toLowerCase();
      const skillNameLower = skillName.toLowerCase();
      const nameBag = `${nameLower} ${skillNameLower}`;
      const tagsLower = String(r.tags || '').toLowerCase();
      const bodyLower = String(r.content || '').slice(0, 4000).toLowerCase();
      let nameHits = 0;
      let tagHits = 0;
      let covered = 0;
      for (const tok of coreTokens) {
        if (nameBag.includes(tok)) {
          nameHits += 1;
          covered += 1;
        } else if (tagsLower.includes(tok)) {
          tagHits += 1;
          covered += 1;
        } else if (bodyLower.includes(tok)) {
          covered += 1;
        }
      }
      let exactBoost = 0;
      if (exactSlug) {
        if (nameLower === exactSlug || nameLower === exactSpace || skillNameLower === exactSlug || skillNameLower === exactSpace) {
          exactBoost = 2.5;
        } else if (
          nameLower.startsWith(exactSlug) || nameLower.startsWith(exactSpace)
          || skillNameLower.startsWith(exactSlug) || skillNameLower.startsWith(exactSpace)
          || nameLower.includes(exactSlug) || nameLower.includes(exactSpace)
          || skillNameLower.includes(exactSlug) || skillNameLower.includes(exactSpace)
        ) {
          exactBoost = 1.2;
        }
      }
      const bm25Norm = maxBm25 > 0 ? Math.max(0, -Number(r.rank || 0)) / maxBm25 : 0;
      let score = (covered / denom) * 2.2 + (nameHits / denom) * 1.8 + (tagHits / denom) * 0.6 + bm25Norm * 1.0 + exactBoost;
      if (isDiscipline(name) && !explicitDiscipline) score *= 0.15;
      return { ...r, score: Number(score.toFixed(4)) };
    })
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
}

function querySkillsByKeyword(conn: Database, keyword: string, limit = 50): Record<string, unknown>[] {
  let rows: Record<string, unknown>[] = [];
  const db = getDb();
  const k = loadKernel();
  const cleanQ = String(keyword || '').replace(/[^\p{L}\p{N}_\s-]/gu, ' ').trim();
  const coreTokens = typeof k.extractCoreQueryTokens === 'function'
    ? k.extractCoreQueryTokens(cleanQ)
    : cleanQ.toLowerCase().split(/\s+/).filter((t) => t.length > 1);

  if (!db || !db.hasFts5Support || db.hasFts5Support(conn)) {
    const tokenSet = typeof k.extractTokenSet === 'function' ? k.extractTokenSet(cleanQ) : new Set(coreTokens);
    const baseTerms = Array.from(tokenSet).map((t) => `"${t}"*`);
    const phraseExpr = coreTokens.length >= 2 ? sanitizeFts5Query(cleanQ, { exactPhraseBoost: true }) : '';
    let ftsQuery = '';
    if (phraseExpr && phraseExpr.startsWith('"')) {
      const phrasePrefix = phraseExpr.split(' OR ')[0];
      ftsQuery = [phrasePrefix, ...baseTerms.filter((t) => t !== phrasePrefix)].join(' OR ');
    } else if (baseTerms.length > 0) {
      ftsQuery = baseTerms.join(' OR ');
    } else {
      ftsQuery = sanitizeFts5Query(keyword);
    }
    if (ftsQuery) {
      try {
        rows = conn.prepare(`
          SELECT s.name, s.skill_name, s.type, s.tags,
                 s.content, s.byte_size, s.line_count, s.file_path,
                 bm25(skills_fts, 10.0, 5.0, 8.0, 1.0) AS rank
          FROM skills_fts
          JOIN skills s ON skills_fts.rowid = s.rowid
          WHERE skills_fts MATCH ?
          ORDER BY rank ASC
          LIMIT ?
        `).all(ftsQuery, Math.max(limit * 2, 50));
      } catch (e) {
        process.stderr.write(`  [Warning] FTS5 search query failed: ${(e as Error).message}. Falling back to LIKE search.\n`);
        rows = [];
      }
    }
  }

  if (!rows || rows.length === 0) {
    if (coreTokens.length <= 1) {
      const words = keyword.replace(/[^\w\s-]/g, ' ').trim().split(/\s+/).filter(Boolean);
      const likeKeyword = '%' + words.join('%') + '%';
      rows = conn.prepare(`
        SELECT name, skill_name, type, tags,
               content, byte_size, line_count, file_path,
               0 AS rank
        FROM skills
        WHERE tags LIKE ? OR name LIKE ? OR skill_name LIKE ?
        ORDER BY CASE WHEN LOWER(name) = ? THEN 0 ELSE 1 END, byte_size ASC
        LIMIT ?
      `).all(likeKeyword, likeKeyword, likeKeyword, cleanQ.toLowerCase(), limit);
    } else {
      const tokens = coreTokens.slice(0, 6);
      const whereParts = tokens.map(
        () => "(LOWER(name) LIKE ? OR LOWER(skill_name) LIKE ? OR LOWER(tags) LIKE ? OR LOWER(COALESCE(content, '')) LIKE ?)"
      );
      const params: unknown[] = [];
      for (const tok of tokens) {
        const lk = `%${tok}%`;
        params.push(lk, lk, lk, lk);
      }
      rows = conn.prepare(`
        SELECT name, skill_name, type, tags,
               content, byte_size, line_count, file_path,
               0 AS rank
        FROM skills
        WHERE ${whereParts.join(' OR ')}
        LIMIT ?
      `).all(...params, Math.max(limit * 2, 50));
    }
  }

  if (!rows || rows.length === 0) return [];
  if (coreTokens.length === 0) return rows.slice(0, limit);
  return _scoreKeywordRows(rows, keyword, coreTokens).slice(0, limit);
}

export {
  PROJECT_SKILL_SUBDIRS,
  autoDetectSkills,
  autoMigrateProjectSkills,
  querySkillsByKeyword
};
