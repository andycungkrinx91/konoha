/**
 * Extract compact structural signatures (classes/functions) from a source file or directory.
 * Pure Node.js in-process implementation with pagination.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as common from './common';

export interface GetFileStructureArgs {
  path?: string;
  file_path?: string;
  filepath?: string;
  FilePath?: string;
  Path?: string;
  dir_path?: string;
  dir?: string;
  DirectoryPath?: string;
  limit?: number | string;
  page_size?: number | string;
  max_entries?: number | string;
  page?: number | string;
  workspace?: string | null;
  dev_root?: string | null;
}

export interface StructureSymbol {
  name: string;
  start_line: number;
  end_line?: number;
}

export interface DirectoryStructureResult {
  path: string;
  exists: boolean;
  not_found: boolean;
  is_directory: true;
  count: number;
  total_lines: number;
  returned_range: [number, number];
  complete: true;
  next_range: null;
  remaining_lines: 0;
  structure: string;
  text: string;
}

export interface FileStructureResult {
  path: string;
  exists: boolean;
  not_found: boolean;
  is_directory: false;
  symbols: StructureSymbol[];
  count?: number;
  line_count: number;
  total_lines: number;
  total_symbols: number;
  page: number;
  page_size: number;
  total_pages: number;
  returned_range: [number, number];
  complete: boolean;
  next_page: number | null;
  next_range: [number, number] | null;
  remaining_lines: number;
  truncation_notice: string | null;
  structure: string;
  hint?: string;
  text: string;
}

function _matchPythonSymbol(line: string, lineNo: number): StructureSymbol | null {
  const classMatch = line.match(/^\s*class\s+([a-zA-Z0-9_]+)(?:\((.*?)\))?:/);
  if (classMatch) {
    const bases = classMatch[2] ? `(${classMatch[2]})` : '';
    return { name: `class ${classMatch[1]}${bases}`, start_line: lineNo };
  }
  const fnMatch = line.match(/^\s*(async\s+)?def\s+([a-zA-Z0-9_]+)\s*\((.*?)\)\s*(?:->\s*([^:]+?))?\s*:/);
  if (fnMatch) {
    const prefix = fnMatch[1] ? 'async def' : 'def';
    const ret = fnMatch[4] ? ` -> ${fnMatch[4].trim()}` : '';
    return { name: `${prefix} ${fnMatch[2]}(${fnMatch[3]})${ret}`, start_line: lineNo };
  }
  return null;
}

function _matchJsTsSymbol(line: string, lineNo: number): StructureSymbol | null {
  const match = line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*(\*?\s*\w*)|class\s+(\w+)|(?:const|let|var)\s+(\w+)(?:\s*:[^=]+)?\s*=\s*(?:async\s*)?(?:<[^>]*>\s*)?(?:\([^)]*\)|[a-zA-Z0-9_]+)(?:\s*:\s*[^=]+?)?\s*=>|(?:const|let|var)\s+(\w+)(?:\s*:[^=]+)?\s*=\s*(?:async\s*)?function|(?:interface|type|enum)\s+(\w+))/);
  if (match) {
    let snippet = line.trim();
    if (snippet.length > 120) snippet = snippet.substring(0, 120) + '…';
    return { name: snippet, start_line: lineNo };
  }
  const methodMatch = line.match(/^\s*(?:(?:public|private|protected|override|abstract|static|async)\s+)*(?:get\s+|set\s+)?([a-zA-Z0-9_$]+)(?:<[^>]*>)?\s*\([^)]*\)(?:\s*:\s*[^{;]+)?\s*\{/);
  if (methodMatch && !['if', 'for', 'while', 'switch', 'catch', 'else', 'try', 'return'].includes(methodMatch[1])) {
    let snippet = line.trim();
    if (snippet.length > 120) snippet = snippet.substring(0, 120) + '…';
    return { name: snippet, start_line: lineNo };
  }
  return null;
}

function _matchGoSymbol(line: string, lineNo: number): StructureSymbol | null {
  const fnMatch = line.match(/^\s*func\s+(?:\((?:[^)]+)\)\s+)?([a-zA-Z0-9_]+)\s*\(/);
  if (fnMatch) {
    let snippet = line.trim();
    if (snippet.length > 120) snippet = snippet.substring(0, 120) + '…';
    return { name: snippet, start_line: lineNo };
  }
  const typeMatch = line.match(/^\s*type\s+([a-zA-Z0-9_]+)\s+(?:struct|interface)/);
  if (typeMatch) {
    return { name: line.trim(), start_line: lineNo };
  }
  return null;
}

function _matchGenericSymbol(line: string, lineNo: number): StructureSymbol | null {
  const match = line.match(/^\s*(?:pub\s+)?(?:async\s+)?(?:fn|func|def|class|struct|enum|interface|type)\s+(\w+)/);
  if (match) {
    let snippet = line.trim();
    if (snippet.length > 120) snippet = snippet.substring(0, 120) + '…';
    return { name: snippet, start_line: lineNo };
  }
  return null;
}

function _getSymbolMatcher(ext: string): (line: string, lineNo: number) => StructureSymbol | null {
  if (ext === '.py') return _matchPythonSymbol;
  if (['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.svelte'].includes(ext)) return _matchJsTsSymbol;
  if (ext === '.go') return _matchGoSymbol;
  return _matchGenericSymbol;
}

function structureFile(filePath: string): { symbols: StructureSymbol[]; totalLines: number } {
  const content = fs.readFileSync(filePath, 'utf8');
  if (content.length === 0) {
    return { symbols: [], totalLines: 0 };
  }
  const ext = path.extname(filePath).toLowerCase();
  const fileLines = content.split(/\r?\n/);
  const totalLines = content.endsWith('\n') ? fileLines.length - 1 : fileLines.length;
  const symbols: StructureSymbol[] = [];
  const matcher = _getSymbolMatcher(ext);

  for (let idx = 0; idx < totalLines; idx++) {
    const sym = matcher(fileLines[idx], idx + 1);
    if (sym) symbols.push(sym);
  }

  for (let i = 0; i < symbols.length; i++) {
    const nextStart = i + 1 < symbols.length ? symbols[i + 1].start_line - 1 : totalLines;
    symbols[i].end_line = Math.max(symbols[i].start_line, nextStart);
  }

  return { symbols, totalLines };
}

function _formatDirEntry(targetPath: string, entry: string): { isDir: boolean; text: string } | null {
  const full = path.join(targetPath, entry);
  try {
    if (!fs.existsSync(full)) return null;
    const st = fs.statSync(full);
    if (st.isDirectory()) return { isDir: true, text: `📁 ${entry}/` };
    if (st.isFile()) {
      const sizeStr = st.size < 1024 ? `${st.size}B` : `${Math.floor(st.size / 1024)}KB`;
      return { isDir: false, text: `📄 ${entry}  (${sizeStr})` };
    }
  } catch { /* ignore */ }
  return null;
}

