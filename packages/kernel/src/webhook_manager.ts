/**
 * src/webhook_manager.ts — Webhook Outbound Notification & Task Dispatch Engine.
 *
 * Supports full endpoint URLs with optional Bearer, API Key, JWT, or Custom Header authentication.
 */

'use strict';

import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import http = require('http');
import https = require('https');
import { URL } from 'url';
import dbModule = require('./db.js');
import vault = require('./crypto_vault.js');
import networkGuard = require('./network_guard.js');
import tlsPostQuantum = require('./tls_post_quantum.js');
import type Database = require('./sqlite_driver.js');
import { resolveKernelRepoRoot } from './host_module_loader.js';

interface WebhookRecord {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  auth_type: string;
  auth_token: string;
  auth_token_masked: string;
  has_auth_token?: boolean;
  custom_header: string;
  events: string;
  last_status: number | null;
  last_delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

interface WebhookUrlValidation {
  ok: boolean;
  parsed?: URL;
  reason?: string;
}

interface CreateWebhookInput {
  name?: string;
  url?: string;
  auth_type?: string;
  auth_token?: string;
  custom_header?: string;
  events?: string;
  enabled?: boolean | number;
}

interface UpdateWebhookInput {
  name?: string;
  url?: string;
  auth_type?: string;
  auth_token?: string;
  custom_header?: string;
  events?: string;
  enabled?: boolean | number;
}

interface WebhookDeliveryResult {
  ok?: boolean;
  status?: number;
  data?: string;
  error?: string;
  skipped?: boolean;
}

const VALID_AUTH_TYPES = ['none', 'bearer', 'api_key', 'jwt', 'custom_header'];
const MAX_WEBHOOK_RESPONSE_BYTES = 1024 * 1024;

function validateWebhookUrl(urlString: unknown): WebhookUrlValidation {
  if (typeof urlString !== 'string' || !urlString.trim()) {
    return { ok: false, reason: 'Webhook URL is required' };
  }
  const checked = networkGuard.validateSafeHttpUrl(urlString, {
    allowPrivate: process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS === '1',
    errorPrefix: 'Invalid URL: ',
    blockLocalHostnames: true
  });
  if (!checked.ok) {
    if (checked.reason.includes('Disallowed protocol scheme')) {
      return { ok: false, reason: 'Invalid URL: URL must start with http:// or https://' };
    }
    return { ok: false, reason: checked.reason };
  }
  return { ok: true, parsed: checked.parsed };
}

function toPublicWebhook(record: WebhookRecord): WebhookRecord {
  const hasToken = Boolean(record.auth_token);
  return {
    ...record,
    auth_token: hasToken ? (record.auth_token_masked || '******') : '',
    auth_token_masked: hasToken ? (record.auth_token_masked || '******') : '',
    has_auth_token: hasToken
  };
}

function getDb(): Database {
  return dbModule.getConnection();
}

function ensureTable(conn: Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS webhooks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      enabled INTEGER DEFAULT 1,
      auth_type TEXT CHECK (auth_type IN ('none', 'bearer', 'api_key', 'jwt', 'custom_header')) DEFAULT 'none',
      auth_token TEXT DEFAULT '',
      custom_header TEXT DEFAULT '',
      events TEXT DEFAULT 'all',
      last_status INTEGER DEFAULT NULL,
      last_delivered_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

function toWebhookRecord(row: Record<string, unknown>): WebhookRecord {
  const rawToken = typeof row.auth_token === 'string' ? row.auth_token : '';
  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    url: String(row.url || ''),
    enabled: Boolean(row.enabled),
    auth_type: String(row.auth_type || 'none'),
    auth_token: rawToken ? vault.decryptSecret(rawToken) : '',
    auth_token_masked: rawToken ? '******' : '',
    custom_header: String(row.custom_header || ''),
    events: String(row.events || 'all'),
    last_status: typeof row.last_status === 'number' ? row.last_status : null,
    last_delivered_at: typeof row.last_delivered_at === 'string' ? row.last_delivered_at : null,
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || '')
  };
}

/**
 * Lists all configured outbound webhooks with decrypted auth tokens.
 */
function listWebhooks(): WebhookRecord[] {
  const conn = getDb();
  try {
    ensureTable(conn);
    const rows = conn.prepare('SELECT * FROM webhooks ORDER BY created_at DESC').all();
    return rows.map(toWebhookRecord);
  } finally {
    conn.close();
  }
}

/**
 * Fetches a single webhook configuration by ID.
 */
function getWebhook(id: string | number | null | undefined): WebhookRecord | null {
  if (!id) return null;
  const conn = getDb();
  try {
    ensureTable(conn);
    const row = conn.prepare('SELECT * FROM webhooks WHERE id = ?').get(String(id));
    if (!row) return null;
    return toWebhookRecord(row);
  } finally {
    conn.close();
  }
}

/**
 * Validates and creates a new webhook record with encrypted auth token storage.
 */
