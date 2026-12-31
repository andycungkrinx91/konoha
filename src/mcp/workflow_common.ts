'use strict';

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import clientDetection = require('./client_detection');
import { getConfigValue, sanitizeResult, swallow } from '@konoha/kernel';
import { syncActiveSessionFromWorkflowStatus } from '@konoha/domain';
import {
  WORKFLOW_PHASES,
  HITL_GATES,
  VALIDATION_EVIDENCE_PATTERN
} from '@konoha/primitives';

export interface ParsedWorkflowTask {
  id: string;
  agent: string;
  task: string;
  parallel_group: string | null;
  line: number;
  status: string;
  result: string;
  validation: unknown[];
}

export interface WorkflowStatusRecord {
  schema_version: number;
  created_at: string;
  phase: string;
  assigned_agent: string;
  current_dispatch: unknown;
  completed_dispatches: unknown[];
  dispatch_results: Record<string, unknown>;
  tasks: unknown[];
  history: unknown[];
  [key: string]: unknown;
}

export {
  WORKFLOW_PHASES,
  HITL_GATES,
  VALIDATION_EVIDENCE_PATTERN
};

export const AISLOP_GATE_TIMEOUT_MS = Number(getConfigValue('aislop_gate_timeout_ms'));
export const MINIMUM_CONFIDENCE = Number(getConfigValue('minimum_confidence'));

function _realpathExistingPrefix(targetPath: string): string {
  let cur = path.resolve(targetPath);
  const tail: string[] = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(targetPath);
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const realBase = fs.realpathSync(cur);
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

function _isSubpathWithin(candidate: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function _assertNoSymlinkedTaskPath(targetPath: string, rawTaskDir: string, allowedRoots: string[]): void {
  if (fs.existsSync(targetPath) && fs.lstatSync(targetPath).isSymbolicLink()) {
    throw new Error(`Invalid task_dir "${rawTaskDir}": symlink task directories are not permitted.`);
  }
  const realTarget = _realpathExistingPrefix(targetPath);
  const realRoots = allowedRoots.map(_realpathExistingPrefix);
  if (!realRoots.some((root) => _isSubpathWithin(realTarget, root))) {
    throw new Error(`Invalid task_dir "${rawTaskDir}": symlinked ancestor escapes permitted task roots.`);
  }
  const resolvedTarget = path.resolve(targetPath);
  const deepestRoot = allowedRoots
    .map((r) => path.resolve(r))
    .filter((r) => _isSubpathWithin(resolvedTarget, r))
    .sort((a, b) => b.length - a.length)[0];
  if (deepestRoot) {
    let cur = resolvedTarget;
    while (cur && cur.length > deepestRoot.length && cur !== path.dirname(cur)) {
      if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
        throw new Error(`Invalid task_dir "${rawTaskDir}": symlinked ancestor inside task root is not permitted.`);
      }
      cur = path.dirname(cur);
    }
  }
}

export function getResolvedTaskDir(
  taskDir: string | null = null,
  projectPath: string | null = null,
  sessionId: string | null = null,
  client: string | null = null
): string {
  const tmpRoot = clientDetection.getKonohaTmpRoot(projectPath, sessionId, client);
  const tasksDir = path.join(tmpRoot, 'scratch', 'tasks');
  if (!taskDir) {
    if (fs.existsSync(tasksDir) && fs.statSync(tasksDir).isDirectory()) {
      const subdirs = fs.readdirSync(tasksDir)
        .map((d) => path.join(tasksDir, d))
        .filter((p) => fs.existsSync(p) && fs.statSync(p).isDirectory());
      if (subdirs.length > 0) {
        subdirs.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
        return subdirs[0];
      }
    }
    return path.join(tasksDir, 'default');
  }
  const rawTaskDir = taskDir;
  if (rawTaskDir.includes('\0')) {
    throw new Error('Invalid task_dir: null byte not allowed.');
  }
  const absTasksDir = path.resolve(tasksDir);
  if (!path.isAbsolute(rawTaskDir)) {
    const resolved = path.resolve(absTasksDir, rawTaskDir);
    const rel = path.relative(absTasksDir, resolved);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error(`Invalid relative task_dir "${rawTaskDir}": escapes tasks root.`);
    }
    _assertNoSymlinkedTaskPath(resolved, rawTaskDir, [absTasksDir]);
    return resolved;
  }
  const resolvedAbs = path.resolve(rawTaskDir);
  const absTmp = path.resolve(tmpRoot);
  const absKonohaTmpBase = path.resolve(process.env.KONOHA_TMP_ROOT || path.join(os.homedir(), '.konoha', 'tmp'));
  const absOsTmp = path.resolve(os.tmpdir());
  const insideRoot = (candidate: string, rootDir: string): boolean => {
    const rel = path.relative(rootDir, candidate);
    return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
  };
  if (!insideRoot(resolvedAbs, absTasksDir) && !insideRoot(resolvedAbs, absTmp) && !insideRoot(resolvedAbs, absKonohaTmpBase) && !insideRoot(resolvedAbs, absOsTmp)) {
    throw new Error(`Invalid task_dir "${rawTaskDir}": must reside inside Konoha tasks root or system temp directory.`);
  }
  _assertNoSymlinkedTaskPath(resolvedAbs, rawTaskDir, [absTasksDir, absTmp, absKonohaTmpBase, absOsTmp]);
  return resolvedAbs;
}

