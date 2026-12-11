'use strict';

import type { IncomingMessage, ServerResponse } from 'node:http';

/** Broadcast helper every integration route reports through. */
type BroadcastEvent = (event: string, payload: Record<string, unknown>) => void;

const {
  sendSafeError,
  sendJson,
  parseBody
} = require('./common');

let lastTelegramPingTime = 0;

function _syncTelegramTwoWayRuntime(enabled: boolean, mode: string, botToken: string): { pollerRunning: boolean; workerRunning: boolean } {
  const poller = require('../../../telegram/poller.js');
  const { queueWorker } = require('@konoha/domain') as {
    queueWorker?: { startWorker?: (o?: { unref?: boolean }) => void; stopWorker?: () => void; isWorkerRunning?: () => boolean };
  };
  if (enabled && mode === 'two_way' && botToken) {
    require('../../../telegram/notifier.js');
    if (process.env.KONOHA_DISABLE_TELEGRAM_POLLER !== '1') {
      poller.startPoller();
      queueWorker?.startWorker?.({ unref: true });
    } else {
      queueWorker?.stopWorker?.();
    }
  } else {
    queueWorker?.stopWorker?.();
  }
  return {
    pollerRunning: Boolean(poller.isPollerRunning()),
    workerRunning: Boolean(queueWorker?.isWorkerRunning?.())
  };
}

