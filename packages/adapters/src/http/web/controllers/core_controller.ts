'use strict';

/**
 * Core Web UI routes: system metrics, bridges CRUD + gateway lifecycle, agents CRUD.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import { dbFacade as db, dbBridges, dbSavings, configAccess, swallow } from '@konoha/kernel';
import * as platformUtils from '@konoha/kernel';
import common = require('./common');
import bridgeModelsController = require('./bridge_models_controller');
import csrfHealth = require('./csrf_health');
type BridgeRecord = { name: string; port: number; provider: string; enabled: boolean; targetUrl?: string; apiKey?: string | null; supportsStreamUsage?: boolean };
import type { SdlcTaskRecord } from '@konoha/domain';
import { requireHostModule } from '../../../host_bridges.js';
import type { WebVersionChecker } from '../version_checker.js';

const pathsLib = configAccess.loadBinLib<{ SKILLS_DB_DIR: string; GATEWAY_PORT: number }>('paths');

const { SKILLS_DB_DIR, GATEWAY_PORT } = pathsLib;

const { killProcessOnPort, checkPortActive } = platformUtils;
const { handleBridgesModels, _fetchBridgeModels, _collectBridgeSources } = bridgeModelsController;
const { sendSafeError, sendJson, parseBody, isClientConfigured, spawnGatewayDaemon, validateBridgeTargetUrl, isAuthorizedRequest, discoverClientModels } = common;
const { handleCsrfAndHealth: _handleCsrfAndHealth } = csrfHealth;

type AnyRec = Record<string, unknown>;

interface SystemMetricsState {
  _lastCpuTimes: { idle: number; total: number } | null;
  _lastCpuUsage: { user: number; system: number } | null;
  _lastHrtime: bigint;
}


interface CoreRouteContext {
  broadcastEvent: (event: string, payload?: unknown) => void;
  systemMetrics: SystemMetricsState;
  sessionToken?: unknown;
  previousSessionToken?: unknown;
  previousTokenExpiresAt?: number | null;
  tokenRotatedAt?: number | null;
  tokenTtlMs?: number;
  SERVER_VERSION?: string | null;
  PORT?: unknown;
  deriveCsrfToken?: () => string;
  versionChecker?: WebVersionChecker;
}

function _decodeSegment(res: ServerResponse, raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch (_) {
    sendJson(res, 400, { error: 'Malformed URL parameter' });
    return null;
  }
}

function _computeCpuStats(systemMetrics: SystemMetricsState): { systemCpuPct: number | null; processCpuPct: number | null } {
  const cpuTimesNow = os.cpus().reduce((acc, c) => {
    acc.idle += c.times.idle;
    acc.total += c.times.idle + c.times.user + c.times.nice + c.times.sys + c.times.irq;
    return acc;
  }, { idle: 0, total: 0 });
  let systemCpuPct: number | null = null;
  if (systemMetrics._lastCpuTimes && systemMetrics._lastCpuTimes.total > 0) {
    const idleDelta = cpuTimesNow.idle - systemMetrics._lastCpuTimes.idle;
    const totalDelta = cpuTimesNow.total - systemMetrics._lastCpuTimes.total;
    if (totalDelta > 0) systemCpuPct = Math.round((1 - idleDelta / totalDelta) * 1000) / 10;
  }
  systemMetrics._lastCpuTimes = cpuTimesNow;

  const cpuUsageNow = process.cpuUsage();
  let processCpuPct: number | null = null;
  if (systemMetrics._lastCpuUsage) {
    const userDelta = (cpuUsageNow.user - systemMetrics._lastCpuUsage.user) / 1e6;
    const sysDelta = (cpuUsageNow.system - systemMetrics._lastCpuUsage.system) / 1e6;
    const wallDelta = Number(process.hrtime.bigint() - systemMetrics._lastHrtime) / 1e9;
    if (wallDelta > 0) processCpuPct = Math.round(((userDelta + sysDelta) / wallDelta) * 1000) / 10;
  }
  systemMetrics._lastCpuUsage = cpuUsageNow;
  systemMetrics._lastHrtime = process.hrtime.bigint();
  return { systemCpuPct, processCpuPct };
}

function _collectDiskMounts(): Array<Record<string, unknown>> {
  const diskMounts: Array<Record<string, unknown>> = [];
  if (typeof fs.statfsSync !== 'function') return diskMounts;
  try {
    const diskPaths = [path.parse(os.homedir()).root, path.join(os.homedir(), '.konoha')];
    const seenMounts = new Set<string>();
    for (const mountPath of diskPaths) {
      try {
        const st = fs.statfsSync(mountPath);
        const mountSig = `${st.type}:${st.blocks}:${st.bsize}`;
        if (seenMounts.has(mountSig)) continue;
        seenMounts.add(mountSig);
        const totalBytes = Number(st.blocks) * Number(st.bsize);
        const freeBytes = Number(st.bfree) * Number(st.bsize);
        diskMounts.push({
          mount: mountPath,
          total_bytes: totalBytes,
          free_bytes: freeBytes,
          used_bytes: totalBytes - freeBytes,
          used_pct: totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10 : null
        });
      } catch (err) { swallow(err, 'core_controller#statfsMount'); }
    }
  } catch (err) { swallow(err, 'core_controller#collectDiskMounts'); }
  return diskMounts;
}

function _collectDbFeatures(features: AnyRec): void {
  try {
    const conn = db.getConnection(null, false);
    try {
      // COUNT(*) aggregates always return a row; `?.` only narrows the typed result.
      features.agents = Number(conn.prepare('SELECT COUNT(*) as c FROM agents').get()?.c) || 0;
      features.agent_names = conn.prepare('SELECT name FROM agents ORDER BY name').all().map((r: AnyRec) => r.name);
      features.skills = Number(conn.prepare('SELECT COUNT(*) as c FROM skills').get()?.c) || 0;
      features.skills_by_type = conn.prepare('SELECT type, COUNT(*) as c FROM skills GROUP BY type ORDER BY c DESC').all()
        .reduce((acc: AnyRec, r: AnyRec) => { acc[r.type as string] = r.c; return acc; }, {});
      try {
        features.vectors_total_chunks = Number(conn.prepare('SELECT COUNT(*) as c FROM skill_chunks').get()?.c) || 0;
        features.vectorized_skills = Number(conn.prepare('SELECT count(DISTINCT skill_name) as c FROM skill_chunks WHERE embedding IS NOT NULL').get()?.c) || 0;
        features.embedded_chunks = Number(conn.prepare('SELECT count(*) as c FROM skill_chunks WHERE embedding IS NOT NULL').get()?.c) || 0;
      } catch (_) { features.vectors_total_chunks = 0; features.vectorized_skills = 0; features.embedded_chunks = 0; }
      try {
        features.persona_memories = Number(conn.prepare('SELECT COUNT(*) as c FROM persona_memories').get()?.c) || 0;
        features.persona_projects = Number(conn.prepare('SELECT COUNT(DISTINCT project_hash) as c FROM persona_memories').get()?.c) || 0;
      } catch (_) { features.persona_memories = 0; features.persona_projects = 0; }
    } finally {
      try { conn.close(); } catch (err) { swallow(err, 'core_controller#dbFeaturesClose'); }
    }
  } catch (err) { swallow(err, 'core_controller#collectDbFeatures'); }
}

async function _collectBridgeFeatures(features: AnyRec): Promise<void> {
  try {
    const bridges = dbBridges.listBridges();
    const bridgeStatuses = await Promise.all(bridges.map(async (b) => ({
      name: b.name,
      port: b.port,
      provider: b.provider,
      enabled: b.enabled !== false,
      running: await checkPortActive(b.port)
    })));
    features.bridges_total = bridges.length;
    features.bridges_enabled = bridges.filter(b => b.enabled !== false).length;
    features.bridges_running = bridgeStatuses.filter(b => b.running).length;
    features.bridges_detail = bridgeStatuses;
  } catch (err) { swallow(err, 'core_controller#collectBridgeFeatures'); }
}

function _collectSdlcAndClientFeatures(features: AnyRec): void {
  try {
    const { workflowKageSdlcManager: sdlcManager } = require('@konoha/domain');
    const tasks = sdlcManager.listTasks({ limit: 500 });
    features.sdlc_total = tasks.length;
    features.sdlc_by_status = tasks.reduce((acc: AnyRec, t: SdlcTaskRecord) => {
      const status = String(t.status || '');
      acc[status] = (Number(acc[status]) || 0) + 1;
      return acc;
    }, {} as AnyRec);
    // `verified` is a legacy/optional DB column read defensively (true or 1).
    features.sdlc_verified = tasks.filter((t: { verified?: boolean | number }) => t.verified === true || t.verified === 1).length;
    const sdlcConfig = sdlcManager.getProjectSdlcConfig(process.cwd());
    features.sdlc_dor_mode = sdlcConfig.dor_mode;
    features.sdlc_review_mode = sdlcConfig.review_mode;
  } catch (err) { swallow(err, 'core_controller#collectSdlcFeatures'); }

  const clientDefs = [
    { id: 'antigravity', name: 'Antigravity' }, { id: 'cursor', name: 'Cursor' },
    { id: 'claudecode', name: 'Claude Code' }, { id: 'opencode', name: 'OpenCode' },
    { id: 'commandcode', name: 'CommandCode' }, { id: 'codex', name: 'Codex' },
    { id: 'pi', name: 'Pi' }, { id: 'omp', name: 'OMP' }
  ];
  features.clients_detail = clientDefs.map(c => ({ name: c.name, configured: isClientConfigured(c.id) }));
  features.clients_configured = (features.clients_detail as Array<{ configured: boolean }>).filter(c => c.configured).length;
  features.clients_total = clientDefs.length;
}

/**
 * Preserve "no data" (null) instead of coercing it to a real-looking zero.
 * A genuine 0 survives as 0; anything unmeasurable stays null.
 */
