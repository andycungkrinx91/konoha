'use strict';

/**
 * Asset-reference stage of the Yamanaka 3D workflow.
 *
 * `image_search_stage.js` gathers licensed image references so the object brief is grounded; it
 * never validates a licence docket. This stage handles the other half of the research: a curated docket of base
 * artwork (a real duck photograph, a cloud plate, a reed stand) that a director wants the
 * art stage to work from. A base photograph is a licence obligation, not just a URL, so the
 * docket is validated before any of it reaches the art prompt:
 *
 *  - every entry names its source page and its direct asset URL, its creator and its licence;
 *  - the licence must be on the approved list, and a rejected licence fails the entry rather
 *    than silently shipping;
 *  - an attribution-only licence fails unless the attribution string is present, so the
 *    obligation travels with the asset instead of being remembered later;
 *  - share-alike entries are surfaced separately, because a derived artwork inherits them.
 *
 * Failure is non-fatal, matching `image_search_stage.js`: a missing or unusable docket leaves the
 * job on exactly the path it would have taken without this node.
 */

import * as fs from 'fs';
import * as path from 'path';

export const MIN_SUITABILITY_CHARS = 20;

export interface LicensePolicyEntry {
  label: string;
  approved: boolean;
  attributionRequired?: boolean;
  shareAlike?: boolean;
  conditional?: boolean;
  reason?: string;
}

export interface AssetReferenceValue {
  role: string;
  title: string;
  creator: string;
  sourceUrl: string;
  assetUrl: string;
  license: string;
  licenseKey: string | null;
  licenseLabel: string | null;
  attribution: string;
  attributionRequired: boolean;
  shareAlike: boolean;
  editable: boolean;
  suitability: string;
  resolution: string;
  kind: 'primary' | 'alternate';
}

export interface AssetValidationResult {
  ok: boolean;
  errors: string[];
  value: AssetReferenceValue;
}

export interface AssetDocket {
  subject?: unknown;
  entries?: unknown;
}

export interface ArtStageHandoff {
  subject: string;
  status: 'empty' | 'partial' | 'ok';
  promoted: AssetReferenceValue[];
  alternates: AssetReferenceValue[];
  rejected: Array<{ role: string; errors: string[] }>;
  attributionManifest: Array<{
    role: string;
    title: string;
    creator: string;
    license: string | null;
    attribution: string;
  }>;
  shareAlikeWarnings: Array<{
    role: string;
    title: string;
    license: string | null;
  }>;
  contextBlock: string;
}

/**
 * Approved licences for base artwork. `conditional` marks the ones that impose a term on
 * the derived work rather than merely on reuse of the file.
 */
export const LICENSE_POLICY: Record<string, LicensePolicyEntry> = {
  'cc0-1.0': { label: 'CC0 1.0', attributionRequired: false, shareAlike: false, approved: true },
  'public-domain': { label: 'Public domain', attributionRequired: false, shareAlike: false, approved: true },
  'cc-by-2.0': { label: 'CC BY 2.0', attributionRequired: true, shareAlike: false, approved: true },
  'cc-by-4.0': { label: 'CC BY 4.0', attributionRequired: true, shareAlike: false, approved: true },
  'cc-by-sa-3.0': { label: 'CC BY-SA 3.0', attributionRequired: true, shareAlike: true, approved: true, conditional: true },
  'cc-by-sa-4.0': { label: 'CC BY-SA 4.0', attributionRequired: true, shareAlike: true, approved: true, conditional: true },
  'cc-by-nd-2.0': { label: 'CC BY-ND 2.0', approved: false, reason: 'no-derivatives licence forbids the cutout and repaint this stage exists for' },
  'cc-by-nd-4.0': { label: 'CC BY-ND 4.0', approved: false, reason: 'no-derivatives licence forbids the cutout and repaint this stage exists for' },
  'cc-by-nc-2.0': { label: 'CC BY-NC 2.0', approved: false, reason: 'non-commercial licence blocks commercial release' },
  'cc-by-nc-4.0': { label: 'CC BY-NC 4.0', approved: false, reason: 'non-commercial licence blocks commercial release' },
  'cc-by-nc-sa-4.0': { label: 'CC BY-NC-SA 4.0', approved: false, reason: 'non-commercial and share-alike' }
};

