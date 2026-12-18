// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const { classifyNode } = require('../dist/src/mcp/langgraph/nodes/classify');
const { planNode } = require('../dist/src/mcp/langgraph/nodes/plan');
const { briefNode } = require('../dist/src/mcp/langgraph/nodes/brief');
const { todoNode } = require('../dist/src/mcp/langgraph/nodes/todo');
const { completeNode } = require('../dist/src/mcp/langgraph/nodes/complete');
const {
  applyGate2Choice,
  parseGateChoice
} = require('../dist/src/mcp/workflow_gates');
const {
  saveWorkflowStatus,
  loadWorkflowStatus,
  cleanupCompletedTaskArtifacts
} = require('../dist/src/mcp/workflow_common');
const {
  WORKSPACE_PLAN_MARKER,
  writeWorkspacePlanFile
} = require('../dist/src/mcp/workspace_plan');
const { getDb } = require('../dist/src/db');

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_issue75_test_'));
  try {
    // Pre-Gate-1 progressive PLAN.md lifecycle (Triage -> Exploration -> Brief -> Plan)
    const proj1 = path.join(tmpRoot, 'proj-full-sdlc');
    const taskDir1 = path.join(tmpRoot, 'tasks', 'task_issue75_1');
    fs.mkdirSync(path.join(proj1, 'src'), { recursive: true });
    fs.mkdirSync(taskDir1, { recursive: true });
    fs.writeFileSync(
      path.join(proj1, 'package.json'),
      JSON.stringify({ name: 'demo-service', scripts: { test: 'node test.js', build: 'tsc' }, dependencies: { hono: '^4.0.0' } }),
      'utf8'
    );
    fs.writeFileSync(path.join(proj1, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8');

    const prompt1 = '/konoha build REST API endpoint for order webhooks with idempotency';
    const classifyRes = await classifyNode({
      prompt: prompt1,
      taskDir: taskDir1,
      threadId: 'task_issue75_1',
      projectPath: proj1,
      client: 'antigravity',
      routedSkills: ['api-design-expert', 'error-resilience-expert'],
      selectedSkills: ['js-backend-expert']
    });

    assert.strictEqual(classifyRes.intent, 'full_sdlc');
    assert.strictEqual(classifyRes.isFastTrack, false);
    const statusAfterClassify = loadWorkflowStatus(taskDir1) as Record<string, any>;
    assert.ok(statusAfterClassify.triage, 'classifyNode must record status.triage');
    assert.strictEqual(statusAfterClassify.triage.intent, 'full_sdlc');
    assert.strictEqual(statusAfterClassify.triage.track, 'full_sdlc');
    assert.strictEqual(statusAfterClassify.triage.dor_ready, true);
    assert.ok(statusAfterClassify.triage.recorded_at, 'triage must include recorded_at');
    assert.deepStrictEqual(statusAfterClassify.routed_skills, ['api-design-expert', 'error-resilience-expert']);
    assert.deepStrictEqual(statusAfterClassify.selected_skills, ['js-backend-expert']);

    assert.ok(statusAfterClassify.exploration, 'classifyNode must record status.exploration for full_sdlc');
    assert.strictEqual(statusAfterClassify.exploration.status, 'explored');
    assert.ok(statusAfterClassify.exploration.files_inspected.includes('package.json'));
    assert.ok(statusAfterClassify.exploration.files_inspected.includes('src/index.ts'));
    assert.ok(statusAfterClassify.exploration.findings.some((f: string) => f.includes('demo-service')));
    // Zero edits to workspace during exploration
    assert.strictEqual(fs.readFileSync(path.join(proj1, 'src', 'index.ts'), 'utf8'), 'export const ok = true;\n');
    console.log('  ✓ classifyNode records triage, preserves skills, and performs bounded read-only exploration');

    // Conditional exploration: not_required when no workspace exists or marked unnecessary
    const taskDirNoWs = path.join(tmpRoot, 'tasks', 'task_issue75_nows');
    fs.mkdirSync(taskDirNoWs, { recursive: true });
    await classifyNode({
      prompt: '/konoha design distributed cache architecture',
      taskDir: taskDirNoWs,
      threadId: 'task_issue75_nows',
      projectPath: path.join(tmpRoot, 'does-not-exist'),
      client: 'antigravity'
    });
    const statusNoWs = loadWorkflowStatus(taskDirNoWs) as Record<string, any>;
    assert.strictEqual(statusNoWs.exploration.status, 'not_required');
    assert.ok(statusNoWs.exploration.rationale.length > 0, 'not_required exploration must include rationale');

    const taskDirSkip = path.join(tmpRoot, 'tasks', 'task_issue75_skip');
    fs.mkdirSync(taskDirSkip, { recursive: true });
    await classifyNode({
      prompt: '/konoha design distributed cache architecture',
      taskDir: taskDirSkip,
      threadId: 'task_issue75_skip',
      projectPath: proj1,
      skipExploration: true,
      client: 'antigravity'
    });
    const statusSkip = loadWorkflowStatus(taskDirSkip) as Record<string, any>;
    assert.strictEqual(statusSkip.exploration.status, 'not_required');
    assert.ok(statusSkip.exploration.rationale.includes('triage'));
    console.log('  ✓ classifyNode records exploration=not_required with rationale when workspace missing or skipped');

    // planNode BEFORE Gate 1 synthesizes status.brief and writes progressive PLAN.md
    statusAfterClassify.task_id = 'task_issue75_1';
    statusAfterClassify.project_path = proj1;
    statusAfterClassify.prompt = prompt1;
    statusAfterClassify.session_id = 'sess_issue75_1';
    saveWorkflowStatus(taskDir1, statusAfterClassify);

    const planPauseRes = await planNode({
      taskDir: taskDir1,
      threadId: 'task_issue75_1',
      projectPath: proj1,
      client: 'antigravity',
      prompt: prompt1
    });
    assert.strictEqual(planPauseRes.hitlPending, true);
    assert.strictEqual(planPauseRes.hitlStage, 'gate1');

    const statusBeforeGate1 = loadWorkflowStatus(taskDir1) as Record<string, any>;
    assert.ok(statusBeforeGate1.brief && typeof statusBeforeGate1.brief === 'object', 'status.brief must be synthesized BEFORE Gate 1');
    assert.ok(statusBeforeGate1.brief.objective.includes('order webhooks'));
    assert.ok(statusBeforeGate1.brief.plan_reference.length > 0);

    const wsPlanPath1 = path.join(proj1, 'PLAN.md');
    assert.ok(fs.existsSync(wsPlanPath1), 'PLAN.md must be written to workspace before Gate 1');
    const wsPlanText1 = fs.readFileSync(wsPlanPath1, 'utf8');
    assert.ok(wsPlanText1.startsWith(WORKSPACE_PLAN_MARKER));
    assert.ok(wsPlanText1.includes('## Phase Provenance'), 'PLAN.md must include Phase Provenance');
    assert.ok(wsPlanText1.includes('- **Triage:** recorded'));
    assert.ok(wsPlanText1.includes('- **Exploration:** explored'));
    assert.ok(wsPlanText1.includes('- **Brief:** synthesized'));
    assert.ok(wsPlanText1.includes('## Triage & Exploration'));
    assert.ok(wsPlanText1.includes('demo-service'));
    assert.ok(wsPlanText1.includes('## Brief & Architecture Boundaries'));
    assert.ok(wsPlanText1.includes('## Routed & Selected Skills'));
    assert.ok(wsPlanText1.includes('`api-design-expert`'));
    assert.ok(wsPlanText1.includes('`js-backend-expert`'));
    console.log('  ✓ planNode synthesizes Brief and writes progressive PLAN.md before Gate 1');

    // Empty routed/selected skills -> "None required" (never fabricated)
    const projEmptySkills = path.join(tmpRoot, 'proj-empty-skills');
    const taskDirEmptySkills = path.join(tmpRoot, 'tasks', 'task_empty_skills');
    fs.mkdirSync(projEmptySkills, { recursive: true });
    fs.mkdirSync(taskDirEmptySkills, { recursive: true });
    await classifyNode({
      prompt: '/konoha implement CLI health check',
      taskDir: taskDirEmptySkills,
      threadId: 'task_empty_skills',
      projectPath: projEmptySkills
    });
    const stEmpty = loadWorkflowStatus(taskDirEmptySkills) as Record<string, any>;
    stEmpty.task_id = 'task_empty_skills';
    stEmpty.project_path = projEmptySkills;
    stEmpty.prompt = '/konoha implement CLI health check';
    saveWorkflowStatus(taskDirEmptySkills, stEmpty);
    await planNode({
      taskDir: taskDirEmptySkills,
      threadId: 'task_empty_skills',
      projectPath: projEmptySkills,
      prompt: stEmpty.prompt
    });
    const emptySkillsPlan = fs.readFileSync(path.join(projEmptySkills, 'PLAN.md'), 'utf8');
    assert.ok(emptySkillsPlan.includes('## Routed & Selected Skills\n- None required'), 'Empty skills must render None required');
    console.log('  ✓ Empty pre-Gate-1 skills render "None required" without fabrication');

    // Gate 1 refinement updates same PLAN.md; Gate 1 approval freezes approved_plan_revision before briefNode -> todoNode
    const refineRes = await planNode({
      taskDir: taskDir1,
      threadId: 'task_issue75_1',
      projectPath: proj1,
      client: 'antigravity',
      prompt: prompt1,
      hitlStage: 'gate1',
      hitlChoice: '2',
      hitlRefinement: 'Add Redis rate limiting for webhook ingestion'
    });
    assert.strictEqual(refineRes.hitlPending, true);
    const wsPlanRefined = fs.readFileSync(wsPlanPath1, 'utf8');
    assert.ok(wsPlanRefined.includes('Add Redis rate limiting for webhook ingestion'));
    assert.ok(wsPlanRefined.includes('## Refinement Applied (Revision 1)'));

    const statusRefined = loadWorkflowStatus(taskDir1) as Record<string, any>;
    const frozenBriefBeforeApprove = statusRefined.brief;
    assert.ok(frozenBriefBeforeApprove && frozenBriefBeforeApprove.plan_reference.length > 0, 'Refined plan must update status.brief.plan_reference');
    assert.ok(statusRefined.plan.includes('Redis rate limiting'));

    const approveRes = await planNode({
      taskDir: taskDir1,
      threadId: 'task_issue75_1',
      projectPath: proj1,
      client: 'antigravity',
      prompt: prompt1,
      hitlStage: 'gate1',
      hitlChoice: '1'
    });
    assert.strictEqual(approveRes.hitlPending, false);
    assert.strictEqual(approveRes.phase, 'brief');
    const statusApproved = loadWorkflowStatus(taskDir1) as Record<string, any>;
    assert.strictEqual(statusApproved.plan_approved, true);
    assert.ok(statusApproved.approved_plan_revision, 'Gate 1 approval must freeze approved_plan_revision');
    assert.strictEqual(statusApproved.approved_plan_revision.task_id, 'task_issue75_1');
    assert.strictEqual(statusApproved.approved_plan_revision.revision, 2);

    const briefRes = await briefNode({
      taskDir: taskDir1,
      projectPath: proj1,
      prompt: prompt1,
      plan: statusApproved.plan
    });
    assert.strictEqual(briefRes.phase, 'todo');
    const statusAfterBrief = loadWorkflowStatus(taskDir1) as Record<string, any>;
    assert.deepStrictEqual(statusAfterBrief.brief, frozenBriefBeforeApprove, 'briefNode post-Gate-1 must preserve Gate 1 approved brief');

    const todoRes = await todoNode({
      taskDir: taskDir1,
      projectPath: proj1,
      prompt: prompt1
    });
    assert.ok(Array.isArray(todoRes.todos) && todoRes.todos.length > 0, 'todoNode must derive TODOs from approved plan');
    assert.ok(fs.existsSync(path.join(taskDir1, 'TODO.md')), 'todoNode writes TODO.md in taskDir');
    assert.ok(fs.existsSync(path.join(taskDir1, 'walkthrough_todos.json')), 'todoNode writes walkthrough_todos.json in taskDir');
    console.log('  ✓ Gate 1 refinement updates PLAN.md, approval freezes revision, briefNode preserves brief, todoNode derives TODOs');

    // Fast-track routing remains unaffected and fast-track no-op does NOT delete user PLAN.md
    const projFast = path.join(tmpRoot, 'proj-fast-track');
    const taskDirFast = path.join(tmpRoot, 'tasks', 'task_fast_1');
    fs.mkdirSync(projFast, { recursive: true });
    fs.mkdirSync(taskDirFast, { recursive: true });
    const userFastPlan = path.join(projFast, 'PLAN.md');
    fs.writeFileSync(userFastPlan, '# User Plan\nDo not delete me.\n', 'utf8');

    const fastClassify = await classifyNode({
      prompt: 'fix typo in README',
      taskDir: taskDirFast,
      threadId: 'task_fast_1',
      projectPath: projFast
    });
    assert.strictEqual(fastClassify.isFastTrack, true);
    assert.strictEqual(fastClassify.intent, 'fast_track');

    await completeNode({
      taskDir: taskDirFast,
      threadId: 'task_fast_1',
      isFastTrack: true,
      status: {
        task_id: 'task_fast_1',
        project_path: projFast,
        execution_track: 'fast_track',
        tasks: []
      }
    });
    assert.ok(fs.existsSync(userFastPlan), 'Fast-track no-op must preserve user-authored PLAN.md');
    console.log('  ✓ Fast-track routing unaffected and no-op preserves workspace files');

    // Gate 2 approval / completion cleanup
    const conn = getDb();
    try {
      conn.prepare(`
        CREATE TABLE IF NOT EXISTS active_sessions (
          client TEXT NOT NULL, workspace_root TEXT NOT NULL, session_id TEXT NOT NULL,
          project_hash TEXT, transcript_path TEXT, last_active_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (client, workspace_root, session_id)
        )
      `).run();
      conn.prepare(`
        INSERT INTO active_sessions (client, workspace_root, session_id, project_hash, transcript_path)
        VALUES (?, ?, ?, ?, ?)
      `).run('antigravity', proj1, 'sess_issue75_1', 'hash1', '/tmp/transcript.jsonl');
    } finally {
      conn.close();
    }

    const g2Choice = parseGateChoice('1');
    const stForG2 = loadWorkflowStatus(taskDir1) as Record<string, any>;
    const g2Res = applyGate2Choice(g2Choice, stForG2, taskDir1, { updateTask: () => ({}) });
    assert.strictEqual(g2Res.signed_off, true);
    assert.strictEqual(fs.existsSync(wsPlanPath1), false, 'Gate 2 approval must remove task-owned <projectPath>/PLAN.md');
    assert.strictEqual(fs.existsSync(path.join(taskDir1, 'TODO.md')), false, 'Gate 2 approval must remove task TODO.md');
    assert.strictEqual(fs.existsSync(path.join(taskDir1, 'walkthrough_todos.json')), false, 'Gate 2 approval must remove walkthrough_todos.json');

    const connAfterG2 = getDb();
    try {
      const remaining = connAfterG2.prepare(
        `SELECT COUNT(*) AS cnt FROM active_sessions WHERE session_id = ? AND workspace_root = ?`
      ).get('sess_issue75_1', proj1) as { cnt: number };
      assert.strictEqual(remaining.cnt, 0, 'Gate 2 approval must remove active_sessions SQLite entry');
    } finally {
      connAfterG2.close();
    }
    console.log('  ✓ Gate 2 approval cleans task-owned PLAN.md, TODO.md, walkthrough_todos.json, and active_sessions');

    // Preserve user-authored PLAN.md (no marker) and PLAN.md owned by another task
    const projUserOwned = path.join(tmpRoot, 'proj-user-owned');
    const taskDirUserOwned = path.join(tmpRoot, 'tasks', 'task_user_owned');
    fs.mkdirSync(projUserOwned, { recursive: true });
    fs.mkdirSync(taskDirUserOwned, { recursive: true });
    fs.writeFileSync(path.join(projUserOwned, 'PLAN.md'), '# My Custom Plan\nKeep this.\n', 'utf8');
    fs.writeFileSync(path.join(taskDirUserOwned, 'TODO.md'), '# TODO\n', 'utf8');
    fs.writeFileSync(path.join(taskDirUserOwned, 'walkthrough_todos.json'), '{}', 'utf8');
    cleanupCompletedTaskArtifacts(taskDirUserOwned, {
      task_id: 'task_user_owned',
      project_path: projUserOwned,
      prompt: 'some prompt'
    });
    assert.ok(fs.existsSync(path.join(projUserOwned, 'PLAN.md')), 'User-authored PLAN.md without marker must be preserved');
    assert.strictEqual(fs.existsSync(path.join(taskDirUserOwned, 'TODO.md')), false);
    assert.strictEqual(fs.existsSync(path.join(taskDirUserOwned, 'walkthrough_todos.json')), false);

    const projOtherTask = path.join(tmpRoot, 'proj-other-task');
    const taskDirOther = path.join(tmpRoot, 'tasks', 'task_completing');
    fs.mkdirSync(projOtherTask, { recursive: true });
    fs.mkdirSync(taskDirOther, { recursive: true });
    writeWorkspacePlanFile(projOtherTask, '## Other Task Plan\n- [ ] **t1** (`@anbu`): Work', {
      taskId: 'task_other_active',
      taskDir: path.join(tmpRoot, 'tasks', 'task_other_active'),
      prompt: 'other prompt'
    });
    cleanupCompletedTaskArtifacts(taskDirOther, {
      task_id: 'task_completing',
      project_path: projOtherTask,
      prompt: 'completing prompt'
    });
    assert.ok(fs.existsSync(path.join(projOtherTask, 'PLAN.md')), 'PLAN.md owned by another task must be preserved');
    console.log('  ✓ Cleanup preserves user-authored PLAN.md and PLAN.md owned by other tasks');

    // completeNode cleanup on completed/approved run
    const projComplete = path.join(tmpRoot, 'proj-complete-node');
    const taskDirComplete = path.join(tmpRoot, 'tasks', 'task_complete_node');
    fs.mkdirSync(projComplete, { recursive: true });
    fs.mkdirSync(taskDirComplete, { recursive: true });
    writeWorkspacePlanFile(projComplete, '## Complete Plan\n- [x] **t1** (`@anbu`): Done', {
      taskId: 'task_complete_node',
      taskDir: taskDirComplete,
      prompt: 'finish api'
    });
    saveWorkflowStatus(taskDirComplete, {
      task_id: 'task_complete_node',
      project_path: projComplete,
      prompt: 'finish api',
      plan_approved: true,
      human_signed_off: true,
      tasks: [{ id: 't1', agent: 'anbu', task: 'Done', status: 'completed' }],
      completed_dispatches: [{ agent: 'anbu' }]
    });
    await completeNode({ taskDir: taskDirComplete, threadId: 'task_complete_node' });
    assert.strictEqual(fs.existsSync(path.join(projComplete, 'PLAN.md')), false, 'completeNode must clean task-owned PLAN.md');
    assert.strictEqual(fs.existsSync(path.join(taskDirComplete, 'TODO.md')), false, 'completeNode must clean TODO.md');
    assert.strictEqual(fs.existsSync(path.join(taskDirComplete, 'walkthrough_todos.json')), false, 'completeNode must clean walkthrough_todos.json');
    console.log('  ✓ completeNode cleans completed task artifacts without touching fast-track no-ops');

    console.log('\nAll test_issue75_plan_lifecycle_and_cleanup tests passed successfully!');
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
