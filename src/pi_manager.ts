'use strict';

/**
 * src/pi_manager.ts — Pi (pi.dev) coding agent client integration.
 *
 * Pi stores its agent config under ~/.pi/agent/. MCP servers are provided by
 * the `pi-mcp-adapter` extension package, which reads standard `mcpServers`
 * objects from ~/.pi/agent/mcp.json. Konoha writes ONLY to the Pi-owned global
 * override so it never clobbers shared or project configs, and merges by server key.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildPiBlockerExtensionSource } from './pi_blocker_template';
import { fileExists, readJsonSafe, ensureDirSafe } from './pi_fs_helpers';
import { AISLOP_PACKAGE, getDeployableAgents, getDeployableAgentNames, spawnCommandSync, swallow } from '@konoha/kernel';
import { ensureClientAislopConfig, buildClientAislopEnv } from './aislop_config_optional';
import deployUtils = require('./deploy_utils');
import agentContract = require('./agent_contract');
const { buildMainAgentContract, buildManagedContract, buildSubagentContract } = agentContract;
import { writeAgentFileSafe, AGENT_OWNERSHIP_MARKER, getRoleDescription, type AgentDescriptor } from '@konoha/domain';
import { buildPiSubagentToolGrants } from './mcp_clients/common';
import { buildPiWorkflowAddendum } from './pi_workflow_mandate';

export interface PiOptions {
  home?: string;
  konohaHome?: string;
  agentDir?: string;
  configPath?: string;
  settingsPath?: string;
  targetFile?: string;
  pythonCmd?: string | null;
  serverPath?: string | null;
  silent?: boolean;
  force?: boolean;
  skipDetection?: boolean;
  [key: string]: unknown;
}

type ConfigBackupMod = typeof import('@konoha/kernel');
type PlatformUtilsMod = typeof import('@konoha/kernel');

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const PI_AGENT_DIR = path.join(HOME, '.pi', 'agent');
const PI_SETTINGS = path.join(PI_AGENT_DIR, 'settings.json');
const PI_MCP_CONFIG = path.join(PI_AGENT_DIR, 'mcp.json');
const PI_ADAPTER_PACKAGE = 'npm:pi-mcp-adapter';
const KONOHA_SERVER_KEYS = ['konoha', 'aislop'];
const PI_AGENTS_MD = path.join(PI_AGENT_DIR, 'AGENTS.md');
const PI_RTK_EXTENSION = path.join(PI_AGENT_DIR, 'extensions', 'rtk.ts');
const PI_BLOCKER_EXTENSION = path.join(PI_AGENT_DIR, 'extensions', 'konoha-blocker.ts');
const PI_SUBAGENT_EXTENSION_DIR = path.join(PI_AGENT_DIR, 'extensions', 'subagent');
const PI_SUBAGENTS_EXT_DIR = path.join(PI_AGENT_DIR, 'extensions', 'pi-subagents');
const RTK_BLOCK_START = '<!-- KONOHA-RTK-START -->';
const RTK_BLOCK_END = '<!-- KONOHA-RTK-END -->';
const CONTRACT_END_MARKER = '<!-- KONOHA-CONTRACT-END -->';
const PI_MANDATE_HEADING_RE = /^## Konoha Workflow Mandate \(Pi\)/;

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function asObject(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

/**
 * Strips every '## Konoha Workflow Mandate (Pi)' section from the file body.
 */