function _structureDirectory(targetPath: string): DirectoryStructureResult {
  const entries = fs.readdirSync(targetPath).sort();
  const dirs: string[] = [];
  const files: string[] = [];
  const skipSet = new Set<string>([
    'node_modules', '__pycache__', '.git', 'dist', 'build',
    'venv', '.venv', '.next', '.nuxt', '.svelte-kit'
  ]);

  for (const entry of entries) {
    if (entry.startsWith('.') || skipSet.has(entry)) continue;
    const formatted = _formatDirEntry(targetPath, entry);
    if (!formatted) continue;
    if (formatted.isDir) dirs.push(formatted.text);
    else files.push(formatted.text);
  }

  const outputLines = dirs.concat(files);
  const text = outputLines.join('\n');
  return {
    path: targetPath,
    exists: true,
    not_found: false,
    is_directory: true,
    count: outputLines.length,
    total_lines: outputLines.length,
    returned_range: outputLines.length > 0 ? [1, outputLines.length] : [0, 0],
    complete: true,
    next_range: null,
    remaining_lines: 0,
    structure: text,
    text
  };
}

function _missingStructureResult(targetPath: string, pageSize: number, hint: string): FileStructureResult {
  return {
    path: targetPath,
    exists: false,
    not_found: true,
    is_directory: false,
    symbols: [],
    count: 0,
    line_count: 0,
    total_lines: 0,
    total_symbols: 0,
    page: 1,
    page_size: pageSize,
    total_pages: 0,
    returned_range: [0, 0],
    complete: true,
    next_page: null,
    next_range: null,
    remaining_lines: 0,
    truncation_notice: null,
    structure: '',
    hint,
    text: ''
  };
}

