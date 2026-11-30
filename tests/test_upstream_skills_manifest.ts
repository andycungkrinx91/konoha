'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkUpstreamSkills } = require('../scripts/check_upstream_skills.ts');

const ROOT_DIR = path.resolve(__dirname, '..');

function withTempFixture(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-upstream-skills-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function testRealRepositoryPasses(): void {
  const result = checkUpstreamSkills({ rootDir: ROOT_DIR });
  assert.equal(result.ok, true, `Real repo upstream skills check failed: ${result.errors.join('; ')}`);
  assert.ok(result.checkedSkills >= 2, 'Expected at least 2 tracked upstream skill sources');
  assert.ok(result.checkedFiles >= 15, 'Expected all curated akatsuki + antislop target files verified');
}

function testVersionMismatchFailsClosed(): void {
  const result = checkUpstreamSkills({ rootDir: ROOT_DIR, expectedVersion: '9.9.9' });
  assert.equal(result.ok, false, 'Expected version mismatch to fail offline gate');
  assert.ok(
    result.errors.some((e) => e.includes('reviewed_for_version') && e.includes('9.9.9')),
    `Expected reviewed_for_version mismatch error, got: ${result.errors.join('; ')}`
  );
}

function testMissingAttributionAndExcludedVendorFailClosed(): void {
  withTempFixture((dir) => {
    writeJson(path.join(dir, 'package.json'), { name: 'fixture', version: '2.2.26' });
    const skillFile = path.join(dir, 'src/templates/skills/akatsuki-skill/references/red-team/sample.md');
    fs.mkdirSync(path.dirname(skillFile), { recursive: true });
    fs.writeFileSync(skillFile, '# Sample without required license text\n', 'utf8');

    const forbiddenFile = path.join(dir, 'src/templates/skills/akatsuki-skill/references/red-team/hunt-captcha-bypass.md');
    fs.writeFileSync(forbiddenFile, '# Forbidden excluded skill\n', 'utf8');

    writeJson(path.join(dir, 'scripts/upstream_skills_manifest.json'), {
      schema_version: 1,
      policy: 'fixture',
      skills: [
        {
          id: 'claude-bughunter',
          repo: 'elementalsouls/Claude-BugHunter',
          url: 'https://github.com/elementalsouls/Claude-BugHunter',
          branch: 'main',
          pinned_sha: '08e7a233aef636d778555076f339270dd8f86928',
          pinned_date: '2026-11-30T04:30:50Z',
          license: 'CC-BY-4.0 (content) / MIT (code)',
          copyright: 'Copyright (c) 2026 Sachin Sharma',
          reviewed_for_version: '2.2.26',
          target_skill: 'akatsuki-skill',
          required_attribution_terms: ['CC BY 4.0', 'Sachin Sharma'],
          target_paths: ['src/templates/skills/akatsuki-skill/references/red-team/sample.md'],
          excluded_upstream_items: ['hunt-captcha-bypass']
        }
      ]
    });

    const result = checkUpstreamSkills({ rootDir: dir });
    assert.equal(result.ok, false, 'Expected missing attribution and excluded item to fail');
    assert.ok(result.errors.some((e) => e.includes('missing required attribution term "CC BY 4.0"')));
    assert.ok(result.errors.some((e) => e.includes('excluded upstream item "hunt-captcha-bypass"')));
  });
}

testRealRepositoryPasses();
testVersionMismatchFailsClosed();
testMissingAttributionAndExcludedVendorFailClosed();
console.log('[PASS] test_upstream_skills_manifest (3 checks passed)');
