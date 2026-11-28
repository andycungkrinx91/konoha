'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function testSkillsRegistryAndInstall() {
  console.log('Running test_skills_registry_and_install...');

  const skillManager = require('../dist/src/skill_manager');
  assert.strictEqual(typeof skillManager.searchRegistry, 'function', 'skillManager.searchRegistry should be exported');
  assert.strictEqual(typeof skillManager.addSkill, 'function', 'skillManager.addSkill should be exported');
  assert.strictEqual(typeof skillManager.addSkillDirect, 'function', 'skillManager.addSkillDirect should be exported');
  assert.strictEqual(typeof skillManager.validateInputs, 'function', 'skillManager.validateInputs should be exported');
  console.log('✓ skillManager exports verified');

  // Verify URL scheme validation: file:// allowed, ftp:// and path traversal rejected
  assert.doesNotThrow(() => {
    skillManager.validateInputs('file:///tmp/local-skill-repo', 'my-local-skill');
  }, 'file:// repository URLs must be accepted for local/air-gapped environments');

  assert.doesNotThrow(() => {
    skillManager.validateInputs('https://github.com/example/skill', 'valid-skill-name');
  }, 'https:// repository URLs must be accepted');

  assert.doesNotThrow(() => {
    skillManager.validateInputs('git@github.com:example/skill.git', 'git-ssh-skill');
  }, 'git@ repository URLs must be accepted');

  assert.throws(() => {
    skillManager.validateInputs('ftp://example.com/skill', 'ftp-skill');
  }, /Invalid repository URL/, 'ftp:// URLs must be rejected');

  assert.throws(() => {
    skillManager.validateInputs('file:///tmp/repo', '../traversal-skill');
  }, /Invalid skill name/, 'Path traversal in skill name must be rejected');

  assert.throws(() => {
    skillManager.validateInputs('file:///tmp/repo', 'nested/slash/skill');
  }, /Invalid skill name/, 'Slashes in skill name must be rejected');

  console.log('✓ file:// acceptance, ftp:// rejection, and path-traversal guardrails verified');

  try {
    const results = await skillManager.searchRegistry('docker');
    assert(Array.isArray(results), 'searchRegistry should return an array');
    if (results.length > 0) {
      const first = results[0];
      assert(first.skillId || first.name, 'first result should have skillId or name');
      console.log(`✓ skills.sh live query verified: found ${results.length} results (e.g. ${first.skillId || first.name})`);
    }
  } catch (err) {
    if ((err as { code?: string | number }).code === 'ETIMEDOUT' || (err as { code?: string | number }).code === 'ENOTFOUND' || ((err instanceof Error ? err.message : String(err)) && (err instanceof Error ? err.message : String(err)).includes('skills.sh'))) {
      console.log(`⚠ skills.sh network query skipped due to network unreachable/timeout (${(err instanceof Error ? err.message : String(err))})`);
    } else {
      throw err;
    }
  }

  const vectorSearch = require('../dist/src/vector_search');
  assert.strictEqual(typeof vectorSearch.backfillAllEmbeddings, 'function', 'backfillAllEmbeddings must exist');
  console.log('✓ vectorSearch methods verified');

  // Skills that arrive inside an npm package must be attributable: the indexer tags
  // them `pkg:<name>@<version>` so a retrieved answer can name its source instead of
  // looking like a local mirror file.
  const { classifySkillSourceProvenance } = require('../dist/src/migrate_helpers');
  const fakePackageSkills = path.join(os.tmpdir(), 'probe_project', 'node_modules', '@konoha', 'skill-probe', 'skills');
  fs.mkdirSync(fakePackageSkills, { recursive: true });
  fs.writeFileSync(path.join(fakePackageSkills, '..', 'package.json'),
    JSON.stringify({ name: '@konoha/skill-probe', version: '4.5.6', konoha: { skill: true, canonicalName: 'probe' } }));
  try {
    const prov = classifySkillSourceProvenance(fakePackageSkills);
    assert.strictEqual(prov.scope, 'package', 'a node_modules skill path must classify as a package');
    assert.strictEqual(prov.packageTag, 'pkg:@konoha/skill-probe@4.5.6',
      'the provenance tag must be pkg:<name>@<version>');
    console.log(`✓ package provenance tag verified (${prov.packageTag})`);
  } finally {
    fs.rmSync(path.join(os.tmpdir(), 'probe_project'), { recursive: true, force: true });
  }

  console.log('✅ All skills registry & install tests passed cleanly!');
}

testSkillsRegistryAndInstall().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
