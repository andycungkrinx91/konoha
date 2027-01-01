/**
 * Per-client PostToolUse / tool_result redaction capability matrix (@konoha/kernel).
 *
 * Documents and verifies what each of Konoha's 8 supported harnesses can
 * natively rewrite before model ingestion, enforces minimum-version checks,
 * and surfaces explicit warnings for non-replaceable shell paths.
 */

import type { SanitizerSelfTestResult } from '@konoha/primitives';
import { loadPrimitives } from './primitives_bridge.js';

export type RedactionClientKey =
  | 'antigravity'
  | 'claude'
  | 'cursor'
  | 'commandcode'
  | 'opencode'
  | 'pi'
  | 'omp'
  | 'codex';

export type NativeReplacementLevel =
  | 'full'
  | 'mcp_only'
  | 'advisory_only'
  | 'whole_result_stop';

export interface ClientRedactionCapability {
  client: RedactionClientKey;
  displayName: string;
  hookEvent: string;
  mutationField: string | null;
  nativeReplacement: NativeReplacementLevel;
  shellReplacement: boolean;
  mcpReplacement: boolean;
  supportsSessionLatch: boolean;
  minVersions: Record<string, string>;
  summary: string;
  warning: string | null;
}

export interface ClientCapabilityQueryResult {
  known: boolean;
  client: string;
  capability: ClientRedactionCapability | null;
  checkedVersion?: string;
  versionMeetsMinimum: boolean;
  warning: string | null;
}

export const CLIENT_REDACTION_CAPABILITIES: Readonly<Record<RedactionClientKey, ClientRedactionCapability>> = {
  antigravity: {
    client: 'antigravity',
    displayName: 'Antigravity IDE/CLI',
    hookEvent: 'PostToolUse',
    mutationField: 'overwriteResult',
    nativeReplacement: 'full',
    shellReplacement: true,
    mcpReplacement: true,
    supportsSessionLatch: true,
    minVersions: { app: '2.38.0', cli: '1.5.21' },
    summary: 'PostToolUse.overwriteResult natively replaces shell and MCP tool outputs before model ingestion (App >=2.38.0 / CLI >=1.5.21).',
    warning: null
  },
  claude: {
    client: 'claude',
    displayName: 'Claude Code',
    hookEvent: 'PostToolUse',
    mutationField: 'hookSpecificOutput.updatedToolOutput',
    nativeReplacement: 'full',
    shellReplacement: true,
    mcpReplacement: true,
    supportsSessionLatch: true,
    minVersions: { cli: '2.0.0' },
    summary: 'PostToolUse.hookSpecificOutput.updatedToolOutput synchronously replaces built-in Bash/tool and MCP outputs (Claude Code >=2.0.0).',
    warning: null
  },
  cursor: {
    client: 'cursor',
    displayName: 'Cursor',
    hookEvent: 'postToolUse',
    mutationField: 'updated_mcp_tool_output',
    nativeReplacement: 'mcp_only',
    shellReplacement: false,
    mcpReplacement: true,
    supportsSessionLatch: true,
    minVersions: {},
    summary: 'postToolUse.updated_mcp_tool_output replaces MCP outputs natively; sensitive built-in shell commands are refused fail-closed before execution unless routed through `konoha leak-check --wrap -- <cmd>`, `konoha vault run`, or Konoha MCP.',
    warning: 'Cursor postToolUse supports native replacement for MCP tools (`updated_mcp_tool_output`) only; built-in shell output is NOT natively replaceable and cannot be retracted after execution. Konoha fails closed at beforeShellExecution/preToolUse on sensitive shell paths and requires `konoha leak-check --wrap -- <cmd>`, `konoha vault run`, or Konoha MCP tools.'
  },
  commandcode: {
    client: 'commandcode',
    displayName: 'Command Code',
    hookEvent: 'PostToolUse',
    mutationField: null,
    nativeReplacement: 'advisory_only',
    shellReplacement: false,
    mcpReplacement: false,
    supportsSessionLatch: true,
    minVersions: {},
    summary: 'PostToolUse is advisory-only and cannot rewrite shell output in place; sensitive shell commands are refused fail-closed at PreToolUse unless routed through `konoha leak-check --wrap -- <cmd>`, `konoha vault run`, or Konoha MCP (protected at the MCP boundary).',
    warning: 'Command Code PostToolUse is advisory-only and cannot retract raw built-in shell output after execution. Konoha fails closed at PreToolUse on sensitive shell paths and requires `konoha leak-check --wrap -- <cmd>`, `konoha vault run`, or Konoha MCP tools.'
  },
  opencode: {
    client: 'opencode',
    displayName: 'OpenCode',
    hookEvent: 'tool.execute.after',
    mutationField: 'event.result / output.output',
    nativeReplacement: 'full',
    shellReplacement: true,
    mcpReplacement: true,
    supportsSessionLatch: true,
    minVersions: { pluginApi: '2.0.0' },
    summary: 'OpenCode V2 Server Plugin `tool.execute.after` mutates `output.output` / `event.result` fail-closed before model consumption.',
    warning: null
  },
  pi: {
    client: 'pi',
    displayName: 'Pi (pi.dev)',
    hookEvent: 'tool_result',
    mutationField: '{ content, details, isError }',
    nativeReplacement: 'full',
    shellReplacement: true,
    mcpReplacement: true,
    supportsSessionLatch: true,
    minVersions: {},
    summary: 'Pi `tool_result` extension handler returns patched `{ content, details, isError }` before model consumption.',
    warning: null
  },
  omp: {
    client: 'omp',
    displayName: 'OMP (Oh-My-Pi)',
    hookEvent: 'tool_result',
    mutationField: '{ content, details }',
    nativeReplacement: 'full',
    shellReplacement: true,
    mcpReplacement: true,
    supportsSessionLatch: true,
    minVersions: {},
    summary: 'OMP `tool_result` extension handler returns `{ content, details }` override before model consumption.',
    warning: null
  },
  codex: {
    client: 'codex',
    displayName: 'Codex CLI',
    hookEvent: 'PostToolUse',
    mutationField: '{ continue: false, stopReason, systemMessage }',
    nativeReplacement: 'whole_result_stop',
    shellReplacement: true,
    mcpReplacement: true,
    supportsSessionLatch: true,
    minVersions: {},
    summary: 'Codex `PostToolUse` halts turn continuation via `{ continue: false, stopReason, systemMessage }` and latches the session.',
    warning: null
  }
};

