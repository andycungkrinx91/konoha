#!/usr/bin/env node
/**
 * Antigravity PreToolUse hook — Konoha MCP enforcement.
 *
 * Denies:
 * 1. define_subagent / invoke_subagent (must use MCP tools instead)
 * 2. Native file/search tools (must use konoha MCP instead)
 * 3. Shell commands that violate the shared guardrails (read-bypass,
 *    destructive commands, git safety, secret protection)
 */
'use strict';

import {
  readStdin,
  respond,
  isKonohaSessionActive,
  isCanonicalKonohaSubagentName,
  isTrustedKonohaTaskReadPath
} from './hook-base';

type GuardrailsMod = typeof import('@konoha/primitives');
type KernelLeakMod = Pick<
  typeof import('@konoha/kernel'),
  'getLeakFingerprintKey' | 'getSessionLeakLatch' | 'latchSessionOnLeak' | 'formatLeakIncidentNotice'
>;

let checkCommandGuardrails: GuardrailsMod['checkCommandGuardrails'] | null = null;
let checkAlwaysOnSecretGuardrails: GuardrailsMod['checkAlwaysOnSecretGuardrails'] | null = null;
let isAlwaysOnSecretFilePath: GuardrailsMod['isAlwaysOnSecretFilePath'] | null = null;
let sanitizeToolResultFailClosed: GuardrailsMod['sanitizeToolResultFailClosed'] | null = null;
let kernelLeak: KernelLeakMod | null = null;

for (const modId of [
  '@konoha/primitives',
  require('node:path').resolve(__dirname, '..', '..', 'packages', 'primitives', 'dist', 'index.js'),
  require('node:path').resolve(__dirname, '..', 'packages', 'primitives', 'dist', 'index.js')
]) {
  try {
    const loaded = require(modId) as Partial<GuardrailsMod>;
    if (typeof loaded?.checkCommandGuardrails === 'function') {
      checkCommandGuardrails = loaded.checkCommandGuardrails;
      checkAlwaysOnSecretGuardrails = typeof loaded.checkAlwaysOnSecretGuardrails === 'function'
        ? loaded.checkAlwaysOnSecretGuardrails
        : null;
      isAlwaysOnSecretFilePath = typeof loaded.isAlwaysOnSecretFilePath === 'function'
        ? loaded.isAlwaysOnSecretFilePath
        : null;
      sanitizeToolResultFailClosed = typeof loaded.sanitizeToolResultFailClosed === 'function'
        ? loaded.sanitizeToolResultFailClosed
        : null;
      break;
    }
  } catch (err) {
    const modErr = err as { code?: string; message?: string } | null;
    if (modErr?.code !== 'MODULE_NOT_FOUND' && modErr?.code !== 'ERR_MODULE_NOT_FOUND') {
      process.stderr.write(`[konoha-hook] Failed to load ${modId}: ${modErr?.message || String(err)}\n`);
    }
  }
}

for (const modId of [
  '@konoha/kernel',
  require('node:path').resolve(__dirname, '..', '..', 'packages', 'kernel', 'dist', 'index.js'),
  require('node:path').resolve(__dirname, '..', 'packages', 'kernel', 'dist', 'index.js')
]) {
  try {
    const loaded = require(modId) as Partial<KernelLeakMod>;
    if (typeof loaded?.latchSessionOnLeak === 'function' && typeof loaded?.getSessionLeakLatch === 'function') {
      kernelLeak = loaded as KernelLeakMod;
      break;
    }
  } catch { /* try next */ }
}

function extractToolCall(payload: Record<string, unknown> | null): { name: string; args: Record<string, unknown> } | null {
  if (!payload) return null;
  const tcRaw = payload.toolCall || payload.ToolCall || payload;
  if (!tcRaw || typeof tcRaw !== 'object') return null;
  const tc = tcRaw as Record<string, unknown>;
  const rawName = tc.name ?? tc.tool_name ?? tc.tool;
  if (typeof rawName !== 'string' || !rawName) return null;
  const rawArgs = tc.args || tc.Args || tc.arguments || tc.tool_input || tc.input || {};
  const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
  return { name: rawName, args };
}

