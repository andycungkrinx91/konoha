/**
 * Pure normalization parsers for authoritative CVE feeds:
 * `cve_v5`, `nvd`, `cisa_kev`, `first_epss`, and `osv`.
 *
 * Untrusted text and URLs are sanitized; malformed items return `null`.
 */

import {
  CVE_SOURCE_AUTHORITY,
  normalizeCveId,
  normalizeSeverity,
  sanitizeReferenceUrl,
  sanitizeUntrustedText,
  type CveAffectedInput,
  type CveCvssInput,
  type CveReferenceInput,
  type CveUpsertInput
} from './types.js';

export type AnyObj = Record<string, unknown>;

export function asObj(val: unknown): AnyObj | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as AnyObj) : null;
}

function extractCveV5Cvss(metricsArr: unknown): CveCvssInput[] {
  if (!Array.isArray(metricsArr)) return [];
  const out: CveCvssInput[] = [];
  const keys: Array<[string, string]> = [
    ['cvssV4_0', '4.0'],
    ['cvssV3_1', '3.1'],
    ['cvssV3_0', '3.0'],
    ['cvssV2_0', '2.0']
  ];
  for (const entry of metricsArr) {
    const m = asObj(entry);
    if (!m) continue;
    for (const [field, fallbackVer] of keys) {
      const sub = asObj(m[field]);
      if (!sub || typeof sub.baseScore !== 'number') continue;
      out.push({
        version: sanitizeUntrustedText(sub.version, 16) || fallbackVer,
        vector: sanitizeUntrustedText(sub.vectorString, 256),
        baseScore: sub.baseScore,
        severity: normalizeSeverity(sub.baseSeverity, sub.baseScore),
        scoringSource: 'cve_v5'
      });
    }
  }
  return out;
}

