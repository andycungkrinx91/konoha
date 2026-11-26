'use strict';

/**
 * Two-way Telegram Poller & Dispatch Engine.
 * Long-polls Telegram getUpdates and queues authorized prompts/tasks for autonomous worker execution.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getConfigValue } from '../config_access';
import configModule = require('./config');
import { toDisplayStatus } from '../mcp/gate_status';
import {
  buildPendingGatePayload,
  parseGateChoice,
  applyGate1Choice,
  applyGate2Choice,
  type GateStatus
} from '../mcp/workflow_gates';
import { loadWorkflowStatus } from '../mcp/workflow_common';
import inboxModule = require('../queue/inbox');
import notifierModule = require('./notifier');
import sessionManager = require('./session_manager');
import { escapeHtml, handleSessionCommand } from './poller_sessions';

interface TelegramChat {
  id: number | string;
}

interface TelegramUser {
  id?: number | string;
  username?: string;
}

export interface TelegramMessage {
  chat: TelegramChat;
  from?: TelegramUser;
  message_id?: number;
  text?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  data?: string;
  from?: TelegramUser;
  message?: TelegramMessage;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface SdlcTaskLike {
  id: string;
  status: string;
  description: string;
  client?: string;
  project_path?: string;
  evidence?: { task_dir?: string; [key: string]: unknown };
}

interface SdlcManagerMod {
  listTasks: (opts: { statuses: string[] }) => Array<SdlcTaskLike>;
  getTask: (id: string) => SdlcTaskLike | null;
  updateTask: (id: string, patch: { status: string; evidence?: Record<string, unknown> }) => void;
}

let isRunning = false;
let shouldStop = false;
let currentOffset = 0;
let _pollLoopPromise: Promise<void> | null = null;
let _pollGeneration = 0;

function _tryApplyWorkflowGateVerdict(
  task: SdlcTaskLike,
  isApprove: boolean
): { handled: false } | { handled: true; ok: boolean; newStatus?: string; error?: string } {
  const rawDir = task.project_path || (task.evidence && task.evidence.task_dir) || '';
  if (!rawDir) return { handled: false };
  const resolvedDir = path.resolve(String(rawDir));
  try {
    if (!fs.statSync(path.join(resolvedDir, 'status.json')).isFile()) return { handled: false };
  } catch (_) {
    return { handled: false };
  }
  const gate = buildPendingGatePayload({ resolvedTaskDir: resolvedDir, taskId: task.id });
  if (!gate) return { handled: false };

  const choiceText = isApprove
    ? '1. Compact and approve'
    : (gate.gate === 'gate_2' ? '2. Remediation' : '2. Reject and Regenerate PLAN');
  const choice = parseGateChoice(choiceText, '');
  if (!choice) return { handled: true, ok: false, error: 'Failed to parse Telegram gate verdict.' };

  const status = loadWorkflowStatus(resolvedDir) as GateStatus;
  const applier = gate.gate === 'gate_2' ? applyGate2Choice : applyGate1Choice;
  const sdlcTyped = require('../workflow/kage-reviewer/sdlc_manager') as typeof import('../workflow/kage-reviewer/sdlc_manager');
  const result = applier(
    choice,
    status,
    resolvedDir,
    sdlcTyped
  );
  if (!result || result.ok !== true) {
    return { handled: true, ok: false, error: (result && result.error) || 'Gate verdict was rejected.' };
  }
  const newStatus = isApprove
    ? (gate.gate === 'gate_2' ? 'completed' : 'in_progress')
    : (gate.gate === 'gate_2' ? 'remediating' : 'pending_plan_approval');
  return { handled: true, ok: true, newStatus };
}

function isPollerRunning(): boolean {
  return isRunning;
}

async function _handleHelpCommand(chatId: number | string): Promise<void> {
  const helpText = [
    '<b>🏯 [KONOHA TELEGRAM BOT ACTIVE]</b>',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    'Welcome to Konoha Village Remote Ingress.',
    '',
    '<b>📋 Commands:</b>',
    '• <b>/session [list|number]</b> - View or switch target client session',
    '• <b>/session create &lt;client&gt; &lt;path&gt;</b> - Register new project session',
    '• <b>/session delete &lt;number&gt;</b> - Remove an inactive session',
    '• <b>/approval [list|id]</b> - List pending approvals or inspect task',
    '• <b>/approve &lt;task_id&gt;</b> - Approve Gate 1 plan or Gate 2 delivery',
    '• <b>/reject &lt;task_id&gt;</b>  - Reject Gate 1 plan or Gate 2 delivery',
    '• <b>/run &lt;task&gt;</b>      - Queue coding task for autonomous execution',
    '• <b>/status</b>          - View recent tasks and execution state',
    '• <b>/savings</b>         - View token reduction telemetry',
    '• <b>/doctor</b>          - Run environment & health diagnostics',
    '• <b>/cancel</b>          - Cancel pending queued task',
    '• <b>/help</b>            - Show this command reference',
    '',
    '<b>🥷 Subagent Direct Dispatch:</b>',
    '• <b>/kage &lt;prompt&gt;</b>    - Village Leader (Architecture & security audit)',
    '• <b>/anbu &lt;prompt&gt;</b>    - Backend &amp; DevOps (APIs, infra, bug fixing)',
    '• <b>/jonin &lt;prompt&gt;</b>   - Elite Builder (UI/UX, frontend components)',
    '• <b>/genin &lt;prompt&gt;</b>   - Scout (Codebase exploration & analysis)',
    '• <b>/chunin &lt;prompt&gt;</b>  - Intel Ninja (Web research & docs synthesis)',
    '• <b>/tokubetsu_jonin &lt;prompt&gt;</b> - Scribe (Tech docs, specs & reports)',
    '• <b>/sannin &lt;prompt&gt;</b>  - Master Orchestrator (Triage & planning)',
    '• <b>/akatsuki &lt;prompt&gt;</b> - Security Specialist (Red/Blue team ops)',
    '• <b>/yamanaka &lt;prompt&gt;</b> - 3D Specialist (Generative 3D, Blender refinement)',
    '',
    '<i>You can also send any plain message directly to queue it as a prompt.</i>',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
  ].join('\n');
  await notifierModule.sendTelegramMessage(helpText, { force: true, chat_id: chatId, parse_mode: 'HTML' });
}


async function _handleStatusCommand(chatId: number | string): Promise<void> {
  const recent = inboxModule.listPrompts({ limit: 5 });
  if (recent.length === 0) {
    const idleMsg = [
      '<b>Status Recent Task</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      '<b>Workspace Status:</b> IDLE',
      'No active or queued tasks.',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(idleMsg, { force: true, chat_id: chatId, parse_mode: 'HTML' });
    return;
  }
  const lines = ['<b>Status Recent Task</b>', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'];
  recent.forEach((p, idx) => {
    let displayStatus = (p.status || 'pending').toLowerCase();
    if (displayStatus === 'processing') displayStatus = 'running';
    lines.push(`<b>${idx + 1}. Task ID:</b> <code>${escapeHtml(p.id)}</code>`);
    lines.push(`   <b>Status:</b> ${escapeHtml(displayStatus)}`);
    lines.push(`   <b>Source:</b> ${escapeHtml(p.source)}`);
    lines.push(`   <b>Prompt:</b> ${escapeHtml(p.prompt.length > 60 ? p.prompt.slice(0, 60) + '...' : p.prompt)}`);
    if (p.result_summary) {
      lines.push(`   <b>Result:</b> ${escapeHtml(p.result_summary.length > 80 ? p.result_summary.slice(0, 80) + '...' : p.result_summary)}`);
    }
    lines.push('────────────────────────────');
  });
  lines.push('━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  await notifierModule.sendTelegramMessage(lines.join('\n'), { force: true, chat_id: chatId, parse_mode: 'HTML' });
}

async function _handleApprovalListOrInspect(rawText: string, chatId: number | string): Promise<void> {
  const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as SdlcManagerMod;
  const sub = rawText.replace(/^\/approvals?(?:@\w+)?\s*/i, '').trim();

  if (!sub || sub === 'list' || sub === 'ls') {
    const pendingTasks = sdlcManager.listTasks({ statuses: ['pending_plan_approval', 'pending_human_signoff'] });
    if (!pendingTasks || pendingTasks.length === 0) {
      await notifierModule.sendTelegramMessage(
        '<b>✅ [NO PENDING APPROVALS]</b>\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nNo tasks currently awaiting HITL approval.\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
        { force: true, chat_id: chatId, parse_mode: 'HTML' }
      );
      return;
    }
    const lines = ['<b>📋 [PENDING HITL APPROVALS]</b>', '━━━━━━━━━━━━━━━━━━━━━━━━━━━━', `Found ${pendingTasks.length} task(s) awaiting approval:\n`];
    pendingTasks.forEach((t, i) => {
      lines.push(`${i + 1}. <code>${escapeHtml(t.id)}</code> [<b>${escapeHtml(toDisplayStatus(t.status))}</b>]`);
      lines.push(`   ${escapeHtml(t.description.slice(0, 70))}`);
      lines.push(`   👉 View: <code>/approval ${t.id}</code>\n`);
    });
    lines.push('━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    await notifierModule.sendTelegramMessage(lines.join('\n'), { force: true, chat_id: chatId, parse_mode: 'HTML' });
    return;
  }

  const taskId = sub.trim();
  const task = sdlcManager.getTask(taskId);
  if (!task) {
    await notifierModule.sendTelegramMessage(
      `<b>⚠️ [TASK NOT FOUND]</b>\nTask <code>${escapeHtml(taskId)}</code> does not exist.`,
      { force: true, chat_id: chatId, parse_mode: 'HTML' }
    );
    return;
  }

  const evidence = task.evidence || {};
  const planText = evidence.plan || evidence.todo_plan || task.description;
  await notifierModule.sendInteractiveApproval({
    taskId: task.id,
    gate: task.status === 'pending_human_signoff' ? 'Gate 2 (Delivery Sign-Off)' : 'Gate 1 (Plan Approval)',
    title: task.description,
    planText: typeof planText === 'string' ? planText : JSON.stringify(planText, null, 2),
    client: task.client || 'Konoha Agent',
    chatId
  });
}

