'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseYaml } from '@konoha/primitives';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

export interface DiscoveredModel {
  id: string;
  model_name: string;
  bridge: string;
  owned_by: string;
  source: string;
  imageOutput?: boolean;
  isDefault?: boolean;
  kind?: string;
  capabilities?: unknown;
  [key: string]: unknown;
}

const AGY_SUCCESS_CACHE_TTL_MS = 5 * 60 * 1000;
const AGY_FAILURE_CACHE_TTL_MS = 60 * 1000;
const antigravityModelCache = new Map<string, { entries: Array<{ id: string; model_name: string }>; expiresAt: number }>();
const extraAntigravityResetters = new Set<() => void>();

function _registerAntigravityExtraReset(fn: () => void): void {
  extraAntigravityResetters.add(fn);
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function _addDiscoveredModel(discovered: DiscoveredModel[], seenIds: Set<string>, item: {
  id?: unknown;
  model_name?: unknown;
  bridge: string;
  owned_by: string;
  source: string;
  imageOutput?: boolean;
  isDefault?: boolean;
  kind?: string;
  capabilities?: unknown;
}): void {
  const id = typeof item.id === 'string' ? item.id : '';
  if (id && !seenIds.has(id)) {
    seenIds.add(id);
    const entry: DiscoveredModel = {
      id,
      model_name: typeof item.model_name === 'string' && item.model_name ? item.model_name : id,
      bridge: item.bridge,
      owned_by: item.owned_by,
      source: item.source
    };
    if (item.imageOutput === true) entry.imageOutput = true;
    if (item.isDefault === true) entry.isDefault = true;
    if (typeof item.kind === 'string' && item.kind) entry.kind = item.kind;
    if (item.capabilities !== undefined) entry.capabilities = item.capabilities;
    discovered.push(entry);
  }
}

const OMP_SKIPPED_ROLE_KEYS = new Set(['speech', 'dictation', 'web', 'image']);
const CLAUDE_ALIAS_ENV_MAP: Record<string, string> = {
  opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  fable: 'ANTHROPIC_DEFAULT_FABLE_MODEL'
};

function _readYamlObject(filePath: string): Record<string, unknown> | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = parseYaml(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch (err) {
    process.stderr.write(`[common] yaml model discovery skipped for ${filePath}: ${errMessage(err)}\n`);
    return null;
  }
}

function _parseOmpRowModels(
  row: Record<string, unknown>,
  discovered: DiscoveredModel[],
  seenIds: Set<string>,
  configuredProviders: Set<string> | null
): void {
  if (typeof row.models !== 'string' || !row.models) return;
  try {
    const list: unknown = JSON.parse(row.models);
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const m = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      if (!m) continue;
      const provider = typeof m.provider === 'string' && m.provider ? m.provider : 'omp';
      if (configuredProviders && !configuredProviders.has(provider) && provider !== 'omp') continue;
      _addDiscoveredModel(discovered, seenIds, {
        id: m.id,
        model_name: m.name || m.id,
        bridge: provider,
        owned_by: provider,
        source: 'client:omp',
        imageOutput: m.imageOutput === true,
        kind: typeof m.kind === 'string' ? m.kind : undefined,
        capabilities: m.capabilities
      });
    }
  } catch (_) { /* ignore */ }
}

function _collectOmpProviderModels(
  discovered: DiscoveredModel[],
  seenIds: Set<string>,
  providers: Record<string, unknown> | null
): { configuredProviders: Set<string>; hasExplicitConfig: boolean } {
  const configuredProviders = new Set<string>();
  let hasExplicitConfig = false;
  if (!providers) return { configuredProviders, hasExplicitConfig };
  for (const [provId, rawProv] of Object.entries(providers)) {
    if (!rawProv || typeof rawProv !== 'object') continue;
    hasExplicitConfig = true;
    configuredProviders.add(provId);
    const provModels = (rawProv as { models?: unknown }).models;
    if (!Array.isArray(provModels)) continue;
    for (const item of provModels) {
      const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
      const id = typeof item === 'string' ? item : obj?.id;
      _addDiscoveredModel(discovered, seenIds, {
        id,
        model_name: (obj && obj.name) || id,
        bridge: provId,
        owned_by: provId,
        source: 'client:omp'
      });
    }
  }
  return { configuredProviders, hasExplicitConfig };
}

