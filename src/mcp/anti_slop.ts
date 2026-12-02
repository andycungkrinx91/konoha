/**
 * src/mcp/anti_slop.ts — Zero-AI-Slop Scanner & Quality Gate Subsystem.
 */
'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync, SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from 'child_process';
import { getWorkspaceRoot } from '@konoha/kernel';
import { logToolCall } from './skills';
// Guarded: a deployed tree without aislop_config must not take the server down.
import { resolveClientAislopConfig, OptionalAislopConfig as AislopResolvedConfig } from '../aislop_config_optional';

type ClientDetectionMod = typeof import('./client_detection');
type SdlcManagerMod = typeof import('../workflow/kage-reviewer/sdlc_manager');

export interface SlopFinding {
  rule?: string;
  message?: string;
  severity?: string;
  level?: string;
  file?: string;
  line?: number;
  snippet?: string;
  [key: string]: unknown;
}

export interface AislopScanResult {
  ok: boolean;
  pass: boolean;
  available: boolean;
  score: number;
  findings: SlopFinding[];
  errors: number;
  warnings: number;
  total_issues?: number;
  error: string | null;
  configSource?: {
    client: string | null;
    source: string;
    configPath: string | null;
    ignorePath: string | null;
  };
}

export interface AislopScanOptions {
  client?: string | null;
  home?: string | null;
  konohaHome?: string | null;
  configPath?: string | null;
  ignorePath?: string | null;
  mockOutput?: unknown;
  targetFiles?: string[];
  changedFiles?: string[];
  customCmd?: string;
  timeoutMs?: number;
  changes?: boolean;
  staged?: boolean;
  verbose?: boolean;
}

const AISLOP_PACKAGE = 'aislop@latest';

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
    } catch (_) {
      return;
    }
    for (const e of entries) processEntry(currDir, e);
  }

  walk(dir);
  return results;
}

function parseScannerJsonOutput(raw: unknown, defaultErrorMsg: string): AislopScanResult {
  const rawStr = String(raw || '').trim();
  const jsonStart = rawStr.indexOf('{');
  const jsonEnd = rawStr.lastIndexOf('}');
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
    return {
      ok: false, pass: false, available: true, score: 0, errors: 1, warnings: 0,
      findings: [{ rule: 'invalid_scanner_output', message: defaultErrorMsg, severity: 'error' }],
      error: 'invalid_json_output'
    };
  }
  try {
    const jsonStr = rawStr.slice(jsonStart, jsonEnd + 1);
    const parsed = JSON.parse(jsonStr) as { findings?: SlopFinding[]; diagnostics?: SlopFinding[]; score?: unknown };
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings
      : (Array.isArray(parsed.diagnostics) ? parsed.diagnostics : []);
    const score = typeof parsed.score === 'number' ? parsed.score : 100;
    const errors = findings.filter((f) => f.severity === 'error' || f.level === 'error').length;
    const warnings = findings.filter((f) => f.severity === 'warning' || f.level === 'warning').length;
    const totalIssues = findings.length;
    const pass = totalIssues === 0 && score === 100;
    return { ok: pass, pass, available: true, score, findings, errors, warnings, total_issues: totalIssues, error: null };
  } catch (e) {
    const msg = (e as Error).message;
    return {
      ok: false, pass: false, available: true, score: 0, errors: 1, warnings: 0,
      findings: [{ rule: 'invalid_scanner_output', message: msg, severity: 'error' }],
      error: msg
    };
  }
}

