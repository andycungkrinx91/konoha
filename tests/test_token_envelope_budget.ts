// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildGate1Prompt } = require('../dist/src/mcp/workflow_gates');
const { dispatchWorkflowGraphAsync } = require('../dist/src/mcp/workflow_graph_dispatch');
const {
  buildGatePreviewMarkdown,
  buildGate1MessagePlanBody,
  buildPlanOutlineSummary,
  compactInteractivePromptPayload
} = require('../dist/src/mcp/gate_payload');

function makeRealisticPlan(byteTarget: number, tasks: Array<{ id: string; agent: string; task: string; status: string }>): string {
  const header = [
    '# Enterprise Implementation Plan',
    '',
    '## Phase 1 Core Architecture',
    ...tasks.map((t) => `- [${t.agent}] (${t.id}) ${t.task}`),
    '',
    '## Detailed Module Specifications',
  ].join('\n');
  const fillerLine = '- Enforce schema boundaries, deterministic outputs, strict error propagation, and clean resource cleanup across slices.\n';
  let body = `${header}\n`;
  while (Buffer.byteLength(body, 'utf8') < byteTarget + 200) {
    body += fillerLine;
  }
  body += '\n## Risks & Mitigations\n- Guard concurrent writes with SQLite WAL locking and fail-closed verification.\n';
  return Buffer.from(body, 'utf8').subarray(0, byteTarget).toString('utf8');
}

