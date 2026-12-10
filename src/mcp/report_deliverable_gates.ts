/**
 * src/mcp/report_deliverable_gates.ts — specialist deliverable gates for report_from_agent.
 *
 * Split out of memory_project_context so the Jonin first-pass UI gate, its surface
 * options, and the Tokubetsu document-quality gate stay readable on their own.
 */
'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';

// Only reports that name UI surface files are audited: a backend report must not pull
// unrelated HTML/CSS from the surrounding workspace into the 6-gate UI check.
const UI_SURFACE_FILE_RE = /\.(?:css|scss|html?|svelte|vue|astro|tsx|jsx)$/i;
const UI_SURFACE_KINDS: readonly string[] = ['marketing', 'application', 'docs'];

export interface DeliverableRejectionDetail {
  check: string;
  pattern: string;
  expected: string;
  file: string;
  line: number;
  location: string;
}

export interface JoninUiGateSummary {
  passed: boolean;
  issues: string[];
  files_scanned: string[];
  rejections?: DeliverableRejectionDetail[];
  [key: string]: unknown;
}

function _formatBatchedRejections(
  prefix: string,
  rejections: readonly DeliverableRejectionDetail[],
  maxItems = 6
): string {
  const unique: DeliverableRejectionDetail[] = [];
  const seen = new Set<string>();
  for (const r of rejections) {
    const key = `${r.check}::${r.location}::${r.pattern}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
  }
  if (unique.length <= 1) {
    const first = unique[0] || rejections[0];
    return `${prefix} ${first.check} (${first.location}): ${first.expected} [pattern: ${first.pattern}]`;
  }
  const shown = unique.slice(0, maxItems);
  const lines = shown.map((r, i) => `${i + 1}. ${r.check} (${r.location}): ${r.pattern} -> ${r.expected}`);
  const more = unique.length > maxItems ? `; +${unique.length - maxItems} more in rejections[]` : '';
  return `${prefix} (${unique.length} issues) ${lines.join('; ')}${more}`;
}

function _findEvidenceLine(filePath: string, needle: string): number {
  if (!filePath || !needle) return 1;
  try {
    if (!/\.(?:md|txt|html?|css|scss|ts|js|svelte|vue|tsx|jsx)$/i.test(filePath)) return 1;
    const raw = fs.readFileSync(filePath, 'utf8');
    const idx = raw.toLowerCase().indexOf(needle.toLowerCase().slice(0, 64));
    if (idx < 0) return 1;
    let line = 1;
    for (let i = 0; i < idx; i += 1) {
      if (raw.charCodeAt(i) === 10) line += 1;
    }
    return line;
  } catch {
    return 1;
  }
}

export function inspectStandaloneFrontendUiGate(projectPath: string): JoninUiGateSummary | null {
  try {
    const pkgPath = require('node:path').join(projectPath, 'package.json');
    if (!fs.existsSync(pkgPath)) return null;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    if (!pkg || pkg.name === 'konoha') return null;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const isFrontendApp = ['next', 'nuxt', 'svelte', '@sveltejs/kit', '@angular/core'].some((d) => Boolean(deps[d]));
    if (!isFrontendApp) return null;
    const domain = require('@konoha/domain');
    const monitor = domain.workflowJoninLiveBrowserMonitor as {
      collectProjectUiSource?: (dir: string) => { filesScanned: string[] };
      auditProjectUiDirectory?: (dir: string) => JoninUiGateSummary;
    } | undefined;
    if (!monitor?.collectProjectUiSource || !monitor?.auditProjectUiDirectory) return null;
    const collected = monitor.collectProjectUiSource(projectPath);
    if (!collected || collected.filesScanned.length === 0) return null;
    return monitor.auditProjectUiDirectory(projectPath);
  } catch {
    return null;
  }
}

export function checkJoninDeliverables(
  filesCreated: string[] | null,
  filesModified: string[] | null,
  projectPath: string,
  summary: string,
  finalStatus: string,
  uiOptions: { surface?: string | null; optOut?: boolean } = {}
): { finalStatus: string; summary: string; uiGate?: JoninUiGateSummary; rejections?: DeliverableRejectionDetail[] } {
  if (finalStatus !== 'completed') return { finalStatus, summary };
  const domain = require('@konoha/domain');
  const monitor = domain.workflowJoninLiveBrowserMonitor as {
    collectProjectUiSource?: (dir: string, files?: readonly string[]) => { filesScanned: string[] };
    auditProjectUiDirectory?: (
      dir: string,
      files?: readonly string[],
      options?: { surface?: string | null; optOut?: boolean }
    ) => JoninUiGateSummary;
  } | undefined;
  if (!monitor?.collectProjectUiSource || !monitor?.auditProjectUiDirectory) return { finalStatus, summary };

  const candidates = [...(filesCreated || []), ...(filesModified || [])]
    .filter((f): f is string => typeof f === 'string' && f.length > 0);
  if (!candidates.some((f) => UI_SURFACE_FILE_RE.test(f))) return { finalStatus, summary };
  const collected = monitor.collectProjectUiSource(projectPath, candidates);
  if (!collected || collected.filesScanned.length === 0) return { finalStatus, summary };

  // Surface awareness: the audit only blocks gates that apply to this surface, so a
  // dashboard/admin/docs build is not rejected for lacking a marketing hero carousel.
  // A report may also declare its own surface or an explicit recorded opt-out.
  const requestedSurface = typeof uiOptions.surface === 'string' ? uiOptions.surface.trim().toLowerCase() : '';
  if (requestedSurface && !UI_SURFACE_KINDS.includes(requestedSurface)) {
    const file = candidates[0] || 'report';
    const rejection: DeliverableRejectionDetail = {
      check: 'ui_surface',
      pattern: requestedSurface,
      expected: 'ui_surface must be one of: marketing, application, docs',
      file,
      line: 1,
      location: `${file}:1`
    };
    return {
      finalStatus: 'rejected',
      summary: _formatBatchedRejections('[FIRST-PASS UI GATE REJECTED]', [rejection]),
      rejections: [rejection]
    };
  }
  const uiGate = monitor.auditProjectUiDirectory(projectPath, candidates, {
    surface: requestedSurface || null,
    optOut: uiOptions.optOut === true
  });
  if (!uiGate.passed) {
    const fallbackFile = (uiGate.files_scanned && uiGate.files_scanned[0]) || candidates[0] || 'ui-source';
    const rejections: DeliverableRejectionDetail[] = Array.isArray(uiGate.rejections) && uiGate.rejections.length > 0
      ? uiGate.rejections
      : [{
          check: 'ui_gate',
          pattern: uiGate.issues[0] || 'ui_gate',
          expected: uiGate.issues[0] || 'Resolve UI gate requirement',
          file: fallbackFile,
          line: 1,
          location: `${fallbackFile}:1`
        }];
    return {
      finalStatus: 'rejected',
      summary: _formatBatchedRejections('[FIRST-PASS UI GATE REJECTED]', rejections, 6),
      uiGate,
      rejections
    };
  }
  return { finalStatus, summary, uiGate };
}

export function checkTokubetsuDeliverables(
  filesCreated: string[] | null,
  filesModified: string[] | null,
  summary: string,
  finalStatus: string,
  projectPath: string | null = null
): { finalStatus: string; summary: string; rejections?: DeliverableRejectionDetail[] } {
  const { evaluateDeliverable } = require('./doc_quality_gate');
  const filesToCheck = [...(filesCreated || []), ...(filesModified || [])];
  if (filesToCheck.length === 0) return { finalStatus, summary };

  let failedDoc: {
    score: number;
    file_path?: string;
    target: string;
    verdict: string;
    findings?: Array<{ rule?: string; evidence?: string }>;
    remediation_hints: string[];
  } | null = null;
  for (const f of filesToCheck) {
    const resolvedTarget = (typeof f === 'string' && projectPath && !path.isAbsolute(f))
      ? path.resolve(projectPath, f)
      : f;
    const evalRes = evaluateDeliverable(resolvedTarget);
    if (!evalRes.passed && !failedDoc) failedDoc = evalRes;
  }
  if (failedDoc) {
    const firstFinding = Array.isArray(failedDoc.findings) && failedDoc.findings.length > 0 ? failedDoc.findings[0] : null;
    const file = failedDoc.file_path || failedDoc.target;
    const pattern = firstFinding?.evidence || `score=${failedDoc.score}%`;
    const line = _findEvidenceLine(file, firstFinding?.evidence || '');
    const hint = failedDoc.remediation_hints[0];
    const thresholdNote = `Score ${failedDoc.score}% exceeds 3.0% threshold`;
    const rejection: DeliverableRejectionDetail = {
      check: firstFinding?.rule || 'doc_quality_gate',
      pattern,
      expected: hint ? `${thresholdNote}: ${hint}` : `${thresholdNote} (must be < 3.0%)`,
      file,
      line,
      location: `${file}:${line}`
    };
    return {
      finalStatus: 'rejected',
      summary: _formatBatchedRejections(`[QUALITY GATE REJECTED - Score ${failedDoc.score}% >= 3.0%]`, [rejection]),
      rejections: [rejection]
    };
  }
  return { finalStatus, summary };
}

export interface PersistContractsInput {
  safeTaskDir: string;
  cleanAgent: string;
  effTaskId: string;
  finalStatus: string;
  reportSummary: string;
  validation: unknown[];
  filesModified: string[];
  filesCreated: string[];
  verified: boolean;
  rootTaskId: string;
  sessionId: string;
  actClient: string;
}

export function persistReportToContractStore(input: PersistContractsInput): string | null {
  if (!input.safeTaskDir) return null;
  const contractStore = require('../workflow/kage-reviewer/sdlc_contract_store');
  const generatedId = `ctr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  contractStore.writeContractJsonlRecord(input.safeTaskDir, {
    record_id: generatedId,
    record_type: 'report',
    agent: input.cleanAgent,
    task_id: input.effTaskId,
    task_status: input.finalStatus,
    summary: input.reportSummary,
    validation: input.validation,
    files_modified: input.filesModified,
    files_created: input.filesCreated,
    verified: input.verified
  });
  const basePayload = {
    agent: input.cleanAgent,
    task_status: input.finalStatus,
    summary: input.reportSummary,
    validation: input.validation,
    files_modified: input.filesModified,
    verified: input.verified
  };
  const rootRec = contractStore.recordContract({
    ...(input.effTaskId === input.rootTaskId ? { id: generatedId } : {}),
    task_id: input.rootTaskId,
    record_type: 'report',
    session_id: input.sessionId,
    client: input.actClient,
    payload: { subtask_id: input.effTaskId, ...basePayload }
  });
  let recordId: string = (rootRec && typeof rootRec.id === 'string' && rootRec.id) ? rootRec.id : generatedId;
  if (input.effTaskId && input.effTaskId !== input.rootTaskId) {
    const subRec = contractStore.recordContract({
      id: generatedId,
      task_id: input.effTaskId,
      record_type: 'report',
      session_id: input.sessionId,
      client: input.actClient,
      payload: { root_task_id: input.rootTaskId, ...basePayload }
    });
    if (subRec && typeof subRec.id === 'string' && subRec.id) recordId = subRec.id;
  }
  return recordId;
}

export function buildCompactReportReceipt(params: {
  status: unknown;
  cleanAgent: string;
  finalStatus: string;
  verified: boolean;
  reason: string | null;
  remediation: string | null;
  uiGate: unknown;
  rejections?: DeliverableRejectionDetail[];
  learningsSavedCount?: number;
  recordId: string | null;
  effTaskId: string;
  advisorFields?: Record<string, unknown>;
}): Record<string, unknown> {
  const ui = params.uiGate && typeof params.uiGate === 'object' ? (params.uiGate as Record<string, unknown>) : null;
  const receipt: Record<string, unknown> = {
    status: params.status,
    agent: params.cleanAgent,
    task_status: params.finalStatus,
    verified: params.verified,
    reason: params.reason,
    remediation: params.remediation,
    ui_gate: ui ? { passed: Boolean(ui.passed), issues: Array.isArray(ui.issues) ? ui.issues : [] } : null,
    learnings_saved_count: typeof params.learningsSavedCount === 'number' ? params.learningsSavedCount : 0,
    record_id: params.recordId,
    task_id: params.effTaskId
  };
  if (Array.isArray(params.rejections) && params.rejections.length > 0) {
    receipt.rejections = params.rejections;
  }
  if (params.advisorFields) {
    Object.assign(receipt, params.advisorFields);
  }
  return receipt;
}

