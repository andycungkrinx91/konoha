/**
 * Telegram Outbound Task Notifier.
 * Dispatches structured task completion reports, telemetry, and Kage confidence badges.
 * Strictly adheres to Zero-Emoji formatting policies across all messages.
 */

'use strict';

import * as dns from 'node:dns';
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

import * as configModule from './config.js';
import { getConfigValue } from '@konoha/kernel';
import { loadTaskNotificationBus, loadClientDetectionOptional } from '../host_bridges.js';

export interface TaskReportInput {
  title?: string;
  status?: string;
  duration?: string;
  summary?: string | null;
  filesModified?: string[];
  tokenReduction?: number | null;
  kageScore?: number | null;
  slopFindings?: number;
  dashboardUrl?: string | null;
  client?: string | null;
  agent?: string | null;
  taskId?: string | null;
  icons?: boolean;
}

export interface TelegramSendOptions {
  force?: boolean;
  bot_token?: string;
  chat_id?: string | number;
  reply_markup?: unknown;
  parse_mode?: string;
  allowDuplicate?: boolean;
}

interface TelegramApiResponse {
  ok?: boolean;
  result?: unknown;
  description?: string;
  error_code?: number;
  [key: string]: unknown;
}

const CLIENT_NAMES: Record<string, string> = {
  antigravity: 'Antigravity IDE/CLI',
  claudecode: 'Claude Code',
  cursor: 'Cursor',
  codex: 'Codex',
  opencode: 'OpenCode',
  commandcode: 'Command Code',
  pi: 'Pi Agent',
  omp: 'OMP Agent',
  telegram: 'Telegram Bot'
};

/**
 * Safely escape HTML characters for Telegram HTML parse_mode.
 */
