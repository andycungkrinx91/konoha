'use strict';

import fs = require('fs');
import path = require('path');

export interface ErrorSuppressionFinding {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  component: string;
  title: string;
  description: string;
  remediation: string;
  file?: string;
  line?: number;
}

export interface ErrorSuppressionAuditOptions {
  changedFiles?: string[];
  files?: string[];
  explicitScanProject?: boolean;
}

export interface ErrorSuppressionAuditResult {
  findings: ErrorSuppressionFinding[];
  scannedFiles: string[];
  skippedMissingFiles: string[];
}

const CODE_EXTS = new Set(['.js', '.ts', '.mjs', '.cjs']);
const EXCLUDED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.svelte-kit',
  'coverage', '.agents', '.claude', '.cursor', '.gemini', '.omp',
  '.commandcode', '.opencode', '.codex', 'tests', 'test', 'spec',
  '__tests__', 'fixtures'
]);
const MAX_WALK_FILES = 200;

const OBSERVABLE_ERROR_PATTERNS = [
  /\bswallow\s*\(/,
  /\bthrow\b/,
  /\breject\s*\(/,
  /\bconsole\.(?:error|warn)\s*\(/,
  /\bprocess\.stderr\.write\s*\(/,
  /\blogger\.(?:error|warn|fatal)\s*\(/,
  /\brecordScannerFailure\s*\(/,
  /\bfindings\.push\s*\(/,
  /\berrors\.push\s*\(/,
  /\bwarnings\.push\s*\(/,
  /\bprocess\.exit\s*\(\s*1\s*\)/,
  /\b(?:error|err|ok:\s*false|passed:\s*false|status:\s*['"](?:failed|error|blocked)['"])/
];

const FAKE_HAPPY_PATH_REGEX = /(?:return\s+(?:true|\{\s*(?:ok|passed|approved|success)\s*:\s*true[^}]*\}|\{\s*status\s*:\s*['"](?:passed|completed|ok)['"][^}]*\})|\b(?:ok|passed|approved)\s*:\s*true\b)/;

function isWordChar(ch: string): boolean {
  return /[a-zA-Z0-9_$]/.test(ch);
}

function makeFinding(
  id: string,
  severity: 'critical' | 'high' | 'medium' | 'low',
  relFile: string,
  line: number,
  title: string,
  description: string,
  remediation: string
): ErrorSuppressionFinding {
  return {
    id,
    severity,
    component: `${relFile}:${line}`,
    title,
    description: `${relFile}:${line} ${description}`,
    remediation,
    file: relFile,
    line
  };
}

function skipString(source: string, idx: number, quote: string): number {
  let i = idx + 1;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i += 1;
  }
  return source.length;
}

function skipNonCodeToken(source: string, idx: number): { next: number; isString: boolean } {
  const ch = source[idx];
  if (ch === '\'' || ch === '"' || ch === '`') {
    return { next: skipString(source, idx, ch), isString: true };
  }
  if (ch === '/' && source[idx + 1] === '/') {
    const nl = source.indexOf('\n', idx + 2);
    return { next: nl === -1 ? source.length : nl + 1, isString: false };
  }
  if (ch === '/' && source[idx + 1] === '*') {
    const close = source.indexOf('*/', idx + 2);
    return { next: close === -1 ? source.length : close + 2, isString: false };
  }
  return { next: -1, isString: false };
}

function stripCommentsAndSpace(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const token = skipNonCodeToken(text, i);
    if (token.next !== -1) {
      if (token.isString) out += text.slice(i, token.next);
      i = token.next;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out.trim();
}

function findBalancedEnd(source: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let i = openIdx;
  while (i < source.length) {
    const token = skipNonCodeToken(source, i);
    if (token.next !== -1) {
      i = token.next;
      continue;
    }
    if (source[i] === openCh) depth += 1;
    else if (source[i] === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function skipWhitespace(source: string, idx: number): number {
  let cursor = idx;
  while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
  return cursor;
}

function lineAtOffset(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

function hasObservableHandling(codeOnlyBody: string): boolean {
  return OBSERVABLE_ERROR_PATTERNS.some((rx) => rx.test(codeOnlyBody));
}

function isSilentlyDegradingBody(codeOnlyBody: string): boolean {
  if (!codeOnlyBody) return true;
  if (/^return(?:\s+(?:null|undefined|false|true|\[\s*\]|\{\s*\}|''|""|``|0))?\s*;?$/.test(codeOnlyBody)) {
    return true;
  }
  return /^[a-zA-Z0-9_$.]+\s*=\s*(?:null|undefined|false|true|\[\s*\]|\{\s*\})\s*;?$/.test(codeOnlyBody);
}

function matchCatchAt(source: string, idx: number): { endIdx: number; content: string } | null {
  if (!source.startsWith('catch', idx)) return null;
  const prev = idx > 0 ? source[idx - 1] : ' ';
  const after = idx + 5 < source.length ? source[idx + 5] : ' ';
  if (isWordChar(prev) || prev === '.' || isWordChar(after)) return null;

  let cursor = skipWhitespace(source, idx + 5);
  if (source[cursor] === '(') {
    const parenEnd = findBalancedEnd(source, cursor, '(', ')');
    if (parenEnd === -1) return null;
    cursor = skipWhitespace(source, parenEnd + 1);
  }
  if (source[cursor] !== '{') return null;
  const bodyEnd = findBalancedEnd(source, cursor, '{', '}');
  if (bodyEnd === -1) return null;
  return { endIdx: bodyEnd + 1, content: source.slice(cursor + 1, bodyEnd) };
}

function matchDotCatchAt(source: string, idx: number): { endIdx: number; content: string } | null {
  if (!source.startsWith('.catch', idx)) return null;
  const after = idx + 6 < source.length ? source[idx + 6] : '';
  if (isWordChar(after)) return null;

  const cursor = skipWhitespace(source, idx + 6);
  if (source[cursor] !== '(') return null;
  const parenEnd = findBalancedEnd(source, cursor, '(', ')');
  if (parenEnd === -1) return null;
  return { endIdx: parenEnd + 1, content: source.slice(cursor + 1, parenEnd) };
}

function collectConstructs(
  source: string,
  matcher: (src: string, idx: number) => { endIdx: number; content: string } | null
): Array<{ line: number; body: string }> {
  const results: Array<{ line: number; body: string }> = [];
  let i = 0;
  while (i < source.length) {
    const token = skipNonCodeToken(source, i);
    if (token.next !== -1) {
      i = token.next;
      continue;
    }
    const matched = matcher(source, i);
    if (matched) {
      results.push({ line: lineAtOffset(source, i), body: matched.content });
      i = matched.endIdx;
      continue;
    }
    i += 1;
  }
  return results;
}

function evaluateCatchBlock(blk: { line: number; body: string }, relFile: string): ErrorSuppressionFinding | null {
  const stripped = stripCommentsAndSpace(blk.body);
  if (!stripped) {
    return makeFinding(
      'SUPPRESSED_EMPTY_CATCH', 'high', relFile, blk.line,
      'Empty or comment-only catch block hides errors',
      'contains a catch block with no error handling or swallow() trace.',
      'Surface the verbatim error, rethrow, or record it explicitly with swallow(err, site).'
    );
  }
  if (hasObservableHandling(stripped)) return null;
  if (FAKE_HAPPY_PATH_REGEX.test(stripped)) {
    return makeFinding(
      'FAKE_HAPPY_PATH_CATCH', 'critical', relFile, blk.line,
      'Catch block masks failure with fake success return',
      'returns a success-like value from catch without surfacing the failure.',
      'Fail explicitly or propagate/surface the real error; never fake happy-path success on failure.'
    );
  }
  if (isSilentlyDegradingBody(stripped)) {
    return makeFinding(
      'SWALLOWED_CATCH_FALLBACK', 'high', relFile, blk.line,
      'Silent fallback inside catch block hides root cause',
      'silently degrades in catch without swallow(), logging, or throwing.',
      'Surface the error verbatim or record it explicitly with swallow(err, site) before handling fallback.'
    );
  }
  return null;
}

function evaluateDotCatchCall(call: { line: number; body: string }, relFile: string): ErrorSuppressionFinding | null {
  const stripped = stripCommentsAndSpace(call.body);
  if (!stripped || hasObservableHandling(stripped)) return null;
  const silentPromiseRx = /^(?:\(\s*[a-zA-Z0-9_$]*\s*\)|[a-zA-Z0-9_$]+)?\s*=>\s*(?:\{\s*\}|\(\s*\{\s*(?:ok|passed|success)\s*:\s*true[^}]*\}\s*\)|null|undefined|true|false|\{\s*\}|\[\s*\])|function\s*\([^)]*\)\s*\{\s*\}$/;
  if (!silentPromiseRx.test(stripped)) return null;
  const fakeSuccess = FAKE_HAPPY_PATH_REGEX.test(stripped);
  return makeFinding(
    fakeSuccess ? 'FAKE_HAPPY_PATH_PROMISE_CATCH' : 'SWALLOWED_PROMISE_REJECTION',
    fakeSuccess ? 'critical' : 'high',
    relFile,
    call.line,
    fakeSuccess ? 'Promise .catch() masks rejection with fake success' : 'Unhandled promise rejection silently swallowed in .catch()',
    'suppresses a rejected promise without logging, swallowing telemetry, or rethrowing.',
    'Capture and surface rejected errors explicitly instead of discarding them in .catch().'
  );
}

function evaluateLineSuppressions(rawLine: string, lineNo: number, relFile: string): ErrorSuppressionFinding[] {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) return [];

  const found: ErrorSuppressionFinding[] = [];
  if (/\b(?:console\.(?:error|warn)|process\.stderr\.write)\s*=\s*(?:\(\s*\)\s*=>\s*\{\s*\}|function\s*\(\s*\)\s*\{\s*\})/.test(rawLine)) {
    found.push(makeFinding(
      'SILENCED_ERROR_CHANNEL', 'high', relFile, lineNo,
      'Error output stream silenced via no-op override',
      'overwrites error/warning logging with a no-op function.',
      'Preserve stderr/console error output so failures remain observable verbatim.'
    ));
  }
  if (/(?:npm|pnpm|vitest|playwright|pytest|tsc|lint|aislop|build|test)[^'"`\n]*(?:\|\|\s*(?:true|:)|;\s*exit\s+0|2>\s*\/dev\/null\s*\|\|\s*(?:true|:))/.test(rawLine)) {
    found.push(makeFinding(
      'BYPASSED_VERIFICATION_ERROR', 'high', relFile, lineNo,
      'Build, test, or lint command masks failure exit code',
      'suppresses a verification command failure using || true or exit 0.',
      'Let failing checks fail loudly and fix the root cause instead of masking exit codes.'
    ));
  }
  return found;
}

export function scanSourceForHiddenErrors(source: string, relFile: string): ErrorSuppressionFinding[] {
  const findings: ErrorSuppressionFinding[] = [];
  for (const blk of collectConstructs(source, matchCatchAt)) {
    const f = evaluateCatchBlock(blk, relFile);
    if (f) findings.push(f);
  }
  for (const call of collectConstructs(source, matchDotCatchAt)) {
    const f = evaluateDotCatchCall(call, relFile);
    if (f) findings.push(f);
  }
  source.split('\n').forEach((rawLine, index) => {
    findings.push(...evaluateLineSuppressions(rawLine, index + 1, relFile));
  });
  return findings;
}

function collectWalkTargets(dir: string, acc: string[]): void {
  if (acc.length >= MAX_WALK_FILES || !fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (acc.length >= MAX_WALK_FILES) break;
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
        collectWalkTargets(path.join(dir, entry.name), acc);
      }
      continue;
    }
    if (entry.isFile() && CODE_EXTS.has(path.extname(entry.name))) {
      acc.push(path.join(dir, entry.name));
    }
  }
}

export function collectErrorSuppressionTargets(
  projectPath: string,
  changedFiles?: string[],
  explicitScanProject = false
): { targets: string[]; skippedMissing: string[] } {
  const root = path.resolve(projectPath || process.cwd());
  const targets: string[] = [];
  const skippedMissing: string[] = [];

  if (Array.isArray(changedFiles) && changedFiles.length > 0) {
    for (const rawFile of changedFiles) {
      if (typeof rawFile !== 'string' || !rawFile.trim()) continue;
      const full = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(root, rawFile);
      if (!CODE_EXTS.has(path.extname(full))) continue;
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (EXCLUDED_DIRS.has(rel.split('/')[0])) continue;
      if (fs.existsSync(full) && fs.statSync(full).isFile()) targets.push(full);
      else skippedMissing.push(rel);
    }
    return { targets, skippedMissing };
  }

  if (root !== path.resolve(process.cwd()) || explicitScanProject) {
    collectWalkTargets(root, targets);
  }
  return { targets, skippedMissing };
}

export function auditErrorSuppression(
  projectPath: string,
  options: ErrorSuppressionAuditOptions = {}
): ErrorSuppressionAuditResult {
  const root = path.resolve(projectPath || process.cwd());
  const fileList = Array.isArray(options.changedFiles)
    ? options.changedFiles
    : (Array.isArray(options.files) ? options.files : undefined);
  const { targets, skippedMissing } = collectErrorSuppressionTargets(
    root,
    fileList,
    Boolean(options.explicitScanProject)
  );

  const findings: ErrorSuppressionFinding[] = [];
  const scannedFiles: string[] = [];

  for (const fullPath of targets) {
    const rel = path.relative(root, fullPath).replace(/\\/g, '/');
    scannedFiles.push(rel);
    findings.push(...scanSourceForHiddenErrors(fs.readFileSync(fullPath, 'utf8'), rel));
  }

  return { findings, scannedFiles, skippedMissingFiles: skippedMissing };
}
