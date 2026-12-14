'use strict';

/**
 * Konoha Subagent Architecture Manager (Facade)
 * Modularized into:
 * - src/agent_storage.ts
 * - src/agent_deployer.ts
 * - src/agent_crud.ts
 */

import configAccess = require('@konoha/kernel');
import agentStorage = require('./agent_storage');
import agentDeployer = require('./agent_deployer');
import agentCrud = require('./agent_crud');

interface YamlUtilsLib {
  parseYaml: (raw: string | null | undefined) => unknown;
  stringifyYaml: (val: unknown, indent?: number) => string;
}

interface SanninLike {
  (prompt: unknown, taskDir?: unknown, projectPath?: unknown, sessionId?: unknown, options?: Record<string, unknown>): unknown;
}

const { parseYaml, stringifyYaml } = configAccess.loadBinLib<YamlUtilsLib>('yaml_utils');

const {
  loadAgents,
  saveAgents,
  _getDbSkills,
  _getCachedAgents,
  _setCachedAgents,
  _getPythonCmd,
  normalizeLegacySkillName,
  getSkillsForAgentFromDb
} = agentStorage;

const {
  buildDefineSubagentGuide,
  buildLightweightMarkdownContent,
  generateGeminiMd,
  generateClaudeCodeMd,
  generateAgentsMd,
  getCliVersion,
  injectManagedConfig,
  removeManagedConfigRegion,
  regenerateAndDeploy,
  deployProjectWorkspace
} = agentDeployer;

const {
  createSubagent,
  findAgent,
  embedSkill,
  unembedSkill,
  updateAgentModel,
  getOfficialAgentNames,
  deleteAgent,
  updateAgent
} = agentCrud;

const SUPPORTED_CLIENTS = [
  'antigravity',
  'cursor',
  'claude',
  'opencode',
  'commandcode',
  'codex',
  'pi',
  'omp'
];

function ensureClientSetup(client: string, options: Record<string, unknown> = {}): unknown {
  const normClient = String(client || '').toLowerCase().trim();
  if (!SUPPORTED_CLIENTS.includes(normClient)) {
    throw new Error(`Unknown or unsupported client: ${client}. Supported clients: ${SUPPORTED_CLIENTS.join(', ')}`);
  }

  switch (normClient) {
    case 'antigravity':
      return require('./antigravity_manager').ensureAntigravitySetup(options);
    case 'cursor':
      return require('./cursor_manager').ensureCursorSetup(options);
    case 'claude':
      return require('./mcp_clients_manager').ensureClaudeCodeSetup(options);
    case 'opencode':
      return require('./opencode_manager').ensureOpenCodeSetup(options);
    case 'commandcode':
      return require('./mcp_clients_manager').ensureCommandCodeSetup(options);
    case 'codex':
      return require('./codex_manager').ensureCodexSetup(options);
    case 'pi':
      return require('./pi_manager').ensurePiSetup(options);
    case 'omp':
      return require('./omp_manager').ensureOmpSetup(options);
    default:
      throw new Error(`Unsupported client: ${normClient}`);
  }
}

function getClientStatus(client: string): unknown {
  const normClient = String(client || '').toLowerCase().trim();
  switch (normClient) {
    case 'antigravity':
      return require('./antigravity_manager').getAntigravityStatus();
    case 'cursor':
      return require('./cursor_manager').getCursorStatus();
    case 'claude':
      return require('./mcp_clients_manager').getClaudeCodeStatus();
    case 'opencode':
      return require('./opencode_manager').getOpenCodeStatus();
    case 'commandcode':
      return require('./mcp_clients_manager').getCommandCodeStatus();
    case 'codex':
      return require('./codex_manager').getCodexStatus();
    case 'pi':
      return require('./pi_manager').getPiStatus();
    case 'omp':
      return require('./omp_manager').getOmpStatus();
    default:
      throw new Error(`Unknown client for status: ${client}`);
  }
}

function validateWorkflowDispatch(payload: unknown = {}): Record<string, unknown> {
  const opts = (typeof payload === 'object' && payload !== null) ? payload as Record<string, unknown> : { task: String(payload || '') };
  const taskText = String(opts.task || opts.description || opts.prompt || opts.choice || opts.gate_action || '').trim();
  const hasTaskDir = Boolean(opts.taskDir || opts.task_dir || opts.task_id || opts.taskId);

  if (!taskText && !hasTaskDir) {
    return { ok: false, error: 'Direct structured MCP argument "task" is required.' };
  }

  if (
    opts.file === 'prompt.md' || opts.file === 'delegate.md' || opts.file === 'delegated.md' ||
    opts.file === 'plan.md' || opts.file === 'finding.md' || opts.file === 'findings.md' ||
    /\b(read|check|load|process|open|inspect|view|use)\s+.*?\b(prompt\.md|delegate\.md|delegated\.md|plan\.md|finding\.md|findings\.md)\b/i.test(taskText)
  ) {
    return {
      ok: false,
      reason: 'retired_file_ipc',
      error: 'File-based IPC (plan.md / delegate.md / delegated.md / finding.md / prompt.md) is retired and rejected. Pass task instructions, context, constraints, and skills via direct structured MCP arguments and contract JSONL records.'
    };
  }

  if (opts.client) {
    const normClient = String(opts.client).toLowerCase().trim();
    if (!SUPPORTED_CLIENTS.includes(normClient)) {
      return { ok: false, error: `Client "${String(opts.client)}" is not supported. Supported clients: ${SUPPORTED_CLIENTS.join(', ')}` };
    }
  }

  return { ok: true, task: taskText };
}

function runCanonicalWorkflow(prompt: unknown, options: Record<string, unknown> = {}): unknown {
  const check = validateWorkflowDispatch({ prompt, ...options });
  if (!check.ok) {
    throw new Error(String(check.error));
  }
  const workflow = require('./mcp/workflow') as { runSannin: SanninLike };
  return workflow.runSannin(prompt, options.taskDir, options.projectPath, options.sessionId, options);
}

function dispatchWorkflow(taskDir: unknown, options: Record<string, unknown> = {}): unknown {
  const { runMcpWorkflow } = require('./mcp/workflow') as { runMcpWorkflow: (dir: unknown, opts: Record<string, unknown>) => string };
  return runMcpWorkflow(taskDir, options);
}

export {
  SUPPORTED_CLIENTS,
  ensureClientSetup,
  getClientStatus,
  validateWorkflowDispatch,
  validateWorkflowDispatch as validateTaskInput,
  runCanonicalWorkflow,
  dispatchWorkflow,
  loadAgents,
  saveAgents,
  regenerateAndDeploy,
  deployProjectWorkspace,
  createSubagent,
  updateAgent,
  embedSkill,
  unembedSkill,
  updateAgentModel,
  deleteAgent,
  findAgent,
  getOfficialAgentNames,
  buildDefineSubagentGuide,
  buildLightweightMarkdownContent,
  generateGeminiMd,
  generateAgentsMd,
  generateClaudeCodeMd,
  injectManagedConfig,
  removeManagedConfigRegion,
  getCliVersion,
  parseYaml,
  stringifyYaml,
  _getDbSkills,
  _getCachedAgents,
  _setCachedAgents,
  _getPythonCmd,
  normalizeLegacySkillName,
  getSkillsForAgentFromDb
};
