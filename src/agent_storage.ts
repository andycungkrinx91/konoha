'use strict';

import fs = require('fs');
import path = require('path');
import platformUtils = require('@konoha/kernel');
import configAccess = require('@konoha/kernel');

interface YamlUtilsLib {
  parseYaml: (raw: string | null | undefined) => unknown;
  stringifyYaml: (val: unknown, indent?: number) => string;
}

interface PathsLib {
  USER_AGENTS_YAML_PATH: string;
  DEFAULT_AGENTS_YAML_PATH: string;
  HOME: string;
}

const { parseYaml, stringifyYaml } = configAccess.loadBinLib<YamlUtilsLib>('yaml_utils');
const {
  USER_AGENTS_YAML_PATH,
  DEFAULT_AGENTS_YAML_PATH,
  HOME
} = configAccess.loadBinLib<PathsLib>('paths');

interface AgentRecord {
  name: string;
  title?: string;
  description?: string;
  purpose?: string;
  icon?: string;
  instructions?: string;
  skills?: unknown[];
  model?: string;
  constraints?: string;
  [key: string]: unknown;
}

interface DbAgentsMod {
  listAgents: () => AgentRecord[];
  bulkImportAgents: (agentsList: Partial<AgentRecord>[]) => void;
  deleteAgent: (name: string) => void;
}

interface ConfigBackupMod {
  ensureBackupBeforeModify: (filePath: string, options?: Record<string, unknown>) => unknown;
}

let __cachedPython: string | null = null;
let __cachedAgents: AgentRecord[] | null = null;
let __cachedAgentsTs: number | null = 0;
let __cachedDbSkills: string[] | null = null;
let __cachedDbSkillsTs = 0;
let isRegenerating = false;

function _getDbSkills(): string[] {
  const dbMod = require('./db') as typeof import('./db');
  const dbPath: string = dbMod.DB_PATH;
  if (!fs.existsSync(dbPath)) return [];
  try {
    const ts = fs.statSync(dbPath).mtimeMs;
    if (__cachedDbSkills !== null && __cachedDbSkillsTs === ts) {
      return __cachedDbSkills;
    }
    const conn = dbMod.getDb(dbPath);
    try {
      const rows = conn.prepare('SELECT DISTINCT name FROM skills').all() as Array<{ name?: unknown }>;
      __cachedDbSkills = rows.map((r) => String(r.name));
      __cachedDbSkillsTs = ts;
      return __cachedDbSkills;
    } finally {
      try { conn.close(); } catch (_) { /* already closed */ }
    }
  } catch (_) { /* intentional best-effort fallback */ }
  return [];
}

function _getCachedAgents(reloadDefaults = false): AgentRecord[] | null {
  if (reloadDefaults) return null;
  try {
    const ts = fs.statSync(USER_AGENTS_YAML_PATH).mtimeMs;
    if (__cachedAgents !== null && __cachedAgentsTs === ts) {
      return __cachedAgents;
    }
  } catch { /* intentional best-effort fallback */ }
  return null;
}

function _setCachedAgents(agents: AgentRecord[]): void {
  try {
    __cachedAgentsTs = fs.statSync(USER_AGENTS_YAML_PATH).mtimeMs;
  } catch { /* intentional best-effort fallback */ }
  __cachedAgents = agents;
}

function _getPythonCmd(): string {
  if (__cachedPython === null) {
    try {
      __cachedPython = platformUtils.detectPythonOrDefault();
    } catch {
      __cachedPython = process.platform === 'win32' ? 'python' : 'python3';
    }
  }
  return __cachedPython;
}

function normalizeLegacySkillName(skill: unknown): unknown {
  if (typeof skill !== 'string') return skill;
  if (skill === 'deep-code-explorer') return 'genin-skill';
  if (skill.startsWith('deep-code-explorer/')) {
    return `genin-skill/${skill.slice('deep-code-explorer/'.length)}`;
  }
  return skill;
}

