/**
 * Runtime Post-Forensic lifecycle and stale-evidence verification gate for
 * Akatsuki Blue-Team workflows (Issues #93 and #94).
 */

export type ChangeLifecycleState =
  | 'proposed'
  | 'prepared'
  | 'operator_applied'
  | 'independently_verified';

export interface BlueTeamRemediationRecord {
  readonly remId: string;
  readonly findingId: string;
  readonly state: ChangeLifecycleState;
  readonly preChangeSha256: string;
  readonly preparedArtifactSha256?: string;
  readonly operatorConfirmedBy?: string;
  readonly appliedAtUtc?: string;
  readonly targetEnvironment?: string;
  readonly pevdId?: string;
  readonly postForensicSha256?: string;
  readonly postForensicCollectedAtUtc?: string;
}

export type ChangeTransition =
  | { readonly targetState: 'prepared'; readonly preparedArtifactSha256: string }
  | {
      readonly targetState: 'operator_applied';
      readonly operatorConfirmedBy: string;
      readonly appliedAtUtc: string;
      readonly targetEnvironment: string;
    }
  | {
      readonly targetState: 'independently_verified';
      readonly pevdId: string;
      readonly postForensicSha256: string;
      readonly collectedAtUtc: string;
    };

export interface PostForensicViolation {
  readonly remId: string;
  readonly findingId: string;
  readonly state: string;
  readonly reason: string;
}

export interface PostForensicVerificationSummary {
  readonly enforced: boolean;
  readonly passed: boolean;
  readonly checked_records: number;
  readonly violations: PostForensicViolation[];
  readonly reason: string;
}

function hasNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function parseUtcMs(value: unknown): number {
  if (!hasNonEmptyText(value)) return Number.NaN;
  return Date.parse(value.trim());
}

/**
 * Advance a remediation record through the strict 4-state lifecycle:
 * proposed -> prepared -> operator_applied -> independently_verified.
 */
export function advanceChangeState(
  record: BlueTeamRemediationRecord,
  transition: ChangeTransition
): BlueTeamRemediationRecord {
  if (transition.targetState === 'prepared') {
    if (record.state !== 'proposed') {
      throw new Error(`Invalid transition ${record.state} -> prepared`);
    }
    if (!hasNonEmptyText(transition.preparedArtifactSha256)) {
      throw new Error('Prepared state requires artifact SHA-256');
    }
    return {
      ...record,
      state: 'prepared',
      preparedArtifactSha256: transition.preparedArtifactSha256.trim()
    };
  }

  if (transition.targetState === 'operator_applied') {
    if (record.state !== 'prepared') {
      throw new Error(`Invalid transition ${record.state} -> operator_applied`);
    }
    const appliedMs = parseUtcMs(transition.appliedAtUtc);
    if (
      !hasNonEmptyText(transition.operatorConfirmedBy) ||
      !hasNonEmptyText(transition.targetEnvironment) ||
      Number.isNaN(appliedMs)
    ) {
      throw new Error(
        'Operator-applied state requires human operator, environment, and valid UTC timestamp'
      );
    }
    return {
      ...record,
      state: 'operator_applied',
      operatorConfirmedBy: transition.operatorConfirmedBy.trim(),
      appliedAtUtc: transition.appliedAtUtc.trim(),
      targetEnvironment: transition.targetEnvironment.trim()
    };
  }

  if (record.state !== 'operator_applied') {
    throw new Error(
      `Invalid transition ${record.state} -> independently_verified: operator confirmation is mandatory`
    );
  }
  const appliedMs = parseUtcMs(record.appliedAtUtc);
  if (
    !hasNonEmptyText(record.operatorConfirmedBy) ||
    !hasNonEmptyText(record.targetEnvironment) ||
    Number.isNaN(appliedMs)
  ) {
    throw new Error(
      'Independent verification requires complete operator confirmation and valid UTC apply timestamp'
    );
  }
  if (!hasNonEmptyText(transition.pevdId) || !transition.pevdId.trim().startsWith('PEVD-')) {
    throw new Error('Independent verification requires a PEVD-* ID');
  }
  if (
    !hasNonEmptyText(transition.postForensicSha256) ||
    !hasNonEmptyText(record.preChangeSha256) ||
    transition.postForensicSha256.trim() === record.preChangeSha256.trim()
  ) {
    throw new Error('Post-forensic evidence hash must differ from Stage 1 pre-change hash');
  }
  const collectedMs = parseUtcMs(transition.collectedAtUtc);
  if (Number.isNaN(collectedMs) || collectedMs <= appliedMs) {
    throw new Error('Post-Forensic timestamp must be strictly after operator apply timestamp');
  }
  return {
    ...record,
    state: 'independently_verified',
    pevdId: transition.pevdId.trim(),
    postForensicSha256: transition.postForensicSha256.trim(),
    postForensicCollectedAtUtc: transition.collectedAtUtc.trim()
  };
}

