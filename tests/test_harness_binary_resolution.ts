#!/usr/bin/env node
'use strict';

/**
 * Harness binary resolution across the PATH-mutation boundary.
 *
 * `ensureUserBinInPath()` rewrites process.env.PATH at import and remembers the
 * pre-ensure value; `getCallerPathEnv()` hands that pre-ensure snapshot back to
 * callers. Searching it means the capability gate looks at a PATH the child will
 * never inherit, so a binary sitting in ~/.local/bin reads as "not installed"
 * while the real spawn resolves it fine. Every check below fails on that code.
 */

// DB isolation: keep workflow state inside this suite's temp directories.
require('./helpers/isolate_db.ts');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const USER_BIN_RELATIVE = path.join('.local', 'bin');
const ALL_CLIENTS = ['antigravity', 'cursor', 'claude', 'opencode', 'commandcode', 'codex', 'pi', 'omp'];

const {
  HARNESS_BINARIES,
  findExecutableOnPath,
  resolveHarnessBinary
} = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'subagent_spawner_harness'));
const { validateSpawnCapability } = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'subagent_spawner'));
const { getCallerPathEnv } = require('@konoha/kernel');
const { executeNode } = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'execute'));
const { saveWorkflowStatus, loadWorkflowStatus } = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'workflow_common'));

/**
 * HOME and USERPROFILE are always written together: a child on Windows reads
 * USERPROFILE, and a HOME-only override makes the harness resolve a different
 * home than the test believes it set. Async-aware, because a sync restore would
 * put the real PATH back before an awaited body ever ran.
 */
async function withHomeAndPath(home, pathEnv, fn) {
  const saved = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    PATH: process.env.PATH,
    APPDATA: process.env.APPDATA,
    LOCALAPPDATA: process.env.LOCALAPPDATA
  };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.PATH = pathEnv;
  if (process.platform === 'win32') {
    process.env.APPDATA = path.join(home, 'AppData', 'Roaming');
    process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function assertDirsAbsentFromCallerPath(dirs) {
  const callerDirs = getCallerPathEnv().split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    assert.equal(
      callerDirs.includes(dir),
      false,
      `getCallerPathEnv() must not contain ${dir}; the fixture only proves anything if the pre-ensure snapshot lacks it`
    );
  }
}

/**
 * Compare two paths for "same file". Windows is case-insensitive and the resolver
 * returns the extension exactly as PATHEXT spells it (`.CMD`), while writeFakeCli()
 * creates `.cmd`; a strict string compare then fails on the same file. POSIX keeps
 * strict equality, so a genuinely different directory or name still fails there.
 */
function assertSamePath(actual, expected, message) {
  assert.ok(typeof actual === 'string' && actual, `${message} (got ${JSON.stringify(actual)})`);
  if (process.platform === 'win32') {
    assert.equal(
      path.resolve(actual).toLowerCase(),
      path.resolve(expected).toLowerCase(),
      `${message} (case-insensitive: ${actual} vs ${expected})`
    );
    return;
  }
  assert.equal(path.resolve(actual), path.resolve(expected), message);
}

/**
 * Prove a resolved executable really lives in `dir`: the file exists, and its
 * directory and name match. Used instead of a raw string compare so the PATHEXT
 * casing cannot fail it while a wrong directory or binary still does.
 */
function assertExecutableInDir(executablePath, dir, bin, message) {
  assert.ok(typeof executablePath === 'string' && executablePath, `${message} (no path resolved)`);
  assert.equal(fs.existsSync(executablePath), true, `${message}: resolved path must exist (${executablePath})`);
  assertSamePath(path.dirname(executablePath), dir, `${message}: must resolve from ${dir}`);
  const stem = path.basename(executablePath, path.extname(executablePath));
  assert.equal(
    process.platform === 'win32' ? stem.toLowerCase() : stem,
    process.platform === 'win32' ? bin.toLowerCase() : bin,
    `${message}: must resolve the ${bin} binary, not another one (${executablePath})`
  );
}

