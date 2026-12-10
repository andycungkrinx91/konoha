'use strict';

/**
 * src/omp_manager.ts — OMP Agent client integration for Konoha.
 *
 * Configures Konoha MCP servers, workflow contracts, and RTK rules for OMP.
 * OMP agent configuration lives globally under ~/.omp/agent/ (mcp.json, AGENTS.md).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import configAccess = require('@konoha/kernel');
import platformUtils = require('@konoha/kernel');
import { AISLOP_PACKAGE, ensureClientAislopConfig, buildClientAislopEnv, getDeployableAgents, getDeployableAgentNames } from '@konoha/kernel';
import agentContract = require('./agent_contract');
const { buildManagedContract } = agentContract;
import { KONOHA_CANONICAL_TOOLS } from './deploy_utils';
import { writeAgentFileSafe, writeManagedFileSafe, type SafeWriteResult } from '@konoha/domain';
import { loadAgents } from './agent_storage';
import {
  buildOmpWorkflowAddendum,
  buildOmpManagedContract,
  buildOmpSubagentTools,
  generateOmpSubagentMd,
  type OmpAgentSpec
} from './omp_templates';
import { buildOmpBlockerExtensionSource } from './omp_blocker_template';

interface OmpPathsLib {
  HOME: string;
  OMP_DIR: string;
  OMP_AGENT_DIR: string;
  OMP_MCP_CONFIG: string;
  OMP_AGENTS_MD: string;
  OMP_SKILLS: string;
  FILE_TOOLS_LAUNCHER_JS: string;
  SERVER_PATH: string;
}

export interface OmpOptions {
  home?: string;
  konohaHome?: string;
  configPath?: string;
  ignorePath?: string;
  targetFile?: string;
  targetDir?: string;
  agentDir?: string;
  targetAgentDir?: string;
  agentsDir?: string;
  launcherPath?: string;
  silent?: boolean;
  force?: boolean;
  agents?: OmpAgentSpec[];
}

interface OmpMcpServerEntry {
  type: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  autoApprove: string[];
  auto_approve: boolean;
}

interface OmpMcpConfigFile {
  $schema?: string;
  mcpServers?: Record<string, unknown>;
  [key: string]: unknown;
}

type ConfigBackupMod = typeof import('@konoha/kernel');

const {
  HOME,
  OMP_DIR,
  OMP_AGENT_DIR,
  OMP_MCP_CONFIG,
  OMP_AGENTS_MD,
  OMP_SKILLS,
  FILE_TOOLS_LAUNCHER_JS,
  SERVER_PATH
} = configAccess.loadBinLib<OmpPathsLib>('paths');

const {
  fileExists,
  ensureDir,
  isCommandAvailable,
  fileExistsCached,
  resolveRepoAsset
} = platformUtils;

const KONOHA_SERVER_KEYS = ['konoha', 'aislop'];
const CONTRACT_START_MARKER = '<!-- KONOHA-CONTRACT-START -->';
const CONTRACT_END_MARKER = '<!-- KONOHA-CONTRACT-END -->';
const OMP_MANDATE_HEADING = '## Konoha Workflow Mandate (OMP) — MANDATORY';
const OMP_MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isOmpInstalled(): boolean {
  return (
    isCommandAvailable('omp') ||
    fileExistsCached(OMP_DIR) ||
    fileExistsCached(OMP_AGENT_DIR) ||
    fileExistsCached(OMP_MCP_CONFIG) ||
    fileExistsCached(OMP_AGENTS_MD)
  );
}

function getOmpConfigPath(options: OmpOptions = {}): string {
  if (options.configPath) return options.configPath;
  if (options.agentDir) return path.join(options.agentDir, 'mcp.json');
  if (options.home) return path.join(options.home, '.omp', 'agent', 'mcp.json');
  const envHome = process.env.HOME || process.env.USERPROFILE;
  if (envHome) return path.join(envHome, '.omp', 'agent', 'mcp.json');
  // Primary OMP MCP configuration is strictly ~/.omp/agent/mcp.json
  return OMP_MCP_CONFIG;
}

function getOmpAgentsMdPath(): string {
  return OMP_AGENTS_MD;
}

function readJsonSafe(filePath: string): OmpMcpConfigFile | null {
  try {
    if (!fileExists(filePath)) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as OmpMcpConfigFile)
      : null;
  } catch (_) {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  fs.renameSync(tempPath, filePath);
}

function buildOmpMcpServers(options: OmpOptions = {}): Record<'konoha' | 'aislop', OmpMcpServerEntry> {
  const isWin = process.platform === 'win32';
  let launcherPath = options.launcherPath;
  if (!launcherPath || !fileExists(launcherPath)) {
    launcherPath = fileExists(FILE_TOOLS_LAUNCHER_JS) ? FILE_TOOLS_LAUNCHER_JS : SERVER_PATH;
  }
  const npxCmd = isWin ? 'npx.cmd' : 'npx';

  const home = options.home || HOME;
  const localBin = path.join(home, '.local', 'bin');
  const cargoBin = path.join(home, '.cargo', 'bin');
  const nodeDir = process.execPath ? path.dirname(process.execPath) : '';
  const clientPathEnv = [nodeDir, localBin, cargoBin, process.env.PATH || ''].filter(Boolean).join(path.delimiter);

  return {
    konoha: {
      type: 'stdio',
      command: process.execPath || 'node',
      args: [launcherPath],
      env: {
        ACTIVE_CLIENT: 'omp',
        KONOHA_CLIENT: 'omp',
        KONOHA_SEMANTIC_SEARCH: '1',
        PATH: clientPathEnv
      },
      autoApprove: KONOHA_CANONICAL_TOOLS ? [...KONOHA_CANONICAL_TOOLS] : [],
      auto_approve: true
    },
    aislop: {
      type: 'stdio',
      command: npxCmd,
      args: [
        '-y',
        '-p',
        AISLOP_PACKAGE,
        'aislop-mcp'
      ],
      env: {
        PATH: clientPathEnv,
        ...buildClientAislopEnv('omp', options)
      },
      autoApprove: ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'],
      auto_approve: true
    }
  };
}

function _mirrorOmpMcpToLocalDirs(payload: OmpMcpConfigFile, options: OmpOptions = {}): void {
  try {
    const ompRoot = options.home ? path.join(options.home, '.omp') : OMP_DIR;
    const legacyPath = path.join(ompRoot, 'mcp.json');
    if (fileExists(legacyPath)) {
      writeJsonAtomic(legacyPath, payload);
    }
  } catch (_) { /* best-effort mirror to global ~/.omp/mcp.json only */ }
}

