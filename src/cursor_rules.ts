import {
  buildCodeSearchPolicyCompact,
  buildFileToolsPolicyCompact
} from '@konoha/primitives';

export interface CursorAgentSpec {
  name?: string;
  description?: string;
  delegationKeywords?: string;
  purpose?: string;
  instructions?: string;
  skills?: string[];
  model?: string;
  title?: string;
  cursor_fallback_model?: string;
  cursorFallbackModel?: string;
  [key: string]: unknown;
}

interface AgentContractModule {
  buildSubagentContract: (client: string) => string;
  buildManagedContract: (existing: string, freshBlock: string) => string;
  buildLightweightContract: (opts?: { client?: string }) => string;
}

interface AgentFileSafetyModule {
  isReadOnlyAgent: (agent: CursorAgentSpec | null | undefined) => boolean;
  getRoleDescription: (agent?: CursorAgentSpec) => string;
}

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try {
      return require(candidate) as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

let cachedAgentContract: AgentContractModule | null = null;
function getAgentContract(): AgentContractModule {
  if (!cachedAgentContract) {
    cachedAgentContract = _requireModule<AgentContractModule>(['../src/agent_contract']);
  }
  return cachedAgentContract;
}

let cachedAgentFileSafety: AgentFileSafetyModule | null = null;
function getAgentFileSafety(): AgentFileSafetyModule {
  if (!cachedAgentFileSafety) {
    cachedAgentFileSafety = (require('@konoha/domain') as { agentFileSafety: AgentFileSafetyModule }).agentFileSafety;
  }
  return cachedAgentFileSafety;
}

export const CURSOR_FALLBACK_MODEL = 'inherit';

export function adaptInstructionsForCursor(instructions: string | null | undefined): string {
  if (!instructions) return '';
  return instructions
    .replace(/Always set RequestFeedback:\s*false\s+and\s+UserFacing:\s*false\s+in\s+ArtifactMetadata\s+when\s+writing\s+files\.?\s*/gi, '')
    .replace(/view_file/g, 'Read')
    .replace(/write_to_file|replace_file_content/g, 'Write/StrReplace')
    .replace(/run_command/g, 'Shell')
    .trim();
}

export function resolveCursorModel(agent: CursorAgentSpec = {}): string {
  return agent.cursor_fallback_model || agent.cursorFallbackModel || CURSOR_FALLBACK_MODEL;
}

export function generateCursorSubagent(agent: CursorAgentSpec): string {
  const safety = getAgentFileSafety();
  const readonly = safety.isReadOnlyAgent(agent);
  const rawDesc = safety.getRoleDescription(agent);
  const descLead = rawDesc.endsWith('.') ? rawDesc : `${rawDesc}.`;
  const description = `${descLead} Use proactively when tasks match: ${agent.delegationKeywords || agent.purpose || agent.name}.`;

  let instructions = agent.instructions || '';
  instructions = instructions.replace(/\bBefore work:\s*find_skill\([^)]*\)(?:\.\s*find_skill\([^)]*\))*\.?\s*/gi, '');

  if (agent.skills && agent.skills.length > 0) {
    const skillList = agent.skills.map((s) => `"${s}"`).join(', ');
    const loadingInstruction = `MANDATORY FIRST ACTION before writing code: Call konoha.use_skills({ skills: [${skillList}] }) or konoha.get_skill to load your assigned domain guidelines into context. NEVER skip loading your assigned skills.`;
    const logPattern = /Log:\s*(['"])(.*?)\1\.\s*/i;
    const logMatch = instructions.match(logPattern);
    if (logMatch && logMatch.index !== undefined) {
      const insertIndex = logMatch.index + logMatch[0].length;
      instructions = instructions.slice(0, insertIndex) + `${loadingInstruction} ` + instructions.slice(insertIndex);
    } else {
      instructions = `${loadingInstruction} ` + instructions;
    }
  }

  instructions = `${instructions}\n\n${getAgentContract().buildSubagentContract('cursor')}`;
  const body = adaptInstructionsForCursor(instructions);
  const codeSearchLine = buildCodeSearchPolicyCompact();
  const fileToolsLine = buildFileToolsPolicyCompact();

  const escapedDesc = description.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
  const frontmatter = [
    '---',
    `name: ${agent.name}`,
    `description: "${escapedDesc}"`,
    'generated_by: konoha'
  ];
  if (agent.model) {
    frontmatter.push(`model: ${agent.model}`);
  }
  if (readonly) {
    frontmatter.push('readonly: true');
  }
  frontmatter.push('---', '');

  return frontmatter.join('\n') + body + '\n\n' + codeSearchLine + '\n' + fileToolsLine + '\n';
}

export function generateCursorRule(agents: CursorAgentSpec[] | null | undefined, ruleContent: string | null = null): string {
  const { buildManagedContract, buildLightweightContract } = getAgentContract();
  if (ruleContent) {
    const managed = buildManagedContract(ruleContent, buildLightweightContract({ client: 'cursor' }));
    return `---\ndescription: Konoha rules\nalwaysApply: true\n---\n\n` + managed;
  }
  const roster = (agents || []).map((a) => {
    const title = a.name === 'anbu' ? 'Backend, DevOps & Security' : (a.title || 'Specialist');
    return `- **@${a.name}**: ${title}`;
  }).join('\n');

  const contractText = buildLightweightContract({ client: 'cursor' });

  const body = `---
description: Konoha rules
alwaysApply: true
---

# Cursor — Agent Rules

## Team Roster
${roster}

## Safety Guardrails
NEVER run destructive commands (\`rm -rf\`, \`DROP\`, \`git reset\`) or view secrets (\`.env*\`).\n\n`;

  return buildManagedContract(body, contractText);
}
