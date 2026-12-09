#!/usr/bin/env node
/**
 * Helper script and in-process module to query token savings and tool call statistics as JSON
 * using the node:sqlite driver.
 */

'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import db = require('./db.js');
import SqliteDriver = require('./sqlite_driver.js');
import type Database = require('./sqlite_driver.js');
import { loadOptionalHostModule, resolveKernelRepoRoot, resolvePackageRoot } from './host_module_loader.js';
import { swallow } from './swallowed_error.js';
import { getCanonicalAgentNames } from './canonical_agents.js';
import { resolveMcpToolNameBySuffix } from './mcp_tool_names.js';

interface TokenSamplerModule {
  getDriftMetrics: (options?: { force?: boolean }) => unknown;
}

interface TranscriptPeriodMetrics { content_tokens: number; thought_tokens: number; output_cost_usd: number; }
interface AllModelTokensResult { today: TranscriptPeriodMetrics; '7days': TranscriptPeriodMetrics; all: TranscriptPeriodMetrics; }
interface ClientSavingsBucket { calls: number; bytes: number; tokens: number; }
interface QueryStatsResult {
  calls: number; bytes: number; tokens: number; pct: number | null; no_data: boolean;
  total_bytes: number; db_size_bytes: number; saved_usd: number; content_tokens: number;
  thought_tokens: number; output_cost_usd: number; net_saved_usd: number;
  by_client: Record<string, ClientSavingsBucket>;
}
interface CallTypeBucket { tool: string; calls: number; bytes: number; pct: number; canonical: boolean; }
interface ToolCountSummary {
  canonical_runtime_tools: number;
  logged_call_types: number;
  canonical_logged_call_types: number;
  legacy_or_unmatched_call_types: number;
}
interface SavingsReportResult {
  today: QueryStatsResult; last7days: QueryStatsResult; alltime: QueryStatsResult;
  by_call_type: CallTypeBucket[];
  tool_counts: ToolCountSummary;
  tiktoken_accuracy: unknown;
}
interface RawCharMetrics { content_chars: number; thought_chars: number; cost: number; }
interface TranscriptRecentEntry { ts: number; content_chars: number; thought_chars: number; cost: number; }
interface CachedTranscriptFile { mtime: number; size: number; all: RawCharMetrics; recent?: TranscriptRecentEntry[]; }
interface TranscriptCache { version: number; files: Record<string, CachedTranscriptFile>; }
interface TranscriptCutoffs { cutoffTodayTs: number; cutoff7DaysTs: number; }
interface TranscriptRates { flashOutRate: number; proOutRate: number; }
interface MetricsBag { today: RawCharMetrics; '7days': RawCharMetrics; all: RawCharMetrics; }
interface ParseContext { cutoffs: TranscriptCutoffs; rates: TranscriptRates; metrics: MetricsBag; fileAll: RawCharMetrics; fileRecent: TranscriptRecentEntry[]; }

function parseIsoDatetime(dtStr: unknown): Date | null {
  if (!dtStr) return null;
  const d = new Date(String(dtStr));
  return Number.isNaN(d.getTime()) ? null : d;
}

let _memTokenCache: AllModelTokensResult | null = null;
let _memTokenCacheTs = 0;

function findTranscriptPaths(brainDirs: string[]): string[] {
  const allPaths: string[] = [];
  for (const bDir of brainDirs) {
    if (!fs.existsSync(bDir)) continue;
    try {
      for (const conv of fs.readdirSync(bDir)) {
        const tPath = path.join(bDir, conv, '.system_generated', 'logs', 'transcript.jsonl');
        if (fs.existsSync(tPath)) allPaths.push(tPath);
      }
    } catch (_) { /* best-effort */ }
  }
  return allPaths;
}

