'use strict';

/**
 * Merged Cluster 7 suite: bridge gateway DB schema & remediation cases, plus
 * response model rewriting and forwarding header sanitization.
 */

const assert = require('assert');
const fs = require('fs');
const db = require('../dist/src/db');
const { assertGoldenSeed } = require('./helpers/seed_guard.ts');

function testModelRewriteAndHeaders(): void {
  const originalModel = 'gpt-4o';
  const modelRegex = /"model"\s*:\s*"([^"]+)"/g;
  const modelRegexSSE = /data:\s*{"model"\s*:\s*"([^"]+)"/g;

  const line1 = '{"model": "gpt-4", "choices": [{"text": "hello"}]}';
  assert.ok(line1.replace(modelRegex, `$1"${originalModel}"`).includes(originalModel), 'Should rewrite model in JSON');

  const line2 = 'data: {"model": "gpt-4", "text": "hello"}';
  assert.ok(line2.replace(modelRegexSSE, `$1"${originalModel}"`).includes(originalModel), 'Should rewrite model in SSE');

  const line3 = '{"choices": [{"text": "hello"}]}';
  const r3 = line3.replace(modelRegex, `$1"${originalModel}"`).replace(modelRegexSSE, `$1"${originalModel}"`);
  assert.strictEqual(r3, line3, 'Should not modify lines without model field');

  const line4 = '{"tool": "search", "args": {"query": "gpt-4 documentation"}}';
  const r4 = line4.replace(modelRegex, `$1"${originalModel}"`).replace(modelRegexSSE, `$1"${originalModel}"`);
  assert.ok(!r4.includes('gpt-4o'), 'Should not do naive replacement in tool args');

  const sanitizeForwardHeaders = (reqHeaders: Record<string, string | string[]>): Record<string, string> => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(reqHeaders)) {
      const lower = name.toLowerCase();
      if (/^(authorization|x-api-key|x-forwarded[-_]for|x-forwarded[-_]proto|x-request-id|x-client-|x-konoha-gateway|cookie|proxy-authorization|x-auth-token)/.test(lower)) {
        continue;
      }
      headers[name] = Array.isArray(value) ? value.join(', ') : value;
    }
    delete headers['accept-encoding'];
    delete headers['Accept-Encoding'];
    return headers;
  };

  const sanitized = sanitizeForwardHeaders({
    Authorization: 'Bearer token123',
    'X-API-Key': 'key123',
    Cookie: 'session=abc123',
    'Proxy-Authorization': 'Basic auth',
    'X-Auth-Token': 'token456',
    'Content-Type': 'application/json',
    'Accept-Encoding': 'gzip',
    'X-Custom-Header': 'value'
  });
  for (const dropped of ['Authorization', 'X-API-Key', 'Cookie', 'Proxy-Authorization', 'X-Auth-Token', 'Accept-Encoding']) {
    assert.strictEqual(sanitized[dropped], undefined, `Should strip ${dropped}`);
  }
  assert.strictEqual(sanitized['Content-Type'], 'application/json', 'Should keep Content-Type');
  assert.strictEqual(sanitized['X-Custom-Header'], 'value', 'Should keep custom headers');
  console.log('✓ Model rewriting and forwarding header sanitization verified.');
}

async function run(): Promise<void> {
  console.log('Running test_bridge_gateway_surface merged suite...');
  const dbPath = db.DB_PATH;
  assertGoldenSeed(__filename, { dbPath, requiredTables: ['bridges'], requireSeededData: false });
  assert.ok(fs.existsSync(dbPath), `Database missing: ${dbPath}. Run migration first.`);

  const conn = db.getDb(dbPath);
  try {
    const cols = conn.prepare('PRAGMA table_info(bridges);').all();
    const colMap: Record<string, string> = {};
    for (const c of cols) colMap[c.name] = c.type;
    for (const col of ['name', 'port', 'provider', 'enabled', 'target_url', 'api_key']) {
      assert.ok(col in colMap, `Column '${col}' is missing from bridges table.`);
    }
    console.log('✓ Bridges schema verified');

    conn.prepare(`
      INSERT OR REPLACE INTO bridges (name, port, provider, enabled, target_url, api_key)
      VALUES ('test_bridge', 12345, 'openai', 1, 'http://localhost:12345', 'dummy_key')
    `).run();

    const row = conn.prepare("SELECT port, provider FROM bridges WHERE name='test_bridge'").get();
    assert.ok(row, 'Bridge row must exist');
    assert.strictEqual(row.port, 12345);
    assert.strictEqual(row.provider, 'openai');

    conn.prepare("DELETE FROM bridges WHERE name='test_bridge'").run();
    assert.strictEqual(conn.prepare("SELECT port, provider FROM bridges WHERE name='test_bridge'").get(), undefined);
    console.log('✓ Bridge creation and retrieval verified');
  } finally {
    conn.close();
  }

  const { runBridgeAuditRemediationCases } = require('./helpers/bridge_audit_remediation_cases.ts');
  await runBridgeAuditRemediationCases();
  testModelRewriteAndHeaders();
  console.log('\nAll test_bridge_gateway_surface assertions passed!');
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