function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function _collectSavingsFeatures(features: AnyRec): void {
  try {
    const report = dbSavings.getSavingsReport();
    features.savings_today_tokens = Number(report.today?.tokens) || 0;
    features.savings_today_calls = Number(report.today?.calls) || 0;
    features.savings_today_pct = toNullableNumber(report.today?.pct);
    features.savings_7d_tokens = Number(report.last7days?.tokens) || 0;
    features.savings_7d_calls = Number(report.last7days?.calls) || 0;
    features.savings_7d_pct = toNullableNumber(report.last7days?.pct);
    features.savings_alltime_tokens = Number(report.alltime?.tokens) || 0;
    features.savings_alltime_calls = Number(report.alltime?.calls) || 0;
    features.savings_alltime_pct = toNullableNumber(report.alltime?.pct);
    const netAllTime = report.alltime?.net_saved_usd;
    features.savings_alltime_usd = typeof netAllTime === 'number' && Number.isFinite(netAllTime) ? netAllTime : null;
  } catch (err) { swallow(err, 'core_controller#collectSavingsFeatures'); }
  const searxngDir = path.join(os.homedir(), '.konoha', 'searxng');
  features.search_engine_active = fs.existsSync(path.join(searxngDir, 'best_instance.json'));
}

async function _collectGpuMetrics(): Promise<AnyRec> {
  try {
    const { gpuTelemetry: gpuMod } = require('@konoha/kernel');
    if (typeof gpuMod.getGpuTelemetryAsync === 'function') return await gpuMod.getGpuTelemetryAsync();
    return gpuMod.getGpuTelemetry();
  } catch (err) {
    return { available: false, reason: 'probe_failed', detail: err instanceof Error ? err.message : String(err) };
  }
}

