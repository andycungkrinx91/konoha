/**
 * Tokubetsu-Jonin Document Quality Gate & Regeneration Engine.
 *
 * Enforces the strict < 3.0 heuristic penalty threshold for documentation
 * deliverables and orchestrates bounded regeneration loops failing closed on
 * missing files or errors. Does not call external detectors or prove authorship.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getConfigValue } from '@konoha/kernel';
import { detectDocsAi } from '../workflow/kage-reviewer/docs_ai_detector';
import { detectWebsiteAi } from '../workflow/jonin-builder/ai_detector';

const envAttempts = parseInt(process.env.KONOHA_DOC_GATE_MAX_ATTEMPTS || '', 10);
const cfgAttempts = Number(getConfigValue('doc_gate_max_attempts'));
const MAX_GATE_ATTEMPTS = (Number.isFinite(envAttempts) && envAttempts > 0)
  ? envAttempts
  : (Number.isFinite(cfgAttempts) && cfgAttempts > 0 ? cfgAttempts : 3);
const GATE_THRESHOLD = 3.0;
const DOC_EXTENSIONS = new Set(['.docx', '.pdf', '.pptx', '.xlsx', '.md', '.txt']);

export interface GateFinding {
  rule: string;
  category?: string;
  severity: string;
  weight?: number;
  title: string;
  evidence: string;
}

export interface DeliverableEvalResult {
  passed: boolean;
  score: number;
  structure_score?: number;
  writing_pattern_score?: number;
  flagged_paragraph_ratio?: number;
  watermark_detected?: boolean;
  dark_theme_detected?: boolean;
  file_path: string;
  target?: string;
  format?: string;
  label?: string;
  verdict?: string;
  error?: string;
  findings: GateFinding[];
  structure_findings?: GateFinding[];
  writing_pattern_findings?: GateFinding[];
  remediation_hints: string[];
  stats?: Record<string, unknown>;
}

export interface GateWorkflowStatus {
  deliverables?: string[];
  document_attempts?: number;
  document_retry_count?: number;
  dispatch_results?: Record<string, unknown>;
  document_gate?: DeliverablesGateResult;
  document_gate_error?: string;
  phase?: string;
}

export interface DeliverablesGateResult {
  passed: boolean;
  status: 'approved' | 'blocked' | 'regenerate' | 'failed';
  gate_status: 'approved' | 'blocked' | 'regenerate' | 'exhausted';
  attempts: number;
  max_attempts: number;
  evaluated_files: Array<DeliverableEvalResult | Record<string, unknown>>;
  failed_files: DeliverableEvalResult[];
  error: string | null;
  feedback: string;
}

interface RawDetectorPayload {
  error?: string;
  score?: number;
  structure_score?: number;
  writing_pattern_score?: number;
  flagged_paragraph_ratio?: number;
  watermark_detected?: boolean;
  dark_theme_detected?: boolean;
  findings?: GateFinding[];
  structure_findings?: GateFinding[];
  writing_pattern_findings?: GateFinding[];
  label?: string;
  stats?: Record<string, unknown>;
}

function buildFailureEval(
  filePath: string,
  error: string,
  rule: string,
  title: string,
  evidence: string,
  hint: string
): DeliverableEvalResult {
  return {
    passed: false,
    score: 100,
    file_path: filePath,
    error,
    findings: [{ rule, severity: 'critical', title, evidence }],
    remediation_hints: [hint]
  };
}

function collectRemediationHints(
  overallScore: number,
  flaggedRatio: number,
  hasWatermark: boolean,
  hasDarkTheme: boolean,
  findings: readonly GateFinding[]
): string[] {
  const hints: string[] = [];
  if (overallScore >= GATE_THRESHOLD) {
    hints.push(`Overall heuristic penalty (${overallScore}/100) exceeds strict < ${GATE_THRESHOLD} threshold.`);
  }
  if (flaggedRatio >= GATE_THRESHOLD) {
    hints.push(`Flagged paragraph ratio (${flaggedRatio}%) exceeds strict < ${GATE_THRESHOLD}% heuristic threshold. Vary paragraph sentence lengths and replace formulaic transitions where unintended.`);
  }
  if (hasWatermark) {
    hints.push('Remove all embedded watermark elements or stamp text. Production documents must have zero watermarks.');
  }
  if (hasDarkTheme) {
    hints.push('Enforce pure light mode. Replace dark fills and dark text with pure white/pearl canvas (#FFFFFF/#F8FAFC) and medium slate text (#64748B).');
  }
  for (const f of findings) {
    if (f.rule === 'CLICHE-01') {
      hints.push(`Review formulaic phrase matches: ${f.evidence}`);
    } else if (f.rule === 'BURST-01') {
      hints.push('Consider varying sentence lengths to reduce uniform cadence.');
    } else if (f.rule === 'META-01') {
      hints.push(`Scrub generator library metadata tag (${f.evidence}).`);
    } else if (f.rule === 'FMT-01') {
      hints.push(`Format spreadsheet formulas in UPPERCASE (e.g. SUM, AVERAGE): ${f.evidence}`);
    }
  }
  return hints;
}

function evaluateDeliverable(filePath: unknown, _options: Record<string, unknown> = {}): DeliverableEvalResult {
  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) {
    return buildFailureEval(
      typeof filePath === 'string' ? filePath : '',
      'Missing required file path for deliverable evaluation',
      'INPUT-01',
      'Missing file path',
      'No file path provided.',
      'Provide a valid, existing file path.'
    );
  }

  const resolved = path.resolve(filePath.trim());
  if (!fs.existsSync(resolved)) {
    return buildFailureEval(
      resolved,
      `File not found: ${resolved}`,
      'FS-01',
      'File not found',
      `File does not exist on disk: ${resolved}`,
      'Ensure artifact is written to disk before running quality gate.'
    );
  }

  const ext = path.extname(resolved).toLowerCase();
  let detectorResult: RawDetectorPayload | null = null;
  try {
    detectorResult = (DOC_EXTENSIONS.has(ext)
      ? detectDocsAi(resolved)
      : detectWebsiteAi(resolved)) as RawDetectorPayload;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return buildFailureEval(
      resolved,
      `Detector execution failed: ${msg}`,
      'DETECTOR-ERR',
      'Detector exception',
      msg,
      'Repair detector environment or inspect corrupted file contents.'
    );
  }

  if (!detectorResult || detectorResult.error) {
    const errText = detectorResult?.error || 'Empty detector result';
    return buildFailureEval(
      resolved,
      errText,
      'DETECTOR-FAIL',
      'Detector error',
      detectorResult?.error || 'No output',
      'Ensure file format is valid and readable by detector parser.'
    );
  }

  const overallScore = typeof detectorResult.score === 'number' ? detectorResult.score : 100;
  const flaggedRatio = typeof detectorResult.flagged_paragraph_ratio === 'number' ? detectorResult.flagged_paragraph_ratio : 0.0;
  const hasWatermark = Boolean(detectorResult.watermark_detected);
  const hasDarkTheme = Boolean(detectorResult.dark_theme_detected);
  const findings = Array.isArray(detectorResult.findings) ? detectorResult.findings : [];
  const passed = overallScore < GATE_THRESHOLD && flaggedRatio < GATE_THRESHOLD && !hasWatermark && !hasDarkTheme;

  return {
    passed,
    score: overallScore,
    ...(typeof detectorResult.structure_score === 'number' ? { structure_score: detectorResult.structure_score } : {}),
    ...(typeof detectorResult.writing_pattern_score === 'number' ? { writing_pattern_score: detectorResult.writing_pattern_score } : {}),
    flagged_paragraph_ratio: flaggedRatio,
    watermark_detected: hasWatermark,
    dark_theme_detected: hasDarkTheme,
    file_path: resolved,
    target: path.basename(resolved),
    format: ext.replace('.', ''),
    label: detectorResult.label || (passed ? 'NO_PATTERN_FLAGS' : 'REVIEW_REQUIRED'),
    verdict: passed ? 'PASS (Heuristic Quality Gate < 3.0)' : 'FAIL (Heuristic Flags >= 3.0 Threshold)',
    findings,
    ...(Array.isArray(detectorResult.structure_findings) ? { structure_findings: detectorResult.structure_findings } : {}),
    ...(Array.isArray(detectorResult.writing_pattern_findings) ? { writing_pattern_findings: detectorResult.writing_pattern_findings } : {}),
    remediation_hints: collectRemediationHints(overallScore, flaggedRatio, hasWatermark, hasDarkTheme, findings),
    stats: detectorResult.stats || {}
  };
}

function _addSpecificFileCandidate(f: unknown, taskDir: string | undefined, candidates: Set<string>): void {
  if (typeof f !== 'string' || !f.trim()) return;
  const resolved = path.isAbsolute(f) ? f : (taskDir ? path.resolve(taskDir, f) : path.resolve(f));
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    candidates.add(resolved);
  }
}

function _scanTaskDirDeliverables(taskDir: string | undefined, candidates: Set<string>): void {
  if (!taskDir || !fs.existsSync(taskDir) || !fs.statSync(taskDir).isDirectory()) return;
  try {
    for (const entry of fs.readdirSync(taskDir)) {
      if (entry === 'prompt.md' || entry === 'delegate.md' || entry.endsWith('_feedback.md')) continue;
      const ext = path.extname(entry).toLowerCase();
      if (!DOC_EXTENSIONS.has(ext)) continue;
      const fullPath = path.join(taskDir, entry);
      if (fs.statSync(fullPath).isFile()) candidates.add(fullPath);
    }
  } catch { /* ignore readdir errors */ }
}

