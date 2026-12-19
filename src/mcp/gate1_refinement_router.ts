'use strict';

export interface SpecialistTask {
  id: string;
  agent: string;
  task: string;
  content?: string;
  status: string;
  priority?: string;
  parallel_group?: string;
}

const KNOWN_SPECIALIST_ALIASES: Record<string, string> = {
  akatsuki: 'akatsuki',
  tokubetsu_jonin: 'tokubetsu-jonin',
  'tokubetsu-jonin': 'tokubetsu-jonin',
  anbu: 'anbu',
  jonin: 'jonin',
  genin: 'genin',
  chunin: 'chunin',
  kage: 'kage',
  yamanaka: 'yamanaka'
};

const EXPLICIT_SECURITY_INTENT_RE =
  /\b(?:pentest|penetration\s+test(?:ing)?|security\s+(?:review|audit|scan|assessment|check|hole|analysis|testing|test|alerts?)|vuln(?:erability)?\s*(?:scan|audit|assessment|review|remediation)|zero\s+cve|cve\s+(?:audit|mapping|check|scan)|owasp(?:\s+top[- ]?10)?|nikto|nmap|red[- ]?team|blue[- ]?team|exploit\s+verification|guardian\s+scan|socket\.dev|supply[- ]?chain|postinstall|code\s+anomal(?:y|ies)|dependency\s+remediation)\b/i;

const SECURITY_CONCERN_RE =
  /\b(?:cve|owasp|xss|sqli|ssrf|idor|clickjacking|security\s+headers?|tls\/cert|exposed\s+paths?|security\s+hole|zero\s+cve|socket\.dev|security\s+alerts?|supply[- ]?chain|postinstall|code\s+anomal(?:y|ies)|dependency\s+remediation)\b/i;

const AUDIT_VERB_RE = /\b(?:review|audit|scan|check|inspect|assess|analyze|verify|test|ensure|pentest|remediat\w*|triage|mitigat\w*)\b/i;
const APP_BUILD_VERB_RE = /\b(?:build|create|scaffold|generate|develop|make|implement)\b/i;
const EXPLICIT_FRAMEWORK_RE = /\b(?:next\.?js|nextjs|sveltekit|svelte\s*5?|nuxt\.?js|nuxt|vue\s*3?|vuejs|angular|react)\b/i;

const NON_UI_BUILD_PHRASE_RE =
  /\b(?:create\s+(?:a\s+)?(?:new\s+)?(?:git\s+)?branch|make\s+(?:it\s+)?better|pnpm\s+build(?::[a-z]+)?|npm\s+run\s+build(?::[a-z]+)?|build:(?:ts|web)|build\s+(?:cache|step|script|pipeline|error|failure|fix|log|warning|artifact|ts|web))\b/gi;
const FRONTEND_APP_TARGET =
  '(?:website|web\\s*app|app(?:lication)?|dashboard|portal|store(?:front)?|e-?commerce|shop|landing\\s*page|showcase|portfolio|frontend|ui|site|spa|saas|mvp|workspace|component|page)';
const FRONTEND_FW_TOKEN =
  '(?:next\\.?js|nextjs|sveltekit|svelte\\s*5?|nuxt\\.?js|nuxt|vue\\s*3?|vuejs|angular(?:\\s*\\d+\\+?)?|react)';
const FRONTEND_BUILD_VERBS =
  '(?:build|create|scaffold|generate|develop|implement|make|design|bootstrap|init(?:ialize)?|buat|bangun)';
const DIRECT_FRONTEND_BUILD_RE = new RegExp(
  `\\b${FRONTEND_BUILD_VERBS}\\s+(?:(?:me|us|a|an|the|new|modern|responsive|production(?:-grade)?|full-?stack|interactive|minimal|sleek|clean|custom|studio)\\s+){0,5}(?:${FRONTEND_FW_TOKEN}|${FRONTEND_APP_TARGET})\\b`,
  'i'
);
const TARGET_WITH_FRAMEWORK_RE = new RegExp(
  `\\b${FRONTEND_APP_TARGET}\\b[\\s\\S]{0,120}\\b(?:using|with|in|on)\\s+${FRONTEND_FW_TOKEN}\\b`,
  'i'
);
const FRAMEWORK_APP_NOUN_RE = new RegExp(
  `\\b${FRONTEND_FW_TOKEN}\\s+(?:[\\w-]+\\s+){0,3}${FRONTEND_APP_TARGET}\\b`,
  'i'
);
const POSITIVE_BUILD_VERB_RE = new RegExp(`\\b${FRONTEND_BUILD_VERBS}\\b`, 'i');

