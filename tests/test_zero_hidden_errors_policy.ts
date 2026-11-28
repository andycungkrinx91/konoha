#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_zero_hidden_errors_policy.js
 *
 * Verifies end-to-end enforcement of the Zero-Hidden-Errors policy:
 * 1. Canonical maintenance rules (shared policy file + standing commit policy).
 * 2. Akatsuki SOP skills, references, agents.yaml profile, SOUL.md, and contracts.
 * 3. Executable auditErrorSuppression / scanSourceForHiddenErrors / runBlueTeamWorkflow /
 *    runAkatsukiFinalGate detection of empty catches, swallowed promise rejections,
 *    silenced error channels, masked verification exit codes, and fake happy-path returns.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const {
  runBlueTeamWorkflow,
  runAkatsukiFinalGate,
  auditErrorSuppression,
  scanSourceForHiddenErrors
} = require('../dist/src/workflow/akatsuki/workflows');
const contract = require('../dist/src/agent_contract');
const { buildOmpWorkflowAddendum } = require('../dist/src/omp_manager');
const { buildPiWorkflowAddendum } = require('../dist/src/pi_manager');
const piMandate = require('../dist/src/pi_workflow_mandate');

console.log('Running test_zero_hidden_errors_policy.js...\n');

// Canonical maintenance rules checks
const sharedRulesPath = '/home/andycungkrinx/OpenBot/Shared/konoha-maintenance-rules.md';
if (fs.existsSync(sharedRulesPath)) {
  const rulesText = fs.readFileSync(sharedRulesPath, 'utf8');
  assert.match(rulesText, /Zero-Hidden-Errors/i, 'Maintenance rules must include Zero-Hidden-Errors mandate');
  assert.match(rulesText, /Never hide, suppress, swallow, or skip error messages/i, 'Maintenance rules must forbid hiding/swallowing errors');
  assert.match(rulesText, /Standing local commit policy/i, 'Maintenance rules must include standing local commit policy');
  assert.match(rulesText, /Always commit immediately after changes pass/i, 'Maintenance rules must mandate immediate commit after passing gates');
  console.log('  ✓ Shared maintenance rules verified (Zero-Hidden-Errors + standing commit policy)');
} else {
  console.log('  ⏭ Shared OpenBot rules path not present in container/CI host; skipping host-only check');
}

// Akatsuki skills & references checks
const akatsukiDocs = [
  'src/templates/skills/akatsuki-skill/SKILL.md',
  'src/templates/skills/akatsuki-skill/references/blue-team-defense.md',
  'src/templates/skills/akatsuki-skill/references/blue-team/sast-static-analysis.md',
  'src/templates/skills/akatsuki-skill/references/blue-team/security-final-gate.md',
  'src/templates/skills/akatsuki-skill/references/red-team-offensive.md',
  'src/templates/agents.yaml',
  'src/templates/SOUL.md'
];
for (const rel of akatsukiDocs) {
  const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  assert.match(txt, /Zero-Hidden-Errors|never hide\/swallow|never hide, suppress, swallow/i, `${rel} must include Zero-Hidden-Errors rule`);
}
console.log('  ✓ Akatsuki SOPs, references, agents.yaml, and SOUL.md verified');

// Contracts & templates checks
const fullContract = contract.buildAgentContract({ client: 'konoha', role: 'main agent' });
assert.match(fullContract, /NEVER hide, suppress, swallow, or skip error messages/i, 'Full agent contract must enforce Zero-Hidden-Errors');
const lightweight = contract.buildLightweightContract({ client: 'antigravity' });
assert.match(lightweight, /never hide\/swallow errors/i, 'Lightweight contract must enforce Zero-Hidden-Errors');
assert.ok(Buffer.byteLength(lightweight, 'utf8') < 1800, 'Lightweight contract must remain under 1800 bytes');
assert.match(buildOmpWorkflowAddendum(), /never hide, suppress, swallow, or skip errors/i, 'OMP addendum must enforce Zero-Hidden-Errors');
assert.match(buildPiWorkflowAddendum(), /never hide, suppress, swallow, or skip errors/i, 'Pi addendum must enforce Zero-Hidden-Errors');
assert.strictEqual(buildPiWorkflowAddendum(), piMandate.buildPiWorkflowAddendum(), 'pi_manager must delegate addendum to pi_workflow_mandate');
const shippedContract = fs.readFileSync(path.join(ROOT, 'src/templates/skills/konoha/references/contract.md'), 'utf8');
assert.match(shippedContract, /zero hidden\/swallowed errors/i, 'Shipped konoha/contract reference must enforce Zero-Hidden-Errors');
console.log('  ✓ Full, lightweight, OMP, Pi, and shipped contracts verified');

// Scanner unit assertions: failing & passing cases
const sampleEmptyCatch = [
  'function bad() {',
  '  try { risky(); } catch (_) { /* ignore */ }',
  '}'
].join('\n');
const emptyFindings = scanSourceForHiddenErrors(sampleEmptyCatch, 'sample_empty.ts');
assert.ok(emptyFindings.some(f => f.id === 'SUPPRESSED_EMPTY_CATCH' && f.severity === 'high'), 'Must detect comment-only/empty catch');

