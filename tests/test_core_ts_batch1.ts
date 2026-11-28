#!/usr/bin/env node
'use strict';

/**
 * Per-module regression and behavioral tests for Core TS Batch 1:
 *  - src/file_tools/{common,file_info,find_files_clean,read_file_head,read_file_range,token_efficient_grep,get_file_structure}
 *  - src/code_intel/ddl
 *  - src/db_migration_safety
 *  - src/mcp/subagent_output
 *  - src/canonical_skills
 *  - src/bridge/utils
 */

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');

const common = require('../dist/src/file_tools/common');
const fileInfoMod = require('../dist/src/file_tools/file_info');
const findFilesMod = require('../dist/src/file_tools/find_files_clean');
const readHeadMod = require('../dist/src/file_tools/read_file_head');
const readRangeMod = require('../dist/src/file_tools/read_file_range');
const grepMod = require('../dist/src/file_tools/token_efficient_grep');
const structMod = require('../dist/src/file_tools/get_file_structure');
const ddlMod = require('../dist/src/code_intel/ddl');
const migrationSafety = require('../dist/src/db_migration_safety');
const subagentOutput = require('../dist/src/mcp/subagent_output');
const canonicalSkills = require('../dist/src/canonical_skills');
const bridgeUtils = require('../dist/src/bridge/utils');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ok   ${name}`);
}

async function checkAsync(name, fn) {
  await fn();
  passed++;
  console.log(`  ok   ${name}`);
}

async function run() {
  console.log('Running test_core_ts_batch1.js...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-core-ts-b1-'));

  try {
    // file_tools/common
    check('file_tools/common strips Windows prefixes and guards paths', () => {
      assert.strictEqual(common.stripWinPrefix('\\\\?\\C:\\repo'), 'C:\\repo');
      assert.strictEqual(common.stripWinPrefix('\\\\?\\UNC\\srv\\share'), '\\\\srv\\share');
      assert.strictEqual(common.stripWinPrefix(null), null);
      assert.strictEqual(common.isIdeInstallationDir('/Applications/Antigravity IDE/foo'), true);
      assert.strictEqual(common.isIdeInstallationDir(tmpDir), false);
      assert.strictEqual(common.isTrustedKonohaTaskReadPath('C:\\bad\0path'), false);
      assert.strictEqual(common.isTrustedKonohaTaskReadPath('/home/u/.konoha/tmp/agent/proj/sess/scratch/tasks/t1/../status.json'), false);
      assert.strictEqual(common.isTrustedKonohaTaskReadPath('/home/u/.konoha/tmp/antigravity/proj1/sess1/scratch/tasks/t1/status.json'), true);

      const sampleTxt = path.join(tmpDir, 'sample.ts');
      const binaryDat = path.join(tmpDir, 'binary.dat');
      fs.writeFileSync(sampleTxt, 'export function alpha() {}\nconst beta = 1;\n', 'utf8');
      fs.writeFileSync(binaryDat, Buffer.from([0x41, 0x00, 0x42, 0x43]));
      assert.strictEqual(common.isProbablyText(sampleTxt), true);
      assert.strictEqual(common.isProbablyText(binaryDat), false);

      assert.throws(() => common.resolvePath('', tmpDir), /path is required/);
      assert.strictEqual(common.resolvePath('sample.ts', tmpDir), fs.realpathSync(sampleTxt));
      const outside = path.join(path.dirname(tmpDir), 'outside-secret-file.txt');
      assert.throws(() => common.assertWithinAllowed(outside, tmpDir), /Path outside workspace/);

      fs.mkdirSync(path.join(tmpDir, 'node_modules'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'node_modules', 'ignored.js'), 'x');
      fs.writeFileSync(path.join(tmpDir, 'pnpm-lock.yaml'), 'lock');
      const walked = Array.from(common.walkFiles(tmpDir)).map((p) => path.basename(p));
      assert.ok(walked.includes('sample.ts'));
      assert.ok(!walked.includes('ignored.js'));
      assert.ok(!walked.includes('pnpm-lock.yaml'));
    });

    // file_tools handlers
    check('file_tools handlers match contracts and reject invalid inputs', () => {
      assert.strictEqual(fileInfoMod.run, fileInfoMod.fileInfo);
      assert.strictEqual(findFilesMod.run, findFilesMod.findFilesClean);
      assert.strictEqual(readHeadMod.run, readHeadMod.readFileHead);
      assert.strictEqual(readRangeMod.run, readRangeMod.readFileRange);
      assert.strictEqual(grepMod.run, grepMod.tokenEfficientGrep);
      assert.strictEqual(structMod.run, structMod.getFileStructure);

      const info = fileInfoMod.fileInfo({ path: path.join(tmpDir, 'sample.ts'), workspace: tmpDir });
      assert.strictEqual(info.basename, 'sample.ts');
      assert.strictEqual(info.extension, '.ts');
      assert.strictEqual(info.is_probably_text, true);
      assert.strictEqual(info.line_count, 2);
      assert.strictEqual(fileInfoMod.fileInfo({ path: path.join(tmpDir, 'binary.dat'), workspace: tmpDir }).line_count, null);
      const missingInfo = fileInfoMod.fileInfo({ path: path.join(tmpDir, 'missing.ts'), workspace: tmpDir });
      assert.strictEqual(missingInfo.exists, false);
      assert.strictEqual(missingInfo.not_found, true);
      assert.ok(missingInfo.hint && missingInfo.hint.includes('find_files_clean'));

      const found = findFilesMod.findFilesClean({ dir: tmpDir, pattern: '*.ts', workspace: tmpDir });
      assert.deepStrictEqual(found.files, ['sample.ts']);
      const missingDir = findFilesMod.findFilesClean({ dir: path.join(tmpDir, 'no-dir'), workspace: tmpDir });
      assert.strictEqual(missingDir.exists, false);
      assert.strictEqual(missingDir.not_found, true);
      assert.deepStrictEqual(missingDir.files, []);
      assert.ok(missingDir.hint && missingDir.hint.includes('find_files_clean'));

      const head = readHeadMod.readFileHead({ path: path.join(tmpDir, 'sample.ts'), max_lines: 1, workspace: tmpDir });
      assert.strictEqual(head.line_count, 1);
      assert.strictEqual(head.complete, false);
      assert.deepStrictEqual(head.next_range, [2, 2]);
      assert.throws(() => readHeadMod.readFileHead({ path: path.join(tmpDir, 'sample.ts'), max_lines: 0, workspace: tmpDir }), /max_lines must be >= 1/);
      assert.throws(() => readHeadMod.readFileHead({ path: path.join(tmpDir, 'sample.ts'), max_lines: 151, workspace: tmpDir }), /exceeds cap 150/);

      const range = readRangeMod.readFileRange({ path: path.join(tmpDir, 'sample.ts'), start_line: 1, end_line: 2, workspace: tmpDir });
      assert.strictEqual(range.line_count, 2);
      assert.ok(range.text.includes('export function alpha'));
      assert.throws(() => readRangeMod.readFileRange({ path: path.join(tmpDir, 'sample.ts'), start_line: 3, end_line: 1, workspace: tmpDir }), /end_line must be >= start_line/);
      assert.throws(() => readRangeMod.readFileRange({ path: path.join(tmpDir, 'sample.ts'), start_line: 1, end_line: 260, workspace: tmpDir }), /exceeds|max 250/);

      const grepHit = grepMod.tokenEfficientGrep({ dir: tmpDir, pattern: 'alpha', workspace: tmpDir });
      assert.strictEqual(grepHit.count, 1);
      assert.ok(grepHit.matches[0].includes('sample.ts:1'));
      assert.throws(() => grepMod.tokenEfficientGrep({ dir: tmpDir, workspace: tmpDir }), /pattern is required/);
      assert.throws(() => grepMod.tokenEfficientGrep({ dir: tmpDir, pattern: '.*', workspace: tmpDir }), /matches the whole document/);
      assert.throws(() => grepMod.tokenEfficientGrep({ dir: tmpDir, pattern: '[unclosed', workspace: tmpDir }), /Invalid regex pattern/);

      const dirStruct = structMod.getFileStructure({ path: tmpDir, workspace: tmpDir });
      assert.strictEqual(dirStruct.is_directory, true);
      assert.ok(dirStruct.text.includes('sample.ts'));
      const fileStruct = structMod.getFileStructure({ path: path.join(tmpDir, 'sample.ts'), workspace: tmpDir });
      assert.strictEqual(fileStruct.is_directory, false);
      assert.strictEqual(fileStruct.symbols.length, 1);
      const missingStruct = structMod.getFileStructure({ path: path.join(tmpDir, 'missing.ts'), workspace: tmpDir });
      assert.strictEqual(missingStruct.exists, false);
      assert.strictEqual(missingStruct.not_found, true);
      assert.ok(missingStruct.hint && missingStruct.hint.includes('find_files_clean'));
    });

    // code_intel/ddl
    check('code_intel/ddl creates schema, repairs FTS, and migrates legacy code_chunks', () => {
      const mem = new DatabaseSync(':memory:');
      mem.exec(ddlMod.CODE_INTELLIGENCE_DDL);
      mem.exec(ddlMod.CODE_INTELLIGENCE_V7_DDL);
      assert.strictEqual(ddlMod.hasCanonicalCodeChunksLayout(mem), true);
      assert.strictEqual(ddlMod.ensureCodeChunksFts(mem), true);
      assert.strictEqual(ddlMod.ensureCodeChunksFts(mem), false);
      assert.strictEqual(ddlMod.ensureCodeChunksCanonicalLayout(mem, true), false);
      mem.close();

      // Legacy table missing chunk_kind/symbol_id/content_hash must rebuild cleanly
      const legacy = new DatabaseSync(':memory:');
      legacy.exec(`
        CREATE TABLE code_index_roots (root_hash TEXT PRIMARY KEY, root_path TEXT NOT NULL UNIQUE);
        CREATE TABLE code_files (id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, rel_path TEXT NOT NULL);
        CREATE TABLE code_symbols (id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, file_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, language TEXT NOT NULL);
        CREATE TABLE code_refs (id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, file_id INTEGER NOT NULL, target_name TEXT NOT NULL, kind TEXT NOT NULL, line INTEGER NOT NULL);
        CREATE TABLE code_edges (id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, source_file_id INTEGER NOT NULL, edge_kind TEXT NOT NULL);
        CREATE TABLE code_chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          root_hash TEXT NOT NULL,
          file_id INTEGER NOT NULL,
          rel_path TEXT NOT NULL,
          language TEXT NOT NULL,
          chunk_index INTEGER NOT NULL,
          start_line INTEGER NOT NULL,
          end_line INTEGER NOT NULL,
          body TEXT NOT NULL,
          embedding BLOB,
          embedding_model TEXT
        );
        INSERT INTO code_index_roots VALUES ('h1', '/repo');
        INSERT INTO code_files VALUES (1, 'h1', 'a.ts');
        INSERT INTO code_chunks VALUES (1, 'h1', 1, 'a.ts', 'typescript', 0, 1, 2, 'const x = 1;', NULL, NULL);
      `);
      assert.strictEqual(ddlMod.hasCanonicalCodeChunksLayout(legacy), false);
      assert.strictEqual(ddlMod.ensureCodeChunksCanonicalLayout(legacy, true), true);
      assert.strictEqual(ddlMod.hasCanonicalCodeChunksLayout(legacy), true);
      const row = legacy.prepare('SELECT chunk_kind, content_hash FROM code_chunks WHERE id = 1').get();
      assert.strictEqual(row.chunk_kind, 'block');
      assert.strictEqual(row.content_hash, '');
      legacy.close();
    });

    // db_migration_safety
    check('db_migration_safety verifies backups, detects migration need, and fails closed', () => {
      assert.throws(() => migrationSafety.verifySqliteBackupFile(''), /PRE_MIGRATION_BACKUP_FAILED: backup path is missing/);
      const badMagic = path.join(tmpDir, 'bad.db');
      fs.writeFileSync(badMagic, 'not sqlite at all '.repeat(12), 'utf8');
      assert.throws(() => migrationSafety.verifySqliteBackupFile(badMagic), /invalid SQLite header magic/);

      const dbPath = path.join(tmpDir, 'mig.db');
      const conn = new DatabaseSync(dbPath);
      conn.exec('CREATE TABLE t1 (id INTEGER PRIMARY KEY); INSERT INTO t1 VALUES (1);');
      const skipMem = migrationSafety.createAndVerifyPreMigrationBackup({ name: ':memory:', prepare: () => ({ all: () => [] }), exec: () => {} });
      assert.strictEqual(skipMem.skipped, true);

      const bk = migrationSafety.createAndVerifyPreMigrationBackup(
        Object.assign(conn, { name: dbPath }),
        null,
        { currentVersion: 1, targetVersion: 2 }
      );
      assert.strictEqual(bk.created, true);
      assert.ok(fs.existsSync(bk.backupPath));
      const verified = migrationSafety.verifySqliteBackupFile(bk.backupPath);
      assert.strictEqual(verified.ok, true);
      conn.close();

      const restoredTarget = path.join(tmpDir, 'restored.db');
      migrationSafety.restoreFromVerifiedBackupFile(restoredTarget, bk.backupPath);
      assert.strictEqual(migrationSafety.verifySqliteBackupFile(restoredTarget).ok, true);
    });

    // mcp/subagent_output
    check('mcp/subagent_output caps chunks at MAX_OUTPUT_BYTES and parses JSONL/JSON/prose', () => {
      assert.strictEqual(subagentOutput.MAX_OUTPUT_BYTES, 2 * 1024 * 1024);
      const state = { bytes: subagentOutput.MAX_OUTPUT_BYTES - 3 };
      const chunks = [];
      subagentOutput.appendBounded(chunks, Buffer.from('abcdef'), state);
      assert.strictEqual(state.bytes, subagentOutput.MAX_OUTPUT_BYTES);
      assert.strictEqual(Buffer.concat(chunks).toString('utf8'), 'abc');

      assert.deepStrictEqual(subagentOutput.parseJsonlOutput(''), { events: [], last: {} });
      const parsed = subagentOutput.parseJsonlOutput('diag line\n{"a":1}\n{"b":2}\n');
      assert.strictEqual(parsed.events.length, 2);
      assert.deepStrictEqual(parsed.last, { a: 1, b: 2 });
      assert.deepStrictEqual(subagentOutput.parseJsonlOutput('plain error'), { events: [], last: {} });
    });

    // canonical_skills
    check('canonical_skills classifies canonical vs embedded refs and prunes safely', () => {
      assert.strictEqual(canonicalSkills.isCanonicalSkill('anbu-skill'), true);
      assert.strictEqual(canonicalSkills.isCanonicalSkill('react-patterns'), false);
      assert.strictEqual(canonicalSkills.isEmbeddedReference('react-patterns'), true);
      assert.strictEqual(canonicalSkills.isEmbeddedReference(null), false);

      const pruneDir = path.join(tmpDir, 'prune-skills');
      fs.mkdirSync(path.join(pruneDir, 'anbu-skill'), { recursive: true });
      fs.mkdirSync(path.join(pruneDir, 'react-patterns'), { recursive: true });
      fs.mkdirSync(path.join(pruneDir, 'custom-user-skill'), { recursive: true });
      const res = canonicalSkills.pruneObsoleteStandaloneSkills(pruneDir);
      assert.deepStrictEqual(res, { pruned: 1, removed: ['react-patterns'] });
      assert.strictEqual(fs.existsSync(path.join(pruneDir, 'anbu-skill')), true);
      assert.strictEqual(fs.existsSync(path.join(pruneDir, 'custom-user-skill')), true);
      assert.deepStrictEqual(canonicalSkills.pruneObsoleteStandaloneSkills(path.join(tmpDir, 'absent')), { pruned: 0, removed: [] });
    });

    // bridge/utils
    await checkAsync('bridge/utils redacts secrets, builds OpenAI payloads, parses errors, and bounds readBody', async () => {
      assert.strictEqual(bridgeUtils.redactSecrets('Bearer sk-secret-token-123456'), 'Bearer [REDACTED]');
      assert.strictEqual(bridgeUtils.redactSecrets(42), 42);
      const redactedObj = bridgeUtils.redactPayloadKeys({ apiKey: 'xyz', nested: [{ url: 'https://user:pass@host.com/x' }] });
      assert.strictEqual(redactedObj.apiKey, '***REDACTED***');
      assert.strictEqual(redactedObj.nested[0].url, 'https://[REDACTED]@host.com/x');

      assert.strictEqual(bridgeUtils.parseRetryAfter('reset after 1m5s'), 67);
      assert.strictEqual(bridgeUtils.parseRetryAfter('reset after 2s'), 10);
      assert.strictEqual(bridgeUtils.parseRetryAfter(null), 10);
      assert.ok(bridgeUtils.extractProviderError('HTTP 429: {"message":"RESOURCE_EXHAUSTED (code 429): cap"}').includes('Google API Rate Limit'));

      const chunk = bridgeUtils.buildStreamChunk('id1', 'm1', 'hi', null);
      assert.strictEqual(chunk.choices[0].delta.content, 'hi');
      const emptyChunk = bridgeUtils.buildStreamChunk('id1', 'm1', null, 'stop');
      assert.deepStrictEqual(emptyChunk.choices[0].delta, {});
      const comp = bridgeUtils.buildCompletion('id1', 'm1', 'done');
      assert.strictEqual(comp.choices[0].message.content, 'done');

      const headers = {};
      let statusOut = 0;
      let bodyOut = '';
      const mockRes = {
        setHeader(k, v) { headers[k] = v; },
        writeHead(code) { statusOut = code; },
        end(b) { bodyOut = b; }
      };
      bridgeUtils.sendJson(mockRes, 201, { ok: true });
      assert.strictEqual(statusOut, 201);
      assert.strictEqual(headers['Content-Type'], 'application/json');
      assert.strictEqual(bodyOut, '{"ok":true}');

      const reqOk = new EventEmitter();
      reqOk.destroy = () => {};
      const pOk = bridgeUtils.readBody(reqOk, 100);
      reqOk.emit('data', Buffer.from('hello'));
      reqOk.emit('end');
      assert.strictEqual(await pOk, 'hello');

      const reqBig = new EventEmitter();
      reqBig.destroy = (err) => { reqBig.emit('error', err); };
      const pBig = bridgeUtils.readBody(reqBig, 4);
      reqBig.emit('data', Buffer.from('12345'));
      await assert.rejects(pBig, /exceeds 4 bytes/);
    });

    console.log(`\nPASS test_core_ts_batch1 (${passed} checks passed, repo ${ROOT})`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