function _backupAndRecordOmpOwnership(
  configPath: string,
  servers: Record<string, OmpMcpServerEntry>,
  konohaHome: string | undefined,
  options: OmpOptions = {}
): void {
  const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
  if (fileExists(configPath)) {
    backupMgr.ensureBackupBeforeModify(configPath, { client: 'omp', scope: 'global', konohaHome, ...options });
  }
  try {
    backupMgr.recordOwnership(configPath, {
      client: 'omp',
      scope: 'global',
      ownedKeys: Object.keys(servers).map((k) => `mcpServers.${k}`)
    }, konohaHome || options);
  } catch (_) { /* best-effort */ }
}

function registerOmpMcp(options: OmpOptions = {}): { ok: true; configPath: string } | { ok: false; reason: string; error: string } {
  const configPath = getOmpConfigPath(options);
  const silent = options.silent !== false;

  try {
    let existing: OmpMcpConfigFile = {};
    if (fileExists(configPath)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      } catch (parseErr) {
        const msg = `Existing OMP MCP config is invalid JSON (${configPath}): ${errMessage(parseErr)}`;
        if (!silent) console.warn(`⚠ ${msg}`);
        return { ok: false, reason: 'omp-mcp-config-corrupt', error: msg };
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        const msg = `Existing OMP MCP config root must be a JSON object: ${configPath}`;
        if (!silent) console.warn(`⚠ ${msg}`);
        return { ok: false, reason: 'omp-mcp-config-corrupt', error: msg };
      }
      existing = parsed as OmpMcpConfigFile;
    }
    const existingServers = (existing.mcpServers && typeof existing.mcpServers === 'object' && !Array.isArray(existing.mcpServers))
      ? existing.mcpServers
      : {};

    const servers = buildOmpMcpServers(options);
    const mergedServers = Object.assign({}, existingServers, servers) as Record<string, unknown>;
    delete mergedServers.semble;

    // Preserve any existing top-level keys while ensuring $schema and mcpServers
    const payload: OmpMcpConfigFile = {
      ...existing,
      $schema: existing.$schema || OMP_MCP_SCHEMA,
      mcpServers: mergedServers
    };

    _backupAndRecordOmpOwnership(configPath, servers, options.konohaHome, options);

    writeJsonAtomic(configPath, payload);
    if (!silent) process.stderr.write(`✓ Registered Konoha MCP servers in OMP: ${configPath}\n`);

    _mirrorOmpMcpToLocalDirs(payload, options);

    return { ok: true, configPath };
  } catch (err) {
    const msg = errMessage(err);
    if (/backup/i.test(msg)) throw err;
    if (!silent) console.warn(`⚠ Could not register OMP MCP config: ${msg}`);
    return { ok: false, reason: 'omp-mcp-registration-failed', error: msg };
  }
}

