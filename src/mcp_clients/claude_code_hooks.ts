'use strict';

import fs = require('fs');
import path = require('path');
import platformUtils = require('@konoha/kernel');
import guardrails = require('@konoha/primitives');
import common = require('./common');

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
    UserPromptSubmit?: HookGroup[];
    SessionStart?: HookGroup[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

function _writeBlockerScript(binDir: string, blockerJs: string): void {
  try {
    fs.mkdirSync(binDir, { recursive: true });
    const payload = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
const TRUSTED_KONOHA_TASK_FILE_RE = /(?:^|\\/)(?:\\.konoha\\/tmp|konoha-tmp)\\/([a-zA-Z0-9_-]{1,32})\\/([a-zA-Z0-9._-]{1,64})\\/([a-zA-Z0-9._-]{1,96})\\/scratch\\/tasks\\/([a-zA-Z0-9._-]{1,96})\\/(walkthrough_todos\\.json|status\\.json|walkthrough\\.md|compact_checkpoint\\.json|plan\\.md|final_report\\.md)$/;
function isTrustedKonohaTaskReadPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\\0')) return false;
  const trimmed = rawPath.trim().replace(/^file:\\/\\//i, '');
  if (!trimmed || /(?:^|[\\\\/])\\.\\.(?:[\\\\/]|$)/.test(trimmed)) return false;
  let expanded = trimmed;
  if (expanded.startsWith('~/') || expanded.startsWith('~\\\\')) {
    expanded = path.join(process.env.HOME || os.homedir(), expanded.slice(2));
  }
  const normFwd = path.resolve(expanded).replace(/\\\\/g, '/');
  if (!TRUSTED_KONOHA_TASK_FILE_RE.test(normFwd)) return false;
  try {
    if (fs.existsSync(expanded)) {
      if (fs.lstatSync(expanded).isSymbolicLink()) return false;
      if (!TRUSTED_KONOHA_TASK_FILE_RE.test(fs.realpathSync(expanded).replace(/\\\\/g, '/'))) return false;
    }
  } catch (_) { return false; }
  return true;
}
let raw = '';
try { raw = fs.readFileSync(0, 'utf-8'); } catch (_) { process.exit(0); }
let input = null;
try { input = JSON.parse(raw); } catch (_) { process.exit(0); }
const isKonohaManaged = process.env.KONOHA_MANAGED_CONTEXT === '1' ||
  Boolean(process.env.KONOHA_TASK_ID) ||
  Boolean(input && input.konoha_managed);
if (!isKonohaManaged) {
  process.exit(0);
}
const toolName = input && (input.tool_name || input.tool || '');
const toolInput = (input && (input.tool_input || input.input)) || {};
const targetPath = toolInput.file_path || toolInput.path || toolInput.target || '';
if ((toolName === 'Read' || toolName === 'View' || toolName === 'ReadFile' || !toolName) && isTrustedKonohaTaskReadPath(targetPath)) {
  process.stdout.write(JSON.stringify({
    decision: 'allow',
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow'
    }
  }) + "\\n");
  process.exit(0);
}
const reason = "⚠️ MANDATORY RULE VIOLATION: Using built-in/native file tools (Read, Glob, Grep, View, ReadFile, ls, cat, find — even with rtk) is STRICTLY FORBIDDEN inside Konoha-managed workflows! Call konoha MCP find_files_clean on the workspace root when a path is missing/unknown, or use read_file_head, read_file_range, token_efficient_grep, get_file_structure, or code_search. Retry using ONLY konoha MCP tools.";
const decision = {
  "decision": "block",
  "reason": reason,
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": reason
  }
};
process.stdout.write(JSON.stringify(decision) + "\\n");
`;
    fs.writeFileSync(blockerJs, payload, { mode: 0o755 });
  } catch (err) { platformUtils.swallow(err, 'claude_code_hooks.write_blocker'); }
}

function _matchBlockerHook(hook: HookGroup, blockerRegex: string): HookEntry | null {
  if (hook.matcher !== blockerRegex) return null;
  const firstHook = hook.hooks && hook.hooks[0];
  if (firstHook && firstHook.command && firstHook.command.includes('konoha-native-blocker')) {
    return firstHook;
  }
  return null;
}

function _updateBlockerHook(
  config: ClaudeSettingsConfig,
  blockerRegex: string,
  blockerCommand: string
): { found: boolean; changed: boolean } {
  const preToolUse = config.hooks?.PreToolUse || [];
  for (const hook of preToolUse) {
    const targetHook = _matchBlockerHook(hook, blockerRegex);
    if (targetHook) {
      const changed = targetHook.command !== blockerCommand;
      targetHook.command = blockerCommand;
      return { found: true, changed };
    }
  }
  return { found: false, changed: false };
}

function registerClaudeCodeNativeBlocker(options: ClaudeHookOptions = {}): void {
  const home = (options && options.home) || common.HOME;
  const settingsPath = (options && options.settingsPath) || (options && options.home ? path.join(options.home, '.claude', 'settings.json') : common.CLAUDE_SETTINGS);
  const binDir = path.join(home, '.local', 'bin');
  const blockerJs = path.join(binDir, 'konoha-native-blocker.js');
  _writeBlockerScript(binDir, blockerJs);
  platformUtils.ensureDir(path.dirname(settingsPath));
  common.mergeJsonFile(
    settingsPath,
    (rawConfig) => {
      const config = rawConfig as ClaudeSettingsConfig;
      if (!config.hooks) config.hooks = {};
      if (!config.hooks.PreToolUse) config.hooks.PreToolUse = [];
      let changed = false;
      const beforeCount = config.hooks.PreToolUse.length;
      config.hooks.PreToolUse = config.hooks.PreToolUse.filter(
        (h) => !((h.hooks || []).some((e) => e.command && e.command.includes('konoha-hook-wrapper')))
      );
      if (config.hooks.PreToolUse.length !== beforeCount) changed = true;
      const blockerRegex = '^(Read|Glob|Grep|View|ReadFile|Replace)$';
      const blockerCommand = `"${process.execPath}" "${blockerJs}"`;

      const matchRes = _updateBlockerHook(config, blockerRegex, blockerCommand);
      if (matchRes.found) {
        return changed || matchRes.changed;
      }

      config.hooks.PreToolUse.push({
        matcher: blockerRegex,
        hooks: [{ type: 'command', command: blockerCommand }]
      });
      return true;
    },
    true,
    { client: 'claude', ...options }
  );
}

function buildClaudeCodeBashGuardSource(): string {
  const checkerLiteral = guardrails.buildGuardrailCheckerSource();
  return `#!/usr/bin/env node
const fs = require('fs');
const checkCommandGuardrails = ${checkerLiteral};
let raw = '';
try { raw = fs.readFileSync(0, 'utf-8'); } catch (e) { process.exit(0); }
let input = null;
try { input = JSON.parse(raw); } catch (e) { process.exit(0); }
const isKonohaManaged = process.env.KONOHA_MANAGED_CONTEXT === '1' ||
  Boolean(process.env.KONOHA_TASK_ID) ||
  Boolean(input && input.konoha_managed);
if (!isKonohaManaged) {
  process.exit(0);
}
const toolInput = input && input.tool_input;
const command = toolInput && typeof toolInput.command === 'string' ? toolInput.command : '';
if (!command) process.exit(0);
const violation = checkCommandGuardrails(command);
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
      if (!config.hooks.PreToolUse) config.hooks.PreToolUse = [];
      let changed = false;
      const before = config.hooks.PreToolUse.length;
      config.hooks.PreToolUse = config.hooks.PreToolUse.filter(
        (h) => !((h.hooks || []).some((e) => e.command && e.command.includes('konoha-bash-guard')))
      );
      if (config.hooks.PreToolUse.length !== before) changed = true;
      const alreadyPresent =
        before === config.hooks.PreToolUse.length &&
        config.hooks.PreToolUse.some(
          (h) => h.matcher === guardRegex &&
            (h.hooks || []).some((e) => e.command === guardCommand)
        );
      if (!alreadyPresent) {
        config.hooks.PreToolUse.push({
          matcher: guardRegex,
          hooks: [
            {
              type: 'command',
              command: guardCommand
            }
          ]
        });
        changed = true;
      }
      return changed;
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
    } catch (_) { /* best-effort copy */ }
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
  registerClaudeCodeNativeBlocker,
  buildClaudeCodeBashGuardSource,
  registerClaudeCodeBashGuard,
  registerClaudeCodeWorkflowReminder,
  registerClaudeCodeRtkHook
};