/** Normalize a CVE JSON 5.x record into canonical upsert input (null when malformed). */
export function normalizeCveV5Record(raw: unknown, sourceUrl: string, retrievedAt: string): CveUpsertInput | null {
  const obj = asObj(raw);
  const meta = asObj(obj?.cveMetadata);
  const cveId = normalizeCveId(meta?.cveId);
  if (!cveId || !/^CVE-\d{4}-\d{4,}$/.test(cveId)) return null;

  const containers = asObj(obj?.containers);
  const cna = asObj(containers?.cna);
  const state = sanitizeUntrustedText(meta?.state, 32).toLowerCase() || 'published';
  const isRejected = state === 'rejected';
  const descArr = Array.isArray(isRejected ? cna?.rejectedReasons : cna?.descriptions)
    ? (isRejected ? cna?.rejectedReasons : cna?.descriptions) as unknown[]
    : (Array.isArray(cna?.descriptions) ? cna?.descriptions as unknown[] : []);
  const enDesc = descArr
    .map((d) => asObj(d))
    .find((d) => d && typeof d.value === 'string' && (!d.lang || String(d.lang).toLowerCase().startsWith('en')));
  const description = sanitizeUntrustedText(enDesc?.value ?? asObj(descArr[0])?.value, 16000);
  const title = sanitizeUntrustedText(cna?.title, 512) || (description ? description.slice(0, 140) : cveId);

  const cweIds: string[] = [];
  if (Array.isArray(cna?.problemTypes)) {
    for (const pt of cna.problemTypes) {
      const descs = asObj(pt)?.descriptions;
      if (!Array.isArray(descs)) continue;
      for (const d of descs) {
        const cwe = sanitizeUntrustedText(asObj(d)?.cweId, 64);
        if (cwe) cweIds.push(cwe);
      }
    }
  }

  const cvss = extractCveV5Cvss(cna?.metrics);
  if (Array.isArray(containers?.adp)) {
    for (const adp of containers.adp) {
      cvss.push(...extractCveV5Cvss(asObj(adp)?.metrics));
    }
  }
  const bestCvss = cvss.slice().sort((a, b) => b.baseScore - a.baseScore)[0];

  const affected: CveAffectedInput[] = [];
  if (Array.isArray(cna?.affected)) {
    for (const aff of cna.affected) {
      const a = asObj(aff);
      if (!a) continue;
      const versions = Array.isArray(a.versions) ? a.versions.map((v) => asObj(v)).filter(Boolean) as AnyObj[] : [];
      const affVers = versions.filter((v) => v.status !== 'unaffected').map((v) => String(v.version || '')).filter(Boolean).join(', ');
      const fixVers = versions.filter((v) => v.status === 'unaffected' || v.lessThan).map((v) => String(v.lessThan || v.version || '')).filter(Boolean).join(', ');
      affected.push({
        vendor: sanitizeUntrustedText(a.vendor, 256),
        product: sanitizeUntrustedText(a.product, 256),
        packageName: sanitizeUntrustedText(a.packageName, 256),
        ecosystem: sanitizeUntrustedText(a.collectionURL ? 'ecosystem' : '', 64),
        cpe: Array.isArray(a.cpes) && typeof a.cpes[0] === 'string' ? a.cpes[0] : '',
        versionAffected: affVers,
        versionFixed: fixVers,
        sourceName: 'cve_v5'
      });
    }
  }

  const references: CveReferenceInput[] = [];
  if (Array.isArray(cna?.references)) {
    for (const r of cna.references) {
      const refObj = asObj(r);
      const url = sanitizeReferenceUrl(refObj?.url);
      if (url) references.push({ url, refType: Array.isArray(refObj?.tags) && typeof refObj.tags[0] === 'string' ? refObj.tags[0] : 'advisory', sourceName: 'cve_v5' });
    }
  }

  const aliases = Array.isArray(cna?.x_aliases) ? cna.x_aliases.filter((x): x is string => typeof x === 'string') : [];
  const tags = Array.isArray(cna?.tags) ? cna.tags.map((t) => String(t).toLowerCase()) : [];
  const lifecycleStatus = isRejected ? 'rejected' : (tags.includes('disputed') ? 'disputed' : 'published');

  return {
    cveId,
    lifecycleStatus,
    title,
    description,
    cweIds,
    aliases,
    publishedAt: sanitizeUntrustedText(meta?.datePublished, 64),
    modifiedAt: sanitizeUntrustedText(meta?.dateUpdated, 64),
    severity: bestCvss ? normalizeSeverity(bestCvss.severity, bestCvss.baseScore) : 'unknown',
    cvssScore: bestCvss ? bestCvss.baseScore : null,
    cvssVersion: bestCvss ? bestCvss.version : '',
    cvssVector: bestCvss ? (bestCvss.vector || '') : '',
    cvssSource: bestCvss ? bestCvss.scoringSource : '',
    primarySource: 'cve_v5',
    sourceFreshnessAt: retrievedAt,
    affected,
    cvss,
    references,
    sourceSnapshot: {
      sourceName: 'cve_v5',
      sourceUrl,
      retrievedAt,
      sourcePublishedAt: sanitizeUntrustedText(meta?.datePublished, 64),
      sourceModifiedAt: sanitizeUntrustedText(meta?.dateUpdated, 64),
      schemaVersion: sanitizeUntrustedText(obj?.dataVersion, 32) || CVE_SOURCE_AUTHORITY.cve_v5.schemaVersion,
      rawPayload: raw
    }
  };
}

function extractNvdCvss(metrics: AnyObj | null): CveCvssInput[] {
  if (!metrics) return [];
  const out: CveCvssInput[] = [];
  const fields: Array<[string, string]> = [
    ['cvssMetricV40', '4.0'],
    ['cvssMetricV31', '3.1'],
    ['cvssMetricV30', '3.0'],
    ['cvssMetricV2', '2.0']
  ];
  for (const [key, ver] of fields) {
    const arr = metrics[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const m = asObj(item);
      const data = asObj(m?.cvssData);
      if (!data || typeof data.baseScore !== 'number') continue;
      out.push({
        version: sanitizeUntrustedText(data.version, 16) || ver,
        vector: sanitizeUntrustedText(data.vectorString, 256),
        baseScore: data.baseScore,
        severity: normalizeSeverity(data.baseSeverity ?? m?.baseSeverity, data.baseScore),
        scoringSource: sanitizeUntrustedText(m?.source, 128) || 'nvd'
      });
    }
  }
  return out;
}

