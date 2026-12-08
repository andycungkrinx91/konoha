'use strict';

/**
 * Core TS batch behavioral checks — Part 1 (Batches 1 and 2).
 */

const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const http2 = require('node:http2');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const {
  REPO_ROOT,
  withBatchIsolation,
  makeMockRes
} = require('./core_ts_batch_shared.ts');

/** Run Core TS Batch 1 checks: file_tools, ddl, migration safety, subagent_output, canonical_skills, bridge/utils. */
async function runBatch1() {
  const common = require(path.join(REPO_ROOT, 'dist/src/file_tools/common'));
  const fileInfoMod = require(path.join(REPO_ROOT, 'dist/src/file_tools/file_info'));
  const findFilesMod = require(path.join(REPO_ROOT, 'dist/src/file_tools/find_files_clean'));
  const readHeadMod = require(path.join(REPO_ROOT, 'dist/src/file_tools/read_file_head'));
  const readRangeMod = require(path.join(REPO_ROOT, 'dist/src/file_tools/read_file_range'));
  const grepMod = require(path.join(REPO_ROOT, 'dist/src/file_tools/token_efficient_grep'));
  const structMod = require(path.join(REPO_ROOT, 'dist/src/file_tools/get_file_structure'));
  const ddlMod = require(path.join(REPO_ROOT, 'dist/src/code_intel/ddl'));
  const migrationSafety = require('@konoha/kernel');
  const subagentOutput = require(path.join(REPO_ROOT, 'dist/src/mcp/subagent_output'));
  const canonicalSkills = require('@konoha/domain');
  const bridgeUtils = require(path.join(REPO_ROOT, 'dist/src/bridge/utils'));

  await withBatchIsolation('konoha-core-ts-b1-', async (tmpDir) => {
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
    const walked = (Array.from(common.walkFiles(tmpDir)) as string[]).map((p) => path.basename(p));
    assert.ok(walked.includes('sample.ts'));
    assert.ok(!walked.includes('ignored.js'));
    assert.ok(!walked.includes('pnpm-lock.yaml'));

    assert.strictEqual(fileInfoMod.run, fileInfoMod.fileInfo);
    assert.strictEqual(findFilesMod.run, findFilesMod.findFilesClean);
    assert.strictEqual(readHeadMod.run, readHeadMod.readFileHead);
    assert.strictEqual(readRangeMod.run, readRangeMod.readFileRange);
    assert.strictEqual(grepMod.run, grepMod.tokenEfficientGrep);
    assert.strictEqual(structMod.run, structMod.getFileStructure);

    const info = fileInfoMod.fileInfo({ path: sampleTxt, workspace: tmpDir });
    assert.strictEqual(info.basename, 'sample.ts');
    assert.strictEqual(info.extension, '.ts');
    assert.strictEqual(info.is_probably_text, true);
    assert.strictEqual(info.line_count, 2);
    assert.strictEqual(fileInfoMod.fileInfo({ path: binaryDat, workspace: tmpDir }).line_count, null);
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

    const head = readHeadMod.readFileHead({ path: sampleTxt, max_lines: 1, workspace: tmpDir });
    assert.strictEqual(head.line_count, 1);
    assert.strictEqual(head.complete, false);
    assert.deepStrictEqual(head.next_range, [2, 2]);
    assert.throws(() => readHeadMod.readFileHead({ path: sampleTxt, max_lines: 0, workspace: tmpDir }), /max_lines must be >= 1/);
    assert.throws(() => readHeadMod.readFileHead({ path: sampleTxt, max_lines: 151, workspace: tmpDir }), /exceeds cap 150/);

    const range = readRangeMod.readFileRange({ path: sampleTxt, start_line: 1, end_line: 2, workspace: tmpDir });
    assert.strictEqual(range.line_count, 2);
    assert.ok(range.text.includes('export function alpha'));
    assert.throws(() => readRangeMod.readFileRange({ path: sampleTxt, start_line: 3, end_line: 1, workspace: tmpDir }), /end_line must be >= start_line/);
    assert.throws(() => readRangeMod.readFileRange({ path: sampleTxt, start_line: 1, end_line: 260, workspace: tmpDir }), /exceeds|max 250/);

    const grepHit = grepMod.tokenEfficientGrep({ dir: tmpDir, pattern: 'alpha', workspace: tmpDir });
    assert.strictEqual(grepHit.count, 1);
    assert.ok(grepHit.matches[0].includes('sample.ts:1'));
    assert.throws(() => grepMod.tokenEfficientGrep({ dir: tmpDir, workspace: tmpDir }), /pattern is required/);
    assert.throws(() => grepMod.tokenEfficientGrep({ dir: tmpDir, pattern: '.*', workspace: tmpDir }), /matches the whole document/);
    assert.throws(() => grepMod.tokenEfficientGrep({ dir: tmpDir, pattern: '[unclosed', workspace: tmpDir }), /Invalid regex pattern/);

    const dirStruct = structMod.getFileStructure({ path: tmpDir, workspace: tmpDir });
    assert.strictEqual(dirStruct.is_directory, true);
    assert.ok(dirStruct.text.includes('sample.ts'));
    const fileStruct = structMod.getFileStructure({ path: sampleTxt, workspace: tmpDir });
    assert.strictEqual(fileStruct.is_directory, false);
    assert.strictEqual(fileStruct.symbols.length, 1);
    const missingStruct = structMod.getFileStructure({ path: path.join(tmpDir, 'missing.ts'), workspace: tmpDir });
    assert.strictEqual(missingStruct.exists, false);
    assert.strictEqual(missingStruct.not_found, true);
    assert.ok(missingStruct.hint && missingStruct.hint.includes('find_files_clean'));

    const mem = new DatabaseSync(':memory:');
    mem.exec(ddlMod.CODE_INTELLIGENCE_DDL);
    mem.exec(ddlMod.CODE_INTELLIGENCE_V7_DDL);
    assert.strictEqual(ddlMod.hasCanonicalCodeChunksLayout(mem), true);
    assert.strictEqual(ddlMod.ensureCodeChunksFts(mem), true);
    assert.strictEqual(ddlMod.ensureCodeChunksFts(mem), false);
    assert.strictEqual(ddlMod.ensureCodeChunksCanonicalLayout(mem, true), false);
    mem.close();

    const legacy = new DatabaseSync(':memory:');
    legacy.exec(`
      CREATE TABLE code_index_roots (root_hash TEXT PRIMARY KEY, root_path TEXT NOT NULL UNIQUE);
      CREATE TABLE code_files (id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, rel_path TEXT NOT NULL);
      CREATE TABLE code_symbols (id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, file_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, language TEXT NOT NULL);
      CREATE TABLE code_refs (id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, file_id INTEGER NOT NULL, target_name TEXT NOT NULL, kind TEXT NOT NULL, line INTEGER NOT NULL);
      CREATE TABLE code_edges (id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, source_file_id INTEGER NOT NULL, edge_kind TEXT NOT NULL);
      CREATE TABLE code_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT, root_hash TEXT NOT NULL, file_id INTEGER NOT NULL,
        rel_path TEXT NOT NULL, language TEXT NOT NULL, chunk_index INTEGER NOT NULL,
        start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, body TEXT NOT NULL,
        embedding BLOB, embedding_model TEXT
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
    assert.strictEqual(migrationSafety.verifySqliteBackupFile(bk.backupPath).ok, true);
    conn.close();

    const restoredTarget = path.join(tmpDir, 'restored.db');
    migrationSafety.restoreFromVerifiedBackupFile(restoredTarget, bk.backupPath);
    assert.strictEqual(migrationSafety.verifySqliteBackupFile(restoredTarget).ok, true);

    assert.strictEqual(subagentOutput.MAX_OUTPUT_BYTES, 2 * 1024 * 1024);
    const state = { bytes: subagentOutput.MAX_OUTPUT_BYTES - 3 };
    const chunks: Buffer[] = [];
    subagentOutput.appendBounded(chunks, Buffer.from('abcdef'), state);
    assert.strictEqual(state.bytes, subagentOutput.MAX_OUTPUT_BYTES);
    assert.strictEqual(Buffer.concat(chunks).toString('utf8'), 'abc');

    assert.deepStrictEqual(subagentOutput.parseJsonlOutput(''), { events: [], last: {} });
    const parsed = subagentOutput.parseJsonlOutput('diag line\n{"a":1}\n{"b":2}\n');
    assert.strictEqual(parsed.events.length, 2);
    assert.deepStrictEqual(parsed.last, { a: 1, b: 2 });
    assert.deepStrictEqual(subagentOutput.parseJsonlOutput('plain error'), { events: [], last: {} });

    assert.strictEqual(canonicalSkills.isCanonicalSkill('anbu-skill'), true);
    assert.strictEqual(canonicalSkills.isCanonicalSkill('react-patterns'), false);
    assert.strictEqual(canonicalSkills.isEmbeddedReference('react-patterns'), true);
    assert.strictEqual(canonicalSkills.isEmbeddedReference(null), false);

    const pruneDir = path.join(tmpDir, 'prune-skills');
    fs.mkdirSync(path.join(pruneDir, 'anbu-skill'), { recursive: true });
    fs.mkdirSync(path.join(pruneDir, 'react-patterns'), { recursive: true });
    fs.mkdirSync(path.join(pruneDir, 'custom-user-skill'), { recursive: true });
    assert.deepStrictEqual(canonicalSkills.pruneObsoleteStandaloneSkills(pruneDir), { pruned: 1, removed: ['react-patterns'] });
    assert.strictEqual(fs.existsSync(path.join(pruneDir, 'anbu-skill')), true);
    assert.strictEqual(fs.existsSync(path.join(pruneDir, 'custom-user-skill')), true);
    assert.deepStrictEqual(canonicalSkills.pruneObsoleteStandaloneSkills(path.join(tmpDir, 'absent')), { pruned: 0, removed: [] });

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
    assert.deepStrictEqual(bridgeUtils.buildStreamChunk('id1', 'm1', null, 'stop').choices[0].delta, {});
    assert.strictEqual(bridgeUtils.buildCompletion('id1', 'm1', 'done').choices[0].message.content, 'done');

    const headers: Record<string, string> = {};
    let statusOut = 0;
    let bodyOut = '';
    const mockRes = {
      setHeader(k: string, v: string) { headers[k] = v; },
      writeHead(code: number) { statusOut = code; },
      end(b: string) { bodyOut = b; }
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
    reqBig.destroy = (err: Error) => { reqBig.emit('error', err); };
    const pBig = bridgeUtils.readBody(reqBig, 4);
    reqBig.emit('data', Buffer.from('12345'));
    await assert.rejects(pBig, /exceeds 4 bytes/);
  });
}

/** Run Core TS Batch 2 checks: bridge proxy/models/workspace/rpc, yaml_utils, lsp_client, advisor_steering, platform_utils. */
async function runBatch2() {
  await withBatchIsolation('konoha-batch2-', async (tmpRoot, cleanups) => {
    const { handleProxy } = require(path.join(REPO_ROOT, 'dist/src/bridge/handlers/proxy'));
    const proxyRes = makeMockRes();
    await handleProxy({}, {}, proxyRes);
    assert.strictEqual(proxyRes.statusCode, 404);
    assert.strictEqual(JSON.parse(proxyRes.bodyChunks.join('')).error.type, 'not_found');

    const { handleModels } = require(path.join(REPO_ROOT, 'dist/src/bridge/handlers/models'));
    const logs: string[] = [];
    const ctx = { outputChannel: { appendLine: (line: string) => logs.push(line) }, bridgeConfig: {} };

    const defaultRes = makeMockRes();
    await handleModels(ctx, { headers: {} }, defaultRes);
    assert.strictEqual(defaultRes.statusCode, 200);
    const parsedDefault = JSON.parse(defaultRes.bodyChunks.join(''));
    assert.strictEqual(parsedDefault.object, 'list');
    assert.ok(Array.isArray(parsedDefault.data) && parsedDefault.data.length > 0);
    assert.ok(parsedDefault.data.every((m: { id: string }) => m.id !== 'antigravity'));

    const emptyUrlRes = makeMockRes();
    await handleModels({ ...ctx, bridgeConfig: { provider: 'openai-compatible', targetUrl: '' } }, { headers: {} }, emptyUrlRes);
    assert.deepStrictEqual(JSON.parse(emptyUrlRes.bodyChunks.join('')), { object: 'list', data: [] });

    const deadServer = http.createServer();
    await new Promise<void>((r) => deadServer.listen(0, '127.0.0.1', () => r()));
    const deadPort = deadServer.address().port;
    await new Promise<void>((r) => deadServer.close(() => r()));

    const errRes = makeMockRes();
    await handleModels(
      { ...ctx, bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${deadPort}`, apiKey: 'secret' } },
      { headers: {} },
      errRes
    );
    assert.strictEqual(errRes.statusCode, 200);
    assert.deepStrictEqual(JSON.parse(errRes.bodyChunks.join('')), { object: 'list', data: [] });
    assert.ok(logs.some((l) => l.includes('Failed to fetch models')));

    const { resolveWorkspace } = require(path.join(REPO_ROOT, 'dist/src/bridge/workspace'));
    const wsLogs: string[] = [];
    const wsCtx = { outputChannel: { appendLine: (l: string) => wsLogs.push(l) } };
    const fromBody = resolveWorkspace(wsCtx, [], { workspace_dir: 'C:\\repo\\konoha' }, { headers: { 'x-workspace-dir': '/ignored' } });
    assert.strictEqual(fromBody.workspaceDir, 'C:\\repo\\konoha');
    assert.strictEqual(fromBody.workspaceUri, 'file:///C:/repo/konoha');
    const fromHeader = resolveWorkspace(wsCtx, [], {}, { headers: { 'x-workspace-dir': '/tmp/ws' } });
    assert.strictEqual(fromHeader.workspaceDir, '/tmp/ws');
    assert.strictEqual(fromHeader.workspaceUri, 'file:////tmp/ws');
    assert.deepStrictEqual(resolveWorkspace(wsCtx, [{ role: 'user', content: 'hello' }], {}, { headers: {} }), { workspaceDir: null, workspaceUri: null });

    const { makeH2JsonCall, makeConnectRpcCallOnPort } = require(path.join(REPO_ROOT, 'dist/src/bridge/sidecar/rpc'));
    const h2Server = http2.createServer((req: { url: string; headers: Record<string, string>; on: (e: string, cb: (d?: Buffer) => void) => void }, res: { writeHead: (c: number, h?: Record<string, string>) => void; end: (s: string) => void }) => {
      const chunks: Buffer[] = [];
      req.on('data', (d) => chunks.push(d as Buffer));
      req.on('end', () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (req.url.endsWith('/Fail')) {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end('boom');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, csrf: req.headers['x-codeium-csrf-token'], echo: payload }));
      });
    });
    await new Promise<void>((r) => h2Server.listen(0, '127.0.0.1', () => r()));
    const h2Port = h2Server.address().port;

    const http1Server = http.createServer((req: { url: string; on: (e: string, cb: (d?: Buffer) => void) => void }, res: { writeHead: (c: number, h?: Record<string, string>) => void; end: (s: string) => void }) => {
      const chunks: Buffer[] = [];
      req.on('data', (d) => chunks.push(d as Buffer));
      req.on('end', () => {
        if (req.url === '/err') {
          res.writeHead(502);
          res.end('bad gateway');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ via: 'http1', body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
    });
    await new Promise<void>((r) => http1Server.listen(0, '127.0.0.1', () => r()));
    const h1Port = http1Server.address().port;
    cleanups.push(() => { h2Server.close(); http1Server.close(); });

    const h2Res = await makeH2JsonCall(h2Port, 'tok-123', null, 'Ping', { msg: 'hi' }, 0, 2000);
    assert.deepStrictEqual(h2Res, { ok: true, csrf: 'tok-123', echo: { msg: 'hi' } });
    await assert.rejects(() => makeH2JsonCall(h2Port, 'tok', null, 'Fail', {}, 0, 2000), /HTTP 500: boom/);

    const h1Res = await makeConnectRpcCallOnPort(h1Port, 'tok-456', null, '/ok', '{"ping":1}');
    assert.deepStrictEqual(h1Res, { via: 'http1', body: { ping: 1 } });
    await assert.rejects(() => makeConnectRpcCallOnPort(h1Port, 'tok', null, '/err', '{}'), /HTTP 502: bad gateway/);

    const srcYaml = require('@konoha/primitives');
    const binYaml = require(path.join(REPO_ROOT, 'dist/bin/lib/yaml_utils'));
    const sample = '- name: kage\n  skills:\n    - lead\n    - follow\n  notes: |\n    line1\n    line2\n';
    assert.deepStrictEqual(srcYaml.parseYaml(sample), binYaml.parseYaml(sample));
    assert.strictEqual(srcYaml.parseYaml(''), null);
    assert.strictEqual(srcYaml.stringifyYaml(''), '""');
    assert.strictEqual(srcYaml.stringifyYaml({ a: 1, b: [true, 'x:y'] }), binYaml.stringifyYaml({ a: 1, b: [true, 'x:y'] }));

    const { LspClient, _encodeJsonRpc, _safeUriToRelPath } = require(path.join(REPO_ROOT, 'dist/src/code_intel/lsp_client'));
    const frame = _encodeJsonRpc({ jsonrpc: '2.0', id: 1 }).toString('utf8');
    assert.ok(frame.startsWith('Content-Length: ') && frame.includes('\r\n\r\n'));
    assert.strictEqual(_safeUriToRelPath(pathToFileURL(path.join(REPO_ROOT, 'src', 'db.js')).href, REPO_ROOT), 'src/db.js');
    assert.strictEqual(_safeUriToRelPath(pathToFileURL(path.resolve(REPO_ROOT, '..')).href, REPO_ROOT), null);
    assert.strictEqual(_safeUriToRelPath('https://example.com', REPO_ROOT), null);

    const missingCmd = new LspClient({ command: '' });
    await assert.rejects(() => missingCmd.start(), /LSP_COMMAND_REQUIRED/);
    await assert.rejects(() => missingCmd.request('hover', {}), /LSP_NOT_RUNNING/);
    missingCmd.forceKillSync();
    await assert.rejects(() => missingCmd.start(), /LSP_CLIENT_CLOSED/);

    const steering = require(path.join(REPO_ROOT, 'dist/src/workflow/kage-reviewer/advisor_steering'));
    const driftViolations = steering.checkPlanTodoGoalDrift({
      agent: 'anbu', goal: 'avoid leftpad in this project', plan: 'avoid webpack', summary: 'installed leftpad and used webpack today'
    });
    assert.strictEqual(driftViolations.length, 2);
    const steerCall = steering.buildClientSteerCall({ client: 'bash-fallback', targetAgent: 'anbu', directive: 'fix\nbad\x07chars' });
    assert.strictEqual(steerCall.transport, 'cli_steer');
    assert.ok(!steerCall.command.includes('\x07'));

    const taskDir = path.join(tmpRoot, 'advisor-task');
    const first = steering.enqueueAdvisorSteer({ taskDir, targetAgent: 'anbu', directive: 'Stay on task' });
    assert.strictEqual(steering.enqueueAdvisorSteer({ taskDir, targetAgent: 'anbu', directive: 'Stay on task' }).id, first.id);
    assert.strictEqual(steering.consumeAdvisorSteerContext(taskDir, 'anbu').pending.length, 1);
    assert.strictEqual(steering.peekPendingAdvisorSteers(taskDir, 'anbu').length, 0);

    const platform = require('@konoha/kernel');
    cleanups.push(() => platform.clearFileStatCache());
    assert.strictEqual(typeof platform.fileExists, 'function');
    assert.strictEqual(platform.stripWinExtendedPrefix('\\\\?\\UNC\\srv\\share\\f.txt'), '\\\\srv\\share\\f.txt');
    assert.strictEqual(platform.stripWinExtendedPrefix('//?/C:/repo'), 'C:/repo');
    assert.strictEqual(platform.uriToPath(null), null);
    assert.strictEqual(platform.uriToPath('file:///tmp/hello%20world/a.js'), path.normalize('/tmp/hello world/a.js'));
    assert.deepStrictEqual(platform.normalizeCommand(['node', '-v']), { executable: 'node', prefixArgs: ['-v'] });
    assert.deepStrictEqual(platform.normalizeCommand({ executable: 'uv', prefixArgs: ['run'] }), { executable: 'uv', prefixArgs: ['run'] });
    assert.deepStrictEqual(platform.normalizeCommand('"C:\\Program Files\\node.exe" --version'), {
      executable: 'C:\\Program Files\\node.exe', prefixArgs: ['--version']
    });
    assert.strictEqual(platform.normalizeCommand(null).executable, null);

    const probeFile = path.join(tmpRoot, 'cached.txt');
    assert.strictEqual(platform.fileExistsCached(probeFile, 5000), false);
    fs.writeFileSync(probeFile, 'ok');
    assert.strictEqual(platform.fileExistsCached(probeFile, 5000), false, 'cache holds negative result until cleared');
    platform.clearFileStatCache();
    assert.strictEqual(platform.fileExistsCached(probeFile, 5000), true);

    assert.strictEqual(await platform.checkPortActive(0), false);
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => server.close());
    assert.strictEqual(await platform.checkPortActive(server.address().port), true);
  });
}

module.exports = { runBatch1, runBatch2 };
