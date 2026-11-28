'use strict';

import * as fs from 'fs';
import * as path from 'path';
import { dbFacade, type SqliteDatabase as Database } from '@konoha/kernel';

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
    const isCreating = CREATION_WORDS.test(taskText);
    const matches = taskText.matchAll(FILE_PATH_REGEX);
    for (const match of matches) {
      _validateFilePathCandidate(match[1], isCreating, projectPath, missing);
    }
  }

  if (taskText && words.length >= 3) {
    const lower = taskText.toLowerCase();
    const taskTokens = new Set(lower.split(/\W+/).filter(Boolean));
    const matchedDomain = DOMAIN_KEYWORDS.some((kw) => (kw.includes('-') ? lower.includes(kw) : taskTokens.has(kw)));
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
  const findingsCount = typeof reviewArtifact.ai_slop_findings === 'number'
    ? reviewArtifact.ai_slop_findings
    : rawFindings.length;
  const pass = clean && findingsCount === 0;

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

  return { pass, findings, scanned_at: new Date().toISOString() };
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
  evaluateAntiSlopDeliveryGate,
  generateSlopFixTask
};