const sampleFakeHappy = [
  'function maskErr() {',
  '  try { verify(); } catch (err) { return { ok: true }; }',
  '}'
].join('\n');
const fakeFindings = scanSourceForHiddenErrors(sampleFakeHappy, 'sample_fake.ts');
assert.ok(fakeFindings.some(f => f.id === 'FAKE_HAPPY_PATH_CATCH' && f.severity === 'critical'), 'Must flag fake happy-path return in catch as critical');

const samplePromiseSwallow = [
  'async function p() {',
  '  await doWork().catch(() => {});',
  '  await doMore().catch(() => null);',
  '}'
].join('\n');
const promiseFindings = scanSourceForHiddenErrors(samplePromiseSwallow, 'sample_promise.ts');
assert.strictEqual(
  promiseFindings.filter(f => f.id === 'SWALLOWED_PROMISE_REJECTION').length,
  2,
  'Must flag both swallowed promise rejections'
);

const sampleSilenced = [
  'console.error = () => {};',
  'const cmd = "pnpm test || true";'
].join('\n');
const silencedFindings = scanSourceForHiddenErrors(sampleSilenced, 'sample_silenced.ts');
assert.ok(silencedFindings.some(f => f.id === 'SILENCED_ERROR_CHANNEL'), 'Must flag no-op console.error override');
assert.ok(silencedFindings.some(f => f.id === 'BYPASSED_VERIFICATION_ERROR'), 'Must flag masked test exit code');

const sampleClean = [
  "const { swallow } = require('./swallowed_error');",
  'function clean() {',
  '  try {',
  '    return work();',
  '  } catch (err) {',
  '    swallow(err, "clean:work");',
  '    throw err;',
  '  }',
  '}',
  'async function pClean() {',
  '  return workAsync().catch((err) => { console.error(err); throw err; });',
  '}'
].join('\n');
const cleanFindings = scanSourceForHiddenErrors(sampleClean, 'sample_clean.ts');
assert.deepStrictEqual(cleanFindings, [], `Clean observable error handling must produce 0 findings, got ${JSON.stringify(cleanFindings)}`);
console.log('  ✓ Unit scanner assertions verified across failing and clean code patterns');

// Integration assertions via isolated temp workspace + runBlueTeamWorkflow + runAkatsukiFinalGate
const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-zero-hidden-err-'));
try {
  fs.mkdirSync(path.join(tmpWs, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tmpWs, 'src', 'bad_handler.js'), 'try { work(); } catch (_) {}\n', 'utf8');
  fs.writeFileSync(
    path.join(tmpWs, 'src', 'good_handler.js'),
    "const { swallow } = require('konoha/swallowed_error');\ntry { work(); } catch (err) { swallow(err, 'good:work'); return { ok: false, error: err.message }; }\n",
    'utf8'
  );

  const directAudit = auditErrorSuppression(tmpWs, { changedFiles: ['src/bad_handler.js'] });
  assert.strictEqual(directAudit.scannedFiles.length, 1);
  assert.ok(directAudit.findings.length >= 1, 'auditErrorSuppression must report findings for bad_handler.js');

  const blockedGate = runAkatsukiFinalGate(tmpWs, {
    prompt: 'Deploy backend handler',
    changed_files: ['src/bad_handler.js']
  });
  assert.strictEqual(blockedGate.passed, false, 'Akatsuki Final Gate must block changed file with suppressed empty catch');
  assert.strictEqual(blockedGate.decision, 'failed');
  assert.ok(blockedGate.high_count >= 1, 'High count must reflect suppressed catch defect');

  const cleanBlue = runBlueTeamWorkflow({
    project_path: tmpWs,
    changed_files: ['src/good_handler.js']
  });
  assert.strictEqual(cleanBlue.gate_decision, 'passed', `Clean file must pass blue-team audit: ${JSON.stringify(cleanBlue.findings)}`);
  assert.ok(
    cleanBlue.evidence_references.some(e => e.startsWith('error_suppression_audit_completed:1_files')),
    'Must record scanned file count in evidence_references'
  );

  // Self-audit Akatsuki core error-suppression & blue workflow modules cleanly
  const selfAudit = auditErrorSuppression(ROOT, {
    changedFiles: [
      'packages/domain/src/workflow/akatsuki/error_suppression_audit.ts',
      'packages/domain/src/workflow/akatsuki/blue_workflows.ts'
    ]
  });
  assert.deepStrictEqual(
    selfAudit.findings,
    [],
    `Akatsuki audit modules themselves must have 0 hidden-error findings: ${JSON.stringify(selfAudit.findings)}`
  );
  console.log('  ✓ Integration workflow & final gate enforcement verified');
} finally {
  fs.rmSync(tmpWs, { recursive: true, force: true });
}

console.log('\n✅ ALL ZERO-HIDDEN-ERRORS POLICY TESTS PASSED CLEANLY!');
