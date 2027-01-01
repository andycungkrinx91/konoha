'use strict';

import guardrails = require('@konoha/primitives');

export function buildCommandCodeBlockerSource(): string {
  const checkerLiteral = guardrails.buildGuardrailCheckerSource();
  const alwaysOnCmdLiteral = guardrails.buildAlwaysOnSecretGuardrailSource();
  const alwaysOnFileLiteral = guardrails.buildAlwaysOnSecretFileCheckerSource();
  const workflowHelpers = guardrails.buildWorkflowHookHelperSource();
  const postToolHelpers = guardrails.buildPostToolSanitizerHelperSource();
  const nonReplaceableShellGuard = guardrails.buildNonReplaceableShellGuardSource();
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
let raw = '';
try { raw = fs.readFileSync(0, 'utf-8'); } catch (e) { process.exit(0); }
let input = null;
let rawParseError = false;
if (raw && raw.trim()) {
  try { input = JSON.parse(raw); } catch (e) { rawParseError = true; }
}
if (rawParseError) {
  const looksPost = process.env.COMMANDCODE_HOOK_EVENT === 'PostToolUse'
    || /"hook_event_name"\\s*:\\s*"PostToolUse"|"tool_response"|"tool_output"/.test(raw);
  if (looksPost) {
    const fc = konohaPostToolSanitize({ client: 'commandcode', toolName: 'unknown', sessionId: process.env.COMMANDCODE_SESSION_ID || '', malformedInput: true });
    const advisory = fc.noticeText + ' [Command Code advisory: PostToolUse cannot rewrite raw shell output in place; session is quarantined. Use Konoha MCP or vault_run for sensitive reads.]';
    process.stdout.write(JSON.stringify({
      suppressOutput: false,
      systemMessage: advisory,
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: advisory }
    }) + '\\n');
  }
  process.exit(0);
}
if (!input || typeof input !== 'object') process.exit(0);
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
const isChildDispatcher = toolName === 'Task' || toolName === 'Agent' || toolName === 'task' || toolName === 'agent';
if (eventName === 'PostToolUse') {
  if (isChildDispatcher && konohaIsSessionEnforced({ ...input, client: 'commandcode' })) {
    konohaAdjustChildDispatch(cwd, sessionId, -1, 'commandcode');
  }
  const toolOutput = input.tool_response !== undefined
    ? input.tool_response
    : (input.tool_output !== undefined ? input.tool_output : (input.output !== undefined ? input.output : input.result));
  const postRes = konohaPostToolSanitize({ client: 'commandcode', toolName, sessionId, output: toolOutput });
  if (postRes.action === 'redact') {
    const advisory = postRes.noticeText + ' [Command Code advisory: PostToolUse cannot rewrite raw shell output in place; session is quarantined. Route sensitive commands/reads via Konoha MCP tools or vault_run.]';
    process.stdout.write(JSON.stringify({
      suppressOutput: false,
      systemMessage: advisory,
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: advisory }
    }) + '\\n');
  }
  process.exit(0);
}
const activeLatch = konohaGetSessionLeakLatch(sessionId);
if (activeLatch) {
  const qReason = konohaBuildQuarantineBlockReason(activeLatch, sessionId);
  process.stdout.write(JSON.stringify({
    suppressOutput: false,
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: qReason }
  }) + '\\n');
  process.exit(0);
}
if (isChildDispatcher) {
  if (konohaIsSessionEnforced({ ...input, client: 'commandcode' })) {
    konohaAdjustChildDispatch(cwd, sessionId, 1, 'commandcode');
  }
  process.exit(0);
}
const ti = (input && (input.tool_input || input.input)) || {};
const SHELL_TOOL_NAMES = ['shell_command', 'shellcommand', 'bash', 'shell', 'run_command', 'runcommand'];
// Tier A always-on vault/secret perimeter runs BEFORE Konoha session gating.
if (SHELL_TOOL_NAMES.indexOf(toolName.toLowerCase()) !== -1) {
  const tierACmd = [ti.command, ti.cmd, input.command, input.cmd]
    .find(function (v) { return typeof v === 'string' && v.length > 0; }) || '';
  if (tierACmd) {
    const tierAViolation = checkAlwaysOnSecretGuardrails(tierACmd);
    if (tierAViolation) {
      process.stdout.write(JSON.stringify({
        suppressOutput: false,
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: tierAViolation.reason }
      }) + '\\n');
      process.exit(0);
    }
    const preShellBlock = konohaCheckNonReplaceableShellCommand(tierACmd, 'Command Code');
    if (preShellBlock) {
      process.stdout.write(JSON.stringify({
        suppressOutput: false,
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: preShellBlock.reason }
      }) + '\\n');
      process.exit(0);
    }
  }
}
const tierAPathCandidates = [
  ti.absolute_path, ti.AbsolutePath, ti.path, ti.file_path, ti.filepath, ti.filePath,
  ti.TargetFile, ti.target_file, ti.file, ti.dir, ti.directory, input.path, input.file_path
];
for (var tpi = 0; tpi < tierAPathCandidates.length; tpi++) {
  var tierAPath = tierAPathCandidates[tpi];
  if (typeof tierAPath === 'string' && tierAPath.trim() && isAlwaysOnSecretFilePath(tierAPath)) {
    var secretReason = 'VAULT / SECRET PERIMETER BLOCKED: Direct access to protected secret or vault path is forbidden: ' + tierAPath + '. Safe alternative: use konoha vault_list / vault_run for brokered credential access.';
    process.stdout.write(JSON.stringify({
      suppressOutput: false,
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: secretReason }
    }) + '\\n');
    process.exit(0);
  }
}
if (!konohaIsSessionEnforced({ ...input, client: 'commandcode' })) {
  process.exit(0);
}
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
  if (NATIVE_READ_TOOLS.indexOf(toolName) !== -1 && konohaIsTrustedTaskFile(targetPath, sessionId)) {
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
if (SHELL_TOOL_NAMES.indexOf(toolName.toLowerCase()) !== -1) {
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
