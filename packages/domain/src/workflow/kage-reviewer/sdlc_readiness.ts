'use strict';

import * as fs from 'fs';
import * as path from 'path';
import * as childProcess from 'child_process';
import { dbFacade, type SqliteDatabase as Database } from '@konoha/kernel';

const EXPLICIT_REFACTOR_INTENT_RE =
  /\b(?:refactor(?:ing)?|re-?architect|rewrite|redesign|consolidat(?:e|ing)|deprecat(?:e|ed|ing)|remove\s+(?:the\s+|old\s+|legacy\s+|unused\s+|dead\s+)?(?:module|file|feature|endpoint|command|legacy|code)|delete\s+(?:the\s+|old\s+|legacy\s+)?(?:file|module|code)|drop\s+(?:legacy|support|old)|clean\s*up\s+(?:legacy|dead\s+code)|simplify\s+(?:the\s+)?(?:architecture|implementation|module)|replace\s+(?:the\s+)?(?:entire|whole|legacy)|migrate\s+(?:away\s+from|off|to))\b/i;

export interface SurgicalBugFixGuardInput {
  editDiscipline?: string | null;
  projectPath?: string | null;
  filesModified?: string[] | null;
  explicitRefactorRequested?: boolean | null;
}

export interface SurgicalBugFixGuardViolation {
  file: string;
  deletedLines: number;
  originalLines: number;
  ratio: number;
}

export interface SurgicalBugFixGuardResult {
  ok: boolean;
  reason: string | null;
  skipped: boolean;
  offenders: SurgicalBugFixGuardViolation[];
}

export interface TaskInputObject {
  task?: string;
  description?: string;
  prompt?: string;
  framework?: string;
}

export interface ProjectAcceptanceCriteria {
  projectPath: string | null;
  isKonohaRepo: boolean;
  requiresKonohaMaintenancePlan: boolean;
  requiresPlanGitignoreBlock: boolean;
  frameworkScope: string | null;
  applyNuxtVueCriteria: boolean;
}

export interface ReadinessCheckResult {
  ready: boolean;
  missing: string[];
  confidence: 'high' | 'medium' | 'low';
  scope: ProjectAcceptanceCriteria;
}

export interface ReviewIndependenceResult {
  isCrossProvider: boolean;
  reviewMode: 'cross-provider' | 'self';
  reviewerModel: string;
  implementingModel: string;
}

export interface SlopFinding {
  rule: string;
  description: string;
}

export interface AntiSlopGateResult {
  pass: boolean;
  findings: SlopFinding[];
  scanned_at: string;
}

const DOMAIN_KEYWORDS = [
  'ui', 'frontend', 'svelte', 'react', 'vue', 'tailwind', 'css', 'html', 'component', 'page', 'web',
  'api', 'backend', 'database', 'sqlite', 'sql', 'migration', 'docker', 'ci/cd', 'k8s', 'kubernetes',
  'refactor', 'test', 'bug', 'fix', 'error', 'debug', 'server', 'endpoint', 'auth', 'security',
  'audit', 'pentest', 'vulnerability', 'cve', 'recon', 'scan', 'red-team', 'blue-team', 'exploit',
  'doc', 'docs', 'documentation', 'guide', 'readme', 'architecture', 'rfc', 'design', 'review',
  'research', 'intel', 'citation', 'evidence', 'explore', 'investigate', 'analyze', 'trace',
  'orchestrate', 'plan', 'workflow', 'dispatch', 'routing', 'sannin', 'kage', 'jonin', 'anbu',
  'chunin', 'genin', 'tokubetsu-jonin', 'akatsuki',
  '3d', 'mesh', 'glb', 'gltf', 'blender', 'threejs', 'manifold', 'pbr', 'yamanaka'
];

const PLACEHOLDER_REGEX = /\b(TODO|FIXME|TBD)\b|\?{3,}|<placeholder>|\[placeholder\]|\[insert\b|<insert\b/i;

const FILE_PATH_REGEX = /(?:^|\s)([\w.-]+[/\\][\w./\\-]+|\b[\w.-]+\.(?:js|ts|json|md|html|css|py|yaml|yml|sh|svelte|vue))\b/g;

const CREATION_WORDS = /\b(create|new|scaffold|add|write|generate|touch|init|implement|build|setup|develop|make|construct)\b/i;
const CREATION_WORDS_G = /\b(?:create|new|scaffold|add|write|generate|touch|init|implement|build|setup|develop|make|construct)\b/gi;
const MODIFICATION_WORDS_G = /\b(?:fix|update|edit|modify|refactor|debug|patch|read|inspect|review|check|audit|delete|remove|open|analyze|replace|rename|migrate|optimize|test)\b/gi;
const PASSIVE_CREATION_RE = /\b(?:to\s+be\s+|must\s+be\s+|should\s+be\s+|will\s+be\s+|needs?\s+to\s+be\s+)?(?:created|generated|added|scaffolded|written|initialized|built|constructed)\b/i;

function _lastRegexMatchIndex(text: string, re: RegExp): number {
  let last = -1;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    last = m.index;
  }
  return last;
}