function _discoverOmpConfiguredFiles(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): {
  configuredProviders: Set<string>;
  hasExplicitConfig: boolean;
} {
  const modelsYml = _readYamlObject(path.join(home, '.omp', 'agent', 'models.yml'));
  const providers = modelsYml && typeof modelsYml.providers === 'object' ? (modelsYml.providers as Record<string, unknown>) : null;
  const { configuredProviders, hasExplicitConfig: hasProviderCfg } = _collectOmpProviderModels(discovered, seenIds, providers);
  let hasExplicitConfig = hasProviderCfg;
  const configYml = _readYamlObject(path.join(home, '.omp', 'agent', 'config.yml'));
  const roles = configYml && typeof configYml.modelRoles === 'object' ? (configYml.modelRoles as Record<string, unknown>) : null;
  if (!roles) return { configuredProviders, hasExplicitConfig };
  for (const [role, rawVal] of Object.entries(roles)) {
    if (OMP_SKIPPED_ROLE_KEYS.has(role.toLowerCase()) || typeof rawVal !== 'string') continue;
    const trimmed = rawVal.trim().replace(/:(auto|minimal|low|medium|high|xhigh|off)$/i, '');
    if (!trimmed) continue;
    hasExplicitConfig = true;
    const isRouter = /^9router\//i.test(trimmed);
    const id = isRouter ? trimmed.replace(/^9router\//i, '') : trimmed;
    _addDiscoveredModel(discovered, seenIds, {
      id,
      model_name: id,
      bridge: isRouter ? '9router' : 'omp',
      owned_by: isRouter ? '9router' : 'omp',
      source: 'client:omp'
    });
  }
  return { configuredProviders, hasExplicitConfig };
}

function _discoverOmpModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const { configuredProviders, hasExplicitConfig } = _discoverOmpConfiguredFiles(discovered, seenIds, home);
  const ompDbPath = path.join(home, '.omp', 'agent', 'models.db');
  if (!fs.existsSync(ompDbPath)) return;
  const providerFilter = hasExplicitConfig && configuredProviders.size > 0 ? configuredProviders : null;
  const DatabaseCtor = (require('@konoha/kernel') as { SqliteDatabase: new (p: string, opts?: { readonly?: boolean; fileMustExist?: boolean }) => Database }).SqliteDatabase;
  const ompConn = new DatabaseCtor(ompDbPath, { readonly: true, fileMustExist: true });
  try {
    const rows = ompConn.prepare('SELECT models FROM model_cache').all();
    for (const row of rows) _parseOmpRowModels(row, discovered, seenIds, providerFilter);
  } finally {
    ompConn.close();
  }
}

function _collectClaudeListModels(
  list: unknown,
  pushId: (rawId: unknown, name?: unknown) => void
): void {
  if (!Array.isArray(list)) return;
  for (const m of list) {
    const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
    pushId(typeof m === 'string' ? m : obj?.id, obj?.name);
  }
}

function _discoverClaudeSettingsFile(
  claudeSettingsPath: string,
  pushId: (rawId: unknown, name?: unknown) => void
): void {
  if (!fs.existsSync(claudeSettingsPath)) return;
  try {
    const settings = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8')) as {
      model?: unknown;
      models?: unknown;
      customModels?: unknown;
      env?: Record<string, unknown>;
    } | null;
    const env = settings?.env && typeof settings.env === 'object' ? settings.env : {};
    for (const envKey of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL']) {
      pushId(env[envKey]);
    }
    if (typeof settings?.model === 'string') {
      const mappedKey = CLAUDE_ALIAS_ENV_MAP[settings.model.trim().toLowerCase()];
      if (!mappedKey || !env[mappedKey]) pushId(settings.model);
    }
    _collectClaudeListModels(settings?.models, pushId);
    _collectClaudeListModels(settings?.customModels, pushId);
  } catch (err) {
    process.stderr.write(`[common] model discovery skipped for ${claudeSettingsPath}: ${errMessage(err)}\n`);
  }
}

