'use strict';

/**
 * Verifies the v2.2.26 zero-symlink runtime layout invariant:
 * - deploy_installer no longer exports ensureMirroredRootFileLinks / ensureMirroredSubdirLinks.
 * - syncRuntimeSubdirectories replaces a legacy `~/.konoha/dist/src -> ../src` symlink
 *   with a real directory so v2.2.25 -> v2.2.26 upgrades never fail with ENOENT.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const installer = require(path.join(ROOT, 'dist', 'src', 'deploy_installer.js'));

assert.equal(typeof installer.ensureMirroredRootFileLinks, 'undefined', 'ensureMirroredRootFileLinks must be removed');
assert.equal(typeof installer.ensureMirroredSubdirLinks, 'undefined', 'ensureMirroredSubdirLinks must be removed');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-no-symlink-layout-'));
try {
  const fakeHome = path.join(tmp, 'konoha');
  const legacySrc = path.join(fakeHome, 'src');
  const distDir = path.join(fakeHome, 'dist');
  fs.mkdirSync(legacySrc, { recursive: true });
  fs.mkdirSync(distDir, { recursive: true });

  // Simulate v2.2.25's ~/.konoha/dist/src -> ../src symlink
  try {
    fs.symlinkSync('../src', path.join(distDir, 'src'), 'junction');
  } catch {
    // If symlinks are unavailable on unprivileged Windows, continue testing directory sync
  }

  installer.syncRuntimeSubdirectories(path.join(ROOT, 'src'), fakeHome);

  const distSrcStat = fs.lstatSync(path.join(distDir, 'src'));
  assert.equal(distSrcStat.isSymbolicLink(), false, '~/.konoha/dist/src must be a real directory, not a symlink');
  assert.equal(distSrcStat.isDirectory(), true, '~/.konoha/dist/src must be a directory');
  assert.equal(fs.existsSync(path.join(distDir, 'src', 'file_tools_mcp.js')), true);

  console.log('[PASS] test_mirror_file_junction_safety (zero-symlink dist/src layout verified)');
} finally {
  rmSyncWithRetry(tmp, { recursive: true, force: true });
}