function _isCreatingClauseForMatch(taskText: string, matchIndex: number, matchLength: number): boolean {
  let sentenceStart = 0;
  for (let i = matchIndex - 1; i >= 0; i -= 1) {
    if ('.!?;:\n'.includes(taskText[i])) {
      sentenceStart = i + 1;
      break;
    }
  }
  let sentenceEnd = taskText.length;
  for (let i = matchIndex + matchLength; i < taskText.length; i += 1) {
    if ('.!?;:\n'.includes(taskText[i])) {
      sentenceEnd = i;
      break;
    }
  }
  const beforeInSentence = taskText.slice(sentenceStart, matchIndex);
  const afterInSentence = taskText.slice(matchIndex + matchLength, sentenceEnd);
  const subParts = beforeInSentence.split(/(?:,|\b(?:and|then|while|but)\b)/i);
  const immediateBefore = subParts[subParts.length - 1] || '';
  const immediateAfter = afterInSentence.split(/(?:,|\b(?:and|then|while|but)\b)/i)[0] || '';

  const immCreate = _lastRegexMatchIndex(immediateBefore, CREATION_WORDS_G);
  const immMod = _lastRegexMatchIndex(immediateBefore, MODIFICATION_WORDS_G);
  if (immCreate !== -1 || immMod !== -1) {
    return immCreate > immMod;
  }
  if (PASSIVE_CREATION_RE.test(immediateAfter)) {
    return true;
  }
  if (subParts.length > 1) {
    const prevCreate = _lastRegexMatchIndex(beforeInSentence, CREATION_WORDS_G);
    const prevMod = _lastRegexMatchIndex(beforeInSentence, MODIFICATION_WORDS_G);
    if (prevCreate !== -1 || prevMod !== -1) {
      return prevCreate > prevMod;
    }
  }
  return false;
}

function _validateFilePathCandidate(
  candidate: string,
  isCreating: boolean,
  projectPath: string | null,
  missing: string[]
): void {
  if (
    candidate.startsWith('http:') || candidate.startsWith('https:') ||
    candidate.startsWith('@') || candidate.startsWith('node:') ||
    candidate.includes('..')
  ) {
    return;
  }
  const hasExt = /\.(?:js|ts|json|md|html|css|py|yaml|yml|sh|svelte|vue)$/i.test(candidate);
  const isPathLike = candidate.startsWith('./') || candidate.startsWith('.\\') || candidate.startsWith('../') || candidate.startsWith('..\\') || candidate.startsWith('/') || candidate.startsWith('\\') || /^(?:src|app|components|lib|tests?|docs?|bin|config|public)[/\\]/i.test(candidate);
  if (!hasExt && !isPathLike) return;

  if (!isCreating && projectPath && fs.existsSync(projectPath)) {
    const resolvedCandidate = path.isAbsolute(candidate) ? candidate : path.resolve(projectPath, candidate);
    if (!fs.existsSync(resolvedCandidate)) {
      missing.push(`Referenced file or path '${candidate}' does not exist on disk.`);
    }
  }
}

function isKonohaRepository(projectPath: unknown): boolean {
  if (!projectPath || typeof projectPath !== 'string') return false;
  try {
    const pkgPath = path.join(path.resolve(projectPath), 'package.json');
    if (!fs.existsSync(pkgPath)) return false;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { name?: string };
    const name = String((pkg && pkg.name) || '').trim().toLowerCase();
    const resolved = path.resolve(projectPath);
    return (name === 'konoha' || name === 'konoha-mcp') &&
      (fs.existsSync(path.join(resolved, 'src', 'agent_contract.ts')) ||
        fs.existsSync(path.join(resolved, 'dist', 'src', 'agent_contract.js')));
  } catch (_) {
    return false;
  }
}

