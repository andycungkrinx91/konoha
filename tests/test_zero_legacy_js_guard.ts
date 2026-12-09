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
const os = require('os');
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

  const cmdTestSource = fs.readFileSync(path.join(ROOT, 'bin', 'commands', 'test.ts'), 'utf8');
  assert.ok(
    cmdTestSource.includes("'run_all.ts'"),
    'bin/commands/test.ts must invoke tests/run_all.ts'
  );
  assert.strictEqual(
    cmdTestSource.includes('run_all.js'),
    false,
    'bin/commands/test.ts must not reference tests/run_all.js'
  );

  const compiledRouter = require(path.join(ROOT, 'dist', 'src', 'file_tools_router.js')) as {
    validateInstall: () => string[];
  };
  assert.deepStrictEqual(
    compiledRouter.validateInstall(),
    [],
    'dist/src/file_tools_router.js validateInstall() must pass cleanly'
  );
  const routerSource = fs.readFileSync(path.join(ROOT, 'src', 'file_tools_router.ts'), 'utf8');
  assert.ok(
    routerSource.includes("path.extname(__filename) === '.ts'"),
    'src/file_tools_router.ts validateInstall() must detect .ts vs .js runtime extension'
  );

  for (const ciRel of [
    path.join('.github', 'actions', 'konoha-test-shard', 'action.yml'),
    path.join('.github', 'workflows', 'cross-platform.yml')
  ]) {
    const ciText = fs.readFileSync(path.join(ROOT, ciRel), 'utf8');
    assert.strictEqual(
      ciText.includes('run_all.js'),
      false,
      `${ciRel} must not contain stale run_all.js references`
    );
  }

  checkStaleDistPruningBehavior();
  checkRemovedCliCommandsAndLegacyAgents();

  console.log('✔ Zero legacy JS guard passed: 0 tracked .js/.cjs/.mjs source files across repository.');
}

function scanForPattern(dir: string, pattern: RegExp, allowlist: string[] = []): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const normalized = full.split(path.sep).join('/');
    if (allowlist.some((al) => normalized.includes(al))) continue;
    if (entry.isDirectory()) {
      scanForPattern(full, pattern, allowlist);
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.js') || entry.name.endsWith('.json')) {
      const content = fs.readFileSync(full, 'utf8');
      if (pattern.test(content)) {
        throw new Error(`Legacy pattern ${pattern} found in ${path.relative(ROOT, full)}`);
      }
    }
  }
}

function checkRemovedCliCommandsAndLegacyAgents(): void {
  const cliContent = fs.readFileSync(path.join(ROOT, 'dist', 'bin', 'cli.js'), 'utf8');
  assert.ok(!cliContent.includes("cmd === 'skilladd'"), 'Banned command "skilladd" must not exist in cli.js');
  assert.ok(!cliContent.includes("case 'skilladd':"), 'Banned case "skilladd" must not exist in cli.js');

  const srcDir = path.join(ROOT, 'src');
  scanForPattern(srcDir, /deep-code-explorer/i, [
    'test', 'agent_manager.ts', 'agent_storage.ts', 'mcp/skills.ts', 'mcp/skills_common.ts', 'migrate.ts', 'migrate_helpers.ts'
  ]);
  const agentStorageContent = fs.readFileSync(path.join(srcDir, 'agent_storage.ts'), 'utf8');
  const occurrences = (agentStorageContent.match(/deep-code-explorer/g) || []).length;
  assert.ok(occurrences <= 3, 'deep-code-explorer in agent_storage.ts must only exist in legacy normalizer');
}

function checkStaleDistPruningBehavior(): void {
  const { pruneStaleDistOutputs } = require(path.join(ROOT, 'scripts', 'build_workspaces.ts'));
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-prune-dist-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'dist', 'src', 'ghost_dir'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'dist', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'src', 'live.ts'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(tmpRoot, 'src', 'types_only.d.ts'), 'export type X = number;\n');
    fs.writeFileSync(path.join(tmpRoot, 'dist', 'src', 'live.js'), 'exports.x = 1;\n');
    fs.writeFileSync(path.join(tmpRoot, 'dist', 'src', 'live.d.ts'), 'export declare const x: number;\n');
    fs.writeFileSync(path.join(tmpRoot, 'dist', 'src', 'types_only.d.ts'), 'export type X = number;\n');
    fs.writeFileSync(path.join(tmpRoot, 'dist', 'src', 'retired.js'), 'exports.old = 1;\n');
    fs.writeFileSync(path.join(tmpRoot, 'dist', 'src', 'retired.d.ts.map'), '{}');
    fs.writeFileSync(path.join(tmpRoot, 'dist', 'src', 'ghost_dir', 'orphan.js'), 'exports.dead = 1;\n');
    fs.writeFileSync(path.join(tmpRoot, 'dist', 'bin', 'old_cmd.js'), 'exports.c = 1;\n');

    const pruned = pruneStaleDistOutputs(tmpRoot);
    assert.strictEqual(pruned, 4, `expected 4 pruned stale dist files, got ${pruned}`);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'dist', 'src', 'live.js')), true);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'dist', 'src', 'live.d.ts')), true);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'dist', 'src', 'types_only.d.ts')), true);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'dist', 'src', 'retired.js')), false);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'dist', 'src', 'retired.d.ts.map')), false);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'dist', 'src', 'ghost_dir')), false);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'dist', 'bin', 'old_cmd.js')), false);
  } finally {
    const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
    tryRmSyncWithRetry(tmpRoot, { label: 'prune_dist_check' });
  }
}

main();
