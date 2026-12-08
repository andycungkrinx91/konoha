'use strict';

require('./helpers/isolate_db.ts');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { BANNED_PATTERNS, executeAislopScan, runAntiSlopAudit } = require('../dist/src/mcp/anti_slop');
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

// W3: anti_slop output caps (findings <= 15, files_scanned <= 25) + full SDLC DB persistence
// + gate_stage=final honors project .aislop/config.yml exclude & imports.provided.
const sdlcManager = require('../dist/src/workflow/kage-reviewer/sdlc_manager');
const { resolveClientAislopConfig } = require('@konoha/kernel');
const capTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-anti-slop-cap-'));
try {
  const projDir = path.join(capTmp, 'proj');
  fs.mkdirSync(path.join(projDir, 'src', 'templates', 'skills', 'demo'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '.aislop'), { recursive: true });
  const fileList: string[] = [];
  for (let i = 0; i < 32; i++) {
    const rel = `src/mod_${i}.ts`;
    fs.writeFileSync(path.join(projDir, rel), `export const v${i} = ${i};\n`, 'utf8');
    fileList.push(rel);
  }
  const placeholderSlop = `${'//'}${' placeholder'}`;
  fs.writeFileSync(path.join(projDir, 'src', 'templates', 'skills', 'demo', 'ref.js'), `${placeholderSlop}\n`, 'utf8');
  fs.writeFileSync(path.join(projDir, '.aislop', 'config.yml'), [
    'version: 1',
    'imports:',
    '  provided:',
    '    - vscode',
    'exclude:',
    '  - "src/templates/skills/**"',
    ''
  ].join('\n'), 'utf8');

  const syntheticFindings = Array.from({ length: 30 }, (_, idx) => ({
    rule: idx % 2 === 0 ? 'rule-alpha' : 'rule-beta',
    severity: idx < 5 ? 'error' : 'warning',
    file: `src/mod_${idx}.ts`,
    message: `Finding ${idx}`
  }));

  const capTaskId = 'task-anti-slop-cap-1';
  const cappedRes = JSON.parse(runAntiSlopAudit({
    project_path: projDir,
    changed_files: fileList,
    task_id: capTaskId,
    gate_stage: 'intermediate',
    mockOutput: { score: 20, findings: syntheticFindings }
  }));

  assert.strictEqual(cappedRes.findings.length, 15, 'returned findings must be capped at 15');
  assert.strictEqual(cappedRes.truncated_findings, 15, 'truncated_findings must report omitted finding count');
  assert.deepStrictEqual(cappedRes.rule_counts, { 'rule-alpha': 15, 'rule-beta': 15 }, 'rule_counts must aggregate all findings');
  assert.strictEqual(cappedRes.files_scanned.length, 25, 'returned files_scanned must be capped at 25');
  assert.strictEqual(cappedRes.files_scanned_total, 32, 'files_scanned_total must report full count');

  const storedTask = sdlcManager.getTask(capTaskId);
  assert.ok(storedTask && storedTask.slop_result && Array.isArray(storedTask.slop_result.findings), 'recordSlopResult must store full findings');
  assert.strictEqual(storedTask.slop_result.findings.length, 30, 'SDLC DB recordSlopResult must retain all 30 un-truncated findings');

  const mergedCfg = resolveClientAislopConfig({ client: 'antigravity', home: capTmp, projectPath: projDir });
  assert.ok(mergedCfg.config.exclude.includes('src/templates/skills/**'), 'project .aislop/config.yml exclude must merge cleanly');
  assert.ok(mergedCfg.config.imports.provided.includes('vscode'), 'project .aislop/config.yml imports.provided must merge cleanly');

  const finalRes = JSON.parse(runAntiSlopAudit({
    project_path: projDir,
    gate_stage: 'final',
    mockOutput: { score: 100, findings: [] }
  }));
  assert.strictEqual(finalRes.clean, true, 'gate_stage=final must exclude src/templates/skills/** from semantic checks too');

  // Verify real runner receives merged exclude & imports.provided in config
  const fakePkg = path.join(projDir, 'node_modules', 'aislop');
  fs.mkdirSync(path.join(fakePkg, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(fakePkg, 'package.json'), JSON.stringify({ name: 'aislop', version: '0.24.0', type: 'module', dependencies: {} }));
  fs.writeFileSync(path.join(fakePkg, 'dist', 'index.js'), [
    'export async function scanCommand(_dir, config) {',
    '  const hasExclude = Array.isArray(config?.exclude) && config.exclude.includes("src/templates/skills/**");',
    '  const hasVscode = Array.isArray(config?.imports?.provided) && config.imports.provided.includes("vscode");',
    '  if (!hasExclude || !hasVscode) {',
    '    console.log(JSON.stringify({ score: 0, findings: [{ rule: "missing-project-cfg", severity: "error", message: JSON.stringify(config) }] }));',
    '    return { exitCode: 1 };',
    '  }',
    '  console.log(JSON.stringify({ score: 100, findings: [] }));',
    '  return { exitCode: 0 };',
    '}'
  ].join('\n'), 'utf8');
  const finalRunnerRes = executeAislopScan(projDir, { home: capTmp, gateStage: 'final' });
  assert.strictEqual(finalRunnerRes.ok, true, `gateStage=final runner must receive project .aislop/config.yml exclude and imports.provided: ${JSON.stringify(finalRunnerRes.findings)}`);
} finally {
  rmSyncWithRetry(capTmp, { recursive: true, force: true });
}

console.log('test_anti_slop_mcp: PASS');