async function checkUserBinDirResolution(tmpRoot) {
  // A temp "home" makes ~/.local/bin a well-known user bin dir without writing to
  // the operator's real one, and keeps the absolute fallback list honest.
  const fakeHome = path.join(tmpRoot, 'home');
  const userBinDir = path.join(fakeHome, USER_BIN_RELATIVE);
  fs.mkdirSync(userBinDir, { recursive: true });
  for (const client of ALL_CLIENTS) {
    writeFakeCli(userBinDir, HARNESS_BINARIES[client], { exitCode: 0 });
  }
  // Carries no harness binary at all, so a hit can only come from the fallback.
  const barrenBinDir = path.join(tmpRoot, 'barren-bin');
  fs.mkdirSync(barrenBinDir, { recursive: true });

  await withHomeAndPath(fakeHome, barrenBinDir, async () => {
    assertDirsAbsentFromCallerPath([userBinDir, fakeHome]);
    for (const client of ALL_CLIENTS) {
      const resolved = resolveHarnessBinary(client);
      assert.ok(resolved, `${client} must resolve to a descriptor`);
      assert.ok(
        resolved.executablePath,
        `${client} must resolve ${HARNESS_BINARIES[client]} from ${userBinDir} even though the pre-ensure PATH lacks it`
      );
      assertExecutableInDir(
        resolved.executablePath,
        userBinDir,
        HARNESS_BINARIES[client],
        `${client} must resolve from the user bin dir, not some other copy`
      );
    }
  });
  console.log(`  ✓ (a) ${ALL_CLIENTS.length} clients resolve from a user bin dir absent from getCallerPathEnv()`);
}

async function checkMissingBinarySurfaces(tmpRoot) {
  const emptyHome = path.join(tmpRoot, 'empty-home');
  fs.mkdirSync(emptyHome, { recursive: true });
  const barrenBinDir = path.join(tmpRoot, 'barren-missing-bin');
  fs.mkdirSync(barrenBinDir, { recursive: true });

  const taskDir = path.join(tmpRoot, 'exec_missing_claude');
  fs.mkdirSync(taskDir, { recursive: true });
  saveWorkflowStatus(taskDir, {
    task_id: 't_missing',
    client: 'claude',
    project_path: REPO_ROOT,
    phase: 'execute',
    tasks: [{ id: 'slice_missing', agent: 'genin', task: 'Inspect module read-only', status: 'pending' }],
    completed_dispatches: []
  });

  const savedAutoSpawn = process.env.KONOHA_AUTO_SPAWN;
  const savedDisable = process.env.KONOHA_DISABLE_AUTO_SPAWN;
  process.env.KONOHA_AUTO_SPAWN = '1';
  delete process.env.KONOHA_DISABLE_AUTO_SPAWN;
  try {
    await withHomeAndPath(emptyHome, barrenBinDir, async () => {
      // Guard first: if a real binary ever resolves here, the assertions below
      // would spawn a live model turn, so refuse before reaching executeNode.
      assert.equal(resolveHarnessBinary('claude').executablePath, null, 'no claude anywhere: resolution must fail closed');
      assert.equal(findExecutableOnPath('claude'), null, 'findExecutableOnPath must agree with resolveHarnessBinary');

      const execRes = await executeNode({ taskDir, projectPath: REPO_ROOT, client: 'claude' }, {});
      const task = execRes.status.tasks[0];
      assert.ok(task, 'the slice must still be recorded');

      assert.notEqual(
        task.spawn_state,
        'directive_only',
        'a missing harness binary must not be reported as a plain directive hand-off'
      );
      assert.equal(task.spawn_state, 'failed');
      assert.equal(task.error_code, 'HARNESS_BINARY_NOT_FOUND');
      assert.equal(task.result.child_execution_verified, false);
      assert.ok(
        String(task.result.summary).includes('not installed'),
        `summary must carry the reason, got: ${task.result.summary}`
      );
      const spawnError = task.result.spawn_error;
      assert.equal(spawnError?.error_code, 'HARNESS_BINARY_NOT_FOUND', 'spawn_error must carry the error code');
      assert.ok(String(spawnError?.error || '').includes('not installed'), 'spawn_error must carry a reason');

      const pendingEntry = (execRes.status.spawn_pending || []).find((s) => s.task_id === 'slice_missing');
      assert.ok(pendingEntry, 'the slice must still be visible as pending');
      assert.equal(pendingEntry.error_code, 'HARNESS_BINARY_NOT_FOUND', 'spawn_pending must surface the error code');

      // Declaring a spawn is not delivering one: nothing ran, nothing is verified.
      const persisted = loadWorkflowStatus(taskDir).tasks.find((t) => t.id === 'slice_missing');
      assert.equal(persisted.status, 'spawn_pending');
      assert.equal(persisted.spawn_state, 'failed');
    });
  } finally {
    if (savedAutoSpawn === undefined) delete process.env.KONOHA_AUTO_SPAWN;
    else process.env.KONOHA_AUTO_SPAWN = savedAutoSpawn;
    if (savedDisable === undefined) delete process.env.KONOHA_DISABLE_AUTO_SPAWN;
    else process.env.KONOHA_DISABLE_AUTO_SPAWN = savedDisable;
  }
  console.log('  ✓ (b) missing binary reported as HARNESS_BINARY_NOT_FOUND, never a successful directive');
}

