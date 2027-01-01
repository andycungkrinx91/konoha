#!/usr/bin/env node
'use strict';

/**
 * scripts/measure_realistic_tasks.ts
 * Pure Node.js measurement of realistic multi-task structured workflow footprints.
 * Drives the active LangGraph / `report_from_agent` / `contract.jsonl` / `status.json`
 * contract (zero retired markdown IPC files) and counts tokens with cl100k_base tiktoken.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const server = require('../dist/src/server');
const { countTiktoken } = require('../dist/src/token_sampler');

const dataFile = path.join(__dirname, 'tasks_data.json');
const { tasks: realisticTasks, gate_block: gateBlock } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));

const STRUCTURED_ARTIFACTS = [
  'status.json',
  'contract.jsonl',
  'research_results.json',
  'kage_review.json'
] as const;

function activeDispatchId(tdir: string): string {
  const status = JSON.parse(fs.readFileSync(path.join(tdir, 'status.json'), 'utf8'));
  return String((status.current_dispatch && status.current_dispatch.id) || '');
}

function runStructuredWorkflowTask(taskData: Record<string, any>, tdir: string): void {
  const prevHitl = process.env.KONOHA_HITL_MODE;
  process.env.KONOHA_HITL_MODE = 'disabled';
  try {
    // Step 1: Seed active task-status projection (status.json) with structured prompt
    fs.writeFileSync(path.join(tdir, 'status.json'), JSON.stringify({
      schema_version: 2,
      phase: 'route',
      prompt: taskData.prompt
    }, null, 2), 'utf8');
    server.runMcpWorkflow(tdir);

    // Step 2: Explore phase via structured report_from_agent (no findings.md / result.md)
    server.reportFromAgent('genin', taskData.findings, 'completed', null, null, null, null, tdir, activeDispatchId(tdir), ['explore traced target files, exit 0']);
    server.runMcpWorkflow(tdir);

    // Step 3: Plan phase via structured report_from_agent (no lowercase plan.md)
    const planText = taskData.plan || '- [anbu]: Execute task implementation\n';
    server.reportFromAgent('kage', planText, 'completed', null, null, null, null, tdir, activeDispatchId(tdir), ['plan compiled, exit 0']);
    const afterPlan = JSON.parse(server.runMcpWorkflow(tdir));

    // Step 4: Optional research phase if plan requested research
    let execRes = afterPlan;
    if (afterPlan.phase === 'research') {
      fs.writeFileSync(path.join(tdir, 'research_results.json'), JSON.stringify({ synthesis: taskData.research }), 'utf8');
      server.reportFromAgent('chunin', taskData.research, 'completed', null, null, null, null, tdir, activeDispatchId(tdir), ['research verified, exit 0']);
      server.runMcpWorkflow(tdir);
      server.reportFromAgent('kage', '- [anbu]: Execute task implementation\n', 'completed', null, null, null, null, tdir, activeDispatchId(tdir), ['plan finalized, exit 0']);
      execRes = JSON.parse(server.runMcpWorkflow(tdir));
    }

    if (execRes.phase === 'plan_approval') {
      execRes = JSON.parse(server.runMcpWorkflow(tdir, { choice: '1. Compact and approve' }));
    }

    // Step 5: Execute phase via structured report_from_agent
    let guard = 0;
    while (execRes.phase === 'execute' && guard < 5) {
      guard += 1;
      const agent = execRes.agent || 'anbu';
      server.reportFromAgent(agent, taskData.exec_result, 'completed', null, null, null, null, tdir, activeDispatchId(tdir), ['build and tests exited 0']);
      execRes = JSON.parse(server.runMcpWorkflow(tdir));
    }

    // Step 6: Document phase via structured report_from_agent
    if (execRes.phase === 'document') {
      server.reportFromAgent('tokubetsu-jonin', taskData.docs, 'completed', null, null, null, null, tdir, activeDispatchId(tdir), ['docs updated, exit 0']);
      execRes = JSON.parse(server.runMcpWorkflow(tdir));
    }

    // Step 7: Review & synthesize via structured kage_review.json + report_from_agent
    if (execRes.phase === 'review') {
      fs.writeFileSync(path.join(tdir, 'kage_review.json'), JSON.stringify(taskData.review), 'utf8');
      server.reportFromAgent('kage', 'Kage approved delivery.', 'completed', null, null, null, null, tdir, activeDispatchId(tdir), ['review passed, exit 0']);
      server.runMcpWorkflow(tdir);
      server.runMcpWorkflow(tdir, { choice: '1. Compact and approve' });
    }
  } finally {
    if (prevHitl === undefined) delete process.env.KONOHA_HITL_MODE;
    else process.env.KONOHA_HITL_MODE = prevHitl;
  }
}

function measureStructuredArtifacts(tdir: string): Record<string, number> {
  const taskMetrics: Record<string, number> = {};
  let total = 0;
  for (const fname of STRUCTURED_ARTIFACTS) {
    const fpath = path.join(tdir, fname);
    const content = fs.existsSync(fpath) ? fs.readFileSync(fpath, 'utf8') : '';
    const toks = countTiktoken(content);
    taskMetrics[fname] = toks;
    total += toks;
  }
  taskMetrics.total = total;
  return taskMetrics;
}

function measureSingleTask(t: Record<string, any>) {
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), `real_opt_${t.id}_`));
  try {
    runStructuredWorkflowTask(t, tdir);
    const taskMetrics = measureStructuredArtifacts(tdir);

    const firstLinePlan = String(t.plan || '').trim().split('\n')[0];
    const unoptReport = [
      '# Final Report',
      '',
      gateBlock,
      '## Task',
      t.prompt,
      '',
      '## Exploration Findings',
      t.findings,
      '',
      '## Implementation Plan',
      t.plan,
      '',
      '## Research',
      t.research,
      '',
      '## Documentation',
      t.docs,
      '',
      '## Executor Results',
      '',
      `- **task-1 / executor**: ${firstLinePlan}`,
      '',
      `Result: ${t.exec_result}`,
      ''
    ].join('\n');

    const unoptRepToks = countTiktoken(unoptReport);
    const unoptMetrics: Record<string, number> = { ...taskMetrics, inline_report_baseline: unoptRepToks };
    unoptMetrics.total = STRUCTURED_ARTIFACTS.reduce((acc, f) => acc + (taskMetrics[f] || 0), 0) + unoptRepToks;
    return { opt: taskMetrics, unopt: unoptMetrics };
  } finally {
    try {
      fs.rmSync(tdir, { recursive: true, force: true });
    } catch (_) { /* ignore */ }
  }
}

function measureRealisticTasks() {
  const resultsOpt: Record<string, unknown> = {};
  const resultsUnopt: Record<string, unknown> = {};

  for (const t of realisticTasks) {
    const { opt, unopt } = measureSingleTask(t);
    resultsOpt[t.id] = opt;
    resultsUnopt[t.id] = unopt;
  }

  return { contract: 'structured_langgraph_v2', optimized: resultsOpt, unoptimized: resultsUnopt };
}

if (require.main === module) {
  const output = measureRealisticTasks();
  console.log(JSON.stringify(output, null, 2));
}

module.exports = { measureRealisticTasks };
