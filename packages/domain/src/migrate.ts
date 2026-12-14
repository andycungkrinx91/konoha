#!/usr/bin/env node
/**
 * Skills Migration Engine (v1.1.0 — Enhanced Token Optimization)
 * Pure Node.js replacement for migrate.py using the node:sqlite driver and yaml_utils.
 * Migrates skill content from ~/.agents/skills/ into SQLite FTS5 database.
 */

'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import crypto = require('crypto');
import migrateReferences = require('./migrate_references.js');
import migrateHelpers = require('./migrate_helpers.js');
import canonicalSkills = require('./canonical_skills.js');
import soulSeeds = require('./soul_seeds.js');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadDeployUtils } from './host_bridges.js';
import { resolveDomainRepoRoot } from './repo_root.js';
import { loadKernel, loadPrimitives } from './workspace_bridge.js';

const { dbFacade: db, loadConfigAccess, vectorSearch, embedDiagnostics, swallow, dbRecovery } = loadKernel();
const { FIXED_MIGRATE_TIMEOUT_SECONDS, formatOperationTimeoutHandling } = loadPrimitives();
const configAccess = loadConfigAccess();

type VectorSearchMod = typeof vectorSearch;
type CyberPackMod = typeof import('./cyber_pack.js');
type DbOrPath = string | Database | null;

interface MigrationOptions {
  skillsDir?: string | null;
  skillsDirs?: string[] | null;
  dbPath?: string | null;
  clean?: boolean;
  pruneDeleted?: boolean;
  skills?: string[] | null;
  skillsOnly?: boolean;
  skipEmbeddings?: boolean;
  rebuildEmbeddings?: boolean;
  requireSkill?: string[] | null;
  timeBudgetSeconds?: number | null;
  onProgress?: ((event: Record<string, unknown>) => void) | null;
  logSink?: ((msg: string) => void) | null;
}

let DB_PATH = db.DB_PATH;
let SKILLS_DIR = path.normalize(path.join(os.homedir(), '.agents', 'skills'));
const CUSTOM_SKILLS = Array.from(canonicalSkills.CANONICAL_SKILL_NAMES);
let _logSink: ((msg: string) => void) | null = null;
const isCliEntrypoint = require.main === module
  || Boolean(
    require.main
    && /[\\/]migrate\.js$/.test(require.main.filename)
    && !/[\\/]commands[\\/]migrate\.js$/.test(require.main.filename)
  );

function _formatLogArgs(args: unknown[]): string {
  return args.map((a) => (typeof a === 'object' && a !== null ? JSON.stringify(a) : String(a))).join(' ');
}

function log(...args: unknown[]): void {
  if (_logSink) {
    _logSink(_formatLogArgs(args));
    return;
  }
  const msg = _formatLogArgs(args);
  if (process.env.ACTIVE_CLIENT || process.env.KONOHA_CLIENT || !isCliEntrypoint) {
    process.stderr.write(`${msg}\n`);
  } else {
    console.log(...args);
  }
}

function seedAgents(conn: Database): unknown {
  return migrateHelpers.seedAgents(conn, log);
}

type CodedDbError = Error & { code?: string; dbPath?: string; reason?: string; recoveryHint?: string };

function _buildSqlNotADbError(targetPath: string, reason: string, recoveryHint: string): CodedDbError {
  const err = new Error(`${reason}\n${recoveryHint}`) as CodedDbError;
  err.code = 'SQLITE_NOTADB';
  err.dbPath = targetPath;
  err.reason = reason;
  err.recoveryHint = recoveryHint;
  return err;
}

function _openAndSeedDb(targetPath: string): Database {
  const conn = db.getConnection(targetPath, false);
  db.setupSchema(conn);
  soulSeeds.seedSoulArchetypes(conn);
  return conn;
}

