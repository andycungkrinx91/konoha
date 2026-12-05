'use strict';

/**
 * Model Router for Generative 3D Asset Subsystem.
 * Resolves Client Coding Agent credentials, active model roles, and chat endpoints
 * at runtime from environment variables and on-disk client configuration files.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as nineRouter from '../../nine_router';
import dbMod = require('../../db');
import * as yamlUtils from '@konoha/primitives';
import * as kernel from '@konoha/kernel';
import * as chatTransport from './model_router_chat';

const { is9RouterInstalled, discover9RouterModels, get9RouterStatus, DEFAULT_9ROUTER_PORT, DEFAULT_9ROUTER_HOST } = nineRouter;
const { getConnection } = dbMod;
const { parseYaml } = yamlUtils;
const { getConfigValue, decryptSecret } = kernel;
const {
  sendChatMessage,
  createTargetFailoverState,
  extractModelProviderPrefix,
  shouldSkipTarget,
  recordTargetFailure,
  isMultimodalRejectionError
} = chatTransport;

export type ChatTarget = chatTransport.ChatTargetLike;
export type ChatProgressPayload = chatTransport.ChatProgressPayload;
export type SendChatMessageArgs = chatTransport.SendChatMessageArgs;

export interface DiscoveredClientModel {
  id: string;
  model_name?: string;
  raw_id?: string;
  bridge?: string;
  owned_by?: string;
  source?: string;
  capabilities?: unknown;
  context_length?: unknown;
  group?: string;
  [key: string]: unknown;
}

export interface ProviderCredentialEntry {
  baseUrl?: string;
  apiKey?: string;
  models?: string[];
  source?: string;
}

export interface ClientProviderCredentials {
  providers: Record<string, ProviderCredentialEntry>;
  preferredModels: string[];
  imageModelIds: Set<string>;
  claudeVia9Router?: boolean;
}

export interface RouterSqliteConn {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => Record<string, unknown> | undefined;
    all: (...args: unknown[]) => Record<string, unknown>[];
  };
  close?: () => void;
}

export interface RouterOptions {
  model?: string | null;
  conn?: RouterSqliteConn;
  homeDir?: string;
  refresh?: boolean;
  endpoint_url?: string;
  api_key?: string;
  routing?: string | null;
  critique?: string | null;
  catalogModels?: unknown[];
  pathEnv?: string;
  preferAcp?: boolean;
  clientAgentRunner?: chatTransport.ClientAgentRunner;
  [key: string]: unknown;
}

function loadCommonControllers(): { discoverClientModels: (homeDir?: string) => DiscoveredClientModel[] } {
  for (const rel of ['../../../src/client_model_discovery', '../../client_model_discovery']) {
    const abs = path.resolve(__dirname, rel);
    if (fs.existsSync(abs) || fs.existsSync(`${abs}.js`)) {
      return require(abs) as { discoverClientModels: (homeDir?: string) => DiscoveredClientModel[] };
    }
  }
  return require('../../client_model_discovery') as { discoverClientModels: (homeDir?: string) => DiscoveredClientModel[] };
}

const REQUESTED_9ROUTER_HOSTS = new RegExp(`(?:9router|:${getConfigValue('nine_router_port')})`, 'i');
const PROVIDER_PREFIX = /^(?:9router[/-])+/i;
const EFFORT_SUFFIX = /:(?:none|off|minimal|low|medium|high|max|auto|xhigh|thinking)$/i;
const IMAGE_MODEL_ID_PATTERN =
  /(?:image-preview|dall-e|imagen|gpt-image|midjourney|comfyui|stable-diffusion|grok-imagine|(?:^|[^a-z0-9])(?:flux|sdxl)(?:$|[^a-z0-9]|\d)|[-_/]image(?:$|[-_/](?:preview|mini|latest|gen|generation|\d+)))/i;

function isImageGenerationModel(modelOrId: unknown): boolean {
  if (!modelOrId) return false;
  if (typeof modelOrId === 'string') {
    return IMAGE_MODEL_ID_PATTERN.test(modelOrId.trim());
  }
  if (typeof modelOrId !== 'object') return false;
  const obj = modelOrId as Record<string, unknown>;
  if (obj.imageOutput === true || obj.image_output === true) return true;
  const kind = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : '';
  if (kind === 'image' || kind === 'image-generation' || kind === 'image_generation') return true;
  const hasImageOnlyOutput = (raw: unknown): boolean => {
    if (!raw || typeof raw !== 'object') return false;
    const cap = raw as Record<string, unknown>;
    if (cap.imageOutput === true || cap.image_output === true) return true;
    const out = Array.isArray(cap.output)
      ? cap.output
      : (Array.isArray(cap.output_modalities) ? cap.output_modalities : null);
    if (out && out.length > 0) {
      const lower = out.map((x) => String(x).toLowerCase());
      if (lower.includes('image') && !lower.includes('text')) return true;
    }
    return false;
  };
  if (hasImageOnlyOutput(obj.capabilities) || hasImageOnlyOutput(obj.modalities)) return true;
  for (const field of [obj.id, obj.model_name, obj.raw_id]) {
    if (typeof field === 'string' && IMAGE_MODEL_ID_PATTERN.test(field.trim())) return true;
  }
  return false;
}

function resolve9RouterBaseUrl(): string {
  const configuredUrl = process.env.KONOHA_9ROUTER_URL || getConfigValue('nine_router_url');
  if (configuredUrl) return String(configuredUrl).replace(/\/+$/, '');
  const clientCfg = readClientProviderCredentials();
  const configured = clientCfg.providers['9router'];
  if (configured && configured.baseUrl) return configured.baseUrl.replace(/\/+$/, '');
  const port = process.env.KONOHA_9ROUTER_PORT || DEFAULT_9ROUTER_PORT;
  return `http://${DEFAULT_9ROUTER_HOST}:${port}/v1`;
}

function readJsonIfPresent(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch (_) {
    return null;
  }
}

function readYamlIfPresent(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = parseYaml(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch (_) {
    return null;
  }
}

function normalizeModelId(rawId: unknown): string {
  if (!rawId || typeof rawId !== 'string') return '';
  return rawId.trim().replace(PROVIDER_PREFIX, '').replace(EFFORT_SUFFIX, '').trim();
}

function stripVsuffix(modelId: unknown): string {
  return String(modelId || '')
    .replace(/-v\d+$/i, '')
    .trim();
}

function collectClientRoles(ompConfig: Record<string, unknown> | null): string[] {
  const roles = (ompConfig && typeof ompConfig.modelRoles === 'object' ? ompConfig.modelRoles : {}) as Record<string, unknown>;
  const priority = ['default', 'task', 'vision', 'slow', 'plan', 'advisor', 'smol', 'tiny', 'memory', 'commit', 'judge'];
  const ordered = priority.filter((k) => roles[k]).map((k) => roles[k]);
  return ordered
    .filter((v): v is string => typeof v === 'string' && /^9router[/-]/i.test(v))
    .map((v) => normalizeModelId(v))
    .filter(Boolean);
}

function readClaudeSettings(homeDir: string, providers: Record<string, ProviderCredentialEntry>, preferredModels: string[]): boolean {
  const settings = readJsonIfPresent(path.join(homeDir, '.claude', 'settings.json'));
  const env = ((settings && settings.env) || {}) as Record<string, string | undefined>;
  const baseUrl = env.ANTHROPIC_BASE_URL || '';
  const token = env.ANTHROPIC_AUTH_TOKEN || '';
  const modelKeys = ['ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL'];
  for (const key of modelKeys) {
    const value = normalizeModelId(env[key]);
    if (value) preferredModels.push(value);
  }
  let claudeVia9Router = false;
  if (baseUrl && token) {
    if (REQUESTED_9ROUTER_HOSTS.test(baseUrl)) {
      claudeVia9Router = true;
      if (!providers['9router']) providers['9router'] = { baseUrl, apiKey: token, source: 'claude-settings' };
    } else if (token.startsWith('sk-ant')) {
      providers.anthropic = { baseUrl, apiKey: token, source: 'claude-settings' };
    }
  }
  return claudeVia9Router;
}

function readOpencodeConfig(
  homeDir: string,
  providers: Record<string, ProviderCredentialEntry>,
  imageModelIds: Set<string>
): void {
  const cfg = readJsonIfPresent(path.join(homeDir, '.config', 'opencode', 'opencode.json'));
  const declared = cfg && cfg.provider;
  if (!declared || typeof declared !== 'object') return;
  for (const [id, rawEntry] of Object.entries(declared as Record<string, unknown>)) {
    const entry = (rawEntry || {}) as { options?: Record<string, string>; models?: Record<string, unknown> };
    const options = entry.options || {};
    const models = entry.models || {};
    const baseUrl = options.baseURL || options.baseUrl || '';
    if (!baseUrl) continue;
    const textModels: string[] = [];
    for (const [modelKey, rawMeta] of Object.entries(models)) {
      const fullId = `${id}/${modelKey}`;
      const metaObj = rawMeta && typeof rawMeta === 'object' ? (rawMeta as Record<string, unknown>) : {};
      if (isImageGenerationModel({ ...metaObj, id: fullId, model_name: modelKey })) {
        const normFull = normalizeModelId(fullId);
        const normKey = normalizeModelId(modelKey);
        if (normFull) imageModelIds.add(normFull);
        if (normKey) imageModelIds.add(normKey);
        continue;
      }
      textModels.push(fullId);
    }
    providers[id] = {
      baseUrl,
      apiKey: options.apiKey || options.api_key || '',
      models: textModels,
      source: 'opencode'
    };
  }
}

function readClientProviderCredentials(homeDir = os.homedir()): ClientProviderCredentials {
  const providers: Record<string, ProviderCredentialEntry> = {};
  const preferredModels: string[] = [];
  const imageModelIds = new Set<string>();

  const configured3d = process.env.KONOHA_3D_MODEL || getConfigValue('three_d_model');
  if (configured3d) {
    const norm = normalizeModelId(configured3d);
    if (norm && !isImageGenerationModel(norm)) preferredModels.push(norm);
  }

  if (process.env.KONOHA_9ROUTER_API_KEY || process.env.KONOHA_9ROUTER_URL) {
    providers['9router'] = {
      baseUrl: String(process.env.KONOHA_9ROUTER_URL || getConfigValue('nine_router_url') || `http://${DEFAULT_9ROUTER_HOST}:${process.env.KONOHA_9ROUTER_PORT || DEFAULT_9ROUTER_PORT}/v1`),
      apiKey: String(process.env.KONOHA_9ROUTER_API_KEY || getConfigValue('nine_router_api_key') || ''),
      source: 'env'
    };
  }
  if (process.env.OPENAI_API_KEY) {
    providers.openai = {
      baseUrl: String(process.env.OPENAI_BASE_URL || getConfigValue('openai_base_url') || ''),
      apiKey: process.env.OPENAI_API_KEY,
      source: 'env'
    };
  }
  if (process.env.ANTHROPIC_API_KEY) {
    providers.anthropic = {
      baseUrl: String(process.env.ANTHROPIC_BASE_URL || getConfigValue('anthropic_base_url') || ''),
      apiKey: process.env.ANTHROPIC_API_KEY,
      source: 'env'
    };
  }

  const ompModels = readYamlIfPresent(path.join(homeDir, '.omp', 'agent', 'models.yml'));
  const ompProviders = ompModels && typeof ompModels.providers === 'object' ? (ompModels.providers as Record<string, ProviderCredentialEntry>) : null;
  const ompProvider = ompProviders && ompProviders['9router'];
  if (ompProvider) {
    providers['9router'] = {
      baseUrl: ompProvider.baseUrl || providers['9router']?.baseUrl,
      apiKey: ompProvider.apiKey || providers['9router']?.apiKey || '',
      source: 'omp-models-yml'
    };
  }

  const ompConfig = readYamlIfPresent(path.join(homeDir, '.omp', 'agent', 'config.yml'));
  preferredModels.push(...collectClientRoles(ompConfig));

  const claudeVia9Router = readClaudeSettings(homeDir, providers, preferredModels);
  readOpencodeConfig(homeDir, providers, imageModelIds);
  try {
    const { discoverClientModels } = loadCommonControllers();
    for (const cm of discoverClientModels(homeDir) || []) {
      const norm = normalizeModelId(cm && cm.id);
      if (!norm) continue;
      if (isImageGenerationModel(cm)) {
        imageModelIds.add(norm);
        continue;
      }
      if (cm?.source === 'client:antigravity' || cm?.bridge === 'antigravity') continue;
      const prefix = extractModelProviderPrefix(norm);
      if (prefix && prefix !== '9router' && providers[prefix]) continue;
      preferredModels.push(norm);
    }
  } catch { /* best-effort client discovery */ }

  const filteredPreferred = [...new Set(preferredModels.filter((m) => m && !isImageGenerationModel(m) && !imageModelIds.has(m)))];
  return { providers, preferredModels: filteredPreferred, imageModelIds, claudeVia9Router };
}

