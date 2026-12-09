#!/usr/bin/env node
'use strict';

/**
 * Issue #50 — client-harness PATH resolution across the PATH-mutation boundary.
 *
 * `resolveEffectivePathEnv()` used to build its search list from
 * `getCallerPathEnv()` (the PRE-ensure PATH snapshot) plus four hand-picked dirs,
 * so a harness installed in ~/.local/share/pnpm, ~/.cargo/bin, /usr/local/bin or
 * /opt/homebrew/bin was reported missing even though the child would inherit it.
 * Every check below fails on that code.
 *
 * NOTE ON CASE: on Windows the extension comes back exactly as PATHEXT spells it
 * (uppercase `.CMD`/`.EXE`) while writeFakeCli() writes lowercase `.cmd`. Windows
 * paths are case-insensitive, so comparing those strings strictly is a bug — that
 * exact mistake failed CI once already. All path comparisons here go through
 * `assertSamePath`, which is case-insensitive on Windows only.
 */

// DB isolation: keep any workflow state inside this suite's temp directories.
require('./helpers/isolate_db.ts');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const REPO_ROOT = path.resolve(__dirname, '..');

const {
  resolveEffectivePathEnv,
  resolveClientHarnessExecutable
} = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'three_asset', 'client_agent_targets'));
const { userBinDirs, getCallerPathEnv } = require('@konoha/kernel');

const IS_WIN = process.platform === 'win32';

/** Windows-only dirs the kernel list must carry, as suffixes under a temp HOME. */
const WINDOWS_DIR_SUFFIXES = [
  ['.cargo', 'bin'],
  ['.bun', 'bin'],
  ['.opencode', 'bin'],
  ['.local', 'bin']
];
/** POSIX-only dirs the kernel list must carry, relative to HOME. */
const POSIX_HOME_DIRS = [
  ['.local', 'bin'],
  ['.local', 'share', 'pnpm'],
  ['.opencode', 'bin'],
  ['.bun', 'bin'],
  ['.cargo', 'bin']
];

function splitPath(value) {
  return String(value || '').split(path.delimiter).filter(Boolean);
}

/** Same-file comparison: case-insensitive on Windows, strict elsewhere. */
function assertSamePath(actual, expected, message) {
  assert.ok(typeof actual === 'string' && actual, `${message} (got ${JSON.stringify(actual)})`);
  if (IS_WIN) {
    assert.equal(
      path.resolve(actual).toLowerCase(),
      path.resolve(expected).toLowerCase(),
      `${message} (case-insensitive: ${actual} vs ${expected})`
    );
    return;
  }
  assert.equal(path.resolve(actual), path.resolve(expected), message);
}

function assertContainsPath(entries, expected, message) {
  const hit = entries.some((entry) => (
    IS_WIN
      ? path.resolve(entry).toLowerCase() === path.resolve(expected).toLowerCase()
      : path.resolve(entry) === path.resolve(expected)
  ));
  assert.equal(hit, true, `${message} (missing ${expected} in ${JSON.stringify(entries)})`);
}