export function readFileSafe(filePath: string): string | null {
  try {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf8');
  } catch (_) { /* ignore */ }
  return null;
}

export function loadWorkflowStatus(taskDir: string): WorkflowStatusRecord {
  const statusPath = path.join(taskDir, 'status.json');
  if (fs.existsSync(statusPath)) {
    try {
      return JSON.parse(fs.readFileSync(statusPath, 'utf8')) as WorkflowStatusRecord;
    } catch (_) { /* ignore */ }
  }
  return {
    schema_version: 2,
    created_at: new Date().toISOString(),
    phase: 'route',
    assigned_agent: 'sannin',
    current_dispatch: null,
    completed_dispatches: [],
    dispatch_results: {},
    tasks: [],
    history: []
  };
}

export function resolveWorkflowNodeStatus(
  taskDir: string,
  stateStatus: unknown,
  fallback: Record<string, unknown> = {}
): Record<string, unknown> {
  if (taskDir && fs.existsSync(path.join(taskDir, 'status.json'))) {
    return loadWorkflowStatus(taskDir) as Record<string, unknown>;
  }
  if (stateStatus && typeof stateStatus === 'object') {
    return stateStatus as Record<string, unknown>;
  }
  return taskDir ? (loadWorkflowStatus(taskDir) as Record<string, unknown>) : fallback;
}

