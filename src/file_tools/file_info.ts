/**
 * File metadata without reading full content — saves tokens before targeted reads.
 * Pure Node.js in-process implementation.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as common from './common';

export interface FileInfoArgs {
  path?: string;
  file_path?: string;
  filepath?: string;
  FilePath?: string;
  Path?: string;
  workspace?: string | null;
  dev_root?: string | null;
}

export interface FileInfoResult {
  path: string;
  basename: string;
  extension: string;
  size_bytes: number;
  modified_utc: string;
  is_probably_text: boolean;
  line_count: number | null;
}

function countLines(filePath: string): number {
  const content = fs.readFileSync(filePath, 'utf8');
  return (content.match(/\n/g) || []).length + (content.endsWith('\n') ? 0 : 1);
}

function fileInfo(args: FileInfoArgs = {}): FileInfoResult {
  const rawPath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  const filePath = common.resolvePath(rawPath, args.workspace, args.dev_root);

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const isText = common.isProbablyText(filePath);

  let lineCount: number | null = null;
  if (isText && stat.size <= 5000000) {
    try {
      lineCount = countLines(filePath);
    } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }
  }

  return {
    path: filePath,
    basename: path.basename(filePath),
    extension: ext,
    size_bytes: stat.size,
    modified_utc: new Date(stat.mtimeMs).toISOString(),
    is_probably_text: isText,
    line_count: lineCount
  };
}

export { fileInfo, fileInfo as run };