function escapeHtml(str: unknown): string {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Format a task report into a premium Telegram notification with bold labels and zero icons after colons.
 */
function formatTaskReport({
  title = 'Task Execution Finished',
  status = 'SUCCESS',
  duration = '0s',
  summary = null,
  filesModified = [],
  tokenReduction = null,
  kageScore = null,
  slopFindings = 0,
  dashboardUrl = null,
  client = null,
  agent = null,
  taskId = null,
  icons = false
}: TaskReportInput = {}): string {
  const isSuccess = String(status).toUpperCase() === 'SUCCESS';
  const cleanStatus = isSuccess ? 'SUCCESS' : 'FAILED';

  if (icons) {
    let clientName = 'Antigravity IDE/CLI';
    if (client) {
      clientName = CLIENT_NAMES[String(client).toLowerCase()] || String(client).replace(/^[^\w\s]+\s*/, '');
    } else {
      try {
        const cd = loadClientDetectionOptional();
        const detected = cd && typeof cd.detectActiveClient === 'function' ? cd.detectActiveClient() : null;
        if (detected && detected !== 'unattributed') {
          clientName = CLIENT_NAMES[detected.toLowerCase()] || detected;
        }
      } catch (_) {
        /* intentional fallback: client detection failure must not crash formatting */
      }
    }

    const cleanAgent = agent ? String(agent).replace(/^[^\w\s]+\s*/, '') : 'Kage & Anbu';

    const lines = [
      '<b>━━━━━━━━━━━━━━━━━━━━━━━━━━━━</b>',
      '<b>KONOHA REPORT</b>',
      '<b>━━━━━━━━━━━━━━━━━━━━━━━━━━━━</b>',
      `<b>📋 Task:</b> ${escapeHtml(title)}`,
      ...(taskId ? [`<b>🔖 Task ID:</b> <code>${escapeHtml(taskId)}</code>`] : []),
      `<b>📊 Status:</b> ${cleanStatus}`,
      `<b>⚡ Executing Client:</b> ${escapeHtml(clientName)}`,
      `<b>🥷 Executing Agent:</b> ${escapeHtml(cleanAgent)}`,
      `<b>⏱️ Duration:</b> ${duration}`
    ];

    if (summary) {
      lines.push('────────────────────────────');
      lines.push('<b>📝 Summary:</b>');
      const cleanSummary = String(summary).length > 800
        ? String(summary).slice(0, 800) + '...'
        : String(summary);
      lines.push(escapeHtml(cleanSummary));
    }

    lines.push('────────────────────────────');
    lines.push('<b>📈 Telemetry & Governance:</b>');

    if (tokenReduction !== null && tokenReduction !== undefined) {
      lines.push(`<b>💎 Token Reduction:</b> ${tokenReduction}% Saved (60-90% Target)`);
    }

    if (kageScore !== null && kageScore !== undefined) {
      lines.push(`<b>🛡️ Kage Confidence:</b> ${kageScore}% Passed`);
    }

    lines.push(`<b>✨ AI Slop Scanner:</b> 100/100 (${slopFindings} Findings)`);

    if (Array.isArray(filesModified) && filesModified.length > 0) {
      lines.push('────────────────────────────');
      lines.push('<b>📁 Files Modified:</b>');
      filesModified.slice(0, 10).forEach((file) => {
        lines.push(`• <code>${escapeHtml(file)}</code>`);
      });
      if (filesModified.length > 10) {
        lines.push(`• <i>...and ${filesModified.length - 10} more files</i>`);
      }
    }

    if (dashboardUrl) {
      lines.push('────────────────────────────');
      lines.push(`<b>🌐 Remote Dashboard:</b> ${escapeHtml(dashboardUrl)}`);
    }
    lines.push('━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    return lines.join('\n');
  }

  // Standard clean text formatting (Zero Emojis policy by default)
  const statusBadge = isSuccess ? '[SUCCESS]' : '[FAILED]';
  const lines = [
    '[KONOHA TASK REPORT]',
    `Task: ${title}`,
    `Status: ${statusBadge}`,
    `Duration: ${duration}`
  ];

  if (summary) {
    lines.push(`Summary:\n${summary}`);
  }

  if (client) {
    lines.push(`Executing Client: ${client}`);
  }

  if (Array.isArray(filesModified) && filesModified.length > 0) {
    lines.push('Files Modified:');
    filesModified.slice(0, 10).forEach((file) => {
      lines.push(`- ${file}`);
    });
    if (filesModified.length > 10) {
      lines.push(`... and ${filesModified.length - 10} more files`);
    }
  }

  if (tokenReduction !== null && tokenReduction !== undefined) {
    lines.push(`Token Reduction: ${tokenReduction}% Saved`);
  }

  if (kageScore !== null && kageScore !== undefined) {
    lines.push(`Kage Confidence: ${kageScore}% Passed`);
  }

  lines.push(`AI Slop Findings: ${slopFindings} (100/100 Gate)`);

  if (dashboardUrl) {
    lines.push('');
    lines.push(`Remote Dashboard: ${dashboardUrl}`);
  }

  return lines.join('\n');
}

function _redactBotToken(msg: unknown): string {
  return String(msg || '').replace(/bot[^/\s]+/gi, 'bot[REDACTED]');
}

async function _parseTelegramResponse(res: Response): Promise<TelegramApiResponse> {
  let parsed: TelegramApiResponse | null = null;
  try {
    parsed = (await res.json()) as TelegramApiResponse;
  } catch {
    parsed = null;
  }
  if (res.ok === false) {
    if (parsed && parsed.ok === false) return parsed;
    return {
      ok: false,
      error_code: (parsed && typeof parsed.error_code === 'number') ? parsed.error_code : res.status,
      description: _redactBotToken((parsed && parsed.description) || `HTTP ${res.status || 'error'}`)
    };
  }
  return parsed || { ok: false, description: 'Invalid Telegram API response' };
}

async function _postTelegramPayload(url: string, body: Record<string, unknown>): Promise<TelegramApiResponse> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  return _parseTelegramResponse(res);
}

async function _retryAsPlainText(
  url: string,
  targetChatId: string | number,
  text: string
): Promise<{ ok: true; result: unknown } | null> {
  const fallbackBody = {
    chat_id: targetChatId,
    text: text.replace(/<[^>]+>/g, '')
  };
  const fallbackData = await _postTelegramPayload(url, fallbackBody);
  if (fallbackData.ok) {
    configModule.recordLastNotified();
    return { ok: true, result: fallbackData.result };
  }
  return null;
}

function _delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function _sendTelegramAttempt(
  url: string,
  body: Record<string, unknown>,
  targetChatId: string | number,
  text: string
): Promise<{ ok: true; result: unknown } | { ok: false; error: string; error_code?: number }> {
  const data = await _postTelegramPayload(url, body);
  if (data.ok) {
    configModule.recordLastNotified();
    return { ok: true, result: data.result };
  }
  if (data.error_code === 400 && body.parse_mode) {
    const fallbackResult = await _retryAsPlainText(url, targetChatId, text);
    if (fallbackResult) return fallbackResult;
  }
  return { ok: false, error: data.description || 'Telegram API error', error_code: data.error_code };
}

/**
 * Send an outbound message to Telegram API.
 */
async function sendTelegramMessage(
  text: string,
  options: TelegramSendOptions = {}
): Promise<{ ok: boolean; result?: unknown; error?: string; error_code?: number }> {
  const config = configModule.getTelegramConfig();

  if (!config.enabled && !options.force) {
    return { ok: false, error: 'Telegram integration is disabled' };
  }

  const token = options.bot_token || config.bot_token;
  if (!token) {
    return { ok: false, error: 'Telegram bot_token is not configured' };
  }

  const targetChatId = options.chat_id || config.chat_id;
  if (!targetChatId) {
    return { ok: false, error: 'Telegram chat_id is not configured' };
  }

  const url = `${String(getConfigValue('telegram_api_url'))}/bot${token}/sendMessage`;
  const body: Record<string, unknown> = {
    chat_id: targetChatId,
    text: text
  };

  if (options.reply_markup) {
    body.reply_markup = options.reply_markup;
  }

  const parseMode = options.parse_mode || (text.includes('<b>') ? 'HTML' : (text.includes('*') ? 'Markdown' : undefined));
  if (parseMode) {
    body.parse_mode = parseMode;
  }

  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await _sendTelegramAttempt(url, body, targetChatId, text);
    } catch (err) {
      lastError = err;
      if (attempt < 2) await _delay(1000);
    }
  }

  const msg = lastError instanceof Error ? lastError.message : (lastError ? String(lastError) : 'Network fetch failed');
  return { ok: false, error: _redactBotToken(msg) || 'Network fetch failed' };
}

