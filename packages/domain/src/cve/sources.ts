/**
 * Authoritative CVE source adapters & checkpointed incremental ingestion for
 * `cve_v5`, `nvd`, `cisa_kev`, `first_epss`, and `osv`.
 *
 * Security & durability invariants:
 *  - Untrusted feed strings are sanitized; PoCs are never executed.
 *  - Partial/truncated pagination NEVER marks `is_complete = 1`.
 *  - Malformed items are skipped and counted without aborting valid items.
 *  - Retries handle HTTP 429 / 5xx and transient network errors with bounded backoff.
 */

import {
  CVE_SOURCE_AUTHORITY,
  CVE_SOURCE_NAMES,
  sanitizeUntrustedText,
  type CveDbConnection,
  type CveFetchFn,
  type CveHttpResponseLike,
  type CveSourceName,
  type CveSyncOptions,
  type CveSyncResult,
  type CveSyncSourceReport,
  type CveUpsertInput
} from './types.js';
import { upsertCveBatch, upsertSourceCheckpoint } from './store.js';
import {
  asObj,
  normalizeCisaKevRecord,
  normalizeCveV5Record,
  normalizeFirstEpssRecord,
  normalizeNvdRecord,
  normalizeOsvRecord
} from './sources_parsers.js';

export {
  normalizeCisaKevRecord,
  normalizeCveV5Record,
  normalizeFirstEpssRecord,
  normalizeNvdRecord,
  normalizeOsvRecord
} from './sources_parsers.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_BACKOFF_MS = 250;
const DEFAULT_MAX_BACKOFF_MS = 5_000;
const DEFAULT_MAX_PAGES = 50;
const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_BATCH_SIZE = 100;

function sleep(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

function readHeader(headers: CveHttpResponseLike['headers'], name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get: (k: string) => string | null }).get(name);
  }
  const rec = headers as Record<string, string | undefined>;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === target && typeof v === 'string') return v;
  }
  return null;
}

async function fetchJsonWithRetry(
  fetchFn: CveFetchFn,
  url: string,
  opts: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs: number;
    maxRetries: number;
    baseBackoffMs: number;
    maxBackoffMs: number;
  }
): Promise<unknown> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= opts.maxRetries; attempt += 1) {
    try {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(opts.timeoutMs)
        : undefined;
      const res = await fetchFn(url, {
        method: opts.method || 'GET',
        headers: { Accept: 'application/json', ...opts.headers },
        ...(opts.body ? { body: opts.body } : {}),
        ...(signal ? { signal } : {})
      });
      if (res.ok) {
        return await res.json();
      }
      const retryable = res.status === 429 || (res.status >= 500 && res.status <= 599);
      lastErr = new Error(`HTTP ${res.status} fetching ${url}`);
      if (!retryable || attempt === opts.maxRetries) throw lastErr;

      const retryAfterRaw = readHeader(res.headers, 'retry-after');
      const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
      const delayMs = Number.isFinite(retryAfterSec) && retryAfterSec >= 0
        ? Math.min(opts.maxBackoffMs, retryAfterSec * 1000)
        : Math.min(opts.maxBackoffMs, opts.baseBackoffMs * (2 ** attempt));
      await sleep(delayMs);
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (attempt === opts.maxRetries) throw lastErr;
      await sleep(Math.min(opts.maxBackoffMs, opts.baseBackoffMs * (2 ** attempt)));
    }
  }
  throw lastErr || new Error(`Failed fetching ${url}`);
}

function flushUpsertBatch(conn: CveDbConnection, buffer: CveUpsertInput[], batchSize: number, force = false): number {
  if (buffer.length === 0 || (!force && buffer.length < batchSize)) return 0;
  const slice = buffer.splice(0, buffer.length);
  return upsertCveBatch(conn, slice).upserted;
}

