/**
 * Opt-in cyber pack: state, install, remove, and the migration gate.
 *
 * The pack is offensive/dual-use red-team reference material. It is never part
 * of a default install: it lives outside the repo, is fetched only on explicit
 * consent, and is extracted inside the akatsuki-lab root.
 *
 * State is derived, never stored twice:
 *   opted-in  consent.json + extracted skills/ both present
 *   removed   schema_migrations has a 'cyber_pack' row, pack dir gone
 *   absent    neither
 */

'use strict';

import fs = require('fs');
import os = require('os');
import path = require('path');
import crypto = require('crypto');
import zlib = require('zlib');
import authz = require('./skill_authorization.js');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadBinPathsOptional } from './host_bridges.js';
import { resolveDomainRepoRoot } from './repo_root.js';
import { loadKernel } from './workspace_bridge.js';

const { dbFacade: db, loadConfigAccess } = loadKernel();
const configAccess = loadConfigAccess();

type CyberPackState = 'absent' | 'opted-in' | 'removed';

interface TarFileEntry {
  name: string;
  data: Buffer;
}

interface CyberPackManifest {
  sha256: string;
  url?: string;
  [key: string]: unknown;
}

interface CyberPackInstallOptions {
  confirm?: boolean;
  archivePath?: string;
  manifestPath?: string;
  version?: string;
  conn?: Database | null;
  dbPath?: string | null;
  log?: (msg: string) => void;
}

interface CyberPackRemoveOptions {
  conn?: Database | null;
  dbPath?: string | null;
  backup?: () => unknown;
  log?: (msg: string) => void;
}

interface CodedError extends Error {
  code?: string;
}

interface PathsModuleLike {
  DEFAULT_SKILLS_DIRS?: string[];
}

type GlobalSkillSyncModule = typeof import('./global_skill_sync.js');

const PACK_DIR_NAME = 'cyber-pack';
const PACK_ASSET_DIR = 'anthropic-cybersecurity-skills-assets';
const MIGRATION_ID = 'cyber_pack';
const RELEASE_BASE = String(configAccess.getConfigValue('konoha_release_base_url') || '');

const CONSENT_TEXT = [
  'The cyber pack contains offensive and dual-use red-team reference material.',
  'Use it for authorised testing, research, and defence only.',
  'It may trigger provider or antivirus scanners.',
  'Opting in to the pack is not authorisation to run an engagement.'
].join(' ');

function getPackDir(): string {
  return path.join(authz.getLabDbDir(), PACK_DIR_NAME);
}

function getConsentPath(): string {
  return path.join(getPackDir(), 'consent.json');
}

function getManifestPath(): string {
  return path.join(getPackDir(), 'manifest.json');
}

function getSkillsDir(): string {
  return path.join(getPackDir(), 'skills');
}

function _readJson<T = Record<string, unknown>>(p: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
  } catch (_) {
    return null;
  }
}

function _hasMigrationRow(conn: Database): boolean {
  try {
    const row = conn
      .prepare('SELECT migration_id FROM schema_migrations WHERE migration_id = ?')
      .get(MIGRATION_ID);
    return Boolean(row);
  } catch (_) {
    return false;
  }
}

function getState(conn: Database | null = null): CyberPackState {
  const consent = _readJson(getConsentPath());
  const skillsDir = getSkillsDir();
  if (consent && fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
    return 'opted-in';
  }
  if (conn && _hasMigrationRow(conn)) return 'removed';
  return 'absent';
}

function _sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Minimal ustar. Node ships zstd but no tar; a 60-line reader/writer beats a
// dependency for a format this small.
// ponytail: no pax extended headers, GNU longname only.