function _discoverClaudeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const meta = { bridge: 'claude', owned_by: 'claude', source: 'client:claudecode' };
  const pushId = (rawId: unknown, name?: unknown): void => {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id) return;
    _addDiscoveredModel(discovered, seenIds, { id, model_name: typeof name === 'string' && name ? name : id, ...meta });
  };
  _discoverClaudeSettingsFile(path.join(home, '.claude', 'settings.json'), pushId);
  const claudeJsonPath = path.join(home, '.claude.json');
  if (!fs.existsSync(claudeJsonPath)) return;
  try {
    const data = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')) as { model?: unknown; models?: unknown; customModels?: unknown } | null;
    if (typeof data?.model === 'string') pushId(data.model);
    _collectClaudeListModels(data?.models || data?.customModels, pushId);
  } catch (err) {
    process.stderr.write(`[common] model discovery skipped for ${claudeJsonPath}: ${errMessage(err)}\n`);
  }
}

function _discoverOpenCodeArrayModels(discovered: DiscoveredModel[], seenIds: Set<string>, models: unknown[]): void {
  for (const m of models) {
    const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
    const id = typeof m === 'string' ? m : obj?.id;
    _addDiscoveredModel(discovered, seenIds, {
      id,
      model_name: obj && obj.name ? obj.name : id,
      bridge: 'opencode',
      owned_by: 'opencode',
      source: 'client:opencode',
      imageOutput: obj?.imageOutput === true,
      kind: typeof obj?.kind === 'string' ? obj.kind : undefined,
      capabilities: obj?.capabilities
    });
  }
}

function _discoverOpenCodeProviderModels(
  discovered: DiscoveredModel[],
  seenIds: Set<string>,
  providerMap: Record<string, { models?: Record<string, Record<string, unknown>> }>
): void {
  for (const [provId, prov] of Object.entries(providerMap)) {
    const provModels = prov && typeof prov === 'object' ? prov.models : null;
    if (!provModels || typeof provModels !== 'object') continue;
    for (const [modelId, meta] of Object.entries(provModels)) {
      const obj = meta && typeof meta === 'object' ? meta : null;
      _addDiscoveredModel(discovered, seenIds, {
        id: `${provId}/${modelId}`,
        model_name: obj && typeof obj.name === 'string' && obj.name ? obj.name : modelId,
        bridge: provId,
        owned_by: provId,
        source: 'client:opencode',
        imageOutput: obj?.imageOutput === true,
        kind: typeof obj?.kind === 'string' ? obj.kind : undefined,
        capabilities: obj?.capabilities || obj?.modalities
      });
    }
  }
}

function _discoverOpenCodeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const opencodePath = path.join(home, '.config', 'opencode', 'opencode.json');
  if (!fs.existsSync(opencodePath)) return;
  try {
    const data = JSON.parse(fs.readFileSync(opencodePath, 'utf8')) as {
      model?: unknown;
      small_model?: unknown;
      agent?: Record<string, { model?: unknown }>;
      models?: unknown;
      provider?: Record<string, { models?: Record<string, Record<string, unknown>> }>;
    } | null;
    const topModels: unknown[] = [data?.model, data?.small_model];
    if (data?.agent && typeof data.agent === 'object') {
      for (const agentCfg of Object.values(data.agent)) {
        if (agentCfg && typeof agentCfg.model === 'string') topModels.push(agentCfg.model);
      }
    }
    if (Array.isArray(data?.models)) topModels.push(...data.models);
    _discoverOpenCodeArrayModels(discovered, seenIds, topModels.filter(Boolean));
    if (data?.provider && typeof data.provider === 'object') {
      _discoverOpenCodeProviderModels(discovered, seenIds, data.provider);
    }
  } catch (err) {
    process.stderr.write(`[common] model discovery skipped for ${opencodePath}: ${errMessage(err)}\n`);
  }
}

function _collectPathModels(
  discovered: DiscoveredModel[],
  seenIds: Set<string>,
  paths: readonly string[],
  fields: readonly string[],
  meta: { bridge: string; owned_by: string; source: string }
): void {
  for (const candidate of paths) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Record<string, unknown>;
      const extra = Array.isArray(data.models) ? data.models : [];
      const models = [...fields.map((field) => data[field]), ...extra].filter(Boolean);
      for (const m of models) {
        const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
        const id = typeof m === 'string' ? m : obj?.id;
        _addDiscoveredModel(discovered, seenIds, {
          id,
          model_name: obj && obj.name ? obj.name : id,
          bridge: meta.bridge,
          owned_by: meta.owned_by,
          source: meta.source
        });
      }
    } catch (err) {
      process.stderr.write(`[common] model discovery skipped for ${candidate}: ${errMessage(err)}\n`);
    }
  }
}

