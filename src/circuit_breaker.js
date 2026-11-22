'use strict';

/**
 * Compiled-output shim. The implementation moved to `src/circuit_breaker.ts`
 * and is emitted to `dist/circuit_breaker.js` by `pnpm build:ts`.
 *
 * The snake_case alias `global_circuit_registry` existed on the old CommonJS
 * export, so it is re-attached here rather than in the compiled module.
 */
let compiled;
try {
  compiled = require('../dist/circuit_breaker');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/circuit_breaker.js. ' +
        'Run `pnpm build:ts` (it also runs automatically before `pnpm test` and `pnpm pack`).'
    );
  }
  throw err;
}

module.exports = {
  ...compiled,
  global_circuit_registry: compiled.globalCircuitRegistry
};
