#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../dist/src/db');
const vector_search = require('@konoha/kernel');

async function testRrfDeterministicOrdering() {
  const list1 = ['item-a', 'item-b', 'item-c'];
  const list2 = ['item-b', 'item-a', 'item-d'];

  const fused1 = vector_search.reciprocalRankFusion([list1, list2], 60);
  const fused2 = vector_search.reciprocalRankFusion([list1, list2], 60);

  assert.deepStrictEqual(fused1, fused2, 'RRF should be completely deterministic');
  const topKeys = fused1.map(([k]) => k);
  assert.strictEqual(topKeys[0], 'item-a');
  assert.ok(topKeys.slice(0, 2).includes('item-b'));
  assert.ok(topKeys.slice(2).includes('item-c'));
  assert.ok(topKeys.slice(2).includes('item-d'));
}

async function testExtensionLoadUnavailableFallback() {
  const mockConn = {
    loadExtension() {
      throw new Error('not authorized');
    }
  };
  const res = vector_search.enableLoadExtensionSafe(mockConn);
  assert.strictEqual(res, false, 'Should return false when enableLoadExtensionSafe fails');
}

async function testChunkBackfillIdempotency() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vec-test-'));
  try {
    const testDb = path.join(tmp, 'skills_vector_test.db');
    const conn = db.getConnection(testDb);
    db.setupSchema(conn);

    const content = `# Architecture Overview
This is the system architecture guide.

## Security Practices
Follow standard security hardening rules.
`;
    conn.prepare(`
      INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('kage-skill', 'kage-skill', 'skill', 'architecture, security', content, '/path/SKILL.md', content.length, 10);

    const cnt1 = await vector_search.backfillAllEmbeddings(conn, false);
    assert.ok(cnt1 > 0, 'Should have created chunks on first backfill');

    const total1 = conn.prepare("SELECT COUNT(*) as c FROM skill_chunks WHERE skill_name = 'kage-skill'").get().c;

    const cnt2 = await vector_search.backfillAllEmbeddings(conn, false);
    assert.strictEqual(cnt2, 0, 'Second incremental backfill should create 0 new chunks');

    const total2 = conn.prepare("SELECT COUNT(*) as c FROM skill_chunks WHERE skill_name = 'kage-skill'").get().c;
    assert.strictEqual(total1, total2, 'Chunk count must remain identical');
    conn.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testSkillChunksSchemaAndColumns() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vec-schema-'));
  try {
    const testDb = path.join(tmp, 'test.db');
    const conn = db.getConnection(testDb);
    db.setupSchema(conn);

    const columns = new Set(conn.prepare("PRAGMA table_info(skill_chunks);").all().map(r => r.name));
    const expected = new Set(['id', 'skill_name', 'chunk_index', 'chunk_text', 'embedding']);
    for (const exp of expected) {
      assert.ok(columns.has(exp), `skill_chunks missing required column: ${exp}`);
    }
    conn.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testMultilingualIndonesianQueriesTop5() {
  const targetDb = process.env.KONOHA_DB_PATH || path.join(os.homedir(), '.konoha', 'konoha.db');
  if (!fs.existsSync(targetDb)) {
    console.log(`Skipping testMultilingualIndonesianQueriesTop5: ${targetDb} not found`);
    return;
  }

  const conn = db.getConnection(targetDb);
  try {
    let chunkCount = 0;
    try {
      chunkCount = conn.prepare("SELECT COUNT(*) as c FROM skill_chunks WHERE embedding IS NOT NULL").get().c;
    } catch (_) {}
    if (chunkCount === 0) {
      console.log('Skipping testMultilingualIndonesianQueriesTop5: 0 skill_chunks found');
      return;
    }
    const testCases = [
      ['Bagaimana cara membuat styling antarmuka frontend yang modern dan rapi', 'jonin-skill'],
      ['Deployment infrastruktur cloud dan perbaikan bug backend', 'anbu-skill'],
      ['Keputusan arsitektur sistem dan audit keamanan kode', 'kage-skill'],
      ['Mencari struktur kode dan pemetaan dependensi berkas', 'genin-skill'],
      ['Menulis dokumentasi teknis panduan API dan README', 'tokubetsu-jonin-skill'],
    ];

    for (const [idQuery, expectedSkill] of testCases) {
      const results = await vector_search.findSkillSemantic(conn, idQuery, 5, 20);
      const matchedNames = results.map(r => r.name);
      const matchedSkillNames = results.map(r => r.skill_name || r.skillName);
      const found = matchedNames.some((n, idx) => n.includes(expectedSkill) || (matchedSkillNames[idx] && matchedSkillNames[idx].includes(expectedSkill)));
      assert.ok(found, `Query '${idQuery}' did not retrieve '${expectedSkill}' in top-5: ${matchedNames.join(', ')}`);
    }
  } finally {
    conn.close();
  }
}

async function testClangCanonicalSearchRanking() {
  const targetDb = process.env.KONOHA_DB_PATH || path.join(os.homedir(), '.konoha', 'konoha.db');
  if (!fs.existsSync(targetDb)) return;

  const conn = db.getConnection(targetDb);
  try {
    const existing = conn.prepare("SELECT 1 FROM skills WHERE name = 'clang'").get();
    if (!existing) {
      conn.prepare(`
        INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('clang', 'clang', 'skill', 'clang, compiler, c, cpp, c++, llvm, build tool', '# Clang\nC and C++ Clang compiler toolchain and diagnostics.', path.join(os.homedir(), '.agents', 'skills', 'clang', 'SKILL.md'), 120, 5);
      try {
        conn.prepare(`
          INSERT INTO skills_fts (name, skill_name, tags, content)
          VALUES (?, ?, ?, ?)
        `).run('clang', 'clang', 'clang, compiler, c, cpp, c++, llvm, build tool', '# Clang\nC and C++ Clang compiler toolchain and diagnostics.');
      } catch (_) {}
    }

    const semantic = await vector_search.findSkillSemantic(conn, 'clang', 3, 20);
    assert.ok(semantic.length > 0, 'findSkillSemantic should return results for clang');
    assert.strictEqual(semantic[0].name, 'clang', `Canonical skill "clang" must be rank #1 in findSkillSemantic, got "${semantic[0].name}"`);
    assert.strictEqual(semantic[0].type, 'skill', 'Rank #1 result must be of type skill');

    const hybrid = await vector_search.findSkillHybrid(conn, 'clang', { topK: 3 });
    assert.ok(hybrid.length > 0, 'findSkillHybrid should return results for clang');
    assert.strictEqual(hybrid[0].name, 'clang', `Canonical skill "clang" must be rank #1 in findSkillHybrid, got "${hybrid[0].name}"`);
    assert.strictEqual(hybrid[0].type, 'skill', 'Rank #1 result in hybrid must be of type skill');
  } finally {
    conn.close();
  }
}

