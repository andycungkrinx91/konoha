#!/usr/bin/env node
/**
 * Helper script and in-process module to return database stats as JSON.
 * Pure Node.js replacement for db_stats.py using the node:sqlite driver.
 */

'use strict';

import db = require('./db.js');

export interface DbStatsSummary {
  total: number;
  skills: number;
  refs: number;
  bytes: number;
}

function getDbStats(dbPath: string | null = null): DbStatsSummary {
  const targetPath = dbPath || db.DB_PATH;
  const conn = db.getConnection(targetPath, false);
  try {
    (db.ensureSchema || db.setupSchema)(conn);
    const totalRow = conn.prepare('SELECT COUNT(*) as cnt FROM skills').get() as { cnt?: number } | undefined;
    const skillsRow = conn.prepare("SELECT COUNT(*) as cnt FROM skills WHERE type='skill'").get() as { cnt?: number } | undefined;
    const refsRow = conn.prepare("SELECT COUNT(*) as cnt FROM skills WHERE type='reference'").get() as { cnt?: number } | undefined;
    const bytesRow = conn.prepare('SELECT SUM(byte_size) as b FROM skills').get() as { b?: number | null } | undefined;

    return {
      total: Number(totalRow ? totalRow.cnt || 0 : 0),
      skills: Number(skillsRow ? skillsRow.cnt || 0 : 0),
      refs: Number(refsRow ? refsRow.cnt || 0 : 0),
      bytes: Number(bytesRow && bytesRow.b ? bytesRow.b : 0)
    };
  } finally {
    conn.close();
  }
}

const isCliEntrypoint =
  require.main === module ||
  Boolean(require.main && /[\\/]db_stats\.js$/.test(require.main.filename));

if (isCliEntrypoint) {
  const customDbPath = process.argv[2] || null;
  try {
    const stats = getDbStats(customDbPath);
    console.log(JSON.stringify(stats));
  } catch (err) {
    console.log(JSON.stringify({ error: (err as Error).message }));
    process.exit(1);
  }
}

export { getDbStats };
