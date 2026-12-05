'use strict';

/**
 * tests/helpers/fake_cli.ts
 *
 * Cross-platform fake CLI executable generator for tests. Emits POSIX `#!/bin/sh`
 * scripts (with 0o755 permissions) on Unix and `.cmd` batch shims on Windows (`win32`),
 * avoiding bash/POSIX-only fixtures that fail with EINVAL when spawned on Windows CI.
 */

const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');

export interface FakeCliOptions {
  readonly stdout?: string | readonly string[];
  readonly stderr?: string | readonly string[];
  readonly exitCode?: number;
  readonly callLogPath?: string;
  readonly callLogLine?: string;
  readonly expectedFirstArg?: string;
  readonly mismatchExitCode?: number;
  readonly nodeScript?: string;
  readonly nodeExecPath?: string;
  readonly platform?: NodeJS.Platform;
}

function normalizeOutputLines(input?: string | readonly string[]): string[] {
  if (input === undefined) return [];
  if (Array.isArray(input)) return input.map((line) => String(line));
  const raw = String(input);
  if (raw.length === 0) return [];
  const trimmedTrailing = raw.replace(/\r?\n$/, '');
  return trimmedTrailing.length === 0 ? [''] : trimmedTrailing.split(/\r?\n/);
}

function shSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function cmdEscapeEchoText(value: string): string {
  return value
    .replace(/%/g, '%%')
    .replace(/\^/g, '^^')
    .replace(/&/g, '^&')
    .replace(/\|/g, '^|')
    .replace(/</g, '^<')
    .replace(/>/g, '^>');
}

function renderPosixCliBody(options: FakeCliOptions): string {
  const exitCode = Number.isInteger(options.exitCode) ? Number(options.exitCode) : 0;
  const mismatchExit = Number.isInteger(options.mismatchExitCode) ? Number(options.mismatchExitCode) : 1;
  const lines: string[] = ['#!/bin/sh'];

  if (options.callLogPath) {
    const logLine = options.callLogLine ?? 'call';
    lines.push(`printf '%s\\n' ${shSingleQuote(logLine)} >> ${shSingleQuote(options.callLogPath)}`);
  }
  if (options.expectedFirstArg !== undefined) {
    lines.push(`if [ "$1" != ${shSingleQuote(options.expectedFirstArg)} ]; then`);
    lines.push(`  exit ${mismatchExit}`);
    lines.push('fi');
  }
  for (const line of normalizeOutputLines(options.stderr)) {
    lines.push(`printf '%s\\n' ${shSingleQuote(line)} >&2`);
  }
  for (const line of normalizeOutputLines(options.stdout)) {
    lines.push(`printf '%s\\n' ${shSingleQuote(line)}`);
  }
  lines.push(`exit ${exitCode}`);
  return `${lines.join('\n')}\n`;
}

function renderWindowsCmdBody(options: FakeCliOptions): string {
  const exitCode = Number.isInteger(options.exitCode) ? Number(options.exitCode) : 0;
  const mismatchExit = Number.isInteger(options.mismatchExitCode) ? Number(options.mismatchExitCode) : 1;
  const lines: string[] = ['@echo off'];

  if (options.callLogPath) {
    const safeLogPath = options.callLogPath.replace(/[\r\n"]+/g, '');
    const logLine = cmdEscapeEchoText(options.callLogLine ?? 'call');
    lines.push(`>> "${safeLogPath}" echo ${logLine}`);
  }
  if (options.expectedFirstArg !== undefined) {
    const safeArg = options.expectedFirstArg.replace(/[\r\n"]+/g, '');
    // Single-line guard avoids parenthesized cmd blocks where `(High)` closes early.
    lines.push(`if not "%~1"=="${safeArg}" exit /b ${mismatchExit}`);
  }
  for (const line of normalizeOutputLines(options.stderr)) {
    lines.push(line.length === 0 ? '>&2 echo.' : `>&2 echo ${cmdEscapeEchoText(line)}`);
  }
  for (const line of normalizeOutputLines(options.stdout)) {
    lines.push(line.length === 0 ? 'echo.' : `echo ${cmdEscapeEchoText(line)}`);
  }
  lines.push(`exit /b ${exitCode}`);
  return `${lines.join('\r\n')}\r\n`;
}

function renderNodePosixBody(nodeExecPath: string, sidecarPath: string): string {
  return `#!/bin/sh\nexec ${shSingleQuote(nodeExecPath)} ${shSingleQuote(sidecarPath)} "$@"\n`;
}

function renderNodeWindowsBody(nodeExecPath: string, sidecarName: string): string {
  const safeNode = nodeExecPath.replace(/"/g, '');
  const safeSidecar = sidecarName.replace(/"/g, '');
  return `@echo off\r\n"${safeNode}" "%~dp0${safeSidecar}" %*\r\nexit /b %ERRORLEVEL%\r\n`;
}

/**
 * Write a cross-platform fake CLI executable into `dir` (`name.cmd` on win32,
 * POSIX `#!/bin/sh` with `0o755` elsewhere) and return its executable path.
 */
function writeFakeCli(dir: string, name: string, options: FakeCliOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const isWin = platform === 'win32';
  const fileName = isWin && !/\.(cmd|bat)$/i.test(name) ? `${name}.cmd` : name;
  const targetPath = path.join(dir, fileName);
  fs.mkdirSync(dir, { recursive: true });

  let body: string;
  if (options.nodeScript !== undefined) {
    const baseName = name.replace(/\.(cmd|bat)$/i, '').replace(/[^a-zA-Z0-9_.-]/g, '_');
    const sidecarName = `${baseName}.impl.cjs`;
    const sidecarPath = path.join(dir, sidecarName);
    fs.writeFileSync(sidecarPath, options.nodeScript, 'utf8');
    const nodeExec = options.nodeExecPath || process.execPath;
    body = isWin ? renderNodeWindowsBody(nodeExec, sidecarName) : renderNodePosixBody(nodeExec, sidecarPath);
  } else {
    body = isWin ? renderWindowsCmdBody(options) : renderPosixCliBody(options);
  }

  fs.writeFileSync(targetPath, body, isWin ? { encoding: 'utf8' } : { encoding: 'utf8', mode: 0o755 });
  if (!isWin) {
    fs.chmodSync(targetPath, 0o755);
  }
  return targetPath;
}

module.exports = {
  writeFakeCli,
  renderPosixCliBody,
  renderWindowsCmdBody
};
