'use strict';

import * as fs from 'fs';
import * as path from 'path';
import { swallow } from '@konoha/kernel';

const TARGET_PATH_KEYS = new Set([
  'path', 'file_path', 'filepath', 'target_file', 'targetfile',
  'absolutepath', 'absolute_path', 'searchpath', 'search_path',
  'searchdirectory', 'search_directory', 'directorypath', 'directory_path',
  'target_directory', 'targetdirectory', 'dir', 'root'
]);

export function _extractTargetPath(toolInput: Record<string, unknown> = {}): string {
  if (!toolInput || typeof toolInput !== 'object') return '';
  for (const [k, v] of Object.entries(toolInput)) {
    if (TARGET_PATH_KEYS.has(k.toLowerCase()) && typeof v === 'string' && v.trim()) {
      return v.trim();
    }
  }
  return '';
}

function _tryRealpath(dir: string): string | null {
  try {
    return fs.realpathSync(dir);
  } catch (err) {
    swallow(err, 'project_guardrail:try_realpath');
    return null;
  }
}

export function _realpathDeepest(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const direct = _tryRealpath(abs);
  if (direct) return direct;

  const tail: string[] = [];
  let cur = abs;
  for (let depth = 0; depth < 64; depth++) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
    const resolvedParent = _tryRealpath(cur);
    if (resolvedParent) return path.join(resolvedParent, ...tail);
  }
  return abs;
}

export function _splitCommandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (inSingle) {
      current += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < command.length && (command[i + 1] === '"' || command[i + 1] === '\\')) {
        current += ch + command[i + 1];
        i++;
        continue;
      }
      current += ch;
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      current += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      current += ch;
      continue;
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i++;
      continue;
    }
    if (ch === ';') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

export function _tokenizeCommandSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else current += ch;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < segment.length && (segment[i + 1] === '"' || segment[i + 1] === '\\')) {
        current += segment[++i];
        continue;
      }
      if (ch === '"') inDouble = false;
      else current += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function _hasRtkWrapper(command: string): boolean {
  const segments = _splitCommandSegments(String(command || ''));
  if (segments.length === 0) return true;
  for (const seg of segments) {
    const tokens = _tokenizeCommandSegment(seg);
    while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) {
      tokens.shift();
    }
    if (tokens.length === 0) continue;
    const first = tokens[0].replace(/^.*[\\/]/, '');
    if (/^rtk(?:\.(?:exe|cmd|bat))?$/i.test(first)) continue;
    if (/^node(?:\.exe)?$/i.test(first) && tokens[1] && /(?:^|[\\/])rtk_exec\.(?:js|ts)$/i.test(tokens[1])) continue;
    if (first === 'echo' || first === 'true' || first === 'pwd') continue;
    return false;
  }
  return true;
}
