#!/usr/bin/env node
// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

process.env.KONOHA_HITL_MODE = 'disabled';

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const server = require('../dist/src/server');

function setupTask(taskRoot, name, promptText: unknown = null) {
  const d = path.join(taskRoot, name);
  fs.mkdirSync(d, { recursive: true });
  if (promptText !== null) {
    fs.writeFileSync(path.join(d, 'status.json'), JSON.stringify({
      schema_version: 2,
      phase: 'route',
      prompt: promptText
    }, null, 2), 'utf8');
  }
  return d;
}

function completePhase(task, agentName, summary) {
  const st = JSON.parse(fs.readFileSync(path.join(task, 'status.json'), 'utf8'));
  const did = st.current_dispatch && st.current_dispatch.id;
  if (!did) throw new Error('No active dispatch for ' + agentName);
  let effectiveSummary = summary;
  if (agentName === 'genin' && fs.existsSync(path.join(task, 'findings.md'))) {
    effectiveSummary = fs.readFileSync(path.join(task, 'findings.md'), 'utf8');
  } else if (agentName === 'kage' && fs.existsSync(path.join(task, 'plan.md'))) {
    effectiveSummary = fs.readFileSync(path.join(task, 'plan.md'), 'utf8');
  }
  const rep = JSON.parse(server.reportFromAgent(agentName, effectiveSummary, 'completed', null, null, null, null, task, did, [summary + ', exit 0']));
  if (rep.status !== 'recorded') throw new Error('Report failed for ' + agentName + ': ' + rep.message);
}

function writeFindings(task, content) {
  fs.writeFileSync(path.join(task, 'findings.md'), content, 'utf8');
}

function writePlan(task, content) {
  fs.writeFileSync(path.join(task, 'plan.md'), content, 'utf8');
}

function writeResearch(task, content) {
  fs.writeFileSync(path.join(task, 'research_results.json'), content, 'utf8');
}

