'use strict';
import type { IncomingMessage, ServerResponse } from 'node:http';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { requireHostModule } = require('../../../host_bridges.js');
const doctor = requireHostModule('doctor');
const { dbSavings, vectorPipeline, dbFacade: db, swallow, vectorSearch } = require('@konoha/kernel');
const { codeIntelIndexer, codeIntelStore, codeIntelTools, queueInbox: inbox } = require('@konoha/domain');
const {
  sendSafeError,
  sendJson,
  parseBody
} = require('./common');
const {
  handleTelegramRoutes,
  handleWebhookRoutes
} = require('./services_integrations');

function _detectDocsFromText(text: string): { error?: string; [key: string]: unknown } {
  const cryptoMod = require('crypto') as typeof import('crypto');
  const tmpFile = path.join(os.tmpdir(), `konoha_docs_detect_${process.pid}_${cryptoMod.randomUUID()}.txt`);
  fs.writeFileSync(tmpFile, text, 'utf8');
  try {
    const { workflowKageDocsAiDetector: { detectDocsAi } } = require('@konoha/domain');
    return detectDocsAi(tmpFile);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (err) { swallow(err, 'services_controller#unlinkTmpDocs'); }
  }
}

function _resolveHomeTarget(
  candidate: string,
  requireFile: boolean
): { path?: string; error?: string } {
  const resolved = path.resolve(candidate);
  let real: string;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    return { error: `Target not found: ${candidate}` };
  }
  const resolvedHome = path.resolve(os.homedir());
  let home = resolvedHome;
  try {
    home = fs.realpathSync(resolvedHome);
  } catch {
    home = resolvedHome;
  }
  if (real !== home && !real.startsWith(home + path.sep)) {
    return { error: 'Target path must reside within home directory' };
  }
  try {
    const st = fs.statSync(real);
    if (requireFile && !st.isFile()) {
      return { error: `Target must be an existing file: ${candidate}` };
    }
    if (!requireFile && !st.isFile() && !st.isDirectory()) {
      return { error: `Target must be a file or directory: ${candidate}` };
    }
  } catch {
    return { error: `Target not found: ${candidate}` };
  }
  return { path: real };
}

async function _handleDetectAiGet(res: ServerResponse, parsedUrl: URL): Promise<boolean> {
  const target = (parsedUrl.searchParams.get('target') || parsedUrl.searchParams.get('path') || parsedUrl.searchParams.get('url') || '').trim();
  if (!target) return sendJson(res, 400, { error: 'Missing required query parameter: target (site directory path or http(s) URL)' });
  try {
    let scanTarget = target;
    if (!/^https?:\/\//i.test(target)) {
      const homeCheck = _resolveHomeTarget(target, false);
      if (!homeCheck.path) return sendJson(res, 400, { error: homeCheck.error || 'Target path rejected' });
      scanTarget = homeCheck.path;
    }
    const { workflowJoninAiDetector: { detectWebsiteAiAsync } } = require('@konoha/domain');
    const result = await detectWebsiteAiAsync(scanTarget);
    return sendJson(res, result?.error ? 400 : 200, result);
  } catch (err) {
    return sendSafeError(res, err, 'services_controller#fail');
  }
}

function _handleDetectDocsGet(res: ServerResponse, parsedUrl: URL): boolean {
  const filePath = (parsedUrl.searchParams.get('file_path') || parsedUrl.searchParams.get('path') || parsedUrl.searchParams.get('target') || '').trim();
  if (!filePath) return sendJson(res, 400, { error: 'Missing required query parameter: file_path (document file path)' });
  try {
    const homeCheck = _resolveHomeTarget(filePath, true);
    if (!homeCheck.path) return sendJson(res, 400, { error: homeCheck.error || 'Document path rejected' });
    const { workflowKageDocsAiDetector: { detectDocsAi } } = require('@konoha/domain');
    const result = detectDocsAi(homeCheck.path);
    return sendJson(res, result?.error ? 400 : 200, result);
  } catch (err) {
    return sendSafeError(res, err, 'services_controller#fail');
  }
}

