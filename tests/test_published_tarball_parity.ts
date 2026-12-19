#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('node:assert/strict');
import type * as fsTypes from 'node:fs';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, execSync } = require('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function quoteShell(value: string): string {
  if (/^[A-Za-z0-9_./:=\\-]+$/.test(value)) {
    return value;
  }
  const escaped = value
    .replace(/[\r\n]+/g, ' ')
    .replace(/\0/g, '')
    .replace(/(\\*)"/g, '$1$1""')
    .replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
}

function runCmd(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'win32') {
    return execSync([quoteShell(cmd), ...args.map(quoteShell)].join(' '), {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 600000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024
    });
  }
  return execFileSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 600000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024
  });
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

function findMatchingPathsInNodeModules(
  nodeModulesRoot: string,
  predicate: (relPath: string, fullPath: string) => boolean
): string[] {
  const hits: string[] = [];
  if (!fs.existsSync(nodeModulesRoot)) return hits;

  const visit = (dir: string) => {
    let entries: fsTypes.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(nodeModulesRoot, full).replace(/\\/g, '/');
      if (predicate(rel, full)) {
        hits.push(rel);
      }
      if (entry.isDirectory()) {
        visit(full);
      }
    }
  };

  visit(nodeModulesRoot);
  return hits;
}

