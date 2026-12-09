/**
 * Stream-read a line range with line numbers and pagination.
 * Pure Node.js in-process implementation with zero memory bloat on large files (>1000 lines).
 */

import * as fs from 'node:fs';
import * as common from './common';

const DEFAULT_CHUNK_SIZE = 200;
const MAX_SPAN = 250;
const MAX_LINE_CHARS = 1000;
const DEFAULT_BYTE_BUDGET = 262144; // 256KB covers full spans with rich context
const LARGE_FILE_STREAM_THRESHOLD = 10 * 1024 * 1024;
const STREAM_CHUNK_SIZE = 65536;
const MAX_LINE_BUFFER_BYTES = 1024 * 1024;

export interface ReadFileRangeArgs {
  path?: string;
  file_path?: string;
  filepath?: string;
  FilePath?: string;
  Path?: string;
  start_line?: number | string;
  StartLine?: number | string;
  start?: number | string;
  line_start?: number | string;
  from?: number | string;
  offset?: number | string;
  line?: number | string;
  end_line?: number | string;
  EndLine?: number | string;
  end?: number | string;
  line_end?: number | string;
  to?: number | string;
  limit?: number | string;
  lines?: number | string;
  range?: [number | string, number | string];
  byte_budget?: number | string;
  max_bytes?: number | string;
  auto_paginate?: boolean;
  paginate?: boolean;
  auto_clamp?: boolean;
  chunk_loop?: boolean;
  workspace?: string | null;
  dev_root?: string | null;
}

export interface ReadFileRangePagination {
  current_page: number;
  total_pages: number;
  chunk_size: number;
  is_clamped: boolean;
  next_command: string | null;
}

export interface ReadFileRangeResult {
  path: string;
  exists: boolean;
  not_found: boolean;
  is_directory?: boolean;
  start_line: number;
  end_line: number;
  line_count: number;
  total_lines: number;
  returned_range: [number, number];
  complete: boolean;
  has_more: boolean;
  next_range: [number, number] | null;
  remaining_lines: number;
  pagination: ReadFileRangePagination;
  hint?: string;
  text: string;
}

function _resolveLineBounds(args: ReadFileRangeArgs): { startLine: number; endLineInput: number } {
  let startVal = args.start_line ?? args.StartLine ?? args.start ?? args.line_start ?? args.from ?? args.offset ?? args.line;
  let endVal = args.end_line ?? args.EndLine ?? args.end ?? args.line_end ?? args.to;
  if (endVal === undefined && startVal !== undefined) {
    if (args.limit !== undefined) endVal = Number(startVal) + Number(args.limit) - 1;
    else if (args.lines !== undefined) endVal = Number(startVal) + Number(args.lines) - 1;
  }
  if (Array.isArray(args.range) && args.range.length >= 2) {
    if (startVal === undefined) startVal = args.range[0];
    if (endVal === undefined) endVal = args.range[1];
  }
  const startLine = parseInt(String(startVal !== undefined ? startVal : 1), 10);
  const endLineInput = parseInt(String(endVal !== undefined ? endVal : startLine), 10);
  return { startLine, endLineInput };
}

function _formatReadLine(buf: Buffer, lineStart: number, rawLineEnd: number, currentLine: number): string {
  let lineEnd = rawLineEnd;
  if (lineEnd > lineStart && buf[lineEnd - 1] === 0x0D) lineEnd--;
  let lineStr = buf.toString('utf8', lineStart, lineEnd);
  if (lineStr.length > MAX_LINE_CHARS) {
    lineStr = lineStr.substring(0, MAX_LINE_CHARS) + `... [line truncated from ${lineStr.length} chars]`;
  }
  return `${String(currentLine).padStart(6, ' ')}|${lineStr}`;
}

function _collectFileRangeLines(
  buf: Buffer,
  startLine: number,
  targetEndLine: number,
  byteBudget: number
): { linesOut: string[]; actualEndLine: number; totalLines: number } {
  const bufLen = buf.length;
  let currentLine = 1;
  let lineStart = 0;
  const linesOut: string[] = [];
  let bytesCount = 0;
  let budgetExhausted = false;
  let actualEndLine = startLine - 1;

  for (let i = 0; i < bufLen; i++) {
    if (buf[i] !== 0x0A) continue;
    if (!budgetExhausted && currentLine >= startLine && currentLine <= targetEndLine) {
      const formatted = _formatReadLine(buf, lineStart, i, currentLine);
      const lineBytes = Buffer.byteLength(formatted, 'utf8') + 1;
      if (linesOut.length > 0 && bytesCount + lineBytes > byteBudget) {
        budgetExhausted = true;
      } else {
        bytesCount += lineBytes;
        linesOut.push(formatted);
        actualEndLine = currentLine;
      }
    }
    currentLine++;
    lineStart = i + 1;
  }

  if (!budgetExhausted && lineStart < bufLen && currentLine >= startLine && currentLine <= targetEndLine) {
    const formatted = _formatReadLine(buf, lineStart, bufLen, currentLine);
    const lineBytes = Buffer.byteLength(formatted, 'utf8') + 1;
    if (linesOut.length === 0 || bytesCount + lineBytes <= byteBudget) {
      linesOut.push(formatted);
      actualEndLine = currentLine;
    }
  }

  const totalLines = (bufLen === 0) ? 0 : (buf[bufLen - 1] === 0x0A ? currentLine - 1 : currentLine);
  return { linesOut, actualEndLine, totalLines };
}

