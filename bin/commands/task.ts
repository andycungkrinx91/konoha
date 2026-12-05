
/**
 * bin/commands/task.js — SDLC Governance Tasks, Readiness Gates & Audit Persistence.
 */

import { messageOf } from '../lib/cli_types.js';

/** One governance task row as printed by `task list`. */
interface TaskRow {
  id: string;
  description?: string;
  status?: string;
  ready?: boolean;
  dor_result?: Record<string, unknown> | null;
  evidence?: Record<string, unknown> | null;
  slop_result?: Record<string, unknown> | null;
  [key: string]: unknown;
}
/**
 * The SDLC manager surface these handlers call, with the real signatures (the
 * optional `dbPath` is why every call site passes two arguments).
 */
interface SdlcManagerLike {
  listTasks: (options: Record<string, unknown>, dbPath?: string) => TaskRow[];
  getTask: (id: string, dbPath?: string) => TaskRow | null;
  deleteTask: (id: string, dbPath?: string) => boolean;
  deleteTasks: (options: Record<string, unknown>, dbPath?: string) => Record<string, unknown>;
  auditTaskSlop?: (id: string) => Record<string, unknown>;
}


const { DB_PATH } = require("../lib/paths");
const { removedSynonymMessage } = require("../lib/canonical_synonyms");
const { toDisplayStatus } = require("../../src/mcp/gate_status");
const {
  C,
  log,
  info,
  error,
  success,
  header,
  chidoriTransition
} = require("../lib/format");




function cmdTaskHelp() {
  log(`
${C.cyan}konoha task${C.reset} — Native Medium-Weight SDLC governance tasks, readiness gates, and audits

${C.bold}USAGE${C.reset}
  konoha task <subcommand> [options]

${C.bold}SUBCOMMANDS${C.reset}
  ${C.cyan}list [--status <s>] [--limit <n>]${C.reset}  📋 List SDLC tasks with status, DoR flags, and review mode.
  ${C.cyan}show <id>${C.reset}                         🔍 Inspect task details, plan/brief/todo summary, DoR, and evidence.
  ${C.cyan}plan <id>${C.reset}                         🗺️  View the full action plan and artifact path for a task.
  ${C.cyan}brief <id>${C.reset}                        🧭 View the synthesized execution brief and validation criteria.
  ${C.cyan}todo <id>${C.reset}                         ✅ View workflow TODO slices, agent owners, and statuses.
  ${C.cyan}slop <id>${C.reset}                         🛡️ View authoritative anti-slop Delivery Gate findings and cycles.
  ${C.cyan}delete <id> [--all] [--status <s>]${C.reset} 🗑️ Delete specific task or bulk delete tasks by status.
  ${C.cyan}clear [--status <s>] [--project <p>]${C.reset}🧹 Clear tasks from database to prevent stale task hallucination.

${C.bold}EXAMPLES${C.reset}
  ${C.dim}1. List recent tasks:${C.reset}
     konoha task list

  ${C.dim}2. Show task details and persisted evidence:${C.reset}
     konoha task show task_123

  ${C.dim}3. Inspect plan, brief, and todo slices:${C.reset}
     konoha task plan task_123
     konoha task brief task_123
     konoha task todo task_123

  ${C.dim}4. Inspect anti-slop audit report and findings:${C.reset}
     konoha task slop task_123

  ${C.dim}5. Delete or clear tasks:${C.reset}
     konoha task delete task_123
     konoha task clear
`);
}

interface TaskFilterFlags {
  allFlag: boolean;
  statusFilter: string | null;
  projectFilter: string | null;
  targetId: string | null;
}

function parseTaskFilterFlags(args: string[]): TaskFilterFlags {
  let allFlag = false;
  let statusFilter: string | null = null;
  let projectFilter: string | null = null;
  let targetId: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--all') {
      allFlag = true;
    } else if (arg === '--status' && args[i + 1]) {
      statusFilter = args[i + 1];
      i++;
    } else if (arg === '--project' && args[i + 1]) {
      projectFilter = args[i + 1];
      i++;
    } else if (!arg.startsWith('-') && !targetId) {
      targetId = arg;
    }
  }

  return { allFlag, statusFilter, projectFilter, targetId };
}