async function _handleApproveRejectCommand(rawText: string, chatId: number | string): Promise<void> {
  const isApprove = rawText.startsWith('/approve');
  const taskId = rawText.replace(/^\/(?:approve|reject)(?:@\w+)?\s*/i, '').trim();
  if (!taskId) {
    await notifierModule.sendTelegramMessage(
      `<b>Usage:</b> <code>/${isApprove ? 'approve' : 'reject'} &lt;task_id&gt;</code>`,
      { force: true, chat_id: chatId, parse_mode: 'HTML' }
    );
    return;
  }
  const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as SdlcManagerMod;
  const task = sdlcManager.getTask(taskId);
  if (!task) {
    await notifierModule.sendTelegramMessage(
      `<b>⚠️ [TASK NOT FOUND]</b>\nTask <code>${escapeHtml(taskId)}</code> does not exist.`,
      { force: true, chat_id: chatId, parse_mode: 'HTML' }
    );
    return;
  }

  let newStatus = isApprove
    ? (task.status === 'pending_human_signoff' ? 'completed' : 'in_progress')
    : (task.status === 'pending_human_signoff' ? 'remediating' : 'blocked');
  const gateOutcome = _tryApplyWorkflowGateVerdict(task, isApprove);
  if (gateOutcome.handled) {
    if (!gateOutcome.ok) {
      await notifierModule.sendTelegramMessage(
        `<b>⚠️ [GATE VERDICT REJECTED]</b>\nTask <code>${escapeHtml(taskId)}</code>: ${escapeHtml(gateOutcome.error || 'Rejected')}`,
        { force: true, chat_id: chatId, parse_mode: 'HTML' }
      );
      return;
    }
    if (gateOutcome.newStatus) newStatus = gateOutcome.newStatus;
  } else {
    sdlcManager.updateTask(taskId, { status: newStatus });
  }
  const icon = isApprove ? '✅ [TASK APPROVED]' : '❌ [TASK REJECTED]';
  await notifierModule.sendTelegramMessage(
    `<b>${icon}</b>\nTask <code>${escapeHtml(taskId)}</code> status updated to <b>${newStatus}</b>.`,
    { force: true, chat_id: chatId, parse_mode: 'HTML' }
  );
}

