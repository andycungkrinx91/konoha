/**
 * src/db_recovery_salvage.ts — Constrained Pure-SQLite Salvage Pipeline.
 *
 * Replaces external `sqlite3` CLI `.recover` shell invocations with an isolated,
 * in-process `node:sqlite` (`DatabaseSync`) salvage engine. Never spawns a shell
 * or external binary, never executes raw SQL strings from untrusted databases,
 * disables extensions and trusted_schema, and transfers salvaged records strictly
 * through parameterized prepared statements.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as NodeSqlite from 'node:sqlite';

const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';
const VALID_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const ALLOWED_COL_TYPE_RE = /^(?:INTEGER|INT|TINYINT|SMALLINT|BIGINT|TEXT|CLOB|VARCHAR|NVARCHAR|CHAR|REAL|DOUBLE|FLOAT|BLOB|NUMERIC|DECIMAL|BOOLEAN|DATE|DATETIME|TIMESTAMP)(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?$/i;
const SAFE_DEFAULT_RE = /^(?:NULL|TRUE|FALSE|CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP|-?\d+(?:\.\d+)?|'(?:[^'\x00-\x1f]|'')*')$/i;
const FORBIDDEN_DDL_RE = /\b(?:ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|ANALYZE|LOAD_EXTENSION|FTS3_TOKENIZER|RTREE|TRIGGER|VIEW|TEMP|TEMPORARY)\b|--|\/\*/i;
const FTS5_SHADOW_SUFFIXES = ['_data', '_idx', '_content', '_docsize', '_config'] as const;

export interface RejectedObjectEntry {
  name: string;
  type: string;
  reason: string;
}

export interface TableDdlFailure {
  ok: false;
  reason: string;
}

export interface TableDdlSuccess {
  ok: true;
  tableName: string;
  columnNames: string[];
  createSql: string;
}

export type TableDdlResult = TableDdlFailure | TableDdlSuccess;

export interface SalvagePassResult {
  ok: boolean;
  tables: number;
  rows: number;
  rejectedObjects: RejectedObjectEntry[];
  reason?: string;
}

export interface SalvageOptions {
  stagingDir?: string;
}

interface SqliteColumnRow {
  name?: unknown;
  type?: unknown;
  notnull?: unknown;
  pk?: unknown;
  dflt_value?: unknown;
}

interface SanitizedColumnSpec {
  name: string;
  pkOrder: number;
  isIntegerPk: boolean;
  ddl: string;
}

interface SalvageErrorLike {
  message?: string;
  code?: string;
  errcode?: string;
  errstr?: string;
}

