/**
 * src/mcp/aislop_scan_invoke.ts — Aislop scanner subprocess invocation (sync + async).
 *
 * The sync path stays for CLI callers that cannot await. The async path exists
 * because the MCP server dispatches tool calls on a single event loop: a blocking
 * spawnSync there starves every other JSON-RPC response until the scan finishes.
 */
'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync, spawn, ChildProcess, SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from 'child_process';
import { swallow } from '@konoha/kernel';
import { resolveClientAislopConfig } from '../aislop_config_optional';
import type { OptionalAislopConfig as AislopResolvedConfig } from '../aislop_config_optional';
import {
  AISLOP_PACKAGE,
  buildAislopEnv,
  resolveAislopIndexEntry,
  resolveScanCommand
} from './aislop_resolver';
import clientDetection = require('./client_detection');
import {
  AislopScanOptions,
  AislopScanResult,
  SlopFinding
} from './anti_slop_types';

const ISOLATED_RETRY_WIN_MS = 120000;
const ISOLATED_RETRY_POSIX_MS = 60000;
const POST_KILL_SETTLE_MS = 1500;
/** Matches the spawnSync `maxBuffer` so the sync and async paths cap output identically. */
const MAX_SCANNER_OUTPUT_BYTES = 10 * 1024 * 1024;

function _resolveScanClient(options: AislopScanOptions = {}): string {
  if (options.client) return options.client;
  try {
    const detected = clientDetection.detectActiveClient();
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
  const seen = new Set<string>();
  for (const f of targetFiles) {
    if (!f) continue;
    const abs = path.isAbsolute(f) ? path.resolve(f) : path.resolve(resolvedRoot, f);
    const rel = path.relative(resolvedRoot, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const norm = rel.split(path.sep).join('/');
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

const IMPORT_EXTS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.svelte', '.vue', '.css', '.scss', '.json'];

function _resolveRelativeImportTarget(resolvedRoot: string, fromDir: string, spec: string): string | null {
  if (!spec || (!spec.startsWith('./') && !spec.startsWith('../'))) return null;
  const rawBase = path.resolve(fromDir, spec);
  const candidates: string[] = [];
  if (/\.(?:js|jsx|mjs|cjs)$/i.test(rawBase)) {
    const stem = rawBase.replace(/\.(?:js|jsx|mjs|cjs)$/i, '');
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  }
  for (const ext of IMPORT_EXTS) candidates.push(`${rawBase}${ext}`);
  for (const ext of IMPORT_EXTS.slice(1)) candidates.push(path.join(rawBase, `index${ext}`));
  for (const candidate of candidates) {
    try {
      const rel = path.relative(resolvedRoot, candidate);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return rel.split(path.sep).join('/');
      }
    } catch { /* ignore unreadable candidate */ }
  }
  return null;
}

function _collectFileImportSpecs(content: string, patterns: readonly RegExp[]): string[] {
  const specs: string[] = [];
  for (const re of patterns) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      specs.push(match[1]);
    }
  }
  return specs;
}

function _collectDirectImportsFromFile(
  resolvedRoot: string,
  rel: string,
  patterns: readonly RegExp[]
): string[] {
  const abs = path.resolve(resolvedRoot, rel);
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > 512 * 1024) return [];
    const content = fs.readFileSync(abs, 'utf8');
    const fromDir = path.dirname(abs);
    const results: string[] = [];
    for (const spec of _collectFileImportSpecs(content, patterns)) {
      const resolvedImp = _resolveRelativeImportTarget(resolvedRoot, fromDir, spec);
      if (resolvedImp) results.push(resolvedImp);
    }
    return results;
  } catch {
    return [];
  }
}