function extractNvdWeaknesses(weaknesses: unknown): string[] {
  if (!Array.isArray(weaknesses)) return [];
  const cweIds: string[] = [];
  for (const w of weaknesses) {
    const ds = asObj(w)?.description;
    if (!Array.isArray(ds)) continue;
    for (const d of ds) {
      const val = sanitizeUntrustedText(asObj(d)?.value, 64);
      if (/^CWE-\d+$/i.test(val)) cweIds.push(val.toUpperCase());
    }
  }
  return cweIds;
}

function extractNvdCpeMatches(node: unknown, out: CveAffectedInput[]): void {
  const matches = asObj(node)?.cpeMatch;
  if (!Array.isArray(matches)) return;
  for (const m of matches) {
    const cm = asObj(m);
    const criteria = sanitizeUntrustedText(cm?.criteria, 512);
    if (!criteria) continue;
    const parts = criteria.split(':');
    out.push({
      vendor: parts[3] && parts[3] !== '*' ? parts[3] : '',
      product: parts[4] && parts[4] !== '*' ? parts[4] : '',
      cpe: criteria,
      versionAffected: parts[5] && parts[5] !== '*' ? parts[5] : '',
      versionFixed: sanitizeUntrustedText(cm?.versionEndExcluding, 128),
      sourceName: 'nvd'
    });
  }
}

function extractNvdAffected(configurations: unknown): CveAffectedInput[] {
  if (!Array.isArray(configurations)) return [];
  const affected: CveAffectedInput[] = [];
  for (const cfg of configurations) {
    const nodes = asObj(cfg)?.nodes;
    if (!Array.isArray(nodes)) continue;
    for (const node of nodes) {
      extractNvdCpeMatches(node, affected);
    }
  }
  return affected;
}

/** Normalize a NIST NVD API 2.0 vulnerability entry (null when malformed). */
export function normalizeNvdRecord(raw: unknown, sourceUrl: string, retrievedAt: string): CveUpsertInput | null {
  const outer = asObj(raw);
  const cve = asObj(outer?.cve) || outer;
  const cveId = normalizeCveId(cve?.id);
  if (!cveId || !/^CVE-\d{4}-\d{4,}$/.test(cveId)) return null;

  const descriptions = Array.isArray(cve?.descriptions) ? cve.descriptions : [];
  const en = descriptions.map((d) => asObj(d)).find((d) => d && d.lang === 'en' && typeof d.value === 'string');
  const description = sanitizeUntrustedText(en?.value ?? asObj(descriptions[0])?.value, 16000);
  const vulnStatus = sanitizeUntrustedText(cve?.vulnStatus, 64).toLowerCase();
  const lifecycleStatus = vulnStatus.includes('reject')
    ? 'rejected'
    : (vulnStatus.includes('disput') ? 'disputed' : 'published');

  const cweIds = extractNvdWeaknesses(cve?.weaknesses);
  const cvss = extractNvdCvss(asObj(cve?.metrics));
  const best = cvss.slice().sort((a, b) => b.baseScore - a.baseScore)[0];
  const affected = extractNvdAffected(cve?.configurations);

  const references: CveReferenceInput[] = [];
  if (Array.isArray(cve?.references)) {
    for (const r of cve.references) {
      const ro = asObj(r);
      const url = sanitizeReferenceUrl(ro?.url);
      if (url) references.push({ url, refType: Array.isArray(ro?.tags) && typeof ro.tags[0] === 'string' ? ro.tags[0] : 'advisory', sourceName: 'nvd' });
    }
  }

  return {
    cveId,
    lifecycleStatus,
    title: description ? description.slice(0, 140) : cveId,
    description,
    cweIds,
    publishedAt: sanitizeUntrustedText(cve?.published, 64),
    modifiedAt: sanitizeUntrustedText(cve?.lastModified, 64),
    severity: best ? normalizeSeverity(best.severity, best.baseScore) : 'unknown',
    cvssScore: best ? best.baseScore : null,
    cvssVersion: best ? best.version : '',
    cvssVector: best ? (best.vector || '') : '',
    cvssSource: best ? best.scoringSource : '',
    primarySource: 'nvd',
    sourceFreshnessAt: retrievedAt,
    affected,
    cvss,
    references,
    sourceSnapshot: {
      sourceName: 'nvd',
      sourceUrl,
      retrievedAt,
      sourcePublishedAt: sanitizeUntrustedText(cve?.published, 64),
      sourceModifiedAt: sanitizeUntrustedText(cve?.lastModified, 64),
      schemaVersion: CVE_SOURCE_AUTHORITY.nvd.schemaVersion,
      rawPayload: raw
    }
  };
}

