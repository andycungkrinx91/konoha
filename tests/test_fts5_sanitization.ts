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

console.log('Running test_fts5_sanitization.js...');
testBasicQuery();
testSqlInjectionAttempt();
testEmptyQuery();
testSpecialCharacters();
testUnicodeQuery();
testVeryLongQuery();
testDbStatsScriptExists();
testDbStatsHandlesMissingTables();
console.log('test_fts5_sanitization.js passed cleanly.');