/** HOME and USERPROFILE always together; async-aware so a restore cannot race. */
async function withHome(home, pathEnv, fn) {
  const saved = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    PATH: process.env.PATH,
    APPDATA: process.env.APPDATA,
    LOCALAPPDATA: process.env.LOCALAPPDATA
  };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  if (pathEnv !== undefined) process.env.PATH = pathEnv;
  if (IS_WIN) {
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

async function checkFullUserBinSet(tmpRoot) {
  const fakeHome = path.join(tmpRoot, 'home');
  const barrenBinDir = path.join(tmpRoot, 'barren-bin');
  fs.mkdirSync(barrenBinDir, { recursive: true });

  // Create every home-relative dir the list is expected to include, so the
  // existsSync filter inside resolveEffectivePathEnv cannot hide a missing entry.
  for (const segments of (IS_WIN ? WINDOWS_DIR_SUFFIXES : POSIX_HOME_DIRS)) {
    fs.mkdirSync(path.join(fakeHome, ...segments), { recursive: true });
  }
  if (IS_WIN) {
    fs.mkdirSync(path.join(fakeHome, 'AppData', 'Roaming', 'npm'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, 'AppData', 'Local', 'pnpm'), { recursive: true });
  }

  await withHome(fakeHome, barrenBinDir, async () => {
    const effective = splitPath(resolveEffectivePathEnv());
    assertContainsPath(effective, barrenBinDir, 'the post-ensure PATH must be the base');

    // The old code returned the pre-ensure snapshot; make sure it is not what we see.
    const callerPath = splitPath(getCallerPathEnv());
    if (callerPath.join(path.delimiter) !== process.env.PATH) {
      assert.notEqual(
        effective.join(path.delimiter),
        callerPath.join(path.delimiter),
        'resolveEffectivePathEnv() must not return getCallerPathEnv() verbatim'
      );
    }

    const expected = IS_WIN
      ? [
          path.join(fakeHome, 'AppData', 'Roaming', 'npm'),
          path.join(fakeHome, 'AppData', 'Local', 'pnpm'),
          ...WINDOWS_DIR_SUFFIXES.map((segments) => path.join(fakeHome, ...segments))
        ]
      : [
          ...POSIX_HOME_DIRS.map((segments) => path.join(fakeHome, ...segments)),
          '/usr/local/bin',
          '/opt/homebrew/bin'
        ];

    // The shared list defines the full set unconditionally: a dir this host lacks
    // (e.g. /opt/homebrew/bin off macOS) must still be listed, or the resolver
    // would never look there on the machine that does have it.
    const kernelDirs = userBinDirs();
    for (const dir of expected) {
      assertContainsPath(kernelDirs, dir, `userBinDirs() must list ${dir}`);
    }

    // The effective search path then carries every listed dir that actually
    // exists; the existsSync filter is what keeps dead entries out of PATH.
    for (const dir of expected) {
      if (!fs.existsSync(dir)) {
        assert.equal(
          effective.some((entry) => path.resolve(entry) === path.resolve(dir)),
          false,
          `${dir} does not exist on this host and must not be injected into the search path`
        );
        continue;
      }
      assertContainsPath(effective, dir, `resolveEffectivePathEnv() must include ${dir}`);
    }

    // The four dirs the pre-fix list already had must still be there.
    for (const segments of [['.local', 'bin'], ['.opencode', 'bin'], ['.bun', 'bin']]) {
      assertContainsPath(effective, path.join(fakeHome, ...segments), 'previously supported dir must remain');
    }
  });
  console.log(`  ✓ (a) full user-bin set present (${IS_WIN ? 'windows' : 'posix'} layout), base is post-ensure PATH`);
}

async function checkHarnessResolvesFromUserBinDir(tmpRoot) {
  const fakeHome = path.join(tmpRoot, 'home');
  const barrenBinDir = path.join(tmpRoot, 'barren-bin');
  fs.mkdirSync(barrenBinDir, { recursive: true });

  // Drop the harness ONLY into a dir the pre-fix list never searched.
  const targetDir = IS_WIN
    ? path.join(fakeHome, 'AppData', 'Roaming', 'npm')
    : path.join(fakeHome, '.cargo', 'bin');
  fs.mkdirSync(targetDir, { recursive: true });
  const fakeClaude = writeFakeCli(targetDir, 'claude', { exitCode: 0 });

  await withHome(fakeHome, barrenBinDir, async () => {
    const resolved = resolveClientHarnessExecutable('claude');
    assert.ok(resolved, 'a harness in a user bin dir must resolve through resolveClientHarnessExecutable()');
    assert.equal(resolved.client, 'claude');
    assert.equal(
      fs.existsSync(resolved.executablePath),
      true,
      `resolved executable must exist (${resolved.executablePath})`
    );
    assertSamePath(
      path.dirname(resolved.executablePath),
      targetDir,
      `harness must resolve from ${targetDir}, not from the barren PATH`
    );
    assertSamePath(resolved.executablePath, fakeClaude, 'harness must resolve to the fixture binary');
  });
  console.log('  ✓ (b) harness placed only in a user bin dir resolves (pre-fix list missed this dir)');
}

async function checkExplicitPathEnvOverride(tmpRoot) {
  const fakeHome = path.join(tmpRoot, 'home');
  // The home fallback DOES hold a claude; the explicit dir holds a different one.
  const homeBinDir = IS_WIN
    ? path.join(fakeHome, 'AppData', 'Roaming', 'npm')
    : path.join(fakeHome, '.local', 'bin');
  fs.mkdirSync(homeBinDir, { recursive: true });
  writeFakeCli(homeBinDir, 'claude', { exitCode: 0 });

  const explicitDir = path.join(tmpRoot, 'explicit-bin');
  fs.mkdirSync(explicitDir, { recursive: true });
  const explicitClaude = writeFakeCli(explicitDir, 'claude', { exitCode: 0 });

  const emptyDir = path.join(tmpRoot, 'empty-bin');
  fs.mkdirSync(emptyDir, { recursive: true });

  await withHome(fakeHome, emptyDir, async () => {
    // The override is authoritative, so it is returned verbatim.
    assert.equal(resolveEffectivePathEnv(undefined, explicitDir), explicitDir, 'explicit pathEnv must win verbatim');

    const resolved = resolveClientHarnessExecutable('claude', { pathEnv: explicitDir });
    assert.ok(resolved, 'an explicit pathEnv must still resolve the binary');
    assertSamePath(path.dirname(resolved.executablePath), explicitDir, 'explicit pathEnv must win over the home fallback');
    assertSamePath(resolved.executablePath, explicitClaude, 'explicit pathEnv must resolve the exact fixture binary');

    // Missing from the named dir must refuse, even though home has one.
    assert.equal(
      resolveClientHarnessExecutable('claude', { pathEnv: emptyDir }),
      null,
      'an explicit pathEnv without the binary must fail closed, never fall back to the user bin dir'
    );
    assert.equal(resolveEffectivePathEnv(undefined, emptyDir), emptyDir, 'explicit pathEnv stays verbatim even when empty');
  });
  console.log('  ✓ (c) explicit pathEnv still overrides everything and refuses when absent');
}

async function checkCustomHomeDirIsolation(tmpRoot) {
  const isolatedHome = path.join(tmpRoot, 'isolated-home');
  const isolatedBinDir = path.join(isolatedHome, '.local', 'bin');
  fs.mkdirSync(isolatedBinDir, { recursive: true });
  const isolatedClaude = writeFakeCli(isolatedBinDir, 'claude', { exitCode: 0 });

  // A decoy claude in the real home must never be what an isolated run resolves.
  const hostHome = path.join(tmpRoot, 'host-home');
  const hostBinDir = IS_WIN
    ? path.join(hostHome, 'AppData', 'Roaming', 'npm')
    : path.join(hostHome, '.local', 'bin');
  fs.mkdirSync(hostBinDir, { recursive: true });
  writeFakeCli(hostBinDir, 'claude', { exitCode: 0 });

  await withHome(hostHome, path.dirname(process.execPath), async () => {
    const effective = splitPath(resolveEffectivePathEnv(isolatedHome));
    assertContainsPath(effective, isolatedBinDir, 'a custom homeDir must contribute its own bin dir');
    // The custom-home branch is home-scoped only: the host home must stay out.
    const leaks = effective.filter((dir) => (
      IS_WIN
        ? path.resolve(dir).toLowerCase().startsWith(path.resolve(hostHome).toLowerCase())
        : path.resolve(dir).startsWith(path.resolve(hostHome))
    ));
    assert.deepEqual(leaks, [], 'an isolated homeDir must not leak the host home into the search path');

    const resolved = resolveClientHarnessExecutable('claude', { homeDir: isolatedHome });
    assert.ok(resolved, 'a custom homeDir harness must resolve');
    assertSamePath(resolved.executablePath, isolatedClaude, 'a custom homeDir must resolve its own harness');
  });
  console.log('  ✓ (d) custom homeDir branch stays isolated and keeps working');
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-issue50-path-'));
  try {
    console.log('Running test_client_harness_path_resolution...');
    await checkFullUserBinSet(tmpRoot);
    await checkHarnessResolvesFromUserBinDir(tmpRoot);
    await checkExplicitPathEnvOverride(tmpRoot);
    await checkCustomHomeDirIsolation(tmpRoot);

    // The single source of truth must be the kernel list, not a local copy.
    const kernelDirs = userBinDirs();
    assert.equal(Array.isArray(kernelDirs) && kernelDirs.length > 0, true, 'kernel userBinDirs() must be the shared list');
    console.log(`\n✔ test_client_harness_path_resolution PASSED (${kernelDirs.length} shared user-bin dirs)\n`);
  } finally {
    tryRmSyncWithRetry(tmpRoot, {
      recursive: true,
      force: true,
      maxRetries: 10,
      ignoreRetryablePlatforms: ['win32'],
      label: 'test_client_harness_path_resolution'
    });
  }
}

main().catch((err) => {
  console.error('test_client_harness_path_resolution FAILED:', err);
  process.exit(1);
});