function isExcludedImageModel(modelOrId: unknown, imageModelIds?: Set<string>): boolean {
  if (isImageGenerationModel(modelOrId)) return true;
  if (!imageModelIds || imageModelIds.size === 0) return false;
  const raw = typeof modelOrId === 'string'
    ? modelOrId
    : (modelOrId && typeof modelOrId === 'object' ? (modelOrId as { id?: unknown; model_name?: unknown }).id : '');
  const norm = normalizeModelId(raw);
  return Boolean(norm && imageModelIds.has(norm));
}

function candidateModelsFor(providerId: string, credentials: ClientProviderCredentials, requestedModel: string | null | undefined): string[] {
  const entry = credentials.providers[providerId] || {};
  const owned = (Array.isArray(entry.models) ? entry.models : []).filter((m) => !isExcludedImageModel(m, credentials.imageModelIds));
  const preferred = credentials.preferredModels.filter((m) => {
    if (isExcludedImageModel(m, credentials.imageModelIds)) return false;
    if (providerId === '9router') {
      const prefix = extractModelProviderPrefix(m);
      if (prefix && prefix !== '9router' && credentials.providers[prefix]) return false;
    }
    return true;
  });
  const requestedRaw = normalizeModelId(requestedModel);
  const requested = requestedRaw && !isExcludedImageModel(requestedRaw, credentials.imageModelIds) ? requestedRaw : '';
  const requestedCandidates = requested
    ? (providerId !== '9router' && !requested.includes('/') ? [`${providerId}/${requested}`, requested] : [requested])
    : [];
  const pool = [...requestedCandidates, ...preferred, ...owned].filter(Boolean);
  if (owned.length > 0) {
    const ownedSet = new Set(owned);
    return [...new Set(pool.filter((m) => ownedSet.has(m)))];
  }
  return [...new Set(pool.filter((m) => !isExcludedImageModel(m, credentials.imageModelIds)))];
}

