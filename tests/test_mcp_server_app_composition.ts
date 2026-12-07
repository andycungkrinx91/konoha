#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Phase 6A composition suite for `@konoha/mcp-server`:
 * verifies extracted exports, strict shim identity, shared state getters/setters,
 * deployed/tarball fallback resolution, vscode mock resolution, 0 intra-package cycles,
 * and live stdio JSON-RPC execution across both `src/file_tools_mcp.js` and `@konoha/mcp-server`.
 */

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MCP_APP_SRC = path.join(ROOT, 'apps', 'mcp-server', 'src');
const MCP_APP_DIST = path.join(ROOT, 'apps', 'mcp-server', 'dist');

function assertCompositionExportsAndIdentity() {
  const pkg = require('@konoha/mcp-server');
  const distIndex = require(path.join(MCP_APP_DIST, 'index.js'));
  assert.strictEqual(pkg, distIndex, '@konoha/mcp-server workspace link must resolve to apps/mcp-server/dist/index.js');

  const pairs = [
    ['fileToolsLauncher', 'file_tools_launcher'],
    ['fileToolsMcp', 'file_tools_mcp'],
    ['server', 'server']
  ];

  for (const [nsKey, modName] of pairs) {
    const appSubmod = require(path.join(MCP_APP_DIST, `${modName}.js`));
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', `${modName}.js`)), false, `src/${modName}.js shim must not exist`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'dist', `${modName}.js`)), false, `legacy flat dist/${modName}.js must not exist`);
    const rootSrcCompiled = require(path.join(ROOT, 'dist', 'src', `${modName}.js`));
    assert.strictEqual(pkg[nsKey], appSubmod, `@konoha/mcp-server.${nsKey} must equal apps/mcp-server/dist/${modName}.js`);
    assert.strictEqual(rootSrcCompiled, appSubmod, `dist/src/${modName}.js must strictly equal apps/mcp-server/dist/${modName}.js`);
  }
  const appBridgesSubmod = require(path.join(MCP_APP_DIST, 'file_tools_mcp_bridges.js'));
  assert.strictEqual(pkg.fileToolsMcpBridges, appBridgesSubmod, '@konoha/mcp-server.fileToolsMcpBridges must equal apps/mcp-server/dist/file_tools_mcp_bridges.js');
  assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', 'file_tools_mcp_bridges.ts')), false, 'retired src/file_tools_mcp_bridges.ts shim must not exist');

  const rootVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  assert.strictEqual(pkg.fileToolsMcp.SERVER_NAME, 'konoha');
  assert.strictEqual(pkg.fileToolsMcp.SERVER_VERSION, rootVersion);
  assert.strictEqual(typeof pkg.resolveMcpEntrypoint, 'function');
  assert.strictEqual(typeof pkg.startMcpServer, 'function');
  assert.throws(() => pkg.resolveMcpEntrypoint('invalid_transport'), /Unsupported MCP transport mode/);

  const kernel = require('@konoha/kernel');
  const prevDbPath = pkg.server.DB_PATH;
  const prevWsRoot = pkg.server.WORKSPACE_ROOT;
  const prevClient = pkg.server.ACTIVE_CLIENT;
  const probeDb = path.join(os.tmpdir(), 'konoha-phase6a-server-probe.db');
  try {
    pkg.server.DB_PATH = probeDb;
    assert.strictEqual(kernel.dbFacade.DB_PATH, probeDb, 'server.DB_PATH setter must update @konoha/kernel.dbFacade');
    pkg.server.WORKSPACE_ROOT = ROOT;
    assert.strictEqual(kernel.runtimeState.getWorkspaceRoot(), ROOT, 'server.WORKSPACE_ROOT setter must update runtimeState');
    pkg.server.ACTIVE_CLIENT = 'codex';
    assert.strictEqual(kernel.runtimeState.getActiveClient(), 'codex', 'server.ACTIVE_CLIENT setter must update runtimeState');
  } finally {
    pkg.server.DB_PATH = prevDbPath;
    pkg.server.WORKSPACE_ROOT = prevWsRoot;
    pkg.server.ACTIVE_CLIENT = prevClient;
  }

  console.log('  ok   @konoha/mcp-server exports, strict shim identity, version, and shared state verified');
}

