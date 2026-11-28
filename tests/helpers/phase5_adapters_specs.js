'use strict';

/**
 * Phase 5 extracted @konoha/adapters module manifest for test_monorepo_layer_packages.
 */
function buildPhase5AdaptersSpecs(adaptersDist) {
  const a = (srcRel, nsKey, expectedKeys, extra = {}) => ({
    srcRel,
    pkgName: '@konoha/adapters',
    pkgDist: adaptersDist,
    pkgSelect: (pkg) => pkg.telegram[nsKey],
    expectedKeys,
    strictIdentity: true,
    ...extra
  });

  return [
    a('telegram/config', 'config', [
      'getTelegramConfig', 'recordLastNotified', 'saveTelegramConfig', 'setTelegramEnabled'
    ]),
    a('telegram/notifier', 'notifier', [
      'answerCallbackQuery', 'editMessageText', 'escapeHtml', 'formatTaskReport',
      'isRecentlyNotified', 'notifyKageReviewPassed', 'recordNotificationSent',
      'sendInteractiveApproval', 'sendTaskCompletedNotification', 'sendTelegramMessage',
      'sendTestPing'
    ]),
    a('telegram/poller_gates', 'pollerGates', [
      'applyTaskVerdict', 'isGatedWorkflowTask', 'tryApplyWorkflowGateVerdict'
    ]),
    a('telegram/poller_sessions', 'pollerSessions', [
      'escapeHtml', 'handleSessionCommand'
    ]),
    a('telegram/poller', 'poller', [
      'handleCallbackQuery', 'handleMessage', 'isPollerRunning', 'pollOnce',
      'startPoller', 'stopPoller'
    ]),
    a('telegram/session_commands', 'sessionCommands', [
      'createSession', 'deleteSession', 'formatSessionList'
    ]),
    a('telegram/session_manager', 'sessionManager', [
      'CANONICAL_CLIENT_MAP', 'CLIENT_DISPLAY_NAMES', 'createSession',
      'deleteSession', 'ensureTable', 'formatSessionList', 'formatTimeAgo',
      'getActiveSessions', 'getTargetSession', 'isRealWorkspace', 'isSessionAlive',
      'ompSessionKey', 'setTargetSession', 'touchCurrentSession'
    ])
  ];
}

module.exports = { buildPhase5AdaptersSpecs };
