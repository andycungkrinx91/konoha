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

function rewriteCompiledBinSpecifiers(dir) {
  let rewritten = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      rewritten += rewriteCompiledBinSpecifiers(full);
      continue;
    }
    if (!entry.name.endsWith('.js')) continue;
    const relDir = path.dirname(path.relative(TARGET, full));
    const depth = (relDir === '.' || relDir === '') ? 0 : relDir.split(path.sep).length;
    const up = '../'.repeat(depth + 1);
    const deeper = '../'.repeat(depth + 2);
    const escapedUp = up.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(require(?:\\.resolve)?\\s*\\(\\s*)(['"])${escapedUp}(src(?:\\/[^'"]*)?|package\\.json)\\2(\\s*\\))`, 'g');
    const original = fs.readFileSync(full, 'utf8');
    const updated = original
      .split('\n')
      .map((line) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return line;
        return line.replace(pattern, `$1$2${deeper}$3$2$4`);
      })
      .join('\n');
    if (updated !== original) {
      fs.writeFileSync(full, updated, 'utf8');
      rewritten += 1;
    }
  }
  return rewritten;
}

fs.mkdirSync(TARGET, { recursive: true });
const mirrored = copyTree(SOURCE);
const rewritten = rewriteCompiledBinSpecifiers(TARGET);
console.log(`mirrored ${mirrored} runtime file(s) into dist/bin (rewrote ${rewritten} compiled module(s))`);