function loadDatabaseSync(): typeof NodeSqlite.DatabaseSync {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function suppressSqliteWarning(
    warning: string | Error,
    ...rest: unknown[]
  ): void {
    const text = typeof warning === 'string'
      ? warning
      : String((warning && typeof warning === 'object' && 'message' in warning && warning.message) || '');
    if (text.includes('SQLite is an experimental feature')) return;
    Reflect.apply(originalEmitWarning, process, [warning, ...rest]);
  } as typeof process.emitWarning;
  try {
    return (require('node:sqlite') as typeof NodeSqlite).DatabaseSync;
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

function quoteIdent(ident: string): string {
  if (!VALID_IDENT_RE.test(ident)) {
    throw new Error(`Invalid SQLite identifier rejected: ${ident}`);
  }
  return `"${ident}"`;
}

function isFts5ShadowTable(tableName: string, ftsTableNames: readonly string[]): boolean {
  const lower = tableName.toLowerCase();
  for (const ftsName of ftsTableNames) {
    const prefix = ftsName.toLowerCase();
    for (const suffix of FTS5_SHADOW_SUFFIXES) {
      if (lower === `${prefix}${suffix}`) return true;
    }
  }
  return false;
}

function openHardenedSource(dbPath: string): NodeSqlite.DatabaseSync {
  const DatabaseSync = loadDatabaseSync();
  const db = new DatabaseSync(dbPath, { readOnly: true, allowExtension: false });
  db.exec('PRAGMA trusted_schema = OFF;');
  db.exec('PRAGMA query_only = ON;');
  db.exec('PRAGMA foreign_keys = OFF;');
  return db;
}

function openHardenedTarget(dbPath: string): NodeSqlite.DatabaseSync {
  const DatabaseSync = loadDatabaseSync();
  const db = new DatabaseSync(dbPath, { allowExtension: false });
  db.exec('PRAGMA trusted_schema = OFF;');
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('PRAGMA synchronous = FULL;');
  return db;
}

function buildSynthesizedHeader(fileSize: number): Buffer {
  const pageSize: number = (fileSize >= 1024 && fileSize % 1024 === 0 && fileSize % 4096 !== 0) ? 1024 : 4096;
  const pageCount = Math.max(1, Math.floor(fileSize / pageSize));
  const hdr = Buffer.alloc(100, 0);
  hdr.write(SQLITE_HEADER_MAGIC, 0, 'utf8');
  hdr.writeUInt16BE(pageSize === 65536 ? 1 : pageSize, 16);
  hdr[18] = 1;
  hdr[19] = 1;
  hdr[20] = 0;
  hdr[21] = 64;
  hdr[22] = 32;
  hdr[23] = 32;
  hdr.writeUInt32BE(1, 24);
  hdr.writeUInt32BE(pageCount, 28);
  hdr.writeUInt32BE(4, 44);
  hdr.writeUInt32BE(1, 56);
  hdr.writeUInt32BE(1, 92);
  hdr.writeUInt32BE(3046000, 96);
  return hdr;
}

function createHeaderRepairedProbe(sourceDb: string, stagingDir: string): string | null {
  try {
    const raw = fs.readFileSync(sourceDb);
    if (raw.length < 100) return null;
    const repaired = Buffer.from(raw);
    const hdr = buildSynthesizedHeader(repaired.length);
    hdr.copy(repaired, 0, 0, 100);
    const probePath = path.join(stagingDir, 'header_repaired_probe.db');
    fs.writeFileSync(probePath, repaired, { mode: 0o600 });
    return probePath;
  } catch {
    return null;
  }
}

/**
 * A schema row whose SQL text carries a second statement is refused outright by
 * some SQLite builds while they initialise the schema, which makes the whole
 * file unreadable — not just the offending table. SQLite names the object in the
 * error, so the tail can be commented out in a private copy: the page layout
 * stays byte-for-byte identical, the rest of the database becomes readable, and
 * the repaired table is still rejected by `buildSafeTableDdl` because the
 * comment remains part of its DDL.
 */
function createSchemaNeutralizedProbe(
  sourceDb: string,
  stagingDir: string,
  objectName: string
): string | null {
  const name = String(objectName || '').trim();
  if (!VALID_IDENT_RE.test(name)) return null;
  try {
    const raw = fs.readFileSync(sourceDb);
    const candidates = [
      `CREATE TABLE ${name}`,
      `CREATE TABLE "${name}"`,
      `CREATE TABLE [${name}]`,
      `CREATE TABLE \`${name}\``
    ];
    let start = -1;
    for (const candidate of candidates) {
      start = raw.indexOf(Buffer.from(candidate, 'utf8'));
      if (start !== -1) break;
    }
    if (start === -1) return null;

    // Stop at the record boundary: a NUL byte means the scan left this row, and
    // flipping a byte there would corrupt an unrelated page.
    const limit = Math.min(raw.length - 1, start + 8192);
    let semi = -1;
    for (let i = start; i < limit; i++) {
      if (raw[i] === 0x00) break;
      if (raw[i] === 0x3b) { semi = i; break; }
    }
    if (semi === -1 || semi + 1 >= raw.length) return null;
    if (raw[semi + 1] < 0x20 || raw[semi + 1] > 0x7e) return null;

    raw[semi] = 0x2d;
    raw[semi + 1] = 0x2d;
    const probePath = path.join(stagingDir, 'schema_neutralized_probe.db');
    fs.writeFileSync(probePath, raw, { mode: 0o600 });
    return probePath;
  } catch {
    return null;
  }
}

function sanitizeColumnSpec(col: SqliteColumnRow): SanitizedColumnSpec | null {
  const name = String(col.name || '').trim();
  if (!VALID_IDENT_RE.test(name)) return null;

  const rawType = String(col.type || '').trim();
  const cleanType = ALLOWED_COL_TYPE_RE.test(rawType) ? rawType.toUpperCase() : 'BLOB';
  const finalType = rawType === '' ? '' : cleanType;

  const parts = [quoteIdent(name)];
  if (finalType) parts.push(finalType);
  if (Number(col.notnull) === 1 && Number(col.pk) === 0) {
    parts.push('NOT NULL');
  }
  if (col.dflt_value !== null && col.dflt_value !== undefined) {
    const dflt = String(col.dflt_value).trim();
    if (SAFE_DEFAULT_RE.test(dflt)) {
      parts.push(`DEFAULT ${dflt}`);
    }
  }
  return {
    name,
    pkOrder: Number(col.pk) || 0,
    isIntegerPk: finalType === 'INTEGER' && Number(col.pk) === 1,
    ddl: parts.join(' ')
  };
}

function buildSafeTableDdl(
  sourceConn: NodeSqlite.DatabaseSync,
  tableName: string,
  rawSql: string
): TableDdlResult {
  if (!VALID_IDENT_RE.test(tableName) || tableName.toLowerCase().startsWith('sqlite_')) {
    return { ok: false, reason: `Invalid or reserved table name: ${tableName}` };
  }
  const trimmedSql = String(rawSql || '').trim().replace(/;+\s*$/, '');
  if (!trimmedSql || trimmedSql.includes(';') || FORBIDDEN_DDL_RE.test(trimmedSql)) {
    return { ok: false, reason: `Rejected unsafe DDL in table ${tableName}` };
  }
  if (!/^CREATE\s+TABLE\b/i.test(trimmedSql)) {
    return { ok: false, reason: `Unsupported table construct for ${tableName}` };
  }

  let columns: SqliteColumnRow[] = [];
  try {
    columns = sourceConn.prepare(`PRAGMA table_info(${quoteIdent(tableName)})`).all() as SqliteColumnRow[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `table_info failed for ${tableName}: ${msg}` };
  }
  if (!Array.isArray(columns) || columns.length === 0) {
    return { ok: false, reason: `Table ${tableName} has no readable columns` };
  }

  const sanitizedCols: SanitizedColumnSpec[] = [];
  for (const col of columns) {
    const spec = sanitizeColumnSpec(col);
    if (!spec) {
      return { ok: false, reason: `Invalid column definition in table ${tableName}` };
    }
    sanitizedCols.push(spec);
  }

  const pkCols = sanitizedCols.filter((c) => c.pkOrder > 0).sort((a, b) => a.pkOrder - b.pkOrder);
  const colDefs = sanitizedCols.map((c) => {
    if (pkCols.length === 1 && c.pkOrder === 1) {
      return `${c.ddl} PRIMARY KEY`;
    }
    return c.ddl;
  });
  if (pkCols.length > 1) {
    colDefs.push(`PRIMARY KEY (${pkCols.map((c) => quoteIdent(c.name)).join(', ')})`);
  }

  return {
    ok: true,
    tableName,
    columnNames: sanitizedCols.map((c) => c.name),
    createSql: `CREATE TABLE ${quoteIdent(tableName)} (${colDefs.join(', ')})`
  };
}

function toSafeCellValue(val: unknown): NodeSqlite.SQLInputValue {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number' || typeof val === 'bigint' || typeof val === 'string') return val;
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) return val;
  return String(val);
}

function salvageTableRows(
  sourceConn: NodeSqlite.DatabaseSync,
  targetConn: NodeSqlite.DatabaseSync,
  tableSpec: TableDdlSuccess
): number {
  const qTable = quoteIdent(tableSpec.tableName);
  const qCols = tableSpec.columnNames.map(quoteIdent).join(', ');
  const placeholders = tableSpec.columnNames.map(() => '?').join(', ');
  const insertStmt = targetConn.prepare(
    `INSERT OR IGNORE INTO ${qTable} (${qCols}) VALUES (${placeholders})`
  );

  let insertedCount = 0;
  const seenRowids = new Set<string>();

  const insertRowObject = (row: unknown): void => {
    if (!row || typeof row !== 'object') return;
    const rec = row as Record<string, unknown>;
    if (rec._salvage_rowid !== undefined && rec._salvage_rowid !== null) {
      const rid = String(rec._salvage_rowid);
      if (seenRowids.has(rid)) return;
      seenRowids.add(rid);
    }
    const vals = tableSpec.columnNames.map((col) => toSafeCellValue(rec[col]));
    const res = insertStmt.run(...vals);
    if (res && Number(res.changes) > 0) insertedCount += Number(res.changes);
  };

  let forwardFailed = false;
  try {
    const stmt = sourceConn.prepare(`SELECT rowid AS _salvage_rowid, ${qCols} FROM ${qTable}`);
    for (const row of stmt.iterate()) {
      insertRowObject(row);
    }
  } catch {
    forwardFailed = true;
  }

  if (!forwardFailed) return insertedCount;

  try {
    const revStmt = sourceConn.prepare(`SELECT rowid AS _salvage_rowid, ${qCols} FROM ${qTable} ORDER BY rowid DESC`);
    for (const row of revStmt.iterate()) {
      insertRowObject(row);
    }
  } catch {
    // Continue to point-probe salvage
  }

  try {
    const probeStmt = sourceConn.prepare(`SELECT rowid AS _salvage_rowid, ${qCols} FROM ${qTable} WHERE rowid = ?`);
    for (let id = 1; id <= 500; id++) {
      if (seenRowids.has(String(id))) continue;
      try {
        const row = probeStmt.get(id);
        if (row) insertRowObject(row);
      } catch {
        // Skip damaged page containing this rowid
      }
    }
  } catch {
    // WITHOUT ROWID or unreadable B-tree root
  }

  return insertedCount;
}

interface SchemaCatalog {
  userTables: Array<{ name: string; sql: string }>;
  ftsTables: string[];
  rejectedObjects: RejectedObjectEntry[];
}

function readSchemaCatalog(sourceConn: NodeSqlite.DatabaseSync): SchemaCatalog {
  const masterRows = sourceConn.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
  ).all() as Array<Record<string, unknown>>;

  const rejectedObjects: RejectedObjectEntry[] = [];
  const ftsTables: string[] = [];
  const candidateTables: Array<{ name: string; sql: string }> = [];

  for (const row of masterRows) {
    const objType = String(row.type || '').toLowerCase();
    const objName = String(row.name || '');
    const objSql = String(row.sql || '');

    if (objType === 'trigger' || objType === 'view') {
      rejectedObjects.push({ name: objName, type: objType, reason: `Executable schema object (${objType}) omitted` });
      continue;
    }
    if (objType !== 'table') continue;

    if (/^CREATE\s+VIRTUAL\s+TABLE\b/i.test(objSql)) {
      if (/USING\s+fts5\s*\(/i.test(objSql) && VALID_IDENT_RE.test(objName)) {
        ftsTables.push(objName);
      } else {
        rejectedObjects.push({ name: objName, type: 'virtual_table', reason: 'Untrusted virtual table module rejected' });
      }
      continue;
    }
    candidateTables.push({ name: objName, sql: objSql });
  }

  const userTables = candidateTables.filter((t) => !isFts5ShadowTable(t.name, ftsTables));
  return { userTables, ftsTables, rejectedObjects };
}

/** Builds the safe DDL for every user table, recording the ones it must reject. */
function _collectValidSpecs(sourceConn: NodeSqlite.DatabaseSync, catalog: SchemaCatalog): TableDdlSuccess[] {
  const validSpecs: TableDdlSuccess[] = [];
  for (const tbl of catalog.userTables) {
    const spec = buildSafeTableDdl(sourceConn, tbl.name, tbl.sql);
    if (spec.ok) {
      validSpecs.push(spec);
    } else {
      catalog.rejectedObjects.push({ name: tbl.name, type: 'table', reason: spec.reason });
    }
  }
  return validSpecs;
}

/**
 * Copies one table inside its own savepoint. One unusable table must not abort
 * the pass: a single DDL or INSERT that the target rejects (an unusual
 * collation, a STRICT/UPSERT edge, a platform-specific parser difference) used
 * to discard every row rescued up to that point.
 */
function _salvageOneTable(
  sourceConn: NodeSqlite.DatabaseSync,
  targetConn: NodeSqlite.DatabaseSync,
  spec: TableDdlSuccess
): { rows: number; error?: string } {
  targetConn.exec('SAVEPOINT salvage_table;');
  try {
    targetConn.exec(spec.createSql);
    const rows = salvageTableRows(sourceConn, targetConn, spec);
    targetConn.exec('RELEASE salvage_table;');
    return { rows };
  } catch (err) {
    try {
      targetConn.exec('ROLLBACK TO salvage_table;');
      targetConn.exec('RELEASE salvage_table;');
    } catch { /* the savepoint is gone; the enclosing transaction still commits */ }
    return { rows: 0, error: _describeError(err) };
  }
}

function executeSalvagePass(sourcePath: string, targetPath: string): SalvagePassResult {
  let sourceConn: NodeSqlite.DatabaseSync | null = null;
  let targetConn: NodeSqlite.DatabaseSync | null = null;
  try {
    sourceConn = openHardenedSource(sourcePath);
    const catalog = readSchemaCatalog(sourceConn);
    const validSpecs = _collectValidSpecs(sourceConn, catalog);

    if (validSpecs.length === 0) {
      return { ok: false, tables: 0, rows: 0, rejectedObjects: catalog.rejectedObjects };
    }

    if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    targetConn = openHardenedTarget(targetPath);

    let totalRows = 0;
    let salvagedTables = 0;
    targetConn.exec('BEGIN IMMEDIATE;');
    for (const spec of validSpecs) {
      const attempt = _salvageOneTable(sourceConn, targetConn, spec);
      if (attempt.error) {
        catalog.rejectedObjects.push({
          name: spec.tableName,
          type: 'table',
          reason: `table could not be recreated in the target: ${attempt.error}`
        });
        continue;
      }
      totalRows += attempt.rows;
      salvagedTables += 1;
    }
    targetConn.exec('COMMIT;');

    if (salvagedTables === 0) {
      return {
        ok: false,
        tables: 0,
        rows: 0,
        rejectedObjects: catalog.rejectedObjects,
        reason: 'no table could be recreated in the target database'
      };
    }

    return {
      ok: true,
      tables: salvagedTables,
      rows: totalRows,
      rejectedObjects: catalog.rejectedObjects
    };
  } catch (err) {
    return { ok: false, tables: 0, rows: 0, rejectedObjects: [], reason: _describeError(err) };
  } finally {
    if (sourceConn && sourceConn.isOpen) { try { sourceConn.close(); } catch { /* ignore */ } }
    if (targetConn && targetConn.isOpen) { try { targetConn.close(); } catch { /* ignore */ } }
  }
}

/**
 * A reason-less failure is unreportable: the macOS CI leg returned
 * `{ok:false, tables:0, rows:0}` and there was nothing to act on. Every failure
 * path carries the underlying message plus the sqlite error code when present.
 */
function _describeError(err: unknown): string {
  if (!err) return 'unknown error';
  const e = typeof err === 'object' ? (err as SalvageErrorLike) : null;
  const message = (e && typeof e.message === 'string' && e.message) ? e.message : String(err);
  const code = e ? (e.code || e.errcode || e.errstr) : undefined;
  return code ? `${message} (${code})` : message;
}

function _malformedSchemaObject(reason: string | undefined): string | null {
  const match = /malformed database schema \(([^)]+)\)/.exec(String(reason || ''));
  return match ? match[1] : null;
}

