/**
 * Shared helpers for Antigravity/Cursor hook scripts.
 *
 * Deployed flat to ~/.konoha/ alongside the hooks so `require('./hook-base')`
 * resolves without needing an external node_modules tree.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface TranscriptRow {
  type?: string;
  source?: string;
  content?: string;
  thinking?: string;
}

export interface HookSessionContext {
  transcriptPath?: string;
  transcript_path?: string;
  prompt?: string;
  user_prompt?: string;
  content?: string;
  message?: string;
  [key: string]: unknown;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.on('data', (chunk: Buffer | string) => {
      data += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

async function readStdinJson(): Promise<Record<string, unknown> | null> {
  const raw = await readStdin();
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function respond(obj: unknown): void {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function respondNoop(): void {
  respond({});
}

function _isSubagentRow(row: TranscriptRow): boolean {
  const content = row.content || row.thinking || '';
  if (row.type === 'USER_INPUT') {
    if (/acting as the\s*`?@/i.test(content)) return true;
    if (/You are the\s+(genin|kage|chunin|jonin|anbu|tokubetsu-jonin|akatsuki|yamanaka|sannin)\b/i.test(content)) return true;
    if (/(?:Please\s+)?read\s+(?:your task|the delegation)/i.test(content)) return true;
    if (/\/brain\/[a-f0-9-]+\/scratch\/tasks\//i.test(content)) return true;
  }
  if (
    row.source === 'MODEL' &&
    /\[(?:🍃|🌀|📜|🛡️|👥|🎯|⚔️|❖|🍶)?\s*(?:Genin|Kage|Chunin|Jonin|Anbu|Tokubetsu-jonin|Akatsuki|Yamanaka|Sannin)\]\s*active/i.test(content)
  ) {
    return true;
  }
  return false;
}

/**
 * Determine if this session is confirmed to be the main self (primary thread).
 * Defaults to false when uncertain so subagent sessions never receive self-only injections.
 */
function isConfirmedSelf(transcriptPath: string | null | undefined): boolean {
  if (!transcriptPath) return false;
  if (transcriptPath.includes('/subagents/')) return false;

  try {
    const fullPath = transcriptPath.replace('transcript.jsonl', 'transcript_full.jsonl');
    const targetPath = fs.existsSync(fullPath) ? fullPath : transcriptPath;
    if (!fs.existsSync(targetPath)) return false;

    const limit = 50 * 200;
    const raw = fs.readFileSync(targetPath, 'utf-8').trim().slice(0, limit);
    if (!raw) return false;

    const lines = raw.split('\n').filter(Boolean);
    if (lines.length === 0) return false;

    for (const line of lines.slice(0, 50)) {
      try {
        const row = JSON.parse(line) as TranscriptRow;
        if (_isSubagentRow(row)) return false;
      } catch { /* intentional best-effort fallback */ }
    }

    return true;
  } catch {
    console.error('[hook-base] guard probe failed — failing open (non-fatal)');
    return false;
  }
}

const isConfirmedOrchestrator = isConfirmedSelf;

function brainDirFromTranscript(transcriptPath: string | null | undefined): string | null {
  if (!transcriptPath) return null;
  const logsDir = path.dirname(transcriptPath);
  if (path.basename(logsDir) !== 'logs') return null;
  const sysDir = path.dirname(logsDir);
  if (path.basename(sysDir) !== '.system_generated') return null;
  return path.dirname(sysDir);
}

const KONOHA_COMMAND_PREFIX_RE = /(?:^|\s|>)(\/(?:konoha|sannin|genin|kage|chunin|jonin|anbu|tokubetsu-jonin|tokubetsu_jonin|akatsuki|yamanaka)\b|@(?:konoha|sannin|genin|kage|chunin|jonin|anbu|tokubetsu-jonin|tokubetsu_jonin|akatsuki|yamanaka)\b)/i;

function isKonohaInvocationPrompt(promptText: unknown): boolean {
  if (!promptText || typeof promptText !== 'string') return false;
  return KONOHA_COMMAND_PREFIX_RE.test(promptText.trim());
}