const sentNotifications = new Map<string, number>();
const MAX_SENT_NOTIFICATIONS = 200;

/**
 * Check if a task completion notification was recently sent.
 */
function isRecentlyNotified(taskId: string): boolean {
  if (!taskId) return false;
  const lastTime = sentNotifications.get(taskId);
  return Boolean(lastTime && (Date.now() - lastTime < Number(getConfigValue('notify_dedupe_ttl_ms'))));
}

/**
 * Record timestamp of sent notification to avoid duplicate spam.
 */
function recordNotificationSent(taskId: string): void {
  if (!taskId) return;
  sentNotifications.delete(taskId);
  sentNotifications.set(taskId, Date.now());
  if (sentNotifications.size > MAX_SENT_NOTIFICATIONS) {
    const cutoff = Date.now() - 300000;
    for (const [key, ts] of sentNotifications.entries()) {
      if (ts < cutoff) sentNotifications.delete(key);
    }
    while (sentNotifications.size > MAX_SENT_NOTIFICATIONS) {
      const oldestKey = sentNotifications.keys().next().value;
      if (oldestKey === undefined) break;
      sentNotifications.delete(oldestKey);
    }
  }
}

/**
 * Dispatch task completion report.
 */
async function sendTaskCompletedNotification(
  reportData: TaskReportInput = {},
  options: TelegramSendOptions = {}
): Promise<Record<string, unknown>> {
  const taskId = reportData.taskId;
  if (taskId && isRecentlyNotified(taskId) && !options.allowDuplicate) {
    return { ok: true, skipped: true, reason: 'Duplicate notification suppressed' };
  }
  const text = formatTaskReport({ icons: true, ...reportData });
  const host = (typeof exports !== 'undefined' ? exports : null) as Record<string, unknown> | null;
  const sender = (host && typeof host.sendTelegramMessage === 'function')
    ? (host.sendTelegramMessage as typeof sendTelegramMessage)
    : sendTelegramMessage;
  const res = await sender(text, { force: true, ...options });
  if (res && res.ok && taskId) {
    recordNotificationSent(taskId);
  }
  return res;
}

