'use strict';

/**
 * Local Client Coding Agent binary discovery and target resolution for Yamanaka.
 * Isolates binary lookup to explicit pathEnv or isolated fixture homeDirs when set,
 * while discovering full local harnesses (agy, claude, codex, opencode, omp, pi,
 * cursor-agent, command-code) in standard user environments.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { userBinDirs } from '@konoha/kernel';

const AGY_ACP_MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const AGY_ACP_FAILURE_TTL_MS = 60 * 1000;
const antigravityAcpCache = new Map<string, { entries: DiscoveredAcpModel[]; expiresAt: number }>();
const inFlightAcpDiscovery = new Map<string, Promise<DiscoveredAcpModel[]>>();

export interface AntigravityAcpSession {
  geminiDir: string;
  appDataDir: string;
}

export interface DiscoveredAcpModel {
  id: string;
  model_name: string;
  bridge: string;
  owned_by: string;
  source: string;
  isDefault?: boolean;
  [key: string]: unknown;
}

export const ACP_CAPABLE_CLIENTS = new Set(['antigravity', 'commandcode']);
const CLIENT_ORDER = ['antigravity', 'claude', 'codex', 'opencode', 'commandcode', 'omp', 'pi', 'cursor'] as const;

const HARNESS_BINARY_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  claude: ['claude'],
  cursor: ['cursor-agent', 'agent'],
  codex: ['codex'],
  opencode: ['opencode'],
  commandcode: ['command-code', 'commandcode'],
  omp: ['omp'],
  antigravity: ['agy', 'antigravity'],
  pi: ['pi']
};

export function canonicalClientKey(client?: string | null): string {
  const key = typeof client === 'string' ? client.toLowerCase().trim() : '';
  if (key === 'claudecode') return 'claude';
  if (key === 'pi-dev' || key === 'pi.dev') return 'pi';
  if (key === 'command-code') return 'commandcode';
  if (key === 'agy') return 'antigravity';
  return key;
}

function _isExecutableCandidate(candidate: string, isWindows: boolean): boolean {
  try {
    const stat = fs.statSync(candidate);
    return stat.isFile() && (isWindows || (stat.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

function _findHarnessBinary(canonical: string, rawPath: string): { bin: string; executablePath: string } | null {
  const candidates = HARNESS_BINARY_CANDIDATES[canonical];
  if (!candidates) return null;
  const isWindows = process.platform === 'win32';
  const exts = isWindows ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of rawPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const cand of candidates) {
      for (const ext of exts) {
        const candidate = path.join(dir, cand + ext);
        if (_isExecutableCandidate(candidate, isWindows)) return { bin: cand, executablePath: candidate };
      }
    }
  }
  return null;
}

export interface ClientTargetDescriptor {
  kind: string;
  target_url: string;
  baseUrl: string;
  api_key: string;
  apiKey: string;
  model: string;
  client: string;
  transport: 'acp' | 'cli';
  acpSupported: boolean;
  textOnly: boolean;
  supportsVision: boolean;
  source: string;
  group: string;
  harnessBin?: string;
  homeDir?: string;
  pathEnv?: string;
  clientAgentRunner?: unknown;
}

export interface ResolveClientTargetsInput {
  discoveredModels: Array<{ id?: string; bridge?: string; owned_by?: string; source?: string; model_name?: string }>;
  resolvedModel: string | null;
  explicitModel?: string | null;
  claudeVia9Router?: boolean;
  httpProviderKeys: Set<string>;
  isExcludedImageModel: (m: unknown) => boolean;
  normalizeModelId: (raw: unknown) => string;
  homeDir?: string;
  pathEnv?: string;
  preferAcp?: boolean;
  clientAgentRunner?: unknown;
}

export function resolveEffectivePathEnv(homeDir?: string, explicitPathEnv?: string): string {
  if (explicitPathEnv !== undefined) return explicitPathEnv;
  if (homeDir && path.resolve(homeDir) !== path.resolve(os.homedir())) {
    // Isolated fixture home: only that home's bin dirs may answer, so a harness on
    // the host can never leak into an isolated run.
    return [
      path.join(homeDir, 'bin'),
      path.join(homeDir, '.local', 'bin'),
      path.join(homeDir, '.gemini', 'bin'),
      path.join(homeDir, '.opencode', 'bin'),
      path.join(homeDir, '.bun', 'bin')
    ]
      .filter((dir) => fs.existsSync(dir))
      .join(path.delimiter);
  }
  // Post-ensure PATH, not getCallerPathEnv(): the child inherits this one, so a
  // lookup on the pre-ensure snapshot reported installed harnesses as missing.
  const basePath = process.env.PATH || process.env.Path || '';
  const extraDirs = userBinDirs().filter((dir) => dir && fs.existsSync(dir));
  return [basePath, ...extraDirs].filter(Boolean).join(path.delimiter);
}

/**
 * Strip GUI display env and browser launcher vars so headless client harnesses
 * (especially agy) never pop up an external interactive OAuth Chrome window.
 */
