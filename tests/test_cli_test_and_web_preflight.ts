#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const { printTestDetails } = require('../dist/bin/commands/test');
const { ensureWebBuildPresent } = require('./helpers/web_build_preflight.ts');

function run(): void {
  console.log('Running test_cli_test_and_web_preflight...');

  // Regression: `bin/commands/test.ts` must read `content.count` from list_skills
  // rather than printing `Total indexed: undefined entries`.
  const captured: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    captured.push(String(chunk));
    return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  try {
    printTestDetails('List Skills', {
      result: { content: [{ text: JSON.stringify({ count: 42, skills: [] }) }] }
    });
  } finally {
    process.stdout.write = origWrite;
  }
  const printed = captured.join('');
  const plain = printed.replace(/\x1b\[[0-9;]*m/g, '');
  assert.ok(plain.includes('Total indexed: 42 entries'), `Expected "Total indexed: 42 entries", got: ${plain}`);
  assert.ok(!plain.includes('undefined'), `Output must not contain undefined: ${plain}`);
  console.log('  ✓ bin/commands/test.ts List Skills prints count (never undefined)');

  // Regression: ensureWebBuildPresent auto-builds when apps/web/build/index.js is missing
  // and throws loudly when the build fails (never masking build errors).
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-web-preflight-'));
  try {
    const targetIndex = path.join(tmpDir, 'apps', 'web', 'build', 'index.js');
    let buildCalls = 0;
    const okResult = ensureWebBuildPresent({
      webBuildIndex: targetIndex,
      repoRoot: tmpDir,
      runBuild: () => {
        buildCalls += 1;
        fs.mkdirSync(path.dirname(targetIndex), { recursive: true });
        fs.writeFileSync(targetIndex, 'export default {};\n', 'utf8');
        return { status: 0 } as ReturnType<typeof import('child_process').spawnSync>;
      }
    });
    assert.strictEqual(okResult, true);
    assert.strictEqual(buildCalls, 1, 'must invoke web build once when index.js is missing');
    assert.strictEqual(
      ensureWebBuildPresent({
        webBuildIndex: targetIndex,
        repoRoot: tmpDir,
        runBuild: () => {
          throw new Error('must not rebuild when index.js already exists');
        }
      }),
      true
    );

    const missingIndex = path.join(tmpDir, 'missing', 'index.js');
    assert.throws(
      () => ensureWebBuildPresent({
        webBuildIndex: missingIndex,
        repoRoot: tmpDir,
        runBuild: () => ({ status: 2 } as ReturnType<typeof import('child_process').spawnSync>)
      }),
      /exited with 2/i,
      'must surface build failure loudly instead of masking it'
    );
    console.log('  ✓ ensureWebBuildPresent auto-builds missing web bundle and surfaces failures');
  } finally {
    rmSyncWithRetry(tmpDir, { maxRetries: 10, retryDelayMs: 100 });
  }

  console.log('All test_cli_test_and_web_preflight checks passed!');
}

run();