async function syncSingleSource(
  conn: CveDbConnection,
  source: CveSourceName,
  fetchFn: CveFetchFn,
  opts: {
    baseUrl: string;
    nvdApiKey?: string;
    osvQueries?: CveSyncOptions['osvQueries'];
    timeoutMs: number;
    maxRetries: number;
    baseBackoffMs: number;
    maxBackoffMs: number;
    maxPages: number;
    batchSize: number;
  }
): Promise<CveSyncSourceReport> {
  const attemptAt = new Date().toISOString();
  const authority = CVE_SOURCE_AUTHORITY[source];
  let ingested = 0;
  let skippedMalformed = 0;
  let pagesFetched = 0;
  let cursor = '';
  let isComplete = false;
  const buffer: CveUpsertInput[] = [];

  try {
    if (source === 'cisa_kev') {
      const payload = asObj(await fetchJsonWithRetry(fetchFn, opts.baseUrl, opts));
      pagesFetched = 1;
      const vulns = Array.isArray(payload?.vulnerabilities) ? payload.vulnerabilities : null;
      if (!vulns) throw new Error('CISA KEV payload missing vulnerabilities array');
      const retrievedAt = new Date().toISOString();
      for (const raw of vulns) {
        const norm = normalizeCisaKevRecord(raw, opts.baseUrl, retrievedAt);
        if (!norm) { skippedMalformed += 1; continue; }
        buffer.push(norm);
        ingested += flushUpsertBatch(conn, buffer, opts.batchSize);
      }
      ingested += flushUpsertBatch(conn, buffer, opts.batchSize, true);
      cursor = sanitizeUntrustedText(payload?.catalogVersion || retrievedAt, 64);
      isComplete = true;
    } else if (source === 'nvd') {
      let startIndex = 0;
      let totalResults = Number.POSITIVE_INFINITY;
      const headers: Record<string, string> = opts.nvdApiKey ? { apiKey: opts.nvdApiKey } : {};
      while (pagesFetched < opts.maxPages && startIndex < totalResults) {
        const sep = opts.baseUrl.includes('?') ? '&' : '?';
        const pageUrl = `${opts.baseUrl}${sep}startIndex=${startIndex}&resultsPerPage=100`;
        const payload = asObj(await fetchJsonWithRetry(fetchFn, pageUrl, { ...opts, headers }));
        pagesFetched += 1;
        const vulns = Array.isArray(payload?.vulnerabilities) ? payload.vulnerabilities : null;
        if (!vulns) throw new Error('NVD payload missing vulnerabilities array');
        totalResults = typeof payload?.totalResults === 'number' ? payload.totalResults : vulns.length;
        const retrievedAt = new Date().toISOString();
        for (const raw of vulns) {
          const norm = normalizeNvdRecord(raw, pageUrl, retrievedAt);
          if (!norm) { skippedMalformed += 1; continue; }
          buffer.push(norm);
          ingested += flushUpsertBatch(conn, buffer, opts.batchSize);
        }
        ingested += flushUpsertBatch(conn, buffer, opts.batchSize, true);
        startIndex += vulns.length;
        cursor = String(startIndex);
        if (vulns.length === 0) break;
      }
      isComplete = Number.isFinite(totalResults) && startIndex >= totalResults;
    } else if (source === 'first_epss') {
      let offset = 0;
      let total = Number.POSITIVE_INFINITY;
      while (pagesFetched < opts.maxPages && offset < total) {
        const sep = opts.baseUrl.includes('?') ? '&' : '?';
        const pageUrl = `${opts.baseUrl}${sep}offset=${offset}&limit=100`;
        const payload = asObj(await fetchJsonWithRetry(fetchFn, pageUrl, opts));
        pagesFetched += 1;
        const rows = Array.isArray(payload?.data) ? payload.data : null;
        if (!rows) throw new Error('FIRST EPSS payload missing data array');
        total = typeof payload?.total === 'number' ? payload.total : rows.length;
        const retrievedAt = new Date().toISOString();
        for (const raw of rows) {
          const norm = normalizeFirstEpssRecord(raw, pageUrl, retrievedAt);
          if (!norm) { skippedMalformed += 1; continue; }
          buffer.push(norm);
          ingested += flushUpsertBatch(conn, buffer, opts.batchSize);
        }
        ingested += flushUpsertBatch(conn, buffer, opts.batchSize, true);
        offset += rows.length;
        cursor = String(offset);
        if (rows.length === 0) break;
      }
      isComplete = Number.isFinite(total) && offset >= total;
    } else if (source === 'cve_v5') {
      let nextCursor = '';
      let hasMore = true;
      while (pagesFetched < opts.maxPages && hasMore) {
        const pageUrl = nextCursor
          ? `${opts.baseUrl}${opts.baseUrl.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(nextCursor)}`
          : opts.baseUrl;
        const rawPayload = await fetchJsonWithRetry(fetchFn, pageUrl, opts);
        pagesFetched += 1;
        const obj = asObj(rawPayload);
        const list = Array.isArray(rawPayload)
          ? rawPayload
          : (Array.isArray(obj?.records) ? obj.records : (Array.isArray(obj?.cves) ? obj.cves : (obj?.cveMetadata ? [obj] : null)));
        if (!list) throw new Error('CVE v5 payload missing records array or cveMetadata');
        const retrievedAt = new Date().toISOString();
        for (const raw of list) {
          const norm = normalizeCveV5Record(raw, pageUrl, retrievedAt);
          if (!norm) { skippedMalformed += 1; continue; }
          buffer.push(norm);
          ingested += flushUpsertBatch(conn, buffer, opts.batchSize);
        }
        ingested += flushUpsertBatch(conn, buffer, opts.batchSize, true);
        const incomingNext = typeof obj?.nextCursor === 'string' && obj.nextCursor.trim() ? obj.nextCursor.trim() : '';
        cursor = incomingNext || `page:${pagesFetched}`;
        hasMore = Boolean(incomingNext);
        nextCursor = incomingNext;
      }
      isComplete = !hasMore;
    } else {
      const queries = Array.isArray(opts.osvQueries) && opts.osvQueries.length > 0 ? opts.osvQueries : [null];
      let incompleteDetected = false;
      for (const q of queries) {
        if (pagesFetched >= opts.maxPages) { incompleteDetected = true; break; }
        let pageToken = '';
        let hasMore = true;
        while (pagesFetched < opts.maxPages && hasMore) {
          const bodyObj = q ? { ...q, ...(pageToken ? { page_token: pageToken } : {}) } : undefined;
          const pageUrl = !q && pageToken
            ? `${opts.baseUrl}${opts.baseUrl.includes('?') ? '&' : '?'}page_token=${encodeURIComponent(pageToken)}`
            : opts.baseUrl;
          const payload = asObj(await fetchJsonWithRetry(fetchFn, pageUrl, {
            ...opts,
            method: q ? 'POST' : 'GET',
            headers: q ? { 'Content-Type': 'application/json' } : {},
            ...(bodyObj ? { body: JSON.stringify(bodyObj) } : {})
          }));
          pagesFetched += 1;
          const vulns = Array.isArray(payload?.vulns) ? payload.vulns : (payload?.id ? [payload] : null);
          if (!vulns) throw new Error('OSV payload missing vulns array');
          const retrievedAt = new Date().toISOString();
          for (const raw of vulns) {
            const norm = normalizeOsvRecord(raw, pageUrl, retrievedAt);
            if (!norm) { skippedMalformed += 1; continue; }
            buffer.push(norm);
            ingested += flushUpsertBatch(conn, buffer, opts.batchSize);
          }
          ingested += flushUpsertBatch(conn, buffer, opts.batchSize, true);
          const nextTok = typeof payload?.next_page_token === 'string' && payload.next_page_token.trim() ? payload.next_page_token.trim() : '';
          cursor = nextTok || `page:${pagesFetched}`;
          hasMore = Boolean(nextTok);
          pageToken = nextTok;
        }
        if (hasMore) incompleteDetected = true;
      }
      isComplete = !incompleteDetected;
    }

    const doneAt = new Date().toISOString();
    upsertSourceCheckpoint(conn, {
      sourceName: source,
      cursor,
      lastAttemptAt: attemptAt,
      lastSuccessAt: doneAt,
      lastCompleteSyncAt: isComplete ? doneAt : undefined,
      isComplete,
      recordCount: ingested,
      lastError: '',
      schemaVersion: authority.schemaVersion
    });
    return { source, ok: true, isComplete, ingested, skippedMalformed, pagesFetched, cursor };
  } catch (err) {
    ingested += flushUpsertBatch(conn, buffer, opts.batchSize, true);
    const msg = err instanceof Error ? err.message : String(err);
    upsertSourceCheckpoint(conn, {
      sourceName: source,
      cursor,
      lastAttemptAt: attemptAt,
      isComplete: false,
      recordCount: ingested,
      lastError: msg,
      schemaVersion: authority.schemaVersion
    });
    return { source, ok: false, isComplete: false, ingested, skippedMalformed, pagesFetched, cursor, error: msg };
  }
}