function _queryFirstDbString(options: RouterOptions, sql: string): string | null {
  try {
    const ownsConn = !options.conn;
    const conn = options.conn || getConnection();
    try {
      const row = conn.prepare(sql).get() as Record<string, unknown> | undefined;
      const val = row ? Object.values(row)[0] : null;
      return typeof val === 'string' && val.trim() ? val.trim() : null;
    } finally {
      if (ownsConn && typeof conn.close === 'function') conn.close();
    }
  } catch {
    return null;
  }
}

function resolveInherited3DModel(options: RouterOptions = {}): string | null {
  const credentials = readClientProviderCredentials(options.homeDir);
  if (options.model && options.model !== '__custom__' && options.model.trim() !== '') {
    const candidate = options.model.trim();
    if (!isExcludedImageModel(candidate, credentials.imageModelIds)) return candidate;
  }

  const configuredModel = String(process.env.KONOHA_3D_MODEL || getConfigValue('three_d_model') || '').trim();
  if (configuredModel && !isExcludedImageModel(configuredModel, credentials.imageModelIds)) {
    return configuredModel;
  }

  const dbModel = _queryFirstDbString(options, "SELECT model FROM agents WHERE name = 'yamanaka'");
  if (dbModel && !isExcludedImageModel(dbModel, credentials.imageModelIds)) return dbModel;

  const routerConfigured = Boolean(credentials.providers['9router'] && credentials.providers['9router'].baseUrl);
  if (credentials.preferredModels.length > 0) {
    return routerConfigured ? normalizeModelId(credentials.preferredModels[0]) : credentials.preferredModels[0];
  }

  const bridgeName = _queryFirstDbString(options, 'SELECT name FROM bridges WHERE enabled = 1 LIMIT 1');
  if (bridgeName && !isExcludedImageModel(bridgeName, credentials.imageModelIds)) return bridgeName;

  try {
    const { discoverClientModels } = loadCommonControllers();
    const clientModels = (discoverClientModels(options.homeDir) || []).filter(
      (m) =>
        !isExcludedImageModel(m, credentials.imageModelIds) &&
        m?.source !== 'client:antigravity' &&
        m?.bridge !== 'antigravity'
    );
    if (clientModels.length > 0) return clientModels[0].id;
  } catch { /* intentional best-effort fallback: router falls back to the default model */ }

  return null;
}

