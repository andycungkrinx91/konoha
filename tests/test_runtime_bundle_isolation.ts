// Deployed-runtime isolation: compiled `dist/bin` must resolve only inside `dist/`,
// the runtime mirror must carry every workspace package, and the synced tree must
// boot the CLI and the MCP server on a host without a repo `src/`.

require('./helpers/isolate_db.ts');

'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { rmSyncWithRetry, tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-runtime-isolation-'));

function fail(message: string): never {
  throw new Error(message);
}

function requireFromDist<T>(relative: string): T {
  return require(path.join(ROOT, 'dist', relative)) as T;
}

interface RuntimeGuard {
  findEscapingRuntimeRequires: (distDir: string) => Array<{ file: string; specifier: string }>;
  assertRuntimeImportsSelfContained: (distDir: string) => void;
  pruneRemovedMirrorFiles: (srcDir: string, destDir: string) => number;
}

interface DeployInstaller {
  resolveWorkspaceMirrorTargets: (rootDir: string) => Array<[string, string]>;
}

const guard = requireFromDist<RuntimeGuard>(path.join('bin', 'lib', 'upgrade_verify.js'));
const installer = requireFromDist<DeployInstaller>(path.join('src', 'deploy_installer.js'));

function writeFile(root: string, relative: string, content: string): void {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function assertCompiledBinStaysInsideDist(): void {
  const offenders = guard.findEscapingRuntimeRequires(path.join(ROOT, 'dist'));
  assert.deepEqual(
    offenders,
    [],
    `compiled dist/bin must not require a path outside dist/: ${JSON.stringify(offenders.slice(0, 3))}`
  );
  guard.assertRuntimeImportsSelfContained(path.join(ROOT, 'dist'));
  console.log('  ok   repo dist/bin requires stay inside dist/');
}

function assertLegacyTreeIsDetectedAndPruned(): void {
  const srcDist = path.join(tempRoot, 'legacy-src');
  const destDist = path.join(tempRoot, 'legacy-dest');
  writeFile(srcDist, 'bin/lib/current.js', "const helper = require('./helper');\nmodule.exports = helper;\n");
  writeFile(srcDist, 'bin/lib/helper.js', 'module.exports = {};\n');
  writeFile(destDist, 'bin/lib/current.js', "const helper = require('./helper');\nmodule.exports = helper;\n");
  writeFile(destDist, 'bin/lib/helper.js', 'module.exports = {};\n');
  writeFile(destDist, 'bin/lib/prompt.js', "const platform = require('../../../src/platform_utils');\n");
  writeFile(destDist, 'bin/commands/agent.js', "const util = require('../../../src/agent_utils');\n");
  writeFile(destDist, 'bin/commands/runtime.js', "const shared = require('../../src/shared_util');\n");

  const offenders = guard.findEscapingRuntimeRequires(destDist);
  assert.equal(offenders.length, 2, 'only requires that escape dist/ may be reported');
  assert.deepEqual(
    offenders.map((entry) => entry.file).sort(),
    ['bin/commands/agent.js', 'bin/lib/prompt.js'],
    'offending files must be named'
  );
  assert.throws(
    () => guard.assertRuntimeImportsSelfContained(destDist),
    /dist\/bin is not self-contained/,
    'a legacy tree must fail closed instead of installing a dead CLI'
  );

  const removed = guard.pruneRemovedMirrorFiles(srcDist, destDist);
  assert.ok(removed >= 2, 'mirror prune must delete entries the source no longer ships');
  assert.ok(!fs.existsSync(path.join(destDist, 'bin/lib/prompt.js')), 'stale prompt.js must be pruned');
  guard.assertRuntimeImportsSelfContained(destDist);
  console.log('  ok   legacy src/-relative requires are detected, fail closed and get pruned');
}

function assertEveryWorkspacePackageIsMirrored(): void {
  const targets = installer.resolveWorkspaceMirrorTargets(ROOT);
  const mapped = new Map(targets);
  for (const required of [
    'packages/contracts',
    'packages/primitives',
    'packages/kernel',
    'packages/domain',
    'packages/adapters',
    'packages/motion',
    'apps/cli',
    'apps/mcp-server'
  ]) {
    assert.ok(mapped.has(required), `${required} must be mirrored into the synced runtime`);
  }
  assert.equal(mapped.get('packages/motion'), 'dist', 'packages/motion must mirror its dist build');
  assert.ok(!mapped.has('apps/web'), 'apps/web ships through its own web build');

  for (const group of ['packages', 'apps']) {
    for (const entry of fs.readdirSync(path.join(ROOT, group), { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'web' || entry.name === 'node_modules') continue;
      const rel = `${group}/${entry.name}`;
      if (!fs.existsSync(path.join(ROOT, rel, 'package.json'))) continue;
      assert.ok(mapped.has(rel), `workspace package ${rel} must be mirrored, not forgotten in a fixed list`);
    }
  }
  console.log('  ok   runtime mirror derives every workspace package, packages/motion included');
}

function createMirroredRuntime(): string {
  const runtime = path.join(tempRoot, 'runtime');
  fs.cpSync(path.join(ROOT, 'dist'), path.join(runtime, 'dist'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(runtime, 'package.json'));
  fs.copyFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), path.join(runtime, 'dist', 'src', 'mcp_tool_manifest.json'));
  fs.copyFileSync(path.join(ROOT, 'src', 'file_tools_launcher.sh'), path.join(runtime, 'dist', 'src', 'file_tools_launcher.sh'));

  const targets = installer.resolveWorkspaceMirrorTargets(ROOT);
  for (const [rel, sub] of targets) {
    const source = path.join(ROOT, rel);
    const target = path.join(runtime, rel);
    fs.mkdirSync(target, { recursive: true });
    fs.copyFileSync(path.join(source, 'package.json'), path.join(target, 'package.json'));
    if (fs.existsSync(path.join(source, sub))) {
      fs.cpSync(path.join(source, sub), path.join(target, sub), { recursive: true });
    }
  }

  const modules = path.join(runtime, 'node_modules');
  fs.mkdirSync(path.join(modules, '@konoha'), { recursive: true });
  for (const entry of fs.readdirSync(path.join(ROOT, 'node_modules'), { withFileTypes: true })) {
    if (entry.name === '@konoha' || entry.name === '.bin') continue;
    fs.symlinkSync(path.join(ROOT, 'node_modules', entry.name), path.join(modules, entry.name), 'junction');
  }
  for (const [rel] of targets) {
    fs.symlinkSync(path.join(runtime, rel), path.join(modules, '@konoha', path.basename(rel)), 'junction');
  }
  return runtime;
}

function runCliVersion(runtime: string): string {
  const result = execFileSync(process.execPath, [path.join(runtime, 'dist', 'bin', 'cli.js'), 'version'], {
    cwd: runtime,
    encoding: 'utf8',
    env: { ...process.env, KONOHA_HOME: path.join(tempRoot, 'home'), KONOHA_SKIP_UPDATE_CHECK: '1' },
    timeout: 120000
  });
  return result;
}

interface McpResponse {
  id?: number;
  result?: { serverInfo?: { name?: string }; tools?: Array<{ name?: string }> };
}

function runMcpHandshake(runtime: string): Promise<{ responses: McpResponse[]; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(runtime, 'dist', 'src', 'file_tools_mcp.js')], {
      cwd: runtime,
      env: { ...process.env, KONOHA_HOME: path.join(tempRoot, 'home'), KONOHA_CLIENT: 'pi' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    const responses: McpResponse[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`MCP handshake timed out. stderr: ${stderr.slice(-800)}`));
    }, 90000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      const lines = stdout.split('\n');
      stdout = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line) as McpResponse);
        } catch {
          // Server log lines are not JSON-RPC frames.
        }
      }
      if (responses.length >= 2) {
        clearTimeout(timer);
        child.kill();
        resolve({ responses, stderr });
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code: number | null) => {
      if (responses.length < 2) {
        clearTimeout(timer);
        reject(new Error(`MCP server exited with ${code}. stderr: ${stderr.slice(-800)}`));
      }
    });

    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'isolation-test', version: '1.0.0' } }
    })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
  });
}

