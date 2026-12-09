#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_zero_hidden_errors_policy.js
 *
 * Verifies end-to-end enforcement of the Zero-Hidden-Errors policy:
 * - Akatsuki SOP skills, references, agents.yaml profile, SOUL.md, and contracts.
 * - Executable auditErrorSuppression / scanSourceForHiddenErrors / runBlueTeamWorkflow /
 *   runAkatsukiFinalGate detection of empty catches, swallowed promise rejections,
 *   silenced error channels, masked verification exit codes, and fake happy-path returns.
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
  "const { swallow } = require('@konoha/kernel');",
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

// Track Task 1: tightened VALIDATION_EVIDENCE_PATTERN & assessValidationEvidence
const { VALIDATION_EVIDENCE_PATTERN } = require('@konoha/primitives');
const { assessValidationEvidence } = require('../dist/src/mcp/memory_project_context');

for (const prose of [
  'looks OK to me',
  'everything succeeded',
  'build passed',
  'I ran the tests and they passed',
  '0 passed',
  'Ran 0 tests in 0.01s OK',
  'node --test exited 1'
]) {
  assert.strictEqual(VALIDATION_EVIDENCE_PATTERN.test(prose), false, `Must reject vague/non-passing validation prose: "${prose}"`);
  assert.strictEqual(assessValidationEvidence([prose]).verified, false, `assessValidationEvidence must reject: "${prose}"`);
}
for (const valid of [
  'npm run build exited 0',
  'pnpm test: 12 passed, 0 failed',
  'node tests/run_all.ts: 5 passed (exit 0)',
  'Ran 12 tests in 0.04s — OK',
  'Ran 1 test in 0.01s OK',
  'npm run build passed'
]) {
  assert.strictEqual(VALIDATION_EVIDENCE_PATTERN.test(valid), true, `Must accept executable/metric validation: "${valid}"`);
  assert.strictEqual(assessValidationEvidence([valid]).verified, true, `assessValidationEvidence must accept: "${valid}"`);
}
console.log('  ✓ Tightened VALIDATION_EVIDENCE_PATTERN rejects vague prose and accepts command/metric/unittest evidence');

// Surgical bug-fix guard & SWE-bench discipline checks
const osMod = require('node:os');
const { spawnSync: runGitSync } = require('node:child_process');
const { evaluateSurgicalBugFixGuard, hasExplicitRefactorIntent } = require('../dist/src/workflow/kage-reviewer/sdlc_readiness');
const { classifyEditDiscipline } = require('../dist/src/mcp/workflow_sannin_routing');
const { evaluateWorkerTurn } = require('../dist/src/workflow/kage-reviewer/advisor_monitor');
const { reportFromAgent } = require('../dist/src/mcp/memory_project_context');

assert.strictEqual(classifyEditDiscipline('Fix Django QuerySet regression when filter() receives empty list'), 'surgical');
assert.strictEqual(classifyEditDiscipline('Refactor and rewrite legacy payment processor architecture'), 'standard');
assert.strictEqual(hasExplicitRefactorIntent('Refactor legacy module to simplify API'), true);

