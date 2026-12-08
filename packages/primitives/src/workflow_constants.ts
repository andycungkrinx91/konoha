export const WORKFLOW_PHASES = Object.freeze([
  'route',
  'explore',
  'plan',
  'research',
  'execute',
  'document',
  'review',
  'synthesize',
  'done'
]);

export const HITL_GATES = Object.freeze(['plan_approval', 'delivery_signoff']);

const RUNNER_OR_TARGET_TOKEN =
  '(?:(?:npm|pnpm|yarn|bun|npx|node|tsx|ts-node|pytest|py\\.test|python3?|cargo|go|jest|vitest|mocha|playwright|eslint|tsc|aislop|ruff|golangci-lint|make|cmake|mvn|gradle|konoha|docker|rtk)\\b' +
  '|(?:^|[\\s(\\[{\'"`])[a-z0-9_./-]+\\.(?:[mc]?[jt]s|[jt]sx|py)\\b)';

export const VALIDATION_EVIDENCE_PATTERN = new RegExp(
  '(?:exit(?:ed)?(?:\\s+with)?(?:\\s+code)?(?:\\s+|[:=]\\s*)0\\b' +
  '|\\b0\\s+(?:errors?(?:\\s+and\\s+0\\s+warnings?)?|fail(?:ed|ures?)?|critical\\s+vulnerabilities|unhandled\\s+exploits)\\b' +
  '|\\b[1-9]\\d*(?:\\s*\\/\\s*[1-9]\\d*)?\\s+(?:(?:tests?|checks?|specs?|assertions?|suites?|cases?|files?)\\s+)?passed\\b' +
  '|\\bRan\\s+[1-9]\\d*\\s+tests?\\b[^\\r\\n]{0,60}\\bOK\\b' +
  '|' + RUNNER_OR_TARGET_TOKEN + '[^\\r\\n]{0,80}\\bpassed\\b' +
  '|\\b(?:pentest(?:ing)?|scan(?:ning)?|security\\s+audit|vulnerability\\s+assessment)\\s+completed\\b)',
  'i'
);
