'use strict';

import crypto = require('crypto');
import fs = require('fs');
import path = require('path');
import os = require('os');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadKernel } from './workspace_bridge.js';

function getDb() {
  const k = loadKernel();
  return k.dbFacade || (k.loadDbFacade ? k.loadDbFacade() : null);
}

function getRuntimeState() {
  const k = loadKernel();
  if (k.runtimeState) return k.runtimeState;
  const direct = require('./workspace_bridge.js').loadOptionalHostModule('runtime_state');
  if (direct) return direct;
  return {
    getWorkspaceRoot: (_dir?: string) => process.env.KONOHA_WORKSPACE || process.cwd(),
    isIdeInstallationDir: (_dir: string) => false
  };
}

function sanitizeFts5Query(keyword: string): string {
  const db = getDb();
  return db && typeof db.sanitizeFts5Query === 'function' ? db.sanitizeFts5Query(keyword) : keyword;
}

function getWorkspaceRoot(dir?: string): string {
  const rs = getRuntimeState();
  return typeof rs.getWorkspaceRoot === 'function' ? rs.getWorkspaceRoot(dir) : (process.env.KONOHA_WORKSPACE || process.cwd());
}

function isIdeInstallationDir(dir: string): boolean {
  const rs = getRuntimeState();
  return typeof rs.isIdeInstallationDir === 'function' ? rs.isIdeInstallationDir(dir) : false;
}
const { isCanonicalSkill, isEmbeddedReference } = require('./canonical_skills.js');

type MigrateMod = typeof import('./migrate.js');

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const _PROJECT_SKILLS_CACHE: Record<string, string> = {};

function _resolveNormDir(dirPath: string): string {
  let resolved = path.resolve(dirPath);
  try { resolved = fs.realpathSync(dirPath); } catch { /* path may not exist yet */ }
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
  } catch {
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
  } catch (_) { /* ignore */ }
  return results;
}

function _openProjectSkillsConn(): Database | null {
  try {
    const db = getDb();
    if (!db) return null;
    const conn = db.getDb();
    const hasSkills = conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='skills'").get();
    if (!hasSkills) {
      const migrateModule = require('./migrate.js') as MigrateMod & { setupDb?: (conn: Database) => Database };
      if (typeof migrateModule.setupDb === 'function') migrateModule.setupDb(conn);
    }
    return conn;
  } catch {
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
  } catch {
    return false;
  }
  const seen = seenHashes.get(skillName) || new Set<string>();
  if (seen.has(contentHash)) return true;
  seen.add(contentHash);
  seenHashes.set(skillName, seen);
  if (!conn) return false;
  try {
    const resolvedMd = path.resolve(skillMd);
    const rows = conn.prepare('SELECT file_path, tags FROM skills WHERE skill_name = ?').all(skillName);
    return rows.some((r) => {
      if (typeof r.file_path !== 'string' || typeof r.tags !== 'string') return false;
      if (!r.tags.includes(`hash:${contentHash}`)) return false;
      const existingPath = path.resolve(r.file_path);
      return existingPath !== resolvedMd && existingPath.startsWith(normWsPrefix) && fs.existsSync(existingPath);
    });
  } catch {
    return false;
  }
}

function _migrateSingleCandidateDir(
  cdir: string,
  migratedSkills: string[],
  conn: Database | null,
  normWsPrefix: string,
  seenHashes: Map<string, Set<string>>
): void {
  if (!fs.existsSync(cdir) || !fs.statSync(cdir).isDirectory()) return;
  try {
    const st = fs.statSync(cdir);
    const cacheKey = `${cdir}:${st.mtimeMs}:${st.size}`;
    if (_PROJECT_SKILLS_CACHE[cdir] === cacheKey) return;

    const detected = autoDetectSkills(cdir);
    _PROJECT_SKILLS_CACHE[cdir] = cacheKey;
    if (!detected || detected.length === 0) return;

    const migrateModule = require('./migrate.js') as MigrateMod;
    for (const skillName of detected) {
      if (_isDuplicateWorkspaceSkill(conn, normWsPrefix, skillName, cdir, seenHashes)) continue;
      const cnt = migrateModule.migrateSingleSkill(skillName, cdir, conn);
      if (cnt > 0) {
        migratedSkills.push(`${skillName} (${cdir})`);
        process.stderr.write(`[mcp konoha] Auto-migrated project skill '${skillName}' from ${cdir} into konoha.db\n`);
      }
    }
  } catch (e) {
    process.stderr.write(`[mcp konoha] Error auto-migrating project skills from ${cdir}: ${(e as Error).message}\n`);
  }
}

