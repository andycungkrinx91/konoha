'use strict';

import * as crypto from 'node:crypto';

const { sanitizePromptForRouting, stripExclusionClauses } = require('./sannin_keyword_scoring') as typeof import('./sannin_keyword_scoring');
const {
  detectArtifactOutputIntent,
  isSecurityAuditIntent
} = require('./gate1_refinement_router') as typeof import('./gate1_refinement_router');

interface WorkstreamEntry {
  agent: string;
  domain: string;
  ready_to_dispatch: boolean;
  task?: string;
}

interface ParsedInvocation {
  invocationMode: string;
  explicitSlash: boolean;
  targetAgent: string | null;
  cleanPrompt: string;
}

const DIRECT_SUBAGENTS = new Set([
  'genin', 'chunin', 'kage', 'tokubetsu_jonin', 'anbu', 'jonin', 'akatsuki', 'yamanaka'
]);

/** True when the user explicitly invoked `/konoha`, `/@konoha`, or `@konoha` (preserving Gate 1/2 SDLC lifecycle). */
function isExplicitKonohaOrchestratorPrompt(prompt = ''): boolean {
  if (!prompt || typeof prompt !== 'string') return false;
  const trimmed = prompt.trim().replace(/^@sannin\b:?\s*/i, '');
  return /^(?:\/@?konoha|@konoha)(?::\s*|\s+|$)/i.test(trimmed) || /^Run the Konoha workflow for:/i.test(trimmed);
}

function parseKonohaCommandInvocation(prompt = ''): ParsedInvocation {
  if (!prompt || typeof prompt !== 'string') {
    return { invocationMode: 'konoha_orchestrator', explicitSlash: false, targetAgent: null, cleanPrompt: '' };
  }
  const trimmed = prompt.trim().replace(/^@sannin\b:?\s*/i, '');
  const cmdMatch = trimmed.match(/^(?:\/@?([a-zA-Z0-9_-]+)|@(konoha|sannin|genin|chunin|kage|tokubetsu[-_]jonin|anbu|jonin|akatsuki|yamanaka))(?::\s*([\s\S]*)|\s+([\s\S]*)|())$/i);
  if (!cmdMatch) {
    return { invocationMode: 'konoha_orchestrator', explicitSlash: false, targetAgent: null, cleanPrompt: trimmed };
  }
  const rawToken = cmdMatch[1] || cmdMatch[2] || '';
  const rawCmd = rawToken.toLowerCase().replace(/-/g, '_');
  const rest = (cmdMatch[3] ?? cmdMatch[4] ?? '').trim();
  if (rawCmd === 'konoha' || rawCmd === 'sannin') {
    return {
      invocationMode: 'konoha_orchestrator',
      explicitSlash: true,
      targetAgent: null,
      cleanPrompt: rest || trimmed.replace(/^(?:\/@?(konoha|sannin)|@konoha)\b:?\s*/i, '').trim()
    };
  }
  if (DIRECT_SUBAGENTS.has(rawCmd)) {
    return { invocationMode: 'direct_subagent', explicitSlash: true, targetAgent: rawCmd, cleanPrompt: rest || trimmed };
  }
  return { invocationMode: 'konoha_orchestrator', explicitSlash: false, targetAgent: null, cleanPrompt: trimmed };
}

