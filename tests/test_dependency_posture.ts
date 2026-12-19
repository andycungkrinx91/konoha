// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

console.log('Running test_dependency_posture: supply-chain invariants...');

const pkg = JSON.parse(read('package.json'));
const lock = read('pnpm-lock.yaml');
const workspace = read('pnpm-workspace.yaml');

// lodash must be gone. It only ever reached the tree through xlsx-populate, where it
//    was replaced by an in-patch shim; `template` was the eval sink Socket flagged.
assert.ok(!/^\s{2}lodash@/m.test(lock), 'pnpm-lock.yaml must not resolve any lodash version');
assert.ok(!lock.includes('/lodash/'), 'pnpm-lock.yaml must not reference a lodash package path');
assert.ok(!(pkg.dependencies || {}).lodash && !(pkg.devDependencies || {}).lodash, 'lodash must not be a direct dependency');
console.log('  ok   lodash absent from manifest and lockfile');

// The OOXML writers are native: no workbook or deck library, no patch, no browser bundle.
for (const removed of ['pptxgenjs', 'xlsx-populate']) {
  assert.ok(!(pkg.dependencies || {})[removed], `${removed} must not be a dependency`);
  assert.ok(!(pkg.bundleDependencies || []).includes(removed), `${removed} must not be bundled`);
  assert.ok(!workspace.includes(removed), `pnpm-workspace.yaml must not patch ${removed}`);
  assert.ok(!fs.existsSync(path.join(ROOT, 'node_modules', removed)), `${removed} must not be installed`);
}
for (const patch of ['patches/pptxgenjs@4.0.1.patch', 'patches/xlsx-populate@1.21.0.patch']) {
  assert.ok(!fs.existsSync(path.join(ROOT, patch)), `${patch} must be deleted`);
}
assert.ok(!fs.existsSync(path.join(ROOT, 'patches', 'jszip@3.10.2.patch')), 'jszip patch must be deleted with its consumers');
assert.ok(!fs.existsSync(path.join(ROOT, 'patches', 'string_decoder@1.3.0.patch')), 'string_decoder patch must be deleted with its consumers');
console.log('  ok   pptxgenjs and xlsx-populate are gone with their patches and browser bundles');

// gpt-tokenizer is retired in favor of pure-JS js-tiktoken@1.0.21 (zero scraper/vm sinks, no bundling needed).
assert.ok(!(pkg.dependencies || {})['gpt-tokenizer'], 'gpt-tokenizer must not be a dependency');
assert.ok(!/^\s{2}gpt-tokenizer@/m.test(lock) && !lock.includes('gpt-tokenizer@'), 'pnpm-lock.yaml must not reference gpt-tokenizer');
assert.ok(!workspace.includes('gpt-tokenizer'), 'pnpm-workspace.yaml must not patch gpt-tokenizer');
assert.ok(!fs.existsSync(path.join(ROOT, 'patches', 'gpt-tokenizer@4.1.0.patch')), 'patches/gpt-tokenizer@4.1.0.patch must be deleted');
assert.ok(!fs.existsSync(path.join(ROOT, 'node_modules', 'gpt-tokenizer')), 'gpt-tokenizer must not be installed');

