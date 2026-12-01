/**
 * SQLite-backed LangGraph checkpoint saver (`lg_checkpoints` / `lg_writes`) with sync helpers.
 */

import type { KernelSqliteDatabaseInstance } from '@konoha/kernel';
import { loadHostNodePackageOptional, loadKernel } from './workspace_bridge.js';

type Database = KernelSqliteDatabaseInstance;
type Statement = ReturnType<Database['prepare']>;
const DatabaseCtor = loadKernel().loadSqliteDriver();

export type ChannelVersion = number | string;
export type ChannelVersions = Record<string, ChannelVersion>;

export interface SerializerProtocol {
  dumpsTyped(data: unknown): Promise<[string, Uint8Array]>;
  loadsTyped(type: string, data: Uint8Array | string): Promise<any>;
}

export type PendingWrite<Channel = string> = [Channel, unknown];
export type CheckpointPendingWrite<TaskId = string> = [TaskId, ...PendingWrite<string>];

export interface Checkpoint<N extends string = string, C extends string = string> {
  v: number;
  id: string;
  ts: string;
  channel_values: Record<C, unknown>;
  channel_versions: Record<C, ChannelVersion>;
  versions_seen: Record<N, Record<C, ChannelVersion>>;
}

export interface ReadonlyCheckpoint extends Readonly<Checkpoint> {
  readonly channel_values: Readonly<Record<string, unknown>>;
  readonly channel_versions: Readonly<Record<string, ChannelVersion>>;
  readonly versions_seen: Readonly<Record<string, Readonly<Record<string, ChannelVersion>>>>;
}

export type CheckpointMetadata<ExtraProperties extends object = object> = {
  source: 'input' | 'loop' | 'update' | 'fork';
  step: number;
  parents: Record<string, string>;
  counters_since_delta_snapshot?: Record<string, [number, number]>;
} & ExtraProperties;

export type DeltaChannelHistory = {
  writes: CheckpointPendingWrite[];
  seed?: unknown;
};

export interface RunnableConfig {
  configurable?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface CheckpointTuple {
  config: RunnableConfig;
  checkpoint: Checkpoint;
  metadata?: CheckpointMetadata;
  parentConfig?: RunnableConfig;
  pendingWrites?: CheckpointPendingWrite[];
}

export interface CheckpointListOptions {
  limit?: number;
  before?: RunnableConfig;
  filter?: Record<string, any>;
}

export type WritesSortKey = readonly [string, string, number];

export interface BaseCheckpointSaverInstance<V extends string | number = number> {
  serde: SerializerProtocol;
  toJSON(): string;
  get(config: RunnableConfig): Promise<Checkpoint | undefined>;
  getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined>;
  list(config: RunnableConfig, options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple>;
  put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    newVersions: ChannelVersions
  ): Promise<RunnableConfig>;
  putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string, taskPath?: string): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
  getDeltaChannelHistory(options: {
    config: RunnableConfig;
    channels: string[];
  }): Promise<Record<string, DeltaChannelHistory>>;
  getNextVersion(current: V | undefined): V;
}

interface LangGraphCheckpointPkg {
  BaseCheckpointSaver: new <V extends string | number = number>(
    serde?: SerializerProtocol
  ) => BaseCheckpointSaverInstance<V>;
  writesSortKey: (taskPath: string, taskId?: string, idx?: number) => WritesSortKey;
  compareWritesSortKeys: (a: WritesSortKey, b: WritesSortKey) => number;
  TASKS: string;
  WRITES_IDX_MAP: Record<string, number>;
  copyCheckpoint: (checkpoint: ReadonlyCheckpoint) => Checkpoint;
  maxChannelVersion: (...versions: Array<number | string>) => number | string;
}

function missingLangGraphError(): never {
  throw new Error('@langchain/langgraph-checkpoint is not installed');
}

