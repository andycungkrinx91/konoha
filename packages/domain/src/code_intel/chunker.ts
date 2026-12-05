'use strict';

/**
 * Syntax- and scope-aware code chunker.
 *
 * Splits declarations along AST/block boundaries while preserving leading
 * docstrings/comments and parent scope context, keeping chunks comfortably
 * inside MiniLM's 512-token context window.
 */

import * as crypto from 'crypto';
const {
  CHUNK_MAX_LINES,
  CHUNK_MAX_CHARS,
  CHUNK_OVERLAP_LINES
} = require('./config');

const CHUNK_SCHEMA_VERSION = 'ast-chunk-v1';

interface ChunkLimits {
  CHUNK_MAX_LINES?: number;
  CHUNK_MAX_CHARS?: number;
  CHUNK_OVERLAP_LINES?: number;
}

interface ChunkAnchor {
  startLine: number;
  endLine: number;
  kind?: string;
  name?: string;
  parentName?: string | null;
  [key: string]: unknown;
}

interface ChunkRecord {
  startLine: number;
  endLine: number;
  body: string;
  chunkKind: string;
  symbolName: string;
  parentName: string;
  contentHash: string;
}

function chunkHash(body: unknown): string {
  const norm = String(body || '').trim().replace(/\s+/g, ' ');
  return crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 24);
}

function isCommentOrDecoratorLine(trimmed: string): boolean {
  if (!trimmed) return false;
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('--') ||
    trimmed.startsWith('@')
  );
}

function extendStartWithLeadingDocs(lines: readonly string[], startLine: number, floorLine: number): number {
  let cursor = startLine - 1;
  let captured = 0;
  while (cursor >= floorLine && captured < 12) {
    const trimmed = (lines[cursor - 1] || '').trim();
    if (!isCommentOrDecoratorLine(trimmed)) break;
    cursor--;
    captured++;
  }
  return captured > 0 ? cursor + 1 : startLine;
}

function pushWindowedRange(
  lines: readonly string[],
  rangeSpec: Record<string, unknown>,
  limits: ChunkLimits,
  chunks: ChunkRecord[]
): void {
  const maxLines = limits.CHUNK_MAX_LINES || CHUNK_MAX_LINES;
  const maxChars = limits.CHUNK_MAX_CHARS || CHUNK_MAX_CHARS;
  const overlap = limits.CHUNK_OVERLAP_LINES !== undefined ? limits.CHUNK_OVERLAP_LINES : CHUNK_OVERLAP_LINES;
  const { startLine, endLine, chunkKind, symbolName, parentName } = rangeSpec as {
    startLine: number;
    endLine: number;
    chunkKind?: string;
    symbolName?: string;
    parentName?: string | null;
  };

  let s = startLine;
  while (s <= endLine) {
    let e = Math.min(endLine, s + maxLines - 1);
    let body = lines.slice(s - 1, e).join('\n');
    while (body.length > maxChars && e > s) {
      e--;
      body = lines.slice(s - 1, e).join('\n');
    }
    if (body.trim()) {
      chunks.push({
        startLine: s,
        endLine: e,
        body,
        chunkKind: chunkKind || 'block',
        symbolName: symbolName || '',
        parentName: parentName || '',
        contentHash: chunkHash(body)
      });
    }
    if (e >= endLine) break;
    s = Math.max(s + 1, e - overlap + 1);
  }
}

function childSpansForContainer(sym: ChunkAnchor, allSymbols: readonly ChunkAnchor[]): ChunkAnchor[] {
  return allSymbols
    .filter((child) => (
      child !== sym &&
      child.startLine > sym.startLine &&
      child.endLine <= sym.endLine
    ))
    .sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
}

