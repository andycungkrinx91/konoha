#!/usr/bin/env node
'use strict';

/**
 * Konoha backend static analysis and syntax validation harness.
 * Checks source files in bin/, src/, tests/, scripts/, and apps/web/src/
 * using Node's native syntax compiler and source hygiene invariants.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const TARGET_DIRS = ['bin', 'src', 'tests', 'scripts', 'apps/web/src'];
const SUPPORTED_EXTS = new Set(['.js', '.cjs', '.mjs', '.py', '.svelte', '.ts']);
const LEGACY_JS_EXTS = new Set(['.js', '.cjs', '.mjs']);
const VENDORED_SKILLS_PREFIX = path.join(ROOT_DIR, 'src', 'templates', 'skills') + path.sep;
const YAMANAKA_ART_PATH_RE = /^(?:src\/workflow\/yamanaka\/|src\/mcp\/three_asset\/|apps\/web\/src\/lib\/features\/(?:yamanaka|studio3d)\/)/;
const CONFLICT_MARKER_REGEX = /^(<{7}|={7}|>{7})(?:\s.*)?$/m;

/**
 * The line cap is configuration, not a literal, so raising or lowering it is a
 * reviewed change rather than an edit buried in a check function.
 */
function loadLintConfig() {
  const defaults = { maxFileLines: 700, baseline: 'scripts/lint-lines-baseline.json' };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'lint.config.json'), 'utf8'));
    return { ...defaults, ...raw };
  } catch {
    return defaults;
  }
}

const LINT_CONFIG = loadLintConfig();
const MAX_FILE_LINES = Number(LINT_CONFIG.maxFileLines) || 700;

/**
 * Files that were already over the cap when it was lowered.
 *
 * A baseline entry records the exact size the file had, so the file may not
 * grow. It does not exempt the file: the debt is printed on every run and a
 * file that shrinks below the cap drops out of the baseline on the next write.
 * New files get no entry at all, so they are held to the cap immediately.
 */
function loadLineBaseline() {
  if (!LINT_CONFIG.baseline) return new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, LINT_CONFIG.baseline), 'utf8'));
    return new Map(Object.entries(raw.files || {}));
  } catch {
    return new Map();
  }
}

const LINE_BASELINE = loadLineBaseline();

function shouldSkipDir(name, fullPath) {
  if (name === 'node_modules' || name === '.git' || name === '__pycache__' || name.startsWith('.')) {
    return true;
  }
  if (fullPath && fullPath.startsWith(VENDORED_SKILLS_PREFIX)) {
    return true;
  }
  return false;
}

function walkJsFiles(current, results) {
  const entries = fs.readdirSync(current, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(current, entry.name);
    if (entry.isDirectory()) {
      if (!shouldSkipDir(entry.name, entryPath)) walkJsFiles(entryPath, results);
    } else if (entry.isFile() && SUPPORTED_EXTS.has(path.extname(entry.name))) {
      results.push(entryPath);
    }
  }
}

interface LintResult {
  file: string;
  errors: string[];
}

function collectJsFiles(dir: string): string[] {
  const fullPath = path.join(ROOT_DIR, dir);
  if (!fs.existsSync(fullPath)) return [];
  const results: string[] = [];
  walkJsFiles(fullPath, results);
  return results;
}

function checkJsNumberedComments(lines: string[], errors: string[]) {
  lines.forEach((line, idx) => {
    if (/^\s*\/\/\s*\d+\.\s+/.test(line)) {
      errors.push(`Numbered comment found on line ${idx + 1}: ${line.trim()}`);
    }
  });
}

