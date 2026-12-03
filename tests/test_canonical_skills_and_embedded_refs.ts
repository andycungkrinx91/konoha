'use strict';

/**
 * tests/test_canonical_skills_and_embedded_refs.js
 * 
 * Verifies that:
 * 1. The canonical skill set matches the skills bundled in src/templates/skills.
 * 2. Embedded reference skills (like react-patterns, elite-powerpoint-designer,
 *    multi-stage-dockerfile) are identified as embedded references and never
 *    detected or migrated as standalone top-level skills.
 * 3. Database carries every canonical skill with type = 'skill'.
 * 4. Client mirrors and project auto-migration maintain complete integrity.
 * 5. Global skills (~/.agents/skills) are strictly preserved and never pruned.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const {
  CANONICAL_SKILL_NAMES,
  getEmbeddedReferenceSkills,
  isEmbeddedReference,
  isCanonicalSkill
} = require('@konoha/domain');
const migrate = require('../dist/src/migrate');
const db = require('../dist/src/db');
const deployUtils = require('../dist/src/deploy_utils');
const { assertGoldenSeed } = require('./helpers/seed_guard.ts');

function runTest() {
  console.log('Running test_canonical_skills_and_embedded_refs.js...');
  assertGoldenSeed(__filename, { requiredTables: ['skills'] });

  // Verify canonical skill names match what actually ships. A hard-coded count
  // drifts every time a skill is added; the bundled template directory is the
  // real contract.
  const templateSkills = fs.readdirSync(path.join(__dirname, '..', 'src', 'templates', 'skills'), { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => e.name)
    .sort();
  assert.deepStrictEqual([...CANONICAL_SKILL_NAMES].sort(), templateSkills,
    'canonical skill set must match the bundled template skills');
  assert.ok(isCanonicalSkill('akatsuki-skill'), 'akatsuki-skill must be canonical');
  assert.ok(isCanonicalSkill('anbu-skill'), 'anbu-skill must be canonical');
  assert.ok(isCanonicalSkill('jonin-skill'), 'jonin-skill must be canonical');
  assert.ok(isCanonicalSkill('kage-skill'), 'kage-skill must be canonical');
  assert.ok(isCanonicalSkill('sannin-skill'), 'sannin-skill must be canonical');
  assert.ok(isCanonicalSkill('genin-skill'), 'genin-skill must be canonical');
  assert.ok(isCanonicalSkill('tokubetsu-jonin-skill'), 'tokubetsu-jonin-skill must be canonical');
  assert.ok(isCanonicalSkill('chunin-skill'), 'chunin-skill must be canonical');
  assert.ok(isCanonicalSkill('konoha'), 'konoha must be canonical');
  console.log(`✓ ${CANONICAL_SKILL_NAMES.size} canonical skills verified`);

  // Verify embedded reference classification
  assert.ok(getEmbeddedReferenceSkills().has('helm-chart-scaffolding'), 'getEmbeddedReferenceSkills must include helm-chart-scaffolding');
  assert.ok(isEmbeddedReference('react-patterns'), 'react-patterns must be an embedded reference');
  assert.ok(!isCanonicalSkill('react-patterns'), 'react-patterns must NOT be a canonical skill');
  assert.ok(isEmbeddedReference('elite-powerpoint-designer'), 'elite-powerpoint-designer must be an embedded reference');
  assert.ok(isEmbeddedReference('multi-stage-dockerfile'), 'multi-stage-dockerfile must be an embedded reference');
  assert.ok(isEmbeddedReference('accessibility-testing-expert'), 'accessibility-testing-expert must be an embedded reference');
  assert.ok(isEmbeddedReference('helm-chart-scaffolding'), 'helm-chart-scaffolding must be an embedded reference');
  assert.ok(!isCanonicalSkill('helm-chart-scaffolding'), 'helm-chart-scaffolding must NOT be a canonical skill');
  console.log('✓ Embedded reference skills correctly classified');

  // Verify autoDetectSkills filters out embedded reference directories
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-detect-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'jonin-skill'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'jonin-skill', 'SKILL.md'), '# Jonin\n');

    fs.mkdirSync(path.join(tmpDir, 'react-patterns'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'react-patterns', 'SKILL.md'), '# React Patterns\n');

    fs.mkdirSync(path.join(tmpDir, 'user-custom-skill'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'user-custom-skill', 'SKILL.md'), '# User Custom\n');

    const detected = migrate.autoDetectSkills(tmpDir);
    assert.ok(detected.includes('jonin-skill'), 'Must detect canonical jonin-skill');
    assert.ok(detected.includes('user-custom-skill'), 'Must detect genuine user custom skill');
    assert.ok(!detected.includes('react-patterns'), 'Must NOT detect embedded reference react-patterns as standalone skill');
    console.log('✓ autoDetectSkills strictly ignores embedded reference folders');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Verify SQLite database contains all canonical skills of type = 'skill'
  const conn = db.getDb();
  try {
    const skillRows = conn.prepare("SELECT name, type FROM skills WHERE type = 'skill'").all();
    assert.ok(skillRows.length >= 15, `Database must contain at least 15 skills of type = 'skill', found ${skillRows.length}`);
    const dbSkillNames = new Set(skillRows.map(r => r.name));
    for (const name of CANONICAL_SKILL_NAMES) {
      assert.ok(dbSkillNames.has(name), `Canonical skill missing from database: ${name}`);
    }
    console.log('✓ konoha.db contains all canonical skills with 100% codebase parity');

    // Verify embedded references are indexed as type = 'reference'
    const refRow = conn.prepare("SELECT name, type FROM skills WHERE name = 'jonin-skill/react-patterns'").get();
    assert.ok(refRow, 'jonin-skill/react-patterns must exist as a reference');
    assert.strictEqual(refRow.type, 'reference', 'Must be of type reference');
    console.log('✓ References properly indexed under ninja skill namespace');
  } finally {
    conn.close();
  }

  // Verify copySkillsDirFast never deletes pre-existing user or global skills
  const preserveTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-global-preserve-'));
  try {
    const srcDir = path.join(preserveTmp, 'src');
    const destDir = path.join(preserveTmp, 'dest');
    fs.mkdirSync(path.join(srcDir, 'genin-skill'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'genin-skill', 'SKILL.md'), '# Genin\n');

    fs.mkdirSync(path.join(destDir, 'my-global-skill'), { recursive: true });
    fs.writeFileSync(path.join(destDir, 'my-global-skill', 'SKILL.md'), '# Global\n');

    deployUtils.copySkillsDirFast(srcDir, destDir);
    assert.ok(fs.existsSync(path.join(destDir, 'my-global-skill', 'SKILL.md')), 'Global user skills must NEVER be pruned');
    console.log('✓ Global skills strictly protected against pruning');
  } finally {
    fs.rmSync(preserveTmp, { recursive: true, force: true });
  }

  // Verify standalone helm-chart-scaffolding is completely absent from all maintained skill trees
  // and only retained as an embedded reference under anbu-skill/references/
  const ROOT = path.resolve(__dirname, '..');
  const maintainedTrees = [
    path.join(ROOT, '.agents', 'skills'),
    path.join(ROOT, 'src', 'templates', 'skills'),
    path.join(ROOT, '.cursor', 'skills'),
    path.join(ROOT, '.gemini', 'skills'),
    path.join(ROOT, '.commandcode', 'skills'),
    path.join(ROOT, '.claude', 'skills'),
    path.join(ROOT, '.codex', 'skills'),
    path.join(ROOT, '.opencode', 'skills'),
    path.join(ROOT, '.omp', 'skills'),
  ];
  for (const tree of maintainedTrees) {
    if (fs.existsSync(tree)) {
      assert.ok(
        !fs.existsSync(path.join(tree, 'helm-chart-scaffolding')),
        `Standalone helm-chart-scaffolding directory must not exist in ${tree}`
      );
    }
  }
  const anbuRefsDir = fs.existsSync(path.join(ROOT, '.agents', 'skills', 'anbu-skill', 'references'))
    ? path.join(ROOT, '.agents', 'skills', 'anbu-skill', 'references')
    : (fs.existsSync(path.join(ROOT, 'src', 'templates', 'skills', 'anbu-skill', 'references'))
      ? path.join(ROOT, 'src', 'templates', 'skills', 'anbu-skill', 'references')
      : path.join(os.homedir(), '.agents', 'skills', 'anbu-skill', 'references'));

  assert.ok(
    fs.existsSync(path.join(anbuRefsDir, 'helm-chart-scaffolding.md')),
    'Embedded helm-chart-scaffolding reference must exist in anbu-skill/references/'
  );
  assert.ok(
    fs.existsSync(path.join(anbuRefsDir, 'helm-chart-scaffolding-assets', 'references', 'chart-structure.md')),
    'Preserved chart-structure.md must exist in anbu-skill references assets'
  );
  assert.ok(
    fs.existsSync(path.join(anbuRefsDir, 'helm-chart-scaffolding-assets', 'references', 'details.md')),
    'Preserved details.md must exist in anbu-skill references assets'
  );
  console.log('✓ Standalone helm-chart-scaffolding physical absence verified across all skill trees');

  console.log('✅ All canonical skills and embedded reference tests passed cleanly!');
}

runTest();