const LICENSE_ALIASES: Record<string, string> = {
  cc0: 'cc0-1.0',
  'creative commons zero': 'cc0-1.0',
  'creative commons zero, public domain dedication': 'cc0-1.0',
  'public domain dedication': 'cc0-1.0',
  pd: 'public-domain',
  'public domain (u.s. federal government work)': 'public-domain'
};

const REQUIRED_FIELDS = ['role', 'title', 'creator', 'sourceUrl', 'assetUrl', 'license', 'suitability'] as const;

export function normalizeLicense(raw: unknown): string | null {
  const text = String(raw || '').trim().toLowerCase();
  if (!text) return null;
  if (LICENSE_ALIASES[text]) return LICENSE_ALIASES[text];
  const key = text
    .replace(/creative commons|\(creative commons[^)]*\)/g, '')
    .replace(/[()]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (LICENSE_POLICY[key]) return key;
  if (LICENSE_ALIASES[key]) return LICENSE_ALIASES[key];
  return null;
}

function isHttpUrl(value: unknown): boolean {
  try {
    const parsed = new URL(String(value));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Validate one docket entry. Returns every problem at once so a reviewer fixes the docket in
 * one pass instead of chasing one error per run.
 */
export function validateAssetReference(entry: unknown): AssetValidationResult {
  const errors: string[] = [];
  const record = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
  for (const field of REQUIRED_FIELDS) {
    if (!String(record[field] || '').trim()) errors.push(`missing ${field}`);
  }
  const role = String(record.role || '').trim();
  if (role && !/^[a-z][a-z0-9_]{1,31}$/.test(role)) {
    errors.push(`role "${role}" must be lower_snake_case, 2-32 characters`);
  }
  for (const field of ['sourceUrl', 'assetUrl'] as const) {
    const value = String(record[field] || '').trim();
    if (value && !isHttpUrl(value)) errors.push(`${field} is not an http(s) URL`);
  }
  if (record.editable !== true) errors.push('editable must be true: this stage builds a derivative');

  const suitability = String(record.suitability || '').trim();
  if (suitability && suitability.length < MIN_SUITABILITY_CHARS) {
    errors.push(`suitability must describe the asset in at least ${MIN_SUITABILITY_CHARS} characters`);
  }

  const licenseKey = normalizeLicense(record.license);
  let policy: LicensePolicyEntry | null = null;
  if (!licenseKey) {
    errors.push(`unrecognised licence "${String(record.license || '').trim()}": not on the approved list`);
  } else {
    policy = LICENSE_POLICY[licenseKey];
    if (!policy.approved) {
      errors.push(`licence ${policy.label} rejected: ${policy.reason}`);
    } else if (policy.attributionRequired && !String(record.attribution || '').trim()) {
      errors.push(`licence ${policy.label} requires an attribution string`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    value: {
      role,
      title: String(record.title || '').trim(),
      creator: String(record.creator || '').trim(),
      sourceUrl: String(record.sourceUrl || '').trim(),
      assetUrl: String(record.assetUrl || '').trim(),
      license: String(record.license || '').trim(),
      licenseKey,
      licenseLabel: policy ? policy.label : null,
      attribution: String(record.attribution || '').trim(),
      attributionRequired: Boolean(policy && policy.attributionRequired),
      shareAlike: Boolean(policy && policy.shareAlike),
      editable: record.editable === true,
      suitability,
      resolution: String(record.resolution || '').trim(),
      kind: record.kind === 'alternate' ? 'alternate' : 'primary'
    }
  };
}

/**
 * The prompt block for the art stage. It states the licence position and the attribution
 * obligations, and it says plainly that a base photograph is a reference for anatomy,
 * palette and form rather than a design to reproduce.
 */
export function formatAssetContext(
  promoted: Map<string, AssetReferenceValue> | AssetReferenceValue[],
  attributed: AssetReferenceValue[],
  shareAlike: AssetReferenceValue[]
): string {
  const assets = [...promoted.values()];
  if (assets.length === 0) return '';
  const lines = assets.map(
    (asset) =>
      `- ${asset.role}: ${asset.title} by ${asset.creator} (${asset.licenseLabel}) — ${asset.suitability}`
  );
  const parts = [
    'Base artwork references, already licence-checked. Use them for anatomy, proportion, palette and material cues; build the geometry and the paint from those observations rather than reproducing any single photograph.',
    lines.join('\n')
  ];
  if (attributed.length > 0) {
    parts.push(
      `Attribution must ship with the rendered result:\n${attributed
        .map((asset) => `- ${asset.attribution}`)
        .join('\n')}`
    );
  }
  if (shareAlike.length > 0) {
    parts.push(
      `These assets are share-alike, so the derived artwork inherits their licence: ${shareAlike
        .map((asset) => `${asset.role} (${asset.licenseLabel})`)
        .join(', ')}.`
    );
  }
  return parts.join('\n\n');
}

/**
 * Validate a whole docket and turn it into the handoff the art stage consumes: the promoted
 * assets per role, the attribution obligations that must ship with any derived artwork, and a
 * prompt block that keeps the art stage from copying one photograph verbatim.
 */
export function buildArtStageHandoff(docket: unknown): ArtStageHandoff {
  const source = (docket && typeof docket === 'object' ? docket : {}) as AssetDocket;
  const entries = Array.isArray(source.entries) ? source.entries : [];
  const accepted: AssetReferenceValue[] = [];
  const rejected: Array<{ role: string; errors: string[] }> = [];

  for (const entry of entries) {
    const result = validateAssetReference(entry);
    if (result.ok) accepted.push(result.value);
    else {
      const rec = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
      rejected.push({ role: String((rec && rec.role) || ''), errors: result.errors });
    }
  }

  const byRole = new Map<string, AssetReferenceValue>();
  for (const asset of accepted) {
    if (asset.kind === 'alternate') continue;
    if (!byRole.has(asset.role)) byRole.set(asset.role, asset);
  }

  const attributed = accepted.filter((asset) => asset.attributionRequired);
  const shareAlike = accepted.filter((asset) => asset.shareAlike);
  const status: ArtStageHandoff['status'] = accepted.length === 0 ? 'empty' : rejected.length > 0 ? 'partial' : 'ok';

  return {
    subject: String(source.subject || '').trim(),
    status,
    promoted: [...byRole.values()],
    alternates: accepted.filter((asset) => !byRole.has(asset.role) || asset.kind === 'alternate'),
    rejected,
    attributionManifest: attributed.map((asset) => ({
      role: asset.role,
      title: asset.title,
      creator: asset.creator,
      license: asset.licenseLabel,
      attribution: asset.attribution
    })),
    shareAlikeWarnings: shareAlike.map((asset) => ({
      role: asset.role,
      title: asset.title,
      license: asset.licenseLabel
    })),
    contextBlock: formatAssetContext(byRole, attributed, shareAlike)
  };
}

export function loadAssetDocket(docketPath: string): unknown {
  const resolved = path.resolve(docketPath);
  const raw = fs.readFileSync(resolved, 'utf8');
  return JSON.parse(raw);
}

/**
 * Graph node. Reads a docket named by `state.assetDocketPath` (or `KONOHA_ASSET_DOCKET`) and
 * hands its validated contents to the art stage. No docket means no work and no error.
 *
 * The handoff stays in graph state. Persisting it needs a column in `db_3d_schema`, and the
 * docket is reproducible from the file, so nothing is written to the job row here.
 */
export function nodeAssetReferences(state: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const docketPath = String((state && state.assetDocketPath) || process.env.KONOHA_ASSET_DOCKET || '').trim();
  if (!docketPath) {
    return { assetReferences: [], assetAttributionManifest: [], assetReferenceStatus: 'skipped_no_docket' };
  }
  let docket: unknown;
  try {
    docket = loadAssetDocket(docketPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[konoha] asset_docket_unreadable: ${msg}\n`);
    return { assetReferences: [], assetAttributionManifest: [], assetReferenceStatus: 'unreadable' };
  }
  const handoff = buildArtStageHandoff(docket);
  if (handoff.rejected.length > 0) {
    for (const entry of handoff.rejected) {
      process.stderr.write(`[konoha] asset_reference_rejected ${entry.role}: ${entry.errors.join('; ')}\n`);
    }
  }
  return {
    assetReferences: handoff.promoted,
    assetAttributionManifest: handoff.attributionManifest,
    assetReferenceStatus: handoff.status,
    assetReferenceContext: handoff.contextBlock,
    assetReferenceRejected: handoff.rejected
  };
}
