/**
 * Chunin internet reference-sourcing output contract and license validator for Yamanaka v4.
 * Enforces editable derivative licensing on visual assets while bypassing license gates for audio/voice assets.
 */

export type ReferenceAssetKind =
  | 'visual'
  | 'audio'
  | 'voice'
  | 'skybox'
  | 'backdrop'
  | 'prop'
  | 'character';

export interface ReferenceAssetContract {
  readonly role: string;
  readonly title: string;
  readonly creator: string;
  readonly sourceUrl: string;
  readonly assetUrl: string;
  readonly license: string;
  readonly attribution: string;
  readonly editable: boolean;
  readonly suitability: string;
  readonly assetKind?: ReferenceAssetKind;
}

export interface ReferenceValidationResult {
  readonly ok: boolean;
  readonly checkedCount: number;
  readonly roles: string[];
  readonly errors: string[];
}

const NON_EDITABLE_RE = /\b(nd|no[- ]?derivatives?|nc|non[- ]?commercial|all rights reserved|fair use|copyrighted|unknown|unspecified)\b/i;
const EDITABLE_LICENSE_RE = /^(cc0(\s*1\.0)?|public\s*domain|pd(-[a-z0-9-]+)?|cc[\s-]*by([\s-]*sa)?(\s*\d\.\d)?)$/i;

/** Verify that a license string explicitly permits derivative editing and adaptation. */
export function isLicenseEditable(license: string | undefined | null): boolean {
  const clean = String(license || '').trim();
  if (!clean || NON_EDITABLE_RE.test(clean)) return false;
  return EDITABLE_LICENSE_RE.test(clean);
}

function isAudioOrVoiceAsset(asset: Partial<ReferenceAssetContract>): boolean {
  return asset.assetKind === 'audio' || asset.assetKind === 'voice';
}

/** Validate one Chunin reference record against provenance and visual editability rules. */
export function validateReferenceAsset(asset: Partial<ReferenceAssetContract> | null | undefined): string[] {
  const errors: string[] = [];
  if (!asset || typeof asset !== 'object') {
    return ['Reference record must be an object'];
  }
  const label = asset.title || asset.role || 'asset';

  // Audio, voice, SFX, and BGM assets bypass visual editability and license gates.
  if (isAudioOrVoiceAsset(asset)) {
    for (const field of ['role', 'title', 'assetUrl'] as const) {
      const val = asset[field];
      if (typeof val !== 'string' || !val.trim()) {
        errors.push(`${label}: missing required field '${field}'`);
      }
    }
    if (asset.sourceUrl && !/^https?:\/\//i.test(asset.sourceUrl)) {
      errors.push(`${label}: 'sourceUrl' must be an http(s) URL`);
    }
    return errors;
  }

  const textFields: readonly (keyof ReferenceAssetContract)[] = [
    'role', 'title', 'creator', 'sourceUrl', 'assetUrl', 'license', 'attribution', 'suitability',
  ];
  for (const field of textFields) {
    const val = asset[field];
    if (typeof val !== 'string' || !val.trim()) {
      errors.push(`${label}: missing required field '${field}'`);
    }
  }
  if (asset.editable !== true) {
    errors.push(`${label}: editable must be true`);
  }
  if (!isLicenseEditable(asset.license)) {
    errors.push(`${label}: license '${asset.license || ''}' is not editable`);
  }
  for (const urlField of ['sourceUrl', 'assetUrl'] as const) {
    const u = asset[urlField];
    if (u && !/^https?:\/\//i.test(u)) {
      errors.push(`${label}: '${urlField}' must be an http(s) URL`);
    }
  }
  return errors;
}

/** Validate a full Chunin reference manifest before Yamanaka adapts base artwork. */
export function validateChuninReferenceManifest(
  assets: readonly Partial<ReferenceAssetContract>[] | null | undefined,
  requiredRoles: readonly string[] = [],
): ReferenceValidationResult {
  const list = Array.isArray(assets) ? assets : [];
  const errors: string[] = [];
  const roles = new Set<string>();
  for (const item of list) {
    errors.push(...validateReferenceAsset(item));
    if (item && typeof item.role === 'string' && item.role.trim()) {
      roles.add(item.role.trim());
    }
  }
  for (const req of requiredRoles) {
    if (!roles.has(req)) {
      errors.push(`Missing required reference role '${req}'`);
    }
  }
  return {
    ok: errors.length === 0,
    checkedCount: list.length,
    roles: [...roles],
    errors,
  };
}