function createWebhook({
  name,
  url,
  auth_type = 'none',
  auth_token = '',
  custom_header = '',
  events = 'all',
  enabled = 1
}: CreateWebhookInput): WebhookRecord | null {
  if (!name || typeof name !== 'string' || !name.trim()) {
    throw new Error('Webhook name is required');
  }
  if (!url || typeof url !== 'string' || !url.trim()) {
    throw new Error('Webhook URL is required');
  }
  const cleanUrl = url.trim();
  const urlCheck = validateWebhookUrl(cleanUrl);
  if (!urlCheck.ok) {
    throw new Error(urlCheck.reason || 'Invalid URL: Webhook URL rejected');
  }

  const cleanAuthType = VALID_AUTH_TYPES.includes(auth_type) ? auth_type : 'none';
  const id = `wh_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const now = new Date().toISOString();
  const encryptedToken = auth_token ? vault.encryptSecret(auth_token.trim()) : '';

  const conn = getDb();
  try {
    ensureTable(conn);
    conn.prepare(`
      INSERT INTO webhooks (id, name, url, enabled, auth_type, auth_token, custom_header, events, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name.trim(), cleanUrl, enabled ? 1 : 0, cleanAuthType, encryptedToken, (custom_header || '').trim(), (events || 'all').trim(), now, now);

    const createdRow = conn.prepare('SELECT * FROM webhooks WHERE id = ?').get(id);
    return createdRow ? toWebhookRecord(createdRow) : null;
  } finally {
    conn.close();
  }
}

/**
 * Updates fields of an existing webhook configuration by ID.
 */
function updateWebhook(id: string, data: UpdateWebhookInput = {}): WebhookRecord | null {
  const conn = getDb();
  try {
    ensureTable(conn);
    const row = conn.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error(`Webhook not found: ${id}`);
    }

    const cleanName = data.name !== undefined ? String(data.name).trim() : String(row.name || '');
    let cleanUrl = String(row.url || '');
    if (data.url !== undefined) {
      cleanUrl = String(data.url).trim();
      const urlCheck = validateWebhookUrl(cleanUrl);
      if (!urlCheck.ok) {
        throw new Error(urlCheck.reason || 'Invalid URL: Webhook URL rejected');
      }
    }

    const existingAuthType = String(row.auth_type || 'none');
    const cleanAuthType = data.auth_type !== undefined && VALID_AUTH_TYPES.includes(data.auth_type)
      ? data.auth_type
      : existingAuthType;

    const existingRawToken = typeof row.auth_token === 'string' ? row.auth_token : '';
    let encryptedToken = existingRawToken
      ? vault.encryptSecret(existingRawToken)
      : existingRawToken;
    if (data.auth_token === null) {
      encryptedToken = '';
    } else if (data.auth_token !== undefined) {
      const tokenStr = String(data.auth_token).trim();
      if (!tokenStr.includes('***')) {
        encryptedToken = tokenStr ? vault.encryptSecret(tokenStr) : '';
      }
    }

    const cleanHeader = data.custom_header !== undefined ? String(data.custom_header).trim() : String(row.custom_header || '');
    const cleanEvents = data.events !== undefined ? String(data.events).trim() : String(row.events || 'all');
    const cleanEnabled = data.enabled !== undefined ? (data.enabled ? 1 : 0) : (row.enabled ? 1 : 0);
    const now = new Date().toISOString();

    conn.prepare(`
      UPDATE webhooks
      SET name = ?, url = ?, enabled = ?, auth_type = ?, auth_token = ?, custom_header = ?, events = ?, updated_at = ?
      WHERE id = ?
    `).run(cleanName, cleanUrl, cleanEnabled, cleanAuthType, encryptedToken, cleanHeader, cleanEvents, now, id);

    const updatedRow = conn.prepare('SELECT * FROM webhooks WHERE id = ?').get(id);
    return updatedRow ? toWebhookRecord(updatedRow) : null;
  } finally {
    conn.close();
  }
}

/**
 * Deletes a webhook configuration by ID.
 */
function deleteWebhook(id: string | number): boolean {
  const conn = getDb();
  try {
    ensureTable(conn);
    const res = conn.prepare('DELETE FROM webhooks WHERE id = ?').run(String(id));
    return res.changes > 0;
  } finally {
    conn.close();
  }
}

let _pkgVer = '2.2.22';
try {
  const pkgPath = path.join(resolveKernelRepoRoot(__dirname), 'package.json');
  _pkgVer = (JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string }).version || '2.2.22';
} catch {
  /* intentional best-effort fallback: delivery is fire-and-forget */
}

function _buildWebhookHeaders(webhook: WebhookRecord): Record<string, string | number> {
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/json',
    'User-Agent': `Konoha-Webhook-Engine/${_pkgVer}`
  };
  if (!webhook.auth_token) return headers;
  if (webhook.auth_type === 'bearer' || webhook.auth_type === 'jwt') {
    headers['Authorization'] = `Bearer ${webhook.auth_token}`;
  } else if (webhook.auth_type === 'api_key') {
    headers['X-API-Key'] = webhook.auth_token;
  } else if (webhook.auth_type === 'custom_header' && webhook.custom_header) {
    headers[webhook.custom_header] = webhook.auth_token;
  }
  return headers;
}

