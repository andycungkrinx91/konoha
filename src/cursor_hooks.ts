'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  buildGuardrailCheckerSource,
  buildAlwaysOnSecretGuardrailSource,
  buildAlwaysOnSecretFileCheckerSource,
  buildWorkflowHookHelperSource,
  buildPostToolSanitizerHelperSource,
  buildNonReplaceableShellGuardSource
} from '@konoha/primitives';

export const CURSOR_ENFORCEMENT_EVENTS = [
  'beforeSubmitPrompt', 'beforeShellExecution', 'beforeReadFile', 'preToolUse', 'postToolUse', 'stop'
] as const;

export function upsertCursorHookCommand(
  list: Array<Record<string, unknown>>,
  needle: string,
  command: string
): { list: Array<Record<string, unknown>>; changed: boolean } {
  const existing = list.find((h) => typeof h?.command === 'string' && h.command.includes(needle));
  if (!existing) return { list: [...list, { command }], changed: true };
  if (existing.command !== command) {
    existing.command = command;
    return { list, changed: true };
  }
  return { list, changed: false };
}

export function stripKonohaCursorHooks(config: Record<string, unknown>): boolean {
  const hooks = config?.hooks as Record<string, unknown> | undefined;
  if (!hooks || typeof hooks !== 'object') return false;
  let changed = false;
  for (const key of ['sessionStart', ...CURSOR_ENFORCEMENT_EVENTS]) {
    const arr = hooks[key];
    if (!Array.isArray(arr)) continue;
    const before = arr.length;
    const filtered = arr.filter((h: Record<string, unknown>) => {
      const cmd = typeof h?.command === 'string' ? h.command : '';
      return !cmd.includes('cursor_bootstrap.js') && !cmd.includes('konoha-cursor-hook.js') && cmd !== 'rtk hook cursor';
    });
    if (filtered.length !== before) changed = true;
    if (filtered.length === 0) delete hooks[key];
    else hooks[key] = filtered;
  }
  return changed;
}

export function writeCursorEnforcementHookScript(home: string): string {
  const binDir = path.join(home, '.local', 'bin');
  const enforcementJs = path.join(binDir, 'konoha-cursor-hook.js');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(enforcementJs, buildCursorEnforcementHookSource(), { mode: 0o755 });
  return enforcementJs;
}

/**
 * Generates the standalone Cursor lifecycle enforcement hook (`~/.local/bin/konoha-cursor-hook.js`).
 * Handles:
 * - beforeSubmitPrompt: detects `/konoha` or expanded Konoha prompts, marks session active, injects live reminder
 * - beforeShellExecution: enforces Konoha command guardrails + mandatory `rtk` prefix
 * - beforeReadFile: blocks native file reads outside trusted Konoha task files
 * - preToolUse / postToolUse: tracks `Task`/`Agent` child dispatches and blocks inline writes during `spawn_pending`
 * - stop: enforces Gate 2 / `spawn_pending` stop guard
 */