function applyCachedTranscript(cachedEntry: CachedTranscriptFile, cutoffs: TranscriptCutoffs, metrics: MetricsBag): void {
  const cAll = cachedEntry.all;
  metrics.all.content_chars += cAll.content_chars || 0;
  metrics.all.thought_chars += cAll.thought_chars || 0;
  metrics.all.cost += cAll.cost || 0.0;

  if (!Array.isArray(cachedEntry.recent)) return;
  for (const rec of cachedEntry.recent) {
    if (rec.ts >= cutoffs.cutoff7DaysTs) {
      metrics['7days'].content_chars += rec.content_chars || 0;
      metrics['7days'].thought_chars += rec.thought_chars || 0;
      metrics['7days'].cost += rec.cost || 0.0;
    }
    if (rec.ts >= cutoffs.cutoffTodayTs) {
      metrics.today.content_chars += rec.content_chars || 0;
      metrics.today.thought_chars += rec.thought_chars || 0;
      metrics.today.cost += rec.cost || 0.0;
    }
  }
}

function isProModelRecord(content: string, filePath: string): boolean {
  const lowerContent = content.toLowerCase();
  if (lowerContent.includes('genin') || lowerContent.includes('chunin') || lowerContent.includes('tokubetsu') || lowerContent.includes('jonin')) {
    return false;
  }
  if (lowerContent.includes('anbu') || lowerContent.includes('kage') || lowerContent.includes('antigravity')) {
    return true;
  }
  const lowerPath = filePath.toLowerCase();
  return !(lowerPath.includes('genin') || lowerPath.includes('chunin') || lowerPath.includes('tokubetsu') || lowerPath.includes('jonin'));
}

function parseTranscriptRecord(record: Record<string, unknown>, filePath: string, ctx: ParseContext): void {
  if (record.source !== 'MODEL' || record.type !== 'PLANNER_RESPONSE') return;
  const { cutoffs, rates, metrics, fileAll, fileRecent } = ctx;
  const dt = parseIsoDatetime(record.created_at);
  const content = typeof record.content === 'string' ? record.content : '';
  const thinking = typeof record.thinking === 'string' ? record.thinking : '';
  const contentLen = content.length;
  const thinkingLen = thinking.length;
  const rate = isProModelRecord(content, filePath) ? rates.proOutRate : rates.flashOutRate;
  const cost = ((contentLen + thinkingLen) / 4.0) * rate;

  fileAll.content_chars += contentLen;
  fileAll.thought_chars += thinkingLen;
  fileAll.cost += cost;
  metrics.all.content_chars += contentLen;
  metrics.all.thought_chars += thinkingLen;
  metrics.all.cost += cost;

  if (!dt) return;
  const ts = dt.getTime() / 1000;
  if (ts >= cutoffs.cutoff7DaysTs) {
    fileRecent.push({ ts, content_chars: contentLen, thought_chars: thinkingLen, cost });
    metrics['7days'].content_chars += contentLen;
    metrics['7days'].thought_chars += thinkingLen;
    metrics['7days'].cost += cost;
  }
  if (ts >= cutoffs.cutoffTodayTs) {
    metrics.today.content_chars += contentLen;
    metrics.today.thought_chars += thinkingLen;
    metrics.today.cost += cost;
  }
}

function parseTranscriptFile(
  filePath: string,
  cutoffs: TranscriptCutoffs,
  rates: TranscriptRates,
  metrics: MetricsBag
): { fileAll: RawCharMetrics; fileRecent: TranscriptRecentEntry[] } {
  const fileAll: RawCharMetrics = { content_chars: 0, thought_chars: 0, cost: 0.0 };
  const fileRecent: TranscriptRecentEntry[] = [];
  const ctx: ParseContext = { cutoffs, rates, metrics, fileAll, fileRecent };
  for (const line of fs.readFileSync(filePath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('"source":"MODEL"')) continue;
    try { parseTranscriptRecord(JSON.parse(trimmed) as Record<string, unknown>, filePath, ctx); } catch (_) { /* best-effort */ }
  }
  return { fileAll, fileRecent };
}