async function checkExplicitPathEnvOverride(tmpRoot) {
  const fakeHome = path.join(tmpRoot, 'home');
  const userBinDir = path.join(fakeHome, USER_BIN_RELATIVE);
  fs.mkdirSync(userBinDir, { recursive: true });
  writeFakeCli(userBinDir, 'claude', { exitCode: 0 });
  const explicitDir = path.join(tmpRoot, 'explicit-bin');
  fs.mkdirSync(explicitDir, { recursive: true });
  const explicitClaude = writeFakeCli(explicitDir, 'claude', { exitCode: 0 });
  const emptyDir = path.join(tmpRoot, 'empty-bin');
  fs.mkdirSync(emptyDir, { recursive: true });

  await withHomeAndPath(fakeHome, emptyDir, async () => {
    const explicit = resolveHarnessBinary('claude', explicitDir);
    assert.ok(explicit?.executablePath, 'an explicit pathEnv must still resolve the binary');
    // Succeeding is not enough: it must be the copy in explicit-bin, never the one
    // sitting in the home fallback that the default search would have found.
    assertExecutableInDir(explicit.executablePath, explicitDir, 'claude', 'explicit pathEnv must win');
    assertSamePath(explicit.executablePath, explicitClaude, 'explicit pathEnv must resolve the exact fixture binary');
    assertSamePath(
      findExecutableOnPath('claude', explicitDir),
      explicitClaude,
      'explicit pathEnv must win for findExecutableOnPath'
    );

    // The override is authoritative, not merely additive: naming a dir without
    // the binary must refuse, even though the home fallback does have one.
    assert.equal(
      resolveHarnessBinary('claude', emptyDir).executablePath,
      null,
      'an explicit pathEnv without the binary must fail closed instead of falling back to the user bin dir'
    );
    assert.equal(findExecutableOnPath('claude', emptyDir), null);

    const capability = validateSpawnCapability('claude', { execute: true, pathEnv: explicitDir });
    assert.equal(capability.ok, true, 'existing callers passing pathEnv must be unaffected');
    assert.equal(capability.client, 'claude');
  });
  console.log('  ✓ (c) explicit pathEnv still overrides PATH and the user bin fallbacks');
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-harness-resolve-'));
  try {
    console.log('Running test_harness_binary_resolution...');
    await checkUserBinDirResolution(tmpRoot);
    await checkMissingBinarySurfaces(tmpRoot);
    await checkExplicitPathEnvOverride(tmpRoot);
    console.log('\n✔ test_harness_binary_resolution PASSED\n');
  } finally {
    tryRmSyncWithRetry(tmpRoot, {
      recursive: true,
      force: true,
      maxRetries: 10,
      ignoreRetryablePlatforms: ['win32'],
      label: 'test_harness_binary_resolution'
    });
  }
}

main().catch((err) => {
  console.error('test_harness_binary_resolution FAILED:', err);
  process.exit(1);
});
