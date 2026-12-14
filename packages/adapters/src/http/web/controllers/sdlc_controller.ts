'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { workflowKageSdlcManager as sdlcManager } from '@konoha/domain';
import { swallow } from '@konoha/kernel';
import { requireHostModule } from '../../../host_bridges.js';

const clientTaskIngest = requireHostModule<any>('client_task_ingest');
const ingestClientTasks = clientTaskIngest.ingestClientTasks;
const workflowGates = requireHostModule<any>('mcp/workflow_gates');
const gatePayload = requireHostModule<any>('mcp/gate_payload');
const {
  buildPendingGatePayload,
  parseGateChoice,
  applyGate1Choice,
  applyGate2Choice
} = workflowGates;
export type GateStatus = any;
export type PendingGatePayload = any;
const workflowCommon = requireHostModule<any>('mcp/workflow_common');
const loadWorkflowStatus = workflowCommon.loadWorkflowStatus;
import {
  sendJson,
  sendSafeError,
  resolveSdlcProjectPath,
  parseBody,
  isClientConfigured
} from './common';

export type BroadcastEventFn = (event: string, data: Record<string, unknown>) => void;

export interface SdlcRouteContext {
  broadcastEvent: BroadcastEventFn;
}

type GateVerdictResult =
  | { handled: false; error?: never }
  | { handled: true; error: string }
  | {
      handled: true;
      error?: never;
      next_phase?: string;
      action: string;
      approved: boolean;
      regenerated: boolean;
      remediation: boolean;
    };

const ALLOWED_APPROVE_STATUSES = new Set(['draft', 'in_progress', 'remediating', 'completed']);