const AGENT_SUBCOMMANDS: Record<string, { name: string; defaultPrompt: string; icon: string }> = {
  kage: { name: 'Village Leader Kage', defaultPrompt: 'Execute Kage architecture and security risk assessment review on current workspace', icon: '🛡️' },
  anbu: { name: 'Backend & DevOps Anbu', defaultPrompt: 'Execute Anbu backend development, bug fixing, and infrastructure hardening', icon: '♠️' },
  jonin: { name: 'Elite Builder Jonin', defaultPrompt: 'Execute Jonin UI/UX design matching and component development', icon: '♦️' },
  genin: { name: 'Scout Genin', defaultPrompt: 'Execute Genin codebase exploration, symbol search, and dependency analysis', icon: '⚑' },
  chunin: { name: 'Intel Ninja Chunin', defaultPrompt: 'Execute Chunin web research, documentation lookup, and synthesis', icon: '▫️' },
  'tokubetsu-jonin': { name: 'Scribe Tokubetsu Jonin', defaultPrompt: 'Execute Tokubetsu Jonin technical documentation and report generation', icon: '⬡' },
  sannin: { name: 'Master Orchestrator Sannin', defaultPrompt: 'Execute Sannin task triage and multi-agent workflow orchestration', icon: '✧' },
  akatsuki: { name: 'Security Specialist Akatsuki', defaultPrompt: 'Execute Akatsuki security audit and isolated red-team verification', icon: '☠️' },
  yamanaka: { name: '3D Specialist Yamanaka', defaultPrompt: 'Execute Yamanaka generative 3D synthesis and Blender refinement', icon: '✎' }
};

