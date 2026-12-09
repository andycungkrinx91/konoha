/**
 * src/mcp/anti_slop.ts — Zero-AI-Slop Scanner & Quality Gate Subsystem.
 */
'use strict';

import * as fs from 'fs';
import * as path from 'path';
import { getWorkspaceRoot, swallow } from '@konoha/kernel';
import { logToolCall } from './skills';
// Guarded: a deployed tree without aislop_config must not take the server down.
import {
  AislopIndexResolveOptions,
  buildAislopEnv,
  isAislopInstallIntact,
  resolveAislopIndexEntry,
  resolveScanCommand
} from './aislop_resolver';
import {
  AislopScanOptions,
  AislopScanResult,
  SlopFinding
} from './anti_slop_types';
import {
  executeAislopScan,
  executeAislopScanAsync,
  isBrokenModuleCacheError,
  resolveChangedWithDirectImports
} from './aislop_scan_invoke';
import { resolveClientAislopConfig } from '../aislop_config_optional';
import type { OptionalAislopConfig as AislopResolvedConfig } from '../aislop_config_optional';

export type { AislopScanOptions, AislopScanResult, SlopFinding };
export { executeAislopScan, executeAislopScanAsync, isBrokenModuleCacheError, resolveChangedWithDirectImports };
export {
  AislopIndexResolveOptions,
  buildAislopEnv,
  isAislopInstallIntact,
  resolveAislopIndexEntry,
  resolveScanCommand
};

type ClientDetectionMod = typeof import('./client_detection');
type SdlcManagerMod = typeof import('../workflow/kage-reviewer/sdlc_manager');

const EXCLUDE_DIRS = new Set([
  'node_modules', '.git', '.svelte-kit', 'dist', 'build', '.next',
  '.turbo', '.output', 'coverage', '.cache', '.agents', '.claude',
  '.cursor', '.gemini', '.codex', '.pi', '.commandcode', '.omp',
  '.antigravity', '.aislop'
]);

export const BANNED_PATTERNS = [
  {
    rule: 'placeholder-code',
    regex: new RegExp('(?:\\b(?:TODO:?\\s*implement|FIXME:?\\s*implement|NotImplementedError\\s*\\(\\s*["\']implement)|\\/\\/\\s*placeholder\\s*(?:$|[.:!\\-\\n])|\\/\\*\\s*placeholder\\s*\\*\\/|\\.\\.\\.rest of code\\.\\.\\.)', 'i'),
    message: 'Forbidden lazy placeholder or unimplemented stub detected.'
  },
  {
    rule: 'ai-conversational-filler',
    regex: new RegExp('\\b(?:' + ['As an AI(?:\\s+language\\s+model)?', 'Certainly,?\\s+here\\s+is', 'Here is ' + 'the (?:code|implementation|file)', 'I hope this helps!', 'In this file, we have'].join('|') + ')\\b', 'i'),
    message: 'Robotic AI commentary, disclaimer, or conversational filler detected.'
  },
  {
    rule: 'syntax-narration-comment',
    regex: new RegExp('(?:\\/\\/\\s*Import (?:the )?[a-zA-Z0-9_-]+ (?:library|module|package)|\\/\\/\\s*Define (?:the )?[a-zA-Z0-9_-]+ (?:variable|constant|function)|\\/\\/\\s*Return (?:the )?result|\\/\\/\\s*Constructor function)\\b', 'i'),
    message: 'Low-value AI syntax narration comment detected.'
  }
];

function collectCandidateFiles(dir: string, maxFiles = 100): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  function processEntry(currDir: string, e: fs.Dirent): void {
    if (results.length >= maxFiles) return;
    if (e.name.startsWith('.') && e.name !== '.agents') return;
    if (EXCLUDE_DIRS.has(e.name)) return;

    const full = path.join(currDir, e.name);
    if (e.isDirectory()) {
      walk(full);
      return;
    }
    if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (['.js', '.ts', '.jsx', '.tsx', '.vue', '.svelte', '.py', '.json', '.yaml', '.yml', '.md', '.html', '.css'].includes(ext)) {
        results.push(full);
      }
    }
  }

  function walk(currDir: string): void {
    if (results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currDir, { withFileTypes: true });
    } catch (err) {
      swallow(err, 'anti_slop:walk_dir');
      return;
    }
    for (const e of entries) processEntry(currDir, e);
  }

  walk(dir);
  return results;
}

