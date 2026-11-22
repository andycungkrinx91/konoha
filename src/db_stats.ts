#!/usr/bin/env node
/**
 * Helper script and in-process module to return database stats as JSON.
 * Replaces db_stats.py with pure Node.js on the node:sqlite driver.
 */
const db = require('./db') as {
  DB_PATH: string;
  getConnection: (path: string, migrate: boolean) => {
    prepare: (sql: string) => { get: () => Record<string, number> | undefined };
    close: () => void;
  };
  ensureSchema?: (conn: unknown) => void;
  setupSchema?: (conn: unknown) => void;
};

export interface DbStats {
  total: number;
  skills: number;
  refs: number;
  bytes: number;
}

export function getDbStats(dbPath: string | null = null): DbStats {
  const targetPath = dbPath || db.DB_PATH;
  const conn = db.getConnection(targetPath, false);
  try {
    const ensure = db.ensureSchema || db.setupSchema;
    if (ensure) ensure(conn);
    const totalRow = conn.prepare('SELECT COUNT(*) as cnt FROM skills').get();
    const skillsRow = conn.prepare("SELECT COUNT(*) as cnt FROM skills WHERE type='skill'").get();
    const refsRow = conn.prepare("SELECT COUNT(*) as cnt FROM skills WHERE type='reference'").get();
    const bytesRow = conn.prepare('SELECT SUM(byte_size) as b FROM skills').get();

    return {
      total: totalRow ? totalRow.cnt : 0,
      skills: skillsRow ? skillsRow.cnt : 0,
      refs: refsRow ? refsRow.cnt : 0,
      bytes: bytesRow && bytesRow.b ? bytesRow.b : 0
    };
  } finally {
    conn.close();
  }
}

if (require.main === module) {
  const customDbPath = process.argv[2] || null;
  try {
    const stats = getDbStats(customDbPath);
    console.log(JSON.stringify(stats));
  } catch (err) {
    console.log(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    process.exit(1);
  }
}