function isKonohaSessionActive(contextOrPath: HookSessionContext | string | null = null): boolean {
  if (process.env.KONOHA_MANAGED_CONTEXT === '1' || process.env.KONOHA_TASK_ID || process.env.KONOHA_ACTIVE_SESSION === '1') {
    return true;
  }
  const transcriptPath = typeof contextOrPath === 'string'
    ? contextOrPath
    : (contextOrPath && (contextOrPath.transcriptPath || contextOrPath.transcript_path));
  if (transcriptPath && fs.existsSync(transcriptPath)) {
    try {
      const raw = fs.readFileSync(transcriptPath, 'utf-8');
      if (KONOHA_COMMAND_PREFIX_RE.test(raw) || raw.includes('task_mw') || raw.includes('sannin') || raw.includes('konoha.')) {
        return true;
      }
    } catch { /* ignore */ }
  }
  const promptText = contextOrPath && typeof contextOrPath === 'object'
    ? (contextOrPath.prompt || contextOrPath.user_prompt || contextOrPath.content || contextOrPath.message)
    : undefined;
  if (typeof promptText === 'string' && isKonohaInvocationPrompt(promptText)) {
    return true;
  }
  return false;
}

const TRUSTED_KONOHA_TASK_FILE_RE = /(?:^|\/)(?:\.konoha\/tmp|konoha-tmp)\/([a-zA-Z0-9_-]{1,32})\/([a-zA-Z0-9._-]{1,64})\/([a-zA-Z0-9._-]{1,96})\/scratch\/tasks\/([a-zA-Z0-9._-]{1,96})\/(walkthrough_todos\.json|status\.json|walkthrough\.md|compact_checkpoint\.json|plan\.md|final_report\.md)$/;

const CANONICAL_KONOHA_SUBAGENTS = new Set([
  'sannin',
  'kage',
  'jonin',
  'anbu',
  'chunin',
  'genin',
  'tokubetsu-jonin',
  'tokubetsu_jonin',
  'akatsuki',
  'yamanaka'
]);

function isCanonicalKonohaSubagentName(rawName: unknown): boolean {
  if (!rawName || typeof rawName !== 'string') return false;
  const cleaned = rawName.trim().toLowerCase().replace(/^@/, '');
  return CANONICAL_KONOHA_SUBAGENTS.has(cleaned);
}

function isTrustedKonohaTaskReadPath(rawPath: unknown): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  if (rawPath.includes('\0')) return false;
  const trimmed = rawPath.trim().replace(/^file:\/\//i, '');
  if (!trimmed || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) return false;

  let expanded = trimmed;
  if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
    expanded = path.join(home, expanded.slice(2));
  }
  const normalizedFwd = path.resolve(expanded).replace(/\\/g, '/');
  if (!TRUSTED_KONOHA_TASK_FILE_RE.test(normalizedFwd)) {
    return false;
  }

  try {
    if (fs.existsSync(expanded)) {
      const lstat = fs.lstatSync(expanded);
      if (lstat.isSymbolicLink()) return false;
      const realFwd = fs.realpathSync(expanded).replace(/\\/g, '/');
      if (!TRUSTED_KONOHA_TASK_FILE_RE.test(realFwd)) return false;
    } else {
      const parentDir = path.dirname(expanded);
      if (fs.existsSync(parentDir)) {
        const lstatParent = fs.lstatSync(parentDir);
        if (lstatParent.isSymbolicLink()) return false;
      }
    }
  } catch {
    return false;
  }
  return true;
}

export {
  readStdin,
  readStdinJson,
  respond,
  respondNoop,
  isConfirmedSelf,
  isConfirmedOrchestrator,
  brainDirFromTranscript,
  isKonohaInvocationPrompt,
  isKonohaSessionActive,
  isCanonicalKonohaSubagentName,
  isTrustedKonohaTaskReadPath,
  KONOHA_COMMAND_PREFIX_RE,
  TRUSTED_KONOHA_TASK_FILE_RE
};
