'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

function runSanitizerBoundaryRegressionChecks(params: {
  tmp: string;
  sanitizeInstalledDependencies: (rootDir?: string) => { removed: string[] };
  createPlaywrightCoreFixture: (dir: string) => void;
  assertPlaywrightCoreUntouched: (dir: string, label: string) => void;
  makeDirLink: (target: string, linkPath: string) => void;
}): void {
  const {
    tmp,
    sanitizeInstalledDependencies,
    createPlaywrightCoreFixture,
    assertPlaywrightCoreUntouched,
    makeDirLink
  } = params;

  // Akatsuki F-03: symlinked intermediate directory inside owned package root must be refused fail-closed.
  const symlinkDirRoot = path.join(tmp, 'symlink-intermediate');
  const outsideDir = path.join(tmp, 'outside-bin');
  const fakePwDir = path.join(symlinkDirRoot, 'node_modules', 'playwright-core');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'reinstall_msedge_beta_win.ps1'), 'keep-me');
  fs.mkdirSync(fakePwDir, { recursive: true });
  fs.writeFileSync(path.join(fakePwDir, 'package.json'), JSON.stringify({ name: 'playwright-core', version: '1.64.1' }));
  fs.writeFileSync(path.join(symlinkDirRoot, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.38' }));
  makeDirLink(outsideDir, path.join(fakePwDir, 'bin'));
  assert.throws(
    () => sanitizeInstalledDependencies(symlinkDirRoot),
    /symlinked intermediate directory|escapes package root/i,
    'sanitizer must refuse deletion through symlinked intermediate directories'
  );
  assert.ok(fs.existsSync(path.join(outsideDir, 'reinstall_msedge_beta_win.ps1')), 'outside file must survive symlinked intermediate dir');

  // Akatsuki F-02: .modules.yaml virtualStoreDir escaping prefix must be ignored.
  const escapePrefix = path.join(tmp, 'escape-prefix');
  const escapeTarget = path.join(tmp, 'escape-outside-store');
  const escapeLinkKonoha = path.join(escapePrefix, 'node_modules', 'konoha-mcp');
  const escapeKonohaReal = path.join(escapeTarget, 'konoha-mcp@2.2.38', 'node_modules', 'konoha-mcp');
  const escapePwReal = path.join(escapeTarget, 'playwright-core@1.64.1', 'node_modules', 'playwright-core');
  fs.mkdirSync(escapeKonohaReal, { recursive: true });
  fs.writeFileSync(path.join(escapeKonohaReal, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.38' }));
  createPlaywrightCoreFixture(escapePwReal);
  makeDirLink(escapePwReal, path.join(escapeTarget, 'konoha-mcp@2.2.38', 'node_modules', 'playwright-core'));
  fs.mkdirSync(path.join(escapePrefix, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(escapePrefix, 'node_modules', '.modules.yaml'), 'virtualStoreDir: ../../escape-outside-store\n');
  makeDirLink(escapeKonohaReal, escapeLinkKonoha);
  const escapeRes = sanitizeInstalledDependencies(escapeLinkKonoha);
  assert.deepStrictEqual(escapeRes.removed, [], 'escaping virtualStoreDir must not mutate outside prefix');
  assertPlaywrightCoreUntouched(escapePwReal, 'escaping virtualStoreDir playwright-core');
}

module.exports = { runSanitizerBoundaryRegressionChecks };
