'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { spawn, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

function runMcpHandshake(entryPath: string, cwd?: string, extraEnv: Record<string, string | undefined> = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entryPath], {
      cwd: cwd || REPO_ROOT,
      env: { ...process.env, ...extraEnv },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    interface McpShimResponse {
      id?: number;
      result?: {
        serverInfo?: unknown;
        tools?: unknown[];
      };
    }
    let done = false;
    const responses: McpShimResponse[] = [];

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill('SIGTERM');
      reject(new Error(`Timeout waiting for MCP response from ${entryPath}. stderr=${stderr}`));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      const lines = stdout.split('\n');
      stdout = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line));
        } catch (err) {
          if (!done) {
            done = true;
            clearTimeout(timer);
            child.kill('SIGTERM');
            reject(new Error(`Invalid JSON line from ${entryPath}: ${line} (${err instanceof Error ? err.message : String(err)})`));
          }
          return;
        }
      }
      if (responses.length >= 2 && !done) {
        done = true;
        clearTimeout(timer);
        child.kill('SIGTERM');
        resolve(responses);
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('exit', (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        reject(new Error(`${entryPath} exited prematurely with code ${code}; stderr=${stderr}`));
      }
    });

    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'shim-regression-test', version: '1.0' }
      }
    }) + '\n');

    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {}
    }) + '\n');
  });
}

async function main() {
  console.log('Testing launcher & server compiled-output shims...');

  const launcherPath = path.join(REPO_ROOT, 'dist', 'src', 'file_tools_launcher.js');
  interface ShimResponseItem {
    id?: number;
    result?: {
      serverInfo?: unknown;
      tools?: unknown[];
    };
  }
  const directResponses = (await runMcpHandshake(launcherPath, REPO_ROOT)) as ShimResponseItem[];
  const initResp = directResponses.find((r) => r.id === 1);
  const listResp = directResponses.find((r) => r.id === 2);
  if (!initResp?.result?.serverInfo) throw new Error('Expected initialize serverInfo from src/file_tools_launcher.js');
  const directTools = listResp?.result?.tools;
  if (!Array.isArray(directTools)) throw new Error('Expected tools array from src/file_tools_launcher.js');
  assert(directTools.length >= 30, `Expected >= 30 tools, got ${directTools.length}`);
  console.log(`  ok   direct src/file_tools_launcher.js (${directTools.length} tools)`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_launcher_shim_'));
  try {
    const symlinkLauncher = path.join(tmpRoot, 'file_tools_launcher.js');
    const symlinkMcp = path.join(tmpRoot, 'file_tools_mcp.js');
    fs.symlinkSync(launcherPath, symlinkLauncher);
    fs.symlinkSync(path.join(REPO_ROOT, 'dist', 'src', 'file_tools_mcp.js'), symlinkMcp);
    fs.writeFileSync(path.join(tmpRoot, '.node_exec_path'), process.execPath + '\n', 'utf8');

    const symlinkResponses = (await runMcpHandshake(symlinkLauncher, tmpRoot)) as ShimResponseItem[];
    const symlinkList = symlinkResponses.find((r) => r.id === 2);
    const symlinkTools = symlinkList?.result?.tools;
    if (!Array.isArray(symlinkTools)) throw new Error('Expected tools/list via symlinked runtime dir');
    assert(symlinkTools.length >= 30, 'Expected tools/list via symlinked runtime dir');
    console.log(`  ok   symlinked launcher + .node_exec_path (${symlinkTools.length} tools)`);

    const coreResponses = (await runMcpHandshake(symlinkLauncher, tmpRoot, { KONOHA_MCP_PROFILE: 'core' })) as ShimResponseItem[];
    const coreTools = coreResponses.find((r) => r.id === 2)?.result?.tools as Array<{ name?: string }> | undefined;
    assert(Array.isArray(coreTools) && coreTools.length === 4, `Expected 4 core tools under KONOHA_MCP_PROFILE=core, got ${coreTools?.length}`);
    const expectedCodeToolNames = [
      'code_impact',
      'code_related',
      'code_search',
      'code_symbol',
      'find_files_clean',
      'get_file_structure',
      'read_file_head',
      'read_file_range',
      'report_from_agent',
      'sannin',
      'token_efficient_grep'
    ];
    for (const extraEnv of [{ KONOHA_MCP_PROFILE: 'code' }, { OPENCODE_CLIENT: '1', KONOHA_MCP_PROFILE: 'code' }]) {
      const codeResponses = (await runMcpHandshake(symlinkLauncher, tmpRoot, extraEnv)) as ShimResponseItem[];
      const codeTools = codeResponses.find((r) => r.id === 2)?.result?.tools as Array<{ name?: string }> | undefined;
      if (!Array.isArray(codeTools) || codeTools.length !== 11) {
        throw new Error(`Expected 11 code-profile tools under ${JSON.stringify(extraEnv)}, got ${Array.isArray(codeTools) ? codeTools.length : typeof codeTools}`);
      }
      const actualNames = codeTools.map((t) => String(t?.name || '')).sort();
      assert.deepStrictEqual(actualNames, expectedCodeToolNames, `Unexpected code-profile tool set under ${JSON.stringify(extraEnv)}`);
    }
    const fullResponses = (await runMcpHandshake(symlinkLauncher, tmpRoot, { OPENCODE_CLIENT: '1', KONOHA_MCP_PROFILE: 'full' })) as ShimResponseItem[];
    const fullTools = fullResponses.find((r) => r.id === 2)?.result?.tools;
    assert(Array.isArray(fullTools) && fullTools.length === 58, `Expected 58 tools under KONOHA_MCP_PROFILE=full, got ${fullTools?.length}`);
    console.log('  ok   core/full MCP profile advertising (4 core vs 58 full)');
  } finally {
    rmSyncWithRetry(tmpRoot, { maxRetries: 10, retryDelayMs: 100 });
  }

  const serverPath = path.join(REPO_ROOT, 'dist', 'src', 'server.js');
  const cliOk = spawnSync(process.execPath, [serverPath, '--tool', 'file_info', JSON.stringify({ path: 'package.json' })], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  });
  assert.strictEqual(cliOk.status, 0, `src/server.js --tool file_info failed: ${cliOk.stderr} stdout=${cliOk.stdout}`);
  const parsed = JSON.parse((cliOk.stdout || '').trim());
  assert.strictEqual(parsed.basename, 'package.json', 'Expected package.json metadata from src/server.js CLI');
  assert(parsed.size_bytes > 0, 'Expected positive file size from src/server.js CLI');

  const cliBadJson = spawnSync(process.execPath, [serverPath, '--tool', 'file_info', '{bad'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  });
  assert.notStrictEqual(cliBadJson.status, 0, 'Expected non-zero exit for invalid --args JSON');
  console.log('  ok   src/server.js CLI forwarding');
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