function rankModels(models: DiscoveredClientModel[], preferredModels: string[]): DiscoveredClientModel[] {
  const preferredNorm = preferredModels.map((m) => normalizeModelId(m));
  const rankIndex = new Map<string, number>();
  preferredNorm.forEach((m, idx) => {
    if (!rankIndex.has(m)) rankIndex.set(m, idx);
    const base = stripVsuffix(m);
    if (!rankIndex.has(base)) rankIndex.set(base, idx);
    const family = base.split('/').slice(0, 2).join('/');
    if (family && !rankIndex.has(family)) rankIndex.set(family, idx + 0.5);
  });
  return models
    .map((m, idx) => {
      const candidates = [normalizeModelId(m.id), stripVsuffix(normalizeModelId(m.id))];
      let rank = Infinity;
      for (const c of candidates) {
        const hit = rankIndex.get(c);
        if (hit !== undefined) rank = Math.min(rank, hit);
      }
      return { model: m, rank, idx };
    })
    .sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx))
    .map((entry) => entry.model);
}

function isRouterOwnedModel(m: DiscoveredClientModel): boolean {
  const owner = String((m && (m.owned_by || m.bridge || m.source)) || '').trim();
  const bridge = String((m && m.bridge) || '').trim();
  const source = String((m && m.source) || '').trim();
  return /^9router$/i.test(owner) || /^9router$/i.test(bridge) || source === '9router' || source === 'client:9router';
}

