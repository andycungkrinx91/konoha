/**
 * Pure framing, URI, and Location normalization helpers for the stdio LSP client.
 * Kept separate from lsp_client.ts so process spawning remains isolated.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LspPosition {
  line?: number;
  character?: number;
}

export interface LspRange {
  start?: LspPosition;
  end?: LspPosition;
}

export interface LspLocationLike {
  uri?: string;
  targetUri?: string;
  range?: LspRange;
  targetSelectionRange?: LspRange;
  targetRange?: LspRange;
}

export interface NormalizedLocation {
  relPath: string;
  line: number;
  character: number;
  endLine: number;
  endCharacter: number;
}

export interface LspTaggedError extends Error {
  code?: string;
  lspCode?: number;
}

export interface LspPendingEntry {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  abortHandler?: (() => void) | null;
}

export interface LspClientOptions {
  command?: string;
  args?: string[];
  rootPath?: string;
  env?: Record<string, string | undefined> | null;
  initializationOptions?: unknown;
  timeoutMs?: number | string;
  shutdownTimeoutMs?: number | string;
}

export interface LspRequestOptions {
  timeoutMs?: number | string;
  signal?: AbortSignal;
  includeDeclaration?: boolean;
}

export const HEADER_DELIMITER = Buffer.from('\r\n\r\n', 'ascii');
export const MAX_RX_BYTES = 16 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 2500;
export const DEFAULT_SHUTDOWN_MS = 800;

export function _resolveTimeoutMs(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function _encodeJsonRpc(payload: unknown): Buffer {
  const json = JSON.stringify(payload);
  const byteLen = Buffer.byteLength(json, 'utf8');
  const header = Buffer.from(`Content-Length: ${byteLen}\r\n\r\n`, 'ascii');
  const body = Buffer.from(json, 'utf8');
  return Buffer.concat([header, body]);
}

export function _parseContentLength(headerText: string): number {
  const lines = headerText.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^content-length:\s*(\d+)\s*$/i);
    if (m) return Number(m[1]);
  }
  return -1;
}

export function _normalizeHoverContents(contents: unknown): string {
  if (!contents) return '';
  if (typeof contents === 'string') return contents.trim();
  if (Array.isArray(contents)) {
    return contents.map(_normalizeHoverContents).filter(Boolean).join('\n').trim();
  }
  if (typeof contents === 'object') {
    const record = contents as { value?: unknown };
    if (typeof record.value === 'string') return record.value.trim();
  }
  return '';
}

export function _safeUriToRelPath(uri: unknown, rootPath: string): string | null {
  if (!uri || !String(uri).startsWith('file:')) return null;
  try {
    const abs = path.resolve(fileURLToPath(String(uri)));
    const root = path.resolve(rootPath);
    const rel = path.relative(root, abs);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return rel === '' ? '.' : null;
    }
    return rel.replace(/\\/g, '/');
  } catch {
    return null;
  }
}

export function _normalizeLocation(loc: unknown, rootPath: string): NormalizedLocation | null {
  if (!loc || typeof loc !== 'object') return null;
  const record = loc as LspLocationLike;
  const targetUri = record.uri || record.targetUri;
  const range = record.range || record.targetSelectionRange || record.targetRange;
  const relPath = _safeUriToRelPath(targetUri, rootPath);
  if (!relPath || !range || !range.start) return null;
  return {
    relPath,
    line: Number(range.start.line || 0) + 1,
    character: Number(range.start.character || 0),
    endLine: Number((range.end && range.end.line) || range.start.line || 0) + 1,
    endCharacter: Number((range.end && range.end.character) || range.start.character || 0)
  };
}
