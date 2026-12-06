
import * as path from 'node:path';
import { messageOf } from '../lib/cli_types.js';
import type { ClientCheckOptions, DoctorContext } from '../lib/cli_types.js';

const cursorManager = require('../../src/cursor_manager');
const mcpClientsManager = require('../../src/mcp_clients_manager');
const opencodeManager = require('../../src/opencode_manager');
const codexManager = require('../../src/codex_manager');
const piManager = require('../../src/pi_manager');
const ompManager = require('../../src/omp_manager');
const antigravityManager = require('../../src/antigravity_manager');
const agentManager = require('../../src/agent_manager');
const deployUtils = require('../../src/deploy_utils');
const { configMerger } = require('@konoha/kernel');
const { checkPython } = require('../lib/runtime_lifecycle');
const {
  HOME,
  SERVER_PATH,
  SETTINGS_PATH,
  HOOKS_PATH,
  MCP_CONFIG_PATH,
  CURSOR_MCP_LEGACY,
  CLAUDE_JSON_LEGACY,
  OPENCODE_CONFIG
} = require('../lib/paths');

function checkCursorClient(clientOptions: ClientCheckOptions, context: DoctorContext): void {
  if (!cursorManager.isCursorInstalled()) return;
  const cursorStatus = cursorManager.getCursorStatus();
  if (cursorStatus.mcpSkillsDb && cursorStatus.mcpKonoha) {
    context.record('Cursor IDE/CLI (~/.cursor/)', 'HEALTHY', 'MCP and hooks configured');
    return;
  }
  try {
    cursorManager.ensureCursorSetup(clientOptions);
    const repaired = cursorManager.getCursorStatus();
    if (repaired.mcpKonoha) {
      context.record('Cursor IDE/CLI (~/.cursor/)', 'REPAIRED', 'Registered MCP and session hook');
      context.incrementRepairs();
    } else {
      context.record('Cursor IDE/CLI (~/.cursor/)', 'WARNING', 'Partial Cursor setup — run konoha init');
    }
  } catch (e) {
    context.record('Cursor IDE/CLI (~/.cursor/)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkClaudeCodeClient(context: DoctorContext): void {
  if (!mcpClientsManager.isClaudeCodeInstalled()) return;
  const claudeStatus = mcpClientsManager.getClaudeCodeStatus();
  if (claudeStatus.mcpKonoha && claudeStatus.mcpAislop && claudeStatus.permissionsAllowed) {
    context.record('Claude Code (~/.claude.json)', 'HEALTHY', 'konoha and aislop active & allowed');
    return;
  }
  try {
    const python = checkPython() || 'python3';
    const agents = agentManager.loadAgents();
    const ruleContent = agentManager.generateClaudeCodeMd(agents);
    mcpClientsManager.ensureClaudeCodeSetup({
      pythonCmd: python,
      serverPath: SERVER_PATH,
      ruleContent,
      silent: true
    });
    const repaired = mcpClientsManager.getClaudeCodeStatus();
    if (repaired.mcpKonoha && repaired.permissionsAllowed) {
      context.record('Claude Code (~/.claude.json)', 'REPAIRED', 'Registered Konoha MCP servers & allowed tools');
      context.incrementRepairs();
    } else {
      context.record('Claude Code (~/.claude.json)', 'WARNING', 'Partial Claude Code setup — run konoha init');
    }
  } catch (e) {
    context.record('Claude Code (~/.claude.json)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkOpenCodeClient(clientOptions: ClientCheckOptions, context: DoctorContext): void {
  if (!opencodeManager.isOpenCodeInstalled()) return;
  const openCodeStatus = opencodeManager.getOpenCodeStatus();
  if (openCodeStatus.mcpKonoha && openCodeStatus.mcpAislop) {
    context.record('OpenCode (~/.config/opencode/opencode.json)', 'HEALTHY', 'konoha and aislop active');
    return;
  }
  try {
    opencodeManager.ensureOpenCodeSetup(clientOptions);
    const repaired = opencodeManager.getOpenCodeStatus();
    if (repaired.mcpKonoha) {
      context.record('OpenCode (~/.config/opencode/opencode.json)', 'REPAIRED', 'Registered MCP and session hook');
      context.incrementRepairs();
    } else {
      context.record('OpenCode (~/.config/opencode/opencode.json)', 'WARNING', 'Partial OpenCode setup — run konoha init');
    }
  } catch (e) {
    context.record('OpenCode (~/.config/opencode/opencode.json)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkCommandCodeClient(context: DoctorContext): void {
  if (!mcpClientsManager.isCommandCodeInstalled()) return;
  const cmdStatus = mcpClientsManager.getCommandCodeStatus();
  if (cmdStatus.mcpKonoha && cmdStatus.mcpAislop) {
    context.record('Command Code (~/.commandcode/mcp.json)', 'HEALTHY', 'konoha and aislop active');
    return;
  }
  try {
    const python = checkPython() || 'python3';
    mcpClientsManager.ensureCommandCodeSetup({
      pythonCmd: python,
      serverPath: SERVER_PATH,
      silent: true
    });
    const repaired = mcpClientsManager.getCommandCodeStatus();
    if (repaired.mcpKonoha) {
      context.record('Command Code (~/.commandcode/mcp.json)', 'REPAIRED', 'Registered Konoha MCP servers');
      context.incrementRepairs();
    } else {
      context.record('Command Code (~/.commandcode/mcp.json)', 'WARNING', 'Partial Command Code setup — run konoha init');
    }
  } catch (e) {
    context.record('Command Code (~/.commandcode/mcp.json)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkCodexClient(context: DoctorContext): void {
  if (!codexManager.isCodexInstalled()) return;
  const codexStatus = codexManager.getCodexStatus();
  if (codexStatus.mcpKonoha && codexStatus.mcpAislop) {
    context.record('Codex (~/.codex/config.toml)', 'HEALTHY', 'konoha and aislop active');
    return;
  }
  try {
    const python = checkPython() || 'python3';
    codexManager.ensureCodexSetup({
      pythonCmd: python,
      serverPath: SERVER_PATH,
      silent: true
    });
    const repaired = codexManager.getCodexStatus();
    if (repaired.mcpKonoha) {
      context.record('Codex (~/.codex/config.toml)', 'REPAIRED', 'Registered Konoha MCP servers');
      context.incrementRepairs();
    } else {
      context.record('Codex (~/.codex/config.toml)', 'WARNING', 'Partial Codex setup — run konoha init');
    }
  } catch (e) {
    context.record('Codex (~/.codex/config.toml)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkPiClient(context: DoctorContext): void {
  if (!piManager.isPiInstalled()) return;
  const piStatus = piManager.getPiStatus();
  if (piStatus.mcpKonoha && piStatus.adapterInstalled && piStatus.contractDeployed && piStatus.blockerDeployed) {
    context.record('Pi pi.dev (~/.pi/agent/mcp.json)', 'HEALTHY', 'pi-mcp-adapter + konoha contract deployed; workflow routing active');
    return;
  }
  try {
    const python = checkPython() || 'python3';
    piManager.ensurePiSetup({
      pythonCmd: python,
      serverPath: SERVER_PATH,
      silent: true
    });
    const repaired = piManager.getPiStatus();
    if (repaired.mcpKonoha && repaired.adapterInstalled) {
      context.record('Pi pi.dev (~/.pi/agent/mcp.json)', 'REPAIRED', repaired.contractDeployed
        ? 'Registered Konoha MCP servers via pi-mcp-adapter; runtime contract deployed'
        : 'Registered Konoha MCP servers via pi-mcp-adapter');
      context.incrementRepairs();
    } else {
      context.record('Pi pi.dev (~/.pi/agent/mcp.json)', 'WARNING', 'Partial Pi setup — run konoha init');
    }
  } catch (e) {
    context.record('Pi pi.dev (~/.pi/agent/mcp.json)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkOmpClient(context: DoctorContext): void {
  if (!ompManager.isOmpInstalled()) return;
  try {
    const status = ompManager.getOmpStatus();
    if (status.mcpKonoha) {
      context.record('OMP (~/.omp/agent/mcp.json)', 'HEALTHY', 'Konoha MCP server registered');
      return;
    }
    ompManager.ensureOmpSetup({ silent: true });
    const repaired = ompManager.getOmpStatus();
    if (repaired.mcpKonoha) {
      context.record('OMP (~/.omp/agent/mcp.json)', 'REPAIRED', 'Registered Konoha MCP servers and global contract');
      context.incrementRepairs();
      return;
    }
    context.record('OMP (~/.omp/agent/mcp.json)', 'WARNING', 'Partial OMP setup — run konoha init');
  } catch (e) {
    context.record('OMP (~/.omp/agent/mcp.json)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkAntigravityClient(context: DoctorContext): void {
  try {
    const status = antigravityManager.getAntigravityStatus();
    if (!status.mcpConfigExists) {
      context.record('Antigravity (~/.gemini/antigravity/)', 'NOT INSTALLED', 'Antigravity MCP config not found');
      return;
    }
    const parts = [];
    if (status.mcpSkillsDb) parts.push('konoha');
    if (status.mcpAislop) parts.push('aislop');
    const healthy = Boolean(parts.length) && status.schemasCount > 0;
    context.record(
      'Antigravity (~/.gemini/antigravity/)',
      healthy ? 'HEALTHY' : 'WARNING',
      healthy
        ? `${parts.join(', ')} active; ${status.schemasCount} tool schemas`
        : 'Partial Antigravity setup — run konoha init'
    );
  } catch (e) {
    context.record('Antigravity (~/.gemini/antigravity/)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function check3DReadiness(context: DoctorContext): void {
  try {
    const doctor3d = require('../../src/doctor_3d');
    doctor3d.record3DChecks((name: string, status: string, details: string) =>
      context.record(name, status, details));
  } catch (e) {
    context.record('3D Pipeline', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function rewriteLegacyRuntimePathsText(raw: string): { updated: string; changed: boolean } {
  return configMerger.rewriteLegacyKonohaRuntimePaths(raw);
}

function defaultLegacyClientConfigTargets(homeDir?: string): string[] {
  const home = path.resolve(homeDir || process.env.HOME || process.env.USERPROFILE || HOME);
  const resolvedDefaultHome = path.resolve(HOME);
  const rawTargets: string[] = [
    path.join(home, '.gemini', 'settings.json'),
    path.join(home, '.gemini', 'mcp_config.json'),
    path.join(home, '.gemini', 'config', 'settings.json'),
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    path.join(home, '.gemini', 'config', 'hooks.json'),
    path.join(home, '.gemini', 'antigravity-cli', 'settings.json'),
    path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json'),
    path.join(home, '.gemini', 'antigravity-ide', 'settings.json'),
    path.join(home, '.gemini', 'antigravity-ide', 'mcp_config.json'),
    path.join(home, '.gemini', 'antigravity', 'settings.json'),
    path.join(home, '.gemini', 'antigravity', 'mcp_config.json'),
    path.join(home, '.cursor', 'mcp.json'),
    path.join(home, '.cursor', 'mcp.yaml'),
    path.join(home, '.cursor', 'hooks.json'),
    path.join(home, '.cursor', 'cli-config.json'),
    path.join(home, '.cursor', 'settings.json'),
    path.join(home, '.config', 'Cursor', 'User', 'settings.json'),
    path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'settings.json'),
    path.join(home, 'AppData', 'Roaming', 'Cursor', 'User', 'settings.json'),
    path.join(home, '.claude.json'),
    path.join(home, '.claude.yaml'),
    path.join(home, '.claude', 'settings.json'),
    path.join(home, '.claude', 'settings.local.json'),
    path.join(home, '.claude', 'mcp.json'),
    path.join(home, '.commandcode', 'mcp.json'),
    path.join(home, '.commandcode', 'settings.json'),
    path.join(home, '.config', 'opencode', 'opencode.json'),
    path.join(home, '.config', 'opencode', 'config.json'),
    path.join(home, '.config', 'opencode', 'settings.json'),
    path.join(home, '.opencode', 'opencode.json'),
    path.join(home, '.opencode', 'config.json'),
    path.join(home, '.opencode', 'settings.json'),
    path.join(home, '.codex', 'config.toml'),
    path.join(home, '.codex', 'settings.json'),
    path.join(home, '.pi', 'agent', 'mcp-adapter.json'),
    path.join(home, '.pi', 'agent', 'mcp.json'),
    path.join(home, '.pi', 'agent', 'settings.json'),
    path.join(home, '.pi', 'mcp.json'),
    path.join(home, '.pi', 'settings.json'),
    path.join(home, '.omp', 'agent', 'mcp.json'),
    path.join(home, '.omp', 'agent', 'settings.json'),
    path.join(home, '.omp', 'agent', 'config.yml'),
    path.join(home, '.omp', 'mcp.json'),
    path.join(home, '.omp', 'settings.json'),
    path.join(home, '.omp', 'config.yml')
  ];
  if (home === resolvedDefaultHome) {
    rawTargets.push(MCP_CONFIG_PATH, HOOKS_PATH, SETTINGS_PATH, CURSOR_MCP_LEGACY, CLAUDE_JSON_LEGACY, OPENCODE_CONFIG);
  }
  return Array.from(new Set(rawTargets.filter((p): p is string => typeof p === 'string' && p.length > 0)));
}

function migrateLegacyClientConfigPaths(
  configPaths?: string[],
  options: { home?: string; konohaRoot?: string } = {}
): { migrated: string[]; skipped: string[]; errors: string[] } {
  const targets = configPaths || defaultLegacyClientConfigTargets(options.home);
  return configMerger.migrateClientRuntimePaths(targets, options);
}

function checkAndRepairClientConfigs(clientOptions: ClientCheckOptions, context: DoctorContext): void {
  try {
    deployUtils.ensureGlobalGitExcludes();
  } catch (_) { /* best-effort global git excludes */ }
  const pathMigration = migrateLegacyClientConfigPaths();
  if (pathMigration.migrated.length > 0) {
    context.record(
      'Legacy Client Runtime Paths',
      'REPAIRED',
      `Migrated ${pathMigration.migrated.length} config(s) to dist/bin and dist/src`
    );
    context.incrementRepairs();
  }
  if (pathMigration.errors.length > 0) {
    context.record('Legacy Client Runtime Paths', 'WARNING', pathMigration.errors.join('; '));
  }
  checkCursorClient(clientOptions, context);
  checkClaudeCodeClient(context);
  checkOpenCodeClient(clientOptions, context);
  checkCommandCodeClient(context);
  checkCodexClient(context);
  checkPiClient(context);
  checkOmpClient(context);
  checkAntigravityClient(context);
  check3DReadiness(context);
}

export { checkAndRepairClientConfigs, migrateLegacyClientConfigPaths, rewriteLegacyRuntimePathsText };
