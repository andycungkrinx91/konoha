/**
 * Read the first N lines of a file with line numbers. Max lines: 150.
 * Pure Node.js in-process implementation.
 */

import * as fs from 'node:fs';
import * as common from './common';

const DEFAULT_LINES = 50;
const MAX_LINES = 150;
const MAX_LINE_CHARS = 1000;
const DEFAULT_BYTE_BUDGET = 131072; // 128KB covers p99 of repository files
const READ_CHUNK_SIZE = 65536;
const MAX_LINE_BUFFER_BYTES = 1024 * 1024;
let _sharedChunk: Buffer | null = null;

function _formatLineText(line: string, lineNo: number): string {
  const safeLine = line.length > MAX_LINE_CHARS
    ? line.substring(0, MAX_LINE_CHARS) + `... [line truncated from ${line.length} chars]`
    : line;
  return `${String(lineNo).padStart(6, ' ')}|${safeLine}`;
}

function _formatLineBuffer(chunks: Buffer[], lineNo: number): string {
  const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
  let lineEnd = combined.length;
  if (lineEnd > 0 && combined[lineEnd - 1] === 0x0D) lineEnd--;
  return _formatLineText(combined.toString('utf8', 0, lineEnd), lineNo);
}

function _collectFileHeadLines(
  filePath: string,
  maxLines: number,
  byteBudget: number,
  fileSize = READ_CHUNK_SIZE
): { linesOut: string[]; totalLines: number } {
  const linesOut: string[] = [];
  let bytesCount = 0;
  let budgetExhausted = false;
  let currentLine = 1;
  let totalBytesRead = 0;
  let lastByte = 0;
  let lineChunks: Buffer[] = [];
  let lineBufBytes = 0;

  if (!_sharedChunk) _sharedChunk = Buffer.allocUnsafe(READ_CHUNK_SIZE);
  const chunk = _sharedChunk;
  const readCap = fileSize > 0 && fileSize < READ_CHUNK_SIZE ? fileSize : READ_CHUNK_SIZE;
  const fd = fs.openSync(filePath, 'r');
  try {
    for (;;) {
      const bytesRead = fs.readSync(fd, chunk, 0, readCap, null);
      if (bytesRead <= 0) break;
      totalBytesRead += bytesRead;
      lastByte = chunk[bytesRead - 1];
      const view = chunk.subarray(0, bytesRead);
      let pos = 0;
      while (pos < bytesRead) {
        const nlIdx = view.indexOf(0x0A, pos);
        const collecting = !budgetExhausted && linesOut.length < maxLines;
        if (nlIdx === -1) {
          if (collecting && lineBufBytes < MAX_LINE_BUFFER_BYTES) {
            const sliceEnd = Math.min(bytesRead, pos + (MAX_LINE_BUFFER_BYTES - lineBufBytes));
            lineChunks.push(Buffer.from(view.subarray(pos, sliceEnd)));
            lineBufBytes += sliceEnd - pos;
          }
          break;
        }
        if (collecting) {
          let formatted: string;
          if (lineChunks.length === 0) {
            const rawEnd = Math.min(nlIdx, pos + MAX_LINE_BUFFER_BYTES);
            const strEnd = rawEnd > pos && view[rawEnd - 1] === 0x0D ? rawEnd - 1 : rawEnd;
            formatted = _formatLineText(view.toString('utf8', pos, strEnd), currentLine);
          } else {
            if (nlIdx > pos && lineBufBytes < MAX_LINE_BUFFER_BYTES) {
              const sliceEnd = Math.min(nlIdx, pos + (MAX_LINE_BUFFER_BYTES - lineBufBytes));
              lineChunks.push(Buffer.from(view.subarray(pos, sliceEnd)));
            }
            formatted = _formatLineBuffer(lineChunks, currentLine);
          }
          const lineBytes = Buffer.byteLength(formatted, 'utf8') + 1;
          if (linesOut.length > 0 && bytesCount + lineBytes > byteBudget) {
            budgetExhausted = true;
          } else {
            bytesCount += lineBytes;
            linesOut.push(formatted);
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
    return { linesOut: [], totalLines: 0 };
  }
  if (lastByte !== 0x0A) {
    if (!budgetExhausted && linesOut.length < maxLines) {
      const formatted = _formatLineBuffer(lineChunks, currentLine);
      const lineBytes = Buffer.byteLength(formatted, 'utf8') + 1;
      if (linesOut.length === 0 || bytesCount + lineBytes <= byteBudget) {
        linesOut.push(formatted);
      }
    }
    return { linesOut, totalLines: currentLine };
  }
  return { linesOut, totalLines: currentLine - 1 };
}

export interface ReadFileHeadArgs {
  path?: string;
  file_path?: string;
  filepath?: string;
  FilePath?: string;
  Path?: string;
  max_lines?: number | string;
  maxLines?: number | string;
  lines?: number | string;
  limit?: number | string;
  count?: number | string;
  n?: number | string;
  byte_budget?: number | string;
  max_bytes?: number | string;
  workspace?: string | null;
  dev_root?: string | null;
}

export interface ReadFileHeadResult {
  path: string;
  exists: boolean;
  not_found: boolean;
  is_directory?: boolean;
  max_lines: number;
  line_count: number;
  total_lines: number;
  returned_range: [number, number];
  complete: boolean;
  next_range: [number, number] | null;
  remaining_lines: number;
  truncated: boolean;
  hint?: string;
  text: string;
}

function _emptyHeadResult(
  filePath: string,
  maxLines: number,
  opts: { exists: boolean; notFound: boolean; isDirectory?: boolean; hint: string }
): ReadFileHeadResult {
  return {
    path: filePath,
    exists: opts.exists,
    not_found: opts.notFound,
    ...(opts.isDirectory ? { is_directory: true } : {}),
    max_lines: maxLines,
    line_count: 0,
    total_lines: 0,
    returned_range: [0, 0],
    complete: true,
    next_range: null,
    remaining_lines: 0,
    truncated: false,
    hint: opts.hint,
    text: ''
  };
}

function readFileHead(args: ReadFileHeadArgs = {}): ReadFileHeadResult {
  const rawPath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  const filePath = common.resolvePath(rawPath, args.workspace, args.dev_root);
  const rawMaxLines = args.max_lines !== undefined ? args.max_lines : (
    args.maxLines !== undefined ? args.maxLines : (
      args.lines !== undefined ? args.lines : (
        args.limit !== undefined ? args.limit : (
          args.count !== undefined ? args.count : (
            args.n !== undefined ? args.n : DEFAULT_LINES
          )
        )
      )
    )
  );
  const maxLines = parseInt(String(rawMaxLines), 10);
  const parsedBudget = parseInt(String(args.byte_budget ?? args.max_bytes ?? DEFAULT_BYTE_BUDGET), 10);
  const byteBudget = Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : DEFAULT_BYTE_BUDGET;

  if (Number.isNaN(maxLines) || maxLines < 1) {
    throw new Error('max_lines must be >= 1');
  }
  if (maxLines > MAX_LINES) {
    throw new Error(`Refused: max_lines ${maxLines} exceeds cap ${MAX_LINES}`);
  }

  if (!fs.existsSync(filePath)) {
    return _emptyHeadResult(filePath, maxLines, {
      exists: false,
      notFound: true,
      hint: common.buildMissingPathHint(filePath, 'file', args.workspace, args.dev_root)
    });
  }

  const stat = fs.statSync(filePath);
  if (stat.isDirectory()) {
    return _emptyHeadResult(filePath, maxLines, {
      exists: true,
      notFound: false,
      isDirectory: true,
      hint: common.buildNotDirectoryHint(filePath)
    });
  }
  if (!stat.isFile()) {
    return _emptyHeadResult(filePath, maxLines, {
      exists: false,
      notFound: true,
      hint: common.buildMissingPathHint(filePath, 'file', args.workspace, args.dev_root)
    });
  }

  const { linesOut, totalLines } = stat.size === 0
    ? { linesOut: [] as string[], totalLines: 0 }
    : _collectFileHeadLines(filePath, maxLines, byteBudget, stat.size);

  const returnedEnd = linesOut.length;
  const complete = returnedEnd >= totalLines;
  const remainingLines = Math.max(0, totalLines - returnedEnd);
  const nextSpan = returnedEnd > 0 ? returnedEnd : maxLines;
  const nextStart = returnedEnd + 1;
  const nextEnd = Math.min(totalLines, nextStart + nextSpan - 1);
  const nextRange: [number, number] | null = !complete && nextStart <= totalLines ? [nextStart, nextEnd] : null;

  return {
    path: filePath,
    exists: true,
    not_found: false,
    max_lines: maxLines,
    line_count: linesOut.length,
    total_lines: totalLines,
    returned_range: returnedEnd > 0 ? [1, returnedEnd] : [0, 0],
    complete,
    next_range: nextRange,
    remaining_lines: remainingLines,
    truncated: !complete,
    text: linesOut.join('\n')
  };
}

export { readFileHead, readFileHead as run };
