#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

import type * as fsTypes from 'node:fs';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { ensureWebBuildPresent } = require('./helpers/web_build_preflight.ts');

const ROOT = path.resolve(__dirname, '..');
const SANITIZER_MODULE = path.join(ROOT, 'dist', 'src', 'postinstall_sanitize.js');
const INSTALL_SH = path.join(ROOT, 'scripts', 'install.sh');
const INSTALL_PS1 = path.join(ROOT, 'scripts', 'install.ps1');

const MSEDGE_PS1_FILES = [
  'reinstall_msedge_beta_win.ps1',
  'reinstall_msedge_dev_win.ps1',
  'reinstall_msedge_stable_win.ps1'
] as const;

function makeDirLink(target: string, linkPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

function createPlaywrightCoreFixture(pwCoreDir: string): void {
  const binDir = path.join(pwCoreDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(pwCoreDir, 'package.json'), JSON.stringify({ name: 'playwright-core', version: '1.64.1' }));
  for (const name of MSEDGE_PS1_FILES) {
    fs.writeFileSync(path.join(binDir, name), `# ${name}\n`);
  }
  fs.writeFileSync(path.join(binDir, 'reinstall_chrome_stable_win.ps1'), '# keep chrome ps1\n');
  fs.writeFileSync(path.join(binDir, 'keep.js'), 'module.exports = {};\n');
}

function createGptTokenizerFixture(gptDir: string): void {
  fs.mkdirSync(path.join(gptDir, 'src', 'scraper'), { recursive: true });
  fs.mkdirSync(path.join(gptDir, 'cjs'), { recursive: true });
  fs.writeFileSync(path.join(gptDir, 'package.json'), JSON.stringify({ name: 'gpt-tokenizer', version: '4.1.0' }));
  fs.writeFileSync(path.join(gptDir, 'src', 'scraper', 'index.js'), '// vm scraper\n');
  fs.writeFileSync(path.join(gptDir, 'cjs', 'main.js'), 'module.exports = {};\n');
}

function assertPlaywrightCoreSanitized(pwCoreDir: string, label: string): void {
  assert.ok(fs.existsSync(path.join(pwCoreDir, 'package.json')), `${label}: playwright-core/package.json must stay intact`);
  for (const name of MSEDGE_PS1_FILES) {
    assert.strictEqual(fs.existsSync(path.join(pwCoreDir, 'bin', name)), false, `${label}: ${name} must be removed`);
  }
  assert.ok(fs.existsSync(path.join(pwCoreDir, 'bin', 'reinstall_chrome_stable_win.ps1')), `${label}: reinstall_chrome_stable_win.ps1 must stay intact`);
  assert.ok(fs.existsSync(path.join(pwCoreDir, 'bin', 'keep.js')), `${label}: bin/keep.js must stay intact`);
}

function assertPlaywrightCoreUntouched(pwCoreDir: string, label: string): void {
  for (const name of MSEDGE_PS1_FILES) {
    assert.ok(fs.existsSync(path.join(pwCoreDir, 'bin', name)), `${label}: ${name} must remain untouched`);
  }
}

function assertGptTokenizerSanitized(gptDir: string, label: string): void {
  assert.ok(fs.existsSync(path.join(gptDir, 'package.json')), `${label}: gpt-tokenizer/package.json must stay intact`);
  assert.strictEqual(shipsAnyFile(path.join(gptDir, 'src', 'scraper')), false, `${label}: gpt-tokenizer/src/scraper must contain no files`);
  assert.ok(fs.existsSync(path.join(gptDir, 'cjs', 'main.js')), `${label}: gpt-tokenizer/cjs/main.js must stay intact`);
}

function assertGptTokenizerUntouched(gptDir: string, label: string): void {
  assert.ok(fs.existsSync(path.join(gptDir, 'src', 'scraper', 'index.js')), `${label}: gpt-tokenizer/src/scraper/index.js must remain untouched`);
}

function shipsAnyFile(target: string): boolean {
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!st) return false;
  if (!st.isDirectory()) return true;
  return fs.readdirSync(target, { withFileTypes: true }).some((entry: fsTypes.Dirent) => shipsAnyFile(path.join(target, entry.name)));
}

function findMatchingPaths(rootDir: string, predicate: (relPath: string, fullPath: string) => boolean): string[] {
  const hits: string[] = [];
  if (!fs.existsSync(rootDir)) return hits;
  const visit = (dir: string) => {
    let entries: fsTypes.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (predicate(rel, full)) hits.push(rel);
      if (entry.isDirectory()) visit(full);
    }
  };
  visit(rootDir);
  return hits;
}

