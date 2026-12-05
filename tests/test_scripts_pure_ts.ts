#!/usr/bin/env node
'use strict';

/**
 * Regression test for Phase 3 Pure TypeScript `scripts/` migration:
 *  - Verifies 0 `.js`/`.cjs`/`.mjs` files remain under `scripts/`.
 *  - Verifies `tsc -p tsconfig.scripts.json --noEmit` passes with 0 errors.
 *  - Verifies core Node 24 native `.ts` scripts execute cleanly without tsx/ts-node.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SCRIPTS_DIR = path.join(ROOT, 'scripts');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

function collectLegacyJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      collectLegacyJs(full, out);
    } else if (entry.isFile() && /\.(?:js|cjs|mjs)$/.test(entry.name)) {
      (out as string[]).push(path.relative(ROOT, full));
    }
  }
  return out;
}

function testZeroLegacyJsInScripts() {
  const legacy = collectLegacyJs(SCRIPTS_DIR);
  assert.deepStrictEqual(legacy, [], `Legacy JS files must not exist in scripts/: ${legacy.join(', ')}`);
  console.log('  ok   0 legacy .js/.cjs/.mjs files remain in scripts/');
}

function testScriptsTypecheck() {
  const cfgPath = path.join(ROOT, 'tsconfig.scripts.json');
  assert.ok(fs.existsSync(cfgPath), 'tsconfig.scripts.json must exist');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.strictEqual(cfg.compilerOptions.strict, true, 'tsconfig.scripts.json must set strict: true');
  assert.strictEqual(cfg.compilerOptions.erasableSyntaxOnly, true, 'tsconfig.scripts.json must set erasableSyntaxOnly: true');

  const res = spawnSync(process.execPath, [TSC, '-p', cfgPath, '--noEmit'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000
  });
  assert.strictEqual(res.status, 0, `tsc -p tsconfig.scripts.json --noEmit failed:\n${res.stdout}\n${res.stderr}`);
  console.log('  ok   tsconfig.scripts.json passes tsc --noEmit with strict + erasableSyntaxOnly');
}

function testNativeNode24ScriptExecution() {
  const okRun = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, 'check_layers.ts'), '--enforce'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000
  });
  assert.strictEqual(okRun.status, 0, `node scripts/check_layers.ts --enforce failed:\n${okRun.stderr}`);

  const badRun = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, 'check_layers.ts'), '--graph', 'nonexistent-file-xyz.json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000
  });
  assert.notStrictEqual(badRun.status, 0, 'check_layers.ts must fail closed on missing --graph file');
  console.log('  ok   scripts/check_layers.ts executes natively on Node 24 (happy + failing case verified)');
}

function main() {
  console.log('Running test_scripts_pure_ts...');
  testZeroLegacyJsInScripts();
  testScriptsTypecheck();
  testNativeNode24ScriptExecution();
  console.log('\nAll test_scripts_pure_ts checks passed!');
}

main();