class MissingLangGraphCheckpointSaver<V extends string | number = number> implements BaseCheckpointSaverInstance<V> {
  serde: SerializerProtocol = {
    dumpsTyped: async () => missingLangGraphError(),
    loadsTyped: async () => missingLangGraphError()
  };
  constructor(_serde?: SerializerProtocol) {
    throw new Error('@langchain/langgraph-checkpoint is required to instantiate KonohaCheckpointSaver');
  }
  toJSON(): string { return missingLangGraphError(); }
  async get(): Promise<Checkpoint | undefined> { return missingLangGraphError(); }
  async getTuple(): Promise<CheckpointTuple | undefined> { return missingLangGraphError(); }
  list(): AsyncGenerator<CheckpointTuple> { return missingLangGraphError(); }
  async put(): Promise<RunnableConfig> { return missingLangGraphError(); }
  async putWrites(): Promise<void> { missingLangGraphError(); }
  async deleteThread(): Promise<void> { missingLangGraphError(); }
  async getDeltaChannelHistory(): Promise<Record<string, DeltaChannelHistory>> { return missingLangGraphError(); }
  getNextVersion(): V { return missingLangGraphError(); }
}

const langGraphPkg = loadHostNodePackageOptional<LangGraphCheckpointPkg>('@langchain/langgraph-checkpoint');
const BaseCheckpointSaver: LangGraphCheckpointPkg['BaseCheckpointSaver'] = langGraphPkg?.BaseCheckpointSaver ?? MissingLangGraphCheckpointSaver;
const writesSortKey: LangGraphCheckpointPkg['writesSortKey'] = langGraphPkg?.writesSortKey ?? (() => missingLangGraphError());
const compareWritesSortKeys: LangGraphCheckpointPkg['compareWritesSortKeys'] = langGraphPkg?.compareWritesSortKeys ?? (() => 0);
const TASKS = langGraphPkg?.TASKS ?? '__pregel_tasks';
const WRITES_IDX_MAP = langGraphPkg?.WRITES_IDX_MAP ?? {};
const copyCheckpoint = langGraphPkg?.copyCheckpoint ?? ((c: ReadonlyCheckpoint) => ({ ...c }));
const maxChannelVersion = langGraphPkg?.maxChannelVersion ?? ((...v: Array<number | string>) => v[0] ?? 0);

interface PendingWriteColumnRow {
  task_id: string;
  channel: string;
  type: string | null;
  value: string | null;
  task_path?: string | null;
  idx?: number | null;
}

interface PendingSendRow {
  type: string;
  value: string;
}

interface CheckpointDbRow {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  type: string | null;
  checkpoint: string | Uint8Array | Buffer;
  metadata: string | Uint8Array | Buffer;
  pending_writes?: string | null;
}

export interface SyncCheckpointResult {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  checkpoint: Record<string, unknown>;
  metadata: Record<string, unknown>;
}

