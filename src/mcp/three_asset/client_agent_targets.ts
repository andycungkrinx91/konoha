'use strict';

/**
 * Local Client Coding Agent binary discovery and target resolution for Yamanaka.
 * Isolates binary lookup to explicit pathEnv or isolated fixture homeDirs when set,
 * while discovering full local harnesses (agy, claude, codex, opencode, omp, pi,
 * cursor-agent, command-code) in standard user environments.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getCallerPathEnv } from '@konoha/kernel';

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
    return [
      path.join(homeDir, 'bin'),
      path.join(homeDir, '.local', 'bin'),
      path.join(homeDir, '.opencode', 'bin'),
      path.join(homeDir, '.bun', 'bin')
    ]
      .filter((dir) => fs.existsSync(dir))
      .join(path.delimiter);
  }
  const home = os.homedir();
  const basePath = getCallerPathEnv();
  const extraDirs = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.bun', 'bin')
  ].filter((dir) => fs.existsSync(dir));
  return [basePath, ...extraDirs].filter(Boolean).join(path.delimiter);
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
  if (!raw) return { client: null, model: '' };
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
    } else if (perClientFallbacks < 2 && fallbackTargets.length < 8) {
      fallbackTargets.push(target);
      perClientFallbacks += 1;
    }
  }
}

/** Build ordered ACP / CLI Client Coding Agent targets (explicit matches first, installed harnesses fallback). */
export function buildClientAgentChatTargets(input: ResolveClientTargetsInput): {
  explicitTargets: ClientTargetDescriptor[];
  fallbackTargets: ClientTargetDescriptor[];
} {
  const explicitTargets: ClientTargetDescriptor[] = [];
  const fallbackTargets: ClientTargetDescriptor[] = [];
  const explicitRef = _parseExplicitClientModelRef(input.resolvedModel);
  const normReq = input.normalizeModelId(input.resolvedModel);

  const modelsByClient = new Map<string, Array<{ id: string; source: string }>>();
  for (const m of input.discoveredModels) {
    if (!m || input.isExcludedImageModel(m)) continue;
    const bridge = String(m.bridge || '').toLowerCase();
    if (bridge === '9router' || m.source === '9router' || m.source === 'client:9router') continue;
    if (bridge && input.httpProviderKeys.has(bridge) && m.source === 'client:opencode') continue;
    const client = _mapModelSourceToClient(m.source, m.bridge);
    const modelId = input.normalizeModelId(m.id);
    if (!client || !modelId) continue;
    const list = modelsByClient.get(client) || [];
    if (!list.some((x) => x.id === modelId)) list.push({ id: modelId, source: String(m.source || `client:${client}`) });
    modelsByClient.set(client, list);
  }

  for (const client of CLIENT_ORDER) {
    const execInfo = resolveClientHarnessExecutable(client, { homeDir: input.homeDir, pathEnv: input.pathEnv });
    if (!execInfo && !input.clientAgentRunner) continue;

    const entries = modelsByClient.get(client) || [];
    if (explicitRef.client === client && !entries.some((e) => e.id === explicitRef.model)) {
      entries.unshift({ id: explicitRef.model, source: `client:${client}` });
    }
    if (entries.length === 0) entries.push({ id: 'default', source: `client:${client}` });

    _appendClientEntries(client, entries, execInfo, input, explicitRef, normReq, explicitTargets, fallbackTargets);
  }

  return { explicitTargets, fallbackTargets };
}
