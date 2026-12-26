#!/usr/bin/env node
'use strict';

/**
 * tests/test_skill_language_policy.ts — Regression checks for the Konoha skill
 * corpus language audit, bilingual structural parity, and policy documentation.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  SKILL_CATEGORIES,
  auditSkillCorpus,
  classifyMarkdownFile
} = require('../scripts/audit_skill_languages.ts');

const ROOT_DIR = path.resolve(__dirname, '..');
const SKILLS_DIR = path.join(ROOT_DIR, 'src', 'templates', 'skills');
const { detectDocsAi } = require(path.join(ROOT_DIR, 'dist', 'src', 'workflow', 'kage-reviewer', 'docs_ai_detector'));

function assertCorpusInventoryAndParity() {
  const report = auditSkillCorpus(SKILLS_DIR);
  assert.strictEqual(report.totalFiles, 729, `Expected 729 skill corpus files, got ${report.totalFiles}`);
  assert.strictEqual(Object.keys(report.packCounts).length, 17, 'Expected 17 canonical top-level skill packs');
  assert.strictEqual(
    report.counts['Bilingual / multilingual, unstructured'],
    0,
    `Expected 0 unstructured bilingual files, got: ${report.issues.map((i) => i.relPath).join(', ')}`
  );
  assert.strictEqual(
    report.counts['Partial translation'],
    0,
    `Expected 0 partial-translation files, got: ${report.issues.map((i) => i.relPath).join(', ')}`
  );
  assert.strictEqual(report.issues.length, 0, 'Expected zero audit issues across skill corpus');
  assert.ok(
    report.counts['Bilingual / multilingual, structured'] >= 115,
    `Expected >= 115 structured bilingual files, got ${report.counts['Bilingual / multilingual, structured']}`
  );

  interface AuditEntrySummary {
    relPath: string;
    category: string;
    provenance: string | null;
    metrics: { lines: number };
  }
  const byRel = new Map<string, AuditEntrySummary>(
    (report.files as AuditEntrySummary[]).map((entry) => [entry.relPath, entry])
  );

  const normalizedTargets = [
    'sannin-skill/references/agentic-coding-workflow-expert.md',
    'kage-skill/references/ai-safety-governance-expert.md',
    'kage-skill/references/composable-mach-architect.md',
    'akatsuki-skill/references/zero-trust-secret-vault.md',
    'anbu-skill/references/api-design-expert.md'
  ];
  for (const rel of normalizedTargets) {
    const entry = byRel.get(rel);
    if (!entry) throw new Error(`Missing normalized file in audit report: ${rel}`);
    assert.strictEqual(
      entry.category,
      'Bilingual / multilingual, structured',
      `Expected ${rel} to classify as Bilingual / multilingual, structured, got ${entry.category}`
    );
  }

  for (const guide of [
    'tokubetsu-jonin-skill/references/docx.md',
    'tokubetsu-jonin-skill/references/zero-ai-human-writing.md'
  ]) {
    const entry = byRel.get(guide);
    if (!entry) throw new Error(`Missing English writing guide: ${guide}`);
    assert.strictEqual(
      entry.category,
      'English-only canonical',
      `Expected ${guide} to remain English-only canonical, got ${entry.category}`
    );
  }

  for (const extFile of [
    'akatsuki-skill/references/red-team/api-security-audit.md',
    'antislop/SKILL.md',
    'i-have-adhd/SKILL.md'
  ]) {
    const entry = byRel.get(extFile);
    if (!entry) throw new Error(`Missing vendored file: ${extFile}`);
    assert.strictEqual(entry.category, 'External / generated / vendored');
    assert.ok(entry.provenance, `Expected provenance metadata for ${extFile}`);
  }

  for (const entry of report.files) {
    if (entry.ext === '.md') {
      assert.ok(
        entry.metrics.lines <= 700,
        `Markdown skill file exceeds 700-line ceiling (${entry.metrics.lines} lines): ${entry.relPath}`
      );
    }
    if (entry.category === 'Bilingual / multilingual, structured') {
      const fullPath = path.join(SKILLS_DIR, entry.relPath);
      const raw = fs.readFileSync(fullPath, 'utf8');
      assert.match(
        raw,
        /\[English\]\(#english\)\s*\|\s*\[Bahasa Indonesia\]\(#bahasa-indonesia\)/,
        `Missing anchor navigation in ${entry.relPath}`
      );
      const enIdx = raw.indexOf('## English');
      const idIdx = raw.indexOf('## Bahasa Indonesia');
      assert.ok(enIdx !== -1 && idIdx !== -1 && enIdx < idIdx, `Invalid section order in ${entry.relPath}`);
      assert.ok(entry.metrics.enProseChars > 0 && entry.metrics.idProseChars > 0, `Empty language section in ${entry.relPath}`);
      assert.ok(
        entry.metrics.proseRatio === null || entry.metrics.proseRatio >= 0.15,
        `Low prose parity ratio (${entry.metrics.proseRatio}) in ${entry.relPath}`
      );
    }
  }
  return report;
}

function assertFixtureClassificationRules() {
  const englishOnly = [
    '---',
    'name: demo-en',
    'author: "Roedy Rustam"',
    '---',
    '# Demo Skill',
    '## Purpose',
    'Use this skill to run deterministic verification across builds and scripts.'
  ].join('\n');
  assert.strictEqual(
    classifyMarkdownFile('demo/references/en.md', englishOnly).category,
    'English-only canonical'
  );

  const validBilingual = [
    '---',
    'name: demo-bi',
    'author: "Roedy Rustam"',
    '---',
    '# Demo Skill',
    '[English](#english) | [Bahasa Indonesia](#bahasa-indonesia)',
    '<a name="english"></a>',
    '## English',
    '### Usage',
    'NEVER bypass `verifyCheck` before shipping production code to any cluster. Validate build outputs, type safety, and security rules in order.',
    '```bash',
    'node scripts/verify.js',
    '```',
    '<a name="bahasa-indonesia"></a>',
    '## Bahasa Indonesia',
    '### Penggunaan',
    'Jangan melewati `verifyCheck` sebelum merilis kode produksi ke klaster mana pun. Validasi hasil build, keamanan tipe, dan aturan keamanan secara berurutan.',
    '```bash',
    'node scripts/verify.js',
    '```'
  ].join('\n');
  assert.strictEqual(
    classifyMarkdownFile('demo/references/bi.md', validBilingual).category,
    'Bilingual / multilingual, structured'
  );

  const slashHeading = validBilingual.replace('### Usage', '### Usage / Panduan');
  assert.strictEqual(
    classifyMarkdownFile('demo/references/slash.md', slashHeading).category,
    'Bilingual / multilingual, unstructured'
  );

  const interleaved = [
    '---',
    'name: demo-interleaved',
    'author: "Roedy Rustam"',
    '---',
    '# Demo Interleaved',
    '### English',
    'Run build validation before deploy.',
    '### Indonesian',
    'Jalankan validasi build sebelum deploy.'
  ].join('\n');
  assert.strictEqual(
    classifyMarkdownFile('demo/references/interleaved.md', interleaved).category,
    'Bilingual / multilingual, unstructured'
  );

  const twoFenceBilingual = validBilingual.replaceAll(
    'node scripts/verify.js\n```',
    'node scripts/verify.js\n```\n```bash\nnode scripts/lint.js\n```'
  );
  const droppedFence = twoFenceBilingual.replace(
    'secara berurutan.\n```bash\nnode scripts/verify.js\n```\n```bash\nnode scripts/lint.js\n```',
    'secara berurutan.\n```bash\nnode scripts/verify.js\n```'
  );
  assert.strictEqual(
    classifyMarkdownFile('demo/references/partial-fence.md', droppedFence).category,
    'Partial translation'
  );

  const emptyIdSection = validBilingual.replace(
    '### Penggunaan\nJangan melewati `verifyCheck` sebelum merilis kode produksi ke klaster mana pun. Validasi hasil build, keamanan tipe, dan aturan keamanan secara berurutan.\n```bash\nnode scripts/verify.js\n```',
    '### Ringkasan\nHanya stub.'
  );
  assert.strictEqual(
    classifyMarkdownFile('demo/references/partial-stub.md', emptyIdSection).category,
    'Partial translation'
  );

  const droppedSafety = validBilingual.replace(
    'Jangan melewati `verifyCheck`',
    'Gunakan `verifyCheck`'
  );
  assert.strictEqual(
    classifyMarkdownFile('demo/references/partial-safety.md', droppedSafety).category,
    'Partial translation'
  );

  const upstream = [
    '---',
    'name: external-demo',
    'license: MIT',
    'author: upstream-org',
    '---',
    '# External Demo',
    'Upstream Pin: v1.0.0',
    'External reference instructions.'
  ].join('\n');
  const extEntry = classifyMarkdownFile('demo/references/ext.md', upstream);
  assert.strictEqual(extEntry.category, 'External / generated / vendored');
  assert.ok(extEntry.provenance);
}

function assertDocsAndPolicyCurrency(report) {
  const policyPath = path.join(ROOT_DIR, 'docs', 'SKILL-LANGUAGE-POLICY.md');
  assert.ok(fs.existsSync(policyPath), 'docs/SKILL-LANGUAGE-POLICY.md must exist');
  const policyText = fs.readFileSync(policyPath, 'utf8');
  const policyLines = policyText.split('\n').length - 1;
  assert.ok(policyLines <= 700, `docs/SKILL-LANGUAGE-POLICY.md exceeds 700 lines (${policyLines})`);
  assert.ok(!policyText.includes('\u00a7'), 'docs/SKILL-LANGUAGE-POLICY.md must not contain section-sign glyph');

  for (const cat of SKILL_CATEGORIES) {
    assert.ok(policyText.includes(cat), `Policy doc missing category name: ${cat}`);
    assert.ok(
      policyText.includes(String(report.counts[cat])),
      `Policy doc missing count ${report.counts[cat]} for ${cat}`
    );
  }
  assert.ok(policyText.includes(String(report.totalFiles)), `Policy doc missing total file count ${report.totalFiles}`);

  for (const entry of report.files) {
    if (entry.ext === '.md') {
      const basename = path.posix.basename(entry.relPath);
      assert.ok(policyText.includes(`\`${basename}\``), `Policy doc inventory missing Markdown file: ${entry.relPath}`);
    }
  }

  const aiReport = detectDocsAi(policyPath);
  assert.ok(!('error' in aiReport), `docs_ai_detector returned error: ${JSON.stringify(aiReport)}`);
  assert.ok(
    aiReport.flagged_paragraph_ratio < 3.0,
    `Expected flagged_paragraph_ratio < 3.0% on docs/SKILL-LANGUAGE-POLICY.md, got ${aiReport.flagged_paragraph_ratio}%`
  );
  assert.strictEqual(
    aiReport.label,
    'NO_PATTERN_FLAGS',
    `Expected NO_PATTERN_FLAGS verdict on docs/SKILL-LANGUAGE-POLICY.md, got ${aiReport.label} (score=${aiReport.score})`
  );

  const readmeText = fs.readFileSync(path.join(ROOT_DIR, 'docs', 'README.md'), 'utf8');
  assert.ok(readmeText.includes('SKILL-LANGUAGE-POLICY.md'), 'docs/README.md must index SKILL-LANGUAGE-POLICY.md');

  const diagramsText = fs.readFileSync(path.join(ROOT_DIR, 'docs', 'ALL-WORKFLOW-DIAGRAMS.md'), 'utf8');
  const contractIdx = diagramsText.indexOf('Task Language Contract');
  const classifyIdx = diagramsText.indexOf('node_classify');
  assert.ok(contractIdx !== -1 && classifyIdx !== -1, 'Diagrams must mention Task Language Contract and node_classify');
  assert.ok(contractIdx < classifyIdx, 'Task Language Contract must precede node_classify triage in Workflow 1');

  const wf15Idx = diagramsText.indexOf('Workflow 15:');
  const wf15Slice = diagramsText.slice(wf15Idx);
  const wf15LangIdx = wf15Slice.indexOf('Task Language Contract');
  const wf15ClassifyIdx = wf15Slice.indexOf('ClassifyNode[node_classify]');
  assert.ok(
    wf15LangIdx !== -1 && wf15ClassifyIdx !== -1 && wf15LangIdx < wf15ClassifyIdx,
    'Workflow 15 must place Task Language Contract before ClassifyNode[node_classify]'
  );

  const canonicalSrc = fs.readFileSync(path.join(ROOT_DIR, 'packages', 'domain', 'src', 'canonical_skills.ts'), 'utf8');
  assert.ok(
    canonicalSrc.includes('The 17 canonical top-level skills in Konoha.'),
    'packages/domain/src/canonical_skills.ts comment must state 17 canonical top-level skills'
  );
}

console.log('Running test_skill_language_policy.ts...');
const report = assertCorpusInventoryAndParity();
assertFixtureClassificationRules();
assertDocsAndPolicyCurrency(report);
console.log(
  `  OK: ${report.totalFiles} files verified (${report.counts['Bilingual / multilingual, structured']} structured bilingual, 0 unstructured, 0 partial)`
);
