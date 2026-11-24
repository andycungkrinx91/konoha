'use strict';

/**
 * Konoha MCP Client Subsystems Manager (Facade)
 * Modularized into:
 * - src/mcp_clients/common.ts
 * - src/mcp_clients/claude_code.ts
 * - src/mcp_clients/command_code.ts
 *
 * Re-exported rather than required so the facade carries the real signatures;
 * a hand-maintained `module.exports` copy is how the old file lost its types.
 *
 * Permission Grants Reference:
 * mcp__konoha__*
 * mcp__aislop__*
 * Shell(rtk *)
 */

export {
  CLAUDE_JSON,
  COMMANDCODE_JSON,
  CLAUDE_SETTINGS,
  KONOHA_MCP_NAMES,
  isClaudeCodeInstalled,
  isCommandCodeInstalled,
  buildStdioMcpServers,
  initRtkHook,
  resolveRtkRuleTemplate,
  buildClientToolGrants,
  mergeJsonFile,
  backupFile
} from './mcp_clients/common';

export {
  deployClaudeCodeRtkRule,
  registerClaudeCodeGlobalMcp,
  registerClaudeCodePermissions,
  registerClaudeCodeNativeBlocker,
  buildClaudeCodeBashGuardSource,
  registerClaudeCodeBashGuard,
  registerClaudeCodeWorkflowReminder,
  deployClaudeCodeRules,
  adaptInstructionsForClaudeCode,
  generateClaudeCodeSubagent,
  deployProjectClaudeMd,
  removeProjectClaudeMd,
  ensureClaudeCodeSetup,
  getClaudeCodeStatus,
  removeClaudeCodeConfig
} from './mcp_clients/claude_code';

export {
  deployCommandCodeRtkRule,
  registerCommandCodeGlobalMcp,
  registerCommandCodePermissions,
  ensureCommandCodeSetup,
  buildCommandCodeBlockerSource,
  registerCommandCodeNativeBlocker,
  deployCommandCodeRules,
  getCommandCodeStatus,
  removeCommandCodeConfig
} from './mcp_clients/command_code';

export { isRtkInstalled } from './platform_utils';