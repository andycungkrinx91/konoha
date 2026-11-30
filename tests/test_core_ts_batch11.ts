#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { spawnSync } = require('child_process');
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
}

async function runTests() {
  console.log('Running test_core_ts_batch11.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-batch11-'));
  const prevHome = process.env.HOME;
  const prevDb = process.env.KONOHA_DB_PATH;
  const prevNoTty = process.env.KONOHA_GUARD_NO_TTY;
  const dbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
  process.env.HOME = tmpRoot;
  process.env.KONOHA_DB_PATH = dbPath;
  process.env.KONOHA_GUARD_NO_TTY = '1';

  let inboxModule: { closeInboxConnection?: () => void } | null = null;
  try {
    const modules = [
      'crypto_vault',
      'db_stats',
      'db_agents',
      'agent_stats',
      'client_task_ingest',
      'guardrail_hitl',
      'queue/inbox',
      'mcp/langgraph/token_guard',
      'workflow/kage-reviewer/sdlc_readiness',
      'mcp/chunin_knowledge'
    ];
    for (const mod of modules) assertPureTsCompiled(mod);

    const db = require('../dist/src/db');
    db.DB_PATH = dbPath;
    const conn = db.getConnection(dbPath, false);
    db.setupSchema(conn);
    conn.close();

    const vault = require('../dist/src/crypto_vault');
    vault.resetVaultKeyCache();
    const cipher = vault.encryptSecret('konoha-secret-token-1234');
    assert.ok(vault.isEncrypted(cipher));
    assert.strictEqual(vault.decryptSecret(cipher), 'konoha-secret-token-1234');
    assert.throws(() => vault.decryptSecret('enc:v1:invalid:tag:cipher'), /Crypto vault key unavailable or corrupted/i);

    const statsCli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'dist', 'src', 'db_stats.js'), dbPath], { encoding: 'utf8' });
    assert.strictEqual(statsCli.status, 0, statsCli.stderr);
    const parsedStats = JSON.parse(statsCli.stdout);
    assert.strictEqual(typeof parsedStats.total, 'number');

    const dbAgents = require('../dist/src/db_agents');
    assert.throws(() => dbAgents.upsertAgent({}, dbPath), /Agent name is required/i);
    dbAgents.upsertAgent({ name: 'anbu', title: 'Anbu Test', purpose: 'backend', skills: ['anbu-skill'] }, dbPath);
    const agentsCli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'dist', 'src', 'db_agents.js'), '--list-compact'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: tmpRoot, KONOHA_DB_PATH: dbPath }
    });
    assert.strictEqual(agentsCli.status, 0, agentsCli.stderr);
    assert.ok(JSON.parse(agentsCli.stdout).some((a) => a.name === 'anbu'));

    const agentStats = require('../dist/src/agent_stats');
    assert.strictEqual(agentStats.normalizeAgentName('delegate_to_tokubetsu_jonin'), 'tokubetsu-jonin');
    const missingStats = agentStats.getAgentStats(path.join(tmpRoot, 'missing.db'));
    assert.ok(missingStats.error);
    const agentStatsCli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'dist', 'src', 'agent_stats.js'), dbPath], { encoding: 'utf8' });
    assert.strictEqual(agentStatsCli.status, 0, agentStatsCli.stderr);

    const ingest = require('../dist/src/client_task_ingest');
    ingest.resetIngestMemo();
    const firstIngest = ingest.ingestClientTasks({ dbPath, force: true });
    assert.strictEqual(typeof firstIngest.ingested_count, 'number');
    assert.strictEqual(ingest.ingestClientTasks({ dbPath }).memoized, true);

    const hitl = require('../dist/src/guardrail_hitl');
    assert.strictEqual(hitl.hasControllingTerminal(), false);
    await assert.rejects(() => hitl.askHitlDecision({}), /requires the Konoha repository root/i);

    const inbox = require('../dist/src/queue/inbox');
    inboxModule = inbox;
    assert.throws(() => inbox.enqueuePrompt({ prompt: '   ' }), /Prompt cannot be empty/i);
    const queued = inbox.enqueuePrompt({ prompt: 'Verify TS Batch 11 inbox', session_id: 's-b11' });
    assert.ok(queued.id.startsWith('task_'));
    const claimed = inbox.claimNextPendingPrompt({ session_id: 's-b11' });
    assert.strictEqual(claimed.id, queued.id);
    inbox.completePrompt(queued.id, { status: 'completed', result_summary: 'ok' });
    // Regression: release cached SQLite handle so Windows fs.rmSync(tmpRoot) does not fail with EPERM.
    inbox.closeInboxConnection();
    inbox.closeInboxConnection();
    assert.strictEqual(inbox.getPromptById(queued.id).status, 'completed');
    inbox.closeInboxConnection();

    const tokenGuard = require('../dist/src/mcp/langgraph/token_guard');
    assert.strictEqual(tokenGuard.normalizeTokenBudget(9000), 16384);
    assert.strictEqual(tokenGuard.estimateTokens('konoha batch 11') > 0, true);
    assert.strictEqual(tokenGuard.checkBudget(8000, 500, 8192).budgetExceeded, true);

    const readiness = require('../dist/src/workflow/kage-reviewer/sdlc_readiness');
    assert.strictEqual(readiness.isKonohaRepository(REPO_ROOT), true);
    assert.strictEqual(readiness.evaluateAntiSlopDeliveryGate(null).pass, false);

    const chunin = require('../dist/src/mcp/chunin_knowledge');
    const kConn = db.getConnection(dbPath, false);
    const stored = await chunin.storeLearnings({
      topic: 'batch11-ts-check',
      learnings: [{ learning_text: 'TypeScript shims preserve CJS parity', canonical_url: 'https://example.com/ts/' }],
      conn: kConn
    });
    assert.strictEqual(stored.inserted, 1);
    const dup = await chunin.storeLearnings({
      topic: 'batch11-ts-check',
      learnings: [{ learning_text: 'TypeScript shims preserve CJS parity' }, { learning_text: '' }],
      conn: kConn
    });
    assert.strictEqual(dup.inserted, 0);
    assert.strictEqual(dup.reasons.duplicate_hash, 1);
    assert.strictEqual(dup.reasons.invalid, 1);
    const hits = await chunin.retrieveRelevant({ topic: 'TypeScript shims', conn: kConn });
    assert.strictEqual(hits.length, 1);
    kConn.close();

    console.log('✓ All test_core_ts_batch11 checks passed cleanly!');
  } finally {
    try {
      inboxModule?.closeInboxConnection?.();
    } finally {
      if (prevHome !== undefined) process.env.HOME = prevHome;
      else delete process.env.HOME;
      if (prevDb !== undefined) process.env.KONOHA_DB_PATH = prevDb;
      else delete process.env.KONOHA_DB_PATH;
      if (prevNoTty !== undefined) process.env.KONOHA_GUARD_NO_TTY = prevNoTty;
      else delete process.env.KONOHA_GUARD_NO_TTY;
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
