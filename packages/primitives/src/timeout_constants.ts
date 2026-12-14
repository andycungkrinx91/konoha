/**
 * Fixed operation timeout budgets and actionable timeout handling helpers.
 *
 * Project invariant:
 * - Embed timeout:     1800 s (1_800_000 ms)
 * - Migrate timeout:   1800 s (1_800_000 ms)
 * - Installer timeout: 3600 s (3_600_000 ms)
 */

export const FIXED_EMBED_TIMEOUT_SECONDS = 1800;
export const FIXED_EMBED_TIMEOUT_MS = 1_800_000;

export const FIXED_MIGRATE_TIMEOUT_SECONDS = 1800;
export const FIXED_MIGRATE_TIMEOUT_MS = 1_800_000;

export const FIXED_INSTALLER_TIMEOUT_SECONDS = 3600;
export const FIXED_INSTALLER_TIMEOUT_MS = 3_600_000;

export type TimeoutOperationKind = 'embed' | 'migrate' | 'installer';

export interface OperationTimeoutHandlingInput {
  operation: TimeoutOperationKind;
  timeoutSeconds?: number;
  committedChunks?: number;
  totalChunks?: number;
  embeddedChunks?: number;
  pendingSkills?: number;
  pendingReferences?: number;
  deferredSkills?: number;
  resumeCommand?: string;
  detail?: string;
}

const TIMEOUT_ERROR_RE =
  /\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|INDEX_TIMEOUT|EMBED_BUDGET_EXCEEDED|SIGTERM)\b|timed?\s*out|time budget|aborted due to timeout/i;

export function isTimeoutError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'string') return TIMEOUT_ERROR_RE.test(err);
  if (typeof err !== 'object') return false;

  const record = err as {
    code?: unknown;
    signal?: unknown;
    killed?: unknown;
    name?: unknown;
    message?: unknown;
  };
  if (record.code === 'ETIMEDOUT' || record.code === 'ESOCKETTIMEDOUT' || record.code === 'EMBED_BUDGET_EXCEEDED') {
    return true;
  }
  if (record.signal === 'SIGTERM') return true;
  if (record.killed === true && (record.signal === 'SIGTERM' || record.code === 'ETIMEDOUT')) return true;
  if (record.name === 'EmbedBudgetExceededError') return true;
  return typeof record.message === 'string' && TIMEOUT_ERROR_RE.test(record.message);
}

function resolveBudgetSeconds(operation: TimeoutOperationKind, raw?: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.round(raw);
  if (operation === 'installer') return FIXED_INSTALLER_TIMEOUT_SECONDS;
  if (operation === 'migrate') return FIXED_MIGRATE_TIMEOUT_SECONDS;
  return FIXED_EMBED_TIMEOUT_SECONDS;
}

export function formatOperationTimeoutHandling(input: OperationTimeoutHandlingInput): string {
  const budgetSec = resolveBudgetSeconds(input.operation, input.timeoutSeconds);

  if (input.operation === 'embed') {
    const committed = typeof input.committedChunks === 'number'
      ? input.committedChunks
      : (typeof input.embeddedChunks === 'number' ? input.embeddedChunks : undefined);
    const chunkProgress = committed !== undefined
      ? (typeof input.totalChunks === 'number' && input.totalChunks > 0
          ? `${committed}/${input.totalChunks} chunks committed`
          : `${committed} chunks committed`)
      : 'committed embedding slabs saved';
    const resume = input.resumeCommand || 'code_index({ root, embed: true })';
    return `Embed time budget (${budgetSec}s) reached; ${chunkProgress}. AST and FTS5 index are ready; resume remaining embeddings with \`${resume}\`.`;
  }

  if (input.operation === 'migrate') {
    const parts: string[] = [];
    if (typeof input.deferredSkills === 'number' && input.deferredSkills > 0) {
      parts.push(`${input.deferredSkills} skill(s) deferred`);
    }
    if (typeof input.pendingSkills === 'number' && input.pendingSkills > 0) {
      parts.push(`${input.pendingSkills} skill(s) pending embeddings`);
    }
    if (typeof input.pendingReferences === 'number' && input.pendingReferences > 0) {
      parts.push(`${input.pendingReferences} reference doc(s) pending embeddings`);
    }
    if (typeof input.committedChunks === 'number' && input.committedChunks > 0) {
      parts.push(`${input.committedChunks} chunk(s) committed`);
    }
    const progressText = parts.length > 0 ? ` (${parts.join(', ')})` : '';
    const resume = input.resumeCommand || 'konoha migrate --rebuild-embeddings';
    return `Migration time budget (${budgetSec}s) reached${progressText}. Skills FTS5 index remains usable; run \`${resume}\` to finish embeddings or \`konoha migrate --skip-embeddings\` for lexical-only mode.`;
  }

  const detailSuffix = input.detail ? ` (${input.detail})` : '';
  const retryCmd = input.resumeCommand || 'konoha upgrade --yes';
  return `Installer timed out after ${budgetSec}s${detailSuffix}. Retry with \`${retryCmd}\`, use \`--fetch-timeout=${FIXED_INSTALLER_TIMEOUT_MS}\`, or bypass optional tools via \`--no-embed\`, \`KONOHA_SKIP_FORMA_INSTALL=1\`, or \`KONOHA_SKIP_RTK_INSTALL=1\`.`;
}
