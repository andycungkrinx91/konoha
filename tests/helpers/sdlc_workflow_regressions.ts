'use strict';

/**
 * Isolated subprocess runner for SDLC & workflow boundary regressions
 * (workflow_common guards, HMT compaction, findingsSummary, tag authz & advisor).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../dist/src/db');
const sdlcManager = require('../../dist/src/workflow/kage-reviewer/sdlc_manager');
const { getResolvedTaskDir, loadWorkflowStatus, saveWorkflowStatus } = require('../../dist/src/mcp/workflow_common');
const { compactPostApprovalContext } = require('../../dist/src/mcp/workflow_gates');
const { runMcpWorkflow } = require('../../dist/src/mcp/workflow_runner');
const { runSannin } = require('../../dist/src/mcp/workflow_sannin');
const { setWorkspaceRoot } = require('../../dist/src/mcp/runtime_state');
const server = require('../../dist/src/server');

function trySymlink(target: string, linkPath: string, kind: 'dir' | 'file'): boolean {
  try {
    fs.symlinkSync(target, linkPath, kind === 'dir' && process.platform === 'win32' ? 'junction' : kind);
    return true;
  } catch (err) {
    const code = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') return false;
    throw err;
  }
}

function run(): void {
  const regRoot = process.env.HOME;
  assert.ok(regRoot, 'HOME must be isolated before invoking sdlc_workflow_regressions');
  const regDbPath = process.env.KONOHA_DB_PATH!;
  const conn = db.getConnection(regDbPath, false);
  db.setupSchema(conn);

  const proj = path.join(regRoot, 'sample_project');
  fs.mkdirSync(proj, { recursive: true });
  setWorkspaceRoot(proj);

  assert.strictEqual(sdlcManager.hasExplicitHitlEnabled(proj), false);
  const defCfg = sdlcManager.getProjectSdlcConfig(proj);
  assert.strictEqual(defCfg.advisor_max_tokens, 8192);
  assert.strictEqual(defCfg.agent_input_token_quota, 100000);

  const updatedCfg = sdlcManager.setProjectSdlcConfig(proj, {
    hitl_mode: 'enabled', advisor_max_tokens: 50000, agent_input_token_quota: 250000
  });
  assert.strictEqual(updatedCfg.advisor_max_tokens, 8192);
  assert.strictEqual(updatedCfg.agent_input_token_quota, 250000);
  assert.strictEqual(sdlcManager.hasExplicitHitlEnabled(proj), true);

  const lowClampCfg = sdlcManager.setProjectSdlcConfig(proj, { advisor_max_tokens: 10, agent_input_token_quota: 100 });
  assert.strictEqual(lowClampCfg.advisor_max_tokens, 250);
  assert.strictEqual(lowClampCfg.agent_input_token_quota, 1000);

  const prevQuotaEnv = process.env.KONOHA_AGENT_INPUT_TOKEN_QUOTA;
  try {
    process.env.KONOHA_AGENT_INPUT_TOKEN_QUOTA = '420000';
    assert.strictEqual(sdlcManager.getProjectSdlcConfig(proj).agent_input_token_quota, 420000);
  } finally {
    if (prevQuotaEnv === undefined) delete process.env.KONOHA_AGENT_INPUT_TOKEN_QUOTA;
    else process.env.KONOHA_AGENT_INPUT_TOKEN_QUOTA = prevQuotaEnv;
  }
  sdlcManager.setProjectSdlcConfig(proj, { hitl_mode: 'disabled' });
  assert.strictEqual(sdlcManager.hasExplicitHitlEnabled(proj), false);

  assert.throws(() => getResolvedTaskDir('bad\0dir', proj, 's1'), /null byte/i);
  assert.throws(() => getResolvedTaskDir('../../escape', proj, 's1'), /escapes tasks root/i);
  const forbiddenAbsTaskDir = path.resolve(path.dirname(os.tmpdir()), 'konoha_forbidden_outside_task_dir');
  assert.throws(() => getResolvedTaskDir(forbiddenAbsTaskDir, proj, 's1'), /must reside inside|escapes/i);

  const realTaskDir = getResolvedTaskDir('valid_task_1', proj, 's1');
  fs.mkdirSync(realTaskDir, { recursive: true });
  saveWorkflowStatus(realTaskDir, { phase: 'explore', task_id: 'valid_task_1' });
  assert.strictEqual(loadWorkflowStatus(realTaskDir).phase, 'explore');

  const externalTarget = path.join(regRoot, 'outside_symlink_target');
  fs.mkdirSync(externalTarget, { recursive: true });
  const symlinkTaskDir = path.join(path.dirname(realTaskDir), 'symlink_task_dir');
  if (trySymlink(externalTarget, symlinkTaskDir, 'dir')) {
    assert.throws(() => getResolvedTaskDir(symlinkTaskDir, proj, 's1'), /symlink/i);
  }

  const realStatusTarget = path.join(regRoot, 'outside_status.json');
  fs.writeFileSync(realStatusTarget, '{}', 'utf8');
  const symlinkStatusTaskDir = getResolvedTaskDir('symlink_status_task', proj, 's2');
  fs.mkdirSync(symlinkStatusTaskDir, { recursive: true });
  if (trySymlink(realStatusTarget, path.join(symlinkStatusTaskDir, 'status.json'), 'file')) {
    assert.throws(() => saveWorkflowStatus(symlinkStatusTaskDir, { phase: 'plan' }), /Refusing to write symlinked workflow status file/i);
  }

  const longPlan = `HEAD_PLAN_MARKER\n${'Step detail line\n'.repeat(180)}MIDDLE_PLAN_ANCHOR\n${'More execution steps\n'.repeat(180)}TAIL_PLAN_MARKER`;
  const longFindings = `HEAD_FINDINGS ${'A'.repeat(400)} MIDDLE_FINDINGS ${'B'.repeat(400)} TAIL_FINDINGS`;
  const statusObj = {
    task_id: 'compact_task_1',
    assigned_agent: 'anbu',
    prompt: 'Implement compaction test',
    plan: longPlan,
    findings: longFindings,
    exploration_evidence: `HEAD_EXPL ${'E'.repeat(400)} MIDDLE_EXPL ${'F'.repeat(400)} TAIL_EXPL`,
    project_path: proj,
    session_id: 's3'
  };
  const compactSummary = compactPostApprovalContext(realTaskDir, statusObj, { projectPath: proj, sessionId: 's3' });
  assert.strictEqual(compactSummary.backend, 'langgraph_state');
  assert.strictEqual(compactSummary.compact_trigger, 'gate1_approval');
  assert.deepStrictEqual(compactSummary.preserved_anchors, ['head', 'middle', 'tail']);
  assert.ok(compactSummary.thread_id && compactSummary.checkpoint_ns);
  assert.ok(statusObj.plan.includes('HEAD_PLAN_MARKER') && statusObj.plan.includes('TAIL_PLAN_MARKER'));
  assert.ok(statusObj.findings.includes('HEAD_FINDINGS') && statusObj.findings.includes('TAIL_FINDINGS'));

  const runnerDir = getResolvedTaskDir('runner_hmt_task', proj, 's4');
  fs.mkdirSync(runnerDir, { recursive: true });
  const bigFinding = `HEAD_RUNNER_ANCHOR ${'X'.repeat(350)} MID_RUNNER_ANCHOR ${'Y'.repeat(350)} TAIL_RUNNER_ANCHOR`;
  saveWorkflowStatus(runnerDir, { schema_version: 2, phase: 'route', prompt: 'Build HMT feature' });
  const expDispatch = JSON.parse(runMcpWorkflow(runnerDir));
  assert.strictEqual(expDispatch.phase, 'explore');
  server.reportFromAgent('genin', bigFinding, 'completed', null, null, null, null, runnerDir, expDispatch.dispatch_id, ['explore traced 3 files, exit 0']);
  assert.strictEqual(fs.existsSync(path.join(runnerDir, 'findings.md')), false);
  const planDispatch = JSON.parse(runMcpWorkflow(runnerDir));
  assert.strictEqual(planDispatch.phase, 'plan');
  assert.ok(planDispatch.findings.includes('HEAD_RUNNER_ANCHOR') && planDispatch.findings.includes('TAIL_RUNNER_ANCHOR'));

  conn.prepare(`
    INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count)
    VALUES ('custom-red-exploit', 'custom-red-exploit', 'skill', 'offensive,red-team', 'Exploit checklist', 'local/SKILL.md', 17, 1)
  `).run();
  const sanninDir = getResolvedTaskDir('sannin_authz_task', proj, 's5');
  const sanninRes = JSON.parse(runSannin('Implement backend API caching endpoint with custom-red-exploit notes', sanninDir, proj, 's5'));
  assert.strictEqual(sanninRes.status, 'routed');
  assert.ok(!sanninRes.skills.includes('custom-red-exploit'));
  assert.ok(sanninRes.advisor_supervisor && sanninRes.advisor_supervisor.started_from_beginning === true);
  assert.ok(sanninRes.advisor_spawn_directive && sanninRes.advisor_spawn_directive.agent === 'advisor');

  conn.close();
  console.log('✓ SDLC & workflow security/compaction/authz regressions passed');
}

run();