function stripStalePiMandates(text: unknown): string {
  let out = String(text || '');
  const exact = buildPiWorkflowAddendum();
  let prev: string | null = null;
  while (prev !== out) {
    prev = out;
    out = out.split(exact).join('');
  }
  const lines = out.split('\n');
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (PI_MANDATE_HEADING_RE.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      if (PI_MANDATE_HEADING_RE.test(line)) continue;
      if (line.startsWith('## ') || line.startsWith('<!-- KONOHA-')) {
        skipping = false;
        kept.push(line);
        continue;
      }
      if (line.trim() === '' || line.trim().startsWith('- ') || line.trim().startsWith('* ')) continue;
      skipping = false;
      kept.push(line);
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n');
}

// `buildPiWorkflowAddendum` lives in `./pi_workflow_mandate`.

function buildPiManagedContract(): string {
  const base = buildMainAgentContract('pi');
  const idx = base.lastIndexOf(CONTRACT_END_MARKER);
  return base.slice(0, idx) + buildPiWorkflowAddendum() + '\n' + base.slice(idx);
}

/**
 * Writes one Pi agent profile per deployable agent.
 */
interface PiAgentSpec extends AgentDescriptor {
  name: string;
  instructions?: string;
}

function deployPiAgentProfiles(piAgentsDir: string, options: PiOptions = {}): string[] {
  const silent = options.silent !== false;
  const written: string[] = [];
  for (const agent of getDeployableAgents() as PiAgentSpec[]) {
    const grants = buildPiSubagentToolGrants(agent);
    const description = String(getRoleDescription(agent) || '').replace(/"/g, '\\"').replace(/\n/g, ' ');
    const frontmatter = [
      '---',
      `name: ${agent.name}`,
      `description: "${description}"`,
      AGENT_OWNERSHIP_MARKER,
      'tools:',
      ...grants.map((t) => `  - ${t}`),
      '---',
      ''
    ].join('\n');
    const body = `${String(agent.instructions || '')}\n\n${buildSubagentContract('pi')}\n`;
    writeAgentFileSafe(path.join(piAgentsDir, `${agent.name}.md`), frontmatter + body, agent.name, { silent });
    written.push(agent.name);
  }
  return written;
}

function deployPiContract(
  silent: boolean | PiOptions = true,
  targetFile: string | PiOptions | null = null,
  options: PiOptions = {}
): { ok: true; changed: boolean } | { ok: false; reason: string; error: string } {
  const opts = typeof targetFile === 'object' && targetFile !== null
    ? targetFile
    : (typeof silent === 'object' && silent !== null ? silent : options);
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const explicitTarget = typeof targetFile === 'string' ? targetFile : opts.targetFile;
  try {
    const modExports = module.exports as { PI_AGENTS_MD?: string } | undefined;
    const destFile = explicitTarget
      || (opts.agentDir
        ? path.join(opts.agentDir, 'AGENTS.md')
        : (opts.home ? path.join(opts.home, '.pi', 'agent', 'AGENTS.md') : ((modExports && modExports.PI_AGENTS_MD) || PI_AGENTS_MD)));
    ensureDirSafe(path.dirname(destFile));
    const existing = fileExists(destFile) ? fs.readFileSync(destFile, 'utf-8') : '';
    const sanitized = stripStalePiMandates(existing);
    const managed = buildManagedContract(sanitized, buildPiManagedContract());
    if (managed === existing) {
      return { ok: true, changed: false };
    }
    if (fileExists(destFile)) {
      const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
      backupMgr.ensureBackupBeforeModify(destFile, { client: 'pi', scope: 'global', ...opts });
    }
    fs.writeFileSync(destFile, managed, 'utf-8');
    if (!isSilent) process.stderr.write(`✓ Konoha runtime contract deployed to Pi: ${destFile}\n`);
    return { ok: true, changed: true };
  } catch (err) {
    const msg = errMessage(err);
    if (/backup/i.test(msg)) throw err;
    if (!isSilent) console.warn(`⚠ Pi contract deployment failed: ${msg}`);
    return { ok: false, reason: 'pi-contract-deploy-failed', error: msg };
  }
}

function removePiContract(silent = true): boolean {
  if (!fileExists(PI_AGENTS_MD)) return true;
  try {
    const content = fs.readFileSync(PI_AGENTS_MD, 'utf-8');
    const startIndex = content.indexOf('<!-- KONOHA-CONTRACT-START -->');
    const endIndex = content.indexOf('<!-- KONOHA-CONTRACT-END -->');
    if (startIndex === -1 || endIndex === -1) return true;
    const before = content.slice(0, startIndex);
    const after = content.slice(endIndex + '<!-- KONOHA-CONTRACT-END -->'.length);
    const cleaned = (before + after).replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');
    if (cleaned.trim()) {
      fs.writeFileSync(PI_AGENTS_MD, cleaned, 'utf-8');
    } else {
      fs.unlinkSync(PI_AGENTS_MD);
    }
    if (!silent) process.stderr.write(`✓ Konoha contract removed from Pi global context\n`);
    return true;
  } catch (err) {
    if (!silent) console.warn(`⚠ Could not remove Pi contract: ${errMessage(err)}`);
    return false;
  }
}

function getRtkCommandSafe(): string | null {
  try {
    const { getRtkCommand } = require('@konoha/kernel') as PlatformUtilsMod;
    return getRtkCommand();
  } catch (err) { swallow(err, 'pi_manager:getRtkCommand'); return null; }
}

function deployPiRtkRule(silent = true): { ok: true; changed: boolean; path: string } | { ok: false; reason: string; error?: string } {
  const rtkCmd = getRtkCommandSafe();
  if (!rtkCmd) {
    return { ok: false, reason: 'rtk-not-installed' };
  }
  try {
    ensureDirSafe(PI_AGENT_DIR);
    const res = spawnCommandSync(rtkCmd, ['init', '-g', '--agent', 'pi', '--auto-patch'], {
      encoding: 'utf-8',
      timeout: 30000,
      windowsHide: true
    });
    if (res.status !== 0) {
      const detail = ((res.stderr || '') + (res.stdout || '')).trim().split('\n').pop();
      if (!silent) console.warn(`⚠ rtk init --agent pi failed: ${detail || 'exit ' + String(res.status)}`);
      return { ok: false, reason: 'pi-rtk-init-failed', error: detail };
    }
    cleanupLegacyRtkAgentsBlock();
    if (!silent) process.stderr.write(`✓ RTK Pi extension installed: ${PI_RTK_EXTENSION}\n`);
    return { ok: true, changed: true, path: PI_RTK_EXTENSION };
  } catch (err) {
    const msg = errMessage(err);
    if (!silent) console.warn(`⚠ Pi RTK deployment failed: ${msg}`);
    return { ok: false, reason: 'pi-rtk-deploy-failed', error: msg };
  }
}

function _cleanPiAgentsMdRtkBlock(): boolean {
  if (!fileExists(PI_AGENTS_MD)) return false;
  try {
    const content = fs.readFileSync(PI_AGENTS_MD, 'utf-8');
    const startIndex = content.indexOf(RTK_BLOCK_START);
    const endIndex = content.indexOf(RTK_BLOCK_END);
    if (startIndex === -1 || endIndex === -1) return false;
    const before = content.slice(0, startIndex);
    const after = content.slice(endIndex + RTK_BLOCK_END.length);
    const cleaned = (before + after).replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');
    if (cleaned.trim()) {
      fs.writeFileSync(PI_AGENTS_MD, cleaned, 'utf-8');
    } else {
      fs.unlinkSync(PI_AGENTS_MD);
    }
    return true;
  } catch (err) { swallow(err, 'pi_manager:cleanPiAgentsMdRtkBlock'); return false; }
}

const cleanupLegacyRtkAgentsBlock = _cleanPiAgentsMdRtkBlock;

function _uninstallPiRtkExtension(): boolean {
  if (!fileExists(PI_RTK_EXTENSION)) return false;
  try {
    const rtkCmd = getRtkCommandSafe();
    if (rtkCmd) {
      const res = spawnCommandSync(rtkCmd, ['init', '-g', '--agent', 'pi', '--uninstall'], {
        encoding: 'utf-8', timeout: 30000, windowsHide: true
      });
      return res.status === 0;
    }
  } catch (err) { swallow(err, 'pi_manager:uninstallPiRtkExtension'); }
  return false;
}

function removePiRtkRule(silent = true): boolean {
  let removed = _uninstallPiRtkExtension();
  if (fileExists(PI_RTK_EXTENSION)) {
    try { fs.unlinkSync(PI_RTK_EXTENSION); removed = true; } catch (err) { swallow(err, 'pi_manager:unlinkPiRtkExtension'); }
  }
  if (_cleanPiAgentsMdRtkBlock()) {
    removed = true;
  }
  if (removed && !silent) process.stderr.write(`✓ RTK artifacts removed from Pi\n`);
  return true;
}

function deployPiBlockerExtension(
  silent: boolean | PiOptions = true,
  options: PiOptions = {}
): { ok: true; changed: boolean; path: string } | { ok: false; reason: string; error: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const targetAgentDir = opts.agentDir || (opts.home ? path.join(opts.home, '.pi', 'agent') : PI_AGENT_DIR);
  const targetExtDir = path.join(targetAgentDir, 'extensions');
  const targetExtFile = path.join(targetExtDir, 'konoha-blocker.ts');
  try {
    ensureDirSafe(targetExtDir);
    const source = buildPiBlockerExtensionSource();
    const existing = fileExists(targetExtFile) ? fs.readFileSync(targetExtFile, 'utf-8') : null;
    if (existing === source) {
      return { ok: true, changed: false, path: targetExtFile };
    }
    fs.writeFileSync(targetExtFile, source, 'utf-8');
    if (!isSilent) process.stderr.write(`✓ Konoha native-tool blocker extension deployed to Pi: ${targetExtFile}\n`);
    return { ok: true, changed: true, path: targetExtFile };
  } catch (err) {
    const msg = errMessage(err);
    if (!isSilent) console.warn(`⚠ Pi blocker extension deployment failed: ${msg}`);
    return { ok: false, reason: 'pi-blocker-deploy-failed', error: msg };
  }
}

function removePiBlockerExtension(silent = true): boolean {
  if (!fileExists(PI_BLOCKER_EXTENSION)) return true;
  try {
    fs.unlinkSync(PI_BLOCKER_EXTENSION);
    if (!silent) process.stderr.write(`✓ Konoha blocker extension removed from Pi\n`);
    return true;
  } catch (err) {
    if (!silent) console.warn(`⚠ Could not remove Pi blocker extension: ${errMessage(err)}`);
    return false;
  }
}

function isPiInstalled(options: PiOptions = {}): boolean {
  const agentDir = options.agentDir || (options.home ? path.join(options.home, '.pi', 'agent') : PI_AGENT_DIR);
  if (fileExists(agentDir)) return true;
  try {
    const res = spawnCommandSync('pi', ['--version'], { encoding: 'utf-8', timeout: 8000 });
    return res.status === 0;
  } catch (err) { swallow(err, 'pi_manager:isPiInstalled'); return false; }
}

function _handleCorruptPiSettings(settingsPath: string, isSilent: boolean): { ok: false; reason: string } {
  try {
    fs.copyFileSync(settingsPath, settingsPath + '.corrupt-' + Date.now());
    if (!isSilent) console.warn(`⚠ ${settingsPath} was invalid JSON — backed up to ${settingsPath}.corrupt-*`);
  } catch (err) { swallow(err, 'pi_manager:backupCorruptSettings'); }
  return { ok: false, reason: 'pi-settings-corrupt' };
}

function _isAdapterPackagePresent(packages: unknown): boolean {
  if (!Array.isArray(packages)) return false;
  return packages.some((pkg) => {
    const pkgObj = asObject(pkg);
    const source = typeof pkg === 'string' ? pkg : (pkgObj ? pkgObj.source : undefined);
    return typeof source === 'string' && source.split('#')[0] === PI_ADAPTER_PACKAGE;
  });
}

function _writePiAdapterPackage(
  settingsPath: string,
  settings: Record<string, unknown>,
  backupMgr: ConfigBackupMod,
  opts: PiOptions,
  isSilent: boolean
): { ok: true; changed: boolean } | { ok: false; reason: string; error: string } {
  try {
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf-8');
    try {
      backupMgr.recordOwnership(settingsPath, {
        client: 'pi',
        scope: 'global'
      }, opts);
    } catch (err) { swallow(err, 'pi_manager:recordAdapterOwnership'); }
    if (!isSilent) process.stderr.write(`  ✓ pi-mcp-adapter added to Pi packages (${settingsPath})\n`);
    return { ok: true, changed: true };
  } catch (err) {
    return { ok: false, reason: 'pi-settings-write-failed', error: errMessage(err) };
  }
}

function ensureAdapterPackage(
  silent: boolean | PiOptions = true,
  options: PiOptions = {}
): { ok: boolean; changed?: boolean; reason?: string; error?: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const agentDir = opts.agentDir || (opts.home ? path.join(opts.home, '.pi', 'agent') : PI_AGENT_DIR);
  const settingsPath = opts.settingsPath || path.join(agentDir, 'settings.json');
  if (!fileExists(settingsPath)) {
    return { ok: false, reason: 'pi-settings-missing' };
  }
  const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
  backupMgr.ensureBackupBeforeModify(settingsPath, { client: 'pi', scope: 'global', ...opts });

  const settings = asObject(readJsonSafe(settingsPath));
  if (!settings) {
    return _handleCorruptPiSettings(settingsPath, isSilent);
  }
  if (!Array.isArray(settings.packages)) settings.packages = [];
  if (_isAdapterPackagePresent(settings.packages)) {
    return { ok: true, changed: false };
  }
  (settings.packages as unknown[]).push(PI_ADAPTER_PACKAGE);
  return _writePiAdapterPackage(settingsPath, settings, backupMgr, opts, isSilent);
}

function registerPiMcp(
  _pythonCmd: string | null | undefined,
  _serverPath: string | null | undefined,
  silentOrOptions: boolean | PiOptions = true
): { ok: true; configPath: string } | { ok: false; reason: string; error: string } {
  const silent = typeof silentOrOptions === 'boolean' ? silentOrOptions : (silentOrOptions.silent !== false);
  const options: PiOptions = typeof silentOrOptions === 'object' && silentOrOptions !== null ? silentOrOptions : {};
  const targetDir = options.agentDir || (options.home ? path.join(options.home, '.pi', 'agent') : PI_AGENT_DIR);
  const targetMcp = options.configPath || path.join(targetDir, 'mcp.json');

  try {
    ensureDirSafe(targetDir);
    let config: Record<string, unknown> = {};
    if (fileExists(targetMcp)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(targetMcp, 'utf-8'));
      } catch (parseErr) {
        const msg = `Existing Pi MCP config is invalid JSON (${targetMcp}): ${errMessage(parseErr)}`;
        if (!silent) console.warn(`⚠ ${msg}`);
        return { ok: false, reason: 'pi-mcp-config-corrupt', error: msg };
      }
      const parsedObj = asObject(parsed);
      if (!parsedObj) {
        const msg = `Existing Pi MCP config root must be a JSON object: ${targetMcp}`;
        if (!silent) console.warn(`⚠ ${msg}`);
        return { ok: false, reason: 'pi-mcp-config-corrupt', error: msg };
      }
      config = parsedObj;
    }
    if (!asObject(config.mcpServers)) config.mcpServers = {};
    const servers = config.mcpServers as Record<string, unknown>;

    const isWin = process.platform === 'win32';
    // Match the other clients: the konoha entry serves all 60 canonical tools through
    // the file-tools launcher (which bootstraps node + workspace jail)
    servers['konoha'] = {
      command: process.execPath || 'node',
      args: [fileExists(deployUtils.FILE_TOOLS_LAUNCHER_JS) ? deployUtils.FILE_TOOLS_LAUNCHER_JS : deployUtils.FILE_TOOLS_MCP_PATH],
      env: { ACTIVE_CLIENT: 'pi', KONOHA_CLIENT: 'pi', KONOHA_SEMANTIC_SEARCH: '1' }
    };
    delete servers['semble'];
    servers['aislop'] = {
      command: isWin ? 'npx.cmd' : 'npx',
      args: ['-y', '-p', AISLOP_PACKAGE, 'aislop-mcp'],
      env: buildClientAislopEnv('pi', options)
    };

    const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
    if (fileExists(targetMcp)) {
      backupMgr.ensureBackupBeforeModify(targetMcp, { client: 'pi', scope: 'global', ...options });
    }
    try {
      backupMgr.recordOwnership(targetMcp, {
        client: 'pi',
        scope: 'global',
        ownedKeys: ['mcpServers.konoha', 'mcpServers.aislop']
      }, options);
    } catch (err) { swallow(err, 'pi_manager:recordMcpOwnership'); }

    fs.writeFileSync(targetMcp, JSON.stringify(config, null, 2) + '\n', 'utf-8');
    if (!silent) process.stderr.write(`✓ Pi MCP servers registered: ${targetMcp}\n`);
    return { ok: true, configPath: targetMcp };
  } catch (err) {
    const msg = errMessage(err);
    if (/backup/i.test(msg)) throw err;
    if (!silent) console.warn(`⚠ Pi MCP registration failed: ${msg}`);
    return { ok: false, reason: 'pi-mcp-registration-failed', error: msg };
  }
}