const NON_SCAFFOLD_RE =
  /\b(?:not\s+(?:a|an)\s+(?:next\.?js|svelte|nuxt|angular|react)?\s*(?:build|scaffold|app)|do\s+not\s+create\s+any\s+app|no\s+(?:app|package\.json|worktree)|live\s+external\s+website|read-?only\s*(?:\/\s*non-?destructive)?|authorized\s+security\s+audit|socket\.dev|security\s+alerts?|supply[- ]?chain|postinstall|code\s+anomal(?:y|ies)|dependency\s+(?:remediation|replacement))\b/i;

const CODE_MUTATION_OR_BUILD_RE =
  /\b(?:implement|fix(?:es|ed|ing)?|patch(?:es|ed|ing)?|refactor|migrate|scaffold|deploy|edit|modify|update|upgrade|downgrade|add\s+(?:a\s+)?(?:new\s+)?(?:feature|endpoint|api|route|button|page|component|test|migration)|write\s+(?:unit|integration|e2e)?\s*tests?)\b/i;

const DOC_COMPOUND_MASK_RE =
  /\b(?:(?:api|architecture|vault|mcp|workflow)\s+(?:docs?|spec|documentation|reference|guide|diagrams?))\b/gi;

const UNEQUIVOCAL_ENGINEERING_MUTATION_RE =
  /\b(?:implement(?:s|ed|ing)?|fix(?:es|ed|ing)?|patch(?:es|ed|ing)?|refactor(?:s|ed|ing)?|migrat(?:e|es|ed|ing)|scaffold(?:s|ed|ing)?|deploy(?:s|ed|ing)?|upgrad(?:e|es|ed|ing)|downgrad(?:e|es|ed|ing)|debug(?:s|ged|ging)?|add\s+(?:a\s+)?(?:new\s+)?(?:feature|endpoint|api|route|button|page|component|test|migration)|write\s+(?:unit|integration|e2e)?\s*tests?)\b/i;

const GENERIC_MUTATION_VERB_RE = /\b(?:edit(?:s|ed|ing)?|modif(?:y|ies|ied|ying)|updat(?:e|es|ed|ing))\b/i;

const ENGINEERING_CODE_TARGET_RE =
  /\b(?:bugs?|regression|backend|frontend|database|schema|sqlite|sql|endpoint|server|middleware|component|routing|delegation|orchestrator|sannin|search|fts|vector|mcp|workflow|code|module|modules|function|class|script|tests?|docker|ci\/cd|typescript|python|rust|golang|vault|next\.?js|nextjs|sveltekit|svelte\s*5?|nuxt\.?js|nuxt|vue\s*3?|vuejs|angular|react)\b|\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|svelte|vue|sql)\b/i;

const CODEBASE_REVIEW_TARGET_RE = /\b(?:code\s*base|codebase|repo|repository|architecture|project)\b/i;

const REPORT_ARTIFACT_RE =
  /(?:\b(?:pdf|docx|pptx|xlsx)\b|\.(?:pdf|docx|pptx|xlsx)\b|konoha\.(?:document_create|presentation_create|spreadsheet_create)|(?:generate|create|produce|write|give\s+(?:me\s+)?(?:a\s+)?)\s*(?:publication-grade\s+)?(?:security\s+)?report\b)/i;

const ARTIFACT_PATH_RE = /\b(?:docs|reports?|output|artifacts?)\/[\w./-]+\.(?:pdf|docx|pptx|xlsx|md)\b/i;

const SIGNAL_OVERRIDE_TABLE: ReadonlyArray<[readonly string[], string]> = [
  [['buffer overflow', 'memory allocator', 'memory leak', 'allocator', 'segfault', 'core dump', 'valgrind', 'clang', 'c++'], 'anbu'],
  [['prd', 'write a prd', 'technical doc', 'write the doc', 'draft the doc', 'write docs', 'write a spec'], 'tokubetsu_jonin'],
  [['text-to-3d', 'image-to-3d', 'forma-3d', 'forma 3d', 'manifold-3d', 'export glb', '3d model', '2d anime', 'cinematic 2d', 'pure script 3d', 'pure script 2d'], 'yamanaka'],
  [['security audit', 'penetration test', 'pentest', 'red team', 'blue team', 'vulnerability scan', 'vuln scan', 'cve audit', 'owasp', 'security review', 'exploit verification', 'guardian scan', 'security assessment', 'cve', 'zero cve', 'security hole', 'vulnerability', 'socket.dev', 'security alert', 'security alerts', 'supply-chain', 'supply chain', 'postinstall', 'code anomaly', 'dependency remediation'], 'akatsuki']
];

