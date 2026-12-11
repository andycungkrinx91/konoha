'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildGuardrailCheckerSource, buildWorkflowHookHelperSource } from '@konoha/primitives';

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
  const workflowHelpers = buildWorkflowHookHelperSource();
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
${workflowHelpers}
const checkCommandGuardrails = ${checkerLiteral};

let raw = '';
try { raw = fs.readFileSync(0, 'utf-8'); } catch (_) { process.exit(0); }
let input = null;
try { input = JSON.parse(raw); } catch (_) { process.exit(0); }
if (!input || typeof input !== 'object') process.exit(0);

const eventName = String(input.hook_event_name || input.event || process.env.CURSOR_HOOK_EVENT || '');
const workspaceRoots = Array.isArray(input.workspace_roots) ? input.workspace_roots : [];
const cwd = String(input.cwd || input.project_path || workspaceRoots[0] || process.cwd());
const sessionId = String(input.conversation_id || input.session_id || input.sessionId || '');
const transcriptPath = String(input.transcript_path || input.transcriptPath || '');

function emit(payload) {
  process.stdout.write(JSON.stringify(payload) + '\\n');
}

if (eventName === 'beforeSubmitPrompt') {
  const promptText = String(input.prompt || input.user_prompt || input.message || '');
  if (konohaIsSlashInvocation(promptText) || konohaIsSessionEnforced({ cwd, session_id: sessionId, transcript_path: transcriptPath, prompt: promptText, client: 'cursor' })) {
    const isExplicit = /^\\s*(?:\\/konoha|@konoha|Run the Konoha workflow for:)/i.test(promptText);
    konohaMarkSessionActive(cwd, sessionId, 'cursor', isExplicit);
    emit({ continue: true, additional_context: KONOHA_LIVE_WORKFLOW_REMINDER });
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
if (isChildDispatcher && (eventName === 'preToolUse' || eventName === 'postToolUse')) {
  if (konohaIsSessionEnforced({ cwd, session_id: sessionId, transcript_path: transcriptPath, client: 'cursor' })) {
    konohaAdjustChildDispatch(cwd, sessionId, eventName === 'postToolUse' ? -1 : 1, 'cursor');
  }
  process.exit(0);
}
if (eventName === 'postToolUse') process.exit(0);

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
