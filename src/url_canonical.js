'use strict';

/**
 * Compiled-output shim. The implementation moved to `src/url_canonical.ts` and
 * is emitted to `dist/url_canonical.js` by `pnpm build:ts`; this file keeps
 * every existing `require('./url_canonical')` working, including in the
 * installed mirror where paths are resolved by name.
 *
 * No logic may live here. `tests/test_ts_migration_shims.js` asserts that.
 */
let compiled;
try {
  compiled = require('../dist/url_canonical');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/url_canonical.js. ' +
        'Run `pnpm build:ts` (it also runs automatically before `pnpm test` and `pnpm pack`).'
    );
  }
  throw err;
}

module.exports = compiled;
