#!/usr/bin/env node
'use strict';

/**
 * End-to-end global install verification against the packed tarball.
 *
 *   - `package.json` declares zero install lifecycle hooks (`preinstall`, `install`,
 *     `postinstall`), solely the Option A `globalthis@1.0.9` root override, zero
 *     `bundleDependencies`, and keeps `bin/postinstall.js` absent;
 *   - `pnpm pack` bundles zero third-party packages under `node_modules/` and ships
 *     zero `gpt-tokenizer` or retired OOXML/`cfb` files;
 *   - an isolated `npm install -g` runs the CLI, verifies lazy CLI startup sanitization
 *     strips `playwright-core/bin/reinstall_msedge_*.ps1`, verifies `js-tiktoken`
 *     works while `gpt-tokenizer` and retired packages remain absent, writes PPTX and
 *     XLSX documents from the installed tree, and remains idempotent on reinstall.
 *
 * Intentionally heavy (packs + installs); skipped unless KONOHA_RUN_INSTALL_TEST=1.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: 900000, ...opts });
}

function check() {
  console.log('Running test_global_install...');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  // Zero install lifecycle hooks, Option A single globalthis override, zero bundleDependencies.
  for (const hook of ['preinstall', 'install', 'postinstall']) {
    assert.ok(!pkg.scripts || !pkg.scripts[hook], `package.json must not declare a "${hook}" script`);
  }
  assert.ok(
    !fs.existsSync(path.join(ROOT, 'bin', 'postinstall.js')),
    'bin/postinstall.js must stay deleted'
  );
  assert.deepStrictEqual(
    pkg.overrides,
    { globalthis: 'npm:@socketregistry/globalthis@1.0.9' },
    'package.json#overrides must declare solely globalthis -> npm:@socketregistry/globalthis@1.0.9 (Option A)'
  );
  console.log('  ok   zero install lifecycle hooks and Option A globalthis@1.0.9 root override declared');

  assert.strictEqual(
    pkg.bundleDependencies ?? pkg.bundledDependencies,
    undefined,
    'package.json must not declare bundleDependencies'
  );
  console.log('  ok   zero bundleDependencies declared');

  // Pack via pnpm so zero third-party packages bundle under node_modules/.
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
      [],
      `tarball must bundle zero third-party packages under package/node_modules/, found: ${bundledRootPkgs.join(', ')}`
    );
    assert.ok(
      !entries.includes('gpt-tokenizer'),
      'tarball must not ship any gpt-tokenizer files or patches'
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
    console.log(`  ok   packed ${tgz} (${(fs.statSync(tgzPath).size / 1048576).toFixed(1)}M, 0 bundled third-party packages)`);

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

    // The installed tree carries js-tiktoken (zero gpt-tokenizer, zero retired OOXML engines)
    // and lazy CLI startup sanitization stripped playwright-core msedge ps1 scripts.
    const pkgPath = path.join(prefix, 'lib', 'node_modules', 'konoha-mcp');
    assert.ok(
      !fs.existsSync(path.join(pkgPath, 'node_modules', 'gpt-tokenizer')),
      'installed tree must not contain gpt-tokenizer'
    );
    const jsTiktokenLite = require.resolve('js-tiktoken/lite', { paths: [pkgPath] });
    const jsTiktokenRanks = require.resolve('js-tiktoken/ranks/cl100k_base', { paths: [pkgPath] });
    assert.ok(fs.existsSync(jsTiktokenLite) && fs.existsSync(jsTiktokenRanks), 'installed tree must resolve js-tiktoken');
    const pwCorePkg = require.resolve('playwright-core/package.json', { paths: [pkgPath] });
    const pwCoreBin = path.join(path.dirname(pwCorePkg), 'bin');
    for (const ps1 of ['reinstall_msedge_beta_win.ps1', 'reinstall_msedge_dev_win.ps1', 'reinstall_msedge_stable_win.ps1']) {
      assert.ok(
        !fs.existsSync(path.join(pwCoreBin, ps1)),
        `lazy CLI startup sanitization must remove playwright-core/bin/${ps1}`
      );
    }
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
    console.log('  ok   installed tree resolves js-tiktoken, strips playwright-core ps1 scripts, and carries no gpt-tokenizer or retired OOXML engine');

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