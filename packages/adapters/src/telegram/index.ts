/**
 * @konoha/adapters/telegram — Two-way Telegram bot long-poller, HITL gate actions, session manager.
 */

import * as config from './config.js';
import * as notifier from './notifier.js';
import * as poller from './poller.js';
import * as pollerGates from './poller_gates.js';
import * as pollerSessions from './poller_sessions.js';
import * as sessionCommands from './session_commands.js';
import * as sessionManager from './session_manager.js';

export {
  config,
  notifier,
  poller,
  pollerGates,
  pollerSessions,
  sessionCommands,
  sessionManager
};

export type { TelegramConfigRecord, SaveTelegramConfigInput } from './config.js';
export type { TaskReportInput, TelegramSendOptions } from './notifier.js';
export type { GateTaskRecord, GateCallbackQueryLike, GateSdlcManagerMod } from './poller_gates.js';
export type { TelegramMessage, TelegramCallbackQuery } from './poller.js';
export type { ActiveSessionEntry, SessionTarget } from './session_manager.js';
export type { SessionRow, SessionCommandHelpers } from './session_commands.js';

export const {
  getTelegramConfig,
  saveTelegramConfig,
  setTelegramEnabled,
  recordLastNotified
} = config;

export const {
  isPollerRunning,
  startPoller,
  stopPoller,
  pollOnce,
  handleMessage,
  handleCallbackQuery
} = poller;

export const {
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
} = notifier;

export const {
  CLIENT_DISPLAY_NAMES,
  CANONICAL_CLIENT_MAP,
  ensureTable,
  isRealWorkspace,
  isSessionAlive,
  touchCurrentSession,
  getActiveSessions,
  getTargetSession,
  setTargetSession,
  createSession,
  deleteSession,
  formatSessionList,
  formatTimeAgo,
  ompSessionKey
} = sessionManager;