function setupDb(dbPath: DbOrPath = null): Database {
  if (dbPath && typeof dbPath === 'object' && typeof dbPath.prepare === 'function') {
    db.setupSchema(dbPath);
    soulSeeds.seedSoulArchetypes(dbPath);
    return dbPath;
  }
  const targetPath = typeof dbPath === 'string' ? dbPath : DB_PATH;
  const precheck = dbRecovery.recoverOrDiagnoseCorruptDb(targetPath);
  if (!precheck.ok) throw _buildSqlNotADbError(precheck.dbPath, precheck.reason, precheck.recoveryHint);
  if (precheck.recovered && precheck.recoveryNotice) log(`  ✓ ${precheck.recoveryNotice}`);
  try {
    return _openAndSeedDb(targetPath);
  } catch (err) {
    if (!dbRecovery.isSqliteNotADbError(err)) throw err;
    const rawMsg = err instanceof Error ? err.message : String(err);
    const diag = dbRecovery.recoverOrDiagnoseCorruptDb(targetPath, rawMsg);
    if (diag.ok && diag.recovered) {
      log(`  ✓ ${diag.recoveryNotice || `Recovered corrupted database from verified backup: ${targetPath}`}`);
      return _openAndSeedDb(targetPath);
    }
    throw _buildSqlNotADbError(
      targetPath,
      diag.ok ? rawMsg : diag.reason,
      diag.ok ? dbRecovery.buildSqliteNotADbRecoveryHint(targetPath) : diag.recoveryHint
    );
  }
}

function _computeSkillRowIdentity(
  conn: Database,
  baseSkillName: string,
  filePath: string,
  skillsDir: string,
  rawContent: string
): { rowName: string; contentHash: string; provTags: string[] } {
  const prov = migrateHelpers.classifySkillSourceProvenance(skillsDir);
  const contentHash = crypto.createHash('sha256').update(rawContent || '', 'utf8').digest('hex').slice(0, 16);
  const existingExact = conn.prepare('SELECT name, file_path, tags, content FROM skills WHERE name = ?').get(baseSkillName);

  let rowName = baseSkillName;
  if (prov.scope === 'project' && prov.projectHash) {
    if (existingExact && typeof existingExact.file_path === 'string' && existingExact.file_path
      && path.resolve(existingExact.file_path) !== path.resolve(filePath)) {
      rowName = `${baseSkillName}@proj-${prov.projectHash}`;
    } else if (!existingExact && !canonicalSkills.isCanonicalSkill(baseSkillName)) {
      rowName = baseSkillName;
    }
  } else if (prov.scope === 'global' && prov.harness && prov.harness !== 'agents') {
    if (existingExact && typeof existingExact.file_path === 'string' && existingExact.file_path
      && path.resolve(existingExact.file_path) !== path.resolve(filePath)) {
      const existingContent = migrateHelpers.optimizeContent(rawContent);
      if (existingExact.content !== existingContent) rowName = `${baseSkillName}@global-${prov.harness}`;
    }
  }

  const packageTag = 'packageTag' in prov ? prov.packageTag : null;
  const provTags = [
    `scope:${prov.scope}`,
    `harness:${prov.harness}`,
    packageTag ? `source:${packageTag}` : null,
    prov.projectHash ? `project_hash:${prov.projectHash}` : null,
    `hash:${contentHash}`
  ].filter(Boolean) as string[];

  return { rowName, contentHash, provTags };
}