function assertHostLoaderAndVscodeHook() {
  const hostLoader = require(path.join(MCP_APP_DIST, 'host_loader.js'));
  assert.strictEqual(hostLoader.resolveMcpServerRepoRoot(), ROOT);

  const mockPath = hostLoader.resolveVscodeMockPath();
  assert.ok(mockPath && fs.existsSync(mockPath), `vscode-mock.js must exist at ${mockPath}`);
  const vscodeMod = require('vscode');
  assert.ok(vscodeMod && vscodeMod.window && vscodeMod.workspace, 'vscode hook must load bridge/vscode-mock.js');

  assert.strictEqual(hostLoader.loadOptionalHostSrcModule('__nonexistent_phase6a_mod__'), null);
  assert.strictEqual(hostLoader.loadOptionalHostBinLib('__nonexistent_phase6a_bin__'), null);
  assert.throws(() => hostLoader.requireHostSrcModule('__nonexistent_phase6a_mod__'), /Required MCP host module/);

  // Deployed mirror fallback (no node_modules/@konoha symlink and no pnpm-workspace.yaml).
  const deployRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-phase6a-deploy-'));
  try {
    const deployedPkgDir = path.join(deployRoot, 'apps', 'mcp-server', 'dist');
    fs.mkdirSync(deployedPkgDir, { recursive: true });
    fs.mkdirSync(path.join(deployRoot, 'src', 'bridge'), { recursive: true });
    fs.mkdirSync(path.join(deployRoot, 'dist', 'src', 'bridge'), { recursive: true });
    fs.mkdirSync(path.join(deployRoot, 'packages', 'adapters', 'dist', 'bridge'), { recursive: true });

    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(deployRoot, 'package.json'));
    fs.copyFileSync(path.join(ROOT, 'apps', 'mcp-server', 'package.json'), path.join(deployRoot, 'apps', 'mcp-server', 'package.json'));
    fs.copyFileSync(path.join(ROOT, 'dist', 'src', 'workspace_pkg.js'), path.join(deployRoot, 'dist', 'src', 'workspace_pkg.js'));
    fs.copyFileSync(path.join(ROOT, 'dist', 'src', 'bridge', 'vscode-mock.js'), path.join(deployRoot, 'dist', 'src', 'bridge', 'vscode-mock.js'));
    fs.copyFileSync(path.join(ROOT, 'packages', 'adapters', 'dist', 'bridge', 'vscode-mock.js'), path.join(deployRoot, 'packages', 'adapters', 'dist', 'bridge', 'vscode-mock.js'));

    const fakeMarker = { ok: true, source: 'deployed-apps-mcp-server' };
    fs.writeFileSync(path.join(deployedPkgDir, 'index.js'), `module.exports = { launcher: ${JSON.stringify(fakeMarker)} };\n`);
    fs.writeFileSync(path.join(deployRoot, 'dist', 'host_probe.js'), [
      "const { loadWorkspacePackage } = require('./src/workspace_pkg');",
      "module.exports = loadWorkspacePackage('@konoha/nonexistent-scoped-link', 'apps/mcp-server');"
    ].join('\n'));

    const probe = spawnSync(
      process.execPath,
      ['-e', `console.log(JSON.stringify(require(${JSON.stringify(path.join(deployRoot, 'dist', 'host_probe.js'))})));`],
      { cwd: deployRoot, encoding: 'utf8' }
    );
    assert.strictEqual(probe.status, 0, `Deployed workspace_pkg probe failed: ${probe.stderr}`);
    assert.deepStrictEqual(JSON.parse(probe.stdout.trim()).launcher, fakeMarker);

    const { loadWorkspacePackage } = require(path.join(ROOT, 'dist', 'src', 'workspace_pkg.js'));
    assert.throws(() => loadWorkspacePackage('@konoha/nonexistent-phase6a', 'apps/nonexistent'), /MODULE_NOT_FOUND|Cannot find module/);
  } finally {
    fs.rmSync(deployRoot, { recursive: true, force: true });
  }

  console.log('  ok   host_loader, vscode mock hook, deployed fallback, and negative bounds verified');
}