function run(): void {
  console.log('Running test_published_tarball_parity.ts (Issue #73 Phase 2a)...');

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_tarball_parity_'));
  const packDir = path.join(tmpBase, 'pack');
  const npmConsumer = path.join(tmpBase, 'npm-consumer');
  const pnpmConsumer = path.join(tmpBase, 'pnpm-consumer');
  const npmCache = path.join(tmpBase, 'npm-cache');
  const pnpmStore = path.join(tmpBase, 'pnpm-store');
  const pnpmCache = path.join(tmpBase, 'pnpm-cache');

  try {
    fs.mkdirSync(packDir, { recursive: true });
    fs.mkdirSync(npmConsumer, { recursive: true });
    fs.mkdirSync(pnpmConsumer, { recursive: true });

    // Build and pack konoha-mcp into temp dir
    execSync('pnpm build:ts', { cwd: ROOT, stdio: 'inherit', env: process.env });
    packWithoutLeavingBridge(ROOT, () => {
      runCmd('pnpm', ['pack', '--pack-destination', packDir], ROOT);
    });

    const tgzName = fs.readdirSync(packDir).find((f: string) => f.endsWith('.tgz'));
    assert.ok(tgzName, 'pnpm pack must produce a .tgz archive');
    const tgzPath = path.join(packDir, tgzName);
    console.log(`  ok   packed ${tgzName}`);

    const installEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CI: 'true',
      ONNXRUNTIME_NODE_INSTALL: 'skip',
      npm_config_onnxruntime_node_install: 'skip',
      ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip',
      npm_config_onnxruntime_node_install_cuda: 'skip',
      npm_config_cache: npmCache,
      pnpm_config_store_dir: pnpmStore,
      pnpm_config_cache_dir: pnpmCache
    };

    // Install into isolated npm consumer project (zero install lifecycle hooks in konoha-mcp)
    fs.writeFileSync(
      path.join(npmConsumer, 'package.json'),
      JSON.stringify({ name: 'npm-consumer', version: '1.0.0', private: true }, null, 2) + '\n'
    );
    runCmd('npm', ['install', '--no-audit', '--no-fund', tgzPath], npmConsumer, installEnv);
    console.log('  ok   installed tarball into isolated npm consumer');

    // Install into isolated pnpm consumer project (--ignore-scripts)
    fs.writeFileSync(
      path.join(pnpmConsumer, 'package.json'),
      JSON.stringify({ name: 'pnpm-consumer', version: '1.0.0', private: true }, null, 2) + '\n'
    );
    runCmd('pnpm', ['add', '--ignore-scripts', tgzPath], pnpmConsumer, installEnv);
    console.log('  ok   installed tarball into isolated pnpm consumer');

    // Execute konoha --version in both installed consumer projects first so lazy CLI
    // startup sanitization strips playwright-core msedge ps1 scripts automatically.
    for (const [label, consumerDir] of [
      ['npm', npmConsumer],
      ['pnpm', pnpmConsumer]
    ] as const) {
      const binPath = path.join(
        consumerDir,
        'node_modules',
        '.bin',
        process.platform === 'win32' ? 'konoha.cmd' : 'konoha'
      );
      assert.ok(fs.existsSync(binPath), `${label} consumer must expose .bin/konoha`);
      const out = runCmd(binPath, ['--version'], consumerDir, installEnv).trim();
      assert.ok(out.length > 0, `${label} consumer konoha --version must print version`);
    }
    console.log('  ok   konoha --version exited 0 in both npm and pnpm consumers');

    // Assertions across both consumer trees (picomatch, gpt-tokenizer, and playwright-core ps1)
    for (const [label, consumerDir] of [
      ['npm', npmConsumer],
      ['pnpm', pnpmConsumer]
    ] as const) {
      const nmDir = path.join(consumerDir, 'node_modules');
      const picomatchHits = findMatchingPathsInNodeModules(
        nmDir,
        (rel) => /(?:^|\/)node_modules\/picomatch$/.test(`/${rel}`) || rel === 'picomatch'
      );
      assert.deepStrictEqual(
        picomatchHits,
        [],
        `${label} consumer node_modules must not contain picomatch (found: ${picomatchHits.join(', ')})`
      );

      const gptTokenizerHits = findMatchingPathsInNodeModules(
        nmDir,
        (rel) => /(?:^|\/)node_modules\/gpt-tokenizer$/.test(`/${rel}`) || rel === 'gpt-tokenizer'
      );
      assert.deepStrictEqual(
        gptTokenizerHits,
        [],
        `${label} consumer node_modules must not contain gpt-tokenizer (found: ${gptTokenizerHits.join(', ')})`
      );

      const pwScripts = findMatchingPathsInNodeModules(
        nmDir,
        (rel) => /playwright-core\/bin\/reinstall_msedge_(?:beta|dev|stable)_win\.ps1$/.test(rel)
      );
      assert.deepStrictEqual(
        pwScripts,
        [],
        `${label} consumer node_modules must not contain playwright-core msedge ps1 scripts after CLI run (found: ${pwScripts.join(', ')})`
      );
    }
    console.log('  ok   picomatch, gpt-tokenizer, and playwright-core ps1 assertions passed across npm and pnpm');

    // Doc-drift regression protection: active docs must not advertise stale install-time CUDA/ignore-scripts branches
    const activeDocPaths = [
      'README.md',
      'docs/SETUP-CLI.md',
      'docs/VPS-INSTALL.md',
      'docs/MANUAL.md',
      'docs/SECURITY.md',
      'docs/ARCHITECTURE.md'
    ];
    const forbiddenDocPatterns: Array<{ label: string; re: RegExp }> = [
      { label: 'npm i -g --ignore-scripts', re: /npm i -g --ignore-scripts/ },
      { label: 'Linux x64 CUDA 12', re: /Linux x64 CUDA 12/ },
      { label: 'Auto-detect install (CPU or CUDA GPU)', re: /Auto-detect install \(CPU or CUDA GPU\)/ }
    ];
    for (const relDocPath of activeDocPaths) {
      const fullDocPath = path.join(ROOT, relDocPath);
      const docContent = fs.readFileSync(fullDocPath, 'utf8');
      for (const { label, re } of forbiddenDocPatterns) {
        assert.ok(
          !re.test(docContent),
          `${relDocPath} must not contain stale install branch "${label}"`
        );
      }
    }
    console.log('  ok   active docs doc-drift regression checks passed');

    console.log('PASS test_published_tarball_parity');
  } finally {
    rmSyncWithRetry(tmpBase, { recursive: true, force: true });
  }
}

run();
