#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  assertInsideTemp,
  isStrictlyInsideRoot,
  realpathWithNonexistentTail
} = require('./helpers/temp_path_guard.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(REPO_ROOT, 'apps', 'web', 'playwright.config.ts');

function runConfigChild(
  envOverrides: Record<string, string>,
  assertScript: string
): { status: number | null; stdout: string; stderr: string } {
  const script = `
    (async () => {
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const os = require('node:os');
      const path = require('node:path');
      const { pathToFileURL } = require('node:url');
      const { default: config } = await import(pathToFileURL(${JSON.stringify(CONFIG_PATH)}).href);
      ${assertScript}
    })().catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
  `;
  const res = spawnSync(process.execPath, ['-e', script], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30000,
    env: {
      ...process.env,
      KONOHA_E2E_DB_BOOTSTRAPPED: '1',
      ...envOverrides
    }
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function testHelperBehavior(): void {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-temp-guard-'));
  try {
    const realTmp = path.join(scratch, 'real-tmp');
    const linkTmp = path.join(scratch, 'link-tmp');
    const outsideDir = path.join(scratch, 'outside-dir');
    fs.mkdirSync(realTmp, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.symlinkSync(realTmp, linkTmp, process.platform === 'win32' ? 'junction' : 'dir');

    // (a) Symlinked tmpDir with nonexistent nested target must be ACCEPTED.
    const nestedViaLink = path.join(linkTmp, 'konoha-e2e-web-abc', 'konoha.db');
    assert.doesNotThrow(
      () => assertInsideTemp('symlinked temp db', nestedViaLink, { tmpDir: linkTmp }),
      'target under symlinked tmpDir must be accepted'
    );
    assert.equal(
      realpathWithNonexistentTail(nestedViaLink),
      path.join(fs.realpathSync(realTmp), 'konoha-e2e-web-abc', 'konoha.db'),
      'nonexistent tail must resolve via nearest existing ancestor'
    );

    // (b) Outside-temp path must be REJECTED; `..foo` inside temp must be ACCEPTED.
    const outsideTarget = path.join(outsideDir, 'konoha.db');
    assert.throws(
      () => assertInsideTemp('outside temp', outsideTarget, { tmpDir: realTmp }),
      /must stay inside/,
      'path outside temp must be rejected'
    );
    assert.throws(
      () => assertInsideTemp('temp root itself', realTmp, { tmpDir: realTmp }),
      /must stay inside/,
      'temp root itself must be rejected'
    );
    const dotDotPrefixInside = path.join(realTmp, '..foo', 'konoha.db');
    assert.doesNotThrow(
      () => assertInsideTemp('dotdot-prefixed dir inside temp', dotDotPrefixInside, { tmpDir: realTmp }),
      'directory named "..foo" inside temp must be accepted'
    );
    const dotDotEscape = path.join(realTmp, '..', 'outside-dir', 'konoha.db');
    assert.throws(
      () => assertInsideTemp('parent escape', dotDotEscape, { tmpDir: realTmp }),
      /must stay inside/,
      'parent traversal out of temp must be rejected'
    );

    // Cross-platform win32 case-insensitivity and drive checks.
    assert.equal(
      isStrictlyInsideRoot(
        'C:\\Users\\Runner\\AppData\\Local\\Temp',
        'c:\\users\\runner\\appdata\\local\\temp\\konoha-e2e\\konoha.db',
        'win32'
      ),
      true,
      'win32 check must be case-insensitive'
    );
    assert.equal(
      isStrictlyInsideRoot('C:\\Temp', 'C:\\Temp\\..foo\\konoha.db', 'win32'),
      true,
      'win32 check must accept "..foo" inside temp'
    );
    assert.equal(
      isStrictlyInsideRoot('C:\\Temp', 'D:\\Temp\\konoha.db', 'win32'),
      false,
      'win32 check must reject different drive'
    );
    assert.equal(
      isStrictlyInsideRoot('C:\\Temp', 'C:\\Temp\\..\\other\\konoha.db', 'win32'),
      false,
      'win32 check must reject parent traversal'
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function testPlaywrightConfigWithSymlinkTmpdir(): void {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-pw-symlink-'));
  try {
    const realTmp = path.join(scratch, 'real-tmp');
    const linkTmp = path.join(scratch, 'link-tmp');
    fs.mkdirSync(realTmp, { recursive: true });
    fs.symlinkSync(realTmp, linkTmp, process.platform === 'win32' ? 'junction' : 'dir');

    const res = runConfigChild(
      { TMPDIR: linkTmp, TEMP: linkTmp, TMP: linkTmp },
      `
        assert.ok(process.env.KONOHA_DB_PATH, 'KONOHA_DB_PATH must be set');
        assert.match(process.env.KONOHA_DB_PATH, /konoha-e2e-web-/);
        assert.equal(config.webServer.reuseExistingServer, false);
      `
    );
    assert.equal(
      res.status,
      0,
      `Playwright config failed when TMPDIR is a symlink:\nstderr: ${res.stderr}\nstdout: ${res.stdout}`
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function testPlaywrightConfigOverwritesInheritedRealPaths(): void {
  const fakeRealRoot = path.join(REPO_ROOT, '.fake-real-konoha-never-use');
  const fakeDb = path.join(fakeRealRoot, 'konoha.db');
  const fakeAgents = path.join(fakeRealRoot, 'live-agents');
  const fakeAuth = path.join(fakeRealRoot, 'auth.json');

  const res = runConfigChild(
    {
      KONOHA_DB_PATH: fakeDb,
      KONOHA_LIVE_AGENTS_DIR: fakeAgents,
      KONOHA_AUTH_FILE: fakeAuth
    },
    `
      const fakeRoot = ${JSON.stringify(fakeRealRoot)};
      assert.notEqual(process.env.KONOHA_DB_PATH, path.join(fakeRoot, 'konoha.db'));
      assert.notEqual(process.env.KONOHA_LIVE_AGENTS_DIR, path.join(fakeRoot, 'live-agents'));
      assert.notEqual(process.env.KONOHA_AUTH_FILE, path.join(fakeRoot, 'auth.json'));
      assert.equal(config.webServer.env.KONOHA_DB_PATH, process.env.KONOHA_DB_PATH);
      assert.equal(config.webServer.env.KONOHA_LIVE_AGENTS_DIR, process.env.KONOHA_LIVE_AGENTS_DIR);
      assert.equal(config.webServer.env.KONOHA_AUTH_FILE, process.env.KONOHA_AUTH_FILE);
      assert.match(process.env.KONOHA_DB_PATH, /konoha-e2e-web-/);
      assert.equal(fs.existsSync(fakeRoot), false, 'fake real path must never be created');
    `
  );
  assert.equal(
    res.status,
    0,
    `Playwright config failed to overwrite inherited real paths:\nstderr: ${res.stderr}\nstdout: ${res.stdout}`
  );
}

testHelperBehavior();
testPlaywrightConfigWithSymlinkTmpdir();
testPlaywrightConfigOverwritesInheritedRealPaths();
console.log('[PASS] test_playwright_temp_guard');
