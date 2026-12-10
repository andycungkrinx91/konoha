/**
 * Unified Inbound Prompt Queue & Inbox Engine.
 * Synchronizes SQLite prompt_queue records with local filesystem mirrors in ~/.konoha/inbox/.
 */

'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadKernelDb, loadKernelSwallow } from '../workspace_bridge.js';

const dbModule = loadKernelDb();
const swallow = loadKernelSwallow();

export interface EnqueuePromptInput {
  prompt: string;
  source?: string;
  sender_info?: string;
  session_id?: string;
  workspace_root?: string;
  client?: string;
}

export interface PromptQueueRecord {
  id: string;
  source: string;
  sender_info?: string;
  prompt: string;
  status: string;
  session_id: string;
  workspace_root: string;
  client: string;
  created_at: string;
  processed_at?: string;
  completed_at?: string;
  result_summary?: string;
  token_savings_percent?: number;
  kage_confidence_score?: number;
  [key: string]: unknown;
}

// Seven call sites below open a connection and none of them close it, so every
// enqueue/claim/ack leaked a live SQLite handle and, on Windows, kept the
// database directory locked past the process. Reuse one handle per database
// path instead; DB_PATH is compared so a test that switches paths still gets
// a connection to the database it asked for.
let _conn: Database | null = null;
let _connPath: string | null = null;

function closeInboxConnection(): void {
  if (!_conn) {
    _connPath = null;
    return;
  }
  try {
    if ((_conn as { open?: boolean }).open !== false) _conn.close();
  } catch (closeErr) {
    loadKernelSwallow()(closeErr, 'inbox#closeInboxConnection');
  }
  _conn = null;
  _connPath = null;
}

if (typeof dbModule.registerDbCloseListener === 'function') {
  dbModule.registerDbCloseListener((targetDbPath) => {
    if (!_conn) return;
    if (targetDbPath === null || (_connPath && _connPath !== ':memory:' && path.resolve(path.normalize(_connPath)) === targetDbPath)) {
      closeInboxConnection();
    }
  });
}

function _db(): Database {
  const isOpen = Boolean(_conn && (_conn as { open?: boolean }).open !== false);
  if (isOpen && _conn && _connPath === dbModule.DB_PATH) return _conn;
  if (_conn) closeInboxConnection();
  _conn = dbModule.getConnection(null, false);
  _connPath = dbModule.DB_PATH;
  dbModule.ensureSchema(_conn);
  return _conn;
}

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function _resolveInboxMirrorPath(inboxDir: string, sessionId: unknown): string {
  if (typeof sessionId !== 'string' || !SAFE_SESSION_ID_RE.test(sessionId)) {
    throw new Error('Invalid session_id: must match ^[A-Za-z0-9_-]{1,64}$');
  }
  const baseDir = path.resolve(inboxDir);
  const candidate = path.resolve(baseDir, `${sessionId}.json`);
  if (path.dirname(candidate) !== baseDir) {
    throw new Error('Invalid session_id: path escapes inbox directory');
  }
  return candidate;
}

function getInboxDir(): string {
  const dir = path.join(os.homedir(), '.konoha', 'inbox');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function generateTaskId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).substring(2, 7);
  return `task_${ts}_${rand}`;
}

/**
 * Enqueue a new prompt into SQLite and update filesystem mirror.
 */
function enqueuePrompt({
  prompt,
  source = 'web_ui',
  sender_info = '',
  session_id = 'default',
  workspace_root = '',
  client = ''
}: EnqueuePromptInput): PromptQueueRecord {
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    throw new Error('Prompt cannot be empty');
  }

  const cleanPrompt = prompt.trim();
  const cleanSession = (typeof session_id === 'string' && session_id.trim()) ? session_id.trim() : 'default';
  if (!SAFE_SESSION_ID_RE.test(cleanSession)) {
    throw new Error('Invalid session_id: must match ^[A-Za-z0-9_-]{1,64}$');
  }
  const conn = _db();
  const id = generateTaskId();
  const now = new Date().toISOString();
  const inboxDir = getInboxDir();
  const sessionMirrorPath = _resolveInboxMirrorPath(inboxDir, cleanSession);
  const cleanWs = workspace_root || '';
  const cleanClient = client || '';

  conn.prepare(`
    INSERT INTO prompt_queue (
      id, source, sender_info, prompt, status, session_id, workspace_root, client, created_at
    ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
  `).run(id, source, String(sender_info || ''), cleanPrompt, cleanSession, cleanWs, cleanClient, now);

  try {
    const payload = JSON.stringify({
      id,
      prompt: cleanPrompt,
      source,
      sender_info,
      session_id: cleanSession,
      workspace_root: cleanWs,
      client: cleanClient,
      status: 'pending',
      created_at: now
    }, null, 2);

    fs.writeFileSync(sessionMirrorPath, payload, 'utf8');
    fs.writeFileSync(path.join(inboxDir, 'latest.json'), payload, 'utf8');
  } catch (mirrorErr) {
    swallow(mirrorErr, 'inbox#writeMirror');
  }

  return {
    id,
    source,
    prompt: cleanPrompt,
    status: 'pending',
    session_id: cleanSession,
    workspace_root: cleanWs,
    client: cleanClient,
    created_at: now
  };
}

/**
 * Get next pending prompt from queue.
 */