export function buildNonInteractiveClientEnv(client: string, baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, BROWSER: '/bin/false' };
  if (canonicalClientKey(client) === 'antigravity') {
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
  }
  return env;
}

function findOpenBotAcpAccountSession(home: string): AntigravityAcpSession | null {
  const accountsRoot = path.join(home, '.config', 'OpenBot', 'provider-accounts');
  if (!fs.existsSync(accountsRoot)) return null;
  try {
    for (const entry of fs.readdirSync(accountsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const acctDir = path.join(accountsRoot, entry.name);
      if (fs.existsSync(path.join(acctDir, 'antigravity-acp', 'antigravity-oauth-token'))) {
        return { geminiDir: acctDir, appDataDir: 'antigravity-acp' };
      }
    }
  } catch { /* ignore unreadable OpenBot dir */ }
  return null;
}

/** Locate an already-authenticated Antigravity session dir without reading token contents. */
export function resolveAntigravityAcpSession(homeDir?: string): AntigravityAcpSession | null {
  const home = homeDir ? path.resolve(homeDir) : os.homedir();
  const geminiRoot = path.join(home, '.gemini');
  if (fs.existsSync(path.join(geminiRoot, 'antigravity-cli', 'antigravity-oauth-token'))) {
    return { geminiDir: geminiRoot, appDataDir: 'antigravity-cli' };
  }
  if (fs.existsSync(path.join(geminiRoot, 'antigravity-acp', 'antigravity-oauth-token'))) {
    return { geminiDir: geminiRoot, appDataDir: 'antigravity-acp' };
  }
  if (!homeDir || path.resolve(homeDir) === path.resolve(os.homedir())) {
    return findOpenBotAcpAccountSession(home);
  }
  return null;
}

function parseAcpAvailableModels(result: Record<string, unknown>, isRealHome: boolean): DiscoveredAcpModel[] {
  const modelsObj = (result.models && typeof result.models === 'object' ? result.models : null) as {
    availableModels?: Array<{ modelId?: unknown; name?: unknown }>;
    currentModelId?: unknown;
  } | null;
  const rawList = Array.isArray(modelsObj?.availableModels) ? modelsObj!.availableModels : [];
  const currentId = typeof modelsObj?.currentModelId === 'string' ? modelsObj.currentModelId : '';
  const seen = new Set<string>();
  const out: DiscoveredAcpModel[] = [];
  for (const item of rawList) {
    const id = typeof item?.modelId === 'string' ? item.modelId.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : id;
    out.push({
      id,
      model_name: label,
      bridge: 'antigravity',
      owned_by: 'antigravity',
      source: 'client:antigravity',
      ...(currentId === id || (!isRealHome && out.length === 0) ? { isDefault: true } : {})
    });
  }
  return out;
}

export function getCachedAntigravityAcpModels(homeDir?: string): DiscoveredAcpModel[] {
  const home = homeDir ? path.resolve(homeDir) : os.homedir();
  const cached = antigravityAcpCache.get(home);
  if (cached && Date.now() < cached.expiresAt) return cached.entries;
  return [];
}

export function _resetAntigravityAcpModelCacheForTest(): void {
  antigravityAcpCache.clear();
}

try {
  const cmdMod = require('../../client_model_discovery') as { _registerAntigravityExtraReset?: (fn: () => void) => void };
  cmdMod._registerAntigravityExtraReset?.(_resetAntigravityAcpModelCacheForTest);
} catch { /* standalone unit import */ }

/** Resolve platform-safe spawn command/args so `.cmd`/`.bat` shims run cleanly via ComSpec on Windows. */
export function resolveClientSpawnSpec(
  command: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comSpec: string = process.env.ComSpec || 'cmd.exe'
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) {
    return { command, args };
  }
  const quote = (value: string): string => `"${value.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;
  const line = [command, ...args].map(quote).join(' ');
  return {
    command: comSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true
  };
}

/** Query signed-in Antigravity ACP session for available models with zero browser popup. */
export async function discoverAntigravityAcpModelsAsync(
  options: { agyBin?: string; homeDir?: string; pathEnv?: string; timeoutMs?: number } = {}
): Promise<DiscoveredAcpModel[]> {
  const home = options.homeDir ? path.resolve(options.homeDir) : os.homedir();
  const cached = antigravityAcpCache.get(home);
  if (cached && Date.now() < cached.expiresAt) return cached.entries;
  const existingInFlight = inFlightAcpDiscovery.get(home);
  if (existingInFlight) return existingInFlight;

  const session = resolveAntigravityAcpSession(options.homeDir);
  if (!session) {
    antigravityAcpCache.set(home, { entries: [], expiresAt: Date.now() + AGY_ACP_FAILURE_TTL_MS });
    return [];
  }
  const explicitBin = options.agyBin || (process.env.KONOHA_AGY_BIN || '').trim() || undefined;
  const resolved = explicitBin && fs.existsSync(explicitBin)
    ? { executablePath: explicitBin }
    : resolveClientHarnessExecutable('antigravity', { homeDir: options.homeDir, pathEnv: options.pathEnv });
  if (!resolved) {
    antigravityAcpCache.set(home, { entries: [], expiresAt: Date.now() + AGY_ACP_FAILURE_TTL_MS });
    return [];
  }

  const run = new Promise<DiscoveredAcpModel[]>((resolve) => {
    const args = [
      'acp', '--disable-telemetry', '--sandbox', '--include-default-customizations=false',
      '--gemini-dir', session.geminiDir, '--app-data-dir', session.appDataDir
    ];
    const spawnSpec = resolveClientSpawnSpec(resolved.executablePath, args);
    let child: ReturnType<typeof spawn>;
    let settled = false;
    let buf = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (entries: DiscoveredAcpModel[]): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      inFlightAcpDiscovery.delete(home);
      const ttl = entries.length > 0 ? AGY_ACP_MODEL_CACHE_TTL_MS : AGY_ACP_FAILURE_TTL_MS;
      antigravityAcpCache.set(home, { entries, expiresAt: Date.now() + ttl });
      try { child?.kill('SIGTERM'); } catch { /* exited */ }
      resolve(entries);
    };
    try {
      child = spawn(spawnSpec.command, spawnSpec.args, {
        cwd: process.cwd(),
        env: buildNonInteractiveClientEnv('antigravity'),
        shell: false,
        windowsHide: true,
        ...(spawnSpec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (spawnErr) {
      process.stderr.write(`[client_agent_targets] ACP model discovery spawn failed: ${spawnErr instanceof Error ? spawnErr.message : String(spawnErr)}\n`);
      finish([]);
      return;
    }
    timer = setTimeout(() => finish([]), options.timeoutMs || 4500);
    if (typeof timer.unref === 'function') timer.unref();
    child.stdin?.on('error', () => finish([]));

    const writeRpc = (payload: Record<string, unknown>): void => {
      if (settled || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return;
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch {
        finish([]);
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim().startsWith('{')) continue;
        try {
          const msg = JSON.parse(line) as { id?: number; error?: unknown; result?: Record<string, unknown> };
          if (msg.id === 1 && msg.result) {
            writeRpc({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: process.cwd(), mcpServers: [] } });
          } else if (msg.id === 2) {
            finish(msg.error || !msg.result ? [] : parseAcpAvailableModels(msg.result, true));
          }
        } catch { /* ignore non-JSON line */ }
      }
    });
    child.on('error', () => finish([]));
    child.on('close', () => finish([]));
    writeRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'konoha', version: '2.2.26' } } });
  });
  inFlightAcpDiscovery.set(home, run);
  return run;
}

export function resolveClientHarnessExecutable(
  client: string,
  options: { harnessBin?: string; homeDir?: string; pathEnv?: string } = {}
): { client: string; bin: string; executablePath: string; acpSupported: boolean } | null {
  const canonical = canonicalClientKey(client);
  if (options.harnessBin && fs.existsSync(options.harnessBin)) {
    return {
      client: canonical,
      bin: options.harnessBin,
      executablePath: options.harnessBin,
      acpSupported: ACP_CAPABLE_CLIENTS.has(canonical)
    };
  }
  const effectivePath = resolveEffectivePathEnv(options.homeDir, options.pathEnv);
  if (!effectivePath) return null;
  const resolved = _findHarnessBinary(canonical, effectivePath);
  if (!resolved) return null;
  return {
    client: canonical,
    bin: resolved.bin,
    executablePath: resolved.executablePath,
    acpSupported: ACP_CAPABLE_CLIENTS.has(canonical)
  };
}

function _mapModelSourceToClient(source: unknown, bridge: unknown): string | null {
  const s = String(source || '').toLowerCase();
  const b = String(bridge || '').toLowerCase();
  if (s === 'client:antigravity' || b === 'antigravity') return 'antigravity';
  if (s === 'client:claudecode' || b === 'claude') return 'claude';
  if (s === 'client:codex' || b === 'codex') return 'codex';
  if (s === 'client:command-code' || b === 'commandcode') return 'commandcode';
  if (s === 'client:omp' || b === 'omp') return 'omp';
  if (s === 'client:pi' || b === 'pi') return 'pi';
  if (s === 'client:cursor' || b === 'cursor') return 'cursor';
  if (s === 'client:opencode' || b === 'opencode') return 'opencode';
  return null;
}

function _parseExplicitClientModelRef(rawModel: string | null): { client: string | null; model: string } {
  const raw = String(rawModel || '').trim();
  if (!raw || raw === '__custom__') return { client: null, model: '' };
  const lower = raw.toLowerCase();
  if (lower === 'agy' || lower === 'antigravity' || lower === 'client:antigravity') {
    return { client: 'antigravity', model: 'default' };
  }
  if (lower.startsWith('client:antigravity/')) {
    return { client: 'antigravity', model: raw.slice('client:antigravity/'.length).trim() || 'default' };
  }
  const slashIdx = raw.indexOf('/');
  if (slashIdx <= 0) return { client: null, model: raw };
  const prefix = raw.slice(0, slashIdx).toLowerCase();
  const rest = raw.slice(slashIdx + 1);
  if (prefix === 'agy' || prefix === 'antigravity') return { client: 'antigravity', model: rest || 'default' };
  if (prefix === 'claude' || prefix === 'claudecode') return { client: 'claude', model: rest || 'default' };
  if (prefix === 'commandcode' || prefix === 'command-code') return { client: 'commandcode', model: rest || 'default' };
  if (['codex', 'opencode', 'omp', 'pi', 'cursor'].includes(prefix)) return { client: prefix, model: rest || 'default' };
  return { client: null, model: raw };
}

/**
 * Antigravity ToS guard: allow `agy acp` ONLY on explicit user selection of an
 * `antigravity` / `agy` / `client:antigravity` model (never via silent failover).
 */
export function isExplicitAntigravitySelection(
  explicitModel: string | null | undefined,
  discoveredModels: Array<{ id?: unknown; source?: unknown; bridge?: unknown }> = [],
  homeDir?: string
): boolean {
  const raw = typeof explicitModel === 'string' ? explicitModel.trim() : '';
  if (!raw || raw === '__custom__') return false;
  const parsed = _parseExplicitClientModelRef(raw);
  if (parsed.client === 'antigravity') return true;
  if (raw.includes('/') || /^9router\b/i.test(raw)) return false;

  const antigravityIds = new Set<string>();
  for (const m of discoveredModels) {
    if (!m || !m.id) continue;
    if (_mapModelSourceToClient(m.source, m.bridge) === 'antigravity') {
      antigravityIds.add(String(m.id).trim());
    }
  }
  for (const cached of getCachedAntigravityAcpModels(homeDir)) {
    if (cached?.id) antigravityIds.add(String(cached.id).trim());
  }
  return antigravityIds.has(raw);
}

function _buildSingleClientTarget(
  client: string,
  modelId: string,
  source: string,
  execInfo: { executablePath: string; acpSupported: boolean } | null,
  input: ResolveClientTargetsInput
): ClientTargetDescriptor {
  const acpCapable = Boolean(execInfo?.acpSupported ?? ACP_CAPABLE_CLIENTS.has(client));
  const useAcp = input.preferAcp !== false && acpCapable;
  const proto: 'acp' | 'cli' = useAcp ? 'acp' : 'cli';
  return {
    kind: 'client_agent',
    client,
    transport: proto,
    acpSupported: acpCapable,
    textOnly: !useAcp,
    supportsVision: useAcp,
    target_url: `${proto}://${client}/${modelId}`,
    baseUrl: `${proto}://${client}`,
    api_key: '',
    apiKey: '',
    model: modelId,
    source,
    group: 'client_agent',
    ...(execInfo?.executablePath ? { harnessBin: execInfo.executablePath } : {}),
    ...(input.homeDir ? { homeDir: input.homeDir } : {}),
    ...(input.pathEnv !== undefined ? { pathEnv: input.pathEnv } : {}),
    ...(input.clientAgentRunner ? { clientAgentRunner: input.clientAgentRunner } : {})
  };
}

