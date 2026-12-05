/**
 * src/mcp/report_deliverable_gates.ts — specialist deliverable gates for report_from_agent.
 *
 * Split out of memory_project_context so the Jonin first-pass UI gate, its surface
 * options, and the Tokubetsu document-quality gate stay readable on their own.
 */
'use strict';

// Only reports that name UI surface files are audited: a backend report must not pull
// unrelated HTML/CSS from the surrounding workspace into the 6-gate UI check.
const UI_SURFACE_FILE_RE = /\.(?:css|scss|html?|svelte|vue|astro|tsx|jsx)$/i;
const UI_SURFACE_KINDS: readonly string[] = ['marketing', 'application', 'docs'];

export interface JoninUiGateSummary {
  passed: boolean;
  issues: string[];
  files_scanned: string[];
  [key: string]: unknown;
}

export function checkJoninDeliverables(
  filesCreated: string[] | null,
  filesModified: string[] | null,
  projectPath: string,
  summary: string,
  finalStatus: string,
  uiOptions: { surface?: string | null; optOut?: boolean } = {}
): { finalStatus: string; summary: string; uiGate?: JoninUiGateSummary } {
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
    return {
      finalStatus: 'rejected',
      summary: `[FIRST-PASS UI GATE REJECTED] Unknown ui_surface "${requestedSurface}" (expected marketing, application, or docs). ${summary}`
    };
  }
  const uiGate = monitor.auditProjectUiDirectory(projectPath, candidates, {
    surface: requestedSurface || null,
    optOut: uiOptions.optOut === true
  });
  if (!uiGate.passed) {
    return {
      finalStatus: 'rejected',
      summary: `[FIRST-PASS UI GATE REJECTED] ${uiGate.issues.join(' | ')}. ${summary}`,
      uiGate
    };
  }
  return { finalStatus, summary, uiGate };
}

export function checkTokubetsuDeliverables(filesCreated: string[] | null, filesModified: string[] | null, summary: string, finalStatus: string): { finalStatus: string; summary: string } {
  const { evaluateDeliverable } = require('./doc_quality_gate');
  const filesToCheck = [...(filesCreated || []), ...(filesModified || [])];
  if (filesToCheck.length === 0) return { finalStatus, summary };

  let failedDoc: { score: number; target: string; verdict: string; remediation_hints: string[] } | null = null;
  for (const f of filesToCheck) {
    const evalRes = evaluateDeliverable(f);
    if (!evalRes.passed && !failedDoc) failedDoc = evalRes;
  }
  if (failedDoc) {
    return {
      finalStatus: 'rejected',
      summary: `[QUALITY GATE REJECTED - Score ${failedDoc.score}% >= 3.0%] Deliverable "${failedDoc.target}" failed AI detection: ${failedDoc.verdict}. Remediation: ${failedDoc.remediation_hints.join('; ')}. ${summary}`
    };
  }
  return { finalStatus, summary };
}