function normalizeCapabilityClient(rawClient: string): RedactionClientKey | null {
  const c = String(rawClient || '').trim().toLowerCase();
  if (!c) return null;
  if (c === 'antigravity' || c === 'agy' || c === 'antigravity-ide' || c === 'antigravity-cli') return 'antigravity';
  if (c === 'claude' || c === 'claudecode' || c === 'claude-code') return 'claude';
  if (c === 'cursor' || c === 'cursor-agent') return 'cursor';
  if (c === 'commandcode' || c === 'command-code') return 'commandcode';
  if (c === 'opencode' || c === 'open-code') return 'opencode';
  if (c === 'pi' || c === 'pi.dev') return 'pi';
  if (c === 'omp' || c === 'oh-my-pi') return 'omp';
  if (c === 'codex' || c === 'codex-cli' || c === 'codex-mcp-client') return 'codex';
  return null;
}

function parseSemverTuple(raw: string): [number, number, number] | null {
  const match = String(raw || '').trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] || 0)];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function checkVersionAgainstMinimums(cap: ClientRedactionCapability, version?: string): { ok: boolean; detail: string | null } {
  if (!version || !version.trim()) return { ok: true, detail: null };
  const parsed = parseSemverTuple(version);
  if (!parsed) return { ok: true, detail: null };

  const entries = Object.entries(cap.minVersions);
  if (entries.length === 0) return { ok: true, detail: null };

  // Antigravity carries separate CLI (>=1.5.21) and App (>=2.38.0) floors;
  // accept >=1.5.21 when checking 1.x CLI versions and >=2.38.0 for 2.x App versions.
  if (cap.client === 'antigravity') {
    const floor = parsed[0] >= 2 ? cap.minVersions.app : cap.minVersions.cli;
    const floorTuple = floor ? parseSemverTuple(floor) : null;
    if (floorTuple && compareSemver(parsed, floorTuple) < 0) {
      return {
        ok: false,
        detail: `${cap.displayName} version ${version} is below minimum ${floor} required for ${cap.hookEvent}.${cap.mutationField}. Upgrade Antigravity (App >=2.38.0 / CLI >=1.5.21) or route sensitive calls through Konoha MCP / vault_run.`
      };
    }
    return { ok: true, detail: null };
  }

  for (const [label, minVer] of entries) {
    const minTuple = parseSemverTuple(minVer);
    if (minTuple && compareSemver(parsed, minTuple) < 0) {
      return {
        ok: false,
        detail: `${cap.displayName} ${label} version ${version} is below minimum ${minVer} required for ${cap.hookEvent} redaction. Upgrade ${cap.displayName} or route sensitive calls through Konoha MCP / vault_run.`
      };
    }
  }
  return { ok: true, detail: null };
}

/** Look up redaction capability metadata and minimum-version compliance for a harness client. */
export function getClientRedactionCapability(client: string, version?: string): ClientCapabilityQueryResult {
  const key = normalizeCapabilityClient(client);
  if (!key) {
    return {
      known: false,
      client: String(client || 'unknown'),
      capability: null,
      checkedVersion: version,
      versionMeetsMinimum: false,
      warning: `Client "${String(client || 'unknown')}" is not in Konoha's 8-harness native PostToolUse capability matrix. Built-in shell output is NOT guaranteed to be scrubbed natively; route sensitive operations through Konoha MCP tools or \`vault_run\`.`
    };
  }
  const capability = CLIENT_REDACTION_CAPABILITIES[key];
  const verCheck = checkVersionAgainstMinimums(capability, version);
  const warning = verCheck.detail || capability.warning;
  return {
    known: true,
    client: key,
    capability,
    ...(version ? { checkedVersion: version } : {}),
    versionMeetsMinimum: verCheck.ok,
    warning
  };
}

/** Return an explicit warning string when a client/version cannot natively replace all tool outputs, else null. */
export function formatClientCapabilityWarning(client: string, version?: string): string | null {
  return getClientRedactionCapability(client, version).warning;
}

/** Bridge @konoha/primitives deterministic sanitizer self-test. */
export function runSanitizerSelfTest(): SanitizerSelfTestResult {
  return loadPrimitives().runSanitizerSelfTest();
}
