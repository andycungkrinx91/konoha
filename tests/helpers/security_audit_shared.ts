'use strict';

const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { tryRmSyncWithRetry } = require('./fs_cleanup.ts');

export interface AuditHttpResp {
  status: number | undefined;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: (Record<string, unknown> & {
    gate?: { gate?: string };
    webhook?: { auth_token: string; id: string };
  }) | null;
}

export interface AuditEnvContext {
  tmpRoot: string;
  konohaDir: string;
  testDbPath: string;
  testVaultKey: string;
}

const SAVED_ENV_KEYS = [
  'HOME',
  'USERPROFILE',
  'KONOHA_HOME',
  'KONOHA_DB_PATH',
  'KONOHA_VAULT_KEY_PATH',
  'KONOHA_LIVE_AGENTS_DIR',
  'KONOHA_AUTH_FILE',
  'KONOHA_TELEGRAM_CONFIG_PATH',
  'KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS',
  'KONOHA_ALLOW_LOCAL_IMAGE_FILES',
  'KONOHA_DISPATCH_AGENT',
  'KONOHA_MASTER_KEY',
  'KONOHA_3D_MODEL',
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_SESSION'
] as const;

function createMockRes() {
  const res = new EventEmitter();
  res.headersSent = false;
  res.writableEnded = false;
  res.statusCode = 200;
  res.headers = {};
  res.chunks = [];
  res.setHeader = (k: string, v: string) => { res.headers[String(k).toLowerCase()] = String(v); };
  res.writeHead = (code: number, hdrs: Record<string, string> = {}) => {
    res.statusCode = code;
    res.headersSent = true;
    for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
  };
  res.write = (chunk: string | Buffer) => {
    res.headersSent = true;
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return true;
  };
  res.end = (chunk?: string | Buffer) => {
    if (chunk !== undefined && chunk !== null) res.write(chunk);
    res.headersSent = true;
    res.writableEnded = true;
    res.emit('finish');
  };
  res.bodyText = () => Buffer.concat(res.chunks).toString('utf8');
  res.jsonData = <T = Record<string, unknown>>() => JSON.parse(res.bodyText()) as T;
  return res;
}

function createMockReq(
  method: string,
  url: string,
  body: unknown = null,
  headers: Record<string, string> = {}
) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: '127.0.0.1:4100', 'content-type': 'application/json', ...headers };
  req.socket = { remoteAddress: '127.0.0.1' };
  req.destroy = () => {
    req.destroyed = true;
    req.emit('close');
  };
  process.nextTick(() => {
    if (body !== null && body !== undefined) {
      const serialized = typeof body === 'string' || Buffer.isBuffer(body)
        ? body
        : JSON.stringify(body);
      req.emit('data', Buffer.isBuffer(serialized) ? serialized : Buffer.from(serialized));
    }
    req.emit('end');
  });
  return req;
}

function auditHttpRequest(
  port: number,
  options: Record<string, unknown>,
  body: unknown = null
): Promise<AuditHttpResp> {
  return new Promise<AuditHttpResp>((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...(options.headers as Record<string, string> || {}) };
    const req = http.request({ agent: false, hostname: '127.0.0.1', port, ...options, headers: reqHeaders }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: AuditHttpResp['json'] = null;
        try { json = JSON.parse(text); } catch { /* non-json response */ }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function withIsolatedAuditEnv(
  prefix: string,
  fn: (ctx: AuditEnvContext) => Promise<void> | void
): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const konohaDir = path.join(tmpRoot, '.konoha');
  fs.mkdirSync(konohaDir, { recursive: true });
  const testDbPath = path.join(konohaDir, 'konoha.db');
  const testVaultKey = path.join(konohaDir, '.vault_key');

  const prevEnv: Record<string, string | undefined> = {};
  for (const key of SAVED_ENV_KEYS) prevEnv[key] = process.env[key];

  process.env.HOME = tmpRoot;
  process.env.USERPROFILE = tmpRoot;
  process.env.KONOHA_HOME = konohaDir;
  process.env.KONOHA_DB_PATH = testDbPath;
  process.env.KONOHA_VAULT_KEY_PATH = testVaultKey;
  process.env.KONOHA_LIVE_AGENTS_DIR = path.join(konohaDir, 'live_agents');
  delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
  delete process.env.ANTIGRAVITY_CONVERSATION_ID;
  delete process.env.ANTIGRAVITY_SESSION;

  const db = require('../../dist/src/db');
  const vault = require('@konoha/kernel');
  const personaMemory = require('@konoha/domain').personaMemory;
  const origDbPath = db.DB_PATH;
  const origPersonaDbPath = personaMemory.DB_PATH;
  db.DB_PATH = testDbPath;
  personaMemory.DB_PATH = testDbPath;
  vault.resetVaultKeyCache();

  try {
    const initConn = db.getConnection(testDbPath, false);
    db.setupSchema(initConn);
    initConn.close();
    await fn({ tmpRoot, konohaDir, testDbPath, testVaultKey });
  } finally {
    const domainPkg = require('@konoha/domain');
    try { domainPkg.queueInbox?.closeInboxConnection?.(); } catch { /* best-effort close */ }
    try { domainPkg.codeIntelStore?.closeConnection?.(); } catch { /* best-effort close */ }
    try { db.closePooledConnections?.(testDbPath); } catch { /* best-effort close */ }
    db.DB_PATH = origDbPath;
    personaMemory.DB_PATH = origPersonaDbPath;
    for (const key of SAVED_ENV_KEYS) {
      const prevVal = prevEnv[key];
      if (prevVal === undefined) delete process.env[key];
      else process.env[key] = prevVal;
    }
    vault.resetVaultKeyCache();
    // Allow closed fs.FSWatcher handles (uv_fs_event_t) to drain on Windows before rmSync.
    await new Promise((r) => setTimeout(r, 25));
    tryRmSyncWithRetry(tmpRoot, { label: prefix });
  }
}

module.exports = {
  createMockRes,
  createMockReq,
  auditHttpRequest,
  withIsolatedAuditEnv
};
