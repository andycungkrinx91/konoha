#!/usr/bin/env node
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

console.log('Running test_token_hygiene_and_platform.js...');

const { findFilesClean } = require('../dist/src/file_tools/find_files_clean');
const { readFileHead } = require('../dist/src/file_tools/read_file_head');
const { readFileRange } = require('../dist/src/file_tools/read_file_range');
const common = require('../dist/src/file_tools/common');
const router = require('../dist/src/file_tools_router');
const contract = require('../dist/src/agent_contract');

// Verify findFilesClean bounds results and respects limit
const repoDir = path.resolve(__dirname, '..');
const boundedRes = findFilesClean({ dir: repoDir, pattern: '*.ts', limit: 5 });
assert.strictEqual(boundedRes.files.length, 5, 'findFilesClean should return exactly 5 files when limit=5');
assert.strictEqual(boundedRes.truncated, true, 'findFilesClean should mark truncated: true when limit reached');
assert.strictEqual(boundedRes.limit, 5, 'findFilesClean should return limit: 5');

// Verify findFilesClean through router with aliases
const routerFind = router.dispatchTool('find_files_clean', { root_dir: repoDir, pattern: '*.ts', max_results: 3 });
assert.ok(!routerFind.isError, 'router find_files_clean should not error');
const parsedFind = JSON.parse(routerFind.text);
assert.strictEqual(parsedFind.files.length, 3, 'router should normalize max_results and root_dir');
assert.strictEqual(parsedFind.truncated, true, 'should be truncated');

// Verify read_file_head and read_file_range truncate excessively long lines to prevent token blowups
const tmpDir = path.join(os.tmpdir(), 'konoha-token-test-' + Date.now());
fs.mkdirSync(tmpDir, { recursive: true });
const longLineFile = path.join(tmpDir, 'longline.txt');
const hugeLine = 'A'.repeat(10000);
fs.writeFileSync(longLineFile, `Line 1: short\nLine 2: ${hugeLine}\nLine 3: short\n`, 'utf8');

// Note: to test reading outside workspace without error, set router workspace root to tmpDir
const oldWs = router.getWorkspaceRoot();
router.setWorkspaceRoot(tmpDir);