async function _handleAiDetect(req: IncomingMessage, res: ServerResponse, pathname: string, method: string, parsedUrl: URL): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/v1/detect-ai') return _handleDetectAiGet(res, parsedUrl);
  if (method === 'GET' && pathname === '/api/v1/detect-docs') return _handleDetectDocsGet(res, parsedUrl);

  if (method === 'POST' && pathname === '/api/v1/detect-docs/text') {
    try {
      const body = await parseBody(req) as { text?: unknown } | null;
      const text = body?.text ? String(body.text).trim() : '';
      if (!text) return sendJson(res, 400, { error: 'Missing required field: text' });
      const detectResult = _detectDocsFromText(text);
      return sendJson(res, detectResult?.error ? 400 : 200, detectResult);
    } catch (err) {
      return sendSafeError(res, err, 'services_controller#fail');
    }
  }
  return false;
}

function _handleToolsCatalog(res: ServerResponse, pathname: string, method: string): boolean {
  if (method !== 'GET' || pathname !== '/api/v1/tools') return false;
  try {
    const router = requireHostModule('file_tools_router');
    const tools: string[] = router.listToolSchemas().map((tool: { name: string }) => tool.name);
    const { loadManifest } = requireHostModule('mcp/manifest');
    const manifest = loadManifest();
    const manifestNames: string[] = (manifest.tools || []).map((tool: string | { name?: string }) => (typeof tool === 'string' ? tool : tool.name || ''));
    const deprecated = manifestNames.filter((name: string) => !tools.includes(name));
    return sendJson(res, 200, { count: tools.length, tools, deprecated });
  } catch (err) {
    return sendSafeError(res, err, 'services_controller#fail');
  }
}

function _handleDocsDrift(res: ServerResponse, pathname: string, method: string): boolean {
  if (method !== 'GET' || pathname !== '/api/v1/docs/drift') return false;
  try {
    const { docsFreshness: { collectDocsDrift } } = require('@konoha/kernel');
    return sendJson(res, 200, collectDocsDrift());
  } catch (err) {
    return sendSafeError(res, err, 'services_controller#fail');
  }
}

type SavingsBucket = Record<string, unknown> & { pct?: unknown; bytes?: unknown; tokens?: unknown };
type SavingsReport = Record<string, unknown> & { today?: SavingsBucket; last7days?: SavingsBucket; alltime?: SavingsBucket };

function _buildSavingsResponse(report: SavingsReport): Record<string, unknown> {
  const pct = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const parsed = parseInt(String(v), 10);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const shape = (stats: SavingsBucket | undefined) => ({
    ...stats,
    pct_saved: pct(stats?.pct),
    tokens_saved_bytes: stats?.bytes ?? 0,
    tokens_saved_approx: stats?.tokens ?? 0
  });
  const today = shape(report.today);
  const last7Days = shape(report.last7days);
  const allTime = shape(report.alltime);
  const avgPct = today.pct_saved ?? last7Days.pct_saved ?? allTime.pct_saved ?? null;
  const combined = {
    today, last_7_days: last7Days, last7days: last7Days,
    all_time: allTime, alltime: allTime, avg_pct: avgPct
  };
  return { ...report, today, last7days: last7Days, last_7_days: last7Days, alltime: allTime, all_time: allTime, combined };
}

function _handleSavings(res: ServerResponse, pathname: string, method: string): boolean {
  if (method !== 'GET' || pathname !== '/api/v1/savings') return false;
  try {
    return sendJson(res, 200, _buildSavingsResponse(dbSavings.getSavingsReport()));
  } catch (err) {
    return sendSafeError(res, err, 'services_controller#fail');
  }
}

function _clampCodeIntelLimit(raw: unknown): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 10;
  return Math.max(1, Math.min(Math.floor(parsed), 50));
}

function _sendCodeIntelError(res: ServerResponse, err: unknown): boolean {
  const msg: string = String((err && (err as { message?: string }).message) || 'Code intelligence request failed');
  const isClientError = /required|outside|invalid|not found|not a directory|must be/i.test(msg);
  return sendJson(res, isClientError ? 400 : 500, { error: msg });
}

function _normalizeCodeIntelPath(pathname: string): string {
  if (pathname.startsWith('/api/v1/code-intel/')) {
    return `/api/v1/code/${pathname.slice('/api/v1/code-intel/'.length)}`;
  }
  if (pathname === '/api/v1/code-intel') return '/api/v1/code/status';
  return pathname;
}

