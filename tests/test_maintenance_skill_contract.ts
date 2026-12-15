#!/usr/bin/env node
'use strict';

/**
 * tests/test_maintenance_skill_contract.js — Validate the developer-only maintenance
 * skill contract.
 *
 * The maintenance skill is repo-only: it lives in `.agents/dev-skills/konoha-maintenance`
 * and must never appear under `src/templates/skills` (the deployment source) or
 * `.agents/skills` (a deployment target). The shipped `konoha` skill is validated
 * separately by `tests/test_skill_tree_parity.js` and `tests/test_skill_pointer_budget.js`.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MAINT_DIR = path.join(ROOT, '.agents', 'dev-skills', 'konoha-maintenance');
const MAINT_MD = path.join(MAINT_DIR, 'SKILL.md');
const TRIAGE_MD = path.join(MAINT_DIR, 'references', 'triage.md');

const requiredSkillTerms = [
  'Konoha MCP',
  'src/templates/skills',
  'excluded from client/global skill sync',
  'severity-based bug triage',
  'references/triage.md',
  'P0',
  'P1',
  'P2',
  'P3',
  'Needs Investigation'
];

const requiredEvidenceFields = [
  '1. **Affected Subsystem & Capability:**',
  '2. **Concise Description & Impact:**',
  '3. **Reproduction Steps & Observed vs. Expected Behavior:**',
  '4. **Raw Diagnostic Evidence:**',
  '5. **Reproducibility & Workaround Status:**',
  '6. **Proposed Priority & Rationale:**',
  '7. **Regression-Test Recommendation & Acceptance Criteria:**'
];

const requiredTriageTerms = [
  '`P0`',
  '`P1`',
  '`P2`',
  '`P3`',
  '`Needs Investigation`',
  'No Silent Downgrades',
  'speculative observations as confirmed bugs without evidence',
  'Active `P0` / `P1` Findings Block Acceptance',
  'Unrelated `P0` / `P1` Findings Escalate Out of Band',
  'Track `P2` / `P3` Without Derailing Active Delivery',
  'Never Weaken Gates',
  'tests/run_all.ts',
  'pnpm check:layers',
  'aislop',
  'Kage',
  'Surgical Diffs Only',
  'unrelated code',
  'Mandatory Post-Fix Verification Loop',
  'regression test',
  'excluded from `src/templates/skills/`, `.agents/skills/`, and `packages/skills/`'
];

function validateMaintenanceSkillContract(skillContent: string, triageContent: string): void {
  const missingSkill = requiredSkillTerms.filter(
    (item) => !skillContent.toLowerCase().includes(item.toLowerCase())
  );
  assert.strictEqual(missingSkill.length, 0, `SKILL.md missing: ${missingSkill.join(', ')}`);

  const missingEvidence = requiredEvidenceFields.filter(
    (field) => !triageContent.includes(field)
  );
  assert.strictEqual(missingEvidence.length, 0, `references/triage.md missing evidence fields: ${missingEvidence.join(', ')}`);

  const missingTriage = requiredTriageTerms.filter(
    (item) => !triageContent.toLowerCase().includes(item.toLowerCase())
  );
  assert.strictEqual(missingTriage.length, 0, `references/triage.md missing policy terms: ${missingTriage.join(', ')}`);
}

async function run() {
  console.log('Running test_maintenance_skill_contract tests...');

  assert.ok(fs.existsSync(MAINT_MD), '.agents/dev-skills/konoha-maintenance/SKILL.md must exist');
  assert.ok(fs.existsSync(TRIAGE_MD), '.agents/dev-skills/konoha-maintenance/references/triage.md must exist');

  const content = fs.readFileSync(MAINT_MD, 'utf-8');
  const triageContent = fs.readFileSync(TRIAGE_MD, 'utf-8');
  validateMaintenanceSkillContract(content, triageContent);

  // Negative check: stripping mandatory triage policy or an evidence field must fail validation.
  assert.throws(
    () => validateMaintenanceSkillContract(content.replace(/Needs Investigation/g, 'IGNORED'), triageContent),
    /Needs Investigation/
  );
  assert.throws(
    () => validateMaintenanceSkillContract(content, triageContent.replace('4. **Raw Diagnostic Evidence:**', '')),
    /Raw Diagnostic Evidence/
  );
  assert.throws(
    () => validateMaintenanceSkillContract(content, triageContent.replace('Never Weaken Gates', 'Skip Gates')),
    /Never Weaken Gates/
  );

  // Repo-only means repo-only: excluded from template source, repo mirror, and generated skill package.
  const forbiddenPaths = [
    [path.join(ROOT, 'src', 'templates', 'skills', 'konoha-maintenance'), 'src/templates/skills (deployment source)'],
    [path.join(ROOT, '.agents', 'skills', 'konoha-maintenance'), '.agents/skills (deployment target)'],
    [path.join(ROOT, 'packages', 'skills', 'konoha', 'skills', 'konoha-maintenance'), 'packages/skills (published package)'],
    [path.join(ROOT, 'src', 'templates', 'skills', 'konoha', 'references', 'triage.md'), 'shipped konoha skill references']
  ];
  for (const [targetPath, label] of forbiddenPaths) {
    assert.ok(!fs.existsSync(targetPath), `konoha-maintenance must not exist in ${label}`);
  }

  console.log('✓ Maintenance skill contract, Issue #66 severity triage, negative checks, and repo-only placement passed.');
}

if (require.main === module) {
  run().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
