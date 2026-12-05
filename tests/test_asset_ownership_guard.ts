#!/usr/bin/env node
'use strict';

/**
 * tests/test_asset_ownership_guard.js — One asset has one producer.
 *
 * `generate_premium_flow_gifs.js` and `generate_tokubetsu_flow_webp.js` both wrote the
 * same seven filenames at different canvases, so running the stale generator replaced
 * committed assets and `test_all_assets_webp.js` then failed with a canvas mismatch —
 * which reads like a corrupt asset rather than the wrong producer. The guard refuses
 * the write and names the owner.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  TOKUBETSU_OWNER,
  TOKUBETSU_OWNED,
  isTokubetsuOwned,
  assertWritableByPremium
} = require('../scripts/lib/asset_ownership.ts');
const { validateAnimatedWebP } = require('../dist/src/workflow/tokubetsu-scribe/document_engine');

const ROOT = path.resolve(__dirname, '..');
const PREMIUM_GENERATOR = path.join(ROOT, 'scripts', 'generate_premium_flow_gifs.ts');

function run() {
  console.log('Running test_asset_ownership_guard tests...');

  const owned = Object.keys(TOKUBETSU_OWNED);
  assert.strictEqual(owned.length, 7, `the tokubetsu generator owns exactly 7 assets, got ${owned.length}`);

  for (const name of owned) {
    assert.ok(isTokubetsuOwned(name), `${name} must be recognised as tokubetsu-owned`);
    assert.ok(isTokubetsuOwned(`${name}.webp`), `${name}.webp must resolve to the same owner`);

    // Failing case: the stale generator must refuse, and say who owns the asset.
    assert.throws(
      () => assertWritableByPremium(`${name}.webp`),
      (err) => err.message.includes(TOKUBETSU_OWNER) && err.message.includes('refusing to write'),
      `${name}.webp must be refused with the owning script named`
    );
  }

  // A name it does not own is still writable, so the guard cannot be confused with a
  // blanket refusal.
  assert.doesNotThrow(() => assertWritableByPremium('konoha-some-other-flow.webp'),
    'a name outside the owned set must pass');

  // Wiring: every save in the generator goes through the guard. A bare `saveAsset(frames,`
  // call would write an owned asset without asking, which is the bug this test exists for.
  const generator = fs.readFileSync(PREMIUM_GENERATOR, 'utf8');
  const bareCalls = generator.split('\n')
    .filter((line) => /saveAsset\(frames,/.test(line) && !/saveOwnedAsset\(frames,/.test(line));
  assert.deepStrictEqual(bareCalls, [],
    `every save must route through saveOwnedAsset, found: ${bareCalls.join(' | ')}`);
  assert.ok(/require\('\.\/lib\/asset_ownership(\.ts)?'\)/.test(generator), 'the generator must import the ownership guard');

  // Reality check: a committed asset the guard protects must actually be at the canvas the
  // owner declares. If these drift, the guard is protecting the wrong numbers.
  let checked = 0;
  for (const [name, canvas] of Object.entries(TOKUBETSU_OWNED)) {
    const file = path.join(ROOT, 'assets', `${name}.webp`);
    if (!fs.existsSync(file)) continue;
    const val = validateAnimatedWebP(file);
    const { width, height } = canvas as { width: number; height: number };
    assert.strictEqual(val.valid, true, `assets/${name}.webp must be a valid WebP`);
    assert.strictEqual(val.canvasWidth, width, `assets/${name}.webp width must match the declared owner canvas`);
    assert.strictEqual(val.canvasHeight, height, `assets/${name}.webp height must match the declared owner canvas`);
    checked++;
  }
  assert.ok(checked > 0, 'at least one owned asset must exist to verify against');

  console.log(`  ✓ ${owned.length} owned asset(s) refused, ${checked} committed asset(s) match the declared canvas`);
  console.log('All test_asset_ownership_guard tests passed!');
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

module.exports = { run };