function createDefaultFetchFn(): CveFetchFn | null {
  if (typeof globalThis.fetch !== 'function') return null;
  return async (url, init) => {
    const res = await globalThis.fetch(url, init);
    return {
      ok: res.ok,
      status: res.status,
      headers: { get: (name: string) => res.headers.get(name) },
      json: () => res.json()
    };
  };
}

/** Synchronize one or more authoritative CVE sources with bounded concurrency and checkpointing. */
export async function syncAuthoritativeCveSources(
  conn: CveDbConnection,
  options: CveSyncOptions = {}
): Promise<CveSyncResult> {
  const fetchFn: CveFetchFn | null = options.fetchFn || createDefaultFetchFn();
  if (!fetchFn) {
    throw new Error('No fetch implementation available for CVE source synchronization.');
  }
  const requested = Array.isArray(options.sources) && options.sources.length > 0
    ? options.sources.filter((s): s is CveSourceName => CVE_SOURCE_NAMES.includes(s))
    : [...CVE_SOURCE_NAMES];

  const concurrency = Math.max(1, Math.min(4, Number(options.maxConcurrency || DEFAULT_MAX_CONCURRENCY)));
  const reports: CveSyncSourceReport[] = [];
  let cursorIdx = 0;

  const worker = async (): Promise<void> => {
    while (cursorIdx < requested.length) {
      const idx = cursorIdx;
      cursorIdx += 1;
      const src = requested[idx];
      const baseUrl = options.sourceUrls?.[src] || CVE_SOURCE_AUTHORITY[src].defaultUrl;
      const rep = await syncSingleSource(conn, src, fetchFn, {
        baseUrl,
        nvdApiKey: options.nvdApiKey,
        osvQueries: options.osvQueries,
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
        baseBackoffMs: options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS,
        maxBackoffMs: options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS,
        maxPages: options.maxPages ?? DEFAULT_MAX_PAGES,
        batchSize: options.batchSize ?? DEFAULT_BATCH_SIZE
      });
      reports[idx] = rep;
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, requested.length) }, () => worker()));
  const totalIngested = reports.reduce((acc, r) => acc + (r?.ingested || 0), 0);
  const totalSkippedMalformed = reports.reduce((acc, r) => acc + (r?.skippedMalformed || 0), 0);
  return {
    ok: reports.every((r) => Boolean(r?.ok)),
    sources: reports,
    totalIngested,
    totalSkippedMalformed,
    completedAt: new Date().toISOString()
  };
}
