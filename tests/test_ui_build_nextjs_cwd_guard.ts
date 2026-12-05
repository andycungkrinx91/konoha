#!/usr/bin/env node
'use strict';

/**
 * Regression proof that `konoha ui build` and `resolveWebUiDir()` never hijack an
 * unrelated Next.js project in `process.cwd()` (even when `public/` and `scripts.build`
 * are present), verify Konoha SvelteKit package identity, and prefer Konoha's own UI paths.
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const deployUtils = require(path.join(REPO_ROOT, 'dist', 'src', 'deploy_utils.js'));
const uiBuild = require(path.join(REPO_ROOT, 'dist', 'bin', 'lib', 'ui_build.js'));

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function createNextJsFixture(dir: string, opts: { spoofKonohaName?: boolean } = {}): void {
  fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'public', 'index.html'), '<html><body>Next.js app</body></html>\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'next.config.mjs'), 'export default {};\n', 'utf8');
  writeJson(path.join(dir, 'package.json'), {
    name: opts.spoofKonohaName ? 'konoha-web' : 'test-build-claude',
    private: true,
    scripts: {
      dev: 'next dev',
      build: 'node -e "require(\'fs\').writeFileSync(\'HIJACKED_NEXT_BUILD\', \'1\')"'
    },
    dependencies: {
      next: '^15.0.0',
      react: '^19.0.0'
    }
  });
  if (opts.spoofKonohaName) {
    fs.mkdirSync(path.join(dir, 'src', 'routes'), { recursive: true });
  }
}

function createIsolatedCliTree(tmpRoot: string): string {
  const cliRoot = path.join(tmpRoot, 'isolated-konoha-pkg');
  fs.mkdirSync(cliRoot, { recursive: true });
  const repoPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as Record<string, unknown>;
  writeJson(path.join(cliRoot, 'package.json'), { name: repoPkg.name, version: repoPkg.version, private: true });
  fs.cpSync(path.join(REPO_ROOT, 'bin'), path.join(cliRoot, 'bin'), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'dist'), path.join(cliRoot, 'dist'), { recursive: true });

  const nmSrc = path.join(REPO_ROOT, 'node_modules');
  const nmDest = path.join(cliRoot, 'node_modules');
  fs.mkdirSync(nmDest, { recursive: true });
  for (const entry of fs.readdirSync(nmSrc, { withFileTypes: true })) {
    if (entry.name === '@konoha') continue;
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(path.join(nmSrc, entry.name), path.join(nmDest, entry.name), entry.isDirectory() || entry.isSymbolicLink() ? linkType : 'file');
  }
  const konohaScopeSrc = path.join(nmSrc, '@konoha');
  const konohaScopeDest = path.join(nmDest, '@konoha');
  const pkgRootDest = path.join(cliRoot, 'packages');
  fs.mkdirSync(konohaScopeDest, { recursive: true });
  fs.mkdirSync(pkgRootDest, { recursive: true });
  if (fs.existsSync(konohaScopeSrc)) {
    for (const pkgEntry of fs.readdirSync(konohaScopeSrc)) {
      const realPkg = fs.realpathSync(path.join(konohaScopeSrc, pkgEntry));
      const destPkg = path.join(pkgRootDest, pkgEntry);
      fs.mkdirSync(destPkg, { recursive: true });
      if (fs.existsSync(path.join(realPkg, 'package.json'))) {
        fs.copyFileSync(path.join(realPkg, 'package.json'), path.join(destPkg, 'package.json'));
      }
      if (fs.existsSync(path.join(realPkg, 'dist'))) {
        fs.cpSync(path.join(realPkg, 'dist'), path.join(destPkg, 'dist'), { recursive: true });
      }
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(destPkg, path.join(konohaScopeDest, pkgEntry), linkType);
    }
  }
  return cliRoot;
}

function runCliUiBuild(
  cliRoot: string,
  cwd: string,
  homeDir: string,
  extraEnv: Record<string, string> = {}
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [path.join(cliRoot, 'dist', 'bin', 'cli.js'), 'ui', 'build'], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      NO_COLOR: '1',
      ...extraEnv
    }
  });
}

function run(): void {
  console.log('Running test_ui_build_nextjs_cwd_guard...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-ui-nextjs-guard-'));
  const origCwd = process.cwd();

  try {
    const nextjsAppDir = path.join(tmpRoot, 'test-build-claude');
    const nextjsMonorepoDir = path.join(tmpRoot, 'next-monorepo');
    const spoofedNextjsDir = path.join(tmpRoot, 'spoofed-next');
    const sandboxHome = path.join(tmpRoot, 'home');
    fs.mkdirSync(sandboxHome, { recursive: true });

    createNextJsFixture(nextjsAppDir);
    createNextJsFixture(path.join(nextjsMonorepoDir, 'apps', 'web'));
    createNextJsFixture(spoofedNextjsDir, { spoofKonohaName: true });

    // Unit guards must reject every Next.js directory shape and accept repo apps/web
    assert.strictEqual(deployUtils.isKonohaWebUiSourceDir(nextjsAppDir), false, 'Next.js cwd must fail source validation');
    assert.strictEqual(deployUtils.isKonohaWebUiBuildDir(nextjsAppDir), false, 'Next.js public/index.html must fail build validation');
    assert.strictEqual(
      deployUtils.isKonohaWebUiSourceDir(path.join(nextjsMonorepoDir, 'apps', 'web')),
      false,
      'Next.js apps/web must fail source validation'
    );
    assert.strictEqual(
      deployUtils.isKonohaWebUiSourceDir(spoofedNextjsDir),
      false,
      'Spoofed Next.js project with konoha-web name must still be rejected'
    );
    assert.strictEqual(
      deployUtils.isKonohaWebUiSourceDir(path.join(REPO_ROOT, 'apps', 'web')),
      true,
      'Repository apps/web must pass SvelteKit Konoha Web UI source validation'
    );

    process.chdir(nextjsAppDir);
    assert.strictEqual(uiBuild.checkWebUiPackageCandidate(nextjsAppDir), null, 'checkWebUiPackageCandidate must reject Next.js cwd');
    const resolvedFromNextCwd = deployUtils.resolveWebUiDir({ preferSources: true, cwd: nextjsAppDir, homeDir: sandboxHome });
    assert.strictEqual(
      path.resolve(resolvedFromNextCwd || ''),
      path.resolve(REPO_ROOT, 'apps', 'web'),
      'resolveWebUiDir must prefer repo apps/web over Next.js cwd'
    );
    const resolvedFromFind = uiBuild.findWebUiSourceDir();
    assert.strictEqual(
      path.resolve(resolvedFromFind || ''),
      path.resolve(REPO_ROOT, 'apps', 'web'),
      'findWebUiSourceDir must return repo apps/web, never Next.js cwd'
    );
    console.log('  ✓ Resolver and source validator rejected Next.js cwd and selected Konoha SvelteKit UI');

    // End-to-end CLI proof using an isolated Konoha tree without apps/web sources
    const cliRoot = createIsolatedCliTree(tmpRoot);

    // Negative path: no Konoha Web UI installed anywhere -> fail cleanly instead of running next build
    const emptyPrefix = path.join(tmpRoot, 'empty-npm-prefix');
    fs.mkdirSync(emptyPrefix, { recursive: true });
    const missingUiRes = runCliUiBuild(cliRoot, nextjsAppDir, sandboxHome, {
      npm_config_prefix: emptyPrefix,
      NPM_CONFIG_PREFIX: emptyPrefix
    });
    assert.notStrictEqual(missingUiRes.status, 0, 'konoha ui build must exit non-zero when no Konoha Web UI exists');
    assert.strictEqual(
      fs.existsSync(path.join(nextjsAppDir, 'HIJACKED_NEXT_BUILD')),
      false,
      'Next.js build script in cwd must never be executed when Konoha UI is missing'
    );

    // Prebuilt runtime in ~/.konoha/apps/web -> succeeds without touching Next.js cwd
    const installedBuildDir = path.join(sandboxHome, '.konoha', 'apps', 'web', 'build');
    fs.mkdirSync(installedBuildDir, { recursive: true });
    fs.writeFileSync(path.join(installedBuildDir, 'handler.js'), 'export const handler = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(installedBuildDir, 'build-meta.json'), JSON.stringify({ version: '2.2.26' }), 'utf8');
    const prebuiltRes = runCliUiBuild(cliRoot, nextjsAppDir, sandboxHome);
    assert.strictEqual(prebuiltRes.status, 0, `Expected prebuilt fallback exit 0, got: ${prebuiltRes.stderr || prebuiltRes.stdout}`);
    assert.ok(
      String(prebuiltRes.stdout).includes('Pre-built Konoha Web UI is healthy'),
      'Expected pre-built Konoha Web UI status message'
    );
    assert.strictEqual(
      fs.existsSync(path.join(nextjsAppDir, 'HIJACKED_NEXT_BUILD')),
      false,
      'Pre-built fallback must never execute Next.js build in cwd'
    );

    // Isolated SvelteKit Konoha Web UI in cliRoot/apps/web -> builds Konoha UI from Next.js cwd and syncs ~/.konoha
    const isolatedWebDir = path.join(cliRoot, 'apps', 'web');
    fs.mkdirSync(path.join(isolatedWebDir, 'src', 'routes'), { recursive: true });
    fs.mkdirSync(path.join(isolatedWebDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(isolatedWebDir, 'svelte.config.js'), 'export default {};\n', 'utf8');
    fs.writeFileSync(
      path.join(isolatedWebDir, 'vite.config.ts'),
      "import { sveltekit } from '@sveltejs/kit/vite';\nexport default { plugins: [sveltekit()] };\n",
      'utf8'
    );
    writeJson(path.join(isolatedWebDir, 'package.json'), {
      name: 'konoha-web',
      version: '2.2.26',
      private: true,
      type: 'module',
      scripts: { build: 'node scripts/build.js' }
    });
    fs.writeFileSync(
      path.join(isolatedWebDir, 'scripts', 'build.js'),
      [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        "import { fileURLToPath } from 'node:url';",
        "const here = path.dirname(fileURLToPath(import.meta.url));",
        "const out = path.join(here, '..', 'build');",
        "fs.mkdirSync(out, { recursive: true });",
        "fs.writeFileSync(path.join(out, 'handler.js'), '// sveltekit-konoha-marker\\n', 'utf8');",
        "fs.writeFileSync(path.join(out, 'build-meta.json'), JSON.stringify({ version: '2.2.26' }), 'utf8');"
      ].join('\n'),
      'utf8'
    );
    const builtRes = runCliUiBuild(cliRoot, nextjsAppDir, sandboxHome);
    assert.strictEqual(builtRes.status, 0, `Expected Konoha Web UI build exit 0, got: ${builtRes.stderr || builtRes.stdout}`);
    assert.strictEqual(
      fs.existsSync(path.join(nextjsAppDir, 'HIJACKED_NEXT_BUILD')),
      false,
      'Building Konoha Web UI from Next.js cwd must never trigger Next.js build'
    );
    const syncedHandler = fs.readFileSync(path.join(sandboxHome, '.konoha', 'apps', 'web', 'build', 'handler.js'), 'utf8');
    assert.ok(syncedHandler.includes('sveltekit-konoha-marker'), 'Synced ~/.konoha/apps/web/build must come from Konoha Web UI');
    console.log('  ✓ End-to-end CLI ui build from Next.js cwd built Konoha SvelteKit UI without hijacking cwd');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log('\nAll test_ui_build_nextjs_cwd_guard tests passed!');
}

run();
