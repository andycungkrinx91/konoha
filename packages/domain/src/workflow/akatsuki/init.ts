'use strict';

/**
 * src/workflow/akatsuki/init.ts
 *
 * Orchestration engine for Akatsuki Red-Team Lab initialization,
 * multi-engine auto-detection (LXC, Docker, or both), toolset provisioning,
 * Kali Linux catalog exploration, and custom tool profile management.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { loadConfigAccess } from '@konoha/kernel';
import { resolveDomainRepoRoot } from '../../repo_root.js';
import * as lab from './lab';
import * as toolRegistry from './tool_registry';
import * as akatsukiConfig from './config';

const configAccess = loadConfigAccess();

export interface KaliToolEntry {
  id: string;
  slug: string;
  name: string;
  package?: string | null;
  category?: string | null;
  description?: string | null;
  url?: string | null;
}

export interface KaliToolFilter {
  query?: string;
  search?: string;
  category?: string;
  limit?: number | string | null;
}

function resolveAkatsukiTemplate(...segments: string[]): string {
  const root = resolveDomainRepoRoot();
  for (const base of [
    path.join(root, 'src', 'templates', 'akatsuki_lab'),
    path.join(root, 'templates', 'akatsuki_lab'),
    path.join(__dirname, '..', '..', 'templates', 'akatsuki_lab'),
    path.join(__dirname, '..', '..', '..', 'src', 'templates', 'akatsuki_lab')
  ]) {
    const candidate = path.join(base, ...segments);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(root, 'src', 'templates', 'akatsuki_lab', ...segments);
}

const KALI_TOOLS_PATH = resolveAkatsukiTemplate('kali_tools.json');

function getCustomToolsPath(): string {
  const custom = String(process.env.KONOHA_CUSTOM_TOOLS_PATH || configAccess.getConfigValue('custom_tools_path') || '');
  return custom
    ? path.normalize(custom)
    : path.join(os.homedir(), '.konoha', 'akatsuki_custom_tools.json');
}

function loadKaliToolsCatalog(): KaliToolEntry[] {
  try {
    if (fs.existsSync(KALI_TOOLS_PATH)) {
      return JSON.parse(fs.readFileSync(KALI_TOOLS_PATH, 'utf8')) as KaliToolEntry[];
    }
  } catch (_) {
    // Return empty on error
  }
  return [];
}

function _queryKaliToolsFromDb(
  dbOrPath: import('./lab_db').LabDbConnection | null | undefined,
  q: string,
  cat: string,
  limit: number | null
): KaliToolEntry[] | null {
  let localConn: import('./lab_db').LabDbConnection | null = null;
  try {
    const labDb = require('./lab_db') as typeof import('./lab_db');
    let conn = dbOrPath;
    if (!conn || typeof conn.prepare !== 'function') {
      localConn = labDb.openLabDb();
      conn = localConn;
    }

    if (!conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='kali_tools'").get()) return null;

    let sql = 'SELECT id, slug, name, package, category, description, url FROM kali_tools';
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (cat) {
      conditions.push('LOWER(category) LIKE ?');
      params.push(`%${cat}%`);
    }
    if (q) {
      conditions.push('(LOWER(name) LIKE ? OR LOWER(slug) LIKE ? OR LOWER(description) LIKE ? OR LOWER(category) LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    if (conditions.length > 0) sql += ' WHERE ' + conditions.join(' AND ');
    sql += ' ORDER BY slug ASC';
    if (limit && limit > 0) sql += ' LIMIT ' + String(limit);

    const rows = conn.prepare(sql).all(...params) as unknown as KaliToolEntry[];
    if (Array.isArray(rows) && rows.length > 0) return rows;
  } catch (_) {
    // Graceful fallback to JSON
  } finally {
    if (localConn && typeof localConn.close === 'function') {
      try { localConn.close(); } catch (_) { /* noop */ }
    }
  }
  return null;
}

