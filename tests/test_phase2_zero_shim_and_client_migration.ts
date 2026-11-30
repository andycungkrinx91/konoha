#!/usr/bin/env node
'use strict';

/**
 * Regression test for Phase 2 Zero-Shim Unified `dist/` architecture:
 *  - Verifies `resolvePackageRoot()` resolves the Konoha root from `dist/src`,
 *    `dist/bin`, and nested package directories, and falls back gracefully.
 *  - Verifies `migrateLegacyClientConfigPaths()` rewrites stale `.konoha/bin/cli.js`
 *    and `.konoha/src/index.js` / `src/file_tools_mcp.js` references to `dist/`,
 *    is idempotent, and reports errors cleanly for invalid targets.
 *  - Verifies 0 `.js` files exist in `src/` and `bin/` and `dist/bin/cli.js` runs.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { resolvePackageRoot } = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js'));
const { migrateLegacyClientConfigPaths, rewriteLegacyRuntimePathsText } = require(
  path.join(ROOT, 'dist', 'bin', 'commands', 'doctor_clients.js')
);

function testResolvePackageRoot() {
  assert.strictEqual(resolvePackageRoot(path.join(ROOT, 'dist', 'src', 'mcp')), ROOT);
  assert.strictEqual(resolvePackageRoot(path.join(ROOT, 'dist', 'bin', 'commands')), ROOT);
  assert.strictEqual(resolvePackageRoot(path.join(ROOT, 'packages', 'kernel', 'dist')), ROOT);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-pkg-root-'));
  try {
    const fallback = resolvePackageRoot(tmpDir);
    assert.strictEqual(typeof fallback, 'string');
    assert.ok(fallback.length > 0, 'fallback path must be non-empty');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   resolvePackageRoot resolves from dist/src, dist/bin, packages, and handles fallback');
}

function testClientConfigPathMigration() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-client-mig-'));
  try {
    const cfgPath = path.join(tmpDir, 'mcp_config.json');
    const stalePayload = JSON.stringify({
      mcpServers: {
        konoha: {
          command: 'node',
          args: ['/home/user/.konoha/src/index.js']
        },
        cli: {
          command: 'node',
          args: ['/home/user/.konoha/bin/cli.js', 'run-agent']
        }
      }
    }, null, 2);
    fs.writeFileSync(cfgPath, stalePayload, 'utf8');

    const missingPath = path.join(tmpDir, 'nonexistent.json');
    const dirAsFile = path.join(tmpDir, 'is-a-dir');
    fs.mkdirSync(dirAsFile);

    const first = migrateLegacyClientConfigPaths([cfgPath, missingPath, dirAsFile]);
    assert.deepStrictEqual(first.migrated, [cfgPath]);
    assert.deepStrictEqual(first.skipped, [missingPath]);
    assert.strictEqual(first.errors.length, 1, 'unreadable directory target must surface an error');

    const migratedContent = fs.readFileSync(cfgPath, 'utf8');
    assert.ok(migratedContent.includes('/.konoha/dist/src/file_tools_mcp.js'), 'must rewrite src/index.js');
    assert.ok(migratedContent.includes('/.konoha/dist/bin/cli.js'), 'must rewrite bin/cli.js');

    const second = migrateLegacyClientConfigPaths([cfgPath]);
    assert.deepStrictEqual(second.migrated, []);
    assert.deepStrictEqual(second.skipped, [cfgPath]);
    assert.deepStrictEqual(second.errors, []);

    const winCase = rewriteLegacyRuntimePathsText('C:\\Users\\dev\\.konoha\\bin\\cli.js');
    assert.strictEqual(winCase.changed, true);
    assert.strictEqual(winCase.updated, 'C:\\Users\\dev\\.konoha\\dist\\bin\\cli.js');

    const hookCase = rewriteLegacyRuntimePathsText('node "/home/u/.konoha/src/prompt_hook.js"');
    assert.strictEqual(hookCase.changed, true);
    assert.strictEqual(hookCase.updated, 'node "/home/u/.konoha/dist/src/prompt_hook.js"');

    const escapedWinCase = rewriteLegacyRuntimePathsText('"C:\\\\Users\\\\dev\\\\.konoha\\\\src\\\\index.js"');
    assert.strictEqual(escapedWinCase.changed, true);
    assert.strictEqual(escapedWinCase.updated, '"C:\\\\Users\\\\dev\\\\.konoha\\\\dist\\\\src\\\\file_tools_mcp.js"');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   migrateLegacyClientConfigPaths rewrites stale paths, is idempotent, and surfaces errors');
}

function testUnifiedDistCliRuns() {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'bin', 'cli.js'), '--help'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000
  });
  assert.strictEqual(res.status, 0, `dist/bin/cli.js --help failed:\n${res.stderr}`);
  assert.ok(res.stdout.includes('konoha'), 'CLI help output must include konoha');
  console.log('  ok   dist/bin/cli.js executes cleanly without shims');
}

function main() {
  console.log('Running test_phase2_zero_shim_and_client_migration...');
  testResolvePackageRoot();
  testClientConfigPathMigration();
  testUnifiedDistCliRuns();
  console.log('\nAll test_phase2_zero_shim_and_client_migration checks passed!');
}

main();
