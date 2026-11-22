/**
 * Immutable remediation protocol for static-analysis verdicts.
 *
 * `aislop` reports errors, warnings, and failures that are only closed by a sequence,
 * never by a single edit: the cause is fixed, the covering test is retested, and the same
 * scope is rescanned until the finding is absent. Encoding the sequence as one ordered
 * constant keeps every client surface — discipline contract, delegation envelope,
 * direct-mode guidance — from inventing its own order or skipping a stage.
 */

export interface RemediationStage {
  readonly id: string;
  readonly label: string;
  readonly rule: string;
}

export const REMEDIATION_STAGES: readonly RemediationStage[] = Object.freeze([
  Object.freeze({
    id: 'fixing-remediation',
    label: 'Fixing remediation',
    rule: 'fix the cause at the reported file:line; never suppress or baseline'
  }),
  Object.freeze({
    id: 'retest',
    label: 'Retest',
    rule: 're-run the covering test/build; keep the exit code'
  }),
  Object.freeze({
    id: 'rescan',
    label: 'Rescan',
    rule: 're-run npx aislop on the same scope; the finding must be gone'
  })
]);

export const REMEDIATION_ORDER: readonly string[] = Object.freeze(
  REMEDIATION_STAGES.map((stage) => stage.id)
);

export const REMEDIATION_VERDICTS: readonly string[] = Object.freeze(['error', 'warning', 'failure']);

export const REMEDIATION_INVARIANT =
  'aislop findings ⇒ fixing remediation → retest → rescan; no success claim before a clean rescan.';

export const REMEDIATION_HEADING = '## Immutable Remediation Loop (aislop error/warning/failure)';

export function formatRemediationProtocol(): string {
  const steps = REMEDIATION_STAGES.map(
    (stage, index) => `${index + 1}. ${stage.label} — ${stage.rule}.`
  );
  return `${REMEDIATION_HEADING}\n${steps.join('\n')}`;
}

/**
 * Guard the sequence against drift. Callers that assemble their own wording run their
 * stage ids through this so a reorder fails loudly instead of silently shipping a weaker
 * protocol.
 */
export function assertRemediationOrder(sequence: unknown): true {
  const given = Array.isArray(sequence) ? sequence.map(String) : [];
  if (given.length !== REMEDIATION_ORDER.length) {
    throw new Error(
      `Remediation loop must carry ${REMEDIATION_ORDER.length} stages, received ${given.length}.`
    );
  }
  for (let index = 0; index < REMEDIATION_ORDER.length; index += 1) {
    const expected = REMEDIATION_ORDER[index];
    if (given[index] !== expected) {
      throw new Error(
        `Remediation order drift at position ${index}: expected "${expected}", received "${given[index]}". The loop is immutable: fixing remediation → retest → rescan.`
      );
    }
  }
  return true;
}
