#!/usr/bin/env node
'use strict';

/**
 * Permanent Pure TypeScript repository guard (Phase 4).
 *
 * Enforces that:
 * - Zero tracked .js/.cjs/.mjs source files exist outside dist/, build/, and node_modules/.
 * - tests/run_all.ts is the sole test runner entrypoint (tests/run_all.js does not exist).
 * - tsconfig.tests.json enforces strict + erasableSyntaxOnly + noEmit.
 * - package.json typecheck and test scripts wire tsconfig.tests.json and tests/run_all.ts.
 * - scripts/lint.ts enforces the zero-legacy-JS audit gate.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function listTrackedLegacyJs(): string[] {
  const res = spawnSync('git', ['ls-files', '*.js', '*.cjs', '*.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000
  });
  assert.strictEqual(res.status, 0, `git ls-files failed: ${res.stderr || res.stdout}`);
  return (res.stdout || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((filePath) => !/(^|\/)(dist|build|node_modules)\//.test(filePath.replace(/\\/g, '/')));
}

function main() {
  const legacyJs = listTrackedLegacyJs();
  assert.deepStrictEqual(
    legacyJs,
    [],
    `Expected 0 tracked .js/.cjs/.mjs source files, found ${legacyJs.length}: ${legacyJs.slice(0, 10).join(', ')}`
  );

  assert.strictEqual(fs.existsSync(path.join(ROOT, 'tests', 'run_all.ts')), true, 'tests/run_all.ts must exist');
  assert.strictEqual(fs.existsSync(path.join(ROOT, 'tests', 'run_all.js')), false, 'tests/run_all.js must not exist');

  const tsconfigTestsPath = path.join(ROOT, 'tsconfig.tests.json');
  assert.strictEqual(fs.existsSync(tsconfigTestsPath), true, 'tsconfig.tests.json must exist');
  const tsconfigTests = JSON.parse(fs.readFileSync(tsconfigTestsPath, 'utf8'));
  assert.strictEqual(tsconfigTests.compilerOptions?.strict, true, 'tsconfig.tests.json must enable strict');
  assert.strictEqual(
    tsconfigTests.compilerOptions?.erasableSyntaxOnly,
    true,
    'tsconfig.tests.json must enable erasableSyntaxOnly'
  );
  assert.strictEqual(tsconfigTests.compilerOptions?.noEmit, true, 'tsconfig.tests.json must enable noEmit');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(
    String(pkg.scripts?.typecheck || '').includes('tsconfig.tests.json'),
    'package.json typecheck script must include tsconfig.tests.json'
  );
  assert.ok(
    String(pkg.scripts?.test || '').includes('tests/run_all.ts'),
    'package.json test script must invoke tests/run_all.ts'
  );
  assert.ok(
    String(pkg.scripts?.['test:parallel'] || '').includes('tests/run_all.ts'),
    'package.json test:parallel script must invoke tests/run_all.ts'
  );

  const lintSource = fs.readFileSync(path.join(ROOT, 'scripts', 'lint.ts'), 'utf8');
  assert.ok(
    lintSource.includes('runZeroLegacyJsAudit'),
    'scripts/lint.ts must enforce runZeroLegacyJsAudit()'
  );

  console.log('✔ Zero legacy JS guard passed: 0 tracked .js/.cjs/.mjs source files across repository.');
}

main();
