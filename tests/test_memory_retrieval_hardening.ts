'use strict';
require('./helpers/isolate_db.ts');

/**
 * tests/test_memory_retrieval_hardening.ts — Comprehensive regression tests for
 * Project Memory, Episodic Memory, Long-Term Memory, Hybrid Semantic Retrieval,
 * Zero-Hallucination Guards, Lost-in-the-Middle Ordering, and Bridge Compaction.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const kernel = require('@konoha/kernel');
const domain = require('@konoha/domain');
const personaMemory = domain.personaMemory;
const db = require('../dist/src/db');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const sharedContext = require('../dist/src/mcp/shared_context');
const { compactConversationHistory } = require('../dist/src/bridge/request_budget');
const { dispatchPersonaMemory } = require('../dist/src/mcp/persona_memory_dispatch');

async function run() {
  console.log('Running test_memory_retrieval_hardening...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-mem-hardening-'));
  const dbPath = path.join(tmpDir, 'hardening.db');
  const projA = path.join(tmpDir, 'proj_a');
  const projB = path.join(tmpDir, 'proj_b');
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });
  personaMemory.DB_PATH = dbPath;
  db.DB_PATH = dbPath;

  try {
    // P0-1: Agent-scoped FTS5 binding + hyphenated agent name + zero-hallucination no-match
    const mAnbu1 = personaMemory.remember({
      agentName: 'anbu',
      title: 'PgBouncer Pool Limit',
      content: 'Configure pgbouncer transaction pooling with max_client_conn=500.',
      projectPath: projA,
      dbPath
    });
    personaMemory.remember({
      agentName: 'anbu',
      title: 'CSS Theme Rule',
      content: 'Use dark emerald surfaces for the settings modal.',
      projectPath: projA,
      dbPath
    });
    const mToku = personaMemory.remember({
      agentName: 'tokubetsu_jonin',
      title: 'Manual PDF Rebuild',
      content: 'Rebuild docs/MANUAL.pdf with scripts/build_manual_pdf.ts after editing MANUAL.md.',
      projectPath: projA,
      dbPath
    });

    const ftsHit = personaMemory.recall({
      agentName: 'anbu',
      query: 'pgbouncer transaction pooling',
      projectPath: projA,
      limit: 5,
      dbPath
    });
    assert.strictEqual(ftsHit.length, 1, 'Agent-scoped FTS5 recall must return only matching rows');
    assert.strictEqual(ftsHit[0].id, mAnbu1.id);

    // Non-matching specific query must return [] (zero unrelated memory hallucination)
    const noHit = personaMemory.recall({
      agentName: 'anbu',
      query: 'kubernetes helm chart ingress tls',
      projectPath: projA,
      limit: 5,
      dbPath
    });
    assert.strictEqual(noHit.length, 0, 'Unmatched specific query must return [] instead of unrelated recent rows');

    // Hyphen/underscore normalization + hyphenated FTS5 safety
    const tokuHit = personaMemory.recall({
      agentName: 'tokubetsu-jonin',
      query: 'MANUAL.pdf build_manual_pdf',
      projectPath: projA,
      limit: 5,
      dbPath
    });
    assert.strictEqual(tokuHit.length, 1, 'tokubetsu_jonin saved memory must be recallable via tokubetsu-jonin');
    assert.strictEqual(tokuHit[0].id, mToku.id);
    console.log('  ✓ P0-1 & P1-4: Agent-scoped FTS5 binding, hyphenated agents, and zero-hallucination miss passed');

    // P1-2, P1-3, P1-11: Project-scoped dedup, strictSession isolation, global long-term rule visibility, verification upgrade
    assert.strictEqual(
      personaMemory.memoryContentExists({ content: 'Configure pgbouncer transaction pooling with max_client_conn=500.', agentName: 'anbu', projectPath: projA, dbPath }),
      true
    );
    assert.strictEqual(
      personaMemory.memoryContentExists({ content: 'Configure pgbouncer transaction pooling with max_client_conn=500.', agentName: 'anbu', projectPath: projB, dbPath }),
      false,
      'memoryContentExists must isolate Project A from Project B'
    );

    const globalRule = personaMemory.remember({
      agentName: 'anbu',
      title: 'Global Security Invariant',
      content: 'Always parameterize SQLite queries to prevent SQL injection.',
      projectPath: null,
      sessionId: '',
      dbPath
    });
    const sessAEp = personaMemory.remember({
      agentName: 'anbu',
      title: 'Session A Debug',
      content: 'Session alpha observed port 7777 bind conflict.',
      memoryType: 'episodic',
      projectPath: projA,
      sessionId: 'sess-alpha',
      dbPath
    });
    personaMemory.remember({
      agentName: 'anbu',
      title: 'Session B Debug',
      content: 'Session beta observed port 8888 timeout.',
      memoryType: 'episodic',
      projectPath: projB,
      sessionId: 'sess-alpha',
      dbPath
    });

    // Non-strict session recall in projA must see global long-term persona rule AND projA sess-alpha episode, never projB
    const nonStrict = personaMemory.recall({
      agentName: 'anbu',
      projectPath: projA,
      sessionId: 'sess-alpha',
      limit: 10,
      dbPath
    });
    assert.ok(nonStrict.some((m: { id: string }) => m.id === globalRule.id), 'Non-strict session recall must retain global long-term persona rules');
    assert.ok(nonStrict.some((m: { id: string }) => m.id === sessAEp.id), 'Active session episodic memory must be visible');
    assert.ok(!nonStrict.some((m: { content: string }) => m.content.includes('8888')), 'Foreign project memory must never leak');

    // Strict session recall must exclude global rules and foreign projects
    const strictOnly = personaMemory.recall({
      agentName: 'anbu',
      projectPath: projA,
      sessionId: 'sess-alpha',
      strictSession: true,
      limit: 10,
      dbPath
    });
    assert.strictEqual(strictOnly.length, 1);
    assert.strictEqual(strictOnly[0].id, sessAEp.id);

    // Duplicate remember() upgrades unverified/inferred -> confirmed
    const infRow = personaMemory.remember({
      agentName: 'kage',
      content: 'Keep CI timeout fixed at 3600 seconds.',
      projectPath: projA,
      sourceType: 'inferred',
      confidence: 0.5,
      dbPath
    });
    assert.strictEqual(infRow.provenance.verification_status, 'inferred');
    const upgraded = personaMemory.remember({
      agentName: 'kage',
      content: 'Keep CI timeout fixed at 3600 seconds.',
      projectPath: projA,
      verificationStatus: 'confirmed',
      confidence: 1.0,
      dbPath
    });
    assert.strictEqual(upgraded.id, infRow.id);
    assert.strictEqual(upgraded.provenance.verification_status, 'confirmed');
    assert.strictEqual(upgraded.provenance.confidence, 1.0);

    // Future valid_from must be hidden until valid
    const futureDate = new Date(Date.now() + 86400_000).toISOString();
    const futureMem = personaMemory.remember({
      agentName: 'anbu',
      content: 'Future scheduled migration rule XYZ999.',
      projectPath: projA,
      validFrom: futureDate,
      dbPath
    });
    const futureHit = personaMemory.recall({ agentName: 'anbu', query: 'XYZ999', projectPath: projA, dbPath });
    assert.strictEqual(futureHit.some((m: { id: string }) => m.id === futureMem.id), false, 'Future valid_from memory must not be recalled early');
    console.log('  ✓ P1-2, P1-3, P1-11: Project isolation, strictSession, global rules, verification upgrade, and valid_from passed');

    // P1-5 & P1-6: correctMemory secret guard, supersede cycle/inactive guard, maintenance double-mutate + revert order
    assert.throws(() => personaMemory.correctMemory({
      id: mAnbu1.id,
      newContent: 'Leaked key: sk-1234567890abcdefghijklmnop',
      dbPath
    }), /MEMORY_BOUNDARY_VIOLATION/);

    const w1 = personaMemory.remember({ agentName: 'anbu', content: 'Inactive candidate one.', projectPath: projA, dbPath });
    const w2 = personaMemory.remember({ agentName: 'anbu', content: 'Active candidate two.', projectPath: projA, dbPath });
    personaMemory.withdrawMemory({ id: w1.id, reason: 'retired', dbPath });
    assert.throws(() => personaMemory.supersedeMemory({ oldId: w2.id, newId: w1.id, dbPath }), /must be active/);

    // Maintenance: duplicate + stale in same run must NOT un-supersede the deduplicated row, and revert must cleanly restore
    const staleDate = new Date(Date.now() - 120 * 86400_000).toISOString();
    const connM = personaMemory.getDb(dbPath);
    personaMemory.initMemoryTables(connM);
    const pHashA = personaMemory.computeProjectHash(projA);
    connM.prepare(`
      INSERT INTO persona_memories (
        id, project_hash, session_id, agent_name, memory_type, title, content, tags, importance,
        domain, source_type, source_ref, creator_agent, confidence, verification_status,
        lifecycle_status, valid_from, valid_until, last_verified_at, access_count, salience, metadata_json, created_at, updated_at
      ) VALUES
      ('dup_keep_000001', ?, '', 'genin', 'rule', 'Dup', 'Identical stale unverified note.', '', 1, 'project', 'inferred', '', 'genin', 0.8, 'inferred', 'active', ?, '', ?, 0, 1.0, '{}', ?, ?),
      ('dup_drop_000002', ?, '', 'genin', 'rule', 'Dup', 'Identical stale unverified note.', '', 1, 'project', 'inferred', '', 'genin', 0.4, 'inferred', 'active', ?, '', ?, 0, 1.0, '{}', ?, ?)
    `).run(pHashA, staleDate, staleDate, staleDate, staleDate, pHashA, staleDate, staleDate, staleDate, staleDate);
    connM.close();

    const maint = personaMemory.runMemoryMaintenance({ projectPath: projA, dryRun: false, staleDays: 30, dbPath });
    const connCheck = personaMemory.getDb(dbPath);
    const droppedAfter = connCheck.prepare('SELECT lifecycle_status, superseded_by FROM persona_memories WHERE id = ?').get('dup_drop_000002');
    connCheck.close();
    assert.strictEqual(droppedAfter.lifecycle_status, 'superseded', 'flag_stale must NOT overwrite deduplicate back to active');
    assert.strictEqual(droppedAfter.superseded_by, 'dup_keep_000001');

    const rev = personaMemory.revertMaintenanceRun({ runId: maint.run_id, dbPath });
    assert.ok(rev.ok && rev.reverted_count >= 1);
    const connRev = personaMemory.getDb(dbPath);
    const droppedRestored = connRev.prepare('SELECT lifecycle_status FROM persona_memories WHERE id = ?').get('dup_drop_000002');
    connRev.close();
    assert.strictEqual(droppedRestored.lifecycle_status, 'active', 'revertMaintenanceRun must restore superseded row cleanly');
    console.log('  ✓ P1-5 & P1-6: Secret guard, supersede guard, and maintenance dedup+revert integrity passed');

    // P1-7, P2-1, P2-5: Lost-in-the-middle U-curve ordering, provenance badges, disputed filtering, structured learnings
    assert.deepStrictEqual(personaMemory.orderForZeroLostInTheMiddle([1, 2, 3, 4, 5]), [1, 3, 5, 4, 2]);
    const formattedPrompt = personaMemory.formatMemoriesForPrompt([
      { memory_type: 'rule', content: 'Verified top rule with critical tail v2.2.32', verification_status: 'confirmed' },
      { memory_type: 'fact', content: 'Speculative guessed fact', verification_status: 'inferred' },
      { memory_type: 'fact', content: 'Disputed false claim that must be hidden', verification_status: 'disputed' },
      { memory_type: 'rule', content: 'Second important rule', verification_status: 'confirmed' }
    ], 4);
    assert.ok(!formattedPrompt.includes('Disputed false claim'), 'Disputed memory must be excluded from prompt');
    assert.ok(formattedPrompt.includes('[INFERRED]'), 'Inferred memory must carry [INFERRED] provenance badge');
    assert.ok(formattedPrompt.includes('v2.2.32'), 'Tail constraint must be preserved');

    // Structured learning objects in shared_context must never stringify as [object Object]
    const scId = sharedContext.recordFinding({
      agent: 'anbu',
      taskId: 'task_sc_obj_test',
      status: 'completed',
      summary: 'Fixed FTS5 parameter order.',
      learnings: [{ content: 'Bind MATCH before agent clause', memory_type: 'rule' }],
      projectPath: projA,
      verified: true
    });
    assert.ok(scId);
    const scRows = sharedContext.readSharedContext({ taskId: 'task_sc_obj_test', projectPath: projA, excludeAgent: 'kage' });
    assert.ok(scRows.length >= 1);
    assert.ok(!scRows[0].summary.includes('[object Object]'), 'Structured learning must never serialize as [object Object]');
    console.log('  ✓ P1-7, P2-1, P2-5: Lost-in-the-middle ordering, provenance badges, and shared context formatting passed');

    // P0-4: Bridge compaction preserves system + user goal, keeps tool_calls + tool intact, alternates roles, redacts secrets
    const bigPad = 'analysis '.repeat(2500);
    const bridgePayload = {
      model: 'gpt-5',
      messages: [
        { role: 'system', content: 'System contract: never leak secrets.' },
        { role: 'user', content: 'PRIMARY GOAL: harden memory brain retrieval.' },
        { role: 'assistant', content: `Intermediate step 1 with secret sk-1234567890abcdefghijklmnop ${bigPad}` },
        { role: 'user', content: `Intermediate follow-up ${bigPad}` },
        { role: 'assistant', content: `Intermediate step 2 ${bigPad}` },
        { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'code_search', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call_1', content: 'tool result 1' },
        { role: 'tool', tool_call_id: 'call_2', content: 'tool result 2' },
        { role: 'user', content: 'Final turn: run verification.' }
      ]
    };
    const compRes = compactConversationHistory(bridgePayload, 2000);
    assert.strictEqual(compRes.compacted, true);
    assert.strictEqual(bridgePayload.messages[0].role, 'system');
    assert.strictEqual(bridgePayload.messages[1].content, 'PRIMARY GOAL: harden memory brain retrieval.', 'Initial user goal must survive OpenAI-format compaction');
    // Verify no orphaned tool message before its assistant(tool_calls)
    const firstToolIdx = bridgePayload.messages.findIndex((m: { role: string }) => m.role === 'tool');
    assert.ok(firstToolIdx > 0 && bridgePayload.messages[firstToolIdx - 1].role === 'assistant', 'Tool message must stay preceded by its owning assistant tool_calls turn');
    // Verify no secret leaked into compaction digest
    const serializedCompacted = JSON.stringify(bridgePayload.messages);
    assert.ok(!serializedCompacted.includes('sk-1234567890abcdefghijklmnop'), 'Secrets in compacted middle anchors must be redacted');
    // Verify no consecutive user->user at the head/bridge boundary
    assert.notStrictEqual(bridgePayload.messages[1].role, bridgePayload.messages[2].role, 'Role alternation must hold after initial user goal');
    console.log('  ✓ P0-4: Bridge compaction goal preservation, tool-chain atomicity, role alternation, and redaction passed');

    // P1-10 & P2-6: Chunker overlap safety, fenced code #, Map RRF, dispatch try/catch & NaN guard
    const pieces = kernel.vectorChunker.splitLongBlock('abcdefghij', 4, 10);
    assert.ok(pieces.length >= 3 && pieces.length < 20, 'splitLongBlock must never loop infinitely when overlap >= maxLen');
    const sections = kernel.vectorChunker.partitionSections(['# Heading', '```python', '# comment inside fence', 'print(1)', '```']);
    assert.strictEqual(sections.length, 1, 'partitionSections must not split on # comments inside fenced code blocks');
    const rrf = kernel.vectorChunker.reciprocalRankFusion([['constructor', 'toString', 'real_key']]);
    assert.strictEqual(rrf.length, 3, 'reciprocalRankFusion must use Map safely for Object.prototype keys');

    const badCorrect = JSON.parse(dispatchPersonaMemory('save_persona_memory', {
      action: 'correct', target_id: 'nonexistent_id_xyz', content: 'replacement', agent_name: 'anbu'
    }, 'anbu'));
    assert.ok(badCorrect.error, 'dispatchPersonaMemory correct must catch errors cleanly instead of throwing');
    console.log('  ✓ P1-10 & P2-6: Chunker safety, Map RRF, and dispatch error handling passed');

    // P0-2 & P0-3: End-to-end semantic memory embedding backfill + true semantic recall + real cross-encoder rerank
    if (kernel.vectorPipeline.isSemanticSearchEnabled() && kernel.vectorPipeline.getRuntimeStatus().available) {
      const semDbPath = path.join(tmpDir, 'semantic_hardening.db');
      const semProj = path.join(tmpDir, 'proj_sem');
      fs.mkdirSync(semProj, { recursive: true });
      const authMem = await personaMemory.rememberAsync({
        agentName: 'anbu',
        title: 'JWT Refresh Token',
        content: 'JWT bearer login credentials expire after 15 minutes and trigger 401 unauthorized responses.',
        projectPath: semProj,
        dbPath: semDbPath
      });
      assert.strictEqual(authMem.embedded, true, 'rememberAsync must persist embedding vector');
      await personaMemory.rememberAsync({
        agentName: 'anbu',
        title: 'Bakery Sourdough',
        content: 'Ferment flour and water starter overnight at room temperature before baking.',
        projectPath: semProj,
        dbPath: semDbPath
      });

      // Query using paraphrase with ZERO exact keyword overlap with authMem
      const semRes = await personaMemory.recallAsync({
        agentName: 'anbu',
        query: 'session signin access denied error',
        projectPath: semProj,
        limit: 2,
        dbPath: semDbPath
      });
      assert.strictEqual(semRes.semantic_status, 'available');
      assert.strictEqual(semRes.semantic_applied, true, 'recallAsync must execute scoped vector scan');
      assert.strictEqual(semRes.reranked, true, 'recallAsync must execute real cross-encoder reranking');
      assert.ok(semRes.memories.length >= 1 && semRes.memories[0].id === authMem.id, 'Semantic recall must retrieve paraphrase memory with zero lexical overlap');
      assert.ok(typeof semRes.memories[0].rerank_score === 'number', 'Rerank score must be recorded on recalled memory');
      console.log(`  ✓ P0-2 & P0-3: True end-to-end semantic recall + cross-encoder rerank passed (rerank_score=${semRes.memories[0].rerank_score})`);
    } else {
      console.log('  - P0-2 & P0-3 live ONNX check skipped (semantic runtime disabled in env)');
    }

    console.log('\nAll test_memory_retrieval_hardening checks passed!');
  } finally {
    rmSyncWithRetry(tmpDir);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
