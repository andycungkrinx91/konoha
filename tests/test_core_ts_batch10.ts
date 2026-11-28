#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');

function assertPureTsCompiled(relModule: string) {
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'src', `${relModule}.ts`)), `missing src/${relModule}.ts`);
  assert.strictEqual(fs.existsSync(path.join(REPO_ROOT, 'src', `${relModule}.js`)), false, `unexpected legacy shim src/${relModule}.js`);
  assert.strictEqual(fs.existsSync(path.join(REPO_ROOT, 'dist', `${relModule}.js`)), false, `unexpected legacy flat output dist/${relModule}.js`);
  const compiledPath = path.join(REPO_ROOT, 'dist', 'src', `${relModule}.js`);
  assert.ok(fs.existsSync(compiledPath), `missing compiled ${compiledPath}`);
  const compiled = require(compiledPath);
  assert.ok(Object.keys(compiled).length > 0, `${relModule}: compiled module exports must be non-empty`);
  return { compiled };
}

async function runTests() {
  console.log('Running test_core_ts_batch10.js...');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-batch10-'));
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const prevSemantic = process.env.KONOHA_SEMANTIC_SEARCH;
  process.env.KONOHA_SEMANTIC_SEARCH = '0';

  try {
    const modules = [
      'vector_backfill',
      'vector_search',
      'skill_authorization',
      'db_schema',
      'db',
      'guardrail_plugin_templates',
      'project_konoha_mcp_guardrail',
      'web/static_files',
      'token_sampler'
    ];
    for (const mod of modules) assertPureTsCompiled(mod);

    const db = require('../dist/src/db');
    const distDb = require('../dist/src/db');
    const dbPath = path.join(tmpRoot, 'test.db');
    db.DB_PATH = dbPath;
    assert.strictEqual(distDb.DB_PATH, dbPath, 'DB_PATH setter must stay live across shim/dist');
    assert.strictEqual(process.env.KONOHA_DB_PATH, dbPath, 'DB_PATH setter must sync KONOHA_DB_PATH');
    assert.throws(() => db.openRawConnection(''), /requires an explicit database path/i);

    const conn = db.getConnection(dbPath, false);
    db.setupSchema(conn);
    const schemaCheck = db.validateCanonicalSchema(conn);
    assert.strictEqual(schemaCheck.valid, true, `Canonical schema check failed: ${schemaCheck.errors.join('; ')}`);
    assert.strictEqual(db.sanitizeFts5Query('AND memory OR foo*'), 'and memory OR foo*');
    assert.strictEqual(db.sanitizeFts5Query('AND *foo OR'), 'and foo or');
    conn.close();

    const authz = require('../dist/src/skill_authorization');
    assert.strictEqual(authz.classifySkill('anbu-skill').red, false);
    assert.strictEqual(authz.classifySkill('akatsuki-skill').red, true);
    assert.strictEqual(authz.authorizeSkillAccess({ skillName: 'akatsuki-skill', agentName: 'genin' }).authorized, false);
    assert.strictEqual(authz.authorizeSkillAccess({ skillName: 'akatsuki-skill', agentName: 'akatsuki' }).authorized, true);
    assert.throws(
      () => authz.assertLabDbPath(dbPath),
      (err) => err && err.code === authz.LAB_DB_ISOLATION_VIOLATION
    );

    const vb = require('../dist/src/vector_backfill');
    const vs = require('../dist/src/vector_search');
    const memConn = db.getConnection(':memory:', false);
    db.setupSchema(memConn);
    assert.strictEqual(await vb.backfillAllEmbeddings(memConn, false), 0);
    assert.deepStrictEqual(vs.findSkillSemantic(memConn, ''), []);
    assert.ok(vs.reciprocalRankFusion([['a', 'b'], ['b', 'a']], 60).length === 2);
    memConn.close();

    const templates = require('../dist/src/guardrail_plugin_templates');
    assert.ok(templates.PLUGIN_MANIFEST_JSON.includes('konoha-mcp-guard'));
    const guard = require('../dist/src/project_konoha_mcp_guardrail');
    const outsideEval = guard.evaluateProjectMcpGuardrail(
      { tool_name: 'read_file', tool_input: { path: path.join(tmpRoot, 'x.txt') }, cwd: tmpRoot },
      { projectRoot: tmpRoot }
    );
    assert.strictEqual(outsideEval.allowed, true);
    assert.strictEqual(outsideEval.enforced, false);
    const secretWrite = guard.evaluateProjectMcpGuardrail(
      { tool_name: 'write_file', tool_input: { path: path.join(REPO_ROOT, '.env.local') } },
      { projectRoot: REPO_ROOT }
    );
    assert.strictEqual(secretWrite.allowed, false);
    assert.strictEqual(secretWrite.code, 'SECRET_FILE_WRITE_DENIED');

    const staticFiles = require('../dist/src/web/static_files');
    assert.ok(staticFiles.MIME_TYPES['.html'].includes('text/html'));
    const mockRes = { writeHead() {}, end() {} };
    assert.strictEqual(staticFiles.serveAssetFile(mockRes, '/assets/nonexistent-batch10-probe.png'), false);

    const tokenSampler = require('../dist/src/token_sampler');
    assert.strictEqual(tokenSampler.countTiktoken(''), 0);
    assert.ok(tokenSampler.countTiktoken('Konoha Batch 10 token count probe') > 0);
    const drift = tokenSampler.getDriftMetrics({ force: true });
    assert.ok(drift.sampleCount >= 2, `Expected >= 2 sample docs from dist/ fallback, got ${drift.sampleCount}`);

    console.log('✓ All test_core_ts_batch10 checks passed cleanly!');
  } finally {
    if (prevDbPath !== undefined) process.env.KONOHA_DB_PATH = prevDbPath;
    else delete process.env.KONOHA_DB_PATH;
    if (prevSemantic !== undefined) process.env.KONOHA_SEMANTIC_SEARCH = prevSemantic;
    else delete process.env.KONOHA_SEMANTIC_SEARCH;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
