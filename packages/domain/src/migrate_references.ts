'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import migrateHelpers = require('./migrate_helpers.js');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { resolveDomainRepoRoot } from './repo_root.js';

type CyberPackModule = typeof import('./cyber_pack.js');
type LogFn = (...args: unknown[]) => void;

interface DocFileEntry {
  path: string;
  name: string;
}

function defaultStderrLog(...args: unknown[]): void {
  process.stderr.write(`${args.map((a) => (typeof a === 'object' && a !== null ? JSON.stringify(a) : String(a))).join(' ')}\n`);
}

/**
 * Resolve the cyber skills source directory.
 *
 * The pack is opt-in and lives outside the repo. Consent on disk is the only
 * gate: a leftover in-repo copy is never indexed on its own.
 */
function resolveCyberSkillsDir(refsDir: string): string | null {
  const cyberPack = require('./cyber_pack.js') as CyberPackModule;
  if (cyberPack.getState() !== 'opted-in') return null;
  const optInDir = cyberPack.getSkillsDir();
  if (fs.existsSync(optInDir) && fs.statSync(optInDir).isDirectory()) return optInDir;
  const legacyDir = path.join(refsDir, 'anthropic-cybersecurity-skills-assets', 'skills');
  return fs.existsSync(legacyDir) && fs.statSync(legacyDir).isDirectory() ? legacyDir : null;
}

const CYBER_PACK_OWNER = 'akatsuki-skill';

