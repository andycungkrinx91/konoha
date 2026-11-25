'use strict';

/**
 * Compiled-output shim for src/task_notification_bus.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/task_notification_bus');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/task_notification_bus.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