export interface PutCheckpointSyncInput {
  threadId?: string;
  checkpointNs?: string;
  checkpointId?: string | null;
  parentCheckpointId?: string | null;
  channelValues?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface PutCheckpointSyncResult {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
}

const SQL_CREATE_CHECKPOINTS = `
CREATE TABLE IF NOT EXISTS lg_checkpoints (
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  parent_checkpoint_id TEXT,
  type TEXT,
  checkpoint BLOB,
  metadata BLOB,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);`;

const SQL_CREATE_WRITES = `
CREATE TABLE IF NOT EXISTS lg_writes (
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  task_path TEXT NOT NULL DEFAULT '',
  idx INTEGER NOT NULL,
  channel TEXT NOT NULL,
  type TEXT,
  value BLOB,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);`;

const SQL_ALTER_WRITES = `ALTER TABLE lg_writes ADD COLUMN task_path TEXT NOT NULL DEFAULT ''`;

const SQL_INSERT_CHECKPOINT = `
INSERT OR REPLACE INTO lg_checkpoints
  (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata)
VALUES (?, ?, ?, ?, ?, ?, ?)`;

const SQL_INSERT_WRITES_REPLACE = `
INSERT OR REPLACE INTO lg_writes
  (thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx, channel, type, value)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const SQL_INSERT_WRITES_IGNORE = `
INSERT OR IGNORE INTO lg_writes
  (thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx, channel, type, value)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const SQL_DELETE_CHECKPOINTS = `DELETE FROM lg_checkpoints WHERE thread_id = ?`;
const SQL_DELETE_WRITES = `DELETE FROM lg_writes WHERE thread_id = ?`;

const SQL_MIGRATE_PENDING_SENDS = `
SELECT
  checkpoint_id,
  json_group_array(
    json_object('type', ps.type, 'value', CAST(ps.value AS TEXT))
  ) as pending_sends
FROM lg_writes as ps
WHERE ps.thread_id = ?
  AND ps.checkpoint_id = ?
  AND ps.channel = ?
ORDER BY ps.idx`;

function buildSelectSql(exactMatch: boolean, withPath: boolean): string {
  const pathExpr = withPath ? 'pw.task_path' : "''";
  const whereTail = exactMatch
    ? 'AND checkpoint_id = ?'
    : 'ORDER BY checkpoint_id DESC LIMIT 1';

  return `
SELECT
  thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata,
  (
    SELECT json_group_array(json_object(
      'task_id', pw.task_id, 'channel', pw.channel, 'type', pw.type,
      'value', CAST(pw.value AS TEXT), 'task_path', ${pathExpr}, 'idx', pw.idx
    ))
    FROM lg_writes as pw
    WHERE pw.thread_id = checkpoints.thread_id
      AND pw.checkpoint_ns = checkpoints.checkpoint_ns
      AND pw.checkpoint_id = checkpoints.checkpoint_id
  ) as pending_writes,
  (
    SELECT json_group_array(json_object(
      'type', ps.type, 'value', CAST(ps.value AS TEXT)
    ))
    FROM lg_writes as ps
    WHERE ps.thread_id = checkpoints.thread_id
      AND ps.checkpoint_ns = checkpoints.checkpoint_ns
      AND ps.checkpoint_id = checkpoints.parent_checkpoint_id
      AND ps.channel = ?
    ORDER BY ps.idx
  ) as pending_sends
FROM lg_checkpoints as checkpoints
WHERE thread_id = ? AND checkpoint_ns = ? ${whereTail}`;
}

function sortPendingWriteColumns(columns: readonly PendingWriteColumnRow[]): PendingWriteColumnRow[] {
  const keyed = columns.map((column) => ({
    key: writesSortKey(column.task_path ?? '', column.task_id, column.idx ?? 0),
    column,
  }));
  keyed.sort((a, b) => compareWritesSortKeys(a.key, b.key));
  return keyed.map(({ column }) => column);
}

function isReadonlyError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && 'code' in e && (e as { code?: unknown }).code === 'SQLITE_READONLY';
}

function isDuplicateColumnError(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    'message' in e &&
    String((e as { message?: unknown }).message).includes('duplicate column name')
  );
}

class KonohaCheckpointSaver extends BaseCheckpointSaver {
  db: Database;
  isSetup: boolean;
  _hasTaskPath: boolean;
  stmtLatest: Statement | null;
  stmtExact: Statement | null;
  stmtInsertCheckpoint: Statement | null;
  stmtInsertWritesReplace: Statement | null;
  stmtInsertWritesIgnore: Statement | null;
  stmtDeleteCheckpoints: Statement | null;
  stmtDeleteWrites: Statement | null;
  stmtMigratePendingSends: Statement | null;

  constructor(db: Database, serde?: SerializerProtocol) {
    super(serde);
    this.db = db;
    this.isSetup = false;
    this._hasTaskPath = true;
    this.stmtLatest = null;
    this.stmtExact = null;
    this.stmtInsertCheckpoint = null;
    this.stmtInsertWritesReplace = null;
    this.stmtInsertWritesIgnore = null;
    this.stmtDeleteCheckpoints = null;
    this.stmtDeleteWrites = null;
    this.stmtMigratePendingSends = null;
  }

  static fromConnString(connStringOrLocalPath: string, serde?: SerializerProtocol): KonohaCheckpointSaver {
    const db = new DatabaseCtor(connStringOrLocalPath);
    return new KonohaCheckpointSaver(db, serde);
  }

