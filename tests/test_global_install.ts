#!/usr/bin/env node
'use strict';

/**
 * End-to-end global install verification against the packed tarball.
 *
 *   - `package.json` keeps `preinstall`, `install`, and `bin/postinstall.js` absent,
 *     and wires `postinstall` solely to `dist/src/postinstall_sanitize.js` (exits 0
 *     even when `dist/` is absent);
 *   - `bundleDependencies` declares only `gpt-tokenizer`, so `pnpm pack` bundles no
 *     other root package under `node_modules/` and ships zero files under
 *     `gpt-tokenizer/src/scraper` or retired OOXML/`cfb` packages;
 *   - an isolated `npm install -g` runs the CLI, verifies the installed tree keeps
 *     `gpt-tokenizer/src/scraper` files and retired packages absent, writes PPTX and
 *     XLSX documents from the installed tree, and remains idempotent on reinstall.
 *
 * Intentionally heavy (packs + installs); skipped unless KONOHA_RUN_INSTALL_TEST=1.
 */

const assert = require('assert');
import type * as fsTypes from 'node:fs';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: 900000, ...opts });
}

// Empty directories left by patches ship no code; recurse to check for actual entries.
function shipsAnyFile(target: string): boolean {
  let st: fsTypes.Stats;
  try {
    st = fs.lstatSync(target);
  } catch {
    return false;
  }
  if (!st.isDirectory()) return true;
  return fs
    .readdirSync(target, { withFileTypes: true })
    .some((entry: fsTypes.Dirent) => shipsAnyFile(path.join(target, entry.name)));
}