function _buildCodeStatusSummary(rawStatus: Record<string, unknown>) {
  const roots = Array.isArray(rawStatus.roots) ? (rawStatus.roots as Array<Record<string, unknown>>) : [];
  let freshRoots = 0;
  let staleRoots = 0;
  let failedRoots = 0;
  let failedFiles = 0;
  let totalFiles = 0;
  let totalSymbols = 0;
  let totalChunks = 0;
  for (const r of roots) {
    const st = String(r.status || '');
    const f = Number(r.files || 0);
    const s = Number(r.symbols || 0);
    const c = Number(r.chunks || 0);
    totalFiles += f;
    totalSymbols += s;
    totalChunks += c;
    if (st === 'fresh' || st === 'ready') freshRoots += 1;
    else if (st === 'failed') { failedRoots += 1; failedFiles += f; }
    else staleRoots += 1;
  }
  return {
    total_roots: roots.length,
    fresh_roots: freshRoots,
    stale_roots: staleRoots,
    failed_roots: failedRoots,
    total_files: totalFiles,
    failed_files: failedFiles,
    total_symbols: totalSymbols,
    total_chunks: totalChunks
  };
}

async function _handleCodeIntel(req: IncomingMessage, res: ServerResponse, rawPathname: string, method: string): Promise<boolean> {
  const pathname = _normalizeCodeIntelPath(rawPathname);
  if (method === 'GET' && pathname === '/api/v1/code/status') {
    try {
      const runtime = vectorPipeline.getRuntimeStatus();
      const rawStatus = codeIntelTools.code_status({}) as Record<string, unknown>;
      return sendJson(res, 200, {
        ...rawStatus,
        ..._buildCodeStatusSummary(rawStatus),
        engine: 'Tree-sitter AST + FTS5 + Granite 97M + MiniLM L-6',
        semantic_enabled: runtime.available,
        semantic_status: runtime.semanticStatus,
        embed_model: runtime.embedModel.repo,
        rerank_model: runtime.rerankModel.repo,
        semantic_reason: runtime.reason
      });
    } catch (err) {
      return sendSafeError(res, err, 'services_controller#fail');
    }
  }
  if (method === 'POST' && pathname === '/api/v1/code/index') {
    try {
      const body = await parseBody(req);
      let targetRoot = typeof body.root === 'string' && body.root.trim() ? body.root.trim() : '';
      if (targetRoot) {
        const homeCheck = _resolveHomeTarget(targetRoot, false);
        if (!homeCheck.path) return sendJson(res, 400, { error: homeCheck.error || 'Target path rejected' });
        targetRoot = homeCheck.path;
        // Web UI indexes any verified home-contained repository even when daemon CWD differs.
        const raw = await codeIntelIndexer.indexRepositoryAsync({
          rootPath: targetRoot,
          conn: codeIntelStore.openConnection(),
          force: body.force === true,
          embed: body.embed === true
        }) as Record<string, unknown>;
        return sendJson(res, 200, {
          root: raw.rootPath,
          root_hash: raw.rootHash,
          status: raw.status,
          verify_mode: raw.verifyMode || 'strict',
          files: raw.files,
          symbols: raw.symbols,
          chunks: raw.chunks,
          edges: raw.edges || 0,
          indexed_now: raw.indexed,
          removed: raw.removed,
          unchanged: raw.skippedUnchanged,
          errors: raw.errors,
          duration_ms: raw.durationMs
        });
      }
      const result = await codeIntelTools.code_index_async({
        force: body.force === true,
        embed: body.embed === true
      });
      return sendJson(res, 200, result);
    } catch (err) {
      return _sendCodeIntelError(res, err);
    }
  }
  if (method === 'POST' && pathname === '/api/v1/code/search') {
    try {
      const body = await parseBody(req);
      const query = String(body.query || body.q || '').trim();
      if (!query) return sendJson(res, 400, { error: 'query is required' });
      const limit = _clampCodeIntelLimit(body.limit);
      const result = await codeIntelTools.code_search_async({
        query,
        root: body.root || body.repo,
        limit,
        ...(body.filter ? { filter: body.filter } : {})
      });
      return sendJson(res, 200, result);
    } catch (err) {
      return _sendCodeIntelError(res, err);
    }
  }
  if (method === 'POST' && pathname === '/api/v1/code/related') {
    try {
      const body = await parseBody(req);
      const file = body.file || body.file_path || body.path;
      const symbol = body.symbol || body.name;
      if (!file && !symbol) {
        return sendJson(res, 400, { error: 'file or symbol is required' });
      }
      const limit = _clampCodeIntelLimit(body.limit);
      const result = await codeIntelTools.code_related_async({
        file,
        symbol,
        root: body.root || body.repo,
        limit,
        ...(body.filter ? { filter: body.filter } : {})
      });
      return sendJson(res, 200, result);
    } catch (err) {
      return _sendCodeIntelError(res, err);
    }
  }
  return false;
}