function appendSubskills(item: string, allDbSkills: string[], added: Set<string>, result: string[]): void {
  if (!allDbSkills || allDbSkills.length === 0) return;
  for (const s of allDbSkills) {
    if (s.startsWith(item + '/') && !added.has(s)) {
      result.push(s);
      added.add(s);
    }
  }
}

function getSkillsForAgentFromDb(configuredSkills: unknown, allDbSkills: string[], expandSubskills = false): string[] {
  if (!configuredSkills || !Array.isArray(configuredSkills) || configuredSkills.length === 0) return [];
  const allowed = configuredSkills as string[];

  const result: string[] = [];
  const added = new Set<string>();

  for (const item of allowed) {
    if (!item || added.has(item)) continue;
    result.push(item);
    added.add(item);
    if (expandSubskills) appendSubskills(item, allDbSkills, added, result);
  }

  return result;
}

function _loadRawAgents(): { agents: AgentRecord[]; loadedFromDb: boolean; loadedFromUser: boolean } {
  let agents: AgentRecord[] = [];
  let loadedFromDb = false;
  let loadedFromUser = false;

  if (fs.existsSync(USER_AGENTS_YAML_PATH)) {
    try {
      const parsed = parseYaml(fs.readFileSync(USER_AGENTS_YAML_PATH, 'utf-8'));
      if (Array.isArray(parsed) && parsed.length > 0) {
        agents = parsed as AgentRecord[];
        loadedFromUser = true;
      }
    } catch (_) { /* best-effort */ }
  }

  if (!loadedFromUser) {
    try {
      const dbAgents = require('@konoha/kernel') as DbAgentsMod;
      agents = dbAgents.listAgents();
      if (agents && agents.length > 0) loadedFromDb = true;
    } catch (_) { /* best-effort */ }
  }
  return { agents: Array.isArray(agents) ? agents : [], loadedFromDb, loadedFromUser };
}

function _loadDefaults(): AgentRecord[] {
  if (!fs.existsSync(DEFAULT_AGENTS_YAML_PATH)) return [];
  try {
    const parsed = parseYaml(fs.readFileSync(DEFAULT_AGENTS_YAML_PATH, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as AgentRecord[]) : [];
  } catch (_) {
    return [];
  }
}

function _mergeDefaults(agents: AgentRecord[], defaults: AgentRecord[], loadedFromUser: boolean): AgentRecord[] {
  if (defaults.length === 0) return agents;
  if (agents.length === 0) {
    try {
      const dbAgents = require('@konoha/kernel') as DbAgentsMod;
      dbAgents.bulkImportAgents(defaults);
    } catch (_) { /* best-effort */ }
    return [...defaults];
  }

  const existingNames = new Set(agents.map((a) => a?.name));
  let anyAdded = false;
  for (const def of defaults) {
    if (def?.name && !existingNames.has(def.name)) {
      agents.push(def);
      anyAdded = true;
    }
  }
  if (anyAdded && loadedFromUser) {
    try {
      if (fs.existsSync(USER_AGENTS_YAML_PATH)) {
        const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
        backupMgr.ensureBackupBeforeModify(USER_AGENTS_YAML_PATH, { client: 'antigravity', scope: 'global' });
      }
      fs.writeFileSync(USER_AGENTS_YAML_PATH, stringifyYaml(agents) + '\n', 'utf8');
    } catch (err) {
      if (err instanceof Error && /backup/i.test(err.message)) throw err;
    }
  }
  return agents;
}

function _collectAgentIdentitySkills(defaults: AgentRecord[]): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const def of defaults) {
    if (!def?.name || !Array.isArray(def.skills) || def.skills.length === 0) continue;
    map.set(def.name, def.skills[0]);
  }
  return map;
}

