'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as readline from 'node:readline';
import * as https from 'node:https';
import type { IncomingMessage } from 'node:http';
import { spawn, type SpawnOptions } from 'node:child_process';
import { getConfigValue } from './config_access';
import configAccess = require('./config_access');
import deployUtils = require('./deploy_utils');
import skillGuardian = require('./workflow/kage-reviewer/skill_guardian');

interface SkillPathsLib {
  AGENTS_SKILLS: string;
  AGENTS: string;
  ANTIGRAVITY_CLI: string;
}

export interface InstalledSkillEntry {
  name: string;
  path: string;
  description: string;
}

export interface RegistrySkillItem {
  skillId?: string;
  name?: string;
  installs?: number;
  source?: string;
}

export interface SkillInstallOptions {
  skipGuardian?: boolean;
  projectRoot?: string;
  home?: string;
  sourceSkillsDir?: string;
  silent?: boolean;
  [key: string]: unknown;
}

interface SpawnRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

const { scanSkillDirectory, installSkillWithGuardian, GUARDIAN_THRESHOLD } = skillGuardian;

const HOME = os.homedir();
const currentCwd = (() => {
  try { return process.cwd(); } catch (_) { return HOME; }
})();
const {
  AGENTS_SKILLS, AGENTS, ANTIGRAVITY_CLI
} = configAccess.loadBinLib<SkillPathsLib>('paths');

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function runAsyncSpawn(cmd: string, args: string[], opts: SpawnOptions): Promise<SpawnRunResult> {
  return new Promise((resolve, reject) => {
    let finalCmd = cmd;
    let finalArgs = args;
    const finalOpts: SpawnOptions = Object.assign({ windowsHide: true }, opts);
    if (process.platform === 'win32' && finalOpts.shell && Array.isArray(args) && args.length > 0) {
      finalCmd = `"${cmd}" ${args.map((a) => (/\s|[&|<>]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ')}`;
      finalArgs = [];
    }
    const child = spawn(finalCmd, finalArgs, finalOpts);
    let stdout = '';
    let stderr = '';
    if (child.stdout) child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    if (child.stderr) child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}

function validateSkillName(skillName: unknown): string {
  if (!skillName || typeof skillName !== 'string') {
    throw new Error('Skill name must be a non-empty string.');
  }
  const clean = skillName.trim();
  const skillNameRegex = /^[a-zA-Z0-9_.-]+$/;
  if (!skillNameRegex.test(clean) || clean.includes('..') || clean.startsWith('/') || clean.startsWith('\\')) {
    throw new Error('Invalid skill name. Only alphanumeric characters, dashes, dots, and underscores are allowed.');
  }
  return clean;
}

function validateInputs(repoUrl: unknown, skillName: unknown): void {
  validateSkillName(skillName);
  if (!repoUrl || typeof repoUrl !== 'string') {
    throw new Error('Repository URL must be a non-empty string.');
  }
  const cleanUrl = repoUrl.trim();
  if (/[\s;&|`$<>"'\\]/.test(cleanUrl) || /[\x00-\x1f]/.test(cleanUrl)) {
    throw new Error('Invalid repository URL: contains forbidden shell characters or whitespace.');
  }
  if (!cleanUrl.startsWith('https://') && !cleanUrl.startsWith('git@') && !cleanUrl.startsWith('http://') && !cleanUrl.startsWith('file://')) {
    throw new Error('Invalid repository URL. Must be a valid HTTPS, SSH, or local file:// Git URL.');
  }
}

function getSkillsScanDirs(_targetCwd: string | null = null): string[] {
  const dirs = [
    path.join(AGENTS, 'skills'),
    path.join(ANTIGRAVITY_CLI, 'skills'),
    path.join(HOME, '.cursor', 'skills'),
    path.join(HOME, '.commandcode', 'skills'),
    path.join(HOME, '.claude', 'skills'),
    path.join(HOME, '.gemini', 'skills'),
    path.join(HOME, '.config', 'opencode', 'skills'),
    path.join(HOME, '.opencode', 'skills'),
    path.join(HOME, '.codex', 'skills'),
    path.join(HOME, '.omp', 'agent', 'skills'),
    path.join(HOME, '.omp', 'skills'),
    path.join(HOME, '.pi', 'agent', 'skills')
  ];
  // Skill packages are appended, never prepended: a client mirror already on disk
  // keeps precedence, so an install that upgrades to packages loses no skill it had.
  try {
    const { getSkillPackageDirs } = require('./skill_package_resolver') as typeof import('./skill_package_resolver');
    dirs.push(...getSkillPackageDirs());
  } catch (err) {
    // A deployed mirror without the resolver is a deployment fault: say so once
    // instead of quietly returning fewer skills than the install actually has.
    process.emitWarning(`skill package resolution unavailable: ${errMessage(err)}`);
  }
  return Array.from(new Set(dirs.filter((d) => {
    try { return fs.existsSync(d) && fs.statSync(d).isDirectory(); } catch { return false; }
  })));
}

function fileExists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function _isEntryDirectory(entry: fs.Dirent, dir: string): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    const realPath = fs.realpathSync(path.join(dir, entry.name));
    return fs.statSync(realPath).isDirectory();
  } catch (_) {
    return false;
  }
}

function _readSkillDescription(skillMd: string): string {
  try {
    const content = fs.readFileSync(skillMd, 'utf-8');
    const descMatch = /description:\s*["']?(.*?)["']?\s*$/m.exec(content);
    return descMatch && descMatch[1] ? descMatch[1].trim() : 'No description available';
  } catch (_) {
    return 'No description available';
  }
}

function _scanSkillsFromDir(dir: string, cwd: string, installed: Record<string, InstalledSkillEntry>): void {
  if (!fileExists(dir)) return;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!_isEntryDirectory(entry, dir)) continue;
      const skillMd = path.join(dir, entry.name, 'SKILL.md');
      if (!fileExists(skillMd)) continue;
      if (installed[entry.name] && !dir.startsWith(cwd)) continue;

      installed[entry.name] = {
        name: entry.name,
        path: path.join(dir, entry.name),
        description: _readSkillDescription(skillMd)
      };
    }
  } catch (_) { /* intentional best-effort fallback */ }
}

function listInstalledSkills(targetCwd: string | null = null): InstalledSkillEntry[] {
  const installed: Record<string, InstalledSkillEntry> = {};
  const scanDirs = getSkillsScanDirs(targetCwd);
  const cwd = targetCwd || process.cwd() || HOME;
  for (const dir of scanDirs) {
    _scanSkillsFromDir(dir, cwd, installed);
  }
  return Object.values(installed);
}

function _handleRegistryResponse(
  res: IncomingMessage,
  resolve: (results: RegistrySkillItem[]) => void,
  reject: (err: Error) => void
): void {
  if (res.statusCode !== 200) {
    reject(new Error(`Failed to contact skills.sh API: ${String(res.statusCode)}`));
    return;
  }
  let data = '';
  res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
  res.on('end', () => {
    try {
      const payload = JSON.parse(data) as {
        isDuplicate?: boolean;
        skills?: RegistrySkillItem[];
        results?: RegistrySkillItem[];
      } | RegistrySkillItem[];
      if (Array.isArray(payload)) {
        resolve(payload);
        return;
      }
      resolve(payload.isDuplicate ? [] : (payload.skills || payload.results || []));
    } catch (_) {
      reject(new Error('Failed to parse search results JSON'));
    }
  });
}

function searchRegistry(query: string): Promise<RegistrySkillItem[]> {
  return new Promise((resolve, reject) => {
    const registryBase = process.env.KONOHA_SKILLS_REGISTRY_URL || String(getConfigValue('skills_registry_url'));
    const url = `${registryBase}?q=${encodeURIComponent(query)}`;
    const req = https.get(url, { headers: { 'User-Agent': 'konoha-cli' }, timeout: 8000 }, (res) => {
      _handleRegistryResponse(res, resolve, reject);
    });
    req.on('timeout', () => {
      req.destroy(new Error('skills.sh request timed out'));
    });
    req.on('error', (err) => {
      reject(err);
    });
  });
}

function verifySkillInstalled(skillName: string, targetCwd: string | null = null): string | null {
  const installed = listInstalledSkills(targetCwd);
  const hit = installed.find((s) => s.name === skillName);
  return hit ? hit.path : null;
}

function skillNotFoundMessage(skillName: string, runOutput: unknown, targetCwd: string | null = null): string {
  const scanned = getSkillsScanDirs(targetCwd).map((d) => `- ${d}`).join('\n');
  let detail = '';
  if (runOutput) {
    const text = String(runOutput).trim();
    if (text) detail = `\nInstaller output (tail):\n${text.slice(-1500)}`;
  }
  return `Skill "${skillName}" was NOT found on disk after install. Scanned directories:\n${scanned}${detail}\nThe installer reported success but no SKILL.md is discoverable — refusing to claim success.`;
}

function removeSkill(name: string, targetCwd: string | null = null): string {
  const cwd = targetCwd || currentCwd;
  const installed = listInstalledSkills(cwd);
  const target = installed.find((s) => s.name === name);
  if (!target) {
    throw new Error(`Skill "${name}" is not installed.`);
  }

  process.stderr.write(`🗑️  Removing skill folder: ${target.path}\n`);
  fs.rmSync(target.path, { recursive: true, force: true });

  const cursorPaths = [
    path.join(HOME, '.cursor', 'skills', name),
    path.join(cwd, '.cursor', 'skills', name)
  ];
  for (const cursorPath of cursorPaths) {
    if (fileExists(cursorPath)) {
      process.stderr.write(`🗑️  Removing Cursor mirror: ${cursorPath}\n`);
      fs.rmSync(cursorPath, { recursive: true, force: true });
    }
  }
  return target.path;
}

function runInteractiveSearch(query: string): void {
  process.stderr.write(`🔍 Searching skills.sh for "${query}"...\n`);
  searchRegistry(query)
    .then((results) => {
      if (!results || results.length === 0) {
        process.stderr.write('❌ No skills found matching that query.\n');
        return;
      }

      process.stderr.write('\nResults from skills.sh:\n');
      process.stderr.write('────────────────────────────────────────────────────────────\n');

      const limitedResults = results.slice(0, 15);
      limitedResults.forEach((item, index) => {
        process.stderr.write(`[${index + 1}] ${item.skillId || item.name || ''} (${item.installs || 0} installs)\n`);
        process.stderr.write(`    Source: github.com/${item.source || ''}\n`);
      });
      process.stderr.write('────────────────────────────────────────────────────────────\n');

      if (!process.stdin || !process.stdin.isTTY) {
        process.stderr.write('❌ Interactive search requires a TTY terminal.\n');
        return;
      }

      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
      });

      rl.question('\nEnter number to install (or press Enter to cancel): ', async (answer) => {
        rl.close();
        const num = parseInt(answer.trim(), 10);
        if (isNaN(num) || num < 1 || num > limitedResults.length) {
          process.stderr.write('❌ Installation cancelled.\n');
          return;
        }

        const selected = limitedResults[num - 1];
        const repoUrl = `${String(getConfigValue('github_url'))}/${selected.source || ''}`;
        const skillName = selected.skillId || selected.name || '';

        try {
          validateInputs(repoUrl, skillName);
        } catch (validationErr) {
          console.error(`❌ Validation failed: ${errMessage(validationErr)}`);
          return;
        }

        try {
          await addSkillDirect(repoUrl, skillName);
        } catch (err) {
          console.error(`❌ Installation failed: ${errMessage(err)}`);
        }
      });
    })
    .catch((err) => {
      console.error(`❌ Search error: ${errMessage(err)}`);
    });
}

function _syncInstalledSkillPaths(verifiedPath: string, skillName: string, execCwd: string): void {
  const globalSkillDir = path.join(AGENTS, 'skills', skillName);
  if (verifiedPath !== globalSkillDir && !fs.existsSync(globalSkillDir)) {
    try {
      deployUtils.copySkillsDirFast(path.dirname(verifiedPath), path.join(AGENTS, 'skills'));
    } catch (_) { /* intentional best-effort fallback */ }
  }
  if (!execCwd || !fs.existsSync(execCwd)) return;
  const projectSkillDir = path.join(execCwd, '.agents', 'skills', skillName);
  if (verifiedPath !== projectSkillDir && !fs.existsSync(projectSkillDir)) {
    try {
      deployUtils.copySkillsDirFast(path.dirname(verifiedPath), path.join(execCwd, '.agents', 'skills'));
    } catch (_) { /* intentional best-effort fallback */ }
  }
}

async function addSkillDirect(repoUrl: string, skillName: string, options: SkillInstallOptions = {}): Promise<string> {
  let normalizedRepo = (repoUrl || '').trim();
  if (normalizedRepo && !normalizedRepo.startsWith('https://') && !normalizedRepo.startsWith('git@') && !normalizedRepo.startsWith('http://') && !normalizedRepo.startsWith('file://')) {
    if (normalizedRepo.includes('/') && !normalizedRepo.includes(' ')) {
      normalizedRepo = `${String(getConfigValue('github_url'))}/${normalizedRepo}`;
    }
  }
  validateInputs(normalizedRepo, skillName);
  if (!options.skipGuardian) {
    return installSkillWithGuardian(normalizedRepo, skillName, options);
  }
  process.stderr.write(`📦 Installing "${skillName}" from ${normalizedRepo}...\n`);
  const isWin = process.platform === 'win32';
  const execCwd = options.projectRoot || currentCwd;
  const { env: childEnv } = deployUtils.resolveCompatibleNodeEnv(process.env);

  let run: SpawnRunResult | null = null;
  let pnpmError: string | null = null;
  const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';
  try {
    run = await runAsyncSpawn(pnpmCmd, ['dlx', 'skills', 'add', normalizedRepo, '--skill', skillName, '-y', '--agent', '*'], {
      cwd: execCwd,
      shell: isWin,
      env: childEnv
    });
    if (run.status !== 0) {
      pnpmError = (run.stderr && run.stderr.trim()) || (run.stdout && run.stdout.trim()) || `Process exited with status ${String(run.status)}`;
    }
  } catch (err) {
    pnpmError = errMessage(err);
  }

  if (!run || run.status !== 0) {
    throw new Error(`pnpm dlx skills add failed: ${pnpmError || 'Process exited with error'}`);
  }
  // Zero exit code is NOT proof of installation. Verify a discoverable
  // SKILL.md exists before reporting success so callers (CLI, MCP, web API)
  // can never be told an install landed when it did not.
  const verifiedPath = verifySkillInstalled(skillName, execCwd);
  if (!verifiedPath) {
    throw new Error(skillNotFoundMessage(skillName, run.stdout, execCwd));
  }
  process.stderr.write(`\n✓ Skill "${skillName}" installed successfully at ${verifiedPath}!\n`);

  _syncInstalledSkillPaths(verifiedPath, skillName, execCwd);

  syncAllClientSkills({ projectRoot: execCwd, silent: false });

  process.stderr.write('\n🔄 Re-indexing SQLite database and embedding vectors...\n');
  try {
    (require('./migrate') as typeof import('./migrate')).migrateSingleSkill(skillName, path.dirname(verifiedPath));
  } catch (migrateErr) {
    process.stderr.write(`⚠️ Skill migration warning: ${errMessage(migrateErr)}\n`);
  }
  try {
    const mcpSkills = require('./mcp/skills') as { clearSkillQueryCache?: () => void };
    if (mcpSkills && typeof mcpSkills.clearSkillQueryCache === 'function') {
      mcpSkills.clearSkillQueryCache();
    }
  } catch (_) { /* best effort cache clearing */ }
  process.stderr.write(`✓ Skill "${skillName}" indexed in FTS5 database and vector search.\n`);
  return verifiedPath;
}

async function addSkill(nameOrUrl: string, optionalName?: string, options: SkillInstallOptions = {}): Promise<string> {
  if (optionalName || nameOrUrl.startsWith('https://') || nameOrUrl.startsWith('git@') || nameOrUrl.startsWith('http://') || nameOrUrl.startsWith('file://')) {
    const repoUrl = nameOrUrl;
    const skillName = optionalName;
    if (!skillName) {
      throw new Error('Skill name must be specified when adding via repository URL.');
    }
    return addSkillDirect(repoUrl, skillName, options);
  }

  const skillName = validateSkillName(nameOrUrl);
  process.stderr.write(`🔍 Checking skills registry for "${skillName}"...\n`);
  try {
    const results = await searchRegistry(skillName);
    const found = results && results.find((item) => item.skillId === skillName || item.name === skillName);
    if (found && found.source) {
      const repoUrl = `${String(getConfigValue('github_url'))}/${found.source}`;
      process.stderr.write(`📦 Found skill in registry: ${repoUrl}\n`);
      return addSkillDirect(repoUrl, skillName, options);
    }
  } catch (err) {
    process.stderr.write(`⚠️  Registry search skipped: ${errMessage(err)}\n`);
  }

  const targetDir = path.resolve(path.join(AGENTS_SKILLS, skillName));
  if (!targetDir.startsWith(path.resolve(AGENTS_SKILLS))) {
    throw new Error('Path traversal detected: target directory is outside skills path.');
  }
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
    const content = `---
name: ${skillName}
description: Custom skill for ${skillName}
---

# ${skillName} Skill

## Overview
Standard Operating Procedures and guidelines for ${skillName}.
`;
    fs.writeFileSync(path.join(targetDir, 'SKILL.md'), content, 'utf8');
    process.stderr.write(`\n✓ Skill "${skillName}" created successfully at ${targetDir}\n`);
    deployUtils.syncCursorSkillsFromAgents();

    process.stderr.write('\n🔄 Re-indexing SQLite database...\n');
    const result = await (require('./migrate') as typeof import('./migrate')).runMigration({});
    if (result && result.ok === false) throw new Error('Skill migration reported missing required skills');
    return targetDir;
  }
  process.stderr.write(`✓ Skill "${skillName}" is already installed locally.\n`);
  return targetDir;
}

function embedSkillInAgent(skillName: string, agentName: string): boolean {
  const agentManager = require('./agent_manager') as typeof import('./agent_manager');
  return agentManager.embedSkill(agentName, skillName);
}

function unembedSkillFromAgent(skillName: string, agentName: string): boolean {
  const agentManager = require('./agent_manager') as typeof import('./agent_manager');
  return agentManager.unembedSkill(agentName, skillName);
}

function syncAllClientSkills(options: SkillInstallOptions = {}): { synced: number; targets: string[] } {
  const silent = options.silent !== false;
  const effectiveHome = options.home || process.env.HOME || process.env.USERPROFILE || HOME || os.homedir();
  const sourceSkillsDir = options.sourceSkillsDir || (
    fs.existsSync(path.join(__dirname, 'templates', 'skills'))
      ? path.join(__dirname, 'templates', 'skills')
      : (fs.existsSync(path.join(__dirname, '..', 'src', 'templates', 'skills'))
          ? path.join(__dirname, '..', 'src', 'templates', 'skills')
          : (fs.existsSync(path.join(effectiveHome, '.agents', 'skills'))
              ? path.join(effectiveHome, '.agents', 'skills')
              : path.join(__dirname, '..', '.agents', 'skills')))
  );

  if (!fs.existsSync(sourceSkillsDir)) return { synced: 0, targets: [] };

  const targetDirs = [
    path.resolve(effectiveHome, '.agents', 'skills')
  ].filter((dir) => fs.existsSync(path.dirname(dir)));

  const sourceFp = deployUtils.treeFingerprint(sourceSkillsDir);
  const syncedTargets: string[] = [];
  for (const target of targetDirs) {
    try {
      deployUtils.copySkillsDirFast(sourceSkillsDir, target, sourceFp);
      syncedTargets.push(target);
    } catch (_) {
      // Ignore if directory permissions restrict write
    }
  }

  if (!silent) {
    process.stderr.write(`✓ Synchronized skills to ${syncedTargets.length} mirror location(s)\n`);
  }

  return { synced: syncedTargets.length, targets: syncedTargets };
}

function autoMigrateProjectSkills(projectRoot?: string | null): { migrated: number; skills?: string[]; dirs: string[] } {
  const ws = projectRoot || currentCwd;
  if (!ws || !fs.existsSync(ws)) return { migrated: 0, skills: [], dirs: [] };

  const candidateDirs = [
    path.join(ws, '.agents', 'skills'),
    path.join(ws, 'skills'),
    path.join(ws, '.skills'),
    path.join(ws, '.cursor', 'skills'),
    path.join(ws, '.gemini', 'skills'),
    path.join(ws, '.gemini', 'antigravity-cli', 'skills'),
    path.join(ws, '.commandcode', 'skills'),
    path.join(ws, '.claude', 'skills'),
    path.join(ws, '.omp', 'skills'),
    path.join(ws, '.config', 'opencode', 'skills'),
    path.join(ws, '.opencode', 'skills'),
    path.join(ws, 'docs', 'skills')
  ];

  const foundDirs = candidateDirs.filter((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
  if (foundDirs.length === 0) return { migrated: 0, skills: [], dirs: [] };

  const migrateModule = require('./migrate') as typeof import('./migrate');
  const { autoDetectSkills } = require('./migrate_helpers') as typeof import('./migrate_helpers');
  let totalMigrated = 0;
  for (const dir of foundDirs) {
    try {
      // migrateSingleSkill is the synchronous in-process equivalent of the old
      // `migrate --skills-dir` child process, and it needs no env juggling.
      for (const skillName of autoDetectSkills(dir)) {
        if (migrateModule.migrateSingleSkill(skillName, dir) > 0) totalMigrated++;
      }
    } catch { /* intentional best-effort fallback */ }
  }

  return { migrated: totalMigrated, dirs: foundDirs };
}

export {
  validateInputs,
  validateSkillName,
  listInstalledSkills,
  searchRegistry,
  removeSkill,
  runInteractiveSearch,
  addSkillDirect,
  addSkill,
  embedSkillInAgent,
  unembedSkillFromAgent,
  syncAllClientSkills,
  getSkillsScanDirs,
  autoMigrateProjectSkills,
  scanSkillDirectory,
  installSkillWithGuardian,
  GUARDIAN_THRESHOLD
};