function _migrateCyberSkills(
  conn: Database,
  refsDir: string,
  skillName: string,
  skillsOnly: boolean,
  log: LogFn = defaultStderrLog
): number {
  if (skillName !== CYBER_PACK_OWNER) return 0;
  const cyberSkillsDir = resolveCyberSkillsDir(refsDir);
  if (skillsOnly || !cyberSkillsDir) return 0;

  const subSkills = fs.readdirSync(cyberSkillsDir).sort();
  let cyberCount = 0;
  let totalCyberBytes = 0;
  const deleteSkill = conn.prepare('DELETE FROM skills WHERE name = ?');
  const insertSkill = conn.prepare(
    'INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );

  conn.transaction((list: string[]) => {
    for (const sub of list) {
      const subSkillMd = path.join(cyberSkillsDir, sub, 'SKILL.md');
      if (!fs.existsSync(subSkillMd)) continue;

      const rawContent = fs.readFileSync(subSkillMd, 'utf8');
      const refKey = `${skillName}/${sub}`;
      const extraTags = migrateHelpers.parseCyberSkillFrontmatter(rawContent);
      const baseTags = [skillName, 'cybersecurity', 'pentest', 'red-team', sub.replace(/-/g, ' ')];
      const allTags = Array.from(new Set([...baseTags, ...extraTags])).join(',');

      const content = migrateHelpers.optimizeContent(rawContent);
      const byteSize = Buffer.byteLength(content, 'utf8');
      const lineCount = (content.match(/\n/g) || []).length + 1;

      try { conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(refKey); } catch (_) { /* best-effort cleanup */ }
      deleteSkill.run(refKey);
      insertSkill.run(refKey, skillName, 'reference', allTags, content, subSkillMd, byteSize, lineCount);
      cyberCount += 1;
      totalCyberBytes += byteSize;
    }
  })(subSkills);
  log(`  ✓ anthropic-cybersecurity-skills-assets: ${cyberCount} structured cybersecurity skills migrated & indexed (${(totalCyberBytes / 1024 / 1024).toFixed(2)} MB)`);
  return cyberCount;
}

function _migrateReferences(
  conn: Database,
  skillDir: string,
  skillName: string,
  skillsOnly: boolean,
  log: LogFn = defaultStderrLog
): number {
  const refsDir = path.join(skillDir, 'references');
  if (!fs.existsSync(refsDir) || !fs.statSync(refsDir).isDirectory()) return 0;

  if (skillsOnly) {
    const mdFiles = fs.readdirSync(refsDir).filter((f) => f.endsWith('.md'));
    if (mdFiles.length) log(`  ⏭ References deferred (--skills-only): ${mdFiles.length} files skipped`);
    return 0;
  }

  let count = 0;
  const refFiles = fs.readdirSync(refsDir).filter((f) => f.endsWith('.md')).sort();
  for (const file of refFiles) {
    const refPath = path.join(refsDir, file);
    const refNameRaw = path.basename(file, '.md');
    const refKey = `${skillName}/${refNameRaw}`;

    const rawContent = fs.readFileSync(refPath, 'utf8');
    const tags = migrateHelpers.extractTagsFromFilename(refPath, skillName);
    const content = migrateHelpers.optimizeContent(rawContent);
    const byteSize = Buffer.byteLength(content, 'utf8');
    const rawSize = Buffer.byteLength(rawContent, 'utf8');
    const lineCount = (content.match(/\n/g) || []).length + 1;
    const pct = rawSize > 0 ? ((rawSize - byteSize) / rawSize) * 100 : 0;

    try { conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(refKey); } catch (_) { /* intentional best-effort fallback */ }
    conn.prepare('DELETE FROM skills WHERE name = ?').run(refKey);
    conn.prepare(
      'INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(refKey, skillName, 'reference', tags, content, refPath, byteSize, lineCount);

    log(`  ✓ references/${refNameRaw}.md (${rawSize.toLocaleString()} → ${byteSize.toLocaleString()} bytes, optimized ${pct.toFixed(1)}%)`);
    count += 1;
  }

  count += _migrateCyberSkills(conn, refsDir, skillName, skillsOnly, log);
  return count;
}

function _migrateRootReferences(
  conn: Database,
  skillDir: string,
  skillName: string,
  skillsOnly: boolean,
  log: LogFn = defaultStderrLog
): number {
  const excludeFilenames = new Set(['skill.md', 'readme.md', 'license.md', 'changelog.md']);
  const rootMdFiles = fs.readdirSync(skillDir).filter((f) => f.endsWith('.md')).sort();

  if (skillsOnly) {
    const deferredRoot = rootMdFiles.filter((f) => !excludeFilenames.has(f.toLowerCase()));
    if (deferredRoot.length) log(`  ⏭ Root references deferred (--skills-only): ${deferredRoot.length} files skipped`);
    return 0;
  }

  let count = 0;
  for (const filename of rootMdFiles) {
    if (excludeFilenames.has(filename.toLowerCase())) continue;

    const filePath = path.join(skillDir, filename);
    const refNameRaw = path.basename(filename, '.md');
    const refKey = `${skillName}/${refNameRaw}`;

    const rawContent = fs.readFileSync(filePath, 'utf8');
    const tags = migrateHelpers.extractTagsFromFilename(filePath, skillName);
    const content = migrateHelpers.optimizeContent(rawContent);
    const byteSize = Buffer.byteLength(content, 'utf8');
    const rawSize = Buffer.byteLength(rawContent, 'utf8');
    const lineCount = (content.match(/\n/g) || []).length + 1;
    const pct = rawSize > 0 ? ((rawSize - byteSize) / rawSize) * 100 : 0;

    conn.prepare('DELETE FROM skills WHERE name = ?').run(refKey);
    conn.prepare(
      'INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(refKey, skillName, 'reference', tags, content, filePath, byteSize, lineCount);

    log(`  ✓ ${filename} (${rawSize.toLocaleString()} → ${byteSize.toLocaleString()} bytes, optimized ${pct.toFixed(1)}%) [root reference]`);
    count += 1;
  }
  return count;
}

const SKIP_DOC_DIRS = new Set(['SecurityCompliance', 'archive', 'templates', 'node_modules']);

function _collectDocFiles(dirPath: string, prefix = ''): DocFileEntry[] {
  if (!fs.existsSync(dirPath)) return [];
  const results: DocFileEntry[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (_) {
    /* ignore unreadable directory */
    return results;
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.') || SKIP_DOC_DIRS.has(ent.name)) continue;
    const fullPath = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      results.push(..._collectDocFiles(fullPath, `${prefix}${ent.name}-`));
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      results.push({ path: fullPath, name: `${prefix}${ent.name.replace(/\.md$/, '').toLowerCase()}` });
    }
  }
  return results;
}

function _migrateDocumentation(
  conn: Database,
  skillsOnly = false,
  options: { targetDir?: string; log?: LogFn } = {}
): number {
  if (skillsOnly) return 0;
  const targetDir = options.targetDir || path.normalize(path.join(os.homedir(), '.konoha'));
  const log = options.log || defaultStderrLog;
  const repoRoot = resolveDomainRepoRoot();
  const candidates = [
    path.join(targetDir, 'docs'),
    path.normalize(path.join(os.homedir(), '.konoha', 'docs')),
    path.resolve(repoRoot, 'docs'),
    path.resolve(__dirname, '..', 'docs'),
    path.resolve(__dirname, 'docs'),
    path.resolve(process.cwd(), 'docs')
  ];
  const docsDir = candidates.find((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
  if (!docsDir) return 0;

  const docFiles = _collectDocFiles(docsDir, '');
  let count = 0;
  const stmt = conn.prepare(
    "INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count) VALUES (?, ?, 'documentation', ?, ?, ?, ?, ?)"
  );

  for (const doc of docFiles) {
    try {
      const content = migrateHelpers.optimizeContent(fs.readFileSync(doc.path, 'utf8'));
      const byteSize = Buffer.byteLength(content, 'utf8');
      const lineCount = (content.match(/\n/g) || []).length + 1;
      stmt.run(`doc:${doc.name}`, doc.name, `documentation, ${doc.name.replace(/-/g, ' ')}`, content, doc.path, byteSize, lineCount);
      count++;
    } catch (_) {
      /* ignore unreadable doc */
    }
  }
  if (count > 0) log(`  ✓ Seeded ${count} documentation files into SQLite FTS5 database.`);
  return count;
}

export = {
  _migrateCyberSkills,
  _migrateReferences,
  _migrateRootReferences,
  _collectDocFiles,
  _migrateDocumentation
};
