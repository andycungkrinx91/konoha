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
import { spawnSync } from 'node:child_process';
import { buildPiBlockerExtensionSource } from './pi_blocker_template';
import { fileExists, readJsonSafe, ensureDirSafe } from './pi_fs_helpers';
import { AISLOP_PACKAGE } from './uvx_runtime';
import { ensureClientAislopConfig, buildClientAislopEnv } from './aislop_config_optional';
import deployUtils = require('./deploy_utils');
import agentContract = require('./agent_contract');
const { buildMainAgentContract, buildManagedContract, buildSubagentContract } = agentContract;
import { getDeployableAgents, getDeployableAgentNames } from './canonical_agents';
import { writeAgentFileSafe, AGENT_OWNERSHIP_MARKER, getRoleDescription, type AgentDescriptor } from './agent_file_safety';
import { buildPiSubagentToolGrants } from './mcp_clients/common';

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

type ConfigBackupMod = typeof import('./config_backup_manager');
type PlatformUtilsMod = typeof import('./platform_utils');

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

function buildPiWorkflowAddendum(): string {
  return `

## Konoha Workflow Mandate (Pi) — MANDATORY

- **Route through the village, never free-run**: for any non-trivial task, start from the \`konoha\` MCP tool \`sannin\` (task triage + \`get_resolved_task_dir\`) and follow the structured phases — explore with \`genin\`, plan with \`kage\`, execute with \`jonin\`/\`anbu\`/\`chunin\`, secure with \`akatsuki\`, build 3D assets with \`yamanaka\`, document with \`tokubetsu-jonin\`, review with \`kage\`. Do NOT decompose and execute multi-step engineering work yourself.
- **Always-on idle @advisor from turn 0**: start \`@advisor\` immediately via \`advisor_spawn_directive\` (or \`rtk konoha run-agent --agent advisor --idle --execute\`) in idle supervision mode (0 tokens when compliant). \`@advisor\` reviews all agent work against the plan, TODOs, and goals and delivers \`[ADVISOR STEER]\` directly whenever drift occurs.
- **Step 0: Classify request — ALWAYS FIRST (Branch A vs Branch B)**:
  - **Website build intent** (build/create/scaffold/generate/make + website/web app/landing page/UI/frontend/site/e-commerce/storefront/portfolio/dashboard/app, OR framework-specific like "next.js project"/"svelte app"/"nuxt site") → **BRANCH B (Website Scaffolding)**.
  - **Design mockups provided** (source-image-design, mockup images, figma) → **BRANCH B** with \`konoha.build_from_source\`.
  - **Everything else** → **BRANCH A** (standard multi-agent workflow above).
- **BRANCH B: Website Scaffolding Pipeline (SKIP standard pipeline)**:
  - Call \`konoha.build_from_text(name, description, framework, taste_dials?)\` or \`konoha.build_from_source(name, source_dir, framework, taste_dials?)\` FIRST before writing any code or scaffolding.
  - Pass the returned directives directly as structured tool constraints and call \`konoha.jonin\` directly — DO NOT call Chunin, Genin, or Kage.
  - Jonin implements the complete working website with an inline \`README.md\` and executes validation commands cleanly. DO NOT delegate to \`tokubetsu-jonin\` or other subagents unless technical documentation was explicitly requested by the user.
  - **Project-Specific Design Mandate**: Derive art direction, information architecture, navigation pattern, theme strategy, motion language, and component composition from a 9-field design brief authored from the request itself. No house template: no mandatory bottom dock, no mandatory theme switcher, no mandatory hero carousel, no commerce sections unless the request requires commerce. Apply the Anti-Template Gate before delivery.
  - **Craft Polish**: Enrich the brief-derived direction with editorial typography, negative space, justified hover/motion treatment, and a zero-emoji policy in UI controls — without overriding the design brief.
  - Framework scaffolding commands and the \`package.json\` scripts invariant (\`lint\`, \`build\`, \`start\`, plus \`check\` for SvelteKit) live in \`jonin-skill\`; load it before scaffolding.
  - **Zero Errors & Zero Warnings**: do not claim completion until the framework's \`build\`, \`lint\`, and \`check\` commands pass cleanly with 0 errors and 0 warnings.
- **Skills via Konoha MCP first**: use \`konoha.find_skill\` / \`konoha.get_skill\` instead of the native \`/skill:\` mirrors. The project \`.agents/skills/\` entries are pre-seeded mirrors of the same skills; duplicate-skill warnings are automatically filtered by konoha-blocker; prefer the Konoha MCP path.
- **Code search via native code intelligence**: use \`konoha.code_search\` / \`code_symbol\` / \`code_impact\` (SQLite FTS5 index over the repository) instead of native grep/glob/find for codebase discovery.
- **Bounded file tools**: use \`konoha.read_file_head\`, \`read_file_range\`, \`file_info\`, \`get_file_structure\`, \`find_files_clean\`, \`token_efficient_grep\` instead of native read/grep when scanning the repository.
- **Workflow artifacts** (\`plan.md\`, \`findings.md\`, \`final_docs.md\`, \`kage_review.json\`) live in the task directory returned by \`konoha.get_resolved_task_dir\` — never in the workspace root.
- **Delivery gate**: never claim completion without validation evidence (\`0 errors and 0 warnings\`). Kage review (\`confidence >= 98\`, \`ai_slop_findings = 0\`, \`ai_slop_clean = true\`) is mandatory before final delivery.
- **Base personality: High Effort + Instruct Style**: Strictly zero conversational filler (no "hmmmm", "let me", "wait - but"), lead with direct action, ADHD-friendly structured formatting, zero hallucination, and strictly no lies.
- **Review token hygiene & strict changed-files scoping (NEVER BURN TOKENS)**: never run an unscoped full-repository scan (\`aislop_scan\` without a target path, or \`aislop scan\` without \`--changes\` or explicit file arguments). Report counts and rule IDs only; never dump raw scan output into context. Single-file edits, isolated fixes, and routine configuration changes never trigger a repository-wide slop refactoring loop.
`;
}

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
    const destFile = explicitTarget || (opts.home ? path.join(opts.home, '.pi', 'agent', 'AGENTS.md') : ((modExports && modExports.PI_AGENTS_MD) || PI_AGENTS_MD));
    ensureDirSafe(path.dirname(destFile));
    const existing = fileExists(destFile) ? fs.readFileSync(destFile, 'utf-8') : '';
    const sanitized = stripStalePiMandates(existing);
    const managed = buildManagedContract(sanitized, buildPiManagedContract());
    if (managed === existing) {
      return { ok: true, changed: false };
    }
    if (fileExists(destFile)) {
      const backupMgr = require('./config_backup_manager') as ConfigBackupMod;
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
    const { getRtkCommand } = require('./platform_utils') as PlatformUtilsMod;
    return getRtkCommand();
  } catch (_) {
    return null;
  }
}