export function resolveSignalOverrideAgent(
  promptLower: string,
  hasPhrase: (text: string, phrase: string) => boolean
): string | null {
  const mutatesCode = hasEngineeringCodeMutationIntent(promptLower);
  let bestAgent: string | null = null;
  let bestScore = 0;
  for (const [signals, agent] of SIGNAL_OVERRIDE_TABLE) {
    if (agent === 'tokubetsu_jonin' && mutatesCode) continue;
    const score = signals.reduce((acc, sig) => acc + (hasPhrase(promptLower, sig) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      bestAgent = agent;
    }
  }
  return bestAgent;
}

export function normalizeSpecialistId(agent: string): string {
  const key = String(agent || '').trim().toLowerCase().replace(/^@/, '');
  return KNOWN_SPECIALIST_ALIASES[key] || key.replace(/_/g, '-');
}

export function normalizeDbAgentId(agent: string): string {
  return normalizeSpecialistId(agent).replace(/-/g, '_');
}

export function hasNonScaffoldConstraint(text: string): boolean {
  return NON_SCAFFOLD_RE.test(String(text || ''));
}

export function maskDocCompoundPhrases(text: string): string {
  return String(text || '').replace(DOC_COMPOUND_MASK_RE, ' ');
}

export function hasCodeMutationOrBuildIntent(text: string): boolean {
  const src = String(text || '').trim();
  if (!src) return false;
  if (CODE_MUTATION_OR_BUILD_RE.test(src)) return true;
  return APP_BUILD_VERB_RE.test(src) && EXPLICIT_FRAMEWORK_RE.test(src);
}

export function hasEngineeringCodeMutationIntent(text: string): boolean {
  const masked = maskDocCompoundPhrases(text).trim();
  if (!masked) return false;
  if (UNEQUIVOCAL_ENGINEERING_MUTATION_RE.test(masked)) return true;
  if (APP_BUILD_VERB_RE.test(masked) && EXPLICIT_FRAMEWORK_RE.test(masked)) return true;
  return GENERIC_MUTATION_VERB_RE.test(masked) && ENGINEERING_CODE_TARGET_RE.test(masked);
}

export function hasReadOnlyReviewIntent(text: string): boolean {
  const src = String(text || '').trim();
  if (!src) return false;
  if (hasCodeMutationOrBuildIntent(src)) return false;
  return AUDIT_VERB_RE.test(src) && CODEBASE_REVIEW_TARGET_RE.test(src);
}

export function hasFrontendScaffoldIntent(text: string): boolean {
  const src = String(text || '').trim();
  if (!src || hasNonScaffoldConstraint(src)) return false;
  const masked = src.replace(NON_UI_BUILD_PHRASE_RE, ' ');
  if (DIRECT_FRONTEND_BUILD_RE.test(masked)) return true;
  if (!POSITIVE_BUILD_VERB_RE.test(masked)) return false;
  return TARGET_WITH_FRAMEWORK_RE.test(masked) || FRAMEWORK_APP_NOUN_RE.test(masked);
}

export function isSecurityAuditIntent(text: string): boolean {
  const src = String(text || '').trim();
  if (!src) return false;
  if (EXPLICIT_SECURITY_INTENT_RE.test(src)) return true;
  if (SECURITY_CONCERN_RE.test(src) && AUDIT_VERB_RE.test(src)) {
    if (!hasFrontendScaffoldIntent(src)) return true;
  }
  return false;
}

export function detectArtifactOutputIntent(rawText: string): {
  wantsReport: boolean;
  format: string | null;
  targetPath: string | null;
} {
  const src = String(rawText || '');
  const pathMatch = ARTIFACT_PATH_RE.exec(src);
  const extMatch = /\.(pdf|docx|pptx|xlsx)\b|\b(pdf|docx|pptx|xlsx)\b/i.exec(src);
  const wantsReport = Boolean(pathMatch || REPORT_ARTIFACT_RE.test(src));
  const format = extMatch ? (extMatch[1] || extMatch[2] || '').toLowerCase() : null;
  return {
    wantsReport,
    format: format || null,
    targetPath: pathMatch ? pathMatch[0] : null
  };
}

export function parseExplicitRefinementAgents(refinement: string): string[] {
  const src = String(refinement || '');
  if (!src.trim()) return [];
  const found: string[] = [];
  const re = /(?:^|[\s(,;:])(?:route\s+to\s+|assign\s+to\s+|delegate\s+to\s+)?(?:@|\/)(akatsuki|tokubetsu[-_]jonin|anbu|jonin|genin|chunin|kage|yamanaka)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(src)) !== null) {
    const prefixStart = Math.max(0, match.index - 24);
    const contextBefore = src.slice(prefixStart, match.index).toLowerCase();
    if (/\b(?:not|never|avoid|exclude|skip|no)\s+$/.test(contextBefore)) continue;
    const normalized = normalizeSpecialistId(match[1]);
    if (!found.includes(normalized)) found.push(normalized);
  }
  return found;
}