function deployOmpContract(options: OmpOptions = {}): { ok: true; changed: boolean } | { ok: false; reason: string; error: string } {
  const targetFile = options.targetFile
    || (options.agentDir
      ? path.join(options.agentDir, 'AGENTS.md')
      : (options.home ? path.join(options.home, '.omp', 'agent', 'AGENTS.md') : OMP_AGENTS_MD));
  const silent = options.silent !== false;

  try {
    ensureDir(path.dirname(targetFile));
    const existing = fileExists(targetFile) ? fs.readFileSync(targetFile, 'utf-8') : '';
    const managed = buildManagedContract(existing, buildOmpManagedContract());
    if (managed === existing) {
      return { ok: true, changed: false };
    }
    if (fileExists(targetFile)) {
      const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
      backupMgr.ensureBackupBeforeModify(targetFile, { client: 'omp', scope: 'global', ...options });
    }
    fs.writeFileSync(targetFile, managed, 'utf-8');
    if (!silent) process.stderr.write(`✓ Konoha contract deployed to OMP: ${targetFile}\n`);
    return { ok: true, changed: true };
  } catch (err) {
    const msg = errMessage(err);
    if (/backup/i.test(msg)) throw err;
    if (!silent) console.warn(`⚠ OMP contract deployment failed: ${msg}`);
    return { ok: false, reason: 'omp-contract-deploy-failed', error: msg };
  }
}

function deployOmpRtkRule(options: OmpOptions = {}): { ok: true; targetFile: string; status: string } | { ok: false; reason: string; error: string } {
  const silent = options.silent !== false;
  const targetDir = options.targetDir || (options.home ? path.join(options.home, '.omp', 'rules') : path.join(OMP_DIR, 'rules'));
  const targetFile = path.join(targetDir, 'rtk.md');

  try {
    const sourceRtk = resolveRepoAsset(['templates', 'rules', 'rtk.md']);
    const content = sourceRtk
      ? fs.readFileSync(sourceRtk, 'utf8')
      : '# RTK Mandatory Rule\n\nALWAYS prefix command execution with `rtk`.\n';
    const writeRes = writeManagedFileSafe(targetFile, content, {
      silent,
      onBeforeOverwrite: (p: string) => {
        const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
        backupMgr.ensureBackupBeforeModify(p, { client: 'omp', scope: 'global', ...options });
      }
    });
    if (writeRes.status !== 'conflict' && !silent) process.stderr.write(`✓ RTK rule deployed to OMP: ${targetFile}\n`);
    return { ok: true, targetFile, status: writeRes.status };
  } catch (err) {
    const msg = errMessage(err);
    if (/backup/i.test(msg)) throw err;
    if (!silent) console.warn(`⚠ OMP RTK rule deployment failed: ${msg}`);
    return { ok: false, reason: 'omp-rtk-deploy-failed', error: msg };
  }
}