function resolveTaskOrExit(sdlcManager: SdlcManagerLike, id: string, cmdName: string) {
  if (!id) {
    error(`Usage: konoha task ${cmdName} <id>`);
    process.exitCode = 1;
    return null;
  }
  const task = sdlcManager.getTask(id, DB_PATH);
  if (!task) {
    error(`Task not found: ${id}`);
    process.exitCode = 1;
    return null;
  }
  return task;
}

function handleTaskList(sdlcManager: SdlcManagerLike, subArgs: string[]): void {
  let statusFilter = null;
  let limit = 50;
  let allProjects = false;
  for (let i = 0; i < subArgs.length; i++) {
    if (subArgs[i] === '--status' && subArgs[i + 1]) {
      statusFilter = subArgs[++i];
    } else if (subArgs[i] === '--limit' && subArgs[i + 1]) {
      limit = parseInt(subArgs[++i], 10) || 50;
    } else if (subArgs[i] === '--all' || subArgs[i] === '--all-projects') {
      allProjects = true;
    }
  }
  try {
    const projPath = allProjects ? null : process.cwd();
    const tasks = sdlcManager.listTasks({ projectPath: projPath, status: statusFilter, limit }, DB_PATH);
    header('📋 SDLC Governance Tasks (sdlc_tasks)');
    if (!tasks || tasks.length === 0) {
      log(`  ${C.dim}No SDLC tasks recorded yet.${C.reset}\n`);
      return;
    }
    tasks.forEach((t: TaskRow, idx: number) => {
      const dorStatus = t.dor_result && t.dor_result.ready === true ? `${C.green}ready${C.reset}` : `${C.yellow}advisory-flagged${C.reset}`;
      log(`  ${C.cyan}${idx + 1}.${C.reset} ${C.bold}${t.id}${C.reset} ${C.yellow}[${toDisplayStatus(t.status)}]${C.reset} ${C.dim}(Review: ${t.review_mode})${C.reset}`);
      const description = String(t.description ?? '');
      log(`     ${C.dim}Desc:${C.reset} ${description.substring(0, 80)}${description.length > 80 ? '...' : ''}`);
      log(`     ${C.dim}DoR:${C.reset} ${dorStatus} | ${C.dim}Slop Cycles:${C.reset} ${t.slop_cycles || 0}`);
      log('');
    });
    success(`Total: ${tasks.length} task(s).`);
  } catch (e) {
    error(`Failed to list tasks: ${messageOf(e)}`);
    process.exitCode = 1;
  }
}

function printTaskDoR(dor: Record<string, unknown> | null | undefined): void {
  if (!dor || Object.keys(dor).length === 0) return;
  log(`  ${C.bold}Definition-of-Readiness (DoR):${C.reset}`);
  log(`    Ready: ${dor.ready ? C.green + 'true' + C.reset : C.red + 'false' + C.reset} (Confidence: ${dor.confidence})`);
  if (Array.isArray(dor.missing) && dor.missing.length > 0) {
    log(`    Missing items:`);
    (Array.isArray(dor.missing) ? dor.missing : []).forEach((m: string) => log(`      - ${m}`));
  }
  log('');
}

function printTaskEvidence(ev: Record<string, unknown> | null | undefined): void {
  if (!ev || Object.keys(ev).length === 0) return;
  log(`  ${C.bold}Validation Evidence:${C.reset}`);
  log(`    Verified: ${ev.verified ? C.green + 'true' + C.reset : C.red + 'false' + C.reset}`);
  if (ev.verification_reason) log(`    Reason:   ${ev.verification_reason}`);
  if (Array.isArray(ev.validation) && ev.validation.length > 0) {
    log(`    Entries:`);
    (Array.isArray(ev.validation) ? ev.validation : []).forEach((v: string) => log(`      - ${v}`));
  }
  log('');
}

function printTaskSlopResult(slop: Record<string, unknown> | null | undefined): void {
  if (!slop || Object.keys(slop).length === 0) return;
  log(`  ${C.bold}Anti-Slop Delivery Gate Result:${C.reset}`);
  log(`    Pass: ${slop.pass ? C.green + 'PASS' + C.reset : C.red + 'FAIL' + C.reset}`);
  if (slop.scanned_at) log(`    Scanned At: ${slop.scanned_at}`);
  if (Array.isArray(slop.findings) && slop.findings.length > 0) {
    log(`    Findings:`);
    (Array.isArray(slop.findings) ? slop.findings : []).forEach((f: { rule?: string; description?: string } | string) => log(`      - [${(typeof f === 'object' && f.rule) || 'R-SLOP'}] ${(typeof f === 'object' && f.description) || f}`));
  }
  log('');
}