function deployPiRtkRule(silent = true): { ok: true; changed: boolean; path: string } | { ok: false; reason: string; error?: string } {
  const rtkCmd = getRtkCommandSafe();
  if (!rtkCmd) {
    return { ok: false, reason: 'rtk-not-installed' };
  }
  try {
    ensureDirSafe(PI_AGENT_DIR);
    const res = spawnSync(rtkCmd, ['init', '-g', '--agent', 'pi', '--auto-patch'], {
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
  } catch (_) { return false; }
}

const cleanupLegacyRtkAgentsBlock = _cleanPiAgentsMdRtkBlock;

function _uninstallPiRtkExtension(): boolean {
  if (!fileExists(PI_RTK_EXTENSION)) return false;
  try {
    const rtkCmd = getRtkCommandSafe();
    if (rtkCmd) {
      const res = spawnSync(rtkCmd, ['init', '-g', '--agent', 'pi', '--uninstall'], {
        encoding: 'utf-8', timeout: 30000, windowsHide: true
      });
      return res.status === 0;
    }
  } catch (_) { /* intentional best-effort fallback */ }
  return false;
}

function removePiRtkRule(silent = true): boolean {
  let removed = _uninstallPiRtkExtension();
  if (fileExists(PI_RTK_EXTENSION)) {
    try { fs.unlinkSync(PI_RTK_EXTENSION); removed = true; } catch (_) { /* intentional best-effort fallback */ }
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
  const targetExtDir = opts.home ? path.join(opts.home, '.pi', 'agent', 'extensions') : path.join(PI_AGENT_DIR, 'extensions');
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

function isPiInstalled(): boolean {
  if (fileExists(path.join(HOME, '.pi', 'agent'))) return true;
  try {
    const res = process.platform === 'win32'
      ? spawnSync('pi.cmd --version', { encoding: 'utf-8', timeout: 8000, shell: true, windowsHide: true })
      : spawnSync('pi', ['--version'], { encoding: 'utf-8', timeout: 8000 });
    return res.status === 0;
  } catch (_) {
    return false;
  }
}

function _handleCorruptPiSettings(settingsPath: string, isSilent: boolean): { ok: false; reason: string } {
  try {
    fs.copyFileSync(settingsPath, settingsPath + '.corrupt-' + Date.now());
    if (!isSilent) console.warn(`⚠ ${settingsPath} was invalid JSON — backed up to ${settingsPath}.corrupt-*`);
  } catch (_) { /* intentional best-effort fallback */ }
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
    } catch (_) { /* best-effort */ }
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
  const settingsPath = opts.settingsPath || (opts.home ? path.join(opts.home, '.pi', 'agent', 'settings.json') : PI_SETTINGS);
  if (!fileExists(settingsPath)) {
    return { ok: false, reason: 'pi-settings-missing' };
  }
  const backupMgr = require('./config_backup_manager') as ConfigBackupMod;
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
  const targetMcp = options.configPath || (options.home ? path.join(targetDir, 'mcp.json') : PI_MCP_CONFIG);

  try {
    ensureDirSafe(targetDir);
    const config = (fileExists(targetMcp) ? asObject(readJsonSafe(targetMcp)) : null) || {};
    if (!asObject(config.mcpServers)) config.mcpServers = {};
    const servers = config.mcpServers as Record<string, unknown>;

    const isWin = process.platform === 'win32';
    // Match the other clients: the konoha entry serves all 58 canonical tools through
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

    const backupMgr = require('./config_backup_manager') as ConfigBackupMod;
    if (fileExists(targetMcp)) {
      backupMgr.ensureBackupBeforeModify(targetMcp, { client: 'pi', scope: 'global', ...options });
    }
    try {
      backupMgr.recordOwnership(targetMcp, {
        client: 'pi',
        scope: 'global',
        ownedKeys: ['mcpServers.konoha', 'mcpServers.aislop']
      }, options);
    } catch (_) { /* best-effort */ }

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

  if (!force && !skipDetection && !isPiInstalled()) {
    return { ok: false, reason: 'pi-not-installed' };
  }
  const agentDir = options.agentDir || (options.home ? path.join(options.home, '.pi', 'agent') : PI_AGENT_DIR);
  const settingsPath = options.settingsPath || (options.home ? path.join(agentDir, 'settings.json') : PI_SETTINGS);
  ensureDirSafe(agentDir);

  if (!fileExists(settingsPath)) {
    try {
      fs.writeFileSync(settingsPath, JSON.stringify({ packages: [PI_ADAPTER_PACKAGE] }, null, 2) + '\n', 'utf-8');
    } catch (err) {
      return { ok: false, reason: 'pi-settings-unavailable', error: errMessage(err) };
    }
  }
  const adapter = ensureAdapterPackage(silent, { ...options, settingsPath });
  const registration = registerPiMcp(pythonCmd, serverPath, { ...options, silent });
  if (!registration.ok) return registration;
  const rtk = deployPiRtkRule(silent);
  const contract = deployPiContract(silent, null, options);
  const blocker = deployPiBlockerExtension(silent, options);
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

function _readPiMcpServerFlags(): { mcpKonoha: boolean; mcpAislop: boolean } {
  if (!fileExists(PI_MCP_CONFIG)) return { mcpKonoha: false, mcpAislop: false };
  const config = asObject(readJsonSafe(PI_MCP_CONFIG));
  const servers = config ? asObject(config.mcpServers) : null;
  return {
    mcpKonoha: Boolean(servers && servers['konoha']),
    mcpAislop: Boolean(servers && servers['aislop'])
  };
}

function _isPiAdapterPackageInstalled(): boolean {
  if (!fileExists(PI_SETTINGS)) return false;
  const settings = asObject(readJsonSafe(PI_SETTINGS));
  if (!settings || !Array.isArray(settings.packages)) return false;
  return _isAdapterPackagePresent(settings.packages);
}

function _readPiAgentsContent(): string {
  if (!fileExists(PI_AGENTS_MD)) return '';
  try {
    return fs.readFileSync(PI_AGENTS_MD, 'utf-8');
  } catch (_) {
    return '';
  }
}

function readPiAgentProfileNames(agentsDir: string): string[] {
  try {
    return fs.readdirSync(agentsDir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.slice(0, -3))
      .sort();
  } catch (_) {
    return [];
  }
}

function getPiStatus(options: PiOptions = {}) {
  const installed = isPiInstalled();
  const { mcpKonoha, mcpAislop } = _readPiMcpServerFlags();
  const adapterInstalled = _isPiAdapterPackageInstalled();
  const subagentExtensionInstalled = hasPiSubagentSupport(options);
  const blockerDeployed = fileExists(PI_BLOCKER_EXTENSION);
  const agentsContent = _readPiAgentsContent();
  const rtkRuleDeployed = fileExists(PI_RTK_EXTENSION) || agentsContent.includes(RTK_BLOCK_START);
  const contractDeployed = agentsContent.includes('<!-- KONOHA-CONTRACT-START -->');
  const agentDir = options.agentDir || (options.home ? path.join(options.home, '.pi', 'agent') : PI_AGENT_DIR);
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
    configPath: PI_MCP_CONFIG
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
