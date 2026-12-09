const { dbPath } = require('./helpers/isolate_db.ts');
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

async function runTests(): Promise<void> {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-lg-home-'));
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-lg-proj-'));
  const prevHome = process.env.KONOHA_HOME;
  process.env.KONOHA_HOME = tmpHome;
  try {
    const langgraph = require('../dist/src/mcp/langgraph') as Record<string, any>;
    const { executeTool } = require('../dist/src/mcp/tool_dispatch') as { executeTool: (tool: string, args: Record<string, unknown>) => Promise<string> };
    const { remediateNode } = require('../dist/src/mcp/langgraph/nodes/remediate') as { remediateNode: (opts: Record<string, unknown>) => Promise<Record<string, unknown>> };
    const { runDelegatedSliceViaSpecialistGraph } = require('../dist/src/mcp/langgraph/agent_graphs') as {
      runDelegatedSliceViaSpecialistGraph: (opts: Record<string, unknown>) => Promise<Record<string, any>>;
    };
    const { getDb } = require('../dist/src/db') as { getDb: () => { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] }; close: () => void } };

    console.log('=== 1. Verify all 9 agents have dedicated LangGraph workflows ===');
    assert.deepStrictEqual(
      [...langgraph.ALL_AGENT_GRAPH_IDS].sort(),
      ['akatsuki', 'anbu', 'chunin', 'genin', 'jonin', 'kage', 'sannin', 'tokubetsu_jonin', 'yamanaka']
    );

    const specialists = ['kage', 'akatsuki', 'anbu', 'jonin', 'genin', 'chunin', 'tokubetsu_jonin', 'yamanaka'] as const;
    for (const agent of specialists) {
      const spec = langgraph.AGENT_GRAPH_SPECS[agent];
      const runRes = await langgraph.runSpecialistAgentGraphAsync(agent, {
        task: `Execute ${agent} workflow verification`,
        projectPath: tmpProj,
        taskDir: path.join(tmpHome, 'tasks', `task_${agent}`),
        taskId: `slice_${agent}`,
        parentThreadId: 'parent-lg-test'
      }, async (a: string, opts: Record<string, unknown>) => JSON.stringify({
        status: 'ready',
        agent: a,
        task_echo: opts.task
      }));
      assert.ok(runRes, `${agent} must execute via its specialist LangGraph`);
      assert.strictEqual(runRes!.graphName, spec.graphName);
      assert.strictEqual(runRes!.threadId, `parent-lg-test:${agent}:slice_${agent}`);
      assert.deepStrictEqual(runRes!.nodesVisited, [spec.intakeNode, spec.domainNode, spec.gateNode, spec.finalizeNode]);
      const parsed = JSON.parse(runRes!.rawOutput) as Record<string, any>;
      assert.strictEqual(parsed.langgraph?.graph_name, spec.graphName);
      assert.strictEqual(parsed.langgraph?.parent_thread_id, 'parent-lg-test');
      assert.strictEqual(parsed.langgraph?.checkpoint_persisted, true);
    }
    console.log('  ✓ All 8 specialists + Sannin (9 total) run distinct SQLite-checkpointed LangGraphs');

    console.log('=== 2. Verify SQLite checkpoints + report_from_agent state update ===');
    const conn = getDb();
    try {
      const cpRows = conn.prepare("SELECT thread_id FROM lg_checkpoints WHERE thread_id LIKE 'parent-lg-test:%'").all() as Array<{ thread_id: string }>;
      assert.ok(cpRows.length >= 8, `Expected >=8 specialist checkpoints in ${dbPath}, found ${cpRows.length}`);
    } finally {
      conn.close();
    }

    const updatedReport = await langgraph.recordAgentGraphReport({
      agentName: 'akatsuki',
      parentThreadId: 'parent-lg-test',
      taskId: 'slice_akatsuki',
      verdict: 'completed',
      summary: 'Verified zero exposed high/critical CVEs.',
      verified: true
    });
    assert.strictEqual(updatedReport, true, 'recordAgentGraphReport must persist child verdict into specialist checkpoint');
    console.log('  ✓ Child checkpoints & report verdict persistence verified');

    console.log('=== 3. Verify MCP tool_dispatch routes specialist calls through LangGraph ===');
    const akatsukiMcpRaw = await executeTool('akatsuki', {
      task: 'Run authorized recon on https://example.com',
      project_path: tmpProj,
      task_id: 'mcp_ak_1'
    });
    const akatsukiMcp = JSON.parse(akatsukiMcpRaw) as Record<string, any>;
    assert.strictEqual(akatsukiMcp.langgraph?.graph_name, 'konoha_akatsuki_graph');
    assert.strictEqual(akatsukiMcp.langgraph?.checkpoint_persisted, true);

    const yamanakaMcpRaw = await executeTool('yamanaka', {
      task: 'Create a low-poly lantern',
      preset: 'product_shot',
      project_path: tmpProj,
      task_id: 'mcp_ym_1'
    });
    const yamanakaMcp = JSON.parse(yamanakaMcpRaw) as Record<string, any>;
    assert.strictEqual(yamanakaMcp.langgraph?.graph_name, 'konoha_yamanaka_graph');
    const badPreset = JSON.parse(await executeTool('yamanaka', {
      task: 'Bad preset test',
      preset: 'invalid_preset_xyz',
      project_path: tmpProj,
      task_id: 'mcp_ym_err'
    })) as Record<string, any>;
    assert.ok(typeof badPreset.error === 'string' && badPreset.error.includes('Unknown Yamanaka preset'));
    console.log('  ✓ MCP tool_dispatch invokes per-agent LangGraph for akatsuki & yamanaka');

    console.log('=== 4. Verify delegated slice helper + remediateNode agent preservation ===');
    const delegated = await runDelegatedSliceViaSpecialistGraph({
      targetAgent: 'tokubetsu_jonin',
      task: { id: 'task_pdf', task: 'Create security PDF report' },
      projectPath: tmpProj,
      taskDir: path.join(tmpHome, 'tasks', 'task_delegated'),
      spawnClient: 'claudecode',
      parentThreadId: 'sannin-parent-1',
      status: { flow_hash: 'fh123', session_id: 'sess-1' },
      runner: async (a) => JSON.stringify({ status: 'ready', agent: a })
    });
    assert.strictEqual(delegated.langgraph?.graph_name, 'konoha_tokubetsu_jonin_graph');
    assert.strictEqual(delegated.langgraph?.thread_id, 'sannin-parent-1:tokubetsu_jonin:task_pdf');

    const remTaskDir = path.join(tmpHome, 'tasks', 'task_remediate_preserves');
    fs.mkdirSync(remTaskDir, { recursive: true });
    fs.writeFileSync(path.join(remTaskDir, 'status.json'), JSON.stringify({
      task_id: 'task_remediate_preserves',
      phase: 'review',
      assigned_agent: 'kage',
      selected_agent: 'akatsuki',
      slop_cycles: 0,
      tasks: [{ id: 'task_1', agent: 'akatsuki', status: 'pending', needs_remediation: true }]
    }));
    const remRes = await remediateNode({ taskDir: remTaskDir, threadId: 'rem-test-1' });
    assert.strictEqual((remRes.status as Record<string, any>).assigned_agent, 'akatsuki', 'remediateNode must preserve specialist agent instead of hardcoding anbu');
    console.log('  ✓ Delegated slice LangGraph & remediateNode specialist preservation verified');

    console.log('=== 5. Verify specialist graph checkpointer handles close on DB_PATH switch ===');
    const dbMod = require('../dist/src/db') as { DB_PATH: string; closePooledConnections?: (p?: string | null) => void };
    const prevDbPath = dbMod.DB_PATH;
    const isolatedDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-lg-close-'));
    const isolatedDbPath = path.join(isolatedDbDir, 'isolated.db');
    try {
      dbMod.DB_PATH = isolatedDbPath;
      const isolatedRes = await langgraph.runSpecialistAgentGraphAsync('anbu', {
        task: 'Verify checkpointer handle release',
        projectPath: tmpProj,
        taskDir: path.join(tmpHome, 'tasks', 'task_close_check'),
        taskId: 'slice_close',
        parentThreadId: 'parent-close-test'
      });
      assert.ok(isolatedRes, 'runSpecialistAgentGraphAsync must succeed without explicit runner');

      const { sanninWorkflowInit } = require('../dist/src/mcp/workflow') as {
        sanninWorkflowInit: (dir: string, opts: Record<string, unknown>) => Promise<Record<string, any>>;
      };
      const reopenTaskDir = path.join(tmpHome, 'tasks', 'task_sannin_reopen');
      const gateRun = await sanninWorkflowInit(reopenTaskDir, {
        prompt: 'Implement API health endpoint and verify checkpointer reopen',
        projectPath: tmpProj,
        threadId: 'sannin-reopen-check',
        intent: 'full_sdlc',
        client: 'antigravity'
      });
      assert.strictEqual(gateRun.hitlPending, true, 'initial sanninWorkflowInit must pause at Gate 1');

      dbMod.closePooledConnections?.(isolatedDbPath);

      const reopenedRun = await sanninWorkflowInit(reopenTaskDir, {
        threadId: 'sannin-reopen-check',
        choice: '1. Compact and approve'
      });
      assert.ok(
        reopenedRun.status !== 'error' && !String(reopenedRun.error || '').includes('database is not open'),
        `sanninWorkflowInit after closePooledConnections must reopen cleanly, got: ${JSON.stringify(reopenedRun)}`
      );
      assert.strictEqual(reopenedRun.error, null, 'resumed sanninWorkflowInit must not fail after closePooledConnections');
      assert.strictEqual(reopenedRun.hitlPending, false, 'resumed sanninWorkflowInit must clear Gate 1 after closePooledConnections');
      assert.strictEqual(
        reopenedRun.prompt,
        'Implement API health endpoint and verify checkpointer reopen',
        'resumed sanninWorkflowInit must reload checkpointed prompt from reopened SQLite checkpointer'
      );
      assert.strictEqual(reopenedRun.turnIndex, 2, 'resumed sanninWorkflowInit must increment turnIndex');
      assert.strictEqual(reopenedRun.status, 'ready', 'resumed sanninWorkflowInit must advance to ready');
    } finally {
      dbMod.DB_PATH = prevDbPath;
      dbMod.closePooledConnections?.(isolatedDbPath);
      rmSyncWithRetry(isolatedDbDir, { recursive: true, force: true, maxRetries: 20, retryDelayMs: 100 });
    }
    console.log('  ✓ Cached specialist graph checkpointer handles close cleanly on DB_PATH switch');

    console.log('\nAll test_agent_langgraph_workflows assertions passed cleanly!');
  } finally {
    if (prevHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevHome;
    rmSyncWithRetry(tmpProj, { recursive: true, force: true });
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('test_agent_langgraph_workflows failed:', err);
  process.exit(1);
});
