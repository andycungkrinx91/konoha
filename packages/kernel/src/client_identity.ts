/**
 * packages/kernel/src/client_identity.ts — Unified MCP client identity & session env resolution.
 *
 * Single source of truth used by stdio MCP servers, protocol handlers, CLI (`--tool`),
 * tool-call loggers, and activity adapters:
 *  1. `clientInfo.name` is checked FIRST; unknown non-empty names preserve their raw value.
 *  2. Environment variables (`ACTIVE_CLIENT`, `KONOHA_CLIENT`, harness markers) are fallback ONLY
 *     when no connection client identity is supplied (e.g. `--tool` CLI).
 *  3. Empty/missing identity resolves to `'unattributed'`, never silently `'antigravity'`.
 */
'use strict';

export const CANONICAL_MCP_CLIENTS = Object.freeze([
  'antigravity',
  'cursor',
  'claudecode',
  'opencode',
  'commandcode',
  'codex',
  'pi',
  'omp'
] as const);

const OMP_STATE_ENV_VARS = Object.freeze([
  'PI_SESSION_FILE',
  'PI_CODING_AGENT_DIR',
  'PI_CODING_AGENT_SESSION_DIR',
  'OMP_SESSION_FILE',
  'OMP_HOME'
]);

const PLACEHOLDER_CLIENT_NAMES = new Set(['unattributed', 'unknown', 'default']);

/**
 * Checks whether Pi-inherited state paths point to an OMP (`.omp`) directory.
 */
export function envPointsAtOmpStateDir(env: NodeJS.ProcessEnv = process.env): boolean {
  for (const name of OMP_STATE_ENV_VARS) {
    const raw = env[name];
    if (!raw) continue;
    const normalized = String(raw).replace(/\\/g, '/');
    if (normalized === '.omp' || normalized.includes('/.omp/') || normalized.endsWith('/.omp')) {
      return true;
    }
  }
  return false;
}

/**
 * Maps a raw client name (from `clientInfo.name` or env override) onto a canonical
 * 8-harness client ID, `'unattributed'` for placeholder values, or the trimmed raw name
 * for unknown non-empty clients. Returns `null` when blank/absent.
 */
export function mapClientName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_CLIENT_NAMES.has(lower)) return 'unattributed';

  if (lower.includes('codex') || lower.includes('openai')) return 'codex';
  // OMP before Pi: OMP reuses Pi env variables and can report both tokens.
  if (/(?:^|[-_\s/])omp(?:$|[-_\s/])/.test(lower) || lower.includes('oh-my-pi')) return 'omp';
  if (lower.includes('commandcode') || lower.includes('command-code')) return 'commandcode';
  if (lower.includes('opencode') || lower.includes('open-code')) return 'opencode';
  if (lower.includes('claude')) return 'claudecode';
  if (lower.includes('cursor')) return 'cursor';
  if (
    lower === 'pi' ||
    lower === 'pi.dev' ||
    lower.includes('pi-mcp') ||
    lower.includes('pi.dev') ||
    lower.includes('pi-coding-agent') ||
    lower.endsWith('-pi') ||
    lower.includes('pi-')
  ) {
    return 'pi';
  }
  if (
    lower.includes('antigravity') ||
    lower === 'agy' ||
    /(?:^|[-_\s/])agy(?:$|[-_\s/])/.test(lower) ||
    lower === 'ide' ||
    lower === 'gemini' ||
    lower.startsWith('gemini-') ||
    lower.includes('gemini-cli')
  ) {
    return 'antigravity';
  }
  return trimmed;
}

/**
 * Resolves active client from process env ONLY (CLI `--tool` fallback when no MCP connection exists).
 */