function assertZeroIntraPackageCycles() {
  const graph = new Map();
  const tsFiles = fs.readdirSync(MCP_APP_SRC).filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts'));
  for (const file of tsFiles) {
    const full = path.join(MCP_APP_SRC, file);
    const src = fs.readFileSync(full, 'utf8');
    const deps: ReturnType<typeof JSON.parse>[] = [];
    for (const m of src.matchAll(/(?:from|require\()\s*['"](\.[^'"]+)['"]/g)) {
      let target = path.resolve(MCP_APP_SRC, m[1].replace(/\.js$/, ''));
      if (fs.existsSync(`${target}.ts`)) target = `${target}.ts`;
      else if (fs.existsSync(path.join(target, 'index.ts'))) target = path.join(target, 'index.ts');
      if (target.startsWith(MCP_APP_SRC) && fs.existsSync(target)) {
        deps.push(path.relative(MCP_APP_SRC, target));
      }
    }
    graph.set(file, deps);
  }

  const cycles: ReturnType<typeof JSON.parse>[] = [];
  const visited = new Set();
  const stack = new Set();
  const trail: ReturnType<typeof JSON.parse>[] = [];
  const dfs = (node) => {
    visited.add(node);
    stack.add(node);
    trail.push(node);
    for (const next of graph.get(node) || []) {
      if (!visited.has(next)) dfs(next);
      else if (stack.has(next)) cycles.push(trail.slice(trail.indexOf(next)).concat(next));
    }
    trail.pop();
    stack.delete(node);
  };
  for (const node of graph.keys()) {
    if (!visited.has(node)) dfs(node);
  }
  assert.deepStrictEqual(cycles, [], `Unexpected @konoha/mcp-server intra-package cycles: ${JSON.stringify(cycles)}`);
  console.log(`  ok   @konoha/mcp-server intra-package DAG verified (${tsFiles.length} modules, 0 cycles)`);
}

function exerciseStdioEntrypoint(entryPath, expectedVersion) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entryPath], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    let stderr = '';
    const byId = new Map();
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for stdio JSON-RPC responses from ${entryPath}. stderr=${stderr}`));
    }, 15000);

    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed && parsed.id !== undefined) byId.set(parsed.id, parsed);
        } catch (err) {
          clearTimeout(timer);
          child.kill('SIGKILL');
          reject(new Error(`Invalid JSON line from ${entryPath}: ${line} (${(err instanceof Error ? err.message : String(err))})`));
          return;
        }
      }
      if (byId.size >= 4) {
        child.stdin.end();
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        assert.strictEqual(code, 0, `${entryPath} exited ${code}; stderr=${stderr}`);
        assert.ok(!stderr.includes('uncaughtException'), `${entryPath} logged uncaughtException: ${stderr}`);
        assert.strictEqual(byId.get(1).error.code, -32002, 'pre-init tools/list must fail with -32002');
        assert.strictEqual(byId.get(2).result.serverInfo.version, expectedVersion);
        assert.ok(Array.isArray(byId.get(3).result.tools) && byId.get(3).result.tools.length >= 58);
        const toolPayload = JSON.parse(byId.get(4).result.content[0].text);
        assert.strictEqual(toolPayload.basename, 'package.json');
        assert.ok(toolPayload.size_bytes > 0);
        resolve(byId.get(3).result.tools.length);
      } catch (err) {
        reject(err);
      }
    });

    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n');
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', clientInfo: { name: 'phase6a-test', version: '1.0' } }
    }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }) + '\n');
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'file_info', arguments: { path: 'package.json' } }
    }) + '\n');
  });
}

async function main() {
  console.log('Running test_mcp_server_app_composition...');
  const rootVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

  assertCompositionExportsAndIdentity();
  assertHostLoaderAndVscodeHook();
  const hostLoaderRuntime = require(path.join(MCP_APP_DIST, 'host_loader.js')) as typeof import('../apps/mcp-server/src/host_loader.ts');
  const optionalHostHookBase = hostLoaderRuntime.loadOptionalHostSrcModule<{ isCanonicalKonohaSubagentName?: unknown }>('hook-base', ROOT);
  assert.strictEqual(typeof optionalHostHookBase?.isCanonicalKonohaSubagentName, 'function', 'loadOptionalHostSrcModule must load present host src modules');
  assertZeroIntraPackageCycles();

  const shimToolsCount = await exerciseStdioEntrypoint(path.join(ROOT, 'dist', 'src', 'file_tools_mcp.js'), rootVersion);
  const pkgToolsCount = await exerciseStdioEntrypoint(path.join(MCP_APP_DIST, 'index.js'), rootVersion);
  assert.strictEqual(pkgToolsCount, shimToolsCount);
  console.log(`  ok   stdio JSON-RPC execution verified via src/file_tools_mcp.js and @konoha/mcp-server (${pkgToolsCount} tools)`);

  // Fast boot invariant: initialize + tools/list + file_info must not eagerly load @konoha/domain barrel or workflow graph dispatch.
  const isoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-phase6a-boot-'));
  try {
    const bootProbe = spawnSync(process.execPath, ['-e', `
      (async () => {
        const mcp = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'file_tools_mcp.js'))});
        const session = mcp.createMcpSession({ syncGlobals: false });
        await session.handleRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'codex' } } });
        await session.handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        const keys = Object.keys(require.cache);
        console.log(JSON.stringify({
          loadedMcpBarrel: keys.some((k) => /[\\\\/]apps[\\\\/]mcp-server[\\\\/]dist[\\\\/]index\\.js$/.test(k)),
          loadedServerJs: keys.some((k) => /[\\\\/]apps[\\\\/]mcp-server[\\\\/]dist[\\\\/]server\\.js$/.test(k)),
          loadedDomainBarrel: keys.some((k) => /[\\\\/]packages[\\\\/]domain[\\\\/]dist[\\\\/]index\\.js$/.test(k)),
          loadedWorkflowDispatch: keys.some((k) => /[\\\\/]workflow_graph_dispatch\\.js$/.test(k))
        }));
      })();
    `], {
      cwd: ROOT,
      env: { ...process.env, HOME: isoHome, USERPROFILE: isoHome, KONOHA_HOME: path.join(isoHome, '.konoha'), KONOHA_DB_PATH: path.join(isoHome, '.konoha', 'konoha.db') },
      encoding: 'utf8'
    });
    assert.strictEqual(bootProbe.status, 0, `boot probe failed: ${bootProbe.stderr}`);
    const bootStats = JSON.parse(bootProbe.stdout.trim());
    assert.strictEqual(bootStats.loadedMcpBarrel, false, 'MCP shim must load subpath directly instead of @konoha/mcp-server barrel');
    assert.strictEqual(bootStats.loadedServerJs, false, 'MCP boot/init/tools_list must not load server.js');
    assert.strictEqual(bootStats.loadedDomainBarrel, false, 'MCP boot/init/tools_list must not load @konoha/domain barrel');
    assert.strictEqual(bootStats.loadedWorkflowDispatch, false, 'MCP boot/init/tools_list must not load workflow_graph_dispatch');
    console.log('  ok   MCP boot/init/tools_list defers barrels, server.js, and workflow_graph_dispatch');
  } finally {
    fs.rmSync(isoHome, { recursive: true, force: true });
  }

  console.log('\nAll test_mcp_server_app_composition checks passed!');
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
