#!/usr/bin/env node
'use strict';

/**
 * tests/test_no_silent_errors.js — A handled failure must be an observable failure.
 *
 * Most catches here recover deliberately: an optional file is absent, a model is
 * offline, Blender is not installed. Throwing instead would break working installs, so
 * control flow is left alone. What is not allowed is silence — a swallowed write or a
 * swallowed parse is indistinguishable from success.
 *
 * Two rules are enforced:
 *   1. A catch whose body is empty or only a comment counts as silent. The total is
 *      ratcheted against tests/fixtures/silent_catch_baseline.json and may only shrink.
 *   2. `swallow()` in src/swallowed_error.js must actually record: site, message, and
 *      a fatal marker, and must never throw even when given a hostile value.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BASELINE_PATH = path.join(__dirname, 'fixtures', 'silent_catch_baseline.json');

// Matches a catch block with no nested braces, which is every single-statement body.
// A block containing a statement (a throw, a return, a call) is not silent by definition.
const CATCH_RE = /catch\s*(?:\([^)]*\))?\s*\{(?<body>[^{}]*)\}/gs;
const COMMENT_ONLY_RE = /^\/\*[\s\S]*\*\/$/;

function isSilent(body) {
  const trimmed = body.trim();
  return trimmed === '' || COMMENT_ONLY_RE.test(trimmed);
}

function collectSilentSites() {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  const excluded = new Set(baseline.excludedDirs || []);
  const sites: ReturnType<typeof JSON.parse>[] = [];

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(ROOT, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
        if (excluded.has(rel)) continue;
        walk(full);
      } else if (/\.(js|ts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        const src = fs.readFileSync(full, 'utf8');
        for (const match of src.matchAll(CATCH_RE)) {
          if (isSilent(match.groups.body)) sites.push(rel);
        }
      }
    }
  }

  walk(path.join(ROOT, 'src'));
  walk(path.join(ROOT, 'bin'));
  return sites;
}

function checkRatchet() {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  const sites = collectSilentSites();
  const byFile = sites.reduce((acc, f) => {
    acc[f] = (acc[f] || 0) + 1;
    return acc;
  }, {});

  assert.ok(
    sites.length <= baseline.baseline,
    `silent catch count grew: ${sites.length} > baseline ${baseline.baseline}. ` +
    'Route the failure through src/swallowed_error.js `swallow()` (or handle it explicitly) ' +
    'instead of adding another silent catch.'
  );

  // Going below the baseline is the point of the ratchet; it must be re-recorded so the
  // next change cannot spend the reclaimed headroom on new silence.
  if (sites.length < baseline.baseline) {
    const worst = (Object.entries(byFile) as Array<[string, number]>).sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([f, n]) => `${f} (${n})`).join(', ');
    console.log(
      `  note  ${baseline.baseline - sites.length} silent catch(es) reclaimed ` +
      `(now ${sites.length}); re-record tests/fixtures/silent_catch_baseline.json. Largest remaining: ${worst}`
    );
  }
  console.log(`  ok   silent catch count ${sites.length} <= baseline ${baseline.baseline}`);
  return sites;
}

function checkSinkRecords() {
  const sink = require('../dist/src/swallowed_error');
  sink.resetSwallowed();

  const boom = new Error('disk on fire');
  sink.swallow(boom, 'probe#fatal', { fatal: true });
  sink.swallow('plain string', 'probe#string');
  sink.swallow({ code: 'EACCES' }, 'probe#object');
  sink.swallow(undefined, 'probe#undefined');

  const records = sink.getSwallowed();
  assert.strictEqual(records.length, 4, 'every swallowed failure must be recorded');
  assert.strictEqual(records[0].site, 'probe#fatal', 'the record must name the site');
  assert.strictEqual(records[0].message, 'disk on fire', 'an Error must be recorded by message');
  assert.strictEqual(records[0].fatal, true, 'the fatal marker must survive');
  assert.strictEqual(records[1].message, 'plain string', 'a thrown string must be recorded verbatim');
  assert.strictEqual(records[2].message, '{"code":"EACCES"}', 'a plain object must be serialised, not dropped');
  assert.ok(records[3].message !== undefined, 'a thrown undefined must still produce a record');
  assert.strictEqual(sink.hasFatalSwallowed(), true, 'a fatal record must be visible to callers');

  const counts = sink.getSwallowedCounts();
  assert.strictEqual(counts['probe#fatal'], 1, 'counts must be per site');

  // A diagnostic sink that throws would replace a silent failure with a loud crash at
  // the worst possible moment, so it must survive a value that cannot be serialised.
  const circular: Record<string, ReturnType<typeof JSON.parse>> = {};
  circular.self = circular;
  assert.doesNotThrow(() => sink.swallow(circular, 'probe#circular'),
    'a circular value must not make the sink throw');
  assert.ok(sink.getSwallowed().some((r) => r.site === 'probe#circular'),
    'a circular value must still be recorded');

  // Bounded memory: a long-running process cannot accumulate records forever.
  sink.resetSwallowed();
  for (let i = 0; i < sink.MAX_RECORDS + 50; i++) sink.swallow(new Error(`e${i}`), 'probe#flood');
  assert.strictEqual(sink.getSwallowed().length, sink.MAX_RECORDS,
    'the ring buffer must cap at MAX_RECORDS');
  assert.strictEqual(sink.getSwallowedCounts()['probe#flood'], sink.MAX_RECORDS + 50,
    'counts must keep counting after the buffer wraps');

  sink.resetSwallowed();
  assert.strictEqual(sink.getSwallowed().length, 0, 'reset must clear records');
  console.log('  ok   swallow() records site, message, fatal, caps memory, never throws');
}

function checkFatalSitesAreWired() {
  // The four places where silence meant data loss must actually route through the sink.
  const expectations = [
    ['packages/domain/src/memory_brain.ts', 'memory_brain#parseJsonObj'],
    ['packages/domain/src/memory_brain_maintenance.ts', 'memory_brain_maintenance#parseJson'],
    ['packages/kernel/src/db_recovery.ts', 'db_recovery#preRestoreArchive'],
    ['packages/kernel/src/db_schema.ts', 'db_schema#verifyIntegrity'],
    ['packages/kernel/src/db_schema.ts', 'db_schema#getCurrentUserVersion'],
    ['packages/kernel/src/context_compaction.ts', 'context_compaction#saveStatus']
  ];
  for (const [file, site] of expectations) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.ok(src.includes(site), `${file} must report '${site}' through the sink`);
    assert.ok(src.includes('swallowed_error') || src.includes('swallow'), `${file} must require the swallowed_error sink`);
  }
  console.log(`  ok   ${expectations.length} data-loss site(s) report through the sink`);
}

function main() {
  console.log('test_no_silent_errors');
  checkSinkRecords();
  checkFatalSitesAreWired();
  checkRatchet();
  console.log('\nAll test_no_silent_errors checks passed successfully!');
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error && err.stack ? err.stack : err);
  process.exitCode = 1;
}