function loadTranscriptCache(cacheFile: string): TranscriptCache {
  if (!fs.existsSync(cacheFile)) return { version: 2, files: {} };
  try {
    const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf-8')) as Partial<TranscriptCache>;
    return cache && typeof cache === 'object' && cache.files
      ? { version: cache.version || 2, files: cache.files }
      : { version: 2, files: {} };
  } catch (_) {
    return { version: 2, files: {} };
  }
}

function _processSingleTranscript(
  filePath: string,
  cache: TranscriptCache,
  cutoffs: TranscriptCutoffs,
  rates: TranscriptRates,
  metrics: MetricsBag
): boolean {
  if (!fs.existsSync(filePath)) return false;
  try {
    const st = fs.statSync(filePath);
    const mtime = st.mtimeMs / 1000;
    const cachedEntry = cache.files[filePath];
    if (cachedEntry && Math.abs(cachedEntry.mtime - mtime) < 0.001 && cachedEntry.size === st.size && cachedEntry.all) {
      applyCachedTranscript(cachedEntry, cutoffs, metrics);
      return false;
    }
    const { fileAll, fileRecent } = parseTranscriptFile(filePath, cutoffs, rates, metrics);
    cache.files[filePath] = { mtime, size: st.size, all: fileAll, recent: fileRecent };
    return true;
  } catch (_) {
    return false;
  }
}

function calculateAllModelTokens(): AllModelTokensResult {
  const nowMs = Date.now();
  if (_memTokenCache && nowMs - _memTokenCacheTs < 15000) return _memTokenCache;

  const home = os.homedir();
  const brainDirs = [
    path.join(home, '.gemini', 'antigravity-cli', 'brain'),
    path.join(home, '.gemini', 'antigravity-ide', 'brain')
  ];

  const now = new Date();
  const cutoffToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const cutoff7Days = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 0, 0, 0, 0);
  const cutoffs: TranscriptCutoffs = { cutoffTodayTs: cutoffToday.getTime() / 1000, cutoff7DaysTs: cutoff7Days.getTime() / 1000 };
  const rates: TranscriptRates = { flashOutRate: 0.3 / 1000000, proOutRate: 5.0 / 1000000 };
  const metrics: MetricsBag = {
    today: { content_chars: 0, thought_chars: 0, cost: 0.0 },
    '7days': { content_chars: 0, thought_chars: 0, cost: 0.0 },
    all: { content_chars: 0, thought_chars: 0, cost: 0.0 }
  };

  const cacheFile = path.join(home, '.konoha', 'transcript_cache.json');
  const cache = loadTranscriptCache(cacheFile);
  let cacheUpdated = false;
  for (const filePath of findTranscriptPaths(brainDirs)) {
    if (_processSingleTranscript(filePath, cache, cutoffs, rates, metrics)) cacheUpdated = true;
  }

  if (cacheUpdated) {
    try {
      const dir = path.dirname(cacheFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(cache), 'utf-8');
    } catch (_) { /* best-effort */ }
  }

  const res: AllModelTokensResult = {
    today: { content_tokens: Math.floor(metrics.today.content_chars / 4), thought_tokens: Math.floor(metrics.today.thought_chars / 4), output_cost_usd: metrics.today.cost },
    '7days': { content_tokens: Math.floor(metrics['7days'].content_chars / 4), thought_tokens: Math.floor(metrics['7days'].thought_chars / 4), output_cost_usd: metrics['7days'].cost },
    all: { content_tokens: Math.floor(metrics.all.content_chars / 4), thought_tokens: Math.floor(metrics.all.thought_chars / 4), output_cost_usd: metrics.all.cost }
  };
  _memTokenCache = res;
  _memTokenCacheTs = Date.now();
  return res;
}

function _hasToolCallsTable(conn: Database): boolean {
  try {
    return Boolean(
      conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_calls' LIMIT 1").get()
    );
  } catch (_) {
    return false;
  }
}