/**
 * Evaluate whether a single remediation record meets all fail-closed closure criteria.
 */
export function evaluateFindingClosure(
  record: BlueTeamRemediationRecord
): { readonly canClose: boolean; readonly reason: string } {
  const findingLabel = hasNonEmptyText(record.findingId) ? record.findingId.trim() : 'unknown-finding';
  const remLabel = hasNonEmptyText(record.remId) ? record.remId.trim() : 'unknown-rem';

  if (record.state !== 'independently_verified') {
    return {
      canClose: false,
      reason: `Cannot close ${findingLabel} (${remLabel}) from "${String(record.state)}"; operator confirmation and fresh Post-Forensic verification are required`
    };
  }
  if (!hasNonEmptyText(record.operatorConfirmedBy) || !hasNonEmptyText(record.targetEnvironment)) {
    return {
      canClose: false,
      reason: `Cannot close ${findingLabel} (${remLabel}) without named operator confirmation and target environment`
    };
  }
  const appliedMs = parseUtcMs(record.appliedAtUtc);
  const collectedMs = parseUtcMs(record.postForensicCollectedAtUtc);
  if (Number.isNaN(appliedMs) || Number.isNaN(collectedMs) || collectedMs <= appliedMs) {
    return {
      canClose: false,
      reason: `Cannot close ${findingLabel} (${remLabel}): Post-Forensic PEVD timestamp must be strictly after operator apply UTC timestamp`
    };
  }
  if (!hasNonEmptyText(record.pevdId) || !record.pevdId.trim().startsWith('PEVD-')) {
    return {
      canClose: false,
      reason: `Cannot close ${findingLabel} (${remLabel}) without a valid PEVD-* post-forensic artifact ID`
    };
  }
  if (
    !hasNonEmptyText(record.preChangeSha256) ||
    !hasNonEmptyText(record.postForensicSha256) ||
    record.postForensicSha256.trim() === record.preChangeSha256.trim()
  ) {
    return {
      canClose: false,
      reason: `Cannot close ${findingLabel} (${remLabel}) without distinct post-change SHA-256 proof`
    };
  }
  return {
    canClose: true,
    reason: `${findingLabel} verified via ${record.pevdId.trim()}`
  };
}

/**
 * Evaluate structured REM-slash-PEVD records inside Blue-Team workflows and final gates.
 * When no structured records are supplied and requireRecords is false, leaves
 * verification unenforced so legacy non-lifecycle checks stay backward-compatible.
 */
export function evaluateBlueTeamLifecycleGate(
  records: readonly BlueTeamRemediationRecord[] | null | undefined,
  options: { requireRecords?: boolean } = {}
): PostForensicVerificationSummary {
  const requireRecords = options.requireRecords === true;
  if (!Array.isArray(records) || records.length === 0) {
    if (requireRecords) {
      return {
        enforced: true,
        passed: false,
        checked_records: 0,
        violations: [
          {
            remId: 'REM-MISSING',
            findingId: 'POST-FORENSIC-GATE',
            state: 'missing',
            reason: 'Post-Forensic verification is required, but zero REM-*/PEVD-* remediation records were provided.'
          }
        ],
        reason: 'Security gate blocked: Post-Forensic verification requires at least one verified REM-*/PEVD-* record.'
      };
    }
    return {
      enforced: false,
      passed: true,
      checked_records: 0,
      violations: [],
      reason: 'No structured REM-*/PEVD-* records supplied; procedural Post-Forensic timestamp verification applies to unmodeled operator exports.'
    };
  }

  const violations: PostForensicViolation[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || typeof rec !== 'object') {
      violations.push({
        remId: `REM-INVALID-${i}`,
        findingId: 'POST-FORENSIC-GATE',
        state: 'invalid',
        reason: `Remediation record at index ${i} is not a valid object.`
      });
      continue;
    }
    const remId = hasNonEmptyText(rec.remId) ? rec.remId.trim() : `REM-MISSING-${i}`;
    const findingId = hasNonEmptyText(rec.findingId) ? rec.findingId.trim() : 'unknown-finding';
    if (!remId.startsWith('REM-')) {
      violations.push({
        remId,
        findingId,
        state: String(rec.state ?? 'unknown'),
        reason: `Remediation record "${remId}" must use a canonical REM-* identifier.`
      });
      continue;
    }
    const closure = evaluateFindingClosure(rec);
    if (!closure.canClose) {
      violations.push({
        remId,
        findingId,
        state: String(rec.state ?? 'unknown'),
        reason: closure.reason
      });
    }
  }

  return {
    enforced: true,
    passed: violations.length === 0,
    checked_records: records.length,
    violations,
    reason: violations.length === 0
      ? `Verified ${records.length} REM-*/PEVD-* record(s) strictly newer than operator apply timestamps.`
      : `Security gate blocked: ${violations.length} of ${records.length} REM-*/PEVD-* record(s) failed Post-Forensic freshness or state-transition checks (${violations[0].reason}).`
  };
}
