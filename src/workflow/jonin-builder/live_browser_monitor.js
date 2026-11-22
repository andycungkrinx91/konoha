'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/jonin-builder/live_browser_monitor.ts` and compiles to
 * `dist/workflow/jonin-builder/live_browser_monitor.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/jonin-builder/live_browser_monitor');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/workflow/jonin-builder/live_browser_monitor.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
