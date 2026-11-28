#!/usr/bin/env node
'use strict';

/**
 * Locks the Playwright-only QA contract.
 *
 * `agent-browser` was retired in 2.2.23 and must not come back: no live code,
 * skill, workflow or doc may name it, and historical records may keep it only
 * when the same line says it was retired. Every Playwright run builder must also
 * carry the trace flag, so a failure always leaves evidence behind.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const retiredTool = ['agent', 'browser'].join('-');
const retiredToolSnake = ['agent', 'browser'].join('_');
const RETIREMENT_MARKERS = ['retired', 'superseded', 'historical', 'pre-2.2.23', 'deleted', 'history'];

// Live surfaces: a match anywhere here is a defect.
const LIVE_DIRS = ['src', 'bin', 'scripts', 'tests', 'docs', '.github', 'apps/web/src'];
// History by construction: a changelog records what shipped, so it keeps the name.
const HISTORY_ONLY_FILES = new Set(['CHANGELOG.md']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.konoha', 'canon', 'build', '.svelte-kit', 'archive', 'release', 'SecurityCompliance']);
const SCAN_EXTS = new Set(['.js', '.json', '.md', '.svelte', '.yml', '.yaml', '.py', '.ps1', '.ts']);

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (entry.isFile() && SCAN_EXTS.has(path.extname(entry.name))) {
      (out as string[]).push(full);
    }
  }
  return out;
}

function scanFile(file) {
  const hits: ReturnType<typeof JSON.parse>[] = [];
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    const lower = line.toLowerCase();
    if (!lower.includes(retiredTool) && !lower.includes(retiredToolSnake)) return;
    const annotated = RETIREMENT_MARKERS.some((marker) => lower.includes(marker));
    hits.push({ line: index + 1, annotated, text: line.trim().slice(0, 120) });
  });
  return hits;
}

const files: ReturnType<typeof JSON.parse>[] = [];
for (const dir of LIVE_DIRS) files.push(...walk(path.join(root, dir)));
for (const name of HISTORY_ONLY_FILES) files.push(path.join(root, name));
files.push(path.join(root, 'package.json'));

const unannotated: ReturnType<typeof JSON.parse>[] = [];
let annotated = 0;
for (const file of files) {
  if (!fs.existsSync(file)) continue;
  if (HISTORY_ONLY_FILES.has(path.basename(file))) continue;
  for (const hit of scanFile(file)) {
    if (hit.annotated) annotated += 1;
    else unannotated.push(`${path.relative(root, file)}:${hit.line} ${hit.text}`);
  }
}

assert.deepStrictEqual(
  unannotated,
  [],
  `Live references to the retired browser CLI must be removed or marked as retired:\n${unannotated.join('\n')}`
);

// Shipped skills are the surface an agent reads, so they get the strictest rule:
// zero mentions at all, annotated or not.
const skillDirs = [path.join(root, 'src', 'templates', 'skills'), path.join(root, '.agents', 'skills')];
let skillMentions = 0;
for (const dir of skillDirs) {
  for (const file of walk(dir)) {
    const text = fs.readFileSync(file, 'utf8').toLowerCase();
    if (text.includes(retiredTool) || text.includes(retiredToolSnake)) skillMentions += 1;
  }
}
assert.strictEqual(skillMentions, 0, 'no shipped skill may mention the retired browser CLI, not even historically');

// The trace flag is the one artifact mode Playwright exposes on the CLI, and it
// is what makes a failure diagnosable on a project with no Playwright config.
const { PLAYWRIGHT_ARTIFACT_ARGS } = require(path.join(root, 'dist', 'src', 'workflow', 'qa-automation', 'qa_runner.js'));
assert.deepStrictEqual(
  PLAYWRIGHT_ARTIFACT_ARGS,
  ['--trace', 'retain-on-failure'],
  'Konoha must request a trace on every run'
);

// qa_runner is now a TypeScript module behind a .js shim, so the implementation text is
// the .ts file; reading the shim would find nothing and read as a missing flag.
const qaDomainDir = path.join(root, 'packages', 'domain', 'src', 'workflow', 'qa-automation');
const runnerImpl = fs.existsSync(path.join(qaDomainDir, 'qa_runner.ts'))
  ? 'qa_runner.ts'
  : 'qa_runner.js';
const runnerSource = fs.readFileSync(path.join(qaDomainDir, runnerImpl), 'utf8');
const toolsImpl = fs.existsSync(path.join(qaDomainDir, 'qa_tools.ts'))
  ? 'qa_tools.ts'
  : 'qa_tools.js';
const toolsSource = fs.readFileSync(path.join(qaDomainDir, toolsImpl), 'utf8');
const codifyImpl = fs.existsSync(path.join(qaDomainDir, 'qa_codify.ts'))
  ? 'qa_codify.ts'
  : 'qa_codify.js';
const codifySource = fs.readFileSync(path.join(qaDomainDir, codifyImpl), 'utf8');

assert.ok(
  runnerSource.includes('...PLAYWRIGHT_ARTIFACT_ARGS'),
  'verifyPlaywrightSpec must pass the artifact flags'
);
const toolsUses = (toolsSource.match(/\.\.\.PLAYWRIGHT_ARTIFACT_ARGS/g) || []).length;
assert.strictEqual(toolsUses, 2, `both qa_e2e_run builders must pass the artifact flags, found ${toolsUses}`);
assert.ok(
  toolsSource.includes("require('./qa_runner')") || toolsSource.includes("from './qa_runner'"),
  'qa_tools must take the flags from the shared runner, not redefine them'
);
assert.ok(
  !/agent[_-]browser/i.test(codifySource),
  'the codify pre-verification must not shell out to a browser CLI'
);
assert.ok(
  codifySource.includes('verifyPlaywrightSpec'),
  'the codify pre-verification runs through the shared Playwright runner'
);

// The doc states what Konoha guarantees versus what the project config owns.
const doc = fs.readFileSync(path.join(root, 'docs', 'QA-AUTOMATION.md'), 'utf8');
const flatDoc = doc.replace(/\s+/g, ' ');
for (const claim of ['--trace retain-on-failure', 'use.screenshot', 'use.video', 'use.viewport', 'ariaSnapshot']) {
  assert.ok(flatDoc.includes(claim), `docs/QA-AUTOMATION.md must document ${claim}`);
}
assert.ok(
  flatDoc.includes('Playwright accepts `--trace` only'),
  'the doc must not imply screenshots or video can be forced from the CLI'
);

console.log(`playwright-only QA: ${annotated} annotated historical reference(s), 0 live, 0 in shipped skills`);