async function runTests(): Promise<void> {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_envelope_budget_'));
  const projDir = fs.mkdtempSync(path.join(os.homedir(), '.konoha-env-budget-'));
  const cleanupDirs: string[] = [rootDir, projDir];

  try {
    const eightTasks = Array.from({ length: 8 }, (_, idx) => ({
      id: `task_${idx + 1}`,
      agent: idx % 2 === 0 ? 'anbu' : 'jonin',
      task: `Deliver bounded verification slice ${idx + 1}`,
      status: 'pending'
    }));
    const plan65kb = makeRealisticPlan(6494, eightTasks);
    const planBytes = Buffer.byteLength(plan65kb, 'utf8');
    assert.strictEqual(planBytes, 6494, 'Test fixture must match 6494-byte plan baseline');

    const clients = ['antigravity', 'omp', 'claudecode', 'codex', 'cursor', 'opencode', 'pi', 'commandcode'];
    for (const client of clients) {
      const taskDir = path.join(rootDir, `gate1_${client}`);
      fs.mkdirSync(taskDir, { recursive: true });
      const rawEnvelope = buildGate1Prompt({ tasks: eightTasks, plan: plan65kb }, taskDir, `root_${client}`, plan65kb, { client });
      const totalBytes = Buffer.byteLength(rawEnvelope, 'utf8');
      const ratio = totalBytes / planBytes;
      assert.ok(
        ratio < 2.5,
        `${client} 8-task Gate-1 envelope ratio ${ratio.toFixed(2)}x (${totalBytes} B) exceeded 2.5x (${Math.round(planBytes * 2.5)} B)`
      );

      const parsed = JSON.parse(rawEnvelope) as Record<string, any>;
      assert.strictEqual(parsed.plan, plan65kb, `${client} top-level gate.plan must remain uncompacted`);
      assert.ok(typeof parsed.plan_path === 'string' && parsed.plan_path.endsWith('contract.jsonl'), `${client} must retain plan_path`);
      assert.ok(parsed.message.includes(parsed.plan_path), `${client} message must cite plan_path`);
      assert.ok(parsed.message.includes('Reply with the option label'), `${client} message must preserve HITL reply instructions`);
      assert.ok(parsed.interactive_prompt && typeof parsed.interactive_prompt.plan === 'string' && parsed.interactive_prompt.plan.length > 0, `${client} interactive_prompt.plan must remain truthy`);
      assert.ok(Array.isArray(parsed.interactive_prompt.choices) && parsed.interactive_prompt.choices.includes('Input your own choice'), `${client} custom choice must be preserved`);
      assert.ok(parsed.picker && typeof parsed.picker.preview === 'string' && parsed.picker.preview.includes('Gate 1'), `${client} picker preview must remain intact`);
      assert.ok(Array.isArray(parsed.todos) && parsed.todos.length === 8, `${client} todos list must retain all 8 items`);
      assert.ok(parsed.client_todo_directive && parsed.client_todo_directive.native_tool, `${client} must retain native todo tool directive`);
    }
    console.log('✓ 6,494-byte 8-task Gate-1 envelope stays < 2.5x across all 8 clients with full HITL fields intact');

    // Short plan (<= 1200 chars) keeps full inline message, plan_sections, and interactive_prompt
    const shortDir = path.join(rootDir, 'short_plan');
    const shortPlan = '# Short Plan\n\n## Phase 1\n- [anbu]: Ship fix quickly\n';
    const shortGate = JSON.parse(buildGate1Prompt({ tasks: [], plan: shortPlan }, shortDir, 'root_short', shortPlan, { client: 'antigravity' }));
    assert.ok(shortGate.message.includes(shortPlan.trim()), 'Short plans must keep full inline body in message');
    assert.ok(Array.isArray(shortGate.plan_sections) && shortGate.plan_sections.length === 2, 'Short plans keep plan_sections');
    assert.strictEqual(shortGate.interactive_prompt.plan, shortPlan, 'Short plans keep verbatim interactive_prompt.plan');
    console.log('✓ Short plan backwards compatibility preserved verbatim');

    // dispatchWorkflowGraphAsync must not spread duplicate workflow_state alongside workflow_status
    const g1Res = await dispatchWorkflowGraphAsync('sannin', {
      prompt: 'Build isolated healthcheck endpoint with unit verification.',
      project_path: projDir,
      client: 'antigravity'
    }, 'sannin') as Record<string, any>;
    assert.strictEqual(g1Res.status, 'awaiting_human', 'dispatchWorkflowGraphAsync must pause at Gate 1');
    assert.strictEqual(Object.hasOwn(g1Res, 'workflow_state'), false, 'Gate 1 envelope must not include duplicate workflow_state');
    if (g1Res.task_dir) cleanupDirs.push(String(g1Res.task_dir));

    const approvedRes = await dispatchWorkflowGraphAsync('sannin', {
      prompt: 'Build isolated healthcheck endpoint with unit verification.',
      project_path: projDir,
      task_dir: g1Res.task_dir,
      choice: '1. Compact and approve',
      client: 'antigravity'
    }, 'sannin') as Record<string, any>;
    assert.strictEqual(approvedRes.status, 'spawn_pending', 'Post-approval dispatch must advance to spawn_pending');
    assert.strictEqual(Object.hasOwn(approvedRes, 'workflow_state'), false, 'Post-approval response must not duplicate workflow_state over workflow_status');
    console.log('✓ sannin graph dispatch avoids duplicate workflow_state spread');

    // Refuses plan truncation when plan_path is null or points to missing artifact; sanitizes compaction label
    const unpersistedLongPlan = `# Unpersisted Plan\n\n## Core Work\n${'- Keep full inline instructions available to the approver.\n'.repeat(35)}`;
    const tailMarker = 'FINAL_TAIL_MARKER_UNTRUNCATED';
    const fullWithTail = `${unpersistedLongPlan}${tailMarker}`;
    const missingArtifactPath = path.join(rootDir, 'does-not-exist', 'contract.jsonl');

    const msgMissing = buildGate1MessagePlanBody(fullWithTail, [], missingArtifactPath);
    assert.ok(msgMissing.includes(tailMarker), 'Must not truncate message plan when artifact does not exist');
    const msgNull = buildGate1MessagePlanBody(fullWithTail, [], null);
    assert.ok(msgNull.includes(tailMarker), 'Must not truncate message plan when plan_path is null');

    const previewMissing = buildGatePreviewMarkdown({
      gate: 'gate_1',
      plan: fullWithTail,
      plan_path: missingArtifactPath
    });
    assert.ok(previewMissing.includes(tailMarker), 'Preview must not truncate section text when artifact file is missing');

    const ipMissing = compactInteractivePromptPayload({ plan: fullWithTail }, missingArtifactPath);
    assert.strictEqual(ipMissing.plan, fullWithTail, 'Must refuse interactive_prompt compaction when artifact is absent');

    const craftedNamePath = path.join(rootDir, 'bad_custom_name.txt');
    fs.writeFileSync(craftedNamePath, 'dummy', 'utf8');
    const outlineSummary = buildPlanOutlineSummary([], fullWithTail, craftedNamePath);
    assert.ok(!outlineSummary.includes('bad_custom_name'), 'Compaction label must ignore non-allowlisted filename');
    assert.ok(outlineSummary.includes('full text in contract.jsonl'), 'Non-allowlisted compaction label must fall back to contract.jsonl');
    console.log('✓ Gate-1 refuses truncation on missing artifacts and sanitizes compaction labels');

    console.log('\nAll test_token_envelope_budget tests passed successfully!');
  } finally {
    for (const dir of cleanupDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
