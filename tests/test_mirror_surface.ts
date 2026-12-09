'use strict';

/**
 * Merged Cluster 7 suite: zero-symlink runtime directory layout and EPERM-safe
 * file synchronization into ~/.konoha/dist/src.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const installer = require(path.join(ROOT, 'dist', 'src', 'deploy_installer.js'));

function testZeroSymlinkLayout(): void {
  console.log('\n=== 1. Zero-Symlink Legacy Dist Replacement ===');
  assert.equal(typeof installer.ensureMirroredRootFileLinks, 'undefined', 'ensureMirroredRootFileLinks must be removed');
  assert.equal(typeof installer.ensureMirroredSubdirLinks, 'undefined', 'ensureMirroredSubdirLinks must be removed');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-no-symlink-layout-'));
  try {
    const fakeHome = path.join(tmp, 'konoha');
    const legacySrc = path.join(fakeHome, 'src');
    const distDir = path.join(fakeHome, 'dist');
    fs.mkdirSync(legacySrc, { recursive: true });
    fs.mkdirSync(distDir, { recursive: true });

    try {
      fs.symlinkSync('../src', path.join(distDir, 'src'), 'junction');
    } catch (symErr) {
      // Allow environments without symlink/junction privilege to still test directory sync.
      void symErr;
    }

    installer.syncRuntimeSubdirectories(path.join(ROOT, 'src'), fakeHome);

    const distSrcStat = fs.lstatSync(path.join(distDir, 'src'));
    assert.equal(distSrcStat.isSymbolicLink(), false, '~/.konoha/dist/src must be a real directory, not a symlink');
    assert.equal(distSrcStat.isDirectory(), true, '~/.konoha/dist/src must be a directory');
    assert.equal(fs.existsSync(path.join(distDir, 'src', 'file_tools_mcp.js')), true);
    console.log('  [PASS] zero-symlink dist/src layout verified');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
}

function testEpermLinkFailureSafety(): void {
  console.log('\n=== 2. Symlink EPERM Failure Safety ===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-eperm-layout-'));
  try {
    const fakeHome = path.join(tmp, 'konoha');
    fs.mkdirSync(fakeHome, { recursive: true });

    const realSymlink = fs.symlinkSync;
    fs.symlinkSync = () => {
      throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' });
    };
    try {
      installer.syncRuntimeSubdirectories(path.join(ROOT, 'src'), fakeHome);
    } finally {
      fs.symlinkSync = realSymlink;
    }

    assert.equal(fs.existsSync(path.join(fakeHome, 'dist', 'src', 'server.js')), true);
    assert.equal(fs.existsSync(path.join(fakeHome, 'dist', 'src', 'file_tools_mcp.js')), true);
    const rootEntries = fs.readdirSync(fakeHome, { withFileTypes: true });
    assert.deepEqual(rootEntries.filter((e: { name: string }) => e.name.endsWith('.js')).map((e: { name: string }) => e.name), []);
    assert.deepEqual(rootEntries.filter((e: { isSymbolicLink: () => boolean }) => e.isSymbolicLink()).map((e: { name: string }) => e.name), []);
    console.log('  [PASS] symlink-free install verified under EPERM');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
}

function run(): void {
  console.log('Running test_mirror_surface merged suite...');
  testZeroSymlinkLayout();
  testEpermLinkFailureSafety();
  console.log('\nAll test_mirror_surface assertions passed cleanly!');
}

run();
