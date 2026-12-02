'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { pruneStaleRuntimeMirrors } = require('../dist/src/deploy_runtime_prune');
const { cleanKonohaRuntimeDir } = require('../dist/src/deploy_installer');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-v2225-upgrade-prune-'));

function createSymlinkOrSkip(target: string, linkPath: string, type: 'file' | 'junction'): boolean {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
      return false;
    }
    throw err;
  }
}

try {
  // Simulate v2.2.26 compiled dist/src/ containing only active runtime JS modules
  const compiledSrc = path.join(tmpRoot, 'pkg-dist-src');
  fs.mkdirSync(compiledSrc, { recursive: true });
  fs.writeFileSync(path.join(compiledSrc, 'file_tools_mcp.js'), '// active v2.2.26 module\n');
  fs.writeFileSync(path.join(compiledSrc, 'server.js'), '// active server\n');

  // Simulate a v2.2.25 ~/.konoha/ home directory
  const fakeKonohaHome = path.join(tmpRoot, 'konoha-home');
  const mirrorSrc = path.join(fakeKonohaHome, 'src');
  fs.mkdirSync(path.join(mirrorSrc, 'mcp'), { recursive: true });
  fs.mkdirSync(path.join(fakeKonohaHome, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(fakeKonohaHome, 'live_agents'), { recursive: true });

  // Active v2.2.26 files in mirrored src/
  fs.writeFileSync(path.join(mirrorSrc, 'file_tools_mcp.js'), '// active\n');
  fs.writeFileSync(path.join(mirrorSrc, 'server.js'), '// active\n');
  fs.writeFileSync(path.join(mirrorSrc, 'mcp', 'index.js'), '// active mcp\n');

  // Retired v2.2.25 shims left behind in mirrored src/
  fs.writeFileSync(path.join(mirrorSrc, 'legacy_shim_a.js'), '// retired shim a\n');
  fs.writeFileSync(path.join(mirrorSrc, 'legacy_shim_b.js'), '// retired shim b\n');

  // Live user state that must never be touched
  fs.writeFileSync(path.join(fakeKonohaHome, 'konoha.db'), 'sqlite-placeholder');
  fs.writeFileSync(path.join(fakeKonohaHome, 'konoha.db-wal'), 'wal-placeholder');
  fs.writeFileSync(path.join(fakeKonohaHome, 'konoha.db-shm'), 'shm-placeholder');
  fs.writeFileSync(path.join(fakeKonohaHome, 'config.json'), '{"version":"2.2.25"}');
  fs.writeFileSync(path.join(fakeKonohaHome, 'web_token'), 'secret-token');
  fs.writeFileSync(path.join(fakeKonohaHome, 'bridges.json'), '{"discord":true}');
  fs.writeFileSync(path.join(fakeKonohaHome, 'backups', 'b1.db'), 'backup-data');
  fs.writeFileSync(path.join(fakeKonohaHome, 'live_agents', 'agent1.json'), '{"id":"a1"}');

  // Create root symlinks mimicking v2.2.25 runtime layout
  const fileLinksSupported = createSymlinkOrSkip(
    path.join('src', 'legacy_shim_a.js'),
    path.join(fakeKonohaHome, 'legacy_shim_a.js'),
    'file'
  );
  if (fileLinksSupported) {
    fs.symlinkSync(path.join('src', 'legacy_shim_b.js'), path.join(fakeKonohaHome, 'legacy_shim_b.js'), 'file');
    fs.symlinkSync(path.join('src', 'file_tools_mcp.js'), path.join(fakeKonohaHome, 'file_tools_mcp.js'), 'file');
    fs.symlinkSync(path.join('src', 'dangling_only.js'), path.join(fakeKonohaHome, 'dangling_only.js'), 'file');
    fs.symlinkSync(path.join('backups', 'b1.db'), path.join(fakeKonohaHome, 'custom_link'), 'file');
  }
  const dirLinksSupported = createSymlinkOrSkip(
    path.join('src', 'mcp'),
    path.join(fakeKonohaHome, 'mcp'),
    'junction'
  );
  if (dirLinksSupported) {
    fs.symlinkSync(path.join('src', 'retired_dir'), path.join(fakeKonohaHome, 'retired_dir'), 'junction');
  }

  // Run v2.2.25 -> v2.2.26 runtime mirror pruning
  const res = pruneStaleRuntimeMirrors(fakeKonohaHome, compiledSrc);

  // Retired mirror JS files must be removed from src/
  assert.deepEqual(res.prunedMirrorJs.sort(), ['legacy_shim_a.js', 'legacy_shim_b.js']);
  assert.equal(fs.existsSync(path.join(mirrorSrc, 'legacy_shim_a.js')), false);
  assert.equal(fs.existsSync(path.join(mirrorSrc, 'legacy_shim_b.js')), false);
  assert.equal(fs.existsSync(path.join(mirrorSrc, 'file_tools_mcp.js')), true);

  // Stale & dangling root symlinks pointing into src/ must be unlinked
  if (fileLinksSupported) {
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'legacy_shim_a.js'), { throwIfNoEntry: false }), undefined);
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'legacy_shim_b.js'), { throwIfNoEntry: false }), undefined);
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'dangling_only.js'), { throwIfNoEntry: false }), undefined);
    assert.ok(fs.lstatSync(path.join(fakeKonohaHome, 'file_tools_mcp.js')).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(fakeKonohaHome, 'custom_link')).isSymbolicLink());
  }
  if (dirLinksSupported) {
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'retired_dir'), { throwIfNoEntry: false }), undefined);
    assert.ok(fs.lstatSync(path.join(fakeKonohaHome, 'mcp')).isSymbolicLink());
  }

  // Live user state must remain completely untouched
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'konoha.db'), 'utf8'), 'sqlite-placeholder');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'konoha.db-wal'), 'utf8'), 'wal-placeholder');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'konoha.db-shm'), 'utf8'), 'shm-placeholder');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'config.json'), 'utf8'), '{"version":"2.2.25"}');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'web_token'), 'utf8'), 'secret-token');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'bridges.json'), 'utf8'), '{"discord":true}');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'backups', 'b1.db'), 'utf8'), 'backup-data');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'live_agents', 'agent1.json'), 'utf8'), '{"id":"a1"}');

  // Idempotency: second run removes nothing
  const second = pruneStaleRuntimeMirrors(fakeKonohaHome, compiledSrc);
  assert.deepEqual(second.prunedMirrorJs, []);
  assert.deepEqual(second.prunedRootSymlinks, []);
  assert.deepEqual(second.errors, []);

  // Integration with cleanKonohaRuntimeDir: retired mirror & dangling symlink pruned, user state untouched
  fs.writeFileSync(path.join(mirrorSrc, 'legacy_shim_c.js'), '// retired shim c\n');
  if (dirLinksSupported) {
    fs.symlinkSync(path.join('src', 'retired_dir_2'), path.join(fakeKonohaHome, 'retired_dir_2'), 'junction');
  }
  const cleanRes = cleanKonohaRuntimeDir({ targetDir: fakeKonohaHome, srcDir: compiledSrc, silent: true, vacuumDatabase: false });
  assert.deepEqual(cleanRes.errors, []);
  assert.equal(fs.existsSync(path.join(mirrorSrc, 'legacy_shim_c.js')), false);
  if (dirLinksSupported) {
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'retired_dir_2'), { throwIfNoEntry: false }), undefined);
  }
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'bridges.json'), 'utf8'), '{"discord":true}');

  // Safety boundary: empty/missing compiledSrc must NOT wipe mirrored src/*.js, and missing destDir is a safe no-op
  const emptyCompiled = path.join(tmpRoot, 'empty-compiled-src');
  fs.mkdirSync(emptyCompiled, { recursive: true });
  const safeSkip = pruneStaleRuntimeMirrors(fakeKonohaHome, emptyCompiled);
  assert.deepEqual(safeSkip.prunedMirrorJs, []);
  assert.equal(fs.existsSync(path.join(mirrorSrc, 'file_tools_mcp.js')), true);
  const missingTarget = pruneStaleRuntimeMirrors(path.join(tmpRoot, 'does-not-exist'), compiledSrc);
  assert.deepEqual(missingTarget.prunedMirrorJs, []);
  assert.deepEqual(missingTarget.prunedRootSymlinks, []);
  assert.deepEqual(missingTarget.errors, []);

  console.log('[PASS] test_deploy_runtime_prune');
} finally {
  rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
}