function resolveProjectAcceptanceCriteria(
  taskInput: string | TaskInputObject | null | undefined,
  projectPath: string | null = null
): ProjectAcceptanceCriteria {
  let taskText = '';
  let explicitFramework: string | null = null;
  if (typeof taskInput === 'string') {
    taskText = taskInput.trim();
  } else if (taskInput && typeof taskInput === 'object') {
    taskText = (taskInput.task || taskInput.description || taskInput.prompt || '').trim();
    explicitFramework = taskInput.framework || null;
  }

  const isKonohaRepo = isKonohaRepository(projectPath);
  const lower = taskText.toLowerCase();

  let detectedFramework = explicitFramework ? String(explicitFramework).toLowerCase() : null;
  if (!detectedFramework) {
    if (/\b(nuxt|vue\s*3|nuxt\s*3|nuxt\s*4)\b/i.test(lower)) detectedFramework = 'nuxt';
    else if (/\b(next\.?js|react\s*19)\b/i.test(lower)) detectedFramework = 'nextjs';
    else if (/\b(sveltekit|svelte\s*5)\b/i.test(lower)) detectedFramework = 'sveltekit';
    else if (/\b(angular)\b/i.test(lower)) detectedFramework = 'angular';
  }

  return {
    projectPath: projectPath ? path.resolve(projectPath) : null,
    isKonohaRepo,
    requiresKonohaMaintenancePlan: isKonohaRepo,
    requiresPlanGitignoreBlock: isKonohaRepo,
    frameworkScope: detectedFramework,
    applyNuxtVueCriteria: detectedFramework === 'nuxt'
  };
}

function checkReadiness(
  taskInput: string | TaskInputObject | null | undefined,
  projectPath: string | null = null
): ReadinessCheckResult {
  let taskText = '';
  if (typeof taskInput === 'string') {
    taskText = taskInput.trim();
  } else if (taskInput && typeof taskInput === 'object') {
    taskText = (taskInput.task || taskInput.description || taskInput.prompt || '').trim();
  }

  const missing: string[] = [];

  const words = taskText.split(/\s+/).filter(Boolean);
  if (!taskText || words.length < 5) {
    missing.push('Task description is too brief (< 5 words). Provide more context or specific instructions.');
  }

  const placeholderMatch = taskText.match(PLACEHOLDER_REGEX);
  if (placeholderMatch) {
    missing.push(`Task contains unresolved placeholder or template marker (${placeholderMatch[0]}).`);
  }

  if (taskText) {
    const matches = taskText.matchAll(FILE_PATH_REGEX);
    for (const match of matches) {
      const idx = typeof match.index === 'number' ? match.index : 0;
      const isCreating = _isCreatingClauseForMatch(taskText, idx, match[0].length);
      _validateFilePathCandidate(match[1], isCreating, projectPath, missing);
    }
  }

  if (taskText && words.length >= 3) {
    const lower = taskText.toLowerCase();
    const taskTokens = new Set(lower.split(/\W+/).filter(Boolean));
    const matchedDomain = DOMAIN_KEYWORDS.some((kw) => (/[-/]/.test(kw) ? lower.includes(kw) : taskTokens.has(kw)));
    if (!matchedDomain) {
      missing.push('No matching skill domain identified from task keywords. Confirm domain (UI, Backend, Docs, Security, etc.).');
    }
  }

  const ready = missing.length === 0;
  let confidence: 'high' | 'medium' | 'low' = 'high';
  if (!ready) {
    confidence = (missing.length === 1 && words.length >= 5) ? 'medium' : 'low';
  }

  const scope = resolveProjectAcceptanceCriteria(taskInput, projectPath);
  return { ready, missing, confidence, scope };
}