function _migrateFlatSkillFile(conn: Database, skillName: string, skillsDir: string): number {
  const skillNameClean = path.basename(skillName, '.md');
  const filePath = path.join(skillsDir, skillName);
  if (!migrateHelpers.isSafeExternalSkillFile(filePath, skillsDir)) {
    log(`  ✗ File not found or unsafe: ${filePath}`);
    return 0;
  }

  const rawContent = fs.readFileSync(filePath, 'utf8');
  const { rowName, contentHash, provTags } = _computeSkillRowIdentity(conn, skillNameClean, filePath, skillsDir, rawContent);

  const existingRow = conn.prepare('SELECT tags, file_path FROM skills WHERE name = ?').get(rowName);
  if (existingRow && typeof existingRow.tags === 'string' && existingRow.tags.includes(`hash:${contentHash}`) && existingRow.file_path === filePath) {
    return 1;
  }

  try { conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(rowName); } catch (err) { swallow(err, 'migrate#deleteFlatSkillChunks'); }
  conn.prepare('DELETE FROM skills WHERE name = ?').run(rowName);

  const baseTags = migrateHelpers.extractTagsFromFrontmatter(rawContent);
  const tags = [baseTags, ...provTags].filter(Boolean).join(',');
  const content = migrateHelpers.optimizeContent(rawContent);
  const byteSize = Buffer.byteLength(content, 'utf8');
  const rawSize = Buffer.byteLength(rawContent, 'utf8');
  const lineCount = (content.match(/\n/g) || []).length + 1;
  const pct = rawSize > 0 ? ((rawSize - byteSize) / rawSize) * 100 : 0;

  conn.prepare(
    'INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(rowName, skillNameClean, 'skill', tags, content, filePath, byteSize, lineCount);

  log(`  ✓ ${skillName} (${rawSize.toLocaleString()} → ${byteSize.toLocaleString()} bytes, optimized ${pct.toFixed(1)}%)`);
  return 1;
}

function _migrateSkillMd(
  conn: Database,
  skillDir: string,
  skillName: string,
  skillsDir = SKILLS_DIR
): { count: number; rowName: string; unchanged: boolean } {
  const skillMd = path.join(skillDir, 'SKILL.md');
  if (!migrateHelpers.isSafeExternalSkillFile(skillMd, skillDir)) return { count: 0, rowName: skillName, unchanged: false };

  const rawContent = fs.readFileSync(skillMd, 'utf8');
  const { rowName, contentHash, provTags } = _computeSkillRowIdentity(conn, skillName, skillMd, skillsDir, rawContent);

  const existingRow = conn.prepare('SELECT tags, file_path FROM skills WHERE name = ?').get(rowName);
  if (existingRow && typeof existingRow.tags === 'string' && existingRow.tags.includes(`hash:${contentHash}`) && existingRow.file_path === skillMd) {
    return { count: 1, rowName, unchanged: true };
  }

  const baseTags = migrateHelpers.extractTagsFromFrontmatter(rawContent);
  const tags = [baseTags, ...provTags].filter(Boolean).join(',');
  const content = migrateHelpers.optimizeContent(rawContent);
  const byteSize = Buffer.byteLength(content, 'utf8');
  const rawSize = Buffer.byteLength(rawContent, 'utf8');
  const lineCount = (content.match(/\n/g) || []).length + 1;
  const pct = rawSize > 0 ? ((rawSize - byteSize) / rawSize) * 100 : 0;

  try { conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(rowName); } catch (err) { swallow(err, 'migrate#deleteSkillMdChunks'); }
  conn.prepare('DELETE FROM skills WHERE name = ?').run(rowName);
  conn.prepare(
    'INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(rowName, skillName, 'skill', tags, content, skillMd, byteSize, lineCount);

  log(`  ✓ SKILL.md (${rawSize.toLocaleString()} → ${byteSize.toLocaleString()} bytes, optimized ${pct.toFixed(1)}%)`);
  return { count: 1, rowName, unchanged: false };
}

const _ROOT_REF_EXCLUDES = new Set(['skill.md', 'readme.md', 'license.md', 'changelog.md']);

function _referenceFilesOnDisk(skillDir: string): string[] {
  const files: string[] = [];
  const refsDir = path.join(skillDir, 'references');
  if (fs.existsSync(refsDir) && fs.statSync(refsDir).isDirectory()) {
    for (const file of fs.readdirSync(refsDir)) {
      if (file.endsWith('.md')) files.push(path.join(refsDir, file));
    }
  }
  for (const file of fs.readdirSync(skillDir)) {
    if (file.endsWith('.md') && !_ROOT_REF_EXCLUDES.has(file.toLowerCase())) files.push(path.join(skillDir, file));
  }
  return files;
}

function _directReferenceRows(conn: Database, skillDir: string, prefix: string): Array<{ name: string; file_path: string; content: string }> {
  const dirs = new Set([skillDir, path.join(skillDir, 'references')]);
  return conn.prepare('SELECT name, file_path, content FROM skills WHERE skill_name = ?').all(prefix)
    .map((r) => ({ name: String(r.name || ''), file_path: String(r.file_path || ''), content: String(r.content || '') }))
    .filter((row) => row.file_path && dirs.has(path.dirname(row.file_path)));
}

function _refsStale(conn: Database, skillDir: string, prefix: string): boolean {
  const rows = _directReferenceRows(conn, skillDir, prefix);
  if (rows.some((row) => !fs.existsSync(row.file_path))) return true;
  const indexed = new Map(rows.map((row) => [row.name, row.content]));
  return _referenceFilesOnDisk(skillDir).some(
    (file) => indexed.get(`${prefix}/${path.basename(file, '.md')}`) !== migrateHelpers.optimizeContent(fs.readFileSync(file, 'utf8'))
  );
}

function _pruneOrphanReferences(conn: Database, skillDir: string, prefix: string): number {
  const orphans = _directReferenceRows(conn, skillDir, prefix).filter((row) => !fs.existsSync(row.file_path));
  for (const row of orphans) {
    try { conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(row.name); } catch (err) { swallow(err, 'migrate#pruneOrphanChunks'); }
    conn.prepare('DELETE FROM skills WHERE name = ?').run(row.name);
  }
  return orphans.length;
}

function migrateSkill(conn: Database, skillName: string, skillsOnly = false, skillsDir = SKILLS_DIR): number {
  if (canonicalSkills.isEmbeddedReference(skillName) && !canonicalSkills.isCanonicalSkill(skillName)) {
    log(`  ⏭ Skill '${skillName}' is already an embedded reference in a ninja skill (skipped standalone indexing)`);
    return 0;
  }
  if (skillName.endsWith('.md')) return _migrateFlatSkillFile(conn, skillName, skillsDir);

  const skillDir = path.join(skillsDir, skillName);
  if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
    log(`  ✗ Directory not found: ${skillDir}`);
    return 0;
  }

  const mdRes = _migrateSkillMd(conn, skillDir, skillName, skillsDir);
  let count = mdRes.count;
  const effectivePrefix = mdRes.rowName || skillName;
  if (!mdRes.unchanged || (!skillsOnly && _refsStale(conn, skillDir, effectivePrefix))) {
    if (!skillsOnly) _pruneOrphanReferences(conn, skillDir, effectivePrefix);
    count += migrateReferences._migrateReferences(conn, skillDir, effectivePrefix, skillsOnly, log);
    count += migrateReferences._migrateRootReferences(conn, skillDir, effectivePrefix, skillsOnly, log);
  }
  return count;
}

function migrateSingleSkill(skillName: string, skillsDir = SKILLS_DIR, conn: Database | null = null): number {
  let closeConn = false;
  let activeConn = conn;
  if (!activeConn) {
    activeConn = setupDb();
    closeConn = true;
  }
  try {
    return migrateSkill(activeConn, skillName, false, skillsDir);
  } finally {
    if (closeConn) activeConn.close();
  }
}

function migrate_skills(args: { skills?: string[] | string; skills_dir?: string } = {}): Record<string, unknown> {
  let skills: string[] | undefined = Array.isArray(args.skills) ? args.skills : undefined;
  const skillsDir = args.skills_dir || SKILLS_DIR;
  if (typeof args.skills === 'string') {
    try { skills = JSON.parse(args.skills) as string[]; } catch (_) { skills = [args.skills]; }
  }
  if (!fs.existsSync(skillsDir) || !fs.statSync(skillsDir).isDirectory()) {
    return { status: 'error', message: `Skills directory not found: ${skillsDir}` };
  }
  const conn = setupDb();
  try {
    const targetSkills = !skills || skills.length === 0 ? migrateHelpers.autoDetectSkills(skillsDir) : skills;
    let total = !args.skills || args.skills.length === 0 ? migrateReferences._migrateDocumentation(conn, false) : 0;
    const migrated: string[] = [];
    for (const s of targetSkills) {
      total += migrateSkill(conn, s, false, skillsDir);
      migrated.push(s);
    }
    migrateHelpers.normalizeLegacySkillNames(conn);
    const row = conn.prepare('SELECT COUNT(*) as count FROM skills').get();
    return {
      status: 'ok',
      migrated,
      total_skills_migrated: total,
      total_entries_in_db: row ? Number(row.count || 0) : 0,
      skills_dir: skillsDir
    };
  } finally {
    conn.close();
  }
}

function printSummary(conn: Database): unknown {
  return migrateHelpers.printSummary(conn, { dbPath: DB_PATH, logFn: log });
}

function _resolveDetectedSkillsDirs(options: MigrationOptions, globalSkillsDir: string): string[] {
  const detectedSkillsDirs: string[] = [];
  if (options.skillsDirs && options.skillsDirs.length) {
    for (const d of options.skillsDirs) {
      const resolved = path.resolve(d);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory() && !detectedSkillsDirs.includes(resolved)) {
        detectedSkillsDirs.push(resolved);
      }
    }
  } else if (options.skillsDir) {
    const resolved = path.resolve(options.skillsDir);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) detectedSkillsDirs.push(resolved);
  }
  if (detectedSkillsDirs.length === 0) {
    detectedSkillsDirs.push(...migrateHelpers.resolveCandidateSkillRoots(globalSkillsDir));
  }
  return detectedSkillsDirs;
}

