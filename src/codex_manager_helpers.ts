'use strict';

import { getDeployableAgentNames } from '@konoha/kernel';
import agentFileSafety = require('@konoha/domain');
import agentContract = require('./agent_contract');

export interface CodexAgentLike extends agentFileSafety.AgentDescriptor {
  name?: string;
  model?: string;
  instructions?: string;
}

export interface TomlScanState {
  multiQuote: '"""' | "'''" | null;
  bracketDepth: number;
}

export interface CodexTomlParsed {
  mcp_servers: Record<string, { command: string; args: string[] }>;
}

export function _escapeTomlBasicMultiline(text: unknown): string {
  return String(text || '').replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');
}

export function generateCodexSubagentToml(agent: CodexAgentLike): string {
  const { TOML_OWNERSHIP_MARKER, getRoleDescription, isReadOnlyAgent } = agentFileSafety;
  const { buildSubagentContract } = agentContract;
  const desc = getRoleDescription(agent).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
  const sandboxMode = isReadOnlyAgent(agent) ? 'read-only' : 'workspace-write';
  const rawBody = [
    String(agent.instructions || `Execute ${agent.name} tasks using Konoha MCP tools.`).trim(),
    '',
    buildSubagentContract('codex')
  ].join('\n');

  const lines = [
    TOML_OWNERSHIP_MARKER,
    `name = "${String(agent.name).replace(/"/g, '\\"')}"`,
    `description = "${desc}"`,
    `sandbox_mode = "${sandboxMode}"`
  ];
  if (agent.model) {
    lines.push(`model = "${String(agent.model).replace(/"/g, '\\"')}"`);
  }
  lines.push('', 'developer_instructions = """', _escapeTomlBasicMultiline(rawBody), '"""', '');
  return lines.join('\n');
}

export function _decodeTomlBasicString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '\\' || i + 1 >= raw.length) {
      out += raw[i];
      continue;
    }
    const next = raw[++i];
    if (next === '\\') out += '\\';
    else if (next === '"') out += '"';
    else if (next === 'b') out += '\b';
    else if (next === 't') out += '\t';
    else if (next === 'n') out += '\n';
    else if (next === 'f') out += '\f';
    else if (next === 'r') out += '\r';
    else if (next === 'u' && i + 4 < raw.length) {
      const hex = raw.slice(i + 1, i + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 4;
      } else {
        out += '\\u';
      }
    } else if (next === 'U' && i + 8 < raw.length) {
      const hex = raw.slice(i + 1, i + 9);
      if (/^[0-9a-fA-F]{8}$/.test(hex)) {
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 8;
      } else {
        out += '\\U';
      }
    } else {
      out += '\\' + next;
    }
  }
  return out;
}

export function _parseTomlSingleString(src: string, startIndex = 0): { value: string; nextIndex: number } | null {
  let i = startIndex;
  while (i < src.length && /\s/.test(src[i])) i++;
  if (i >= src.length) return null;

  const quote = src[i];
  if (quote === '"') {
    i++;
    const contentStart = i;
    while (i < src.length) {
      if (src[i] === '\\') {
        i += 2;
        continue;
      }
      if (src[i] === '"') {
        return { value: _decodeTomlBasicString(src.slice(contentStart, i)), nextIndex: i + 1 };
      }
      i++;
    }
    return null;
  }
  if (quote === "'") {
    i++;
    const contentStart = i;
    while (i < src.length) {
      if (src[i] === "'") {
        return { value: src.slice(contentStart, i), nextIndex: i + 1 };
      }
      i++;
    }
    return null;
  }
  return null;
}

export function _parseTomlTableHeader(rawLine: string): { isArrayTable: boolean; segments: string[] } | null {
  if (!rawLine.startsWith('[')) return null;
  const isArrayTable = rawLine.startsWith('[[');
  let i = isArrayTable ? 2 : 1;
  const segments: string[] = [];

  while (i < rawLine.length) {
    while (i < rawLine.length && /\s/.test(rawLine[i])) i++;
    if (i >= rawLine.length) return null;

    if (rawLine[i] === '"' || rawLine[i] === "'") {
      const parsed = _parseTomlSingleString(rawLine, i);
      if (!parsed) return null;
      segments.push(parsed.value);
      i = parsed.nextIndex;
    } else {
      const start = i;
      while (i < rawLine.length && /[A-Za-z0-9_-]/.test(rawLine[i])) i++;
      if (i === start) return null;
      segments.push(rawLine.slice(start, i));
    }

    while (i < rawLine.length && /\s/.test(rawLine[i])) i++;
    if (i < rawLine.length && rawLine[i] === '.') {
      i++;
      continue;
    }
    const closing = isArrayTable ? ']]' : ']';
    if (!rawLine.startsWith(closing, i)) return null;
    i += closing.length;
    const trailing = rawLine.slice(i).trim();
    if (trailing && !trailing.startsWith('#')) return null;
    return segments.length > 0 ? { isArrayTable, segments } : null;
  }

  return null;
}