function _appendClientEntries(
  client: string,
  entries: Array<{ id: string; source: string }>,
  execInfo: { executablePath: string; acpSupported: boolean } | null,
  input: ResolveClientTargetsInput,
  explicitRef: { client: string | null; model: string },
  normReq: string,
  explicitTargets: ClientTargetDescriptor[],
  fallbackTargets: ClientTargetDescriptor[]
): void {
  let perClientFallbacks = 0;
  for (const entry of entries) {
    const target = _buildSingleClientTarget(client, entry.id, entry.source, execInfo, input);
    const isMatch = Boolean(
      normReq &&
      (entry.id === normReq || (explicitRef.client === client && (entry.id === explicitRef.model || entry.id === 'default')))
    );
    if (isMatch) {
      explicitTargets.push(target);
    } else if (client !== 'antigravity' && perClientFallbacks < 2 && fallbackTargets.length < 8) {
      fallbackTargets.push(target);
      perClientFallbacks += 1;
    }
  }
}

function appendCachedAntigravityModels(
  entries: Array<{ id: string; source: string }>,
  homeDir: string | undefined,
  normalizeModelId: (raw: unknown) => string
): void {
  if (entries.length > 0) return;
  for (const acpEntry of getCachedAntigravityAcpModels(homeDir)) {
    const modelId = normalizeModelId(acpEntry.id);
    if (modelId && !entries.some((e) => e.id === modelId)) {
      entries.push({ id: modelId, source: 'client:antigravity' });
    }
  }
}