function collectClientAgentModels(
  discoveredClients: DiscoveredClientModel[],
  nineRouterModels: DiscoveredClientModel[],
  credentials: ClientProviderCredentials
): DiscoveredClientModel[] {
  const deduped: DiscoveredClientModel[] = [];
  const seen = new Set<string>();
  const dropCachedRouterDuplicates = nineRouterModels.length > 0;
  for (const m of discoveredClients) {
    if (!m || !m.id || isExcludedImageModel(m, credentials.imageModelIds)) continue;
    if (dropCachedRouterDuplicates && m.source === 'client:omp' && isRouterOwnedModel(m)) continue;
    const norm = normalizeModelId(m.id);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    deduped.push({ ...m, group: m.group || 'client_agent' });
  }
  for (const [provId, entry] of Object.entries(credentials.providers)) {
    if (provId === '9router' || !entry.baseUrl || !Array.isArray(entry.models)) continue;
    for (const modelId of entry.models) {
      const norm = normalizeModelId(modelId);
      if (!norm || seen.has(norm) || isExcludedImageModel(norm, credentials.imageModelIds)) continue;
      seen.add(norm);
      deduped.push({
        id: norm,
        model_name: norm,
        bridge: provId,
        owned_by: provId,
        source: entry.source ? `client:${entry.source}` : `client:${provId}`,
        group: 'client_agent'
      });
    }
  }
  return deduped;
}