export function resolveGate1RefinementRouting(
  prompt: string,
  refinement: string,
  fallbackLead: string
): {
  leadAgent: string;
  explicitAgents: string[];
  nonScaffold: boolean;
  securityAudit: boolean;
  artifact: ReturnType<typeof detectArtifactOutputIntent>;
} {
  const combined = `${prompt || ''}\n${refinement || ''}`.trim();
  const explicitFromRefinement = parseExplicitRefinementAgents(refinement);
  const explicitFromPrompt = explicitFromRefinement.length > 0 ? [] : parseExplicitRefinementAgents(prompt);
  const explicitAgents = explicitFromRefinement.length > 0 ? explicitFromRefinement : explicitFromPrompt;
  const nonScaffold = hasNonScaffoldConstraint(combined);
  const securityAudit = isSecurityAuditIntent(combined);
  const artifact = detectArtifactOutputIntent(combined);
  const reviewOnly = hasReadOnlyReviewIntent(combined);
  const mutatesCode = hasEngineeringCodeMutationIntent(combined);

  let leadAgent = normalizeSpecialistId(fallbackLead || 'anbu');
  if (explicitAgents.length > 0) {
    leadAgent = explicitAgents[0];
  } else if (securityAudit) {
    leadAgent = 'akatsuki';
  } else if (artifact.wantsReport && (nonScaffold || reviewOnly || !mutatesCode)) {
    leadAgent = 'tokubetsu-jonin';
  } else if (reviewOnly && (leadAgent === 'anbu' || leadAgent === 'jonin')) {
    leadAgent = 'genin';
  } else if (nonScaffold && leadAgent === 'jonin') {
    leadAgent = 'kage';
  }

  return {
    leadAgent,
    explicitAgents,
    nonScaffold: nonScaffold || reviewOnly || (artifact.wantsReport && !mutatesCode),
    securityAudit,
    artifact
  };
}

export function applyGate1RefinementToStatus(
  status: Record<string, unknown>,
  feedbackNotes: string
): void {
  const rerouted = resolveGate1RefinementRouting(
    String(status.prompt || ''),
    feedbackNotes,
    String(status.selected_agent || status.assigned_agent || 'kage')
  );
  status.plan_approved = false;
  status.hitl_gate = null;
  status.phase = 'plan';
  status.assigned_agent = rerouted.leadAgent;
  status.selected_agent = rerouted.leadAgent;
  const hasFeedback = Boolean(String(feedbackNotes || '').trim());
  if (hasFeedback || rerouted.nonScaffold || rerouted.securityAudit || rerouted.explicitAgents.length > 0) {
    delete status.plan;
    status.tasks = [];
    if (rerouted.explicitAgents.length > 1) {
      status.parallel_workstreams = rerouted.explicitAgents.map((a) => ({
        agent: a,
        domain: a === 'akatsuki' ? 'security' : (a === 'tokubetsu-jonin' ? 'documentation' : 'specialist'),
        ready_to_dispatch: true
      }));
    }
  }
  status.current_dispatch = null;
  status.plan_rejected_count = (typeof status.plan_rejected_count === 'number' ? status.plan_rejected_count : 0) + 1;
  if (feedbackNotes) status.plan_refinement = feedbackNotes;
}