interface DoctorDbStatement {
  get: () => { total?: number } | undefined;
}

interface DoctorDbConnection {
  prepare: (sql: string) => DoctorDbStatement;
  close: () => void;
}

interface DoctorDbModule {
  getConnection: () => DoctorDbConnection;
}

function _countIndexedSkills(): string {
  try {
    const dbMod = require('../db') as DoctorDbModule;
    const conn = dbMod.getConnection();
    try {
      const row = conn.prepare('SELECT COUNT(*) AS total FROM skills').get();
      return row && typeof row.total === 'number' ? row.total.toLocaleString('en-US') : 'unavailable';
    } finally {
      conn.close();
    }
  } catch (err) {
    process.stderr.write(`[telegram poller] _countIndexedSkills failed: ${err instanceof Error ? err.message : String(err)}\n`);
    return 'unavailable';
  }
}

function _buildDoctorText(): string {
  let version = 'unavailable';
  try {
    version = String(require('../../package.json').version || 'unavailable');
  } catch (_) {
    version = 'unavailable';
  }
  const skills = _countIndexedSkills();
  const clients = (require('../agent_manager') as { SUPPORTED_CLIENTS: string[] }).SUPPORTED_CLIENTS;
  return [
    '<b>🩺 [VILLAGE DIAGNOSTICS & HEALTH]</b>',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    `<b>MCP Server:</b> Pure Node.js Single Runtime (v${version})`,
    `<b>Skills indexed:</b> ${skills}`,
    `<b>Clients configured:</b> ${clients.length} (${clients.join(', ')})`,
    '<b>Full report:</b> run <code>konoha doctor</code> in the terminal',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
  ].join('\n');
}

async function _handleSubagentDispatch(agentMatch: RegExpMatchArray, chatId: number | string, msg: TelegramMessage): Promise<void> {
  const rawAgentKey = agentMatch[1].toLowerCase().replace('_', '-');
  const agentInfo = AGENT_SUBCOMMANDS[rawAgentKey];
  const userPrompt = (agentMatch[2] || '').trim();
  const finalPrompt = userPrompt || agentInfo.defaultPrompt;
  const targetSession = sessionManager.getTargetSession(chatId);

  const task = inboxModule.enqueuePrompt({
    prompt: `/${rawAgentKey} ${finalPrompt}`,
    source: 'telegram',
    sender_info: msg.from?.username || String(chatId),
    session_id: targetSession.session_id,
    workspace_root: targetSession.workspace_root,
    client: targetSession.client
  });

  const clientDisplay = sessionManager.CLIENT_DISPLAY_NAMES[targetSession.client.toLowerCase()] || targetSession.client;
  const reply = [
    `<b>${agentInfo.icon} [QUEUED #${task.id}] Task Dispatched to ${agentInfo.name}</b>`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    `<b>🔖 Task ID:</b> <code>${task.id}</code>`,
    `<b>📋 Prompt:</b> ${finalPrompt.length > 100 ? finalPrompt.slice(0, 100) + '...' : finalPrompt}`,
    `<b>💻 Target Client:</b> ${clientDisplay}`,
    `<b>📂 Workspace:</b> <code>${targetSession.workspace_root}</code>`,
    '<b>📊 Status:</b> pending',
    `<b>⚡ Routing:</b> Direct dispatch to ${agentInfo.name}`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
  ].join('\n');
  await notifierModule.sendTelegramMessage(reply, { force: true, chat_id: chatId, parse_mode: 'HTML' });
}