async function _handleSystemMetrics(
  req: IncomingMessage,
  res: ServerResponse,
  sessionToken: string,
  systemMetrics: SystemMetricsState,
  versionChecker?: WebVersionChecker
): Promise<boolean> {
  const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress || '');
  if (!isLoopback && !isAuthorizedRequest(req, sessionToken)) {
    return sendJson(res, 401, { error: 'Unauthorized: Authentication required to view system metrics' });
  }

  const { systemCpuPct, processCpuPct } = _computeCpuStats(systemMetrics);
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const mem = process.memoryUsage();
  const loadAvg = os.platform() === 'win32' ? null : os.loadavg();
  let dbSizeBytes: number | null = null;
  try { dbSizeBytes = fs.statSync(db.DB_PATH).size; } catch (err) { swallow(err, 'core_controller#statDbSize'); }

  const features: AnyRec = {};
  _collectDbFeatures(features);
  _collectSdlcAndClientFeatures(features);
  _collectSavingsFeatures(features);
  const [, gpu] = await Promise.all([
    _collectBridgeFeatures(features),
    _collectGpuMetrics()
  ]);

  return sendJson(res, 200, {
    timestamp: new Date().toISOString(),
    system: {
      cpu: {
        count: os.cpus().length,
        model: (os.cpus()[0]?.model || '').trim(),
        system_pct: systemCpuPct,
        process_pct: processCpuPct,
        load_avg_1m: loadAvg ? Math.round(loadAvg[0] * 100) / 100 : null,
        load_avg_5m: loadAvg ? Math.round(loadAvg[1] * 100) / 100 : null,
        load_avg_15m: loadAvg ? Math.round(loadAvg[2] * 100) / 100 : null
      },
      memory: {
        total_bytes: totalMem,
        free_bytes: freeMem,
        used_bytes: totalMem - freeMem,
        used_pct: Math.round(((totalMem - freeMem) / totalMem) * 1000) / 10,
        process_rss_bytes: mem.rss,
        process_heap_used_bytes: mem.heapUsed,
        process_heap_total_bytes: mem.heapTotal,
        process_external_bytes: mem.external
      },
      disk: { mounts: _collectDiskMounts(), db_size_bytes: dbSizeBytes },
      gpu,
      uptime_seconds: Math.round(process.uptime()),
      os_uptime_seconds: Math.round(os.uptime()),
      platform: os.platform(),
      arch: os.arch(),
      hostname: os.hostname(),
      node: process.version
    },
    features,
    version_status: versionChecker ? versionChecker.getSnapshot() : null
  });
}

