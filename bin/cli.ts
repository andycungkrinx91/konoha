#!/usr/bin/env node
'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as CliAppApi from '@konoha/cli';

if (process.env.FORCE_COLOR && process.env.NO_COLOR) {
  delete process.env.NO_COLOR;
}

const REQUIRED_NODE_MAJOR = 24;
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (!Number.isFinite(nodeMajor) || nodeMajor < REQUIRED_NODE_MAJOR) {
  process.stderr.write(
    `Konoha requires Node.js >= ${REQUIRED_NODE_MAJOR}.0.0 (found ${process.versions.node}).\n` +
    `Install Node ${REQUIRED_NODE_MAJOR}: https://nodejs.org/\n`
  );
  process.exit(1);
}

const { loadWorkspacePackage } = require('../src/workspace_pkg') as {
  loadWorkspacePackage: <T>(packageName: string, workspaceDirName: string) => T;
};
const cliApp = loadWorkspacePackage<typeof CliAppApi>('@konoha/cli', 'apps/cli');

function sanitizeInstalledDependenciesBestEffort(): void {
  const pkgRoot = path.resolve(__dirname, '..', '..');
  if (fs.existsSync(path.join(pkgRoot, 'pnpm-workspace.yaml'))) return;
  try {
    const sanitizer = require('../src/postinstall_sanitize') as {
      sanitizeInstalledDependencies?: (rootDir?: string) => { removed: string[] };
    };
    if (typeof sanitizer.sanitizeInstalledDependencies === 'function') {
      sanitizer.sanitizeInstalledDependencies(pkgRoot);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[cli:sanitize] WARNING: dependency sanitization failed; flagged playwright-core scripts may remain: ${msg}\n`
    );
  }
}

const cliEntryFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
const invokedAsCli = /bin[\\/]cli\.js$/.test(cliEntryFile);
if (require.main === module || invokedAsCli) {
  sanitizeInstalledDependenciesBestEffort();
  void cliApp.runCliEntrypoint(process.argv.slice(2));
}

export = cliApp.cli;