export function resolveChangedWithDirectImports(projectPath: string, seedFiles: readonly string[]): string[] {
  const resolvedRoot = path.resolve(projectPath);
  const seedRel = _toRelativeTargetFiles(resolvedRoot, [...seedFiles]);
  const out: string[] = [...seedRel];
  const seen = new Set<string>(seedRel);
  const patterns = [
    /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g,
    /\b(?:import|require)\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
    /@import\s+['"](\.[^'"]+)['"]/g
  ];

  for (const rel of seedRel) {
    for (const resolvedImp of _collectDirectImportsFromFile(resolvedRoot, rel, patterns)) {
      if (!seen.has(resolvedImp)) {
        seen.add(resolvedImp);
        out.push(resolvedImp);
      }
    }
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

function _buildParsedScanResult(parsed: { findings?: SlopFinding[]; diagnostics?: SlopFinding[]; score?: unknown }): AislopScanResult {
  const rawFindings = Array.isArray(parsed.findings)
    ? parsed.findings
    : (Array.isArray(parsed.diagnostics) ? parsed.diagnostics : []);
  const findings = rawFindings.filter((f) => f && f.severity !== 'info' && f.level !== 'info');
  const score = typeof parsed.score === 'number' ? parsed.score : 100;
  const errors = findings.filter((f) => f.severity === 'error' || f.level === 'error').length;
  const warnings = findings.filter((f) => f.severity === 'warning' || f.level === 'warning').length;
  const totalIssues = findings.length;
  const pass = totalIssues === 0 && score === 100;
  return { ok: pass, pass, available: true, score, findings, errors, warnings, total_issues: totalIssues, error: null };
}

function parseScannerJsonOutput(raw: unknown, defaultErrorMsg: string): AislopScanResult {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return _buildParsedScanResult(raw as { findings?: SlopFinding[]; diagnostics?: SlopFinding[]; score?: unknown });
  }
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
    return _buildParsedScanResult(parsed);
  } catch (e) {
    const msg = (e as Error).message;
    return {
      ok: false, pass: false, available: true, score: 0, errors: 1, warnings: 0,
      findings: [{ rule: 'invalid_scanner_output', message: msg, severity: 'error' }],
      error: msg
    };
  }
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

function _terminateScannerChild(child: ChildProcess): void {
  if (!child.pid) {
    try {
      child.kill();
    } catch (err) {
      swallow(err, 'aislop_scan_invoke.killNoPid');
    }
    return;
  }
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 3000
      });
    } catch (err) {
      swallow(err, 'aislop_scan_invoke.taskkill');
    }
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    } catch (err) {
      swallow(err, 'aislop_scan_invoke.killWinFallback');
    }
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch (err) {
    swallow(err, 'aislop_scan_invoke.killProcessGroup');
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    } catch (killErr) {
      swallow(killErr, 'aislop_scan_invoke.killFallback');
    }
  }
}

/**
 * Async twin of the scanner spawn: the MCP server dispatches tool calls on one
 * event loop, so a blocking spawnSync starves every other JSON-RPC response.
 * The synchronous API stays for CLI callers that cannot await.
 */
function _spawnScannerAsync(
  command: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout: number; shell?: boolean },
  stdinPayload?: string
): Promise<SpawnSyncReturns<string>> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      windowsHide: true,
      shell: Boolean(opts.shell),
      detached: process.platform !== 'win32',
      // Close stdin for CLI fallback; an open pipe can stall tools checking !isTTY.
      stdio: [stdinPayload !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe']
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let outputError: Error | null = null;
    let timedOut = false;
    let settled = false;
    let settleGuard: ReturnType<typeof setTimeout> | null = null;
    const finish = (status: number | null, err: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (settleGuard) clearTimeout(settleGuard);
      const outText = Buffer.concat(stdout).toString('utf8');
      const errText = Buffer.concat(stderr).toString('utf8');
      // A spawnSync-shaped result so both callers share one consumer path.
      const result: SpawnSyncReturns<string> = Object.assign(Object.create(null), {
        pid: child.pid ?? 0,
        output: [null, outText, errText] as Array<string | null>,
        stdout: outText,
        stderr: errText,
        status: timedOut || outputError ? null : status,
        signal: timedOut || outputError ? ('SIGTERM' as NodeJS.Signals) : null
      });
      if (err) result.error = err;
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      _terminateScannerChild(child);
      // Force-settle if a Windows grandchild keeps stdout/stderr handles open.
      settleGuard = setTimeout(() => finish(null, null), POST_KILL_SETTLE_MS);
      if (typeof settleGuard.unref === 'function') settleGuard.unref();
    }, opts.timeout);
    // A runaway scanner must not grow the MCP server heap without bound: cap the
    // combined output exactly like spawnSync's maxBuffer, then kill and settle.
    const capture = (bucket: Buffer[]) => (chunk: Buffer): void => {
      if (settled || outputError) return;
      outputBytes += chunk.length;
      if (outputBytes > MAX_SCANNER_OUTPUT_BYTES) {
        outputError = new Error(
          `Scanner output exceeded ${MAX_SCANNER_OUTPUT_BYTES} bytes; scan aborted`
        );
        _terminateScannerChild(child);
        finish(null, outputError);
        return;
      }
      bucket.push(chunk);
    };
    child.stdout?.on('data', capture(stdout));
    child.stderr?.on('data', capture(stderr));
    child.on('error', (err: Error) => finish(null, err));
    child.on('close', (code: number | null) => finish(code, null));
    if (stdinPayload !== undefined && child.stdin) {
      child.stdin.on('error', (err: Error) => swallow(err, 'aislop_scan_invoke.stdinError'));
      child.stdin.end(stdinPayload);
    }
  });
}

