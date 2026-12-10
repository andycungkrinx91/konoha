'use strict';

/**
 * Regression test: Persona memory 4-category ingestion, alias normalization,
 * and internal flow_skill exclusion so `/persona` reliably shows Episodic
 * learnings, Strict rules, Facts, and Preferences.
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const personaMemory = require('@konoha/domain').personaMemory;
const db = require('../dist/src/db');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-persona-cats-'));
  const dbPath = path.join(tmpDir, 'test_persona.db');
  const prevDbPath = db.DB_PATH;
  db.DB_PATH = dbPath;

  try {
    // Seed internal flow_skill noise rows that previously drowned out real memories.
    for (let i = 0; i < 60; i++) {
      personaMemory.recordFlowSkill('flow_noise_hash', `skill-${i}`, {
        projectPath: tmpDir,
        sessionId: 'sess_noise',
        dbPath
      });
    }

    // Write all four canonical categories using alias names.
    personaMemory.remember({
      agentName: 'anbu',
      title: 'Episodic incident',
      content: 'Resolved circular require in db_paths by isolating pure path helpers in kernel.',
      memoryType: 'episodic_learning',
      projectPath: tmpDir,
      sessionId: 'sess_1',
      dbPath
    });
    personaMemory.remember({
      agentName: 'kage',
      title: 'Zero hidden errors',
      content: 'Never swallow runtime errors silently; always route through swallow() sink.',
      memoryType: 'strict_rules',
      projectPath: tmpDir,
      sessionId: 'sess_1',
      dbPath
    });
    personaMemory.remember({
      agentName: 'genin',
      title: 'Schema version',
      content: 'Konoha SQLite database uses schema version 11 with 53 base tables.',
      memoryType: 'facts',
      projectPath: tmpDir,
      sessionId: 'sess_1',
      dbPath
    });
    personaMemory.remember({
      agentName: 'jonin',
      title: 'Status language',
      content: 'User prefers concise English status updates with concrete verification evidence.',
      memoryType: 'preferences',
      projectPath: tmpDir,
      sessionId: 'sess_1',
      dbPath
    });

    // Default listing must exclude internal flow_skill rows and return all four buckets.
    const allListed = personaMemory.listMemories({
      projectPath: tmpDir,
      allSessions: true,
      limit: 50,
      dbPath
    });
    assert.strictEqual(allListed.length, 4, `expected 4 real memories (excluding 60 flow_skill rows), got ${allListed.length}`);
    assert.ok(allListed.every((m) => m.memory_type !== 'flow_skill'), 'flow_skill rows must be excluded from default listing');

    // Every category tab and its alias must return the matching normalized record.
    for (const [canonical, alias] of [
      ['episodic', 'episodic_learning'],
      ['rule', 'strict_rules'],
      ['fact', 'facts'],
      ['preference', 'preferences']
    ]) {
      const byCanonical = personaMemory.listMemories({ memoryType: canonical, projectPath: tmpDir, allSessions: true, dbPath });
      const byAlias = personaMemory.listMemories({ memoryType: alias, projectPath: tmpDir, allSessions: true, dbPath });
      assert.strictEqual(byCanonical.length, 1, `expected 1 memory for canonical type ${canonical}`);
      assert.strictEqual(byAlias.length, 1, `expected 1 memory for alias type ${alias}`);
      assert.strictEqual(byCanonical[0].memory_type, canonical, `stored memory_type must normalize to ${canonical}`);
    }

    // Verify report_from_agent classifies and persists all four buckets accurately.
    const { reportFromAgent } = require('../dist/src/mcp/memory_project_context');
    const reportRes = JSON.parse(reportFromAgent({
      agent_name: 'anbu',
      status: 'completed',
      summary: 'Verified persona memory ingestion across all four buckets.',
      project_path: tmpDir,
      learnings: [
        'Strict rule: Always prefix shell commands with rtk.',
        'Fact: @konoha/cli lives in apps/cli/src with zero intra-package cycles.',
        'Preference: User prefers concise English summaries.',
        'Episodic: Diagnosed flow_skill rows crowding out /persona results.'
      ],
      validation: ['node tests/test_persona_memory_categories.js passed']
    }));
    assert.strictEqual(reportRes.status, 'recorded', 'report_from_agent must succeed');

    const postReportAll = personaMemory.listMemories({ projectPath: tmpDir, allSessions: true, limit: 50, dbPath });
    const typesPresent = new Set(postReportAll.map((m) => m.memory_type));
    for (const expected of ['episodic', 'rule', 'fact', 'preference']) {
      const count = postReportAll.filter((m) => m.memory_type === expected).length;
      assert.ok(count >= 2, `expected >= 2 memories for ${expected} after report_from_agent, got ${count}`);
      assert.ok(typesPresent.has(expected));
    }

    console.log('test_persona_memory_categories: PASS (all 4 buckets + alias normalization + flow_skill exclusion verified)');
  } finally {
    db.DB_PATH = prevDbPath;
    if (typeof db.closePooledConnections === 'function') {
      try { db.closePooledConnections(dbPath); } catch (_) { /* ignore */ }
    }
    rmSyncWithRetry(tmpDir, { recursive: true, force: true, maxRetries: 20, retryDelayMs: 100 });
  }
}

run();
