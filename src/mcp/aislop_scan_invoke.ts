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
import { spawnSync, spawn, SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from 'child_process';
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

const ISOLATED_RETRY_WIN_MS = 90000;
const ISOLATED_RETRY_POSIX_MS = 60000;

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
      shell: Boolean(opts.shell)
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* already gone */ }
    }, opts.timeout);
    child.stdout?.on('data', (d: Buffer) => stdout.push(d));
    child.stderr?.on('data', (d: Buffer) => stderr.push(d));
    const finish = (status: number | null, err: Error | null): void => {
      clearTimeout(timer);
      const outText = Buffer.concat(stdout).toString('utf8');
      const errText = Buffer.concat(stderr).toString('utf8');
      // A spawnSync-shaped result so both callers share one consumer path.
      const result: SpawnSyncReturns<string> = Object.assign(Object.create(null), {
        pid: child.pid ?? 0,
        output: [null, outText, errText] as Array<string | null>,
        stdout: outText,
        stderr: errText,
        status: timedOut ? null : status,
        signal: timedOut ? ('SIGTERM' as NodeJS.Signals) : null
      });
      if (err) result.error = err;
      resolve(result);
    };
    child.on('error', (err: Error) => finish(null, err));
    child.on('close', (code: number | null) => finish(code, null));
    child.stdin?.on('error', () => { /* child may exit before reading stdin */ });
    if (stdinPayload !== undefined) child.stdin?.end(stdinPayload);
  });
}

function _buildRunnerInvocation(
  projectPath: string,
  aislopIndexPath: string,
  resolvedCfg: AislopResolvedConfig,
  relFiles: string[],
  options: AislopScanOptions
): { args: string[]; env: NodeJS.ProcessEnv; timeout: number; stdinPayload: string } {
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
  return {
    args: [_resolveAislopScanRunnerPath()],
    env: buildAislopEnv(resolvedCfg),
    timeout: options.timeoutMs || (process.platform === 'win32' ? 60000 : 30000),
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
  for (const ruleId of resolvedCfg.disabledRules || []) scanArgs.push('--ignore', ruleId);
  if (relFiles.length > 0) scanArgs.push('--include', relFiles.join(','));
  else if (targetFiles.length === 1 && options.customCmd) scanArgs.push(targetFiles[0]);
  else if (options.changes !== false) scanArgs.push('--changes');

  const baseTimeout = options.timeoutMs || (isWin ? 60000 : 30000);
  const timeout = isolatedCacheDir
    ? Math.max(baseTimeout, isWin ? ISOLATED_RETRY_WIN_MS : ISOLATED_RETRY_POSIX_MS)
    : baseTimeout;
  const shell = isWin && /\.cmd$/i.test(scanCmd);
  return {
    command: shell ? `"${scanCmd}" ${scanArgs.join(' ')}` : scanCmd,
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

export async function executeAislopScanAsync(projectPath: string, options: AislopScanOptions = {}): Promise<AislopScanResult> {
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
    const aislopIndexPath = options.customCmd
      ? null
      : resolveAislopIndexEntry(isWin, projectPath, { home: options.home });
    const runnerPath = _resolveAislopScanRunnerPath();
    const runnerExists = Boolean(aislopIndexPath && fs.existsSync(runnerPath));
    let res = runnerExists && aislopIndexPath
      ? await _executeViaRunnerAsync(projectPath, aislopIndexPath, resolvedCfg, relFiles, options)
      : await _executeViaCliFallbackAsync({ projectPath, resolvedCfg, relFiles, targetFiles, isWin, options });

    if (!options.customCmd && !res.error && isBrokenModuleCacheError(res)) {
      const isolatedCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-npx-cache-'));
      try {
        res = await _executeViaCliFallbackAsync({
          projectPath, resolvedCfg, relFiles, targetFiles, isWin, options, isolatedCacheDir
        });
      } finally {
        _removeTempDirBestEffort(isolatedCacheDir);
      }
    }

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
    const aislopIndexPath = options.customCmd
      ? null
      : resolveAislopIndexEntry(isWin, projectPath, { home: options.home });
    const runnerPath = _resolveAislopScanRunnerPath();
    const runnerExists = Boolean(aislopIndexPath && fs.existsSync(runnerPath));
    let res = runnerExists && aislopIndexPath
      ? _executeViaRunner(projectPath, aislopIndexPath, resolvedCfg, relFiles, options)
      : _executeViaCliFallback({ projectPath, resolvedCfg, relFiles, targetFiles, isWin, options });

    if (!options.customCmd && !res.error && isBrokenModuleCacheError(res)) {
      const isolatedCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-npx-cache-'));
      try {
        res = _executeViaCliFallback({
          projectPath,
          resolvedCfg,
          relFiles,
          targetFiles,
          isWin,
          options,
          isolatedCacheDir
        });
      } finally {
        _removeTempDirBestEffort(isolatedCacheDir);
      }
    }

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

