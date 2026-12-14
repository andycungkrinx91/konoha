import { loadWorkspacePackage } from '../workspace_pkg';

const { swallow } = loadWorkspacePackage<{ swallow: <T>(err: T, site: string) => T }>(
  '@konoha/kernel/swallowed_error',
  'kernel'
);

export const GENIN_BLOCKED_TOOLS = Object.freeze([
  'document_create',
  'spreadsheet_create',
  'presentation_create',
  'diagram_create',
  'diagram_export',
  'animation_export',
  'code_remove',
  'save_project_context',
  'save_persona_memory',
  'delete_persona_memory',
  'migrate_skills',
  'qa_codify',
  'akatsuki_init',
  'vault_run'
]);

export const ADVISOR_EXTRA_BLOCKED_TOOLS = Object.freeze([
  'sannin',
  'aislop_fix',
  'aislop_baseline'
]);

const READONLY_ENFORCED_AGENTS = new Set<string>(['genin', 'advisor']);

export const GENIN_CODE_INDEX_MAX_FILES = 5000;
export const GENIN_CODE_INDEX_TIMEOUT_MS = 30000;

export interface ToolAccessCheckResult {
  allowed: boolean;
  agent: string;
  error: string | null;
}

export function normalizeAgentName(raw: unknown): string {
  if (!raw) return '';
  return String(raw).trim().toLowerCase().replace(/^@/, '').replace(/_/g, '-');
}

function _isEnforcedReadOnly(agent: string): boolean {
  return READONLY_ENFORCED_AGENTS.has(normalizeAgentName(agent));
}

function _defaultDetectAgent(): string {
  for (const candidate of ['./client_detection', '../../src/mcp/client_detection']) {
    try {
      const mod = require(candidate) as { detectActiveAgent?: () => unknown };
      return typeof mod.detectActiveAgent === 'function' ? String(mod.detectActiveAgent() || '') : '';
    } catch (err) { swallow(err, 'genin_guard:detect_agent'); }
  }
  return '';
}

export function resolveAgentIdentity(
  args: unknown = {},
  detectFn: (() => unknown) | null = null
): string {
  const safeArgs = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  // A dispatch child is told who its parent already resolved. Re-detecting here would
  // re-derive identity from ambient host state, which can contradict the parent and
  // block a call the parent just authorised: `executeToolSync` spawns
  // `server.js --tool <name>`, and on a host whose last session was @genin the child
  // pinned itself read-only, so every spawn-path write tool refused.
  const inherited = process.env.KONOHA_DISPATCH_AGENT;
  if (inherited) return inherited === 'none' ? '' : normalizeAgentName(inherited);
  const detectedRaw = typeof detectFn === 'function' ? detectFn() : _defaultDetectAgent();
  const detected = normalizeAgentName(detectedRaw);
  // Active read-only sessions (@genin / @advisor) remain pinned even if args override agent
  if (_isEnforcedReadOnly(detected)) return detected;
  const explicit = safeArgs.agent || safeArgs.agent_name;
  if (explicit) {
    const explicitNorm = normalizeAgentName(explicit);
    // Prevent an unauthenticated or non-akatsuki session from self-elevating to @akatsuki via args
    if (explicitNorm === 'akatsuki' && detected !== 'akatsuki') {
      return detected;
    }
    return explicitNorm;
  }
  return detected;
}

export function checkGeninToolAccess(
  toolName: string,
  args: unknown = {},
  detectFn: (() => unknown) | null = null
): ToolAccessCheckResult {
  const isBlockedGenin = GENIN_BLOCKED_TOOLS.includes(toolName);
  const isBlockedAdvisor = isBlockedGenin || ADVISOR_EXTRA_BLOCKED_TOOLS.includes(toolName);
  const needsGuard = toolName === 'code_index' || isBlockedAdvisor;
  const safeArgs = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const hasExplicit = Boolean(safeArgs.agent || safeArgs.agent_name);
  const agent = (hasExplicit || needsGuard) ? resolveAgentIdentity(safeArgs, detectFn) : '';
  if ((agent === 'genin' && isBlockedGenin) || (agent === 'advisor' && isBlockedAdvisor)) {
    return {
      allowed: false,
      agent,
      error: `Permission denied: @${agent} is in strict read-only mode and cannot call '${toolName}'. Use read-only exploration or delegate to anbu/tokubetsu-jonin.`
    };
  }
  return { allowed: true, agent, error: null };
}

function _clampPositiveBound(value: unknown, maxAllowed: number): number {
  const num = Number(value);
  if (Number.isFinite(num) && num > 0) return Math.min(num, maxAllowed);
  return maxAllowed;
}

export function applyGeninCodeIndexBounds(
  toolName: string,
  args: unknown = {},
  agent: string = ''
): unknown {
  if (toolName !== 'code_index' || !_isEnforcedReadOnly(agent)) {
    return args;
  }
  const safeArgs = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  return {
    ...safeArgs,
    max_files: _clampPositiveBound(safeArgs.max_files, GENIN_CODE_INDEX_MAX_FILES),
    timeout_ms: _clampPositiveBound(safeArgs.timeout_ms, GENIN_CODE_INDEX_TIMEOUT_MS)
  };
}