async function _handleVersionStatus(
  req: IncomingMessage,
  res: ServerResponse,
  sessionToken: string,
  parsedUrl: URL | undefined,
  versionChecker: WebVersionChecker | undefined,
  serverVersion: unknown
): Promise<boolean> {
  const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress || '');
  if (!isLoopback && !isAuthorizedRequest(req, sessionToken)) {
    return sendJson(res, 401, { error: 'Unauthorized: Authentication required to view version status' });
  }
  const refresh = parsedUrl?.searchParams?.get('refresh') === '1';
  if (versionChecker) {
    const status = refresh
      ? await versionChecker.refreshNow({ force: true })
      : versionChecker.getSnapshot();
    return sendJson(res, 200, status);
  }
  const cleanVer = String(serverVersion || '').trim().replace(/^v+/, '');
  return sendJson(res, 200, {
    current_version: cleanVer,
    latest_version: null,
    update_available: false,
    checked_at: null,
    source: 'none',
    upgrade_command: 'konoha upgrade'
  });
}

function _updateBridge(bridgeName: string, body: AnyRec): string | null {
  if (Object.prototype.hasOwnProperty.call(body, 'supports_stream_usage')) {
    dbBridges.setStreamUsage(bridgeName, body.supports_stream_usage);
  }
  const hasPort = body.port !== undefined && body.port !== null && body.port !== '';
  let parsedPort: number | undefined;
  if (hasPort) {
    parsedPort = Number(body.port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return 'Invalid bridge port (expected integer 1-65535)';
    }
  }
  if (body.target_url) {
    const check = validateBridgeTargetUrl(body.target_url);
    if (!check.ok) return check.reason || 'Invalid bridge target URL';
  }
  const hasConfigPatch =
    hasPort ||
    body.provider !== undefined ||
    body.target_url !== undefined ||
    body.api_key !== undefined;
  if (!hasConfigPatch) {
    if (typeof body.enabled === 'boolean') {
      dbBridges.setEnabled(bridgeName, body.enabled);
    }
    return null;
  }
  const existing = dbBridges.listBridges().find((b) => b.name === bridgeName);
  const nextPort = hasPort ? parsedPort : existing?.port;
  if (!Number.isInteger(nextPort) || (nextPort as number) < 1 || (nextPort as number) > 65535) {
    return 'Invalid bridge port (expected integer 1-65535)';
  }
  const nextProvider = body.provider !== undefined
    ? String(body.provider).trim()
    : String(existing?.provider || '').trim();
  if (!nextProvider) {
    return 'Bridge provider is required';
  }
  dbBridges.upsertBridge({
    name: bridgeName,
    port: nextPort as number,
    provider: nextProvider,
    enabled: typeof body.enabled === 'boolean' ? body.enabled : (existing ? Boolean(existing.enabled) : true),
    target_url: body.target_url !== undefined ? (body.target_url ? String(body.target_url) : null) : undefined,
    api_key: body.api_key !== undefined ? (body.api_key ? String(body.api_key) : null) : undefined,
    supports_stream_usage: typeof body.supports_stream_usage === 'boolean' ? body.supports_stream_usage : undefined
  });
  return null;
}

