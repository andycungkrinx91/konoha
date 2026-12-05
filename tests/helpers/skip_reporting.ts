'use strict';

/**
 * tests/helpers/skip_reporting.ts
 *
 * Classifies test suite stdout so whole-suite skips and partial skipped checks
 * are explicitly surfaced as SKIPPED instead of being silently counted as PASS.
 */

export interface SuiteSkipReport {
  status: 'pass' | 'partial_skip' | 'skipped';
  reasons: string[];
  casePassCount: number;
  caseSkipCount: number;
}

const PASS_EVIDENCE_PATTERNS = [
  /^\s*(?:✓|✔|✅|PASS\b|All .* passed|Passed\b)/m,
  /^\s*#\s*pass\s+[1-9]\d*\b/m
];

const WHOLE_SUITE_SKIP_LINE = /^\s*SKIP(?:\s+(test_[A-Za-z0-9_.-]+))?:\s*(.+)$/;
const GENERAL_SKIP_LINE = /^\s*(?:SKIPPED(?:\[[^\]]+\])?(?::|\s+)|skip:\s*|SKIP\s+[^:]+:\s*|SKIP\s+\d+\.\s+)/i;
const NODE_TEST_PASS_LINE = /^#\s*pass\s+(\d+)\s*$/;
const NODE_TEST_SKIP_LINE = /^#\s*skipped\s+(\d+)\s*$/;
const OPT_IN_SKIP_NOTE = /^\s*(?:✓\s*)?(?:Deployed mirror comparison skipped|.*external surface skipped\.|⚠ .*skipped due to.*)/i;

function pushUnique(list: string[], value: string): void {
  const trimmed = value.trim();
  if (trimmed && !list.includes(trimmed)) {
    list.push(trimmed);
  }
}

/**
 * Inspect stdout from a suite that exited 0 to determine whether it passed cleanly,
 * skipped individual checks cleanly, or skipped the entire suite.
 */
function analyzeSuiteOutput(stdout: string, suiteName = ''): SuiteSkipReport {
  const text = String(stdout || '');
  const reasons: string[] = [];
  let hasWholeSuiteMarker = false;
  let tapPassCount = 0;
  let tapSkipCount = 0;
  const stem = suiteName.replace(/\.(?:ts|js)$/, '');

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const passMatch = NODE_TEST_PASS_LINE.exec(line);
    if (passMatch) {
      tapPassCount = Math.max(tapPassCount, Number(passMatch[1]) || 0);
      continue;
    }

    const skipMatch = NODE_TEST_SKIP_LINE.exec(line);
    if (skipMatch) {
      const count = Number(skipMatch[1]) || 0;
      tapSkipCount = Math.max(tapSkipCount, count);
      if (count > 0) {
        pushUnique(reasons, `node:test skipped ${count} test(s)`);
      }
      continue;
    }

    const wholeMatch = WHOLE_SUITE_SKIP_LINE.exec(line);
    if (wholeMatch) {
      const targetName = wholeMatch[1] || '';
      if (!targetName || !stem || targetName === stem || targetName === suiteName) {
        hasWholeSuiteMarker = true;
      }
      pushUnique(reasons, wholeMatch[2]);
      continue;
    }

    if (GENERAL_SKIP_LINE.test(line)) {
      pushUnique(reasons, line.replace(/^[^\w]+/, ''));
      continue;
    }

    if (OPT_IN_SKIP_NOTE.test(line)) {
      pushUnique(reasons, line.replace(/^[^\w]+/, ''));
    }
  }

  const hasPassEvidence = tapPassCount > 0 || PASS_EVIDENCE_PATTERNS.some((re) => re.test(text));
  const caseSkipCount = Math.max(tapSkipCount, reasons.length);

  if ((tapSkipCount > 0 && tapPassCount === 0) || (hasWholeSuiteMarker && !hasPassEvidence)) {
    return { status: 'skipped', reasons, casePassCount: tapPassCount, caseSkipCount };
  }
  if (reasons.length > 0) {
    return { status: 'partial_skip', reasons, casePassCount: tapPassCount, caseSkipCount };
  }
  return { status: 'pass', reasons: [], casePassCount: tapPassCount, caseSkipCount: 0 };
}

module.exports = { analyzeSuiteOutput };