function removePiMcp(silent = true): boolean {
  if (!fileExists(PI_MCP_CONFIG)) return true;
  const config = asObject(readJsonSafe(PI_MCP_CONFIG));
  const servers = config ? asObject(config.mcpServers) : null;
  if (!config || !servers) return true;
  let removed = false;
  for (const key of KONOHA_SERVER_KEYS) {
    if (servers[key]) {
      delete servers[key];
      removed = true;
    }
  }
  try {
    fs.writeFileSync(PI_MCP_CONFIG, JSON.stringify(config, null, 2) + '\n', 'utf-8');
    if (removed && !silent) process.stderr.write(`✓ Konoha MCP servers removed from Pi config: ${PI_MCP_CONFIG}\n`);
    return true;
  } catch (err) {
    if (!silent) console.warn(`⚠ Could not update Pi MCP config: ${errMessage(err)}`);
    return false;
  }
}

const removePiConfig = removePiMcp;

function ensurePiSetup(options: PiOptions = {}): {
  ok: boolean;
  reason?: string;
  error?: string;
  configPath?: string;
  changed?: boolean;
  agentsDeployed?: string[];
  rtkDeployed?: boolean;
  contractDeployed?: boolean;
  blockerDeployed?: boolean;
} {
  const {
    pythonCmd = null,
    serverPath = null,
    silent = true,
    force = false,
    skipDetection = false
  } = options;

  if (!force && !skipDetection && !isPiInstalled(options)) {
    return { ok: false, reason: 'pi-not-installed' };
  }
  const agentDir = options.agentDir || (options.home ? path.join(options.home, '.pi', 'agent') : PI_AGENT_DIR);
  const settingsPath = options.settingsPath || path.join(agentDir, 'settings.json');
  ensureDirSafe(agentDir);

  if (!fileExists(settingsPath)) {
    try {
      fs.writeFileSync(settingsPath, JSON.stringify({ packages: [PI_ADAPTER_PACKAGE] }, null, 2) + '\n', 'utf-8');
    } catch (err) {
      return { ok: false, reason: 'pi-settings-unavailable', error: errMessage(err) };
    }
  }
  const adapter = ensureAdapterPackage(silent, { ...options, agentDir, settingsPath });
  if (!adapter.ok) return adapter;
  const registration = registerPiMcp(pythonCmd, serverPath, { ...options, agentDir, silent });
  if (!registration.ok) return registration;
  const rtk = deployPiRtkRule(silent);
  const contract = deployPiContract(silent, null, { ...options, agentDir });
  const blocker = deployPiBlockerExtension(silent, { ...options, agentDir });
  const piAgentsDir = path.join(agentDir, 'agents');
  ensureDirSafe(piAgentsDir);
  const deployedAgents = deployPiAgentProfiles(piAgentsDir, { silent });
  ensureClientAislopConfig('pi', { home: options.home, konohaHome: options.konohaHome, force: options.force, silent });

  return {
    ok: true,
    changed: Boolean(adapter.changed || (contract.ok && contract.changed) || (blocker.ok && blocker.changed)),
    agentsDeployed: deployedAgents,
    rtkDeployed: Boolean(rtk.ok),
    contractDeployed: Boolean(contract.ok),
    blockerDeployed: Boolean(blocker.ok)
  };
}