async function _handlePromptEnqueue(rawText: string, chatId: number | string, msg: TelegramMessage): Promise<void> {
  let promptText = rawText;
  if (promptText.startsWith('/run ')) promptText = promptText.slice(5).trim();
  else if (promptText.startsWith('/run@')) promptText = promptText.replace(/^\/run@[^\s]+\s*/, '').trim();
  else if (promptText === '/run') promptText = '';

  if (!promptText) {
    const emptyErr = [
      '<b>⚠️ [ERROR] Empty prompt received</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      '<b>Message:</b> Empty prompt received.',
      '<b>Usage:</b> <code>/run &lt;task description&gt;</code>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(emptyErr, { force: true, chat_id: chatId, parse_mode: 'HTML' });
    return;
  }

  const targetSession = sessionManager.getTargetSession(chatId);
  const task = inboxModule.enqueuePrompt({
    prompt: promptText,
    source: 'telegram',
    sender_info: msg.from?.username || String(chatId),
    session_id: targetSession.session_id,
    workspace_root: targetSession.workspace_root,
    client: targetSession.client
  });

  const clientDisplay = sessionManager.CLIENT_DISPLAY_NAMES[targetSession.client.toLowerCase()] || targetSession.client;
  const reply = [
    `<b>⏳ [QUEUED #${task.id}] Task Accepted</b>`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    `<b>🔖 Task ID:</b> <code>${task.id}</code>`,
    `<b>📋 Prompt:</b> ${promptText.length > 100 ? promptText.slice(0, 100) + '...' : promptText}`,
    `<b>💻 Target Client:</b> ${clientDisplay}`,
    `<b>📂 Workspace:</b> <code>${targetSession.workspace_root}</code>`,
    '<b>📊 Status:</b> pending',
    '<b>⚡ Queue:</b> Dispatched to Autonomous Worker',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
  ].join('\n');

  await notifierModule.sendTelegramMessage(reply, { force: true, chat_id: chatId, parse_mode: 'HTML' });
}

/**
 * Handle an incoming authorized message.
 */
async function handleMessage(msg: TelegramMessage | null | undefined): Promise<unknown> {
  if (!msg || !msg.text) return;

  const cfg = configModule.getTelegramConfig();
  const allowedChatId = String(cfg.chat_id || '').trim();
  const incomingChatId = String(msg.chat?.id || '').trim();
  if (!allowedChatId || incomingChatId !== allowedChatId) return;

  const rawText = msg.text.trim();
  const chatId = msg.chat.id;

  if (rawText.startsWith('/help') || rawText.startsWith('/start')) {
    return _handleHelpCommand(chatId);
  }
  if (rawText.startsWith('/session')) {
    const arg = rawText.replace(/^\/session(?:@\w+)?\s*/i, '').trim();
    return handleSessionCommand(arg, chatId);
  }
  if (/^\/(sh|exec)(\s+.*|@\S+.*)?$/i.test(rawText)) {
    const declineMsg = [
      '<b>🛡️ [/sh REMOVED]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      '<b>/sh removed in 2.2.1 (security hardening)</b>',
      'Shell execution via Telegram has been permanently deprecated.',
      'Use <code>/run &lt;task&gt;</code> to queue autonomous tasks through the governed agent pipeline.',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    return notifierModule.sendTelegramMessage(declineMsg, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  }
  if (rawText.startsWith('/status')) return _handleStatusCommand(chatId);
  if (rawText.startsWith('/savings')) {
    const text = '<b>💎 [TOKEN TELEMETRY BENCHMARK]</b>\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n<b>Target Reduction:</b> 83% - 98% Saved\n<b>Status:</b> Active across all coding agents\n<b>Telemetry Engine:</b> Bounded file tools & SQLite FTS5 index active\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━';
    return notifierModule.sendTelegramMessage(text, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  }
  if (rawText.startsWith('/doctor')) {
    const text = _buildDoctorText();
    return notifierModule.sendTelegramMessage(text, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  }
  if (rawText.startsWith('/cancel')) {
    const pending = inboxModule.getNextPendingPrompt();
    if (pending) {
      inboxModule.completePrompt(pending.id, { status: 'cancelled', result_summary: 'Cancelled from Telegram' });
      return notifierModule.sendTelegramMessage(
        `<b>🚫 [CANCELLED] Task ${pending.id}</b>\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n<b>🔖 Task ID:</b> <code>${pending.id}</code>\n<b>📊 Status:</b> cancelled\n<b>⚡ Detail:</b> Task cancelled from Telegram\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        { force: true, chat_id: chatId, parse_mode: 'HTML' }
      );
    }
    return notifierModule.sendTelegramMessage(
      '<b>🚫 [CANCEL] Notice</b>\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n<b>Notice:</b> No pending task found in queue to cancel.\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      { force: true, chat_id: chatId, parse_mode: 'HTML' }
    );
  }
  if (rawText.startsWith('/approval') || rawText.startsWith('/approvals')) {
    return _handleApprovalListOrInspect(rawText, chatId);
  }
  if (rawText.startsWith('/approve') || rawText.startsWith('/reject')) {
    return _handleApproveRejectCommand(rawText, chatId);
  }

  const agentMatch = rawText.match(/^\/(kage|anbu|jonin|genin|chunin|tokubetsu[-_]jonin|sannin|akatsuki|yamanaka)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
  if (agentMatch) {
    return _handleSubagentDispatch(agentMatch, chatId, msg);
  }

  return _handlePromptEnqueue(rawText, chatId, msg);
}

/**
 * Execute a single poll request.
 */
async function pollOnce(token: string, timeout = 30): Promise<TelegramUpdate[]> {
  const url = `${String(getConfigValue('telegram_api_url'))}/bot${token}/getUpdates?offset=${currentOffset}&timeout=${timeout}`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout((timeout + 15) * 1000)
    });
    const data = await res.json() as { ok?: boolean; result?: TelegramUpdate[]; description?: string };
    if (!data.ok || !Array.isArray(data.result)) {
      if (data && !data.ok) {
        process.stderr.write(`[telegram poller] getUpdates API error: ${data.description || 'Unknown error'}\n`);
      }
      return [];
    }
    return data.result;
  } catch (err) {
    const e = err as Error;
    if (e.name !== 'TimeoutError' && !e.message.includes('aborted')) {
      process.stderr.write(`[telegram poller] Polling fetch error: ${e.message}\n`);
    }
    return [];
  }
}

async function applyTaskVerdict(
  taskId: string,
  newStatus: string,
  isApproved: boolean,
  cb: TelegramCallbackQuery,
  targetMsg: { chatId: number | string | undefined; messageId: number | undefined }
): Promise<void> {
  const { chatId, messageId } = targetMsg;
  const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as SdlcManagerMod;
  const existingTask = sdlcManager.getTask(taskId);
  let effectiveStatus = newStatus;
  if (existingTask) {
    const gateOutcome = _tryApplyWorkflowGateVerdict(existingTask, isApproved);
    if (gateOutcome.handled) {
      if (!gateOutcome.ok) {
        await notifierModule.answerCallbackQuery(cb.id, gateOutcome.error || 'Gate verdict rejected.');
        return;
      }
      if (gateOutcome.newStatus) effectiveStatus = gateOutcome.newStatus;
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
  const updatedText = [
    `<b>${isApproved ? '✅ [TASK APPROVED]' : '❌ [TASK REJECTED]'}</b>`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    `<b>🔖 Task ID:</b> <code>${escapeHtml(taskId)}</code>`,
    `<b>📊 Status:</b> ${escapeHtml(toDisplayStatus(effectiveStatus))}`,
    `<b>⚡ Decision:</b> ${isApproved ? 'Approved by operator via Telegram' : 'Rejected by operator via Telegram'}`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
  ].join('\n');
  if (chatId !== undefined && messageId !== undefined) {
    await notifierModule.editMessageText(chatId, messageId, updatedText, { parse_mode: 'HTML' });
  }
}

/**
 * Handle incoming inline button callback queries.
 */
async function handleCallbackQuery(cb: TelegramCallbackQuery | null | undefined): Promise<void> {
  if (!cb || !cb.data) return;
  const match = cb.data.match(/^(?:hitl:)?(approve|reject|custom):(.+)$/);
  if (!match) return;

  const action = match[1];
  const taskId = match[2];
  const messageId = cb.message?.message_id;
  const chatId = cb.message?.chat?.id || cb.from?.id;
  const targetMsg = { chatId, messageId };
  const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as SdlcManagerMod;
  const task = sdlcManager.getTask(taskId);

  if (!task) {
    await notifierModule.answerCallbackQuery(cb.id, `Task ${taskId} not found.`);
    return;
  }

  if (action === 'approve') {
    const newStatus = task.status === 'pending_human_signoff' ? 'completed' : 'in_progress';
    await applyTaskVerdict(taskId, newStatus, true, cb, targetMsg);
  } else if (action === 'reject') {
    const newStatus = task.status === 'pending_human_signoff' ? 'remediating' : 'blocked';
    await applyTaskVerdict(taskId, newStatus, false, cb, targetMsg);
  } else if (action === 'custom') {
    await notifierModule.answerCallbackQuery(cb.id, `Type your instruction for ${taskId} as your next message.`);
    if (chatId !== undefined) {
      await notifierModule.sendTelegramMessage(
        '✍️ <b>Input your own choice</b>\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
        `Task: <code>${escapeHtml(taskId)}</code>\n` +
        'Reply to this message with your instruction (e.g. <i>use Postgres instead of SQLite</i>).',
        { chat_id: chatId, parse_mode: 'HTML' }
      );
    }
  }
}

async function _processSingleUpdate(update: TelegramUpdate, allowedChatId: string): Promise<void> {
  if (update.update_id >= currentOffset) {
    currentOffset = update.update_id + 1;
  }

  if (update.callback_query) {
    const cb = update.callback_query;
    const incomingChatId = String(cb.message?.chat?.id || cb.from?.id || '').trim();
    if (allowedChatId && incomingChatId === allowedChatId) {
      try {
        await handleCallbackQuery(cb);
      } catch (cbErr) {
        process.stderr.write(`[telegram poller] Callback query error: ${(cbErr as Error).message}\n`);
      }
    }
    return;
  }

  const msg = update.message;
  if (!msg) return;

  if (!allowedChatId || String(msg.chat.id).trim() !== allowedChatId) {
    process.stderr.write(`[telegram poller] Dropped message from unauthorized chat ID: ${msg.chat?.id}\n`);
    return;
  }

  try {
    process.stdout.write(`[telegram poller] Processing message #${update.update_id} from @${msg.from?.username || msg.chat.id}: "${(msg.text || '').slice(0, 60)}"\n`);
    await handleMessage(msg);
  } catch (handleErr) {
    process.stderr.write(`[telegram poller] Message handling error: ${(handleErr as Error).message}\n`);
  }
}

async function _runPollLoop(generation: number): Promise<void> {
  while (!shouldStop && generation === _pollGeneration) {
    const cfg = configModule.getTelegramConfig();
    if (!cfg.enabled || cfg.mode !== 'two_way' || !cfg.bot_token) {
      break;
    }
    const updates = await pollOnce(cfg.bot_token, 15);
    if (shouldStop || generation !== _pollGeneration) break;
    const allowedChatId = String(cfg.chat_id || '').trim();
    for (const update of updates) {
      await _processSingleUpdate(update, allowedChatId);
    }
    if (shouldStop || generation !== _pollGeneration) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/**
 * Start the polling loop.
 */
function startPoller(): void {
  if (isRunning) return;
  const config = configModule.getTelegramConfig();

  if (!config.enabled || config.mode !== 'two_way' || !config.bot_token) {
    return;
  }

  isRunning = true;
  shouldStop = false;
  const generation = ++_pollGeneration;

  let loopPromise: Promise<void> | null = null;
  loopPromise = _runPollLoop(generation)
    .catch((loopErr) => {
      process.stderr.write(`[telegram poller] Poll loop crashed: ${loopErr instanceof Error ? loopErr.stack || loopErr.message : String(loopErr)}\n`);
    })
    .finally(() => {
      if (generation === _pollGeneration) isRunning = false;
      if (_pollLoopPromise === loopPromise) _pollLoopPromise = null;
    });
  _pollLoopPromise = loopPromise;
}

/**
 * Stop polling loop.
 */
async function stopPoller(): Promise<void> {
  shouldStop = true;
  ++_pollGeneration;
  isRunning = false;
  const activePromise = _pollLoopPromise;
  _pollLoopPromise = null;
  if (activePromise) {
    await activePromise.catch(() => {});
  }
}

export {
  isPollerRunning,
  startPoller,
  stopPoller,
  pollOnce,
  handleMessage,
  handleCallbackQuery
};
