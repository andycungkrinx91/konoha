'use strict';

/**
 * Provenance, extraction confidence, content hashing, and snapshot freshness helpers
 * for native code intelligence DB rows and tool responses.
 */

type StoreModule = typeof import('./store');

interface EngineProvenance {
  provenance: string;
  parseEngine: string;
  verified: boolean;
  defaultConfidence: number;
}

interface RefProvenance {
  provenance: string;
  confidence: number;
  resolved: boolean;
}

interface SemanticStatusInput {
  enabled?: boolean;
  runtime?: { enabled?: boolean; available?: boolean; reason?: string } | null;
  semanticFailed?: boolean;
  failureReason?: string | null;
}

function parseMetricsJson(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  try {
    return (JSON.parse(String(raw)) as Record<string, unknown>) || {};
  } catch (_) {
    return {};
  }
}

function classifyEngineProvenance(engine: unknown): EngineProvenance {
  const normalized = (typeof engine === 'string' ? engine : String(engine || 'lexer')).trim();
  if (normalized === 'tree-sitter-wasm') {
    return { provenance: 'parser', parseEngine: normalized, verified: true, defaultConfidence: 1.0 };
  }
  if (normalized === 'structured-markdown' || normalized === 'structured-config') {
    return { provenance: 'parser', parseEngine: normalized, verified: true, defaultConfidence: 0.95 };
  }
  if (normalized === 'lsp') {
    return { provenance: 'lsp', parseEngine: 'lsp', verified: true, defaultConfidence: 1.0 };
  }
  return { provenance: 'heuristic', parseEngine: normalized || 'lexer', verified: false, defaultConfidence: 0.6 };
}

function buildFileProvenance(fileRow: Record<string, unknown> = {}): {
  provenance: string;
  parseEngine: string;
  parserVersion: string;
  contentHash: string;
  verified: boolean;
  confidence: number;
  indexedAt: string;
} {
  const metrics = parseMetricsJson(fileRow.metrics_json || fileRow.metricsJson);
  const engine = fileRow.parseEngine || metrics.engine || 'lexer';
  const base = classifyEngineProvenance(engine);
  return {
    provenance: base.provenance,
    parseEngine: base.parseEngine,
    parserVersion: String(fileRow.parser_version || fileRow.parserVersion || ''),
    contentHash: String(fileRow.content_hash || fileRow.contentHash || ''),
    verified: base.verified,
    confidence: base.defaultConfidence,
    indexedAt: String(fileRow.indexed_at || fileRow.indexedAt || '')
  };
}

function resolveRefProvenance(
  fileEngine: unknown,
  resolvedTargetId: unknown,
  confidenceOverride: number | null = null
): RefProvenance {
  if (!resolvedTargetId) {
    return {
      provenance: 'unresolved',
      confidence: confidenceOverride !== null ? Number(confidenceOverride) : 0.35,
      resolved: false
    };
  }
  const engineInfo = classifyEngineProvenance(fileEngine);
  const conf = confidenceOverride !== null ? Number(confidenceOverride) : (engineInfo.verified ? 0.95 : 0.65);
  return {
    provenance: engineInfo.verified && conf >= 0.8 ? 'parser' : 'heuristic',
    confidence: Number(conf.toFixed(4)),
    resolved: true
  };
}

function resolveEdgeProvenance(fileEngine: unknown, hasTarget: boolean, confidence = 0.5): RefProvenance {
  const numericConf = Number.isFinite(Number(confidence)) ? Number(confidence) : 0.5;
  if (!hasTarget) {
    return { provenance: 'unresolved', confidence: numericConf, resolved: false };
  }
  const engineInfo = classifyEngineProvenance(fileEngine);
  const isVerified = engineInfo.verified && numericConf >= 0.85;
  return {
    provenance: isVerified ? 'parser' : 'heuristic',
    confidence: Number(numericConf.toFixed(4)),
    resolved: true
  };
}

function buildSnapshotMetadata(
  rootRow: Record<string, unknown> | null | undefined,
  options: { checkHead?: boolean } = {}
): Record<string, unknown> | null {
  if (!rootRow) return null;
  const rootPath = typeof rootRow.root_path === 'string' ? rootRow.root_path : '';
  const checkHead = options.checkHead !== false && Boolean(rootPath);
  const storeMod = checkHead ? (require('./store') as StoreModule) : null;
  const currentHeadSha = storeMod ? storeMod.resolveGitHeadSha(rootPath) : '';
  const storedSha = String(rootRow.head_sha || '');
  const staleHead = Boolean(currentHeadSha && storedSha && currentHeadSha !== storedSha);
  const ready = rootRow.status === 'fresh' || rootRow.status === 'ready';
  return {
    root_hash: String(rootRow.root_hash || ''),
    head_sha: storedSha,
    ...(currentHeadSha ? { current_head_sha: currentHeadSha } : {}),
    indexed_at: String(rootRow.indexed_at || ''),
    indexed_epoch_ms: Number(rootRow.indexed_epoch_ms || 0),
    status: String(rootRow.status || 'unknown'),
    stale_head: staleHead,
    snapshot_consistent: ready && !staleHead
  };
}

