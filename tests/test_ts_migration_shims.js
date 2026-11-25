#!/usr/bin/env node
'use strict';

/**
 * Guards the CommonJS-to-TypeScript migration.
 *
 * A module is converted by moving its implementation to `<tree>/<name>.ts`
 * (`src/` today, `bin/` once the CLI follows) and leaving `<tree>/<name>.js` as
 * a shim that re-exports the compiled output. That pattern only stays safe while
 * three things hold, so all three are asserted here rather than trusted:
 *
 *   1. A shim contains no logic — only the require and the re-export.
 *   2. The compiled artefact it points at exists and loads.
 *   3. A converted module keeps its exact export surface, so no caller breaks.
 *
 * Compiled layout: TypeScript under `src` emits to `dist` (rootDir `src`), while
 * TypeScript under `bin` emits to `dist/bin` (rootDir `.`). So a shim's relative
 * depth depends on both its tree and its position inside it (e.g. a shim at
 * `src/mcp/foo.js` requires `../../dist/mcp/foo.js`; one at `bin/lib/foo.js`
 * requires `../../dist/bin/lib/foo.js`).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const BIN = path.join(ROOT, 'bin');
const DIST = path.join(ROOT, 'dist');

const SHIM_MARKER = 'Compiled-output shim';
const SHIM_MAX_LINES = 35;

/** Trees that participate in the migration and where their compiled output lands. */
const TREES = [
  { name: 'src', root: SRC, distPrefix: 'dist/', distSub: '' },
  { name: 'bin', root: BIN, distPrefix: 'dist/bin/', distSub: 'bin' }
];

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

/**
 * Converted modules as `{ tree, base }`: `base` is the `.ts`-relative module id
 * inside its tree (e.g. `mcp/foo`, `lib/foo`, `commands/data`).
 */
function listConverted() {
  const entries = [];
  for (const { name, root } of TREES) {
    for (const base of walkTsFiles(root)) {
      entries.push({ tree: name, base });
    }
  }
  return entries.sort((a, b) => `${a.tree}/${a.base}`.localeCompare(`${b.tree}/${b.base}`));
}

function treeOf(name) {
  const tree = TREES.find((t) => t.name === name);
  if (!tree) throw new Error(`unknown tree ${name}`);
  return tree;
}

function compiledPathFor(entry) {
  return path.join(DIST, treeOf(entry.tree).distSub, `${entry.base}.js`);
}
/** Repo-relative path of the compiled artefact, for messages. */
function compiledRelFor(entry) {
  const sub = treeOf(entry.tree).distSub;
  return `dist/${sub ? `${sub}/` : ''}${entry.base}.js`;
}

/**
 * Compiles every tree that has converts (`src` always, `bin` once the CLI
 * follows) so the staleness check below never compares against a tree this
 * test did not just build.
 */
