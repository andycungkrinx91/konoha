#!/usr/bin/env node
'use strict';

/**
 * tests/test_archetype_skill_budgets.js — Enforces byte budgets, 700-line ceiling,
 * reference reachability (0 orphans, 0 broken pointers), and path hygiene across
 * all 9 official Konoha archetype skills in src/templates/skills/.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKILLS_DIR = path.join(ROOT, 'src', 'templates', 'skills');
const { MAX_CONTENT_SIZE, smartTruncate } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'skills_common'));

const ARCHETYPES = [
  'sannin-skill',
  'genin-skill',
  'kage-skill',
  'chunin-skill',
  'jonin-skill',
  'anbu-skill',
  'tokubetsu-jonin-skill',
  'akatsuki-skill',
  'yamanaka-skill'
];

const MAX_MARKDOWN_LINES = 700;
const PERSONAL_HOME_RE = /\/home\/(?!<user>|user\b)[a-z0-9._-]+\//i;

function extractPointers(slug: string, text: string) {
  const escaped = slug.replace(/-/g, '\\-');
  const re = new RegExp(escaped + '\\/([a-z0-9_/-]+)', 'g');
  const found = new Set<string>();
  for (const m of text.matchAll(re)) {
    found.add(m[1].replace(/\/+$/, ''));
  }
  return found;
}

function collectReachablePointers(slug, skillDir) {
  const entryPath = path.join(skillDir, 'SKILL.md');
  const entryText = fs.readFileSync(entryPath, 'utf8');
  const direct = extractPointers(slug, entryText);
  const reachable = new Set(direct);

  // Follow one hop through index-*.md category routers so large catalogs stay under 8 KB.
  for (const ptr of direct) {
    if (ptr.startsWith('index-')) {
      const idxFile = path.join(skillDir, 'references', `${ptr}.md`);
      if (fs.existsSync(idxFile)) {
        const idxText = fs.readFileSync(idxFile, 'utf8');
        for (const nested of extractPointers(slug, idxText)) {
          reachable.add(nested);
        }
      }
    }
  }
  return { direct, reachable };
}

function auditArchetypeSkill(slug: string, baseDir: string) {
  const skillDir = path.join(baseDir, slug);
  const entryPath = path.join(skillDir, 'SKILL.md');
  const errors: string[] = [];

  if (!fs.existsSync(entryPath)) {
    return { slug, bytes: 0, errors: [`Missing ${slug}/SKILL.md`] };
  }

  const entryText = fs.readFileSync(entryPath, 'utf8');
  const bytes = Buffer.byteLength(entryText, 'utf8');
  if (bytes > MAX_CONTENT_SIZE) {
    errors.push(`${slug}/SKILL.md is ${bytes} B, exceeds MAX_CONTENT_SIZE (${MAX_CONTENT_SIZE} B)`);
  }

  const digest = smartTruncate(entryText, MAX_CONTENT_SIZE, slug);
  if (digest.truncated) {
    errors.push(`${slug}/SKILL.md is truncated by smartTruncate at ${MAX_CONTENT_SIZE} B`);
  }

  if (PERSONAL_HOME_RE.test(entryText)) {
    errors.push(`${slug}/SKILL.md contains hardcoded personal home path`);
  }

  const refDir = path.join(skillDir, 'references');
  const topRefs = fs.existsSync(refDir)
    ? fs.readdirSync(refDir).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, ''))
    : [];

  const { reachable } = collectReachablePointers(slug, skillDir);

  for (const ptr of reachable) {
    const asMd = path.join(refDir, `${ptr}.md`);
    if (!fs.existsSync(asMd)) {
      errors.push(`${slug}: broken pointer "${slug}/${ptr}" (no references/${ptr}.md)`);
    }
  }

  for (const ref of topRefs) {
    if (!reachable.has(ref)) {
      errors.push(`${slug}: orphan reference "references/${ref}.md" unreachable from SKILL.md`);
    }
  }

  return { slug, bytes, errors };
}

function findOversizedMarkdown(baseDir: string) {
  const offenders: string[] = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.md')) {
        const lineCount = fs.readFileSync(full, 'utf8').split('\n').length;
        if (lineCount > MAX_MARKDOWN_LINES) {
          offenders.push(`${path.relative(baseDir, full)} (${lineCount} lines > ${MAX_MARKDOWN_LINES})`);
        }
      }
    }
  }
  walk(baseDir);
  return offenders;
}

function runNegativeFixtureChecks() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-skill-budget-neg-'));
  try {
    const slug = 'sample-skill';
    const refDir = path.join(tmpDir, slug, 'references');
    fs.mkdirSync(refDir, { recursive: true });
    fs.writeFileSync(path.join(refDir, 'orphan-ref.md'), '# Orphan\n', 'utf8');
    const oversized = '# Sample\n\n/home/alice/secret\n\n' + 'x'.repeat(MAX_CONTENT_SIZE + 200) + '\n`sample-skill/missing-ref`\n';
    fs.writeFileSync(path.join(tmpDir, slug, 'SKILL.md'), oversized, 'utf8');

    const res = auditArchetypeSkill(slug, tmpDir);
    assert.ok(res.errors.some((e) => e.includes('exceeds MAX_CONTENT_SIZE')), 'negative fixture must fail byte budget');
    assert.ok(res.errors.some((e) => e.includes('hardcoded personal home path')), 'negative fixture must fail personal path check');
    assert.ok(res.errors.some((e) => e.includes('broken pointer')), 'negative fixture must fail broken pointer check');
    assert.ok(res.errors.some((e) => e.includes('orphan reference')), 'negative fixture must fail orphan reference check');

    const bigMd = Array.from({ length: MAX_MARKDOWN_LINES + 5 }, (_, i) => `line ${i}`).join('\n');
    fs.writeFileSync(path.join(refDir, 'too-long.md'), bigMd, 'utf8');
    const lineOffenders = findOversizedMarkdown(tmpDir);
    assert.strictEqual(lineOffenders.length, 1, 'negative fixture must catch >700-line markdown file');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function run() {
  console.log('Running test_archetype_skill_budgets tests...');

  for (const slug of ARCHETYPES) {
    const res = auditArchetypeSkill(slug, SKILLS_DIR);
    assert.deepStrictEqual(res.errors, [], `Audit failed for ${slug}:\n  ${res.errors.join('\n  ')}`);
    console.log(`✓ ${slug}/SKILL.md (${res.bytes} B <= ${MAX_CONTENT_SIZE} B, 0 orphans, 0 broken pointers)`);
  }

  const oversizedMd = findOversizedMarkdown(SKILLS_DIR);
  assert.deepStrictEqual(oversizedMd, [], `Markdown files exceeding ${MAX_MARKDOWN_LINES} lines:\n  ${oversizedMd.join('\n  ')}`);
  console.log(`✓ All markdown files in src/templates/skills/ are <= ${MAX_MARKDOWN_LINES} lines`);

  runNegativeFixtureChecks();
  console.log('✓ Negative fixtures rejected oversized entry, personal path, broken pointer, orphan ref, and >700L file');

  console.log('\nAll test_archetype_skill_budgets tests passed!');
}

if (require.main === module) {
  run();
}

module.exports = { run, auditArchetypeSkill, findOversizedMarkdown };
