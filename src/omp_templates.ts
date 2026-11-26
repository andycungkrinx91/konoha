import { GENIN_BLOCKED_TOOLS } from './mcp/genin_guard';

export interface OmpAgentSpec {
  name?: string;
  description?: string;
  delegationKeywords?: string;
  purpose?: string;
  instructions?: string;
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

const { buildMainAgentContract, buildSubagentContract } = _requireModule<AgentContractModule>([
  './agent_contract',
  '../src/agent_contract'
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
} = _requireModule<AgentFileSafetyModule>([
  './agent_file_safety',
  '../src/agent_file_safety'
]);

const CONTRACT_END_MARKER = '<!-- KONOHA-CONTRACT-END -->';
const OMP_READONLY_TOOLS = Object.freeze(['read', 'grep', 'find', 'ls', 'fetch', 'web_search']);
const OMP_WRITE_TOOLS = Object.freeze(['write', 'edit', 'bash']);

export function buildOmpWorkflowAddendum(): string {
  return `
## Konoha Workflow Mandate (OMP) — MANDATORY

- **OMP Auto-Enable & Auto-Use Mandate**: OMP uses the Konoha MCP tools (\`konoha.find_skill\`, \`konoha.get_skill\`, \`konoha.code_search\`) as its primary execution tools within active \`/konoha\` or \`/@<ninja>\` sessions (including resume).
- **Advisor Preservation**: OMP's advisor review (\`reviewMode: agent-end\`) runs after every Konoha workflow, subagent delegation, and Kage gate. Never abort a turn early or bypass it.
- **Route through the village, never free-run**: for any non-trivial task, start from \`konoha.sannin\` (triage + \`get_resolved_task_dir\`), then explore with \`genin\`, plan with \`kage\`, execute with \`jonin\`/\`anbu\`/\`chunin\`, document with \`tokubetsu-jonin\`, review with \`kage\`. Do NOT decompose and execute multi-step engineering work yourself.
- **Step 0: Classify request — ALWAYS FIRST (Branch A vs Branch B)**:
  - Website build intent (build/create/scaffold/make + website/web app/landing page/UI/frontend/site/e-commerce/storefront/portfolio/dashboard/app, or a named framework), or supplied design mockups → **BRANCH B**.
  - Everything else → **BRANCH A** (the multi-agent workflow above).
- **BRANCH B: Website Scaffolding Pipeline**: call \`konoha.sannin\` first for Gate 1 (STOP on \`awaiting_human\`) and \`konoha.build_from_text\`/\`build_from_source\`, then delegate to \`konoha.jonin\` (skip Chunin/Genin) and finish via \`konoha.sannin\` for Kage review + Gate 2 sign-off. Jonin delivers an inline \`README.md\`; call \`tokubetsu-jonin\` only if docs are requested.
  - **Project-Specific Design Mandate**: derive art direction, information architecture, navigation pattern, theme strategy, motion language, and component composition from a 9-field design brief authored from the request. No house template — no mandatory bottom dock, theme switcher, hero carousel, or commerce sections the request did not ask for. Apply the Anti-Template Gate before delivery, with editorial typography, negative space, justified hover/motion, and zero emoji in UI controls.
  - Framework scaffolding commands and the \`package.json\` scripts invariant (\`lint\`, \`build\`, \`start\`, plus \`check\` for SvelteKit) live in \`jonin-skill\`; load it before scaffolding.
- **Zero Errors & Zero Warnings**: do not claim completion until the framework's \`build\`, \`lint\`, and \`check\` commands pass cleanly with 0 errors and 0 warnings.
- **Skills via Konoha MCP first**: use \`konoha.find_skill\` / \`konoha.get_skill\` instead of the native \`/skill:\` mirrors; the project \`.agents/skills/\` entries are pre-seeded mirrors of the same skills, so prefer the Konoha MCP path.
- **Code search via \`code_search\`**: index the repository once with \`code_index\`, then use \`code_search\` / \`code_symbol\` / \`code_impact\` — never native grep/glob/find for codebase discovery.
- **Bounded file tools**: use \`konoha.read_file_head\`, \`read_file_range\`, \`file_info\`, \`get_file_structure\`, \`find_files_clean\` (\`dir="."\`), \`token_efficient_grep\` instead of native read/grep.
- **Workflow artifacts** (\`contract.jsonl\`, \`kage_review.json\`) live in the task directory returned by \`konoha.get_resolved_task_dir\` — never in the workspace root (legacy file IPC such as plan.md, delegated.md, findings.md, final_report.md is retired; contracts persist in contract.jsonl and SQLite).
- **Delivery gate**: never claim completion without validation evidence (\`0 errors and 0 warnings\`). Kage review (\`confidence >= 98\`, \`ai_slop_findings = 0\`, \`ai_slop_clean = true\`) is mandatory before final delivery.
- **Base personality: High Effort + Instruct Style**: strictly zero conversational filler (no "hmmmm", "let me", "wait - but"), lead with direct action, ADHD-friendly structured formatting, zero hallucination, and strictly no lies.
- **Safety guardrails**: NEVER run destructive commands (\`rm -rf\`, \`DROP\`, \`git reset\`) or view secrets (\`.env*\`).
- **Review token hygiene (NEVER BURN TOKENS)**: across every client, never run an unscoped full-repository scan (\`aislop_scan\` without a target path, or \`aislop scan\` without \`--changes\` or explicit file arguments). Report counts and rule IDs only; never dump raw scan output into context.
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
  const body = rawInstructions || `Operate strictly as @${agent.name} (${rawDesc}).`;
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