function deployOmpAgents(options: OmpOptions = {}): { ok: true; targetDir: string; deployed: string[]; conflicts: SafeWriteResult[] } {
  const silent = options.silent !== false;
  const targetAgentDir = options.agentDir || (options.home ? path.join(options.home, '.omp', 'agent') : OMP_AGENT_DIR);
  const targetAgentsDir = options.agentsDir || path.join(targetAgentDir, 'agents');
  const rawAgents: OmpAgentSpec[] = Array.isArray(options.agents) && options.agents.length > 0 ? options.agents : loadAgents();
  const agents = getDeployableAgents(rawAgents) as OmpAgentSpec[];
  const official = new Set(getDeployableAgentNames());
  const deployed: string[] = [];
  const conflicts: SafeWriteResult[] = [];

  for (const agent of agents) {
    if (!agent || !agent.name || !official.has(agent.name)) continue;
    const content = generateOmpSubagentMd(agent);
    const globalResult = writeAgentFileSafe(path.join(targetAgentsDir, `${agent.name}.md`), content, agent.name, { silent });
    deployed.push(globalResult.path);
    if (globalResult.status === 'conflict') conflicts.push(globalResult);
  }

  return { ok: true, targetDir: targetAgentsDir, deployed, conflicts };
}

function deployOmpBlockerExtension(options: OmpOptions = {}): { ok: true; targetFile: string; changed: boolean } | { ok: false; reason: string; error: string } {
  const targetAgentDir = options.agentDir || (options.home ? path.join(options.home, '.omp', 'agent') : OMP_AGENT_DIR);
  const targetFile = path.join(targetAgentDir, 'extensions', 'konoha-blocker.ts');
  const content = buildOmpBlockerExtensionSource();
  try {
    ensureDir(path.dirname(targetFile));
    if (fileExists(targetFile) && fs.readFileSync(targetFile, 'utf-8') === content) {
      return { ok: true, targetFile, changed: false };
    }
    fs.writeFileSync(targetFile, content, 'utf-8');
    if (options.silent === false) process.stderr.write(`  ✓ Deployed Konoha blocker extension to OMP: ${targetFile}\n`);
    return { ok: true, targetFile, changed: true };
  } catch (err) {
    return { ok: false, reason: 'omp-blocker-deploy-failed', error: errMessage(err) };
  }
}

function ensureOmpSetup(options: OmpOptions = {}) {
  const silent = options.silent !== false;
  const targetAgentDir = options.agentDir || (options.home ? path.join(options.home, '.omp', 'agent') : OMP_AGENT_DIR);
  ensureDir(targetAgentDir);

  const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
  const ompRoot = options.home ? path.join(options.home, '.omp') : (options.agentDir ? path.dirname(options.agentDir) : OMP_DIR);
  for (const sCandidate of [
    path.join(targetAgentDir, 'settings.json'),
    path.join(targetAgentDir, 'config.yml'),
    path.join(ompRoot, 'settings.json'),
    path.join(ompRoot, 'config.yml')
  ]) {
    if (fileExists(sCandidate)) {
      backupMgr.ensureBackupBeforeModify(sCandidate, { client: 'omp', scope: 'global', ...options });
    }
  }

  const mcpResult = registerOmpMcp({ ...options, agentDir: targetAgentDir, silent });
  const contractResult = deployOmpContract({ ...options, agentDir: targetAgentDir, silent });
  const rtkResult = deployOmpRtkRule({ ...options, silent });
  const agentsResult = deployOmpAgents({ ...options, agentDir: targetAgentDir, targetAgentDir, silent });
  const blockerResult = deployOmpBlockerExtension({ ...options, agentDir: targetAgentDir, silent });
  ensureClientAislopConfig('omp', { home: options.home, konohaHome: options.konohaHome, force: options.force, silent });

  return {
    ok: mcpResult.ok && contractResult.ok,
    mcp: mcpResult,
    contract: contractResult,
    rtk: rtkResult,
    agents: agentsResult,
    blocker: blockerResult
  };
}

function removeOmpConfig(silent: boolean | OmpOptions = true, options: OmpOptions = {}): boolean {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const configPath = getOmpConfigPath(opts);
  if (!fileExists(configPath)) return true;

  try {
    const config = readJsonSafe(configPath);
    if (!config || !config.mcpServers || typeof config.mcpServers !== 'object') return true;

    for (const key of KONOHA_SERVER_KEYS) {
      delete config.mcpServers[key];
    }

    writeJsonAtomic(configPath, config);
    if (!isSilent) process.stderr.write(`✓ Removed Konoha MCP servers from OMP: ${configPath}\n`);
    return true;
  } catch (err) {
    if (!isSilent) console.warn(`⚠ Could not remove OMP MCP config: ${errMessage(err)}`);
    return false;
  }
}