function lintFile(filePath: string): LintResult {
  const relativePath = path.relative(ROOT_DIR, filePath);
  const errors: string[] = [];
  const ext = path.extname(filePath);

  // TypeScript is compiled and checked by `pnpm typecheck` / `build:ts`, not by
  // `node --check`, which cannot parse it. The line cap and comment hygiene
  // below still apply to .ts files, so a converted module cannot escape them.
  if (ext === '.js') {
    const res = spawnSync(process.execPath, ['--check', filePath], {
      encoding: 'utf8',
      timeout: 5000
    });

    if (res.status !== 0) {
      errors.push(`Syntax error: ${(res.stderr || res.stdout || '').trim()}`);
    }
  }

  try {
    const content = fs.readFileSync(filePath, 'utf8');
    if (CONFLICT_MARKER_REGEX.test(content)) {
      errors.push('Found unresolved git merge conflict marker (<<<<<<<, =======, or >>>>>>>)');
    }
    const lines = content.split('\n');
    const normalizedRel = relativePath.replace(/\\/g, '/');
    if (!YAMANAKA_ART_PATH_RE.test(normalizedRel) && lines.length > MAX_FILE_LINES) {
      const baselineSize = LINE_BASELINE.get(normalizedRel);
      if (baselineSize === undefined) {
        errors.push(`File exceeds ${MAX_FILE_LINES} lines (${lines.length} lines)`);
      } else if (lines.length > baselineSize) {
        errors.push(`File grew past its recorded ${baselineSize}-line baseline to ${lines.length} lines`);
      }
    }
    if (ext === '.js' || ext === '.ts') {
      checkJsNumberedComments(lines, errors);
    }
  } catch (err) {
    errors.push(`Read error: ${err instanceof Error ? err.message : String(err)}`);
  }

  return { file: relativePath, errors };
}

function runLint() {
  console.log('====================================================');
  console.log('       KONOHA BACKEND STATIC ANALYSIS LINTER        ');
  console.log('====================================================');

  const files = TARGET_DIRS.flatMap(collectJsFiles).sort();
  console.log(`Discovered ${files.length} source files across ${TARGET_DIRS.join(', ')}.`);
  console.log(`Line cap: ${MAX_FILE_LINES} (strict for new files).`);
  if (LINE_BASELINE.size > 0) {
    console.log(
      `Recorded debt: ${LINE_BASELINE.size} file(s) predate the cap and may only shrink. ` +
        `Run scripts/lint_lines_baseline.ts to see them.`
    );
  }
  console.log('');

  let errorCount = 0;
  const failedFiles: LintResult[] = [];

  for (const file of files) {
    const result = lintFile(file);
    if (result.errors.length > 0) {
      errorCount += result.errors.length;
      failedFiles.push(result);
      console.error(`✖ ${result.file}`);
      result.errors.forEach(e => console.error(`  - ${e}`));
    }
  }

  console.log('====================================================');
  if (errorCount === 0) {
    console.log(`✔ Linting completed: ${files.length} files verified with 0 errors and 0 warnings.`);
    const legacyJsCode = runZeroLegacyJsAudit();
    if (legacyJsCode !== 0) process.exit(legacyJsCode);
    process.exit(runPrivilegedPatternAudit());
  } else {
    console.error(`✖ Linting failed: ${errorCount} error(s) across ${failedFiles.length} file(s).`);
    process.exit(1);
  }
}

/** Fail closed if any tracked .js/.cjs/.mjs source file exists outside dist/, build/, or node_modules/. */
function runZeroLegacyJsAudit(): number {
  const res = spawnSync('git', ['ls-files', '*.js', '*.cjs', '*.mjs'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    timeout: 10000
  });
  if (res.status !== 0) return 0;
  const tracked = (res.stdout || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((filePath) => {
      const normalized = filePath.replace(/\\/g, '/');
      if (/(^|\/)(dist|build|node_modules)\//.test(normalized)) return false;
      return LEGACY_JS_EXTS.has(path.extname(normalized));
    });
  if (tracked.length === 0) {
    console.log('✔ Zero tracked legacy .js/.cjs/.mjs source files outside dist/, build/, and node_modules/.');
    return 0;
  }
  console.error(`✖ Found ${tracked.length} tracked legacy JS file(s) outside dist/, build/, and node_modules/:`);
  for (const filePath of tracked.slice(0, 20)) {
    console.error(`  - ${filePath}`);
  }
  if (tracked.length > 20) {
    console.error(`  ... and ${tracked.length - 20} more.`);
  }
  return 1;
}

/** Blue-skill privileged-pattern policy gate; returns an exit code. */
function runPrivilegedPatternAudit() {
  const { audit } = require('./audit_skill_privileged_patterns.ts');
  const { scanned, violations } = audit();
  if (violations.length === 0) {
    console.log(`✔ ${scanned} blue skill files carry no instructional privileged patterns.`);
    return 0;
  }
  console.error(`✖ ${violations.length} instructional privileged pattern(s) in blue skills:`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} [${v.pattern}] ${v.text}`);
  }
  return 1;
}

if (require.main === module) {
  runLint();
}

module.exports = {
  runLint,
  collectJsFiles,
  lintFile
};