function _octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, '0')}\0`;
}

const TAR_MTIME = 0;

function _header(name: string, size: number, typeflag: string): Buffer {
  const buf = Buffer.alloc(512, 0);
  buf.write(name.slice(0, 100), 0, 'utf8');
  buf.write(_octal(0o644, 8), 100, 'ascii');
  buf.write(_octal(0, 8), 108, 'ascii');
  buf.write(_octal(0, 8), 116, 'ascii');
  buf.write(_octal(size, 12), 124, 'ascii');
  // Fixed mtime: mtime is metadata, not content. Embedding Date.now() makes
  // the archive hash differ per build and breaks published-sha256 verification.
  buf.write(_octal(TAR_MTIME, 12), 136, 'ascii');
  buf.write('        ', 148, 'ascii');
  buf.write(typeflag, 156, 'ascii');
  buf.write('ustar\0', 257, 'ascii');
  buf.write('00', 265, 'ascii');
  let sum = 0;
  for (const byte of buf) sum += byte;
  buf.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return buf;
}

function _pad(buf: Buffer): Buffer {
  const rem = buf.length % 512;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(512 - rem, 0)]);
}

function createTar(files: TarFileEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const file of files) {
    if (Buffer.byteLength(file.name) > 100) {
      const longName = Buffer.from(`${file.name}\0`, 'utf8');
      parts.push(_header('././@LongLink', longName.length, 'L'), _pad(longName));
    }
    parts.push(_header(file.name, file.data.length, '0'), _pad(file.data));
  }
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}

function _readString(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function readTar(tar: Buffer): TarFileEntry[] {
  const entries: TarFileEntry[] = [];
  let offset = 0;
  let pendingName: string | null = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const size = parseInt(_readString(header, 124, 12).trim() || '0', 8);
    const typeflag = String.fromCharCode(header[156]);
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (typeflag === 'L') {
      pendingName = _readString(data, 0, data.length);
      continue;
    }
    if (typeflag === '5') continue;
    if (typeflag !== '0' && typeflag !== '\0') continue;

    const name = pendingName || _readString(header, 0, 100);
    pendingName = null;
    entries.push({ name, data });
  }
  return entries;
}

function _assertInsidePack(target: string): void {
  const root = path.resolve(getPackDir());
  const resolved = path.resolve(target);
  const rel = path.relative(root, resolved);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Refusing to extract outside the pack directory: ${target}`);
  }
}

function _extract(entries: TarFileEntry[]): void {
  const root = getPackDir();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    const target = path.join(root, entry.name);
    _assertInsidePack(target);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, entry.data, { mode: 0o600 });
  }
}