function _buildSkillsToMigrate(
  options: MigrationOptions,
  skillsMap: Map<string, string>,
  defaultDir: string
): Array<{ name: string; dir: string }> {
  if (options.skills && options.skills.length) {
    return options.skills.map((s) => ({ name: s, dir: skillsMap.get(s) || defaultDir }));
  }
  const items = Array.from(skillsMap.entries()).map(([s, dir]) => ({ name: s, dir }));
  return items.length > 0 ? items : CUSTOM_SKILLS.map((s) => ({ name: s, dir: defaultDir }));
}

function _cleanDeletedSkills(conn: Database, options: MigrationOptions): void {
  if (!options.clean && !options.pruneDeleted) return;
  const rows = conn.prepare("SELECT DISTINCT skill_name FROM skills WHERE type = 'skill'").all();
  const deletedSkills = new Set<string>();
  for (const r of rows) {
    const sName = String(r.skill_name || '');
    const fpRows = conn.prepare("SELECT file_path FROM skills WHERE skill_name = ? AND type = 'skill' AND file_path IS NOT NULL").all(sName);
    const anyExists = fpRows.some((fp) => typeof fp.file_path === 'string' && fp.file_path && fs.existsSync(fp.file_path));
    if (!anyExists && fpRows.length) deletedSkills.add(sName);
  }
  if (deletedSkills.size === 0) return;

  log('\n🗑️  Cleaning up deleted skills from database:');
  for (const sName of Array.from(deletedSkills).sort()) {
    try {
      conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(sName);
    } catch (err) {
      log(`  ⚠ Warning: failed to prune chunks for ${sName}: ${err instanceof Error ? err.message : String(err)}`);
    }
    conn.prepare('DELETE FROM skills WHERE skill_name = ?').run(sName);
    log(`  ✓ Cleaned up: ${sName}`);
  }
}