async function handleTelegramRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
  broadcastEvent: BroadcastEvent
): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/v1/telegram/config') {
    try {
      const tgConfig = require('../../../telegram/config.js');
      const poller = require('../../../telegram/poller.js');
      const { queueWorker } = require('@konoha/domain') as { queueWorker?: { isWorkerRunning?: () => boolean } };
      const cfg = tgConfig.getTelegramConfig();
      const maskedToken = cfg.bot_token ? `${cfg.bot_token.slice(0, 8)}...` : '';
      return sendJson(res, 200, {
        ok: true, ...cfg, bot_token: maskedToken, bot_token_masked: maskedToken,
        webhook_secret: cfg.webhook_secret ? '******' : '', has_token: Boolean(cfg.bot_token),
        poller_running: poller.isPollerRunning(),
        worker_running: Boolean(queueWorker?.isWorkerRunning?.())
      });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/telegram/config') {
    try {
      const tgConfig = require('../../../telegram/config.js');
      const poller = require('../../../telegram/poller.js');
      const body = await parseBody(req);
      const updated = tgConfig.saveTelegramConfig(body);
      await poller.stopPoller();
      const rt = _syncTelegramTwoWayRuntime(Boolean(updated.enabled), updated.mode, updated.bot_token);
      const maskedToken = updated.bot_token ? `${updated.bot_token.slice(0, 8)}...` : '';
      const maskedConfig = { ...updated, bot_token: maskedToken, bot_token_masked: maskedToken, webhook_secret: updated.webhook_secret ? '******' : '', has_token: Boolean(updated.bot_token) };
      broadcastEvent('telegram_updated', { action: 'config', config: maskedConfig, poller_running: rt.pollerRunning, worker_running: rt.workerRunning });
      return sendJson(res, 200, { ok: true, config: maskedConfig, poller_running: rt.pollerRunning, worker_running: rt.workerRunning });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/telegram/test') {
    const now = Date.now();
    if (now - lastTelegramPingTime < 3000) return sendJson(res, 429, { ok: false, error: 'Rate limit: Please wait 3 seconds between test pings' });
    lastTelegramPingTime = now;
    try {
      const tgNotifier = require('../../../telegram/notifier.js');
      const body = await parseBody(req);
      return sendJson(res, 200, await tgNotifier.sendTestPing(body.chat_id || null, body.bot_token || null));
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/telegram/enable') {
    try {
      const tgConfig = require('../../../telegram/config.js');
      const poller = require('../../../telegram/poller.js');
      tgConfig.setTelegramEnabled(true);
      const cfg = tgConfig.getTelegramConfig();
      await poller.stopPoller();
      const rt = _syncTelegramTwoWayRuntime(Boolean(cfg.enabled), cfg.mode, cfg.bot_token);
      broadcastEvent('telegram_updated', { action: 'enable', poller_running: rt.pollerRunning, worker_running: rt.workerRunning });
      return sendJson(res, 200, { ok: true, enabled: 1, poller_running: rt.pollerRunning, worker_running: rt.workerRunning });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/telegram/disable') {
    try {
      const tgConfig = require('../../../telegram/config.js');
      const poller = require('../../../telegram/poller.js');
      tgConfig.setTelegramEnabled(false);
      await poller.stopPoller();
      const rt = _syncTelegramTwoWayRuntime(false, 'one_way', '');
      broadcastEvent('telegram_updated', { action: 'disable', poller_running: rt.pollerRunning, worker_running: rt.workerRunning });
      return sendJson(res, 200, { ok: true, enabled: 0, poller_running: rt.pollerRunning, worker_running: rt.workerRunning });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  return false;
}

function _safeWebhookId(res: ServerResponse, pathname: string): string | null {
  try {
    return decodeURIComponent(pathname.split('/')[4] || '');
  } catch {
    sendJson(res, 400, { error: 'Invalid webhook ID encoding' });
    return null;
  }
}

function _isWebhookValidationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : '';
  return /Webhook name is required|Webhook URL is required|Invalid URL:|URL must start with|Webhook not found/i.test(msg);
}

async function handleWebhookRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
  broadcastEvent: BroadcastEvent
): Promise<boolean> {
  const { webhookManager: wm } = require('@konoha/kernel');
  if (method === 'GET' && pathname === '/api/v1/webhooks') {
    try { return sendJson(res, 200, { ok: true, webhooks: wm.listWebhooks().map(wm.toPublicWebhook) }); } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/webhooks') {
    try {
      const body = await parseBody(req);
      const created = wm.createWebhook(body);
      if (!created) return sendJson(res, 500, { error: 'Failed to create webhook' });
      const publicWebhook = wm.toPublicWebhook(created);
      broadcastEvent('webhooks_updated', { action: 'create', webhook: publicWebhook });
      return sendJson(res, 201, { ok: true, webhook: publicWebhook });
    } catch (err) {
      if (_isWebhookValidationError(err)) return sendJson(res, 400, { error: (err as Error).message });
      return sendSafeError(res, err, 'services_integrations#webhookCreate');
    }
  }
  if (method === 'PUT' && pathname.startsWith('/api/v1/webhooks/') && !pathname.endsWith('/test')) {
    const webhookId = _safeWebhookId(res, pathname);
    if (webhookId === null) return true;
    try {
      const body = await parseBody(req);
      const updated = wm.updateWebhook(webhookId, body);
      if (!updated) return sendJson(res, 404, { error: 'Webhook not found' });
      const publicWebhook = wm.toPublicWebhook(updated);
      broadcastEvent('webhooks_updated', { action: 'update', webhook: publicWebhook });
      return sendJson(res, 200, { ok: true, webhook: publicWebhook });
    } catch (err) {
      if (_isWebhookValidationError(err)) {
        const status = /not found/i.test((err as Error).message) ? 404 : 400;
        return sendJson(res, status, { error: (err as Error).message });
      }
      return sendSafeError(res, err, 'services_integrations#webhookUpdate');
    }
  }
  if (method === 'DELETE' && pathname.startsWith('/api/v1/webhooks/')) {
    const webhookId = _safeWebhookId(res, pathname);
    if (webhookId === null) return true;
    try {
      const success = wm.deleteWebhook(webhookId);
      if (!success) return sendJson(res, 404, { ok: false, error: 'Webhook not found' });
      broadcastEvent('webhooks_updated', { action: 'delete', id: webhookId });
      return sendJson(res, 200, { ok: true });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname.startsWith('/api/v1/webhooks/') && pathname.endsWith('/test')) {
    const webhookId = _safeWebhookId(res, pathname);
    if (webhookId === null) return true;
    try {
      const target = wm.getWebhook(webhookId);
      if (!target) return sendJson(res, 404, { error: 'Webhook not found' });
      const urlCheck = wm.validateWebhookUrl(target.url);
      if (!urlCheck.ok) {
        return sendJson(res, 400, { ok: false, error: urlCheck.reason || 'Webhook target URL blocked by SSRF policy' });
      }
      const testRes = await wm.sendWebhookPayload(target, { event: 'test_ping', message: 'Konoha Village Webhook Integration Test Ping', timestamp: new Date().toISOString(), status: 'SUCCESS' });
      return sendJson(res, 200, { ok: testRes.ok, ...testRes });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  return false;
}

export { handleTelegramRoutes, handleWebhookRoutes };
