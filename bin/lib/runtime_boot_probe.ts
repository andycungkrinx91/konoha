/**
 * bin/lib/runtime_boot_probe.ts — does the synced runtime actually run?
 *
 * `konoha upgrade` used to verify itself with a version string, which stays
 * green while `~/.konoha/dist/src/file_tools_mcp.js` dies on a missing
 * workspace package (`Cannot find module '@konoha/motion'`, issue #41). This
 * boots the deployed server over stdio and requires a real `tools/list` answer.
 */

import { messageOf } from './cli_types.js';

const path = require('path');

/** 15s is enough for a cold `tools/list` and short enough to never wedge an upgrade. */
const RUNTIME_MCP_BOOT_TIMEOUT_MS = 15000;
/** `src/mcp_tool_manifest.json` declares 58 canonical tools; fewer means a partial load. */
const MIN_RUNTIME_MCP_TOOLS = 58;

interface RuntimeBootResult {
  ok: boolean;
  error?: string;
  toolCount?: number;
}

function probeRuntimeMcpBoot(runtimeDir: string, options: { timeoutMs?: number } = {}): RuntimeBootResult {
  const timeoutMs = options.timeoutMs || RUNTIME_MCP_BOOT_TIMEOUT_MS;
  const fileToolsPath = path.join(runtimeDir, 'dist', 'src', 'file_tools_mcp.js');
  const serverPath = path.join(runtimeDir, 'dist', 'src', 'server.js');
  try {
    const { smokeTestKonohaFilesMcp } = require('./runtime_mcp') as {
      smokeTestKonohaFilesMcp: (
        useLauncher?: boolean,
        opts?: { timeoutMs?: number; serverPath?: string }
      ) => RuntimeBootResult;
    };
    const fileToolsResult = smokeTestKonohaFilesMcp(false, { timeoutMs, serverPath: fileToolsPath });
    if (!fileToolsResult.ok) return fileToolsResult;
    const serverResult = smokeTestKonohaFilesMcp(false, { timeoutMs, serverPath });
    if (!serverResult.ok) {
      return { ok: false, error: `server.js boot failed: ${serverResult.error || 'unknown error'}` };
    }
    const minTools = Math.min(fileToolsResult.toolCount || 0, serverResult.toolCount || 0);
    return { ok: true, toolCount: minTools };
  } catch (err) {
    return { ok: false, error: messageOf(err) };
  }
}

/** One failure string for the upgrade gate, or null when the server boots. */
function runtimeMcpBootFailure(
  runtimeDir: string,
  options: { probe?: (dir: string) => RuntimeBootResult } = {}
): string | null {
  const probe = options.probe || probeRuntimeMcpBoot;
  let result: RuntimeBootResult;
  try {
    result = probe(runtimeDir);
  } catch (err) {
    return `Runtime MCP server failed to boot: ${messageOf(err)}`;
  }
  if (!result.ok) return `Runtime MCP server failed to boot: ${result.error || 'unknown error'}`;
  if (typeof result.toolCount === 'number' && result.toolCount < MIN_RUNTIME_MCP_TOOLS) {
    return `Runtime MCP server returned ${result.toolCount} tools (expected at least ${MIN_RUNTIME_MCP_TOOLS})`;
  }
  return null;
}

export { RUNTIME_MCP_BOOT_TIMEOUT_MS, MIN_RUNTIME_MCP_TOOLS, probeRuntimeMcpBoot, runtimeMcpBootFailure };
export type { RuntimeBootResult };