function detectReviewIndependence(
  implementingAgent: string,
  reviewerAgent = 'kage',
  dbPath: string | null = null,
  getDbConnFn: ((path: string | null) => Database) | null = null
): ReviewIndependenceResult {
  const cleanImpl = (implementingAgent || '').toLowerCase().replace(/^mcp_/, '').replace(/_/g, '-');
  const cleanRev = (reviewerAgent || 'kage').toLowerCase().replace(/^mcp_/, '').replace(/_/g, '-');

  const conn = getDbConnFn ? getDbConnFn(dbPath) : dbFacade.getConnection(dbPath, false);
  let reviewerModel: string | null = null;
  let implementingModel: string | null = null;

  try {
    const rows = conn.prepare(`
      SELECT name, model FROM agents WHERE name IN (?, ?, ?, ?)
    `).all(cleanImpl, cleanImpl.replace(/-/g, '_'), cleanRev, cleanRev.replace(/-/g, '_'));

    for (const row of rows) {
      const rName = String(row.name || '').replace(/_/g, '-');
      const modelVal = row.model ? String(row.model) : null;
      if (rName === cleanRev) reviewerModel = modelVal;
      if (rName === cleanImpl) implementingModel = modelVal;
    }
  } catch (_) {
    /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }

  const isCrossProvider = Boolean(
    reviewerModel &&
    implementingModel &&
    reviewerModel.trim() !== '' &&
    implementingModel.trim() !== '' &&
    reviewerModel.trim() !== implementingModel.trim()
  );

  return {
    isCrossProvider,
    reviewMode: isCrossProvider ? 'cross-provider' : 'self',
    reviewerModel: reviewerModel || 'default',
    implementingModel: implementingModel || 'default'
  };
}

function hasExplicitRefactorIntent(prompt?: string | null): boolean {
  if (!prompt || typeof prompt !== 'string') return false;
  return EXPLICIT_REFACTOR_INTENT_RE.test(prompt);
}

function _countTrackedFileLines(raw: string): number {
  if (!raw) return 0;
  const trimmedTail = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  return trimmedTail ? trimmedTail.split(/\r?\n/).length : 0;
}

