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

type GuardrailsMod = typeof import('@konoha/primitives');

let checkCommandGuardrails: GuardrailsMod['checkCommandGuardrails'] | null = null;
try {
  checkCommandGuardrails = (require('@konoha/primitives') as GuardrailsMod).checkCommandGuardrails;
} catch (_) {
  // guardrails.js not deployed yet — fallback below still enforces MCP read-bypass rule.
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

function _checkRunCommandViolation(rawArgs: Record<string, unknown>): { category: string; reason: string } | null {
  const cmdLine = rawArgs.CommandLine || rawArgs.command || rawArgs.commandLine || '';
  const cmdStr = typeof cmdLine === 'string' ? cmdLine.trim() : '';
  if (!cmdStr) return null;
  if (checkCommandGuardrails) {
    return checkCommandGuardrails(cmdStr);
  }
  const tokens = cmdStr.split(/\s+/).filter(Boolean);
  while (tokens.length > 0 && (tokens[0] === 'sudo' || tokens[0] === 'rtk' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]))) {
    tokens.shift();
  }
  const firstWord = tokens.length ? tokens[0].replace(/^.*\//, '') : '';
  const FORBIDDEN_SHELL_CMDS = ['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'fd', 'ag', 'ack', 'less', 'more', 'bat', 'wc', 'zcat'];
  if (FORBIDDEN_SHELL_CMDS.includes(firstWord)) {
    return {
      category: 'read-bypass',
      reason: `Shell command '${firstWord}' is DISABLED (including via 'rtk'). Use 'konoha' MCP tools instead: call find_files_clean on the workspace root (dir=".") when a path is missing/unknown, or use read_file_head, read_file_range, token_efficient_grep, get_file_structure, or code_search.`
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

    if (name === 'define_subagent' || name === 'DefineSubagent') {
      const requestedAgentName = rawArgs.Name || rawArgs.name || rawArgs.TypeName || rawArgs.typeName || rawArgs.agent;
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

    const FORBIDDEN_TOOLS = ['view_file', 'grep_search', 'list_dir', 'find_by_name', 'Read', 'Grep', 'Glob', 'Search'];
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