function _discoverCursorModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const winAppData = process.env.APPDATA ? [path.join(process.env.APPDATA, 'Cursor', 'User', 'settings.json')] : [];
  const meta = { bridge: 'cursor', owned_by: 'cursor', source: 'client:cursor' };
  const candidatePaths = [
    path.join(home, '.cursor', 'cli-config.json'),
    path.join(home, '.cursor', 'agent-cli-state.json'),
    path.join(home, '.cursor', 'argv.json'),
    path.join(home, '.cursor', 'mcp.json'),
    path.join(home, '.config', 'Cursor', 'User', 'settings.json'),
    path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'settings.json'),
    ...winAppData,
    path.join(home, 'AppData', 'Roaming', 'Cursor', 'User', 'settings.json')
  ];
  _collectPathModels(discovered, seenIds, candidatePaths, ['cursor.general.model', 'cursor.chat.defaultModel', 'model'], meta);
  const cliCfg = path.join(home, '.cursor', 'cli-config.json');
  if (!fs.existsSync(cliCfg)) return;
  try {
    const data = JSON.parse(fs.readFileSync(cliCfg, 'utf8')) as {
      model?: { modelId?: unknown; displayModelId?: unknown; displayName?: unknown } | string;
      modelParameters?: Record<string, unknown>;
    } | null;
    if (data?.model && typeof data.model === 'object') {
      const id = data.model.modelId ?? data.model.displayModelId;
      _addDiscoveredModel(discovered, seenIds, { id, model_name: data.model.displayName ?? id, isDefault: true, ...meta });
    }
    if (data?.modelParameters && typeof data.modelParameters === 'object') {
      for (const paramId of Object.keys(data.modelParameters)) {
        if (!paramId || paramId.toLowerCase() === 'default') continue;
        _addDiscoveredModel(discovered, seenIds, { id: paramId, model_name: paramId, ...meta });
      }
    }
  } catch (err) {
    process.stderr.write(`[common] cursor cli-config discovery skipped for ${cliCfg}: ${errMessage(err)}\n`);
  }
}

function _normalizeAntigravitySlug(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[()]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function _resolveAgyBinary(home: string): string | null {
  if (process.env.KONOHA_AGY_BIN !== undefined) {
    const explicit = process.env.KONOHA_AGY_BIN.trim();
    return explicit && fs.existsSync(explicit) ? explicit : null;
  }
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidateDirs = [...pathDirs, path.join(home, '.local', 'bin'), path.join(home, '.gemini', 'bin')];
  const binNames = process.platform === 'win32' ? ['agy.cmd', 'agy.exe', 'agy'] : ['agy'];
  for (const dir of candidateDirs) {
    for (const binName of binNames) {
      const fullPath = path.join(dir, binName);
      if (fs.existsSync(fullPath)) return fullPath;
    }
  }
  return null;
}

function _parseAgyModelsOutput(stdout: string): Array<{ id: string; model_name: string }> {
  const parsed: Array<{ id: string; model_name: string }> = [];
  const seen = new Set<string>();
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const tabIdx = rawLine.indexOf('\t');
    if (tabIdx <= 0) continue;
    const slug = rawLine.slice(0, tabIdx).trim();
    const label = rawLine.slice(tabIdx + 1).trim() || slug;
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    parsed.push({ id: slug, model_name: label });
  }
  return parsed;
}

function _readConfiguredAntigravityDefault(home: string): string {
  const candidates = [
    path.join(home, '.gemini', 'antigravity-cli', 'settings.json'),
    path.join(home, '.gemini', 'antigravity', 'config.json'),
    path.join(home, '.gemini', 'settings.json')
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Record<string, unknown>;
      const raw = data.model ?? data.defaultModel;
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
    } catch { /* ignore unreadable config when resolving default label */ }
  }
  return '';
}