function _stripForeignIdentitySkills(agentName: string, skills: unknown[], identityByAgent: Map<string, unknown>): unknown[] {
  if (!Array.isArray(skills) || skills.length === 0) return skills;
  const own = identityByAgent.get(agentName);
  const foreign = new Set<unknown>();
  for (const [name, identity] of identityByAgent) {
    if (name !== agentName && identity) foreign.add(identity);
  }
  if (own) foreign.delete(own);
  return skills.filter((s) => !foreign.has(s));
}

function _normalizeSingleAgentSkills(a: AgentRecord, defAgent: AgentRecord | undefined, allDbSkills: string[]): AgentRecord {
  let configuredSkills = Array.isArray(a.skills)
    ? a.skills.map(normalizeLegacySkillName).filter((s): s is string => typeof s === 'string' && !s.includes('/'))
    : [];
  if (configuredSkills.length === 0 && defAgent) {
    configuredSkills = (defAgent.skills || []).filter((s): s is string => typeof s === 'string' && !s.includes('/'));
  }

  if (defAgent?.skills && defAgent.skills.length > 0) {
    const primary = defAgent.skills[0];
    configuredSkills = configuredSkills.includes(primary as string)
      ? [primary as string, ...configuredSkills.filter((s) => s !== primary)]
      : [primary as string, ...configuredSkills];
  }

  a.skills = allDbSkills.length === 0
    ? configuredSkills
    : getSkillsForAgentFromDb(configuredSkills, allDbSkills, false);
  return a;
}

function _upgradeAgentInstructions(a: AgentRecord, defAgent: AgentRecord, isAlreadyUpgraded: boolean): boolean {
  if (typeof a.instructions === 'string' && a.instructions.length > 0) {
    const defInst = typeof defAgent.instructions === 'string' ? defAgent.instructions : '';
    const needsAgentUpgrade = /\b(?:skills-db|konoha)\.find_skill/.test(a.instructions) && !a.instructions.includes('agent=');
    const needsContextUpgrade = !a.instructions.includes('antigravity-cli/brain') && defInst.includes('antigravity-cli/brain');
    const needsCompactUpgrade = a.instructions.length > 400 && a.instructions.includes('At the start of your response, output a log line like');
    const needsSkillRoutingUpgrade = !isAlreadyUpgraded && Boolean(defAgent.skills?.[0]) && !a.instructions.includes(String(defAgent.skills?.[0] ?? ''));
    const needsReferenceLoadingUpgrade = !a.instructions.includes('exact reference names') && defInst.includes('exact reference names');
    const needsZeroHiddenErrorsUpgrade = !a.instructions.includes('ZERO-HIDDEN-ERRORS') && defInst.includes('ZERO-HIDDEN-ERRORS');
    const needsRedTeamAuditUpgrade = !a.instructions.includes('akatsuki-skill/red-team/') && defInst.includes('akatsuki-skill/red-team/');

    if ((needsAgentUpgrade || needsContextUpgrade || needsCompactUpgrade || needsSkillRoutingUpgrade || needsReferenceLoadingUpgrade || needsZeroHiddenErrorsUpgrade || needsRedTeamAuditUpgrade) && a.instructions !== defInst) {
      a.instructions = defInst;
      return true;
    }
  } else if (defAgent && typeof defAgent.instructions === 'string' && defAgent.instructions.length > 0) {
    if (a.instructions !== defAgent.instructions) {
      a.instructions = defAgent.instructions;
      return true;
    }
  }
  return false;
}

const LEGACY_YAMANAKA_BLENDER_PHRASE_RE =
  /\b(?:live\s+agentic\s+blender\s+editing|blender\s+automation|dcc-mcp-blender(?:\s+editing)?|6-step\s+agentic\s+blender\s+refinement|blender\s+stage-2)\b/i;
const YAMANAKA_REFRESH_FIELDS = ['purpose', 'delegateWhen', 'workflow', 'description', 'delegationKeywords'] as const;

