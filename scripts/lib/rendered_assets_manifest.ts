'use strict';

/**
 * scripts/lib/rendered_assets_manifest.ts
 *
 * Tracks the release version, generator script, and SHA-256 digest of every
 * committed asset whose rendered pixels embed the Konoha release version.
 * `bump_version.ts --check` and `tests/test_version_consistency.ts` verify
 * this manifest in milliseconds without launching Chromium or FFmpeg.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_REL_PATH = 'scripts/lib/rendered_assets_manifest.json';

interface RenderedAssetEntry {
  version: string;
  sha256: string;
  generator: string;
}

interface RenderedAssetsManifest {
  schema_version: 1;
  assets: Record<string, RenderedAssetEntry>;
}

interface ManifestVerificationResult {
  ok: boolean;
  checked: number;
  errors: string[];
}

function sha256File(absPath: string): string {
  const buf = fs.readFileSync(absPath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toPosixRel(rootDir: string, absOrRel: string): string {
  const abs = path.isAbsolute(absOrRel) ? absOrRel : path.resolve(rootDir, absOrRel);
  return path.relative(rootDir, abs).split(path.sep).join('/');
}

function readPackageVersion(rootDir: string): string {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
  if (!pkg.version) throw new Error(`Missing version in ${pkgPath}`);
  return String(pkg.version);
}

function loadRenderedAssetsManifest(rootDir: string = DEFAULT_ROOT): RenderedAssetsManifest {
  const full = path.join(rootDir, MANIFEST_REL_PATH);
  if (!fs.existsSync(full)) {
    return { schema_version: 1, assets: {} };
  }
  const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as Partial<RenderedAssetsManifest>;
  return {
    schema_version: 1,
    assets: parsed && parsed.assets && typeof parsed.assets === 'object' ? { ...parsed.assets } : {}
  };
}

function writeRenderedAssetsManifest(manifest: RenderedAssetsManifest, rootDir: string = DEFAULT_ROOT): void {
  const full = path.join(rootDir, MANIFEST_REL_PATH);
  const sorted: Record<string, RenderedAssetEntry> = {};
  for (const key of Object.keys(manifest.assets).sort()) {
    sorted[key] = manifest.assets[key];
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify({ schema_version: 1, assets: sorted }, null, 2) + '\n', 'utf8');
}

function recordRenderedAssets(
  relAssetPaths: readonly string[],
  opts: { generator: string; version?: string; rootDir?: string }
): void {
  const rootDir = opts.rootDir || DEFAULT_ROOT;
  const version = opts.version || readPackageVersion(rootDir);
  const manifest = loadRenderedAssetsManifest(rootDir);
  for (const item of relAssetPaths) {
    const rel = toPosixRel(rootDir, item);
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Cannot record missing rendered asset: ${rel}`);
    }
    manifest.assets[rel] = {
      version,
      sha256: sha256File(abs),
      generator: opts.generator
    };
  }
  writeRenderedAssetsManifest(manifest, rootDir);
}

function verifyRenderedAssetsManifest(
  expectedVersion: string,
  opts: { rootDir?: string; minAssets?: number } = {}
): ManifestVerificationResult {
  const rootDir = opts.rootDir || DEFAULT_ROOT;
  const full = path.join(rootDir, MANIFEST_REL_PATH);
  if (!fs.existsSync(full)) {
    return { ok: false, checked: 0, errors: [`Missing ${MANIFEST_REL_PATH}`] };
  }
  const manifest = loadRenderedAssetsManifest(rootDir);
  const keys = Object.keys(manifest.assets).sort();
  const errors: string[] = [];
  if (opts.minAssets !== undefined && keys.length < opts.minAssets) {
    errors.push(`Expected at least ${opts.minAssets} tracked rendered asset(s) in ${MANIFEST_REL_PATH}, found ${keys.length}`);
  }
  for (const rel of keys) {
    const entry = manifest.assets[rel];
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`Missing rendered asset: ${rel} (run ${entry?.generator || 'its generator'})`);
      continue;
    }
    if (!entry || entry.version !== expectedVersion) {
      errors.push(`${rel} was rendered for v${entry?.version || 'unknown'}, expected v${expectedVersion} (run ${entry?.generator || 'its generator'})`);
      continue;
    }
    const actualSha = sha256File(abs);
    if (actualSha !== entry.sha256) {
      errors.push(`${rel} SHA-256 mismatch against ${MANIFEST_REL_PATH} (re-run ${entry.generator} to refresh pixels and manifest)`);
    }
  }
  return { ok: errors.length === 0, checked: keys.length, errors };
}

module.exports = {
  MANIFEST_REL_PATH,
  loadRenderedAssetsManifest,
  recordRenderedAssets,
  verifyRenderedAssetsManifest,
  sha256File
};