function evaluateSurgicalBugFixGuard(input: SurgicalBugFixGuardInput = {}): SurgicalBugFixGuardResult {
  const skipResult = (): SurgicalBugFixGuardResult => ({ ok: true, reason: null, skipped: true, offenders: [] });
  if (String(input.editDiscipline || '').toLowerCase().trim() !== 'surgical') return skipResult();
  if (input.explicitRefactorRequested === true) return skipResult();
  if (!input.projectPath || typeof input.projectPath !== 'string' || !fs.existsSync(input.projectPath)) return skipResult();
  if (!Array.isArray(input.filesModified) || input.filesModified.length === 0) return skipResult();

  const repoCheck = childProcess.spawnSync('git', ['-C', input.projectPath, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (repoCheck.status !== 0 || String(repoCheck.stdout || '').trim() !== 'true') return skipResult();

  const relPaths: string[] = [];
  const seenRel = new Set<string>();
  for (const rawFile of input.filesModified) {
    if (!rawFile || typeof rawFile !== 'string') continue;
    const rel = (path.isAbsolute(rawFile) ? path.relative(input.projectPath, rawFile) : rawFile)
      .replace(/\\/g, '/')
      .replace(/^\.\//, '');
    if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel) || seenRel.has(rel)) continue;
    seenRel.add(rel);
    relPaths.push(rel);
  }
  if (relPaths.length === 0) return { ok: true, reason: null, skipped: false, offenders: [] };

  const diffRes = childProcess.spawnSync('git', ['-C', input.projectPath, 'diff', '--numstat', '-z', 'HEAD', '--', ...relPaths], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024
  });
  if (diffRes.status !== 0 || !diffRes.stdout) return { ok: true, reason: null, skipped: false, offenders: [] };

  const deletedByRel = new Map<string, number>();
  const tokens = String(diffRes.stdout).split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) continue;
    const tab1 = tok.indexOf('\t');
    const tab2 = tab1 >= 0 ? tok.indexOf('\t', tab1 + 1) : -1;
    if (tab1 < 0 || tab2 < 0) continue;
    const deletedLines = Number(tok.slice(tab1 + 1, tab2));
    let filePath = tok.slice(tab2 + 1);
    if (!filePath && i + 2 < tokens.length) {
      filePath = tokens[i + 2];
      i += 2;
    }
    if (filePath && Number.isFinite(deletedLines)) {
      deletedByRel.set(filePath.replace(/\\/g, '/'), deletedLines);
    }
  }

  const offenders: SurgicalBugFixGuardViolation[] = [];
  for (const rel of relPaths) {
    const deletedLines = deletedByRel.get(rel);
    if (deletedLines === undefined || !Number.isFinite(deletedLines) || deletedLines < 25) continue;

    const showRes = childProcess.spawnSync('git', ['-C', input.projectPath, 'show', `HEAD:${rel}`], {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    if (showRes.status !== 0) continue;
    const originalLines = _countTrackedFileLines(String(showRes.stdout || ''));
    if (originalLines <= 0) continue;

    const ratio = deletedLines / originalLines;
    if (ratio >= 0.45) {
      offenders.push({ file: rel, deletedLines, originalLines, ratio });
    }
  }

  if (offenders.length === 0) return { ok: true, reason: null, skipped: false, offenders: [] };
  const details = offenders
    .map((o) => `${o.file} (${o.deletedLines}/${o.originalLines} lines, ${Math.round(o.ratio * 100)}%)`)
    .join(', ');
  return {
    ok: false,
    skipped: false,
    offenders,
    reason: `Surgical bug-fix guard failed: excessive deletion churn in ${details} (>=45% and >=25 lines deleted without explicit refactor request). Keep bug fixes minimal and surgical.`
  };
}

function evaluateAntiSlopDeliveryGate(reviewArtifact: Record<string, unknown> | null | undefined): AntiSlopGateResult {
  if (!reviewArtifact || typeof reviewArtifact !== 'object') {
    return {
      pass: false,
      findings: [{ rule: 'R-00', description: 'No anti-slop review artifact provided' }],
      scanned_at: new Date().toISOString()
    };
  }

  const clean = reviewArtifact.ai_slop_clean === true;
  const rawFindings = Array.isArray(reviewArtifact.findings) ? reviewArtifact.findings : [];
  const reportedFindings = typeof reviewArtifact.ai_slop_findings === 'number' && Number.isFinite(reviewArtifact.ai_slop_findings)
    ? Math.max(0, reviewArtifact.ai_slop_findings)
    : 0;
  const findingsCount = Math.max(reportedFindings, rawFindings.length);
  const hasScannedAt = typeof reviewArtifact.scanned_at === 'string' && reviewArtifact.scanned_at.trim().length > 0;
  const hasScope = typeof reviewArtifact.scope === 'string' && reviewArtifact.scope.trim().length > 0;
  const hasFilesCount = (typeof reviewArtifact.files_scanned === 'number'
    && Number.isFinite(reviewArtifact.files_scanned)
    && reviewArtifact.files_scanned > 0)
    || (Array.isArray(reviewArtifact.files_scanned) && reviewArtifact.files_scanned.length > 0);
  const explicitZeroFiles = (typeof reviewArtifact.files_scanned === 'number' && reviewArtifact.files_scanned <= 0)
    || (Array.isArray(reviewArtifact.files_scanned) && reviewArtifact.files_scanned.length === 0)
    || (typeof reviewArtifact.files_scanned_total === 'number' && reviewArtifact.files_scanned_total <= 0);
  const hasScanEvidence = hasScannedAt && !explicitZeroFiles && (hasScope || hasFilesCount);
  const pass = clean && findingsCount === 0 && hasScanEvidence;

  const findings: SlopFinding[] = rawFindings.map((f, idx) => {
    if (typeof f === 'string') {
      return { rule: `R-SLOP-${idx + 1}`, description: f };
    }
    const obj = (f && typeof f === 'object' ? f : {}) as { rule?: string; description?: string; message?: string };
    return {
      rule: obj.rule || `R-SLOP-${idx + 1}`,
      description: obj.description || obj.message || 'AI slop violation'
    };
  });

  if (clean && findingsCount === 0 && !hasScanEvidence) {
    findings.push({
      rule: 'R-SLOP-SCAN',
      description: 'Anti-slop pass requires scanned_at timestamp plus scope or files_scanned > 0 scan evidence'
    });
  }

  return { pass, findings, scanned_at: hasScannedAt ? String(reviewArtifact.scanned_at) : new Date().toISOString() };
}

function generateSlopFixTask(deliveryGateReport: { findings?: SlopFinding[] } | null | undefined): string {
  const findings = deliveryGateReport && deliveryGateReport.findings ? deliveryGateReport.findings : [];
  if (findings.length === 0) {
    return 'Remediate detected AI slop violations and verify clean output.';
  }
  const items = findings.map((f) => `[${f.rule}] ${f.description}`).join('\n- ');
  return `Remediate the following anti-slop Delivery Gate findings:\n- ${items}\n\nEnsure 0 AI slop findings and re-verify compliance with anti-slop Hard Gate rules.`;
}

export {
  DOMAIN_KEYWORDS,
  PLACEHOLDER_REGEX,
  FILE_PATH_REGEX,
  CREATION_WORDS,
  checkReadiness,
  isKonohaRepository,
  resolveProjectAcceptanceCriteria,
  detectReviewIndependence,
  hasExplicitRefactorIntent,
  evaluateSurgicalBugFixGuard,
  evaluateAntiSlopDeliveryGate,
  generateSlopFixTask
};
