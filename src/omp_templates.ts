import { GENIN_BLOCKED_TOOLS } from './mcp/genin_guard';

export interface OmpAgentSpec {
  name?: string;
  description?: string;
  delegationKeywords?: string;
  purpose?: string;
  instructions?: string;
  skills?: unknown[];
  title?: string;
  [key: string]: unknown;
}

interface AgentContractModule {
  buildMainAgentContract: (client: string) => string;
  buildSubagentContract: (client: string) => string;
}

interface DeployUtilsModule {
  KONOHA_CANONICAL_TOOLS?: readonly string[];
}

interface McpClientsCommonModule {
  assertNoWildcardGrants: (grants: readonly string[], label?: string) => boolean;
  SUBAGENT_SAFE_MCP_GRANTS: { aislop: readonly string[] };
}

interface AgentFileSafetyModule {
  AGENT_OWNERSHIP_MARKER: string;
  isReadOnlyAgent: (agent: OmpAgentSpec | null | undefined) => boolean;
  isRouterAgent: (agent: OmpAgentSpec | null | undefined) => boolean;
  getRoleDescription: (agent: OmpAgentSpec | null | undefined) => string;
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

const { buildMainAgentContract, buildSubagentContract } = _requireModule<AgentContractModule>(['../src/agent_contract'
]);
const { KONOHA_CANONICAL_TOOLS } = _requireModule<DeployUtilsModule>([
  './deploy_utils',
  '../src/deploy_utils'
]);
const { assertNoWildcardGrants, SUBAGENT_SAFE_MCP_GRANTS } = _requireModule<McpClientsCommonModule>([
  './mcp_clients/common',
  '../src/mcp_clients/common'
]);
const {
  AGENT_OWNERSHIP_MARKER,
  isReadOnlyAgent,
  isRouterAgent,
  getRoleDescription
} = (require('@konoha/domain') as { agentFileSafety: AgentFileSafetyModule }).agentFileSafety;

const CONTRACT_END_MARKER = '<!-- KONOHA-CONTRACT-END -->';
const OMP_READONLY_TOOLS = Object.freeze(['read', 'grep', 'find', 'glob', 'web_search']);
const OMP_WRITE_TOOLS = Object.freeze(['write', 'edit', 'bash']);

export function buildOmpWorkflowAddendum(): string {
  return `
## Konoha Workflow Mandate (OMP) — MANDATORY

- **OMP Runtime & Advisor**: use \`konoha\` MCP (\`find_skill\`, \`get_skill\`, \`code_search\`) as primary tools in \`/konoha\`/\`/@<ninja>\` sessions (including resume); keep \`reviewMode: agent-end\` advisor review intact (never abort early).
- **Route through the village, never free-run**: triage non-trivial tasks via \`konoha.sannin\` (\`get_resolved_task_dir\`), then follow phases across \`genin\`, \`kage\`, \`jonin\`, \`anbu\`, \`chunin\`, \`akatsuki\`, \`yamanaka\`, and \`tokubetsu-jonin\`; never execute multi-step work yourself.
- **Step 0: Classify request — ALWAYS FIRST (Branch A vs Branch B)**:
  - Website build intent or supplied design mockups → **BRANCH B**; everything else → **BRANCH A** above.
- **BRANCH B: Website Scaffolding Pipeline**: call \`konoha.sannin\` (Gate 1, STOP on \`awaiting_human\`) + \`build_from_text\`/\`build_from_source\`, delegate to \`konoha.jonin\` (skip Chunin/Genin; inline \`README.md\`), and finish via \`sannin\` for Kage + Gate 2.
  - **Project-Specific Design Mandate**: derive layout/IA/nav/motion from a 9-field design brief (no house template), load \`jonin-skill\`, and enforce Anti-Template Gate, a 4-gradient color system, full glassmorphism (\`blur() saturate()\`, 1px hairline border, specular inner-glow, \`>=4.5:1\` contrast), and zero UI emoji.
- **Zero Errors & Zero Warnings**: never hide, suppress, swallow, or skip errors/warnings; fix root causes and verify \`build\`, \`lint\`, and \`check\` pass cleanly with 0 errors and 0 warnings.
- **Tools, Hygiene & Full Contract**: prefer \`konoha.find_skill\`/\`get_skill\`, \`code_index\` + \`code_search\`/\`code_symbol\`/\`code_impact\`, \`read_file_head\`/\`read_file_range\`/\`find_files_clean\` (\`dir="."\`), \`token_efficient_grep\`, and \`contract.jsonl\` in task dir; pass \`--changes\` or explicit paths to \`aislop\` (counts/rule IDs only; no raw dumps). Full rules: \`konoha.get_skill('konoha/contract')\`.
`;
}

export function buildOmpManagedContract(): string {
  const base = buildMainAgentContract('omp');
  const idx = base.lastIndexOf(CONTRACT_END_MARKER);
  if (idx === -1) return `${base}\n${buildOmpWorkflowAddendum()}`;
  return `${base.slice(0, idx)}${buildOmpWorkflowAddendum()}\n${base.slice(idx)}`;
}

export function buildOmpSubagentTools(agent: OmpAgentSpec | null | undefined): string[] {
  const readOnly = isReadOnlyAgent(agent);
  const router = isRouterAgent(agent);
  const blocked = new Set(GENIN_BLOCKED_TOOLS);
  const builtins = readOnly
    ? [...OMP_READONLY_TOOLS]
    : [...OMP_READONLY_TOOLS, ...OMP_WRITE_TOOLS, ...(router ? ['task'] : [])];
  const konoha = (KONOHA_CANONICAL_TOOLS || [])
    .filter((t) => !readOnly || !blocked.has(t))
    .map((t) => `mcp__konoha__${t}`);
  const aislopSource = readOnly ? ['aislop_scan', 'aislop_why'] : SUBAGENT_SAFE_MCP_GRANTS.aislop;
  const aislop = aislopSource.map((t) => `mcp__aislop__${t}`);
  const tools = [...builtins, ...konoha, ...aislop];
  assertNoWildcardGrants(tools, `omp subagent ${agent?.name || 'unknown'} tools`);
  return tools;
}

export function generateOmpSubagentMd(agent: OmpAgentSpec): string {
  const rawDesc = getRoleDescription(agent);
  const description = `${rawDesc}. Use proactively when tasks match: ${agent.delegationKeywords || agent.purpose || agent.name}.`;
  const tools = buildOmpSubagentTools(agent);
  const readOnly = isReadOnlyAgent(agent);
  const router = isRouterAgent(agent);
  const rawInstructions = typeof agent.instructions === 'string' ? agent.instructions.trim() : '';
  const skillNames = Array.isArray(agent.skills)
    ? agent.skills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];
  const skillList = skillNames.map((s) => `"${s}"`).join(', ');
  const loadingInstruction = skillList && !rawInstructions.includes('konoha.use_skills')
    ? `MANDATORY FIRST ACTION before writing code: Call konoha.use_skills({ skills: [${skillList}] }) or konoha.get_skill to load your assigned domain guidelines into context. NEVER skip loading your assigned skills.`
    : '';
  const baseBody = rawInstructions || `Operate strictly as @${agent.name} (${rawDesc}).`;
  const body = loadingInstruction ? `${loadingInstruction} ${baseBody}` : baseBody;
  const lines = [
    '---',
    `name: ${agent.name}`,
    `description: "${description.replace(/"/g, '\\"').replace(/\n/g, ' ')}"`,
    AGENT_OWNERSHIP_MARKER,
    `spawns: ${router ? '"*"' : 'none'}`,
    'tools:',
    ...tools.map((t) => `  - ${t}`),
    '---',
    '',
    body,
    '',
    ...(readOnly ? ['Strict read-only exploration mode: never modify files or execute mutating shell commands.'] : []),
    buildSubagentContract('omp'),
    ''
  ];
  return lines.join('\n');
}