  setup(): void {
    if (this.isSetup) return;
    try {
      this.db.pragma('journal_mode=WAL');
    } catch (e) {
      if (!isReadonlyError(e)) throw e;
    }

    this.db.exec(SQL_CREATE_CHECKPOINTS);
    this.db.exec(SQL_CREATE_WRITES);

    try {
      this.db.exec(SQL_ALTER_WRITES);
    } catch (e) {
      if (isReadonlyError(e)) {
        this._hasTaskPath = false;
      } else if (!isDuplicateColumnError(e)) {
        throw e;
      }
    }

    this.stmtLatest = this.db.prepare(buildSelectSql(false, this._hasTaskPath));
    this.stmtExact = this.db.prepare(buildSelectSql(true, this._hasTaskPath));
    this.stmtInsertCheckpoint = this.db.prepare(SQL_INSERT_CHECKPOINT);
    this.stmtInsertWritesReplace = this.db.prepare(SQL_INSERT_WRITES_REPLACE);
    this.stmtInsertWritesIgnore = this.db.prepare(SQL_INSERT_WRITES_IGNORE);
    this.stmtDeleteCheckpoints = this.db.prepare(SQL_DELETE_CHECKPOINTS);
    this.stmtDeleteWrites = this.db.prepare(SQL_DELETE_WRITES);
    this.stmtMigratePendingSends = this.db.prepare(SQL_MIGRATE_PENDING_SENDS);

    this.isSetup = true;
  }

  async _parseRow(
    row: CheckpointDbRow
  ): Promise<{ checkpoint: Checkpoint; pendingWrites: CheckpointPendingWrite[]; metadata: CheckpointMetadata }> {
    const rawPendingWrites = JSON.parse(row.pending_writes || '[]') as PendingWriteColumnRow[];
    const pendingWrites: CheckpointPendingWrite[] = await Promise.all(
      sortPendingWriteColumns(rawPendingWrites).map(async (write): Promise<CheckpointPendingWrite> => [
        write.task_id,
        write.channel,
        await this.serde.loadsTyped(write.type ?? 'json', write.value ?? ''),
      ])
    );

    const checkpoint = (await this.serde.loadsTyped(row.type ?? 'json', row.checkpoint)) as Checkpoint;
    if (checkpoint.v < 4 && row.parent_checkpoint_id != null) {
      await this.migratePendingSends(checkpoint, row.thread_id, row.parent_checkpoint_id);
    }

    const metadata = (await this.serde.loadsTyped(row.type ?? 'json', row.metadata)) as CheckpointMetadata;
    return { checkpoint, pendingWrites, metadata };
  }

  override async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    this.setup();
    const { thread_id, checkpoint_ns = '', checkpoint_id } = config.configurable ?? {};
    const row = checkpoint_id
      ? (this.stmtExact as Statement).get(TASKS, thread_id, checkpoint_ns, checkpoint_id) as CheckpointDbRow | undefined
      : (this.stmtLatest as Statement).get(TASKS, thread_id, checkpoint_ns) as CheckpointDbRow | undefined;
    if (row === undefined) return undefined;