/** Normalize a CISA KEV catalog entry (null when malformed). */
export function normalizeCisaKevRecord(raw: unknown, sourceUrl: string, retrievedAt: string): CveUpsertInput | null {
  const obj = asObj(raw);
  const cveId = normalizeCveId(obj?.cveID ?? obj?.cveId);
  if (!cveId || !/^CVE-\d{4}-\d{4,}$/.test(cveId)) return null;

  const vendor = sanitizeUntrustedText(obj?.vendorProject, 256);
  const product = sanitizeUntrustedText(obj?.product, 256);
  const refs: CveReferenceInput[] = [];
  const notes = sanitizeUntrustedText(obj?.notes, 2000);
  for (const token of notes.split(/[\s;]+/)) {
    const url = sanitizeReferenceUrl(token);
    if (url) refs.push({ url, refType: 'kev_advisory', sourceName: 'cisa_kev' });
  }

  return {
    cveId,
    title: sanitizeUntrustedText(obj?.vulnerabilityName, 512) || cveId,
    description: sanitizeUntrustedText(obj?.shortDescription, 16000),
    kevListed: true,
    kevDateAdded: sanitizeUntrustedText(obj?.dateAdded, 64),
    kevDueDate: sanitizeUntrustedText(obj?.dueDate, 64),
    primarySource: 'cisa_kev',
    sourceFreshnessAt: retrievedAt,
    affected: vendor || product ? [{ vendor, product, sourceName: 'cisa_kev' }] : [],
    references: refs,
    sourceSnapshot: {
      sourceName: 'cisa_kev',
      sourceUrl,
      retrievedAt,
      sourcePublishedAt: sanitizeUntrustedText(obj?.dateAdded, 64),
      sourceModifiedAt: sanitizeUntrustedText(obj?.dateAdded, 64),
      schemaVersion: CVE_SOURCE_AUTHORITY.cisa_kev.schemaVersion,
      rawPayload: raw
    }
  };
}

/** Normalize a FIRST EPSS entry (null when malformed). */
export function normalizeFirstEpssRecord(raw: unknown, sourceUrl: string, retrievedAt: string): CveUpsertInput | null {
  const obj = asObj(raw);
  const cveId = normalizeCveId(obj?.cve);
  const epss = Number(obj?.epss);
  const percentile = Number(obj?.percentile);
  if (!cveId || !/^CVE-\d{4}-\d{4,}$/.test(cveId) || !Number.isFinite(epss)) return null;

  return {
    cveId,
    epssScore: epss,
    epssPercentile: Number.isFinite(percentile) ? percentile : null,
    epssDate: sanitizeUntrustedText(obj?.date, 64),
    primarySource: 'first_epss',
    sourceFreshnessAt: retrievedAt,
    sourceSnapshot: {
      sourceName: 'first_epss',
      sourceUrl,
      retrievedAt,
      sourcePublishedAt: sanitizeUntrustedText(obj?.date, 64),
      sourceModifiedAt: sanitizeUntrustedText(obj?.date, 64),
      schemaVersion: CVE_SOURCE_AUTHORITY.first_epss.schemaVersion,
      rawPayload: raw
    }
  };
}

