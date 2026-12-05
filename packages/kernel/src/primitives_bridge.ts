/**
 * Internal resolver for @konoha/primitives so @konoha/kernel works both under
 * workspace linking (node_modules/@konoha/primitives) and unpacked npm tarballs.
 */

import * as path from 'node:path';
import type * as PrimitivesNamespace from '@konoha/primitives';

let cachedPrimitives: typeof PrimitivesNamespace | null = null;

export function loadPrimitives(): typeof PrimitivesNamespace {
  if (cachedPrimitives) return cachedPrimitives;
  try {
    cachedPrimitives = require('@konoha/primitives') as typeof PrimitivesNamespace;
    return cachedPrimitives;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'MODULE_NOT_FOUND') {
      const distFallback = path.resolve(__dirname, '..', '..', 'primitives', 'dist', 'index.js');
      cachedPrimitives = require(distFallback) as typeof PrimitivesNamespace;
      return cachedPrimitives;
    }
    throw err;
  }
}
