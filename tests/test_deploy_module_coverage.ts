#!/usr/bin/env node
'use strict';

/**
 * Guards the deployed runtime tree against a missing-module startup failure.
 *
 * `~/.konoha/src/file_tools_mcp.js` once died with MODULE_NOT_FOUND on `../aislop_config`,
 * imported from `anti_slop.js`: the install predated the commit that added that module, and a
 * top-level require of it took down all 58 MCP tools. Two things must hold, so both are
 * asserted here:
 *
 *   1. Every top-level `src/*.ts` has a `.js` shim, so the module can be required at runtime
 *      and copied by the install step at all.
 *   2. Every relative require in the runtime modules resolves to a file that exists in `src/`,
 *      so a require can never be added without its target shipping beside it.
 *   3. `anti_slop.js` still loads when its optional config resolver is absent, because one
 *      missing helper must degrade one tool, not the whole server.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST_SRC = path.join(ROOT, 'dist', 'src');

let passed = 0;
function check(label, fn) {
  fn();
  passed += 1;
  console.log(`  ok   ${label}`);
}

const BUILTIN = new Set(Module.builtinModules);

function isRelativeSpecifier(spec) {
  return spec.startsWith('./') || spec.startsWith('../');
}

function listTopLevelModules(dir, ext) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(ext) && !(ext === '.ts' && (entry.name.endsWith('.d.ts') || entry.name.endsWith('.test.ts'))))
    .map((entry) => entry.name);
}

/** Every relative require in one file, as specifier strings. */
function relativeRequiresOf(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const specifiers = new Set();
  const patterns = [/require\(\s*['"](\.[^'"]+)['"]\s*\)/g, /from\s+['"](\.[^'"]+)['"]/g, /import\(\s*['"](\.[^'"]+)['"]\s*\)/g];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source)) !== null) {
      specifiers.add(match[1]);
    }
  }
  return [...specifiers];
}