function salvageViaNeutralizedSchema(
  sourceDb: string,
  targetDb: string,
  stagingDir: string,
  reason: string | undefined
): SalvagePassResult | null {
  const objectName = _malformedSchemaObject(reason);
  if (!objectName) return null;
  const neutralizedPath = createSchemaNeutralizedProbe(sourceDb, stagingDir, objectName);
  if (!neutralizedPath) return null;
  try {
    const res = executeSalvagePass(neutralizedPath, targetDb);
    return res.ok ? res : null;
  } finally {
    try {
      if (fs.existsSync(neutralizedPath)) fs.unlinkSync(neutralizedPath);
    } catch { /* best-effort cleanup */ }
  }
}

function salvageDatabase(sourceDb: string, targetDb: string, options: SalvageOptions = {}): SalvagePassResult {
  const directRes = executeSalvagePass(sourceDb, targetDb);
  if (directRes.ok) {
    return directRes;
  }

  const stagingDir = options.stagingDir || path.dirname(targetDb);

  const neutralizedRes = salvageViaNeutralizedSchema(sourceDb, targetDb, stagingDir, directRes.reason);
  if (neutralizedRes) return neutralizedRes;

  const probePath = createHeaderRepairedProbe(sourceDb, stagingDir);
  if (!probePath) {
    return directRes;
  }

  try {
    return executeSalvagePass(probePath, targetDb);
  } finally {
    try {
      if (fs.existsSync(probePath)) fs.unlinkSync(probePath);
    } catch { /* best-effort cleanup */ }
  }
}

export {
  salvageDatabase,
  buildSafeTableDdl,
  createSchemaNeutralizedProbe,
  salvageViaNeutralizedSchema,
  quoteIdent
};
