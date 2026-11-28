#!/usr/bin/env node
'use strict';

/**
 * Records which files were already over the configured line cap.
 *
 * The cap is enforced strictly for every file that has no entry here, so new
 * code can never exceed it. Existing oversized files keep their current size as
 * a ceiling and may only shrink. Run with --write after a split to lower the
 * recorded sizes; entries that drop under the cap disappear.
 *
 * Usage: node scripts/lint_lines_baseline.ts [--write]
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const TARGET_DIRS = ['bin', 'src', 'tests', 'scripts', 'apps/web/src'];
const SUPPORTED_EXTS = new Set(['.js', '.py', '.svelte', '.ts']);
const VENDORED_SKILLS_PREFIX = path.join(ROOT_DIR, 'src', 'templates', 'skills') + path.sep;

function loadConfig() {
  const defaults = { maxFileLines: 700, baseline: 'scripts/lint-lines-baseline.json' };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'lint.config.json'), 'utf8'));
    return { ...defaults, ...raw };
  } catch {
    return defaults;
  }
}

const CONFIG = loadConfig();
const MAX_FILE_LINES = Number(CONFIG.maxFileLines) || 700;

function shouldSkipDir(name, fullPath) {
  if (name === 'node_modules' || name === '.git' || name === '__pycache__' || name.startsWith('.')) {
    return true;
  }
  return Boolean(fullPath && fullPath.startsWith(VENDORED_SKILLS_PREFIX));
}

function walk(current: string, out: string[]): string[] {
  let entries;
  try {
    entries = fs.readdirSync(current, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const entryPath = path.join(current, entry.name);
    if (entry.isDirectory()) {
      if (!shouldSkipDir(entry.name, entryPath)) walk(entryPath, out);
    } else if (entry.isFile() && SUPPORTED_EXTS.has(path.extname(entry.name))) {
      out.push(entryPath);
    }
  }
  return out;
}

function measure(): Record<string, number> {
  const oversized: Record<string, number> = {};
  for (const dir of TARGET_DIRS) {
    const full = path.join(ROOT_DIR, dir);
    if (!fs.existsSync(full)) continue;
    for (const file of walk(full, [])) {
      let content;
      try {
        content = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const count = content.split('\n').length;
      if (count > MAX_FILE_LINES) {
        oversized[path.relative(ROOT_DIR, file)] = count;
      }
    }
  }
  return oversized;
}

function main() {
  const oversized = measure();
  const entries = Object.entries(oversized).sort((a, b) => b[1] - a[1]);
  const totalExcess = entries.reduce((sum, [, size]) => sum + (size - MAX_FILE_LINES), 0);

  console.log(`Line cap: ${MAX_FILE_LINES}`);
  console.log(`Files above the cap: ${entries.length}`);
  console.log(`Total lines above the cap: ${totalExcess}`);
  if (entries.length > 0) {
    console.log('\nLargest offenders:');
    for (const [file, size] of entries.slice(0, 10)) {
      console.log(`  ${String(size).padStart(5)}  ${file}`);
    }
  }

  if (!process.argv.includes('--write')) {
    console.log('\nDry run. Pass --write to update the baseline.');
    return 0;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    maxFileLines: MAX_FILE_LINES,
    count: entries.length,
    totalExcessLines: totalExcess,
    files: Object.fromEntries(entries)
  };
  const target = path.join(ROOT_DIR, CONFIG.baseline);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`\nWrote ${entries.length} entries to ${CONFIG.baseline}`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { measure, MAX_FILE_LINES };