function emitSymbolChunk(
  lines: readonly string[],
  anchor: ChunkAnchor,
  allSymbols: readonly ChunkAnchor[],
  limits: ChunkLimits,
  chunks: ChunkRecord[]
): void {
  const maxLines = limits.CHUNK_MAX_LINES || CHUNK_MAX_LINES;
  const maxChars = limits.CHUNK_MAX_CHARS || CHUNK_MAX_CHARS;
  const fullBody = lines.slice(anchor.startLine - 1, anchor.endLine).join('\n');
  const lineCount = anchor.endLine - anchor.startLine + 1;

  if (lineCount <= maxLines && fullBody.length <= maxChars) {
    if (fullBody.trim()) {
      chunks.push({
        startLine: anchor.startLine,
        endLine: anchor.endLine,
        body: fullBody,
        chunkKind: anchor.kind || 'symbol',
        symbolName: anchor.name || '',
        parentName: anchor.parentName || '',
        contentHash: chunkHash(fullBody)
      });
    }
    return;
  }

  const children = childSpansForContainer(anchor, allSymbols);
  if (children.length === 0) {
    pushWindowedRange(lines, {
      startLine: anchor.startLine,
      endLine: anchor.endLine,
      chunkKind: anchor.kind || 'symbol',
      symbolName: anchor.name || '',
      parentName: anchor.parentName || ''
    }, limits, chunks);
    return;
  }

  let cursor = anchor.startLine;
  for (const rawChild of children) {
    const child = rawChild as ChunkAnchor;
    if (child.startLine < cursor) continue;
    if (child.startLine > cursor) {
      pushWindowedRange(lines, {
        startLine: cursor,
        endLine: child.startLine - 1,
        chunkKind: anchor.kind || 'block',
        symbolName: anchor.name || '',
        parentName: anchor.parentName || ''
      }, limits, chunks);
    }
    pushWindowedRange(lines, {
      startLine: child.startLine,
      endLine: child.endLine,
      chunkKind: child.kind || 'method',
      symbolName: child.name || '',
      parentName: child.parentName || anchor.name || ''
    }, limits, chunks);
    cursor = child.endLine + 1;
  }
  if (cursor <= anchor.endLine) {
    pushWindowedRange(lines, {
      startLine: cursor,
      endLine: anchor.endLine,
      chunkKind: anchor.kind || 'block',
      symbolName: anchor.name || '',
      parentName: anchor.parentName || ''
    }, limits, chunks);
  }
}

function selectOutermostAnchors(lines: readonly string[], symbols: readonly ChunkAnchor[]): ChunkAnchor[] {
  const sorted = [...(symbols || [])].sort(
    (a, b) => a.startLine - b.startLine || b.endLine - a.endLine
  );
  const outer: ChunkAnchor[] = [];
  for (const sym of sorted) {
    if (outer.some((o) => sym.startLine >= o.startLine && sym.endLine <= o.endLine)) continue;
    const prevEnd = outer.length > 0 ? outer[outer.length - 1].endLine : 0;
    const startWithDocs = extendStartWithLeadingDocs(lines, sym.startLine, prevEnd + 1);
    outer.push({
      ...sym,
      startLine: startWithDocs
    });
  }
  return outer;
}

/**
 * Splits `source` into bounded chunks preserving outermost symbol boundaries,
 * child declarations inside oversized classes, leading docs, and gap regions.
 */
function buildChunks(
  source: string,
  symbols: readonly ChunkAnchor[],
  limits: Record<string, unknown> = {}
): ChunkRecord[] {
  const text = String(source || '');
  if (!text.trim()) return [];
  const lines = text.split('\n');
  const resolvedLimits = {
    CHUNK_MAX_LINES: limits.CHUNK_MAX_LINES || CHUNK_MAX_LINES,
    CHUNK_MAX_CHARS: limits.CHUNK_MAX_CHARS || CHUNK_MAX_CHARS,
    CHUNK_OVERLAP_LINES: limits.CHUNK_OVERLAP_LINES !== undefined ? limits.CHUNK_OVERLAP_LINES : CHUNK_OVERLAP_LINES
  };

  const chunks: ChunkRecord[] = [];
  const outer: ChunkAnchor[] = selectOutermostAnchors(lines, symbols);

  for (const anchor of outer) {
    emitSymbolChunk(lines, anchor, symbols || [], resolvedLimits, chunks);
  }

  let cursor = 1;
  for (const anchor of outer) {
    if (anchor.startLine > cursor) {
      pushWindowedRange(lines, {
        startLine: cursor,
        endLine: anchor.startLine - 1,
        chunkKind: 'block'
      }, resolvedLimits, chunks);
    }
    cursor = Math.max(cursor, anchor.endLine + 1);
  }
  if (cursor <= lines.length) {
    pushWindowedRange(lines, {
      startLine: cursor,
      endLine: lines.length,
      chunkKind: 'block'
    }, resolvedLimits, chunks);
  }

  return chunks;
}

export { buildChunks, CHUNK_SCHEMA_VERSION };