export function buildCursorEnforcementHookSource(): string {
  const checkerLiteral = buildGuardrailCheckerSource();
  const alwaysOnCmdLiteral = buildAlwaysOnSecretGuardrailSource();
  const alwaysOnFileLiteral = buildAlwaysOnSecretFileCheckerSource();
  const workflowHelpers = buildWorkflowHookHelperSource();
  const postToolHelpers = buildPostToolSanitizerHelperSource();
  const nonReplaceableShellGuard = buildNonReplaceableShellGuardSource();
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
${workflowHelpers}
${postToolHelpers}
${nonReplaceableShellGuard}
const checkCommandGuardrails = ${checkerLiteral};
const checkAlwaysOnSecretGuardrails = ${alwaysOnCmdLiteral};
const isAlwaysOnSecretFilePath = ${alwaysOnFileLiteral};

function emit(payload) {
  process.stdout.write(JSON.stringify(payload) + '\\n');
}

let raw = '';
try { raw = fs.readFileSync(0, 'utf-8'); } catch (_) { process.exit(0); }
let input = null;
let rawParseError = false;
if (raw && raw.trim()) {
  try { input = JSON.parse(raw); } catch (_) { rawParseError = true; }
}
if (rawParseError) {
  const looksPost = process.env.CURSOR_HOOK_EVENT === 'postToolUse'
    || /"hook_event_name"\\s*:\\s*"postToolUse"|"tool_output"|"tool_response"/.test(raw);
  if (looksPost) {
    const fc = konohaPostToolSanitize({ client: 'cursor', toolName: 'unknown', sessionId: '', malformedInput: true });
    emit({ updated_mcp_tool_output: fc.noticeText, agent_message: fc.noticeText, user_message: fc.noticeText });
  }
  process.exit(0);
}
if (!input || typeof input !== 'object') process.exit(0);

const eventName = String(input.hook_event_name || input.event || process.env.CURSOR_HOOK_EVENT || '');
const workspaceRoots = Array.isArray(input.workspace_roots) ? input.workspace_roots : [];
const cwd = String(input.cwd || input.project_path || workspaceRoots[0] || process.cwd());
const sessionId = String(input.conversation_id || input.session_id || input.sessionId || '');
const transcriptPath = String(input.transcript_path || input.transcriptPath || '');

if (eventName === 'beforeSubmitPrompt') {
  const promptText = String(input.prompt || input.user_prompt || input.message || '');
  if (konohaIsSlashInvocation(promptText) || konohaIsSessionEnforced({ cwd, session_id: sessionId, transcript_path: transcriptPath, prompt: promptText, client: 'cursor' })) {
    const isExplicit = /^\\s*(?:\\/konoha|@konoha|Run the Konoha workflow for:)/i.test(promptText);
    konohaMarkSessionActive(cwd, sessionId, 'cursor', isExplicit);
    const liveReminder = konohaConsumeLiveReminder(cwd, sessionId, 'cursor', false);
    emit(liveReminder ? { continue: true, additional_context: liveReminder } : { continue: true });
    process.exit(0);
  }
  emit({ continue: true });
  process.exit(0);
}

if (eventName === 'stop') {
  const verdict = konohaEvaluateStopGuard({
    cwd,
    sessionId,
    client: 'cursor',
    transcriptPath,
    stopHookActive: Boolean(input.stop_hook_active)
  });
  if (verdict && verdict.block) {
    emit({ followup_message: verdict.reason });
  }
  process.exit(0);
}

const toolName = String(input.tool_name || input.tool || '');
const isChildDispatcher = toolName === 'Task' || toolName === 'Agent' || toolName === 'task' || toolName === 'agent';
if (eventName === 'postToolUse') {
  if (isChildDispatcher && konohaIsSessionEnforced({ cwd, session_id: sessionId, transcript_path: transcriptPath, client: 'cursor' })) {
    konohaAdjustChildDispatch(cwd, sessionId, -1, 'cursor');
  }
  const toolOutput = input.tool_output !== undefined
    ? input.tool_output
    : (input.tool_response !== undefined ? input.tool_response : (input.output !== undefined ? input.output : input.result));
  const postRes = konohaPostToolSanitize({ client: 'cursor', toolName, sessionId, output: toolOutput });
  if (postRes.action === 'redact') {
    const isMcpTool = /^mcp[:_]/i.test(toolName) || toolName.indexOf('/') !== -1 || input.is_mcp === true || input.tool_type === 'mcp' || Boolean(input.mcp_server);
    if (isMcpTool) {
      emit({ updated_mcp_tool_output: postRes.noticeText });
    } else {
      const shellWarn = postRes.noticeText + ' [Cursor capability warning: built-in shell output is NOT natively replaceable; session is now quarantined. Route sensitive commands/reads through Konoha MCP or vault_run.]';
      emit({ agent_message: shellWarn, user_message: shellWarn });
    }
  }
  process.exit(0);
}
const activeLatch = konohaGetSessionLeakLatch(sessionId);
if (activeLatch && (eventName === 'preToolUse' || eventName === 'beforeShellExecution' || eventName === 'beforeReadFile')) {
  const qReason = konohaBuildQuarantineBlockReason(activeLatch, sessionId);
  emit({ permission: 'deny', decision: 'deny', user_message: qReason, agent_message: qReason, reason: qReason });
  process.exit(0);
}
if (isChildDispatcher && eventName === 'preToolUse') {
  if (konohaIsSessionEnforced({ cwd, session_id: sessionId, transcript_path: transcriptPath, client: 'cursor' })) {
    konohaAdjustChildDispatch(cwd, sessionId, 1, 'cursor');
  }
  process.exit(0);
}

// Tier A always-on vault/secret perimeter + pre-model redaction refusal for non-replaceable shell output.
if (eventName === 'beforeShellExecution') {
  const tierACmd = String(input.command || (input.tool_input && (input.tool_input.command || input.tool_input.cmd)) || '');
  const tierAViolation = tierACmd ? checkAlwaysOnSecretGuardrails(tierACmd) : null;
  if (tierAViolation) {
    emit({ permission: 'deny', decision: 'deny', user_message: tierAViolation.reason, agent_message: tierAViolation.reason, reason: tierAViolation.reason });
    process.exit(0);
  }
  const preShellBlock = tierACmd ? konohaCheckNonReplaceableShellCommand(tierACmd, 'Cursor') : null;
  if (preShellBlock) {
    emit({ permission: 'deny', decision: 'deny', user_message: preShellBlock.reason, agent_message: preShellBlock.reason, reason: preShellBlock.reason });
    process.exit(0);
  }
}
if (eventName === 'beforeReadFile') {
  const tierAPath = String(input.file_path || input.path || (input.tool_input && (input.tool_input.file_path || input.tool_input.path)) || '');
  if (tierAPath && isAlwaysOnSecretFilePath(tierAPath)) {
    const reason = 'VAULT / SECRET PERIMETER BLOCKED: Direct access to protected secret or vault path is forbidden: ' + tierAPath + '. Safe alternative: use konoha vault_list / vault_run for brokered credential access.';
    emit({ permission: 'deny', user_message: reason, agent_message: reason });
    process.exit(0);
  }
}
if (eventName === 'preToolUse') {
  const tierATi = (input.tool_input && typeof input.tool_input === 'object') ? input.tool_input : {};
  const tierAShellTools = new Set(['shell', 'bash', 'run_terminal_cmd', 'runterminalcmd', 'run_command', 'runcommand', 'shell_command', 'shellcommand', 'terminal']);
  if (tierAShellTools.has(toolName.toLowerCase())) {
    const tierACmd = String(tierATi.command || tierATi.cmd || input.command || '');
    const tierAViolation = tierACmd ? checkAlwaysOnSecretGuardrails(tierACmd) : null;
    if (tierAViolation) {
      emit({ permission: 'deny', decision: 'deny', user_message: tierAViolation.reason, agent_message: tierAViolation.reason, reason: tierAViolation.reason });
      process.exit(0);
    }
    const preShellBlock = tierACmd ? konohaCheckNonReplaceableShellCommand(tierACmd, 'Cursor') : null;
    if (preShellBlock) {
      emit({ permission: 'deny', decision: 'deny', user_message: preShellBlock.reason, agent_message: preShellBlock.reason, reason: preShellBlock.reason });
      process.exit(0);
    }
  }
  const tierAPathCandidates = [
    tierATi.file_path, tierATi.filepath, tierATi.filePath, tierATi.path,
    tierATi.AbsolutePath, tierATi.TargetFile, tierATi.target_file, tierATi.file,
    tierATi.dir, tierATi.directory, tierATi.target_directory, tierATi.search_path,
    tierATi.glob_pattern, input.file_path, input.path
  ];
  for (const cand of tierAPathCandidates) {
    if (typeof cand === 'string' && cand.trim() && isAlwaysOnSecretFilePath(cand)) {
      const reason = 'VAULT / SECRET PERIMETER BLOCKED: Direct access to protected secret or vault path is forbidden: ' + cand;
      emit({ permission: 'deny', user_message: reason, agent_message: reason });
      process.exit(0);
    }
  }
}

const enforced = konohaIsSessionEnforced({
  cwd,
  session_id: sessionId,
  transcript_path: transcriptPath,
  prompt: input.prompt,
  client: 'cursor'
});
if (!enforced) {
  if (eventName === 'beforeShellExecution' || eventName === 'beforeReadFile') {
    emit({ permission: 'allow' });
  }
  process.exit(0);
}

if (eventName === 'beforeShellExecution') {
  const command = String(input.command || (input.tool_input && input.tool_input.command) || '');
  const violation = command ? checkCommandGuardrails(command, { requireRtk: true }) : null;
  if (violation) {
    emit({ permission: 'deny', user_message: violation.reason, agent_message: violation.reason });
    process.exit(0);
  }
  emit({ permission: 'allow' });
  process.exit(0);
}

if (eventName === 'beforeReadFile') {
  const filePath = String(input.file_path || input.path || '');
  if (filePath && konohaIsTrustedTaskFile(filePath)) {
    emit({ permission: 'allow' });
    process.exit(0);
  }
  const reason = 'MANDATORY RULE VIOLATION: Native file reads are forbidden inside Konoha workflows! Use konoha MCP bounded tools (read_file_head, read_file_range, find_files_clean, token_efficient_grep, code_search).';
  emit({ permission: 'deny', user_message: reason, agent_message: reason });
  process.exit(0);
}

if (eventName === 'preToolUse') {
  const ti = (input.tool_input && typeof input.tool_input === 'object') ? input.tool_input : {};
  const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'StrReplace', 'write_file', 'edit_file']);
  if (WRITE_TOOLS.has(toolName)) {
    const writeCheck = konohaEvaluateWriteGuard({
      cwd,
      sessionId,
      client: 'cursor',
      transcriptPath,
      agentId: input.agent_id,
      agentType: input.agent_type,
      subagentType: input.subagent_type,
      targetPath: String(ti.file_path || ti.path || '')
    });
    if (writeCheck && writeCheck.block) {
      emit({ permission: 'deny', user_message: writeCheck.reason, agent_message: writeCheck.reason });
      process.exit(0);
    }
  }
}
`;
}