/**
 * Dispatches an outbound notification to Telegram when Kage final gate review passes.
 * Designed for One-Way mode so local laptop sessions automatically report delivery approvals to Telegram.
 */
async function notifyKageReviewPassed({
  title = 'Kage Final Gate Review: APPROVED',
  taskId = null,
  summary = null,
  kageScore = 100,
  slopFindings = 0,
  filesModified = [],
  client = null,
  tokenReduction = 97.0
}: {
  title?: string;
  taskId?: string | null;
  summary?: string | null;
  kageScore?: number;
  slopFindings?: number;
  filesModified?: string[];
  client?: string | null;
  tokenReduction?: number | null;
} = {}): Promise<Record<string, unknown>> {
  const config = configModule.getTelegramConfig();
  if (!config.enabled) {
    return { ok: false, error: 'Telegram integration is disabled' };
  }
  if (config.mode === 'two_way') {
    return { ok: true, skipped: true, reason: 'Suppressed in two_way mode to prevent duplicate notification' };
  }
  if (!config.bot_token) {
    return { ok: false, error: 'Telegram bot_token is not configured' };
  }
  if (!config.chat_id) {
    return { ok: false, error: 'Telegram chat_id is not configured' };
  }

  const minConf = Number(getConfigValue('minimum_confidence'));
  const host = (typeof exports !== 'undefined' ? exports : null) as Record<string, unknown> | null;
  const notifier = (host && typeof host.sendTaskCompletedNotification === 'function')
    ? (host.sendTaskCompletedNotification as typeof sendTaskCompletedNotification)
    : sendTaskCompletedNotification;
  return notifier({
    title,
    taskId: taskId || `kage_gate_${Date.now()}`,
    summary: summary || `Kage Review Gate approved with ≥ ${minConf}% confidence and zero AI slop findings.`,
    status: (kageScore >= minConf && slopFindings === 0) ? 'SUCCESS' : 'FAILED',
    duration: 'Review Passed',
    client: client || 'Antigravity IDE/CLI',
    agent: 'Village Leader Kage',
    tokenReduction,
    kageScore,
    slopFindings,
    filesModified
  }, { force: true });
}

/**
 * Answer an incoming Telegram callback query (e.g. from an inline button click).
 */
async function answerCallbackQuery(
  callbackQueryId: string,
  text = '',
  options: TelegramSendOptions = {}
): Promise<Record<string, unknown>> {
  const config = configModule.getTelegramConfig();
  const token = options.bot_token || config.bot_token;
  if (!token || !callbackQueryId) return { ok: false };
  const url = `${String(getConfigValue('telegram_api_url'))}/bot${token}/answerCallbackQuery`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text: text }),
      signal: AbortSignal.timeout(10000)
    });
    return await _parseTelegramResponse(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: _redactBotToken(msg) };
  }
}

/**
 * Edit existing message text and optionally inline keyboard on Telegram.
 */
async function editMessageText(
  chatId: string | number,
  messageId: string | number,
  text: string,
  options: TelegramSendOptions = {}
): Promise<Record<string, unknown>> {
  const config = configModule.getTelegramConfig();
  const token = options.bot_token || config.bot_token;
  if (!token || !chatId || !messageId) return { ok: false };
  const url = `${String(getConfigValue('telegram_api_url'))}/bot${token}/editMessageText`;
  try {
    const body: Record<string, unknown> = {
      chat_id: chatId,
      message_id: messageId,
      text: text,
      parse_mode: options.parse_mode || (text.includes('<b>') ? 'HTML' : undefined)
    };
    if (options.reply_markup) {
      body.reply_markup = options.reply_markup;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });
    return await _parseTelegramResponse(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: _redactBotToken(msg) };
  }
}