function hasPiSubagentSupport(options: PiOptions = {}): boolean {
  const agentDir = options.agentDir || (options.home ? path.join(options.home, '.pi', 'agent') : PI_AGENT_DIR);
  const settingsPath = options.settingsPath || path.join(agentDir, 'settings.json');
  const extCandidates = [
    path.join(agentDir, 'extensions', 'subagent'),
    path.join(agentDir, 'extensions', 'pi-subagents'),
    path.join(agentDir, 'extensions', 'subagent.ts'),
    path.join(agentDir, 'extensions', 'subagent.js')
  ];
  if (extCandidates.some((p) => fileExists(p))) return true;
  const settings = asObject(readJsonSafe(settingsPath));
  if (settings && Array.isArray(settings.packages)) {
    return settings.packages.some((pkg) => {
      const pkgObj = asObject(pkg);
      const source = typeof pkg === 'string' ? pkg : (pkgObj ? pkgObj.source : undefined);
      return typeof source === 'string' && /pi-subagents/i.test(source);
    });
  }
  return false;
}

function _readPiMcpServerFlags(mcpConfigPath: string = PI_MCP_CONFIG): { mcpKonoha: boolean; mcpAislop: boolean } {
  if (!fileExists(mcpConfigPath)) return { mcpKonoha: false, mcpAislop: false };
  const config = asObject(readJsonSafe(mcpConfigPath));
  const servers = config ? asObject(config.mcpServers) : null;
  return {
    mcpKonoha: Boolean(servers && servers['konoha']),
    mcpAislop: Boolean(servers && servers['aislop'])
  };
}

