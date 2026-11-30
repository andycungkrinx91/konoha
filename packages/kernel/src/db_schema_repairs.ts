export interface SqliteStatementLike {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
}

export interface SqliteConnectionLike {
  prepare(sql: string): SqliteStatementLike;
  exec(sql: string): unknown;
}

interface SkillRow {
  name: string;
  tags: string | null;
}

interface TableInfoRow {
  name: string;
}

interface CountRow {
  c: number;
}

export function _renameLegacyClaudeHarnessLabel(conn: SqliteConnectionLike): void {
  const isLegacyName = (name: string): boolean =>
    name.endsWith('@global-claude') || name.includes('@global-claude/');
  const legacyTag = (tags: string | null): boolean =>
    String(tags || '').split(',').includes('harness:claude');
  const rows = (
    conn
      .prepare(
        "SELECT name, tags FROM skills WHERE name LIKE '%@global-claude%' OR tags LIKE '%harness:claude%'"
      )
      .all() as SkillRow[]
  ).filter((row) => legacyTag(row.tags) || isLegacyName(row.name));
  if (rows.length === 0) return;
  conn.exec('PRAGMA defer_foreign_keys = ON');
  const targetExists = conn.prepare('SELECT 1 AS hit FROM skills WHERE name = ?');
  const moveChunks = conn.prepare('UPDATE skill_chunks SET skill_name = ? WHERE skill_name = ?');
  const moveSkill = conn.prepare('UPDATE skills SET name = ?, tags = ? WHERE name = ?');
  const retag = conn.prepare('UPDATE skills SET tags = ? WHERE name = ?');
  const dropSkill = conn.prepare('DELETE FROM skills WHERE name = ?');
  for (const row of rows) {
    const tags = String(row.tags || '')
      .split(',')
      .map((tag) => (tag === 'harness:claude' ? 'harness:claudecode' : tag))
      .join(',');
    if (!isLegacyName(row.name)) {
      retag.run(tags, row.name);
      continue;
    }
    const renamed = row.name.replace('@global-claude', '@global-claudecode');
    moveChunks.run(renamed, row.name);
    if (targetExists.get(renamed)) dropSkill.run(row.name);
    else moveSkill.run(renamed, tags, row.name);
  }
}

export function _mergeLegacyAgyClientRows(conn: SqliteConnectionLike): void {
  const tables = [
    'active_sessions',
    'sdlc_tasks',
    'tool_calls',
    'prompt_queue',
    'telegram_session_targets',
    'llm_requests_3d',
    'generation_jobs'
  ];
  for (const table of tables) {
    const cols = (conn.prepare(`PRAGMA table_info(${table})`).all() as TableInfoRow[]).map(
      (c) => c.name
    );
    for (const col of cols.filter((name) => name.startsWith('client'))) {
      const legacy = conn
        .prepare(`SELECT count(*) c FROM ${table} WHERE ${col} = 'agy'`)
        .get() as CountRow | undefined;
      if (!legacy || legacy.c === 0) continue;
      conn
        .prepare(`UPDATE OR IGNORE ${table} SET ${col} = 'antigravity' WHERE ${col} = 'agy'`)
        .run();
      conn.prepare(`DELETE FROM ${table} WHERE ${col} = 'agy'`).run();
    }
  }
}

export function _ensurePersonaMemoriesAdditiveColumns(conn: SqliteConnectionLike): void {
  const cols = new Set(
    (conn.prepare('PRAGMA table_info(persona_memories)').all() as TableInfoRow[]).map((c) => String(c.name || ''))
  );
  if (cols.size === 0) return;
  if (!cols.has('project_hash')) {
    conn.exec('ALTER TABLE persona_memories ADD COLUMN project_hash TEXT DEFAULT NULL');
  }
  if (!cols.has('session_id')) {
    conn.exec("ALTER TABLE persona_memories ADD COLUMN session_id TEXT DEFAULT ''");
  }
  if (!cols.has('tags')) {
    conn.exec('ALTER TABLE persona_memories ADD COLUMN tags TEXT');
  }
  if (!cols.has('importance')) {
    conn.exec('ALTER TABLE persona_memories ADD COLUMN importance INTEGER DEFAULT 1');
  }
}
