'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { tryRmSyncWithRetry } = require('./fs_cleanup.ts');
const { writeFakeCli } = require('./fake_cli.ts');

async function runO7AndO8GateChecks(tmpRoot: string): Promise<void> {
  const dbMod = require('../../dist/src/db');
  const knowledge = require('../../dist/src/mcp/chunin_knowledge');
  const { runDeepResearchLoop } = require('../../dist/src/mcp/chunin_research_loop');
  const antiSlop = require('../../dist/src/mcp/anti_slop');
  const { SqliteDatabase } = require('@konoha/kernel');

  // O7: cache-first Chunin deep research loop (0 searches on hit, live + refresh on miss/expiry)
  const conn = new SqliteDatabase(':memory:');
  dbMod.setupSchema(conn);
  try {
    const topic = 'OAuth2 PKCE S256 verifier flow';
    await knowledge.storeLearnings({
      topic,
      conn,
      learnings: [{
        learning_text: 'PKCE binds authorization codes using a SHA-256 code_challenge derived from code_verifier.',
        canonical_url: 'https://example.org/rfc7636',
        source_title: 'RFC 7636 Summary',
        citation_id: 'cit_pkce_1',
        confidence_tier: 'corroborated'
      }]
    });

    let searchCalls = 0;
    const mockSearch = async (query: string) => {
      searchCalls += 1;
      return [{
        url: `https://example.org/search?q=${encodeURIComponent(query)}`,
        title: 'Live Search Result',
        snippet: 'Freshly searched OAuth2 PKCE specification guidance for native and SPA clients.'
      }];
    };

    const cachedRes = await runDeepResearchLoop({
      topic, conn, search: mockSearch, breadth: 2, depth: 2, cacheMaxAgeMs: 60_000, now: Date.now()
    });
    assert.strictEqual(searchCalls, 0);
    assert.strictEqual(cachedRes.cache_hit, true);
    assert.strictEqual(cachedRes.levels, 0);
    assert.deepStrictEqual(cachedRes.queries, []);
    assert.ok(cachedRes.learnings.length >= 1);

    let missSearchCalls = 0;
    const missTopic = 'WebAuthn passkey resident key attestation';
    const missRes = await runDeepResearchLoop({
      topic: missTopic, conn, breadth: 1, depth: 1,
      search: async () => {
        missSearchCalls += 1;
        return [{ url: 'https://example.org/webauthn', title: 'WebAuthn', snippet: 'Resident keys store credential metadata on authenticator.' }];
      }
    });
    assert.strictEqual(missRes.cache_hit, false);
    assert.ok(missSearchCalls > 0);

    let writebackCalls = 0;
    const hitAfterWriteback = await runDeepResearchLoop({
      topic: missTopic, conn, breadth: 1, depth: 1,
      search: async () => { writebackCalls += 1; return []; }
    });
    assert.strictEqual(writebackCalls, 0);
    assert.strictEqual(hitAfterWriteback.cache_hit, true);

    conn.prepare('UPDATE chunin_knowledge SET last_verified_at = ?, created_at = ? WHERE LOWER(query_topic) = LOWER(?)')
      .run('2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', topic);

    searchCalls = 0;
    const refreshedRes = await runDeepResearchLoop({ topic, conn, search: mockSearch, breadth: 1, depth: 1, cacheMaxAgeMs: 60_000 });
    assert.strictEqual(refreshedRes.cache_hit, false);
    assert.ok(searchCalls > 0);

    searchCalls = 0;
    const hitAfterRefresh = await runDeepResearchLoop({ topic, conn, search: mockSearch, breadth: 1, depth: 1, cacheMaxAgeMs: 60_000 });
    assert.strictEqual(hitAfterRefresh.cache_hit, true);
    assert.strictEqual(searchCalls, 0);
  } finally {
    try { conn.close(); } catch (_) { /* already closed */ }
  }

  // O8: incremental 1-hop intermediate aislop vs non-bypassable full final review
  const normRel = (p: string) => p.replace(/\\/g, '/');
  const projDir = path.join(tmpRoot, 'o8_proj');
  const mockDir = path.join(tmpRoot, 'o8_cmd');
  fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
  fs.mkdirSync(mockDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'src', 'entry.ts'), "import { directDep } from './direct_dep';\nexport function run(): number { return directDep(); }\n", 'utf8');
  fs.writeFileSync(path.join(projDir, 'src', 'direct_dep.ts'), "import { twoHop } from './two_hop';\nexport function directDep(): number { return twoHop(); }\n", 'utf8');
  fs.writeFileSync(path.join(projDir, 'src', 'two_hop.ts'), 'export function twoHop(): number { return 7; }\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'src', 'unrelated.ts'), `export function brokenStub(): void {\n  ${'// TO'}${'DO implement'}\n}\n`, 'utf8');

  const resolved1Hop = antiSlop.resolveChangedWithDirectImports(projDir, ['src/entry.ts']).map(normRel);
  assert.deepStrictEqual(resolved1Hop.sort(), ['src/direct_dep.ts', 'src/entry.ts']);

  const capturedPath = path.join(mockDir, 'captured-argv.json');
  const nodeScript = [
    'const fs = require("fs");',
    `fs.writeFileSync(${JSON.stringify(capturedPath)}, JSON.stringify({ argv: process.argv.slice(2) }), "utf8");`,
    'process.stdout.write(JSON.stringify({ ok: true, pass: true, score: 100, findings: [], errors: 0, warnings: 0 }));'
  ].join('\n');
  const mockCmd = writeFakeCli(mockDir, 'mock-aislop', { nodeScript });

  const interCliRes = antiSlop.executeAislopScan(projDir, {
    gateStage: 'intermediate', changedFiles: ['src/entry.ts'], customCmd: mockCmd
  });
  const interCapture = JSON.parse(fs.readFileSync(capturedPath, 'utf8'));
  assert.strictEqual(interCliRes.gate_stage, 'intermediate');
  assert.strictEqual(interCliRes.scan_mode, 'incremental');
  assert.deepStrictEqual((interCliRes.scanned_files || []).map(normRel).sort(), ['src/direct_dep.ts', 'src/entry.ts']);
  const interIncludeIdx = interCapture.argv.indexOf('--include');
  assert.ok(interIncludeIdx >= 0);
  assert.ok(interCapture.argv[interIncludeIdx + 1].includes('src/entry.ts'));
  assert.ok(interCapture.argv[interIncludeIdx + 1].includes('src/direct_dep.ts'));
  assert.ok(!interCapture.argv[interIncludeIdx + 1].includes('unrelated.ts'));
  assert.ok(!interCapture.argv.includes('--changes'));

  const finalCliRes = await antiSlop.executeAislopScanAsync(projDir, {
    gateStage: 'final', changedFiles: ['src/entry.ts'], createdFiles: ['src/direct_dep.ts'],
    targetFiles: ['src/entry.ts'], changes: true, incremental: true, customCmd: mockCmd
  });
  const finalCapture = JSON.parse(fs.readFileSync(capturedPath, 'utf8'));
  assert.strictEqual(finalCliRes.gate_stage, 'final');
  assert.strictEqual(finalCliRes.scan_mode, 'full');
  assert.ok(!finalCapture.argv.includes('--include') && !finalCapture.argv.includes('--changes'));

  const cleanMock = { ok: true, pass: true, score: 100, findings: [], errors: 0, warnings: 0 };
  const interAudit = JSON.parse(antiSlop.runAntiSlopAudit({
    project_path: projDir, changed_files: ['src/entry.ts'], gate_stage: 'intermediate', mockOutput: cleanMock
  }));
  assert.strictEqual(interAudit.clean, true);
  assert.strictEqual(interAudit.scan_mode, 'incremental');
  assert.strictEqual(interAudit.gate_stage, 'intermediate');

  const finalAudit = JSON.parse(await antiSlop.runAntiSlopAuditAsync({
    project_path: projDir, changed_files: ['src/entry.ts'], gate_stage: 'final', mockOutput: cleanMock
  }));
  assert.strictEqual(finalAudit.clean, false);
  assert.strictEqual(finalAudit.scan_mode, 'full');
  assert.strictEqual(finalAudit.gate_stage, 'final');
  assert.ok(finalAudit.ai_slop_findings >= 1);
}

