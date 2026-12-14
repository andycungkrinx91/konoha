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

    console.log('=== 6. Verify @langchain/core RunnableSequence inside specialist graphs & Planner Phase fixes ===');
    const chainCheck = await langgraph.runSpecialistAgentGraphAsync(
      'tokubetsu-jonin',
      {
        task: 'Verify LangChain runnable execution inside Tokubetsu Jonin graph',
        projectPath: tmpProj,
        taskDir: path.join(tmpHome, 'tasks', 'task_lc_check'),
        taskId: 'slice_lc',
        parentThreadId: 'parent-lc-1'
      },
      async (agentName: string) => JSON.stringify({ status: 'ready', agent: agentName, summary: 'chain ok' })
    );
    assert.ok(chainCheck?.parsedOutput?.langchain, 'specialist graph output must carry @langchain/core telemetry');
    assert.strictEqual((chainCheck!.parsedOutput!.langchain as Record<string, unknown>).engine, '@langchain/core');
    assert.strictEqual((chainCheck!.parsedOutput!.langchain as Record<string, unknown>).runnable, 'RunnableSequence');
    assert.deepStrictEqual(
      (chainCheck!.parsedOutput!.langchain as Record<string, unknown>).stages,
      ['intake_normalize', 'specialist_execute', 'gate_verify']
    );

    const { ensureCompiledGate1Plan } = require('../dist/src/mcp/gate1_plan_compiler') as {
      ensureCompiledGate1Plan: (status: Record<string, unknown>, dir: string, proj: string, opts?: Record<string, unknown>) => string | null;
    };
    const { detectParallelWorkstreams } = require('../dist/src/mcp/workflow_sannin_routing') as {
      detectParallelWorkstreams: (p: string) => Array<{ agent: string; domain: string; task?: string }>;
    };
    const stalePlanProj = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-stale-plan-'));
    try {
      fs.writeFileSync(
        path.join(stalePlanProj, 'PLAN.md'),
        '# PLAN.md — Unrelated Old Lazy Spawning Task\n\nFix lazy spawning in old release.\n'
      );
      const multiPrompt = '/konoha deep debugging in feature telegram after 2.2.26. fix workflow sannin, tokubetsu-jonin, jonin, chunin, genin, akatsuki, kage, anbu with langgraph and langchain. remove blender from yamanaka and use headless forma 3d with cinematic 2d video. update docs and README.';
      const streams = detectParallelWorkstreams(multiPrompt);
      const streamAgents = streams.map((s) => s.agent);
      for (const expectedAgent of ['anbu', 'jonin', 'tokubetsu-jonin', 'chunin', 'genin', 'akatsuki', 'kage', 'yamanaka']) {
        assert.ok(streamAgents.includes(expectedAgent), `detectParallelWorkstreams must include ${expectedAgent}, got: ${streamAgents.join(', ')}`);
      }
      const planStatus: Record<string, unknown> = {
        prompt: multiPrompt,
        parallel_workstreams: streams
      };
      const compiledPlan = ensureCompiledGate1Plan(planStatus, path.join(tmpHome, 'tasks', 'task_fresh_plan'), stalePlanProj, {
        prompt: multiPrompt
      });
      assert.ok(compiledPlan && !compiledPlan.includes('Unrelated Old Lazy Spawning Task'), 'ensureCompiledGate1Plan must NOT hijack new task with unrelated stale workspace PLAN.md');
      assert.ok(compiledPlan!.toLowerCase().includes('telegram'), 'Compiled PLAN.md must include telegram requirement from prompt');
      assert.ok(compiledPlan!.toLowerCase().includes('forma 3d'), 'Compiled PLAN.md must include Forma 3D requirement from prompt');

      const { workspacePlanMatchesPrompt } = require('../dist/src/mcp/gate1_refinement_router') as {
        workspacePlanMatchesPrompt: (plan: string, prompt: string) => boolean;
      };
      const oldBumpPlan = '# PLAN — v2.2.32 Version Bump, Docs/Diagrams/Assets/Skills Audit & ~/.konoha Sync\n\nUpdate v2.2.31 to 2.2.32 across all client docs and skills.\n';
      const newSpawnBugPrompt = '/konoha wait after we update into v2.2.31 and 2.2.32 the workflow and agent spawn in all client harness not working please fix them all ensure zero bug';
      assert.strictEqual(
        workspacePlanMatchesPrompt(oldBumpPlan, newSpawnBugPrompt),
        false,
        'Version-bump PLAN.md must NOT falsely match an unrelated bug-fix prompt that mentions v2.2.31/2.2.32 and client'
      );

      // Edge-case regressions for 2-token and 1-token prompts (CI run 48744797065)
      const customBodyBothMatchPlan = '# Custom Plan\n\n## Tasks\n- [ ] Patch token expiry bug\n';
      assert.strictEqual(
        workspacePlanMatchesPrompt(customBodyBothMatchPlan, 'Fix token expiry bug'),
        true,
        '2-token prompt where both domain tokens match in plan body must return true even with generic heading'
      );

      const customBodySingleMatchPlan = '# Custom Plan\n\n## Tasks\n- [ ] Rotate token cache key\n';
      assert.strictEqual(
        workspacePlanMatchesPrompt(customBodySingleMatchPlan, 'Fix token expiry bug'),
        false,
        '2-token prompt where only 1 of 2 domain tokens matches in body and not in heading must return false'
      );

      const oneTokenBodyOnlyPlan = '# Custom Plan\n\n## Tasks\n- [ ] Add telemetry collector\n';
      assert.strictEqual(
        workspacePlanMatchesPrompt(oneTokenBodyOnlyPlan, 'Fix telemetry'),
        false,
        '1-token prompt matching only in plan body (not heading) must return false'
      );

      const oneTokenHeadingPlan = '# Telemetry Fix Plan\n\n## Tasks\n- [ ] Repair collector flush\n';
      assert.strictEqual(
        workspacePlanMatchesPrompt(oneTokenHeadingPlan, 'Fix telemetry'),
        true,
        '1-token prompt matching in plan heading must return true'
      );
    } finally {
      rmSyncWithRetry(stalePlanProj, { recursive: true, force: true });
    }
    console.log('  ✓ @langchain/core RunnableSequence & Planner Phase stale-PLAN.md / multi-clause decomposition verified');

    console.log('=== 7. Verify mixed bug-fix + docs precedence, slice-stub replacement, and todoNode decomposition ===');
    const { todoNode } = require('../dist/src/mcp/langgraph/nodes/todo') as {
      todoNode: (state: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
    const mixedGoal = '/konoha fix sannin delegation bug, fix skills choice bug, add konoha vault guide, and sync docs, README, drawio diagrams, and assets';
    const mixedStreams = detectParallelWorkstreams(mixedGoal);
    const mixedTaskDir = path.join(tmpHome, 'tasks', 'task_mixed_precedence');
    fs.mkdirSync(mixedTaskDir, { recursive: true });
    const mixedStatus: Record<string, unknown> = {
      task_id: 'task_mixed_precedence',
      project_path: tmpProj,
      prompt: mixedGoal,
      routed_skills: ['anbu-skill', 'i-have-adhd', 'antislop', 'antislop-code', 'typescript-expert'],
      parallel_workstreams: mixedStreams,
      tasks: [
        { id: 'task_1', agent: 'anbu', task: `${mixedGoal} (backend slice)`, content: `${mixedGoal} (backend slice)`, status: 'pending' },
        { id: 'task_2', agent: 'tokubetsu-jonin', task: `${mixedGoal} (documentation slice)`, content: `${mixedGoal} (documentation slice)`, status: 'pending' }
      ]
    };
    const mixedPlan = ensureCompiledGate1Plan(mixedStatus, mixedTaskDir, tmpProj, { prompt: mixedGoal });
    assert.ok(mixedPlan && mixedPlan.includes('**Lead Specialist:** `@anbu`'), `Mixed bug-fix + docs prompt must select @anbu, got:\n${mixedPlan}`);
    const mixedMatchedLine = mixedPlan!.split('\n').find((l) => l.includes('**Matched Skills:**')) || '';
    assert.strictEqual(mixedMatchedLine.includes('i-have-adhd'), false, 'Gate 1 Matched Skills must exclude i-have-adhd');
    assert.strictEqual(mixedMatchedLine.includes('antislop'), false, 'Gate 1 Matched Skills must exclude antislop*');
    assert.strictEqual(mixedMatchedLine.includes('tokubetsu-jonin-skill'), false, 'Engineering lead Matched Skills must omit tokubetsu-jonin-skill');
    const compiledMixedTasks = mixedStatus.tasks as Array<{ id: string; agent: string; task: string }>;
    assert.ok(Array.isArray(compiledMixedTasks) && compiledMixedTasks.length >= 2, 'Mixed plan must decompose into >= 2 tasks');
    for (const t of compiledMixedTasks) {
      assert.strictEqual(/\(\w+\s+slice\)$/i.test(t.task), false, `Gate 1 must replace (* slice) stubs, got: ${t.task}`);
    }

    // Verify todoNode also replaces legacy multi-task (* slice) stubs from compiled PLAN.md
    const todoTaskDir = path.join(tmpHome, 'tasks', 'task_todo_slice_stub');
    fs.mkdirSync(todoTaskDir, { recursive: true });
    fs.writeFileSync(path.join(todoTaskDir, 'status.json'), JSON.stringify({
      task_id: 'task_todo_slice_stub',
      project_path: tmpProj,
      prompt: mixedGoal,
      plan: mixedPlan,
      tasks: [
        { id: 'task_1', agent: 'anbu', task: `${mixedGoal} (backend slice)`, status: 'pending' },
        { id: 'task_2', agent: 'tokubetsu-jonin', task: `${mixedGoal} (documentation slice)`, status: 'pending' }
      ]
    }));
    const todoOut = await todoNode({ taskDir: todoTaskDir, projectPath: tmpProj, prompt: mixedGoal, threadId: 'todo-slice-stub-1' });
    const todoList = ((todoOut.status as Record<string, unknown>)?.tasks || todoOut.todos || []) as Array<{ task?: string; content?: string }>;
    assert.ok(Array.isArray(todoList) && todoList.length >= 2, 'todoNode must emit decomposed tasks');
    for (const item of todoList) {
      const text = String(item.task || item.content || '');
      assert.strictEqual(/\(\w+\s+slice\)$/i.test(text), false, `todoNode must not freeze (* slice) stub: ${text}`);
    }
    console.log('  ✓ Mixed bug-fix + docs lead precedence, slice-stub replacement, and todoNode decomposition verified');

    console.log('=== 8. Verify Gap 2 SDLC remediation_count persistence, circuit_open DB state, and legacy migration ===');
    const sdlcManager = require('../dist/src/workflow/kage-reviewer/sdlc_manager') as {
      createTask: (data: Record<string, unknown>, dbPath?: string | null) => Record<string, any> | null;
      getTask: (id: string, dbPath?: string | null) => Record<string, any> | null;
    };
    const kernelDbMod = require('@konoha/kernel');
    const gap2TaskId = 'task_gap2_remediation_bound';
    const gap2TaskDir = path.join(tmpHome, 'tasks', gap2TaskId);
    fs.mkdirSync(gap2TaskDir, { recursive: true });
    sdlcManager.createTask({ id: gap2TaskId, description: 'Gap 2 remediation bound task', status: 'in_progress', project_path: tmpProj });

    fs.writeFileSync(path.join(gap2TaskDir, 'status.json'), JSON.stringify({
      task_id: gap2TaskId,
      project_path: tmpProj,
      slop_cycles: 1,
      tasks: [{ id: 't1', agent: 'anbu', task: 'Fix lint', status: 'pending' }]
    }));
    const remCycle2 = await remediateNode({ taskDir: gap2TaskDir, threadId: 'gap2-thread-1' });
    assert.strictEqual(remCycle2.remediationCount, 2);
    const activeRecord = sdlcManager.getTask(gap2TaskId);
    assert.ok(activeRecord, 'Existing sdlc_tasks row must remain readable after remediateNode');
    assert.strictEqual(activeRecord!.status, 'remediating');
    assert.strictEqual(activeRecord!.remediation_count, 2);

    fs.writeFileSync(path.join(gap2TaskDir, 'status.json'), JSON.stringify({
      task_id: gap2TaskId,
      project_path: tmpProj,
      slop_cycles: 6,
      tasks: [{ id: 't1', agent: 'anbu', task: 'Fix lint', status: 'pending' }]
    }));
    const remTrip = await remediateNode({ taskDir: gap2TaskDir, threadId: 'gap2-thread-1' });
    assert.strictEqual(remTrip.circuitOpen, true);
    assert.strictEqual(remTrip.remediationCount, 7);
    const trippedRecord = sdlcManager.getTask(gap2TaskId);
    assert.strictEqual(trippedRecord!.status, 'circuit_open');
    assert.strictEqual(trippedRecord!.remediation_count, 7);
    assert.strictEqual(trippedRecord!.evidence.circuit_breaker_tripped, true);

    // Verify SQLite ALTER TABLE migration adds remediation_count and persists across DB reopen
    const legDbPath = path.join(tmpHome, 'legacy_gap2_reopen.db');
    const SqliteDb = kernelDbMod.SqliteDatabase;
    const legConn = new SqliteDb(legDbPath);
    legConn.exec(`
      CREATE TABLE sdlc_tasks (
        id TEXT PRIMARY KEY, description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
        dor_result TEXT DEFAULT '{}', review_mode TEXT DEFAULT 'self', evidence TEXT DEFAULT '{}',
        slop_result TEXT DEFAULT '{}', slop_cycles INTEGER DEFAULT 0, project_path TEXT DEFAULT '',
        session_id TEXT DEFAULT '', client TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);
    kernelDbMod.dbSchemaFacade.setupSchema(legConn);
    legConn.close();
    sdlcManager.createTask({ id: 'migrated_task', description: 'Migrated task', status: 'remediating', remediation_count: 3 }, legDbPath);
    const reopened = sdlcManager.getTask('migrated_task', legDbPath);
    assert.strictEqual(reopened!.remediation_count, 3);
    console.log('  ✓ Gap 2 remediation_count, circuit_open persistence, and SQLite migration/reopen verified');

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