function getFileStructure(args: GetFileStructureArgs = {}): DirectoryStructureResult | FileStructureResult {
  const rawPath = args.path || args.file_path || args.filepath || args.FilePath || args.Path || args.dir_path || args.dir || args.DirectoryPath || '.';
  const targetPath = common.resolvePath(rawPath, args.workspace, args.dev_root);
  const parsedPageSize = parseInt(String(args.limit ?? args.page_size ?? args.max_entries ?? 200), 10);
  const pageSize = Math.max(1, Number.isFinite(parsedPageSize) && parsedPageSize > 0 ? parsedPageSize : 200);

  if (!fs.existsSync(targetPath)) {
    return _missingStructureResult(
      targetPath,
      pageSize,
      common.buildMissingPathHint(targetPath, 'path', args.workspace, args.dev_root)
    );
  }

  const stat = fs.statSync(targetPath);
  if (stat.isDirectory()) {
    return _structureDirectory(targetPath);
  }
  if (!stat.isFile()) {
    return _missingStructureResult(
      targetPath,
      pageSize,
      common.buildMissingPathHint(targetPath, 'file', args.workspace, args.dev_root)
    );
  }

  const { symbols, totalLines } = structureFile(targetPath);
  const totalSymbols = symbols.length;
  const parsedPage = parseInt(String(args.page ?? 1), 10);
  const page = Math.max(1, Number.isFinite(parsedPage) ? parsedPage : 1);
  const totalPages = Math.max(1, Math.ceil(totalSymbols / pageSize));

  const startIdx = (page - 1) * pageSize;
  const endIdx = Math.min(totalSymbols, startIdx + pageSize);
  const pageSymbols = symbols.slice(startIdx, endIdx);

  const formattedLines = pageSymbols.map((s) => `${s.name}  # L${s.start_line}-L${s.end_line}`);

  const complete = endIdx >= totalSymbols;
  let truncationNotice: string | null = null;
  if (!complete) {
    truncationNotice = `[Truncation Notice: Showing symbols ${startIdx + 1}-${endIdx} of ${totalSymbols} (page ${page}/${totalPages}). Use outline first, then request page: ${page + 1} or read ranges aligned to symbols.]`;
    formattedLines.push(truncationNotice);
  }

  const firstLine = pageSymbols.length > 0 ? pageSymbols[0].start_line : (totalLines > 0 ? 1 : 0);
  const lastLine = pageSymbols.length > 0 ? (pageSymbols[pageSymbols.length - 1].end_line ?? totalLines) : totalLines;
  const remainingLines = Math.max(0, totalLines - lastLine);

  const text = formattedLines.join('\n');
  return {
    path: targetPath,
    exists: true,
    not_found: false,
    is_directory: false,
    symbols: pageSymbols,
    line_count: pageSymbols.length,
    total_lines: totalLines,
    total_symbols: totalSymbols,
    page,
    page_size: pageSize,
    total_pages: totalPages,
    returned_range: [firstLine, lastLine],
    complete,
    next_page: complete ? null : page + 1,
    next_range: complete ? null : [lastLine + 1, Math.min(totalLines, lastLine + 250)],
    remaining_lines: remainingLines,
    truncation_notice: truncationNotice,
    structure: text,
    text
  };
}

export { getFileStructure, getFileStructure as run };