async function testSearchChunksRagFusionAndRerank() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vec-rag-'));
  const conn = db.getConnection(path.join(tmp, 'rag.db'));
  try {
    db.setupSchema(conn);
    const docs = [
      ['auth-guide', 'JWT HMAC token verification and signature checks for HTTP bearer credentials.', 'security, jwt'],
      ['css-theme', 'CSS custom properties, color palette tokens, and typography grid spacing.', 'ui, css']
    ];
    for (const [name, content, tags] of docs) {
      conn.prepare(`
        INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count)
        VALUES (?, ?, 'skill', ?, ?, ?, ?, 1)
      `).run(name, name, tags, content, `/tmp/${name}.md`, content.length);
      conn.prepare('INSERT INTO skills_fts (name, skill_name, tags, content) VALUES (?, ?, ?, ?)').run(name, name, tags, content);
      const vec = await vector_search.embedText(content);
      conn.prepare('INSERT INTO skill_chunks (skill_name, chunk_index, chunk_text, embedding) VALUES (?, 0, ?, ?)')
        .run(name, content, Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength));
    }

    const noRerank = await vector_search.searchChunksRAG(conn, 'HMAC signature verification', { rerank: false, topK: 2 });
    assert.ok(noRerank.length >= 1, 'Expected at least 1 chunk candidate from RRF');
    assert.ok(typeof noRerank[0].rrf_score === 'number' && noRerank[0].rrf_score > 0, 'Expected positive rrf_score');
    assert.strictEqual(noRerank[0].skill_name, 'auth-guide');

    const withRerank = await vector_search.searchChunksRAG(conn, 'cryptographic token signature check', { rerank: true, topK: 2 });
    assert.ok(withRerank.length >= 1);
    assert.strictEqual(withRerank[0].skill_name, 'auth-guide');
    assert.ok(typeof withRerank[0].rerank_score === 'number');
  } finally {
    conn.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testSkillRankingFixesAndStopWords() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vec-ranking-'));
  const conn = db.getConnection(path.join(tmp, 'ranking.db'));
  try {
    db.setupSchema(conn);
    const seedRows: Array<[string, string, string, string, string]> = [
      ['i-have-adhd', 'i-have-adhd', 'skill', 'adhd, pacing, step, response', '# I Have ADHD\nStep list rule agent action response error fix bug properly.'],
      ['antislop', 'antislop', 'skill', 'antislop, rules, hygiene', '# AntiSlop\nRules for agent response quality, bug check, and error hygiene.'],
      ['tokubetsu-jonin-skill', 'tokubetsu-jonin-skill', 'skill', 'docs, technical writing, readme', '# Tokubetsu Jonin\nTechnical documentation, API guide, and routing notes for docs.'],
      ['sannin-skill', 'sannin-skill', 'skill', 'sannin, delegation, routing, orchestrator', '# Sannin Router\nTask triage, sannin delegation, routing rules, and subagent orchestration.'],
      ['konoha', 'konoha', 'skill', 'konoha, contract, delegation, routing', '# Konoha Runtime\nRuntime contract for sannin delegation routing and MCP tool execution.'],
      ['anbu-skill', 'anbu-skill', 'skill', 'anbu, backend, devops, bugfix', '# Anbu Backend\nBackend services, API endpoints, bug fixing, and infrastructure automation.'],
      ['typescript-expert', 'typescript-expert', 'reference', 'typescript, strict, types, api', '# TypeScript Expert\nTypeScript 5.8 strict mode, generics, and type-safe backend API design.'],
      ['js-backend-expert', 'js-backend-expert', 'reference', 'nodejs, typescript, backend, api, sqlite', '# JS Backend Expert\nNode.js and TypeScript backend API architecture with SQLite, Fastify, and Hono.'],
      ['ci-cd-devops-architect', 'ci-cd-devops-architect', 'reference', 'terraform, kubernetes, deployment, ci-cd', '# CI/CD DevOps Architect\nTerraform infrastructure as code, Kubernetes deployment manifests, and Helm pipelines.']
    ];
    const ins = conn.prepare(`
      INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, 4)
    `);
    for (const [name, skillName, type, tags, content] of seedRows) {
      ins.run(name, skillName, type, tags, content, `/tmp/${name}.md`, content.length);
    }

    const routingRes = vector_search.findSkillSemantic(conn, 'sannin delegation routing bug', 5, 25);
    const routingNames = routingRes.map((r) => r.name);
    assert.ok(routingNames.length > 0, 'Must return results for sannin delegation routing bug');
    assert.strictEqual(routingNames[0], 'sannin-skill', `Expected sannin-skill #1, got: ${routingNames.join(', ')}`);
    assert.ok(!routingNames.slice(0, 3).includes('i-have-adhd'), `i-have-adhd must not appear in top 3: ${routingNames.join(', ')}`);
    assert.ok(!routingNames.slice(0, 2).includes('tokubetsu-jonin-skill'), `tokubetsu-jonin-skill must not outrank delegation skills: ${routingNames.join(', ')}`);

    const tsBackendRes = vector_search.findSkillSemantic(conn, 'typescript backend api sqlite', 3, 25);
    const tsBackendNames = tsBackendRes.map((r) => r.name);
    assert.ok(
      tsBackendNames.includes('js-backend-expert') && tsBackendNames.includes('typescript-expert'),
      `Expected reference domain skills js-backend-expert & typescript-expert in top 3, got: ${tsBackendNames.join(', ')}`
    );

    const devopsRes = vector_search.findSkillSemantic(conn, 'terraform kubernetes deployment', 3, 25);
    assert.strictEqual(devopsRes[0]?.name, 'ci-cd-devops-architect', `Expected ci-cd-devops-architect #1, got: ${devopsRes.map((r) => r.name).join(', ')}`);

    const adhdExact = vector_search.findSkillSemantic(conn, 'i-have-adhd', 3, 25);
    assert.strictEqual(adhdExact[0]?.name, 'i-have-adhd', 'Explicit query "i-have-adhd" must still return exact match #1');

    const slopExact = vector_search.findSkillSemantic(conn, 'antislop', 3, 25);
    assert.strictEqual(slopExact[0]?.name, 'antislop', 'Explicit query "antislop" must still return exact match #1');

    const hybridRefRes = await vector_search.findSkillHybrid(conn, 'typescript backend api sqlite', { topK: 3, rerank: false });
    const hybridRefNames = hybridRefRes.map((r) => r.name);
    assert.ok(
      hybridRefNames.includes('js-backend-expert') && hybridRefNames.includes('typescript-expert'),
      `findSkillHybrid must preserve reference domain skills in top 3, got: ${hybridRefNames.join(', ')}`
    );
    const hybridAdhd = await vector_search.findSkillHybrid(conn, 'i-have-adhd', { topK: 3, rerank: false });
    assert.strictEqual(hybridAdhd[0]?.name, 'i-have-adhd', 'findSkillHybrid explicit "i-have-adhd" must be #1');
  } finally {
    conn.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function run() {
  console.log('Running test_vector_search.js...');
  console.log('1. testRrfDeterministicOrdering');
  await testRrfDeterministicOrdering();
  console.log('2. testExtensionLoadUnavailableFallback');
  await testExtensionLoadUnavailableFallback();
  console.log('3. testChunkBackfillIdempotency');
  await testChunkBackfillIdempotency();
  console.log('4. testSkillChunksSchemaAndColumns');
  await testSkillChunksSchemaAndColumns();
  console.log('5. testMultilingualIndonesianQueriesTop5');
  await testMultilingualIndonesianQueriesTop5();
  console.log('6. testClangCanonicalSearchRanking');
  await testClangCanonicalSearchRanking();
  console.log('7. testSearchChunksRagFusionAndRerank');
  await testSearchChunksRagFusionAndRerank();
  console.log('8. testSkillRankingFixesAndStopWords');
  await testSkillRankingFixesAndStopWords();
  console.log('test_vector_search.js passed cleanly.');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