async function _download(url: string): Promise<Buffer> {
  const res = await fetch(url, { headers: { 'User-Agent': 'Konoha-CLI-CyberPack' } });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

// The pack belongs to the red identity alone. Migrations and purges both key on this.
const PACK_OWNER = 'akatsuki-skill';

// Two layouts exist: the legacy in-repo asset dir and the opt-in pack dir.
const CYBER_ROW_PATTERNS = Object.freeze([
  `%${PACK_ASSET_DIR}%`,
  `%${PACK_DIR_NAME}%skills%`
]);
const CYBER_ROW_WHERE = 'file_path LIKE ? OR file_path LIKE ?';

function _recordMigration(conn: Database, checksum: string): void {
  conn.prepare(
    `INSERT OR REPLACE INTO schema_migrations (migration_id, checksum_sha256, applied_at, execution_ms)
     VALUES (?, ?, ?, ?)`
  ).run(MIGRATION_ID, checksum, new Date().toISOString(), 0);
}

function _noopLog(_msg: string): void {
  /* silent default logger */
}

/**
 * Installs before 2.2.19 indexed the pack under every skill that walked it, so
 * `anbu-skill` can hold thousands of cyber rows. The pack is opt-in and red-only;
 * drop any cyber row attributed to another owner on install.
 */
function _purgeForeignRows(
  conn: Database | null | undefined,
  dbPath: string | null = null,
  log: (msg: string) => void = _noopLog
): { purgedRows: number; purgedChunks: number; backupPath: string } | null {
  if (!conn) return null;
  const foreign = conn
    .prepare(`SELECT name FROM skills WHERE (${CYBER_ROW_WHERE}) AND skill_name <> ?`)
    .all(...CYBER_ROW_PATTERNS, PACK_OWNER)
    .map((r) => String(r.name || ''));
  if (foreign.length === 0) return null;

  // Destructive: snapshot first, same as remove().
  const backupPath = db.backupDatabase(null, dbPath || null).targetPath;
  log(`Backed up ${backupPath} before purging legacy cyber rows`);

  // skill_chunks.skill_name references skills(name), so chunks are children of
  // the row name, not of the owner inventory name.
  const delChunks = conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?');
  const delSkill = conn.prepare('DELETE FROM skills WHERE name = ?');
  let chunks = 0;
  conn.transaction(() => {
    for (const name of foreign) chunks += Number(delChunks.run(name).changes || 0);
    for (const name of foreign) delSkill.run(name);
  })();
  log(`Purged ${foreign.length} legacy cyber rows (${chunks} chunks) not owned by ${PACK_OWNER}`);
  return { purgedRows: foreign.length, purgedChunks: chunks, backupPath };
}

async function install(options: CyberPackInstallOptions = {}): Promise<{
  ok: boolean;
  state: CyberPackState;
  version: string;
  sha256: string;
  packDir: string;
  purgedRows: number;
  purgeBackupPath: string | null;
}> {
  const log = options.log || _noopLog;
  if (!options.confirm) {
    const err: CodedError = new Error('Cyber pack install requires --confirm.');
    err.code = 'CYBER_PACK_CONFIRM_REQUIRED';
    throw err;
  }

  const pkgPath = path.join(resolveDomainRepoRoot(), 'package.json');
  const pkgVer = (fs.existsSync(pkgPath) ? (JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string }).version : '') || '';
  const version = options.version || pkgVer;
  let manifest: CyberPackManifest | null = null;
  if (options.manifestPath) {
    manifest = _readJson<CyberPackManifest>(options.manifestPath);
  } else if (fs.existsSync(getManifestPath())) {
    manifest = _readJson<CyberPackManifest>(getManifestPath());
  } else {
    // Clean checkout: fetch the manifest from the same release as the archive.
    const manifestUrl = `${RELEASE_BASE}/v${version}/manifest.json`;
    log(`Fetching pack manifest from ${manifestUrl}`);
    manifest = JSON.parse((await _download(manifestUrl)).toString('utf8')) as CyberPackManifest;
  }
  if (!manifest || !manifest.sha256) {
    throw new Error('Cyber pack manifest with sha256 is required (manifest.json).');
  }

  const archive = options.archivePath
    ? fs.readFileSync(options.archivePath)
    : await _download(manifest.url || `${RELEASE_BASE}/v${version}/akatsuki-cyber-pack-${version}.tar.zst`);

  const actual = _sha256(archive);
  if (actual !== manifest.sha256) {
    throw new Error(`Cyber pack checksum mismatch: expected ${manifest.sha256}, got ${actual}`);
  }

  const tar = zlib.zstdDecompressSync(archive);
  _extract(readTar(tar));

  fs.writeFileSync(
    getConsentPath(),
    JSON.stringify({
      opted_in_at: new Date().toISOString(),
      version,
      sha256: manifest.sha256,
      notice: CONSENT_TEXT
    }, null, 2),
    { mode: 0o600 }
  );
  fs.writeFileSync(getManifestPath(), JSON.stringify(manifest, null, 2), { mode: 0o600 });

  const purge = _purgeForeignRows(options.conn, options.dbPath || null, log);
  if (options.conn) _recordMigration(options.conn, manifest.sha256);
  log(`Cyber pack ${version} installed to ${getPackDir()}`);
  return {
    ok: true,
    state: 'opted-in',
    version,
    sha256: manifest.sha256,
    packDir: getPackDir(),
    purgedRows: purge ? purge.purgedRows : 0,
    purgeBackupPath: purge ? purge.backupPath : null
  };
}

function _loadPathsModule(): PathsModuleLike | null {
  for (const candidate of ['../bin/lib/paths', './bin/lib/paths']) {
    try {
      return require(candidate) as PathsModuleLike;
    } catch (_) {
      /* next layout */
    }
  }
  return null;
}

/**
 * Every directory that can hold a deployed copy of the pack.
 *
 * Two different client lists ship today (`DEFAULT_SKILLS_DIRS` in bin/lib/paths
 * and `getGlobalHarnessSkillTargets` in src/global_skill_sync) and they disagree
 * — `.opencode/skills` vs `.pi/agent/skills`. Sweeping the union means neither
 * list can drift into leaving copies behind.
 */