function _emitPhase(options: MigrationOptions, phase: string): void {
  if (typeof options.onProgress !== 'function') return;
  try { options.onProgress({ phase }); } catch (err) { swallow(err, 'migrate#emitPhase'); }
}

function _verifyFtsQueries(conn: Database): void {
  log('\n🔍 Verifying FTS index...');
  try { conn.exec("INSERT INTO skills_fts(skills_fts) VALUES('rebuild')"); } catch (err) { swallow(err, 'migrate#verifyFtsRebuild'); }
  const isFallback = Boolean(db.hasFts5Support && !db.hasFts5Support(conn));
  if (isFallback) log('   FTS5 module not available on this platform. Fallback keyword search enabled.');

  for (const testWord of ['security', 'terraform', 'svelte']) {
    try {
      const result = isFallback
        ? conn.prepare('SELECT COUNT(*) as cnt FROM skills WHERE tags LIKE ? OR content LIKE ?').get(`%${testWord}%`, `%${testWord}%`)
        : conn.prepare('SELECT COUNT(*) as cnt FROM skills_fts WHERE skills_fts MATCH ?').get(testWord);
      log(`   ${isFallback ? 'Keyword fallback' : 'FTS'} test query '${testWord}': ${result ? Number(result.cnt || 0) : 0} matches`);
    } catch (_) {
      log(`   ${isFallback ? 'Keyword fallback' : 'FTS'} test query '${testWord}': skipped (no matches)`);
    }
  }
}

