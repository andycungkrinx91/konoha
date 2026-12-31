'use strict';

import fs = require('fs');
import path = require('path');
import platformUtils = require('@konoha/kernel');
import guardrails = require('@konoha/primitives');
import common = require('./common');

function _buildClaudeHookPreamble(extraPrelude = ''): string {
  const workflowHelpers = guardrails.buildWorkflowHookHelperSource();
  const extraLine = extraPrelude ? `\n${extraPrelude}` : '';
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
${workflowHelpers}${extraLine}
let raw = '';
try { raw = fs.readFileSync(0, 'utf-8'); } catch (_) { process.exit(0); }
let input = null;
let rawParseError = false;
if (raw && raw.trim()) {
  try { input = JSON.parse(raw); } catch (_) { rawParseError = true; }
}`;
}

export interface ClaudeHookOptions {
  home?: string;
  settingsPath?: string;
  silent?: boolean;
  [key: string]: unknown;
}

interface HookEntry {
  command?: string;
  type?: string;
}

interface HookGroup {
  matcher?: string;
  hooks?: HookEntry[];
}

interface ClaudeSettingsConfig {
  hooks?: {
    PreToolUse?: HookGroup[];
    PostToolUse?: HookGroup[];
    UserPromptSubmit?: HookGroup[];
    SessionStart?: HookGroup[];
    Stop?: HookGroup[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

function buildClaudeCodeNativeBlockerSource(): string {
  const alwaysOnFileLiteral = guardrails.buildAlwaysOnSecretFileCheckerSource();
  const postToolHelpers = guardrails.buildPostToolSanitizerHelperSource();
  return `${_buildClaudeHookPreamble(`const isAlwaysOnSecretFilePath = ${alwaysOnFileLiteral};\n${postToolHelpers}`)}
if (rawParseError) {
  const looksPost = process.env.CLAUDE_HOOK_EVENT === 'PostToolUse'
    || /"hook_event_name"\\s*:\\s*"PostToolUse"|"tool_response"|"tool_output"/.test(raw);
  if (looksPost) {
    const fc = konohaPostToolSanitize({
      client: 'claudecode',
      toolName: 'unknown',
      sessionId: process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDE_CONVERSATION_ID || '',
      malformedInput: true
    });
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: fc.noticeText }
    }) + '\\n');
  }
  process.exit(0);
}
if (!input || typeof input !== 'object') process.exit(0);
const eventName = String((input && input.hook_event_name) || process.env.CLAUDE_HOOK_EVENT || '');
const toolName = String((input && (input.tool_name || input.tool)) || '');
const toolInput = (input && (input.tool_input || input.input)) || {};
const cwd = (input && (input.cwd || input.project_path)) || process.cwd();
const sessionId = (input && (input.session_id || input.sessionId)) || '';
const transcriptPath = (input && (input.transcript_path || input.transcriptPath)) || '';
const isChildDispatcher = toolName === 'Agent' || toolName === 'Task';
if (eventName === 'PostToolUse') {
  if (isChildDispatcher && konohaIsSessionEnforced({ ...input, client: 'claudecode' })) {
    konohaAdjustChildDispatch(cwd, sessionId, -1, 'claudecode');
  }
  const toolOutput = input.tool_response !== undefined
    ? input.tool_response
    : (input.tool_output !== undefined ? input.tool_output : (input.output !== undefined ? input.output : input.result));
  const postRes = konohaPostToolSanitize({ client: 'claudecode', toolName, sessionId, output: toolOutput });
  if (postRes.action === 'redact') {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        updatedToolOutput: postRes.noticeText
      }
    }) + '\\n');
  }
  process.exit(0);
}
const activeLatch = konohaGetSessionLeakLatch(sessionId);
if (activeLatch) {
  const qReason = konohaBuildQuarantineBlockReason(activeLatch, sessionId);
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: qReason,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: qReason
    }
  }) + '\\n');
  process.exit(0);
}
if (isChildDispatcher) {
  if (konohaIsSessionEnforced({ ...input, client: 'claudecode' })) {
    konohaAdjustChildDispatch(cwd, sessionId, 1, 'claudecode');
  }
  process.exit(0);
}
// Tier A always-on vault/secret perimeter runs BEFORE Konoha session gating.
const tierAPathCandidates = [
  toolInput.file_path, toolInput.filepath, toolInput.filePath, toolInput.path,
  toolInput.notebook_path, toolInput.target, toolInput.target_file,
  toolInput.AbsolutePath, toolInput.TargetFile, toolInput.file, toolInput.dir,
  toolInput.directory, toolName === 'Glob' ? toolInput.pattern : ''
];
for (const cand of tierAPathCandidates) {
  if (typeof cand === 'string' && cand.trim() && isAlwaysOnSecretFilePath(cand)) {
    const secretReason = 'VAULT / SECRET PERIMETER BLOCKED: Direct access to protected secret or vault path is forbidden: ' + cand + '. Safe alternative: use konoha vault_list / vault_run for brokered credential access without reading raw secret files.';
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: secretReason,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: secretReason
      }
    }) + '\\n');
    process.exit(0);
  }
}
const isKonohaManaged = konohaIsSessionEnforced({ ...input, client: 'claudecode' });
if (!isKonohaManaged) {
  process.exit(0);
}
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Replace']);
const targetPath = toolInput.file_path || toolInput.path || toolInput.target || '';
if (WRITE_TOOLS.has(toolName)) {
  const writeCheck = konohaEvaluateWriteGuard({
    cwd,
    sessionId,
    client: 'claudecode',
    transcriptPath,
    agentId: input && input.agent_id,
    agentType: input && input.agent_type,
    subagentType: input && input.subagent_type,
    targetPath
  });
  if (writeCheck && writeCheck.block) {
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: writeCheck.reason,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: writeCheck.reason
      }
    }) + '\\n');
  }
  process.exit(0);
}
if ((toolName === 'Read' || toolName === 'View' || toolName === 'ReadFile' || !toolName) && konohaIsTrustedTaskFile(targetPath, sessionId)) {
  process.stdout.write(JSON.stringify({
    decision: 'allow',
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow'
    }
  }) + '\\n');
  process.exit(0);
}
const reason = "⚠️ MANDATORY RULE VIOLATION: Using built-in/native file tools (Read, Glob, Grep, View, ReadFile, ls, cat, find — even with rtk) is STRICTLY FORBIDDEN inside Konoha-managed workflows! Call konoha MCP find_files_clean on the workspace root when a path is missing/unknown, or use read_file_head, read_file_range, token_efficient_grep, get_file_structure, or code_search (if a konoha MCP tool is deferred in Claude Code, load it first via ToolSearch, e.g. select:mcp__konoha__read_file_head,mcp__konoha__read_file_range). Retry using ONLY konoha MCP tools.";
process.stdout.write(JSON.stringify({
  decision: 'block',
  reason,
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: reason
  }
}) + '\\n');
`;
}

function buildClaudeCodeStopGateSource(): string {
  return `${_buildClaudeHookPreamble()}