function classifyExecutionTrack(prompt = ''): string {
  if (!prompt || typeof prompt !== 'string') return 'full_sdlc';
  const parsed = parseKonohaCommandInvocation(prompt);
  if (parsed.invocationMode === 'direct_subagent') return 'fast_track';
  // Explicit `/konoha` or `@konoha` always enters the full HITL SDLC lifecycle
  // (Gate 1 Plan Approval -> delegation -> Gate 2 Delivery Sign-Off) even on
  // short or single-fix prompts; `/sannin` without `/konoha` retains fast_track heuristics.
  if (isExplicitKonohaOrchestratorPrompt(prompt)) return 'full_sdlc';
  const p = (parsed.cleanPrompt || prompt).trim();
  const pLower = p.toLowerCase();
  if (
    pLower.startsWith('fast_track:') ||
    pLower.startsWith('[fast_track]') ||
    pLower.startsWith('direct:') ||
    pLower.startsWith('[direct]')
  ) return 'fast_track';
  if (
    pLower.startsWith('full_sdlc:') ||
    pLower.startsWith('[full_sdlc]') ||
    pLower.startsWith('sdlc:')
  ) return 'full_sdlc';
  if (/^\/@?[a-zA-Z_-]+(?:\s+|$)/.test(p)) return 'fast_track';

  const isSmallBugFix = /\b(fix typo|fix spelling|rename variable|remove log|comment out|update version|bump version|typo fix|quick fix)\b/i.test(p);
  const isHeavyBuildVerb = /\b(build|create|design|refactor|architect|implement|migrate)\b/i.test(p);
  if (isSmallBugFix && !isHeavyBuildVerb) return 'fast_track';

  const isFullSdlcSignal = /\b(build|create|design|refactor|architect|implement|microservice|fullstack|marketplace|subsystem|greenfield|pipeline|system|lifecycle|architecture|website|web\s*app|landing\s*page|storefront|frontend|portfolio|dashboard|e-?commerce)\b/i.test(p);
  if (isFullSdlcSignal) return 'full_sdlc';

  const wordCount = p.split(/\s+/).filter(Boolean).length;
  const isDirectDevopsOrSearch = /\b(search for|lookup|find symbol|query|check logs|status of|restart|ping|inspect error|question|explain)\b/i.test(p);

  const isImplementationWork = /\b(add|implement|create|build|write|fix|migrate|refactor|update|remove|delete|rename|move|extract|convert|replace|integrate|wire|hook|connect|upgrade|downgrade|install|configure|setup|set|make|support|enable|disable|handle|validate|parse|render|display|store|fetch|send|persist|deploy|test|cover|document)\b/i.test(p);
  if (isImplementationWork) return 'full_sdlc';
  if (isDirectDevopsOrSearch) return 'fast_track';
  if (wordCount <= 12) return 'fast_track';
  return 'full_sdlc';
}

function _matchClausesForDomain(clauses: string[], re: RegExp, fallback: string): string {
  const matched = clauses.filter((c) => re.test(c));
  if (matched.length === 0) return fallback;
  return matched.slice(0, 3).join(' | ');
}