async function _syncVectorEmbeddings(
  conn: Database,
  options: MigrationOptions,
  timeBudget: number
): Promise<{ ok: boolean; skipped?: boolean; chunksIndexed?: unknown; failure?: unknown; timedOut?: boolean; timeoutHandling?: string }> {
  let semanticEnabled = true;
  let vectorSearchMod: VectorSearchMod | null = null;
  try {
    vectorSearchMod = vectorSearch;
    if (vectorSearchMod.isSemanticSearchEnabled) semanticEnabled = vectorSearchMod.isSemanticSearchEnabled();
  } catch (err) { swallow(err, 'migrate#checkSemanticEnabled'); }

  if (!(!options.skipEmbeddings && (semanticEnabled || options.rebuildEmbeddings))) return { ok: true, skipped: true };
  if (!vectorSearchMod || typeof vectorSearchMod.backfillAllEmbeddings !== 'function') return { ok: true, skipped: true };

  _emitPhase(options, 'embeddings');
  const progressCb = typeof options.onProgress === 'function' ? options.onProgress : null;
  const effectiveBudget = timeBudget || FIXED_MIGRATE_TIMEOUT_SECONDS;
  let timedOut = false;
  let timeoutHandling: string | undefined;
  try {
    const chunksIndexed = await vectorSearchMod.backfillAllEmbeddings(
      conn,
      Boolean(options.rebuildEmbeddings),
      effectiveBudget,
      (progress) => {
        if (progress && (progress.stage === 'time budget reached' || progress.timeoutHandling)) {
          timedOut = true;
          if (typeof progress.timeoutHandling === 'string') timeoutHandling = progress.timeoutHandling;
        }
        if (progressCb) progressCb({ ...progress });
      }
    );
    return { ok: true, chunksIndexed, ...(timedOut ? { timedOut: true } : {}), ...(timeoutHandling ? { timeoutHandling } : {}) };
  } catch (err) {
    return { ok: false, failure: embedDiagnostics.classifyEmbedFailure(err) };
  }
}

function _cleanSingleStaleSkill(conn: Database, name: string): void {
  if (!canonicalSkills.isEmbeddedReference(name) || canonicalSkills.isCanonicalSkill(name)) return;
  try { conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(name); } catch (err) { swallow(err, 'migrate#cleanSingleStaleSkillChunks'); }
  conn.prepare('DELETE FROM skills WHERE name = ?').run(name);
  log(`  ✓ Cleaned up stale embedded reference skill entry: ${name}`);
}

function _cleanStaleEmbeddedSkills(conn: Database): void {
  try {
    for (const row of conn.prepare("SELECT name FROM skills WHERE type = 'skill'").all()) {
      _cleanSingleStaleSkill(conn, String(row.name || ''));
    }
  } catch (err) { swallow(err, 'migrate#cleanStaleEmbeddedSkills'); }
}

function _purgeExistingSkills(conn: Database, options: MigrationOptions): void {
  if (!options.clean) return;
  log('🧹 Purging existing skills from database...');
  if (options.rebuildEmbeddings) {
    try { conn.prepare('DELETE FROM skill_chunks').run(); } catch (err) { swallow(err, 'migrate#purgeExistingSkillChunks'); }
  }
  conn.prepare('DELETE FROM skills').run();
}

function _resolveTemplateSkillsDir(): string | null {
  const repoRoot = resolveDomainRepoRoot();
  const candidates = [
    path.resolve(process.cwd(), 'src', 'templates', 'skills'),
    path.resolve(repoRoot, 'src', 'templates', 'skills'),
    path.resolve(repoRoot, 'dist', 'templates', 'skills'),
    path.resolve(repoRoot, 'templates', 'skills'),
    path.resolve(__dirname, '..', '..', '..', 'src', 'templates', 'skills'),
    path.resolve(__dirname, '..', '..', '..', 'dist', 'templates', 'skills'),
    path.resolve(__dirname, '..', 'src', 'templates', 'skills'),
    path.resolve(__dirname, 'templates', 'skills')
  ];
  return candidates.find((d) => fs.existsSync(d)) || null;
}

async function runMigration(options: MigrationOptions = {}): Promise<Record<string, unknown>> {
  const prevDbPath = DB_PATH;
  const prevSink = _logSink;
  _logSink = typeof options.logSink === 'function' ? options.logSink : null;
  try {
    return await _runMigration(options);
  } finally {
    DB_PATH = prevDbPath;
    _logSink = prevSink;
  }
}

