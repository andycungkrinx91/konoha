#!/usr/bin/env node
'use strict';

/**
 * Upgrade failure reporting and Playwright isolation guards.
 * The upgrade must name the step that failed, keep the recovery marker, and
 * exit nonzero; the E2E config must refuse any data root outside temp.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const { withUpgradeStep } = require(path.join(REPO_ROOT, 'dist', 'bin', 'commands', 'upgrade.js'));

async function run() {
  console.log('Running upgrade step reporting tests...');

  const ok = await withUpgradeStep('runtime install', () => 'done');
  assert.strictEqual(ok, 'done', 'a successful step must return its value unchanged');

  let caught;
  try {
    await withUpgradeStep('client-path migration', () => { throw new Error('EPERM: cannot write config'); });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof Error, 'a failing step must rethrow');
  assert.match(caught.message, /^Upgrade step failed: client-path migration: EPERM/, 'the error must name the failed step');
  assert.ok(caught.cause instanceof Error, 'the original error must be preserved as cause');

  let syncCaught;
  try {
    await withUpgradeStep('rtk and aislop deploy', () => { throw new Error('shim repair failed'); });
  } catch (err) {
    syncCaught = err;
  }
  assert.match(syncCaught.message, /rtk and aislop deploy/, 'synchronous throws must be labelled too');

  const upgradeSrc = fs.readFileSync(path.join(REPO_ROOT, 'bin', 'commands', 'upgrade.ts'), 'utf8');
  for (const step of ['runtime install', 'runtime install verification', 'client configuration (skill sync, command deploy)', 'client-path migration', 'rtk and aislop deploy']) {
    assert.ok(upgradeSrc.includes(`withUpgradeStep('${step}'`), `upgrade must label the "${step}" step`);
  }
  assert.ok(upgradeSrc.includes('Recovery marker retained'), 'a failed upgrade must state that the recovery marker is retained');
  console.log('  ok   upgrade steps are named, cause preserved, marker retention stated');

  const configSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps', 'web', 'playwright.config.ts'), 'utf8');
  assert.ok(configSrc.includes("assertInsideTemp('E2E database path'"), 'E2E database path must be temp-bounded');
  assert.ok(configSrc.includes("assertInsideTemp('E2E live-agents path'"), 'E2E live-agents path must be temp-bounded');
  assert.ok(configSrc.includes("assertInsideTemp('E2E auth path'"), 'E2E auth path must be temp-bounded');
  assert.ok(configSrc.includes('reuseExistingServer: false'), 'the web server must never be reused');
  assert.ok(!/process\.env\.KONOHA_DB_PATH \|\|/.test(configSrc), 'an inherited KONOHA_DB_PATH must never win');
  console.log('  ok   Playwright config rejects out-of-temp data roots');

  console.log('\nUpgrade step reporting tests passed.\n');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});