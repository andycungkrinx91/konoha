#!/usr/bin/env node
'use strict';

/**
 * Mirror the not-yet-converted `bin/` sources into `dist/bin/`.
 *
 * `bin/` compiles to `dist/bin/`, so a converted module's `require('./sibling')`
 * resolves inside `dist/bin/`. A sibling that is still plain JavaScript is not
 * emitted there, so every converted module importing one failed at load time and
 * conversions had to follow a strict order. Copying the remaining sources makes
 * each conversion independent.
 *
 * `scripts/link_dist_roots.js` runs first and links `dist/src` to the real
 * `src/`, which is what lets a mirrored file keep its `../../src/...` requires.
 * Files with a `.ts` sibling are skipped: their compiled output is authoritative.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'bin');
const TARGET = path.join(ROOT, 'dist', 'bin');

function copyTree(dir) {
  let copied = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const source = path.join(dir, entry.name);
    const target = path.join(TARGET, path.relative(SOURCE, source));
    if (entry.isDirectory()) {
      copied += copyTree(source);
      continue;
    }
    if (!entry.name.endsWith('.js') && !entry.name.endsWith('.json')) continue;
    if (entry.name.endsWith('.js') && fs.existsSync(source.replace(/\.js$/, '.ts'))) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    copied += 1;
  }
  return copied;
}

fs.mkdirSync(TARGET, { recursive: true });
console.log(`mirrored ${copyTree(SOURCE)} runtime file(s) into dist/bin`);
