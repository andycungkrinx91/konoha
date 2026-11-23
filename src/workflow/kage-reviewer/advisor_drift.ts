/**
 * Advisor session supervisor initialization and Plan/TODO/Goal drift checks.
 * Split from advisor_steering.ts to stay cleanly under the 500-line TypeScript cap.
 */

export interface AdvisorViolation {
  type: string;
  detail: string;
}

export interface AdvisorAuditEntry {
  stage: string;
  status: string;
  approved: boolean;
  tokens_used: number;
  bytes_used: number;
  violations: AdvisorViolation[];
  timestamp: string;
}

export interface AdvisorSupervisorState {
  agent: string;
  role: string;
  state: string;
  mode: string;
  started_from_beginning: boolean;
  review_scope: string;
  watch_targets: string[];
  client: string;
  tokens_used: number;
  max_turn_tokens: number;
  goal_anchor: string;
  plan_anchor: string;
  todo_count: number;
  active_agents: string[];
  started_at: string;
  updated_at: string;
  last_steered_agent?: string;
}

export interface WorkflowStatusLike {
  prompt?: string;
  plan?: string;
  tasks?: unknown[];
  advisor_supervisor?: Partial<AdvisorSupervisorState>;
  advisor_audit_log?: AdvisorAuditEntry[];
  advisor_steers?: unknown[];
}

export interface InitAdvisorSupervisorOptions {
  client?: string;
  status?: WorkflowStatusLike | null;
  todos?: unknown[];
  mode?: string;
  maxTurnTokens?: number;
  goal?: string;
  prompt?: string;
  plan?: string;
  activeAgents?: string[];
}

export interface TodoItemLike {
  status?: string;
  agent?: string;
  task?: string;
  title?: string;
}

export interface DriftCheckInput {
  agent?: string;
  status?: string;
  delegatedTodo?: string;
  goal?: string;
  plan?: string;
  todos?: TodoItemLike[];
  summary?: string;
  filesCreated?: string[];
  filesModified?: string[];
}

const SAFE_AGENT_RE = /^[a-z0-9-]+$/;
const STOP_WORDS = new Set<string>([
  'the', 'and', 'for', 'with', 'into', 'from', 'that', 'this', 'your', 'about',
  'have', 'make', 'task', 'plan', 'todo', 'goal', 'goals', 'agent', 'agents',
  'implement', 'create', 'update', 'build', 'check', 'review', 'file', 'files',
  'code', 'work', 'must', 'should', 'using', 'only', 'after', 'before', 'when',
  'not', 'are', 'but', 'use', 'add', 'fix', 'new', 'all', 'via', 'set', 'run'
]);

export function normalizeClientKey(client?: string): string {
  const raw = String(client || 'universal').toLowerCase().trim();
  if (raw === 'agy' || raw === 'antigravity-cli' || raw === 'antigravity-ide') return 'antigravity';
  if (raw === 'claude' || raw === 'claude-code') return 'claudecode';
  if (raw === 'command-code') return 'commandcode';
  return raw || 'universal';
}

export function normalizeAgentName(name?: string): string {
  const cleaned = String(name || 'worker').toLowerCase().trim().replace(/^@/, '').replace(/_/g, '-');
  const sanitized = cleaned.replace(/[^a-z0-9-]/g, '');
  return (sanitized && SAFE_AGENT_RE.test(sanitized)) ? sanitized : 'worker';
}

export function stripControlChars(value: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim();
}

export function shellQuotePosix(value: unknown): string {
  return `'${String(value ?? '').replace(/'/g, "'\\''")}'`;
}