async function discoverAll3DModels(options: RouterOptions = {}): Promise<{
  nine_router: Awaited<ReturnType<typeof get9RouterStatus>>;
  client_default_model: string | null;
  preferred_models: string[];
  models: DiscoveredClientModel[];
  groups: {
    client_agents: DiscoveredClientModel[];
    nine_router: DiscoveredClientModel[];
    bridges: DiscoveredClientModel[];
  };
}> {
  const credentials = readClientProviderCredentials(options.homeDir);
  const { discoverClientModels } = loadCommonControllers();
  const rawClients = discoverClientModels(options.homeDir) || [];
  if (!rawClients.some((m) => m?.source === 'client:antigravity')) {
    const { discoverAntigravityAcpModelsAsync } = require('./client_agent_targets') as typeof import('./client_agent_targets');
    rawClients.push(...(await discoverAntigravityAcpModelsAsync({ homeDir: options.homeDir, pathEnv: options.pathEnv })));
  }
  const discoveredClients = rawClients.filter((m) => !isExcludedImageModel(m, credentials.imageModelIds));
  const nineRouterStatus = await get9RouterStatus();
  let nineRouterModels: DiscoveredClientModel[] = [];
  if (nineRouterStatus.installed || nineRouterStatus.running) {
    try {
      nineRouterModels = (await discover9RouterModels()).map((e) => ({ ...e })).filter((m) => !isExcludedImageModel(m, credentials.imageModelIds));
    } catch { nineRouterModels = []; }
  }
  const clientModels = collectClientAgentModels(discoveredClients, nineRouterModels, credentials);
  let bridgeModels: DiscoveredClientModel[] = [];
  try {
    const ownsConn = !options.conn;
    const conn = options.conn || getConnection();
    try {
      const rows = conn.prepare('SELECT name as id, name as model_name, target_url, provider, enabled FROM bridges WHERE enabled = 1').all() as Array<Record<string, unknown>>;
      bridgeModels = rows
        .map((r) => ({ id: String(r.id || r.model_name || ''), model_name: String(r.model_name || ''), bridge: String(r.provider || 'bridge'), owned_by: String(r.provider || 'custom'), source: 'bridge:sqlite' }))
        .filter((m) => !isExcludedImageModel(m, credentials.imageModelIds));
    } finally { if (ownsConn && typeof conn.close === 'function') conn.close(); }
  } catch { /* intentional best-effort fallback: router falls back to the default model */ }

  const seenIds = new Set<string>();
  const allModels: DiscoveredClientModel[] = [];

  function addModel(m: DiscoveredClientModel, group: string): void {
    if (!m || !m.id || seenIds.has(m.id) || isExcludedImageModel(m, credentials.imageModelIds)) return;
    seenIds.add(m.id);
    allModels.push({ ...m, group });
  }

  for (const m of clientModels) addModel(m, isRouterOwnedModel(m) ? '9router' : 'client_agent');
  for (const m of nineRouterModels) addModel(m, '9router');
  for (const m of bridgeModels) addModel(m, 'bridge');

  const seenNormalized = new Set<string>();
  const ranked: DiscoveredClientModel[] = [];
  for (const model of rankModels(allModels, credentials.preferredModels)) {
    const id = normalizeModelId(model.id);
    if (!id || seenNormalized.has(id) || isExcludedImageModel(model, credentials.imageModelIds)) continue;
    seenNormalized.add(id);
    ranked.push({ ...model, id });
  }
  const normalizedPreferred = credentials.preferredModels.map((m) => normalizeModelId(m));

  return {
    nine_router: nineRouterStatus,
    client_default_model: ranked.length > 0 ? ranked[0].id : null,
    preferred_models: normalizedPreferred,
    models: ranked,
    groups: {
      client_agents: clientModels,
      nine_router: nineRouterModels,
      bridges: bridgeModels
    }
  };
}