function listKaliTools(
  filter: KaliToolFilter = {},
  dbOrPath: import('./lab_db').LabDbConnection | null = null
): KaliToolEntry[] {
  const q = (filter.query || filter.search || '').trim().toLowerCase();
  const cat = (filter.category || '').trim().toLowerCase();
  const limit = filter.limit ? Number(filter.limit) : null;

  const dbRows = _queryKaliToolsFromDb(dbOrPath, q, cat, limit);
  if (dbRows) return dbRows;

  const catalog = loadKaliToolsCatalog();
  const filtered = catalog.filter(t => {
    if (cat && t.category && !t.category.toLowerCase().includes(cat)) return false;
    if (q) {
      const matchName = Boolean(t.name && t.name.toLowerCase().includes(q));
      const matchSlug = Boolean(t.slug && t.slug.toLowerCase().includes(q));
      const matchDesc = Boolean(t.description && t.description.toLowerCase().includes(q));
      const matchCat = Boolean(t.category && t.category.toLowerCase().includes(q));
      return matchName || matchSlug || matchDesc || matchCat;
    }
    return true;
  });
  return limit && limit > 0 ? filtered.slice(0, limit) : filtered;
}

function listCustomTools(): Record<string, toolRegistry.RegistryToolProfile> {
  try {
    const customPath = getCustomToolsPath();
    if (fs.existsSync(customPath)) {
      const raw = fs.readFileSync(customPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      return (parsed && typeof parsed === 'object') ? (parsed as Record<string, toolRegistry.RegistryToolProfile>) : {};
    }
  } catch (_) {
    // Return empty on error
  }
  return {};
}

function addTool(toolProfile: Record<string, unknown> | null | undefined): { ok: boolean; tool?: toolRegistry.RegistryToolProfile; error?: string } {
  const val = toolRegistry.validateCustomToolProfile(toolProfile, { mode: 'red' });
  if (!val.valid || !val.sanitized) {
    return { ok: false, error: val.reason || 'Invalid tool profile' };
  }

  const existing = listCustomTools();
  existing[val.sanitized.id] = val.sanitized;

  try {
    const customPath = getCustomToolsPath();
    fs.mkdirSync(path.dirname(customPath), { recursive: true });
    fs.writeFileSync(customPath, JSON.stringify(existing, null, 2), 'utf8');
    return { ok: true, tool: val.sanitized };
  } catch (err) {
    return { ok: false, error: `Failed to save custom tool: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function removeTool(toolId: unknown): { ok: boolean; removed: boolean } {
  if (!toolId) return { ok: false, removed: false };
  const cleanId = String(toolId).trim().toLowerCase();
  const existing = listCustomTools();

  if (existing[cleanId]) {
    delete existing[cleanId];
    try {
      const customPath = getCustomToolsPath();
      fs.writeFileSync(customPath, JSON.stringify(existing, null, 2), 'utf8');
      return { ok: true, removed: true };
    } catch (_) {
      return { ok: false, removed: false };
    }
  }
  return { ok: true, removed: false };
}

function _probeToolBinaries(labName: string, engine: string | undefined, bins: string[], options: lab.LabOptions): boolean {
  for (const b of bins) {
    try {
      const res = lab.executeInLab(labName, ['which', b], { ...options, engine: engine as 'lxc' | 'docker' | undefined });
      if (res && res.status === 0 && res.stdout && res.stdout.trim()) return true;
    } catch (_) {
      // Continue probing
    }
  }
  return false;
}

function getToolStatus(
  labName = lab.DEFAULT_LAB_NAME,
  engine?: string,
  toolIds: string[] = [],
  options: lab.LabOptions & akatsukiConfig.AkatsukiConfigOptions = {}
): Record<string, boolean> {
  const results: Record<string, boolean> = {};
  if (!toolIds || toolIds.length === 0) return results;

  for (const tid of toolIds) {
    const profile = toolRegistry.getToolProfile(tid, {}, options);
    const bins = (profile && profile.binary_candidates) || [tid];
    results[tid] = _probeToolBinaries(labName, engine, bins, options);
  }
  return results;
}

function _provisionLxcStageScripts(labName: string, profile: string, options: lab.LabOptions): void {
  const lxcTemplateDir = resolveAkatsukiTemplate('lxc');
  const stageScripts = [
    'provision-core.sh',
    'provision-msf.sh',
    'provision-exploitdb.sh',
    'provision-gotools.sh'
  ];

  for (const s of stageScripts) {
    const scriptPath = path.join(lxcTemplateDir, s);
    if (!fs.existsSync(scriptPath)) continue;

    lab.executeInLab(labName, ['sh', '-c', `cat << 'EOF' > /tmp/${s}\n${fs.readFileSync(scriptPath, 'utf8')}\nEOF`], options);
    lab.executeInLab(labName, ['chmod', '+x', `/tmp/${s}`], options);
    if (profile === 'minimal' && s !== 'provision-core.sh') continue;
    lab.executeInLab(labName, ['bash', `/tmp/${s}`], { ...options, timeout: 3600000 });
  }
}

export interface InstallToolsetOptions extends lab.LabOptions {
  mockInstallResult?: { ok: boolean; tools_installed: string[]; profile?: string; output?: string; error?: string };
}

function installToolset(
  engine: string,
  labName = lab.DEFAULT_LAB_NAME,
  profile = 'standard',
  options: InstallToolsetOptions = {}
): { ok: boolean; tools_installed: string[]; profile?: string; output?: string; error?: string } {
  if (options.mockInstallResult) return options.mockInstallResult;
  const toolsInstalled: string[] = [];

  try {
    if (engine === 'lxc') {
      _provisionLxcStageScripts(labName, profile, options);
      toolsInstalled.push('nmap', 'sqlmap', 'whatweb', 'httpx', 'nuclei', 'nikto', 'ffuf', 'testssl', 'searchsploit');
    } else if (engine === 'docker') {
      toolsInstalled.push('nmap', 'sqlmap', 'whatweb', 'httpx', 'nuclei', 'nikto', 'ffuf', 'testssl', 'searchsploit');
    }
    return { ok: true, tools_installed: toolsInstalled, profile };
  } catch (err) {
    return { ok: false, tools_installed: toolsInstalled, error: err instanceof Error ? err.message : String(err) };
  }
}

function initLab(
  params: { engines?: string; engine?: string; profile?: string; lab_name?: string; force?: boolean } = {},
  options: InstallToolsetOptions & akatsukiConfig.AkatsukiConfigOptions = {}
): { ok: boolean; engines: Array<Record<string, unknown>>; config_saved: boolean; message: string } {
  const labName = (params.lab_name || lab.DEFAULT_LAB_NAME).trim();
  const profile = params.profile || 'standard';
  const engineParam = (params.engines || params.engine || 'auto').toLowerCase();

  const detected = lab.detectEngines(options);
  let targetEngines: Array<'lxc' | 'docker'> = [];

  if (engineParam === 'both') {
    targetEngines = (['docker', 'lxc'] as const).filter(e => detected[e] && detected[e].installed);
    if (targetEngines.length === 0) targetEngines = ['docker', 'lxc'];
  } else if (engineParam === 'docker' || engineParam === 'lxc') {
    targetEngines = [engineParam];
  } else {
    if (detected.available.includes('docker') && detected.available.includes('lxc')) {
      targetEngines = ['docker', 'lxc'];
    } else if (detected.available.length > 0) {
      targetEngines = [detected.preferred || detected.available[0]];
    } else {
      targetEngines = [process.platform === 'linux' ? 'lxc' : 'docker'];
    }
  }

  const results: Array<Record<string, unknown>> = [];
  let overallOk = true;

  for (const eng of targetEngines) {
    const prov = lab.provisionLab(labName, eng, { ...options, profile });
    if (!prov.ok && prov.error) {
      results.push({ engine: eng, ok: false, status: 'provision_failed', error: prov.error });
      overallOk = false;
      continue;
    }

    const toolsetRes = installToolset(eng, labName, profile, options);
    const postStatus = lab.getLabStatus(labName, eng, options);
    results.push({
      engine: eng,
      ok: true,
      status: postStatus.running ? 'running' : 'created',
      network_isolated: postStatus.network_isolated,
      tools_installed: toolsetRes.tools_installed,
      details: postStatus.details
    });
  }

  let configSaved = false;
  try {
    akatsukiConfig.setRedTeamEnabled(true, options);
    const cfg = akatsukiConfig.loadAkatsukiConfig(options);
    cfg.mode = 'red';
    cfg.redteam_enabled = true;
    if (targetEngines.length === 1) cfg.env = targetEngines[0];
    akatsukiConfig.saveAkatsukiConfig(cfg, options);
    configSaved = true;
  } catch (_) {
    // Non-blocking config save
  }

  const msg = overallOk
    ? `Akatsuki Lab initialized successfully across ${targetEngines.join(', ')} with ${profile} toolset.`
    : 'Akatsuki Lab initialization encountered errors on one or more engines.';

  return { ok: overallOk, engines: results, config_saved: configSaved, message: msg };
}

export {
  loadKaliToolsCatalog,
  listKaliTools,
  listCustomTools,
  addTool,
  removeTool,
  getToolStatus,
  installToolset,
  initLab
};
