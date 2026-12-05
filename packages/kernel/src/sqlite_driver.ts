/**
 * Synchronous SQLite driver for Konoha built on Node's bundled `node:sqlite`.
 * Exposes the better-sqlite3-compatible surface without native addons.
 */

import * as fs from 'node:fs';
import type * as NodeSqlite from 'node:sqlite';
import { getConfigValue } from './config_access';

const SQLITE_EXPERIMENTAL_WARNING = 'SQLite is an experimental feature';
const NAMED_PARAMETER = /[:@$]([A-Za-z_][A-Za-z0-9_]*)/g;
const DEFAULT_BUSY_TIMEOUT_MS = Number(getConfigValue('sqlite_busy_timeout_ms')) || 5000;

interface DatabaseOptions {
  readonly?: boolean;
  readOnly?: boolean;
  fileMustExist?: boolean;
  timeout?: number;
  uri?: boolean;
}

interface PragmaOptions {
  simple?: boolean;
}

// node:sqlite prints an ExperimentalWarning on first load; suppress only that notice during load.
function loadNodeSqlite(): typeof NodeSqlite {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function emitWarningWithoutSqliteNotice(
    warning: string | Error,
    ...rest: unknown[]
  ): void {
    const text = typeof warning === 'string' ? warning : (warning?.message || '');
    if (text.includes(SQLITE_EXPERIMENTAL_WARNING)) return;
    (originalEmitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
  };
  try {
    return require('node:sqlite') as typeof NodeSqlite;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Konoha requires Node.js >= 24.0.0 with the built-in node:sqlite module (${msg})`);
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

const { DatabaseSync } = loadNodeSqlite();

function isNamedParameterObject(value: unknown): value is Record<string, unknown> {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && !ArrayBuffer.isView(value)
    && !(value instanceof ArrayBuffer)
    && !(value instanceof Date)
    && !(value instanceof RegExp);
}

function toBindable(value: unknown): NodeSqlite.SQLInputValue {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value as NodeSqlite.SQLInputValue;
}

// node:sqlite returns null-prototype rows and Uint8Array blobs; normalize to plain objects & Buffers.
function normalizeRow(row: Record<string, unknown> | undefined | null): Record<string, unknown> | undefined | null {
  if (row === undefined || row === null) return row;
  const plain: Record<string, unknown> = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    plain[key] = value instanceof Uint8Array && !Buffer.isBuffer(value)
      ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      : value;
  }
  return plain;
}

class Statement {
  private readonly _statement: NodeSqlite.StatementSync;
  private _parameterNames: Set<string> | null = null;
  readonly source: string;

  constructor(statement: NodeSqlite.StatementSync) {
    this._statement = statement;
    this.source = statement.sourceSQL;
  }

  private _namesInSql(): Set<string> {
    if (!this._parameterNames) {
      this._parameterNames = new Set<string>();
      for (const match of this.source.matchAll(NAMED_PARAMETER)) {
        if (match[1]) this._parameterNames.add(match[1]);
      }
    }
    return this._parameterNames;
  }

  private _pickNamed(params: Record<string, unknown>): Record<string, NodeSqlite.SQLInputValue> {
    const names = this._namesInSql();
    const picked: Record<string, NodeSqlite.SQLInputValue> = {};
    for (const key of Object.keys(params)) {
      if (names.has(key)) picked[key] = toBindable(params[key]);
    }
    return picked;
  }

  private _splitBindArgs(args: unknown[]): {
    named: Record<string, NodeSqlite.SQLInputValue> | null;
    positional: NodeSqlite.SQLInputValue[];
  } {
    const positional: NodeSqlite.SQLInputValue[] = [];
    let named: Record<string, NodeSqlite.SQLInputValue> | null = null;
    for (const arg of args.flat()) {
      if (isNamedParameterObject(arg)) named = this._pickNamed(arg);
      else positional.push(toBindable(arg));
    }
    return { named, positional };
  }

  run(...args: unknown[]): NodeSqlite.StatementResultingChanges {
    const { named, positional } = this._splitBindArgs(args);
    return named ? this._statement.run(named, ...positional) : this._statement.run(...positional);
  }

  get(...args: unknown[]): Record<string, unknown> | undefined {
    const { named, positional } = this._splitBindArgs(args);
    const row = (named ? this._statement.get(named, ...positional) : this._statement.get(...positional)) as Record<string, unknown> | undefined;
    return normalizeRow(row) ?? undefined;
  }

  all<T = Record<string, unknown>>(...args: unknown[]): T[] {
    const { named, positional } = this._splitBindArgs(args);
    const rows = (named ? this._statement.all(named, ...positional) : this._statement.all(...positional)) as Record<string, unknown>[];
    return rows.map((row) => normalizeRow(row) || {}) as T[];
  }

  *iterate(...args: unknown[]): IterableIterator<Record<string, unknown>> {
    const { named, positional } = this._splitBindArgs(args);
    const iter = named ? this._statement.iterate(named, ...positional) : this._statement.iterate(...positional);
    for (const row of iter) {
      yield normalizeRow(row as Record<string, unknown>) || {};
    }
  }
}

function _buildTransactionWrapper<Args extends unknown[], Result>(
  database: Database,
  fn: (...args: Args) => Result
): (...args: Args) => Result {
  return function runTransaction(this: unknown, ...args: Args): Result {
    return database._runTransaction(fn, this, args);
  };
}

class Database {
  static Database = Database;
  static normalizeRow = normalizeRow;

  private readonly _db: NodeSqlite.DatabaseSync;
  private _savepointDepth = 0;
  readonly name: string;
  readonly readonly: boolean;
  readonly memory: boolean;

  constructor(filename = ':memory:', options: DatabaseOptions = {}) {
    const readOnly = Boolean(options.readonly || options.readOnly);
    const isUriOrMemory = Boolean(options.uri) || filename === ':memory:' || filename.startsWith('file:');
    if (options.fileMustExist && !isUriOrMemory && !fs.existsSync(filename)) {
      throw new Error(`unable to open database file: ${filename}`);
    }
    this._db = new DatabaseSync(filename, { readOnly, allowExtension: true });
    this.name = filename;
    this.readonly = readOnly;
    this.memory = filename === ':memory:';
    let timeout = DEFAULT_BUSY_TIMEOUT_MS;
    if (options.timeout !== undefined) {
      if (typeof options.timeout !== 'number' || !Number.isInteger(options.timeout) || options.timeout < 0) {
        throw new RangeError(`Invalid SQLite busy timeout: ${String(options.timeout)}`);
      }
      timeout = options.timeout;
    }
    this._execSql(`PRAGMA busy_timeout = ${timeout}`);
    this._execSql('PRAGMA foreign_keys = ON');
  }

  private _execSql(sql: string): this {
    this._db.exec(sql);
    return this;
  }

  get open(): boolean {
    return this._db.isOpen;
  }

  get inTransaction(): boolean {
    return this._db.isTransaction;
  }

  prepare(sql: string): Statement {
    return new Statement(this._db.prepare(sql));
  }

  exec(sql: string): this {
    return this._execSql(sql);
  }

  pragma(source: string, options: PragmaOptions = {}): unknown {
    const rows = this.prepare(`PRAGMA ${source}`).all();
    if (!options.simple) return rows;
    return rows.length > 0 ? Object.values(rows[0])[0] : undefined;
  }

  transaction<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result {
    return _buildTransactionWrapper(this, fn);
  }

  _runTransaction<Args extends unknown[], Result>(
    fn: (...args: Args) => Result,
    thisArg: unknown,
    args: Args
  ): Result {
    const nested = this._db.isTransaction;
    const savepoint = `konoha_sp_${this._savepointDepth}`;
    this._execSql(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
    this._savepointDepth += 1;
    try {
      const result = fn.apply(thisArg, args);
      this._execSql(nested ? `RELEASE ${savepoint}` : 'COMMIT');
      return result;
    } catch (err) {
      if (this._db.isTransaction) {
        try {
          this._execSql(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
        } catch (rollbackErr) {
          process.stderr.write(`[sqlite_driver] Rollback failed after transaction error: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}\n`);
        }
      }
      throw err;
    } finally {
      this._savepointDepth -= 1;
    }
  }

  loadExtension(file: string): this {
    if (typeof file !== 'string' || file.length === 0) {
      throw new TypeError('Extension path must be a non-empty string');
    }
    this._db.enableLoadExtension(true);
    try {
      this._db.loadExtension(file);
    } finally {
      this._db.enableLoadExtension(false);
    }
    return this;
  }

  close(): this {
    if (this._db.isOpen) this._db.close();
    return this;
  }
}

export = Database;
