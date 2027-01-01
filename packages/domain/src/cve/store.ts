/**
 * Transactional SQLite persistence, exact/filtered/FTS5 queries, checkpoints,
 * and isolated derived-index management for Konoha's native CVE store.
 */

import * as crypto from 'node:crypto';
import {
  normalizeCveId,
  normalizeSeverity,
  sanitizeReferenceUrl,
  sanitizeUntrustedText,
  type CveAffectedInput,
  type CveCanonicalRecord,
  type CveDbConnection,
  type CveDetailRecord,
  type CveFilterOptions,
  type CveReferenceInput,
  type CveSearchHit,
  type CveSeverity,
  type CveUpsertInput
} from './types.js';
import { hasCveFtsTable, parseJsonStringArray } from './store_ops.js';

export {
  createIndexerJob,
  getCveDatasetStatus,
  hasActiveIndexerJob,
  hasCveFtsTable,
  listIndexerJobs,
  listSourceCheckpoints,
  updateIndexerJob,
  upsertSourceCheckpoint
} from './store_ops.js';

const MAX_CHUNK_CHARS = 1200;

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function uniqueStrings(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const val of values) {
    const clean = sanitizeUntrustedText(val, 256);
    if (!clean) continue;
    const key = clean.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function rowToCanonicalRecord(row: Record<string, unknown>): CveCanonicalRecord {
  const score = typeof row.cvss_score === 'number' ? row.cvss_score : (row.cvss_score === null || row.cvss_score === undefined ? null : Number(row.cvss_score));
  const epssScore = typeof row.epss_score === 'number' ? row.epss_score : (row.epss_score === null || row.epss_score === undefined ? null : Number(row.epss_score));
  const epssPct = typeof row.epss_percentile === 'number' ? row.epss_percentile : (row.epss_percentile === null || row.epss_percentile === undefined ? null : Number(row.epss_percentile));
  return {
    cve_id: String(row.cve_id || ''),
    lifecycle_status: String(row.lifecycle_status || 'published'),
    title: String(row.title || ''),
    description: String(row.description || ''),
    cwe_ids: parseJsonStringArray(row.cwe_ids_json),
    aliases: parseJsonStringArray(row.aliases_json),
    published_at: String(row.published_at || ''),
    modified_at: String(row.modified_at || ''),
    severity: normalizeSeverity(row.severity, score),
    cvss_score: Number.isFinite(score) ? score : null,
    cvss_version: String(row.cvss_version || ''),
    cvss_vector: String(row.cvss_vector || ''),
    cvss_source: String(row.cvss_source || ''),
    kev_listed: Number(row.kev_listed || 0) === 1,
    kev_date_added: String(row.kev_date_added || ''),
    kev_due_date: String(row.kev_due_date || ''),
    epss_score: Number.isFinite(epssScore) ? epssScore : null,
    epss_percentile: Number.isFinite(epssPct) ? epssPct : null,
    epss_date: String(row.epss_date || ''),
    primary_source: String(row.primary_source || ''),
    source_freshness_at: String(row.source_freshness_at || ''),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || '')
  };
}

export function buildCveChunkTexts(
  record: Pick<CveCanonicalRecord, 'cve_id' | 'title' | 'description' | 'cwe_ids' | 'aliases' | 'severity' | 'kev_listed'>,
  affected: ReadonlyArray<{ vendor: string; product: string; package_name: string; ecosystem: string }>,
  refs: ReadonlyArray<{ url: string }>
): string[] {
  const affectedSummary = affected
    .map((a) => [a.ecosystem, a.vendor, a.product, a.package_name].filter(Boolean).join(':'))
    .filter(Boolean)
    .slice(0, 20)
    .join(', ');
  const header = [
    record.cve_id,
    record.aliases.length > 0 ? `Aliases: ${record.aliases.join(', ')}` : '',
    `Severity: ${record.severity}${record.kev_listed ? ' (CISA KEV)' : ''}`,
    record.cwe_ids.length > 0 ? `CWE: ${record.cwe_ids.join(', ')}` : '',
    affectedSummary ? `Affected: ${affectedSummary}` : '',
    record.title ? `Title: ${record.title}` : ''
  ].filter(Boolean).join(' | ');

  const body = sanitizeUntrustedText(record.description, 8000);
  const refTail = refs.slice(0, 6).map((r) => r.url).join(' ');
  const full = [header, body, refTail ? `Refs: ${refTail}` : ''].filter(Boolean).join('\n');
  if (full.length <= MAX_CHUNK_CHARS) return [full];

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < full.length && chunks.length < 8) {
    chunks.push(full.slice(cursor, cursor + MAX_CHUNK_CHARS));
    cursor += MAX_CHUNK_CHARS - 120;
  }
  return chunks;
}

