'use strict';

/**
 * Merged Cluster 7 suite: `report_from_agent` validation & independence checks
 * plus async advisor drift-judge metering vs synchronous report behavior.
 */

const { assertSandbox } = require('./helpers/sandbox_guard.ts');
assertSandbox();
const { assertGoldenSeed } = require('./helpers/seed_guard.ts');
assertGoldenSeed(__filename, { requiredTables: ['tool_calls', 'persona_memories'], requireSeededData: false });

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const mrPath = require.resolve(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'model_router'));

let modelCalls = 0;
const fakeRouter = {
  resolveChatTargets: () => [{ target_url: 'http://127.0.0.1:1', model: 'inherit' }],
  sendChatMessage: async () => {
    modelCalls += 1;
    return {
      text: '{"drift":false,"confidence":0.9,"reason":"summary stays inside the goal"}',
      usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 }
    };
  }
};
require.cache[mrPath] = {
  id: mrPath,
  filename: mrPath,
  loaded: true,
  exports: fakeRouter,
  children: [],
  paths: []
} as unknown as NodeModule;

const { reportFromAgent: reportLegacy } = require('../dist/src/mcp/memory_reporting');
const { detectReviewIndependence } = require('../dist/src/workflow/kage-reviewer/sdlc_manager');
const db = require('../dist/src/db');
const { reportFromAgent, reportFromAgentAsync } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'memory_project_context'));
const { executeTool, executeToolSync } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'tool_dispatch'));
const { getResolvedTaskDir, saveWorkflowStatus } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'workflow_common'));

function testFromAgentValidation(): void {
  console.log('\n=== 1. report_from_agent Validation & Review Independence ===');
  const dbConn = db.getDb();
  try {
    const initialToolCalls = dbConn.prepare("SELECT COUNT(*) as count FROM tool_calls WHERE tool = 'report_from_agent'").get().count;
    const initialMemories = dbConn.prepare('SELECT COUNT(*) as count FROM persona_memories').get().count;

    const res1 = JSON.parse(reportLegacy('delegate_to_kage', 'Implemented feature', 'completed', [], [], ['test learning'], process.cwd(), null, null, ['npm test exited 0']));
    assert.strictEqual(res1.status, 'error');
    assert.ok(res1.message.includes('delegate_to_kage') && res1.message.includes('without delegate_to_ prefix'));

    const res2 = JSON.parse(reportLegacy('delegated_to_kage', 'Implemented feature', 'completed', [], [], ['test learning'], process.cwd(), null, null, ['npm test exited 0']));
    assert.strictEqual(res2.status, 'error');
    assert.ok(res2.message.includes('delegated_to_kage') && res2.message.includes('without delegate_to_ prefix'));

    assert.strictEqual(dbConn.prepare("SELECT COUNT(*) as count FROM tool_calls WHERE tool = 'report_from_agent'").get().count, initialToolCalls);
    assert.strictEqual(dbConn.prepare('SELECT COUNT(*) as count FROM persona_memories').get().count, initialMemories);

    const resKage = JSON.parse(reportLegacy('kage', 'Architecture review', 'completed', [], [], null, process.cwd(), null, null, ['npm test exited 0']));
    assert.strictEqual(resKage.status, 'recorded');
    assert.strictEqual(resKage.agent, 'kage');

    const resMcpKage = JSON.parse(reportLegacy('mcp_kage', 'Architecture review', 'completed', [], [], null, process.cwd(), null, null, ['npm test exited 0']));
    assert.strictEqual(resMcpKage.status, 'recorded');
    assert.strictEqual(resMcpKage.agent, 'kage');

    const resTokubetsu = JSON.parse(reportLegacy('tokubetsu_jonin', 'Documentation report', 'completed', [], [], null, process.cwd(), null, null, ['npm test exited 0']));
    assert.strictEqual(resTokubetsu.status, 'recorded');
    assert.strictEqual(resTokubetsu.agent, 'tokubetsu-jonin');

    const indSelf = detectReviewIndependence('kage', 'kage');
    assert.strictEqual(indSelf.isCrossProvider, false);
    assert.strictEqual(indSelf.reviewMode, 'self');
    const indCross = detectReviewIndependence('jonin', 'kage');
    assert.strictEqual(typeof indCross.isCrossProvider, 'boolean');
    console.log('  PASS report_from_agent validation and independence checks passed');
  } finally {
    dbConn.close();
  }
}

async function testReportAsyncJudge(): Promise<void> {
  console.log('\n=== 2. Async Report Drift Judge & Token Metering ===');
  const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_report_judge_'));
  const goal = 'add retry backoff to the bridge fetch call';
  const summary = 'backoff plus cache layer added';
  const validation = ['node --test exited 0'];

  try {
    const syncRes = JSON.parse(reportFromAgent({ agent: 'anbu', summary, status: 'completed', projectPath, validation, goal }));
    assert.strictEqual(syncRes.status, 'recorded');
    assert.strictEqual(modelCalls, 0, 'the sync report path must not consult the model');
    assert.strictEqual(syncRes.advisor_judge_tokens, undefined);

    const asyncRes = JSON.parse(await reportFromAgentAsync({ agent: 'anbu', summary, status: 'completed', projectPath, validation, goal }));
    assert.strictEqual(asyncRes.status, 'recorded');
    assert.strictEqual(modelCalls, 1, 'an ambiguous summary must be judged once');
    assert.ok(asyncRes.advisor_judge_tokens > 0, `judge spend must be metered, got ${asyncRes.advisor_judge_tokens}`);

    const taskId = 'task-report-judge-probe';
    const taskDir = getResolvedTaskDir(taskId, projectPath);
    fs.mkdirSync(taskDir, { recursive: true });
    saveWorkflowStatus(taskDir, { task_id: taskId, prompt: goal, phase: 'execute', tasks: [], history: [] });

    const viaTool = JSON.parse(await executeTool('report_from_agent', {
      agent_name: 'anbu',
      summary: 'backoff plus a cache layer added now',
      status: 'completed',
      project_path: projectPath,
      task_dir: taskDir,
      validation
    }));
    assert.strictEqual(viaTool.status, 'recorded');
    assert.strictEqual(modelCalls, 2, 'executeTool must reach the async report path');
    assert.ok(viaTool.advisor_judge_tokens > 0, 'the transport path must meter its judge spend too');

    const viaSync = JSON.parse(executeToolSync('report_from_agent', {
      agent_name: 'anbu',
      summary: 'backoff cache layer retry added again',
      status: 'completed',
      project_path: projectPath,
      task_dir: taskDir,
      validation
    }));
    assert.strictEqual(viaSync.status, 'recorded');
    assert.strictEqual(modelCalls, 2, 'executeToolSync must not block on the model');
    assert.strictEqual(viaSync.advisor_judge_tokens, undefined);
    console.log(`  PASS async report judge metered cleanly (model calls: ${modelCalls})`);
  } finally {
    rmSyncWithRetry(projectPath, { recursive: true, force: true });
  }
}

async function run(): Promise<void> {
  console.log('Running test_report_surface merged suite...');
  testFromAgentValidation();
  await testReportAsyncJudge();
  console.log('\nAll test_report_surface assertions passed cleanly!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