function _resolveAgyModelsSpawnSpec(
  agyBin: string,
  platform: NodeJS.Platform = process.platform,
  comSpec: string = process.env.ComSpec || 'cmd.exe'
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(agyBin)) {
    const cleanBin = agyBin.replace(/[\r\n"]+/g, '');
    return {
      command: comSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${cleanBin}" models`],
      windowsVerbatimArguments: true
    };
  }
  return { command: agyBin, args: ['models'] };
}

function _queryAntigravityCatalog(agyBin: string, cacheKey: string): Array<{ id: string; model_name: string }> {
  const now = Date.now();
  const ttlOverride = process.env.KONOHA_AGY_CACHE_TTL_MS !== undefined ? Number(process.env.KONOHA_AGY_CACHE_TTL_MS) : undefined;
  const cached = antigravityModelCache.get(cacheKey);
  if (cached && now < cached.expiresAt && ttlOverride !== 0) {
    return cached.entries;
  }
  try {
    const spawnSpec = _resolveAgyModelsSpawnSpec(agyBin);
    const agyEnv: NodeJS.ProcessEnv = { ...process.env, BROWSER: '/bin/false' };
    delete agyEnv.DISPLAY;
    delete agyEnv.WAYLAND_DISPLAY;
    const stdout = execFileSync(spawnSpec.command, spawnSpec.args, {
      encoding: 'utf8',
      timeout: 3000,
      env: agyEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(spawnSpec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})
    });
    const entries = _parseAgyModelsOutput(stdout);
    const ttl = entries.length > 0 ? AGY_SUCCESS_CACHE_TTL_MS : AGY_FAILURE_CACHE_TTL_MS;
    antigravityModelCache.set(cacheKey, { entries, expiresAt: now + ttl });
    return entries;
  } catch {
    antigravityModelCache.set(cacheKey, { entries: [], expiresAt: now + AGY_FAILURE_CACHE_TTL_MS });
    return [];
  }
}

function _discoverAntigravityModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const agyBin = _resolveAgyBinary(home);
  if (!agyBin) return;
  const cacheKey = `${agyBin}|${home}`;
  const catalog = _queryAntigravityCatalog(agyBin, cacheKey);
  if (catalog.length === 0) return;

  const configuredDefault = _readConfiguredAntigravityDefault(home);
  const configuredSlug = _normalizeAntigravitySlug(configuredDefault);
  const matchesDefault = (item: { id: string; model_name: string }): boolean =>
    Boolean(configuredDefault) && (
      item.id === configuredDefault ||
      item.model_name === configuredDefault ||
      (Boolean(configuredSlug) && item.id === configuredSlug)
    );

  const ordered = [
    ...catalog.filter(matchesDefault),
    ...catalog.filter((item) => !matchesDefault(item))
  ];
  for (const item of ordered) {
    _addDiscoveredModel(discovered, seenIds, {
      id: item.id,
      model_name: item.model_name,
      bridge: 'antigravity',
      owned_by: 'antigravity',
      source: 'client:antigravity',
      isDefault: matchesDefault(item)
    });
  }
}

function _discoverCodexModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const tomlPath = path.join(home, '.codex', 'config.toml');
  if (!fs.existsSync(tomlPath)) return;
  try {
    const text = fs.readFileSync(tomlPath, 'utf8');
    for (const match of text.matchAll(/^\s*model\s*=\s*["']([^"']+)["']/gm)) {
      if (!match[1]) continue;
      _addDiscoveredModel(discovered, seenIds, {
        id: match[1],
        model_name: match[1],
        bridge: 'codex',
        owned_by: 'codex',
        source: 'client:codex'
      });
    }
  } catch { /* intentional best-effort fallback */ }
}

function _discoverCommandCodeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.commandcode', 'config.json'),
      path.join(home, '.commandcode', 'settings.json')
    ],
    ['model'],
    { bridge: 'commandcode', owned_by: 'commandcode', source: 'client:command-code' }
  );
}

function _collectPiProviderModels(
  discovered: DiscoveredModel[],
  seenIds: Set<string>,
  providers: Record<string, { models?: unknown }>
): void {
  for (const [provId, prov] of Object.entries(providers)) {
    const provModels = prov && typeof prov === 'object' ? prov.models : null;
    if (!provModels || typeof provModels !== 'object') continue;
    const entries = Array.isArray(provModels)
      ? provModels
      : Object.entries(provModels).map(([k, v]) => ({ ...(v as Record<string, unknown>), id: (v as Record<string, unknown>)?.id || k }));
    for (const raw of entries) {
      const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
      const rawId = typeof raw === 'string' ? raw : obj?.id;
      const id = typeof rawId === 'string' && rawId ? (rawId.includes('/') ? rawId : `${provId}/${rawId}`) : '';
      _addDiscoveredModel(discovered, seenIds, {
        id,
        model_name: (obj && obj.name) || id,
        bridge: 'pi',
        owned_by: 'pi',
        source: 'client:pi'
      });
    }
  }
}