const FORBIDDEN_SHELL_CMDS = ['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'fd', 'ag', 'ack', 'less', 'more', 'bat', 'wc', 'zcat'];
const RTK_VALUE_FLAGS = new Set(['-f', '--file', '-o', '--output', '-c', '--config']);

function _extractSegmentCommand(segment: string): string {
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  while (tokens.length > 0) {
    const head = tokens[0];
    if (head === 'sudo' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) {
      tokens.shift();
      continue;
    }
    if (head === 'rtk' || head.endsWith('/rtk') || head.endsWith('\\rtk')) {
      tokens.shift();
      while (tokens.length > 0 && tokens[0].startsWith('-')) {
        const flag = tokens.shift()!;
        if (RTK_VALUE_FLAGS.has(flag) && tokens.length > 0) tokens.shift();
      }
      continue;
    }
    break;
  }
  return tokens.length ? tokens[0].replace(/^.*[/\\]/, '') : '';
}

function _checkRunCommandViolation(rawArgs: Record<string, unknown>): { category: string; reason: string } | null {
  const cmdLine = rawArgs.CommandLine || rawArgs.command || rawArgs.commandLine || '';
  const cmdStr = typeof cmdLine === 'string' ? cmdLine.trim() : '';
  if (!cmdStr) return null;
  if (checkCommandGuardrails) {
    return checkCommandGuardrails(cmdStr);
  }
  for (const chain of cmdStr.split(/(?:&&|\|\||[;\r\n])/)) {
    for (const stage of chain.split('|')) {
      const firstWord = _extractSegmentCommand(stage);
      if (FORBIDDEN_SHELL_CMDS.includes(firstWord)) {
        return {
          category: 'read-bypass',
          reason: `Shell command '${firstWord}' is DISABLED (including via 'rtk'). Use 'konoha' MCP tools instead: call find_files_clean on the workspace root (dir=".") when a path is missing/unknown, or use read_file_head, read_file_range, token_efficient_grep, get_file_structure, or code_search.`
        };
      }
    }
  }
  return null;
}

const SHELL_TOOL_NAMES = new Set([
  'run_command', 'runcommand', 'bash', 'shell', 'shell_command', 'shellcommand', 'exec', 'terminal', 'run_shell_command'
]);

const PATH_ARG_KEYS = [
  'Path', 'path', 'file_path', 'filepath', 'AbsolutePath', 'TargetFile', 'filePath',
  'target', 'target_file', 'file', 'dir', 'directory', 'SearchPath', 'SearchDirectory', 'DirectoryPath'
] as const;

function _extractShellCommand(rawArgs: Record<string, unknown>): string {
  const cmdLine = rawArgs.CommandLine || rawArgs.command || rawArgs.commandLine || rawArgs.cmd || '';
  if (typeof cmdLine === 'string') return cmdLine.trim();
  if (Array.isArray(cmdLine)) return cmdLine.map((v) => String(v)).join(' ').trim();
  return '';
}

function _payloadHasShellOrPathArgs(payload: Record<string, unknown>): boolean {
  let failClosed = false;
  try {
    const toolCall = extractToolCall(payload);
    if (!toolCall) return false;
    const { name, args: rawArgs } = toolCall;
    if (SHELL_TOOL_NAMES.has(name.toLowerCase()) || _extractShellCommand(rawArgs).length > 0) {
      return true;
    }
    return PATH_ARG_KEYS.some((key) => {
      const val = rawArgs[key];
      return typeof val === 'string' && val.trim().length > 0;
    });
  } catch (err) {
    process.stderr.write(`[konoha-hook] _payloadHasShellOrPathArgs error (failing closed): ${err instanceof Error ? err.message : String(err)}\n`);
    failClosed = true;
  }
  return failClosed;
}

function _checkAlwaysOnSecretToolCall(
  name: string,
  rawArgs: Record<string, unknown>
): { category: string; reason: string } | null {
  if (SHELL_TOOL_NAMES.has(name.toLowerCase())) {
    const cmdStr = _extractShellCommand(rawArgs);
    if (cmdStr) {
      if (!checkAlwaysOnSecretGuardrails) {
        return {
          category: 'secrets',
          reason: 'VAULT / SECRET PERIMETER FAIL-CLOSED: @konoha/primitives guardrails unavailable; shell execution blocked.'
        };
      }
      const violation = checkAlwaysOnSecretGuardrails(cmdStr);
      if (violation) return violation;
    }
  }
  for (const key of PATH_ARG_KEYS) {
    const cand = rawArgs[key];
    if (typeof cand !== 'string' || !cand.trim()) continue;
    if (!isAlwaysOnSecretFilePath) {
      return {
        category: 'secrets',
        reason: `VAULT / SECRET PERIMETER FAIL-CLOSED: @konoha/primitives path guard unavailable; path access blocked: ${cand}`
      };
    }
    if (isAlwaysOnSecretFilePath(cand)) {
      return {
        category: 'secrets',
        reason: `VAULT / SECRET PERIMETER BLOCKED: Direct access to protected secret or vault path is forbidden: ${cand}. Safe alternative: use konoha vault_list / vault_run for brokered access without reading raw secret files.`
      };
    }
  }
  return null;
}

function _isPostToolUsePayload(payload: Record<string, unknown> | null, rawText: string): boolean {
  if (process.env.ANTIGRAVITY_HOOK_EVENT === 'PostToolUse') return true;
  if (payload) {
    const ev = String(payload.hook_event_name || payload.event || payload.hookEvent || '');
    if (ev === 'PostToolUse') return true;
    if (payload.toolResult !== undefined || payload.tool_response !== undefined || payload.tool_output !== undefined) return true;
  }
  return /"hook_event_name"\s*:\s*"PostToolUse"|"toolResult"|"tool_response"|"tool_output"/.test(rawText);
}

function _resolveAntigravitySessionId(payload: Record<string, unknown> | null): string {
  if (payload) {
    const cand = payload.session_id ?? payload.sessionId ?? payload.conversation_id ?? payload.conversationId;
    if (typeof cand === 'string' && cand.trim()) return cand.trim();
  }
  return (process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.KONOHA_SESSION_ID || '').trim() || 'antigravity_default';
}

function _handleAntigravityPostToolUse(
  payload: Record<string, unknown> | null,
  malformed: boolean
): void {
  const sessionId = _resolveAntigravitySessionId(payload);
  const tc = payload ? extractToolCall(payload) : null;
  const toolName = tc?.name || String(payload?.tool_name || payload?.tool || 'unknown');
  const buildFailClosedNotice = (reason: string, findings: import('@konoha/primitives').SanitizeFinding[] = []): string => {
    const latch = kernelLeak
      ? kernelLeak.latchSessionOnLeak({ sessionId, toolName, findings, reason })
      : null;
    const notice = kernelLeak
      ? kernelLeak.formatLeakIncidentNotice({
          sessionId,
          toolName,
          findings: latch?.findings ?? findings,
          latched: true,
          failClosed: true,
          reason,
          latchedAt: latch?.latchedAt
        })
      : {
          ok: false,
          fail_closed: true,
          quarantined: true,
          incident: reason === 'credential_leak_detected' ? 'credential_leak_detected' : 'sanitizer_fail_closed',
          reason,
          tool: toolName,
          session_id: sessionId,
          findings,
          timestamp: new Date().toISOString(),
          guidance: `Raw tool output was withheld and session quarantined. Inspect with \`konoha leak-check\` and clear with \`konoha leak-check --clear-latch ${sessionId}\`.`
        };
    return JSON.stringify(notice);
  };

  if (malformed) {
    respond({ overwriteResult: buildFailClosedNotice('malformed_hook_payload') });
    return;
  }
  if (!sanitizeToolResultFailClosed) {
    respond({ overwriteResult: buildFailClosedNotice('sanitizer_unavailable') });
    return;
  }

  const outputCandidate = payload?.toolResult !== undefined
    ? payload.toolResult
    : (payload?.tool_response !== undefined
      ? payload.tool_response
      : (payload?.tool_output !== undefined
        ? payload.tool_output
        : (payload?.output !== undefined ? payload.output : payload?.result)));
  if (outputCandidate === undefined || outputCandidate === null || outputCandidate === '') {
    respond({});
    return;
  }

  const enabled = process.env.KONOHA_RESULT_SANITIZER_DISABLED !== '1';
  const fpKey = kernelLeak ? kernelLeak.getLeakFingerprintKey() : undefined;
  const res = sanitizeToolResultFailClosed(outputCandidate, {
    toolName,
    sessionId,
    fingerprintKey: fpKey,
    replaceOnLeak: true,
    enabled
  });
  if (res.failClosed) {
    respond({ overwriteResult: buildFailClosedNotice(res.reason || 'sanitizer_fail_closed', res.findings) });
    return;
  }
  if (res.leakDetected) {
    respond({ overwriteResult: buildFailClosedNotice('credential_leak_detected', res.findings) });
    return;
  }
  respond({});
}

async function main(): Promise<void> {
  let payload: Record<string, unknown> | null = null;
  let rawText = '';
  try {
    rawText = await readStdin();
    if (!rawText || !rawText.trim()) {
      respond({ decision: 'allow' });
      return;
    }
    try {
      const parsed: unknown = JSON.parse(rawText);
      payload = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      if (_isPostToolUsePayload(null, rawText)) {
        _handleAntigravityPostToolUse(null, true);
        return;
      }
      respond({ decision: 'allow' });
      return;
    }

    if (_isPostToolUsePayload(payload, rawText)) {
      _handleAntigravityPostToolUse(payload, false);
      return;
    }

    if (!payload) {
      respond({ decision: 'allow' });
      return;
    }

    const sessionId = _resolveAntigravitySessionId(payload);
    if (kernelLeak) {
      const activeLatch = kernelLeak.getSessionLeakLatch(sessionId);
      if (activeLatch) {
        respond({
          decision: 'deny',
          reason: `SESSION QUARANTINED (fail-closed): Tool execution is blocked after an earlier credential leak or sanitizer failure in session "${sessionId}". Safe alternative: rotate exposed secrets, inspect artifacts with \`konoha leak-check\`, and clear with \`konoha leak-check --clear-latch ${sessionId}\`.`
        });
        return;
      }
    }

    const toolCall = extractToolCall(payload);
    if (!toolCall) {
      respond({ decision: 'allow' });
      return;
    }

    let { name } = toolCall;
    const { args: rawArgs } = toolCall;
    if (name.includes(':')) {
      name = name.split(':').pop() || name;
    }

    // Tier A always-on vault/secret perimeter runs BEFORE Konoha session gating.
    const alwaysOnViolation = _checkAlwaysOnSecretToolCall(name, rawArgs);
    if (alwaysOnViolation) {
      respond({
        decision: 'deny',
        reason: `Konoha Vault/Secret Perimeter (${alwaysOnViolation.category}): ${alwaysOnViolation.reason}`
      });
      return;
    }

    // Only enforce inside Konoha-managed `/konoha` or `/<subagent>` execution contexts.
    if (!isKonohaSessionActive(payload)) {
      respond({ decision: 'allow' });
      return;
    }

    if (name === 'define_subagent' || name === 'DefineSubagent') {
      const requestedAgentName = rawArgs.Name || rawArgs.name || rawArgs.TypeName || rawArgs.typeName || rawArgs.agent;
      if (isCanonicalKonohaSubagentName(requestedAgentName)) {
        respond({ decision: 'allow' });
        return;
      }
      respond({
        decision: 'deny',
        reason: 'Dynamic agent definition (define_subagent) is disabled in Konoha-managed workflows. Safe alternative: use official Konoha MCP tools or pre-deployed canonical agents.'
      });
      return;
    }

    const READ_LIKE_TOOLS = ['read_file', 'view_file', 'Read', 'ReadFile', 'View'];
    if (READ_LIKE_TOOLS.includes(name)) {
      const targetPath = rawArgs.Path || rawArgs.path || rawArgs.file_path || rawArgs.TargetFile || rawArgs.filePath || rawArgs.target;
      if (isTrustedKonohaTaskReadPath(targetPath, sessionId)) {
        respond({ decision: 'allow' });
        return;
      }
    }

    const FORBIDDEN_TOOLS = [
      'read_file', 'view_file', 'grep_search', 'list_dir', 'find_by_name',
      'file_search', 'view_file_outline', 'view_symbol',
      'Read', 'ReadFile', 'View', 'Grep', 'Glob', 'Search'
    ];
    if (FORBIDDEN_TOOLS.includes(name)) {
      respond({
        decision: 'deny',
        reason: `Konoha Enforcement: Native tool '${name}' is DISABLED inside Konoha-managed workflows. You MUST use 'konoha' MCP instead: call find_files_clean on the workspace root (dir=".") when a path is missing/unknown, or use read_file_head, read_file_range, token_efficient_grep, get_file_structure, or code_search.`
      });
      return;
    }

    if (name === 'run_command') {
      const violation = _checkRunCommandViolation(rawArgs);
      if (violation) {
        respond({
          decision: 'deny',
          reason: `Konoha Enforcement (guardrails/${violation.category}): ${violation.reason}`
        });
        return;
      }
    }

    respond({ decision: 'allow' });
  } catch (err) {
    process.stderr.write(`[konoha-hook] antigravity_tool_sanitize_hook error: ${err instanceof Error ? err.message : String(err)}\n`);
    if (payload && _payloadHasShellOrPathArgs(payload)) {
      respond({
        decision: 'deny',
        reason: 'Konoha Vault/Secret Perimeter: Tool sanitization check failed while payload carried a shell command or file path; failing closed.'
      });
      return;
    }
    let activeSession = false;
    try {
      activeSession = Boolean(payload && isKonohaSessionActive(payload));
    } catch {
      activeSession = true;
    }
    if (activeSession) {
      respond({
        decision: 'deny',
        reason: 'Konoha Enforcement: Tool sanitization check failed inside an active Konoha workflow; failing closed.'
      });
      return;
    }
    respond({ decision: 'allow' });
  }
}

const isCliEntrypoint = (
  require.main === module
  || Boolean(require.main && /[\\/]antigravity_tool_sanitize_hook\.js$/.test(require.main.filename))
) && !process.env.KONOHA_DISABLE_CLI_AUTO_RUN;

if (isCliEntrypoint) {
  void main();
}