interface TaskWorkflowSnapshot {
  phase: string;
  plan: string | null;
  plan_path: string | null;
  brief: Record<string, unknown> | null;
  tasks: Array<Record<string, unknown>>;
}

function _loadTaskWorkflowSnapshot(task: TaskRow): TaskWorkflowSnapshot {
  const fs = require('fs');
  const path = require('path');
  const { loadWorkflowStatus } = require('../../src/mcp/workflow_common');
  const { readPlanArtifact, PLAN_ARTIFACT_NAME } = require('../../src/mcp/gate_payload');
  const ev = task.evidence && typeof task.evidence === 'object' ? task.evidence : {};
  const candidates = [ev.task_dir, task.project_path].filter(
    (v): v is string => typeof v === 'string' && v.trim() !== ''
  );

  let taskDir: string | null = null;
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'status.json')) || fs.existsSync(path.join(dir, PLAN_ARTIFACT_NAME))) {
        taskDir = dir;
        break;
      }
    } catch { /* ignore inaccessible dirs */ }
  }

  const status = taskDir ? (loadWorkflowStatus(taskDir) || {}) : {};
  const artifactPlan = taskDir ? String(readPlanArtifact(taskDir) || '').trim() : '';
  const statusPlan = typeof status.plan === 'string' && status.plan.trim() ? status.plan.trim() : '';
  const evPlan = typeof ev.plan === 'string' && ev.plan.trim() ? ev.plan.trim() : '';
  const plan = artifactPlan || statusPlan || evPlan || null;
  const planPath = taskDir && fs.existsSync(path.join(taskDir, PLAN_ARTIFACT_NAME))
    ? path.join(taskDir, PLAN_ARTIFACT_NAME)
    : (typeof ev.plan_path === 'string' ? ev.plan_path : null);
  const brief = (status.brief && typeof status.brief === 'object' ? status.brief : null)
    || (ev.brief && typeof ev.brief === 'object' ? (ev.brief as Record<string, unknown>) : null);
  const tasks = Array.isArray(status.tasks)
    ? (status.tasks as Array<Record<string, unknown>>)
    : (Array.isArray(ev.tasks) ? (ev.tasks as Array<Record<string, unknown>>) : []);
  const phase = (typeof status.phase === 'string' && status.phase) || String(task.status || 'draft');

  return { phase, plan, plan_path: planPath, brief, tasks };
}

function printTaskWorkflowSummary(wf: TaskWorkflowSnapshot): void {
  const doneCount = wf.tasks.filter((t) => t.status === 'completed' || t.status === 'done').length;
  const briefObj = wf.brief && typeof wf.brief.objective === 'string' ? wf.brief.objective : '';
  log(`  ${C.bold}Workflow Visibility:${C.reset}`);
  log(`    Phase: ${wf.phase}`);
  log(`    Plan:  ${wf.plan ? `present (${wf.plan.length} chars${wf.plan_path ? `, ${wf.plan_path}` : ''})` : 'not recorded'}`);
  log(`    Brief: ${briefObj ? briefObj.slice(0, 120) : 'not generated yet'}`);
  log(`    Todos: ${doneCount}/${wf.tasks.length} completed`);
  for (const t of wf.tasks.slice(0, 5)) {
    log(`      - [${String(t.status || 'pending')}] @${String(t.agent || 'worker')} (${String(t.id || 'slice')}): ${String(t.task || t.title || '')}`);
  }
  log('');
}

