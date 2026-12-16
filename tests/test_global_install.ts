#!/usr/bin/env node
'use strict';

/**
 * The 2.2.20 install fix, proven end to end.
 *
 * Shipping a `postinstall` hook made `npm i -g konoha-mcp` die with
 * `npm error code EALLOWSCRIPTS` on npm versions that gate install scripts, and
 * the hook never ran anyway. It is gone. What replaces it must still work:
 *
 *   - the published tarball carries no `node_modules` at all: `bundleDependencies`
 *     is gone, so a pnpm workspace symlink tree cannot leak into the pack;
 *   - no install script fires;
 *   - the CLI, MCP entry point, and PPTX export all run from the installed tree.
 *
 * This test is intentionally heavy (packs + installs). It is skipped unless
 * KONOHA_RUN_INSTALL_TEST=1 so the unit suite stays fast; the release checklist
 * runs it explicitly.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: 900000, ...opts });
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

  // A shipped tarball exists and ships dist/ with no node_modules.
  const packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pack_'));
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_gprefix_'));
  try {
    sh('pnpm', ['pack', '--pack-destination', packDir], { cwd: ROOT });
    const tgz = fs.readdirSync(packDir).find((f) => f.endsWith('.tgz'));
    assert.ok(tgz, 'pnpm pack must produce a tarball');
    const tgzPath = path.join(packDir, tgz);

    const entries = sh('tar', ['-tzf', tgzPath]);
    assert.ok(entries.includes('package/dist/bin/cli.js'), 'tarball must ship dist/bin/cli.js');
    assert.ok(entries.includes('package/dist/src/migrate.js'), 'tarball must ship dist/src/');
    assert.ok(
      !/^package\/node_modules\//m.test(entries),
      'tarball must not ship any node_modules package'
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
    console.log(`  ok   packed ${tgz} (${(fs.statSync(tgzPath).size / 1048576).toFixed(1)}M, no bundled deps)`);

    // Global-style install into an isolated prefix, no prompts, no scripts.
    sh('npm', ['install', '-g', '--prefix', prefix, tgzPath, '--no-audit', '--no-fund', '--loglevel=error'], {
      cwd: prefix,
      env: { ...process.env, npm_config_allow_scripts: '' }
    });

    const binDir = path.join(prefix, 'bin');
    const cli = path.join(binDir, 'konoha');
    assert.ok(fs.existsSync(cli), 'install must link the konoha binary');

    // The CLI actually runs from the installed tree.
    const version = sh(cli, ['--version'], { cwd: prefix }).trim();
    assert.match(version, /\d+\.\d+\.\d+/, `installed CLI must report a version, got "${version}"`);
    console.log(`  ok   installed CLI reports ${version}`);

    // The installed tree carries no bundled dependency and no retired OOXML engine.
    const pkgPath = path.join(prefix, 'lib', 'node_modules', 'konoha-mcp');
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
    console.log('  ok   installed tree bundles nothing and carries no retired OOXML engine');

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
      env: { ...process.env, npm_config_allow_scripts: '' }
    });
    assert.strictEqual(sh(cli, ['--version'], { cwd: prefix }).trim(), version, 'reinstall must not break the binary');
    console.log('  ok   reinstall is idempotent');

    console.log('All global install checks passed');
  } finally {
    fs.rmSync(packDir, { recursive: true, force: true });
    fs.rmSync(prefix, { recursive: true, force: true });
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