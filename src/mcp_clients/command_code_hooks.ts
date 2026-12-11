'use strict';

import guardrails = require('@konoha/primitives');

export function buildCommandCodeBlockerSource(): string {
  const checkerLiteral = guardrails.buildGuardrailCheckerSource();
  const workflowHelpers = guardrails.buildWorkflowHookHelperSource();
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
${workflowHelpers}
const checkCommandGuardrails = ${checkerLiteral};
let raw = '';
try { raw = fs.readFileSync(0, 'utf-8'); } catch (e) { process.exit(0); }
let input = null;
try { input = JSON.parse(raw); } catch (e) { process.exit(0); }
const eventName = String((input && input.hook_event_name) || process.env.COMMANDCODE_HOOK_EVENT || '');
const cwd = (input && (input.cwd || input.project_path)) || process.env.COMMANDCODE_PROJECT_DIR || process.cwd();
const sessionId = (input && (input.session_id || input.sessionId)) || process.env.COMMANDCODE_SESSION_ID || '';
const transcriptPath = (input && (input.transcript_path || input.transcriptPath)) || '';
if (eventName === 'Stop') {
  const verdict = konohaEvaluateStopGuard({
    cwd, sessionId, client: 'commandcode', transcriptPath, stopHookActive: Boolean(input && input.stop_hook_active)
  });
  if (verdict && verdict.block) {
    process.stdout.write(JSON.stringify({ decision: 'block', reason: verdict.reason }) + '\\n');
  }
  process.exit(0);
}
const toolName = String((input && (input.tool_name || input.tool_display_name)) || '');
if (toolName === 'Task' || toolName === 'Agent' || toolName === 'task' || toolName === 'agent') {
  if (konohaIsSessionEnforced({ ...input, client: 'commandcode' })) {
    konohaAdjustChildDispatch(cwd, sessionId, eventName === 'PostToolUse' ? -1 : 1, 'commandcode');
  }
  process.exit(0);
}
if (eventName === 'PostToolUse' || !konohaIsSessionEnforced({ ...input, client: 'commandcode' })) {
  process.exit(0);
}
const ti = (input && (input.tool_input || input.input)) || {};
const WRITE_TOOLS = ['write_file', 'edit_file', 'Write', 'Edit', 'MultiEdit', 'WRITE', 'EDIT'];
if (WRITE_TOOLS.indexOf(toolName) !== -1) {
  const writeCheck = konohaEvaluateWriteGuard({
    cwd, sessionId, client: 'commandcode', transcriptPath,
    agentId: input && input.agent_id,
    agentType: input && input.agent_type,
    subagentType: input && input.subagent_type,
    targetPath: ti.file_path || ti.path || input.path || ''
  });
  if (writeCheck && writeCheck.block) {
    process.stdout.write(JSON.stringify({
      suppressOutput: false,
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: writeCheck.reason }
    }) + '\\n');
  }
  process.exit(0);
}
const NATIVE_READ_TOOLS = ['read_file', 'READ', 'Read', 'View', 'ReadFile'];
const NATIVE_DISCOVERY_TOOLS = ['Glob', 'Grep', 'list_dir', 'find_files', 'find_by_name', 'read_directory', 'grep', 'glob', 'ls', 'find', 'search'];
if (NATIVE_READ_TOOLS.indexOf(toolName) !== -1 || NATIVE_DISCOVERY_TOOLS.indexOf(toolName) !== -1) {
  const targetPath = ti.absolute_path || ti.path || ti.file_path || input.path || '';
  if (NATIVE_READ_TOOLS.indexOf(toolName) !== -1 && konohaIsTrustedTaskFile(targetPath)) {
    process.stdout.write(JSON.stringify({
      suppressOutput: false,
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' }
    }) + '\\n');
    process.exit(0);
  }
  const reason = "⚠️ MANDATORY RULE VIOLATION: Using built-in/native file tools (read_file, Read, Glob, Grep, list_dir, cat, find — even with rtk) is STRICTLY FORBIDDEN inside Konoha-managed workflows! Call konoha MCP find_files_clean on the workspace root when a path is missing/unknown, or use read_file_head, read_file_range, file_info, get_file_structure, token_efficient_grep, or code_* tools! Retry using ONLY konoha MCP tools.";
  process.stdout.write(JSON.stringify({
    suppressOutput: false,
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason }
  }) + '\\n');
  process.exit(0);
}
const SHELL_TOOL_NAMES = ['shell_command', 'ShellCommand', 'bash', 'Bash', 'shell', 'Shell', 'SHELL'];
if (SHELL_TOOL_NAMES.indexOf(toolName) !== -1) {
  const command = [ti.command, ti.cmd, input.command, input.cmd]
    .find(function (v) { return typeof v === 'string' && v.length > 0; }) || '';
  if (command) {
    const violation = checkCommandGuardrails(command, { requireRtk: true });
    if (violation) {
      process.stdout.write(JSON.stringify({
        suppressOutput: false,
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: violation.reason }
      }) + '\\n');
    }
  }
}
`;
}
