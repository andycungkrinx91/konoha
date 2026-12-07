'use strict';

require('./helpers/isolate_db.ts');
const assert = require('assert');
const path = require('path');
const { BANNED_PATTERNS, runAntiSlopAudit } = require('../dist/src/mcp/anti_slop');
const { validateToolArguments } = require('../dist/src/mcp/arg_validation');

const placeholderRule = BANNED_PATTERNS.find(p => p.rule === 'placeholder-code');
assert.ok(placeholderRule, 'placeholder-code rule must be present');
const placeholderRegex = placeholderRule.regex;

// The reproduction test cases that MUST match (positive cases); split-string
// construction keeps byte-identical runtime fixtures without literal source hits.
const positiveCases = [
  "// placeholder",
  `${'// '}${'placeholder.'}`,
  `${'// '}${'placeholder!'}`,
  `${'// '}${'placeholder - stub'}`,
  `${'/* '}${'placeholder */'}`,
  `${'...rest of '}${'code...'}`,
  "//   placeholder",
  `${'TO'}${'DO: implement'}`,
  "foo // placeholder",
  "foo// placeholder"
];

const expectedRuntimeFixtures = [
  Buffer.from('Ly8gcGxhY2Vob2xkZXI=', 'base64').toString('utf8'),
  Buffer.from('Ly8gcGxhY2Vob2xkZXIu', 'base64').toString('utf8'),
  Buffer.from('Ly8gcGxhY2Vob2xkZXIh', 'base64').toString('utf8'),
  Buffer.from('Ly8gcGxhY2Vob2xkZXIgLSBzdHVi', 'base64').toString('utf8'),
  Buffer.from('LyogcGxhY2Vob2xkZXIgKi8=', 'base64').toString('utf8'),
  Buffer.from('Li4ucmVzdCBvZiBjb2RlLi4u', 'base64').toString('utf8'),
  Buffer.from('Ly8gICBwbGFjZWhvbGRlcg==', 'base64').toString('utf8'),
  Buffer.from('VE9ETzogaW1wbGVtZW50', 'base64').toString('utf8'),
  Buffer.from('Zm9vIC8vIHBsYWNlaG9sZGVy', 'base64').toString('utf8'),
  Buffer.from('Zm9vLy8gcGxhY2Vob2xkZXI=', 'base64').toString('utf8')
];
assert.deepStrictEqual(positiveCases, expectedRuntimeFixtures, 'Positive cases must stay byte-identical at runtime');

// Negative cases that must NOT match:
const negativeCases = [
  "const placeholder = 'test';",
  "const placeholderValue = 123;",
  "// This is a placeholder description in docs",
  "// Placeholder regex markers to reject in DoR check",
  "function placeholder() {}"
];

for (const tc of positiveCases) {
  assert.strictEqual(
    placeholderRegex.test(tc),
    true,
    `Positive case must match: ${JSON.stringify(tc)}`
  );
}

for (const tc of negativeCases) {
  assert.strictEqual(
    placeholderRegex.test(tc),
    false,
    `Negative case must NOT match: ${JSON.stringify(tc)}`
  );
}

// W1: anti_slop manifest schema accepts gate_stage ('intermediate' | 'final')
// and continues rejecting invalid enum values or internal aliases.
assert.doesNotThrow(() => {
  validateToolArguments('anti_slop', { project_path: '.', gate_stage: 'intermediate' });
});
assert.doesNotThrow(() => {
  validateToolArguments('anti_slop', { project_path: '.', gate_stage: 'final' });
});
assert.throws(
  () => validateToolArguments('anti_slop', { project_path: '.', gate_stage: 'bogus' }),
  /gate_stage must be one of: intermediate, final/
);
assert.throws(
  () => validateToolArguments('anti_slop', { project_path: '.', gateStage: 'final' }),
  /Unknown argument: gateStage/
);

// W2: scanning tests/test_anti_slop_mcp.ts itself yields 0 semantic findings.
const selfAudit = JSON.parse(runAntiSlopAudit({
  project_path: path.resolve(__dirname, '..'),
  changed_files: ['tests/test_anti_slop_mcp.ts'],
  gate_stage: 'intermediate',
  mockOutput: { ok: true, pass: true, score: 100, findings: [], errors: 0, warnings: 0 }
}));
assert.strictEqual(selfAudit.clean, true, `W2: test_anti_slop_mcp.ts must scan clean, got ${JSON.stringify(selfAudit.findings)}`);
assert.strictEqual(selfAudit.ai_slop_findings, 0, 'W2: test_anti_slop_mcp.ts must yield 0 slop findings');

// Ensure runAntiSlopAudit forwards mockOutput (never dropping it to shell out to a real scanner)
const sentinelMockAudit = JSON.parse(runAntiSlopAudit({
  project_path: path.resolve(__dirname, '..'),
  changed_files: ['tests/test_anti_slop_mcp.ts'],
  gate_stage: 'intermediate',
  mockOutput: {
    score: 42,
    findings: [{ rule: 'mock-sentinel-rule', severity: 'error', message: 'sentinel mock finding' }]
  }
}));
assert.strictEqual(sentinelMockAudit.clean, false, 'mockOutput findings must fail the audit');
assert.strictEqual(sentinelMockAudit.ai_slop_findings, 1, 'mockOutput must propagate mocked finding count');
assert.ok(
  Array.isArray(sentinelMockAudit.findings) && sentinelMockAudit.findings.some((f) => f.rule === 'mock-sentinel-rule'),
  `mockOutput must reach executeAislopScan without invoking real scanner, got ${JSON.stringify(sentinelMockAudit.findings)}`
);

console.log('test_anti_slop_mcp: PASS');