export function extractDomainTokens(text?: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_./-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

export function initAdvisorSessionSupervisor(options: InitAdvisorSupervisorOptions = {}): AdvisorSupervisorState {
  const normClient = normalizeClientKey(options.client);
  const status = (options.status && typeof options.status === 'object') ? options.status : null;
  const existing = (status && status.advisor_supervisor && typeof status.advisor_supervisor === 'object')
    ? status.advisor_supervisor
    : {};
  const todos = Array.isArray(options.todos)
    ? options.todos
    : (status && Array.isArray(status.tasks) ? status.tasks : []);

  const supervisor: AdvisorSupervisorState = {
    agent: 'advisor',
    role: 'resident_supervisor',
    state: existing.state || 'idle',
    mode: options.mode || existing.mode || 'realtime-idle',
    started_from_beginning: true,
    review_scope: 'all_agents',
    watch_targets: ['plan', 'todo', 'goals'],
    client: normClient,
    tokens_used: typeof existing.tokens_used === 'number' && Number.isFinite(existing.tokens_used)
      ? existing.tokens_used
      : 0,
    max_turn_tokens: Number(options.maxTurnTokens || existing.max_turn_tokens || 1000),
    goal_anchor: String(options.goal || options.prompt || status?.prompt || existing.goal_anchor || '').slice(0, 400),
    plan_anchor: String(options.plan || status?.plan || existing.plan_anchor || '').slice(0, 400),
    todo_count: todos.length,
    active_agents: Array.isArray(options.activeAgents)
      ? options.activeAgents
      : (Array.isArray(existing.active_agents) ? existing.active_agents : []),
    started_at: existing.started_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  if (status) {
    status.advisor_supervisor = supervisor;
    if (!Array.isArray(status.advisor_audit_log) || status.advisor_audit_log.length === 0) {
      status.advisor_audit_log = [{
        stage: 'session_start',
        status: 'IDLE_OK',
        approved: true,
        tokens_used: 0,
        bytes_used: 0,
        violations: [],
        timestamp: supervisor.started_at
      }];
    }
  }

  return supervisor;
}

function checkNegativeConstraints(anchorText: string, summaryText: string): string | null {
  if (!anchorText || !summaryText) return null;
  const negMatches = anchorText.matchAll(/\b(?:never|do\s+not|must\s+not|avoid|without)\s+([a-z0-9_./-]{3,32})/gi);
  const sumLower = summaryText.toLowerCase();
  for (const match of negMatches) {
    const forbidden = String(match[1] || '').toLowerCase();
    if (!forbidden || STOP_WORDS.has(forbidden)) continue;
    const violatedRe = new RegExp(`\\b(?:used|added|installed|created|switched\\s+to|implemented|running)\\s+${forbidden.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (violatedRe.test(sumLower)) {
      return forbidden;
    }
  }
  return null;
}

export function checkPlanTodoGoalDrift({
  agent = 'worker',
  status = 'in_progress',
  delegatedTodo = '',
  goal = '',
  plan = '',
  todos = [],
  summary = '',
  filesCreated = [],
  filesModified = []
}: DriftCheckInput = {}): AdvisorViolation[] {
  const violations: AdvisorViolation[] = [];
  const normAgent = normalizeAgentName(agent);
  const sumText = String(summary || '');
  const filesText = `${(filesCreated || []).join(' ')} ${(filesModified || []).join(' ')}`.toLowerCase();
  const combinedLower = `${sumText.toLowerCase()} ${filesText}`;
  const isExploratory = ['genin', 'chunin', 'kage', 'advisor'].includes(normAgent);

  if (goal && sumText) {
    if (/\b(ignored\s+the\s+goal|off[- ]goal|unrelated\s+feature|replaced\s+the\s+goal|instead\s+of\s+the\s+user)\b/i.test(sumText)) {
      violations.push({
        type: 'goal_drift',
        detail: `@${normAgent} deviated from user goal ("${String(goal).slice(0, 100)}").`
      });
    } else {
      const brokenConstraint = checkNegativeConstraints(goal, sumText);
      if (brokenConstraint) {
        violations.push({
          type: 'goal_drift',
          detail: `@${normAgent} violated goal constraint prohibiting "${brokenConstraint}".`
        });
      } else if (!isExploratory) {
        const goalTokens = extractDomainTokens(goal);
        const sumTokens = extractDomainTokens(sumText);
        if (goalTokens.length >= 4 && sumTokens.length >= 5) {
          const overlap = goalTokens.filter((t) => combinedLower.includes(t));
          if (overlap.length === 0) {
            violations.push({
              type: 'goal_drift',
              detail: `@${normAgent} output shares zero domain terms with user goal ("${String(goal).slice(0, 100)}").`
            });
          }
        }
      }
    }
  }

  if (plan && sumText) {
    if (/\b(skipped\s+plan|bypassed\s+(?:the\s+)?plan|ignored\s+plan|abandoned\s+plan|bypassed\s+gate)\b/i.test(sumText)) {
      violations.push({
        type: 'plan_drift',
        detail: `@${normAgent} bypassed or contradicted the approved plan.`
      });
    } else {
      const brokenPlanRule = checkNegativeConstraints(plan, sumText);
      if (brokenPlanRule) {
        violations.push({
          type: 'plan_drift',
          detail: `@${normAgent} violated approved plan constraint prohibiting "${brokenPlanRule}".`
        });
      }
    }
  }

  const activeTodos = Array.isArray(todos)
    ? todos.filter((t) => t && t.status !== 'completed' && (!t.agent || normalizeAgentName(t.agent) === normAgent))
    : [];
  const primaryTodo = delegatedTodo || (activeTodos[0] && (activeTodos[0].task || activeTodos[0].title)) || '';
  if (primaryTodo && sumText) {
    if (/\b(skipped\s+(?:the\s+)?todo|unrelated\s+to\s+todo|abandoned\s+(?:the\s+)?todo|instead\s+of|skipped\s+the\s+requested|unrelated\s+task|abandoned\s+the\s+original)\b/i.test(sumText)) {
      violations.push({
        type: 'todo_drift',
        detail: `@${normAgent} deviated from active TODO: "${String(primaryTodo).slice(0, 120)}".`
      });
    } else if (delegatedTodo || (status === 'completed' && activeTodos.length > 0 && !isExploratory)) {
      const todoTokens = extractDomainTokens(primaryTodo);
      const matched = todoTokens.filter((t) => combinedLower.includes(t));
      if (todoTokens.length >= 3 && matched.length === 0) {
        violations.push({
          type: 'todo_drift',
          detail: `@${normAgent} output has zero domain overlap with delegated TODO ("${String(primaryTodo).slice(0, 120)}").`
        });
      }
    }
  }

  return violations;
}
