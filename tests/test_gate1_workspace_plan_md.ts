// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  WORKSPACE_PLAN_MARKER,
  writeWorkspacePlanFile,
  readWorkspacePlanFile
} = require('../dist/src/mcp/workspace_plan');
const {
  buildGate1Prompt,
  resolveGate1Plan,
  parseGateChoice,
  applyGate1Choice
} = require('../dist/src/mcp/workflow_gates');
const { saveWorkflowStatus } = require('../dist/src/mcp/workflow_common');
const { planNode } = require('../dist/src/mcp/langgraph/nodes/plan');

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_ws_plan_test_'));
  const cleanupDirs: string[] = [tmpRoot];

  try {
    // Fresh harness project folder gets <projectPath>/PLAN.md at Gate 1 and workspace_plan_path in Gate 1 envelope
    const projFresh = path.join(tmpRoot, 'fresh-project');
    const taskFresh = path.join(tmpRoot, 'tasks', 'task_ws_1');
    fs.mkdirSync(projFresh, { recursive: true });
    fs.mkdirSync(taskFresh, { recursive: true });

    const planV1 = '# Service Plan\n\n## Phase 1 API\n- Build health endpoint cleanly';
    const tasksV1 = [{ id: 'task_1', agent: 'anbu', task: 'Build health endpoint cleanly', status: 'pending' }];
    const g1Raw = buildGate1Prompt(
      { task_id: 'task_ws_1', project_path: projFresh, tasks: tasksV1, plan: planV1 },
      taskFresh,
      'task_ws_1',
      planV1,
      { client: 'antigravity', projectPath: projFresh }
    );
    const g1 = JSON.parse(g1Raw) as Record<string, any>;
    const expectedWsPlan = path.join(fs.realpathSync(projFresh), 'PLAN.md');

    assert.strictEqual(g1.workspace_plan_path, expectedWsPlan, 'Gate 1 envelope must expose workspace_plan_path');
    assert.ok(g1.message.includes(expectedWsPlan), 'Gate 1 message must surface workspace_plan_path');
    assert.ok(g1.picker.preview.includes(expectedWsPlan), 'Gate 1 picker.preview must surface workspace_plan_path');
    assert.ok(fs.existsSync(expectedWsPlan), 'Gate 1 must write <projectPath>/PLAN.md');

    const writtenV1 = fs.readFileSync(expectedWsPlan, 'utf8');
    assert.ok(writtenV1.startsWith(WORKSPACE_PLAN_MARKER), 'Managed PLAN.md must start with KONOHA-GATE1-PLAN marker');
    assert.ok(writtenV1.includes('Build health endpoint cleanly'), 'Managed PLAN.md must contain compiled plan body');
    assert.ok(writtenV1.includes('## Tasks & TODOs'), 'Managed PLAN.md must include parsed task checklist when not inline');
    assert.strictEqual(fs.existsSync(path.join(projFresh, '.gitignore')), false, '.gitignore must never be created in user project');
    console.log('  ✓ Fresh project receives managed PLAN.md + workspace_plan_path without .gitignore');

    // Reject & regenerate updates the managed PLAN.md cleanly via planNode / buildGate1Prompt
    const statusObj: Record<string, any> = {
      task_id: 'task_ws_1',
      project_path: projFresh,
      phase: 'plan_approval',
      hitl_gate: 'pending_plan_approval',
      plan: planV1,
      tasks: tasksV1
    };
    const rejectChoice = parseGateChoice('Reject and Regenerate PLAN', 'Add rate limiting in Phase 1');
    const rejRes = applyGate1Choice(rejectChoice, statusObj, taskFresh, { updateTask: () => ({}) });
    assert.strictEqual(rejRes.regenerated, true);

    const planV2 = '# Service Plan v2\n\n## Phase 1 API\n- Build health endpoint with token bucket rate limiting';
    statusObj.plan = planV2;
    saveWorkflowStatus(taskFresh, statusObj);
    const g1RegenDirect = JSON.parse(buildGate1Prompt(
      statusObj,
      taskFresh,
      'task_ws_1',
      planV2,
      { client: 'antigravity', projectPath: projFresh }
    )) as Record<string, any>;
    assert.strictEqual(g1RegenDirect.workspace_plan_path, expectedWsPlan);

    const regenNodeRes = await planNode({
      taskDir: taskFresh,
      threadId: 'task_ws_1',
      projectPath: projFresh,
      client: 'antigravity',
      status: statusObj
    });
    const g1Regen = JSON.parse(String(regenNodeRes.result));
    assert.strictEqual(g1Regen.workspace_plan_path, expectedWsPlan);
    const writtenV2 = fs.readFileSync(expectedWsPlan, 'utf8');
    assert.ok(writtenV2.startsWith(WORKSPACE_PLAN_MARKER), 'Regenerated PLAN.md keeps marker');
    assert.ok(writtenV2.includes('token bucket rate limiting'), 'Reject & regenerate must update managed PLAN.md');
    assert.ok(!writtenV2.includes('Service Plan\n\n## Phase 1 API\n- Build health endpoint cleanly'), 'Stale v1 plan must be replaced');
    console.log('  ✓ Reject & regenerate updates managed PLAN.md cleanly');

    // Pre-existing user-authored PLAN.md (without marker) is parsed by resolveGate1Plan and NOT overwritten
    const projUser = path.join(tmpRoot, 'user-authored-project');
    const taskUser = path.join(tmpRoot, 'tasks', 'task_user_1');
    fs.mkdirSync(projUser, { recursive: true });
    fs.mkdirSync(taskUser, { recursive: true });

    const userPlanPath = path.join(projUser, 'PLAN.md');
    const userGitignorePath = path.join(projUser, '.gitignore');
    const userPlanBody = '# My Custom Project Plan\n\n## Work\n- [anbu]: Keep existing user-authored plan intact\n';
    const userGitignoreBody = 'node_modules/\n';
    fs.writeFileSync(userPlanPath, userPlanBody, 'utf8');
    fs.writeFileSync(userGitignorePath, userGitignoreBody, 'utf8');

    const parsedFromWorkspace = readWorkspacePlanFile(projUser, taskUser);
    assert.strictEqual(parsedFromWorkspace, userPlanBody.trim(), 'readWorkspacePlanFile must read user-authored PLAN.md');

    const resolvedFromWorkspace = resolveGate1Plan(
      { task_id: 'task_user_1', project_path: projUser, tasks: [] },
      taskUser,
      undefined,
      projUser
    );
    assert.strictEqual(resolvedFromWorkspace.source, 'workspace_plan.md', 'resolveGate1Plan must fall back to workspace PLAN.md when contract/status lack plan');
    assert.strictEqual(resolvedFromWorkspace.content, userPlanBody.trim());

    const g1User = JSON.parse(buildGate1Prompt(
      { task_id: 'task_user_1', project_path: projUser, tasks: [] },
      taskUser,
      'task_user_1',
      undefined,
      { client: 'antigravity', projectPath: projUser }
    ));
    assert.strictEqual(g1User.plan, userPlanBody.trim(), 'Gate 1 must surface user-authored PLAN.md content');
    assert.strictEqual(fs.readFileSync(userPlanPath, 'utf8'), userPlanBody, 'User-authored PLAN.md without marker must NOT be overwritten');
    assert.strictEqual(fs.readFileSync(userGitignorePath, 'utf8'), userGitignoreBody, 'Existing .gitignore must NOT be modified');
    console.log('  ✓ User-authored PLAN.md parsed by resolveGate1Plan and preserved untouched');

    // Symlink PLAN.md pointing outside project folder is refused safely for both write and read
    const projSymlink = path.join(tmpRoot, 'symlink-project');
    const taskSymlink = path.join(tmpRoot, 'tasks', 'task_sym_1');
    const outsideVictim = path.join(tmpRoot, 'outside-secret.md');
    fs.mkdirSync(projSymlink, { recursive: true });
    fs.mkdirSync(taskSymlink, { recursive: true });
    fs.writeFileSync(outsideVictim, 'OUTSIDE_ORIGINAL_CONTENT', 'utf8');
    fs.symlinkSync(outsideVictim, path.join(projSymlink, 'PLAN.md'));

    const writeSymRes = writeWorkspacePlanFile(projSymlink, planV1, { taskId: 'task_sym_1', taskDir: taskSymlink });
    assert.strictEqual(writeSymRes, null, 'writeWorkspacePlanFile must refuse symlink PLAN.md');
    assert.strictEqual(fs.readFileSync(outsideVictim, 'utf8'), 'OUTSIDE_ORIGINAL_CONTENT', 'Outside symlink target must remain untouched');
    assert.strictEqual(readWorkspacePlanFile(projSymlink, taskSymlink), '', 'readWorkspacePlanFile must refuse symlink PLAN.md');

    const g1Sym = JSON.parse(buildGate1Prompt(
      { task_id: 'task_sym_1', project_path: projSymlink, tasks: tasksV1, plan: planV1 },
      taskSymlink,
      'task_sym_1',
      planV1,
      { projectPath: projSymlink }
    ));
    assert.strictEqual(g1Sym.workspace_plan_path, null, 'Gate 1 must report null workspace_plan_path when PLAN.md is a symlink');
    assert.strictEqual(fs.readFileSync(outsideVictim, 'utf8'), 'OUTSIDE_ORIGINAL_CONTENT');
    console.log('  ✓ Symlink PLAN.md refused safely without clobbering outside target');

    // Protected system/internal directories (filesystem root, homedir, ~/.konoha/tmp, taskDir) are refused
    assert.strictEqual(writeWorkspacePlanFile('/', planV1), null, 'Filesystem root must be refused');
    assert.strictEqual(writeWorkspacePlanFile(os.homedir(), planV1), null, 'Home root must be refused');
    assert.strictEqual(writeWorkspacePlanFile(path.join(os.homedir(), '.konoha', 'tmp'), planV1), null, '~/.konoha/tmp must be refused');
    assert.strictEqual(writeWorkspacePlanFile(taskFresh, planV1, { taskDir: taskFresh }), null, 'Task dir itself must be refused');
    console.log('  ✓ Protected root/home/tmp/task directories refused safely');

    console.log('\nAll test_gate1_workspace_plan_md tests passed successfully!');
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