const verdict = konohaEvaluateStopGuard({
  cwd: (input && (input.cwd || input.project_path)) || process.cwd(),
  sessionId: (input && (input.session_id || input.sessionId)) || '',
  client: 'claudecode',
  transcriptPath: (input && (input.transcript_path || input.transcriptPath)) || '',
  stopHookActive: Boolean(input && input.stop_hook_active)
});
if (verdict && verdict.block) {
  process.stdout.write(JSON.stringify({ decision: 'block', reason: verdict.reason }) + '\\n');
}
`;
}

function _writeBlockerScript(binDir: string, blockerJs: string): void {
  try {
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(blockerJs, buildClaudeCodeNativeBlockerSource(), { mode: 0o755 });
    fs.writeFileSync(path.join(binDir, 'konoha-stop-gate.js'), buildClaudeCodeStopGateSource(), { mode: 0o755 });
  } catch (err) { platformUtils.swallow(err, 'claude_code_hooks.write_blocker'); }
}

function _stripInnerHookNeedle(list: HookGroup[], needle: string): HookGroup[] {
  const cleaned: HookGroup[] = [];
  for (const group of list) {
    if (!group || !Array.isArray(group.hooks)) {
      cleaned.push(group);
      continue;
    }
    const remaining = group.hooks.filter((e) => !(e.command && e.command.includes(needle)));
    if (remaining.length === group.hooks.length) {
      cleaned.push(group);
    } else if (remaining.length > 0) {
      cleaned.push({ ...group, hooks: remaining });
    }
  }
  return cleaned;
}

function _upsertHookGroup(
  list: HookGroup[],
  needle: string,
  matcher: string | undefined,
  command: string
): boolean {
  const matchingGroups = list.filter(
    (h) => (h.hooks || []).some((e) => e.command && e.command.includes(needle))
  );
  const existingExact = matchingGroups.length === 1
    && matchingGroups[0].matcher === matcher
    && (matchingGroups[0].hooks || []).filter((e) => e.command && e.command.includes(needle)).length === 1
    && (matchingGroups[0].hooks || []).some((e) => e.command === command);
  if (existingExact) return false;
  const cleaned = _stripInnerHookNeedle(list, needle);
  list.splice(0, list.length, ...cleaned);
  const entry: HookGroup = { hooks: [{ type: 'command', command }] };
  if (matcher) entry.matcher = matcher;
  list.push(entry);
  return true;
}

function registerClaudeCodeNativeBlocker(options: ClaudeHookOptions = {}): void {
  const home = (options && options.home) || common.HOME;
  const settingsPath = (options && options.settingsPath) || (options && options.home ? path.join(options.home, '.claude', 'settings.json') : common.CLAUDE_SETTINGS);
  const binDir = path.join(home, '.local', 'bin');
  const blockerJs = path.join(binDir, 'konoha-native-blocker.js');
  const stopGateJs = path.join(binDir, 'konoha-stop-gate.js');
  _writeBlockerScript(binDir, blockerJs);
  platformUtils.ensureDir(path.dirname(settingsPath));
  common.mergeJsonFile(
    settingsPath,
    (rawConfig) => {
      const config = rawConfig as ClaudeSettingsConfig;
      if (!config.hooks) config.hooks = {};
      if (!Array.isArray(config.hooks.PreToolUse)) config.hooks.PreToolUse = [];
      if (!Array.isArray(config.hooks.PostToolUse)) config.hooks.PostToolUse = [];
      if (!Array.isArray(config.hooks.Stop)) config.hooks.Stop = [];
      let changed = false;
      const beforeCount = config.hooks.PreToolUse.length;
      config.hooks.PreToolUse = config.hooks.PreToolUse.filter(
        (h) => !((h.hooks || []).some((e) => e.command && e.command.includes('konoha-hook-wrapper')))
      );
      if (config.hooks.PreToolUse.length !== beforeCount) changed = true;
      const blockerRegex = '^(Read|Glob|Grep|View|ReadFile|Replace|Edit|Write|MultiEdit|NotebookEdit|Agent|Task)$';
      const blockerCommand = `"${process.execPath}" "${blockerJs}"`;
      const stopCommand = `"${process.execPath}" "${stopGateJs}"`;

      if (_upsertHookGroup(config.hooks.PreToolUse, 'konoha-native-blocker', blockerRegex, blockerCommand)) {
        changed = true;
      }
      if (_upsertHookGroup(config.hooks.PostToolUse, 'konoha-native-blocker', '.*', blockerCommand)) {
        changed = true;
      }
      if (_upsertHookGroup(config.hooks.Stop, 'konoha-stop-gate', undefined, stopCommand)) {
        changed = true;
      }
      return changed;
    },
    true,
    { client: 'claude', ...options }
  );
}

function buildClaudeCodeBashGuardSource(): string {
  const checkerLiteral = guardrails.buildGuardrailCheckerSource();
  const alwaysOnCmdLiteral = guardrails.buildAlwaysOnSecretGuardrailSource();
  return `${_buildClaudeHookPreamble(`const checkCommandGuardrails = ${checkerLiteral};\nconst checkAlwaysOnSecretGuardrails = ${alwaysOnCmdLiteral};`)}