function checkBuildIsCurrent(converted = []) {
  const projects = ['tsconfig.build.json'];
  if (converted.some((entry) => entry.tree === 'bin')) projects.push('tsconfig.bin.json');
  for (const project of projects) {
    const build = spawnSync(
      process.execPath,
      [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', project],
      { cwd: ROOT, encoding: 'utf8', timeout: 180000 }
    );
    assert.strictEqual(
      build.status,
      0,
      `tsc -p ${project} must succeed:\n${build.stdout || ''}${build.stderr || ''}`
    );
    console.log(`  ok   tsc -p ${project} compiles cleanly`);
  }
}

/**
 * `dist/` is gitignored and only `pretest`/`prepack` force a build, so an interactive
 * session that edits or adds src/*.ts runs the .js shims against stale or absent
 * compiled output. That is how `dist/guardrail_exceptions.js` went missing and the
 * PreToolUse guardrail began rejecting every tool call with "run pnpm build:ts".
 *
 * Checked BEFORE this file's own build step, which would otherwise mask it: a test
 * that compiles first can never observe a stale tree.
 */
function checkNoStaleOrMissingBuild(converted) {
  const stale = [];
  for (const entry of converted) {
    const tree = treeOf(entry.tree);
    const compiledPath = compiledPathFor(entry);
    const rel = compiledRelFor(entry);
    if (!fs.existsSync(compiledPath)) {
      stale.push(`${rel} (missing)`);
      continue;
    }
    const srcTime = fs.statSync(path.join(tree.root, `${entry.base}.ts`)).mtimeMs;
    const distTime = fs.statSync(compiledPath).mtimeMs;
    if (srcTime > distTime) stale.push(`${rel} (older than ${entry.tree}/${entry.base}.ts)`);
  }
  assert.deepStrictEqual(
    stale,
    [],
    `compiled output is stale or missing for ${stale.length} module(s): ${stale.join(', ')}. ` +
    'Run `pnpm build:ts` — the *.js shims re-export dist/ and throw without it.'
  );
  console.log(`  ok   dist/ is current for all ${converted.length} converted module(s)`);
}

function checkShimsAreThin(converted) {
  for (const entry of converted) {
    const tree = treeOf(entry.tree);
    const shimPath = path.join(tree.root, `${entry.base}.js`);
    assert.ok(fs.existsSync(shimPath), `${entry.tree}/${entry.base}.ts was converted but ${entry.tree}/${entry.base}.js shim is missing`);

    const source = fs.readFileSync(shimPath, 'utf8');
    assert.ok(
      source.includes(SHIM_MARKER),
      `${entry.tree}/${entry.base}.js must be marked as a compiled-output shim`
    );
    const depth = entry.base.split('/').length;
    const expectedPrefix = '../'.repeat(depth) + tree.distPrefix;
    assert.ok(
      source.includes(`require('${expectedPrefix}`) || source.includes(`require("${expectedPrefix}`),
      `${entry.tree}/${entry.base}.js must require its compiled artefact from ${expectedPrefix}`
    );

    const totalLines = source.split('\n').length;
    assert.ok(
      totalLines <= SHIM_MAX_LINES,
      `${entry.tree}/${entry.base}.js is ${totalLines} lines; a shim must stay under ${SHIM_MAX_LINES}. ` +
        'Move the implementation into the .ts file.'
    );

    const body = source
      .split('\n')
      .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//'))
      .join('\n');

    for (const pattern of LOGIC_PATTERNS) {
      assert.ok(
        !pattern.test(body),
        `${entry.tree}/${entry.base}.js is a shim but contains logic matching ${pattern}. ` +
          'Move the implementation into the .ts file.'
      );
    }
    console.log(`  ok   ${entry.tree}/${entry.base}.js is a thin shim (${totalLines} lines)`);
  }
}

function checkCompiledOutputLoads(converted) {
  for (const entry of converted) {
    const tree = treeOf(entry.tree);
    const compiledPath = compiledPathFor(entry);
    const rel = compiledRelFor(entry);
    assert.ok(
      fs.existsSync(compiledPath),
      `${rel} is missing; run \`pnpm build:ts\` before testing`
    );

    const shim = require(path.join(tree.root, `${entry.base}.js`));
    const direct = require(compiledPath);
    assert.ok(shim !== null && shim !== undefined, `${entry.tree}/${entry.base}.js must export something`);

    const shimKeys = Object.keys(shim).sort();
    const directKeys = Object.keys(direct).sort();
    for (const key of directKeys) {
      assert.ok(
        shimKeys.includes(key),
        `${entry.tree}/${entry.base}.js drops the compiled export '${key}'`
      );
    }
    console.log(`  ok   ${rel} loads and ${entry.tree}/${entry.base}.js re-exports ${shimKeys.length} key(s)`);
  }
}

function checkConvertedModulesStayUnderCap() {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'lint.config.json'), 'utf8'));
  const cap = Number(config.maxFileLines) || 700;

  for (const entry of listConverted()) {
    const tree = treeOf(entry.tree);
    const lines = fs.readFileSync(path.join(tree.root, `${entry.base}.ts`), 'utf8').split('\n').length;
    assert.ok(
      lines <= cap,
      `${entry.tree}/${entry.base}.ts is ${lines} lines, over the ${cap}-line cap`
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
  console.log(`  ok   ${converted.length} module(s) converted: ${converted.map((e) => `${e.tree}/${e.base}`).join(', ')}`);
}

function main() {
  console.log('test_ts_migration_shims');
  checkMigrationIsProgressing();
  const converted = listConverted();
  checkNoStaleOrMissingBuild(converted);
  checkBuildIsCurrent(converted);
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