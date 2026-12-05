/**
 * 9router detection, model discovery, and OpenAI-compatible bridge source enumeration.
 */

import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { getConfigValue, isCommandAvailable, probeOpenAiCompatibleEndpoint } from '@konoha/kernel';

export const DEFAULT_9ROUTER_PORT = Number(getConfigValue('nine_router_port'));
export const DEFAULT_9ROUTER_HOST = '127.0.0.1';
const PROBE_TIMEOUT_MS = Number(getConfigValue('probe_timeout_ms'));
const CACHE_TTL_MS = 5000;

export interface NineRouterModelEntry {
  id: string;
  model_name: string;
  raw_id: string;
  bridge: string;
  owned_by: string;
  source: string;
  capabilities: unknown;
  context_length: unknown;
  imageOutput?: boolean;
  kind?: string;
}

export interface BridgeSourceEntry {
  id: string;
  model_name: string;
  provider: string;
  surface: string;
  target_url: string;
  has_credentials: boolean;
}

interface ProbeEndpointResult {
  ok: boolean;
  statusCode?: number;
  error?: string;
  data: Array<Record<string, unknown>>;
}

let cachedModels: NineRouterModelEntry[] | null = null;
let lastFetchTime = 0;

function _fileContainsRouterRef(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    return text.includes(String(DEFAULT_9ROUTER_PORT)) || text.includes('9router');
  } catch {
    return false;
  }
}

export function is9RouterInstalled(): boolean {
  try {
    if (isCommandAvailable('9router')) return true;
    const home = os.homedir();
    if (fs.existsSync(path.join(home, '.config', '9router'))) return true;
    return (
      _fileContainsRouterRef(path.join(home, '.claude', 'settings.json')) ||
      _fileContainsRouterRef(path.join(home, '.omp', 'agent', 'models.yml'))
    );
  } catch {
    return false;
  }
}

function _parseModelsResponse(body: string, statusCode: number | undefined): ProbeEndpointResult {
  const code = statusCode ?? 0;
  if (code < 200 || code >= 300) return { ok: false, statusCode: code, data: [] };
  try {
    const parsed = JSON.parse(body) as { data?: unknown };
    if (parsed && Array.isArray(parsed.data)) {
      return { ok: true, statusCode: code, data: parsed.data as Array<Record<string, unknown>> };
    }
  } catch { /* ignore invalid JSON */ }
  return { ok: false, statusCode: code, data: [] };
}

function _wireProbeRequest(req: http.ClientRequest, resolve: (res: ProbeEndpointResult) => void): void {
  req.on('error', () => resolve({ ok: false, error: 'connection_refused', data: [] }));
  req.on('timeout', () => {
    req.destroy();
    resolve({ ok: false, error: 'timeout', data: [] });
  });
}

function _handleProbeResponse(res: http.IncomingMessage, resolve: (out: ProbeEndpointResult) => void): void {
  let body = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => { body += chunk; });
  res.on('end', () => resolve(_parseModelsResponse(body, res.statusCode)));
}

export function probe9RouterEndpoint(
  port: number = DEFAULT_9ROUTER_PORT,
  host: string = DEFAULT_9ROUTER_HOST
): Promise<ProbeEndpointResult> {
  return new Promise((resolve) => {
    try {
      const req = http.get(
        `http://${host}:${port}/v1/models`,
        { timeout: PROBE_TIMEOUT_MS },
        (res) => _handleProbeResponse(res, resolve)
      );
      _wireProbeRequest(req, resolve);
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err), data: [] });
    }
  });
}

