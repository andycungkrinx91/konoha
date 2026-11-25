/**
 * Telegram Bot Configuration Manager.
 * Reads and persists settings to SQLite table telegram_config.
 */

'use strict';

import dbModule = require('../db');
import vault = require('../crypto_vault');

interface TelegramConfigRecord {
  id: number;
  enabled: number;
  mode: string;
  transport: string;
  bot_token: string;
  chat_id: string;
  webhook_secret: string;
  last_notified_at: string | null;
  updated_at: string;
}

interface SaveTelegramConfigInput {
  enabled?: boolean | number;
  mode?: string;
  transport?: string;
  bot_token?: string | null;
  chat_id?: string | number | null;
  webhook_secret?: string | null;
}

function asText(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback;
  return typeof value === 'string' ? value : String(value);
}

/**
 * Loads the persisted Telegram configuration row, decrypting credentials.
 */
function getTelegramConfig(): TelegramConfigRecord {
  const conn = dbModule.getConnection();
  const row = conn.prepare('SELECT * FROM telegram_config WHERE id = 1').get();
  if (!row) {
    return {
      id: 1,
      enabled: 0,
      mode: 'one_way',
      transport: 'polling',
      bot_token: '',
      chat_id: '',
      webhook_secret: '',
      last_notified_at: null,
      updated_at: new Date().toISOString()
    };
  }
  const rawToken = typeof row.bot_token === 'string' ? row.bot_token : '';
  const rawSecret = typeof row.webhook_secret === 'string' ? row.webhook_secret : '';
  return {
    id: typeof row.id === 'number' ? row.id : Number(row.id ?? 1),
    enabled: typeof row.enabled === 'number' ? row.enabled : Number(row.enabled ?? 0),
    mode: asText(row.mode, 'one_way'),
    transport: asText(row.transport, 'polling'),
    bot_token: vault.decryptSecret(rawToken) || '',
    chat_id: asText(row.chat_id),
    webhook_secret: vault.decryptSecret(rawSecret) || '',
    last_notified_at: typeof row.last_notified_at === 'string' ? row.last_notified_at : null,
    updated_at: asText(row.updated_at, new Date().toISOString())
  };
}

/**
 * Validates, encrypts, and stores updated Telegram configuration fields.
 */
function saveTelegramConfig({
  enabled,
  mode,
  transport,
  bot_token,
  chat_id,
  webhook_secret
}: SaveTelegramConfigInput = {}): TelegramConfigRecord {
  const conn = dbModule.getConnection();
  const existing = getTelegramConfig();
  const now = new Date().toISOString();

  const newEnabled = enabled !== undefined ? (enabled ? 1 : 0) : existing.enabled;
  const newMode = mode && ['one_way', 'two_way'].includes(mode) ? mode : existing.mode;
  const newTransport = transport && ['polling'].includes(transport) ? transport : existing.transport;
  const isMaskedToken = typeof bot_token === 'string' && bot_token.includes('...');
  const newToken = bot_token !== undefined && !isMaskedToken ? asText(bot_token).trim() : existing.bot_token;
  const newChatId = chat_id !== undefined ? asText(chat_id).trim() : existing.chat_id;
  const isMaskedSecret = typeof webhook_secret === 'string' && webhook_secret.includes('***');
  const newSecret = webhook_secret !== undefined && !isMaskedSecret
    ? asText(webhook_secret).trim()
    : existing.webhook_secret;

  const encryptedToken = vault.encryptSecret(newToken);
  const encryptedSecret = vault.encryptSecret(newSecret);

  conn.prepare(`
    INSERT INTO telegram_config (
      id, enabled, mode, transport, bot_token, chat_id, webhook_secret, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      enabled = excluded.enabled,
      mode = excluded.mode,
      transport = excluded.transport,
      bot_token = excluded.bot_token,
      chat_id = excluded.chat_id,
      webhook_secret = excluded.webhook_secret,
      updated_at = excluded.updated_at
  `).run(newEnabled, newMode, newTransport, encryptedToken, newChatId, encryptedSecret, now);

  return getTelegramConfig();
}

/**
 * Toggles Telegram integration enabled state and returns the updated record.
 */
function setTelegramEnabled(enabled: boolean): TelegramConfigRecord {
  const conn = dbModule.getConnection();
  const now = new Date().toISOString();
  conn.prepare(`
    UPDATE telegram_config
    SET enabled = ?, updated_at = ?
    WHERE id = 1
  `).run(enabled ? 1 : 0, now);
  return getTelegramConfig();
}

/**
 * Records the timestamp of the most recent outbound Telegram notification.
 */
function recordLastNotified(): void {
  const conn = dbModule.getConnection();
  const now = new Date().toISOString();
  conn.prepare(`
    UPDATE telegram_config
    SET last_notified_at = ?
    WHERE id = 1
  `).run(now);
}

export = {
  getTelegramConfig,
  saveTelegramConfig,
  setTelegramEnabled,
  recordLastNotified
};