function discoverDeliverables(taskDir: string, specificFiles: readonly string[] | null = null): string[] {
  const candidates = new Set<string>();
  if (Array.isArray(specificFiles) && specificFiles.length > 0) {
    for (const f of specificFiles) _addSpecificFileCandidate(f, taskDir, candidates);
  }
  _scanTaskDirDeliverables(taskDir, candidates);
  return Array.from(candidates);
}

function _evaluateContractedSummary(
  docSummary: string,
  taskDir: string,
  currentAttempts: number,
  maxAttempts: number,
  workflowStatus: GateWorkflowStatus
): DeliverablesGateResult | null {
  const tmpPath = path.join(taskDir, '.contracted_summary.md');
  try {
    fs.writeFileSync(tmpPath, docSummary, 'utf8');
    const summaryEval = evaluateDeliverable(tmpPath);
    if (!summaryEval.passed) return null;
    const result: DeliverablesGateResult = {
      passed: true,
      status: 'approved',
      gate_status: 'approved',
      attempts: currentAttempts,
      max_attempts: maxAttempts,
      evaluated_files: [{
        file_path: 'dispatch_result',
        target: 'report_from_agent:summary',
        format: 'text',
        score: summaryEval.score,
        label: summaryEval.label || 'NO_PATTERN_FLAGS',
        verdict: 'PASS (Contracted Evidence)',
        findings: summaryEval.findings || [],
        remediation_hints: [],
        stats: { char_count: docSummary.length }
      }],
      failed_files: [],
      error: null,
      feedback: 'Documentation delivered and verified via detectDocsAi on contracted summary.'
    };
    workflowStatus.document_gate = result;
    return result;
  } catch (err) {
    workflowStatus.document_gate_error = err instanceof Error ? err.message : String(err);
    return null;
  } finally {
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch { /* intentional best-effort cleanup */ }
    }
  }
}