async function _handleBridges(req: IncomingMessage, res: ServerResponse, pathname: string, method: string, broadcastEvent: (event: string, payload?: unknown) => void): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/v1/bridges') {
    try {
      const bridges: Array<AnyRec> = dbBridges.listBridges().map(b => {
        const { apiKey, ...safeBridge } = b as BridgeRecord;
        (safeBridge as AnyRec).has_key = Boolean(apiKey);
        return safeBridge as AnyRec;
      });
      return sendJson(res, 200, bridges);
    } catch (err) {
      return sendSafeError(res, err, 'core#fail');
    }
  }

  if (method === 'POST' && pathname === '/api/v1/bridges') {
    try {
      const body = (await parseBody(req)) ?? {};
      if (!body.name || !body.port || !body.provider) {
        return sendJson(res, 400, { error: 'Missing required fields: name, port, provider' });
      }
      const parsedPort = Number(body.port);
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        return sendJson(res, 400, { error: 'Invalid bridge port (expected integer 1-65535)' });
      }
      if (body.target_url) {
        const check = validateBridgeTargetUrl(body.target_url);
        if (!check.ok) return sendJson(res, 400, { error: check.reason });
      }
      dbBridges.upsertBridge({
        name: String(body.name), port: parsedPort, provider: String(body.provider),
        enabled: body.enabled !== false, target_url: body.target_url ? String(body.target_url) : null,
        api_key: body.api_key ? String(body.api_key) : null, supports_stream_usage: typeof body.supports_stream_usage === 'boolean' ? body.supports_stream_usage : undefined
      });
      broadcastEvent('bridges_updated', { action: 'create', name: body.name });
      return sendJson(res, 201, { ok: true, name: body.name });
    } catch (err) {
      return sendSafeError(res, err, 'core#fail');
    }
  }

  if (method === 'PATCH' && pathname.startsWith('/api/v1/bridges/')) {
    const bridgeName = _decodeSegment(res, pathname.slice('/api/v1/bridges/'.length));
    if (bridgeName === null) return true;
    try {
      const body = (await parseBody(req)) ?? {};
      const errReason = _updateBridge(bridgeName, body);
      if (errReason) return sendJson(res, 400, { error: errReason });
      broadcastEvent('bridges_updated', { action: 'update', name: bridgeName });
      return sendJson(res, 200, { ok: true, name: bridgeName });
    } catch (err) {
      return sendSafeError(res, err, 'core#fail');
    }
  }

  if (method === 'DELETE' && pathname.startsWith('/api/v1/bridges/')) {
    const bridgeName = _decodeSegment(res, pathname.slice('/api/v1/bridges/'.length));
    if (bridgeName === null) return true;
    try {
      dbBridges.deleteBridge(bridgeName);
      broadcastEvent('bridges_updated', { action: 'delete', name: bridgeName });
      return sendJson(res, 200, { ok: true, name: bridgeName });
    } catch (err) {
      return sendSafeError(res, err, 'core#fail');
    }
  }

  if (method === 'GET' && pathname === '/api/v1/bridges/status') {
    try {
      const bridges = dbBridges.listBridges();
      const gatewayRunning = await checkPortActive(GATEWAY_PORT);
      const bridgeStatuses = await Promise.all(bridges.map(async (b) => ({
        name: b.name, port: b.port, provider: b.provider, enabled: Boolean(b.enabled),
        target_url: b.targetUrl, running: await checkPortActive(b.port)
      })));
      const sources = await _collectBridgeSources();
      return sendJson(res, 200, { router_port: GATEWAY_PORT, gateway_running: gatewayRunning, bridges: bridgeStatuses, sources });
    } catch (err) {
      return sendSafeError(res, err, 'core#fail');
    }
  }
  return false;
}