function _getSearchStatus() {
  const searxngDir = path.join(os.homedir(), '.konoha', 'searxng');
  const bestPath = path.join(searxngDir, 'best_instance.json');
  const instPath = path.join(searxngDir, 'instances_cache.json');
  const logPath = path.join(searxngDir, 'search.log');
  let bestInstance = null;
  let instancesCount = 0;
  let logSize = 0;
  if (fs.existsSync(bestPath)) {
    try { bestInstance = JSON.parse(fs.readFileSync(bestPath, 'utf8')); } catch (_) { /* ignore */ }
  }
  if (fs.existsSync(instPath)) {
    try {
      const insts = JSON.parse(fs.readFileSync(instPath, 'utf8'));
      instancesCount = Array.isArray(insts) ? insts.length : 0;
    } catch (_) { /* ignore */ }
  }
  if (fs.existsSync(logPath)) {
    try { logSize = fs.statSync(logPath).size; } catch (_) { /* ignore */ }
  }
  return {
    provider: 'SearXNG Multi-Source Chain',
    custom_url: process.env.SEARXNG_URL || process.env.KONOHA_SEARXNG_URL || null,
    best_instance: bestInstance ? bestInstance.url : null,
    best_instance_resolved_at: bestInstance ? bestInstance.resolved_at : null,
    cached_candidates_count: instancesCount,
    search_log_size_bytes: logSize,
    fallbacks: ['DuckDuckGo HTML', 'Startpage HTML', 'Wikipedia OpenSearch'],
    zero_api_key: true
  };
}

async function _executeSkillsSearch(cleanQuery: string, numResults: number): Promise<unknown> {
  // vectorSearch imported above
  const conn = db.getConnection(null, false);
  try {
    const skillHits = await vectorSearch.findSkillHybrid(conn, cleanQuery, { topK: numResults });
    const results = (skillHits || []).map((s: { name: string; tags?: string; matched_chunk?: string; type?: string; engine?: string }, idx: number) => ({
      citation_id: idx + 1,
      title: s.name.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
      url: `/skills?q=${encodeURIComponent(s.name)}`,
      snippet: s.tags || s.matched_chunk || `Konoha Skill: ${s.name} (${s.type || 'skill'})`,
      source: `Konoha Skills (${(s.engine || 'fts5').toUpperCase()})`
    }));
    return { status: 'success', query: cleanQuery, source: 'skills', results_count: results.length, results };
  } finally {
    conn.close();
  }
}

async function _executeBlendedSearch(cleanQuery: string, numResults: number, searchDepth: string): Promise<{ status?: string; results: Array<Record<string, unknown>>; results_count?: number }> {
  const webSearch = requireHostModule('mcp/web_search');
  const webPromise = webSearch.runWebSearch(cleanQuery, numResults, searchDepth, 'web_ui', { engine: 'all', blended: true });
  const skillsPromise = (async () => {
    const conn = db.getConnection(null, false);
    try { return await vectorSearch.findSkillHybrid(conn, cleanQuery, { topK: 2 }); } finally { conn.close(); }
  })();

  const [webSettled, skillsSettled] = await Promise.allSettled([webPromise, skillsPromise]);
  let parsed: { status?: string; results: Array<Record<string, unknown>>; results_count?: number } = { status: 'success', results: [] };
  if (webSettled.status === 'fulfilled') {
    try { parsed = JSON.parse(webSettled.value); } catch (_) { parsed = { status: 'success', results: [] }; }
  }
  let formattedSkills: Array<{ title: string; url: string; snippet: string; source: string }> = [];
  if (skillsSettled.status === 'fulfilled' && Array.isArray(skillsSettled.value)) {
    formattedSkills = skillsSettled.value
      .filter((s: { score?: number }) => (s.score || 0) >= 0.3)
      .map((s: { name: string; tags?: string; matched_chunk?: string; type?: string; engine?: string }) => ({
        title: '[Skill] ' + s.name.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
        url: `/skills?q=${encodeURIComponent(s.name)}`,
        snippet: s.tags || s.matched_chunk || `Konoha Skill: ${s.name} (${s.type || 'skill'})`,
        source: `Konoha Skills (${(s.engine || 'fts5').toUpperCase()})`
      }));
  }
  const combined = [...formattedSkills, ...(parsed.results || [])].slice(0, numResults);
  parsed.results = combined.map((item, idx) => ({ ...item, citation_id: idx + 1 }));
  parsed.results_count = parsed.results.length;
  return parsed;
}

