#!/usr/bin/env node
'use strict';

/**
 * Guards the CommonJS-to-TypeScript migration.
 *
 * A module is converted by moving its implementation to `src/<name>.ts` and
 * leaving `src/<name>.js` as a shim that re-exports the compiled output. That
 * pattern only stays safe while three things hold, so all three are asserted
 * here rather than trusted:
 *
 *   1. A shim contains no logic — only the require and the re-export.
 *   2. The compiled artefact it points at exists and loads.
 *   3. A converted module keeps its exact export surface, so no caller breaks.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

const SHIM_MARKER = 'Compiled-output shim';
const SHIM_MAX_LINES = 35;

/**
 * Constructs that only appear when real logic has been left behind. A shim may
 * guard its own require with try/catch, so `if` and `try` are not banned; loops,
 * functions, classes and switches are.
 */
const LOGIC_PATTERNS = [
  /\bfunction\s+\w+\s*\(/,
  /=>\s*\{/,
  /\bfor\s*\(/,
  /\bwhile\s*\(/,
  /\bclass\s+\w+/,
  /\bswitch\s*\(/,
  /\.map\(|\.filter\(|\.reduce\(/
];

function walkTsFiles(dir, relPrefix = '', out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'templates' || entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walkTsFiles(full, rel, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(rel.slice(0, -3));
    }
  }
  return out;
}

function listConverted() {
  return walkTsFiles(SRC).sort();
}

function checkBuildIsCurrent() {
  const build = spawnSync(
    process.execPath,
    [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'],
    { cwd: ROOT, encoding: 'utf8', timeout: 180000 }
  );
  assert.strictEqual(
    build.status,
    0,
    `tsc -p tsconfig.build.json must succeed:\n${build.stdout || ''}${build.stderr || ''}`
  );
  console.log('  ok   tsc -p tsconfig.build.json compiles cleanly');
}

/**
 * `dist/` is gitignored and only `pretest`/`prepack` force a build, so an interactive
 * session that edits or adds a src/*.ts runs the .js shims against stale or absent
 * compiled output. That is how `dist/guardrail_exceptions.js` went missing and the
 * PreToolUse guardrail began rejecting every tool call with "run pnpm build:ts".
 *
 * Checked BEFORE this file's own build step, which would otherwise mask it: a test
 * that compiles first can never observe a stale tree.
 */
function checkNoStaleOrMissingBuild(converted) {
  const stale = [];
  for (const base of converted) {
    const compiledPath = path.join(DIST, `${base}.js`);
    if (!fs.existsSync(compiledPath)) {
      stale.push(`dist/${base}.js (missing)`);
      continue;
    }
    const srcTime = fs.statSync(path.join(SRC, `${base}.ts`)).mtimeMs;
    const distTime = fs.statSync(compiledPath).mtimeMs;
    if (srcTime > distTime) stale.push(`dist/${base}.js (older than src/${base}.ts)`);
  }
  assert.deepStrictEqual(
    stale,
    [],
    `compiled output is stale or missing for ${stale.length} module(s): ${stale.join(', ')}. ` +
    'Run `pnpm build:ts` — the src/*.js shims re-export dist/ and throw without it.'
  );
  console.log(`  ok   dist/ is current for all ${converted.length} converted module(s)`);
}

function checkShimsAreThin(converted) {
  for (const base of converted) {
    const shimPath = path.join(SRC, `${base}.js`);
    assert.ok(fs.existsSync(shimPath), `src/${base}.ts was converted but src/${base}.js shim is missing`);

    const source = fs.readFileSync(shimPath, 'utf8');
    assert.ok(
      source.includes(SHIM_MARKER),
      `src/${base}.js must be marked as a compiled-output shim`
    );
    const depth = base.split('/').length;
    const expectedPrefix = '../'.repeat(depth) + 'dist/';
    assert.ok(
      source.includes(`require('${expectedPrefix}`) || source.includes(`require("${expectedPrefix}`),
      `src/${base}.js must require its compiled artefact from ${expectedPrefix}`
    );

    const totalLines = source.split('\n').length;
    assert.ok(
      totalLines <= SHIM_MAX_LINES,
      `src/${base}.js is ${totalLines} lines; a shim must stay under ${SHIM_MAX_LINES}. ` +
        'Move the implementation into the .ts file.'
    );

    const body = source
      .split('\n')
      .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//'))
      .join('\n');

    for (const pattern of LOGIC_PATTERNS) {
      assert.ok(
        !pattern.test(body),
        `src/${base}.js is a shim but contains logic matching ${pattern}. ` +
          'Move the implementation into the .ts file.'
      );
    }
    console.log(`  ok   src/${base}.js is a thin shim (${totalLines} lines)`);
  }
}

function checkCompiledOutputLoads(converted) {
  for (const base of converted) {
    const compiledPath = path.join(DIST, `${base}.js`);
    assert.ok(
      fs.existsSync(compiledPath),
      `dist/${base}.js is missing; run \`pnpm build:ts\` before testing`
    );

    const shim = require(path.join(SRC, `${base}.js`));
    const direct = require(compiledPath);
    assert.ok(shim !== null && shim !== undefined, `src/${base}.js must export something`);

    const shimKeys = Object.keys(shim).sort();
    const directKeys = Object.keys(direct).sort();
    for (const key of directKeys) {
      assert.ok(
        shimKeys.includes(key),
        `src/${base}.js drops the compiled export '${key}'`
      );
    }
    console.log(`  ok   dist/${base}.js loads and src/${base}.js re-exports ${shimKeys.length} key(s)`);
  }
}

function checkConvertedModulesStayUnderCap() {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'lint.config.json'), 'utf8'));
  const cap = Number(config.maxFileLines) || 500;

  for (const base of listConverted()) {
    const lines = fs.readFileSync(path.join(SRC, `${base}.ts`), 'utf8').split('\n').length;
    assert.ok(
      lines <= cap,
      `src/${base}.ts is ${lines} lines, over the ${cap}-line cap; split it before converting`
    );
  }
  console.log(`  ok   every converted module is under ${cap} lines`);
}

function checkMigrationIsProgressing() {
  const converted = listConverted();
  assert.ok(
    converted.length > 0,
    'no module has been converted; src/*.ts must exist for the migration to have started'
  );
  console.log(`  ok   ${converted.length} module(s) converted: ${converted.join(', ')}`);
}

function main() {
  console.log('test_ts_migration_shims');
  checkMigrationIsProgressing();
  const converted = listConverted();
  checkNoStaleOrMissingBuild(converted);
  checkBuildIsCurrent();
  checkShimsAreThin(converted);
  checkCompiledOutputLoads(converted);
  checkConvertedModulesStayUnderCap();
  console.log('\nAll test_ts_migration_shims checks passed successfully!');
}

try {
  main();
} catch (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
}