function _buildRunnerInvocation(
  projectPath: string,
  aislopIndexPath: string,
  resolvedCfg: AislopResolvedConfig,
  relFiles: string[],
  options: AislopScanOptions
): { args: string[]; env: NodeJS.ProcessEnv; timeout: number; stdinPayload: string } {
  const baseConfig = (resolvedCfg.config && typeof resolvedCfg.config === 'object') ? resolvedCfg.config : {};
  const includePatterns = relFiles.length > 0
    ? relFiles
    : (Array.isArray(resolvedCfg.config?.include) ? resolvedCfg.config.include : []);
  const changesMode = typeof options.changes === 'boolean' ? options.changes : relFiles.length === 0;
  const payload = {
    aislopIndexPath,
    projectPath: path.resolve(projectPath),
    // aislop prepareScan filters files using config.include, not scanOptions.include.
    config: {
      ...baseConfig,
      include: includePatterns
    },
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
  return {
    args: [_resolveAislopScanRunnerPath()],
    env: buildAislopEnv(resolvedCfg),
    timeout: options.timeoutMs || (process.platform === 'win32' ? 60000 : 120000),
    stdinPayload: JSON.stringify(payload)
  };
}

function _executeViaRunner(
  projectPath: string,
  aislopIndexPath: string,
  resolvedCfg: AislopResolvedConfig,
  relFiles: string[],
  options: AislopScanOptions
): SpawnSyncReturns<string> {
  const invocation = _buildRunnerInvocation(projectPath, aislopIndexPath, resolvedCfg, relFiles, options);
  return spawnSync(process.execPath, invocation.args, {
    cwd: projectPath,
    input: invocation.stdinPayload,
    env: invocation.env,
    encoding: 'utf-8',
    timeout: invocation.timeout,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true
  });
}

async function _executeViaRunnerAsync(
  projectPath: string,
  aislopIndexPath: string,
  resolvedCfg: AislopResolvedConfig,
  relFiles: string[],
  options: AislopScanOptions
): Promise<SpawnSyncReturns<string>> {
  const invocation = _buildRunnerInvocation(projectPath, aislopIndexPath, resolvedCfg, relFiles, options);
  return _spawnScannerAsync(process.execPath, invocation.args, {
    cwd: projectPath,
    env: invocation.env,
    timeout: invocation.timeout
  }, invocation.stdinPayload);
}

const TEMP_RM_SLEEP = new Int32Array(new SharedArrayBuffer(4));

function _removeTempDirBestEffort(dirPath: string): void {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      swallow(err, 'anti_slop.cleanupTempCache');
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY') return;
      Atomics.wait(TEMP_RM_SLEEP, 0, 0, 50);
    }
  }
}

/**
 * Detects non-zero scanner exits caused by half-extracted npm/npx dependency trees
 * (e.g. missing `wcwidth/index.js`) rather than actual code quality failures.
 */