async function _handleSearch(req: IncomingMessage, res: ServerResponse, pathname: string, method: string): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/v1/search/status') {
    try { return sendJson(res, 200, _getSearchStatus()); } catch (err) { return sendSafeError(res, err, 'services_controller#fail'); }
  }
  if (method === 'GET' && pathname === '/api/v1/search/logs') {
    try {
      const logPath = path.join(os.homedir(), '.konoha', 'searxng', 'search.log');
      const logs = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).slice(-100).reverse() : [];
      return sendJson(res, 200, { logs, count: logs.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/^Invalid session_id/i.test(msg)) {
        return sendJson(res, 400, { error: msg });
      }
      return sendSafeError(res, err, 'services_controller#fail');
    }
  }
  if (method === 'POST' && pathname === '/api/v1/search') {
    try {
      const body = await parseBody(req) as { query?: unknown; num_results?: unknown; numResults?: unknown; search_depth?: unknown; searchDepth?: unknown; source?: unknown; engine?: unknown };
      const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
      if (!rawQuery) return sendJson(res, 400, { error: 'Search query must be a non-empty string.' });
      const cleanQuery = rawQuery;
      const rawDepth = String(body.search_depth || body.searchDepth || 'standard');
      const numResults = Math.min(Math.max(parseInt(String(body.num_results || body.numResults || 5), 10) || 5, 1), 50);
      const searchDepth = ['standard', 'deep'].includes(rawDepth) ? rawDepth : 'standard';
      const source = String(body.source || body.engine || 'all').toLowerCase();
      if (source === 'skills') return sendJson(res, 200, await _executeSkillsSearch(cleanQuery, numResults));
      if (source === 'all') return sendJson(res, 200, await _executeBlendedSearch(cleanQuery, numResults, searchDepth));
      const webSearch = requireHostModule('mcp/web_search');
      const rawRes = await webSearch.runWebSearch(cleanQuery, numResults, searchDepth, 'web_ui', { engine: source, blended: false });
      let parsed = null;
      try { parsed = JSON.parse(rawRes); } catch (_) { parsed = { status: 'success', results: [] }; }
      return sendJson(res, 200, parsed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/^Invalid session_id/i.test(msg)) {
        return sendJson(res, 400, { error: msg });
      }
      return sendSafeError(res, err, 'services_controller#fail');
    }
  }
  if (method === 'POST' && pathname === '/api/v1/search/clear-cache') {
    try {
      const searxngDir = path.join(os.homedir(), '.konoha', 'searxng');
      const bestPath = path.join(searxngDir, 'best_instance.json');
      const instPath = path.join(searxngDir, 'instances_cache.json');
      let cleared = 0;
      if (fs.existsSync(bestPath)) { fs.unlinkSync(bestPath); cleared++; }
      if (fs.existsSync(instPath)) { fs.unlinkSync(instPath); cleared++; }
      return sendJson(res, 200, { ok: true, cleared });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/^Invalid session_id/i.test(msg)) {
        return sendJson(res, 400, { error: msg });
      }
      return sendSafeError(res, err, 'services_controller#fail');
    }
  }
  return false;
}

async function _handleDoctor(req: IncomingMessage, res: ServerResponse, pathname: string, method: string, broadcastEvent: (event: string, payload: Record<string, unknown>) => void): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/v1/doctor') {
    try { return sendJson(res, 200, doctor.getDiagnostics()); } catch (err) { return sendSafeError(res, err, 'services_controller#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/doctor/repair') {
    try {
      const body = await parseBody(req);
      const report = doctor.runRepairs(body.check || 'all');
      broadcastEvent('doctor_repaired', report);
      return sendJson(res, 200, report);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/^Invalid session_id/i.test(msg)) {
        return sendJson(res, 400, { error: msg });
      }
      return sendSafeError(res, err, 'services_controller#fail');
    }
  }
  return false;
}