function _isPiAdapterPackageInstalled(settingsPath: string = PI_SETTINGS): boolean {
  if (!fileExists(settingsPath)) return false;
  const settings = asObject(readJsonSafe(settingsPath));
  if (!settings || !Array.isArray(settings.packages)) return false;
  return _isAdapterPackagePresent(settings.packages);
}

function _readPiAgentsContent(agentsMdPath: string = PI_AGENTS_MD): string {
  if (!fileExists(agentsMdPath)) return '';
  try {
    return fs.readFileSync(agentsMdPath, 'utf-8');
  } catch (err) { swallow(err, 'pi_manager:readPiAgentsContent'); return ''; }
}

function readPiAgentProfileNames(agentsDir: string): string[] {
  try {
    return fs.readdirSync(agentsDir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.slice(0, -3))
      .sort();
  } catch (err) { swallow(err, 'pi_manager:readPiAgentProfileNames'); return []; }
}

function getPiStatus(options: PiOptions = {}) {
  const agentDir = options.agentDir || (options.home ? path.join(options.home, '.pi', 'agent') : PI_AGENT_DIR);
  const mcpConfigPath = options.configPath || path.join(agentDir, 'mcp.json');
  const settingsPath = options.settingsPath || path.join(agentDir, 'settings.json');
  const agentsMdPath = options.targetFile || path.join(agentDir, 'AGENTS.md');
  const blockerExtPath = path.join(agentDir, 'extensions', 'konoha-blocker.ts');
  const rtkExtPath = path.join(agentDir, 'extensions', 'rtk.ts');

  const installed = isPiInstalled(options);
  const { mcpKonoha, mcpAislop } = _readPiMcpServerFlags(mcpConfigPath);
  const adapterInstalled = _isPiAdapterPackageInstalled(settingsPath);
  const subagentExtensionInstalled = hasPiSubagentSupport({ ...options, agentDir, settingsPath });
  const blockerDeployed = fileExists(blockerExtPath);
  const agentsContent = _readPiAgentsContent(agentsMdPath);
  const rtkRuleDeployed = fileExists(rtkExtPath) || agentsContent.includes(RTK_BLOCK_START);
  const contractDeployed = agentsContent.includes('<!-- KONOHA-CONTRACT-START -->');
  const agentProfiles = readPiAgentProfileNames(path.join(agentDir, 'agents'));
  const missingAgentProfiles = getDeployableAgentNames().filter((name) => !agentProfiles.includes(name));

  return {
    installed,
    mcpKonoha,
    mcpAislop,
    configured: mcpKonoha,
    adapterInstalled,
    rtkRuleDeployed,
    contractDeployed,
    blockerDeployed,
    subagentExtensionInstalled,
    agentProfiles,
    missingAgentProfiles,
    agentRosterComplete: missingAgentProfiles.length === 0,
    configPath: mcpConfigPath
  };
}

export {
  PI_AGENT_DIR,
  PI_SETTINGS,
  PI_MCP_CONFIG,
  PI_AGENTS_MD,
  PI_RTK_EXTENSION,
  PI_SUBAGENT_EXTENSION_DIR,
  PI_SUBAGENTS_EXT_DIR,
  PI_ADAPTER_PACKAGE,
  buildPiBlockerExtensionSource,
  buildPiWorkflowAddendum,
  isPiInstalled,
  hasPiSubagentSupport,
  ensurePiSetup,
  ensureAdapterPackage,
  registerPiMcp,
  deployPiRtkRule,
  deployPiContract,
  deployPiAgentProfiles,
  readPiAgentProfileNames,
  stripStalePiMandates,
  deployPiBlockerExtension,
  removePiBlockerExtension,
  removePiContract,
  removePiRtkRule,
  removePiMcp,
  removePiConfig,
  getPiStatus
};