async function assertSyncedRuntimeBoots(): Promise<void> {
  const runtime = createMirroredRuntime();
  const versionOutput = runCliVersion(runtime);
  assert.match(versionOutput, /\d+\.\d+\.\d+/, `cli.js version must print a version, got: ${versionOutput.slice(0, 200)}`);

  const { responses } = await runMcpHandshake(runtime);
  assert.equal(responses.length >= 2, true, 'MCP server must answer initialize and tools/list');
  assert.equal(responses[0].result?.serverInfo?.name, 'konoha', 'MCP server must identify as konoha');
  const tools = responses[1].result?.tools ?? [];
  assert.equal(tools.length, 58, `tools/list must expose 58 tools, got ${tools.length}`);
  const names = new Set(tools.map((tool) => tool.name));
  assert.ok(names.has('sannin'), 'tools/list must expose sannin');
  assert.ok(names.has('anti_slop'), 'tools/list must expose anti_slop');
  console.log(`  ok   synced runtime without src/ boots the CLI and the MCP server (${tools.length} tools)`);
}

console.log('Running test_runtime_bundle_isolation: deployed runtime without a repo src/...');

assertCompiledBinStaysInsideDist();
assertLegacyTreeIsDetectedAndPruned();
assertEveryWorkspacePackageIsMirrored();

assertSyncedRuntimeBoots()
  .then(() => {
    rmSyncWithRetry(tempRoot);
    console.log('All runtime bundle isolation tests passed cleanly!');
  })
  .catch((err: unknown) => {
    tryRmSyncWithRetry(tempRoot, { label: 'runtime isolation temp dir' });
    console.error(err instanceof Error ? (err.stack || err.message) : err);
    process.exit(1);
  });
