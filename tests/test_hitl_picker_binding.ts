#!/usr/bin/env node
require('./helpers/isolate_db.ts');
/**
 * HITL picker binding regression test.
 *
 * Defect pinned here: every gate rendered a numbered list and asked the human to
 * retype a label. That is text, not a picker — no harness was told which control
 * it actually has, so a human on Cursor/OMP/Claude/Telegram got the same prose and
 * the verdict arrived as a free-form string that could not be distinguished from
 * a typo. The gate payload now carries a `picker` block naming the transport,
 * and the web fallback serves a real form that posts the verdict itself.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const gates = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_gates.js'));
const picker = require(path.join(REPO, 'dist', 'src', 'mcp', 'hitl_picker.js'));
const { saveWorkflowStatus } = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_common.js'));

function withTaskDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-picker-'));
  return fn(dir);
}

function gate1(dir, client) {
  const raw = gates.buildGate1Prompt({ plan: 'step one' }, dir, path.basename(dir), 'step one', { client });
  return JSON.parse(raw);
}

test('every deployed client resolves to a transport', () => {
  const clients = ['antigravity', 'cursor', 'claudecode', 'opencode', 'commandcode', 'codex', 'pi', 'omp'];
  for (const client of clients) {
    const binding = picker.resolvePickerBinding(client);
    assert.ok(['native_tool', 'web_picker', 'chat_choice'].includes(binding.transport), `${client} must map to a real control, got ${binding.transport}`);
  }
  assert.equal(picker.resolvePickerBinding('omp').tool, 'ask');
  assert.equal(picker.resolvePickerBinding('claudecode').tool, 'AskUserQuestion');
  assert.equal(picker.resolvePickerBinding('no-such-harness').transport, 'chat_choice', 'unknown harness must degrade to an inline chat choice');
});

test('gate payload carries a picker whose call matches its transport', () => withTaskDir((dir) => {
  const omp = gate1(dir, 'omp');
  assert.equal(omp.picker.transport, 'native_tool');
  assert.equal(omp.picker.tool, 'ask');
  assert.equal(omp.picker.call.questions, undefined, 'ask takes {html, i}; a questions array fails its schema and renders nothing');
  assert.ok(typeof omp.picker.call.i === 'string' && omp.picker.call.i.length > 0, 'ask requires an intent string');
  for (const option of omp.interactive_prompt.options) {
    assert.ok(omp.picker.call.html.includes(option.label), `the form must offer "${option.label}", not a re-worded subset`);
  }
  assert.match(omp.picker.call.html, /name="choice"/);
  assert.match(omp.picker.call.html, /name="refinement"/, 'the free-text escape hatch must be a field');
  assert.deepEqual(omp.picker.submit_args, ['task_dir', 'choice', 'refinement']);
  assert.match(omp.picker.instruction, /ask/);

  const cursor = gate1(dir, 'cursor');
  assert.equal(cursor.picker.transport, 'chat_choice');
  assert.equal(cursor.picker.url, undefined, 'chat turns must not hand out a browser link');
  assert.ok(!/http:\/\//.test(cursor.picker.preview), 'chat preview must not embed a loopback approval URL');
  assert.match(cursor.picker.instruction, /numbered list/, 'chat transport must ask for an inline numbered answer');

}));

test('bindings are keyed by the canonical names detection and the database already use', () => {
  for (const client of ['omp', 'claudecode', 'antigravity']) {
    assert.ok(Object.hasOwn(picker.PICKER_BINDINGS, client),
      `${client} must be an explicit binding, not the fallback`);
  }
  for (const alias of ['claude', 'claude-code', 'antigravity-cli']) {
    assert.equal(Object.hasOwn(picker.PICKER_BINDINGS, alias), false,
      `${alias} would be a second spelling for one harness; client identity has exactly one name`);
  }
});

test('AskUserQuestion is never called with a header it rejects', () => withTaskDir((dir) => {
  const gatePairs: Array<[string, () => string]> = [
    ['claudecode', () => gates.buildGate1Prompt({ plan: 'x' }, dir, path.basename(dir), 'x', { client: 'claudecode' })],
    ['claudecode', () => gates.buildGate2Prompt({ report: 'r' }, dir, path.basename(dir), { client: 'claudecode' })]
  ];
  for (const [client, gate] of gatePairs) {
    const prompt = JSON.parse(gate());
    assert.equal(prompt.picker.transport, 'native_tool', client);
    const header = prompt.picker.call.questions[0].header;
    assert.ok(header.length <= 12, `header "${header}" exceeds the 12-character limit and the call would be refused`);
  }
}));

test('binding map names only tools that exist', () => {
  const bindings = picker.PICKER_BINDINGS as Record<string, { transport: string; tool: string }>;
  const toolNames = Object.values(bindings)
    .filter((b) => b.transport === 'native_tool')
    .map((b) => b.tool)
    .sort();
  assert.deepEqual(toolNames, ['AskUserQuestion', 'ask', 'ask_question'], 'a guessed tool name fails at call time; the map must stay honest');
  for (const [client, binding] of Object.entries(bindings)) {
    assert.ok(['native_tool', 'web_picker', 'chat_choice'].includes(binding.transport), `${client} names a transport with no renderer`);
  }
});

test('antigravity (agy) renders OMP-style Gate 1 and Gate 2 previews with ask_question options 1-4 and web picker URL', () => withTaskDir(async (dir) => {
  const realDir = fs.realpathSync(dir);
  const g1Plan = '## Phase 1 UI\n- [jonin] (task_1) create simple html page for scrape web';
  const g1 = JSON.parse(gates.buildGate1Prompt({
    plan: g1Plan,
    tasks: [{ id: 'task_1', agent: 'jonin', task: 'create simple html page for scrape web', status: 'pending' }]
  }, dir, 'root-agy-1', g1Plan, { client: 'antigravity' }));

  assert.equal(g1.picker.transport, 'native_tool');
  assert.equal(g1.picker.tool, 'ask_question');
  assert.ok(Array.isArray(g1.picker.call.questions) && g1.picker.call.questions.length === 1);
  const g1Question = g1.picker.call.questions[0];
  assert.equal(g1Question.is_multi_select, false);
  assert.deepEqual(g1Question.options, ['Compact and approve', 'Reject and Regenerate PLAN', 'Input your own choice'],
    'antigravity UI numbers options 1-3 and adds 4. Write-in... automatically');
  assert.match(g1.picker.url, /\/api\/v1\/hitl\/picker\?/);
  assert.ok(g1.picker.url.includes(encodeURIComponent(path.basename(dir))));
  assert.ok(g1.picker.preview.includes('Gate 1 · Plan Review'));
  assert.ok(g1.picker.preview.includes(path.join(realDir, 'contract.jsonl')));
  assert.ok(g1.picker.preview.includes('Phase 1 UI'));
  assert.ok(g1.picker.preview.includes('create simple html page for scrape web'));
  assert.ok(g1.picker.preview.includes(g1.picker.url));
  assert.ok(g1Question.question.includes('Gate 1 · Plan Review'));
  assert.ok(g1Question.question.includes('\n'), 'ask_question prompt must be structured multi-line preview, not collapsed onto one line');
  assert.ok(g1Question.question.includes('Phase 1 UI'));
  assert.ok(g1Question.question.includes('Parsed Execution Subtasks (1)'));
  assert.ok(g1Question.question.includes(g1.picker.url));
  assert.ok(g1Question.question.includes('How would you like to proceed?'));
  assert.match(g1.picker.instruction, /ask_question/);
  assert.match(g1.picker.instruction, /^Call ask_question with picker\.call first/, 'Antigravity must call the native question tool before printing anything');
  assert.match(g1.picker.instruction, /only if ask_question is unavailable/, 'preview and URL are the fallback, not the first move');

  // Negative case: empty Gate 1 state still builds non-empty OMP preview and valid options.
  const emptyDir = path.join(dir, 'empty-agy-gate1');
  const g1Empty = JSON.parse(gates.buildGate1Prompt({ tasks: [] }, emptyDir, 'root-agy-empty', undefined, { client: 'antigravity' }));
  assert.equal(g1Empty.picker.tool, 'ask_question');
  assert.ok(g1Empty.picker.call.questions[0].question.includes('not_recorded'));
  assert.ok(g1Empty.picker.preview.includes('Plan text was not recorded'));

  // Full plan preservation: 5KB+ and >16KB single-section plans appear in full without premature truncation
  const longPlan = '### Architecture\n' + 'Deep architectural notes on frontend and backend modular design.\n'.repeat(60);
  const longPlanDir = path.join(dir, 'long-plan-agy');
  fs.mkdirSync(longPlanDir, { recursive: true });
  fs.writeFileSync(path.join(longPlanDir, 'plan.md'), longPlan, 'utf8');
  const g1Long = JSON.parse(gates.buildGate1Prompt({ plan: '' }, longPlanDir, 'root-agy-long', undefined, { client: 'antigravity' }));
  assert.equal(g1Long.picker.tool, 'ask_question');
  assert.ok(g1Long.picker.call.questions[0].question.includes('Deep architectural notes'), 'Artifact plan.md must be loaded when status.plan is empty');
  assert.equal(g1Long.picker.call.questions[0].question.includes('(truncated; full artifact at'), false, 'Plan must not be truncated prematurely in ask_question');

  // Re-renderers (planNode + workflow_sannin + buildPendingGatePayload) must prioritize contract.jsonl when status.plan is a short stub
  const stubPlanDir = path.join(dir, 'stub-plan-agy');
  fs.mkdirSync(stubPlanDir, { recursive: true });
  const bigSectionPlan = '# Full Scrollable Plan\n' + 'Scrollable step with detailed verification criteria and module design.\n'.repeat(280);
  assert.ok(bigSectionPlan.length > 16000, 'fixture must exceed legacy 16KB section clip');
  const contractStore = require(path.join(REPO, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_contract_store.js'));
  contractStore.writePlanContract(stubPlanDir, 'root-agy-stub', bigSectionPlan, { client: 'antigravity' });
  saveWorkflowStatus(stubPlanDir, {
    task_id: 'root-agy-stub',
    phase: 'plan',
    hitl_gate: 'pending_plan_approval',
    client: 'antigravity',
    plan: '- [anbu]: short stub'
  });
  const { planNode } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'plan.js'));
  const planNodeRes = await planNode({ taskDir: stubPlanDir, threadId: 'root-agy-stub', client: 'antigravity' });
  const gateFromPlanNode = JSON.parse(planNodeRes.result);
  assert.equal(gateFromPlanNode.plan_source, 'contract.jsonl', 'planNode Gate 1 must prioritize durable contract.jsonl over short status.plan stub');
  assert.ok(gateFromPlanNode.picker.call.questions[0].question.includes('Full Scrollable Plan'));
  assert.equal(gateFromPlanNode.picker.call.questions[0].question.includes('(truncated; full artifact at'), false, 'Single-section >16KB plan must not be truncated in ask_question');
  assert.equal(contractStore.getLatestPlanFromContract(stubPlanDir, 'root-agy-stub'), bigSectionPlan.trim(), 'Gate 1 re-render must preserve full plan in contract.jsonl');

  // Direct buildGate1Prompt call preserves durable contract.jsonl plan over short stub; fresh directory persists contract.jsonl.
  const directG1 = JSON.parse(gates.buildGate1Prompt({ plan: '- [anbu]: short stub' }, stubPlanDir, 'root-agy-stub', undefined, { client: 'antigravity' }));
  assert.equal(directG1.plan_source, 'contract.jsonl');
  assert.equal(contractStore.getLatestPlanFromContract(stubPlanDir, 'root-agy-stub'), bigSectionPlan.trim(), 'buildGate1Prompt must preserve full plan in contract.jsonl');
  const freshArtifactDir = path.join(dir, 'fresh-artifact-agy');
  const freshG1 = JSON.parse(gates.buildGate1Prompt({ plan: g1Plan }, freshArtifactDir, 'root-agy-fresh', undefined, { client: 'antigravity' }));
  assert.equal(freshG1.plan_source, 'status');
  assert.equal(path.basename(freshG1.plan_path), 'contract.jsonl');
  assert.equal(contractStore.getLatestPlanFromContract(freshArtifactDir, 'root-agy-fresh'), g1Plan, 'buildGate1Prompt must persist plan to contract.jsonl when absent');

  // Alias tolerance: `agy` resolves to `antigravity` without duplicating PICKER_BINDINGS keys.
  assert.equal(Object.hasOwn(picker.PICKER_BINDINGS, 'agy'), false);
  assert.equal(picker.resolvePickerBinding('agy').tool, 'ask_question');

  // Gate 2 delivery sign-off for antigravity
  const g2 = JSON.parse(gates.buildGate2Prompt({
    report: path.join(realDir, 'contract.jsonl'),
    review: { approved: true, findings: ['Check edge timeout handling'] },
    tasks: [
      {
        id: 'task_1',
        agent: 'jonin',
        task: 'create simple html page for scrape web',
        status: 'completed',
        result: 'Created scraper HTML page',
        files_modified: ['index.html'],
        validation: ['aislop scan score 100/100 exit 0']
      }
    ]
  }, dir, 'root-agy-2', { confidence: 99, report: path.join(realDir, 'contract.jsonl'), client: 'antigravity' }));

  assert.equal(g2.picker.transport, 'native_tool');
  assert.equal(g2.picker.tool, 'ask_question');
  assert.deepEqual(g2.picker.call.questions[0].options, ['Compact and approve', 'Remediation', 'Input your own choice']);
  assert.match(g2.picker.url, /\/api\/v1\/hitl\/picker\?/);
  assert.ok(g2.picker.preview.includes('Gate 2 · Delivery Review'));
  assert.ok(g2.picker.preview.includes('Confidence:** 99%'));
  assert.ok(g2.picker.preview.includes('index.html'));
  assert.ok(g2.picker.preview.includes('aislop scan score 100/100 exit 0'));
  assert.ok(g2.picker.preview.includes('Check edge timeout handling'));
  assert.ok(g2.picker.preview.includes(g2.picker.url));
  assert.ok(g2.picker.call.questions[0].question.includes('Gate 2 · Delivery Review'));
  assert.ok(g2.picker.call.questions[0].question.includes('Confidence:** 99%'));
  assert.ok(g2.picker.call.questions[0].question.includes('Implemented Summary'));
  assert.ok(g2.picker.call.questions[0].question.includes('Completed Agent Work (1)'));
  assert.ok(g2.picker.call.questions[0].question.includes('Changed Files (1)'));
  assert.ok(g2.picker.call.questions[0].question.includes('Verification Evidence'));
  assert.ok(g2.picker.call.questions[0].question.includes(g2.picker.url));
  assert.ok(g2.picker.call.questions[0].question.includes('How would you like to proceed?'));

  // Negative case: empty Gate 2 state degrades explicitly without hiding missing evidence.
  const g2Empty = JSON.parse(gates.buildGate2Prompt({ tasks: [] }, dir, 'root-agy-2-empty', { confidence: 100, client: 'antigravity' }));
  assert.ok(g2Empty.picker.call.questions[0].question.includes('No completed tasks recorded.'));
  assert.ok(g2Empty.picker.call.questions[0].question.includes('No risks recorded in workflow state.'));
}));

test('picker page is a form that posts the verdict, not a dead document', () => {
  const html = picker.renderPickerPage({
    gate_name: 'Gate 1 (Plan Approval)',
    question: 'Proceed?',
    refinement_option: 'Input your own choice',
    options: [
      { label: 'Compact and approve', description: 'go' },
      { label: 'Input your own choice', description: 'type', accepts_text: true }
    ]
  }, { token: 'tok-123', taskDir: '/tmp/konoha-picker-x' });

  assert.match(html, /<form id="picker">/);
  assert.match(html, /name="choice" value="Compact and approve"/);
  assert.match(html, /<textarea id="refinement"/, 'the free-text escape hatch must be a field, not a guess at the label');
  assert.match(html, /CONFIG\.signature/, 'the verdict POST must carry the per-gate capability signature');
  assert.ok(!html.includes('tok-123'), 'the page must never embed the session token');
  assert.match(html, /\/api\/v1\/hitl\/verdict/);
  assert.ok(!/<script[^>]+src=/.test(html), 'the page must not depend on external assets');
  assert.ok(!/\son\w+=/.test(html), 'no inline event handlers');
  assert.ok(!html.includes('undefined'), 'an absent signature must not leak the string "undefined" into the page');

  const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));
  assert.ok(script.length > 0, 'the page must ship its own submit script');
  assert.doesNotThrow(() => new Function(script), 'the inline submit script must parse; a syntax error would leave the form dead');
});

test('picker page escapes hostile gate content', () => {
  const html = picker.renderPickerPage({
    gate_name: '<img src=x onerror=alert(1)>',
    question: '"><script>alert(2)</script>',
    plan_sections: [{ title: '<svg onload=alert(3)>', content: '<script>alert(4)</script>' }],
    tasks: [{ id: 't1', agent: '<b>jonin</b>', task: '<img src=y onerror=alert(5)>', status: 'pending' }],
    options: [{ label: '<b>bold</b>', description: '&' }]
  }, {});
  assert.ok(!html.includes('<img src=x'), 'gate name must be escaped');
  assert.ok(!html.includes('<script>alert(2)'), 'question must be escaped');
  assert.ok(!html.includes('<svg onload=alert(3)'), 'section heading must be escaped');
  assert.ok(!html.includes('<script>alert(4)'), 'section content must be escaped');
  assert.ok(!html.includes('<img src=y'), 'task text must be escaped');
  assert.ok(html.includes('&lt;b&gt;bold&lt;/b&gt;'));
  assert.match(html, /class="preview"/, 'picker page must include structured preview section');
});

test('the picker is served only to a signed link and refuses an unsigned verdict', async () => {
  const { createWebServer } = require(path.join(REPO, 'dist', 'src', 'web_server.js'));
  const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-picker-http-'));
  saveWorkflowStatus(taskDir, { status: 'pending_plan_approval', phase: 'plan_approval', plan: 'step one', tasks: [] });

  const port = 1480 + Math.floor(Math.random() * 60);
  const wrapper = createWebServer({ port });
  await new Promise((resolve) => wrapper.server.listen(port, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${port}`;
  const picker = require(path.join(REPO, 'dist', 'src', 'mcp', 'hitl_picker.js'));
  const sig = picker.signTaskDir(taskDir, wrapper.token);
  assert.ok(sig, 'a gate capability must be signable');
  assert.ok(!picker.buildPickerUrl({ baseUrl: 'http://127.0.0.1:1780', taskDir }).includes(wrapper.token),
    'the picker URL must never carry the session token');
  const url = `${base}/api/v1/hitl/picker?task_dir=${encodeURIComponent(taskDir)}&sig=${sig}`;

  try {
    const page = await fetch(url);
    const html = await page.text();
    assert.equal(page.status, 200, 'a tokenised picker URL must render: ' + html.slice(0, 160));
    assert.match(html, /<form id="picker">/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer', 'the capability URL must not leak through a referrer');
    assert.equal(page.headers.get('cache-control'), 'no-store', 'a capability URL must not be cached');

    const anonymous = await fetch(`${base}/api/v1/hitl/picker?task_dir=${encodeURIComponent(taskDir)}`);
    assert.equal(anonymous.status, 403, 'the page must not render without a capability signature');

    const forged = await fetch(`${base}/api/v1/hitl/picker?task_dir=${encodeURIComponent(taskDir)}&sig=${'0'.repeat(32)}`);
    assert.equal(forged.status, 403, 'a forged signature must be refused');

    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-picker-other-'));
    saveWorkflowStatus(otherDir, { status: 'pending_plan_approval', phase: 'plan_approval', plan: 'x', tasks: [] });
    const crossGate = await fetch(`${base}/api/v1/hitl/picker?task_dir=${encodeURIComponent(otherDir)}&sig=${sig}`);
    assert.equal(crossGate.status, 403, 'one gate signature must not open another gate');
    fs.rmSync(otherDir, { recursive: true, force: true });

    const noGate = await fetch(`${base}/api/v1/hitl/picker?sig=${sig}`);
    assert.equal(noGate.status, 404, 'a picker with no task must not render');

    const unsigned = await fetch(`${base}/api/v1/hitl/verdict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_dir: taskDir, choice: 'Compact and approve' })
    });
    assert.equal(unsigned.status, 403, 'a verdict without a signature must be refused');

    const noChoice = await fetch(`${base}/api/v1/hitl/verdict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_dir: taskDir, sig })
    });
    assert.equal(noChoice.status, 400, 'a verdict with no choice must be refused');
  } finally {
    wrapper.server.close();
    fs.rmSync(taskDir, { recursive: true, force: true });
  }
});

test('a gate raised by the LangGraph nodes renders in the picker', async () => {
  // Defect pinned here: the nodes record the pending gate in `hitl_gate` and
  // leave `phase` on the node that raised it (`plan`, `review`). The controller
  // keyed only off `status`/`phase`, so every graph-driven gate answered 409 and
  // a web-picker client was shown a dead link while the workflow sat parked.
  const { createWebServer } = require(path.join(REPO, 'dist', 'src', 'web_server.js'));
  const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-picker-graph-'));
  saveWorkflowStatus(taskDir, { phase: 'plan', hitl_gate: 'pending_plan_approval', plan: 'step one', tasks: [] });

  const port = 1540 + Math.floor(Math.random() * 60);
  const wrapper = createWebServer({ port });
  await new Promise((resolve) => wrapper.server.listen(port, '127.0.0.1', resolve));
  const sig = picker.signTaskDir(taskDir, wrapper.token);

  try {
    const page = await fetch(`http://127.0.0.1:${port}/api/v1/hitl/picker?task_dir=${encodeURIComponent(taskDir)}&sig=${sig}`);
    const html = await page.text();
    assert.equal(page.status, 200, 'a graph-raised gate must render: ' + html.slice(0, 160));
    assert.match(html, /Gate 1/, 'the page must name the gate it is asking about');

    saveWorkflowStatus(taskDir, { phase: 'review', hitl_gate: 'pending_human_signoff', confidence: 100, report: 'ok', tasks: [] });
    const signoff = await fetch(`http://127.0.0.1:${port}/api/v1/hitl/picker?task_dir=${encodeURIComponent(taskDir)}&sig=${sig}`);
    assert.equal(signoff.status, 200, 'the sign-off gate must render too');
    assert.match(await signoff.text(), /Gate 2/);

    saveWorkflowStatus(taskDir, { phase: 'done', hitl_gate: null, tasks: [] });
    const done = await fetch(`http://127.0.0.1:${port}/api/v1/hitl/picker?task_dir=${encodeURIComponent(taskDir)}&sig=${sig}`);
    assert.equal(done.status, 409, 'a finished task must not render a gate');
  } finally {
    wrapper.server.close();
    fs.rmSync(taskDir, { recursive: true, force: true });
  }
});

test('the MCP process serves the picker URL it hands out', async () => {
  // Defect pinned here: the dashboard is manual-only, and the MCP process never
  // started it, so a web_picker gate emitted a URL to a dead port and the gate
  // had no control at all. `ensurePickerServer` makes the emitted link real.
  const { ensurePickerServer } = require(path.join(REPO, 'dist', 'src', 'mcp', 'hitl_picker_server.js'));
  const server = ensurePickerServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((resolve) => {
    if (server.listening) return resolve();
    server.once('listening', resolve);
  });
  const port = server.address().port;
  assert.ok(port > 0, 'the picker must bind a real port');

  const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-picker-mcp-'));
  saveWorkflowStatus(taskDir, { status: 'pending_plan_approval', phase: 'plan_approval', plan: 'step one', tasks: [] });
  const sig = picker.signTaskDir(taskDir);
  assert.ok(sig, 'a gate capability must be signable even when `konoha ui` never ran');

  try {
    const url = `http://127.0.0.1:${port}/api/v1/hitl/picker?task_dir=${encodeURIComponent(taskDir)}&sig=${sig}`;
    const page = await fetch(url);
    const html = await page.text();
    assert.equal(page.status, 200, 'the emitted picker URL must render: ' + html.slice(0, 160));
    assert.match(html, /<form id="picker">/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');

    const unsigned = await fetch(`http://127.0.0.1:${port}/api/v1/hitl/picker?task_dir=${encodeURIComponent(taskDir)}`);
    assert.equal(unsigned.status, 403, 'the mini server must enforce the same capability check as the dashboard');

    const unknown = await fetch(`http://127.0.0.1:${port}/api/v1/whatever`);
    assert.equal(unknown.status, 404, 'the mini server must not expose any route beyond the two capability routes');
  } finally {
    server.close();
    fs.rmSync(taskDir, { recursive: true, force: true });
  }
});

test('a pending gate does not squat the dashboard port', async () => {
  // Defect pinned here: the mini server bound `ui_port` itself and never
  // released it, so `konoha ui` exited with "already running on
  // http://127.0.0.1:1404/" for the rest of the MCP process lifetime and there
  // was no terminal to Ctrl+C. The picker now takes the port above the
  // dashboard's, and the emitted URL points at it.
  const { ensurePickerServer } = require(path.join(REPO, 'dist', 'src', 'mcp', 'hitl_picker_server.js'));
  const basePort = 1660 + Math.floor(Math.random() * 40);
  const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-picker-port-'));
  saveWorkflowStatus(taskDir, { status: 'pending_plan_approval', phase: 'plan_approval', plan: 'step one', tasks: [] });

  const url = picker.buildPickerUrl({ baseUrl: `http://127.0.0.1:${basePort}`, taskDir });
  assert.equal(new URL(url).port, String(basePort + 1), 'the picker must not claim the dashboard port');

  const server = ensurePickerServer({ port: basePort + 1, host: '127.0.0.1' });
  assert.ok(server, 'the picker port must be bindable');
  await new Promise<void>((resolve) => {
    if (server.listening) return resolve();
    server.once('listening', resolve);
  });

  try {
    const page = await fetch(url);
    assert.equal(page.status, 200, 'the emitted URL must answer on the offset port');
  } finally {
    server.close();
    fs.rmSync(taskDir, { recursive: true, force: true });
  }
});

test('a gate never pre-selects its own approval', () => {
  // A fail-closed gate whose first option is already checked approves on a stray
  // submit. The controller answers 400 when no choice arrives, which is the
  // outcome a human-less submit deserves.
  return withTaskDir((dir) => {
    const gate = gate1(dir, 'omp');
    assert.ok(!/checked/.test(gate.picker.call.html), 'the native form must not pre-select an option');
    const page = picker.renderPickerPage(gate.interactive_prompt, { taskDir: dir });
    assert.ok(!/checked/.test(page), 'the web form must not pre-select an option');
  });
});