export function buildDomainSpecializedTasks(opts: {
  goal: string;
  leadAgent: string;
  refinement: string;
  explicitAgents?: string[];
  parallelWorkstreams?: Array<{ agent?: string; domain?: string; task?: string; parallel_group?: string }>;
  artifact?: ReturnType<typeof detectArtifactOutputIntent>;
}): SpecialistTask[] | null {
  const lead = normalizeSpecialistId(opts.leadAgent);
  const combined = `${opts.goal}\n${opts.refinement || ''}`;
  const artifact = opts.artifact || detectArtifactOutputIntent(combined);
  const explicitAgents = (opts.explicitAgents || []).map(normalizeSpecialistId);
  const securityAudit = isSecurityAuditIntent(combined) || lead === 'akatsuki';
  const workstreams = Array.isArray(opts.parallelWorkstreams) ? opts.parallelWorkstreams : [];
  const wantsDoc = artifact.wantsReport || explicitAgents.includes('tokubetsu-jonin')
    || workstreams.some((w) => normalizeSpecialistId(w.agent || '') === 'tokubetsu-jonin');
  const docTarget = artifact.targetPath ? ` at \`${artifact.targetPath}\`` : '';
  const fmtLabel = artifact.format ? artifact.format.toUpperCase() : 'document';

  if (securityAudit) {
    const scopeNote = opts.refinement ? ` Scope constraints: ${opts.refinement}` : '';
    const tasks: SpecialistTask[] = [
      {
        id: 'task_1',
        agent: 'akatsuki',
        task: `Run authorized non-destructive security reconnaissance, headers/TLS/OWASP Top-10 checks, and CVE mapping for: ${opts.goal}.${scopeNote}`,
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_2',
        agent: 'akatsuki',
        task: `Synthesize verified vulnerability findings with severity ratings, affected stack components, and concrete remediation steps (zero fabricated CVEs or unverified claims).`,
        status: 'pending',
        priority: 'high'
      }
    ];
    if (wantsDoc) {
      tasks.push({
        id: 'task_3',
        agent: 'tokubetsu-jonin',
        task: `Generate publication-grade ${fmtLabel} security report${docTarget} via \`konoha.document_create\` using only verified \`@akatsuki\` findings.`,
        status: 'pending',
        priority: 'high'
      });
    }
    tasks.push({
      id: `task_${tasks.length + 1}`,
      agent: 'kage',
      task: 'Verify report evidence accuracy, zero-AI-slop hygiene (0 findings), and complete Kage final delivery gate (>= 98% confidence).',
      status: 'pending',
      priority: 'medium'
    });
    return tasks;
  }

  if (lead === 'chunin') {
    const tasks: SpecialistTask[] = [
      {
        id: 'task_1',
        agent: 'chunin',
        task: `Gather primary documentation, benchmarks, and verifiable citations for: ${opts.goal}`,
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_2',
        agent: wantsDoc ? 'tokubetsu-jonin' : 'chunin',
        task: wantsDoc
          ? `Produce cited ${fmtLabel} deliverable${docTarget} grounded strictly in verified \`@chunin\` sources.`
          : `Cross-verify gathered evidence and produce a cited synthesis addressing: ${opts.goal}`,
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_3',
        agent: 'kage',
        task: 'Verify citation accuracy, zero unverified claims, and complete Kage final delivery gate (>= 98% confidence).',
        status: 'pending',
        priority: 'medium'
      }
    ];
    return tasks;
  }

  if (lead === 'tokubetsu-jonin') {
    return [
      {
        id: 'task_1',
        agent: 'genin',
        task: `Collect verified source facts, code paths, and metrics needed for: ${opts.goal}`,
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_2',
        agent: 'tokubetsu-jonin',
        task: `Author publication-grade ${fmtLabel} artifact${docTarget} with zero AI slop and verified facts for: ${opts.goal}`,
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_3',
        agent: 'kage',
        task: 'Verify document quality, factual accuracy, and complete Kage final delivery gate (>= 98% confidence).',
        status: 'pending',
        priority: 'medium'
      }
    ];
  }

  if (lead === 'yamanaka') {
    return [
      {
        id: 'task_1',
        agent: 'yamanaka',
        task: `Synthesize pure-script 2D cinematic art/video or headless Forma-3D watertight geometry/image/video for: ${opts.goal}`,
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_2',
        agent: 'yamanaka',
        task: 'Run artistic quality refinement, Forma-3D manifold/render verification (zero Blender), and pure-script media export.',
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_3',
        agent: 'kage',
        task: 'Verify creative/spatial deliverables and complete Kage final delivery gate (>= 98% confidence).',
        status: 'pending',
        priority: 'medium'
      }
    ];
  }

  if (lead === 'genin' || (lead === 'kage' && hasReadOnlyReviewIntent(combined) && !wantsDoc)) {
    return [
      {
        id: 'task_1',
        agent: 'genin',
        task: `Inspect workspace architecture, entrypoints, dependencies, and risk hotspots in read-only mode for: ${opts.goal}`,
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_2',
        agent: lead,
        task: `Synthesize verified findings, call paths, and concrete recommendations grounded in observed files for: ${opts.goal}`,
        status: 'pending',
        priority: 'high'
      },
      {
        id: 'task_3',
        agent: 'kage',
        task: 'Verify evidence accuracy, zero fabricated claims, and complete Kage final delivery gate (>= 98% confidence).',
        status: 'pending',
        priority: 'medium'
      }
    ];
  }

  return null;
}

