'use strict';

/**
 * End-to-end regression test for v2.2.25 -> v2.2.26 clean transition:
 * - shouldRunLegacyUpgradeTransition triggers even when dist/bin/cli.js already exists
 *   alongside legacy ~/.konoha/src/, ~/.konoha/bin/cli.js, or root *.js files.
 * - `konoha clean` migrates legacy ~/.gemini/config/hooks.json to dist/src/ BEFORE
 *   pruning legacy root *.js / src/ / bin/ files.
 * - `doctor_services.inspectPromptHooksStatus` rejects legacy root hook paths and
 *   accepts dist/src/ hook paths.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-v2225-transition-'));

function runInHome(code: string) {
  return spawnSync(process.execPath, ['-e', code], {
    cwd: ROOT,
    env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome, KONOHA_TEST_SANDBOX: '1' },
    encoding: 'utf8',
    timeout: 60000
  });
}

try {
  const konohaDir = path.join(tmpHome, '.konoha');
  const geminiConfigDir = path.join(tmpHome, '.gemini', 'config');
  fs.mkdirSync(path.join(konohaDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(konohaDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(konohaDir, 'dist', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(konohaDir, 'dist', 'src'), { recursive: true });
  fs.mkdirSync(geminiConfigDir, { recursive: true });

  // Simulate v2.2.25 + partial dist/bin/cli.js layout
  fs.writeFileSync(path.join(konohaDir, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.25' }));
  fs.writeFileSync(path.join(konohaDir, 'konoha.db'), 'sqlite-user-data');
  fs.writeFileSync(path.join(konohaDir, 'src', 'legacy.js'), '// legacy\n');
  fs.writeFileSync(path.join(konohaDir, 'bin', 'cli.js'), '// legacy cli\n');
  fs.writeFileSync(path.join(konohaDir, 'dist', 'bin', 'cli.js'), '// new cli\n');
  fs.writeFileSync(path.join(konohaDir, 'server.js'), '// legacy root server\n');
  fs.writeFileSync(path.join(konohaDir, 'antigravity_tool_sanitize_hook.js'), '// legacy hook\n');

  const hooksPath = path.join(geminiConfigDir, 'hooks.json');
  fs.writeFileSync(hooksPath, JSON.stringify({
    'konoha-prompt-hook': {
      PreInvocation: [
        { type: 'command', command: `"${process.execPath}" "${path.join(konohaDir, 'antigravity_subagent_hook.js')}"` },
        { type: 'command', command: `"${process.execPath}" "${path.join(konohaDir, 'prompt_hook.js')}"` }
      ]
    },
    'konoha-tool-sanitize': {
      PreToolUse: [{
        matcher: 'read_file|run_command',
        hooks: [{ type: 'command', command: `"${process.execPath}" "${path.join(konohaDir, 'antigravity_tool_sanitize_hook.js')}"`, timeout: 10 }]
      }]
    }
  }, null, 2));

  // Transition must still trigger even when dist/bin/cli.js is already present alongside legacy files
  const checkRes = runInHome(`
    const uv = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'))});
    const ds = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'commands', 'doctor_services.js'))});
    console.log(JSON.stringify({
      shouldTransition: uv.shouldRunLegacyUpgradeTransition('status', false),
      shouldSkipUpgrade: uv.shouldRunLegacyUpgradeTransition('upgrade', false),
      hookStatusBefore: ds.inspectPromptHooksStatus()
    }));
  `);
  assert.equal(checkRes.status, 0, `check failed:\n${checkRes.stderr}\n${checkRes.stdout}`);
  const before = JSON.parse(checkRes.stdout.trim());
  assert.equal(before.shouldTransition, true, 'legacy flat layout alongside dist/bin/cli.js must still trigger transition');
  assert.equal(before.shouldSkipUpgrade, false, 'upgrade command must skip pre-command transition so recovery can run');
  assert.equal(before.hookStatusBefore.promptOk, false, 'legacy root prompt/subagent hook paths must not pass doctor check');
  assert.equal(before.hookStatusBefore.sanitizeOk, false, 'legacy root sanitize hook path must not pass doctor check');

  // Running `konoha clean --no-vacuum` must migrate hooks.json BEFORE pruning legacy root files
  const cleanRes = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'bin', 'cli.js'), 'clean', '--no-vacuum'], {
    cwd: ROOT,
    env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome, KONOHA_TEST_SANDBOX: '1' },
    encoding: 'utf8',
    timeout: 60000
  });
  assert.equal(cleanRes.status, 0, `clean failed:\n${cleanRes.stderr}\n${cleanRes.stdout}`);

  const hooksAfter = fs.readFileSync(hooksPath, 'utf8');
  assert.match(hooksAfter, /dist(?:\\\\|\\|\/)src(?:\\\\|\\|\/)antigravity_tool_sanitize_hook\.js/, `hooks.json sanitize hook must be migrated to dist/src/, got:\n${hooksAfter}`);
  assert.match(hooksAfter, /dist(?:\\\\|\\|\/)src(?:\\\\|\\|\/)prompt_hook\.js/, `hooks.json prompt hook must be migrated to dist/src/, got:\n${hooksAfter}`);
  assert.match(hooksAfter, /dist(?:\\\\|\\|\/)src(?:\\\\|\\|\/)antigravity_subagent_hook\.js/, `hooks.json subagent hook must be migrated to dist/src/, got:\n${hooksAfter}`);
  const parsedHooksAfter = JSON.parse(hooksAfter) as {
    'konoha-prompt-hook'?: { PreInvocation?: Array<{ command?: string }> };
    'konoha-tool-sanitize'?: { PreToolUse?: Array<{ hooks?: Array<{ command?: string }> }> };
  };
  const promptCommands = (parsedHooksAfter['konoha-prompt-hook']?.PreInvocation || []).map((h) => h.command || '');
  assert.ok(promptCommands.some((c) => /[\\/]dist[\\/]src[\\/]antigravity_subagent_hook\.js/.test(c)));
  assert.ok(promptCommands.some((c) => /[\\/]dist[\\/]src[\\/]prompt_hook\.js/.test(c)));
  const sanitizeCommands = (parsedHooksAfter['konoha-tool-sanitize']?.PreToolUse || []).flatMap((e) => (e.hooks || []).map((h) => h.command || ''));
  assert.ok(sanitizeCommands.some((c) => /[\\/]dist[\\/]src[\\/]antigravity_tool_sanitize_hook\.js/.test(c)));
  assert.equal(fs.existsSync(path.join(konohaDir, 'src')), false, 'legacy src/ must be removed');
  assert.equal(fs.existsSync(path.join(konohaDir, 'bin')), false, 'legacy bin/ must be removed');
  assert.equal(fs.existsSync(path.join(konohaDir, 'server.js')), false, 'legacy root server.js must be removed');
  assert.equal(fs.readFileSync(path.join(konohaDir, 'konoha.db'), 'utf8'), 'sqlite-user-data', 'user DB must remain untouched');

  // After clean, doctor_services accepts dist/src/ hooks and transition no longer triggers
  const afterRes = runInHome(`
    const uv = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'))});
    const ds = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'commands', 'doctor_services.js'))});
    console.log(JSON.stringify({
      shouldTransition: uv.shouldRunLegacyUpgradeTransition('status', false),
      hookStatusAfter: ds.inspectPromptHooksStatus()
    }));
  `);
  assert.equal(afterRes.status, 0, `after check failed:\n${afterRes.stderr}\n${afterRes.stdout}`);
  const after = JSON.parse(afterRes.stdout.trim());
  assert.equal(after.shouldTransition, false, 'clean dist/ layout must not re-trigger legacy transition');
  assert.equal(after.hookStatusAfter.promptOk, true, 'dist/src/ prompt/subagent hooks must pass doctor check');
  assert.equal(after.hookStatusAfter.sanitizeOk, true, 'dist/src/ sanitize hook must pass doctor check');

  console.log('[PASS] test_v2_2_25_to_2_2_26_clean_transition');
} finally {
  rmSyncWithRetry(tmpHome, { recursive: true, force: true });
}
