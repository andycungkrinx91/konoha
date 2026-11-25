
import agentFileSafety = require('./agent_file_safety');
import agentContract = require('./agent_contract');

export interface CodexAgentLike {
  name?: string;
  model?: string;
  instructions?: string;
  [key: string]: unknown;
}

export function _escapeTomlBasicMultiline(text: unknown): string {
  return String(text || '').replace(/"""/g, '\\"\\"\\"');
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