function handleTaskShow(sdlcManager: SdlcManagerLike, subArgs: string[]): void {
  try {
    const task = resolveTaskOrExit(sdlcManager, subArgs[0], 'show');
    if (!task) return;
    const wf = _loadTaskWorkflowSnapshot(task);
    header(`📋 SDLC Task: ${task.id}`);
    log(`  ${C.bold}Status:${C.reset}        ${C.yellow}${String(task.status ?? '').toUpperCase()}${C.reset}`);
    log(`  ${C.bold}Description:${C.reset}   ${task.description}`);
    log(`  ${C.bold}Review Mode:${C.reset}   ${task.review_mode}`);
    log(`  ${C.bold}Slop Cycles:${C.reset}   ${task.slop_cycles || 0}`);
    log(`  ${C.bold}Project Path:${C.reset}  ${task.project_path || 'N/A'}`);
    log(`  ${C.bold}Created At:${C.reset}    ${task.created_at}`);
    log(`  ${C.bold}Updated At:${C.reset}    ${task.updated_at}`);
    log('');
    printTaskWorkflowSummary(wf);
    printTaskDoR(task.dor_result);
    printTaskEvidence(task.evidence);
    printTaskSlopResult(task.slop_result);
  } catch (e) {
    error(`Failed to show task: ${messageOf(e)}`);
    process.exitCode = 1;
  }
}

function handleTaskPlan(sdlcManager: SdlcManagerLike, subArgs: string[]): void {
  try {
    const task = resolveTaskOrExit(sdlcManager, subArgs[0], 'plan');
    if (!task) return;
    const wf = _loadTaskWorkflowSnapshot(task);
    header(`🗺️ Task Plan: ${task.id}`);
    log(`  ${C.bold}Phase:${C.reset}     ${wf.phase}`);
    if (wf.plan_path) log(`  ${C.bold}Artifact:${C.reset}  ${wf.plan_path}`);
    log('');
    if (!wf.plan) {
      info('No action plan recorded for this task yet.');
      return;
    }
    log(wf.plan);
    log('');
  } catch (e) {
    error(`Failed to read task plan: ${messageOf(e)}`);
    process.exitCode = 1;
  }
}

function handleTaskBrief(sdlcManager: SdlcManagerLike, subArgs: string[]): void {
  try {
    const task = resolveTaskOrExit(sdlcManager, subArgs[0], 'brief');
    if (!task) return;
    const wf = _loadTaskWorkflowSnapshot(task);
    header(`🧭 Task Brief: ${task.id}`);
    log(`  ${C.bold}Phase:${C.reset} ${wf.phase}`);
    if (!wf.brief) {
      info('No execution brief generated for this task yet.');
      return;
    }
    log(`  ${C.bold}Objective:${C.reset}   ${String(wf.brief.objective || 'N/A')}`);
    log(`  ${C.bold}Validation:${C.reset}  ${String(wf.brief.validation_criteria || 'N/A')}`);
    if (wf.brief.plan_reference) log(`  ${C.bold}Plan Ref:${C.reset}    ${String(wf.brief.plan_reference)}`);
    if (wf.brief.created_at) log(`  ${C.bold}Created At:${C.reset}  ${String(wf.brief.created_at)}`);
    log('');
  } catch (e) {
    error(`Failed to read task brief: ${messageOf(e)}`);
    process.exitCode = 1;
  }
}

function handleTaskTodo(sdlcManager: SdlcManagerLike, subArgs: string[]): void {
  try {
    const task = resolveTaskOrExit(sdlcManager, subArgs[0], 'todo');
    if (!task) return;
    const wf = _loadTaskWorkflowSnapshot(task);
    const done = wf.tasks.filter((t) => t.status === 'completed' || t.status === 'done').length;
    header(`✅ Task Todos: ${task.id} (${done}/${wf.tasks.length} completed)`);
    if (wf.tasks.length === 0) {
      info('No TODO slices recorded for this task yet.');
      return;
    }
    for (const item of wf.tasks) {
      log(`  - [${String(item.status || 'pending')}] @${String(item.agent || 'worker')} ${String(item.id || 'slice')} — ${String(item.task || item.title || '')}`);
    }
    log('');
  } catch (e) {
    error(`Failed to read task todos: ${messageOf(e)}`);
    process.exitCode = 1;
  }
}

