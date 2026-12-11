'use strict';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { swallow } from '@konoha/kernel';
import { workflowKageSdlcManager as sdlcTyped } from '@konoha/domain';
import { loadGateStatus, loadWorkflowGates, loadWorkflowCommon } from '../host_bridges.js';
import * as notifierModule from './notifier.js';
import { escapeHtml } from './poller_sessions.js';

export interface GateTaskRecord {
  id: string;
  status: string;
  description: string;
  client?: string;
  project_path?: string;
  evidence?: { task_dir?: string; [key: string]: unknown };
}

export interface GateSdlcManagerMod {
  listTasks: (opts: { statuses: string[] }) => Array<GateTaskRecord>;
  getTask: (id: string) => GateTaskRecord | null;
  updateTask: (id: string, patch: { status: string; evidence?: Record<string, unknown> }) => void;
}

export interface GateCallbackQueryLike {
  id: string;
  data?: string;
  from?: { id?: number | string; username?: string };
  message?: { chat: { id: number | string }; message_id?: number };
}

function isGatedWorkflowTask(task: GateTaskRecord): boolean {
  const ev = task.evidence && typeof task.evidence === 'object' ? task.evidence : null;
  if (ev && typeof ev.task_dir === 'string' && ev.task_dir.trim() !== '') return true;
  if (typeof task.project_path === 'string' && /(?:^|[\\/])(?:scratch[\\/])?tasks[\\/]task_/i.test(task.project_path)) {
    return true;
  }
  return Boolean(ev && (ev.gate || ev.workflow));
}

function isInsideHome(candidateDir: string): boolean {
  try {
    const real = fs.realpathSync(path.resolve(candidateDir));
    const home = fs.realpathSync(os.homedir());
    return real === home || real.startsWith(home + path.sep);
  } catch (err) {
    swallow(err, 'telegram.poller_gates.isInsideHome');
    return false;
  }
}

function tryApplyWorkflowGateVerdict(
  task: GateTaskRecord,
  isApprove: boolean,
  customRefinement = ''
): { handled: false } | { handled: true; ok: boolean; newStatus?: string; error?: string } {
  const candidates = [task.evidence && task.evidence.task_dir, task.project_path].filter(
    (v): v is string => typeof v === 'string' && v.trim() !== ''
  );
  if (candidates.length === 0) return { handled: false };

  let resolvedDir: string | null = null;
  for (const rawDir of candidates) {
    const candidate = path.resolve(String(rawDir));
    try {
      if (!fs.statSync(path.join(candidate, 'status.json')).isFile()) continue;
    } catch {
      continue;
    }
    if (!isInsideHome(candidate)) {
      return { handled: true, ok: false, error: 'Gate directory is outside home directory.' };
    }
    resolvedDir = candidate;
    break;
  }
  if (!resolvedDir) return { handled: false };

  const workflowGates = loadWorkflowGates();
  const buildPending = workflowGates.buildPendingGatePayload;
  if (!buildPending) return { handled: false };
  const gate = buildPending({ resolvedTaskDir: resolvedDir, taskId: task.id });
  if (!gate) return { handled: false };

  const trimmedCustom = String(customRefinement || '').trim();
  const choiceText = trimmedCustom
    ? '3. Input your own choice'
    : (isApprove
      ? '1. Compact and approve'
      : (gate.gate === 'gate_2' ? '2. Remediation' : '2. Reject and Regenerate PLAN'));
  const parseChoice = workflowGates.parseGateChoice;
  const choice = parseChoice ? parseChoice(choiceText, trimmedCustom) : null;
  if (!choice) return { handled: true, ok: false, error: 'Failed to parse Telegram gate verdict.' };

  const status = loadWorkflowCommon().loadWorkflowStatus(resolvedDir);
  const applier = gate.gate === 'gate_2' ? workflowGates.applyGate2Choice : workflowGates.applyGate1Choice;
  if (!applier) return { handled: true, ok: false, error: 'Workflow gate applier unavailable.' };
  const result = applier(choice, status, resolvedDir, sdlcTyped);
  if (!result || result.ok !== true) {
    return { handled: true, ok: false, error: (result && result.error) || 'Gate verdict was rejected.' };
  }
  const newStatus = isApprove
    ? (gate.gate === 'gate_2' ? 'completed' : 'in_progress')
    : (gate.gate === 'gate_2' ? 'remediating' : 'pending_plan_approval');
  return { handled: true, ok: true, newStatus };
}

async function applyTaskVerdict(
  taskId: string,
  newStatus: string,
  isApproved: boolean,
  cb: GateCallbackQueryLike,
  targetMsg: { chatId: number | string | undefined; messageId: number | undefined }
): Promise<void> {
  const { chatId, messageId } = targetMsg;
  const sdlcManager = sdlcTyped;
  const existingTask = sdlcManager.getTask(taskId);
  let effectiveStatus = newStatus;
  if (existingTask) {
    const gateOutcome = tryApplyWorkflowGateVerdict(existingTask, isApproved);
    if (gateOutcome.handled) {
      if (!gateOutcome.ok) {
        await notifierModule.answerCallbackQuery(cb.id, gateOutcome.error || 'Gate verdict rejected.');
        return;
      }
      if (gateOutcome.newStatus) effectiveStatus = gateOutcome.newStatus;
    } else if (
      isGatedWorkflowTask(existingTask) &&
      (existingTask.status === 'pending_plan_approval' || existingTask.status === 'pending_human_signoff')
    ) {
      await notifierModule.answerCallbackQuery(cb.id, 'Gate status.json directory is missing or outside home directory.');
      return;
    } else {
      sdlcManager.updateTask(taskId, { status: effectiveStatus });
    }
  } else {
    sdlcManager.updateTask(taskId, { status: effectiveStatus });
  }
  await notifierModule.answerCallbackQuery(
    cb.id,
    isApproved ? `Task ${taskId} approved!` : `Task ${taskId} rejected.`
  );
  const displayStatus = loadGateStatus().toDisplayStatus(effectiveStatus);
  const updatedText = [
    `<b>${isApproved ? '✅ [TASK APPROVED]' : '❌ [TASK REJECTED]'}</b>`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    `<b>🔖 Task ID:</b> <code>${escapeHtml(taskId)}</code>`,
    `<b>📊 Status:</b> ${escapeHtml(displayStatus)}`,
    `<b>⚡ Decision:</b> ${isApproved ? 'Approved by operator via Telegram' : 'Rejected by operator via Telegram'}`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
  ].join('\n');
  if (chatId !== undefined && messageId !== undefined) {
    await notifierModule.editMessageText(chatId, messageId, updatedText, { parse_mode: 'HTML' });
  }
}

export {
  isGatedWorkflowTask,
  tryApplyWorkflowGateVerdict,
  applyTaskVerdict
};