function syncDerivedRowsForCve(conn: CveDbConnection, cveId: string, ftsReady: boolean, nowIso: string): number {
  const recRow = conn.prepare('SELECT * FROM cve_records WHERE cve_id = ?').get(cveId);
  if (!recRow) return 0;
  const record = rowToCanonicalRecord(recRow);
  const affectedRows = conn.prepare('SELECT vendor, product, package_name, ecosystem FROM cve_affected WHERE cve_id = ?').all(cveId).map((r) => ({
    vendor: String(r.vendor || ''),
    product: String(r.product || ''),
    package_name: String(r.package_name || ''),
    ecosystem: String(r.ecosystem || '')
  }));
  const refRows = conn.prepare('SELECT url FROM cve_references WHERE cve_id = ?').all(cveId).map((r) => ({
    url: String(r.url || '')
  }));

  const chunkTexts = buildCveChunkTexts(record, affectedRows, refRows);
  const existingChunks = new Map<number, { id: string; content_hash: string }>();
  for (const row of conn.prepare('SELECT id, chunk_index, content_hash FROM cve_chunks WHERE cve_id = ?').all(cveId)) {
    existingChunks.set(Number(row.chunk_index), { id: String(row.id), content_hash: String(row.content_hash) });
  }

  for (let idx = 0; idx < chunkTexts.length; idx += 1) {
    const chunkText = chunkTexts[idx];
    const hash = sha256Hex(chunkText);
    const chunkId = `${cveId}#${idx}`;
    const prev = existingChunks.get(idx);
    if (!prev || prev.content_hash !== hash) {
      conn.prepare(`
        INSERT INTO cve_chunks (id, cve_id, chunk_index, chunk_text, content_hash, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(cve_id, chunk_index) DO UPDATE SET
          chunk_text = excluded.chunk_text,
          content_hash = excluded.content_hash,
          updated_at = excluded.updated_at
      `).run(chunkId, cveId, idx, chunkText, hash, nowIso);
      conn.prepare('DELETE FROM cve_chunk_embeddings WHERE chunk_id = ?').run(chunkId);
    }
  }
  conn.prepare('DELETE FROM cve_chunks WHERE cve_id = ? AND chunk_index >= ?').run(cveId, chunkTexts.length);

  if (ftsReady) {
    const affectedFts = affectedRows.map((a) => `${a.vendor} ${a.product} ${a.package_name} ${a.ecosystem}`).join(' ');
    const refsFts = refRows.map((r) => r.url).join(' ');
    conn.prepare('DELETE FROM cve_fts WHERE cve_id = ?').run(cveId);
    conn.prepare(`
      INSERT INTO cve_fts (cve_id, aliases, affected, cwe, description, refs)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      cveId,
      record.aliases.join(' '),
      affectedFts,
      record.cwe_ids.join(' '),
      `${record.title} ${record.description}`.trim(),
      refsFts
    );
  }
  return chunkTexts.length;
}

function mergeUpsertInputWithExisting(
  existing: CveCanonicalRecord | null,
  item: CveUpsertInput,
  nowIso: string
): {
  cveId: string;
  lifecycleStatus: string;
  title: string;
  description: string;
  cweIds: string[];
  aliases: string[];
  publishedAt: string;
  modifiedAt: string;
  severity: CveSeverity;
  cvssScore: number | null;
  cvssVersion: string;
  cvssVector: string;
  cvssSource: string;
  kevListed: number;
  kevDateAdded: string;
  kevDueDate: string;
  epssScore: number | null;
  epssPercentile: number | null;
  epssDate: string;
  primarySource: string;
  sourceFreshnessAt: string;
  createdAt: string;
  updatedAt: string;
} {
  const cveId = normalizeCveId(item.cveId);
  const incomingScore = typeof item.cvssScore === 'number' && Number.isFinite(item.cvssScore) ? item.cvssScore : null;
  const incomingSeverity = item.severity !== undefined || incomingScore !== null
    ? normalizeSeverity(item.severity, incomingScore)
    : null;
  const useIncomingSeverity = incomingSeverity !== null && (incomingSeverity !== 'unknown' || !existing || existing.severity === 'unknown');

  const mergedScore = incomingScore !== null ? incomingScore : (existing ? existing.cvss_score : null);
  const mergedSeverity: CveSeverity = useIncomingSeverity && incomingSeverity
    ? incomingSeverity
    : (existing ? existing.severity : normalizeSeverity(item.severity, mergedScore));

  return {
    cveId,
    lifecycleStatus: sanitizeUntrustedText(item.lifecycleStatus, 64) || existing?.lifecycle_status || 'published',
    title: sanitizeUntrustedText(item.title, 512) || existing?.title || '',
    description: sanitizeUntrustedText(item.description, 16000) || existing?.description || '',
    cweIds: uniqueStrings([...(existing?.cwe_ids || []), ...(item.cweIds || [])]),
    aliases: uniqueStrings([...(existing?.aliases || []), ...(item.aliases || [])]).filter((a) => a.toUpperCase() !== cveId),
    publishedAt: sanitizeUntrustedText(item.publishedAt, 64) || existing?.published_at || '',
    modifiedAt: sanitizeUntrustedText(item.modifiedAt, 64) || existing?.modified_at || '',
    severity: mergedSeverity,
    cvssScore: mergedScore,
    cvssVersion: sanitizeUntrustedText(item.cvssVersion, 32) || existing?.cvss_version || '',
    cvssVector: sanitizeUntrustedText(item.cvssVector, 256) || existing?.cvss_vector || '',
    cvssSource: sanitizeUntrustedText(item.cvssSource, 128) || existing?.cvss_source || '',
    kevListed: item.kevListed === true || existing?.kev_listed === true ? 1 : 0,
    kevDateAdded: sanitizeUntrustedText(item.kevDateAdded, 64) || existing?.kev_date_added || '',
    kevDueDate: sanitizeUntrustedText(item.kevDueDate, 64) || existing?.kev_due_date || '',
    epssScore: typeof item.epssScore === 'number' && Number.isFinite(item.epssScore) ? item.epssScore : (existing?.epss_score ?? null),
    epssPercentile: typeof item.epssPercentile === 'number' && Number.isFinite(item.epssPercentile) ? item.epssPercentile : (existing?.epss_percentile ?? null),
    epssDate: sanitizeUntrustedText(item.epssDate, 64) || existing?.epss_date || '',
    primarySource: existing?.primary_source && (item.primarySource === 'cisa_kev' || item.primarySource === 'first_epss')
      ? existing.primary_source
      : (sanitizeUntrustedText(item.primarySource, 64) || existing?.primary_source || 'unknown'),
    sourceFreshnessAt: sanitizeUntrustedText(item.sourceFreshnessAt, 64) || nowIso,
    createdAt: existing?.created_at || nowIso,
    updatedAt: nowIso
  };
}

function persistChildRelations(
  conn: CveDbConnection,
  cveId: string,
  item: CveUpsertInput,
  nowIso: string
): void {
  if (item.sourceSnapshot) {
    const snap = item.sourceSnapshot;
    const rawJson = JSON.stringify(snap.rawPayload ?? {});
    const hash = sha256Hex(rawJson);
    const srcName = sanitizeUntrustedText(snap.sourceName, 64) || 'unknown';
    conn.prepare(`
      INSERT INTO cve_source_records (
        id, cve_id, source_name, source_url, retrieved_at,
        source_published_at, source_modified_at, schema_version, content_hash, raw_payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(cve_id, source_name) DO UPDATE SET
        source_url = excluded.source_url,
        retrieved_at = excluded.retrieved_at,
        source_published_at = excluded.source_published_at,
        source_modified_at = excluded.source_modified_at,
        schema_version = excluded.schema_version,
        content_hash = excluded.content_hash,
        raw_payload_json = excluded.raw_payload_json
    `).run(
      `${cveId}::${srcName}`,
      cveId,
      srcName,
      sanitizeReferenceUrl(snap.sourceUrl) || sanitizeUntrustedText(snap.sourceUrl, 512),
      sanitizeUntrustedText(snap.retrievedAt, 64) || nowIso,
      sanitizeUntrustedText(snap.sourcePublishedAt, 64),
      sanitizeUntrustedText(snap.sourceModifiedAt, 64),
      sanitizeUntrustedText(snap.schemaVersion, 64),
      hash,
      rawJson
    );
  }

  if (Array.isArray(item.affected) && item.affected.length > 0) {
    const sourceTag = sanitizeUntrustedText(item.sourceSnapshot?.sourceName || item.primarySource, 64);
    if (sourceTag) {
      conn.prepare('DELETE FROM cve_affected WHERE cve_id = ? AND source_name = ?').run(cveId, sourceTag);
    }
    for (const aff of item.affected as CveAffectedInput[]) {
      const vendor = sanitizeUntrustedText(aff.vendor, 256);
      const product = sanitizeUntrustedText(aff.product, 256);
      const pkg = sanitizeUntrustedText(aff.packageName, 256);
      const eco = sanitizeUntrustedText(aff.ecosystem, 128);
      const cpe = sanitizeUntrustedText(aff.cpe, 512);
      const purl = sanitizeUntrustedText(aff.purl, 512);
      const verAff = sanitizeUntrustedText(aff.versionAffected, 256);
      const verFix = sanitizeUntrustedText(aff.versionFixed, 256);
      const affSrc = sanitizeUntrustedText(aff.sourceName, 64) || sourceTag;
      if (!vendor && !product && !pkg && !cpe && !purl) continue;
      const affId = sha256Hex(`${cveId}|${affSrc}|${vendor}|${product}|${pkg}|${eco}|${cpe}|${verAff}|${verFix}`).slice(0, 32);
      conn.prepare(`
        INSERT OR REPLACE INTO cve_affected (
          id, cve_id, vendor, product, package_name, ecosystem,
          cpe, purl, version_affected, version_fixed, source_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(affId, cveId, vendor, product, pkg, eco, cpe, purl, verAff, verFix, affSrc);
    }
  }

  if (Array.isArray(item.cvss)) {
    for (const metric of item.cvss) {
      if (typeof metric.baseScore !== 'number' || !Number.isFinite(metric.baseScore)) continue;
      const ver = sanitizeUntrustedText(metric.version, 32) || '3.1';
      const scoringSrc = sanitizeUntrustedText(metric.scoringSource, 128) || 'unknown';
      const sev = normalizeSeverity(metric.severity, metric.baseScore);
      const cvssId = sha256Hex(`${cveId}|${ver}|${scoringSrc}`).slice(0, 32);
      conn.prepare(`
        INSERT INTO cve_cvss (id, cve_id, version, vector, base_score, severity, scoring_source)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cve_id, version, scoring_source) DO UPDATE SET
          vector = excluded.vector,
          base_score = excluded.base_score,
          severity = excluded.severity
      `).run(cvssId, cveId, ver, sanitizeUntrustedText(metric.vector, 256), metric.baseScore, sev, scoringSrc);
    }
  }

  if (Array.isArray(item.references)) {
    for (const ref of item.references as CveReferenceInput[]) {
      const url = sanitizeReferenceUrl(ref.url);
      if (!url) continue;
      const refId = sha256Hex(`${cveId}|${url}`).slice(0, 32);
      conn.prepare(`
        INSERT INTO cve_references (id, cve_id, url, ref_type, source_name)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(cve_id, url) DO UPDATE SET
          ref_type = excluded.ref_type,
          source_name = excluded.source_name
      `).run(refId, cveId, url, sanitizeUntrustedText(ref.refType, 64) || 'advisory', sanitizeUntrustedText(ref.sourceName || item.primarySource, 64));
    }
  }
}

/** Atomically upsert a batch of CVE records, child relations, chunks, and isolated FTS5 entries. */
export function upsertCveBatch(conn: CveDbConnection, items: readonly CveUpsertInput[]): { upserted: number; skipped: number } {
  if (!Array.isArray(items) || items.length === 0) return { upserted: 0, skipped: 0 };
  const ftsReady = hasCveFtsTable(conn);
  const nowIso = new Date().toISOString();
  let upserted = 0;
  let skipped = 0;

  conn.exec('SAVEPOINT konoha_cve_upsert');
  try {
    for (const item of items) {
      const cveId = normalizeCveId(item?.cveId);
      if (!cveId || cveId.length < 4) {
        skipped += 1;
        continue;
      }
      const existingRow = conn.prepare('SELECT * FROM cve_records WHERE cve_id = ?').get(cveId);
      const existing = existingRow ? rowToCanonicalRecord(existingRow) : null;
      const merged = mergeUpsertInputWithExisting(existing, item, nowIso);

      conn.prepare(`
        INSERT INTO cve_records (
          cve_id, lifecycle_status, title, description, cwe_ids_json, aliases_json,
          published_at, modified_at, severity, cvss_score, cvss_version, cvss_vector, cvss_source,
          kev_listed, kev_date_added, kev_due_date, epss_score, epss_percentile, epss_date,
          primary_source, source_freshness_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cve_id) DO UPDATE SET
          lifecycle_status = excluded.lifecycle_status,
          title = excluded.title,
          description = excluded.description,
          cwe_ids_json = excluded.cwe_ids_json,
          aliases_json = excluded.aliases_json,
          published_at = excluded.published_at,
          modified_at = excluded.modified_at,
          severity = excluded.severity,
          cvss_score = excluded.cvss_score,
          cvss_version = excluded.cvss_version,
          cvss_vector = excluded.cvss_vector,
          cvss_source = excluded.cvss_source,
          kev_listed = excluded.kev_listed,
          kev_date_added = excluded.kev_date_added,
          kev_due_date = excluded.kev_due_date,
          epss_score = excluded.epss_score,
          epss_percentile = excluded.epss_percentile,
          epss_date = excluded.epss_date,
          primary_source = excluded.primary_source,
          source_freshness_at = excluded.source_freshness_at,
          updated_at = excluded.updated_at
      `).run(
        merged.cveId, merged.lifecycleStatus, merged.title, merged.description,
        JSON.stringify(merged.cweIds), JSON.stringify(merged.aliases),
        merged.publishedAt, merged.modifiedAt, merged.severity, merged.cvssScore,
        merged.cvssVersion, merged.cvssVector, merged.cvssSource,
        merged.kevListed, merged.kevDateAdded, merged.kevDueDate,
        merged.epssScore, merged.epssPercentile, merged.epssDate,
        merged.primarySource, merged.sourceFreshnessAt, merged.createdAt, merged.updatedAt
      );

      persistChildRelations(conn, cveId, item, nowIso);
      syncDerivedRowsForCve(conn, cveId, ftsReady, nowIso);
      upserted += 1;
    }
    conn.exec('RELEASE konoha_cve_upsert');
    return { upserted, skipped };
  } catch (err) {
    try { conn.exec('ROLLBACK TO konoha_cve_upsert; RELEASE konoha_cve_upsert;'); } catch { /* rethrow original */ }
    throw err;
  }
}

/** Exact structured CVE lookup by canonical CVE ID or exact alias (never vector-only). */
export function getCveById(conn: CveDbConnection, idOrAlias: string): CveDetailRecord | null {
  const norm = normalizeCveId(idOrAlias);
  if (!norm) return null;
  let row = conn.prepare('SELECT * FROM cve_records WHERE UPPER(cve_id) = ?').get(norm);
  if (!row) {
    const candidates = conn.prepare('SELECT * FROM cve_records WHERE UPPER(aliases_json) LIKE ?').all(`%"${norm}"%`);
    row = candidates.find((c) => parseJsonStringArray(c.aliases_json).some((a) => a.toUpperCase() === norm));
  }
  if (!row) return null;

  const base = rowToCanonicalRecord(row);
  const affected = conn.prepare(
    'SELECT vendor, product, package_name, ecosystem, cpe, purl, version_affected, version_fixed, source_name FROM cve_affected WHERE cve_id = ? ORDER BY vendor, product, package_name'
  ).all(base.cve_id).map((r) => ({
    vendor: String(r.vendor || ''),
    product: String(r.product || ''),
    package_name: String(r.package_name || ''),
    ecosystem: String(r.ecosystem || ''),
    cpe: String(r.cpe || ''),
    purl: String(r.purl || ''),
    version_affected: String(r.version_affected || ''),
    version_fixed: String(r.version_fixed || ''),
    source_name: String(r.source_name || '')
  }));
  const cvss = conn.prepare(
    'SELECT version, vector, base_score, severity, scoring_source FROM cve_cvss WHERE cve_id = ? ORDER BY base_score DESC'
  ).all(base.cve_id).map((r) => ({
    version: String(r.version || ''),
    vector: String(r.vector || ''),
    base_score: Number(r.base_score || 0),
    severity: normalizeSeverity(r.severity, Number(r.base_score)),
    scoring_source: String(r.scoring_source || '')
  }));
  const references = conn.prepare(
    'SELECT url, ref_type, source_name FROM cve_references WHERE cve_id = ? ORDER BY url'
  ).all(base.cve_id).map((r) => ({
    url: String(r.url || ''),
    ref_type: String(r.ref_type || ''),
    source_name: String(r.source_name || '')
  }));
  const sources = conn.prepare(
    'SELECT source_name, source_url, retrieved_at, source_published_at, source_modified_at, schema_version, content_hash FROM cve_source_records WHERE cve_id = ? ORDER BY retrieved_at DESC'
  ).all(base.cve_id).map((r) => ({
    source_name: String(r.source_name || ''),
    source_url: String(r.source_url || ''),
    retrieved_at: String(r.retrieved_at || ''),
    source_published_at: String(r.source_published_at || ''),
    source_modified_at: String(r.source_modified_at || ''),
    schema_version: String(r.schema_version || ''),
    content_hash: String(r.content_hash || '')
  }));

  return { ...base, affected, cvss, references, sources };
}

function buildFilterWhere(filters: CveFilterOptions, alias = 'r'): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.severity && filters.severity !== 'all') {
    clauses.push(`${alias}.severity = ?`);
    params.push(normalizeSeverity(filters.severity));
  }
  if (filters.year !== undefined && String(filters.year).trim()) {
    const yr = String(filters.year).trim().replace(/[^0-9]/g, '');
    if (yr.length === 4) {
      clauses.push(`(${alias}.published_at LIKE ? OR ${alias}.cve_id LIKE ?)`);
      params.push(`${yr}%`, `CVE-${yr}-%`);
    }
  }
  if (filters.kevOnly) {
    clauses.push(`${alias}.kev_listed = 1`);
  }
  if (filters.status && filters.status.trim()) {
    clauses.push(`LOWER(${alias}.lifecycle_status) = ?`);
    params.push(filters.status.trim().toLowerCase());
  }
  if (filters.vendor || filters.product || filters.ecosystem) {
    const subClauses: string[] = [`a.cve_id = ${alias}.cve_id`];
    if (filters.vendor && filters.vendor.trim()) {
      subClauses.push('LOWER(a.vendor) LIKE ?');
      params.push(`%${filters.vendor.trim().toLowerCase()}%`);
    }
    if (filters.product && filters.product.trim()) {
      subClauses.push('(LOWER(a.product) LIKE ? OR LOWER(a.package_name) LIKE ?)');
      const pat = `%${filters.product.trim().toLowerCase()}%`;
      params.push(pat, pat);
    }
    if (filters.ecosystem && filters.ecosystem.trim()) {
      subClauses.push('LOWER(a.ecosystem) = ?');
      params.push(filters.ecosystem.trim().toLowerCase());
    }
    clauses.push(`EXISTS (SELECT 1 FROM cve_affected a WHERE ${subClauses.join(' AND ')})`);
  }

  return { clauses, params };
}