function _deleteSkillAndChunks(conn: Database, skillName: string): void {
  try { conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(skillName); } catch (_) { /* ignore */ }
  conn.prepare('DELETE FROM skills WHERE name = ?').run(skillName);
}

function _pruneDeletedProjectSkillRows(conn: Database, ws: string): void {
  if (!conn || !ws) return;
  try {
    const normWs = path.resolve(ws) + path.sep;
    const rows = conn.prepare("SELECT name, file_path, tags FROM skills WHERE file_path IS NOT NULL AND tags LIKE '%scope:project%'").all();
    for (const r of rows) {
      if (!r.file_path || typeof r.file_path !== 'string') continue;
      const resolvedFp = path.resolve(r.file_path);
      if (resolvedFp.startsWith(normWs) && !fs.existsSync(resolvedFp)) {
        _deleteSkillAndChunks(conn, String(r.name || ''));
      }
    }
  } catch (_) { /* best-effort */ }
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

  const candidateSubdirs = [
    path.join(ws, '.agents', 'skills'),
    path.join(ws, '.agent', 'skills'),
    path.join(ws, 'skills'),
    path.join(ws, '.skills'),
    path.join(ws, '.cursor', 'skills'),
    path.join(ws, '.gemini', 'skills'),
    path.join(ws, '.gemini', 'antigravity-cli', 'skills'),
    path.join(ws, '.gemini', 'antigravity-ide', 'skills'),
    path.join(ws, '.commandcode', 'skills'),
    path.join(ws, '.claude', 'skills'),
    path.join(ws, '.codex', 'skills'),
    path.join(ws, '.omp', 'agent', 'skills'),
    path.join(ws, '.omp', 'skills'),
    path.join(ws, '.pi', 'agent', 'skills'),
    path.join(ws, '.pi', 'skills'),
    path.join(ws, '.config', 'opencode', 'skills'),
    path.join(ws, '.opencode', 'skills'),
    path.join(ws, 'docs', 'skills')
  ];

  const migratedSkills: string[] = [];
  const normWsPrefix = path.resolve(ws) + path.sep;
  const seenHashes = new Map<string, Set<string>>();
  const conn = _openProjectSkillsConn();
  try {
    for (const cdir of candidateSubdirs) _migrateSingleCandidateDir(cdir, migratedSkills, conn, normWsPrefix, seenHashes);
    if (conn) _pruneDeletedProjectSkillRows(conn, ws);
  } catch (_) { /* best-effort */ } finally {
    try { if (conn) conn.close(); } catch (_) { /* ignore */ }
  }

  return migratedSkills;
}

function querySkillsByKeyword(conn: Database, keyword: string, limit = 50): Record<string, unknown>[] {
  let rows: Record<string, unknown>[] = [];
  const db = getDb();
  if (!db || !db.hasFts5Support || db.hasFts5Support(conn)) {
    const sanitizedKeyword = sanitizeFts5Query(keyword);
    try {
      rows = conn.prepare(`
        SELECT s.name, s.skill_name, s.type, s.tags,
               s.content, s.byte_size, s.line_count, s.file_path,
               bm25(skills_fts, 10.0, 5.0, 8.0, 1.0) AS rank
        FROM skills_fts
        JOIN skills s ON skills_fts.rowid = s.rowid
        WHERE skills_fts MATCH ?
        ORDER BY rank
        LIMIT ?
      `).all(sanitizedKeyword, limit);
    } catch (e) {
      process.stderr.write(`  [Warning] FTS5 search query failed: ${(e as Error).message}. Falling back to LIKE search.\n`);
      rows = [];
    }
  }

  if (!rows || rows.length === 0) {
    const words = keyword.replace(/[^\w\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
    const likeKeyword = '%' + words.join('%') + '%';
    rows = conn.prepare(`
      SELECT name, skill_name, type, tags,
             content, byte_size, line_count, file_path,
             0 AS rank
      FROM skills
      WHERE tags LIKE ? OR name LIKE ? OR skill_name LIKE ?
      ORDER BY byte_size ASC
      LIMIT ?
    `).all(likeKeyword, likeKeyword, likeKeyword, limit);
  }
  return rows || [];
}

export {
  autoDetectSkills,
  autoMigrateProjectSkills,
  querySkillsByKeyword
};
