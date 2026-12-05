#!/usr/bin/env node
'use strict';

/**
 * reports every thin re-export shim under src/ with its importer count, so the
 * shim migration can be scheduled in measurable batches. Read-only.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SHIM_MARKER = 'thin re-export delegating to';

function listShims() {
  return fs.readdirSync(path.join(ROOT, 'src'))
    .filter((name) => name.endsWith('.ts'))
    .filter((name) => fs.readFileSync(path.join(ROOT, 'src', name), 'utf8').includes(SHIM_MARKER));
}

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listSourceFiles(full, out);
    else if (/\.(ts|svelte)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function main() {
  // Host importers only: package sources carry their own copies and never
  // import the host shims, so counting them hides real dead weight.
  const roots = ['src', 'bin', 'tests', 'apps', 'scripts'].map((d) => path.join(ROOT, d)).filter((d) => fs.existsSync(d));
  const files = roots.flatMap((dir) => listSourceFiles(dir));
  const contents = files.map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));
  const rows = listShims().map((name: string) => {
    const stem = name.replace(/\.ts$/, '');
    const patterns = [`src/${stem}'`, `src/${stem}"`, `src/${stem}.js`, `src/${stem}.ts`, `dist/src/${stem}.js`, `./${stem}'`, `./${stem}"`, `'${stem}'`, `"${stem}"`];
    const importers = contents
      .filter(({ file }) => path.basename(file) !== name || !file.startsWith(path.join(ROOT, 'src')))
      .filter(({ text }) => patterns.some((p) => text.includes(p)))
      .map(({ file }) => path.relative(ROOT, file));
    return { shim: `src/${name}`, importers: importers.length, files: importers.slice(0, 3) };
  });
  rows.sort((a, b) => a.importers - b.importers || a.shim.localeCompare(b.shim));
  const zero = rows.filter((r) => r.importers === 0);
  process.stdout.write(`shims=${rows.length} zero-importer=${zero.length}\n`);
  for (const row of zero.slice(0, 40)) process.stdout.write(`ZERO ${row.shim}\n`);
  for (const row of rows.filter((r) => r.importers > 0).slice(0, 10)) process.stdout.write(`USED ${row.shim} importers=${row.importers} e.g. ${row.files.join(', ')}\n`);
}

if (require.main === module) main();
