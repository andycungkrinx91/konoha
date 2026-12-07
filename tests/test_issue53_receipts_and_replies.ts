'use strict';

/**
 * tests/test_issue53_receipts_and_replies.ts
 *
 * Regression suite for GitHub Issue #53 optimizations O1, O2, and O5:
 * - O1: Compact report_from_agent receipt while preserving full disk/SQLite persistence and failure visibility
 * - O2: Structured { check, pattern, expected, file, line, location } rejection details + first failing check message
 * - O5: Compact child_replies & bounded CLI fallback spawn directives in executeNode & lazy_subagent
 */

require('./helpers/isolate_db.ts');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initWorkflowTaskDir(taskDir: string, projectPath: string): void {
  fs.mkdirSync(taskDir, { recursive: true });
  const status = {
    task_id: path.basename(taskDir),
    phase: 'execute',
    client: 'omp',
    project_path: projectPath,
    prompt: 'Implement backend feature',
    tasks: [
      { id: 'step_1', agent: 'anbu', status: 'in_progress', task: 'Build API handler' },
      { id: 'step_2', agent: 'jonin', status: 'in_progress', task: 'Build landing UI' }
    ]
  };
  fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify(status, null, 2), 'utf8');
}

async function runO1AndO2Checks(): Promise<void> {
  const { reportFromAgent } = require('../dist/src/mcp/memory_project_context');
  const { checkTokubetsuDeliverables } = require('../dist/src/mcp/report_deliverable_gates');
  const contractStore = require('../dist/src/workflow/kage-reviewer/sdlc_contract_store');

  const projDir = makeTempDir('konoha_o1o2_proj_');
  const taskDir = makeTempDir('konoha_o1o2_task_');
  try {
    initWorkflowTaskDir(taskDir, projDir);
    fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'src', 'api.ts'), 'export const ok = true;\n', 'utf8');

    const longSummary = 'Completed API handler and verified integration. ' + 'detail '.repeat(260);
    const rawReceipt = reportFromAgent({
      agent: 'anbu',
      summary: longSummary,
      status: 'completed',
      filesCreated: ['src/api.ts'],
      validation: ['node -e "process.exit(0)" exited 0'],
      taskDir,
      taskId: 'step_1',
      projectPath: projDir,
      client: 'omp'
    }) as string;

    const receipt = JSON.parse(rawReceipt);
    assert.strictEqual(receipt.status, 'recorded');
    assert.strictEqual(receipt.agent, 'anbu');
    assert.strictEqual(receipt.task_status, 'completed');
    assert.strictEqual(receipt.verified, true);
    assert.strictEqual(receipt.reason, null);
    assert.strictEqual(receipt.remediation, null);
    assert.strictEqual(receipt.ui_gate, null);
    assert.strictEqual(receipt.learnings_saved_count, 0, 'O1: compact receipt must preserve learnings_saved_count integer');
    assert.strictEqual(receipt.task_id, 'step_1');
    assert.ok(typeof receipt.record_id === 'string' && receipt.record_id.startsWith('ctr_'), 'O1: record_id must point to persisted contract record');

    // Echoed bloat fields must not appear in compact receipt
    assert.strictEqual(receipt.summary, undefined, 'O1: receipt must not echo summary');
    assert.strictEqual(receipt.todos, undefined, 'O1: receipt must not echo todos');
    assert.strictEqual(receipt.client_todo_directive, undefined, 'O1: receipt must not echo client_todo_directive');
    assert.strictEqual(receipt.evidence, undefined, 'O1: receipt must not echo full evidence');
    assert.strictEqual(receipt.files_created, undefined, 'O1: receipt must not echo files_created');

    // Savings measurement against full persisted record
    const jsonl = contractStore.readContractJsonlRecords(taskDir);
    const persisted = jsonl.find((r: Record<string, unknown>) => r.record_id === receipt.record_id);
    assert.ok(persisted, 'O1: full contract JSONL record must exist on disk');
    assert.strictEqual(persisted.summary, longSummary, 'O1: persisted JSONL must preserve full summary');
    const sqliteRows = contractStore.getContracts('step_1');
    assert.ok(sqliteRows.some((r: Record<string, unknown>) => r.id === receipt.record_id), 'O1: SQLite sdlc_contracts must persist record');

    const fullBytes = Buffer.byteLength(JSON.stringify(persisted), 'utf8');
    const receiptBytes = Buffer.byteLength(rawReceipt, 'utf8');
    assert.ok(receiptBytes < fullBytes * 0.25, `O1: receipt (${receiptBytes}B) must be < 25% of full persisted record (${fullBytes}B)`);

    // Unverified failure must remain explicit (never hidden)
    const unverifiedReceipt = JSON.parse(reportFromAgent({
      agent: 'anbu',
      summary: 'Tried running suite without exit code.',
      status: 'completed',
      filesCreated: ['src/api.ts'],
      validation: ['looks fine'],
      taskDir,
      taskId: 'step_1',
      projectPath: projDir,
      client: 'omp'
    }) as string);
    assert.strictEqual(unverifiedReceipt.verified, false, 'O1: unverified submission must return verified=false');
    assert.strictEqual(unverifiedReceipt.task_status, 'unverified', 'O1: unverified submission must surface task_status=unverified');
    assert.ok(typeof unverifiedReceipt.reason === 'string' && unverifiedReceipt.reason.includes('validation'), 'O1: failure reason must surface');
    assert.ok(typeof unverifiedReceipt.remediation === 'string' && unverifiedReceipt.remediation.includes('UNVERIFIED'), 'O1: remediation must surface');

    // O2: UI gate rejection includes exact { check, pattern, expected, file, line, location } and actionable remediation
    fs.writeFileSync(path.join(projDir, 'index.html'), [
      '<!doctype html>',
      '<html>',
      '<body>',
      '  <main class="hero-stage">',
      '    <img src="https://picsum.photos/300/200" alt="bad" />',
      '  </main>',
      '</body>',
      '</html>'
    ].join('\n'), 'utf8');
    const uiRejected = JSON.parse(reportFromAgent({
      agent: 'jonin',
      summary: 'Built hero showcase page.',
      status: 'completed',
      filesCreated: ['index.html'],
      validation: ['npm run build exited 0'],
      taskDir,
      taskId: 'step_2',
      projectPath: projDir,
      client: 'omp',
      uiSurface: 'marketing'
    }) as string);
    assert.strictEqual(uiRejected.task_status, 'rejected', 'O2: UI violation must reject Jonin report');
    assert.ok(Array.isArray(uiRejected.rejections) && uiRejected.rejections.length > 0, 'O2: UI rejection must attach rejections array');
    const firstUi = uiRejected.rejections[0];
    assert.strictEqual(firstUi.check, 'placeholder');
    assert.strictEqual(firstUi.line, 5, 'O2: placeholder URL on line 5 must report line=5');
    assert.strictEqual(firstUi.location, 'index.html:5');
    assert.ok(typeof firstUi.expected === 'string' && firstUi.expected.length > 10);
    assert.ok(String(uiRejected.reason).includes(firstUi.check) && String(uiRejected.reason).includes(firstUi.location), 'O2: reason must cite first failing check and location');
    assert.ok(String(uiRejected.remediation).includes(firstUi.expected), 'O2: remediation must state concrete requirement');

    // O2: Tokubetsu deliverable gate rejection includes structured detail on AI slop doc
    const sloppyDoc = path.join(projDir, 'slop-report.md');
    fs.writeFileSync(sloppyDoc, [
      '# Executive Summary',
      '',
      "In today's fast-paced digital landscape, let us delve into this comprehensive tapestry.",
      'Furthermore, it is worth noting that moreover, in conclusion, this paradigm shift fosters seamless synergy!'
    ].join('\n'), 'utf8');
    const docGate = checkTokubetsuDeliverables([sloppyDoc], null, 'Drafted executive report.', 'completed');
    assert.strictEqual(docGate.finalStatus, 'rejected', 'O2: Tokubetsu gate must reject AI-slop document');
    assert.ok(Array.isArray(docGate.rejections) && docGate.rejections.length > 0, 'O2: Tokubetsu gate must attach rejections detail');
    const d0 = docGate.rejections[0];
    assert.ok(d0.check && d0.file && typeof d0.line === 'number' && d0.location.endsWith(`:${d0.line}`), 'O2: Tokubetsu detail must include file:line');
    assert.ok(d0.expected.includes('exceeds 3.0%'), `O2: Tokubetsu rejection must retain score threshold reason, got ${d0.expected}`);
    assert.ok(docGate.summary.includes(d0.check) && docGate.summary.includes(d0.location), 'O2: Tokubetsu rejection summary must name check and file:line');
    const docRejected = JSON.parse(reportFromAgent({
      agent: 'tokubetsu-jonin',
      summary: 'Drafted executive report.',
      status: 'completed',
      filesCreated: [sloppyDoc],
      validation: ['npm test exited 0'],
      taskDir,
      taskId: 'step_doc',
      projectPath: projDir,
      client: 'omp'
    }) as string);
    assert.strictEqual(docRejected.task_status, 'rejected');
    assert.ok(String(docRejected.reason).includes('exceeds 3.0%') && String(docRejected.reason).includes(d0.location), 'O1/O2: reportFromAgent doc rejection reason must keep both score threshold and file:line');
    console.log(`[O1/O2 PASS] Receipt reduced ${fullBytes}B -> ${receiptBytes}B; O2 file:line & remediation verified.`);
  } finally {
    tryRmSyncWithRetry(projDir, { label: 'o1o2-proj' });
    tryRmSyncWithRetry(taskDir, { label: 'o1o2-task' });
  }
}