    let finalConfig = config;
    if (!checkpoint_id) {
      finalConfig = {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns,
          checkpoint_id: row.checkpoint_id,
        },
      };
    }
    if (finalConfig.configurable?.thread_id === undefined || finalConfig.configurable?.checkpoint_id === undefined) {
      throw new Error('Missing thread_id or checkpoint_id');
    }

    const { checkpoint, pendingWrites, metadata } = await this._parseRow(row);

    return {
      checkpoint,
      config: finalConfig,
      metadata,
      parentConfig: row.parent_checkpoint_id
        ? {
            configurable: {
              thread_id: row.thread_id,
              checkpoint_ns,
              checkpoint_id: row.parent_checkpoint_id,
            },
          }
        : undefined,
      pendingWrites,
    };
  }

  override async *list(config: RunnableConfig, options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple> {
    const { limit, before, filter } = options ?? {};
    this.setup();
    const thread_id = config.configurable?.thread_id as string | undefined;
    const checkpoint_ns = config.configurable?.checkpoint_ns as string | null | undefined;

    const baseSql = buildSelectSql(false, this._hasTaskPath);
    const fromIdx = baseSql.indexOf('FROM lg_checkpoints');
    const selectProjection = baseSql.slice(0, fromIdx);

    let sql = `${selectProjection} FROM lg_checkpoints as checkpoints\n`;
    const whereClause: string[] = [];
    const args: unknown[] = [TASKS];

    if (thread_id) {
      whereClause.push('checkpoints.thread_id = ?');
      args.push(thread_id);
    }
    if (checkpoint_ns !== undefined && checkpoint_ns !== null) {
      whereClause.push('checkpoints.checkpoint_ns = ?');
      args.push(checkpoint_ns);
    }
    if (before?.configurable?.checkpoint_id !== undefined) {
      whereClause.push('checkpoints.checkpoint_id < ?');
      args.push(before.configurable.checkpoint_id);
    }

    const sanitizedFilter = Object.fromEntries(
      Object.entries(filter ?? {}).filter(([, value]) => value !== undefined)
    );
    for (const [key, value] of Object.entries(sanitizedFilter)) {
      const escapedKey = key.replace(/"/g, '\\"');
      whereClause.push('json_extract(CAST(checkpoints.metadata AS TEXT), ?) = ?');
      args.push(`$."${escapedKey}"`, value);
    }

    if (whereClause.length > 0) {
      sql += `WHERE ${whereClause.join(' AND ')}\n`;
    }
    sql += 'ORDER BY checkpoints.checkpoint_id DESC';
    if (limit) {
      sql += ' LIMIT ?';
      args.push(parseInt(String(limit), 10));
    }

    const rows = this.db.prepare(sql).all(...args) as unknown as CheckpointDbRow[];
    if (rows) {
      for (const row of rows) {
        const { checkpoint, pendingWrites, metadata } = await this._parseRow(row);
        yield {
          config: {
            configurable: {
              thread_id: row.thread_id,
              checkpoint_ns: row.checkpoint_ns,
              checkpoint_id: row.checkpoint_id,
            },
          },
          checkpoint,
          metadata,
          parentConfig: row.parent_checkpoint_id
            ? {
                configurable: {
                  thread_id: row.thread_id,
                  checkpoint_ns: row.checkpoint_ns,
                  checkpoint_id: row.parent_checkpoint_id,
                },
              }
            : undefined,
          pendingWrites,
        };
      }
    }
  }

  override async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions
  ): Promise<RunnableConfig> {
    this.setup();
    if (!config.configurable) throw new Error('Empty configuration supplied.');
    const thread_id = config.configurable?.thread_id as string | undefined;
    const checkpoint_ns = (config.configurable?.checkpoint_ns as string | undefined) ?? '';
    const parent_checkpoint_id = config.configurable?.checkpoint_id as string | undefined;
    if (!thread_id) throw new Error('Missing "thread_id" field in passed "config.configurable".');

    const preparedCheckpoint = copyCheckpoint(checkpoint);
    const [[type1, serializedCheckpoint], [type2, serializedMetadata]] = await Promise.all([
      this.serde.dumpsTyped(preparedCheckpoint),
      this.serde.dumpsTyped(metadata),
    ]);
    if (type1 !== type2) throw new Error('Failed to serialize checkpoint and metadata to the same type.');

    const row = [
      thread_id,
      checkpoint_ns,
      checkpoint.id,
      parent_checkpoint_id,
      type1,
      serializedCheckpoint,
      serializedMetadata,
    ];
    (this.stmtInsertCheckpoint as Statement).run(...row);

    return {
      configurable: {
        thread_id,
        checkpoint_ns,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  override async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    taskPath?: string
  ): Promise<void> {
    this.setup();
    if (!config.configurable) throw new Error('Empty configuration supplied.');
    if (!config.configurable?.thread_id) throw new Error('Missing thread_id field in config.configurable.');
    if (!config.configurable?.checkpoint_id) throw new Error('Missing checkpoint_id field in config.configurable.');

    const allSpecial = writes.every(([channel]) => channel in WRITES_IDX_MAP);
    const stmt = (allSpecial ? this.stmtInsertWritesReplace : this.stmtInsertWritesIgnore) as Statement;

    const serializedWrites = await Promise.all(
      writes.map(async (write, idx) => {
        const [type, serializedWrite] = await this.serde.dumpsTyped(write[1]);
        return [
          config.configurable?.thread_id,
          config.configurable?.checkpoint_ns,
          config.configurable?.checkpoint_id,
          taskId,
          this._hasTaskPath ? taskPath ?? '' : '',
          WRITES_IDX_MAP[write[0]] ?? idx,
          write[0],
          type,
          serializedWrite,
        ];
      })
    );

    this.db.transaction((rows: unknown[][]) => {
      for (const row of rows) stmt.run(...row);
    })(serializedWrites);
  }

  override async deleteThread(threadId: string): Promise<void> {
    this.setup();
    this.db.transaction(() => {
      (this.stmtDeleteCheckpoints as Statement).run(threadId);
      (this.stmtDeleteWrites as Statement).run(threadId);
    })();
  }

  getLatestCheckpointSync({ threadId, checkpointNs = '' }: { threadId?: string; checkpointNs?: string } = {}): SyncCheckpointResult | null {
    if (!threadId) return null;
    this.setup();
    const row = (this.stmtLatest as Statement).get(TASKS, String(threadId), String(checkpointNs || '')) as CheckpointDbRow | undefined;
    if (!row) return null;
    try {
      const checkpoint = JSON.parse(
        Buffer.isBuffer(row.checkpoint) ? row.checkpoint.toString('utf8') : String(row.checkpoint || '{}')
      ) as Record<string, unknown>;
      const metadata = JSON.parse(
        Buffer.isBuffer(row.metadata) ? row.metadata.toString('utf8') : String(row.metadata || '{}')
      ) as Record<string, unknown>;
      return {
        thread_id: row.thread_id,
        checkpoint_ns: row.checkpoint_ns,
        checkpoint_id: row.checkpoint_id,
        parent_checkpoint_id: row.parent_checkpoint_id || null,
        checkpoint,
        metadata
      };
    } catch (err) {
      throw new Error(`Corrupt checkpoint for thread '${threadId}': ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  putCheckpointSync({
    threadId,
    checkpointNs = '',
    checkpointId = null,
    parentCheckpointId = null,
    channelValues = {},
    metadata = {}
  }: PutCheckpointSyncInput = {}): PutCheckpointSyncResult {
    if (!threadId) throw new Error('Missing threadId for putCheckpointSync.');
    this.setup();
    const ns = String(checkpointNs || '');
    const prev = parentCheckpointId
      ? null
      : ((this.stmtLatest as Statement).get(TASKS, String(threadId), ns) as CheckpointDbRow | undefined);
    const effParent = parentCheckpointId || (prev && prev.checkpoint_id) || null;
    const ckptId = checkpointId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const ckptPayload = {
      v: 4,
      id: ckptId,
      ts: new Date().toISOString(),
      channel_values: channelValues,
      channel_versions: {},
      versions_seen: {},
      pending_sends: []
    };
    (this.stmtInsertCheckpoint as Statement).run(
      String(threadId),
      ns,
      ckptId,
      effParent,
      'json',
      Buffer.from(JSON.stringify(ckptPayload), 'utf8'),
      Buffer.from(JSON.stringify(metadata || {}), 'utf8')
    );
    return {
      thread_id: String(threadId),
      checkpoint_ns: ns,
      checkpoint_id: ckptId,
      parent_checkpoint_id: effParent
    };
  }

  async migratePendingSends(checkpoint: Checkpoint, threadId: string, parentCheckpointId: string): Promise<void> {
    const row = (this.stmtMigratePendingSends as Statement).get(threadId, parentCheckpointId, TASKS) as { pending_sends?: string } | undefined;
    if (!row) return;
    const pendingSends = row.pending_sends;
    const mutableCheckpoint = checkpoint;
    mutableCheckpoint.channel_values ??= {};
    mutableCheckpoint.channel_values[TASKS] = await Promise.all(
      (JSON.parse(pendingSends || '[]') as PendingSendRow[]).map(({ type, value }) => this.serde.loadsTyped(type, value))
    );
    mutableCheckpoint.channel_versions[TASKS] =
      Object.keys(checkpoint.channel_versions).length > 0
        ? maxChannelVersion(...Object.values(checkpoint.channel_versions))
        : this.getNextVersion(undefined);
  }
}

export { KonohaCheckpointSaver };
