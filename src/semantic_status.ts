'use strict';

export interface SemanticStatusInput {
  enabled?: boolean;
  runtime?: { enabled?: boolean; available?: boolean; reason?: string } | null;
  semanticFailed?: boolean;
  failureReason?: string | null;
}

function classifySemanticStatus({
  enabled = true,
  runtime = null,
  semanticFailed = false,
  failureReason = null
}: SemanticStatusInput = {}): { semanticStatus: string; semanticDegraded: boolean; reason: string | null } {
  if (!enabled || (runtime && runtime.enabled === false)) {
    return { semanticStatus: 'disabled', semanticDegraded: false, reason: null };
  }
  if (semanticFailed || !runtime || !runtime.available) {
    return {
      semanticStatus: 'degraded',
      semanticDegraded: true,
      reason: failureReason || (runtime && runtime.reason) || 'semantic runtime unavailable'
    };
  }
  return { semanticStatus: 'available', semanticDegraded: false, reason: null };
}

function mergeSemanticStatuses(statuses: Array<string | null | undefined> = []): string {
  const valid = statuses.filter(Boolean) as string[];
  if (valid.includes('degraded')) return 'degraded';
  if (valid.includes('available')) return 'available';
  if (valid.includes('disabled')) return 'disabled';
  return 'disabled';
}

export { classifySemanticStatus, mergeSemanticStatuses };
