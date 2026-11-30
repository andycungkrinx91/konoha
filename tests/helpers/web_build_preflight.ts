'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

export interface EnsureWebBuildOptions {
  webBuildIndex?: string;
  repoRoot?: string;
  skip?: boolean;
  runBuild?: typeof spawnSync;
}

function ensureWebBuildPresent(options: EnsureWebBuildOptions = {}): boolean {
  const repoRoot = options.repoRoot || path.resolve(__dirname, '..', '..');
  const webBuildIndex = options.webBuildIndex || path.join(repoRoot, 'apps', 'web', 'build', 'index.js');
  if (options.skip || fs.existsSync(webBuildIndex)) {
    return true;
  }

  console.log('[PREFLIGHT] apps/web/build/index.js missing — running pnpm --dir apps/web run build...');
  const runner = options.runBuild || spawnSync;
  const isWin = process.platform === 'win32';
  const res = runner(isWin ? 'pnpm.cmd' : 'pnpm', ['--dir', 'apps/web', 'run', 'build'], {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: isWin
  });

  if (res.error) {
    throw new Error(
      `Missing apps/web/build/index.js and automatic 'pnpm build:web' failed to start (${res.error.message}). Run 'pnpm build:web' manually.`
    );
  }
  if (res.status !== 0 || !fs.existsSync(webBuildIndex)) {
    throw new Error(
      `Missing apps/web/build/index.js and automatic 'pnpm build:web' exited with ${res.status ?? 'unknown'}. Fix the web build or run 'pnpm build:web' manually.`
    );
  }
  return true;
}

module.exports = { ensureWebBuildPresent };
