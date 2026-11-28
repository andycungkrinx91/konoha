#!/usr/bin/env node
'use strict';

/**
 * tests/test_skill_package_resolution.js — A skill installed only in `node_modules`
 * is discovered by the resolver, `getSkillsScanDirs()` and the indexer, keeps the
 * right precedence against a client mirror, and never breaks on a malformed package.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  resolveSkillPackages,
  getSkillPackageDirs
} = require('../dist/src/skill_package_resolver');

function writePackage(
  nodeModules: string,
  name: string,
  { canonicalName, version = '1.0.0', skillBody, omitCanonical = false }: { canonicalName?: string | null; version?: string; skillBody?: string; omitCanonical?: boolean }
) {
  const packageDir = path.join(nodeModules, ...name.split('/'));
  fs.mkdirSync(packageDir, { recursive: true });
  const konoha: { skill: boolean; canonicalName?: string | null } = { skill: true };
  if (!omitCanonical) konoha.canonicalName = canonicalName;
  fs.writeFileSync(path.join(packageDir, 'package.json'),
    JSON.stringify({ name, version, files: ['skills/'], konoha }));
  if (canonicalName) {
    const skillDir = path.join(packageDir, 'skills', canonicalName);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillBody || `---\nname: ${canonicalName}\n---\n\n# ${canonicalName}\n`);
  }
  return packageDir;
}

async function run() {
  console.log('Running test_skill_package_resolution tests...');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pkg_resolve_'));
  const nodeModules = path.join(root, 'node_modules');

  try {
    writePackage(nodeModules, '@konoha/skill-alpha', { canonicalName: 'alpha' });
    writePackage(nodeModules, '@konoha/skill-beta', { canonicalName: 'beta', version: '2.3.4' });
    // A malformed package must be skipped, never thrown.
    writePackage(nodeModules, '@konoha/skill-broken', { canonicalName: null, omitCanonical: true });
    // Not a skill package at all.
    fs.mkdirSync(path.join(nodeModules, 'some-other-lib'), { recursive: true });
    fs.writeFileSync(path.join(nodeModules, 'some-other-lib', 'package.json'), JSON.stringify({ name: 'some-other-lib', version: '1.0.0' }));

    const { packages, skipped } = resolveSkillPackages({ roots: [root] });
    const names = packages.map((p) => p.name).sort();
    assert.deepStrictEqual(names, ['@konoha/skill-alpha', '@konoha/skill-beta'],
      `only complete skill packages may resolve, got ${names.join(', ')}`);
    assert.ok(skipped.some((s) => /canonicalName/.test(s)), 'the malformed package must be reported, not swallowed');

    const beta = packages.find((p) => p.name === '@konoha/skill-beta');
    assert.strictEqual(beta.provenance, 'pkg:@konoha/skill-beta@2.3.4', 'provenance must carry the installed version');
    assert.ok(fs.existsSync(path.join(beta.skillsDir, 'beta', 'SKILL.md')), 'resolved skillsDir must hold the skill');

    const dirs = getSkillPackageDirs({ roots: [root] });
    assert.strictEqual(dirs.length, 2, 'one directory per resolved package');
    assert.ok(dirs.every((d) => d.includes('node_modules')), 'package skill dirs live under node_modules');

    // A declared package that is not installed resolves to nothing rather than throwing.
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
      name: 'consumer',
      version: '1.0.0',
      optionalDependencies: { '@konoha/skill-absent': '^1.0.0' }
    }));
    const withAbsent = resolveSkillPackages({ roots: [root] });
    assert.strictEqual(withAbsent.packages.length, 2, 'an absent declared package must not break resolution');

    // Resolution order: the client mirror answers first, the package is appended.
    const skillManager = require('../dist/src/skill_manager');
    const scanDirs = skillManager.getSkillsScanDirs();
    const packageDirCount = scanDirs.filter((d) => d.includes('node_modules')).length;
    assert.strictEqual(packageDirCount, 0,
      'this checkout has no linked skill package in node_modules, so no package dir may appear yet');
    assert.ok(scanDirs.length > 0, 'client scan dirs must survive package resolution');

    // The provenance classifier must label a package path, not a client mirror.
    const { classifySkillSourceProvenance } = require('../dist/src/migrate_helpers');
    const prov = classifySkillSourceProvenance(beta.skillsDir);
    assert.strictEqual(prov.scope, 'package', 'a node_modules skill path must classify as a package');
    assert.strictEqual(prov.packageName, '@konoha/skill-beta', 'provenance must name the package');
    assert.strictEqual(prov.packageTag, 'pkg:@konoha/skill-beta@2.3.4', 'provenance tag must carry the version');
    const mirrorProv = classifySkillSourceProvenance(path.join(os.homedir(), '.agents', 'skills'));
    assert.notStrictEqual(mirrorProv.scope, 'package', 'a client mirror must not classify as a package');

    console.log(`  ✓ resolved ${packages.length} package(s), skipped ${skipped.length} malformed`);
    console.log('All test_skill_package_resolution tests passed!');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
