'use strict';

export const PLUGIN_MANIFEST_JSON = JSON.stringify({
  name: 'konoha-mcp-guard',
  description: 'Konoha repository-only JS guardrail enforcing Konoha MCP tools and maintenance skills across all 8 harnesses.',
  version: '1.0.0'
}, null, 2) + '\n';

export const PLUGIN_HOOKS_JSON = JSON.stringify({
  'konoha-mcp-guard': {
    enabled: true,
    PreToolUse: [{
      matcher: 'Read|read|read_file|view_file|view_file_outline|view_code_item|view_symbol|Grep|grep|grep_search|Glob|glob|find_by_name|list_dir|LS|Bash|bash|run_command|shell|Write|Edit|edit_file|write_file|replace_file_content|write_to_file|call_mcp_tool|mcp__semble__.*|mcp__skills-db__.*',
      hooks: [{ type: 'command', command: 'node scripts/konoha_project_mcp_guard.js --harness antigravity', timeout: 10 }]
    }]
  }
}, null, 2) + '\n';

export const PLUGIN_GUARD_BRIDGE_JS = `'use strict';

/**
 * .agents/plugins/konoha-mcp-guard/guard.js
 *
 * Project-local JS bridge exposing the Konoha-MCP-only guardrail for all
 * 8 supported harnesses inside the Konoha repository only.
 */

const path = require('path');
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const {
  SUPPORTED_HARNESSES,
  createHarnessInterceptor,
  evaluateProjectMcpGuardrail,
  handleHarnessToolCall
} = require(path.join(repoRoot, 'src', 'project_konoha_mcp_guardrail'));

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