function check() {
  console.log('Running test_global_install...');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  // Issue #73: preinstall/install remain absent; postinstall runs only the
  // zero-network, zero-eval dependency sanitizer (`dist/src/postinstall_sanitize.js`).
  for (const hook of ['preinstall', 'install']) {
    assert.ok(!pkg.scripts || !pkg.scripts[hook], `package.json must not declare a "${hook}" script`);
  }
  assert.ok(
    pkg.scripts && typeof pkg.scripts.postinstall === 'string' && pkg.scripts.postinstall.includes('dist/src/postinstall_sanitize.js'),
    'package.json postinstall must wire dist/src/postinstall_sanitize.js'
  );
  {
    const noDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_gpostinstall_nodist_'));
    try {
      const res = spawnSync(pkg.scripts.postinstall, { cwd: noDistDir, shell: true, encoding: 'utf8' });
      assert.strictEqual(
        res.status,
        0,
        `postinstall must exit 0 when dist/ does not exist (got ${res.status}): ${res.stderr || ''}`
      );
    } finally {
      fs.rmSync(noDistDir, { recursive: true, force: true });
    }
  }
  assert.ok(
    !fs.existsSync(path.join(ROOT, 'bin', 'postinstall.js')),
    'bin/postinstall.js must stay deleted'
  );
  console.log('  ok   only postinstall_sanitize hook declared');

  // Issue #73: only gpt-tokenizer is bundled so its patched tree ships to all consumers.
  assert.deepStrictEqual(
    pkg.bundleDependencies ?? pkg.bundledDependencies,
    ['gpt-tokenizer'],
    'package.json must bundle only gpt-tokenizer'
  );
  console.log('  ok   only gpt-tokenizer bundleDependencies declared');

  // Pack via pnpm so only the workspace-patched gpt-tokenizer bundles under node_modules/.
  const packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pack_'));
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_gprefix_'));
  const npmCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_gcache_'));
  const npmEnv = {
    ...process.env,
    npm_config_allow_scripts: '',
    npm_config_cache: process.env.npm_config_cache || npmCacheDir,
    ONNXRUNTIME_NODE_INSTALL: 'skip',
    npm_config_onnxruntime_node_install: 'skip',
    ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip',
    npm_config_onnxruntime_node_install_cuda: 'skip'
  };
  try {
    sh('pnpm', ['pack', '--pack-destination', packDir], { cwd: ROOT });
    const tgz = fs.readdirSync(packDir).find((f) => f.endsWith('.tgz'));
    assert.ok(tgz, 'pnpm pack must produce a tarball');
    const tgzPath = path.join(packDir, tgz);

    const entries = sh('tar', ['-tzf', tgzPath]);
    const entryLines = entries
      .split(/\r?\n/)
      .map((line: string) => line.trim().replace(/^\.\//, ''))
      .filter(Boolean);
    assert.ok(entries.includes('package/dist/bin/cli.js'), 'tarball must ship dist/bin/cli.js');
    assert.ok(entries.includes('package/dist/src/migrate.js'), 'tarball must ship dist/src/');

    const bundledRootPkgs = [
      ...new Set(
        entryLines
          .filter((entry: string) => entry.startsWith('package/node_modules/'))
          .map((entry: string) => {
            const rel = entry.slice('package/node_modules/'.length);
            const parts = rel.split('/').filter(Boolean);
            if (parts.length === 0) return '';
            return parts[0].startsWith('@') && parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0];
          })
          .filter(Boolean)
      )
    ].sort();
    assert.deepStrictEqual(
      bundledRootPkgs,
      ['gpt-tokenizer'],
      `tarball must bundle only gpt-tokenizer under package/node_modules/, found: ${bundledRootPkgs.join(', ')}`
    );

    // Inspect tar -tvzf modes so an empty scraper/ directory entry is not mistaken for a shipped file.
    const scraperTarFiles = sh('tar', ['-tvzf', tgzPath])
      .split(/\r?\n/)
      .map((line: string) => line.trim())
      .filter(Boolean)
      .filter((line: string) => {
        if (line.startsWith('d')) return false;
        const entryField = line.split(' -> ')[0];
        return /(?:^|\s)\.?\/?package\/node_modules\/gpt-tokenizer\/src\/scraper(?:\/|$)/.test(entryField);
      });
    assert.deepStrictEqual(
      scraperTarFiles,
      [],
      `tarball must not ship files under package/node_modules/gpt-tokenizer/src/scraper (found: ${scraperTarFiles.join('; ')})`
    );
    for (const retired of ['pptxgenjs', 'xlsx-populate', 'cfb', 'jszip', 'image-size']) {
      assert.ok(
        !entries.includes(`package/node_modules/${retired}/`),
        `tarball must not ship retired node_modules/${retired}`
      );
    }
    assert.ok(
      !entries.includes('package/bin/postinstall.js'),
      'tarball must not ship the deleted postinstall script'
    );
    console.log(`  ok   packed ${tgz} (${(fs.statSync(tgzPath).size / 1048576).toFixed(1)}M, only gpt-tokenizer bundled)`);

    // Global install into an isolated prefix without audit/funding prompts or NuGet ORT downloads.
    sh('npm', ['install', '-g', '--prefix', prefix, tgzPath, '--no-audit', '--no-fund', '--loglevel=error'], {
      cwd: prefix,
      env: npmEnv
    });

    const binDir = path.join(prefix, 'bin');
    const cli = path.join(binDir, 'konoha');
    assert.ok(fs.existsSync(cli), 'install must link the konoha binary');

    // The CLI actually runs from the installed tree.
    const version = sh(cli, ['--version'], { cwd: prefix }).trim();
    assert.match(version, /\d+\.\d+\.\d+/, `installed CLI must report a version, got "${version}"`);
    console.log(`  ok   installed CLI reports ${version}`);

    // The installed tree bundles only gpt-tokenizer (zero src/scraper files) and no retired OOXML engine.
    const pkgPath = path.join(prefix, 'lib', 'node_modules', 'konoha-mcp');
    const installedGptTokenizerDir = path.join(pkgPath, 'node_modules', 'gpt-tokenizer');
    assert.ok(
      fs.existsSync(path.join(installedGptTokenizerDir, 'package.json')),
      'installed tree must contain bundled gpt-tokenizer'
    );
    assert.ok(
      !shipsAnyFile(path.join(installedGptTokenizerDir, 'src', 'scraper')),
      'installed konoha-mcp/node_modules/gpt-tokenizer/src/scraper must not ship any files'
    );
    assert.ok(
      !fs.existsSync(path.join(pkgPath, 'node_modules', 'cfb')),
      'installed tree must not contain a bundled cfb'
    );
    for (const retired of ['pptxgenjs', 'xlsx-populate']) {
      assert.ok(
        !fs.existsSync(path.join(pkgPath, 'node_modules', retired)),
        `installed tree must not contain retired ${retired}`
      );
    }
    console.log('  ok   installed tree bundles only clean gpt-tokenizer and carries no retired OOXML engine');

    // Native PPTX export works from the installed copy (the real user-visible path).
    const pptxOut = path.join(prefix, 'probe.pptx');
    sh(process.execPath, ['-e', `
      const { presentationCreate } = require(${JSON.stringify(path.join(pkgPath, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'doc_engine_presentation.js'))});
      presentationCreate({
        output_path: ${JSON.stringify(pptxOut)},
        title: 'Probe',
        slides: [{ layout: 'content', title: 'Installed Slide', body: ['Native OOXML'] }]
      }).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
    `]);
    assert.ok(fs.statSync(pptxOut).size > 3000, 'installed tree must be able to write a PPTX');
    console.log('  ok   installed tree writes a PPTX');

    // Native XLSX export works from the installed copy without third-party workbook deps.
    const xlsxOut = path.join(prefix, 'probe.xlsx');
    sh(process.execPath, ['-e', `
      const { spreadsheetCreate } = require(${JSON.stringify(path.join(pkgPath, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'doc_engine_spreadsheet.js'))});
      spreadsheetCreate({
        output_path: ${JSON.stringify(xlsxOut)},
        sheets: [{ name: 'Sheet1', headers: ['Status'], rows: [['ok']] }]
      }).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
    `]);
    assert.ok(fs.statSync(xlsxOut).size > 1000, 'installed tree must be able to write an XLSX');
    console.log('  ok   installed tree writes an XLSX');

    // Reinstall over the same prefix must stay clean (idempotent).
    sh('npm', ['install', '-g', '--prefix', prefix, tgzPath, '--no-audit', '--no-fund', '--loglevel=error'], {
      cwd: prefix,
      env: npmEnv
    });
    assert.strictEqual(sh(cli, ['--version'], { cwd: prefix }).trim(), version, 'reinstall must not break the binary');
    console.log('  ok   reinstall is idempotent');

    console.log('All global install checks passed');
  } finally {
    fs.rmSync(packDir, { recursive: true, force: true });
    fs.rmSync(prefix, { recursive: true, force: true });
    fs.rmSync(npmCacheDir, { recursive: true, force: true });
  }
}

if (process.env.KONOHA_RUN_INSTALL_TEST !== '1') {
  console.log('SKIP test_global_install (set KONOHA_RUN_INSTALL_TEST=1 to pack and install)');
  process.exit(0);
}

try {
  check();
} catch (err) {
  const errMsg = err instanceof Error ? err.message : String(err);
  const errStderr = (err as { stderr?: unknown })?.stderr;
  console.error(`FAIL test_global_install: ${errMsg}`);
  if (errStderr) console.error(String(errStderr).slice(0, 2000));
  process.exit(1);
}