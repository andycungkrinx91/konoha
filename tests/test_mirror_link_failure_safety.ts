'use strict';

/**
 * Verifies that installing runtime files into ~/.konoha/ works with ZERO
 * symlink calls (even when fs.symlinkSync throws EPERM on unprivileged Windows)
 * and leaves zero .js files or mirror symlinks at ~/.konoha/ root.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-eperm-layout-'));

try {
  const fakeHome = path.join(tmp, 'konoha');
  fs.mkdirSync(fakeHome, { recursive: true });

  const realSymlink = fs.symlinkSync;
  fs.symlinkSync = () => {
    throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' });
  };
  try {
    const installer = require(path.join(ROOT, 'dist', 'src', 'deploy_installer.js'));
    installer.syncRuntimeSubdirectories(path.join(ROOT, 'src'), fakeHome);
  } finally {
    fs.symlinkSync = realSymlink;
  }

  assert.equal(fs.existsSync(path.join(fakeHome, 'dist', 'src', 'server.js')), true);
  assert.equal(fs.existsSync(path.join(fakeHome, 'dist', 'src', 'file_tools_mcp.js')), true);
  const rootEntries = fs.readdirSync(fakeHome, { withFileTypes: true });
  assert.deepEqual(rootEntries.filter((e) => e.name.endsWith('.js')).map((e) => e.name), []);
  assert.deepEqual(rootEntries.filter((e) => e.isSymbolicLink()).map((e) => e.name), []);

  console.log('[PASS] test_mirror_link_failure_safety (symlink-free install verified under EPERM)');
} finally {
  rmSyncWithRetry(tmp, { recursive: true, force: true });
}