try {
  const headRes = readFileHead({ path: longLineFile, max_lines: 3, workspace: tmpDir });
  assert.ok(headRes.text.includes('[line truncated from 10008 chars]'), 'readFileHead should truncate lines > 1000 chars');

  const rangeRes = readFileRange({ path: longLineFile, start_line: 2, end_line: 2, workspace: tmpDir });
  assert.ok(rangeRes.text.includes('[line truncated from 10008 chars]'), 'readFileRange should truncate lines > 1000 chars');

  // Verify MAX_SPAN = 250 enforcement on readFileRange
  assert.throws(() => {
    readFileRange({ path: longLineFile, start_line: 1, end_line: 300, workspace: tmpDir });
  }, /requested span is 300 lines \(max 250\)/, 'readFileRange must enforce MAX_SPAN = 250');

  // Verify MAX_LINES = 150 enforcement on readFileHead
  assert.throws(() => {
    readFileHead({ path: longLineFile, max_lines: 200, workspace: tmpDir });
  }, /exceeds cap 150/, 'readFileHead must enforce MAX_LINES = 150');

  // Verify KONOHA_TIGHT_BOUNDED=1 caps token_efficient_grep matches at 15 (Track 3)
  fs.writeFileSync(path.join(tmpDir, 'tight_bounds.txt'), Array.from({ length: 40 }, (_, i) => `needle ${i}`).join('\n'));
  const matchCount = (text: string): number => text.split('\n').filter((line) => line.includes('tight_bounds.txt')).length;
  const defaultGrep = router.dispatchTool('token_efficient_grep', { pattern: 'needle', dir: tmpDir });
  process.env.KONOHA_TIGHT_BOUNDED = '1';
  const tightGrep = router.dispatchTool('token_efficient_grep', { pattern: 'needle', dir: tmpDir });
  delete process.env.KONOHA_TIGHT_BOUNDED;
  assert.strictEqual(matchCount(defaultGrep.text), 20, 'default token_efficient_grep must return 20 matches');
  assert.strictEqual(matchCount(tightGrep.text), 15, 'KONOHA_TIGHT_BOUNDED=1 must cap token_efficient_grep at 15 matches');

  // Verify .pi is in allowed paths in common.js
  const piFile = path.join(os.homedir(), '.pi', 'agent', 'test.txt');
  let allowed = false;
  try {
    common.assertWithinAllowed(piFile, repoDir);
    allowed = true;
  } catch (_) {
    allowed = false;
  }
  assert.strictEqual(allowed, true, '~/.pi paths must be allowed in common.assertWithinAllowed');

  // Verify full contract includes token hygiene rule across all clients
  for (const client of ['antigravity', 'cursor', 'claude', 'opencode', 'commandcode', 'codex', 'pi']) {
    const text = contract.getClientContract(client);
    assert.ok(text.includes('Review token hygiene & strict changed-files scoping'), `Client ${client} contract must include token hygiene`);
  }

  // Verify Rule 56 (Token Savings Flow Logic Preservation Invariant) in contract & skills
  const fullContract = contract.getClientContract('generic');
  assert.ok(/token savings flow logic/i.test(fullContract), 'agent contract must contain Token Savings Flow Logic invariant');
  const readImpl = (...segs) => {
    const jsPath = path.join(repoDir, ...segs);
    const tsPath = jsPath.replace(/\.js$/, '.ts');
    return fs.readFileSync(fs.existsSync(tsPath) ? tsPath : jsPath, 'utf8');
  };
  const agentManagerSrc = readImpl('src', 'agent_manager.js') +
    readImpl('src', 'agent_deployer.js');
  assert.ok(agentManagerSrc.includes('getCliVersion'), 'agent_manager.js must define getCliVersion');
  assert.ok(agentManagerSrc.includes('${cliVer}:${st.mtimeMs}:${st.size}'), 'deploy fingerprint must incorporate CLI version');

  const cursorManagerSrc = readImpl('src', 'cursor_manager.js');
  assert.ok(cursorManagerSrc.includes('generateCursorRule'), 'cursor_manager.js must export generateCursorRule');

  // The token-savings invariant is maintainer guidance: it lives in the repo-only
  // maintenance skill, not in the runtime skill a client session pays for.
  const maintenanceSrc = fs.readFileSync(path.join(repoDir, '.agents', 'dev-skills', 'konoha-maintenance', 'references', 'invariants.md'), 'utf8');
  assert.ok(maintenanceSrc.includes('Token Savings Flow Logic Preservation Invariant'), 'konoha-maintenance invariants must define the token savings invariant');

  // Verify CLI fresh install, reinstall & upgrade guarantees
  const cliSrc = readImpl('apps', 'cli', 'src', 'cli.js') +
    readImpl('bin', 'cli.js') +
    readImpl('bin', 'lib', 'runtime.js') +
    readImpl('bin', 'lib', 'runtime_lifecycle.js') +
    readImpl('bin', 'commands', 'doctor.js') +
    readImpl('bin', 'commands', 'doctor_runtime.js');
  assert.ok(cliSrc.includes("checkAndRepairFile('tools_savings_logger.js'"), 'cmdDoctor must check and repair tools_savings_logger.js');
  assert.ok(cliSrc.includes("case 'reinstall':"), 'CLI must support reinstall command alias');
  assert.ok(cliSrc.includes("case 'init':"), 'CLI must support init command');
  assert.ok(cliSrc.includes('force: force || versionChanged'), 'ensureAutoSetup must force redeploy on version change');
  assert.ok(cliSrc.includes('syncTemplateSkills()'), 'ensureAutoSetup must sync template skills');
} finally {
  router.setWorkspaceRoot(oldWs);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
}

console.log('✓ All token hygiene and platform edge-case tests passed!\n');