function hasLegacyYamanakaBlenderValue(field: (typeof YAMANAKA_REFRESH_FIELDS)[number], value: string): boolean {
  if (field === 'delegationKeywords') {
    return value
      .split(',')
      .some((token) => {
        const normalized = token.trim().toLowerCase();
        return normalized === 'blender' || normalized === 'dcc-mcp-blender';
      });
  }
  return LEGACY_YAMANAKA_BLENDER_PHRASE_RE.test(value);
}

function _upgradeSingleAgent(a: AgentRecord, defAgent: AgentRecord | undefined, isAlreadyUpgraded: boolean): boolean {
  let changed = false;
  if (!defAgent) return changed;

  // Always propagate newly declared default skills (e.g. i-have-adhd added to
  // akatsuki after the .upgraded_v1.1.1 marker was sealed): merge-only, never
  // remove — user-added skills are preserved untouched.
  if (defAgent.skills && Array.isArray(a.skills)) {
    defAgent.skills.forEach((skill, idx) => {
      if (!(a.skills as unknown[]).includes(skill)) {
        if (idx === 0) (a.skills as unknown[]).unshift(skill);
        else (a.skills as unknown[]).push(skill);
        changed = true;
      }
    });
  }

  if (Array.isArray(a.skills)) {
    const cleanSkills = a.skills.filter((s): s is string => typeof s === 'string' && !s.includes('/'));
    if (cleanSkills.length !== a.skills.length) {
      a.skills = cleanSkills;
      changed = true;
    }
  }

  if (_upgradeAgentInstructions(a, defAgent, isAlreadyUpgraded)) changed = true;

  if (typeof a.description === 'string' && a.description.length > 200 && typeof defAgent.description === 'string' && a.description !== defAgent.description) {
    a.description = defAgent.description;
    changed = true;
  }
  if (a.icon !== defAgent.icon) {
    a.icon = defAgent.icon;
    changed = true;
  }
  if (typeof defAgent.constraints === 'string') {
    if (
      typeof a.constraints !== 'string' ||
      (!a.constraints.includes('code_search') && defAgent.constraints.includes('code_search')) ||
      (defAgent.constraints.includes('NEVER use grep') && !a.constraints.includes('NEVER use grep')) ||
      (defAgent.constraints.includes('ZERO-HIDDEN-ERRORS') && !a.constraints.includes('ZERO-HIDDEN-ERRORS'))
    ) {
      a.constraints = defAgent.constraints;
      changed = true;
    }
  }

  if (typeof a.instructions === 'string' && a.instructions.includes('Before work: find_skill')) {
    a.instructions = a.instructions.replace(/\bBefore work:\s*find_skill\([^)]*\)(?:\.\s*find_skill\([^)]*\))*\.?\s*/gi, '');
    changed = true;
  }

  if (a.name === 'yamanaka') {
    for (const field of YAMANAKA_REFRESH_FIELDS) {
      const current = a[field];
      const replacement = defAgent[field];
      if (
        typeof current === 'string' &&
        hasLegacyYamanakaBlenderValue(field, current) &&
        typeof replacement === 'string'
      ) {
        a[field] = replacement;
        changed = true;
      }
    }
  }
  return changed;
}