export async function discover9RouterModels(options: { port?: number; host?: string } = {}): Promise<NineRouterModelEntry[]> {
  const port = options.port || DEFAULT_9ROUTER_PORT;
  const host = options.host || DEFAULT_9ROUTER_HOST;
  const now = Date.now();

  if (port === DEFAULT_9ROUTER_PORT && host === DEFAULT_9ROUTER_HOST && cachedModels && (now - lastFetchTime) < CACHE_TTL_MS) {
    return cachedModels;
  }

  const result = await probe9RouterEndpoint(port, host);
  if (!result.ok || !Array.isArray(result.data)) {
    if (port === DEFAULT_9ROUTER_PORT && host === DEFAULT_9ROUTER_HOST) cachedModels = null;
    return [];
  }

  const models: NineRouterModelEntry[] = [];
  const seen = new Set<string>();
  for (const item of result.data) {
    const rawId = typeof item.id === 'string' ? item.id : '';
    if (!rawId) continue;

    const fullId = rawId.startsWith('9router-')
      ? rawId
      : (rawId.startsWith('9router/') ? `9router-${rawId.slice(8)}` : `9router-${rawId}`);
    if (seen.has(fullId)) continue;
    seen.add(fullId);

    models.push({
      id: fullId,
      model_name: fullId,
      raw_id: rawId,
      bridge: '9router',
      owned_by: typeof item.owned_by === 'string' ? item.owned_by : '9router',
      source: '9router',
      capabilities: item.capabilities || null,
      context_length: item.context_length || null,
      ...(item.imageOutput === true ? { imageOutput: true } : {}),
      ...(typeof item.kind === 'string' ? { kind: item.kind } : {})
    });
  }

  cachedModels = models;
  lastFetchTime = now;
  return models;
}

export async function get9RouterStatus(port: number = DEFAULT_9ROUTER_PORT): Promise<{
  installed: boolean;
  running: boolean;
  port: number;
  base_url: string;
  model_count: number;
  error: string | null;
}> {
  const installed = is9RouterInstalled();
  const probe = await probe9RouterEndpoint(port);
  return {
    installed,
    running: probe.ok,
    port,
    base_url: `http://${DEFAULT_9ROUTER_HOST}:${port}/v1`,
    model_count: probe.ok ? probe.data.length : 0,
    error: probe.ok ? null : (probe.error || 'unreachable')
  };
}

export const COMPATIBLE_SOURCES = [
  { id: 'ollama', label: 'Ollama', host: DEFAULT_9ROUTER_HOST, port: Number(getConfigValue('ollama_port')), provider: 'openai-compatible' },
  { id: 'lmstudio', label: 'LM Studio', host: DEFAULT_9ROUTER_HOST, port: Number(getConfigValue('lmstudio_port')), provider: 'openai-compatible' },
  { id: 'vllm', label: 'vLLM', host: DEFAULT_9ROUTER_HOST, port: Number(getConfigValue('vllm_port')), provider: 'openai-compatible' },
  { id: 'llamacpp', label: 'llama.cpp', host: DEFAULT_9ROUTER_HOST, port: Number(getConfigValue('llamacpp_port')), provider: 'openai-compatible' }
];

function toNineRouterSource(model: NineRouterModelEntry): BridgeSourceEntry {
  const rawId = model.raw_id || model.model_name || model.id;
  return {
    id: model.id,
    model_name: rawId,
    provider: '9router',
    surface: '9router',
    target_url: `http://${DEFAULT_9ROUTER_HOST}:${DEFAULT_9ROUTER_PORT}/v1`,
    has_credentials: false
  };
}

/**
 * Enumerates every live OpenAI-compatible bridge source without returning credentials.
 */
export async function discoverBridgeSources(options: { port?: number; host?: string } = {}): Promise<BridgeSourceEntry[]> {
  const nineRouterModels = await discover9RouterModels(options);
  const models = nineRouterModels.map(toNineRouterSource);

  for (const candidate of COMPATIBLE_SOURCES) {
    const probe = await probeOpenAiCompatibleEndpoint(candidate.port, candidate.host);
    if (!probe.ok) continue;
    for (const item of probe.data as Array<{ id?: unknown }>) {
      if (!item || typeof item.id !== 'string' || !item.id) continue;
      models.push({
        id: `${candidate.id}/${item.id}`,
        model_name: item.id,
        provider: candidate.provider,
        surface: candidate.id,
        target_url: `http://${candidate.host}:${candidate.port}/v1`,
        has_credentials: false
      });
    }
  }

  return models;
}