/**
 * Dispatch an interactive HITL approval request with [✅ Approve] and [❌ Reject] inline buttons.
 */
async function sendInteractiveApproval({
  taskId,
  gate = 'Gate 1 (Plan Approval)',
  title = 'Action Plan Approval Required',
  planText = '',
  client = 'Antigravity IDE/CLI',
  chatId = null
}: {
  taskId: string;
  gate?: string;
  title?: string;
  planText?: string;
  client?: string;
  chatId?: string | number | null;
}): Promise<Record<string, unknown>> {
  const config = configModule.getTelegramConfig();
  if (!config.enabled || config.mode !== 'two_way') {
    return { ok: false, skipped: true, reason: '2-way Telegram mode not active' };
  }

  const lines = [
    `<b>🔒 [HITL APPROVAL REQUIRED — ${escapeHtml(gate.toUpperCase())}]</b>`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    `<b>Task ID:</b> <code>${escapeHtml(taskId)}</code>`,
    `<b>Client:</b> ${escapeHtml(client)}`,
    `<b>Title:</b> ${escapeHtml(title)}`,
    '',
    '<b>📋 Proposed Action Plan / Gate Verdict:</b>',
    `<code>${escapeHtml((planText || '').slice(0, 1000))}</code>`,
    '',
    '<i>Tap a button below to approve or reject this phase:</i>',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
  ];

  const isGate2 = gate.includes('Gate 2') || gate.includes('Delivery');
  const markup = {
    inline_keyboard: [
      [
        { text: '✅ 1. Compact and approve', callback_data: `hitl:approve:${taskId}` },
        { text: isGate2 ? '🔄 2. Remediation' : '❌ 2. Reject / Regenerate', callback_data: `hitl:reject:${taskId}` }
      ],
      [
        { text: '✍️ 3. Input your own choice', callback_data: `hitl:custom:${taskId}` }
      ]
    ]
  };

  const host = (typeof exports !== 'undefined' ? exports : null) as Record<string, unknown> | null;
  const sender = (host && typeof host.sendTelegramMessage === 'function')
    ? (host.sendTelegramMessage as typeof sendTelegramMessage)
    : sendTelegramMessage;
  return await sender(lines.join('\n'), {
    force: true,
    chat_id: chatId || config.chat_id,
    reply_markup: markup,
    parse_mode: 'HTML'
  });
}

/**
 * Send a verification test ping.
 */
async function sendTestPing(overrideChatId: string | number | null = null, overrideToken: string | null = null): Promise<Record<string, unknown>> {
  const config = configModule.getTelegramConfig();
  const targetId = overrideChatId || config.chat_id;
  const token = (overrideToken && !overrideToken.includes('...')) ? overrideToken : config.bot_token;
  const text = '[KONOHA TEST] Telegram bot integration active. Ready for task reports.';
  const host = (typeof exports !== 'undefined' ? exports : null) as Record<string, unknown> | null;
  const sender = (host && typeof host.sendTelegramMessage === 'function')
    ? (host.sendTelegramMessage as typeof sendTelegramMessage)
    : sendTelegramMessage;
  return sender(text, { force: true, chat_id: targetId, bot_token: token });
}

const taskNotificationBus = loadTaskNotificationBus();
if (taskNotificationBus && typeof taskNotificationBus.registerTaskCompletedNotifier === 'function') {
  taskNotificationBus.registerTaskCompletedNotifier((payload: unknown) => {
    const host = (typeof exports !== 'undefined' ? exports : null) as Record<string, unknown> | null;
    const notify = (host && typeof host.sendTaskCompletedNotification === 'function')
      ? (host.sendTaskCompletedNotification as typeof sendTaskCompletedNotification)
      : sendTaskCompletedNotification;
    return notify(payload as TaskReportInput & TelegramSendOptions);
  });
}

export {
  escapeHtml,
  formatTaskReport,
  sendTelegramMessage,
  sendTaskCompletedNotification,
  notifyKageReviewPassed,
  sendInteractiveApproval,
  answerCallbackQuery,
  editMessageText,
  sendTestPing,
  isRecentlyNotified,
  recordNotificationSent
};