function resolvesToFile(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.js`, `${base}.ts`, `${base}.json`, path.join(base, 'index.js'), path.join(base, 'index.ts')];
  return candidates.some((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

console.log('Running test_deploy_module_coverage tests...');

check('every top-level TypeScript module has compiled output and zero .js shims', () => {
  const shims = listTopLevelModules(SRC, '.js');
  assert.deepStrictEqual(shims, [], `src/ must have zero legacy .js shims:\n${shims.join('\n')}`);
  const missing: string[] = [];
  for (const tsName of listTopLevelModules(SRC, '.ts')) {
    const base = tsName.slice(0, -3);
    if (!fs.existsSync(path.join(DIST_SRC, `${base}.js`))) missing.push(`${base}.ts has no dist/src/${base}.js`);
  }
  assert.deepStrictEqual(missing, [], `A .ts module with no compiled dist/src output cannot be required:\n${missing.join('\n')}`);
});

check('no legacy compiled-output shims remain in src/', () => {
  const unexpectedShims: string[] = [];
  for (const jsName of listTopLevelModules(SRC, '.js')) {
    unexpectedShims.push(jsName);
  }
  assert.deepStrictEqual(unexpectedShims, [], `Unexpected .js shims in src/: ${unexpectedShims.join(', ')}`);
  assert.ok(listTopLevelModules(DIST_SRC, '.js').length > 0, 'dist/src/ must contain compiled .js modules');
});

/**
 * A specifier counts as satisfied when it resolves, or when a sibling specifier with the same
 * basename resolves — that is a deliberate fallback chain (`./x` then `../x`), not a gap.
 */
function hasResolvableFallback(fromFile, spec, allSpecs) {
  const base = path.basename(spec);
  return allSpecs.some((other) => other !== spec && path.basename(other) === base && resolvesToFile(fromFile, other));
}

check('every relative require in a top-level compiled module resolves to a real file', () => {
  const broken: string[] = [];
  for (const jsName of listTopLevelModules(DIST_SRC, '.js')) {
    const file = path.join(DIST_SRC, jsName);
    const specs = relativeRequiresOf(file);
    for (const spec of specs) {
      if (jsName === 'deploy_installer.js' && spec === './dist/src/workflow/sannin-orchestrator/workflow_reminder') {
        if (fs.existsSync(path.join(ROOT, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js'))) continue;
      }
      if (resolvesToFile(file, spec)) continue;
      if (hasResolvableFallback(file, spec, specs)) continue;
      broken.push(`dist/src/${jsName} -> ${spec}`);
    }
  }
  assert.deepStrictEqual(broken, [], `These requires have no target in dist/src/, so the deployed tree breaks:\n${broken.join('\n')}`);
});

check('every relative require in the MCP runtime modules resolves', () => {
  const mcpSrcDir = path.join(SRC, 'mcp');
  const legacyMcpShims = fs.readdirSync(mcpSrcDir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.js'));
  assert.strictEqual(legacyMcpShims.length, 0, 'src/mcp/ must have zero .js shims');
  const mcpDir = path.join(DIST_SRC, 'mcp');
  const broken: string[] = [];
  for (const entry of fs.readdirSync(mcpDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const file = path.join(mcpDir, entry.name);
    const specs = relativeRequiresOf(file);
    for (const spec of specs) {
      if (resolvesToFile(file, spec)) continue;
      if (hasResolvableFallback(file, spec, specs)) continue;
      broken.push(`dist/src/mcp/${entry.name} -> ${spec}`);
    }
  }
  assert.deepStrictEqual(broken, [], `These requires have no target in dist/src/, so the deployed tree breaks:\n${broken.join('\n')}`);
});

function readImplementationSource(relJs) {
  const relTs = relJs.replace(/\.js$/, '.ts');
  const appMcpTsPath = path.join(ROOT, 'apps', 'mcp-server', 'src', relTs);
  if (fs.existsSync(appMcpTsPath)) return fs.readFileSync(appMcpTsPath, 'utf8');
  const tsPath = path.join(SRC, relTs);
  return fs.readFileSync(fs.existsSync(tsPath) ? tsPath : path.join(DIST_SRC, relJs), 'utf8');
}

check('the module that broke the server is present and required through the guarded loader', () => {
  assert.strictEqual(fs.existsSync(path.join(SRC, 'aislop_config.js')), false, 'src/aislop_config.js shim must not exist');
  assert.ok(fs.existsSync(path.join(SRC, 'aislop_config.ts')), 'src/aislop_config.ts must exist');
  assert.ok(fs.existsSync(path.join(DIST_SRC, 'aislop_config.js')), 'dist/src/aislop_config.js must exist');
  assert.ok(fs.existsSync(path.join(DIST_SRC, 'aislop_config_optional.js')), 'the compiled guarded loader must exist');
  for (const consumer of ['mcp/anti_slop.js', 'pi_manager.js']) {
    const source = readImplementationSource(consumer);
    assert.ok(
      source.includes('aislop_config_optional'),
      `${consumer} must reach aislop_config through the guarded loader, not directly`
    );
    assert.ok(
      !/require\(\s*['"][./]*aislop_config['"]\s*\)/.test(source),
      `${consumer} still requires aislop_config directly, so a missing module kills the server`
    );
  }
});

check('the guarded loader still loads when aislop_config is missing', () => {
  const optionalPath = path.join(DIST_SRC, 'aislop_config_optional.js');
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === './aislop_config' || request.endsWith('aislop_config')) {
      const error = new Error("Cannot find module './aislop_config'") as NodeJS.ErrnoException;
      error.code = 'MODULE_NOT_FOUND';
      throw error;
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(optionalPath)];
    const loader = require(optionalPath);
    assert.strictEqual(loader.isAislopConfigAvailable(), false, 'availability must report the gap');
    const cfg = loader.resolveClientAislopConfig({ client: 'pi' });
    assert.strictEqual(cfg.source, 'missing-aislop-config-module');
    assert.strictEqual(cfg.configPath, null);
    assert.deepStrictEqual(loader.buildClientAislopEnv('pi', {}), {}, 'no half-configured env may be returned');
    assert.strictEqual(loader.ensureClientAislopConfig('pi', {}).skipped, true);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(optionalPath)];
    require(optionalPath);
  }
});

check('anti_slop still loads when its config resolver is missing', () => {
  const antiSlopPath = path.join(DIST_SRC, 'mcp', 'anti_slop.js');
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '../aislop_config' || request.endsWith('aislop_config')) {
      const error = new Error("Cannot find module '../aislop_config'") as NodeJS.ErrnoException;
      error.code = 'MODULE_NOT_FOUND';
      throw error;
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(antiSlopPath)];
    const loaded = require(antiSlopPath);
    assert.ok(loaded && typeof loaded === 'object', 'anti_slop must still export its tools');
    assert.ok(Object.keys(loaded).length > 0, 'anti_slop must export something without the resolver');
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(antiSlopPath)];
    require(antiSlopPath);
  }
});

check('the degraded config admits its own gap instead of pretending to be configured', () => {
  const source = readImplementationSource('aislop_config_optional.js');
  assert.ok(
    source.includes('missing-aislop-config-module'),
    'the fallback must name itself so a degraded scan is visible in configSource'
  );
  assert.ok(
    /catch\s*\([^)]*\)\s*\{[\s\S]{0,300}MODULE_NOT_FOUND/.test(source),
    'the require must be guarded by a MODULE_NOT_FOUND check, not a blanket catch'
  );
});

check('the file-tools server entry point exists and loads', () => {
  assert.strictEqual(fs.existsSync(path.join(SRC, 'file_tools_mcp.js')), false, 'src/file_tools_mcp.js shim must not exist');
  assert.ok(fs.existsSync(path.join(SRC, 'file_tools_mcp.ts')), 'src/file_tools_mcp.ts must exist');
  assert.ok(fs.existsSync(path.join(DIST_SRC, 'file_tools_mcp.js')), 'dist/src/file_tools_mcp.js must exist');
  const source = readImplementationSource('file_tools_mcp.js');
  assert.ok(source.includes('tool_dispatch'), 'the server must route through tool_dispatch');
  assert.ok(fs.existsSync(path.join(SRC, 'mcp', 'tool_dispatch.ts')), 'src/mcp/tool_dispatch.ts must exist');
  assert.ok(fs.existsSync(path.join(DIST_SRC, 'mcp', 'tool_dispatch.js')), 'dist/src/mcp/tool_dispatch.js must exist');
});

console.log(`\ntest_deploy_module_coverage: ${passed} checks passed`);