async function _handleQueueAndEvents(req: IncomingMessage, res: ServerResponse, route: { pathname: string; method: string; parsedUrl: URL }, ctx: ServicesRoutesContext): Promise<boolean> {
  const { pathname, method, parsedUrl } = route;
  if (method === 'GET' && pathname === '/api/v1/queue/prompts') {
    try {
      // inbox imported above
      const limit = parseInt(parsedUrl.searchParams.get('limit') || '20', 10);
      const status = parsedUrl.searchParams.get('status') || null;
      return sendJson(res, 200, { ok: true, prompts: inbox.listPrompts({ limit, status }) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/^Invalid session_id/i.test(msg)) {
        return sendJson(res, 400, { error: msg });
      }
      return sendSafeError(res, err, 'services_controller#fail');
    }
  }
  if (method === 'POST' && pathname === '/api/v1/queue/prompts') {
    try {
      // inbox imported above
      const body = await parseBody(req) as { prompt?: unknown; source?: unknown; sender?: unknown; session_id?: unknown };
      if (!body.prompt || !String(body.prompt).trim()) return sendJson(res, 400, { error: 'Prompt text cannot be empty' });
      const task = inbox.enqueuePrompt({ prompt: body.prompt, source: body.source || 'web_ui', sender_info: body.sender || 'web_dashboard', session_id: body.session_id || 'default' });
      ctx.broadcastEvent('queue_updated', { action: 'enqueue', task });
      return sendJson(res, 200, { ok: true, task });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/^Invalid session_id/i.test(msg)) {
        return sendJson(res, 400, { error: msg });
      }
      return sendSafeError(res, err, 'services_controller#fail');
    }
  }
  if (method === 'GET' && pathname === '/api/v1/events') {
    if (typeof req.setTimeout === 'function') req.setTimeout(0);
    if (typeof res.setTimeout === 'function') res.setTimeout(0);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    const connectedPayload: Record<string, unknown> = { ok: true, time: Date.now() };
    try {
      const telemetry = require('./activity_telemetry') as typeof import('./activity_telemetry');
      connectedPayload.server = telemetry.collectServerTelemetry(ctx.sseClients.size + 1);
    } catch (err) {
      swallow(err, 'services_controller:sse_connected_telemetry');
    }
    res.write('event: connected\ndata: ' + JSON.stringify(connectedPayload) + '\n\n');
    ctx.sseClients.add(res);
    let cleaned = false;
    let keepaliveTimer: NodeJS.Timeout | null = null;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      ctx.sseClients.delete(res);
    };
    keepaliveTimer = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 25000);
    if (typeof keepaliveTimer.unref === 'function') keepaliveTimer.unref();
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return true;
  }
  return false;
}

interface ServicesRoutesContext {
  broadcastEvent: (event: string, payload: Record<string, unknown>) => void;
  sseClients: Set<ServerResponse>;
  [key: string]: unknown;
}

async function handleServicesRoutes(req: IncomingMessage, res: ServerResponse, ctx: ServicesRoutesContext, parsedUrl: URL, ...rest: [string, string]): Promise<boolean> {
  const [pathname, method] = rest;
  const { broadcastEvent } = ctx;

  const aiDetectRes = await _handleAiDetect(req, res, pathname, method, parsedUrl);
  if (aiDetectRes !== false) return aiDetectRes;

  const toolsRes = _handleToolsCatalog(res, pathname, method);
  if (toolsRes !== false) return toolsRes;

  const docsDriftRes = _handleDocsDrift(res, pathname, method);
  if (docsDriftRes !== false) return docsDriftRes;

  const savingsRes = _handleSavings(res, pathname, method);
  if (savingsRes !== false) return savingsRes;

  const codeIntelRes = await _handleCodeIntel(req, res, pathname, method);
  if (codeIntelRes !== false) return codeIntelRes;

  const searchRes = await _handleSearch(req, res, pathname, method);
  if (searchRes !== false) return searchRes;

  const doctorRes = await _handleDoctor(req, res, pathname, method, broadcastEvent);
  if (doctorRes !== false) return doctorRes;

  const tgRes = await handleTelegramRoutes(req, res, pathname, method, broadcastEvent);
  if (tgRes !== false) return tgRes;

  const webhookRes = await handleWebhookRoutes(req, res, pathname, method, broadcastEvent);
  if (webhookRes !== false) return webhookRes;

  const queueRes = await _handleQueueAndEvents(req, res, { pathname, method, parsedUrl }, ctx);
  if (queueRes !== false) return queueRes;

  return false;
}

export { handleServicesRoutes };