function queryInputSavingsCost(conn: Database, timeFilter: string | null = null): number {
  if (!_hasToolCallsTable(conn)) return 0.0;
  let whereClause = '';
  if (timeFilter === 'today') whereClause = "WHERE date(timestamp, 'localtime') >= date('now', 'localtime')";
  else if (timeFilter === '7days') whereClause = "WHERE date(timestamp, 'localtime') >= date('now', '-7 days', 'localtime')";

  const rows = conn.prepare(`
    SELECT agent,
           COALESCE(SUM(CASE WHEN ${inflatedLegacyRowSql()} THEN 0 ELSE tokens_saved END), 0) as tokens
    FROM tool_calls ${whereClause} GROUP BY agent
  `).all();
  const flashRate = 0.075 / 1000000;
  const proRate = 1.25 / 1000000;
  let totalSavedUsd = 0.0;
  for (const row of rows) {
    const agent = String(row.agent || '').toLowerCase();
    const tokens = Number(row.tokens || 0);
    const isFlash = agent.includes('genin') || agent.includes('chunin') || agent.includes('tokubetsu') || agent.includes('jonin');
    totalSavedUsd += tokens * (isFlash ? flashRate : proRate);
  }
  return totalSavedUsd;
}

/**
 * Net savings for a period: input savings minus output spend.
 * A loss is reported as a negative value; clamping at zero would disguise
 * real losses as break-even.
 */
function computeNetSavings(savedUsd: number | undefined, outputCostUsd: number | undefined): number {
  const saved = Number(savedUsd) || 0;
  const cost = Number(outputCostUsd) || 0;
  return Number((saved - cost).toFixed(6));
}

function _populateClientBuckets(conn: Database, whereClause: string, byClient: Record<string, ClientSavingsBucket>): void {
  try {
    const rowsClient = conn.prepare(`
      SELECT COALESCE(NULLIF(TRIM(client), ''), 'unattributed') as c_name, COUNT(*) as calls,
             COALESCE(SUM(CASE WHEN ${inflatedLegacyRowSql()} THEN 0 ELSE bytes_saved END), 0) as bytes,
             COALESCE(SUM(CASE WHEN ${inflatedLegacyRowSql()} THEN 0 ELSE tokens_saved END), 0) as tokens
      FROM tool_calls ${whereClause} GROUP BY c_name
    `).all();
    for (const rC of rowsClient) {
      let cName = String(rC.c_name || '').toLowerCase();
      if (!(cName in byClient)) cName = 'unattributed';
      if (!byClient[cName]) byClient[cName] = { calls: 0, bytes: 0, tokens: 0 };
      byClient[cName].calls += Number(rC.calls || 0);
      byClient[cName].bytes += Number(rC.bytes || 0);
      byClient[cName].tokens += Number(rC.tokens || 0);
    }
  } catch (_) {
    /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */
  }
}

function _sqlLiteralList(values: readonly string[]): string {
  return values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ');
}

/**
 * Agent delegation tools are recorded under two spellings: the MCP manifest name
 * (`tokubetsu_jonin`) and the canonical roster name (`tokubetsu-jonin`). Both must be
 * excluded, or the underscore rows keep their inflated library bytes.
 */
function _agentToolSpellings(): string[] {
  const names = getCanonicalAgentNames();
  return [...new Set(names.flatMap((name) => [name, name.replace(/-/g, '_')]))];
}

/** Agent tool rows whose "library bytes" were the whole indexed corpus, not a real payload. */
function inflatedLegacyRowSql(): string {
  const agentTools = _sqlLiteralList(_agentToolSpellings());
  const grepTool = resolveMcpToolNameBySuffix('_grep');
  return `(
  (returned_bytes <= 0 AND bytes_saved > 0)
  OR (tool IN (${agentTools}) AND total_library_bytes > returned_bytes)
  OR (tool NOT IN ('find_skill', 'find_skills', 'get_skill') AND total_library_bytes >= 400000)
  OR (tool = 'find_files_clean' AND total_library_bytes IN (100000, 250000))
  OR (tool = '${grepTool}' AND total_library_bytes IN (100000, 150000))
  OR (tool IN ('list_skills', 'optimize_report') AND total_library_bytes = 35000)
)`;
}

