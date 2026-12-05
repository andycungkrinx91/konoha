#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function main() {
  console.log('Running test_core_ts_batch18.js...');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-b18-'));
  const homeDir = path.join(tempRoot, 'home');
  const konohaDir = path.join(homeDir, '.konoha');
  const taskDir = path.join(tempRoot, 'task');
  const outDir = path.join(tempRoot, 'out');
  fs.mkdirSync(konohaDir, { recursive: true });
  fs.mkdirSync(taskDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const prevHome = process.env.HOME;
  const prevDb = process.env.KONOHA_DB_PATH;
  const dbPath = path.join(konohaDir, 'konoha.db');
  process.env.HOME = homeDir;
  process.env.KONOHA_DB_PATH = dbPath;

  let pickerServer: { close(cb: () => void): void } | null = null;
  try {
    const db = require('../dist/src/db');
    const conn = db.getConnection(dbPath);
    db.setupSchema(conn);
    conn.close();

    // LangGraph leaf nodes
    const { briefNode } = require('../dist/src/mcp/langgraph/nodes/brief');
    const briefRes = await briefNode({ taskDir, prompt: 'Verify brief', plan: 'Step 1', tokenBudget: 4096 });
    assert.strictEqual(briefRes.phase, 'todo');
    assert.strictEqual(briefRes.resumeNode, 'node_todo');
    assert.strictEqual(briefRes.brief.objective, 'Verify brief');

    const { errorNode } = require('../dist/src/mcp/langgraph/nodes/error');
    const errRes = await errorNode({ taskDir, error: 'Boom', circuitOpen: true, turnIndex: 2, threadId: 't-err' });
    assert.strictEqual(errRes.phase, 'error');
    assert.strictEqual(errRes.circuitOpen, true);
    assert.strictEqual(errRes.result.error, 'Boom');

    const { budgetExceededNode } = require('../dist/src/mcp/langgraph/nodes/budget_exceeded');
    const budgetRes = await budgetExceededNode({
      taskDir,
      projectPath: tempRoot,
      sessionId: 'sess-b18',
      turnTokensUsed: 9000,
      tokenBudget: 8192,
      resumeNode: 'node_execute',
      phase: 'execute',
      threadId: 't-budget'
    });
    assert.strictEqual(budgetRes.budgetExceeded, true);
    assert.strictEqual(budgetRes.result.status, 'paused_budget_exceeded');

    const { remediateNode } = require('../dist/src/mcp/langgraph/nodes/remediate');
    const remRes = await remediateNode({ taskDir, client: 'codex' }, { configurable: { thread_id: 't-rem-1' } });
    assert.strictEqual(remRes.phase, 'execute');
    assert.strictEqual(remRes.remediationCount, 1);
    const taskDirTrip = path.join(tempRoot, 'task-trip');
    fs.mkdirSync(taskDirTrip, { recursive: true });
    fs.writeFileSync(path.join(taskDirTrip, 'status.json'), JSON.stringify({ slop_cycles: 6, tasks: [] }), 'utf8');
    const trippedRes = await remediateNode({
      taskDir: taskDirTrip,
      client: 'codex'
    }, { configurable: { thread_id: 't-rem-2' } });
    assert.strictEqual(trippedRes.phase, 'error');
    assert.strictEqual(trippedRes.circuitOpen, true);

    const { completeNode } = require('../dist/src/mcp/langgraph/nodes/complete');
    const compRes = await completeNode({ taskDir, threadId: 't-done', client: 'codex', tokensUsed: 120 });
    assert.strictEqual(compRes.phase, 'done');
    assert.strictEqual(compRes.result.status, 'completed');

    // Document engine diagram + export facade
    const docEngine = require('../dist/src/workflow/tokubetsu-scribe/document_engine');
    for (const fn of ['documentCreate', 'spreadsheetCreate', 'presentationCreate', 'diagramCreate', 'diagramExport', 'buildMermaid', 'animationExport', 'validateAnimatedWebP']) {
      assert.strictEqual(typeof docEngine[fn], 'function');
    }
    const svgOut = path.join(outDir, 'arch.svg');
    const diagRes = await docEngine.diagramCreate({
      output_path: svgOut,
      title: 'Batch 18 Topology',
      nodes: [{ id: 'a', label: 'Client' }, { id: 'b', label: 'Server' }],
      edges: [{ from: 'a', to: 'b', label: 'RPC' }],
      groups: [{ id: 'g1', label: 'Core', nodes: ['a', 'b'] }]
    });
    assert.strictEqual(diagRes.success, true);
    assert.ok(fs.readFileSync(svgOut, 'utf8').includes('Batch 18 Topology'));

    const emptyExp = await docEngine.diagramExport({ nodes: [] });
    assert.strictEqual(emptyExp.success, false);

    // workflow_completion_helpers
    const wch = require('../dist/src/mcp/workflow_completion_helpers');
    const slopGate = wch.checkAiSlopGate({ slopResult: { score: 100, findingsCount: 0, passed: true }, reviewData: {}, status: {} });
    assert.strictEqual(slopGate.aiSlopOk, true);
    const secGate = wch.checkSecurityReview({ reviewData: { security_reviewed: true, rollback_reviewed: true, findings: [] } });
    assert.strictEqual(secGate.securityVerified, true);
    assert.strictEqual(wch.calculateMechanicalConfidence({
      aiSlopOk: true, socketOk: true, akatsukiOk: true, evidencePct: 100,
      securityVerified: true, rollbackVerified: true, reviewFindings: [], reviewData: { confidence: 99 }
    }), 99);
    const ev = wch.evaluateTaskEvidence([{ id: '1', status: 'completed', validation: ['ok'] }]);
    assert.strictEqual(ev.ok, true);
    const reportFile = wch.writeFinalReport({
      resolvedTaskDir: taskDir,
      reviewGateBlock: 'GATE\n',
      prompt: 'Test prompt',
      tasks: [{ id: '1', agent: 'anbu', task: 'Do work', result: 'Done' }],
      status: {}
    });
    assert.ok(fs.existsSync(reportFile));
    wch.sendTelegramCompletion({ rootId: 't-b18', confidenceVal: 100, uniqueFiles: ['a.ts'], taskSummaryText: 'ok' });

    // hitl_picker + hitl_picker_server
    const picker = require('../dist/src/mcp/hitl_picker');
    const { ensurePickerServer } = require('../dist/src/mcp/hitl_picker_server');
    assert.strictEqual(ensurePickerServer({ port: 80 }), null);
    assert.strictEqual(picker.resolvePickerBinding('omp').transport, 'native_tool');
    assert.strictEqual(picker.resolvePickerBinding('cursor').transport, 'chat_choice');
    const sig = picker.signTaskDir(taskDir, 'secret-b18');
    assert.ok(sig && picker.verifyTaskDirSignature(taskDir, sig, ['old', 'secret-b18']));
    const html = picker.renderPickerPage({ gate_name: 'Gate 1', question: 'Approve?', options: [{ label: 'Approve', accepts_text: true }] }, { taskDir, signature: sig });
    assert.ok(html.includes('Submit verdict'));
    fs.writeFileSync(path.join(konohaDir, 'web_token'), 'secret-token-b18\n', 'utf8');
    const activePicker = ensurePickerServer({ port: 0, host: '127.0.0.1' });
    pickerServer = activePicker;
    assert.ok(activePicker && typeof activePicker.close === 'function');

    // akatsuki/recon
    const recon = require('../dist/src/workflow/akatsuki/recon');
    assert.ok(Array.isArray(recon.STANDARD_ATTACK_METHODS) && recon.STANDARD_ATTACK_METHODS.length >= 6);
    const directive = recon.buildReconDirective({ scope: 'api.local', task: 'Audit auth' });
    assert.strictEqual(directive.phase, 'reconnaissance');
    assert.ok(directive.chunin_task.includes('api.local'));
    const sources = recon.gatherKnowledge(['pentest'], { projectPath: tempRoot, dbPath });
    assert.ok(Array.isArray(sources));

    console.log('✓ All test_core_ts_batch18 checks passed cleanly!');
  } finally {
    const serverToClose = pickerServer;
    if (serverToClose) {
      await new Promise<void>((resolve) => serverToClose.close(() => resolve()));
    }
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevDb === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDb;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