async function _stopGatewayProcess(): Promise<void> {
  const pidFile = path.join(SKILLS_DB_DIR, 'bridge.pid');
  if (fs.existsSync(pidFile)) {
    const pid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    if (Number.isFinite(pid) && pid > 0) {
      try { process.kill(pid, 'SIGTERM'); } catch (err) { swallow(err, 'core_controller#killGatewayPid'); }
    }
  }
  await killProcessOnPort(GATEWAY_PORT);
  if (fs.existsSync(pidFile)) {
    try { fs.unlinkSync(pidFile); } catch (err) { swallow(err, 'core_controller#unlinkGatewayPid'); }
  }
}

async function _handleGateway(req: IncomingMessage, res: ServerResponse, pathname: string, sessionToken: string): Promise<boolean> {
  const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress || '');
  if (!isLoopback && !isAuthorizedRequest(req, sessionToken)) {
    return sendJson(res, 401, { error: 'Unauthorized: Authentication required for gateway lifecycle' });
  }

  if (pathname === '/api/v1/bridges/gateway/start') {
    try {
      if (await checkPortActive(GATEWAY_PORT)) {
        return sendJson(res, 200, { status: 'already_running', port: GATEWAY_PORT, gateway_running: true });
      }
      const child = spawnGatewayDaemon();
      await new Promise(r => setTimeout(r, 1200));
      const nowRunning = await checkPortActive(GATEWAY_PORT);
      return sendJson(res, 200, { status: nowRunning ? 'started' : 'starting', port: GATEWAY_PORT, gateway_running: nowRunning, pid: child.pid });
    } catch (err) {
      return sendSafeError(res, err, 'core#fail');
    }
  }

  if (pathname === '/api/v1/bridges/gateway/stop') {
    try {
      await _stopGatewayProcess();
      const stillRunning = await checkPortActive(GATEWAY_PORT);
      if (stillRunning) {
        return sendJson(res, 500, { error: `Failed to stop bridge proxy gateway: port ${GATEWAY_PORT} remains active`, gateway_running: true });
      }
      return sendJson(res, 200, { status: 'stopped', port: GATEWAY_PORT, gateway_running: false });
    } catch (err) {
      return sendSafeError(res, err, 'core#gatewayStatus', { gateway_running: await checkPortActive(GATEWAY_PORT) });
    }
  }

  if (pathname === '/api/v1/bridges/gateway/restart') {
    try {
      await _stopGatewayProcess();
      await new Promise(r => setTimeout(r, 400));
      const child = spawnGatewayDaemon();
      await new Promise(r => setTimeout(r, 1200));
      const nowRunning = await checkPortActive(GATEWAY_PORT);
      return sendJson(res, 200, { status: nowRunning ? 'running' : 'starting', port: GATEWAY_PORT, gateway_running: nowRunning, pid: child.pid });
    } catch (err) {
      return sendSafeError(res, err, 'core#fail');
    }
  }
  return false;
}

