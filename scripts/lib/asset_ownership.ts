'use strict';

/**
 * Which generator owns which committed asset.
 *
 * `generate_tokubetsu_flow_webp.js` renders the seven tokubetsu workflow assets from
 * 1200x675 / 1200x760 CSS canvases at deviceScaleFactor 2, which is the size
 * `tests/test_all_assets_webp.js` pins. `generate_premium_flow_gifs.js` writes the same
 * seven filenames at its own canvas, so running the stale generator replaces committed
 * assets and the gate then reports a canvas mismatch — which reads like a broken asset
 * rather than the wrong producer.
 */

const TOKUBETSU_OWNER = 'scripts/generate_tokubetsu_flow_webp.ts';

const TOKUBETSU_OWNED = Object.freeze({
  'konoha-orchestration-flow': Object.freeze({ width: 2400, height: 1350 }),
  'konoha-anbu-flow': Object.freeze({ width: 2400, height: 1520 }),
  'konoha-akatsuki-flow': Object.freeze({ width: 2400, height: 1520 }),
  'konoha-jonin-flow': Object.freeze({ width: 2400, height: 1520 }),
  'konoha-kage-gate': Object.freeze({ width: 2400, height: 1520 }),
  'konoha-qa-flow': Object.freeze({ width: 2400, height: 1520 }),
  'konoha-telegram-flow': Object.freeze({ width: 2400, height: 1520 })
});

function basenameOf(name) {
  return String(name || '').replace(/\.(webp|gif)$/i, '');
}

function isTokubetsuOwned(name) {
  return Object.prototype.hasOwnProperty.call(TOKUBETSU_OWNED, basenameOf(name));
}

/** Throws rather than overwriting an asset another generator owns. */
function assertWritableByPremium(name) {
  const base = basenameOf(name);
  if (!isTokubetsuOwned(base)) return;
  const canvas = TOKUBETSU_OWNED[base];
  throw new Error(
    `refusing to write assets/${base}: ${TOKUBETSU_OWNER} owns it at ${canvas.width}x${canvas.height}. ` +
    `This generator is stale for that asset; run ${TOKUBETSU_OWNER} instead.`
  );
}

/** Save through `saveFn` only after the ownership check, so a stale generator fails
 * before it writes rather than after it has replaced a committed asset. */
function saveOwnedAsset(frames, name, saveFn) {
  assertWritableByPremium(name);
  return saveFn(frames, name);
}

module.exports = {
  TOKUBETSU_OWNER,
  TOKUBETSU_OWNED,
  isTokubetsuOwned,
  assertWritableByPremium,
  saveOwnedAsset
};