export function detectClientFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const activeOverride = (env.ACTIVE_CLIENT || env.KONOHA_CLIENT || '').trim();
    if (activeOverride) {
      const mapped = mapClientName(activeOverride);
      if (mapped && mapped !== 'unattributed') return mapped;
    }

    if (env.CODEX_SESSION || env.CODEX_THREAD_ID || env.CODEX_CI) return 'codex';
    if (env.OMP_SESSION || env.OMP_SESSION_ID || env.OMP_CLIENT || env.OMP_AGENT) return 'omp';
    if (env.OPENCODE_CLIENT === '1' || env.OPENCODE_SESSION === '1' || env.OPENCODE_SESSION_ID) return 'opencode';
    if (env.COMMANDCODE_CLIENT === '1' || env.COMMANDCODE_SESSION === '1' || env.COMMANDCODE_SESSION_ID) return 'commandcode';
    if (env.CLAUDE_CODE_CHILD_SESSION === '1' || env.CLAUDE_CONVERSATION_ID || env.CLAUDE_CODE_HOOK || env.CLAUDE_CODE_SESSION || env.CLAUDECODE) return 'claudecode';
    if (envPointsAtOmpStateDir(env)) return 'omp';
    if (env.PI_CODING_AGENT || env.PI_SESSION_FILE || env.PI_SESSION_ID) return 'pi';
    if (env.CURSOR_SESSION_ID || env.CURSOR_SESSION || env.CURSOR_TRACE_ID) return 'cursor';

    const convId = env.ANTIGRAVITY_CONVERSATION_ID || env.ANTIGRAVITY_SESSION;
    const hasAgyEnv = Object.keys(env).some((k) => k.startsWith('AGY_') || k.startsWith('ANTIGRAVITY_'));
    if (convId || hasAgyEnv) {
      if (env.PI_CODING_AGENT || env.PI_SESSION_FILE || env.PI_SESSION_ID) return 'pi';
      return 'antigravity';
    }

    return 'unattributed';
  } catch {
    return 'unattributed';
  }
}

/**
 * Unified resolver: `clientInfo.name` first, env second (unless disabled), else `'unattributed'`.
 */
export function resolveClientIdentity(opts?: {
  clientInfo?: { name?: unknown } | null;
  env?: NodeJS.ProcessEnv;
  allowEnvFallback?: boolean;
}): string {
  const infoName = opts?.clientInfo && typeof opts.clientInfo === 'object' ? opts.clientInfo.name : undefined;
  const fromInfo = mapClientName(infoName);
  if (fromInfo !== null) return fromInfo;
  if (opts?.allowEnvFallback === false) return 'unattributed';
  return detectClientFromEnv(opts?.env ?? process.env);
}

function _sessionFileStem(filePath: string | undefined): string {
  if (!filePath) return '';
  const normalized = String(filePath).replace(/\\/g, '/');
  const base = normalized.split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

function _isOmpScopedPath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  const normalized = String(filePath).replace(/\\/g, '/');
  return (
    normalized === '.omp' ||
    normalized.includes('/.omp/') ||
    normalized.endsWith('/.omp') ||
    normalized.startsWith('.omp/')
  );
}

/**
 * Resolves a session ID exclusively from env vars belonging to `client` (never cross-client).
 */
export function resolveSessionIdForClientEnv(client: string, env: NodeJS.ProcessEnv = process.env): string {
  const norm = mapClientName(client) || client;
  if (!norm || norm === 'unattributed') return '';
  if (norm === 'antigravity') return env.ANTIGRAVITY_CONVERSATION_ID || '';
  if (norm === 'claudecode') return env.CLAUDE_CONVERSATION_ID || env.CLAUDE_CODE_SESSION_ID || env.KONOHA_PARENT_SESSION_ID || '';
  if (norm === 'pi') {
    if (env.PI_SESSION_ID) return env.PI_SESSION_ID;
    const stem = _sessionFileStem(env.PI_SESSION_FILE);
    if (stem) return stem;
    return '';
  }
  if (norm === 'cursor') return env.CURSOR_SESSION_ID || '';
  if (norm === 'opencode') return env.OPENCODE_SESSION_ID || '';
  if (norm === 'commandcode') return env.COMMANDCODE_SESSION_ID || '';
  if (norm === 'codex') return env.CODEX_THREAD_ID || env.CODEX_SESSION || '';
  if (norm === 'omp') {
    const direct = env.OMP_SESSION_ID || env.OMP_SESSION || env.OMP_AGENT_ID;
    if (direct) return direct;
    const ompStem = _sessionFileStem(env.OMP_SESSION_FILE);
    if (ompStem) return ompStem;
    if (_isOmpScopedPath(env.PI_SESSION_FILE)) {
      const piOmpStem = _sessionFileStem(env.PI_SESSION_FILE);
      if (piOmpStem) return piOmpStem;
    }
    return '';
  }
  return env.SESSION_ID || env.KONOHA_SESSION_ID || '';
}