const gitRepoDir = fs.mkdtempSync(path.join(osMod.tmpdir(), 'konoha-surgical-guard-'));
const surgicalTaskDir = fs.mkdtempSync(path.join(osMod.tmpdir(), 'konoha-surgical-task-'));
try {
  const git = (args: string[]) => runGitSync('git', ['-C', gitRepoDir, ...args], { encoding: 'utf8' });
  git(['init']);
  git(['config', 'user.email', 'test@konoha.local']);
  git(['config', 'user.name', 'Konoha Test']);
  const origLines = Array.from({ length: 50 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join('\n') + '\n';
  fs.writeFileSync(path.join(gitRepoDir, 'buggy.ts'), origLines, 'utf8');
  git(['add', 'buggy.ts']);
  git(['commit', '-m', 'Initial tracked fixture']);

  // Scenario A: minimal 3-line bug fix allowed
  const smallFix = origLines.replace('const line_5 = 5;', 'const line_5 = 500; // fix');
  fs.writeFileSync(path.join(gitRepoDir, 'buggy.ts'), smallFix, 'utf8');
  const smallGuard = evaluateSurgicalBugFixGuard({
    editDiscipline: 'surgical',
    projectPath: gitRepoDir,
    filesModified: ['buggy.ts'],
    explicitRefactorRequested: false
  });
  assert.strictEqual(smallGuard.ok, true, 'Minimal bug fix must pass surgical guard');

  // Scenario B: 30/50 lines deleted (60% >= 45% and >= 25 lines) rejected across readiness, advisor, and report_from_agent
  fs.writeFileSync(path.join(gitRepoDir, 'buggy.ts'), origLines.split('\n').slice(0, 20).join('\n') + '\n', 'utf8');
  const heavyGuard = evaluateSurgicalBugFixGuard({
    editDiscipline: 'surgical',
    projectPath: gitRepoDir,
    filesModified: ['buggy.ts'],
    explicitRefactorRequested: false
  });
  assert.strictEqual(heavyGuard.ok, false, 'Heavy surgical churn must fail guard');
  assert.ok(heavyGuard.reason && heavyGuard.reason.includes('buggy.ts'), 'Rejection reason must name offending file');

  const advisorChurn = evaluateWorkerTurn(
    {
      agent: 'anbu',
      status: 'in_progress',
      summary: 'Updated buggy.ts handler',
      goal: 'Fix regression in buggy.ts',
      plan: 'Patch buggy.ts',
      projectPath: gitRepoDir,
      filesModified: ['buggy.ts'],
      workflowStatus: { prompt: 'Fix regression in buggy.ts', edit_discipline: 'surgical' }
    },
    { advisor_mode: 'realtime-idle' }
  ) as { interrupted?: boolean; violations?: Array<{ type: string }> };
  assert.strictEqual(advisorChurn.interrupted, true, 'Advisor must interrupt on surgical_churn');
  assert.ok(advisorChurn.violations?.some((v) => v.type === 'surgical_churn'));

  fs.writeFileSync(path.join(surgicalTaskDir, 'status.json'), JSON.stringify({
    task_id: 'surgical_test_1',
    prompt: 'Fix regression in buggy.ts',
    edit_discipline: 'surgical',
    phase: 'execute',
    current_dispatch: { id: 'd_1', agent: 'anbu', task_id: 'task_1' },
    tasks: [{ id: 'task_1', agent: 'anbu', task: 'Fix buggy.ts', status: 'in_progress' }]
  }));
  const repRaw = reportFromAgent({
    agent_name: 'anbu',
    summary: 'Fixed regression in buggy.ts cleanly',
    status: 'completed',
    files_modified: ['buggy.ts'],
    project_path: gitRepoDir,
    task_dir: surgicalTaskDir,
    dispatch_id: 'd_1',
    validation: ['Ran 4 tests in 0.01s OK'],
    task_id: 'task_1'
  });
  const rep = JSON.parse(repRaw) as { task_status?: string; reason?: string };
  assert.strictEqual(rep.task_status, 'rejected', 'report_from_agent must reject >45% surgical churn');
  assert.ok(rep.reason && rep.reason.includes('buggy.ts'));

  // Scenario C: explicit refactor exempts guard
  const refactorGuard = evaluateSurgicalBugFixGuard({
    editDiscipline: 'surgical',
    projectPath: gitRepoDir,
    filesModified: ['buggy.ts'],
    explicitRefactorRequested: hasExplicitRefactorIntent('Refactor legacy buggy.ts module')
  });
  assert.strictEqual(refactorGuard.ok, true, 'Explicit refactor request must bypass surgical guard');

  // Scenario D: new untracked files & non-git directories skipped cleanly
  fs.writeFileSync(path.join(gitRepoDir, 'brand_new.ts'), 'export const x = 1;\n', 'utf8');
  assert.strictEqual(
    evaluateSurgicalBugFixGuard({ editDiscipline: 'surgical', projectPath: gitRepoDir, filesModified: ['brand_new.ts'] }).ok,
    true
  );
  assert.strictEqual(
    evaluateSurgicalBugFixGuard({ editDiscipline: 'surgical', projectPath: surgicalTaskDir, filesModified: ['buggy.ts'] }).skipped,
    true
  );
} finally {
  fs.rmSync(gitRepoDir, { recursive: true, force: true });
  fs.rmSync(surgicalTaskDir, { recursive: true, force: true });
}
console.log('  ✓ Surgical bug-fix guard validated (minimal fix, churn rejection, refactor exemption, non-git/new-file skip)');

console.log('\n✅ ALL ZERO-HIDDEN-ERRORS POLICY TESTS PASSED CLEANLY!');