function _advanceMultilineQuote(line: string, i: number, quote: '"""' | "'''", state: TomlScanState): number {
  if (quote === '"""' && line[i] === '\\') return i + 2;
  if (!line.startsWith(quote, i)) return i + 1;
  const quoteChar = quote[0];
  let q = 0;
  while (i + q < line.length && line[i + q] === quoteChar && q < 5) q++;
  state.multiQuote = null;
  return i + q;
}

function _skipInlineString(line: string, start: number, quoteChar: '"' | "'"): number {
  let i = start + 1;
  while (i < line.length) {
    if (quoteChar === '"' && line[i] === '\\') {
      i += 2;
      continue;
    }
    if (line[i] === quoteChar) return i + 1;
    i++;
  }
  return i;
}

export function _advanceTomlLineState(line: string, state: TomlScanState): void {
  let i = 0;
  while (i < line.length) {
    if (state.multiQuote) {
      i = _advanceMultilineQuote(line, i, state.multiQuote, state);
      continue;
    }
    const ch = line[i];
    if (ch === '#') break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      state.multiQuote = line.slice(i, i + 3) as '"""' | "'''";
      i += 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = _skipInlineString(line, i, ch);
      continue;
    }
    if (ch === '[') state.bracketDepth += 1;
    else if (ch === ']') state.bracketDepth = Math.max(0, state.bracketDepth - 1);
    i++;
  }
}