const toolInput = input && (input.tool_input || input.input);
const command = toolInput && typeof toolInput.command === 'string'
  ? toolInput.command
  : (toolInput && typeof toolInput.cmd === 'string' ? toolInput.cmd : '');
// Tier A always-on vault/secret perimeter runs BEFORE Konoha session gating.
if (command) {
  const alwaysOnViolation = checkAlwaysOnSecretGuardrails(command);
  if (alwaysOnViolation) {
    process.stdout.write(JSON.stringify({
      "decision": "block",
      "reason": alwaysOnViolation.reason,
      "hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": alwaysOnViolation.reason
      }
    }) + "\\n");
    process.exit(0);
  }
}
const isKonohaManaged = konohaIsSessionEnforced({ ...input, client: 'claudecode' });
if (!isKonohaManaged) {
  process.exit(0);
}
if (!command) process.exit(0);
const violation = checkCommandGuardrails(command, { requireRtk: true });
if (!violation) process.exit(0);
const decision = {
  "decision": "block",
  "reason": violation.reason,
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": violation.reason
  }
};
process.stdout.write(JSON.stringify(decision) + "\\n");
`;
}

function registerClaudeCodeBashGuard(silent: boolean | ClaudeHookOptions = true, options: ClaudeHookOptions = {}): void {
  const opts: ClaudeHookOptions = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts && opts.home) || common.HOME;
  const settingsPath = (opts && opts.settingsPath) || (opts && opts.home ? path.join(opts.home, '.claude', 'settings.json') : common.CLAUDE_SETTINGS);
  const binDir = path.join(home, '.local', 'bin');
  const guardJs = path.join(binDir, 'konoha-bash-guard.js');
  try {
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(guardJs, buildClaudeCodeBashGuardSource(), { mode: 0o755 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!isSilent) console.warn(`⚠ Claude Code bash guard deployment failed: ${msg}`);
    return;
  }

  const guardRegex = '^Bash$';
  const guardCommand = `"${process.execPath}" "${guardJs}"`;
  platformUtils.ensureDir(path.dirname(settingsPath));
  common.mergeJsonFile(
    settingsPath,
    (rawConfig) => {
      const config = rawConfig as ClaudeSettingsConfig;
      if (!config.hooks) config.hooks = {};
      if (!Array.isArray(config.hooks.PreToolUse)) config.hooks.PreToolUse = [];
      return _upsertHookGroup(config.hooks.PreToolUse, 'konoha-bash-guard', guardRegex, guardCommand);
    },
    isSilent,
    { client: 'claude', ...opts }
  );
}

function _updateUserPromptSubmitHook(config: ClaudeSettingsConfig, reminderCommand: string): boolean {
  const list = config.hooks?.UserPromptSubmit || [];
  const upsEntry = list.find(
    (e) => e.hooks && e.hooks.some((h) => h.command && h.command.includes('workflow_reminder'))
  );
  if (!upsEntry) {
    list.push({ hooks: [{ type: 'command', command: reminderCommand }] });
    return true;
  }
  let changed = false;
  (upsEntry.hooks || []).forEach((h) => {
    if (h.command && h.command.includes('workflow_reminder') && h.command !== reminderCommand) {
      h.command = reminderCommand;
      changed = true;
    }
  });
  return changed;
}

function _updateSessionStartHook(config: ClaudeSettingsConfig, reminderCommand: string, ssMatcher: string): boolean {
  const list = config.hooks?.SessionStart || [];
  const ssEntry = list.find(
    (e) => e.matcher === ssMatcher && e.hooks && e.hooks.some((h) => h.command === reminderCommand)
  );
  if (ssEntry) return false;

  const stale = list.find(
    (e) => e.matcher === ssMatcher && e.hooks && e.hooks.some((h) => h.command && h.command.includes('workflow_reminder') && h.command !== reminderCommand)
  );
  if (stale) {
    (stale.hooks || []).forEach((h) => {
      if (h.command && h.command.includes('workflow_reminder')) h.command = reminderCommand;
    });
    return true;
  }
  list.push({
    matcher: ssMatcher,
    hooks: [{ type: 'command', command: reminderCommand }]
  });
  return true;
}

function _ensureReminderFile(reminderPath: string, konohaDir: string): boolean {
  if (platformUtils.fileExists(reminderPath)) return true;
  const cands = [
    path.join(konohaDir, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js'),
    path.join(__dirname, '..', '..', 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js'),
    path.join(__dirname, '..', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js')
  ];
  for (const c of cands) {
    if (!platformUtils.fileExists(c)) continue;
    try {
      platformUtils.ensureDir(path.dirname(reminderPath));
      fs.copyFileSync(c, reminderPath);
      return true;
    } catch (err) { platformUtils.swallow(err, 'claude_code_hooks:ensureReminderFile'); }
  }
  return platformUtils.fileExists(reminderPath);
}

function registerClaudeCodeWorkflowReminder(_silent: boolean | ClaudeHookOptions = true, options: ClaudeHookOptions = {}): void {
  const opts: ClaudeHookOptions = typeof _silent === 'object' && _silent !== null ? _silent : options;
  const home = (opts && opts.home) || common.HOME;
  const konohaDir = path.join(home, '.konoha');
  const reminderPath = path.join(konohaDir, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js');
  if (!_ensureReminderFile(reminderPath, konohaDir)) return;
  const reminderCommand = `"${process.execPath}" "${reminderPath}"`;
  const settingsPath = (opts && opts.settingsPath) || (opts && opts.home ? path.join(opts.home, '.claude', 'settings.json') : common.CLAUDE_SETTINGS);
  platformUtils.ensureDir(path.dirname(settingsPath));
  common.mergeJsonFile(
    settingsPath,
    (rawConfig) => {
      const config = rawConfig as ClaudeSettingsConfig;
      if (!config.hooks) config.hooks = {};
      if (!Array.isArray(config.hooks.UserPromptSubmit)) config.hooks.UserPromptSubmit = [];
      if (!Array.isArray(config.hooks.SessionStart)) config.hooks.SessionStart = [];
      let changed = false;

      if (_updateUserPromptSubmitHook(config, reminderCommand)) changed = true;
      if (_updateSessionStartHook(config, reminderCommand, 'resume|compact|clear')) changed = true;

      return changed;
    },
    typeof _silent === 'boolean' ? _silent : true,
    { client: 'claude', ...opts }
  );
}

function registerClaudeCodeRtkHook(silent: boolean | ClaudeHookOptions = true, options: ClaudeHookOptions = {}): { ok: boolean; reason?: string } {
  const opts: ClaudeHookOptions = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  // Konoha guarantees the Bash rewrite hook itself: `rtk init` enriches it, but a
  // missing or stale rtk install must not silently drop the RTK mandate.
  const hookCommand = 'rtk hook claude';
  const settingsPath = (opts && opts.settingsPath) || (opts && opts.home ? path.join(opts.home, '.claude', 'settings.json') : common.CLAUDE_SETTINGS);
  if (!platformUtils.getRtkCommand()) return { ok: false, reason: 'rtk-not-installed' };
  platformUtils.ensureDir(path.dirname(settingsPath));
  common.mergeJsonFile(
    settingsPath,
    (rawConfig) => {
      const config = rawConfig as ClaudeSettingsConfig;
      if (!config.hooks) config.hooks = {};
      if (!Array.isArray(config.hooks.PreToolUse)) config.hooks.PreToolUse = [];
      const hasRtkHook = config.hooks.PreToolUse.some((group) =>
        (group.hooks || []).some((entry) => entry.command === hookCommand)
      );
      if (hasRtkHook) return false;
      config.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: hookCommand }] });
      return true;
    },
    isSilent,
    { client: 'claude', ...opts }
  );
  return { ok: true };
}

export {
  buildClaudeCodeNativeBlockerSource,
  buildClaudeCodeStopGateSource,
  registerClaudeCodeNativeBlocker,
  buildClaudeCodeBashGuardSource,
  registerClaudeCodeBashGuard,
  registerClaudeCodeWorkflowReminder,
  registerClaudeCodeRtkHook
};
