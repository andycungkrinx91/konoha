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
  /\b(?:pentest|penetration\s+test(?:ing)?|security\s+(?:review|audit|scan|assessment|check|hole|analysis|testing|test)|vuln(?:erability)?\s*(?:scan|audit|assessment|review)|zero\s+cve|cve\s+(?:audit|mapping|check|scan)|owasp(?:\s+top[- ]?10)?|nikto|nmap|red[- ]?team|blue[- ]?team|exploit\s+verification|guardian\s+scan)\b/i;

const SECURITY_CONCERN_RE =
  /\b(?:cve|owasp|xss|sqli|ssrf|idor|clickjacking|security\s+headers?|tls\/cert|exposed\s+paths?|security\s+hole|zero\s+cve)\b/i;

const AUDIT_VERB_RE = /\b(?:review|audit|scan|check|inspect|assess|analyze|verify|test|ensure|pentest)\b/i;
const APP_BUILD_VERB_RE = /\b(?:build|create|scaffold|generate|develop|make|implement)\b/i;
const EXPLICIT_FRAMEWORK_RE = /\b(?:next\.?js|nextjs|sveltekit|svelte\s*5?|nuxt\.?js|nuxt|vue\s*3?|vuejs|angular|react)\b/i;

const NON_SCAFFOLD_RE =
  /\b(?:not\s+(?:a|an)\s+(?:next\.?js|svelte|nuxt|angular|react)?\s*(?:build|scaffold|app)|do\s+not\s+create\s+any\s+app|no\s+(?:app|package\.json|worktree)|live\s+external\s+website|read-?only\s*(?:\/\s*non-?destructive)?|authorized\s+security\s+audit)\b/i;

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
  [['security audit', 'penetration test', 'pentest', 'red team', 'blue team', 'vulnerability scan', 'vuln scan', 'cve audit', 'owasp', 'security review', 'exploit verification', 'guardian scan', 'security assessment', 'cve', 'zero cve', 'security hole', 'vulnerability'], 'akatsuki']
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

export function isSecurityAuditIntent(text: string): boolean {
  const src = String(text || '').trim();
  if (!src) return false;
  if (EXPLICIT_SECURITY_INTENT_RE.test(src)) return true;
  if (SECURITY_CONCERN_RE.test(src) && AUDIT_VERB_RE.test(src)) {
    const buildsUi = APP_BUILD_VERB_RE.test(src) && EXPLICIT_FRAMEWORK_RE.test(src);
    if (!buildsUi) return true;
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
  'about', 'after', 'again', 'agent', 'agents', 'already', 'also', 'always', 'assets', 'base',
  'because', 'before', 'being', 'branch', 'broken', 'build', 'bump', 'change', 'changes', 'check',
  'client', 'clients', 'code', 'commit', 'create', 'current', 'deep', 'docs', 'drawio', 'ensure',
  'every', 'feature', 'file', 'files', 'find', 'finding', 'fixed', 'fixing', 'from', 'full',
  'have', 'here', 'http', 'https', 'into', 'issue', 'issues', 'just', 'konoha', 'locally', 'make',
  'maintenance', 'master', 'more', 'name', 'need', 'needs', 'never', 'only', 'other', 'phase',
  'phases', 'please', 'project', 'prompt', 'properly', 'really', 'report', 'reported', 'rule',
  'rules', 'should', 'skill', 'skills', 'some', 'still', 'sync', 'task', 'tasks', 'that', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'update', 'updated', 'using', 'version', 'wait',
  'want', 'webp', 'what', 'when', 'where', 'which', 'while', 'whole', 'will', 'with', 'work',
  'working', 'workflow', 'workflows', 'your', 'zero'
]);