export function parseTomlStringArray(rawArgs: string): string[] {
  const parsed: string[] = [];
  let i = 0;
  while (i < rawArgs.length) {
    const ch = rawArgs[i];
    if (/\s|,/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '#') {
      const nl = rawArgs.indexOf('\n', i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }
    if (ch === ']') break;
    if (ch === '"' || ch === "'") {
      const str = _parseTomlSingleString(rawArgs, i);
      if (str) {
        parsed.push(str.value);
        i = str.nextIndex;
        continue;
      }
    }
    i++;
  }
  return parsed;
}

function _resolveMcpServerHeader(rawLine: string): string | null {
  const header = _parseTomlTableHeader(rawLine);
  if (!header || header.isArrayTable || header.segments.length !== 2) return null;
  const root = header.segments[0].toLowerCase();
  return root === 'mcp_servers' || root === 'mcp' ? header.segments[1] : null;
}

export function parseCodexToml(content: string): CodexTomlParsed {
  const result: CodexTomlParsed = { mcp_servers: {} };
  if (!content || typeof content !== 'string') return result;

  const lines = content.split(/\r?\n/);
  const state: TomlScanState = { multiQuote: null, bracketDepth: 0 };
  let currentServer: string | null = null;
  let pendingArgs: { server: string; buffer: string } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const rawLine = line.trim();

    if (pendingArgs) {
      pendingArgs.buffer += '\n' + line;
      _advanceTomlLineState(line, state);
      if (state.bracketDepth === 0 && state.multiQuote === null) {
        result.mcp_servers[pendingArgs.server].args = parseTomlStringArray(pendingArgs.buffer);
        pendingArgs = null;
      }
      continue;
    }

    const atTopLevel = state.multiQuote === null && state.bracketDepth === 0;
    if (!atTopLevel) {
      _advanceTomlLineState(line, state);
      continue;
    }

    if (!rawLine || rawLine.startsWith('#')) continue;

    if (rawLine.startsWith('[')) {
      currentServer = _resolveMcpServerHeader(rawLine);
      if (currentServer && !result.mcp_servers[currentServer]) {
        result.mcp_servers[currentServer] = { command: '', args: [] };
      }
      continue;
    }

    if (!currentServer) {
      _advanceTomlLineState(line, state);
      continue;
    }

    const cmdMatch = rawLine.match(/^command\s*=\s*(.*)$/i);
    if (cmdMatch) {
      const parsedCmd = _parseTomlSingleString(cmdMatch[1], 0);
      if (parsedCmd) result.mcp_servers[currentServer].command = parsedCmd.value;
      _advanceTomlLineState(line, state);
      continue;
    }

    const argsMatch = rawLine.match(/^args\s*=\s*\[(.*)$/i);
    if (argsMatch) {
      _advanceTomlLineState(line, state);
      if (state.bracketDepth === 0 && state.multiQuote === null) {
        result.mcp_servers[currentServer].args = parseTomlStringArray(argsMatch[1]);
      } else {
        pendingArgs = { server: currentServer, buffer: argsMatch[1] };
      }
      continue;
    }

    _advanceTomlLineState(line, state);
  }

  return result;
}

export function _isManagedCodexSection(segments: string[], managedAgentsLower: Set<string>): boolean {
  if (segments.length < 2) return false;
  const first = segments[0].toLowerCase();
  const second = segments[1].toLowerCase();
  if ((first === 'mcp_servers' || first === 'mcp') && (second === 'konoha' || second === 'semble' || second === 'aislop')) {
    return true;
  }
  return first === 'agents' && managedAgentsLower.has(second);
}

function _classifyFilterHeader(
  rawLine: string,
  managedAgentsLower: Set<string>
): { kind: 'features' | 'managed' | 'user'; agentName?: string } | null {
  const header = _parseTomlTableHeader(rawLine);
  if (!header) return null;
  const firstLower = header.segments[0].toLowerCase();
  if (!header.isArrayTable && header.segments.length === 1 && firstLower === 'features') {
    return { kind: 'features' };
  }
  if (_isManagedCodexSection(header.segments, managedAgentsLower)) {
    return { kind: 'managed' };
  }
  const agentName = firstLower === 'agents' && header.segments.length >= 2 ? header.segments[1] : undefined;
  return { kind: 'user', agentName };
}

export function _filterExistingCodexToml(existingToml: string): {
  cleaned: string;
  userOwnedAgentNames: Set<string>;
  userFeatureLines: string[];
} {
  const lines = (existingToml || '').split(/\r?\n/);
  const preservedLines: string[] = [];
  const userOwnedAgentNames = new Set<string>();
  const userFeatureLines: string[] = [];
  const state: TomlScanState = { multiQuote: null, bracketDepth: 0 };
  let skippingManagedSection = false;
  let hasSeenSection = false;
  let inFeaturesTable = false;

  const managedAgentsLower = new Set(getDeployableAgentNames().map((n) => n.toLowerCase()));
  const TOP_LEVEL_MANAGED_KEYS = [/^suppress_unstable_features_warning\s*=/i];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const rawLine = line.trim();
    const atTopLevel = state.multiQuote === null && state.bracketDepth === 0;

    if (atTopLevel && (rawLine === '# Official Konoha Ninja Agents' || rawLine.includes('A user prompt or conversation resume action'))) {
      continue;
    }

    const headerAction = atTopLevel && rawLine.startsWith('[') ? _classifyFilterHeader(rawLine, managedAgentsLower) : null;
    if (headerAction) {
      hasSeenSection = true;
      inFeaturesTable = headerAction.kind === 'features';
      skippingManagedSection = headerAction.kind === 'managed';
      if (headerAction.agentName) userOwnedAgentNames.add(headerAction.agentName);
      if (headerAction.kind === 'user') preservedLines.push(line);
      continue;
    }

    _advanceTomlLineState(line, state);

    if (inFeaturesTable) {
      if (!atTopLevel || !(/^multi_agent\s*=/i.test(rawLine) || /^skip_host_skill_discovery\s*=/i.test(rawLine) || /^skill_search\s*=/i.test(rawLine))) {
        userFeatureLines.push(line);
      }
      continue;
    }

    if (skippingManagedSection) continue;
    if (atTopLevel && !hasSeenSection && TOP_LEVEL_MANAGED_KEYS.some((k) => k.test(rawLine))) continue;
    preservedLines.push(line);
  }

  return { cleaned: preservedLines.join('\n').trim(), userOwnedAgentNames, userFeatureLines };
}

function _classifyMcpRemovalHeader(rawLine: string): 'managed-mcp' | 'other' | null {
  if (!rawLine.startsWith('[')) return null;
  const header = _parseTomlTableHeader(rawLine);
  if (!header) return null;
  const first = header.segments[0].toLowerCase();
  const second = (header.segments[1] || '').toLowerCase();
  const isManagedMcp =
    (first === 'mcp_servers' || first === 'mcp') &&
    (second === 'konoha' || second === 'semble' || second === 'aislop');
  return isManagedMcp ? 'managed-mcp' : 'other';
}

export function stripManagedCodexMcpSections(existing: string): string {
  const lines = existing.split(/\r?\n/);
  const filteredLines: string[] = [];
  const state: TomlScanState = { multiQuote: null, bracketDepth: 0 };
  let skippingBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const rawLine = line.trim();
    const atTopLevel = state.multiQuote === null && state.bracketDepth === 0;
    const headerKind = atTopLevel ? _classifyMcpRemovalHeader(rawLine) : null;

    if (headerKind === 'managed-mcp') {
      skippingBlock = true;
      continue;
    }
    if (headerKind === 'other') {
      skippingBlock = false;
      filteredLines.push(line);
      continue;
    }

    _advanceTomlLineState(line, state);
    if (!skippingBlock) filteredLines.push(line);
  }

  return filteredLines.join('\n').trim();
}