function _hasCommandCodeAuth(homeDir?: string): boolean {
  const home = homeDir ? path.resolve(homeDir) : os.homedir();
  try {
    const authPath = path.join(home, '.commandcode', 'auth.json');
    return fs.existsSync(authPath) && fs.statSync(authPath).size > 4;
  } catch {
    return false;
  }
}

function collectModelsByClient(input: ResolveClientTargetsInput, explicitClient: string | null): Map<string, Array<{ id: string; source: string }>> {
  const modelsByClient = new Map<string, Array<{ id: string; source: string }>>();
  for (const m of input.discoveredModels) {
    if (!m || input.isExcludedImageModel(m)) continue;
    const bridge = String(m.bridge || '').toLowerCase();
    if (bridge === '9router' || m.source === '9router' || m.source === 'client:9router') continue;
    if (input.claudeVia9Router && explicitClient !== 'claude' && m.source === 'client:claudecode') continue;
    if (bridge && input.httpProviderKeys.has(bridge) && m.source === 'client:opencode') continue;
    const client = _mapModelSourceToClient(m.source, m.bridge);
    const modelId = input.normalizeModelId(m.id);
    if (!client || !modelId) continue;
    const list = modelsByClient.get(client) || [];
    if (!list.some((x) => x.id === modelId)) list.push({ id: modelId, source: String(m.source || `client:${client}`) });
    modelsByClient.set(client, list);
  }
  return modelsByClient;
}

