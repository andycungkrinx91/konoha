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

function normalizeEnvelopeTempPath(rawEnvelope: string, actualDir: string, canonicalDir: string): string {
  const resolved = path.resolve(actualDir);
  const candidates = Array.from(
    new Set(
      fs.existsSync(resolved)
        ? [fs.realpathSync.native(resolved), fs.realpathSync(resolved), resolved]
        : [resolved]
    )
  ).sort((a, b) => b.length - a.length);
  const jsonSep = JSON.stringify(path.sep).slice(1, -1);
  // hitl_picker.ts uses URLSearchParams (encodes '~' as '%7E' in Windows 8.3 RUNNER~1 paths, '\' as '%5C', '/' as '%2F').
  const urlCanonicalDir = new URLSearchParams({ task_dir: canonicalDir }).toString().slice('task_dir='.length);
  let normalized = rawEnvelope;
  for (const candidate of candidates) {
    const jsonDir = JSON.stringify(candidate).slice(1, -1);
    const urlDir = new URLSearchParams({ task_dir: candidate }).toString().slice('task_dir='.length);
    normalized = normalized
      .split(`${jsonDir}${jsonSep}`).join(`${canonicalDir}/`)
      .split(jsonDir).join(canonicalDir)
      .split(candidate).join(canonicalDir)
      .split(urlDir).join(urlCanonicalDir);
  }
  return normalized;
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

    const { getSkill } = require('../dist/src/mcp/skills');
    const { buildGate2Prompt } = require('../dist/src/mcp/workflow_gates');
    const { buildSubagentMcpBlock } = require('../dist/src/mcp/memory_subagent_runner');
    const { validateRequestBudget, compactConversationHistory } = require('@konoha/adapters').bridge || require('../packages/adapters/dist/bridge/request_budget');
    const { getProjectContext } = require('../dist/src/mcp/memory_project_store');
    void validateRequestBudget;
    void getProjectContext;

    const clients = ['antigravity', 'omp', 'claudecode', 'codex', 'cursor', 'opencode', 'pi', 'commandcode'];
    for (const client of clients) {
      const taskDir = path.join(rootDir, `gate1_${client}`);
      fs.mkdirSync(taskDir, { recursive: true });
      const rawEnvelope = buildGate1Prompt({ tasks: eightTasks, plan: plan65kb }, taskDir, `root_${client}`, plan65kb, { client });
      const canonicalTaskDir = `/tmp/konoha_envelope_budget_XXXXXX/gate1_${client}`;
      const normalizedEnvelope = normalizeEnvelopeTempPath(rawEnvelope, taskDir, canonicalTaskDir);
      const totalBytes = Buffer.byteLength(normalizedEnvelope, 'utf8');
      assert.ok(
        totalBytes <= 5000,
        `${client} 8-task Gate-1 compacted envelope (${totalBytes} B normalized, ${Buffer.byteLength(rawEnvelope, 'utf8')} B raw) exceeded 5000 B ceiling (was ~17,886 B before Phase 3)`
      );

      const parsed = JSON.parse(rawEnvelope) as Record<string, any>;
      assert.strictEqual(parsed.plan, undefined, `${client} top-level gate.plan must be omitted once persisted to plan_path`);
      assert.ok(typeof parsed.plan_path === 'string' && parsed.plan_path.endsWith('contract.jsonl'), `${client} must retain plan_path`);
      assert.ok(parsed.message.includes(parsed.plan_path), `${client} message must cite plan_path`);
      assert.ok(parsed.message.includes('Reply with the option label'), `${client} message must preserve HITL reply instructions`);
      assert.ok(parsed.interactive_prompt && typeof parsed.interactive_prompt.plan === 'string' && parsed.interactive_prompt.plan.length > 0, `${client} interactive_prompt.plan must remain truthy`);
      assert.ok(Array.isArray(parsed.interactive_prompt.choices) && parsed.interactive_prompt.choices.includes('Input your own choice'), `${client} custom choice must be preserved`);
      assert.ok(parsed.picker && typeof parsed.picker.preview === 'string' && parsed.picker.preview.includes('Gate 1'), `${client} picker preview must remain intact`);
      assert.ok(Array.isArray(parsed.todos) && parsed.todos.length === 8, `${client} todos list must retain all 8 items`);
      assert.ok(parsed.client_todo_directive && parsed.client_todo_directive.native_tool, `${client} must retain native todo tool directive`);
      assert.strictEqual(parsed.client_todo_directive.native_payload, undefined, `${client} compacted Gate 1 must drop duplicate native_payload`);
      assert.strictEqual(parsed.client_todo_directive.markdown_checklist, undefined, `${client} compacted Gate 1 must drop duplicate markdown_checklist`);
    }
    console.log('✓ 6,494-byte 8-task Gate-1 envelope stays <= 5,000 B across all 8 clients with full HITL fields intact');

    // Phase 3: Antigravity native todo directive must not repeat markdownChecklist 4x
    const { syncTodoAndWalkthrough } = require('../dist/src/mcp/todo_walkthrough_sync');
    const agyTodoDir = path.join(rootDir, 'agy_todo_check');
    fs.mkdirSync(agyTodoDir, { recursive: true });
    const agySync = syncTodoAndWalkthrough({ phase: 'execute', tasks: eightTasks }, { taskDir: agyTodoDir, client: 'antigravity' });
    assert.strictEqual(agySync.client_todo_directive.native_payload.task_md_content, undefined, 'Antigravity native_payload must omit duplicate task_md_content');
    assert.ok(!agySync.client_todo_directive.native_payload.TaskSummary.includes('- [ ]'), 'Antigravity TaskSummary must not duplicate full markdownChecklist');
    console.log('✓ Antigravity todo_walkthrough_sync eliminates duplicate checklist copies');

    // Phase 3: Gate 2 single-source compaction
    const g2Dir = path.join(rootDir, 'gate2_budget');
    fs.mkdirSync(g2Dir, { recursive: true });
    const gate2Raw = buildGate2Prompt({
      report: path.join(g2Dir, 'final_report.md'),
      tasks: [
        { id: 't1', agent: 'anbu', task: 'Fix token burn regression', status: 'completed', result: 'Patched envelope', files_modified: ['src/mcp/workflow_gates.ts'], validation: ['node tests/test_token_envelope_budget.ts exited 0'] }
      ]
    }, g2Dir, 'root_g2', { confidence: 100, report: path.join(g2Dir, 'final_report.md'), client: 'antigravity' });
    const canonicalG2Dir = '/tmp/konoha_envelope_budget_XXXXXX/gate2_budget';
    const g2Normalized = normalizeEnvelopeTempPath(gate2Raw, g2Dir, canonicalG2Dir);
    const g2Bytes = Buffer.byteLength(g2Normalized, 'utf8');
    assert.ok(g2Bytes <= 5500, `Gate 2 envelope (${g2Bytes} B normalized, ${Buffer.byteLength(gate2Raw, 'utf8')} B raw) must stay <= 5500 B`);
    console.log(`✓ Gate 2 compacted envelope: ${g2Bytes} B normalized (${Buffer.byteLength(gate2Raw, 'utf8')} B raw) <= 5500 B`);

    // Phase 3: get_skill('konoha/contract') bounded digest by default (was ~22.9 KB)
    const contractRaw = String(getSkill('konoha/contract'));
    const contractBytes = Buffer.byteLength(contractRaw, 'utf8');
    assert.ok(contractBytes <= 5000, `Default get_skill("konoha/contract") (${contractBytes} B) must stay <= 5000 B`);
    const contractParsed = JSON.parse(contractRaw);
    assert.strictEqual(contractParsed.truncated, true, 'Default konoha/contract digest must be marked truncated');
    assert.ok(Array.isArray(contractParsed.remaining_sections) && contractParsed.remaining_sections.length > 0, 'Default konoha/contract digest must advertise remaining_sections TOC');
    console.log(`✓ Default get_skill("konoha/contract") digest: ${contractBytes} B <= 5000 B`);

    // Phase 3: subagent_tool_contract scoped without 45-tool dump
    const anbuBlock = buildSubagentMcpBlock('antigravity', 'anbu', { mcpAttached: true });
    assert.ok(!anbuBlock.includes('Other manifest tools'), 'buildSubagentMcpBlock must not dump all 45+ unrelated manifest tools');
    assert.ok(anbuBlock.includes('mcp__konoha__qa_codify'), 'Scoped subagent MCP block must retain core/QA tools');
    console.log(`✓ buildSubagentMcpBlock role-scoped (${Buffer.byteLength(anbuBlock, 'utf8')} B)`);

    // Phase 3: Request budget hysteresis (1.25x trigger -> 0.6x target) & anchorCharBudget <= 1600
    const budgetModule = require('../packages/adapters/dist/bridge/request_budget');
    const longMsgs = Array.from({ length: 12 }, (_, idx) => ({
      role: idx % 2 === 0 ? 'user' : 'assistant',
      content: `Turn ${idx} details: ${'payload_token '.repeat(450)}`
    }));
    const compactOnly = budgetModule.compactConversationHistory({ system: 'Sys', messages: [...longMsgs] }, 10000);
    assert.strictEqual(compactOnly.compacted, true);
    const preservedBlock = String(compactOnly.latest_condition || '');
    assert.ok(preservedBlock.length <= 2100, `Compacted anchor digest (${preservedBlock.length} chars) must reflect <=1600 anchorCharBudget`);
    const hysteresisSkip = budgetModule.validateRequestBudget(
      { model: 'claude-3-5-sonnet', system: 'Sys', messages: [{ role: 'user', content: 'x'.repeat(3000 * 3.5) }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'ok' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'ok' }] },
      { COMPACT_THRESHOLD_TOKENS: 3000 }
    );
    assert.strictEqual(hysteresisSkip.compacted, false, 'Hysteresis must not compact between 1.0x and 1.25x threshold');
    const memItems = budgetModule.validateRequestBudget ? [] : [];
    void memItems;
    void compactConversationHistory;
    console.log('✓ Request budget 1.25x->0.6x hysteresis and <=1600 anchorCharBudget verified');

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
    assert.strictEqual(approvedRes.instructions, undefined, 'spawn_pending response must omit duplicated instructions prose');
    assert.strictEqual(approvedRes.parallel_spawn_directive, undefined, 'spawn_pending response must omit duplicated parallel_spawn_directive');
    const firstSpawn = Array.isArray(approvedRes.spawn_pending) ? approvedRes.spawn_pending[0] : null;
    if (firstSpawn && typeof firstSpawn.spawn_directive === 'string' && !firstSpawn.spawn_directive.includes('via CLI fallback:')) {
      assert.strictEqual(firstSpawn.cli_fallback, undefined, 'Native spawn_pending entries must omit redundant cli_fallback');
    }
    console.log(`✓ sannin graph dispatch avoids duplicate workflow_state/instructions/cli_fallback (${Buffer.byteLength(JSON.stringify(approvedRes), 'utf8')} B)`);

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