function _resolveScanClient(options: AislopScanOptions = {}): string {
  if (options.client) return options.client;
  try {
    const { detectActiveClient } = require('./client_detection') as ClientDetectionMod;
    const detected = detectActiveClient();
    if (detected && detected !== 'unattributed') return detected;
  } catch (err) {
    swallow(err, 'anti_slop.resolveScanClient');
  }
  return process.env.ACTIVE_CLIENT || process.env.KONOHA_CLIENT || 'konoha';
}

function _toRelativeTargetFiles(projectPath: string, targetFiles: string[]): string[] {
  if (!Array.isArray(targetFiles) || targetFiles.length === 0) return [];
  const resolvedRoot = path.resolve(projectPath);
  const out: string[] = [];
  for (const f of targetFiles) {
    if (!f) continue;
    const abs = path.isAbsolute(f) ? path.resolve(f) : path.resolve(resolvedRoot, f);
    const rel = path.relative(resolvedRoot, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    out.push(rel.split(path.sep).join('/'));
  }
  return out;
}

function _attachConfigSource(result: AislopScanResult, resolvedCfg: AislopResolvedConfig): AislopScanResult {
  const { client, source, configPath, ignorePath } = resolvedCfg;
  return { ...result, configSource: { client, source, configPath, ignorePath } };
}

function _failScan(rule: string, message: string, resolvedCfg: AislopResolvedConfig): AislopScanResult {
  return _attachConfigSource({
    ok: false,
    pass: false,
    available: false,
    score: 0,
    errors: 1,
    warnings: 0,
    findings: [{ rule, message, severity: 'error' }],
    error: message
  }, resolvedCfg);
}

export function runAislopScanEngine(projectPath: string, targetFiles: string[] = []): AislopScanResult {
  return executeAislopScan(projectPath, { targetFiles });
}

function checkLineFindings(line: string, i: number, filePath: string): SlopFinding[] {
  if (line.includes('aislop-ignore')) return [];
  return BANNED_PATTERNS
    .filter((bp) => bp.regex.test(line))
    .map((bp) => ({
      file: filePath, line: i + 1, rule: bp.rule, message: bp.message, snippet: line.trim().substring(0, 120)
    }));
}

function runSemanticAntiSlopCheck(filePath: string): SlopFinding[] {
  if (/anti_slop\.(?:js|ts)$/.test(filePath)) return [];
  const fileFindings: SlopFinding[] = [];
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      fileFindings.push(...checkLineFindings(lines[i], i, filePath));
    }
  } catch (err) { swallow(err, 'anti_slop:semantic_check_read'); }
  return fileFindings;
}

function _getChangedFilesFromTaskDir(td: string): string[] {
  const statusPath = path.join(td, 'status.json');
  if (!fs.existsSync(statusPath)) return [];
  try {
    const st = JSON.parse(fs.readFileSync(statusPath, 'utf8')) as { changed_files?: unknown };
    return Array.isArray(st.changed_files) ? st.changed_files.map((f) => String(f)) : [];
  } catch (err) {
    swallow(err, 'anti_slop:read_task_changed_files');
    return [];
  }
}

export interface AntiSlopAuditArgs {
  project_path?: string;
  path?: string;
  files?: string[] | string;
  changed_files?: string[];
  created_files?: string[];
  createdFiles?: string[];
  task_dir?: string;
  taskDir?: string;
  task_id?: string;
  taskId?: string;
  id?: string;
  strict?: boolean;
  gate_stage?: 'intermediate' | 'final';
  gateStage?: 'intermediate' | 'final';
  incremental?: boolean;
  mockOutput?: unknown;
}

function _resolveAuditGateStage(args: AntiSlopAuditArgs): 'intermediate' | 'final' | undefined {
  const stage = args.gate_stage || args.gateStage;
  if (stage === 'final') return 'final';
  if (stage === 'intermediate' || args.incremental === true) return 'intermediate';
  return undefined;
}