function addUniqueTarget(targets: ChatTarget[], seenUrls: Set<string>, target: ChatTarget): void {
  const key = `${target.kind}:${target.target_url}:${target.model || ''}`;
  if (target.target_url && !seenUrls.has(key)) {
    seenUrls.add(key);
    targets.push(target);
  }
}

function resolveBridgeTargets(options: RouterOptions, resolvedModel: string | null, addTarget: (t: ChatTarget) => void): void {
  if (!resolvedModel) return;
  try {
    const ownsConn = !options.conn;
    const conn = options.conn || getConnection();
    try {
      const bridge = conn.prepare('SELECT target_url, api_key as auth_token, provider FROM bridges WHERE name = ? AND enabled = 1').get(resolvedModel) as { target_url?: string; auth_token?: string; provider?: string } | undefined;
      if (!bridge?.target_url) return;
      const clean = bridge.target_url.replace(/\/+$/, '');
      const decryptedApiKey = bridge.auth_token ? decryptSecret(bridge.auth_token) : '';
      addTarget({ kind: bridge.provider || 'bridge', target_url: clean, baseUrl: clean, api_key: decryptedApiKey, apiKey: decryptedApiKey, model: resolvedModel });
    } finally {
      if (ownsConn && typeof conn.close === 'function') conn.close();
    }
  } catch { /* intentional best-effort fallback */ }
}

function resolveChatTargets(options: RouterOptions = {}): ChatTarget[] {
  const resolvedModel = resolveInherited3DModel(options);
  const credentials = readClientProviderCredentials(options.homeDir);
  const targets: ChatTarget[] = [];
  const seenUrls = new Set<string>();
  const addTarget = (t: ChatTarget): void => {
    if (isExcludedImageModel(t.model, credentials.imageModelIds)) return;
    addUniqueTarget(targets, seenUrls, t);
  };
  const customSafeModel =
    resolvedModel && !isExcludedImageModel(resolvedModel, credentials.imageModelIds)
      ? resolvedModel
      : (options.model && !isExcludedImageModel(options.model, credentials.imageModelIds) ? options.model : 'default');

  if (options.endpoint_url) {
    const clean = options.endpoint_url.replace(/\/+$/, '');
    addTarget({
      kind: 'custom',
      target_url: clean,
      baseUrl: clean,
      api_key: options.api_key || '',
      apiKey: options.api_key || '',
      model: customSafeModel
    });
  }

  const explicitProviderTargets: ChatTarget[] = [];
  const fallbackProviderTargets: ChatTarget[] = [];
  const normRequested = normalizeModelId(resolvedModel);

  for (const [id, entry] of Object.entries(credentials.providers)) {
    if (id === '9router' || !entry.baseUrl) continue;
    const catalog = candidateModelsFor(id, credentials, resolvedModel);
    const matchesRequested = Boolean(
      normRequested &&
      (normRequested.toLowerCase().startsWith(`${id.toLowerCase()}/`) ||
        (Array.isArray(entry.models) &&
          (entry.models.includes(normRequested) || entry.models.includes(`${id}/${normRequested}`))))
    );
    for (const modelId of catalog.slice(0, 2)) {
      const target: ChatTarget = {
        kind: id,
        target_url: entry.baseUrl.replace(/\/+$/, ''),
        baseUrl: entry.baseUrl.replace(/\/+$/, ''),
        api_key: entry.apiKey || '',
        apiKey: entry.apiKey || '',
        model: modelId
      };
      if (matchesRequested) explicitProviderTargets.push(target);
      else fallbackProviderTargets.push(target);
    }
  }

  explicitProviderTargets.forEach(addTarget);

  const explicitModel = options.model && options.model !== '__custom__' && options.model.trim() !== ''
    ? options.model.trim()
    : null;
  const discoveredClientModels = (() => {
    try { return loadCommonControllers().discoverClientModels(options.homeDir) || []; } catch { return []; }
  })();
  const clientTargetsMod = require('./client_agent_targets') as typeof import('./client_agent_targets');
  const allowAntigravity = clientTargetsMod.isExplicitAntigravitySelection(explicitModel, discoveredClientModels, options.homeDir);
  const clientTargets = clientTargetsMod.buildClientAgentChatTargets({
    discoveredModels: discoveredClientModels,
    resolvedModel,
    explicitModel,
    claudeVia9Router: Boolean(credentials.claudeVia9Router),
    httpProviderKeys: new Set(Object.keys(credentials.providers).filter((k) => k !== '9router' && credentials.providers[k]?.baseUrl)),
    isExcludedImageModel: (m) => isExcludedImageModel(m, credentials.imageModelIds),
    normalizeModelId,
    homeDir: options.homeDir,
    pathEnv: options.pathEnv,
    preferAcp: options.preferAcp,
    clientAgentRunner: options.clientAgentRunner
  });
  const routerTargets: ChatTarget[] = [];
  if (is9RouterInstalled() || process.env.KONOHA_9ROUTER_URL || /^9router/i.test(resolvedModel || '')) {
    const base = resolve9RouterBaseUrl();
    const routerKey = String(credentials.providers['9router']?.apiKey || process.env.KONOHA_9ROUTER_API_KEY || getConfigValue('nine_router_api_key') || '');
    for (const modelId of candidateModelsFor('9router', credentials, resolvedModel)) {
      routerTargets.push({ kind: '9router', target_url: base, baseUrl: base, api_key: routerKey, apiKey: routerKey, model: modelId });
    }
  }
  // Defer non-prefixed Claude CLI wrappers behind direct 9router HTTP targets; keep explicit client/ACP selections ahead.
  const priorityClientTargets = clientTargets.explicitTargets.filter(
    (t) => !(routerTargets.length > 0 && t.client === 'claude' && clientTargets.explicitClient !== 'claude')
  );
  const deferredClientTargets = clientTargets.explicitTargets.filter((t) => !priorityClientTargets.includes(t));
  priorityClientTargets.forEach((t) => addTarget(t as ChatTarget));
  routerTargets.slice(0, 8).forEach(addTarget);
  deferredClientTargets.forEach((t) => addTarget(t as ChatTarget));

  resolveBridgeTargets(options, resolvedModel, addTarget);
  fallbackProviderTargets.forEach(addTarget);
  if (!explicitModel || clientTargets.explicitClient) {
    clientTargets.fallbackTargets.forEach((t) => addTarget(t as ChatTarget));
  }
  return allowAntigravity ? targets : targets.filter((t) => t.client !== 'antigravity');
}