// Walk js-tiktoken to verify zero dynamic-execution sinks in shipped tokenizer scripts.
const SINK_PATTERN = /(^|[^A-Za-z0-9_.$])Function\s*\(|(^|[^A-Za-z0-9_.$])eval\s*\(|require\(\s*['"]vm['"]\s*\)|runIn(New)?Context\s*\(/;
const SCRIPT_EXT = /\.(js|cjs|mjs)$/;
function walkScripts(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkScripts(full, out);
    else if (SCRIPT_EXT.test(entry.name)) out.push(full);
  }
  return out;
}
{
  const jsTiktokenLink = path.join(ROOT, 'node_modules', 'js-tiktoken');
  assert.ok(fs.existsSync(jsTiktokenLink), 'js-tiktoken must be installed to validate its shipped tree');
  const jsTiktokenReal = fs.realpathSync(jsTiktokenLink);
  assert.ok(fs.existsSync(path.join(jsTiktokenReal, 'package.json')), 'js-tiktoken/package.json must exist');
  const jsTiktokenScripts = walkScripts(jsTiktokenReal);
  assert.ok(jsTiktokenScripts.length > 0, 'js-tiktoken must contain compiled JS scripts to inspect');
  for (const file of jsTiktokenScripts) {
    const hit = SINK_PATTERN.exec(fs.readFileSync(file, 'utf8'));
    assert.ok(!hit, `${path.relative(ROOT, file)} must not ship a dynamic-execution sink (found ${hit && hit[0].trim()})`);
  }
}
console.log('  ok   gpt-tokenizer retired and js-tiktoken@1.0.21 ships zero dynamic-execution sinks');

// Zero install lifecycle scripts, zero bundleDependencies, and single globalthis override in package.json.
for (const hook of ['preinstall', 'install', 'postinstall']) {
  assert.ok(!pkg.scripts || !pkg.scripts[hook], `package.json must not declare a "${hook}" lifecycle script`);
}
assert.ok(
  (!pkg.bundleDependencies || pkg.bundleDependencies.length === 0) &&
    (!pkg.bundledDependencies || pkg.bundledDependencies.length === 0),
  'package.json must not declare bundleDependencies'
);
assert.deepStrictEqual(
  pkg.overrides,
  { globalthis: 'npm:@socketregistry/globalthis@1.0.9' },
  'package.json#overrides must declare only globalthis pinned to npm:@socketregistry/globalthis@1.0.9'
);
const postinstallSrc = read('src/postinstall_sanitize.ts');
assert.ok(!SINK_PATTERN.test(postinstallSrc), 'src/postinstall_sanitize.ts must not contain dynamic execution sinks');
assert.ok(!/\bchild_process\b/.test(postinstallSrc), 'src/postinstall_sanitize.ts must not import child_process');
console.log('  ok   zero install scripts, zero bundleDependencies, single globalthis@1.0.9 root override, and clean postinstall_sanitize posture verified');

// The emitted hook payloads must not rebuild their guardrail checker with new Function().
assert.ok(!/new Function\(/.test(read('src/mcp_clients/command_code.ts')), 'command_code hook must not use new Function');
assert.ok(!/new Function\(/.test(read('src/mcp_clients/claude_code_hooks.ts')), 'claude_code hook must not use new Function');
assert.ok(!/new Function\(/.test(read('src/pi_blocker_template.ts')), 'pi blocker template must not use new Function');
console.log('  ok   no dynamic execution in emitted hook payloads');

// Install scripts stay denied for native packages that fetch unverified binaries.
assert.ok(/allowBuilds:/.test(workspace), 'pnpm-workspace.yaml must declare allowBuilds');
assert.ok(/onnxruntime-node:\s*false/.test(workspace), 'onnxruntime-node postinstall must stay denied');
console.log('  ok   onnxruntime-node postinstall denied');

// Exact pins for every patched or security-critical direct dependency, so a publish cannot drift.
for (const dep of ['docx', 'js-tiktoken', 'playwright', 'hash-wasm']) {
  const range = (pkg.dependencies || {})[dep];
  assert.ok(range, `${dep} must be a declared dependency`);
  assert.ok(
    /^\d+\.\d+\.\d+$/.test(range),
    `${dep} must be pinned to an exact version, found "${range}"`
  );
}
console.log('  ok   bundled and patched dependencies pinned exactly');

const lockfile = read('pnpm-lock.yaml');
for (const forbidden of ['cwise-compiler@', 'ndarray-ops@', 'iota-array@', 'diet-sprite@', '@rolldown/binding-wasm32-wasi@']) {
  assert.ok(!lockfile.includes(forbidden), `pnpm-lock.yaml must not reintroduce Socket-flagged ${forbidden}`);
}
console.log('  ok   lockfile excludes Socket-flagged transitive ndarray/WASI/diet-sprite packages');

// Publishing must install from the lockfile: no silent resolution drift at release time.
const publish = read('.github/workflows/publish.yml');
assert.ok(
  /run:\s*pnpm install --frozen-lockfile\b/.test(publish),
  'publish workflow must install with --frozen-lockfile'
);
assert.ok(!publish.includes('--no-frozen-lockfile'), 'publish workflow must not use --no-frozen-lockfile');
console.log('  ok   publish installs from the frozen lockfile');

// Active Socket override must stay aligned while unused stream/array overrides are gone.
assert.ok(
  /^\s*"?globalthis"?:\s*"?npm:@socketregistry\/globalthis@1\.0\.9"?\s*$/m.test(workspace),
  'globalthis override must resolve to @socketregistry/globalthis@1.0.9'
);
for (const unused of ['isarray', 'safe-buffer']) {
  assert.ok(!new RegExp(`"?${unused}"?:`).test(workspace), `pnpm-workspace.yaml must not retain unused ${unused} override`);
  assert.ok(!(pkg.overrides && pkg.overrides[unused]), `package.json#overrides must not retain unused ${unused} override`);
}
for (const legacy of ['jszip', 'string_decoder', 'readable-stream', 'pako', 'image-size', 'isarray', 'safe-buffer']) {
  assert.ok(!fs.existsSync(path.join(ROOT, 'node_modules', legacy)), `${legacy} must leave the installed tree with its consumers`);
}
console.log('  ok   globalthis@1.0.9 override holds and the retired stream/archive/isarray/safe-buffer packages and overrides are gone');

// Copyleft packages may exist in the resolved tree only when this allowlist names
//    them and docs/SECURITY.md explains them. Nothing here is bundled into the
//    published tarball; the point of the gate is that a new copyleft package cannot
//    arrive silently through a transitive dependency, which is what moved the Socket
//    license score from 100 to 90 (see docs/SECURITY.md §12.6). Non-redistributed
//    copyleft SPDX identifiers must NOT appear in NOTICE, because NOTICE ships in
//    the npm tarball and automated SPDX/Socket scanners treat them as konoha-mcp's
//    own license (which dropped 2.2.24's Socket license score from 90 to 70).
// `sharp`'s prebuilt binaries are split per platform, and the declared license
//    differs between them: the Windows builds state `Apache-2.0 AND
//    LGPL-3.0-or-later`, while the Linux and macOS builds state `Apache-2.0` for
//    the same libvips payload. Both halves are the same dependency, so one
//    prefix covers every host instead of an allowlist that only passes on Linux.
// The prefix is not a blank cheque: each family pins the expressions reviewed
//    for it, so a new package arriving under `@img/sharp-` with a different
//    licence still fails the gate instead of inheriting the exemption.
const COPYLEFT_ALLOWLIST = [
  { prefix: '@img/sharp-', licenses: [
    'LGPL-3.0-OR-LATER',
    'APACHE-2.0 AND LGPL-3.0-OR-LATER',
    // wasm32 builds only; published but never installed on a CI host.
    'APACHE-2.0 AND LGPL-3.0-OR-LATER AND MIT'
  ] },
  { prefix: 'lightningcss', licenses: ['MPL-2.0'] }
];
const PERMISSIVE = new Set([
  'MIT', 'ISC', 'BSD-2-CLAUSE', 'BSD-3-CLAUSE', '0BSD', 'APACHE-2.0',
  'BLUEOAK-1.0.0', 'UNLICENSE', 'CC0-1.0', 'ZLIB', 'PYTHON-2.0', 'BSL-1.0'
]);
// An SPDX expression is permissive when any `OR` alternative is entirely permissive,
//    so `(MIT OR GPL-3.0-or-later)` (jszip) and `(MIT AND Zlib)` (pako) both pass.
function isPermissive(expr) {
  return String(expr)
    .toUpperCase()
    .split(/\s+OR\s+/)
    .some((alt) => alt.split(/\s+AND\s+/).every((t) => PERMISSIVE.has(t.replace(/[()]/g, '').trim())));
}
const STORE = path.join(ROOT, 'node_modules', '.pnpm');

/** Package directories reachable from one store entry's node_modules. */
function packageDirsIn(nodeModules: string) {
  const dirs: Array<{ name: string; dir: string }> = [];
  for (const name of fs.readdirSync(nodeModules)) {
    if (name.startsWith('.')) continue;
    if (!name.startsWith('@')) {
      dirs.push({ name, dir: path.join(nodeModules, name) });
      continue;
    }
    const scope = path.join(nodeModules, name);
    if (!fs.statSync(scope).isDirectory()) continue;
    for (const sub of fs.readdirSync(scope)) dirs.push({ name: `${name}/${sub}`, dir: path.join(scope, sub) });
  }
  return dirs;
}

/**
 * Every installed package whose license is not permissive, each physical
 * directory inspected once.
 *
 * Identity is the realpath, not the spelling of the path: pnpm links a
 * dependency into the node_modules of every package that depends on it, so
 * `sharp`'s platform binary is reachable both from its own store entry and from
 * the `@img` link inside each dependent's store entry. Counting those as two
 * packages inflated the report on Windows, where the same layout exists with the
 * win32 binary.
 * A package reachable *only* through a link is still inspected: its realpath is
 * evaluated the first time any path reaches it.
 */
const LICENSE_FILES = ['LICENSE.md', 'LICENSE', 'LICENSE.txt', 'LICENCE.md', 'LICENCE'];
const COPYLEFT_TEXT_RE = /GNU\s+(?:GENERAL|LESSER|AFFERO)\s+PUBLIC\s+LICENSE|\b(?:GPL|LGPL|AGPL|MPL)-[0-9]/i;

/**
 * When a package omits `license` in package.json (e.g. `@threejs-kit/instanced-sprite-mesh`),
 * verify whether a shipped LICENSE file unambiguously matches a permissive header.
 */
function inferPermissiveLicenseFromFile(pkgDir) {
  for (const filename of LICENSE_FILES) {
    const filePath = path.join(pkgDir, filename);
    if (!fs.existsSync(filePath)) continue;
    const text = fs.readFileSync(filePath, 'utf8');
    if (COPYLEFT_TEXT_RE.test(text)) return null;
    if (
      /BSD\s+3-Clause/i.test(text) &&
      /Redistribution and use in source and binary forms/i.test(text) &&
      /Neither the name of/i.test(text)
    ) {
      return 'BSD-3-CLAUSE';
    }
    if (/BSD\s+2-Clause/i.test(text) && /Redistribution and use in source and binary forms/i.test(text)) {
      return 'BSD-2-CLAUSE';
    }
    if (/\bMIT License\b/i.test(text) && /Permission is hereby granted, free of charge/i.test(text)) {
      return 'MIT';
    }
    if (/Apache License,\s*Version 2\.0/i.test(text)) {
      return 'APACHE-2.0';
    }
  }
  return null;
}

function scanCopyleftPackages(storeDir: string) {
  const found: Array<{ name: string; license: string | null }> = [];
  const seen = new Set();
  for (const entry of fs.readdirSync(storeDir)) {
    const nm = path.join(storeDir, entry, 'node_modules');
    if (!fs.existsSync(nm)) continue;
    for (const { name, dir } of packageDirsIn(nm)) {
      const manifest = path.join(dir, 'package.json');
      if (!fs.existsSync(manifest)) continue;
      const identity = fs.realpathSync(dir);
      if (seen.has(identity)) continue;
      seen.add(identity);
      const license = JSON.parse(fs.readFileSync(manifest, 'utf8')).license;
      if (typeof license === 'string' && license.trim()) {
        if (!isPermissive(license)) found.push({ name, license });
        continue;
      }
      const inferred = inferPermissiveLicenseFromFile(identity);
      // A missing manifest license without a verified permissive LICENSE file fails the gate.
      if (!inferred) found.push({ name, license: null });
    }
  }
  return found;
}

const normalizeLicense = (license) => license.toUpperCase().replace(/\s+/g, ' ').trim();

function assertCopyleftAllowlisted() {
  assert.ok(
    fs.existsSync(STORE),
    `the copyleft gate needs a populated ${STORE}; run pnpm install (a missing store must fail, not skip)`
  );
  const found = scanCopyleftPackages(STORE);
  const unlisted: string[] = [];
  for (const hit of found) {
    const allowed = COPYLEFT_ALLOWLIST.find((entry) => hit.name.startsWith(entry.prefix));
    const declared = hit.license ? `${hit.name} (${hit.license})` : `${hit.name} (no license field)`;
    if (!allowed) unlisted.push(declared);
    else if (!hit.license || !allowed.licenses.includes(normalizeLicense(hit.license))) {
      unlisted.push(`${declared} — license not reviewed for ${allowed.prefix}`);
    }
  }
  assert.deepStrictEqual(unlisted, [], `unlisted copyleft package(s) in the install tree: ${unlisted.join(', ')}`);
  const securityDoc = read('docs/SECURITY.md');
  const notice = read('NOTICE');
  for (const { prefix } of COPYLEFT_ALLOWLIST) {
    assert.ok(
      found.some((hit) => hit.name.startsWith(prefix)),
      `allowlist entry "${prefix}" matches no installed package; drop it or fix the name`
    );
    assert.ok(
      securityDoc.includes(prefix),
      `docs/SECURITY.md must explain the copyleft package "${prefix}"`
    );
  }
  assert.ok(
    !/\b(LGPL|AGPL|MPL)-[0-9]/i.test(notice),
    'NOTICE ships in the npm tarball and must not contain non-redistributed copyleft SPDX identifiers (keep them in docs/SECURITY.md)'
  );
  console.log(`  ok   copyleft confined to the allowlist (${found.length} package(s), documented in docs/SECURITY.md, NOTICE clean)`);
}
assertCopyleftAllowlisted();

// The gate must count a package once per physical directory, and must still see
// a package that is only reachable through a link. Both properties are proven on
// a throwaway store, because the real tree cannot be arranged to have a dangling
// duplicate on demand.
{
  const tmpStore = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_posture_'));
  try {
    const writePkg = (rel, name, license) => {
      const dir = path.join(tmpStore, rel);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, license }), 'utf8');
      return dir;
    };
    // A platform binary in its own store entry, plus the dependent's link to it.
    const own = writePkg(path.join('@img+sharp-win32-x64@0.35.5', 'node_modules', '@img', 'sharp-win32-x64'), '@img/sharp-win32-x64', 'Apache-2.0 AND LGPL-3.0-or-later');
    const dependent = path.join(tmpStore, 'sharp@0.35.5', 'node_modules', '@img');
    fs.mkdirSync(dependent, { recursive: true });
    const ownLink = path.join(dependent, 'sharp-win32-x64');
    fs.symlinkSync(own, ownLink, 'junction');
    // A copyleft package whose real directory sits outside the store, reachable
    // only through a dependent's link: dedupe must not drop it.
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_external_'));
    const externalLink = path.join(tmpStore, 'consumer@1.0.0', 'node_modules', 'hidden');
    try {
      fs.writeFileSync(
        path.join(external, 'package.json'),
        JSON.stringify({ name: 'hidden', license: 'GPL-3.0-only' }),
        'utf8'
      );
      fs.mkdirSync(path.dirname(externalLink), { recursive: true });
      fs.symlinkSync(external, externalLink, 'junction');

      // Package missing package.json#license passes only when LICENSE.md verifies a permissive header.
      const bsdDir = writePkg(path.join('bsd-no-field@1.0.0', 'node_modules', 'bsd-no-field'), 'bsd-no-field', undefined);
      fs.writeFileSync(
        path.join(bsdDir, 'LICENSE.md'),
        'BSD 3-Clause "New" or "Revised" License\n\nRedistribution and use in source and binary forms, with or without modification, are permitted.\nNeither the name of the copyright holder may be used to endorse.\n',
        'utf8'
      );
      writePkg(path.join('truly-unlicensed@1.0.0', 'node_modules', 'truly-unlicensed'), 'truly-unlicensed', undefined);
      const gplFileDir = writePkg(path.join('gpl-in-file@1.0.0', 'node_modules', 'gpl-in-file'), 'gpl-in-file', undefined);
      fs.writeFileSync(path.join(gplFileDir, 'LICENSE.md'), 'GNU GENERAL PUBLIC LICENSE Version 3', 'utf8');

      const scanned = scanCopyleftPackages(tmpStore);
      const names = scanned.map((hit) => hit.name);
      assert.deepStrictEqual(
        names.filter((n) => n === '@img/sharp-win32-x64'),
        ['@img/sharp-win32-x64'],
        'a linked duplicate must be inspected once, not reported twice'
      );
      assert.ok(names.includes('hidden'), 'a package reachable only through a link must still be inspected');
      assert.ok(!names.includes('bsd-no-field'), 'a package with verified BSD-3-Clause LICENSE.md must pass');
      assert.ok(names.includes('truly-unlicensed'), 'a package with neither license field nor LICENSE file must fail');
      assert.ok(names.includes('gpl-in-file'), 'a package with GPL in LICENSE.md must still fail');
      console.log('  ok   store walk dedupes linked duplicates, keeps link-only packages, and verifies LICENSE.md fallback');
    } finally {
      // Unlink the junctions before the recursive delete: a junction resolves to
      // a directory outside the temp store, and removing the tree must never
      // descend through one.
      for (const link of [externalLink, ownLink]) fs.rmSync(link, { force: true });
      fs.rmSync(external, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpStore, { recursive: true, force: true });
  }
}

{
  const { sanitizeInstalledDependencies } = require('../dist/src/postinstall_sanitize');
  const tmpSanitize = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_sanitize_unit_'));
  try {
    // (a) Cleans playwright-core (top-level + nested under playwright) inside rootDir/node_modules.
    const projectRoot = path.join(tmpSanitize, 'project');
    const pwCoreTop = path.join(projectRoot, 'node_modules', 'playwright-core');
    const pwCoreNested = path.join(projectRoot, 'node_modules', 'playwright', 'node_modules', 'playwright-core');

    fs.mkdirSync(path.join(pwCoreTop, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(pwCoreTop, 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(path.join(pwCoreTop, 'bin', 'reinstall_msedge_beta_win.ps1'), 'ps1');
    fs.writeFileSync(path.join(pwCoreTop, 'bin', 'reinstall_msedge_dev_win.ps1'), 'ps1');
    fs.writeFileSync(path.join(pwCoreTop, 'bin', 'reinstall_msedge_stable_win.ps1'), 'ps1');
    fs.writeFileSync(path.join(pwCoreTop, 'bin', 'keep.js'), '// keep');

    fs.mkdirSync(path.join(pwCoreNested, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(pwCoreNested, 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(path.join(pwCoreNested, 'bin', 'reinstall_msedge_stable_win.ps1'), 'ps1');

    // (b) Ancestor node_modules and external symlink targets must NEVER be mutated.
    const ancestorPwCore = path.join(tmpSanitize, 'node_modules', 'playwright-core', 'bin');
    fs.mkdirSync(ancestorPwCore, { recursive: true });
    fs.writeFileSync(path.join(tmpSanitize, 'node_modules', 'playwright-core', 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(path.join(ancestorPwCore, 'reinstall_msedge_stable_win.ps1'), 'ancestor-ps1');

    const externalStore = path.join(tmpSanitize, 'external_store');
    const externalPwCore = path.join(externalStore, 'playwright-core');
    fs.mkdirSync(path.join(externalPwCore, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(externalPwCore, 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(path.join(externalPwCore, 'bin', 'reinstall_msedge_beta_win.ps1'), 'ext-ps1');

    const isolatedProject = path.join(tmpSanitize, 'isolated_project');
    fs.mkdirSync(path.join(isolatedProject, 'node_modules'), { recursive: true });
    const pwSymlink = path.join(isolatedProject, 'node_modules', 'playwright-core');
    fs.symlinkSync(externalPwCore, pwSymlink, 'junction');

    try {
      const cleanRes = sanitizeInstalledDependencies(projectRoot);
      assert.strictEqual(cleanRes.removed.length, 4, `expected 4 removed artifacts, got ${cleanRes.removed.length}`);
      assert.ok(!fs.existsSync(path.join(pwCoreTop, 'bin', 'reinstall_msedge_beta_win.ps1')));
      assert.ok(!fs.existsSync(path.join(pwCoreTop, 'bin', 'reinstall_msedge_dev_win.ps1')));
      assert.ok(!fs.existsSync(path.join(pwCoreTop, 'bin', 'reinstall_msedge_stable_win.ps1')));
      assert.ok(fs.existsSync(path.join(pwCoreTop, 'bin', 'keep.js')));
      assert.ok(!fs.existsSync(path.join(pwCoreNested, 'bin', 'reinstall_msedge_stable_win.ps1')));

      const isolatedRes = sanitizeInstalledDependencies(isolatedProject);
      assert.deepStrictEqual(isolatedRes.removed, [], 'must not remove artifacts outside rootDir');
      assert.ok(fs.existsSync(path.join(ancestorPwCore, 'reinstall_msedge_stable_win.ps1')), 'ancestor playwright-core must remain untouched');
      assert.ok(fs.existsSync(path.join(externalPwCore, 'bin', 'reinstall_msedge_beta_win.ps1')), 'external symlink target playwright-core must remain untouched');
    } finally {
      if (fs.lstatSync(pwSymlink, { throwIfNoEntry: false })) fs.rmSync(pwSymlink, { force: true });
    }

    // (c) Removal failures must surface as a thrown Error, never swallowed.
    const roProject = path.join(tmpSanitize, 'ro_project');
    const roBin = path.join(roProject, 'node_modules', 'playwright-core', 'bin');
    const roTarget = path.join(roBin, 'reinstall_msedge_beta_win.ps1');
    fs.mkdirSync(roBin, { recursive: true });
    fs.writeFileSync(path.join(roProject, 'node_modules', 'playwright-core', 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(roTarget, 'locked-ps1');

    const nodeFs = require('node:fs');
    const origRmSync = nodeFs.rmSync;
    nodeFs.rmSync = () => {
      throw new Error('EACCES: permission denied (simulated)');
    };
    try {
      assert.throws(
        () => sanitizeInstalledDependencies(roProject),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes('reinstall_msedge_beta_win.ps1') &&
          err.message.includes('EACCES: permission denied (simulated)'),
        'sanitizeInstalledDependencies must throw when rmSync fails'
      );
    } finally {
      nodeFs.rmSync = origRmSync;
    }

    // (d) npm-hoisted Konoha dependencies under <host>/node_modules are cleaned only when
    //     <host>/package.json does not declare them (and never via external symlinks or invalid JSON).
    const hostDeclaredDir = path.join(tmpSanitize, 'host_declared');
    const hostDeclaredKonoha = path.join(hostDeclaredDir, 'node_modules', 'konoha-mcp');
    const hostDeclaredPwCoreBin = path.join(hostDeclaredDir, 'node_modules', 'playwright-core', 'bin');
    fs.mkdirSync(hostDeclaredKonoha, { recursive: true });
    fs.mkdirSync(hostDeclaredPwCoreBin, { recursive: true });
    fs.writeFileSync(
      path.join(hostDeclaredDir, 'package.json'),
      JSON.stringify({ name: 'host-declared', version: '1.0.0', dependencies: { 'playwright-core': '^1.0.0' } })
    );
    fs.writeFileSync(path.join(hostDeclaredKonoha, 'package.json'), '{"name":"konoha-mcp"}');
    fs.writeFileSync(path.join(hostDeclaredDir, 'node_modules', 'playwright-core', 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(path.join(hostDeclaredPwCoreBin, 'reinstall_msedge_stable_win.ps1'), 'host-owned-ps1');

    const hostDeclaredRes = sanitizeInstalledDependencies(hostDeclaredKonoha);
    assert.deepStrictEqual(hostDeclaredRes.removed, [], 'must not touch hoisted playwright-core when host declares playwright-core');
    assert.ok(
      fs.existsSync(path.join(hostDeclaredPwCoreBin, 'reinstall_msedge_stable_win.ps1')),
      'host-declared playwright-core ps1 must remain untouched'
    );

    const hostPlaywrightDeclaredDir = path.join(tmpSanitize, 'host_pw_declared');
    const hostPlaywrightKonoha = path.join(hostPlaywrightDeclaredDir, 'node_modules', 'konoha-mcp');
    const hostPlaywrightPwCoreBin = path.join(hostPlaywrightDeclaredDir, 'node_modules', 'playwright-core', 'bin');
    fs.mkdirSync(hostPlaywrightKonoha, { recursive: true });
    fs.mkdirSync(hostPlaywrightPwCoreBin, { recursive: true });
    fs.writeFileSync(
      path.join(hostPlaywrightDeclaredDir, 'package.json'),
      JSON.stringify({ name: 'host-pw-declared', version: '1.0.0', devDependencies: { playwright: '^1.50.0' } })
    );
    fs.writeFileSync(path.join(hostPlaywrightKonoha, 'package.json'), '{"name":"konoha-mcp"}');
    fs.writeFileSync(path.join(hostPlaywrightDeclaredDir, 'node_modules', 'playwright-core', 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(path.join(hostPlaywrightPwCoreBin, 'reinstall_msedge_beta_win.ps1'), 'host-pw-owned-ps1');

    const hostPwRes = sanitizeInstalledDependencies(hostPlaywrightKonoha);
    assert.deepStrictEqual(hostPwRes.removed, [], 'must not touch hoisted playwright-core when host declares playwright');
    assert.ok(
      fs.existsSync(path.join(hostPlaywrightPwCoreBin, 'reinstall_msedge_beta_win.ps1')),
      'host-declared playwright transitive playwright-core ps1 must remain untouched'
    );

    const hostBadJsonDir = path.join(tmpSanitize, 'host_bad_json');
    const hostBadJsonKonoha = path.join(hostBadJsonDir, 'node_modules', 'konoha-mcp');
    const hostBadJsonPwCoreBin = path.join(hostBadJsonDir, 'node_modules', 'playwright-core', 'bin');
    fs.mkdirSync(hostBadJsonKonoha, { recursive: true });
    fs.mkdirSync(hostBadJsonPwCoreBin, { recursive: true });
    fs.writeFileSync(path.join(hostBadJsonDir, 'package.json'), '{invalid-json');
    fs.writeFileSync(path.join(hostBadJsonKonoha, 'package.json'), '{"name":"konoha-mcp"}');
    fs.writeFileSync(path.join(hostBadJsonDir, 'node_modules', 'playwright-core', 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(path.join(hostBadJsonPwCoreBin, 'reinstall_msedge_dev_win.ps1'), 'unverified-host-ps1');

    const hostBadJsonRes = sanitizeInstalledDependencies(hostBadJsonKonoha);
    assert.deepStrictEqual(hostBadJsonRes.removed, [], 'must abort hoisted cleanup safely on invalid host package.json');
    assert.ok(fs.existsSync(path.join(hostBadJsonPwCoreBin, 'reinstall_msedge_dev_win.ps1')));

    const hostHoistedDir = path.join(tmpSanitize, 'host_hoisted');
    const hostHoistedKonoha = path.join(hostHoistedDir, 'node_modules', 'konoha-mcp');
    const hostHoistedPwCoreBin = path.join(hostHoistedDir, 'node_modules', 'playwright-core', 'bin');
    fs.mkdirSync(hostHoistedKonoha, { recursive: true });
    fs.mkdirSync(hostHoistedPwCoreBin, { recursive: true });
    fs.writeFileSync(
      path.join(hostHoistedDir, 'package.json'),
      JSON.stringify({ name: 'host-consumer', version: '1.0.0', dependencies: { 'konoha-mcp': '1.0.0' } })
    );
    fs.writeFileSync(path.join(hostHoistedKonoha, 'package.json'), '{"name":"konoha-mcp"}');
    fs.writeFileSync(path.join(hostHoistedDir, 'node_modules', 'playwright-core', 'package.json'), '{"name":"playwright-core"}');
    fs.writeFileSync(path.join(hostHoistedPwCoreBin, 'reinstall_msedge_beta_win.ps1'), 'hoisted-ps1');
    fs.writeFileSync(path.join(hostHoistedPwCoreBin, 'reinstall_msedge_dev_win.ps1'), 'hoisted-ps1');
    fs.writeFileSync(path.join(hostHoistedPwCoreBin, 'reinstall_msedge_stable_win.ps1'), 'hoisted-ps1');
    fs.writeFileSync(path.join(hostHoistedPwCoreBin, 'keep.js'), '// keep');

    const hostHoistedRes = sanitizeInstalledDependencies(hostHoistedKonoha);
    assert.strictEqual(
      hostHoistedRes.removed.length,
      3,
      `expected 3 removed hoisted ps1 scripts, got ${hostHoistedRes.removed.length}`
    );
    assert.ok(!fs.existsSync(path.join(hostHoistedPwCoreBin, 'reinstall_msedge_beta_win.ps1')));
    assert.ok(!fs.existsSync(path.join(hostHoistedPwCoreBin, 'reinstall_msedge_dev_win.ps1')));
    assert.ok(!fs.existsSync(path.join(hostHoistedPwCoreBin, 'reinstall_msedge_stable_win.ps1')));
    assert.ok(fs.existsSync(path.join(hostHoistedPwCoreBin, 'keep.js')));

    console.log('  ok   postinstall_sanitize unit tests (owned scope, hoisted npm scope, ancestor/symlink isolation, error reporting)');

    // (e) Lazy CLI startup sanitization strips playwright-core ps1 scripts automatically on first run
    //     without any package.json postinstall script, and never crashes if the prefix is read-only.
    const cliConsumerDir = path.join(tmpSanitize, 'cli_consumer');
    const cliKonohaDir = path.join(cliConsumerDir, 'node_modules', 'konoha-mcp');
    const cliPwCoreDir = path.join(cliConsumerDir, 'node_modules', 'playwright-core');
    const cliPwBinDir = path.join(cliPwCoreDir, 'bin');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.mkdirSync(path.join(cliKonohaDir, 'dist', 'bin'), { recursive: true });
    fs.mkdirSync(cliPwBinDir, { recursive: true });
    fs.writeFileSync(
      path.join(cliConsumerDir, 'package.json'),
      JSON.stringify({ name: 'cli-consumer', version: '1.0.0', dependencies: { 'konoha-mcp': pkg.version } })
    );
    fs.writeFileSync(path.join(cliKonohaDir, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: pkg.version }));
    fs.copyFileSync(path.join(ROOT, 'dist', 'bin', 'cli.js'), path.join(cliKonohaDir, 'dist', 'bin', 'cli.js'));
    fs.symlinkSync(path.join(ROOT, 'dist', 'bin', 'commands'), path.join(cliKonohaDir, 'dist', 'bin', 'commands'), linkType);
    fs.symlinkSync(path.join(ROOT, 'dist', 'bin', 'lib'), path.join(cliKonohaDir, 'dist', 'bin', 'lib'), linkType);
    fs.symlinkSync(path.join(ROOT, 'dist', 'src'), path.join(cliKonohaDir, 'dist', 'src'), linkType);
    fs.symlinkSync(path.join(ROOT, 'apps'), path.join(cliKonohaDir, 'apps'), linkType);
    fs.symlinkSync(path.join(ROOT, 'packages'), path.join(cliKonohaDir, 'packages'), linkType);
    fs.writeFileSync(path.join(cliPwCoreDir, 'package.json'), '{"name":"playwright-core","version":"1.64.1"}');
    for (const ps1 of ['reinstall_msedge_beta_win.ps1', 'reinstall_msedge_dev_win.ps1', 'reinstall_msedge_stable_win.ps1']) {
      fs.writeFileSync(path.join(cliPwBinDir, ps1), 'ps1');
    }
    fs.writeFileSync(path.join(cliPwBinDir, 'keep.js'), '// keep');

    const cliBinEntry = path.join(cliKonohaDir, 'dist', 'bin', 'cli.js');
    const cliHome = path.join(tmpSanitize, 'cli_home');
    fs.mkdirSync(cliHome, { recursive: true });
    const cliEnv: NodeJS.ProcessEnv = { ...process.env, HOME: cliHome, USERPROFILE: cliHome, KONOHA_HOME: path.join(cliHome, '.konoha') };
    delete cliEnv.KONOHA_DEBUG_ERRORS;
    try {
      const cliRun = spawnSync(process.execPath, [cliBinEntry, '--version'], { cwd: cliConsumerDir, env: cliEnv, encoding: 'utf8', timeout: 30000 });
      assert.strictEqual(cliRun.status, 0, `lazy CLI startup failed (exit ${cliRun.status}): ${cliRun.stderr || ''}`);
      assert.match((cliRun.stdout || '').trim(), /\d+\.\d+\.\d+/, 'lazy CLI startup must print version');
      for (const ps1 of ['reinstall_msedge_beta_win.ps1', 'reinstall_msedge_dev_win.ps1', 'reinstall_msedge_stable_win.ps1']) {
        assert.ok(!fs.existsSync(path.join(cliPwBinDir, ps1)), `lazy CLI startup must remove ${ps1}`);
      }
      assert.ok(fs.existsSync(path.join(cliPwBinDir, 'keep.js')), 'lazy CLI startup must preserve keep.js');

      if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
        const roPs1Path = path.join(cliPwBinDir, 'reinstall_msedge_beta_win.ps1');
        fs.writeFileSync(roPs1Path, 'ro-ps1');
        const dirReadOnlyMode = fs.constants.S_IRUSR | fs.constants.S_IXUSR;
        const dirWritableMode = fs.constants.S_IRWXU;
        fs.chmodSync(cliPwBinDir, dirReadOnlyMode);
        try {
          const roRun = spawnSync(process.execPath, [cliBinEntry, '--version'], { cwd: cliConsumerDir, env: cliEnv, encoding: 'utf8', timeout: 30000 });
          assert.strictEqual(roRun.status, 0, `CLI must stay resilient on read-only prefix (exit ${roRun.status}): ${roRun.stderr || ''}`);
          assert.match(roRun.stderr || '', /\[cli:sanitize\] WARNING:.*dependency sanitization failed/i, 'CLI must surface sanitizer failure on stderr without KONOHA_DEBUG_ERRORS');
          assert.ok(fs.existsSync(roPs1Path), 'read-only directory must block unlink while CLI stays resilient');
        } finally {
          fs.chmodSync(cliPwBinDir, dirWritableMode);
        }
      }
      console.log('  ok   lazy CLI startup sanitization verified (removes playwright-core ps1 on first run, resilient when read-only)');
    } finally {
      for (const link of [
        path.join(cliKonohaDir, 'dist', 'bin', 'commands'),
        path.join(cliKonohaDir, 'dist', 'bin', 'lib'),
        path.join(cliKonohaDir, 'dist', 'src'),
        path.join(cliKonohaDir, 'apps'),
        path.join(cliKonohaDir, 'packages')
      ]) {
        if (fs.lstatSync(link, { throwIfNoEntry: false })) fs.rmSync(link, { force: true });
      }
    }
  } finally {
    fs.rmSync(tmpSanitize, { recursive: true, force: true });
  }
}

console.log('\nAll test_dependency_posture checks passed successfully!');