function _recordWebhookDelivery(webhookId: string, status: number): void {
  let conn: Database | null = null;
  try {
    conn = getDb();
    conn.prepare(`
      UPDATE webhooks
      SET last_status = ?, last_delivered_at = ?
      WHERE id = ?
    `).run(status, new Date().toISOString(), webhookId);
  } catch (err) {
    require('./swallowed_error.js').swallow(err, 'webhook_manager#recordDelivery');
  } finally {
    if (conn) {
      try { conn.close(); } catch (closeErr) { require('./swallowed_error.js').swallow(closeErr, 'webhook_manager#closeDeliveryConn'); }
    }
  }
}

function _handleWebhookResponse(
  res: http.IncomingMessage,
  webhookId: string,
  resolve: (result: WebhookDeliveryResult) => void
): void {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let settled = false;
  let ended = false;
  const finish = (result: WebhookDeliveryResult): void => {
    if (settled) return;
    settled = true;
    resolve(result);
  };
  res.on('data', (chunk: Buffer | string) => {
    if (settled) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_WEBHOOK_RESPONSE_BYTES) {
      res.destroy();
      finish({ ok: false, error: `Webhook response exceeds ${MAX_WEBHOOK_RESPONSE_BYTES} bytes limit` });
      return;
    }
    if (totalBytes <= 4096) chunks.push(buf);
  });
  res.on('error', (err: Error) => {
    finish({ ok: false, error: err.message });
  });
  res.on('aborted', () => {
    finish({ ok: false, error: 'Webhook response aborted' });
  });
  res.on('end', () => {
    ended = true;
    if (settled) return;
    const status = res.statusCode ?? 0;
    const ok = status >= 200 && status < 300;
    _recordWebhookDelivery(webhookId, status);
    const respText = Buffer.concat(chunks).toString('utf8').slice(0, 500);
    finish({ ok, status, data: respText });
  });
  res.on('close', () => {
    if (!ended) finish({ ok: false, error: 'Webhook response closed prematurely' });
  });
}

/**
 * Dispatch HTTP request to a webhook endpoint with payload and configured auth headers.
 */
function sendWebhookPayload(webhook: WebhookRecord, payload: unknown): Promise<WebhookDeliveryResult> {
  return new Promise((resolve) => {
    try {
      const urlCheck = validateWebhookUrl(webhook.url);
      if (!urlCheck.ok || !urlCheck.parsed) {
        resolve({ ok: false, error: urlCheck.reason || 'Blocked webhook target URL' });
        return;
      }
      const urlObj = urlCheck.parsed;
      const isHttps = urlObj.protocol === 'https:';
      const transport = isHttps ? https : http;
      const headers = _buildWebhookHeaders(webhook);

      const bodyData = JSON.stringify(payload);
      headers['Content-Length'] = Buffer.byteLength(bodyData);

      const reqOpts: https.RequestOptions = {
        hostname: networkGuard.normalizeHostname(urlObj.hostname),
        port: urlObj.port || (isHttps ? 443 : 80),
        path: `${urlObj.pathname || '/'}${urlObj.search || ''}`,
        method: 'POST',
        headers,
        timeout: 10000,
        lookup: networkGuard.createSsrfSafeLookup({
          allowPrivate: process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS === '1',
          errorPrefix: 'Blocked webhook target: '
        }) as http.RequestOptions['lookup'],
        ...(isHttps ? { ecdhCurve: tlsPostQuantum.getPreferredTlsEcdhCurve() } : {})
      };

      const req = transport.request(reqOpts, (res) => _handleWebhookResponse(res, webhook.id, resolve));

      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, error: 'Webhook request timed out after 10000ms' });
      });

      req.on('error', (err: Error) => {
        resolve({ ok: false, error: err.message });
      });

      req.write(bodyData);
      req.end();
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/**
 * Broadcast event to all active matching webhooks.
 */
async function dispatchWebhookEvent(eventType: string, eventData: unknown): Promise<WebhookDeliveryResult[]> {
  try {
    const list = listWebhooks().filter((w) => w.enabled);
    const payload = {
      event: eventType,
      timestamp: new Date().toISOString(),
      payload: eventData
    };
    const results = await Promise.all(
      list.map((w) => {
        if (w.events === 'all' || w.events.split(',').map((s) => s.trim()).includes(eventType)) {
          return sendWebhookPayload(w, payload);
        }
        return Promise.resolve({ skipped: true });
      })
    );
    return results;
  } catch (err) {
    require('./swallowed_error.js').swallow(err, 'webhook_manager#dispatchWebhookEvent');
    return [];
  }
}

export = {
  validateWebhookUrl,
  toPublicWebhook,
  listWebhooks,
  getWebhook,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  sendWebhookPayload,
  dispatchWebhookEvent
};