/** List canonical CVEs for any of the 6 severity levels (`critical`..`unknown`) or `'all'`. */
export function listCvesByLevel(
  conn: CveDbConnection,
  level: CveSeverity | 'all',
  options: Omit<CveFilterOptions, 'severity'> = {}
): { items: CveCanonicalRecord[]; total: number } {
  const filters: CveFilterOptions = { ...options, severity: level };
  const { clauses, params } = buildFilterWhere(filters, 'r');
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(200, Number(options.limit || 25)));
  const offset = Math.max(0, Number(options.offset || 0));

  const countRow = conn.prepare(`SELECT COUNT(*) AS cnt FROM cve_records r ${whereSql}`).get(...params);
  const total = Number(countRow?.cnt || 0);
  const rows = conn.prepare(`
    SELECT r.* FROM cve_records r
    ${whereSql}
    ORDER BY r.kev_listed DESC, COALESCE(r.cvss_score, -1) DESC, r.published_at DESC, r.cve_id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  return { items: rows.map(rowToCanonicalRecord), total };
}

function buildSafeFtsQuery(rawQuery: string): string {
  const tokens = rawQuery
    .trim()
    .split(/[^A-Za-z0-9_.-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ');
}

/** Search isolated `cve_fts` (with LIKE fallback if FTS5 unavailable) plus structured metadata filters. */
export function searchCvesFts(
  conn: CveDbConnection,
  query: string,
  filters: CveFilterOptions = {}
): CveSearchHit[] {
  const limit = Math.max(1, Math.min(100, Number(filters.limit || 20)));
  const offset = Math.max(0, Number(filters.offset || 0));
  const cleanQuery = sanitizeUntrustedText(query, 512);
  const { clauses, params } = buildFilterWhere(filters, 'r');

  if (!cleanQuery) {
    return listCvesByLevel(conn, filters.severity || 'all', filters).items.map((record) => ({
      record,
      score: record.kev_listed ? 1.0 : (record.cvss_score !== null ? record.cvss_score / 10 : 0.1),
      match_mode: 'exact',
      matched_snippet: record.title || record.description.slice(0, 200)
    }));
  }

  const ftsQuery = buildSafeFtsQuery(cleanQuery);
  if (ftsQuery && hasCveFtsTable(conn)) {
    try {
      const ftsClauses = ['cve_fts MATCH ?', ...clauses];
      const rows = conn.prepare(`
        SELECT r.*, bm25(cve_fts) AS rank_score
        FROM cve_fts
        JOIN cve_records r ON r.cve_id = cve_fts.cve_id
        WHERE ${ftsClauses.join(' AND ')}
        ORDER BY rank_score ASC, r.kev_listed DESC, COALESCE(r.cvss_score, -1) DESC
        LIMIT ? OFFSET ?
      `).all(ftsQuery, ...params, limit, offset);
      return rows.map((row) => {
        const record = rowToCanonicalRecord(row);
        const rawRank = typeof row.rank_score === 'number' ? Math.abs(row.rank_score) : 1;
        return {
          record,
          score: Number((1 / (1 + rawRank)).toFixed(4)),
          match_mode: 'fts5',
          matched_snippet: record.title || record.description.slice(0, 220)
        };
      });
    } catch {
      // Fall through to deterministic LIKE fallback if query syntax cannot be parsed by FTS5.
    }
  }

  const likePat = `%${cleanQuery.toLowerCase()}%`;
  const likeClauses = [
    '(LOWER(r.cve_id) LIKE ? OR LOWER(r.title) LIKE ? OR LOWER(r.description) LIKE ? OR LOWER(r.aliases_json) LIKE ?)',
    ...clauses
  ];
  const rows = conn.prepare(`
    SELECT r.* FROM cve_records r
    WHERE ${likeClauses.join(' AND ')}
    ORDER BY r.kev_listed DESC, COALESCE(r.cvss_score, -1) DESC, r.published_at DESC
    LIMIT ? OFFSET ?
  `).all(likePat, likePat, likePat, likePat, ...params, limit, offset);
  return rows.map((row) => {
    const record = rowToCanonicalRecord(row);
    return {
      record,
      score: 0.5,
      match_mode: 'like',
      matched_snippet: record.title || record.description.slice(0, 220)
    };
  });
}

/** Rebuild ONLY derived `cve_chunks` and `cve_fts` from canonical `cve_records` without touching canonical rows or other tables. */
export function rebuildCveFtsIndex(conn: CveDbConnection): { cvesRebuilt: number; chunksRebuilt: number; ftsReady: boolean } {
  const ftsReady = hasCveFtsTable(conn);
  const nowIso = new Date().toISOString();
  let cvesRebuilt = 0;
  let chunksRebuilt = 0;

  conn.exec('SAVEPOINT konoha_cve_fts_rebuild');
  try {
    if (ftsReady) {
      conn.exec('DELETE FROM cve_fts');
    }
    const ids = conn.prepare('SELECT cve_id FROM cve_records ORDER BY cve_id').all().map((r) => String(r.cve_id || ''));
    for (const cveId of ids) {
      if (!cveId) continue;
      chunksRebuilt += syncDerivedRowsForCve(conn, cveId, ftsReady, nowIso);
      cvesRebuilt += 1;
    }
    conn.exec('RELEASE konoha_cve_fts_rebuild');
    return { cvesRebuilt, chunksRebuilt, ftsReady };
  } catch (err) {
    try { conn.exec('ROLLBACK TO konoha_cve_fts_rebuild; RELEASE konoha_cve_fts_rebuild;'); } catch { /* rethrow */ }
    throw err;
  }
}