function resolveTargetFiles(args: AntiSlopAuditArgs, root: string, gateStage?: 'intermediate' | 'final'): string[] {
  if (gateStage === 'final') {
    return collectCandidateFiles(root, 5000);
  }
  const seeds: string[] = [];
  if (Array.isArray(args.files) && args.files.length > 0) seeds.push(...args.files);
  else if (typeof args.files === 'string' && args.files.trim()) {
    seeds.push(...args.files.split(',').map((f) => f.trim()).filter(Boolean));
  }
  if (Array.isArray(args.changed_files) && args.changed_files.length > 0) seeds.push(...args.changed_files);
  if (Array.isArray(args.created_files) && args.created_files.length > 0) seeds.push(...args.created_files);
  if (Array.isArray(args.createdFiles) && args.createdFiles.length > 0) seeds.push(...args.createdFiles);
  if (seeds.length === 0) {
    const td = args.task_dir || args.taskDir;
    if (td) {
      const fromStatus = _getChangedFilesFromTaskDir(td);
      if (fromStatus.length > 0) seeds.push(...fromStatus);
    }
  }
  if (seeds.length > 0) {
    return gateStage === 'intermediate' ? resolveChangedWithDirectImports(root, seeds) : seeds;
  }
  return collectCandidateFiles(root, 50);
}

const MAX_RETURNED_FINDINGS = 15;
const MAX_RETURNED_FILES_SCANNED = 25;

function _compileExcludeMatcher(pattern: string): ((relPosix: string) => boolean) | null {
  const clean = pattern.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean) return null;
  if (clean.endsWith('/**')) {
    const prefix = clean.slice(0, -3);
    const prefixSlash = `${prefix}/`;
    return (relPosix: string) => relPosix === prefix || relPosix.startsWith(prefixSlash);
  }
  if (!clean.includes('*')) {
    const cleanSlash = `${clean}/`;
    return (relPosix: string) => relPosix === clean || relPosix.startsWith(cleanSlash) || relPosix.split('/').includes(clean);
  }
  const regexStr = `^${clean.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')}$`;
  const rx = new RegExp(regexStr);
  return (relPosix: string) => rx.test(relPosix);
}

function _filterFinalExcludedFiles(root: string, files: string[], clientName: string): string[] {
  let excludes: string[] = [];
  try {
    const cfg = resolveClientAislopConfig({ client: clientName, projectPath: root } as Parameters<typeof resolveClientAislopConfig>[0]);
    if (Array.isArray(cfg.config?.exclude)) excludes = cfg.config.exclude;
  } catch (err) {
    swallow(err, 'anti_slop.resolveFinalExcludes');
  }
  if (excludes.length === 0) return files;
  const matchers = excludes
    .map((pat) => _compileExcludeMatcher(pat))
    .filter((fn): fn is (relPosix: string) => boolean => fn !== null);
  if (matchers.length === 0) return files;
  return files.filter((abs) => {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    return !matchers.some((match) => match(rel));
  });
}

