#!/usr/bin/env node
'use strict';

/**
 * Give `dist/` the repo roots that compiled `bin/` modules address.
 *
 * `bin/` compiles to `dist/bin/`, and its code addresses the repository the same
 * way the source does: `require('../../src/platform_utils')` from
 * `bin/lib/` means the project's `src/`, and `'../../package.json'` means the
 * project manifest. From `dist/bin/lib/` those relative paths land on
 * `dist/src/` and `dist/package.json`, which do not exist, so every converted
 * module that reads one failed at load time.
 *
 * Linking those two roots keeps a single copy of each (no drift) and lets a
 * conversion stay independent of every other module's state. Directory links use
 * junctions on Windows so no elevation is needed.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const LINKS = [
  { link: path.join(DIST, 'src'), target: path.join(ROOT, 'src') },
  { link: path.join(DIST, 'package.json'), target: path.join(ROOT, 'package.json') }
];

fs.mkdirSync(DIST, { recursive: true });

for (const { link, target } of LINKS) {
  let existing = null;
  try {
    existing = fs.lstatSync(link);
  } catch {
    existing = null;
  }
  if (existing) {
    // A real directory or file here is a previous build's artefact; leave it.
    if (existing.isSymbolicLink()) fs.rmSync(link, { force: true });
    else continue;
  }
  fs.symlinkSync(
    path.relative(path.dirname(link), target),
    link,
    process.platform === 'win32' ? 'junction' : 'dir'
  );
}

console.log(`dist roots linked: ${path.relative(ROOT, LINKS[0].link)}, ${path.relative(ROOT, LINKS[1].link)}`);