function evaluateDeliverablesGate(
  taskDir: string,
  workflowStatus: GateWorkflowStatus = {},
  filesList: readonly string[] | null = null,
  docResult: string | null = null
): DeliverablesGateResult {
  const filesToDiscover = filesList || (Array.isArray(workflowStatus.deliverables) ? workflowStatus.deliverables : null);
  const deliverables = discoverDeliverables(taskDir, filesToDiscover);
  const previousAttempts = Math.max(workflowStatus.document_attempts || 0, workflowStatus.document_retry_count || 0);
  const currentAttempts = previousAttempts + 1;
  const maxAttempts = MAX_GATE_ATTEMPTS;

  if (deliverables.length === 0) {
    const fallbackDispatch = workflowStatus.dispatch_results
      ? Object.values(workflowStatus.dispatch_results).find((r): r is string => typeof r === 'string' && r.length > 50)
      : undefined;
    const docSummary = (docResult && typeof docResult === 'string' && docResult.trim()) ? docResult : fallbackDispatch;
    if (docSummary) {
      const summaryResult = _evaluateContractedSummary(docSummary, taskDir, currentAttempts, maxAttempts, workflowStatus);
      if (summaryResult) return summaryResult;
    }

    return {
      passed: false,
      status: 'blocked',
      gate_status: 'blocked',
      attempts: currentAttempts,
      max_attempts: maxAttempts,
      evaluated_files: [],
      failed_files: [],
      error: 'No document deliverables or contracted documentation summary found to evaluate in task directory.',
      feedback: 'No deliverables found. Tokubetsu-Jonin must report documentation via report_from_agent summary or generate requested document artifacts (.docx, .pdf, .pptx, .xlsx, .md).'
    };
  }

  const evaluatedFiles: DeliverableEvalResult[] = [];
  const failedFiles: DeliverableEvalResult[] = [];
  const remediationDirectives: string[] = [];

  for (const file of deliverables) {
    const res = evaluateDeliverable(file);
    evaluatedFiles.push(res);
    if (!res.passed) {
      failedFiles.push(res);
      remediationDirectives.push(`File "${res.target}":\n${res.remediation_hints.map((h) => `  - ${h}`).join('\n')}`);
    }
  }

  if (failedFiles.length === 0) {
    const result: DeliverablesGateResult = {
      passed: true,
      status: 'approved',
      gate_status: 'approved',
      attempts: currentAttempts,
      max_attempts: maxAttempts,
      evaluated_files: evaluatedFiles,
      failed_files: [],
      error: null,
      feedback: `All ${evaluatedFiles.length} deliverable(s) passed the heuristic quality gate (< 3.0 penalty and < 3.0% flagged paragraphs).`
    };
    workflowStatus.document_gate = result;
    return result;
  }

  const isExhausted = previousAttempts >= maxAttempts || currentAttempts > maxAttempts;
  const fontDirectives =
    '\n\nMandatory Konoha Font System Directives:\n' +
    '- Cover: Inter Display / Inter Bold\n' +
    '- Headings: Inter SemiBold / Inter Bold\n' +
    '- Content / Body: Inter Regular (~10.5–11 pt for A4)\n' +
    '- Footer / Metadata: Inter Regular / Medium (~8–9 pt, neutral #64748B)\n' +
    '- Technical / Code: JetBrains Mono\n' +
    '- Cover Layout: Reference chromatic mesh card (assets/cover-reference.jpg), 0 dark fills\n';
  const feedbackMessage = (isExhausted
    ? `Tokubetsu-Jonin Quality Gate EXHAUSTED after ${previousAttempts}/${maxAttempts} attempts.\nBlockers:\n${remediationDirectives.join('\n')}`
    : `Tokubetsu-Jonin Quality Gate FAILED (Attempt ${currentAttempts}/${maxAttempts}). Regeneration required.\nDiagnostic Directives:\n${remediationDirectives.join('\n')}`) + fontDirectives;

  if (isExhausted) workflowStatus.phase = 'failed';
  workflowStatus.document_attempts = currentAttempts;
  workflowStatus.document_retry_count = currentAttempts;

  const result: DeliverablesGateResult = {
    passed: false,
    status: isExhausted ? 'failed' : 'regenerate',
    gate_status: isExhausted ? 'exhausted' : 'regenerate',
    attempts: currentAttempts,
    max_attempts: maxAttempts,
    evaluated_files: evaluatedFiles,
    failed_files: failedFiles,
    error: isExhausted ? 'Retry budget exhausted without meeting < 3.0 heuristic threshold' : 'Deliverables exceeded heuristic gate threshold (< 3.0)',
    feedback: feedbackMessage
  };
  workflowStatus.document_gate = result;
  return result;
}

const THRESHOLDS = {
  MAX_SCORE: GATE_THRESHOLD,
  MAX_FLAGGED_PARAGRAPH_RATIO: GATE_THRESHOLD,
  MAX_RETRIES: MAX_GATE_ATTEMPTS
};

export {
  MAX_GATE_ATTEMPTS,
  GATE_THRESHOLD,
  THRESHOLDS,
  DOC_EXTENSIONS,
  evaluateDeliverable,
  discoverDeliverables,
  evaluateDeliverablesGate
};
