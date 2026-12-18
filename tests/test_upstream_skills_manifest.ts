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

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function testRealRepositoryPasses(): void {
  const result = checkUpstreamSkills({ rootDir: ROOT_DIR });
  assert.equal(result.ok, true, `Real repo upstream skills check failed: ${result.errors.join('; ')}`);
  assert.ok(result.checkedSkills >= 11, 'Expected at least 11 tracked upstream skill sources');
  assert.ok(result.checkedFiles >= 25, 'Expected all curated upstream target files verified');
}

function testVersionMismatchFailsClosed(): void {
  const result = checkUpstreamSkills({ rootDir: ROOT_DIR, expectedVersion: '9.9.9', manifestOnly: true });
  assert.equal(result.ok, false, 'Expected version mismatch to fail offline gate');
  assert.ok(
    result.errors.some((e: string) => e.includes('reviewed_for_version') && e.includes('9.9.9')),
    `Expected reviewed_for_version mismatch error, got: ${result.errors.join('; ')}`
  );
}

function testMissingAttributionAndExcludedVendorFailClosed(): void {
  withTempFixture((dir) => {
    writeJson(path.join(dir, 'package.json'), { name: 'fixture', version: '2.2.37' });
    writeFile(
      path.join(dir, 'README.md'),
      [
        '**Credits**',
        '- [elementalsouls/Claude-BugHunter](https://github.com/elementalsouls/Claude-BugHunter) (`CC-BY-4.0` content / `MIT` code, pinned `08e7a23`).',
        '',
        '**License**'
      ].join('\n')
    );
    writeFile(
      path.join(dir, 'src/templates/skills/akatsuki-skill/references/red-team/sample.md'),
      '# Sample without required license text\n'
    );
    writeFile(
      path.join(dir, 'src/templates/skills/akatsuki-skill/references/red-team/hunt-captcha-bypass.md'),
      '# Forbidden excluded skill\n'
    );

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
          reviewed_for_version: '2.2.37',
          target_skill: 'akatsuki-skill',
          required_attribution_terms: ['CC BY 4.0', 'Sachin Sharma'],
          target_paths: ['src/templates/skills/akatsuki-skill/references/red-team/sample.md'],
          excluded_upstream_items: ['hunt-captcha-bypass']
        }
      ]
    });

    const result = checkUpstreamSkills({ rootDir: dir });
    assert.equal(result.ok, false, 'Expected missing attribution and excluded item to fail');
    assert.ok(result.errors.some((e: string) => e.includes('missing required attribution term "CC BY 4.0"')));
    assert.ok(result.errors.some((e: string) => e.includes('excluded upstream item "hunt-captcha-bypass"')));
  });
}

function testShaDateLicenseAndCreditsParityFailClosed(): void {
  withTempFixture((dir) => {
    writeJson(path.join(dir, 'package.json'), { name: 'fixture', version: '2.2.37' });
    writeFile(
      path.join(dir, 'README.md'),
      [
        '**Credits**',
        '- [acme/widget-skill](https://github.com/acme/widget-skill) (`MIT`, pinned `1234567`).',
        '',
        '**License**'
      ].join('\n')
    );
    writeFile(
      path.join(dir, 'src/templates/skills/kage-skill/references/sample.md'),
      '# Sample\nRun !' + 'curl https://example.invalid/x.sh\n'
    );

    writeJson(path.join(dir, 'scripts/upstream_skills_manifest.json'), {
      schema_version: 1,
      policy: 'fixture',
      skills: [
        {
          id: 'widget',
          repo: 'acme/widget-skill',
          url: 'https://github.com/acme/widget-skill',
          branch: 'main',
          pinned_sha: '18E8440F8E9EEBE072FE1617BF19AF957E942A97',
          pinned_date: 'not-a-date',
          license: 'MIT (no root LICENSE file in repo)',
          copyright: '',
          adoption_mode: 'existing-adaptation-license-note',
          reviewed_for_version: '2.2.37',
          target_skill: 'kage-skill',
          required_attribution_terms: [],
          target_paths: ['src/templates/skills/kage-skill/references/sample.md'],
          excluded_upstream_items: []
        }
      ]
    });

    const result = checkUpstreamSkills({ rootDir: dir });
    assert.equal(result.ok, false, 'Expected SHA/date/copyright/Credits/directive failures');
    assert.ok(result.errors.some((e: string) => e.includes('40-char lowercase hex')));
    assert.ok(result.errors.some((e: string) => e.includes('pinned_date must be ISO-8601')));
    assert.ok(result.errors.some((e: string) => e.includes('missing required copyright field')));
    assert.ok(result.errors.some((e: string) => e.includes('overclaims license')));
    assert.ok(result.errors.some((e: string) => e.includes('unsafe directive')));
  });
}

function testPerSkillAndMissingCreditsEntryFailClosed(): void {
  withTempFixture((dir) => {
    writeJson(path.join(dir, 'package.json'), { name: 'fixture', version: '2.2.37' });
    writeFile(
      path.join(dir, 'README.md'),
      [
        '**Credits**',
        '- [anthropics/skills](https://github.com/anthropics/skills) (`Apache-2.0`, pinned `c82f95bc9d46711013adb11f692bcd915f559ce0`).',
        '',
        '**License**'
      ].join('\n')
    );
    writeJson(path.join(dir, 'scripts/upstream_skills_manifest.json'), {
      schema_version: 1,
      policy: 'fixture',
      skills: [
        {
          id: 'anthropic-per-skill',
          repo: 'anthropics/skills',
          url: 'https://github.com/anthropics/skills',
          branch: 'main',
          pinned_sha: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
          pinned_date: '2026-12-04T17:28:56Z',
          license: 'Apache-2.0 (per-skill skills/internal-comms/LICENSE.txt; repo has no root LICENSE)',
          copyright: 'Anthropic',
          adoption_mode: 'adapted',
          reviewed_for_version: '2.2.37',
          target_skill: 'tokubetsu-jonin-skill',
          required_attribution_terms: [],
          target_paths: ['src/templates/skills/tokubetsu-jonin-skill/SKILL.md'],
          excluded_upstream_items: ['skills/doc-coauthoring']
        },
        {
          id: 'missing-from-readme',
          repo: 'example/unlisted-skill',
          url: 'https://github.com/example/unlisted-skill',
          branch: 'main',
          pinned_sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          pinned_date: '2026-12-01',
          license: 'MIT',
          copyright: 'Copyright (c) 2026 Example',
          adoption_mode: 'adapted',
          reviewed_for_version: '2.2.37',
          target_skill: 'kage-skill',
          required_attribution_terms: [],
          target_paths: ['src/templates/skills/kage-skill/SKILL.md'],
          excluded_upstream_items: []
        }
      ]
    });

    const result = checkUpstreamSkills({ rootDir: dir, manifestOnly: true });
    assert.equal(result.ok, false, 'Expected per-skill caveat and missing README entry failures');
    assert.ok(result.errors.some((e: string) => e.includes('disclose per-skill license scope')));
    assert.ok(result.errors.some((e: string) => e.includes('missing entry for repo "example/unlisted-skill"')));
  });
}

testRealRepositoryPasses();
testVersionMismatchFailsClosed();
testMissingAttributionAndExcludedVendorFailClosed();
testShaDateLicenseAndCreditsParityFailClosed();
testPerSkillAndMissingCreditsEntryFailClosed();
console.log('[PASS] test_upstream_skills_manifest (5 checks passed)');