function _prepareAudit(args: AntiSlopAuditArgs): {
  root: string;
  resolvedFiles: string[];
  gateStage?: 'intermediate' | 'final';
  scanOptions: AislopScanOptions;
} {
  process.stderr.write(`[mcp konoha] tool_call: anti_slop(args=${JSON.stringify(args)})\n`);
  const root = args.project_path || args.path || getWorkspaceRoot() || process.cwd();
  const gateStage = _resolveAuditGateStage(args);
  let resolvedFiles = resolveTargetFiles(args, root, gateStage)
    .map((f) => (path.isAbsolute(f) ? f : path.resolve(root, f)))
    .filter((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  if (gateStage === 'final') {
    resolvedFiles = _filterFinalExcludedFiles(root, resolvedFiles, _resolveScanClient(args));
  }
  const scanOptions: AislopScanOptions = {
    ...(gateStage === 'final'
      ? { gateStage: 'final' as const, changes: false }
      : (gateStage === 'intermediate'
          ? { targetFiles: resolvedFiles, gateStage: 'intermediate' as const, changes: false }
          : { targetFiles: resolvedFiles })),
    ...(args.mockOutput !== undefined ? { mockOutput: args.mockOutput } : {})
  };
  return { root, resolvedFiles, gateStage, scanOptions };
}

export function runAntiSlopAudit(args: AntiSlopAuditArgs = {}, agentName: string | null = null): string {
  const { root, resolvedFiles, gateStage, scanOptions } = _prepareAudit(args);
  return _finishAudit(args, agentName, root, resolvedFiles, executeAislopScan(root, scanOptions), gateStage);
}

/** Async twin: keeps the MCP event loop free while the scanner subprocess runs. */
export async function runAntiSlopAuditAsync(args: AntiSlopAuditArgs = {}, agentName: string | null = null): Promise<string> {
  const { root, resolvedFiles, gateStage, scanOptions } = _prepareAudit(args);
  return _finishAudit(args, agentName, root, resolvedFiles, await executeAislopScanAsync(root, scanOptions), gateStage);
}

function _finishAudit(
  args: AntiSlopAuditArgs,
  agentName: string | null,
  root: string,
  resolvedFiles: string[],
  engineResult: AislopScanResult,
  gateStage?: 'intermediate' | 'final'
): string {
  const semanticFindings: SlopFinding[] = [];
  for (const rf of resolvedFiles) {
    const ff = runSemanticAntiSlopCheck(rf);
    if (ff.length > 0) semanticFindings.push(...ff);
  }

  const engineFailed = engineResult.ok === false;
  const allFindings: SlopFinding[] = [
    ...(engineResult.findings || []),
    ...semanticFindings
  ];

  // A skipped environment check (knip absent, npm audit unavailable) is a
  // visibility notice, not evidence of slop: report it, but do not fail on it.
  const isAdvisory = (f: { rule?: string; severity?: string }) =>
    String(f.severity || '').toLowerCase() === 'info' && /[-/]skipped$/.test(String(f.rule || ''));
  let advisoryFindings = allFindings.filter(isAdvisory);
  let blockingFindings = allFindings.filter((f) => !isAdvisory(f));
  if (engineFailed && blockingFindings.length === 0) {
    const failureFinding: SlopFinding = {
      rule: 'aislop-engine-failure',
      severity: 'error',
      message: engineResult.error || 'Anti-slop scanner engine failed (ok=false).'
    };
    allFindings.push(failureFinding);
    blockingFindings = [failureFinding];
    advisoryFindings = allFindings.filter(isAdvisory);
  }
  const totalFindings = blockingFindings.length;
  const isClean = !engineFailed && totalFindings === 0;
  const finalScore = isClean ? 100 : Math.max(0, 100 - (totalFindings * 15));

  const taskId = args.task_id || args.taskId || args.id;
  if (taskId) {
    try {
      const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as SdlcManagerMod;
      sdlcManager.recordSlopResult(taskId, {
        clean: isClean,
        findings_count: totalFindings,
        score: finalScore,
        findings: allFindings
      }, 0);
    } catch (err) { swallow(err, 'anti_slop:record_slop_result'); }
  }

  const severityRank = (f: SlopFinding): number => {
    const sev = String(f.severity || f.level || '').toLowerCase();
    if (sev === 'error') return 0;
    if (sev === 'warning' || sev === 'warn') return 1;
    return isAdvisory(f) ? 3 : 2;
  };
  const ruleCounts: Record<string, number> = {};
  for (const f of allFindings) {
    const ruleId = String(f.rule || 'unknown');
    ruleCounts[ruleId] = (ruleCounts[ruleId] || 0) + 1;
  }
  const orderedFindings = [...allFindings].sort((a, b) => severityRank(a) - severityRank(b));
  const cappedFindings = orderedFindings.slice(0, MAX_RETURNED_FINDINGS);
  const truncatedFindings = Math.max(0, allFindings.length - cappedFindings.length);
  const relativeFilesScanned = resolvedFiles.map((f) => path.relative(root, f) || f);
  const cappedFilesScanned = relativeFilesScanned.slice(0, MAX_RETURNED_FILES_SCANNED);
  const payload = {
    status: isClean ? 'success' : 'failed',
    clean: isClean,
    ai_slop_clean: isClean,
    ai_slop_findings: totalFindings,
    advisory_findings: advisoryFindings.length,
    advisories: advisoryFindings.slice(0, MAX_RETURNED_FINDINGS),
    score: finalScore,
    findings: cappedFindings,
    rule_counts: ruleCounts,
    truncated_findings: truncatedFindings,
    files_scanned: cappedFilesScanned,
    files_scanned_total: relativeFilesScanned.length,
    scanned_at: new Date().toISOString(),
    scan_mode: engineResult.scan_mode || (gateStage === 'final' ? 'full' : 'incremental'),
    ...(gateStage ? { gate_stage: gateStage } : {}),
    summary: isClean
      ? 'Zero AI Slop verified across all changes (Score: 100/100, 0 findings).'
      : `AI Slop detected: ${totalFindings} findings (Score: ${finalScore}/100). Remediation required.`
  };

  const resStr = JSON.stringify(payload);
  logToolCall('anti_slop', `files=${resolvedFiles.length}`, resStr, agentName);
  return resStr;
}