function createPnpmVirtualStoreFixture(storeBase: string, hostPkgJson?: Record<string, unknown>): {
  konohaSymlink: string;
  konohaResolved: string;
  pwCoreReal: string;
  gptTokReal: string;
} {
  const pnpmDir = path.join(storeBase, 'node_modules', '.pnpm');
  const konohaEntryNm = path.join(pnpmDir, 'konoha-mcp@2.2.37', 'node_modules');
  const konohaResolved = path.join(konohaEntryNm, 'konoha-mcp');
  const pwEntryNm = path.join(pnpmDir, 'playwright@1.64.1', 'node_modules');
  const pwReal = path.join(pwEntryNm, 'playwright');
  const pwCoreReal = path.join(pnpmDir, 'playwright-core@1.64.1', 'node_modules', 'playwright-core');
  const gptTokReal = path.join(pnpmDir, 'gpt-tokenizer@4.1.0', 'node_modules', 'gpt-tokenizer');

  fs.mkdirSync(konohaResolved, { recursive: true });
  fs.writeFileSync(path.join(konohaResolved, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.37' }));
  fs.mkdirSync(pwReal, { recursive: true });
  fs.writeFileSync(path.join(pwReal, 'package.json'), JSON.stringify({ name: 'playwright', version: '1.64.1' }));
  createPlaywrightCoreFixture(pwCoreReal);
  createGptTokenizerFixture(gptTokReal);

  makeDirLink(pwReal, path.join(konohaEntryNm, 'playwright'));
  makeDirLink(gptTokReal, path.join(konohaEntryNm, 'gpt-tokenizer'));
  makeDirLink(pwCoreReal, path.join(pwEntryNm, 'playwright-core'));

  const konohaSymlink = path.join(storeBase, 'node_modules', 'konoha-mcp');
  makeDirLink(konohaResolved, konohaSymlink);

  if (hostPkgJson) {
    fs.writeFileSync(path.join(storeBase, 'package.json'), JSON.stringify(hostPkgJson, null, 2));
  }

  return { konohaSymlink, konohaResolved, pwCoreReal, gptTokReal };
}

function runSanitizerCli(targetArg?: string): { status: number | null; stdout: string; stderr: string } {
  const args = targetArg !== undefined ? [SANITIZER_MODULE, targetArg] : [SANITIZER_MODULE];
  const res = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function runUnitAndStoreFixtureChecks(): void {
  const { sanitizeInstalledDependencies } = require(SANITIZER_MODULE) as {
    sanitizeInstalledDependencies: (rootDir?: string) => { removed: string[] };
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_sanitize_fixtures_'));
  try {
    // npm hoisted + nested fixture invoked via CLI process.argv[2]
    const npmPrefix = path.join(tmp, 'npm_prefix');
    const npmKonoha = path.join(npmPrefix, 'lib', 'node_modules', 'konoha-mcp');
    const npmNestedGpt = path.join(npmKonoha, 'node_modules', 'gpt-tokenizer');
    const npmHoistedPwCore = path.join(npmPrefix, 'lib', 'node_modules', 'playwright', 'node_modules', 'playwright-core');
    fs.mkdirSync(npmKonoha, { recursive: true });
    fs.writeFileSync(path.join(npmKonoha, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.37' }));
    createGptTokenizerFixture(npmNestedGpt);
    createPlaywrightCoreFixture(npmHoistedPwCore);

    const npmCliRes = runSanitizerCli(npmKonoha);
    assert.strictEqual(npmCliRes.status, 0, `CLI sanitization failed for npm fixture: ${npmCliRes.stderr}`);
    assertPlaywrightCoreSanitized(npmHoistedPwCore, 'npm hoisted playwright-core');
    assertGptTokenizerSanitized(npmNestedGpt, 'npm nested gpt-tokenizer');

    // pnpm <baseRoot>/node_modules/.pnpm
    const pnpmBaseRoot = path.join(tmp, 'pnpm_base_root');
    const baseFixture = createPnpmVirtualStoreFixture(pnpmBaseRoot, {
      name: 'konoha-runtime',
      version: '2.2.37',
      dependencies: { 'konoha-mcp': '2.2.37' }
    });
    const baseRes = sanitizeInstalledDependencies(pnpmBaseRoot);
    assert.strictEqual(baseRes.removed.length, 4, `expected 4 removed items in baseRoot .pnpm, got ${baseRes.removed.length}`);
    assertPlaywrightCoreSanitized(baseFixture.pwCoreReal, 'pnpm baseRoot .pnpm');
    assertGptTokenizerSanitized(baseFixture.gptTokReal, 'pnpm baseRoot .pnpm');

    // Symlinked <prefix>/node_modules/konoha-mcp with sibling <prefix>/node_modules/.pnpm
    const pnpmSymlinkPrefix = path.join(tmp, 'pnpm_symlink_prefix');
    const symFixture = createPnpmVirtualStoreFixture(pnpmSymlinkPrefix, {
      dependencies: { 'konoha-mcp': '2.2.37' }
    });
    const symRes = sanitizeInstalledDependencies(symFixture.konohaSymlink);
    assert.strictEqual(symRes.removed.length, 4, `expected 4 removed items via symlinked konoha-mcp, got ${symRes.removed.length}`);
    assertPlaywrightCoreSanitized(symFixture.pwCoreReal, 'pnpm symlinked prefix');
    assertGptTokenizerSanitized(symFixture.gptTokReal, 'pnpm symlinked prefix');

    // Resolved <prefix>/node_modules/.pnpm/<entry>/node_modules/konoha-mcp via CLI arg
    const pnpmResolvedPrefix = path.join(tmp, 'pnpm_resolved_prefix');
    const resolvedFixture = createPnpmVirtualStoreFixture(pnpmResolvedPrefix);
    const resolvedCli = runSanitizerCli(resolvedFixture.konohaResolved);
    assert.strictEqual(resolvedCli.status, 0, `CLI sanitization failed for resolved .pnpm path: ${resolvedCli.stderr}`);
    assertPlaywrightCoreSanitized(resolvedFixture.pwCoreReal, 'pnpm resolved .pnpm entry');
    assertGptTokenizerSanitized(resolvedFixture.gptTokReal, 'pnpm resolved .pnpm entry');

    // pnpm v11+ global links virtual store (.modules.yaml virtualStoreDir)
    const pnpmV11Home = path.join(tmp, 'pnpm_v11_home');
    const linksRoot = path.join(pnpmV11Home, 'store', 'v11', 'links');
    fs.mkdirSync(path.join(pnpmV11Home, 'store', 'v11', 'files'), { recursive: true });
    const linksKonohaNm = path.join(linksRoot, '@', 'konoha-mcp', '2.2.37', 'hashk', 'node_modules');
    const linksKonoha = path.join(linksKonohaNm, 'konoha-mcp');
    const linksPwNm = path.join(linksRoot, '@', 'playwright', '1.64.1', 'hashp', 'node_modules');
    const linksPw = path.join(linksPwNm, 'playwright');
    const linksPwCore = path.join(linksRoot, '@', 'playwright-core', '1.64.1', 'hashc', 'node_modules', 'playwright-core');
    const linksGpt = path.join(linksRoot, '@', 'gpt-tokenizer', '4.1.0', 'hashg', 'node_modules', 'gpt-tokenizer');
    fs.mkdirSync(linksKonoha, { recursive: true });
    fs.writeFileSync(path.join(linksKonoha, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.37' }));
    fs.mkdirSync(linksPw, { recursive: true });
    fs.writeFileSync(path.join(linksPw, 'package.json'), JSON.stringify({ name: 'playwright', version: '1.64.1' }));
    createPlaywrightCoreFixture(linksPwCore);
    createGptTokenizerFixture(linksGpt);
    makeDirLink(linksPw, path.join(linksKonohaNm, 'playwright'));
    makeDirLink(linksGpt, path.join(linksKonohaNm, 'gpt-tokenizer'));
    makeDirLink(linksPwCore, path.join(linksPwNm, 'playwright-core'));

    const hashedGlobalPrefix = path.join(pnpmV11Home, 'global', 'v11', 'abc123-hash');
    const hashedKonohaLink = path.join(hashedGlobalPrefix, 'node_modules', 'konoha-mcp');
    makeDirLink(linksKonoha, hashedKonohaLink);
    fs.writeFileSync(
      path.join(hashedGlobalPrefix, 'package.json'),
      JSON.stringify({ dependencies: { 'konoha-mcp': '2.2.37' } })
    );
    fs.writeFileSync(
      path.join(hashedGlobalPrefix, 'node_modules', '.modules.yaml'),
      JSON.stringify({ virtualStoreDir: '../../../../store/v11/links' })
    );
    const v11Res = sanitizeInstalledDependencies(hashedKonohaLink);
    assert.strictEqual(v11Res.removed.length, 4, `expected 4 removed items in pnpm v11+ links store, got ${v11Res.removed.length}`);
    assertPlaywrightCoreSanitized(linksPwCore, 'pnpm v11+ links store');
    assertGptTokenizerSanitized(linksGpt, 'pnpm v11+ links store');

    // Negative: external symlink store must never be mutated
    const extStore = path.join(tmp, 'external_store');
    const extKonoha = path.join(extStore, 'konoha-mcp');
    const extPwCore = path.join(extStore, 'playwright-core');
    const extGptTok = path.join(extStore, 'gpt-tokenizer');
    const extPnpm = path.join(extStore, '.pnpm');
    const extPnpmPwCore = path.join(extPnpm, 'playwright-core@1.64.1', 'node_modules', 'playwright-core');
    fs.mkdirSync(extKonoha, { recursive: true });
    fs.writeFileSync(path.join(extKonoha, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.37' }));
    createPlaywrightCoreFixture(extPwCore);
    createGptTokenizerFixture(extGptTok);
    createPlaywrightCoreFixture(extPnpmPwCore);

    const extPrefix = path.join(tmp, 'ext_symlink_prefix');
    const extPrefixKonoha = path.join(extPrefix, 'node_modules', 'konoha-mcp');
    makeDirLink(extKonoha, extPrefixKonoha);
    makeDirLink(extPwCore, path.join(extPrefix, 'node_modules', 'playwright-core'));
    makeDirLink(extGptTok, path.join(extPrefix, 'node_modules', 'gpt-tokenizer'));
    makeDirLink(extPnpm, path.join(extPrefix, 'node_modules', '.pnpm'));

    const extRes = sanitizeInstalledDependencies(extPrefixKonoha);
    assert.deepStrictEqual(extRes.removed, [], 'external symlink store targets must never be removed');
    assertPlaywrightCoreUntouched(extPwCore, 'external symlink playwright-core');
    assertPlaywrightCoreUntouched(extPnpmPwCore, 'external symlink .pnpm playwright-core');
    assertGptTokenizerUntouched(extGptTok, 'external symlink gpt-tokenizer');

    // Negative: ancestor node_modules must never be mutated
    const ancestorRoot = path.join(tmp, 'ancestor_scope');
    const ancestorPwCore = path.join(ancestorRoot, 'node_modules', 'playwright-core');
    const ancestorGptTok = path.join(ancestorRoot, 'node_modules', 'gpt-tokenizer');
    createPlaywrightCoreFixture(ancestorPwCore);
    createGptTokenizerFixture(ancestorGptTok);
    const nestedKonoha = path.join(ancestorRoot, 'nested_pkg', 'node_modules', 'konoha-mcp');
    fs.mkdirSync(nestedKonoha, { recursive: true });
    fs.writeFileSync(path.join(nestedKonoha, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.37' }));

    const ancestorRes = sanitizeInstalledDependencies(nestedKonoha);
    assert.deepStrictEqual(ancestorRes.removed, [], 'ancestor node_modules must never be touched');
    assertPlaywrightCoreUntouched(ancestorPwCore, 'ancestor playwright-core');
    assertGptTokenizerUntouched(ancestorGptTok, 'ancestor gpt-tokenizer');

    // Negative: host project declaring playwright & gpt-tokenizer must stay untouched across all entrypoints
    const hostDeclared = path.join(tmp, 'host_declares_playwright');
    const hostFixture = createPnpmVirtualStoreFixture(hostDeclared, {
      name: 'host-app',
      version: '1.0.0',
      dependencies: {
        'konoha-mcp': '2.2.37',
        playwright: '^1.64.1',
        'gpt-tokenizer': '^4.1.0'
      }
    });
    for (const entry of [hostDeclared, hostFixture.konohaSymlink, hostFixture.konohaResolved]) {
      const hostRes = sanitizeInstalledDependencies(entry);
      assert.deepStrictEqual(hostRes.removed, [], `host-declared project must not mutate .pnpm via ${entry}`);
    }
    assertPlaywrightCoreUntouched(hostFixture.pwCoreReal, 'host-declared playwright .pnpm');
    assertGptTokenizerUntouched(hostFixture.gptTokReal, 'host-declared gpt-tokenizer .pnpm');

    const { runSanitizerBoundaryRegressionChecks } = require('./helpers/custom_installer_security_checks.ts');
    runSanitizerBoundaryRegressionChecks({ tmp, sanitizeInstalledDependencies, createPlaywrightCoreFixture, assertPlaywrightCoreUntouched, makeDirLink });

    console.log('  ok   unit/store fixtures (npm hoisted/nested, pnpm .pnpm + v11 links) & negative isolation checks passed');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
}

function packWithoutLeavingBridge(root: string, packFn: () => void): void {
  const bridgePath = path.join(root, 'bin', 'cli.js');
  const previousBridge = fs.existsSync(bridgePath)
    ? { content: fs.readFileSync(bridgePath), mode: fs.statSync(bridgePath).mode & 0o777 }
    : null;
  try {
    packFn();
  } finally {
    if (previousBridge) {
      fs.writeFileSync(bridgePath, previousBridge.content, { mode: previousBridge.mode });
    } else {
      const { cleanupPackBridge } = require('../scripts/pack_v25_bridge.ts');
      cleanupPackBridge(root);
    }
  }
}

function buildIsolatedCliEnv(homeDir: string, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    KONOHA_HOME: path.join(homeDir, '.konoha'),
    KONOHA_SKILLS_DB_DIR: path.join(homeDir, '.konoha'),
    KONOHA_DB_PATH: path.join(homeDir, '.konoha', 'konoha.db'),
    KONOHA_TEST_SANDBOX: '1',
    KONOHA_SEMANTIC_SEARCH: '0',
    KONOHA_SKIP_UV_INSTALL: '1',
    KONOHA_SKIP_RTK_INSTALL: '1',
    KONOHA_SKIP_FORMA_INSTALL: '1',
    CI: 'true',
    ONNXRUNTIME_NODE_INSTALL: 'skip',
    npm_config_onnxruntime_node_install: 'skip',
    ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip',
    npm_config_onnxruntime_node_install_cuda: 'skip'
  };
  delete env.NODE_PATH;
  delete env.KONOHA_UPGRADE_SOURCE_ROOT;
  delete env.KONOHA_PACK_BRIDGE_SOURCE_ROOT;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function stripKonohaFromPath(rawPath: string): string {
  return rawPath
    .split(path.delimiter)
    .filter((entry) => {
      if (!entry) return false;
      const binName = process.platform === 'win32' ? 'konoha.cmd' : 'konoha';
      return !fs.existsSync(path.join(entry, binName));
    })
    .join(path.delimiter);
}

function locateInstalledPkgRootFromPrefix(prefixDir: string, pm: 'npm' | 'pnpm'): string {
  if (pm === 'npm') {
    const posixPkg = path.join(prefixDir, 'lib', 'node_modules', 'konoha-mcp');
    const winPkg = path.join(prefixDir, 'node_modules', 'konoha-mcp');
    if (fs.existsSync(path.join(posixPkg, 'package.json'))) return posixPkg;
    if (fs.existsSync(path.join(winPkg, 'package.json'))) return winPkg;
    throw new Error(`Could not locate npm konoha-mcp package root under ${prefixDir}`);
  }

  const globalDir = path.join(prefixDir, 'global');
  assert.ok(fs.existsSync(globalDir), `pnpm global dir missing under ${prefixDir}`);
  for (const verEntry of fs.readdirSync(globalDir, { withFileTypes: true })) {
    if (!verEntry.isDirectory()) continue;
    const verRoot = path.join(globalDir, verEntry.name);
    const flatPkg = path.join(verRoot, 'konoha-mcp');
    if (fs.existsSync(path.join(flatPkg, 'package.json'))) return flatPkg;
    for (const hashEntry of fs.readdirSync(verRoot, { withFileTypes: true })) {
      if (!hashEntry.isDirectory() && !hashEntry.isSymbolicLink()) continue;
      const hashedPkg = path.join(verRoot, hashEntry.name, 'node_modules', 'konoha-mcp');
      if (fs.existsSync(path.join(hashedPkg, 'package.json'))) return hashedPkg;
    }
  }
  throw new Error(`Could not locate pnpm konoha-mcp package root under ${prefixDir}`);
}

function verifySanitizedInstalledTree(
  treeRoot: string,
  pkgRoot: string,
  label: string,
  extraWalkRoots: string[] = []
): void {
  const pkgReal = fs.existsSync(pkgRoot) ? fs.realpathSync(pkgRoot) : pkgRoot;
  const pwDir = path.dirname(require.resolve('playwright/package.json', { paths: [pkgReal, pkgRoot, treeRoot] }));
  const pwReal = fs.realpathSync(pwDir);
  const pwCorePkgJson = require.resolve('playwright-core/package.json', {
    paths: [pwReal, pwDir, pkgReal, pkgRoot, treeRoot]
  });
  const pwCoreDir = path.dirname(pwCorePkgJson);
  const gptTokPkgJson = require.resolve('gpt-tokenizer/package.json', { paths: [pkgReal, pkgRoot, treeRoot] });
  const gptTokDir = path.dirname(gptTokPkgJson);

  for (const name of MSEDGE_PS1_FILES) {
    assert.strictEqual(
      fs.existsSync(path.join(pwCoreDir, 'bin', name)),
      false,
      `${label}: ${name} must be removed from resolved playwright-core (${pwCoreDir})`
    );
  }
  assert.ok(
    fs.existsSync(path.join(pwCoreDir, 'bin', 'reinstall_chrome_stable_win.ps1')),
    `${label}: unrelated playwright-core/bin/reinstall_chrome_stable_win.ps1 must stay intact`
  );
  assert.strictEqual(
    shipsAnyFile(path.join(gptTokDir, 'src', 'scraper')),
    false,
    `${label}: gpt-tokenizer/src/scraper must be absent in ${gptTokDir}`
  );
  assert.ok(
    fs.existsSync(path.join(gptTokDir, 'cjs', 'main.js')),
    `${label}: unrelated gpt-tokenizer/cjs/main.js must stay intact`
  );

  for (const walkRoot of [treeRoot, ...extraWalkRoots]) {
    if (!fs.existsSync(walkRoot)) continue;
    const msedgeHits = findMatchingPaths(
      walkRoot,
      (rel) => /playwright-core\/bin\/reinstall_msedge_(?:beta|dev|stable)_win\.ps1$/.test(rel)
    );
    assert.deepStrictEqual(
      msedgeHits,
      [],
      `${label}: tree (${walkRoot}) must not retain any playwright-core msedge ps1 scripts (found: ${msedgeHits.join(', ')})`
    );

    const scraperHits = findMatchingPaths(
      walkRoot,
      (rel, full) => rel.endsWith('gpt-tokenizer/src/scraper') && shipsAnyFile(full)
    );
    assert.deepStrictEqual(
      scraperHits,
      [],
      `${label}: tree (${walkRoot}) must not retain gpt-tokenizer/src/scraper files (found: ${scraperHits.join(', ')})`
    );
  }
}

function runRealInstallerChecks(): void {
  if (process.platform === 'win32') {
    console.log('  ok   bash install.sh real prefix check bypassed on win32 host (covered by install.ps1 checks)');
    return;
  }

  ensureWebBuildPresent({ repoRoot: ROOT });

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_custom_installer_'));
  const packDir = path.join(tmpBase, 'pack');
  try {
    fs.mkdirSync(packDir, { recursive: true });
    packWithoutLeavingBridge(ROOT, () => {
      execFileSync('pnpm', ['pack', '--pack-destination', packDir], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 600000,
        maxBuffer: 64 * 1024 * 1024
      });
    });

    const tgzName = fs.readdirSync(packDir).find((f: string) => f.endsWith('.tgz'));
    assert.ok(tgzName, 'pnpm pack must produce a .tgz archive');
    const tgzPath = path.join(packDir, tgzName);
    console.log(`  ok   packed ${tgzName}`);

    for (const pm of ['npm', 'pnpm'] as const) {
      const pmHome = path.join(tmpBase, `${pm}-home`);
      const prefixDir = path.join(tmpBase, `${pm}-prefix`);
      const runtimeHome = path.join(tmpBase, `${pm}-runtime-home`);
      const outsideCwd = path.join(tmpBase, `${pm}-cwd`);
      fs.mkdirSync(pmHome, { recursive: true });
      fs.mkdirSync(prefixDir, { recursive: true });
      fs.mkdirSync(runtimeHome, { recursive: true });
      fs.mkdirSync(outsideCwd, { recursive: true });

      const cleanPath = stripKonohaFromPath(process.env.PATH || '');
      const installEnv = buildIsolatedCliEnv(pmHome, {
        PATH: cleanPath,
        KONOHA_PM: pm,
        KONOHA_PKG_SPEC: tgzPath,
        KONOHA_SKIP_INIT: '1',
        ...(pm === 'npm'
          ? {
              npm_config_prefix: prefixDir,
              NPM_CONFIG_PREFIX: prefixDir,
              npm_config_cache: path.join(tmpBase, 'npm-cache'),
              PNPM_HOME: undefined
            }
          : {
              PNPM_HOME: prefixDir,
              pnpm_config_store_dir: path.join(tmpBase, 'pnpm-store'),
              pnpm_config_cache_dir: path.join(tmpBase, 'pnpm-cache'),
              npm_config_prefix: undefined,
              NPM_CONFIG_PREFIX: undefined
            })
      });

      const installRes = spawnSync('bash', [INSTALL_SH], {
        cwd: outsideCwd,
        env: installEnv,
        encoding: 'utf8',
        timeout: 1200000,
        maxBuffer: 64 * 1024 * 1024
      });
      assert.strictEqual(
        installRes.status,
        0,
        `install.sh (${pm}) failed with exit ${installRes.status}\nSTDOUT:\n${installRes.stdout}\nSTDERR:\n${installRes.stderr}`
      );

      const pkgRoot = locateInstalledPkgRootFromPrefix(prefixDir, pm);
      assert.ok(fs.existsSync(path.join(pkgRoot, 'dist', 'bin', 'cli.js')), `${pm}: dist/bin/cli.js missing in ${pkgRoot}`);
      const extraRoots = pm === 'pnpm' ? [path.join(tmpBase, 'pnpm-store')] : [];
      verifySanitizedInstalledTree(prefixDir, pkgRoot, `${pm} global prefix`, extraRoots);
      console.log(`  ok   install.sh (${pm}) sanitized global package root at ${pkgRoot}`);

      // Separately run `konoha init --yes --no-project` under an isolated runtime HOME.
      const runtimeEnv = buildIsolatedCliEnv(runtimeHome, {
        PATH: cleanPath,
        npm_config_prefix: undefined,
        NPM_CONFIG_PREFIX: undefined,
        PNPM_HOME: undefined,
        pnpm_config_store_dir: path.join(tmpBase, 'pnpm-store'),
        pnpm_config_cache_dir: path.join(tmpBase, 'pnpm-cache'),
        npm_config_cache: path.join(tmpBase, 'npm-cache')
      });
      const initRes = spawnSync(
        process.execPath,
        [path.join(pkgRoot, 'dist', 'bin', 'cli.js'), 'init', '--yes', '--no-project', '--no-embed'],
        {
          cwd: outsideCwd,
          env: runtimeEnv,
          encoding: 'utf8',
          timeout: 600000,
          maxBuffer: 64 * 1024 * 1024
        }
      );
      assert.strictEqual(
        initRes.status,
        0,
        `${pm} konoha init --yes --no-project failed (exit ${initRes.status})\nSTDOUT:\n${initRes.stdout}\nSTDERR:\n${initRes.stderr}`
      );

      const konohaRuntimeDir = path.join(runtimeHome, '.konoha');
      assert.ok(fs.existsSync(path.join(konohaRuntimeDir, 'konoha.db')), `${pm}: runtime konoha.db missing`);
      assert.ok(fs.existsSync(path.join(konohaRuntimeDir, 'dist', 'bin', 'cli.js')), `${pm}: runtime dist/bin/cli.js missing`);
      verifySanitizedInstalledTree(konohaRuntimeDir, konohaRuntimeDir, `${pm} ~/.konoha runtime`);
      console.log(`  ok   install.sh (${pm}) separate konoha init --yes --no-project runtime verified`);
    }
  } finally {
    rmSyncWithRetry(tmpBase, { recursive: true, force: true });
  }
}

function verifyInstallPs1Parity(): void {
  const shSrc = fs.readFileSync(INSTALL_SH, 'utf8');
  const psSrc = fs.readFileSync(INSTALL_PS1, 'utf8');

  assert.ok(shSrc.includes('--ignore-scripts'), 'install.sh must preserve --ignore-scripts on npm');
  assert.ok(shSrc.includes('--allow-build=onnxruntime-node,protobufjs'), 'install.sh must preserve pnpm allow-build');
  assert.ok(shSrc.includes('ONNXRUNTIME_NODE_INSTALL=skip'), 'install.sh must preserve ONNXRUNTIME_NODE_INSTALL=skip');
  assert.ok(shSrc.includes('postinstall_sanitize.js'), 'install.sh must invoke postinstall_sanitize.js');

  assert.ok(psSrc.includes('--ignore-scripts'), 'install.ps1 must preserve --ignore-scripts on npm');
  assert.ok(psSrc.includes('--allow-build=onnxruntime-node,protobufjs'), 'install.ps1 must preserve pnpm allow-build');
  assert.ok(psSrc.includes("$env:ONNXRUNTIME_NODE_INSTALL = 'skip'"), 'install.ps1 must preserve ONNXRUNTIME_NODE_INSTALL=skip');
  assert.ok(psSrc.includes('npm root -g'), 'install.ps1 must query npm root -g');
  assert.ok(psSrc.includes('pnpm root -g'), 'install.ps1 must query pnpm root -g');
  assert.ok(psSrc.includes('postinstall_sanitize.js'), 'install.ps1 must invoke postinstall_sanitize.js');
  assert.ok(psSrc.includes("$ErrorActionPreference = 'Continue'"), 'install.ps1 must guard 2>$null stderr warnings during root -g lookup');
  assert.ok(
    psSrc.indexOf('postinstall_sanitize.js') < psSrc.indexOf('konoha init --yes'),
    'install.ps1 must run postinstall_sanitize.js before konoha init --yes'
  );

  // Fixture check simulating Windows flat npm layout + Windows pnpm v11+ hashed layout
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_win_ps1_fixture_'));
  try {
    const winNpmPkg = path.join(tmp, 'AppData', 'Roaming', 'npm', 'node_modules', 'konoha-mcp');
    const winNpmPwCore = path.join(tmp, 'AppData', 'Roaming', 'npm', 'node_modules', 'playwright-core');
    fs.mkdirSync(winNpmPkg, { recursive: true });
    fs.writeFileSync(path.join(winNpmPkg, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.37' }));
    createPlaywrightCoreFixture(winNpmPwCore);
    const npmCli = runSanitizerCli(winNpmPkg);
    assert.strictEqual(npmCli.status, 0, `Windows npm layout sanitization failed: ${npmCli.stderr}`);
    assertPlaywrightCoreSanitized(winNpmPwCore, 'Windows npm layout fixture');

    const winPnpmHashDir = path.join(tmp, 'LocalAppData', 'pnpm', 'global', 'v11', 'hash-win-0');
    const winPnpmFixture = createPnpmVirtualStoreFixture(winPnpmHashDir, {
      dependencies: { 'konoha-mcp': '2.2.37' }
    });
    const pnpmCli = runSanitizerCli(winPnpmFixture.konohaSymlink);
    assert.strictEqual(pnpmCli.status, 0, `Windows pnpm hashed layout sanitization failed: ${pnpmCli.stderr}`);
    assertPlaywrightCoreSanitized(winPnpmFixture.pwCoreReal, 'Windows pnpm hashed layout fixture');
    assertGptTokenizerSanitized(winPnpmFixture.gptTokReal, 'Windows pnpm hashed layout fixture');

    const pwshCheck = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
      encoding: 'utf8',
      timeout: 15000
    });
    if (pwshCheck.status === 0) {
      const mockBin = path.join(tmp, 'mock-bin');
      const mockNpmRoot = path.join(tmp, 'mock-npm-root');
      const mockNpmPkg = path.join(mockNpmRoot, 'konoha-mcp');
      const mockNpmPwCore = path.join(mockNpmRoot, 'playwright-core');
      fs.mkdirSync(mockBin, { recursive: true });
      fs.mkdirSync(path.join(mockNpmPkg, 'dist', 'src'), { recursive: true });
      fs.writeFileSync(path.join(mockNpmPkg, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.37' }));
      fs.copyFileSync(SANITIZER_MODULE, path.join(mockNpmPkg, 'dist', 'src', 'postinstall_sanitize.js'));
      createPlaywrightCoreFixture(mockNpmPwCore);

      if (process.platform === 'win32') {
        fs.writeFileSync(
          path.join(mockBin, 'npm.cmd'),
          `@echo off\r\nif "%1"=="root" if "%2"=="-g" (\r\n  echo ${mockNpmRoot}\r\n  exit /b 0\r\n)\r\nexit /b 0\r\n`
        );
      } else {
        fs.writeFileSync(
          path.join(mockBin, 'npm'),
          `#!/bin/sh\nif [ "$1" = "root" ] && [ "$2" = "-g" ]; then\n  printf '%s\\n' "${mockNpmRoot}"\nfi\nexit 0\n`,
          { mode: 0o755 }
        );
      }

      const psRun = spawnSync(
        'pwsh',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', INSTALL_PS1],
        {
          cwd: tmp,
          env: {
            ...process.env,
            PATH: `${mockBin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ''}`,
            KONOHA_PM: 'npm',
            KONOHA_SKIP_INIT: '1'
          },
          encoding: 'utf8',
          timeout: 30000
        }
      );
      assert.strictEqual(
        psRun.status,
        0,
        `pwsh install.ps1 mock run failed (exit ${psRun.status})\nSTDOUT:\n${psRun.stdout}\nSTDERR:\n${psRun.stderr}`
      );
      assertPlaywrightCoreSanitized(mockNpmPwCore, 'pwsh install.ps1 mock npm execution');
      console.log(`  ok   install.ps1 parity verified via pwsh (${(pwshCheck.stdout || '').trim()}) + Windows layout fixtures`);
    } else {
      console.log('  ok   install.ps1 static parity & Windows layout fixtures verified (pwsh not installed on host)');
    }

    if (process.platform !== 'win32') {
      const failBin = path.join(tmp, 'fail-bin');
      const missingSanitizerRoot = path.join(tmp, 'missing-sanitizer-root');
      fs.mkdirSync(failBin, { recursive: true });
      fs.mkdirSync(path.join(missingSanitizerRoot, 'konoha-mcp'), { recursive: true });
      fs.writeFileSync(path.join(missingSanitizerRoot, 'konoha-mcp', 'package.json'), '{"name":"konoha-mcp"}');
      fs.writeFileSync(
        path.join(failBin, 'npm'),
        `#!/bin/sh\nif [ "$1" = "root" ] && [ "$2" = "-g" ]; then\n  printf '%s\\n' "${missingSanitizerRoot}"\nfi\nexit 0\n`,
        { mode: 0o755 }
      );
      const failRun = spawnSync('bash', [INSTALL_SH], {
        cwd: tmp,
        env: {
          ...process.env,
          PATH: `${failBin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ''}`,
          KONOHA_PM: 'npm',
          KONOHA_SKIP_INIT: '1'
        },
        encoding: 'utf8',
        timeout: 15000
      });
      assert.notStrictEqual(failRun.status, 0, 'install.sh must fail loudly (non-zero) when postinstall_sanitize.js is missing');
      assert.match(failRun.stderr || '', /Missing dependency sanitizer/);
      console.log('  ok   install.sh fails loudly when postinstall_sanitize.js is missing');
    }
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
}

function run(): void {
  console.log('Running test_custom_installer_sanitization.ts (Issue #79 Phase 1A)...');
  assert.ok(fs.existsSync(SANITIZER_MODULE), `Missing built sanitizer at ${SANITIZER_MODULE}; run pnpm build:ts first`);
  if (process.platform !== 'win32') {
    execFileSync('bash', ['-n', INSTALL_SH], { stdio: 'pipe' });
  }
  runUnitAndStoreFixtureChecks();
  runRealInstallerChecks();
  verifyInstallPs1Parity();
  console.log('PASS test_custom_installer_sanitization');
}

run();