async function _handleEmbedSkill(req: IncomingMessage, res: ServerResponse, pathname: string, broadcastEvent: (event: string, payload?: unknown) => void): Promise<boolean> {
  const parts = pathname.slice('/api/v1/agents/'.length).split('/skills/');
  if (parts.length !== 2) return false;
  const agentName = _decodeSegment(res, parts[0]);
  if (agentName === null) return true;
  const skillName = _decodeSegment(res, parts[1]);
  if (skillName === null) return true;
  try {
    const body = (await parseBody(req)) ?? {};
    if (body.embedded) agentManager.embedSkill(agentName, skillName);
    else agentManager.unembedSkill(agentName, skillName);
    broadcastEvent('agents_updated', { agent: agentName, skill: skillName, embedded: body.embedded });
    return sendJson(res, 200, { ok: true, agent: agentName, skill: skillName, embedded: body.embedded });
  } catch (err) {
    return sendSafeError(res, err, 'core#fail');
  }
}

async function _handleCreateAgent(req: IncomingMessage, res: ServerResponse, broadcastEvent: (event: string, payload?: unknown) => void): Promise<boolean> {
  try {
    const body = (await parseBody(req)) ?? {};
    if (!body.name || !String(body.name).trim()) return sendJson(res, 400, { error: 'Subagent "name" is required' });
    const created = agentManager.createSubagent(String(body.name).trim(), {
      manual: true, title: body.title, purpose: body.purpose, description: body.description,
      instructions: body.instructions, icon: body.icon, skills: Array.isArray(body.skills) ? body.skills : [],
      model: body.model || null
    });
    const createdAgent = created as { name: string };
    if (body.model) {
      agentManager.updateAgentModel(createdAgent.name, String(body.model));
    }
    broadcastEvent('agents_updated', { action: 'create', agent: createdAgent.name });
    return sendJson(res, 201, { ok: true, agent: createdAgent });
  } catch (err) {
    if (err && typeof err === 'object' && 'statusCode' in err) return sendSafeError(res, err, 'core#fail');
    return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

async function _handleUpdateAgent(req: IncomingMessage, res: ServerResponse, pathname: string, broadcastEvent: (event: string, payload?: unknown) => void): Promise<boolean> {
  const agentName = _decodeSegment(res, pathname.slice('/api/v1/agents/'.length));
  if (agentName === null) return true;
  try {
    const body = (await parseBody(req)) ?? {};
    const updated = agentManager.updateAgent(agentName, body);
    broadcastEvent('agents_updated', { action: 'update', agent: agentName });
    return sendJson(res, 200, { ok: true, agent: updated });
  } catch (err) {
    if (err && typeof err === 'object' && 'statusCode' in err) return sendSafeError(res, err, 'core#fail');
    return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

async function _handleUpdateAgentModel(req: IncomingMessage, res: ServerResponse, pathname: string, broadcastEvent: (event: string, payload?: unknown) => void): Promise<boolean> {
  const agentName = _decodeSegment(res, pathname.slice('/api/v1/agents/'.length, -'/model'.length));
  if (agentName === null) return true;
  try {
    const body = (await parseBody(req)) ?? {};
    if (typeof body.model !== 'string' && body.model !== null) {
      return sendJson(res, 400, { error: 'Field "model" must be a string or null' });
    }
    agentManager.updateAgentModel(agentName, body.model);
    broadcastEvent('agents_updated', { agent: agentName, model: body.model });
    return sendJson(res, 200, { ok: true, agent: agentName, model: body.model });
  } catch (err) {
    return sendSafeError(res, err, 'core#fail');
  }
}

function _handleDeleteAgent(res: ServerResponse, pathname: string, broadcastEvent: (event: string, payload?: unknown) => void): boolean {
  const agentName = _decodeSegment(res, pathname.slice('/api/v1/agents/'.length));
  if (agentName === null) return true;
  try {
    agentManager.deleteAgent(agentName);
    broadcastEvent('agents_updated', { agent: agentName, action: 'delete' });
    return sendJson(res, 200, { ok: true, deleted: agentName });
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

async function _handleAgents(req: IncomingMessage, res: ServerResponse, pathname: string, method: string, broadcastEvent: (event: string, payload?: unknown) => void): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/v1/agents') {
    try {
      return sendJson(res, 200, agentManager.loadAgents());
    } catch (err) {
      return sendSafeError(res, err, 'core#fail');
    }
  }
  if (method === 'POST' && pathname === '/api/v1/agents') {
    return await _handleCreateAgent(req, res, broadcastEvent);
  }
  if (method === 'PUT' && pathname.startsWith('/api/v1/agents/')) {
    return await _handleUpdateAgent(req, res, pathname, broadcastEvent);
  }
  if (method === 'PATCH' && pathname.startsWith('/api/v1/agents/') && pathname.endsWith('/model')) {
    return await _handleUpdateAgentModel(req, res, pathname, broadcastEvent);
  }
  if (method === 'PATCH' && pathname.startsWith('/api/v1/agents/')) {
    const embedRes = await _handleEmbedSkill(req, res, pathname, broadcastEvent);
    if (embedRes !== false) return embedRes;
  }
  if (method === 'DELETE' && pathname.startsWith('/api/v1/agents/')) {
    return _handleDeleteAgent(res, pathname, broadcastEvent);
  }
  return false;
}

// agent_manager is still plain CommonJS (src/agent_manager.js): a static require compiled
// into dist/web/controllers/ would miss it, so resolve it lazily the way
// hitl_picker_server.ts / model_router.ts do for their JS siblings.
type AgentManagerModule = Record<string, unknown>;
let _agentManager: AgentManagerModule | null = null;
function loadAgentManager(): AgentManagerModule {
  if (!_agentManager) {
    _agentManager = requireHostModule<AgentManagerModule>('agent_manager');
  }
  return _agentManager;
}
type AgentManagerApi = Record<string, (...args: unknown[]) => unknown>;
// Lazy proxy so the agent manager module loads on first property access, not at import time.
const agentManager: AgentManagerApi = new Proxy({} as AgentManagerApi, {
  get(_t, prop) {
    const loaded: AnyRec = loadAgentManager();
    return typeof prop === 'string' || typeof prop === 'number' ? loaded[prop] : undefined;
  }
});

async function handleCoreRoutes(req: IncomingMessage, res: ServerResponse, ctx: CoreRouteContext, parsedUrl: URL, ...rest: unknown[]): Promise<boolean> {
  const [pathname, method] = rest as [string, string];
  const { broadcastEvent, systemMetrics } = ctx;
  // `isAuthorizedRequest` accepts a bare token or the same validator csrf_health builds;
  // a request already authenticated by session cookie is accepted without it.
  const sessionToken = String(ctx.sessionToken == null ? '' : ctx.sessionToken);

  const csrfOrHealth = _handleCsrfAndHealth(req, res, pathname, method, ctx);
  if (csrfOrHealth !== false) return csrfOrHealth;

  if (method === 'GET' && pathname === '/api/v1/system/metrics') {
    return await _handleSystemMetrics(req, res, sessionToken, systemMetrics, ctx.versionChecker);
  }
  if (method === 'GET' && pathname === '/api/v1/version') {
    return await _handleVersionStatus(req, res, sessionToken, parsedUrl, ctx.versionChecker, ctx.SERVER_VERSION);
  }

  if (pathname === '/api/v1/bridges' || pathname.startsWith('/api/v1/bridges/')) {
    if (pathname.startsWith('/api/v1/bridges/gateway/')) {
      return await _handleGateway(req, res, pathname, sessionToken);
    }
    if (pathname === '/api/v1/bridges/models') {
      return await handleBridgesModels(res, pathname);
    }
    const bridgeRes = await _handleBridges(req, res, pathname, method, broadcastEvent);
    if (bridgeRes !== false) return bridgeRes;
  }

  if (method === 'GET' && (pathname === '/api/v1/models' || pathname === '/api/v1/9router/status' || pathname === '/api/v1/router/status')) {
    return await handleBridgesModels(res, pathname);
  }

  if (pathname === '/api/v1/agents' || pathname.startsWith('/api/v1/agents/')) {
    return await _handleAgents(req, res, pathname, method, broadcastEvent);
  }

  return false;
}

const discoverModelsWrapper = (discoverClientModels as unknown) as () => Array<Record<string, unknown>>;

export {
  discoverModelsWrapper as discoverClientModels,
  handleCoreRoutes
};
