/**
 * Telegram Bot Configuration Manager.
 * Reads and persists settings to SQLite table telegram_config.
 */

'use strict';

import { dbFacade as dbModule, encryptSecret, decryptSecret, isEncrypted } from '@konoha/kernel';

const vault = {
  encryptSecret,
  decryptSecret,
  isEncrypted
};

export interface TelegramConfigRecord {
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

export interface SaveTelegramConfigInput {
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

function _rowToTelegramConfig(row: Record<string, unknown> | undefined): TelegramConfigRecord {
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
    bot_token: rawToken ? vault.decryptSecret(rawToken) : '',
    chat_id: asText(row.chat_id),
    webhook_secret: rawSecret ? vault.decryptSecret(rawSecret) : '',
    last_notified_at: typeof row.last_notified_at === 'string' ? row.last_notified_at : null,
    updated_at: asText(row.updated_at, new Date().toISOString())
  };
}

function _openTelegramDb() {
  const conn = dbModule.getConnection();
  if (typeof dbModule.ensureSchema === 'function') {
    dbModule.ensureSchema(conn);
  }
  return conn;
}

/**
 * Loads the persisted Telegram configuration row, decrypting credentials.
 */
function getTelegramConfig(): TelegramConfigRecord {
  const conn = _openTelegramDb();
  try {
    const row = conn.prepare('SELECT * FROM telegram_config WHERE id = 1').get();
    return _rowToTelegramConfig(row);
  } finally {
    conn.close();
  }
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
  const conn = _openTelegramDb();
  try {
    const row = conn.prepare('SELECT * FROM telegram_config WHERE id = 1').get() as Record<string, unknown> | undefined;
    const now = new Date().toISOString();

    const newEnabled = enabled !== undefined ? (enabled ? 1 : 0) : Number(row?.enabled ?? 0);
    const existingMode = asText(row?.mode, 'one_way');
    const newMode = mode && ['one_way', 'two_way'].includes(mode) ? mode : existingMode;
    const existingTransport = asText(row?.transport, 'polling');
    const newTransport = transport && ['polling'].includes(transport) ? transport : existingTransport;

    const existingRawToken = typeof row?.bot_token === 'string' ? row.bot_token : '';
    const isMaskedToken = typeof bot_token === 'string' && (bot_token.includes('...') || bot_token === '***' || /^\*+$/.test(bot_token));
    const encryptedToken = bot_token !== undefined && !isMaskedToken
      ? vault.encryptSecret(asText(bot_token).trim())
      : (existingRawToken ? (vault.isEncrypted(existingRawToken) ? existingRawToken : vault.encryptSecret(existingRawToken)) : existingRawToken);

    const newChatId = chat_id !== undefined ? asText(chat_id).trim() : asText(row?.chat_id);

    const existingRawSecret = typeof row?.webhook_secret === 'string' ? row.webhook_secret : '';
    const isMaskedSecret = typeof webhook_secret === 'string' && (webhook_secret.includes('***') || /^\*+$/.test(webhook_secret));
    const encryptedSecret = webhook_secret !== undefined && !isMaskedSecret
      ? vault.encryptSecret(asText(webhook_secret).trim())
      : (existingRawSecret ? (vault.isEncrypted(existingRawSecret) ? existingRawSecret : vault.encryptSecret(existingRawSecret)) : existingRawSecret);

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

    const savedRow = conn.prepare('SELECT * FROM telegram_config WHERE id = 1').get();
    return _rowToTelegramConfig(savedRow);
  } finally {
    conn.close();
  }
}

/**
 * Toggles Telegram integration enabled state and returns the updated record.
 */
function setTelegramEnabled(enabled: boolean): TelegramConfigRecord {
  const conn = _openTelegramDb();
  try {
    const now = new Date().toISOString();
    conn.prepare(`
      INSERT INTO telegram_config (
        id, enabled, mode, transport, bot_token, chat_id, webhook_secret, updated_at
      ) VALUES (1, ?, 'one_way', 'polling', '', '', '', ?)
      ON CONFLICT(id) DO UPDATE SET
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `).run(enabled ? 1 : 0, now);
    const row = conn.prepare('SELECT * FROM telegram_config WHERE id = 1').get();
    return _rowToTelegramConfig(row);
  } finally {
    conn.close();
  }
}

/**
 * Records the timestamp of the most recent outbound Telegram notification.
 */
function recordLastNotified(): void {
  const conn = _openTelegramDb();
  try {
    const now = new Date().toISOString();
    conn.prepare(`
      UPDATE telegram_config
      SET last_notified_at = ?
      WHERE id = 1
    `).run(now);
  } finally {
    conn.close();
  }
}

export {
  getTelegramConfig,
  saveTelegramConfig,
  setTelegramEnabled,
  recordLastNotified
};
