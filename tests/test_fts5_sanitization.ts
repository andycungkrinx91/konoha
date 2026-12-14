#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { sanitizeFts5Query } = require('../dist/src/db');
const { getDbStats } = require('@konoha/kernel');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

function testBasicQuery() {
  const result = sanitizeFts5Query('hello world');
  assert.strictEqual(result, 'hello world');
}

function testSqlInjectionAttempt() {
  const result1 = sanitizeFts5Query("'; DROP TABLE skills; --");
  assert.strictEqual(typeof result1, 'string');

  const result2 = sanitizeFts5Query("' OR '1'='1");
  assert.strictEqual(typeof result2, 'string');
}

function testEmptyQuery() {
  const result = sanitizeFts5Query('');
  assert.strictEqual(result, '');
}

function testSpecialCharacters() {
  const result = sanitizeFts5Query('hello\'world"test');
  assert.strictEqual(typeof result, 'string');
}

function testUnicodeQuery() {
  const result = sanitizeFts5Query('Héllö Wörld');
  assert.strictEqual(result, 'Héllö Wörld');
}

function testVeryLongQuery() {
  const longQuery = 'a'.repeat(10000);
  const result = sanitizeFts5Query(longQuery);
  assert.strictEqual(result.length, 10000);
}

function testDbStatsScriptExists() {
  const scriptPath = path.join(__dirname, '..', 'packages', 'kernel', 'dist', 'db_stats.js');
  assert.ok(fs.existsSync(scriptPath), 'db_stats.js should exist');
}

function testDbStatsHandlesMissingTables() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_fts5_stats_'));
  const tempDb = path.join(tempDir, 'temp.db');
  try {
    const res = spawnSync(
      process.execPath,
      [path.join(__dirname, '..', 'packages', 'kernel', 'dist', 'db_stats.js'), tempDb],
      { encoding: 'utf-8', timeout: 30000 }
    );
    assert.ok(
      [0, 1].includes(res.status),
      `db_stats exited unexpectedly (status=${res.status}, signal=${res.signal}, error=${res.error?.message || 'none'}): ${res.stderr || res.stdout}`
    );
  } finally {
    tryRmSyncWithRetry(tempDir, { recursive: true, force: true, label: 'test_fts5_sanitization' });
  }
}

function testExactPhraseBoostAndSkillRanking() {
  assert.strictEqual(sanitizeFts5Query('hello world'), 'hello world');
  assert.strictEqual(
    sanitizeFts5Query('tokubetsu jonin', { exactPhraseBoost: true }),
    '"tokubetsu jonin"* OR "tokubetsu"* OR "jonin"*'
  );
  assert.strictEqual(
    sanitizeFts5Query('tokubetsu-jonin-skill', { exactPhraseBoost: true }),
    '"tokubetsu jonin skill"* OR "tokubetsu"* OR "jonin"* OR "skill"*'
  );
  assert.strictEqual(
    sanitizeFts5Query('tokubetsu OR jonin', { exactPhraseBoost: true }),
    'tokubetsu OR jonin'
  );

  const dbMod = require('../dist/src/db');
  const { querySkillsByKeyword } = require('../packages/domain/dist/project_skill_indexer.js');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_fts5_rank_'));
  const tempDb = path.join(tempDir, 'skills_rank.db');
  const conn = dbMod.getConnection(tempDb, false);
  try {
    dbMod.setupSchema(conn);
    const insert = conn.prepare(`
      INSERT INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
      VALUES (?, ?, 'skill', ?, ?, ?, 10, NULL)
    `);
    const noisyBody = Array.from({ length: 30 }, () => 'tokubetsu jonin guide workflow notes').join(' ');
    insert.run('long-body-only-guide', 'long-body-only-guide', 'notes,guide', noisyBody, Buffer.byteLength(noisyBody));
    const namedBody = 'Standard operating procedures for technical writing.';
    insert.run('tokubetsu-jonin-skill', 'tokubetsu-jonin-skill', 'writing,docs', namedBody, Buffer.byteLength(namedBody));

    const bySpace = querySkillsByKeyword(conn, 'tokubetsu jonin', 10);
    assert.ok(bySpace.length >= 2, 'Expected both matching skills for space-separated query');
    assert.strictEqual(bySpace[0].name, 'tokubetsu-jonin-skill', 'Exact-named skill must outrank longer body-only match for "tokubetsu jonin"');

    const bySlug = querySkillsByKeyword(conn, 'tokubetsu-jonin-skill', 10);
    assert.ok(bySlug.length >= 1);
    assert.strictEqual(bySlug[0].name, 'tokubetsu-jonin-skill', 'Exact hyphenated slug query must rank named skill #1');
  } finally {
    conn.close();
    tryRmSyncWithRetry(tempDir, { recursive: true, force: true, label: 'test_fts5_sanitization_rank' });
  }
}

console.log('Running test_fts5_sanitization.js...');
testBasicQuery();
testSqlInjectionAttempt();
testEmptyQuery();
testSpecialCharacters();
testUnicodeQuery();
testVeryLongQuery();
testDbStatsScriptExists();
testDbStatsHandlesMissingTables();
testExactPhraseBoostAndSkillRanking();
console.log('test_fts5_sanitization.js passed cleanly.');