function computeSavingsPct(bytesSaved: number, totalBytes: number): number {
  if (totalBytes <= 0 || bytesSaved <= 0 || bytesSaved >= totalBytes) return 0;
  return Math.min(99, Math.max(1, Math.round((bytesSaved / totalBytes) * 100)));
}

function loadCanonicalToolSet(): Set<string> {
  const candidates = [
    path.join(resolveKernelRepoRoot(__dirname), 'src', 'mcp_tool_manifest.json'),
    path.join(resolvePackageRoot(__dirname), 'dist', 'src', 'mcp_tool_manifest.json'),
    path.join(resolvePackageRoot(__dirname), 'src', 'mcp_tool_manifest.json')
  ];
  for (const manifestPath of candidates) {
    try {
      if (!fs.existsSync(manifestPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { tools?: Array<{ name?: string }> };
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        return new Set(parsed.tools.map((t) => String(t.name || '').trim()).filter(Boolean));
      }
    } catch (_) { /* try next manifest candidate */ }
  }
  return new Set();
}

function queryStats(conn: Database, timeFilter: string | null = null, modelTokens: TranscriptPeriodMetrics | null = null): QueryStatsResult {
  let whereClause = '';
  if (timeFilter === 'today') whereClause = "WHERE date(timestamp, 'localtime') >= date('now', 'localtime')";
  else if (timeFilter === '7days') whereClause = "WHERE date(timestamp, 'localtime') >= date('now', '-7 days', 'localtime')";

  // Measured baseline: total on-disk size of the skill library actually indexed.
  // No hardcoded fallback — when the table is empty the baseline is 0 and callers
  // must treat derived ratios as unavailable rather than inventing a figure.
  let libraryBaselineBytes = 0;
  try {
    const baselineRow = conn.prepare('SELECT SUM(byte_size) as b FROM skills').get();
    if (baselineRow && baselineRow.b) libraryBaselineBytes = Number(baselineRow.b);
  } catch (_) { /* skills table absent: baseline stays 0 (unknown, not fabricated) */ }

  const hasToolCallsTable = _hasToolCallsTable(conn);
  const row = hasToolCallsTable
    ? (conn.prepare(`
    SELECT COUNT(*) as calls,
           COALESCE(SUM(CASE WHEN ${inflatedLegacyRowSql()} THEN 0 ELSE bytes_saved END), 0) as bytes,
           COALESCE(SUM(CASE WHEN ${inflatedLegacyRowSql()} THEN 0 ELSE tokens_saved END), 0) as tokens,
           COALESCE(SUM(CASE WHEN ${inflatedLegacyRowSql()} THEN returned_bytes ELSE (bytes_saved + returned_bytes) END), 0) as total_tool_calls_bytes
    FROM tool_calls ${whereClause}
  `).get() || {})
    : {};
  const calls = Number(row.calls || 0);
  const bytes = Number(row.bytes || 0);
  const tokens = Number(row.tokens || 0);
  const totalBytes = Number(row.total_tool_calls_bytes || 0);
  const pct = computeSavingsPct(bytes, totalBytes);

  const savedUsd = queryInputSavingsCost(conn, timeFilter);
  const outStats = modelTokens || { content_tokens: 0, thought_tokens: 0, output_cost_usd: 0.0 };
  const netSavedUsd = computeNetSavings(savedUsd, outStats.output_cost_usd);

  const byClient: Record<string, ClientSavingsBucket> = {
    antigravity: { calls: 0, bytes: 0, tokens: 0 },
    cursor: { calls: 0, bytes: 0, tokens: 0 },
    claudecode: { calls: 0, bytes: 0, tokens: 0 },
    opencode: { calls: 0, bytes: 0, tokens: 0 },
    commandcode: { calls: 0, bytes: 0, tokens: 0 },
    codex: { calls: 0, bytes: 0, tokens: 0 },
    pi: { calls: 0, bytes: 0, tokens: 0 },
    omp: { calls: 0, bytes: 0, tokens: 0 },
    // Calls with no verified client session signal (honest attribution).
    unattributed: { calls: 0, bytes: 0, tokens: 0 }
  };

  _populateClientBuckets(conn, whereClause, byClient);

  const noData = !calls || calls === 0;
  return {
    calls, bytes, tokens, pct: noData ? null : pct, no_data: noData,
    total_bytes: totalBytes, db_size_bytes: libraryBaselineBytes, saved_usd: savedUsd,
    content_tokens: outStats.content_tokens, thought_tokens: outStats.thought_tokens,
    output_cost_usd: outStats.output_cost_usd, net_saved_usd: netSavedUsd, by_client: byClient
  };
}

function extractQueryString(query: unknown): string {
  if (typeof query === 'string' && query.startsWith('{')) {
    try {
      const p = JSON.parse(query) as { query?: string; keyword?: string; keywords?: string };
      return p.query || p.keyword || p.keywords || query;
    } catch (_) { /* ignore */ }
  }
  return typeof query === 'string' ? query : String(query || '');
}

function resolveMatchedFtsBytes(conn: Database, words: string[]): number {
  if (!words || words.length === 0) return 0;
  try {
    const ftsMatch = words.map((w) => `"${w.replace(/"/g, '""')}*"`).join(' OR ');
    const fRow = conn.prepare(`
      SELECT COALESCE(SUM(s.byte_size), 0) as total_matched
      FROM (SELECT rowid FROM skills_fts WHERE skills_fts MATCH ? LIMIT 10) f
      JOIN skills s ON s.rowid = f.rowid
    `).get(ftsMatch);
    if (fRow && Number(fRow.total_matched || 0) > 0) return Number(fRow.total_matched);
  } catch (_) {
    try {
      const lk = `%${words[0]}%`;
      const likeRow = conn.prepare(`
        SELECT COALESCE(SUM(byte_size), 0) as total_matched
        FROM (SELECT byte_size FROM skills WHERE tags LIKE ? OR name LIKE ? OR skill_name LIKE ? LIMIT 5)
      `).get(lk, lk, lk);
      if (likeRow && Number(likeRow.total_matched || 0) > 0) return Number(likeRow.total_matched);
    } catch (_) { /* ignore */ }
  }
  return 0;
}

function sanitizeLegacyFindRows(conn: Database): void {
  const rows = conn.prepare(`SELECT id, query, returned_bytes FROM tool_calls WHERE tool IN ('find_skill', 'find_skills') AND total_library_bytes >= 400000`).all();
  const update = conn.prepare('UPDATE tool_calls SET total_library_bytes = ?, bytes_saved = ?, tokens_saved = ? WHERE id = ?');
  for (const fRow of rows) {
    const words = extractQueryString(fRow.query).replace(/[^\w\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
    const returnedBytes = Number(fRow.returned_bytes) || 0;
    const finalBaseline = Math.max(returnedBytes, resolveMatchedFtsBytes(conn, words));
    const bSaved = Math.max(0, finalBaseline - returnedBytes);
    update.run(finalBaseline, bSaved, Math.floor(bSaved / 4), fRow.id as string | number);
  }
}

function sanitizeLegacyGetSkillRows(conn: Database): void {
  const rows = conn.prepare("SELECT id, query, returned_bytes FROM tool_calls WHERE tool = 'get_skill' AND bytes_saved = 0").all();
  const update = conn.prepare('UPDATE tool_calls SET total_library_bytes = ?, bytes_saved = ?, tokens_saved = ? WHERE id = ?');
  for (const gRow of rows) {
    let skillTarget = typeof gRow.query === 'string' ? gRow.query : String(gRow.query || '');
    if (skillTarget.startsWith('{')) {
      try { skillTarget = (JSON.parse(skillTarget) as { name?: string }).name || skillTarget; } catch (_) { /* ignore */ }
    }
    const sRow = conn.prepare('SELECT byte_size FROM skills WHERE name = ? OR name LIKE ? LIMIT 1').get(skillTarget, `%/${skillTarget}`);
    const byteSize = sRow ? Number(sRow.byte_size || 0) : 0;
    const returnedBytes = Number(gRow.returned_bytes || 0);
    if (sRow && byteSize > returnedBytes) {
      const bSaved = byteSize - returnedBytes;
      update.run(byteSize, bSaved, Math.floor(bSaved / 4), gRow.id as string | number);
    }
  }
}

function sanitizeLegacyRecords(conn: Database): void {
  try {
    conn.prepare("DELETE FROM tool_calls WHERE tool LIKE 'test_%' OR query LIKE '%test_tool%'").run();
    conn.prepare(`
      UPDATE tool_calls SET total_library_bytes = returned_bytes, bytes_saved = 0, tokens_saved = 0
      WHERE returned_bytes <= 0 AND bytes_saved > 0
    `).run();
    conn.prepare(`
      UPDATE tool_calls SET total_library_bytes = returned_bytes, bytes_saved = 0, tokens_saved = 0
      WHERE tool IN ('anbu', 'genin', 'sannin', 'kage', 'jonin', 'chunin', 'akatsuki', 'yamanaka', 'tokubetsu_jonin', 'tokubetsu-jonin') AND total_library_bytes > returned_bytes
    `).run();
    conn.prepare(`
      UPDATE tool_calls SET total_library_bytes = returned_bytes, bytes_saved = 0, tokens_saved = 0
      WHERE tool NOT IN ('find_skill', 'find_skills', 'list_skills', 'optimize_report', 'get_skill') AND total_library_bytes >= 400000
    `).run();
    try { sanitizeLegacyFindRows(conn); } catch (_) { /* ignore */ }
    conn.prepare(`UPDATE tool_calls SET total_library_bytes = returned_bytes, bytes_saved = 0, tokens_saved = 0 WHERE tool IN ('list_skills', 'optimize_report') AND total_library_bytes >= 400000`).run();
    try { sanitizeLegacyGetSkillRows(conn); } catch (_) { /* ignore */ }
  } catch (_) { /* best-effort */ }
}

const FABRICATED_FLOORS = [
  { tool: 'find_files_clean', floor: 250000 },
  { tool: 'find_files_clean', floor: 100000 },
  { tool: ['token', 'efficient_grep'].join('_'), floor: 150000 },
  { tool: ['token', 'efficient_grep'].join('_'), floor: 100000 },
  { tool: 'list_skills', floor: 35000 },
  { tool: 'optimize_report', floor: 35000 }
];

function backfillFabricatedFloors(conn: Database): { reset: number; error?: boolean } {
  let reset = 0;
  try {
    const tx = conn.transaction(() => {
      for (const { tool, floor } of FABRICATED_FLOORS) {
        const res = conn.prepare(
          'UPDATE tool_calls SET total_library_bytes = returned_bytes, bytes_saved = 0, tokens_saved = 0 WHERE tool = ? AND total_library_bytes = ?'
        ).run(tool, floor);
        reset += Number(res.changes || 0);
      }
    });
    tx();
  } catch (_) {
    return { reset, error: true };
  }
  return { reset };
}

function getSavingsReport(
  dbPath: string | null = null,
  options: { sanitize?: boolean } = {}
): SavingsReportResult {
  const targetPath = dbPath || db.DB_PATH;
  const isMemoryTarget = targetPath === ':memory:';
  if (!isMemoryTarget && !fs.existsSync(targetPath)) throw new Error(`Database not found at ${targetPath}`);

  const readOnly = !isMemoryTarget && options.sanitize !== true;
  const resolvedTarget = isMemoryTarget ? ':memory:' : path.normalize(targetPath);
  const conn: Database = readOnly
    ? new SqliteDriver(resolvedTarget, { readonly: true, fileMustExist: true })
    : db.getConnection(targetPath, false);
  try {
    if (!readOnly) {
      (db.ensureSchema || db.setupSchema)(conn);
      sanitizeLegacyRecords(conn);
      backfillFabricatedFloors(conn);
    }

    const allModelTokens = calculateAllModelTokens();
    const hasToolCallsTable = Boolean(
      conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_calls' LIMIT 1").get()
    );
    const rows = hasToolCallsTable
      ? conn.prepare(`
      SELECT tool, COUNT(*) as calls,
             COALESCE(SUM(CASE WHEN ${inflatedLegacyRowSql()} THEN 0 ELSE bytes_saved END), 0) as bytes,
             COALESCE(SUM(CASE WHEN ${inflatedLegacyRowSql()} THEN returned_bytes ELSE (bytes_saved + returned_bytes) END), 0) as total_bytes
      FROM tool_calls GROUP BY tool ORDER BY calls DESC
    `).all()
      : [];

    const canonicalTools = loadCanonicalToolSet();
    const RETIRED_OBSOLETE_TOOLS = new Set(['find_skills', 'build_with_image_design']);
    const byCallType: CallTypeBucket[] = rows
      .filter((r) => !RETIRED_OBSOLETE_TOOLS.has(String(r.tool || '')))
      .map((r) => {
        const toolName = String(r.tool || '');
        const calls = Number(r.calls || 0);
        const bytesSaved = Number(r.bytes || 0);
        const totalBytes = Number(r.total_bytes || 0);
        return {
          tool: toolName,
          calls,
          bytes: bytesSaved,
          pct: computeSavingsPct(bytesSaved, totalBytes),
          canonical: canonicalTools.has(toolName)
        };
      });
    const canonicalLoggedCount = byCallType.filter((b) => b.canonical).length;
    const toolCounts: ToolCountSummary = {
      canonical_runtime_tools: canonicalTools.size,
      logged_call_types: byCallType.length,
      canonical_logged_call_types: canonicalLoggedCount,
      legacy_or_unmatched_call_types: byCallType.length - canonicalLoggedCount
    };

    let tiktokenAccuracy: unknown = null;
    try {
      const tokenSampler = loadOptionalHostModule<TokenSamplerModule>('token_sampler');
      if (tokenSampler && typeof tokenSampler.getDriftMetrics === 'function') {
        tiktokenAccuracy = tokenSampler.getDriftMetrics();
      }
    } catch (err) {
      swallow(err, 'db_savings#tokenSamplerDrift');
    }

    return {
      today: queryStats(conn, 'today', allModelTokens.today),
      last7days: queryStats(conn, '7days', allModelTokens['7days']),
      alltime: queryStats(conn, 'all', allModelTokens.all),
      by_call_type: byCallType,
      tool_counts: toolCounts,
      tiktoken_accuracy: tiktokenAccuracy
    };
  } finally {
    conn.close();
  }
}

const isCliEntrypoint = require.main === module || Boolean(require.main && /[\\/]db_savings\.js$/.test(require.main.filename));
if (isCliEntrypoint) {
  try {
    console.log(JSON.stringify(getSavingsReport(process.argv[2] || null)));
  } catch (err) {
    console.log(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    process.exit(1);
  }
}

export = {
  computeNetSavings,
  getSavingsReport,
  calculateAllModelTokens,
  queryStats,
  queryInputSavingsCost,
  sanitizeLegacyRecords,
  backfillFabricatedFloors
};