const SEMVER_CORE = '\\d+\\.\\d+\\.\\d+(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?';
const VERSION_TOKEN_RE = /^v?\d+\.\d+(?:\.\d+)?(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i;
const SEMVER_EXACT_RE = new RegExp(`(?<![a-z0-9._-])v?(${SEMVER_CORE})(?![a-z0-9._-])`, 'gi');
const URL_TOKEN_RE = /https?:\/\/[^\s<>()"']+/gi;
const ISSUE_KEYWORD_RE = /\b(?:issues?|pulls?|pr)(?:[ \t]*[:/#_-][ \t]*|[ \t]+)(\d{1,6})\b/gi;
const BARE_HASH_ISSUE_RE = /(?:^|[\s(,[])#(\d{1,6})\b/g;
const COLOR_PREFIX_RE = /(?:colou?r|hex|bg|background|fill|stroke|border|outline|tint|accent)(?:[ \t]+(?:to|is|as))?[ \t]*[:=]?[ \t]*$/i;
const BRANCH_ANCHOR_RE = /(?<![a-z0-9._/-])(feat|fix|chore|docs|refactor|perf|test|hotfix|release|security)\/([a-z0-9][a-z0-9._-]{1,})/gi;
const AMBIGUOUS_PATH_BRANCH_PREFIXES = new Set(['docs', 'test', 'security', 'release']);
const BRANCH_CONTEXT_RE = /\b(?:branch|checkout|merge|rebase|named|from|base)\b(?:[ \t]+[a-z0-9._-]+){0,2}[ \t]+$/i;
const FILE_EXT_RE = /\.(?:md|mdx|ts|tsx|mts|cts|js|jsx|mjs|cjs|json|ya?ml|pdf|webp|png|jpe?g|gif|svg|drawio|sh|ps1|cmd|py|css|scss|html|svelte|toml|txt|lock)$/i;
const TARGET_VERSION_VERBS = new Set(['bump', 'release', 'upgrade', 'update', 'into', 'to', 'target', 'tag']);
const SOURCE_VERSION_PREPOSITIONS = new Set(['from', 'since', 'after', 'before', 'in']);
const BRANCH_SEMVER_TAIL_RE = new RegExp(`(?:^|[/_-])v?(${SEMVER_CORE})$`, 'i');

interface HardPlanAnchors {
  issues: Set<string>;
  branches: Set<string>;
  targetVersions: Set<string>;
  allVersions: Set<string>;
}

function _stripCommandPrefix(text: string): string {
  return String(text || '')
    .replace(/^(?:\/?konoha\b|\/?@(?:sannin|kage|genin|jonin|anbu|chunin|akatsuki|tokubetsu[-_]jonin|yamanaka)\b)\s*/i, '')
    .toLowerCase();
}

function _extractIssueIds(cleaned: string): Set<string> {
  const issues = new Set<string>();
  const withoutUrls = cleaned.replace(URL_TOKEN_RE, (rawUrl) => {
    try {
      const parsed = new URL(rawUrl.replace(/[.,;:!?)]+$/, ''));
      const m = /^\/[^/]+\/[^/]+\/(?:issues|pull)\/(\d{1,6})(?:\/|$)/i.exec(parsed.pathname);
      if (m?.[1]) issues.add(m[1]);
    } catch {
      /* ignore malformed URL token */
    }
    return ' ';
  });
  for (const m of withoutUrls.matchAll(ISSUE_KEYWORD_RE)) {
    if (m[1]) issues.add(m[1]);
  }
  for (const m of withoutUrls.matchAll(BARE_HASH_ISSUE_RE)) {
    const id = m[1] || '';
    if (!id) continue;
    const beforeHash = withoutUrls.slice(0, m.index ?? 0);
    if (id.length === 6 && COLOR_PREFIX_RE.test(beforeHash)) continue;
    issues.add(id);
  }
  return issues;
}

function _extractBranches(withoutUrls: string): Set<string> {
  const branches = new Set<string>();
  for (const m of withoutUrls.matchAll(BRANCH_ANCHOR_RE)) {
    const prefix = (m[1] || '').toLowerCase();
    const rawSuffix = (m[2] || '').replace(/[.,;:!?)]+$/, '');
    if (!rawSuffix || FILE_EXT_RE.test(rawSuffix)) continue;
    if (AMBIGUOUS_PATH_BRANCH_PREFIXES.has(prefix)) {
      const before = withoutUrls.slice(Math.max(0, (m.index ?? 0) - 48), m.index ?? 0);
      if (!BRANCH_CONTEXT_RE.test(before)) continue;
    }
    branches.add(`${prefix}/${rawSuffix}`);
  }
  return branches;
}

function _collectTargetVersionsFromLine(line: string, targetVersions: Set<string>): void {
  const tokens = line.split(/[ \t]+/).filter(Boolean);
  let expectTarget = false;
  let skipNext = false;
  let distance = 0;
  for (const rawTok of tokens) {
    const tok = rawTok.replace(/^[([{"'`]+|[.,;:!?)\]}"'`]+$/g, '').toLowerCase();
    if (!tok) continue;
    if (SOURCE_VERSION_PREPOSITIONS.has(tok)) {
      skipNext = true;
      expectTarget = false;
      distance = 0;
      continue;
    }
    if (TARGET_VERSION_VERBS.has(tok)) {
      expectTarget = true;
      skipNext = false;
      distance = 0;
      continue;
    }
    if (VERSION_TOKEN_RE.test(tok)) {
      const norm = tok.replace(/^v/i, '');
      if (!skipNext && expectTarget && /^\d+\.\d+\.\d+/.test(norm)) {
        targetVersions.add(norm);
      }
      skipNext = false;
      continue;
    }
    if (expectTarget) {
      distance += 1;
      if (distance > 4) expectTarget = false;
    }
    if (skipNext && tok !== 'the' && tok !== 'version') skipNext = false;
  }
}

function _extractVersions(withoutUrls: string, branches: Set<string>): { allVersions: Set<string>; targetVersions: Set<string> } {
  const allVersions = new Set<string>();
  const targetVersions = new Set<string>();
  for (const br of branches) {
    const tail = BRANCH_SEMVER_TAIL_RE.exec(br);
    if (tail?.[1]) {
      allVersions.add(tail[1]);
      targetVersions.add(tail[1]);
    }
  }
  for (const m of withoutUrls.matchAll(SEMVER_EXACT_RE)) {
    if (m[1]) allVersions.add(m[1]);
  }
  for (const line of withoutUrls.split(/\r?\n/)) {
    _collectTargetVersionsFromLine(line, targetVersions);
  }
  return { allVersions, targetVersions };
}

function _extractHardAnchors(text: string): HardPlanAnchors {
  const cleaned = _stripCommandPrefix(text);
  const withoutUrls = cleaned.replace(URL_TOKEN_RE, ' ');
  const issues = _extractIssueIds(cleaned);
  const branches = _extractBranches(withoutUrls);
  const { allVersions, targetVersions } = _extractVersions(withoutUrls, branches);
  return { issues, branches, targetVersions, allVersions };
}

function _extractDomainTokens(text: string): string[] {
  const cleaned = _stripCommandPrefix(text).replace(URL_TOKEN_RE, ' ');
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
 * Returns false when an existing user-authored workspace PLAN.md clearly belongs
 * to a previous unrelated task so Gate 1 compiles a fresh plan for the current prompt.
 */
export function workspacePlanMatchesPrompt(planContent: string, rawPrompt: string): boolean {
  const planLower = String(planContent || '').toLowerCase();
  if (!planLower.trim()) return false;
  const promptAnchors = _extractHardAnchors(rawPrompt);
  const planAnchors = _extractHardAnchors(planContent);
  for (const id of promptAnchors.issues) {
    if (!planAnchors.issues.has(id)) return false;
  }
  for (const br of promptAnchors.branches) {
    if (!planAnchors.branches.has(br)) return false;
  }
  for (const ver of promptAnchors.targetVersions) {
    if (!planAnchors.allVersions.has(ver)) return false;
  }

  const promptTokens = _extractDomainTokens(rawPrompt);
  if (promptTokens.length === 0) {
    return promptAnchors.issues.size > 0 || promptAnchors.branches.size > 0;
  }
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
