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
  // Simulate v2.2.26 compiled dist/src/
  const compiledSrc = path.join(tmpRoot, 'pkg-dist-src');
  fs.mkdirSync(compiledSrc, { recursive: true });
  fs.writeFileSync(path.join(compiledSrc, 'file_tools_mcp.js'), '// active v2.2.26 module\n');
  fs.writeFileSync(path.join(compiledSrc, 'server.js'), '// active server\n');

  // Simulate a messy v2.2.25 ~/.konoha/ home directory
  const fakeKonohaHome = path.join(tmpRoot, 'konoha-home');
  const mirrorSrc = path.join(fakeKonohaHome, 'src');
  const legacyBin = path.join(fakeKonohaHome, 'bin');
  const distSrc = path.join(fakeKonohaHome, 'dist', 'src');
  fs.mkdirSync(path.join(mirrorSrc, 'mcp'), { recursive: true });
  fs.mkdirSync(legacyBin, { recursive: true });
  fs.mkdirSync(distSrc, { recursive: true });
  fs.mkdirSync(path.join(fakeKonohaHome, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(fakeKonohaHome, 'live_agents'), { recursive: true });
  fs.mkdirSync(path.join(fakeKonohaHome, '3d-output'), { recursive: true });

  // Active v2.2.26 compiled runtime under dist/src/
  fs.writeFileSync(path.join(distSrc, 'file_tools_mcp.js'), '// active dist/src module\n');
  fs.writeFileSync(path.join(distSrc, 'server.js'), '// active dist/src server\n');

  // Legacy v2.2.25 flat files, src/ mirror, and bin/ mirror
  fs.writeFileSync(path.join(mirrorSrc, 'legacy_shim_a.js'), '// retired shim a\n');
  fs.writeFileSync(path.join(mirrorSrc, 'file_tools_mcp.js'), '// legacy mirror\n');
  fs.writeFileSync(path.join(mirrorSrc, 'mcp', 'index.js'), '// legacy mcp\n');
  fs.writeFileSync(path.join(legacyBin, 'cli.js'), '// legacy bin mirror\n');
  fs.writeFileSync(path.join(fakeKonohaHome, 'server.js'), '// legacy root server.js\n');
  fs.writeFileSync(path.join(fakeKonohaHome, 'workflow_reminder.js'), '// legacy root reminder\n');
  fs.writeFileSync(path.join(fakeKonohaHome, 'file_tools_launcher.sh'), '#!/usr/bin/env bash\n');
  fs.writeFileSync(path.join(fakeKonohaHome, 'mcp_tool_manifest.json'), '{"tools":[]}');

  // Live user state that must NEVER be touched
  fs.writeFileSync(path.join(fakeKonohaHome, 'konoha.db'), 'sqlite-placeholder');
  fs.writeFileSync(path.join(fakeKonohaHome, 'konoha.db-wal'), 'wal-placeholder');
  fs.writeFileSync(path.join(fakeKonohaHome, 'konoha.db-shm'), 'shm-placeholder');
  fs.writeFileSync(path.join(fakeKonohaHome, 'config.json'), '{"version":"2.2.25"}');
  fs.writeFileSync(path.join(fakeKonohaHome, 'web_token'), 'secret-token');
  fs.writeFileSync(path.join(fakeKonohaHome, 'bridges.json'), '{"discord":true}');
  fs.writeFileSync(path.join(fakeKonohaHome, 'backups', 'b1.db'), 'backup-data');
  fs.writeFileSync(path.join(fakeKonohaHome, 'live_agents', 'agent1.json'), '{"id":"a1"}');
  fs.writeFileSync(path.join(fakeKonohaHome, '3d-output', 'model.glb'), 'glb-bytes');

  // Legacy root symlinks mimicking v2.2.25 layout
  const fileLinksSupported = createSymlinkOrSkip(
    path.join('src', 'legacy_shim_a.js'),
    path.join(fakeKonohaHome, 'legacy_shim_a.js'),
    'file'
  );
  if (fileLinksSupported) {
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

  // Run v2.2.25 -> v2.2.26 legacy layout purge
  const res = pruneStaleRuntimeMirrors(fakeKonohaHome, compiledSrc);
  assert.deepEqual(res.errors, []);

  // Zero root .js files, zero src/* symlinks, zero legacy src/ or bin/ mirrors
  assert.equal(fs.existsSync(mirrorSrc), false, 'legacy ~/.konoha/src/ mirror must be removed');
  assert.equal(fs.existsSync(legacyBin), false, 'legacy ~/.konoha/bin/ mirror must be removed');
  assert.equal(fs.existsSync(path.join(fakeKonohaHome, 'server.js')), false);
  assert.equal(fs.existsSync(path.join(fakeKonohaHome, 'workflow_reminder.js')), false);
  assert.equal(fs.existsSync(path.join(fakeKonohaHome, 'file_tools_launcher.sh')), false);
  assert.equal(fs.existsSync(path.join(fakeKonohaHome, 'mcp_tool_manifest.json')), false);

  if (fileLinksSupported) {
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'legacy_shim_a.js'), { throwIfNoEntry: false }), undefined);
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'file_tools_mcp.js'), { throwIfNoEntry: false }), undefined);
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'dangling_only.js'), { throwIfNoEntry: false }), undefined);
    assert.ok(fs.lstatSync(path.join(fakeKonohaHome, 'custom_link')).isSymbolicLink(), 'non-src user symlink must be preserved');
  }
  if (dirLinksSupported) {
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'mcp'), { throwIfNoEntry: false }), undefined);
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'retired_dir'), { throwIfNoEntry: false }), undefined);
  }

  // Active dist/src/ runtime and live user state must remain completely untouched
  assert.equal(fs.existsSync(path.join(distSrc, 'file_tools_mcp.js')), true);
  assert.equal(fs.existsSync(path.join(distSrc, 'server.js')), true);
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'konoha.db'), 'utf8'), 'sqlite-placeholder');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'konoha.db-wal'), 'utf8'), 'wal-placeholder');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'konoha.db-shm'), 'utf8'), 'shm-placeholder');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'config.json'), 'utf8'), '{"version":"2.2.25"}');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'web_token'), 'utf8'), 'secret-token');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'bridges.json'), 'utf8'), '{"discord":true}');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'backups', 'b1.db'), 'utf8'), 'backup-data');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'live_agents', 'agent1.json'), 'utf8'), '{"id":"a1"}');
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, '3d-output', 'model.glb'), 'utf8'), 'glb-bytes');

  // Idempotency: second run removes nothing
  const second = pruneStaleRuntimeMirrors(fakeKonohaHome, compiledSrc);
  assert.deepEqual(second.prunedMirrorJs, []);
  assert.deepEqual(second.prunedRootSymlinks, []);
  assert.deepEqual(second.prunedLegacyDirs, []);
  assert.deepEqual(second.errors, []);

  // Integration with cleanKonohaRuntimeDir
  fs.writeFileSync(path.join(fakeKonohaHome, 'stale_root.js'), '// stale\n');
  if (dirLinksSupported) {
    fs.symlinkSync(path.join('src', 'retired_dir_2'), path.join(fakeKonohaHome, 'retired_dir_2'), 'junction');
  }
  const cleanRes = cleanKonohaRuntimeDir({ targetDir: fakeKonohaHome, srcDir: compiledSrc, silent: true, vacuumDatabase: false });
  assert.deepEqual(cleanRes.errors, []);
  assert.equal(fs.existsSync(path.join(fakeKonohaHome, 'stale_root.js')), false);
  if (dirLinksSupported) {
    assert.equal(fs.lstatSync(path.join(fakeKonohaHome, 'retired_dir_2'), { throwIfNoEntry: false }), undefined);
  }
  assert.equal(fs.readFileSync(path.join(fakeKonohaHome, 'bridges.json'), 'utf8'), '{"discord":true}');

  // Safety boundary: never prune src/ or bin/ inside a git repository
  const fakeRepo = path.join(tmpRoot, 'fake-git-repo');
  fs.mkdirSync(path.join(fakeRepo, '.git'), { recursive: true });
  fs.mkdirSync(path.join(fakeRepo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(fakeRepo, 'src', 'index.ts'), 'export {};\n');
  const repoPrune = pruneStaleRuntimeMirrors(fakeRepo, compiledSrc);
  assert.deepEqual(repoPrune.prunedLegacyDirs, []);
  assert.equal(fs.existsSync(path.join(fakeRepo, 'src', 'index.ts')), true);

  console.log('[PASS] test_deploy_runtime_prune');
} finally {
  rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
}