function extractOsvFixedVersion(ranges: unknown): string {
  if (!Array.isArray(ranges)) return '';
  for (const rng of ranges) {
    const evs = asObj(rng)?.events;
    if (!Array.isArray(evs)) continue;
    for (const ev of evs) {
      const fx = sanitizeUntrustedText(asObj(ev)?.fixed, 128);
      if (fx) return fx;
    }
  }
  return '';
}

function extractOsvAffected(rawAffected: unknown): CveAffectedInput[] {
  if (!Array.isArray(rawAffected)) return [];
  const affected: CveAffectedInput[] = [];
  for (const entry of rawAffected) {
    const a = asObj(entry);
    const pkg = asObj(a?.package);
    if (!pkg) continue;
    affected.push({
      packageName: sanitizeUntrustedText(pkg.name, 256),
      product: sanitizeUntrustedText(pkg.name, 256),
      ecosystem: sanitizeUntrustedText(pkg.ecosystem, 128),
      purl: sanitizeUntrustedText(pkg.purl, 512),
      versionFixed: extractOsvFixedVersion(a?.ranges),
      sourceName: 'osv'
    });
  }
  return affected;
}

/** Normalize an OSV.dev advisory (maps CVE alias as canonical ID when present, keeping GHSA/OSV ID as alias). */
export function normalizeOsvRecord(raw: unknown, sourceUrl: string, retrievedAt: string): CveUpsertInput | null {
  const obj = asObj(raw);
  const osvId = normalizeCveId(obj?.id);
  if (!osvId) return null;

  const rawAliases = Array.isArray(obj?.aliases)
    ? obj.aliases.filter((a): a is string => typeof a === 'string').map((a) => a.trim().toUpperCase())
    : [];
  const canonicalCve = /^CVE-\d{4}-\d{4,}$/.test(osvId)
    ? osvId
    : (rawAliases.find((a) => /^CVE-\d{4}-\d{4,}$/.test(a)) || osvId);
  const aliases = [osvId, ...rawAliases].filter((a) => a && a !== canonicalCve);

  const affected = extractOsvAffected(obj?.affected);

  const references: CveReferenceInput[] = [];
  if (Array.isArray(obj?.references)) {
    for (const r of obj.references) {
      const ro = asObj(r);
      const url = sanitizeReferenceUrl(ro?.url);
      if (url) references.push({ url, refType: sanitizeUntrustedText(ro?.type, 64) || 'advisory', sourceName: 'osv' });
    }
  }

  const dbSpec = asObj(obj?.database_specific);
  const sev = normalizeSeverity(dbSpec?.severity);
  const lifecycleStatus = obj?.withdrawn ? 'rejected' : 'published';

  return {
    cveId: canonicalCve,
    lifecycleStatus,
    title: sanitizeUntrustedText(obj?.summary, 512) || canonicalCve,
    description: sanitizeUntrustedText(obj?.details ?? obj?.summary, 16000),
    aliases,
    publishedAt: sanitizeUntrustedText(obj?.published, 64),
    modifiedAt: sanitizeUntrustedText(obj?.modified, 64),
    severity: sev,
    primarySource: 'osv',
    sourceFreshnessAt: retrievedAt,
    affected,
    references,
    sourceSnapshot: {
      sourceName: 'osv',
      sourceUrl,
      retrievedAt,
      sourcePublishedAt: sanitizeUntrustedText(obj?.published, 64),
      sourceModifiedAt: sanitizeUntrustedText(obj?.modified, 64),
      schemaVersion: sanitizeUntrustedText(obj?.schema_version, 32) || CVE_SOURCE_AUTHORITY.osv.schemaVersion,
      rawPayload: raw
    }
  };
}