async function runO5Checks(): Promise<void> {
  const { buildSpawnDirective } = require('../dist/src/mcp/lazy_subagent');
  const { executeNode } = require('../dist/src/mcp/langgraph/nodes/execute');
  const { buildCompactChildBranchResult, CLI_FALLBACK_EXCERPT_BYTES } = require('../dist/src/mcp/langgraph/nodes/execute_reply_helpers');

  assert.strictEqual(CLI_FALLBACK_EXCERPT_BYTES, 240);

  const longPrompt = 'Task context with single\'quotes and backticks`removed`. ' + 'segment '.repeat(180);
  const nativeDirective = buildSpawnDirective({
    client: 'omp',
    agent: 'anbu',
    projectPath: '/tmp/proj',
    prompt: longPrompt
  });
  assert.ok(nativeDirective.startsWith('## Spawn (mandatory)'), 'O5: native directive header preserved');
  const fallbackMatch = nativeDirective.match(/CLI fallback: `([^`]+)`/);
  assert.ok(fallbackMatch, 'O5: native directive must preserve CLI fallback contract');
  assert.ok(fallbackMatch[1].includes('--task ') && fallbackMatch[1].includes('--execute'), 'O5: fallback flags preserved');
  assert.ok(fallbackMatch[1].length < 480, `O5: native CLI fallback must stay compact (<480B), got ${fallbackMatch[1].length}B`);

  const cliDirective = buildSpawnDirective({
    client: 'cli',
    agent: 'anbu',
    projectPath: '/tmp/proj',
    prompt: "Check 'quoting' integrity " + 'segment '.repeat(40)
  });
  assert.ok(!cliDirective.includes('(CLI fallback:'), 'O5: generic CLI client must not duplicate callStr + CLI fallback');
  assert.ok(cliDirective.includes('CLI fallback: `rtk node'), 'O5: generic CLI client must still emit single CLI fallback command');
  assert.ok(cliDirective.includes("'\\''"), 'O5: POSIX single-quote escaping preserved in CLI fallback');

  // Verify branchResult helper drops verbose fields while retaining verification contract
  const branchResult = buildCompactChildBranchResult({
    spawnRes: {
      agent: 'anbu',
      client: 'omp',
      record_id: 'ctr_child_99',
      child_pid: 4242,
      exit_code: 0,
      read_only_enforced: false,
      instructions: 'HUGE PROMPT ' + 'x'.repeat(2000),
      stdout: 'HUGE STDOUT ' + 'y'.repeat(2000)
    },
    taskId: 'slice_o5',
    targetAgent: 'anbu',
    client: 'omp',
    verifiedSummary: 'Slice done',
    validation: ['pnpm typecheck exited 0'],
    combinedSteers: [],
    steeringDirective: undefined
  });
  assert.strictEqual(branchResult.record_id, 'ctr_child_99');
  assert.strictEqual(branchResult.instructions, undefined, 'O5: branchResult must drop huge instructions echo');
  assert.strictEqual(branchResult.stdout, undefined, 'O5: branchResult must drop raw stdout echo');

  // Run executeNode with subagentSpawner mock and verify compact child_replies + no echoed report/todos/directives
  const taskDir = makeTempDir('konoha_o5_exec_');
  const projDir = makeTempDir('konoha_o5_proj_');
  try {
    const status = {
      task_id: path.basename(taskDir),
      phase: 'execute',
      client: 'omp',
      project_path: projDir,
      prompt: 'Execute O5 slice',
      tasks: [
        { id: 'slice_1', agent: 'anbu', status: 'pending', task: 'Run build check' }
      ]
    };
    fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify(status, null, 2), 'utf8');
    const out = await executeNode({
      taskDir,
      projectPath: projDir,
      client: 'omp',
      status,
      subagentSpawner: async () => ({
        ok: true,
        agent: 'anbu',
        client: 'omp',
        record_id: 'ctr_exec_1',
        summary: 'Completed build check',
        child_execution_verified: true,
        exit_code: 0,
        status: 'completed'
      })
    });
    assert.ok(Array.isArray(out.child_replies) && out.child_replies.length === 1, 'O5: executeNode must emit child_replies');
    assert.deepStrictEqual(out.child_replies[0], {
      status: 'completed',
      task_id: 'slice_1',
      agent: 'anbu',
      record_id: 'ctr_exec_1'
    });
    assert.strictEqual(out.task_id, path.basename(taskDir));
    assert.strictEqual(out.record_id, 'ctr_exec_1');
    assert.strictEqual(out.report, undefined, 'O5: executeNode output must drop echoed report');
    assert.strictEqual(out.todos, undefined, 'O5: executeNode output must drop echoed todos');
    assert.strictEqual(out.client_todo_directive, undefined, 'O5: executeNode output must drop client_todo_directive');
    assert.strictEqual(out.walkthrough_steps, undefined, 'O5: executeNode output must drop walkthrough_steps');
    console.log(`[O5 PASS] child_replies + compact branchResult + ${nativeDirective.length}B native / ${cliDirective.length}B cli spawn directives verified.`);
  } finally {
    tryRmSyncWithRetry(taskDir, { label: 'o5-exec' });
    tryRmSyncWithRetry(projDir, { label: 'o5-proj' });
  }
}

async function main(): Promise<void> {
  await runO1AndO2Checks();
  await runO5Checks();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
