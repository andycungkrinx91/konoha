/**
 * Test DB isolation helper.
 *
 * Point src/db.js at a throwaway temp database for this test process (and any
 * child processes it spawns, since they inherit the env), then initialize the
 * full schema in it. This prevents SDLC / workflow / delegation test suites
 * from writing junk task rows into the production database at
 * ~/.konoha/konoha.db while still behaving like a real Konoha runtime.
 *
 * Usage: require this file BEFORE any other src/ module in a test suite:
 *   require('./helpers/isolate_db.ts');
 * or './isolate_db' when the helper lives next to the suite.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { assertGoldenSeed, evaluateGoldenSeedRequirement, formatStandaloneSeedHint } = require('./seed_guard.ts');

if (!process.env.KONOHA_DB_PATH) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_test_db_'));
  process.env.KONOHA_DB_PATH = path.join(dir, 'test.db');
}
if (!process.env.KONOHA_LEAK_LATCH_DIR) {
  process.env.KONOHA_LEAK_LATCH_DIR = path.join(path.dirname(process.env.KONOHA_DB_PATH), 'leak_latches');
}

// Initialize the schema in the isolated DB (getConnection does NOT auto-create
// tables; production DBs were initialized at install time).
let dbPath = process.env.KONOHA_DB_PATH;
let schemaInitialized = false;
try {
  const db = require('../../dist/src/db');
  const conn = db.getConnection(null, false);
  db.setupSchema(conn);
  schemaInitialized = true;

  // Assert 100% schema parity against live production DB if present
  const prodPath = path.normalize(path.join(os.homedir(), '.konoha', 'konoha.db'));
  if (fs.existsSync(prodPath)) {
    const Database = require('@konoha/kernel').SqliteDatabase;
    const prodConn = new Database(prodPath, { readonly: true });
    try {
      const prodTables = prodConn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' AND name NOT LIKE '_sqliteai%' AND name NOT LIKE 'vector0_%' ORDER BY name").all().map(r => r.name);
      const testTables = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' AND name NOT LIKE '_sqliteai%' AND name NOT LIKE 'vector0_%' ORDER BY name").all().map(r => r.name);
      for (const t of prodTables) {
        if (!testTables.includes(t)) {
          throw new Error(`[isolate_db] Schema parity error: table '${t}' missing from isolated DB`);
        }
        // Sort columns by name because upgraded DBs append columns via ALTER TABLE
        // while fresh DBs declare them inside CREATE TABLE.
        const prodCols = prodConn.prepare(`PRAGMA table_info(${t})`).all().map(c => `${c.name}:${c.type}:${c.pk}`).sort();
        const testCols = conn.prepare(`PRAGMA table_info(${t})`).all().map(c => `${c.name}:${c.type}:${c.pk}`).sort();
        if (prodCols.join(',') !== testCols.join(',')) {
          throw new Error(`[isolate_db] Schema parity error: column mismatch for table '${t}'`);
        }
        const prodFks = prodConn.prepare(`PRAGMA foreign_key_list(${t})`).all();
        const testFks = conn.prepare(`PRAGMA foreign_key_list(${t})`).all();
        if (prodFks.length !== testFks.length) {
          throw new Error(`[isolate_db] Schema parity error: FK count mismatch for table '${t}'`);
        }
      }
    } finally {
      try { prodConn.close(); } catch (_) {}
    }
  }

  conn.close();
  dbPath = db.DB_PATH;
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e);
  if (!schemaInitialized) {
    const suiteName = path.basename(process.argv[1] || 'test_suite.ts');
    console.error(`[isolate_db] schema initialization failed (${msg}); if this suite needs the golden seed, ${formatStandaloneSeedHint(suiteName)}`);
    process.exit(1);
  }
  // Optional live-DB schema parity probe stays non-fatal on pre-upgrade developer machines.
  console.error(`[isolate_db] schema init warning: ${msg}`);
}

module.exports = {
  dbPath,
  assertGoldenSeed,
  evaluateGoldenSeedRequirement,
  formatStandaloneSeedHint
};