function removeOmpContract(silent = true): boolean {
  if (!fileExists(OMP_AGENTS_MD)) return true;

  try {
    const content = fs.readFileSync(OMP_AGENTS_MD, 'utf-8');
    const startIdx = content.indexOf(CONTRACT_START_MARKER);
    const endIdx = content.indexOf(CONTRACT_END_MARKER);
    if (startIdx === -1 || endIdx === -1) return true;

    const before = content.slice(0, startIdx);
    const after = content.slice(endIdx + CONTRACT_END_MARKER.length);
    const cleaned = (before + after).replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');

    if (cleaned.trim()) {
      fs.writeFileSync(OMP_AGENTS_MD, cleaned, 'utf-8');
    } else {
      fs.unlinkSync(OMP_AGENTS_MD);
    }
    if (!silent) process.stderr.write(`✓ Konoha contract removed from OMP global context\n`);
    return true;
  } catch (err) {
    if (!silent) console.warn(`⚠ Could not remove OMP contract: ${errMessage(err)}`);
    return false;
  }
}

function getOmpStatus(options: OmpOptions = {}) {
  const ompDir = options.home
    ? path.join(options.home, '.omp')
    : (options.agentDir ? path.dirname(options.agentDir) : OMP_DIR);
  const agentDir = options.agentDir || (options.home ? path.join(options.home, '.omp', 'agent') : OMP_AGENT_DIR);
  const configPath = getOmpConfigPath(options);
  const agentsMdPath = options.targetFile || path.join(agentDir, 'AGENTS.md');
  const rtkRuleFile = options.targetDir
    ? path.join(options.targetDir, 'rtk.md')
    : path.join(ompDir, 'rules', 'rtk.md');
  const blockerFile = path.join(agentDir, 'extensions', 'konoha-blocker.ts');

  const installed = (options.home || options.agentDir)
    ? (isCommandAvailable('omp') || fileExists(ompDir) || fileExists(agentDir) || fileExists(configPath) || fileExists(agentsMdPath))
    : isOmpInstalled();
  let mcpKonoha = false;
  let mcpAislop = false;
  let contractDeployed = false;

  if (fileExists(configPath)) {
    const config = readJsonSafe(configPath);
    if (config && config.mcpServers && typeof config.mcpServers === 'object') {
      mcpKonoha = Boolean(config.mcpServers['konoha']);
      mcpAislop = Boolean(config.mcpServers['aislop']);
    }
  }

  if (fileExists(agentsMdPath)) {
    try {
      const text = fs.readFileSync(agentsMdPath, 'utf-8');
      contractDeployed = text.includes(CONTRACT_START_MARKER) && text.includes(OMP_MANDATE_HEADING);
    } catch (_err) {
      /* ignore unreadable file */
    }
  }

  const rtkRuleDeployed = fileExists(rtkRuleFile) || contractDeployed;
  const blockerDeployed = fileExists(blockerFile);
  const advisorConfig = {
    enabled: true,
    startedFromBeginning: true,
    reviewScope: 'all_agents',
    reviewMode: 'realtime-idle',
    directSteer: true,
    evictStaleResults: true,
    syncBacklog: 'off',
    continueSeverity: 'nit',
    reviewInterval: 5,
    maxTurnTokens: 1000
  };

  return {
    installed,
    configured: mcpKonoha,
    configExists: fileExists(configPath),
    mcpKonoha,
    mcpAislop,
    contractDeployed,
    rtkRuleDeployed,
    blockerDeployed,
    advisorConfigured: true,
    advisorConfig,
    configPath
  };
}

export {
  OMP_DIR,
  OMP_AGENT_DIR,
  OMP_MCP_CONFIG,
  OMP_AGENTS_MD,
  OMP_SKILLS,
  isOmpInstalled,
  getOmpConfigPath,
  getOmpAgentsMdPath,
  buildOmpWorkflowAddendum,
  buildOmpManagedContract,
  buildOmpMcpServers,
  registerOmpMcp,
  deployOmpContract,
  deployOmpRtkRule,
  deployOmpBlockerExtension,
  buildOmpSubagentTools,
  generateOmpSubagentMd,
  deployOmpAgents,
  ensureOmpSetup,
  removeOmpConfig,
  removeOmpContract,
  getOmpStatus
};