function _getResidueDirs(): string[] {
  const home = os.homedir();
  const dirs = new Set<string>();
  const add = (dir: string | undefined): void => {
    if (dir) dirs.add(path.resolve(dir));
  };
  const assetPath = (skillsDir: string): string => path.join(skillsDir, PACK_OWNER, 'references', PACK_ASSET_DIR);

  try {
    const paths = loadBinPathsOptional();
    if (paths && Array.isArray(paths.DEFAULT_SKILLS_DIRS)) {
      for (const dir of paths.DEFAULT_SKILLS_DIRS) add(assetPath(dir));
    }
  } catch (_) {
    /* bin/ may not exist in an embedded copy */
  }

  try {
    const { getGlobalHarnessSkillTargets } = require('./global_skill_sync.js') as GlobalSkillSyncModule;
    for (const target of getGlobalHarnessSkillTargets(home)) add(assetPath(target.skillsDir));
  } catch (_) {
    /* ignore */
  }

  add(assetPath(path.join(home, '.konoha', 'skills')));
  add(getPackDir());

  return Array.from(dirs);
}

function _hasResidue(): boolean {
  return _getResidueDirs().some((dir) => fs.existsSync(dir));
}

/**
 * Delete indexed cyber rows and on-disk pack copies. Backs up the DB first.
 */
function remove(options: CyberPackRemoveOptions = {}): {
  ok: boolean;
  state: CyberPackState;
  removedRows: number;
  removedChunks: number;
  removedDirs: string[];
  backupPath: string | null;
} {
  const log = options.log || _noopLog;
  const conn = options.conn;
  let backupPath: string | null = null;
  let removedRows = 0;
  let removedChunks = 0;

  if (conn) {
    backupPath = db.backupDatabase(null, options.dbPath || null).targetPath;
    const names = conn
      .prepare(`SELECT name FROM skills WHERE ${CYBER_ROW_WHERE}`)
      .all(...CYBER_ROW_PATTERNS)
      .map((r) => String(r.name || ''));
    const delChunks = conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?');
    const delSkill = conn.prepare('DELETE FROM skills WHERE name = ?');
    conn.transaction(() => {
      for (const name of names) removedChunks += Number(delChunks.run(name).changes || 0);
      for (const name of names) removedRows += Number(delSkill.run(name).changes || 0);
    })();
    _recordMigration(conn, 'removed');
  }

  const removedDirs: string[] = [];
  for (const dir of _getResidueDirs()) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      removedDirs.push(dir);
    }
  }

  log(`Removed ${removedRows} cyber skill rows and ${removedChunks} chunks.`);
  if (backupPath) log(`Backup: ${backupPath}`);
  return { ok: true, state: 'removed', removedRows, removedChunks, removedDirs, backupPath };
}

function _countCyberRows(conn: Database | null | undefined): number {
  if (!conn) return 0;
  try {
    const row = conn.prepare(`SELECT COUNT(*) n FROM skills WHERE ${CYBER_ROW_WHERE}`).get(...CYBER_ROW_PATTERNS);
    return row ? Number(row.n || 0) : 0;
  } catch (_) {
    return 0;
  }
}

/**
 * Clean up whatever a pre-2.2.20 install left behind.
 *
 * Upgrade and migrate must not leave residue that makes `doctor --vps` fail
 * forever. Never touches an opted-in pack, and never takes a DB backup unless
 * there is something to delete.
 */
function purgeLegacyResidue(
  conn: Database | null = null,
  options: Omit<CyberPackRemoveOptions, 'conn'> = {}
): { purged: boolean; removedRows: number; removedChunks: number; removedDirs: string[] } | null {
  if (getState(conn) === 'opted-in') return null;

  const rows = _countCyberRows(conn);
  if (rows === 0 && !_hasResidue()) return null;

  const result = remove({ ...options, conn });
  return {
    purged: true,
    removedRows: result.removedRows,
    removedChunks: result.removedChunks,
    removedDirs: result.removedDirs
  };
}

/**
 * Machine-readable status.
 */
function status(conn: Database | null = null): {
  state: CyberPackState;
  rows: number;
  packDir: string;
  consent: string;
} {
  return {
    state: getState(conn),
    rows: _countCyberRows(conn),
    packDir: getPackDir(),
    consent: getConsentPath()
  };
}

export = {
  PACK_OWNER,
  PACK_DIR_NAME,
  PACK_ASSET_DIR,
  MIGRATION_ID,
  CONSENT_TEXT,
  getPackDir,
  getConsentPath,
  getManifestPath,
  getSkillsDir,
  getState,
  install,
  remove,
  purgeLegacyResidue,
  status,
  createTar,
  readTar
};