const PLAN_STOP_WORDS = new Set([
  'about', 'after', 'again', 'agent', 'agents', 'already', 'also', 'always', 'because', 'before',
  'being', 'broken', 'build', 'change', 'changes', 'check', 'client', 'clients', 'code', 'create',
  'current', 'deep', 'ensure', 'every', 'feature', 'file', 'files', 'find', 'finding', 'fixed',
  'fixing', 'from', 'full', 'have', 'here', 'into', 'issue', 'issues', 'just', 'konoha', 'make',
  'more', 'need', 'needs', 'never', 'only', 'other', 'please', 'project', 'prompt', 'properly',
  'really', 'report', 'reported', 'rule', 'rules', 'should', 'some', 'still', 'task', 'tasks',
  'that', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'update', 'updated', 'using',
  'version', 'wait', 'want', 'what', 'when', 'where', 'which', 'while', 'whole', 'will', 'with',
  'work', 'working', 'workflow', 'workflows', 'your', 'zero'
]);

const VERSION_TOKEN_RE = /^v?\d+\.\d+(?:\.\d+)?(?:-[a-z0-9.]+)?$/i;

function _extractDomainTokens(text: string): string[] {
  const cleaned = String(text || '')
    .replace(/^(?:\/?konoha\b|\/?@(?:sannin|kage|genin|jonin|anbu|chunin|akatsuki|tokubetsu[-_]jonin|yamanaka)\b)\s*/i, '')
    .toLowerCase();
  const matches = cleaned.match(/[a-z0-9][a-z0-9._/-]{3,}/g) || [];
  const unique: string[] = [];
  for (const tok of matches) {
    const norm = tok.replace(/^[._/-]+|[._/-]+$/g, '');
    if (norm.length < 4 || PLAN_STOP_WORDS.has(norm) || /^\d+$/.test(norm) || VERSION_TOKEN_RE.test(norm)) continue;
    if (!unique.includes(norm)) unique.push(norm);
  }
  return unique;
}

/**
 * Pure lexical overlap helper kept for unit tests; Gate 1 runtime ownership
 * relies on `isWorkspacePlanOwnedByTask` (task ID + prompt SHA-256) instead.
 */
export function workspacePlanMatchesPrompt(planContent: string, rawPrompt: string): boolean {
  const promptTokens = _extractDomainTokens(rawPrompt);
  if (promptTokens.length === 0) return false;
  const planLower = String(planContent || '').toLowerCase();
  const firstHeading = (String(planContent || '').match(/^#\s+(.+)$/m)?.[1] || '').toLowerCase();
  let hits = 0;
  let headingHits = 0;
  for (const tok of promptTokens) {
    if (planLower.includes(tok)) hits += 1;
    if (firstHeading && firstHeading.includes(tok)) headingHits += 1;
  }
  const ratio = hits / promptTokens.length;
  if (promptTokens.length === 1) return hits >= 1 && (!firstHeading || headingHits >= 1);
  if (promptTokens.length === 2) return hits === 2 || (hits >= 1 && (!firstHeading || headingHits >= 1));
  if (promptTokens.length === 3) return hits >= 2;
  return hits >= 2 && ratio >= 0.45;
}

/**
 * Splits a multi-sentence or multi-clause user prompt into concrete requirement
 * statements so PLAN.md captures every distinct item the user requested.
 */
export function extractPromptRequirementClauses(goal: string): string[] {
  const raw = String(goal || '').trim();
  if (!raw) return [];
  const pieces = raw
    .split(/(?:\r?\n+|\.(?=\s+[A-Za-z0-9/])|;\s+)/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((s) => s.length >= 12);
  const deduped: string[] = [];
  for (const piece of pieces) {
    const clipped = piece.length > 260 ? `${piece.slice(0, 257)}...` : piece;
    if (!deduped.some((existing) => existing.toLowerCase() === clipped.toLowerCase())) {
      deduped.push(clipped);
    }
    if (deduped.length >= 12) break;
  }
  return deduped;
}
