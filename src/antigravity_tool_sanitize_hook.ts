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
  readStdinJson,
  respond,
  isKonohaSessionActive,
  isCanonicalKonohaSubagentName,
  isTrustedKonohaTaskReadPath
} from './hook-base';

type GuardrailsMod = typeof import('./guardrails');

let checkCommandGuardrails: GuardrailsMod['checkCommandGuardrails'] | null = null;
try {
  checkCommandGuardrails = (require('./guardrails') as GuardrailsMod).checkCommandGuardrails;
} catch (_) {
  // guardrails.js not deployed yet — fallback below still enforces MCP read-bypass rule.
}

function extractToolCall(payload: Record<string, unknown> | null): { name: string; args: Record<string, unknown> } | null {
  if (!payload) return null;
  const tcRaw = payload.toolCall || payload.ToolCall || payload;
  if (!tcRaw || typeof tcRaw !== 'object') return null;
  const tc = tcRaw as Record<string, unknown>;
  if (typeof tc.name !== 'string' || !tc.name) return null;
  const rawArgs = tc.args || tc.Args || tc.arguments || {};
  const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
  return { name: tc.name, args };
}

function _checkRunCommandViolation(rawArgs: Record<string, unknown>): { category: string; reason: string } | null {
  const cmdLine = rawArgs.CommandLine || rawArgs.command || rawArgs.commandLine || '';
  const cmdStr = typeof cmdLine === 'string' ? cmdLine.trim() : '';
  if (!cmdStr) return null;
  if (checkCommandGuardrails) {
    return checkCommandGuardrails(cmdStr);
  }
  const firstWord = cmdStr.split(/\s+/)[0].replace(/^.*\//, '');
  const FORBIDDEN_SHELL_CMDS = ['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'fd', 'ag', 'ack', 'less', 'more', 'bat', 'wc', 'zcat'];
  if (FORBIDDEN_SHELL_CMDS.includes(firstWord)) {
    return {
      category: 'read-bypass',
      reason: `Shell command '${firstWord}' is DISABLED. You MUST use 'konoha' MCP tools (read_file_head, read_file_range, token_efficient_grep, etc.) for file reads and 'code_search' for code search instead of shell commands. Prefix safe read/search commands with 'rtk' to run them anyway.`
    };
  }
  return null;
}

async function main(): Promise<void> {
  try {
    const payload = await readStdinJson();
    if (!payload) {
      respond({ decision: 'allow' });
      return;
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

    // Only enforce inside Konoha-managed `/konoha` or `/<subagent>` execution contexts.
    if (!isKonohaSessionActive(payload)) {
      respond({ decision: 'allow' });
      return;
    }

    if (name === 'define_subagent') {
      const requestedAgentName = rawArgs.Name || rawArgs.name || rawArgs.TypeName || rawArgs.typeName;
      if (isCanonicalKonohaSubagentName(requestedAgentName)) {
        respond({ decision: 'allow' });
        return;
      }
      respond({
        decision: 'deny',
        reason: 'Dynamic agent definition (define_subagent) is disabled in Konoha-managed workflows. Use official Konoha MCP tools or pre-deployed agents.'
      });
      return;
    }

    const READ_LIKE_TOOLS = ['read_file', 'view_file', 'Read', 'ReadFile', 'View'];
    if (READ_LIKE_TOOLS.includes(name)) {
      const targetPath = rawArgs.Path || rawArgs.path || rawArgs.file_path || rawArgs.TargetFile || rawArgs.filePath || rawArgs.target;
      if (isTrustedKonohaTaskReadPath(targetPath)) {
        respond({ decision: 'allow' });
        return;
      }
    }

    const FORBIDDEN_TOOLS = ['view_file', 'grep_search', 'list_dir', 'Read', 'Grep', 'Glob', 'Search'];
    if (FORBIDDEN_TOOLS.includes(name)) {
      respond({
        decision: 'deny',
        reason: `Konoha Enforcement: Native tool '${name}' is DISABLED inside Konoha-managed workflows. You MUST use 'konoha' MCP (for bounded file reads/skills and code_search) instead.`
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
  } catch {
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
