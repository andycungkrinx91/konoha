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
let checkAlwaysOnSecretGuardrails: GuardrailsMod['checkAlwaysOnSecretGuardrails'] | null = null;
let isAlwaysOnSecretFilePath: GuardrailsMod['isAlwaysOnSecretFilePath'] | null = null;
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
      break;
    }
  } catch (err) {
    const modErr = err as { code?: string; message?: string } | null;
    if (modErr?.code !== 'MODULE_NOT_FOUND' && modErr?.code !== 'ERR_MODULE_NOT_FOUND') {
      process.stderr.write(`[konoha-hook] Failed to load ${modId}: ${modErr?.message || String(err)}\n`);
    }
  }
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

const FALLBACK_VAULT_ALLOWED = new Set(['list', 'ls', 'doctor', 'lock', 'audit', 'status', 'help', 'run', '--help', '-h']);
const FALLBACK_SECRET_PATH_RE = /(?:^|[/\\])(?:\.konoha[/\\](?:keys(?:[/\\]|$)|\.?vault[^/\\]*(?:[/\\]|$)|\.session_token(?:[/\\]|$)|config\.json(?:[/\\]|$)|[^/\\]*\.db)|\.vault[^/\\]*$|\.kube[/\\]config|\.aws(?:[/\\]|$)|\.docker[/\\]config\.json|\.gnupg(?:[/\\]|$)|\.config[/\\](?:gh|gcloud)|proc[/\\](?:self|\d+)[/\\]environ|\.env(?:\.[^/\\]*)?$|secrets\.(?:ya?ml|json|toml|ini|env)$|id_(?:rsa|ed25519|ecdsa|dsa)(?:$|\.(?!pub$))|credentials(?:\.(?:json|ya?ml|toml|ini|txt|env|bak))?$|\.(?:tfvars|pem|key|p12|pfx|jks|keystore|p8|ppk|ovpn)$|\.(?:npmrc|netrc|git-credentials|pypirc)$|kubeconfig)/i;

function _fallbackIsAlwaysOnSecretFilePath(rawPath: string): boolean {
  const cleaned = rawPath.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!cleaned) return false;
  if (/(?:^|\/)\.ssh(?:\/|$)/i.test(cleaned) && !/\.pub$/i.test(cleaned)) return true;
  return FALLBACK_SECRET_PATH_RE.test(cleaned);
}

function _fallbackCheckAlwaysOnSecretCommand(cmdStr: string): { category: string; reason: string } | null {
  const vaultMatch = /\b(?:konoha(?:-cli|-mcp)?|(?:bin|apps\/cli\/src)\/cli\.(?:ts|js|mjs|cjs))\s+vault\s+([^\s;|&]+)/i.exec(cmdStr);
  if (vaultMatch) {
    const act = vaultMatch[1].replace(/^['"]|['"]$/g, '').toLowerCase();
    if (!FALLBACK_VAULT_ALLOWED.has(act)) {
      return {
        category: 'vault-secret',
        reason: `VAULT / SECRET PERIMETER BLOCKED (fallback): "konoha vault ${act}" is restricted to the human operator CLI.`
      };
    }
  }
  if (/(?:^|[;|&]\s*|\|\s*)(?:printenv\b|env(?:\s*[|>;]|$)|export\s+-[A-Za-z]*p|declare\s+-[A-Za-z]*[xp]|(?:get-childitem|gci|dir|ls)\s+['"]?env:)/i.test(cmdStr)
    || /\b(?:process\.env|Deno\.env|Bun\.env|os\.environ|os\.getenv)\b/i.test(cmdStr)
    || /\bjq\b[^|;]*(?:^|[\s'"(|,;])(?:\$ENV\b|env\b)/.test(cmdStr)
    || /\b[gnm]?awk\b[^|;]*\bENVIRON\b/.test(cmdStr)) {
    return {
      category: 'secrets',
      reason: 'VAULT / SECRET PERIMETER BLOCKED (fallback): dumping environment variables is strictly forbidden.'
    };
  }
  for (const tok of cmdStr.split(/[\s"'<>@]+/)) {
    if (tok && _fallbackIsAlwaysOnSecretFilePath(tok)) {
      return {
        category: 'secrets',
        reason: `VAULT / SECRET PERIMETER BLOCKED (fallback): protected secret path access is forbidden: ${tok}`
      };
    }
  }
  return null;
}

function _checkAlwaysOnSecretToolCall(
  name: string,
  rawArgs: Record<string, unknown>
): { category: string; reason: string } | null {
  if (SHELL_TOOL_NAMES.has(name.toLowerCase())) {
    const cmdLine = rawArgs.CommandLine || rawArgs.command || rawArgs.commandLine || rawArgs.cmd || '';
    const cmdStr = typeof cmdLine === 'string' ? cmdLine.trim() : '';
    if (cmdStr) {
      const violation = checkAlwaysOnSecretGuardrails
        ? checkAlwaysOnSecretGuardrails(cmdStr)
        : _fallbackCheckAlwaysOnSecretCommand(cmdStr);
      if (violation) return violation;
    }
  }
  const pathCandidates = [
    rawArgs.Path, rawArgs.path, rawArgs.file_path, rawArgs.filepath,
    rawArgs.AbsolutePath, rawArgs.TargetFile, rawArgs.filePath,
    rawArgs.target, rawArgs.target_file, rawArgs.file, rawArgs.dir,
    rawArgs.directory, rawArgs.SearchPath, rawArgs.SearchDirectory, rawArgs.DirectoryPath
  ];
  for (const cand of pathCandidates) {
    if (typeof cand !== 'string' || !cand.trim()) continue;
    const isSecret = isAlwaysOnSecretFilePath
      ? isAlwaysOnSecretFilePath(cand)
      : _fallbackIsAlwaysOnSecretFilePath(cand);
    if (isSecret) {
      return {
        category: 'secrets',
        reason: `VAULT / SECRET PERIMETER BLOCKED: Direct access to protected secret or vault path is forbidden: ${cand}`
      };
    }
  }
  return null;
}

async function main(): Promise<void> {
  let payload: Record<string, unknown> | null = null;
  try {
    payload = await readStdinJson();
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
    if (payload && isKonohaSessionActive(payload)) {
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
