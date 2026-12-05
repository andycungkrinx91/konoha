#!/usr/bin/env node
'use strict';

/**
 * Guards the Pure TypeScript zero-shim compiled-output layout (Phases 2–4).
 *
 * Every `.ts` source file under `src/` and `bin/` must:
 *   1. Have NO sibling `.js` shim in `src/` or `bin/`.
 *   2. Emit its compiled artifact directly to `dist/src/<rel>.js` or `dist/bin/<rel>.js`.
 *   3. Keep core entrypoints loadable directly from `dist/src/` and `dist/bin/`.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const BIN = path.join(ROOT, 'bin');
const DIST = path.join(ROOT, 'dist');

const TREES = [
  { name: 'src', root: SRC, distRoot: path.join(DIST, 'src') },
  { name: 'bin', root: BIN, distRoot: path.join(DIST, 'bin') }
];

function walkTsFiles(dir: string, relPrefix = '', out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'templates' || entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walkTsFiles(full, rel, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(rel.slice(0, -3));
    }
  }
  return out;
}

function main() {
  let checked = 0;
  for (const { name, root, distRoot } of TREES) {
    const bases = walkTsFiles(root);
    assert.ok(bases.length > 0, `expected .ts modules under ${name}/`);
    for (const base of bases) {
      const legacyShim = path.join(root, `${base}.js`);
      assert.strictEqual(
        fs.existsSync(legacyShim),
        false,
        `legacy .js shim must not exist: ${name}/${base}.js`
      );
      const compiled = path.join(distRoot, `${base}.js`);
      assert.strictEqual(
        fs.existsSync(compiled),
        true,
        `missing compiled output for ${name}/${base}.ts at dist/${name}/${base}.js`
      );
      checked++;
    }
  }

  // Spot-check direct loading of compiled entrypoints without any shims.
  const manifestMod = require(path.join(DIST, 'src', 'mcp', 'manifest.js'));
  assert.ok(manifestMod && typeof manifestMod === 'object', 'dist/src/mcp/manifest.js must load cleanly');
  const pathsMod = require(path.join(DIST, 'bin', 'lib', 'paths.js'));
  assert.ok(pathsMod && typeof pathsMod === 'object', 'dist/bin/lib/paths.js must load cleanly');

  console.log(`✔ Zero-shim compiled layout verified across ${checked} TypeScript modules in src/ and bin/.`);
}

main();