async function run() {
  const taskRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_wf_'));

  try {
    console.log('Running test_workflow_loop tests...');

    // T01: Missing prompt returns error
    const taskEmpty = setupTask(taskRoot, 'empty');
    const resT01 = JSON.parse(server.runMcpWorkflow(taskEmpty));
    assert.strictEqual(resT01.status, 'error');
    assert.ok((resT01.message || '').includes('No task prompt found'));
    assert.strictEqual(resT01.phase, 'route');
    console.log('✓ T01: Missing prompt passed');

    // T02: Route phase advances to explore
    const taskT02 = setupTask(taskRoot, 'route_explore', 'Refactor auth to use JWT');
    const resT02 = JSON.parse(server.runMcpWorkflow(taskT02));
    assert.strictEqual(resT02.status, 'ready');
    assert.strictEqual(resT02.phase, 'explore');
    assert.strictEqual(resT02.agent, 'genin');
    const statusT02 = JSON.parse(fs.readFileSync(path.join(taskT02, 'status.json'), 'utf8'));
    assert.strictEqual(statusT02.phase, 'explore');
    assert.strictEqual(statusT02.assigned_agent, 'genin');
    console.log('✓ T02: Route to explore passed');

    // T03: Explore phase dispatches genin
    const taskT03 = setupTask(taskRoot, 'explore_genin', 'Trace the API authentication flow end-to-end');
    const resT03 = JSON.parse(server.runMcpWorkflow(taskT03));
    assert.strictEqual(resT03.status, 'ready');
    assert.strictEqual(resT03.phase, 'explore');
    assert.strictEqual(resT03.agent, 'genin');
    assert.ok((resT03.task || '').includes('Trace the API authentication flow end-to-end'));
    assert.strictEqual(fs.existsSync(path.join(taskT03, 'result.md')), false);
    console.log('✓ T03: Explore dispatches genin passed');

    // T04: After genin plan dispatches kage
    const taskT04 = setupTask(taskRoot, 'genin_plan', 'Redesign the payment module');
    const r1T04 = JSON.parse(server.runMcpWorkflow(taskT04));
    assert.strictEqual(r1T04.phase, 'explore');
    writeFindings(taskT04, '# Findings\n\nPayment uses Stripe API, handled in payments/service.py\n');
    completePhase(taskT04, 'genin', 'Mapped payment module successfully.');
    const r2T04 = JSON.parse(server.runMcpWorkflow(taskT04));
    assert.strictEqual(r2T04.status, 'ready');
    assert.strictEqual(r2T04.phase, 'plan');
    assert.strictEqual(r2T04.agent, 'kage');
    assert.ok((r2T04.findings || '').includes('Payment uses Stripe API'));
    console.log('✓ T04: Genin to kage plan passed');

    // T05: Kage needs research routed to chunin
    const taskT05 = setupTask(taskRoot, 'plan_research', 'Implement OAuth2 flow');
    server.runMcpWorkflow(taskT05);
    writeFindings(taskT05, '# Findings\n\nNo OAuth2 support currently.\n');
    completePhase(taskT05, 'genin', 'Mapped codebase.');
    const r2T05 = JSON.parse(server.runMcpWorkflow(taskT05));
    assert.strictEqual(r2T05.phase, 'plan');
    assert.strictEqual(r2T05.agent, 'kage');
    writePlan(taskT05, 'needs_research: true\nresearch_query: OAuth2 PKCE best practices\n');
    completePhase(taskT05, 'kage', 'Requires OAuth2 research.');
    const r3T05 = JSON.parse(server.runMcpWorkflow(taskT05));
    assert.strictEqual(r3T05.status, 'ready');
    assert.strictEqual(r3T05.phase, 'research');
    assert.strictEqual(r3T05.agent, 'chunin');
    console.log('✓ T05: Kage needs research routes to chunin passed');

    // T06: After research plan re-dispatches kage
    const taskT06 = setupTask(taskRoot, 'research_plan2', 'Implement OAuth2');
    server.runMcpWorkflow(taskT06);
    writeFindings(taskT06, '# Findings\n\nNo OAuth2.\n');
    completePhase(taskT06, 'genin', 'Mapped.');
    server.runMcpWorkflow(taskT06);
    writePlan(taskT06, 'needs_research: true\nresearch_query: OAuth2 PKCE\n');
    completePhase(taskT06, 'kage', 'Requires research.');
    const r3T06 = JSON.parse(server.runMcpWorkflow(taskT06));
    assert.strictEqual(r3T06.status, 'ready');
    assert.strictEqual(r3T06.phase, 'research');
    assert.strictEqual(r3T06.agent, 'chunin');
    assert.ok((r3T06.query || '').includes('OAuth2 PKCE'));
    writeResearch(taskT06, '{"findings": ["PKCE recommended"], "synthesis": "Use auth code+PKCE"}');
    completePhase(taskT06, 'chunin', 'Research complete.');
    const r4T06 = JSON.parse(server.runMcpWorkflow(taskT06));
    assert.strictEqual(r4T06.status, 'ready');
    assert.strictEqual(r4T06.phase, 'plan');
    assert.strictEqual(r4T06.agent, 'kage');
    console.log('✓ T06: Research re-dispatches kage passed');

    // T07: Kage no research routes to execute
    const taskT07 = setupTask(taskRoot, 'plan_execute', 'Fix a CSS bug');
    server.runMcpWorkflow(taskT07);
    writeFindings(taskT07, '# Findings\n\nCSS in styles/app.css line 42.\n');
    completePhase(taskT07, 'genin', 'Found CSS location.');
    server.runMcpWorkflow(taskT07);
    writePlan(taskT07, '## Plan\n\nFix the CSS bug at line 42.\n');
    completePhase(taskT07, 'kage', 'Plan ready.');
    server.runMcpWorkflow(taskT07);
    const r3T07 = JSON.parse(server.runMcpWorkflow(taskT07, { choice: '1. Compact and approve' }));
    assert.strictEqual(r3T07.status, 'ready');
    assert.strictEqual(r3T07.phase, 'execute');
    assert.ok(r3T07.agent !== null);
    console.log('✓ T07: Kage no research routes to execute passed');

    // T08: Execute phase dispatches first pending agent (anbu)
    const taskT08 = setupTask(taskRoot, 'execute_anbu', 'Fix API bug');
    server.runMcpWorkflow(taskT08);
    writeFindings(taskT08, '# Findings\n\nBug in api/handler.py\n');
    completePhase(taskT08, 'genin', 'Mapped.');
    server.runMcpWorkflow(taskT08);
    writePlan(taskT08, '## Plan\n\n- [anbu]: Fix authentication middleware in api/handler.py\n- [jonin]: Update the login form styling\n');
    completePhase(taskT08, 'kage', 'Plan ready.');
    server.runMcpWorkflow(taskT08);
    const r3T08 = JSON.parse(server.runMcpWorkflow(taskT08, { choice: '1. Compact and approve' }));
    assert.strictEqual(r3T08.status, 'ready');
    assert.strictEqual(r3T08.phase, 'execute');
    assert.strictEqual(r3T08.agent, 'anbu');
    assert.ok((r3T08.task || '').includes('authentication middleware'));
    console.log('✓ T08: Execute dispatches first pending agent passed');

    // T09: Execute phase dispatches second after first done
    const taskT09 = setupTask(taskRoot, 'execute_multi', 'Fix bug and update UI');
    server.runMcpWorkflow(taskT09);
    writeFindings(taskT09, '# Findings\n\nBackend and frontend affected.\n');
    completePhase(taskT09, 'genin', 'Mapped.');
    server.runMcpWorkflow(taskT09);
    writePlan(taskT09, '## Plan\n\n- [anbu]: Fix the API bug\n- [jonin]: Update the login form\n');
    completePhase(taskT09, 'kage', 'Plan ready.');
    server.runMcpWorkflow(taskT09);
    const r3T09 = JSON.parse(server.runMcpWorkflow(taskT09, { choice: '1. Compact and approve' }));
    assert.strictEqual(r3T09.phase, 'execute');
    assert.strictEqual(r3T09.agent, 'anbu');
    completePhase(taskT09, 'anbu', 'API bug fixed.');
    const r4T09 = JSON.parse(server.runMcpWorkflow(taskT09));
    assert.strictEqual(r4T09.status, 'ready');
    assert.strictEqual(r4T09.phase, 'execute');
    assert.strictEqual(r4T09.agent, 'jonin');
    console.log('✓ T09: Execute dispatches second agent passed');

    // T10: Document phase dispatches tokubetsu
    const taskT10 = setupTask(taskRoot, 'document_phase', 'Complete feature');
    server.runMcpWorkflow(taskT10);
    writeFindings(taskT10, '# Findings\n\nMapped.\n');
    completePhase(taskT10, 'genin', 'Mapped.');
    server.runMcpWorkflow(taskT10);
    writePlan(taskT10, '## Plan\n\n- [anbu]: Build the API\n- [jonin]: Build the UI\n');
    completePhase(taskT10, 'kage', 'Plan ready.');
    server.runMcpWorkflow(taskT10);
    server.runMcpWorkflow(taskT10, { choice: '1. Compact and approve' });
    completePhase(taskT10, 'anbu', 'API built.');
    server.runMcpWorkflow(taskT10);
    completePhase(taskT10, 'jonin', 'UI built.');
    const r5T10 = JSON.parse(server.runMcpWorkflow(taskT10));
    assert.strictEqual(r5T10.status, 'ready');
    assert.strictEqual(r5T10.phase, 'document');
    assert.strictEqual(r5T10.agent, 'tokubetsu-jonin');
    console.log('✓ T10: Document phase dispatches tokubetsu passed');

    // T11: Synthesize writes final report
    const taskT11 = setupTask(taskRoot, 'synthesize_phase', 'Build feature X');
    fs.writeFileSync(path.join(taskT11, 'status.json'), JSON.stringify({
      schema_version: 2,
      prompt: 'Build feature X',
      phase: 'synthesize',
      assigned_agent: 'sannin',
      executed: {
        anbu: { task: 'Build backend', result: 'Backend complete.', iterations: 1 },
        jonin: { task: 'Build frontend', result: 'Frontend complete.', iterations: 1 }
      },
      history: []
    }));
    writeFindings(taskT11, '# Findings\n\nMapped.\n');
    fs.writeFileSync(path.join(taskT11, 'kage_review.json'), JSON.stringify({
      approved: true,
      verified_task_ids: ['anbu', 'jonin'],
      validation: ['all configured checks passed'],
      security_reviewed: true,
      rollback_reviewed: true,
      ai_slop_findings: 0,
      ai_slop_clean: true,
      confidence: 100,
      findings: []
    }));
    writePlan(taskT11, '## Plan\n\nDo everything.\n');
    writeResearch(taskT11, '{"query": "X best practices", "findings": []}');
    fs.writeFileSync(path.join(taskT11, 'final_docs.md'), '# Final Documentation\n\nAll compiled.');
    server.runMcpWorkflow(taskT11);
    const resT11 = JSON.parse(server.runMcpWorkflow(taskT11, { choice: '1. Compact and approve' }));
    assert.strictEqual(resT11.status, 'completed');
    assert.strictEqual(resT11.phase, 'done');
    assert.ok(resT11.final_report_path);
    assert.ok(fs.existsSync(path.join(taskT11, 'contract.jsonl')));
    const recsT11 = require('../dist/src/workflow/kage-reviewer/sdlc_contract_store').readContractJsonlRecords(taskT11);
    const finalRepT11 = recsT11.find((r) => r.record_type === 'final_report');
    const reportT11 = String((finalRepT11 && (finalRepT11.content || finalRepT11.report)) || '');
    assert.ok(reportT11.includes('Build feature X'));
    assert.ok(reportT11.includes('Backend complete.'));
    assert.ok(reportT11.includes('Frontend complete.'));
    console.log('✓ T11: Synthesize writes final report passed');

    // T12: Done phase with signed-off approval returns completed
    const taskT12 = setupTask(taskRoot, 'done_phase', 'Some task');
    fs.writeFileSync(path.join(taskT12, 'status.json'), JSON.stringify({ phase: 'done', human_signed_off: true, history: [] }));
    const res1T12 = JSON.parse(server.runMcpWorkflow(taskT12));
    assert.strictEqual(res1T12.status, 'completed');
    assert.strictEqual(res1T12.phase, 'done');
    const res2T12 = JSON.parse(server.runMcpWorkflow(taskT12));
    assert.strictEqual(res2T12.status, 'completed');
    assert.strictEqual(res2T12.phase, 'done');
    console.log('✓ T12: Done phase returns completed passed');

    // T13: Status.json persists across calls
    const taskT13 = setupTask(taskRoot, 'persistence', 'Test persistence');
    const r1T13 = JSON.parse(server.runMcpWorkflow(taskT13));
    assert.strictEqual(r1T13.phase, 'explore');
    const status1T13 = JSON.parse(fs.readFileSync(path.join(taskT13, 'status.json'), 'utf8'));
    assert.strictEqual(status1T13.phase, 'explore');
    assert.ok(status1T13.created_at);
    writeFindings(taskT13, '# Findings\n\nMapped.\n');
    completePhase(taskT13, 'genin', 'Done.');
    const r2T13 = JSON.parse(server.runMcpWorkflow(taskT13));
    assert.strictEqual(r2T13.phase, 'plan');
    const status2T13 = JSON.parse(fs.readFileSync(path.join(taskT13, 'status.json'), 'utf8'));
    assert.strictEqual(status2T13.phase, 'plan');
    assert.strictEqual(status2T13.assigned_agent, 'kage');
    console.log('✓ T13: Status.json persists passed');

    // SDLC & workflow boundary regressions (isolated child process so @konoha/kernel binds temp HOME/KONOHA_HOME)
    {
      const { spawnSync } = require('child_process');
      const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
      const tmpRegRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-sdlc-reg-'));
      try {
        const regRes = spawnSync(
          process.execPath,
          [path.join(__dirname, 'helpers', 'sdlc_workflow_regressions.ts')],
          {
            cwd: path.resolve(__dirname, '..'),
            env: {
              ...process.env,
              HOME: tmpRegRoot,
              USERPROFILE: tmpRegRoot,
              KONOHA_HOME: path.join(tmpRegRoot, '.konoha'),
              KONOHA_DB_PATH: path.join(tmpRegRoot, 'konoha.db'),
              KONOHA_SEMANTIC_SEARCH: '0'
            },
            encoding: 'utf8'
          }
        );
        if (regRes.stdout) process.stdout.write(regRes.stdout);
        assert.strictEqual(regRes.status, 0, `sdlc_workflow_regressions failed: ${regRes.stderr || regRes.stdout}`);
      } finally {
        rmSyncWithRetry(tmpRegRoot, { recursive: true, force: true });
      }
    }

    console.log('\nAll 13 workflow loop tests passed cleanly!');
  } finally {
    const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
    rmSyncWithRetry(taskRoot, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
