'use strict';

/**
 * Telegram `/session` command handlers.
 * Split out of poller.ts to keep each module under the 700-line cap.
 */

import * as sessionManager from './session_manager.js';
import * as notifierModule from './notifier.js';

function escapeHtml(str: unknown): string {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

interface SessionDetails {
  client: string;
  workspace_root: string;
  session_id: string;
}

async function _deleteSession(chatId: number | string, sub: string): Promise<void> {
  const delRes = sessionManager.deleteSession(chatId, sub);
  if (delRes.success && delRes.removedSession) {
    const sess = delRes.removedSession as SessionDetails;
    const clientName = sessionManager.CLIENT_DISPLAY_NAMES[sess.client.toLowerCase()] || sess.client;
    const confirmMsg = [
      '<b>🗑️ [SESSION REMOVED]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `<b>💻 Client:</b> ${escapeHtml(clientName)}`,
      `<b>📂 Workspace:</b> <code>${escapeHtml(sess.workspace_root)}</code>`,
      `<b>🔖 Session ID:</b> <code>${escapeHtml(sess.session_id)}</code>`,
      `<b>📊 Remaining Active Sessions:</b> ${escapeHtml(delRes.totalSessions)}`,
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(confirmMsg, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  } else {
    const errReply = [
      '<b>⚠️ [SESSION DELETE ERROR]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `<b>Message:</b> ${escapeHtml(delRes.error)}`,
      '<b>Usage:</b> <code>/session delete &lt;number&gt;</code>',
      '<b>Example:</b> <code>/session delete 2</code>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(errReply, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  }
}

async function _createSession(chatId: number | string, sub: string): Promise<void> {
  if (!sub) {
    const helpMsg = [
      '<b>⚠️ [MISSING ARGUMENTS]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      '<b>Usage:</b> <code>/session create &lt;client&gt; &lt;path&gt;</code>',
      '<b>Clients:</b> <code>agy, antigravity, claude, codex, pi, opencode, commandcode, omp</code>',
      '<b>Example:</b> <code>/session create agy /home/user/myproject</code>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(helpMsg, { force: true, chat_id: chatId, parse_mode: 'HTML' });
    return;
  }

  const match = sub.match(/^([^\s]+)\s+(.+)$/);
  if (!match) {
    const helpMsg = [
      '<b>⚠️ [MISSING WORKSPACE PATH]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `<b>Message:</b> Client "${escapeHtml(sub)}" specified, but workspace directory path is missing.`,
      '<b>Usage:</b> <code>/session create &lt;client&gt; &lt;path&gt;</code>',
      '<b>Clients:</b> <code>agy, antigravity, claude, codex, pi, opencode, commandcode, omp</code>',
      '<b>Example:</b> <code>/session create agy /home/user/myproject</code>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(helpMsg, { force: true, chat_id: chatId, parse_mode: 'HTML' });
    return;
  }

  const createRes = sessionManager.createSession(chatId, match[1].trim(), match[2].trim());
  if (createRes.success && createRes.session) {
    const sess = createRes.session as SessionDetails;
    const clientName = sessionManager.CLIENT_DISPLAY_NAMES[sess.client.toLowerCase()] || sess.client;
    const confirmMsg = [
      '<b>🎛️ [SESSION CREATED & TARGETED]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `<b>💻 Target Client:</b> ${escapeHtml(clientName)}`,
      `<b>📂 Workspace Root:</b> <code>${escapeHtml(sess.workspace_root)}</code>`,
      `<b>🔖 Session ID:</b> <code>${escapeHtml(sess.session_id)}</code>`,
      `<b>🔢 Session Index:</b> <code>#${escapeHtml(createRes.index)}</code> (of ${escapeHtml(createRes.totalSessions)})`,
      '<b>⚡ Status:</b> Active for all subsequent /run commands',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(confirmMsg, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  } else {
    const errReply = [
      '<b>⚠️ [SESSION CREATION ERROR]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `<b>Message:</b> ${escapeHtml(createRes.error)}`,
      '<b>Usage:</b> <code>/session create &lt;client&gt; &lt;path&gt;</code>',
      '<b>Clients:</b> <code>agy, antigravity, claude, codex, pi, opencode, commandcode, omp</code>',
      '<b>Example:</b> <code>/session create agy /home/user/myproject</code>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(errReply, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  }
}

async function handleSessionCommand(arg: string, chatId: number | string): Promise<void> {
  if (!arg || arg === 'list' || arg === 'ls') {
    const listText = sessionManager.formatSessionList(chatId);
    await notifierModule.sendTelegramMessage(listText, { force: true, chat_id: chatId, parse_mode: 'HTML' });
    return;
  }

  if (/^(delete|del|rm|remove)\b/i.test(arg)) {
    const sub = arg.replace(/^(delete|del|rm|remove)\s*/i, '').trim();
    await _deleteSession(chatId, sub);
    return;
  }

  if (/^(create|add)\b/i.test(arg)) {
    const sub = arg.replace(/^(create|add)\s*/i, '').trim();
    await _createSession(chatId, sub);
    return;
  }

  const setRes = sessionManager.setTargetSession(chatId, arg);
  if (setRes.success && 'session' in setRes && setRes.session) {
    const sess = setRes.session;
    const clientName = sessionManager.CLIENT_DISPLAY_NAMES[sess.client.toLowerCase()] || sess.client;
    const confirmMsg = [
      '<b>🎛️ [TARGET SESSION UPDATED]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `<b>💻 Target Client:</b> ${escapeHtml(clientName)}`,
      `<b>📂 Workspace Root:</b> <code>${escapeHtml(sess.workspace_root)}</code>`,
      `<b>🔖 Session ID:</b> <code>${escapeHtml(sess.session_id)}</code>`,
      '<b>⚡ Status:</b> Active for all subsequent /run commands',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(confirmMsg, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  } else {
    const errText = 'error' in setRes ? setRes.error : 'Unknown session error';
    const errReply = [
      '<b>⚠️ [INVALID SESSION NUMBER]</b>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `<b>Message:</b> ${escapeHtml(errText)}`,
      '<b>Usage:</b> <code>/session &lt;number&gt;</code>',
      '<b>Example:</b> <code>/session 1</code> or <code>/session 2</code>',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━'
    ].join('\n');
    await notifierModule.sendTelegramMessage(errReply, { force: true, chat_id: chatId, parse_mode: 'HTML' });
  }
}

export { escapeHtml, handleSessionCommand };
