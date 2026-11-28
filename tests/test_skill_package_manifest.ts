#!/usr/bin/env node
'use strict';

/**
 * tests/test_skill_package_manifest.js — Every `packages/skills/<name>` must be a
 * complete, resolvable skill package: `konoha.skill`, a `canonicalName` that names
 * its own skill directory, and a SKILL.md behind it.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readSkillPackage, SCOPE, NAME_PREFIX } = require('../dist/src/skill_package_resolver');

const ROOT = path.resolve(__dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages', 'skills');

function run() {
  console.log('Running test_skill_package_manifest tests...');
  assert.ok(fs.existsSync(PACKAGES_DIR), 'packages/skills must exist');

  const packageDirs = fs.readdirSync(PACKAGES_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(PACKAGES_DIR, e.name));
  assert.ok(packageDirs.length > 0, 'at least one skill package must ship in v2.2.26');

  for (const packageDir of packageDirs) {
    const manifestPath = path.join(packageDir, 'package.json');
    assert.ok(fs.existsSync(manifestPath), `${path.basename(packageDir)} must carry a package.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    assert.strictEqual(manifest.konoha && manifest.konoha.skill, true,
      `${manifest.name}: package.json must declare konoha.skill = true`);
    assert.ok(typeof manifest.konoha.canonicalName === 'string' && manifest.konoha.canonicalName.trim(),
      `${manifest.name}: konoha.canonicalName must be a non-empty string`);
    assert.ok(manifest.name.startsWith(`${SCOPE}/${NAME_PREFIX}`),
      `${manifest.name}: package name must live under ${SCOPE}/${NAME_PREFIX}*`);
    assert.ok(Array.isArray(manifest.files) && manifest.files.includes('skills/'),
      `${manifest.name}: the published files list must include skills/`);

    const resolved = readSkillPackage(packageDir);
    assert.ok(!resolved.skipped, `${manifest.name}: ${resolved.skipped}`);
    assert.strictEqual(resolved.canonicalName, manifest.konoha.canonicalName,
      `${manifest.name}: canonicalName must survive resolution`);
    assert.ok(fs.existsSync(path.join(resolved.skillsDir, resolved.canonicalName, 'SKILL.md')),
      `${manifest.name}: skills/${resolved.canonicalName}/SKILL.md must exist`);
    assert.strictEqual(resolved.provenance, `pkg:${manifest.name}@${manifest.version}`,
      `${manifest.name}: provenance tag must name the package and its version`);

    // The skill frontmatter name is what the indexer keys on; a mismatch makes the
    // package resolvable but unfindable.
    const skillMd = fs.readFileSync(path.join(resolved.skillsDir, resolved.canonicalName, 'SKILL.md'), 'utf8');
    const nameMatch = /^name:\s*(\S+)/m.exec(skillMd);
    assert.ok(nameMatch, `${manifest.name}: SKILL.md must declare a name in its frontmatter`);
    assert.strictEqual(nameMatch![1], resolved.canonicalName,
      `${manifest.name}: SKILL.md name "${nameMatch![1]}" must equal the canonicalName`);

    console.log(`  ✓ ${manifest.name}@${manifest.version} → ${resolved.canonicalName}`);
  }

  // Failing case: a package without canonicalName is refused with a named reason,
  // not silently indexed under the wrong skill.
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'konoha_pkg_manifest_'));
  try {
    const brokenDir = path.join(tmp, 'skill-broken');
    fs.mkdirSync(path.join(brokenDir, 'skills', 'broken'), { recursive: true });
    fs.writeFileSync(path.join(brokenDir, 'package.json'),
      JSON.stringify({ name: '@konoha/skill-broken', version: '1.0.0', konoha: { skill: true } }));
    fs.writeFileSync(path.join(brokenDir, 'skills', 'broken', 'SKILL.md'), '---\nname: broken\n---\n');

    const broken = readSkillPackage(brokenDir);
    assert.ok(broken.skipped, 'a package with no canonicalName must be skipped');
    assert.ok(/canonicalName/.test(broken.skipped), `the refusal must name canonicalName, got: ${broken.skipped}`);

    // Failing case: a declared canonicalName with no SKILL.md behind it.
    const missingDir = path.join(tmp, 'skill-missing');
    fs.mkdirSync(path.join(missingDir, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(missingDir, 'package.json'),
      JSON.stringify({ name: '@konoha/skill-missing', version: '1.0.0', konoha: { skill: true, canonicalName: 'missing' } }));
    const missing = readSkillPackage(missingDir);
    assert.ok(missing.skipped && /SKILL\.md/.test(missing.skipped),
      `a package with no SKILL.md must be skipped, got: ${missing.skipped}`);

    // Failing case: not a skill package at all.
    const plainDir = path.join(tmp, 'plain');
    fs.mkdirSync(plainDir, { recursive: true });
    fs.writeFileSync(path.join(plainDir, 'package.json'), JSON.stringify({ name: 'plain', version: '1.0.0' }));
    const plain = readSkillPackage(plainDir);
    assert.ok(plain.skipped && /not a konoha skill package/.test(plain.skipped),
      `a plain package must be refused, got: ${plain.skipped}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('All test_skill_package_manifest tests passed!');
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

module.exports = { run };