function _discoverPiModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const piPaths = [
    path.join(home, '.pi', 'agent', 'settings.json'),
    path.join(home, '.pi', 'agent', 'models.json')
  ];
  _collectPathModels(discovered, seenIds, piPaths, ['defaultModel', 'model'], {
    bridge: 'pi',
    owned_by: 'pi',
    source: 'client:pi'
  });
  for (const candidate of piPaths) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
        modelThinkingLevels?: Record<string, unknown>;
        providers?: Record<string, { models?: unknown }>;
      } | null;
      for (const modelId of Object.keys(data?.modelThinkingLevels || {})) {
        _addDiscoveredModel(discovered, seenIds, { id: modelId, model_name: modelId, bridge: 'pi', owned_by: 'pi', source: 'client:pi' });
      }
      if (data?.providers && typeof data.providers === 'object') {
        _collectPiProviderModels(discovered, seenIds, data.providers);
      }
    } catch (err) {
      process.stderr.write(`[common] pi model discovery skipped for ${candidate}: ${errMessage(err)}\n`);
    }
  }
}

function _readAgentModelsFromDb(): Array<{ model?: string }> {
  const { getConnection } = require('./db') as typeof import('./db');
  const conn = getConnection();
  try {
    return conn.prepare("SELECT DISTINCT model FROM agents WHERE model IS NOT NULL AND model != ''").all() as Array<{ model?: string }>;
  } finally {
    conn.close();
  }
}

function _discoverKonohaAgentModels(discovered: DiscoveredModel[], seenIds: Set<string>): void {
  let rows: Array<{ model?: string }>;
  try {
    rows = _readAgentModelsFromDb();
  } catch (err) {
    process.stderr.write(`[common] konoha agent model discovery skipped: ${errMessage(err)}\n`);
    return;
  }
  for (const r of rows) {
    if (!r.model) continue;
    _addDiscoveredModel(discovered, seenIds, {
      id: r.model,
      model_name: r.model,
      bridge: 'konoha-agent',
      owned_by: 'konoha',
      source: 'client:konoha-agents'
    });
  }
}

/** Discover configured model identifiers across local client coding agents and konoha.db. */
function discoverClientModels(homeDir?: string): DiscoveredModel[] {
  const discovered: DiscoveredModel[] = [];
  const seenIds = new Set<string>();
  const home = homeDir || os.homedir();
  const { swallow } = require('@konoha/kernel') as { swallow: (err: unknown, site: string) => void };

  const runStep = (site: string, fn: () => void): void => {
    try { fn(); } catch (err) { swallow(err, `client_model_discovery:${site}`); }
  };
  runStep('claude', () => _discoverClaudeModels(discovered, seenIds, home));
  runStep('cursor', () => _discoverCursorModels(discovered, seenIds, home));
  runStep('antigravity', () => _discoverAntigravityModels(discovered, seenIds, home));
  runStep('codex', () => _discoverCodexModels(discovered, seenIds, home));
  runStep('opencode', () => _discoverOpenCodeModels(discovered, seenIds, home));
  runStep('commandcode', () => _discoverCommandCodeModels(discovered, seenIds, home));
  runStep('pi', () => _discoverPiModels(discovered, seenIds, home));
  runStep('omp', () => _discoverOmpModels(discovered, seenIds, home));
  runStep('konoha_agents', () => _discoverKonohaAgentModels(discovered, seenIds));

  return discovered;
}

function _resetAntigravityModelCacheForTest(): void {
  antigravityModelCache.clear();
  for (const fn of extraAntigravityResetters) {
    try { fn(); } catch { /* best-effort test cache reset */ }
  }
}

export { discoverClientModels, _resetAntigravityModelCacheForTest, _registerAntigravityExtraReset, _resolveAgyModelsSpawnSpec };
