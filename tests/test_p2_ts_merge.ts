#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_p2_ts_merge.js
 *
 * Regression & behavioral suite for re-merged Phase P2 TypeScript modules:
 *  - src/mcp/subagent_spawner.ts (+ deleted subagent_harness.js)
 *  - src/mcp/memory_subagent_runner.ts (+ deleted memory_prompt_budget.js)
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

async function run() {
  console.log('Running test_p2_ts_merge.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-p2-merge-'));

  try {
    // Deleted artificial P2 split helpers & <= 700-line cohesive TS sources
    for (const stale of ['src/mcp/subagent_harness.js', 'src/mcp/memory_prompt_budget.js']) {
      assert.strictEqual(fs.existsSync(path.join(ROOT, stale)), false, `${stale} must remain deleted after P2 re-merge`);
    }
    for (const tsFile of ['src/mcp/subagent_spawner.ts', 'src/mcp/memory_subagent_runner.ts']) {
      const lines = fs.readFileSync(path.join(ROOT, tsFile), 'utf8').split('\n').length;
      assert.ok(lines <= 700, `${tsFile} has ${lines} lines, exceeding 700-line limit`);
    }

    // subagent_spawner exports, WORKER_SCRIPT resolution from dist/, and error branches
    const spawner = require(path.join(ROOT, 'dist/src/mcp/subagent_spawner'));
    for (const fn of [
      'getActiveChildCount', 'buildHarnessCommand', 'buildRawHarnessInvocation',
      'findExecutableOnPath', 'resolveInstalledHarnessClient', 'canonicalClientKey',
      'buildChildEnv', 'windowsKillInvocation', 'validateSpawnCapability',
      'spawnSubagent', 'spawnParallelSubagents'
    ]) {
      assert.strictEqual(typeof spawner[fn], 'function', `subagent_spawner.${fn} must be a function`);
    }
    assert.ok(fs.existsSync(spawner.WORKER_SCRIPT), `WORKER_SCRIPT must exist on disk: ${spawner.WORKER_SCRIPT}`);
    assert.strictEqual(spawner.canonicalClientKey('ClaudeCode'), 'claude');
    assert.strictEqual(spawner.buildHarnessCommand('unknown-harness', { agent: 'anbu', prompt: 'x' }), null);

    const readonlyEnv = spawner.buildChildEnv('genin', tmpRoot, tmpRoot, 'claude');
    assert.strictEqual(readonlyEnv.KONOHA_READONLY, '1');
    const rwEnv = spawner.buildChildEnv('anbu', tmpRoot, tmpRoot, 'claude');
    assert.strictEqual(rwEnv.KONOHA_READONLY, '0');

    const invalidAgent = await spawner.spawnSubagent({ agent: 'nonexistent-ninja', projectPath: tmpRoot, task: 'x' });
    assert.strictEqual(invalidAgent.ok, false);
    assert.strictEqual(invalidAgent.error_code, 'INVALID_AGENT');

    const ac = new AbortController();
    ac.abort();
    const aborted = await spawner.spawnSubagent({ agent: 'anbu', projectPath: tmpRoot, task: 'x', signal: ac.signal });
    assert.strictEqual(aborted.ok, false);
    assert.strictEqual(aborted.error_code, 'SPAWN_ABORTED');
    assert.strictEqual(aborted.spawn_state, 'directive_only');

    const mockBin = path.join(tmpRoot, process.platform === 'win32' ? 'mock-harness.cmd' : 'mock-harness');
    fs.writeFileSync(
      mockBin,
      process.platform === 'win32'
        ? '@echo off\r\necho {"status":"completed","summary":"ok"}\r\n'
        : '#!/bin/sh\necho \'{"status":"completed","summary":"ok"}\'\n',
      { mode: 0o755 }
    );
    const mockRes = await spawner.spawnSubagent({
      agent: 'anbu',
      client: 'omp',
      harnessBin: mockBin,
      projectPath: tmpRoot,
      task: 'verify re-merged spawner'
    });
    assert.strictEqual(mockRes.ok, true);
    assert.strictEqual(mockRes.spawn_state, 'completed');
    assert.strictEqual(spawner.getActiveChildCount(), 0);
    console.log('  ok   subagent_spawner re-merge & spawn lifecycle');

    // memory_subagent_runner exports, prompt budgets, fetch rules, edits, and retired IPC rejection
    const runner = require(path.join(ROOT, 'dist/src/mcp/memory_subagent_runner'));
    assert.strictEqual(runner.PROMPT_CEILING_BYTES, 8000);
    assert.strictEqual(runner.SYSTEM_PROMPT_FLOOR_BYTES, 1500);
    assert.strictEqual(runner.MIN_SKILL_PREVIEW_BYTES, 600);
    assert.ok(runner.buildResearchFetchRule('chunin').includes('rtk curl <url>'));
    assert.strictEqual(runner.buildResearchFetchRule('anbu'), '');
    assert.ok(Buffer.byteLength(runner.clampToBytes('é'.repeat(200), 120), 'utf8') <= 120);
    assert.ok(runner.resolveDisciplineBlock(8000).length > 0);
    assert.strictEqual(
      runner.cleanRedundantPersonaText('Call konoha.find_skill for skills. Do work. Real rule.'),
      'Real rule.'
    );

    const retired = JSON.parse(runner.runMcpAgent('anbu', { task: 'read prompt.md', projectPath: tmpRoot }));
    assert.strictEqual(retired.status, 'error');
    assert.strictEqual(retired.reason, 'retired_file_ipc');

    const dispatched = JSON.parse(runner.runMcpAgent('anbu', {
      task: 'Fix retry loop cleanly',
      projectPath: tmpRoot,
      client: 'claude'
    }));
    assert.strictEqual(dispatched.status, 'ready');
    assert.ok(Buffer.byteLength(dispatched.instructions, 'utf8') <= runner.PROMPT_CEILING_BYTES);

    const targetFile = path.join(tmpRoot, 'sample.txt');
    fs.writeFileSync(targetFile, 'hello world\n', 'utf8');
    runner.applyFileEdits(
      `FILE: ${targetFile}\n<<<<<<< original\nhello world\n=======\nhello konoha\n>>>>>>>\n`
    );
    assert.strictEqual(fs.readFileSync(targetFile, 'utf8'), 'hello konoha\n');
    console.log('  ok   memory_subagent_runner re-merge, budgets, & diff edits');

    console.log('All tests in test_p2_ts_merge.js passed!');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