export function saveWorkflowStatus(taskDir: string, status: unknown): void {
  const statusPath = path.join(path.resolve(taskDir), 'status.json');
  if (fs.existsSync(statusPath) && fs.lstatSync(statusPath).isSymbolicLink()) {
    throw new Error(`Refusing to write symlinked workflow status file: ${statusPath}`);
  }
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  const tmpPath = `${statusPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  const safeStatus = sanitizeResult(status).sanitized;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(safeStatus, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmpPath, statusPath);
    try {
      syncActiveSessionFromWorkflowStatus(path.resolve(taskDir), safeStatus);
    } catch (syncErr) {
      swallow(syncErr, 'workflow_common.syncActiveSessionFromWorkflowStatus');
    }
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { /* ignore */ }
    throw err;
  }
}

export function workflowHash(filePath: string): string | null {
  try {
    if (fs.existsSync(filePath)) {
      return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    }
  } catch (_) { /* ignore */ }
  return null;
}

export function isPentestTask(taskObj: unknown): boolean {
  if (!taskObj) return false;
  const text = (typeof taskObj === 'string'
    ? taskObj
    : `${(taskObj as { task?: string }).task || ''} ${(taskObj as { agent?: string }).agent || ''}`).toLowerCase();
  if (['pentest', 'penetration test', 'penetration testing', 'vulnerability scan', 'security audit', 'security review', 'security scan', 'security test', 'vuln scan', 'devsecops', 'zero cve', 'cve audit'].some((k) => text.includes(k))) {
    return true;
  }
  const { isSecurityAuditIntent } = require('./gate1_refinement_router') as typeof import('./gate1_refinement_router');
  return isSecurityAuditIntent(text);
}

export function isCleanValidation(validationList: unknown[] | null | undefined, isPentest = false, allowEmpty = true): boolean {
  if (!validationList || validationList.length === 0) return allowEmpty;
  if (isPentest) {
    const evidence = validationList.map((item) => String(item).toLowerCase());
    const hasCompletion = evidence.some((item) => VALIDATION_EVIDENCE_PATTERN.test(item) || ['completed', 'passed', 'finished', 'reported', 'clean', 'done'].some((m) => item.includes(m)));
    const hasFatal = evidence.some((item) => ['fatal error', 'unhandled exception', 'segmentation fault', 'traceback (most recent call last)'].some((m) => item.includes(m)));
    return hasCompletion && !hasFatal;
  }
  return !validationList.some((item) => {
    let s = String(item).toLowerCase();
    s = s
      .replace(/\b0\s+errors?\s*(?:and|&)?\s*(?:0\s+warnings?)?/g, '')
      .replace(/\b0\s+warnings?/g, '')
      .replace(/\b0\s+(?:critical\s+)?vulnerabilities\b/g, '')
      .replace(/\b0\s+unhandled\s+exploits\b/g, '')
      .replace(/\b0\s+fail(?:ed|ures?)?\b/g, '')
      .replace(/exit(?:ed)?(?:\s+with)?(?:\s+code)?\s*[:=]?\s*0\b/g, '');
    return ['error', 'warning', 'fail'].some((w) => s.includes(w));
  });
}

const TASK_HEADING_RE = /^#{1,6}\s+(?:tasks?|execution|plan|action\s+plan|todos?|workstreams?|implementation\s+(?:tasks?|steps?))\b/i;
const NON_TASK_HEADING_RE = /^#{1,6}\s+(?:verification|acceptance\s+criteria|target\s+deliverables|overview|architecture|risks?|refinement|notes?)\b/i;

function _checkboxStatus(mark: string): string {
  const m = mark.toLowerCase();
  if (m === 'x') return 'completed';
  if (m === '/') return 'in_progress';
  return 'pending';
}

function _stripParallelGroup(rawTask: string): { task: string; parallelGroup: string | null } {
  const pgMatch = rawTask.match(/\s+parallel_group:([A-Za-z0-9_-]+)$/i);
  if (pgMatch && pgMatch.index !== undefined) {
    return { task: rawTask.slice(0, pgMatch.index).trim(), parallelGroup: pgMatch[1] };
  }
  return { task: rawTask.trim(), parallelGroup: null };
}

export function workflowParseTasks(planContent: string | null | undefined): ParsedWorkflowTask[] {
  const tasks: ParsedWorkflowTask[] = [];
  const lines = (planContent || '').split(/\r?\n/);
  let inTaskSection = false;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      inTaskSection = TASK_HEADING_RE.test(line) && !NON_TASK_HEADING_RE.test(line);
      continue;
    }

    const legacyMatch = line.match(/^- \[([A-Za-z0-9_-]+)\]:\s*(.+)$/);
    if (legacyMatch) {
      const { task, parallelGroup } = _stripParallelGroup(legacyMatch[2]);
      tasks.push({
        id: `task-${tasks.length + 1}`,
        agent: legacyMatch[1].replace(/_/g, '-'),
        task,
        parallel_group: parallelGroup,
        line: idx + 1,
        status: 'pending',
        result: '',
        validation: []
      });
      continue;
    }

    const cbParenMatch = line.match(/^- \[([ xX/])\]\s+(?:\*\*([A-Za-z0-9_.-]+)\*\*\s*)?\(\s*`?@?([A-Za-z0-9_-]+)`?\s*\)\s*:\s*(.+)$/);
    if (cbParenMatch) {
      const { task, parallelGroup } = _stripParallelGroup(cbParenMatch[4]);
      tasks.push({
        id: cbParenMatch[2] || `task-${tasks.length + 1}`,
        agent: cbParenMatch[3].replace(/_/g, '-'),
        task,
        parallel_group: parallelGroup,
        line: idx + 1,
        status: _checkboxStatus(cbParenMatch[1]),
        result: '',
        validation: []
      });
      continue;
    }

    const cbAgentMatch = line.match(/^- \[([ xX/])\]\s+`?@([A-Za-z0-9_-]+)`?\s*:\s*(.+)$/);
    if (cbAgentMatch) {
      const { task, parallelGroup } = _stripParallelGroup(cbAgentMatch[3]);
      tasks.push({
        id: `task-${tasks.length + 1}`,
        agent: cbAgentMatch[2].replace(/_/g, '-'),
        task,
        parallel_group: parallelGroup,
        line: idx + 1,
        status: _checkboxStatus(cbAgentMatch[1]),
        result: '',
        validation: []
      });
      continue;
    }

    if (inTaskSection) {
      const cbBareMatch = line.match(/^- \[([ xX/])\]\s+(.+)$/);
      if (cbBareMatch) {
        const { task, parallelGroup } = _stripParallelGroup(cbBareMatch[2]);
        tasks.push({
          id: `task-${tasks.length + 1}`,
          agent: 'anbu',
          task,
          parallel_group: parallelGroup,
          line: idx + 1,
          status: _checkboxStatus(cbBareMatch[1]),
          result: '',
          validation: []
        });
      }
    }
  }
  return tasks;
}

function isTransientFile(file: string): boolean {
  return file.startsWith('debug_') || file.startsWith('temp_') ||
         file === 'test_patch.py' || file.endsWith('.tmp');
}

function _unlinkIfTransient(taskDir: string, file: string): void {
  if (!isTransientFile(file)) return;
  try { fs.unlinkSync(path.join(taskDir, file)); } catch (_) { /* ignore */ }
}

export function cleanupTransientScratchFiles(
  taskDir: string | null = null,
  status: object | null = null
): void {
  if (taskDir && fs.existsSync(taskDir) && fs.statSync(taskDir).isDirectory()) {
    try {
      for (const file of fs.readdirSync(taskDir)) {
        _unlinkIfTransient(taskDir, file);
      }
    } catch (err) {
      swallow(err, 'workflow_common.cleanupTransientScratchFiles');
    }
  }
  const effStatus = (status || (taskDir ? loadWorkflowStatus(taskDir) : null)) as Record<string, unknown> | null;
  if (effStatus && typeof effStatus === 'object' && effStatus.worktree_isolations) {
    try {
      (require('./worktree_cleanup') as typeof import('./worktree_cleanup')).cleanupWorkflowWorktrees({ status: effStatus, taskDir });
    } catch (err) {
      swallow(err, 'workflow_common.cleanupWorkflowWorktrees');
    }
  }
}

export function cleanupCompletedTaskArtifacts(
  taskDir: string | null = null,
  status: Record<string, unknown> | null = null
): { removedWorkspacePlan: boolean; removedTaskFiles: string[]; removedSessions: number } {
  const effStatus = (status && typeof status === 'object')
    ? status
    : (taskDir ? (loadWorkflowStatus(taskDir) as Record<string, unknown>) : {});
  const rootTaskId = (typeof effStatus.task_id === 'string' && effStatus.task_id.trim())
    ? effStatus.task_id.trim()
    : (taskDir ? path.basename(taskDir) : '');
  const projectPath = typeof effStatus.project_path === 'string' ? effStatus.project_path.trim() : '';
  const promptStr = typeof effStatus.prompt === 'string' ? effStatus.prompt : undefined;
  const sessionId = typeof effStatus.session_id === 'string' ? effStatus.session_id.trim() : '';

  let removedWorkspacePlan = false;
  if (projectPath && rootTaskId) {
    try {
      const wsPlanPath = path.join(projectPath, 'PLAN.md');
      if (fs.existsSync(wsPlanPath)) {
        const stat = fs.lstatSync(wsPlanPath);
        if (!stat.isSymbolicLink() && stat.isFile() && (typeof stat.nlink !== 'number' || stat.nlink <= 1)) {
          const content = fs.readFileSync(wsPlanPath, 'utf8');
          const { isWorkspacePlanOwnedByTask } = require('./workspace_plan') as typeof import('./workspace_plan');
          if (isWorkspacePlanOwnedByTask(content, { taskId: rootTaskId, prompt: promptStr })) {
            fs.unlinkSync(wsPlanPath);
            removedWorkspacePlan = true;
          }
        }
      }
    } catch (err) {
      swallow(err, 'workflow_common.cleanupCompletedTaskArtifacts.workspacePlan');
    }
  }

  const removedTaskFiles: string[] = [];
  if (taskDir && fs.existsSync(taskDir) && fs.statSync(taskDir).isDirectory()) {
    for (const filename of ['TODO.md', 'walkthrough_todos.json']) {
      try {
        const target = path.join(taskDir, filename);
        if (fs.existsSync(target)) {
          const stat = fs.lstatSync(target);
          if (!stat.isSymbolicLink() && stat.isFile()) {
            fs.unlinkSync(target);
            removedTaskFiles.push(filename);
          }
        }
      } catch (err) {
        swallow(err, `workflow_common.cleanupCompletedTaskArtifacts.${filename}`);
      }
    }
  }

  let removedSessions = 0;
  try {
    removedSessions = clientDetection.removeActiveSession({
      sessionId: sessionId || undefined,
      workspaceRoot: projectPath || undefined,
      taskId: rootTaskId || undefined
    });
  } catch (err) {
    swallow(err, 'workflow_common.cleanupCompletedTaskArtifacts.removeActiveSession');
  }

  return { removedWorkspacePlan, removedTaskFiles, removedSessions };
}