const DEFAULT_FALLBACK_CLIENTS = new Set(['claude', 'codex', 'opencode']);

/** Build ordered ACP / CLI Client Coding Agent targets (antigravity requires explicit opt-in, never silent fallback). */
export function buildClientAgentChatTargets(input: ResolveClientTargetsInput): {
  explicitTargets: ClientTargetDescriptor[];
  fallbackTargets: ClientTargetDescriptor[];
  explicitClient: string | null;
} {
  const explicitTargets: ClientTargetDescriptor[] = [];
  const fallbackTargets: ClientTargetDescriptor[] = [];
  const requestedExplicit = input.explicitModel !== undefined ? input.explicitModel : null;
  const explicitRef = _parseExplicitClientModelRef(input.explicitModel !== undefined ? requestedExplicit : input.resolvedModel);
  const normReq = input.normalizeModelId(input.resolvedModel);
  const allowAntigravity = isExplicitAntigravitySelection(
    requestedExplicit ?? (explicitRef.client === 'antigravity' ? input.resolvedModel : null),
    input.discoveredModels,
    input.homeDir
  );
  const modelsByClient = collectModelsByClient(input, explicitRef.client);

  for (const client of CLIENT_ORDER) {
    if (client === 'antigravity' && !allowAntigravity) continue;
    if (client === 'claude' && input.claudeVia9Router && explicitRef.client !== 'claude') continue;
    if (client === 'commandcode' && explicitRef.client !== 'commandcode' && !input.clientAgentRunner && !_hasCommandCodeAuth(input.homeDir)) continue;
    const execInfo = resolveClientHarnessExecutable(client, { homeDir: input.homeDir, pathEnv: input.pathEnv });
    if (!execInfo && !input.clientAgentRunner) continue;

    const entries = modelsByClient.get(client) || [];
    if (client === 'antigravity') {
      appendCachedAntigravityModels(entries, input.homeDir, input.normalizeModelId);
    }
    if (explicitRef.client === client && !entries.some((e) => e.id === explicitRef.model)) {
      entries.unshift({ id: explicitRef.model, source: `client:${client}` });
    }
    if (entries.length === 0) {
      if (client === 'antigravity' && !resolveAntigravityAcpSession(input.homeDir)) continue;
      if (explicitRef.client !== client && !DEFAULT_FALLBACK_CLIENTS.has(client)) continue;
      entries.push({ id: 'default', source: `client:${client}` });
    }

    _appendClientEntries(client, entries, execInfo, input, explicitRef, normReq, explicitTargets, fallbackTargets);
  }

  return { explicitTargets, fallbackTargets, explicitClient: explicitRef.client };
}
