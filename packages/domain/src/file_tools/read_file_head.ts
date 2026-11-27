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
  const byteBudget = parseInt(String(args.byte_budget || args.max_bytes || DEFAULT_BYTE_BUDGET), 10);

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

  const content = fs.readFileSync(filePath, 'utf8');
  const allLines = content.split(/\r?\n/);
  const totalLines = allLines.length;

  const linesOut: string[] = [];
  let bytesCount = 0;
  for (let idx = 0; idx < maxLines && idx < totalLines; idx++) {
    const lineNo = idx + 1;
    const line = allLines[idx];
    const safeLine = line.length > MAX_LINE_CHARS ? line.substring(0, MAX_LINE_CHARS) + `... [line truncated from ${line.length} chars]` : line;
    const formatted = `${String(lineNo).padStart(6, ' ')}|${safeLine}`;
    const lineBytes = Buffer.byteLength(formatted, 'utf8') + 1;
    if (linesOut.length > 0 && bytesCount + lineBytes > byteBudget) {
      break;
    }
    bytesCount += lineBytes;
    linesOut.push(formatted);
  }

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
    returned_range: [1, returnedEnd],
    complete,
    next_range: nextRange,
    remaining_lines: remainingLines,
    truncated: !complete,
    text: linesOut.join('\n')
  };
}

export { readFileHead, readFileHead as run };
