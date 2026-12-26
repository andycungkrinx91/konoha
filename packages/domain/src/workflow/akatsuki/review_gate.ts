/**
 * Akatsuki security-gate evaluation.
 */

import {
  type BlueTeamRemediationRecord,
  type PostForensicVerificationSummary,
  evaluateBlueTeamLifecycleGate
} from './post_forensic_gate';

export interface BlockedToolEntry {
  tool: string;
}

export interface SecurityFinding {
  severity?: string;
  [key: string]: unknown;
}

export interface AkatsukiReviewPayload {
  workflow_type?: string;
  lab_name?: string;
  network_isolated?: boolean;
  host_execution_denied?: boolean;
  cleanup_confirmed?: boolean;
  tools_blocked?: BlockedToolEntry[];
  stop_conditions?: string[];
  status?: string;
  gate_decision?: string;
  critical_count?: number;
  high_count?: number;
  findings?: SecurityFinding[];
  remediation_records?: BlueTeamRemediationRecord[];
  require_post_forensic_verification?: boolean;
  post_forensic_verification?: Partial<PostForensicVerificationSummary>;
}

export interface AkatsukiGateResult {
  gate: 'akatsuki_security';
  decision: 'passed' | 'blocked';
  passed: boolean;
  critical_count: number;
  high_count: number;
  findings: SecurityFinding[];
  reason: string;
}

export function resolveRedTeamFailReason(rev: AkatsukiReviewPayload): string {
  if (rev.tools_blocked && rev.tools_blocked.length > 0) {
    return `Security gate blocked: Red-team review lacks required sandbox isolation evidence (requested blocked tools: ${rev.tools_blocked.map((t) => t.tool).join(', ')}).`;
  }
  if (rev.stop_conditions && rev.stop_conditions.length > 0) {
    return `Security gate blocked: Red-team review lacks required sandbox isolation evidence (stopped due to safety condition: ${rev.stop_conditions.join('; ')}).`;
  }
  if (rev.cleanup_confirmed !== true) {
    return 'Security gate blocked: Red-team review lacks required sandbox isolation evidence (cleanup could not be confirmed).';
  }
  return 'Security gate blocked: Red-team review lacks required sandbox isolation evidence (akatsuki-lab on LXC/Docker with network isolation).';
}

export function evaluateAkatsukiReview(
  rev: AkatsukiReviewPayload,
  defaultLabName: string
): AkatsukiGateResult {
  const lifecycleCheck = evaluateBlueTeamLifecycleGate(rev.remediation_records, {
    requireRecords: rev.require_post_forensic_verification === true
  });
  const findings: SecurityFinding[] = [...(rev.findings || [])];
  const existingIds = new Set(findings.map((f) => String(f.id || '')));
  let addedCritical = 0;
  let lifecycleReason: string | null = null;

  if (lifecycleCheck.enforced && !lifecycleCheck.passed) {
    lifecycleReason = lifecycleCheck.reason;
    for (const violation of lifecycleCheck.violations) {
      const findingId = `POST_FORENSIC_STALE_OR_INVALID_${violation.remId}`;
      if (!existingIds.has(findingId)) {
        findings.push({
          id: findingId,
          severity: 'critical',
          component: 'akatsuki/post_forensic_gate',
          title: `Post-Forensic verification blocked for ${violation.remId} (${violation.findingId})`,
          description: violation.reason
        });
        existingIds.add(findingId);
        addedCritical++;
      }
    }
  } else if (rev.post_forensic_verification?.passed === false) {
    lifecycleReason =
      rev.post_forensic_verification.reason ||
      'Security gate blocked: Post-Forensic verification failed.';
    if (!existingIds.has('POST_FORENSIC_VERIFICATION_FAILED')) {
      findings.push({
        id: 'POST_FORENSIC_VERIFICATION_FAILED',
        severity: 'critical',
        component: 'akatsuki/post_forensic_gate',
        title: 'Post-Forensic verification failed',
        description: lifecycleReason
      });
      addedCritical++;
    }
  }

  const baseCritical = Math.max(
    rev.critical_count || 0,
    (rev.findings || []).filter((f) => f.severity === 'critical').length
  );
  const critical = Math.max(
    baseCritical + addedCritical,
    findings.filter((f) => f.severity === 'critical').length
  );
  const high = Math.max(
    rev.high_count || 0,
    findings.filter((f) => f.severity === 'high').length
  );

  const isRedTeam = rev.workflow_type === 'red_team';
  const labValid =
    !isRedTeam ||
    (rev.lab_name === defaultLabName &&
      rev.network_isolated === true &&
      rev.host_execution_denied === true &&
      rev.cleanup_confirmed === true &&
      (!rev.tools_blocked || rev.tools_blocked.length === 0) &&
      (!rev.stop_conditions || rev.stop_conditions.length === 0) &&
      rev.status === 'completed');

  const lifecycleValid =
    (!lifecycleCheck.enforced || lifecycleCheck.passed) &&
    rev.post_forensic_verification?.passed !== false;
  const passed =
    rev.gate_decision === 'passed' && critical === 0 && high === 0 && labValid && lifecycleValid;

  let failReason = 'Akatsuki security review verified clean with required sandbox isolation evidence.';
  if (!lifecycleValid && lifecycleReason) {
    failReason = lifecycleReason;
  } else if (isRedTeam && !labValid) {
    failReason = resolveRedTeamFailReason(rev);
  } else if (!passed) {
    failReason = `Security gate blocked: ${critical} critical, ${high} high findings.`;
  }

  return {
    gate: 'akatsuki_security',
    decision: passed ? 'passed' : 'blocked',
    passed,
    critical_count: critical,
    high_count: high,
    findings,
    reason: failReason
  };
}
