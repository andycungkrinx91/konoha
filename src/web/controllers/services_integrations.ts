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

async function handleTelegramRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
  broadcastEvent: BroadcastEvent
): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/v1/telegram/config') {
    try {
      const tgConfig = require('../../telegram/config');
      const poller = require('../../telegram/poller');
      const cfg = tgConfig.getTelegramConfig();
      const maskedToken = cfg.bot_token ? `${cfg.bot_token.slice(0, 8)}...` : '';
      return sendJson(res, 200, {
        ok: true, ...cfg, bot_token: maskedToken, bot_token_masked: maskedToken,
        webhook_secret: cfg.webhook_secret ? '******' : '', has_token: Boolean(cfg.bot_token),
        poller_running: poller.isPollerRunning()
      });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/telegram/config') {
    try {
      const tgConfig = require('../../telegram/config');
      const poller = require('../../telegram/poller');
      const body = await parseBody(req);
      const updated = tgConfig.saveTelegramConfig(body);
      if (updated.enabled && updated.mode === 'two_way' && updated.bot_token) {
        poller.stopPoller(); poller.startPoller();
      } else { poller.stopPoller(); }
      const maskedToken = updated.bot_token ? `${updated.bot_token.slice(0, 8)}...` : '';
      const maskedConfig = { ...updated, bot_token: maskedToken, bot_token_masked: maskedToken, webhook_secret: updated.webhook_secret ? '******' : '', has_token: Boolean(updated.bot_token) };
      broadcastEvent('telegram_updated', { action: 'config', config: maskedConfig, poller_running: poller.isPollerRunning() });
      return sendJson(res, 200, { ok: true, config: maskedConfig, poller_running: poller.isPollerRunning() });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/telegram/test') {
    const now = Date.now();
    if (now - lastTelegramPingTime < 3000) return sendJson(res, 429, { ok: false, error: 'Rate limit: Please wait 3 seconds between test pings' });
    lastTelegramPingTime = now;
    try {
      const tgNotifier = require('../../telegram/notifier');
      const body = await parseBody(req).catch(() => ({}));
      return sendJson(res, 200, await tgNotifier.sendTestPing(body.chat_id || null, body.bot_token || null));
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/telegram/enable') {
    try {
      const tgConfig = require('../../telegram/config');
      const poller = require('../../telegram/poller');
      tgConfig.setTelegramEnabled(true);
      const cfg = tgConfig.getTelegramConfig();
      if (cfg.mode === 'two_way' && cfg.bot_token) { poller.stopPoller(); poller.startPoller(); }
      broadcastEvent('telegram_updated', { action: 'enable', poller_running: poller.isPollerRunning() });
      return sendJson(res, 200, { ok: true, enabled: 1, poller_running: poller.isPollerRunning() });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/telegram/disable') {
    try {
      const tgConfig = require('../../telegram/config');
      const poller = require('../../telegram/poller');
      tgConfig.setTelegramEnabled(false);
      poller.stopPoller();
      broadcastEvent('telegram_updated', { action: 'disable' });
      return sendJson(res, 200, { ok: true, enabled: 0 });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  return false;
}

async function handleWebhookRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
  broadcastEvent: BroadcastEvent
): Promise<boolean> {
  const wm = require('../../webhook_manager');
  if (method === 'GET' && pathname === '/api/v1/webhooks') {
    try { return sendJson(res, 200, { ok: true, webhooks: wm.listWebhooks() }); } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/webhooks') {
    try {
      const body = await parseBody(req);
      const created = wm.createWebhook(body);
      broadcastEvent('webhooks_updated', { action: 'create', webhook: created });
      return sendJson(res, 201, { ok: true, webhook: created });
    } catch (err) { return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }); }
  }
  if (method === 'PUT' && pathname.startsWith('/api/v1/webhooks/') && !pathname.endsWith('/test')) {
    const webhookId = pathname.split('/')[4];
    try {
      const body = await parseBody(req);
      const updated = wm.updateWebhook(webhookId, body);
      broadcastEvent('webhooks_updated', { action: 'update', webhook: updated });
      return sendJson(res, 200, { ok: true, webhook: updated });
    } catch (err) { return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }); }
  }
  if (method === 'DELETE' && pathname.startsWith('/api/v1/webhooks/')) {
    const webhookId = pathname.split('/')[4];
    try {
      const success = wm.deleteWebhook(webhookId);
      broadcastEvent('webhooks_updated', { action: 'delete', id: webhookId });
      return sendJson(res, 200, { ok: success });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  if (method === 'POST' && pathname.startsWith('/api/v1/webhooks/') && pathname.endsWith('/test')) {
    const webhookId = pathname.split('/')[4];
    try {
      const target = wm.getWebhook(webhookId);
      if (!target) return sendJson(res, 404, { error: 'Webhook not found' });
      const testRes = await wm.sendWebhookPayload(target, { event: 'test_ping', message: 'Konoha Village Webhook Integration Test Ping', timestamp: new Date().toISOString(), status: 'SUCCESS' });
      return sendJson(res, 200, { ok: testRes.ok, ...testRes });
    } catch (err) { return sendSafeError(res, err, 'services_integrations#fail'); }
  }
  return false;
}

export { handleTelegramRoutes, handleWebhookRoutes };