function detectParallelWorkstreams(prompt = ''): WorkstreamEntry[] {
  if (!prompt || typeof prompt !== 'string') return [];
  const p = sanitizePromptForRouting(prompt);
  if (!p) return [];
  const securityAudit = isSecurityAuditIntent(p);
  const artifact = detectArtifactOutputIntent(stripExclusionClauses(prompt));
  const clauses = prompt
    .replace(/^(?:\/?konoha\b|\/?@sannin\b)\s*/i, '')
    .split(/(?:\r?\n+|\.(?=\s+[A-Za-z0-9/])|;\s+)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 10);
  const workstreams: WorkstreamEntry[] = [];
  const add = (agent: string, domain: string, re: RegExp, fallback: string): void => {
    if (workstreams.some((w) => w.agent === agent)) return;
    workstreams.push({ agent, domain, ready_to_dispatch: true, task: _matchClausesForDomain(clauses, re, fallback) });
  };
  const geninRe = /\b(explore|trace|map dependencies|symbol search|codebase survey|scout|genin)\b/i;
  if (geninRe.test(p)) add('genin', 'exploration', geninRe, 'Inspect affected modules, call flows, and regressions in read-only mode');
  const chuninRe = /\b(research|benchmark|rfc|upstream docs|literature|compare libraries|citation|chunin)\b/i;
  if (chuninRe.test(p)) add('chunin', 'research', chuninRe, 'Verify upstream documentation, library APIs, and technical references');
  const kageRe = /\b(architecture review|system design|threat model review|adr|risk assessment|kage)\b/i;
  if (kageRe.test(p)) add('kage', 'architecture', kageRe, 'Audit architecture boundaries, workflow gates, and final delivery quality');
  const joninRe = /\b(frontend|web\s*ui|ui|css|html|tailwind|component|react|vue|svelte|page|screen|menu|client-side|jonin)\b/i;
  if (!securityAudit && joninRe.test(p)) add('jonin', 'frontend', joninRe, 'Implement and verify Web UI pages, components, and client flows');
  const anbuRe = /\b(backend|api|database|db|migration|endpoint|server|controller|service|sql|schema|postgres|redis|telegram|langgraph|langchain|debug|debugging|bug\s*fix|bug\s*finding|worker|queue|docker|branch|anbu|sannin)\b/i;
  if (!securityAudit && anbuRe.test(p)) add('anbu', 'backend', anbuRe, 'Debug and fix backend, Telegram, queue worker, and LangGraph/LangChain workflow defects');
  const docRe = /\b(docs|documentation|user guide|api spec|readme|architecture doc|tutorial|manual|pdf|docx|pptx|xlsx|report|diagram|drawio|assets|skills|tokubetsu[-_ ]?jonin)\b/i;
  if (artifact.wantsReport || docRe.test(p)) add('tokubetsu-jonin', 'documentation', docRe, 'Audit and update docs, diagrams, drawio sources, manual book, skills, and README');
  const akatsukiRe = /\b(security audit|security review|security scan|security hole|penetration test|pentest|red team|blue team|vulnerability|cve|owasp|threat model|xss|sqli|ssrf|idor|nikto|nmap|hardening|akatsuki)\b/i;
  if (securityAudit || akatsukiRe.test(p)) add('akatsuki', 'security', akatsukiRe, 'Run security workflow and guardrail verification');
  const yamanakaRe = /\b(yamanaka|3d model|3d art|2d art|2d\/3d|three\.js|threejs|forma|manifold|glb|gltf|spatial asset|anime|cinematic|video 2d|image 2d)\b/i;
  if (yamanakaRe.test(p)) add('yamanaka', 'creative_2d_3d', yamanakaRe, 'Fix and unlock Yamanaka pure-script 2D/3D image & video creative workflows with headless Forma 3D');
  return workstreams;
}

function computeFlowHash(sessionId?: string | null, taskId?: string | null, prompt?: string | null): string {
  const cleanPrompt = (prompt || '').trim().replace(/\s+/g, ' ');
  const normPrompt = cleanPrompt.length > 300
    ? `${cleanPrompt.slice(0, 180)}...${cleanPrompt.slice(-100)}`
    : cleanPrompt;
  const raw = `${sessionId || 'default'}:${taskId || 'root'}:${normPrompt}`;
  return crypto.createHash('sha256').update(raw).digest('hex').substring(0, 12);
}

const SURGICAL_BUGFIX_INTENT_RE =
  /\b(?:fix(?:es|ed|ing)?|bug(?:s|fix)?|issue|regression|patch(?:es|ed|ing)?|error|crash(?:es|ed|ing)?|exception|traceback|fail(?:s|ed|ing|ure)?|broken|incorrect(?:ly)?|wrong(?:ly)?|prevent|ensure|guard|handle|respect|preserve|instead\s+of|rather\s+than)\b|(?:Traceback\s+\(most\s+recent\s+call\s+last\)|AssertionError|TypeError|ValueError|AttributeError|KeyError|IndexError)/i;

function classifyEditDiscipline(prompt?: string | null): 'surgical' | 'standard' {
  if (!prompt || typeof prompt !== 'string') return 'standard';
  const text = prompt.trim();
  if (!text) return 'standard';
  const { hasExplicitRefactorIntent } = require('../workflow/kage-reviewer/sdlc_readiness') as typeof import('../workflow/kage-reviewer/sdlc_readiness');
  if (hasExplicitRefactorIntent(text)) return 'standard';
  return SURGICAL_BUGFIX_INTENT_RE.test(text) ? 'surgical' : 'standard';
}

