'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const {
  pruneStaleRuntimeMirrors,
  _moveDirToQuarantine,
  _pointsIntoMirroredSrc,
  _isStrictlyInsideDir
} = require('../dist/src/deploy_runtime_prune');
const { cleanKonohaRuntimeDir } = require('../dist/src/deploy_installer');
const { execFileSync } = require('node:child_process');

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
  assert.deepEqual(res.skipped, []);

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
  assert.deepEqual(second.skipped, []);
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

  // Safety boundary: symlinked <destDir>/src or legacy dir pointing outside destDir MUST NOT
  // follow or delete files inside the external target, and must report a skip reason.
  const externalUserDir = path.join(tmpRoot, 'external-user-src');
  fs.mkdirSync(path.join(externalUserDir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(externalUserDir, 'my_own_script.js'), '// user owned script\n');
  fs.writeFileSync(path.join(externalUserDir, 'nested', 'keep.txt'), 'keep me\n');

  const externalMcpDir = path.join(tmpRoot, 'external-user-mcp');
  fs.mkdirSync(externalMcpDir, { recursive: true });
  fs.writeFileSync(path.join(externalMcpDir, 'custom_mcp.js'), '// external mcp\n');

  const extTestHome = path.join(tmpRoot, 'ext-symlink-home');
  fs.mkdirSync(path.join(extTestHome, 'dist', 'src'), { recursive: true });
  fs.writeFileSync(path.join(extTestHome, 'dist', 'src', 'server.js'), '// active dist\n');

  const srcSymlinkCreated = createSymlinkOrSkip(
    externalUserDir,
    path.join(extTestHome, 'src'),
    'junction'
  );
  const mcpSymlinkCreated = createSymlinkOrSkip(
    externalMcpDir,
    path.join(extTestHome, 'mcp'),
    'junction'
  );
  const extJsLinkCreated = createSymlinkOrSkip(
    path.join(externalUserDir, 'my_own_script.js'),
    path.join(extTestHome, 'ext_script.js'),
    'file'
  );
  const danglingExtLinkCreated = createSymlinkOrSkip(
    path.join(externalUserDir, 'does_not_exist.js'),
    path.join(extTestHome, 'dangling_ext.js'),
    'file'
  );

  const extRes = pruneStaleRuntimeMirrors(extTestHome, compiledSrc);
  assert.deepEqual(extRes.errors, []);
  assert.equal(fs.readFileSync(path.join(externalUserDir, 'my_own_script.js'), 'utf8'), '// user owned script\n');
  assert.equal(fs.readFileSync(path.join(externalUserDir, 'nested', 'keep.txt'), 'utf8'), 'keep me\n');
  assert.equal(fs.readFileSync(path.join(externalMcpDir, 'custom_mcp.js'), 'utf8'), '// external mcp\n');

  if (srcSymlinkCreated) {
    assert.ok(fs.lstatSync(path.join(extTestHome, 'src')).isSymbolicLink(), 'external src symlink must stay untouched');
    assert.ok(
      extRes.skipped.some((s: { name: string; reason: string }) => s.name === 'src' && /outside/i.test(s.reason)),
      `expected src skip reason, got: ${JSON.stringify(extRes.skipped)}`
    );
  }
  if (mcpSymlinkCreated) {
    assert.ok(fs.lstatSync(path.join(extTestHome, 'mcp')).isSymbolicLink(), 'external mcp symlink must stay untouched');
    assert.ok(
      extRes.skipped.some((s: { name: string; reason: string }) => s.name === 'mcp' && /outside/i.test(s.reason)),
      `expected mcp skip reason, got: ${JSON.stringify(extRes.skipped)}`
    );
  }
  if (extJsLinkCreated) {
    assert.ok(fs.lstatSync(path.join(extTestHome, 'ext_script.js')).isSymbolicLink(), 'external .js symlink must stay untouched');
    assert.ok(
      extRes.skipped.some((s: { name: string; reason: string }) => s.name === 'ext_script.js' && /outside/i.test(s.reason)),
      `expected ext_script.js skip reason, got: ${JSON.stringify(extRes.skipped)}`
    );
  }
  if (danglingExtLinkCreated) {
    assert.ok(fs.lstatSync(path.join(extTestHome, 'dangling_ext.js'), { throwIfNoEntry: false })?.isSymbolicLink());
    assert.ok(
      extRes.skipped.some((s: { name: string; reason: string }) => s.name === 'dangling_ext.js' && /outside/i.test(s.reason)),
      `expected dangling_ext.js skip reason, got: ${JSON.stringify(extRes.skipped)}`
    );
  }

  // Quarantine vs pure-mirror deletion behavior:
  // 1) Unexpected user files inside legacy dirs (e.g. templates/my_custom_note.txt) MUST be quarantined to backups/legacy-runtime-<ts>/
  // 2) Pure mirror / empty legacy dirs MUST be hard-deleted without quarantine
  // 3)cleanResult.details and CLI output MUST surface the quarantine path
  const qHome = path.join(tmpRoot, 'quarantine-home');
  const qSrcRoot = path.join(tmpRoot, 'quarantine-source-src');
  fs.mkdirSync(path.join(qHome, 'dist', 'src'), { recursive: true });
  fs.mkdirSync(path.join(qHome, 'src'), { recursive: true });
  fs.mkdirSync(path.join(qHome, 'workflow'), { recursive: true });
  fs.mkdirSync(path.join(qHome, 'templates', 'sub'), { recursive: true });
  fs.mkdirSync(path.join(qHome, 'prompts'), { recursive: true });
  fs.mkdirSync(path.join(qSrcRoot, 'prompts'), { recursive: true });
  fs.writeFileSync(path.join(qSrcRoot, 'prompts', 'guide.md'), '# mirror prompt\n');
  fs.writeFileSync(path.join(qHome, 'prompts', 'guide.md'), '# mirror prompt\n');
  fs.writeFileSync(path.join(qHome, 'src', 'file_tools_mcp.js'), '// active v2.2.26 module\n');
  fs.writeFileSync(path.join(qHome, 'src', 'server.js'), '// active server\n');
  fs.writeFileSync(path.join(qHome, 'templates', 'my_custom_note.txt'), 'user note must survive\n');
  fs.writeFileSync(path.join(qHome, 'templates', 'sub', 'custom.md'), '# custom template\n');

  const qRes = pruneStaleRuntimeMirrors(qHome, compiledSrc, qSrcRoot);
  assert.deepEqual(qRes.errors, []);
  assert.ok(qRes.prunedLegacyDirs.includes('src'), 'pure mirror src/ must be hard-deleted');
  assert.ok(qRes.prunedLegacyDirs.includes('prompts'), 'pure mirror prompts/ must be hard-deleted');
  assert.ok(qRes.prunedLegacyDirs.includes('workflow'), 'empty legacy workflow/ must be hard-deleted');
  assert.equal(qRes.quarantinedLegacyDirs.length, 1, 'only templates/ with unexpected files should be quarantined');
  assert.equal(qRes.quarantinedLegacyDirs[0].name, 'templates');
  assert.ok(qRes.quarantineDir, 'quarantineDir must be populated when dirs are quarantined');
  assert.ok(
    /[\\/]backups[\\/]legacy-runtime-/.test(qRes.quarantineDir!),
    `unexpected quarantineDir format: ${qRes.quarantineDir}`
  );
  assert.equal(fs.existsSync(path.join(qHome, 'templates')), false, 'original templates/ must be moved out of root');
  assert.equal(fs.existsSync(path.join(qRes.quarantineDir!, 'src')), false, 'pure mirror src/ must NOT be quarantined');
  assert.equal(fs.existsSync(path.join(qRes.quarantineDir!, 'prompts')), false, 'pure mirror prompts/ must NOT be quarantined');
  assert.equal(
    fs.readFileSync(path.join(qRes.quarantinedLegacyDirs[0].quarantinePath, 'my_custom_note.txt'), 'utf8'),
    'user note must survive\n'
  );
  assert.equal(
    fs.readFileSync(path.join(qRes.quarantinedLegacyDirs[0].quarantinePath, 'sub', 'custom.md'), 'utf8'),
    '# custom template\n'
  );

  // Second pass must be idempotent and not touch backups/legacy-runtime-*
  const qRes2 = pruneStaleRuntimeMirrors(qHome, compiledSrc, qSrcRoot);
  assert.deepEqual(qRes2.prunedLegacyDirs, []);
  assert.deepEqual(qRes2.quarantinedLegacyDirs, []);
  assert.equal(qRes2.quarantineDir, null);

  // cleanKonohaRuntimeDir + applyPruneToCleanResult surfaces quarantine path in cleanResult.details
  const cleanQHome = path.join(tmpRoot, 'clean-quarantine-home');
  fs.mkdirSync(path.join(cleanQHome, 'dist', 'src'), { recursive: true });
  fs.mkdirSync(path.join(cleanQHome, 'templates'), { recursive: true });
  fs.writeFileSync(path.join(cleanQHome, 'dist', 'src', 'server.js'), '// compiled server\n');
  fs.writeFileSync(path.join(cleanQHome, 'templates', 'my_custom_note.txt'), 'preserve via cleanKonohaRuntimeDir\n');
  const cleanQRes = cleanKonohaRuntimeDir({ targetDir: cleanQHome, srcDir: compiledSrc, silent: true, vacuumDatabase: false });
  assert.deepEqual(cleanQRes.errors, []);
  assert.ok(
    cleanQRes.details.some((d: string) => d.includes('templates/') && d.includes('legacy-runtime-')),
    `cleanResult.details must report quarantine path, got: ${JSON.stringify(cleanQRes.details)}`
  );
  const cleanBackupEntries = fs.readdirSync(path.join(cleanQHome, 'backups')).filter((e: string) => e.startsWith('legacy-runtime-'));
  assert.equal(cleanBackupEntries.length, 1);
  assert.equal(
    fs.readFileSync(path.join(cleanQHome, 'backups', cleanBackupEntries[0], 'templates', 'my_custom_note.txt'), 'utf8'),
    'preserve via cleanKonohaRuntimeDir\n'
  );

  // CLI `konoha clean --no-vacuum` surfaces quarantine notice cleanly when unexpected files exist
  const cliCleanUserHome = path.join(tmpRoot, 'cli-clean-home');
  const cliCleanKonoha = path.join(cliCleanUserHome, '.konoha');
  fs.mkdirSync(path.join(cliCleanKonoha, 'dist', 'src'), { recursive: true });
  fs.mkdirSync(path.join(cliCleanKonoha, 'templates'), { recursive: true });
  fs.writeFileSync(path.join(cliCleanKonoha, 'dist', 'src', 'server.js'), '// server\n');
  fs.writeFileSync(path.join(cliCleanKonoha, 'templates', 'my_custom_note.txt'), 'preserve via cli\n');
  const cliOut = execFileSync(process.execPath, [path.join(__dirname, '..', 'dist', 'bin', 'cli.js'), 'clean', '--no-vacuum'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, HOME: cliCleanUserHome, USERPROFILE: cliCleanUserHome, KONOHA_TEST_SANDBOX: '1' },
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.match(cliOut, /legacy-runtime-/);
  const cliQDirs = fs.readdirSync(path.join(cliCleanKonoha, 'backups')).filter((e: string) => e.startsWith('legacy-runtime-'));
  assert.equal(cliQDirs.length, 1);
  assert.equal(
    fs.readFileSync(path.join(cliCleanKonoha, 'backups', cliQDirs[0], 'templates', 'my_custom_note.txt'), 'utf8'),
    'preserve via cli\n'
  );

  // Nested external symlink and directory junction skip guards (covers nested symlink check on POSIX + Windows)
  const symInsideHome = path.join(tmpRoot, 'sym-inside-legacy');
  fs.mkdirSync(path.join(symInsideHome, 'dist', 'src'), { recursive: true });
  fs.mkdirSync(path.join(symInsideHome, 'templates', 'nested'), { recursive: true });
  fs.writeFileSync(path.join(symInsideHome, 'templates', 'local.txt'), 'local\n');
  const innerEscapeCreated = createSymlinkOrSkip(
    path.join(externalUserDir, 'nested', 'keep.txt'),
    path.join(symInsideHome, 'templates', 'nested', 'escape_link.txt'),
    'file'
  );
  const innerDirEscapeCreated = createSymlinkOrSkip(
    externalUserDir,
    path.join(symInsideHome, 'templates', 'nested', 'escape_dir'),
    'junction'
  );
  if (innerEscapeCreated || innerDirEscapeCreated) {
    const symInsideRes = pruneStaleRuntimeMirrors(symInsideHome, compiledSrc);
    assert.ok(fs.existsSync(path.join(symInsideHome, 'templates', 'local.txt')), 'unsafe dir must remain untouched');
    assert.ok(
      symInsideRes.skipped.some((s: { name: string; reason: string }) => s.name === 'templates' && /outside/i.test(s.reason)),
      `expected outside symlink skip reason, got: ${JSON.stringify(symInsideRes.skipped)}`
    );
    assert.equal(symInsideRes.quarantinedLegacyDirs.length, 0, 'unsafe legacy dir with outside symlink must not be quarantined');
    assert.equal(fs.readFileSync(path.join(externalUserDir, 'nested', 'keep.txt'), 'utf8'), 'keep me\n');
  }

  // Windows extended-length junction targets (\\?\ prefix, trailing slash, case differences) normalize cleanly
  assert.equal(
    _pointsIntoMirroredSrc('\\\\?\\C:\\Users\\runneradmin\\.konoha\\src\\mcp\\', 'C:\\Users\\runneradmin\\.konoha', 'C:\\Users\\runneradmin\\.konoha', 'win32'),
    true,
    'Windows junction targeting internal src/mcp with \\\\?\\ prefix must match mirrored src'
  );
  assert.equal(
    _pointsIntoMirroredSrc('\\\\?\\C:\\Users\\runneradmin\\.konoha\\src\\retired_dir\\', 'C:\\Users\\RUNNER~1\\.konoha', 'C:\\Users\\runneradmin\\.konoha', 'win32'),
    true,
    'Windows dangling junction targeting src/retired_dir must match via destReal'
  );
  assert.equal(
    _pointsIntoMirroredSrc('\\\\?\\C:\\external-user-mcp\\', 'C:\\Users\\runneradmin\\.konoha', 'C:\\Users\\runneradmin\\.konoha', 'win32'),
    false,
    'External Windows junction must never be classified as mirrored src'
  );
  assert.equal(
    _isStrictlyInsideDir('C:\\Users\\runneradmin\\.konoha\\src\\retired_dir', 'C:\\Users\\runneradmin\\.konoha', 'win32'),
    true
  );
  assert.equal(
    _isStrictlyInsideDir('\\\\?\\C:\\external\\retired_dir', 'C:\\Users\\runneradmin\\.konoha', 'win32'),
    false
  );

  // EXDEV cross-device fallback copies recursively and deletes source dir
  const exdevSrc = path.join(tmpRoot, 'exdev-src');
  const exdevDst = path.join(tmpRoot, 'exdev-dst');
  fs.mkdirSync(path.join(exdevSrc, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(exdevSrc, 'nested', 'user.txt'), 'exdev-payload\n');
  _moveDirToQuarantine(exdevSrc, exdevDst, () => {
    const err = new Error('cross-device link not permitted') as NodeJS.ErrnoException;
    err.code = 'EXDEV';
    throw err;
  });
  assert.equal(fs.existsSync(exdevSrc), false);
  assert.equal(fs.readFileSync(path.join(exdevDst, 'nested', 'user.txt'), 'utf8'), 'exdev-payload\n');

  console.log('[PASS] test_deploy_runtime_prune');
} finally {
  rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
}