function optString(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function _decodeRouteParam(res: ServerResponse, raw: string, label: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch (_) {
    sendJson(res, 400, { error: `Malformed URL parameter${label ? ` (${label})` : ''}.` });
    return null;
  }
}

/**
 * A workflow task records its task dir in `project_path`; tasks created from the
 * UI record a real project there. The pending gate is the discriminator: only a
 * directory holding `status.json` with a live gate can answer an approval, and
 * containment checks stop a crafted path from reaching an arbitrary file.
 */
function _resolveGateDir(task: sdlcManager.SdlcTaskRecord | null | undefined): string | null {
  if (!task) return null;
  const ev = task.evidence && typeof task.evidence === 'object' ? (task.evidence as Record<string, unknown>) : null;
  const candidates = [ev && ev.task_dir, task.project_path].filter(
    (v): v is string => typeof v === 'string' && v.trim() !== ''
  );
  for (const raw of candidates) {
    const safe = resolveSdlcProjectPath(raw);
    if (!safe) continue;
    try {
      if (fs.statSync(path.join(safe, 'status.json')).isFile()) return safe;
    } catch (err) {
      swallow(err, 'sdlc_controller#probeGateDir');
    }
  }
  return null;
}

function _isWorkflowGatedCandidate(task: sdlcManager.SdlcTaskRecord, evObj: Record<string, unknown>): boolean {
  if (typeof evObj.task_dir === 'string' && evObj.task_dir.trim() !== '') return true;
  if (evObj.gate || evObj.workflow) return true;
  if (typeof task.project_path !== 'string' || !task.project_path.trim()) return false;
  const proj = task.project_path.trim();
  if (/(?:^|[\\/])(?:scratch[\\/])?tasks[\\/]task_/i.test(proj)) return true;
  return !resolveSdlcProjectPath(proj) && fs.existsSync(path.join(path.resolve(proj), 'status.json'));
}

function _gateForTask(task: sdlcManager.SdlcTaskRecord | null | undefined): PendingGatePayload | null {
  const dir = _resolveGateDir(task);
  if (!dir || !task) return null;
  const gate = buildPendingGatePayload({ resolvedTaskDir: dir, taskId: task.id, compact: false });
  if (gate && gate.gate === 'gate_1' && !Array.isArray(gate.plan_sections) && typeof gate.plan === 'string') {
    return { ...gate, plan_sections: gatePayload.buildPlanSections(gate.plan) };
  }
  return gate;
}

function _readStatusSafe(dir: string | null): { status: Record<string, unknown> | null; error: string | null } {
  if (!dir) return { status: null, error: null };
  const statusPath = path.join(dir, 'status.json');
  try {
    const stat = fs.lstatSync(statusPath);
    if (!stat.isFile()) {
      return { status: null, error: `Unreadable status.json: '${statusPath}' is not a regular file` };
    }
    const raw = fs.readFileSync(statusPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: null, error: 'Corrupt status.json: expected JSON object' };
    }
    return { status: parsed as Record<string, unknown>, error: null };
  } catch (err) {
    if (err && typeof err === 'object' && (err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: null, error: null };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { status: null, error: `Corrupt or unreadable status.json: ${msg}` };
  }
}

function _inspectContractJsonl(candidatePath: string, artifactName: string): string | null {
  try {
    const stat = fs.lstatSync(candidatePath);
    if (!stat.isFile()) return `Unreadable ${artifactName}: '${candidatePath}' is not a regular file`;
    const lines = fs.readFileSync(candidatePath, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '');
    for (let idx = 0; idx < lines.length; idx += 1) {
      try {
        JSON.parse(lines[idx]);
      } catch (parseErr) {
        const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
        return `Corrupt ${artifactName} at line ${idx + 1}: ${msg}`;
      }
    }
    return null;
  } catch (err) {
    if (err && typeof err === 'object' && (err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    const msg = err instanceof Error ? err.message : String(err);
    return `Unreadable ${artifactName}: ${msg}`;
  }
}

function _resolveArtifactInfo(
  dir: string | null,
  ev: Record<string, unknown>
): { plan: string; planPath: string | null; error: string | null } {
  if (!dir) return { plan: '', planPath: null, error: null };
  const artifactName = String(gatePayload.PLAN_ARTIFACT_NAME || 'contract.jsonl');
  const candidatePath = path.join(dir, artifactName);
  const contractErr = _inspectContractJsonl(candidatePath, artifactName);
  let plan = '';
  let readErr: string | null = contractErr;
  try {
    plan = String(gatePayload.readPlanArtifact(dir) || '').trim();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    readErr = readErr || `Unreadable plan artifact: ${msg}`;
    plan = '';
  }
  const planPath = fs.existsSync(candidatePath) ? candidatePath : (typeof ev.plan_path === 'string' ? ev.plan_path : null);
  return { plan, planPath, error: readErr };
}

function _workflowForTask(task: sdlcManager.SdlcTaskRecord | null | undefined): {
  workflow: {
    phase: string;
    plan: string | null;
    plan_path: string | null;
    brief: Record<string, unknown> | null;
    tasks: unknown[];
    workflow_error?: string;
  };
  workflow_error: string | null;
} | null {
  if (!task) return null;
  const ev = task.evidence && typeof task.evidence === 'object' ? (task.evidence as Record<string, unknown>) : {};
  const fallbackEvDir = typeof ev.task_dir === 'string' ? resolveSdlcProjectPath(ev.task_dir) : null;
  const dir = _resolveGateDir(task) || fallbackEvDir;
  const statusResult = _readStatusSafe(dir);
  const status = statusResult.status;
  const artifact = _resolveArtifactInfo(dir, ev);

  const statusPlan = status && typeof status.plan === 'string' && status.plan.trim() ? status.plan.trim() : '';
  const evPlan = typeof ev.plan === 'string' && ev.plan.trim() ? ev.plan.trim() : '';
  const plan = artifact.plan || statusPlan || evPlan || null;

  const statusBrief = status && status.brief && typeof status.brief === 'object' ? (status.brief as Record<string, unknown>) : null;
  const evBrief = ev.brief && typeof ev.brief === 'object' ? (ev.brief as Record<string, unknown>) : null;
  const brief = statusBrief || evBrief || null;

  const statusTasks = status && Array.isArray(status.tasks) ? status.tasks : null;
  const evTasks = Array.isArray(ev.tasks) ? ev.tasks : [];
  const tasks = statusTasks || evTasks;

  const phase = (status && typeof status.phase === 'string' && status.phase) || String(task.status || 'draft');
  const errors = [statusResult.error, artifact.error].filter((e): e is string => Boolean(e));
  const workflowError = errors.length > 0 ? errors.join('; ') : null;

  return {
    workflow: {
      phase,
      plan,
      plan_path: artifact.planPath,
      brief,
      tasks,
      ...(workflowError ? { workflow_error: workflowError } : {})
    },
    workflow_error: workflowError
  };
}

/**
 * Route a verdict from the web UI through the same parser and appliers the MCP
 * path uses, so approve / refine / reject / remediation cannot drift apart
 * between the two surfaces.
 */
function _applyGateVerdict({
  task,
  gate,
  body
}: {
  task: sdlcManager.SdlcTaskRecord;
  gate: PendingGatePayload | null;
  body: Record<string, unknown>;
}): GateVerdictResult {
  const dir = _resolveGateDir(task);
  if (!gate || !dir) return { handled: false };
  const rawChoice = body.action ?? body.choice ?? body.decision;
  const refinement = body.refinement ?? body.feedback ?? body.note ?? '';
  // A live gate always speaks for the task: an empty body or a bare `status`
  // write is NOT a verdict, and letting it fall through to the legacy status
  // flip completed a delivery nobody signed off.
  if (rawChoice === undefined) {
    return { handled: true, error: 'A verdict is required while a gate is pending: send action or choice.' };
  }
  const choice = parseGateChoice(rawChoice, refinement);
  if (!choice) return { handled: true, error: 'A gate verdict requires a choice.' };
  const status = loadWorkflowStatus(dir) as GateStatus;
  const applier = gate.gate === 'gate_2' ? applyGate2Choice : applyGate1Choice;
  const result = applier(choice, status, dir, sdlcManager);
  if (!result || result.ok !== true) {
    return { handled: true, error: (result && result.error) || 'Gate verdict was rejected.' };
  }
  return {
    handled: true,
    next_phase: result.nextPhase,
    action: choice.action,
    approved: result.approved === true || result.signed_off === true,
    regenerated: result.regenerated === true,
    remediation: result.remediation === true
  };
}

function _handleListTasks(res: ServerResponse, parsedUrl: URL): true {
  try {
    try { ingestClientTasks(); } catch (err) { swallow(err, 'sdlc_controller#ingestClientTasks'); }
    const status = parsedUrl.searchParams.get('status') || null;
    const project = parsedUrl.searchParams.get('project') || null;
    const limitParam = parseInt(parsedUrl.searchParams.get('limit') || '', 10);
    const tasks = sdlcManager.listTasks({
      projectPath: project,
      status,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 200) : 50
    });
    return sendJson(res, 200, { tasks, count: tasks.length });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc_controller#fail');
  }
}

function _handleGetTask(res: ServerResponse, pathname: string): true {
  try {
    const prefix = pathname.startsWith('/api/v1/sdlc/tasks/') ? '/api/v1/sdlc/tasks/' : '/api/v1/tasks/';
    const taskId = _decodeRouteParam(res, pathname.slice(prefix.length), 'task_id');
    if (taskId === null) return true;
    if (!taskId) return sendJson(res, 400, { error: 'SDLC task id is required.' });
    const task = sdlcManager.getTask(taskId);
    if (!task) return sendJson(res, 404, { error: `SDLC task '${taskId}' not found.` });
    const wfResult = _workflowForTask(task);
    const workflowError = wfResult ? wfResult.workflow_error : null;
    // The JSON surface renders from the same builder as the MCP prompt, so the
    // web UI can show the plan, sections, evidence and risks without scraping HTML.
    return sendJson(res, 200, {
      task,
      gate: _gateForTask(task),
      workflow: wfResult ? wfResult.workflow : null,
      ...(workflowError ? { workflow_error: workflowError } : {})
    });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc_controller#fail');
  }
}

function _handleDeleteTasks(res: ServerResponse, parsedUrl: URL, broadcastEvent: BroadcastEventFn): true {
  try {
    const all = parsedUrl.searchParams.get('all') === 'true';
    const status = parsedUrl.searchParams.get('status') || null;
    const project = parsedUrl.searchParams.get('project') || null;
    const session = parsedUrl.searchParams.get('session') || null;
    const result = sdlcManager.deleteTasks({ projectPath: project, sessionId: session, status, all });
    broadcastEvent('sdlc_tasks_updated', { action: 'delete_many', ...result });
    return sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc_controller#fail');
  }
}

function _handleDeleteSingleTask(res: ServerResponse, pathname: string, broadcastEvent: BroadcastEventFn): true {
  try {
    const prefix = pathname.startsWith('/api/v1/sdlc/tasks/') ? '/api/v1/sdlc/tasks/' : '/api/v1/tasks/';
    const taskId = _decodeRouteParam(res, pathname.slice(prefix.length), 'task_id');
    if (taskId === null) return true;
    if (!taskId) return sendJson(res, 400, { error: 'SDLC task id is required.' });
    const deleted = sdlcManager.deleteTask(taskId);
    if (!deleted) return sendJson(res, 404, { error: `SDLC task '${taskId}' not found.` });
    broadcastEvent('sdlc_tasks_updated', { action: 'delete', id: taskId });
    return sendJson(res, 200, { ok: true, id: taskId });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc_controller#fail');
  }
}

async function _handleCheckReadiness(req: IncomingMessage, res: ServerResponse): Promise<true> {
  try {
    const body = await parseBody(req);
    const taskText = String(body.task || body.description || '').trim();
    if (!taskText) return sendJson(res, 400, { error: 'Task text is required for a readiness check.' });
    const rawProjectPath = body.project_path || body.projectPath || process.cwd();
    const projectPath = resolveSdlcProjectPath(rawProjectPath);
    if (!projectPath) {
      return sendJson(res, 400, { error: 'project_path must be an existing directory inside your home directory' });
    }
    const dor = sdlcManager.checkReadiness(taskText, projectPath);
    return sendJson(res, 200, { ...dor, project_path: projectPath });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc_controller#fail');
  }
}

function _handleRestartTask(res: ServerResponse, pathname: string, broadcastEvent: BroadcastEventFn): true {
  try {
    const prefix = pathname.startsWith('/api/v1/sdlc/tasks/') ? '/api/v1/sdlc/tasks/' : '/api/v1/tasks/';
    const taskId = _decodeRouteParam(res, pathname.slice(prefix.length).replace(/\/restart$/, ''), 'task_id');
    if (taskId === null) return true;
    if (!taskId) return sendJson(res, 400, { error: 'SDLC task id is required.' });
    const task = sdlcManager.restartTask(taskId);
    if (!task) return sendJson(res, 404, { error: `SDLC task '${taskId}' not found.` });
    broadcastEvent('sdlc_tasks_updated', { action: 'restart', taskId });
    return sendJson(res, 200, { ok: true, task });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc_controller#fail');
  }
}

async function _handleApproveTask(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  broadcastEvent: BroadcastEventFn
): Promise<true> {
  try {
    const prefix = pathname.startsWith('/api/v1/sdlc/tasks/') ? '/api/v1/sdlc/tasks/' : '/api/v1/tasks/';
    const taskId = _decodeRouteParam(res, pathname.slice(prefix.length).replace(/\/approve$/, ''), 'task_id');
    if (taskId === null) return true;
    if (!taskId) return sendJson(res, 400, { error: 'SDLC task id is required.' });
    const existing = sdlcManager.getTask(taskId);
    if (!existing) return sendJson(res, 404, { error: `SDLC task '${taskId}' not found.` });

    const body = await parseBody(req);

    const gate = _gateForTask(existing);
    const evObj = (typeof existing.evidence === 'object' && existing.evidence !== null) ? (existing.evidence as Record<string, unknown>) : {};
    const hasWorkflowTaskDir = _isWorkflowGatedCandidate(existing, evObj);
    if (!gate && hasWorkflowTaskDir && (existing.status === 'pending_plan_approval' || existing.status === 'pending_human_signoff')) {
      return sendJson(res, 409, {
        error: 'Cannot approve gated task: gate status.json directory is missing or outside home directory.'
      });
    }
    const verdict = _applyGateVerdict({ task: existing, gate, body });
    if (typeof verdict.error === 'string') {
      return sendJson(res, 409, { error: verdict.error, gate });
    }
    if (verdict.handled) {
      const updated = sdlcManager.getTask(taskId) || existing;
      broadcastEvent('sdlc_tasks_updated', { action: 'gate_verdict', taskId, verdict: verdict.action, next_phase: verdict.next_phase });
      return sendJson(res, 200, { ok: true, task: updated, gate_result: verdict, gate: _gateForTask(updated) });
    }

    let targetStatus = 'in_progress';
    if (existing.status === 'pending_plan_approval') {
      targetStatus = 'in_progress';
    } else if (existing.status === 'pending_human_signoff') {
      targetStatus = 'completed';
    } else if (existing.status === 'in_progress' || existing.status === 'remediating') {
      targetStatus = 'completed';
    }

    if (body.status !== undefined) {
      if (typeof body.status !== 'string' || !ALLOWED_APPROVE_STATUSES.has(body.status)) {
        return sendJson(res, 400, { error: `Invalid approval target status '${String(body.status)}'.` });
      }
      targetStatus = body.status;
    }

    const ev: Record<string, unknown> = (typeof existing.evidence === 'object' && existing.evidence !== null) ? { ...existing.evidence } : {};
    ev.approved_at = new Date().toISOString();
    ev.approval_action = existing.status === 'pending_human_signoff' ? 'sign_off' : 'approve_plan';
    if (body.note) ev.approval_note = body.note;

    const task = sdlcManager.updateTask(taskId, {
      status: targetStatus,
      evidence: ev
    });

    broadcastEvent('sdlc_tasks_updated', { action: 'approve', taskId, status: targetStatus });
    return sendJson(res, 200, { ok: true, task });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc_controller#fail');
  }
}

async function _handleSdlcConfig(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  parsedUrl: URL,
  broadcastEvent: BroadcastEventFn
): Promise<true> {
  if (method === 'GET') {
    try {
      const rawProject = parsedUrl.searchParams.get('project') || process.cwd();
      // The query value is caller-controlled just like the POST body, so it gets the same
      // containment check instead of being handed straight to the config store.
      const safeProject = resolveSdlcProjectPath(rawProject);
      if (!safeProject) {
        return sendJson(res, 400, { error: 'project must be an existing directory inside your home directory' });
      }
      const config = sdlcManager.getProjectSdlcConfig(safeProject);
      return sendJson(res, 200, { project_path: safeProject, ...config });
    } catch (err) {
      return sendSafeError(res, err, 'sdlc#getConfig');
    }
  }
  try {
    const body = await parseBody(req);
    const projectPath = body.project_path || body.projectPath || process.cwd();
    const safePath = resolveSdlcProjectPath(projectPath);
    if (!safePath) {
      return sendJson(res, 400, { error: 'project_path must be an existing directory inside your home directory' });
    }
    let hitlMode: string | null = optString(body.hitl_mode);
    if (hitlMode === null && body.mode !== undefined) {
      const mv = String(body.mode).toLowerCase();
      if (mv === 'yolo' || mv === 'autonomous' || mv === 'disabled') hitlMode = 'disabled';
      else if (mv === 'hitl' || mv === 'safe' || mv === 'enabled') hitlMode = 'enabled';
    }
    const config = sdlcManager.setProjectSdlcConfig(safePath, {
      dor_mode: optString(body.dor_mode),
      review_mode: optString(body.review_mode),
      hitl_mode: hitlMode,
      advisor_mode: optString(body.advisor_mode),
      advisor_max_tokens: body.advisor_max_tokens !== undefined ? body.advisor_max_tokens : null,
      agent_input_token_quota: body.agent_input_token_quota !== undefined ? body.agent_input_token_quota : null
    });
    broadcastEvent('sdlc_config_updated', { project_path: safePath, ...config });
    return sendJson(res, 200, { project_path: safePath, ...config });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc#setConfig');
  }
}

function _executeClientSetup(clientName: string): void {
  if (clientName === 'antigravity') requireHostModule<any>('antigravity_manager').ensureAntigravitySetup({ silent: true });
  if (clientName === 'cursor') requireHostModule<any>('cursor_manager').ensureCursorSetup({ silent: true });
  if (clientName === 'claudecode') requireHostModule<any>('mcp_clients_manager').ensureClaudeCodeSetup({ silent: true });
  if (clientName === 'commandcode') requireHostModule<any>('mcp_clients_manager').ensureCommandCodeSetup({ silent: true });
  if (clientName === 'opencode') requireHostModule<any>('opencode_manager').ensureOpenCodeSetup({ silent: true });
  if (clientName === 'codex') requireHostModule<any>('codex_manager').ensureCodexSetup({ silent: true });
  if (clientName === 'pi') requireHostModule<any>('pi_manager').ensurePiSetup({ silent: true });
  if (clientName === 'omp') requireHostModule<any>('omp_manager').ensureOmpSetup({ silent: true });
}

function _executeClientRemove(clientName: string): void {
  if (clientName === 'antigravity') requireHostModule<any>('antigravity_manager').removeAntigravityConfig(true);
  if (clientName === 'cursor') requireHostModule<any>('cursor_manager').removeCursorConfig(true);
  if (clientName === 'claudecode') requireHostModule<any>('mcp_clients_manager').removeClaudeCodeConfig(true);
  if (clientName === 'commandcode') requireHostModule<any>('mcp_clients_manager').removeCommandCodeConfig(true);
  if (clientName === 'opencode') requireHostModule<any>('opencode_manager').removeOpenCodeConfig(true);
  if (clientName === 'codex') requireHostModule<any>('codex_manager').removeCodexConfig(true);
  if (clientName === 'pi') requireHostModule<any>('pi_manager').removePiMcp(true);
  if (clientName === 'omp') requireHostModule<any>('omp_manager').removeOmpConfig(true);
}

const SUPPORTED_WEB_CLIENTS = new Set([
  'antigravity', 'cursor', 'claudecode', 'commandcode', 'opencode', 'codex', 'pi', 'omp'
]);

function _handleClients(res: ServerResponse, pathname: string, method: string, broadcastEvent: BroadcastEventFn): true | false {
  if (method === 'GET') {
    const clientsList = [
      { id: 'antigravity', name: 'Antigravity IDE / CLI', configPath: '~/.gemini/config/mcp_config.json', configured: isClientConfigured('antigravity') },
      { id: 'cursor', name: 'Cursor IDE / CLI', configPath: '~/.cursor/mcp.json', configured: isClientConfigured('cursor') },
      { id: 'claudecode', name: 'Claude Code CLI', configPath: '~/.claude.json', configured: isClientConfigured('claudecode') },
      { id: 'opencode', name: 'OpenCode IDE', configPath: '~/.config/opencode/opencode.json', configured: isClientConfigured('opencode') },
      { id: 'commandcode', name: 'Command Code CLI', configPath: '~/.commandcode/mcp.json', configured: isClientConfigured('commandcode') },
      { id: 'codex', name: 'Codex IDE / CLI', configPath: '~/.codex/config.toml', configured: isClientConfigured('codex') },
      { id: 'pi', name: 'Pi (pi.dev)', configPath: '~/.pi/agent/mcp.json', configured: isClientConfigured('pi') },
      { id: 'omp', name: 'OMP Agent', configPath: '~/.omp/agent/mcp.json', configured: isClientConfigured('omp') }
    ];
    return sendJson(res, 200, clientsList);
  }
  if (method !== 'POST') return false;
  const match = /^\/api\/v1\/clients\/([^/]+)\/(setup|remove)$/.exec(pathname);
  if (!match) return false;
  const clientName = _decodeRouteParam(res, match[1], 'client');
  if (clientName === null) return true;
  const isSetup = match[2] === 'setup';
  if (!SUPPORTED_WEB_CLIENTS.has(clientName)) {
    return sendJson(res, 400, { ok: false, error: `Unknown client '${clientName}'` });
  }
  try {
    if (isSetup) _executeClientSetup(clientName);
    else _executeClientRemove(clientName);
    broadcastEvent('clients_updated', { client: clientName, action: isSetup ? 'setup' : 'remove' });
    return sendJson(res, 200, { ok: true, client: clientName });
  } catch (err) {
    return sendSafeError(res, err, 'sdlc_controller#fail');
  }
}

async function handleSdlcRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: SdlcRouteContext,
  parsedUrl: URL,
  ...rest: [string, string]
): Promise<boolean> {
  const [pathname, method] = rest;
  const { broadcastEvent } = ctx;

  if (method === 'GET' && (pathname === '/api/v1/sdlc/tasks' || pathname === '/api/v1/tasks')) {
    return _handleListTasks(res, parsedUrl);
  }
  if (method === 'GET' && (pathname.startsWith('/api/v1/sdlc/tasks/') || pathname.startsWith('/api/v1/tasks/'))) {
    return _handleGetTask(res, pathname);
  }
  if (method === 'DELETE' && (pathname === '/api/v1/sdlc/tasks' || pathname === '/api/v1/sdlc/tasks/' || pathname === '/api/v1/tasks' || pathname === '/api/v1/tasks/')) {
    return _handleDeleteTasks(res, parsedUrl, broadcastEvent);
  }
  if (method === 'DELETE' && (pathname.startsWith('/api/v1/sdlc/tasks/') || pathname.startsWith('/api/v1/tasks/'))) {
    return _handleDeleteSingleTask(res, pathname, broadcastEvent);
  }
  if (method === 'POST' && pathname === '/api/v1/sdlc/check-readiness') {
    return await _handleCheckReadiness(req, res);
  }
  if (method === 'POST' && (pathname === '/api/v1/sdlc/tasks/reconcile' || pathname === '/api/v1/tasks/reconcile')) {
    try {
      const result = sdlcManager.reconcileStaleTasks();
      broadcastEvent('sdlc_tasks_updated', { action: 'reconcile', ...result });
      return sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      return sendSafeError(res, err, 'sdlc_controller#fail');
    }
  }
  if (method === 'POST' && (pathname.startsWith('/api/v1/sdlc/tasks/') || pathname.startsWith('/api/v1/tasks/')) && pathname.endsWith('/restart')) {
    return _handleRestartTask(res, pathname, broadcastEvent);
  }
  if (method === 'POST' && (pathname.startsWith('/api/v1/sdlc/tasks/') || pathname.startsWith('/api/v1/tasks/')) && pathname.endsWith('/approve')) {
    return await _handleApproveTask(req, res, pathname, broadcastEvent);
  }
  if (pathname === '/api/v1/sdlc/config') {
    return await _handleSdlcConfig(req, res, method, parsedUrl, broadcastEvent);
  }
  if (pathname === '/api/v1/clients' || (pathname.startsWith('/api/v1/clients/') && (pathname.endsWith('/setup') || pathname.endsWith('/remove')))) {
    return _handleClients(res, pathname, method, broadcastEvent);
  }
  return false;
}

export { handleSdlcRoutes };