async function runWorkflowGateRemediationCases(): Promise<void> {
  const { reviewNode } = require('../../dist/src/mcp/langgraph/nodes/review');
  const { executeNode } = require('../../dist/src/mcp/langgraph/nodes/execute');
  const { planNode } = require('../../dist/src/mcp/langgraph/nodes/plan');
  const { todoNode } = require('../../dist/src/mcp/langgraph/nodes/todo');
  const { executeTool } = require('../../dist/src/mcp/tool_dispatch');
  const { getResolvedTaskDir } = require('../../dist/src/mcp/workflow_common');
  const sdlcManager = require('../../dist/src/workflow/kage-reviewer/sdlc_manager');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-wf-remed-'));
  try {
    // C3: invalid Gate 2 choice stays pending without tripping node_error
    const g2TaskDir = path.join(tmpRoot, 'g2_task');
    fs.mkdirSync(g2TaskDir, { recursive: true });
    const g2Res = await reviewNode({
      taskDir: g2TaskDir,
      projectPath: g2TaskDir,
      confidence: 100,
      akatsukiGate: { gate: 'akatsuki_security', mode: 'blue', decision: 'passed', passed: true },
      hitlStage: 'gate2',
      hitlChoice: 'regenerate',
      status: {
        phase: 'review',
        project_path: g2TaskDir,
        hitl_gate: 'pending_human_signoff',
        confidence: 100,
        ai_slop_clean: true,
        ai_slop_findings: 0,
        akatsuki_gate: { gate: 'akatsuki_security', mode: 'blue', decision: 'passed', passed: true },
        tasks: [{ id: 't1', agent: 'anbu', status: 'completed', validation_evidence: ['ok exit 0'] }]
      }
    });
    assert.strictEqual(g2Res.hitlPending, true, 'C3: invalid Gate 2 choice must stay pending');
    assert.strictEqual(g2Res.error, undefined, 'C3: invalid Gate 2 retry must not trip node_error');
    assert.ok(typeof g2Res.gateError === 'string' && g2Res.gateError.length > 0);

    // H7: failed worktree merge-back surfaces error and stays in execute phase
    const mergeTaskDir = path.join(tmpRoot, 'merge_fail_task');
    fs.mkdirSync(mergeTaskDir, { recursive: true });
    const mergeStatus = {
      phase: 'execute',
      active_parallel_group: 'missing-group',
      worktree_isolations: {
        d1: {
          enabled: true,
          fallback: false,
          repo_root: mergeTaskDir,
          main_checkout: mergeTaskDir,
          branch: 'missing-branch',
          worktree_path: path.join(mergeTaskDir, 'nonexistent_worktree'),
          status: 'active'
        }
      },
      tasks: [{ id: 't1', agent: 'anbu', status: 'completed', dispatch_id: 'd1', parallel_group: 'missing-group' }]
    };
    fs.writeFileSync(path.join(mergeTaskDir, 'status.json'), JSON.stringify(mergeStatus), 'utf8');
    const mergeFailRes = await executeNode({ taskDir: mergeTaskDir, status: mergeStatus });
    assert.ok(mergeFailRes.error, 'H7: failed worktree merge-back must surface error');
    assert.strictEqual(mergeFailRes.phase, 'execute');

    // M18/M19: planNode empty taskDir -> brief; executeNode delegation & empty tasks; todoNode; report_from_agent; sdlc :memory:
    const emptyTaskDir = await planNode({ taskDir: '', prompt: 'verify empty taskDir guard', status: { plan_approved: true } });
    assert.strictEqual(emptyTaskDir.phase, 'brief');

    const execRes = await executeNode({
      taskDir: '',
      prompt: 'explicit delegation check',
      requireExplicitDelegation: true,
      status: { tasks: [{ id: 't1', agent: 'anbu', task: 'work', status: 'pending' }] }
    }, {});
    assert.ok(execRes.error, 'requireExplicitDelegation without sliceExecutor must report an error');

    const emptyExec = await executeNode({
      taskDir: '',
      prompt: 'no tasks check',
      status: { tasks: [] }
    }, {});
    assert.notStrictEqual(emptyExec.phase, 'review');

    const singleTodo = await todoNode({ taskDir: '', prompt: 'audit security auth flow', status: {} });
    assert.ok(Array.isArray(singleTodo.status?.tasks) && singleTodo.status.tasks.length >= 1);

    const reportProj = path.join(tmpRoot, 'm19_proj');
    fs.mkdirSync(reportProj, { recursive: true });
    const reportDir = getResolvedTaskDir(null, reportProj);
    fs.mkdirSync(reportDir, { recursive: true });
    const stPath = path.join(reportDir, 'status.json');
    fs.writeFileSync(stPath, JSON.stringify({
      current_dispatch: { id: 'disp_1', agent: 'anbu', task_id: 't_1' },
      completed_dispatches: [],
      dispatch_results: {}
    }));
    await executeTool('report_from_agent', {
      agent_name: 'anbu',
      summary: 'done unverified',
      status: 'completed',
      task_dir: reportDir,
      dispatch_id: 'disp_1',
      project_path: reportProj
    });
    const savedWf = JSON.parse(fs.readFileSync(stPath, 'utf8'));
    assert.deepStrictEqual(savedWf.completed_dispatches, []);
    assert.strictEqual(savedWf.dispatch_results.disp_1, 'done unverified');

    const memTask = sdlcManager.createTask({ id: 'mem_t1', description: 'in memory task' }, ':memory:');
    assert.ok(memTask && memTask.id === 'mem_t1');

    await runO7AndO8GateChecks(tmpRoot);

    console.log('✓ Workflow gate, LangGraph remediation, & O7/O8 cache/aislop cases passed');
  } finally {
    tryRmSyncWithRetry(tmpRoot, { label: 'workflow_gate_remed' });
  }
}

module.exports = { runWorkflowGateRemediationCases };