const STRONG_MODEL_PATTERN = /(opus|gpt-5|gpt5|sonnet-4|o3|gemini-2\.5-pro|claude-4|grok-4|deepseek-r1)/i;

/**
 * Stage model split: routing/brief work stays on the already-selected (cheap)
 * model, while visual critique prefers the strongest available catalog entry.
 */
function resolveStageModels(options: RouterOptions = {}): { routing_model: string | null; critique_model: string | null } {
  const safeRouting = options.routing && !isImageGenerationModel(options.routing) ? options.routing : null;
  const safeExplicit = options.model && !isImageGenerationModel(options.model) ? options.model : null;
  const routingModel = safeRouting || safeExplicit || resolveInherited3DModel(options) || null;
  let critiqueModel = options.critique && !isImageGenerationModel(options.critique) ? options.critique : null;
  if (!critiqueModel) {
    const catalog = Array.isArray(options.catalogModels) ? options.catalogModels : [];
    const strong = catalog.find((id) => !isImageGenerationModel(id) && STRONG_MODEL_PATTERN.test(String(id)));
    critiqueModel = typeof strong === 'string' ? strong : routingModel;
  }
  return { routing_model: routingModel, critique_model: critiqueModel };
}

export {
  isImageGenerationModel,
  resolveStageModels,
  resolve9RouterBaseUrl,
  readClientProviderCredentials,
  normalizeModelId,
  resolveInherited3DModel,
  discoverAll3DModels,
  resolveChatTargets,
  sendChatMessage,
  createTargetFailoverState,
  extractModelProviderPrefix,
  shouldSkipTarget,
  recordTargetFailure,
  isMultimodalRejectionError
};