function _collectFileRangeChunked(
  filePath: string,
  startLine: number,
  targetEndLine: number,
  byteBudget: number
): { linesOut: string[]; actualEndLine: number; totalLines: number } {
  const linesOut: string[] = [];
  let bytesCount = 0;
  let budgetExhausted = false;
  let currentLine = 1;
  let actualEndLine = startLine - 1;
  let totalBytesRead = 0;
  let lastByte = 0;
  let lineChunks: Buffer[] = [];
  let lineBufBytes = 0;

  const chunk = Buffer.allocUnsafe(STREAM_CHUNK_SIZE);
  const fd = fs.openSync(filePath, 'r');
  try {
    for (;;) {
      const bytesRead = fs.readSync(fd, chunk, 0, STREAM_CHUNK_SIZE, null);
      if (bytesRead <= 0) break;
      totalBytesRead += bytesRead;
      lastByte = chunk[bytesRead - 1];
      const view = chunk.subarray(0, bytesRead);
      let pos = 0;
      while (pos < bytesRead) {
        const nlIdx = view.indexOf(0x0A, pos);
        const collecting = !budgetExhausted && currentLine >= startLine && currentLine <= targetEndLine;
        if (nlIdx === -1) {
          if (collecting && lineBufBytes < MAX_LINE_BUFFER_BYTES) {
            const sliceEnd = Math.min(bytesRead, pos + (MAX_LINE_BUFFER_BYTES - lineBufBytes));
            lineChunks.push(Buffer.from(view.subarray(pos, sliceEnd)));
            lineBufBytes += sliceEnd - pos;
          }
          break;
        }
        if (collecting) {
          if (nlIdx > pos && lineBufBytes < MAX_LINE_BUFFER_BYTES) {
            const sliceEnd = Math.min(nlIdx, pos + (MAX_LINE_BUFFER_BYTES - lineBufBytes));
            lineChunks.push(Buffer.from(view.subarray(pos, sliceEnd)));
          }
          const combined = lineChunks.length === 1 ? lineChunks[0] : Buffer.concat(lineChunks);
          const formatted = _formatReadLine(combined, 0, combined.length, currentLine);
          const lineBytes = Buffer.byteLength(formatted, 'utf8') + 1;
          if (linesOut.length > 0 && bytesCount + lineBytes > byteBudget) {
            budgetExhausted = true;
          } else {
            bytesCount += lineBytes;
            linesOut.push(formatted);
            actualEndLine = currentLine;
          }
        }
        lineChunks = [];
        lineBufBytes = 0;
        currentLine++;
        pos = nlIdx + 1;
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  if (totalBytesRead === 0) {
    return { linesOut: [], actualEndLine: 0, totalLines: 0 };
  }
  if (lastByte !== 0x0A) {
    if (!budgetExhausted && currentLine >= startLine && currentLine <= targetEndLine) {
      const combined = lineChunks.length === 1 ? lineChunks[0] : Buffer.concat(lineChunks);
      const formatted = _formatReadLine(combined, 0, combined.length, currentLine);
      const lineBytes = Buffer.byteLength(formatted, 'utf8') + 1;
      if (linesOut.length === 0 || bytesCount + lineBytes <= byteBudget) {
        linesOut.push(formatted);
        actualEndLine = currentLine;
      }
    }
    return { linesOut, actualEndLine, totalLines: currentLine };
  }
  return { linesOut, actualEndLine, totalLines: currentLine - 1 };
}

function _emptyRangeResult(
  filePath: string,
  startLine: number,
  opts: { exists: boolean; notFound: boolean; isDirectory?: boolean; hint: string }
): ReadFileRangeResult {
  return {
    path: filePath,
    exists: opts.exists,
    not_found: opts.notFound,
    ...(opts.isDirectory ? { is_directory: true } : {}),
    start_line: startLine,
    end_line: startLine - 1,
    line_count: 0,
    total_lines: 0,
    returned_range: [startLine, startLine - 1],
    complete: true,
    has_more: false,
    next_range: null,
    remaining_lines: 0,
    pagination: {
      current_page: 1,
      total_pages: 0,
      chunk_size: DEFAULT_CHUNK_SIZE,
      is_clamped: false,
      next_command: null
    },
    hint: opts.hint,
    text: ''
  };
}

function readFileRange(args: ReadFileRangeArgs = {}): ReadFileRangeResult {
  const rawPath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  const filePath = common.resolvePath(rawPath, args.workspace, args.dev_root);

  const { startLine, endLineInput } = _resolveLineBounds(args);
  const parsedBudget = parseInt(String(args.byte_budget ?? args.max_bytes ?? DEFAULT_BYTE_BUDGET), 10);
  const byteBudget = Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : DEFAULT_BYTE_BUDGET;

  if (Number.isNaN(startLine) || Number.isNaN(endLineInput) || startLine < 1 || endLineInput < 1) {
    throw new Error('start_line and end_line must be >= 1');
  }
  if (endLineInput < startLine) {
    throw new Error('end_line must be >= start_line');
  }

  // Graceful auto-clamping when requested span exceeds MAX_SPAN (250 lines):
  // When auto_paginate is enabled (default via MCP router), clamp to DEFAULT_CHUNK_SIZE (200 lines)
  // When strict/direct call without auto_paginate, enforce MAX_SPAN refusal
  const requestedSpan = endLineInput - startLine + 1;
  const autoPaginate = Boolean(args.auto_paginate || args.paginate || args.auto_clamp || args.chunk_loop);

  if (requestedSpan > MAX_SPAN && !autoPaginate) {
    throw new Error(
      `Refused: requested span is ${requestedSpan} lines (max ${MAX_SPAN}). ` +
      'Narrow the range, read in chunks, or pass auto_paginate: true.'
    );
  }

  if (!fs.existsSync(filePath)) {
    return _emptyRangeResult(filePath, startLine, {
      exists: false,
      notFound: true,
      hint: common.buildMissingPathHint(filePath, 'file', args.workspace, args.dev_root)
    });
  }

  const stat = fs.statSync(filePath);
  if (stat.isDirectory()) {
    return _emptyRangeResult(filePath, startLine, {
      exists: true,
      notFound: false,
      isDirectory: true,
      hint: common.buildNotDirectoryHint(filePath)
    });
  }
  if (!stat.isFile()) {
    return _emptyRangeResult(filePath, startLine, {
      exists: false,
      notFound: true,
      hint: common.buildMissingPathHint(filePath, 'file', args.workspace, args.dev_root)
    });
  }

  const isAutoClamped = requestedSpan > MAX_SPAN;
  const targetEndLine = isAutoClamped ? (startLine + DEFAULT_CHUNK_SIZE - 1) : endLineInput;

  const collected = stat.size > LARGE_FILE_STREAM_THRESHOLD
    ? _collectFileRangeChunked(filePath, startLine, targetEndLine, byteBudget)
    : _collectFileRangeLines(fs.readFileSync(filePath), startLine, targetEndLine, byteBudget);
  const { linesOut, totalLines } = collected;
  let { actualEndLine } = collected;

  const outOfRange = linesOut.length === 0 && (totalLines === 0 || startLine > totalLines);
  if (outOfRange) {
    actualEndLine = totalLines;
  } else if (linesOut.length === 0 && startLine <= totalLines) {
    actualEndLine = startLine;
  }

  const complete = outOfRange || actualEndLine >= totalLines;
  const remainingLines = outOfRange ? 0 : Math.max(0, totalLines - actualEndLine);
  const stepSize = isAutoClamped
    ? DEFAULT_CHUNK_SIZE
    : Math.max(1, linesOut.length > 0 ? (actualEndLine - startLine + 1) : (targetEndLine - startLine + 1));
  const nextSpan = Math.min(isAutoClamped ? DEFAULT_CHUNK_SIZE : MAX_SPAN, stepSize);
  const nextStart = actualEndLine + 1;
  const nextEnd = Math.min(totalLines, nextStart + nextSpan - 1);
  const nextRange: [number, number] | null = !complete && nextStart <= totalLines ? [nextStart, nextEnd] : null;

  const chunkSize = isAutoClamped ? DEFAULT_CHUNK_SIZE : stepSize;
  const totalPages = totalLines > 0 ? Math.ceil(totalLines / chunkSize) : 1;
  const currentPage = Math.min(totalPages, Math.max(1, Math.ceil(startLine / chunkSize)));
  const returnedRange: [number, number] = linesOut.length > 0 ? [startLine, actualEndLine] : [0, 0];
  const effectiveEndLine = linesOut.length > 0 ? actualEndLine : 0;

  return {
    path: filePath,
    exists: true,
    not_found: false,
    start_line: startLine,
    end_line: effectiveEndLine,
    line_count: linesOut.length,
    total_lines: totalLines,
    returned_range: returnedRange,
    complete,
    has_more: !complete,
    next_range: nextRange,
    remaining_lines: remainingLines,
    pagination: {
      current_page: currentPage,
      total_pages: totalPages,
      chunk_size: chunkSize,
      is_clamped: isAutoClamped,
      next_command: nextRange ? `konoha.read_file_range(start_line: ${nextRange[0]}, end_line: ${nextRange[1]})` : null
    },
    text: linesOut.join('\n')
  };
}

export { readFileRange, readFileRange as run };