async function _runMigration(options: MigrationOptions = {}): Promise<Record<string, unknown>> {
  const globalSkillsDir = path.normalize(path.join(os.homedir(), '.agents', 'skills'));
  const effectiveTemplateDir = _resolveTemplateSkillsDir();

  if (effectiveTemplateDir && (!options.skillsDir || path.resolve(options.skillsDir) === path.resolve(globalSkillsDir))) {
    try {
      loadDeployUtils().copySkillsDirFast(effectiveTemplateDir, globalSkillsDir);
    } catch (err) {
      swallow(err, 'migrate:copySkillsDirFast');
    }
  }

  const detectedSkillsDirs = _resolveDetectedSkillsDirs(options, globalSkillsDir);
  SKILLS_DIR = detectedSkillsDirs[0];
  if (options.dbPath) DB_PATH = path.resolve(options.dbPath);

  const skillsMap = new Map<string, string>();
  for (const dir of detectedSkillsDirs) {
    for (const s of migrateHelpers.autoDetectSkills(dir)) skillsMap.set(s, dir);
  }

  const skillsToMigrate = _buildSkillsToMigrate(options, skillsMap, SKILLS_DIR);
  const requiredSet = new Set(options.requireSkill || []);
  skillsToMigrate.sort((a, b) => ((requiredSet.has(a.name) ? 0 : 1) - (requiredSet.has(b.name) ? 0 : 1)) || a.name.localeCompare(b.name));

  let timeBudget = Number(configAccess.getConfigValue('migrate_time_budget_seconds'));
  if (options.timeBudgetSeconds) timeBudget = options.timeBudgetSeconds;
  else if (process.env.KONOHA_MIGRATE_TIME_BUDGET) {
    const parsed = parseFloat(process.env.KONOHA_MIGRATE_TIME_BUDGET);
    if (!Number.isNaN(parsed)) timeBudget = parsed;
  }
  if (!Number.isFinite(timeBudget) || timeBudget <= 0) timeBudget = FIXED_MIGRATE_TIMEOUT_SECONDS;

  const startTime = Date.now();
  let deferredSkills = 0;

  log('🚀 Skills Migration to SQLite FTS5 (v1.1.0 — Enhanced Optimization)');
  log(`   Source: ${detectedSkillsDirs.join(', ')}`);
  log(`   Target: ${DB_PATH}`);
  log(`   Skills: ${skillsToMigrate.map((s) => s.name).join(', ')}\n`);

  const dbDir = path.dirname(DB_PATH);
  if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

  let conn: Database;
  try {
    conn = setupDb(DB_PATH);
  } catch (setupErr) {
    const coded = setupErr as CodedDbError;
    if (coded && (coded.code === 'SQLITE_NOTADB' || dbRecovery.isSqliteNotADbError(setupErr))) {
      const dbPathResolved = coded.dbPath || DB_PATH;
      const reason = coded.reason || (setupErr instanceof Error ? setupErr.message : String(setupErr));
      const recoveryHint = coded.recoveryHint || dbRecovery.buildSqliteNotADbRecoveryHint(dbPathResolved);
      log(`  ✗ Database error (SQLITE_NOTADB): ${reason}`);
      log(recoveryHint);
      return { ok: false, code: 'SQLITE_NOTADB', dbPath: dbPathResolved, reason, recoveryHint, indexed: 0 };
    }
    throw setupErr;
  }
  let total = 0;
  let embed: unknown = null;
  try {
    conn.pragma('foreign_keys = OFF');
    seedAgents(conn);
    log(`  ✓ Seeded ${soulSeeds.seedSoulArchetypes(conn)} soul archetypes into soul_archetypes (SQLite-first).`);

    try {
      const purge = (require('./cyber_pack.js') as CyberPackMod).purgeLegacyResidue(conn, { dbPath: DB_PATH });
      if (purge) log(`  ✓ Purged cyber-pack residue: ${purge.removedRows} rows, ${purge.removedDirs.length} dirs.`);
    } catch (err) {
      log(`  ⚠ Warning: cyber-pack residue cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    _purgeExistingSkills(conn, options);
    _emitPhase(options, 'migrate skills');
    total = migrateReferences._migrateDocumentation(conn, Boolean(options.skillsOnly), { log });
    for (const item of skillsToMigrate) {
      if (!requiredSet.has(item.name) && timeBudget > 0 && (Date.now() - startTime) / 1000 > timeBudget) {
        deferredSkills += 1;
        continue;
      }
      log(`\n📦 Migrating: ${item.name}`);
      total += migrateSkill(conn, item.name, Boolean(options.skillsOnly), item.dir);
    }
    if (deferredSkills) log(`\n  ⏭ Time budget reached; ${deferredSkills} skills deferred to on-demand indexing`);

    const { migrated: migratedLegacy, removed: removedLegacy } = migrateHelpers.normalizeLegacySkillNames(conn);
    if (migratedLegacy || removedLegacy) log(`  Canonicalized legacy skill rows: ${migratedLegacy} migrated, ${removedLegacy} duplicates removed.`);

    const { missing: missingRequired, remainingLegacy } = migrateHelpers.verifyRequiredSkills(conn, options.requireSkill || undefined);
    if (missingRequired.length || remainingLegacy.length) {
      if (missingRequired.length) log(`  ✗ Required canonical skills missing: ${missingRequired.join(', ')}`);
      if (remainingLegacy.length) log(`  ✗ Legacy skill rows remain: ${remainingLegacy.join(', ')}`);
      return { ok: false, reason: 'required_skills_missing', missingRequired, remainingLegacy, indexed: total };
    }

    _cleanDeletedSkills(conn, options);
    _cleanStaleEmbeddedSkills(conn);

    try {
      const orphanRes = conn.prepare('DELETE FROM skill_chunks WHERE skill_name NOT IN (SELECT name FROM skills)').run();
      if (orphanRes && Number(orphanRes.changes) > 0) log(`  ✓ Pruned ${Number(orphanRes.changes)} orphaned vector chunks.`);
    } catch (err) {
      log(`  ⚠ Warning: failed to prune orphaned vector chunks: ${err instanceof Error ? err.message : String(err)}`);
    }

    _verifyFtsQueries(conn);
    embed = await _syncVectorEmbeddings(conn, options, timeBudget);
    printSummary(conn);
  } finally {
    try { conn.pragma('foreign_keys = ON'); } catch (err) { swallow(err, 'migrate#restoreForeignKeysPragma'); }
    conn.close();
  }
  const embedDoc = (embed && typeof embed === 'object') ? (embed as { timedOut?: boolean; chunksIndexed?: unknown }) : null;
  const timedOut = deferredSkills > 0 || Boolean(embedDoc?.timedOut);
  const timeoutHandling = timedOut
    ? formatOperationTimeoutHandling({
        operation: 'migrate',
        timeoutSeconds: timeBudget,
        deferredSkills,
        committedChunks: typeof embedDoc?.chunksIndexed === 'number' ? embedDoc.chunksIndexed : undefined,
        resumeCommand: 'konoha migrate --rebuild-embeddings'
      })
    : undefined;
  if (timeoutHandling) log(`\n  ⚠ ${timeoutHandling}`);
  log(`\n✅ Migration complete! ${total} entries indexed.`);
  return { ok: true, indexed: total, deferredSkills, timedOut, ...(timeoutHandling ? { timeoutHandling } : {}), dbPath: DB_PATH, embed };
}

async function main(): Promise<void> {
  const options = migrateHelpers.parseCliArgs(process.argv.slice(2));
  if (!options) {
    console.log('Usage: migrate.js [options]');
    console.log('Options:');
    console.log('  --skills-dir <dir>       Path to skills directory');
    console.log('  --db-path <path>         Path to SQLite database');
    console.log('  --clean                  Clean existing database tables before migrating');
    console.log('  --skills <skills...>     Specific skills to migrate');
    console.log('  --skills-only            Only migrate SKILL.md entries, defer references');
    console.log('  --skip-embeddings        Skip generating neural embeddings');
    console.log('  --rebuild-embeddings     Rebuild embeddings for all skill chunks');
    console.log('  --require-skill <skill>  Require specific skills');
    console.log('  --help, -h               Show this help message');
    return;
  }
  const result = await runMigration(options);
  if (result && result.ok === false) process.exit(1);
}

if (isCliEntrypoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export = {
  migrate: runMigration,
  runMigration,
  migrateSkill,
  migrateSingleSkill,
  migrate_skills,
  optimizeContent: migrateHelpers.optimizeContent,
  _refsStale,
  extractTagsFromFrontmatter: migrateHelpers.extractTagsFromFrontmatter,
  extractTagsFromFilename: migrateHelpers.extractTagsFromFilename,
  shieldPromptInjection: migrateHelpers.shieldPromptInjection,
  autoDetectSkills: migrateHelpers.autoDetectSkills,
  setupDb,
  seedAgents,
  printSummary,
  normalizeLegacySkillNames: migrateHelpers.normalizeLegacySkillNames,
  normalize_legacy_skill_names: migrateHelpers.normalizeLegacySkillNames,
  verifyRequiredSkills: migrateHelpers.verifyRequiredSkills,
  verify_required_skills: migrateHelpers.verifyRequiredSkills,
  seedSoulArchetypes: soulSeeds.seedSoulArchetypes,
  SOUL_ARCHETYPE_SEED: soulSeeds.SOUL_ARCHETYPE_SEED
};
