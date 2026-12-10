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
  exists: boolean;
  not_found: boolean;
  is_directory?: boolean;
  basename: string;
  extension: string;
  size_bytes: number;
  modified_utc: string | null;
  is_probably_text: boolean;
  line_count: number | null;
  hint?: string;
}

function countLines(filePath: string): number {
  const buf = fs.readFileSync(filePath);
  if (buf.length === 0) return 0;
  let newlines = 0;
  let pos = 0;
  while ((pos = buf.indexOf(0x0A, pos)) !== -1) {
    newlines++;
    pos++;
  }
  return buf[buf.length - 1] === 0x0A ? newlines : newlines + 1;
}

function _buildMissingFileInfo(filePath: string, args: FileInfoArgs): FileInfoResult {
  return {
    path: filePath,
    exists: false,
    not_found: true,
    basename: path.basename(filePath),
    extension: path.extname(filePath).toLowerCase(),
    size_bytes: 0,
    modified_utc: null,
    is_probably_text: false,
    line_count: null,
    hint: common.buildMissingPathHint(filePath, 'file', args.workspace, args.dev_root)
  };
}

function fileInfo(args: FileInfoArgs = {}): FileInfoResult {
  const rawPath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  const filePath = common.resolvePath(rawPath, args.workspace, args.dev_root);

  if (!fs.existsSync(filePath)) {
    return _buildMissingFileInfo(filePath, args);
  }

  const stat = fs.statSync(filePath);
  if (stat.isDirectory()) {
    return {
      path: filePath,
      exists: true,
      not_found: false,
      is_directory: true,
      basename: path.basename(filePath),
      extension: '',
      size_bytes: stat.size,
      modified_utc: new Date(stat.mtimeMs).toISOString(),
      is_probably_text: false,
      line_count: null,
      hint: common.buildNotDirectoryHint(filePath)
    };
  }
  if (!stat.isFile()) {
    return _buildMissingFileInfo(filePath, args);
  }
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
    exists: true,
    not_found: false,
    basename: path.basename(filePath),
    extension: ext,
    size_bytes: stat.size,
    modified_utc: new Date(stat.mtimeMs).toISOString(),
    is_probably_text: isText,
    line_count: lineCount
  };
}

export { fileInfo, fileInfo as run };