export function isBrokenModuleCacheError(res: Pick<SpawnSyncReturns<string>, 'status' | 'stdout' | 'stderr'>): boolean {
  if (res.status === 0 || (res.stdout && res.stdout.includes('{'))) return false;
  const combined = `${res.stderr || ''}\n${res.stdout || ''}`;
  return /(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (?:package|module))/i.test(combined);
}

function _quoteWinCmdArg(arg: string): string {
  if (!arg) return '""';
  return /[\s"&|<>()^%!]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function _isNpxInvocation(scanCmd: string, scanArgs: string[]): boolean {
  return /(?:^|[\\/])npx(?:\.cmd)?$/i.test(scanCmd)
    || scanArgs.some((a) => /(?:^|[\\/])npx-cli\.js$/i.test(a));
}

function _collectCliIgnoredRules(resolvedCfg: AislopResolvedConfig): string[] {
  const ignored = new Set<string>(resolvedCfg.disabledRules || []);
  const cfg = resolvedCfg.config;
  // CLI fallback ignores AISLOP_CONFIG_PATH, so mirror disabled optional checks via --ignore.
  if (cfg?.quality?.knip === 'off' || cfg?.engines?.['code-quality'] === false) {
    ignored.add('knip/skipped');
  }
  if (cfg?.security?.audit === false || cfg?.engines?.security === false) {
    ignored.add('security/dependency-audit-skipped');
    ignored.add('security/vulnerable-dependency');
  }
  return Array.from(ignored);
}

function _buildCliInvocation(args: {
  projectPath: string;
  resolvedCfg: AislopResolvedConfig;
  relFiles: string[];
  targetFiles: string[];
  isWin: boolean;
  options: AislopScanOptions;
  isolatedCacheDir?: string;
}): { command: string; args: string[]; env: NodeJS.ProcessEnv; timeout: number; shell: boolean } {
  const { projectPath, resolvedCfg, relFiles, targetFiles, isWin, options, isolatedCacheDir } = args;
  const resolved = options.customCmd
    ? { scanCmd: options.customCmd, scanArgs: ['-y', '--prefer-offline', AISLOP_PACKAGE, 'scan', '--json'] }
    : resolveScanCommand(isWin, projectPath, Boolean(isolatedCacheDir));
  const scanCmd = resolved.scanCmd;
  const scanArgs = [...resolved.scanArgs];
  for (const pattern of resolvedCfg.config?.exclude || []) scanArgs.push('--exclude', pattern);
  for (const ruleId of _collectCliIgnoredRules(resolvedCfg)) scanArgs.push('--ignore', ruleId);
  if (relFiles.length > 0) scanArgs.push('--include', relFiles.join(','));
  else if (targetFiles.length === 1 && options.customCmd) scanArgs.push(targetFiles[0]);
  else if (options.changes !== false) scanArgs.push('--changes');

  const baseTimeout = options.timeoutMs || (isWin ? 60000 : 120000);
  const needsNpxWindow = !options.timeoutMs && (Boolean(isolatedCacheDir) || (!options.customCmd && _isNpxInvocation(scanCmd, scanArgs)));
  const timeout = needsNpxWindow
    ? Math.max(baseTimeout, isWin ? ISOLATED_RETRY_WIN_MS : ISOLATED_RETRY_POSIX_MS)
    : baseTimeout;
  const shell = isWin && /\.(?:cmd|bat)$/i.test(scanCmd);
  return {
    command: shell ? `${_quoteWinCmdArg(scanCmd)} ${scanArgs.map(_quoteWinCmdArg).join(' ')}` : scanCmd,
    args: shell ? [] : scanArgs,
    env: buildAislopEnv(resolvedCfg, isolatedCacheDir),
    timeout,
    shell
  };
}

function _executeViaCliFallback(args: {
  projectPath: string;
  resolvedCfg: AislopResolvedConfig;
  relFiles: string[];
  targetFiles: string[];
  isWin: boolean;
  options: AislopScanOptions;
  isolatedCacheDir?: string;
}): SpawnSyncReturns<string> {
  const invocation = _buildCliInvocation(args);
  const spawnOpts: SpawnSyncOptionsWithStringEncoding = {
    cwd: args.projectPath,
    env: invocation.env,
    encoding: 'utf-8',
    timeout: invocation.timeout,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true
  };
  return invocation.shell
    ? spawnSync(invocation.command, { ...spawnOpts, shell: true })
    : spawnSync(invocation.command, invocation.args, spawnOpts);
}

async function _executeViaCliFallbackAsync(args: {
  projectPath: string;
  resolvedCfg: AislopResolvedConfig;
  relFiles: string[];
  targetFiles: string[];
  isWin: boolean;
  options: AislopScanOptions;
  isolatedCacheDir?: string;
}): Promise<SpawnSyncReturns<string>> {
  const invocation = _buildCliInvocation(args);
  return _spawnScannerAsync(invocation.command, invocation.args, {
    cwd: args.projectPath,
    env: invocation.env,
    timeout: invocation.timeout,
    shell: invocation.shell
  });
}

interface CliExecutionArgs {
  projectPath: string;
  resolvedCfg: AislopResolvedConfig;
  relFiles: string[];
  targetFiles: string[];
  isWin: boolean;
  options: AislopScanOptions;
  isolatedCacheDir?: string;
}

interface ScanExecutionPlan {
  resolvedCfg: AislopResolvedConfig;
  mockResult?: AislopScanResult;
  aislopIndexPath: string | null;
  runnerExists: boolean;
  cliArgs: CliExecutionArgs;
  gateStage?: 'intermediate' | 'final';
  scanMode: 'incremental' | 'full';
  scannedFiles?: string[];
}

function _attachScanScope(result: AislopScanResult, plan: ScanExecutionPlan): AislopScanResult {
  const out: AislopScanResult = { ...result, scan_mode: plan.scanMode };
  if (plan.gateStage) out.gate_stage = plan.gateStage;
  if (plan.scannedFiles) out.scanned_files = plan.scannedFiles;
  return out;
}

function _createScanExecutionPlan(projectPath: string, options: AislopScanOptions): ScanExecutionPlan {
  const clientName = _resolveScanClient(options);
  const resolvedCfg = resolveClientAislopConfig({
    client: clientName,
    home: options.home,
    konohaHome: options.konohaHome,
    configPath: options.configPath,
    ignorePath: options.ignorePath,
    ...(options.configPath ? {} : { projectPath })
  } as Parameters<typeof resolveClientAislopConfig>[0]);
  const gateStage = options.gateStage === 'final'
    ? 'final'
    : (options.gateStage === 'intermediate' || options.incremental === true ? 'intermediate' : undefined);
  const rawTargets = [
    ...(Array.isArray(options.targetFiles) ? options.targetFiles : []),
    ...(Array.isArray(options.changedFiles) ? options.changedFiles : []),
    ...(Array.isArray(options.createdFiles) ? options.createdFiles : [])
  ];
  // Final delivery gate must never narrow to incremental/changed files.
  const relFiles = gateStage === 'final'
    ? []
    : (gateStage === 'intermediate'
        ? resolveChangedWithDirectImports(projectPath, rawTargets)
        : _toRelativeTargetFiles(projectPath, Array.isArray(options.targetFiles) ? options.targetFiles : (Array.isArray(options.changedFiles) ? options.changedFiles : [])));
  const effectiveOptions: AislopScanOptions = gateStage === 'final'
    ? { ...options, targetFiles: undefined, changedFiles: undefined, createdFiles: undefined, changes: false, staged: false, incremental: false }
    : (gateStage === 'intermediate'
        ? { ...options, changes: relFiles.length === 0 ? (options.changes ?? true) : false }
        : options);
  const scanMode: 'incremental' | 'full' = gateStage === 'final'
    ? 'full'
    : ((gateStage === 'intermediate' || relFiles.length > 0 || effectiveOptions.changes === true) ? 'incremental' : 'full');
  const isWin = process.platform === 'win32';
  const cliArgs: CliExecutionArgs = {
    projectPath,
    resolvedCfg,
    relFiles,
    targetFiles: gateStage === 'final' ? [] : rawTargets,
    isWin,
    options: effectiveOptions
  };
  const scannedFiles = relFiles.length > 0 ? [...relFiles] : undefined;
  if (options.mockOutput !== undefined) {
    return {
      resolvedCfg,
      mockResult: _attachScanScope(_attachConfigSource(
        parseScannerJsonOutput(options.mockOutput, 'Corrupt or non-JSON scanner output'),
        resolvedCfg
      ), { resolvedCfg, aislopIndexPath: null, runnerExists: false, cliArgs, gateStage, scanMode, scannedFiles }),
      aislopIndexPath: null,
      runnerExists: false,
      cliArgs,
      gateStage,
      scanMode,
      scannedFiles
    };
  }
  const aislopIndexPath = options.customCmd
    ? null
    : resolveAislopIndexEntry(isWin, projectPath, { home: options.home });
  const runnerExists = Boolean(aislopIndexPath && fs.existsSync(_resolveAislopScanRunnerPath()));
  return { resolvedCfg, aislopIndexPath, runnerExists, cliArgs, gateStage, scanMode, scannedFiles };
}

function _shouldRetryBrokenCache(options: AislopScanOptions, res: SpawnSyncReturns<string>): boolean {
  return !options.customCmd && !res.error && isBrokenModuleCacheError(res);
}

function _finalizeScanOutput(res: SpawnSyncReturns<string>, resolvedCfg: AislopResolvedConfig): AislopScanResult {
  if (res.error) {
    return _failScan('scanner_execution_failed', res.error.message, resolvedCfg);
  }
  if (res.status !== 0 && (!res.stdout || !res.stdout.includes('{'))) {
    const errMsg = res.signal
      ? `Scanner terminated by ${res.signal}`
      : ((res.stderr || '').trim() || `Scanner exited with status ${res.status}`);
    return _failScan('scanner_nonzero_exit', errMsg, resolvedCfg);
  }
  return _attachConfigSource(
    parseScannerJsonOutput(res.stdout, 'No valid JSON found in scanner output'),
    resolvedCfg
  );
}

export async function executeAislopScanAsync(projectPath: string, options: AislopScanOptions = {}): Promise<AislopScanResult> {
  const plan = _createScanExecutionPlan(projectPath, options);
  if (plan.mockResult) return plan.mockResult;
  try {
    let res = plan.runnerExists && plan.aislopIndexPath
      ? await _executeViaRunnerAsync(projectPath, plan.aislopIndexPath, plan.resolvedCfg, plan.cliArgs.relFiles, plan.cliArgs.options)
      : await _executeViaCliFallbackAsync(plan.cliArgs);
    if (_shouldRetryBrokenCache(options, res)) {
      const isolatedCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-npx-cache-'));
      try {
        res = await _executeViaCliFallbackAsync({ ...plan.cliArgs, isolatedCacheDir });
      } finally {
        _removeTempDirBestEffort(isolatedCacheDir);
      }
    }
    return _attachScanScope(_finalizeScanOutput(res, plan.resolvedCfg), plan);
  } catch (err) {
    return _attachScanScope(_failScan('scanner_failure', (err as Error).message, plan.resolvedCfg), plan);
  }
}

export function executeAislopScan(projectPath: string, options: AislopScanOptions = {}): AislopScanResult {
  const plan = _createScanExecutionPlan(projectPath, options);
  if (plan.mockResult) return plan.mockResult;
  try {
    let res = plan.runnerExists && plan.aislopIndexPath
      ? _executeViaRunner(projectPath, plan.aislopIndexPath, plan.resolvedCfg, plan.cliArgs.relFiles, plan.cliArgs.options)
      : _executeViaCliFallback(plan.cliArgs);
    if (_shouldRetryBrokenCache(options, res)) {
      const isolatedCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-npx-cache-'));
      try {
        res = _executeViaCliFallback({ ...plan.cliArgs, isolatedCacheDir });
      } finally {
        _removeTempDirBestEffort(isolatedCacheDir);
      }
    }
    return _attachScanScope(_finalizeScanOutput(res, plan.resolvedCfg), plan);
  } catch (err) {
    return _attachScanScope(_failScan('scanner_failure', (err as Error).message, plan.resolvedCfg), plan);
  }
}