function buildHitProvenance(row: Record<string, unknown> = {}): {
  provenance: string;
  parseEngine: string;
  parserVersion: string;
  contentHash: string;
  confidence: number;
  verified: boolean;
} {
  const fp = buildFileProvenance(row);
  return {
    provenance: fp.provenance,
    parseEngine: fp.parseEngine,
    parserVersion: fp.parserVersion,
    contentHash: fp.contentHash,
    confidence: fp.confidence,
    verified: fp.verified
  };
}

function formatSyncHit(r: Record<string, unknown>, score: number, snippet: string): Record<string, unknown> {
  return {
    relPath: r.rel_path,
    language: r.language,
    startLine: r.start_line,
    endLine: r.end_line,
    score,
    ...buildHitProvenance(r),
    snippet
  };
}

function formatAsyncHit(
  r: Record<string, unknown>,
  score: number,
  rerankScore: number | null,
  snippet: string
): Record<string, unknown> {
  return {
    relPath: r.relPath,
    language: r.language,
    startLine: r.startLine,
    endLine: r.endLine,
    symbolName: r.symbolName,
    score,
    rrfScore: r.rrfScore,
    rerankScore,
    vectorScore: r.vectorScore || 0,
    ...buildHitProvenance(r),
    snippet
  };
}

function assembleContextText(
  chunks: Array<{ body?: unknown; start_line?: unknown }>,
  hasWindow: boolean,
  startLine: number,
  endLine: number
): { text: string; actualStart: number; actualEnd: number; outOfRange: boolean; truncated: boolean } {
  if (!chunks || chunks.length === 0) {
    return { text: '', actualStart: 0, actualEnd: 0, outOfRange: hasWindow, truncated: false };
  }
  const lineMap = new Map<number, string>();
  for (const chunk of chunks) {
    const lines = String(chunk.body || '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const lineNo = (Number(chunk.start_line) || 1) + i;
      if (!lineMap.has(lineNo)) lineMap.set(lineNo, lines[i]);
    }
  }
  const sortedNos = Array.from(lineMap.keys()).sort((a, b) => a - b);
  const chosen = hasWindow ? sortedNos.filter((n) => n >= startLine && n <= endLine) : sortedNos;
  if (chosen.length === 0) {
    return { text: '', actualStart: 0, actualEnd: 0, outOfRange: hasWindow, truncated: false };
  }
  return {
    text: chosen.map((n) => lineMap.get(n) || '').join('\n'),
    actualStart: chosen[0],
    actualEnd: chosen[chosen.length - 1],
    outOfRange: false,
    truncated: false
  };
}

function classifySemanticStatus({
  enabled = true,
  runtime = null,
  semanticFailed = false,
  failureReason = null
}: SemanticStatusInput = {}): { semanticStatus: string; semanticDegraded: boolean; reason: string | null } {
  if (!enabled || (runtime && runtime.enabled === false)) {
    return { semanticStatus: 'disabled', semanticDegraded: false, reason: null };
  }
  if (semanticFailed || !runtime || !runtime.available) {
    return {
      semanticStatus: 'degraded',
      semanticDegraded: true,
      reason: failureReason || (runtime && runtime.reason) || 'semantic runtime unavailable'
    };
  }
  return { semanticStatus: 'available', semanticDegraded: false, reason: null };
}

function mergeSemanticStatuses(statuses: Array<string | null | undefined> = []): string {
  const valid = statuses.filter(Boolean) as string[];
  if (valid.includes('degraded')) return 'degraded';
  if (valid.includes('available')) return 'available';
  if (valid.includes('disabled')) return 'disabled';
  return 'disabled';
}

export = {
  parseMetricsJson,
  classifyEngineProvenance,
  buildFileProvenance,
  resolveRefProvenance,
  resolveEdgeProvenance,
  buildSnapshotMetadata,
  buildHitProvenance,
  formatSyncHit,
  formatAsyncHit,
  assembleContextText,
  classifySemanticStatus,
  mergeSemanticStatuses
};