function handleTaskSlop(sdlcManager: SdlcManagerLike, subArgs: string[]): void {
  try {
    const task = resolveTaskOrExit(sdlcManager, subArgs[0], 'slop');
    if (!task) return;
    header(`🛡️ Anti-Slop Audit for Task: ${task.id}`);
    const slop = task.slop_result || {};
    const pass = slop.pass === true;
    log(`  ${C.bold}Authoritative Verdict:${C.reset} ${pass ? C.green + 'PASS (0 findings)' + C.reset : C.red + 'FAIL' + C.reset}`);
    log(`  ${C.bold}Remediation Cycles:${C.reset}    ${task.slop_cycles || 0}`);
    if (slop.scanned_at) log(`  ${C.bold}Scanned At:${C.reset}            ${slop.scanned_at}`);
    log('');

    const findings: Array<{ rule?: string; description?: string } | string> = Array.isArray(slop.findings) ? slop.findings as Array<{ rule?: string; description?: string } | string> : [];
    if (findings.length === 0) {
      success('Zero AI slop findings recorded. Task complies with anti-slop rules R-01..R-38.');
      return;
    }
    log(`  ${C.bold}Delivery Gate Findings (${Array.isArray(findings) ? findings.length : 0}):${C.reset}`);
    findings.forEach((f) => log(`    ${C.red}•${C.reset} [${(typeof f === 'object' && f.rule) || 'R-SLOP'}] ${(typeof f === 'object' && f.description) || f}`));
    log('');
    info(`Run remediation cycle or delegate to Anbu to fix flagged violations.`);
  } catch (e) {
    error(`Failed to get slop report for task: ${messageOf(e)}`);
    process.exitCode = 1;
  }
}

function handleTaskDelete(sdlcManager: SdlcManagerLike, subArgs: string[]): void {
  const { allFlag, statusFilter, projectFilter, targetId } = parseTaskFilterFlags(subArgs);
  if (!targetId && !allFlag && !statusFilter && !projectFilter) {
    error('Usage: konoha task delete <id> | konoha task delete --all | konoha task delete --status <status>');
    process.exitCode = 1;
    return;
  }
  try {
    if (targetId) {
      const deleted = sdlcManager.deleteTask(targetId, DB_PATH);
      if (deleted) success(`Task '${targetId}' deleted successfully.`);
      else { error(`Task '${targetId}' not found.`); process.exitCode = 1; }
      return;
    }
    const result = sdlcManager.deleteTasks({ all: allFlag, status: statusFilter, projectPath: projectFilter }, DB_PATH);
    success(`Deleted ${result.deleted} SDLC task(s).`);
  } catch (e) {
    error(`Failed to delete task(s): ${messageOf(e)}`);
    process.exitCode = 1;
  }
}

function handleTaskClear(sdlcManager: SdlcManagerLike, subArgs: string[]): void {
  const { allFlag, statusFilter, projectFilter } = parseTaskFilterFlags(subArgs);
  try {
    const result = sdlcManager.deleteTasks({
      all: allFlag || (!statusFilter && !projectFilter),
      status: statusFilter,
      projectPath: projectFilter
    }, DB_PATH);
    success(`Cleared ${result.deleted} SDLC task(s).`);
  } catch (e) {
    error(`Failed to clear task(s): ${messageOf(e)}`);
    process.exitCode = 1;
  }
}

async function cmdTask(args: string[] = []): Promise<void> {
  await chidoriTransition('task');
  const sub = args[0] || 'list';
  const subArgs = args.slice(1);
  const sdlcManager = require('../../src/workflow/kage-reviewer/sdlc_manager');

  if (sub === 'help' || sub === '--help' || sub === '-h') return cmdTaskHelp();
  if (sub === 'list') return handleTaskList(sdlcManager, subArgs);
  if (sub === 'show') return handleTaskShow(sdlcManager, subArgs);
  if (sub === 'plan') return handleTaskPlan(sdlcManager, subArgs);
  if (sub === 'brief') return handleTaskBrief(sdlcManager, subArgs);
  if (sub === 'todo' || sub === 'todos') return handleTaskTodo(sdlcManager, subArgs);
  if (sub === 'slop') return handleTaskSlop(sdlcManager, subArgs);
  if (sub === 'rm') { error(removedSynonymMessage('task', sub)); process.exitCode = 1; return; }
  if (sub === 'delete') return handleTaskDelete(sdlcManager, subArgs);
  if (sub === 'clear') return handleTaskClear(sdlcManager, subArgs);

  cmdTaskHelp();
}




export { cmdTask, cmdTaskHelp, parseTaskFilterFlags };