function _applyUpgradesAndSave(agents: AgentRecord[], defaults: AgentRecord[], hadSlashSkillInRaw: boolean, silent: boolean): AgentRecord[] {
  const UPGRADED_MARKER_PATH = path.join(HOME, '.agents', '.upgraded_v1.1.1');
  let isAlreadyUpgraded = fs.existsSync(UPGRADED_MARKER_PATH);
  if (!isAlreadyUpgraded) {
    isAlreadyUpgraded = agents.some((a) => {
      const defAgent = defaults.find((d) => d.name === a?.name);
      return Boolean(defAgent?.skills?.[0]) && Array.isArray(a.skills) && (a.skills as unknown[]).includes(defAgent!.skills![0]);
    });
    if (isAlreadyUpgraded) {
      try { fs.writeFileSync(UPGRADED_MARKER_PATH, 'true', 'utf-8'); } catch (_) { /* best-effort */ }
    }
  }

  let upgraded = false;
  agents = agents.map((a) => {
    const defAgent = defaults.find((d) => d.name === a?.name);
    if (_upgradeSingleAgent(a, defAgent, isAlreadyUpgraded)) upgraded = true;
    return a;
  });

  if (hadSlashSkillInRaw) upgraded = true;

  if (upgraded) {
    try { fs.writeFileSync(UPGRADED_MARKER_PATH, 'true', 'utf-8'); } catch (_) { /* best-effort */ }
    saveAgents(agents);
    if (!isRegenerating) {
      isRegenerating = true;
      try {
        const agentDeployer = require('./agent_deployer') as { regenerateAndDeploy: (opts?: { silent?: boolean }) => unknown };
        agentDeployer.regenerateAndDeploy({ silent });
      } catch (_) { /* best-effort */ }
      finally { isRegenerating = false; }
    }
  }
  return agents;
}

function loadAgents(reloadDefaults = false, silent = false): AgentRecord[] {
  const cached = _getCachedAgents(reloadDefaults);
  if (cached !== null) return cached;

  const { agents: rawAgents, loadedFromDb, loadedFromUser } = _loadRawAgents();
  const hadSlashSkillInRaw = loadedFromUser && rawAgents.some(
    (a) => Array.isArray(a?.skills) && (a.skills as unknown[]).some((s) => typeof s === 'string' && s.includes('/'))
  );
  const defaults = _loadDefaults();
  let agents = _mergeDefaults(rawAgents, defaults, loadedFromUser);

  agents = agents.filter((a) => a?.name && !a.name.startsWith('mcp_'));
  const allDbSkills = _getDbSkills();

  if (agents.length > 0) {
    const identityByAgent = _collectAgentIdentitySkills(defaults);
    agents = agents.map((a) => {
      const defAgent = defaults.find((d) => d.name === a?.name);
      if (Array.isArray(a.skills)) {
        a.skills = _stripForeignIdentitySkills(a.name, a.skills, identityByAgent);
      }
      return _normalizeSingleAgentSkills(a, defAgent, allDbSkills);
    });
  }

  if (loadedFromDb || loadedFromUser) {
    agents = _applyUpgradesAndSave(agents, defaults, hadSlashSkillInRaw, silent);
  } else if (defaults.length > 0) {
    const agentsDir = path.dirname(USER_AGENTS_YAML_PATH);
    if (!fs.existsSync(agentsDir)) fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(USER_AGENTS_YAML_PATH, stringifyYaml(defaults) + '\n');
    _setCachedAgents(defaults);
    return defaults;
  }

  _setCachedAgents(agents);
  return agents;
}

function saveAgents(agents: AgentRecord[]): void {
  const agentsDir = path.dirname(USER_AGENTS_YAML_PATH);
  if (!fs.existsSync(agentsDir)) {
    fs.mkdirSync(agentsDir, { recursive: true });
  }
  if (fs.existsSync(USER_AGENTS_YAML_PATH)) {
    const backupMgr = require('@konoha/kernel') as ConfigBackupMod;
    backupMgr.ensureBackupBeforeModify(USER_AGENTS_YAML_PATH, { client: 'antigravity', scope: 'global' });
  }
  fs.writeFileSync(USER_AGENTS_YAML_PATH, stringifyYaml(agents) + '\n');

  try {
    const dbAgents = require('@konoha/kernel') as DbAgentsMod;
    dbAgents.bulkImportAgents(agents);
  } catch (err) { platformUtils.swallow(err, 'agent_storage.bulk_import_agents'); }

  __cachedAgents = null;
  __cachedAgentsTs = null;
}

export {
  loadAgents,
  saveAgents,
  _getDbSkills,
  _getCachedAgents,
  _setCachedAgents,
  _getPythonCmd,
  normalizeLegacySkillName,
  getSkillsForAgentFromDb
};