function getNextPendingPrompt(session_id: string | null = null): PromptQueueRecord | null {
  const activeDbPath = dbModule.DB_PATH;
  if (!_conn && activeDbPath && activeDbPath !== ':memory:' && !fs.existsSync(activeDbPath)) {
    return null;
  }
  const conn = _db();
  if (session_id) {
    return (conn.prepare(`
      SELECT * FROM prompt_queue
      WHERE status = 'pending' AND session_id = ?
      ORDER BY created_at ASC LIMIT 1
    `).get(session_id) as PromptQueueRecord | undefined) || null;
  }

  return (conn.prepare(`
    SELECT * FROM prompt_queue
    WHERE status = 'pending'
    ORDER BY created_at ASC LIMIT 1
  `).get() as PromptQueueRecord | undefined) || null;
}

/**
 * Atomically claim next pending prompt for execution.
 * Prevents conflicts and race conditions when multiple client sessions run concurrently
 * (e.g. 2 Antigravity sessions or 1 Antigravity + 1 Claude Code).
 */
function claimNextPendingPrompt(
  { client = 'default', session_id = null }: { client?: string; session_id?: string | null } = {}
): PromptQueueRecord | null {
  const conn = _db();
  const now = new Date().toISOString();
  let claimed: PromptQueueRecord | null = null;

  const tx = conn.transaction(() => {
    let row: PromptQueueRecord | undefined;
    if (session_id) {
      row = conn.prepare(`
        SELECT * FROM prompt_queue
        WHERE status = 'pending' AND (session_id = ? OR session_id = 'default' OR session_id = '')
        ORDER BY created_at ASC LIMIT 1
      `).get(session_id) as PromptQueueRecord | undefined;
    } else {
      row = conn.prepare(`
        SELECT * FROM prompt_queue
        WHERE status = 'pending'
        ORDER BY created_at ASC LIMIT 1
      `).get() as PromptQueueRecord | undefined;
    }

    if (row) {
      conn.prepare(`
        UPDATE prompt_queue
        SET status = 'processing', processed_at = ?, session_id = ?
        WHERE id = ? AND status = 'pending'
      `).run(now, session_id || row.session_id || client, row.id);
      claimed = { ...row, status: 'processing', processed_at: now, session_id: session_id || row.session_id };
    }
  });

  tx();
  return claimed;
}

/**
 * Mark prompt as processing.
 */
function markPromptProcessing(id: string): void {
  const conn = _db();
  const now = new Date().toISOString();
  conn.prepare(`
    UPDATE prompt_queue
    SET status = 'processing', processed_at = ?
    WHERE id = ?
  `).run(now, id);
}

/**
 * Mark prompt as completed or failed and clean up mirror.
 */
function completePrompt(
  id: string,
  {
    result_summary = '',
    token_savings_percent = 0,
    kage_confidence_score = 0,
    status = 'completed'
  }: {
    result_summary?: string;
    token_savings_percent?: number;
    kage_confidence_score?: number;
    status?: string;
  } = {}
): void {
  const conn = _db();
  const now = new Date().toISOString();
  const cleanStatus = ['completed', 'failed', 'cancelled'].includes(status) ? status : 'completed';

  conn.prepare(`
    UPDATE prompt_queue
    SET status = ?,
        result_summary = ?,
        token_savings_percent = ?,
        kage_confidence_score = ?,
        completed_at = ?
    WHERE id = ?
  `).run(
    cleanStatus,
    String(result_summary || ''),
    Number(token_savings_percent) || 0,
    Number(kage_confidence_score) || 0,
    now,
    id
  );

  try {
    const row = conn.prepare('SELECT session_id FROM prompt_queue WHERE id = ?').get(id) as { session_id?: string } | undefined;
    if (row && row.session_id) {
      const inboxFile = _resolveInboxMirrorPath(getInboxDir(), row.session_id);
      if (fs.existsSync(inboxFile)) {
        try {
          const current = JSON.parse(fs.readFileSync(inboxFile, 'utf8')) as { id?: string };
          if (current.id === id) {
            fs.unlinkSync(inboxFile);
          }
        } catch (fileErr) {
          swallow(fileErr, 'inbox#unlinkMirror');
        }
      }
    }
  } catch (dbErr) {
    swallow(dbErr, 'inbox#completePromptCleanup');
  }
}

/**
 * List recent prompts for API/dashboard.
 */
function listPrompts({ limit = 20, status = null }: { limit?: number; status?: string | null } = {}): PromptQueueRecord[] {
  const conn = _db();
  const max = Math.max(1, Math.min(100, Number(limit) || 20));

  if (status) {
    return conn.prepare(`
      SELECT * FROM prompt_queue
      WHERE status = ?
      ORDER BY created_at DESC LIMIT ?
    `).all(status, max) as PromptQueueRecord[];
  }

  return conn.prepare(`
    SELECT * FROM prompt_queue
    ORDER BY created_at DESC LIMIT ?
  `).all(max) as PromptQueueRecord[];
}

/**
 * Retrieve single prompt by ID.
 */
function getPromptById(id: string): PromptQueueRecord | null {
  const conn = _db();
  return (conn.prepare('SELECT * FROM prompt_queue WHERE id = ?').get(id) as PromptQueueRecord | undefined) || null;
}

export {
  getInboxDir,
  closeInboxConnection,
  enqueuePrompt,
  getNextPendingPrompt,
  claimNextPendingPrompt,
  markPromptProcessing,
  completePrompt,
  listPrompts,
  getPromptById
};