function resolveScanCommand(isWin: boolean): { scanCmd: string; scanArgs: string[] } {
  try {
    const whichCmd = isWin ? 'where.exe' : 'which';
    const whichOpts: SpawnSyncOptionsWithStringEncoding = { encoding: 'utf-8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
    const aislopWhich = spawnSync(whichCmd, ['aislop'], whichOpts);
    const hasAislop = aislopWhich.status === 0 && Boolean(aislopWhich.stdout.trim());
    const rtkWhich = spawnSync(whichCmd, ['rtk'], whichOpts);
    const hasRtk = rtkWhich.status === 0 && Boolean(rtkWhich.stdout.trim());

    if (hasRtk && hasAislop) {
      return { scanCmd: 'rtk', scanArgs: ['aislop', 'scan', '--json'] };
    }
    if (hasAislop) {
      const binPath = aislopWhich.stdout.trim().split('\n')[0].trim();
      if (binPath && fs.existsSync(binPath)) {
        return { scanCmd: binPath, scanArgs: ['scan', '--json'] };
      }
    }
  } catch (_) { /* fallback to npx */ }
  if (isWin) {
    const nodeDir = path.dirname(process.execPath);
    const npxCli = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if (fs.existsSync(npxCli)) {
      return {
        scanCmd: process.execPath,
        scanArgs: [npxCli, '-y', '--prefer-offline', AISLOP_PACKAGE, 'scan', '--json']
      };
    }
    const npxCmd = path.join(nodeDir, 'npx.cmd');
    if (fs.existsSync(npxCmd)) {
      return {
        scanCmd: npxCmd,
        scanArgs: ['-y', '--prefer-offline', AISLOP_PACKAGE, 'scan', '--json']
      };
    }
  }
  return {
    scanCmd: isWin ? 'npx.cmd' : 'npx',
    scanArgs: ['-y', '--prefer-offline', AISLOP_PACKAGE, 'scan', '--json']
  };
}

function _resolveScanClient(options: AislopScanOptions = {}): string {
  if (options.client) return options.client;
  try {
    const { detectActiveClient } = require('./client_detection') as ClientDetectionMod;
    const detected = detectActiveClient();
    if (detected && detected !== 'unattributed') return detected;
  } catch (_) { /* best-effort client detection */ }
  return process.env.ACTIVE_CLIENT || process.env.KONOHA_CLIENT || 'konoha';
}

function _resolveAislopIndexEntry(isWin: boolean): string | null {
  try {
    const pkgPath = require.resolve('aislop/package.json');
    const candidate = path.join(path.dirname(pkgPath), 'dist', 'index.js');
    if (fs.existsSync(candidate)) return candidate;
  } catch (_) { /* check global bin and npx cache */ }

  try {
    const whichCmd = isWin ? 'where.exe' : 'which';
    const res = spawnSync(whichCmd, ['aislop'], { encoding: 'utf-8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (res.status === 0 && res.stdout.trim()) {
      const realBin = fs.realpathSync(res.stdout.trim().split('\n')[0].trim());
      const pkgDir = path.resolve(path.dirname(realBin), '..');
      const idx = path.join(pkgDir, 'dist', 'index.js');
      if (fs.existsSync(idx)) return idx;
    }
  } catch (_) { /* check npx cache next */ }

  try {
    const homes = new Set([process.env.HOME, process.env.USERPROFILE, os.homedir()].filter((h): h is string => Boolean(h)));
    try { const u = os.userInfo().homedir; if (u) homes.add(u); } catch (_) { /* ignore */ }
    const candidates: Array<{ idx: string; mtime: number }> = [];
    for (const h of homes) {
      const npxDir = path.join(h, '.npm', '_npx');
      if (!fs.existsSync(npxDir)) continue;
      for (const entry of fs.readdirSync(npxDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const idx = path.join(npxDir, entry.name, 'node_modules', 'aislop', 'dist', 'index.js');
        if (fs.existsSync(idx)) candidates.push({ idx, mtime: fs.statSync(idx).mtimeMs });
      }
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    if (candidates.length > 0) return candidates[0].idx;
  } catch (_) { /* ignore missing cache */ }
  return null;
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

function _buildAislopEnv(resolvedCfg: AislopResolvedConfig): NodeJS.ProcessEnv {
  // npm/npx live beside the running node binary on every platform, and Windows
  // CI strips them from PATH often enough that `npm audit` fails with ENOENT.
  const nodeDir = path.dirname(process.execPath);
  const inheritedPath = process.env.PATH || '';
  return {
    ...process.env,
    PATH: inheritedPath ? `${nodeDir}${path.delimiter}${inheritedPath}` : nodeDir,
    NO_COLOR: '1',
    AISLOP_NO_HISTORY: '1',
    AISLOP_NO_TELEMETRY: '1',
    AISLOP_NO_UPDATE_NOTIFIER: '1',
    AISLOP_CONFIG_DIR: resolvedCfg.configDir || undefined,
    AISLOP_CONFIG_PATH: resolvedCfg.configPath || undefined,
    AISLOP_IGNORE_PATH: resolvedCfg.ignorePath || undefined
  };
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

function _resolveAislopScanRunnerPath(): string {
  try {
    const kernelEntry = require.resolve('@konoha/kernel');
    const pkgRunner = path.join(path.dirname(kernelEntry), 'aislop_scan_runner.js');
    if (fs.existsSync(pkgRunner)) return pkgRunner;
  } catch {
    /* fall through to repo or relative fallback */
  }
  const repoRunner = path.resolve(__dirname, '..', '..', '..', 'packages', 'kernel', 'dist', 'aislop_scan_runner.js');
  if (fs.existsSync(repoRunner)) return repoRunner;
  return path.resolve(__dirname, '..', 'aislop_scan_runner.js');
}

function _executeViaRunner(
  projectPath: string,
  aislopIndexPath: string,
  resolvedCfg: AislopResolvedConfig,
  relFiles: string[],
  options: AislopScanOptions
): SpawnSyncReturns<string> {
  const runnerPath = _resolveAislopScanRunnerPath();
  const includePatterns = relFiles.length > 0
    ? relFiles
    : (Array.isArray(resolvedCfg.config?.include) ? resolvedCfg.config.include : []);
  const changesMode = typeof options.changes === 'boolean' ? options.changes : relFiles.length === 0;
  const payload = {
    aislopIndexPath,
    projectPath: path.resolve(projectPath),
    config: resolvedCfg.config,
    scanOptions: {
      changes: changesMode,
      staged: Boolean(options.staged),
      verbose: Boolean(options.verbose),
      json: true,
      sarif: false,
      exclude: resolvedCfg.config?.exclude,
      include: includePatterns
    }
  };
  return spawnSync(process.execPath, [runnerPath], {
    cwd: projectPath,
    input: JSON.stringify(payload),
    env: _buildAislopEnv(resolvedCfg),
    encoding: 'utf-8',
    timeout: options.timeoutMs || (process.platform === 'win32' ? 60000 : 30000),
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true
  });
}

function _executeViaCliFallback({
  projectPath,
  resolvedCfg,
  relFiles,
  targetFiles,
  isWin,
  options
}: {
  projectPath: string;
  resolvedCfg: AislopResolvedConfig;
  relFiles: string[];
  targetFiles: string[];
  isWin: boolean;
  options: AislopScanOptions;
}): SpawnSyncReturns<string> {
  const resolved = options.customCmd
    ? { scanCmd: options.customCmd, scanArgs: ['-y', '--prefer-offline', AISLOP_PACKAGE, 'scan', '--json'] }
    : resolveScanCommand(isWin);
  const scanCmd = resolved.scanCmd;
  const scanArgs = [...resolved.scanArgs];
  for (const pattern of resolvedCfg.config?.exclude || []) scanArgs.push('--exclude', pattern);
  for (const ruleId of resolvedCfg.disabledRules || []) scanArgs.push('--ignore', ruleId);
  if (relFiles.length > 0) scanArgs.push('--include', relFiles.join(','));
  else if (targetFiles.length === 1 && options.customCmd) scanArgs.push(targetFiles[0]);
  else if (options.changes !== false) scanArgs.push('--changes');

  const spawnOpts: SpawnSyncOptionsWithStringEncoding = {
    cwd: projectPath,
    env: _buildAislopEnv(resolvedCfg),
    encoding: 'utf-8',
    timeout: options.timeoutMs || (process.platform === 'win32' ? 60000 : 30000),
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true
  };
  return (isWin && /\.cmd$/i.test(scanCmd))
    ? spawnSync(`"${scanCmd}" ${scanArgs.join(' ')}`, { ...spawnOpts, shell: true })
    : spawnSync(scanCmd, scanArgs, spawnOpts);
}

export function executeAislopScan(projectPath: string, options: AislopScanOptions = {}): AislopScanResult {
  const clientName = _resolveScanClient(options);
  const resolvedCfg = resolveClientAislopConfig({
    client: clientName,
    home: options.home,
    konohaHome: options.konohaHome,
    configPath: options.configPath,
    ignorePath: options.ignorePath
  });

  if (options.mockOutput !== undefined) {
    return _attachConfigSource(
      parseScannerJsonOutput(options.mockOutput, 'Corrupt or non-JSON scanner output'),
      resolvedCfg
    );
  }

  const isWin = process.platform === 'win32';
  const targetFiles = Array.isArray(options.targetFiles)
    ? options.targetFiles
    : (Array.isArray(options.changedFiles) ? options.changedFiles : []);
  const relFiles = _toRelativeTargetFiles(projectPath, targetFiles);

  try {
    const aislopIndexPath = options.customCmd ? null : _resolveAislopIndexEntry(isWin);
    const runnerPath = _resolveAislopScanRunnerPath();
    const runnerExists = Boolean(aislopIndexPath && fs.existsSync(runnerPath));
    const res = runnerExists && aislopIndexPath
      ? _executeViaRunner(projectPath, aislopIndexPath, resolvedCfg, relFiles, options)
      : _executeViaCliFallback({ projectPath, resolvedCfg, relFiles, targetFiles, isWin, options });

    if (res.error) {
      return _failScan('scanner_execution_failed', res.error.message, resolvedCfg);
    }

    if (res.status !== 0 && (!res.stdout || !res.stdout.includes('{'))) {
      const errMsg = (res.stderr || '').trim() || `Scanner exited with status ${res.status}`;
      return _failScan('scanner_nonzero_exit', errMsg, resolvedCfg);
    }

    return _attachConfigSource(
      parseScannerJsonOutput(res.stdout, 'No valid JSON found in scanner output'),
      resolvedCfg
    );
  } catch (err) {
    return _failScan('scanner_failure', (err as Error).message, resolvedCfg);
  }
}

export function runAislopScanEngine(projectPath: string, targetFiles: string[] = []): AislopScanResult {
  return executeAislopScan(projectPath, { targetFiles });
}

function checkLineFindings(line: string, i: number, filePath: string): SlopFinding[] {
  if (line.includes('aislop-ignore') || line.includes('eslint-disable')) return [];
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
  } catch (_) { /* ignore unreadable files */ }
  return fileFindings;
}

function _getChangedFilesFromTaskDir(td: string): string[] {
  const statusPath = path.join(td, 'status.json');
  if (!fs.existsSync(statusPath)) return [];
  try {
    const st = JSON.parse(fs.readFileSync(statusPath, 'utf8')) as { changed_files?: unknown };
    return Array.isArray(st.changed_files) ? st.changed_files.map((f) => String(f)) : [];
  } catch (_) {
    return [];
  }
}

export interface AntiSlopAuditArgs {
  project_path?: string;
  path?: string;
  files?: string[] | string;
  changed_files?: string[];
  task_dir?: string;
  taskDir?: string;
  task_id?: string;
  taskId?: string;
  id?: string;
  strict?: boolean;
}

function resolveTargetFiles(args: AntiSlopAuditArgs, root: string): string[] {
  if (Array.isArray(args.files) && args.files.length > 0) return args.files;
  if (Array.isArray(args.changed_files) && args.changed_files.length > 0) return args.changed_files;
  if (typeof args.files === 'string' && args.files.trim()) {
    return args.files.split(',').map((f) => f.trim()).filter(Boolean);
  }
  const td = args.task_dir || args.taskDir;
  if (td) {
    const fromStatus = _getChangedFilesFromTaskDir(td);
    if (fromStatus.length > 0) return fromStatus;
  }
  return collectCandidateFiles(root, 50);
}

export function runAntiSlopAudit(args: AntiSlopAuditArgs = {}, agentName: string | null = null): string {
  process.stderr.write(`[mcp konoha] tool_call: anti_slop(args=${JSON.stringify(args)})\n`);

  const root = args.project_path || args.path || getWorkspaceRoot() || process.cwd();
  const targetFiles = resolveTargetFiles(args, root);

  const resolvedFiles = targetFiles
    .map((f) => (path.isAbsolute(f) ? f : path.resolve(root, f)))
    .filter((f) => fs.existsSync(f) && fs.statSync(f).isFile());

  const engineResult = runAislopScanEngine(root, resolvedFiles);

  const semanticFindings: SlopFinding[] = [];
  for (const rf of resolvedFiles) {
    const ff = runSemanticAntiSlopCheck(rf);
    if (ff.length > 0) semanticFindings.push(...ff);
  }

  const allFindings = [
    ...(engineResult.findings || []),
    ...semanticFindings
  ];

  // A skipped environment check (knip absent, npm audit unavailable) is a
  // visibility notice, not evidence of slop: report it, but do not fail on it.
  const isAdvisory = (f: { rule?: string; severity?: string }) =>
    String(f.severity || '').toLowerCase() === 'info' && /[-/]skipped$/.test(String(f.rule || ''));
  const advisoryFindings = allFindings.filter(isAdvisory);
  const blockingFindings = allFindings.filter((f) => !isAdvisory(f));
  const totalFindings = blockingFindings.length;
  const isClean = totalFindings === 0;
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
    } catch (_) { /* best-effort */ }
  }

  const relativeFilesScanned = resolvedFiles.map((f) => path.relative(root, f) || f);
  const payload = {
    status: isClean ? 'success' : 'failed',
    clean: isClean,
    ai_slop_clean: isClean,
    ai_slop_findings: totalFindings,
    advisory_findings: advisoryFindings.length,
    advisories: advisoryFindings,
    score: finalScore,
    findings: allFindings,
    files_scanned: relativeFilesScanned,
    summary: isClean
      ? 'Zero AI Slop verified across all changes (Score: 100/100, 0 findings).'
      : `AI Slop detected: ${totalFindings} findings (Score: ${finalScore}/100). Remediation required.`
  };

  const resStr = JSON.stringify(payload);
  logToolCall('anti_slop', `files=${resolvedFiles.length}`, resStr, agentName);
  return resStr;
}
