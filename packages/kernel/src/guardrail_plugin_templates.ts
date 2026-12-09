'use strict';

export const PLUGIN_MANIFEST_JSON = JSON.stringify({
  name: 'konoha-mcp-guard',
  description: 'Konoha repository-only TS guardrail enforcing Konoha MCP tools and maintenance skills across all 8 harnesses.',
  version: '1.0.0'
}, null, 2) + '\n';

export const PLUGIN_HOOKS_JSON = JSON.stringify({
  'konoha-mcp-guard': {
    enabled: true,
    PreToolUse: [{
      matcher: 'Read|read|read_file|view_file|view_file_outline|view_code_item|view_symbol|Grep|grep|grep_search|Glob|glob|find_by_name|list_dir|LS|Bash|bash|run_command|shell|Write|Edit|edit_file|write_file|replace_file_content|write_to_file|call_mcp_tool|mcp__semble__.*|mcp__skills-db__.*',
      hooks: [{ type: 'command', command: 'node scripts/konoha_project_mcp_guard.ts --harness antigravity', timeout: 10 }]
    }]
  }
}, null, 2) + '\n';

export const PLUGIN_GUARD_BRIDGE_TS = `'use strict';

/**
 * .agents/plugins/konoha-mcp-guard/guard.ts
 *
 * Project-local TypeScript bridge exposing the Konoha-MCP-only guardrail for all
 * 8 supported harnesses inside the Konoha repository only.
 */

const fs = require('node:fs');
const path = require('node:path');

const repoRoot: string = path.resolve(__dirname, '..', '..', '..');
const guardrailCandidates: string[] = [
  path.join(repoRoot, 'dist', 'src', 'project_konoha_mcp_guardrail.js'),
  path.join(repoRoot, 'dist', 'project_konoha_mcp_guardrail.js'),
  path.join(repoRoot, 'src', 'project_konoha_mcp_guardrail.ts')
];
const resolvedGuardrail = guardrailCandidates.find((candidate) => fs.existsSync(candidate))
  || guardrailCandidates[0];

const {
  SUPPORTED_HARNESSES,
  createHarnessInterceptor,
  evaluateProjectMcpGuardrail,
  handleHarnessToolCall
} = require(resolvedGuardrail) as {
  SUPPORTED_HARNESSES: readonly string[];
  createHarnessInterceptor: (harness: string, defaults?: Record<string, unknown>) => unknown;
  evaluateProjectMcpGuardrail: unknown;
  handleHarnessToolCall: unknown;
};

const interceptors = Object.freeze(
  Object.fromEntries(
    SUPPORTED_HARNESSES.map((harness) => [
      harness,
      createHarnessInterceptor(harness, {
        projectRoot: repoRoot,
        throwOnDeny: harness === 'opencode'
      })
    ])
  )
);

module.exports = {
  SUPPORTED_HARNESSES,
  interceptors,
  evaluateProjectMcpGuardrail,
  handleHarnessToolCall,
  createHarnessInterceptor
};
`;
