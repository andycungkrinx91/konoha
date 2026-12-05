
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const deployUtils = require('../../src/deploy_utils');
const { fileExists } = require('@konoha/kernel');
const { PROJECT_ROOT, SKILLS_DB_DIR, INSTALL_BUILD_MIGRATE_TIMEOUT_MS } = require('./paths');
const { getCliVersion } = require('./format');
const { header, log, info, success, warn, error } = require('./format');

function checkWebUiPackageCandidate(cand: string): string | null {
  return deployUtils.isKonohaWebUiSourceDir(cand) ? cand : null;
}

function findWebUiSourceDir(): string | null {
  const webDir = deployUtils.resolveWebUiDir({ preferSources: true });
  if (webDir && deployUtils.isKonohaWebUiSourceDir(webDir)) return webDir;

  const candidates = [
    path.join(PROJECT_ROOT, 'apps', 'web'),
    path.join(SKILLS_DB_DIR, 'apps', 'web'),
    path.resolve(process.cwd(), 'apps', 'web'),
    path.resolve(process.cwd())
  ];
  for (const cand of candidates) {
    const found = checkWebUiPackageCandidate(cand);
    if (found) return found;
  }
  return null;
}

function installWebUiDeps(
  webDir: string,
  hasPnpm: boolean,
  isWin: boolean,
  buildEnv: Record<string, string | undefined>
): void {
  info(`Installing apps/web dependencies in ${webDir}...`);
  const pmCmd = hasPnpm ? 'pnpm install' : 'npm install';
  try {
    execSync(pmCmd, { cwd: webDir, stdio: 'inherit', shell: isWin, env: buildEnv, timeout: INSTALL_BUILD_MIGRATE_TIMEOUT_MS });
  } catch (_) {
    try {
      execSync('npm install', { cwd: webDir, stdio: 'inherit', shell: isWin, env: buildEnv, timeout: INSTALL_BUILD_MIGRATE_TIMEOUT_MS });
    } catch (e) {
    const _msg = e instanceof Error ? e.message : String(e);
      warn(`Could not install apps/web dependencies: ${_msg}`);
    }
  }
}

function refreshInstalledRuntimeCopy(webDir: string): void {
  const installedBuild = path.join(SKILLS_DB_DIR, 'apps', 'web', 'build');
  if (path.resolve(webDir) === path.resolve(path.dirname(installedBuild))) return;

  try {
    if (!fs.existsSync(installedBuild)) fs.mkdirSync(installedBuild, { recursive: true });
    fs.cpSync(path.join(webDir, 'build'), installedBuild, { recursive: true, force: true });
    const destWebDir = path.join(SKILLS_DB_DIR, 'apps', 'web');
    const destWebPkg = path.join(destWebDir, 'package.json');
    const currentVersion = getCliVersion();
    fs.writeFileSync(destWebPkg, JSON.stringify({ name: 'konoha-web', version: currentVersion, type: 'module', private: true }, null, 2) + '\n');
    fs.writeFileSync(path.join(installedBuild, 'package.json'), '{\n  "type": "module"\n}\n');
    info(`Installed runtime UI refreshed: ${installedBuild}`);
  } catch (_) { /* intentional fallback */ }
}

function checkPnpmAvailable(isWin: boolean): boolean {
  try {
    execSync(isWin ? 'where pnpm' : 'which pnpm', { stdio: 'ignore' });
    return true;
  } catch (_) {
    return false;
  }
}

async function cmdUiBuild() {
  header('Building Konoha Web UI (SvelteKit + Node Adapter)');
  const webDir = findWebUiSourceDir();
  const hasSources = Boolean(webDir && checkWebUiPackageCandidate(webDir));

  if (!hasSources || !webDir) {
    const installedHandler = path.join(SKILLS_DB_DIR, 'apps', 'web', 'build', 'handler.js');
    if (fileExists(installedHandler)) {
      info('Web UI sources not found in current directory, but pre-built UI is ready:');
      log(`    ↳ Build:   ${installedHandler}`);
      success('Pre-built Konoha Web UI is healthy and ready to serve.');
      return;
    }
    const prebuiltDir = deployUtils.resolveWebUiDir({ preferSources: false });
    if (prebuiltDir && deployUtils.isKonohaWebUiBuildDir(prebuiltDir)) {
      refreshInstalledRuntimeCopy(prebuiltDir);
      success('Pre-built Konoha Web UI synced and ready to serve.');
      return;
    }
    error(`Konoha SvelteKit Web UI sources not found (looked in: ${PROJECT_ROOT}/apps/web and ${SKILLS_DB_DIR}/apps/web).`);
    process.exit(1);
  }

  try {
    const isWin = process.platform === 'win32';
    const { env: buildEnv } = deployUtils.resolveCompatibleNodeEnv(process.env);
    delete buildEnv.NO_COLOR;
    delete process.env.NO_COLOR;
    const hasPnpm = checkPnpmAvailable(isWin);

    const isZeroDep = fileExists(path.join(webDir, 'scripts', 'build.js'));
    const viteBin = path.join(webDir, 'node_modules', '.bin', isWin ? 'vite.cmd' : 'vite');
    if (!isZeroDep && !fileExists(viteBin)) {
      installWebUiDeps(webDir, hasPnpm, isWin, buildEnv);
    }

    info('Running build in apps/web...');
    const buildCmd = hasPnpm ? 'pnpm run build' : 'npm run build';
    try {
      execSync(buildCmd, { cwd: webDir, stdio: 'inherit', shell: isWin, env: buildEnv, timeout: INSTALL_BUILD_MIGRATE_TIMEOUT_MS });
    } catch (_) {
      execSync('npm run build', { cwd: webDir, stdio: 'inherit', shell: isWin, env: buildEnv, timeout: INSTALL_BUILD_MIGRATE_TIMEOUT_MS });
    }

    refreshInstalledRuntimeCopy(webDir);
    success('Production build completed in apps/web/build/');
  } catch (err) {
    const _msg = err instanceof Error ? err.message : String(err);
    error(`Build failed: ${_msg}`);
    process.exit(1);
  }
}

export { cmdUiBuild, checkWebUiPackageCandidate, findWebUiSourceDir };