function isPendingGateStatus(status: Record<string, unknown> | null | undefined): { isGate1: boolean; isGate2: boolean } {
  if (!status || typeof status !== 'object') return { isGate1: false, isGate2: false };
  const isGate1 = status.phase === 'plan_approval' || (
    (status.hitl_gate === 'Gate 1 (Plan Approval)' || status.hitl_gate === 'plan_approval' || status.hitl_gate === 'pending_plan_approval') &&
    !status.plan_approved
  );
  const isGate2 = status.phase === 'delivery_signoff' || (
    (status.hitl_gate === 'Gate 2 (Delivery Sign-Off)' || status.hitl_gate === 'delivery_signoff' || status.hitl_gate === 'pending_human_signoff') &&
    !status.human_signed_off
  );
  return { isGate1, isGate2 };
}

function isExplicitGateAnswerInput(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  if (typeof raw === 'number') return raw === 1 || raw === 2 || raw === 3;
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    return obj.choice !== undefined || obj.action !== undefined || obj.gate_action !== undefined || obj.gate_choice !== undefined;
  }
  const lower = String(raw).trim().toLowerCase().replace(/_/g, ' ');
  if (!lower) return false;
  return (
    /^[123](?:[.\s:]|$)/.test(lower) ||
    /^(?:approve|compact\b|sign\s*off|reject\b|regenerate\b|remediat\w*|refine\b|input\s+refine|input\s+your\s+own\s+choice|custom$)/.test(lower)
  );
}

function pickValidClient(...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const trimmed = c.trim();
      if (trimmed && trimmed !== 'unattributed' && trimmed !== 'unknown') return trimmed;
    }
  }
  return '';
}

function cleanStaleTaskArtifactsIfChanged<T extends Record<string, unknown>>(
  prompt: string | null | undefined,
  resolvedTaskDir: string,
  status: T,
  options: Record<string, unknown> = {},
  saveStatusFn?: (dir: string, st: T) => void
): T {
  const pending = isPendingGateStatus(status);
  if (pending.isGate1 || pending.isGate2) return status;
  if (options?.choice || options?.gate_action || options?.gateChoice || options?.hitl_choice || isExplicitGateAnswerInput(prompt)) {
    return status;
  }
  if (status.plan_approved && status.phase !== 'done' && status.status !== 'completed') {
    return status;
  }
  const norm = (s: string | null | undefined): string => (s || '').replace(/\r\n/g, '\n').trim();
  const statusPrompt = typeof status.prompt === 'string' ? status.prompt : '';
  if (prompt && statusPrompt && norm(prompt) !== norm(statusPrompt)) {
    delete status.plan;
    delete status.findings;
    delete status.exploration_evidence;
    (status as Record<string, unknown>).tasks = [];
    (status as Record<string, unknown>).current_dispatch = null;
    (status as Record<string, unknown>).plan_approved = false;
    if (typeof saveStatusFn === 'function') saveStatusFn(resolvedTaskDir, status);
  }
  return status;
}

function mergeGate1WorkflowOutput(
  g1Res: Record<string, unknown> | null | undefined,
  status: Record<string, unknown>,
  wfRaw: string
): string {
  try {
    const parsedWf = JSON.parse(wfRaw) as Record<string, unknown> | null;
    if (parsedWf && typeof parsedWf === 'object') {
      if (g1Res?.compaction || status.compaction) parsedWf.compaction = g1Res?.compaction || status.compaction;
      if (g1Res?.todos) parsedWf.todos = g1Res.todos;
      if (g1Res?.walkthrough_steps) parsedWf.walkthrough_steps = g1Res.walkthrough_steps;
      if (g1Res?.client_todo_directive) parsedWf.client_todo_directive = g1Res.client_todo_directive;
      return JSON.stringify(parsedWf);
    }
  } catch (_) { /* return raw */ }
  return wfRaw;
}

export {
  parseKonohaCommandInvocation,
  classifyExecutionTrack,
  classifyEditDiscipline,
  detectParallelWorkstreams,
  computeFlowHash,
  isPendingGateStatus,
  isExplicitGateAnswerInput,
  pickValidClient,
  cleanStaleTaskArtifactsIfChanged,
  mergeGate1WorkflowOutput
};
export type { ParsedInvocation, WorkstreamEntry };