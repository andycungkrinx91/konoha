/**
 * Asset read queries for the canonical Yamanaka 3D schema
 * (migrations/20261103_001_yamanaka_3d_canonical.sql).
 */

export interface AssetQueryConnection {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => Record<string, unknown> | undefined;
    all: (...args: unknown[]) => Record<string, unknown>[];
  };
}

export interface ListReadyAssetsOptions {
  limit?: number;
  offset?: number;
}

export function listReadyAssets(
  conn: AssetQueryConnection,
  options: ListReadyAssetsOptions = {}
): Record<string, unknown>[] {
  const limit = Math.max(1, Math.min(100, options.limit || 20));
  const offset = Math.max(0, options.offset || 0);

  return conn
    .prepare(
      `
    SELECT a.*,
      (SELECT rel_path FROM asset_files WHERE asset_id = a.asset_id AND file_role = 'primary_glb') as primary_glb_path,
      (SELECT rel_path FROM asset_files WHERE asset_id = a.asset_id AND file_role = 'preview_png') as preview_png_path,
      (SELECT rel_path FROM asset_files WHERE asset_id = a.asset_id AND file_role = 'thumbnail_webp') as thumbnail_webp_path
    FROM assets a
    WHERE a.asset_status = 'ready'
    ORDER BY a.created_at DESC
    LIMIT ? OFFSET ?
  `
    )
    .all(limit, offset);
}

export interface AssetRecord extends Record<string, unknown> {
  files: Record<string, unknown>[];
  validations: Record<string, unknown>[];
}

export function getAssetById(conn: AssetQueryConnection, assetId: string): AssetRecord | null {
  const asset = conn.prepare('SELECT * FROM assets WHERE asset_id = ?').get(assetId);
  if (!asset) return null;
  const files = conn.prepare('SELECT * FROM asset_files WHERE asset_id = ?').all(assetId);
  const validations = conn.prepare('SELECT * FROM validation_results WHERE asset_id = ?').all(assetId);
  return { ...asset, files, validations };
}

export function getAssetFileByRole(
  conn: AssetQueryConnection,
  assetId: string,
  fileRole: string
): Record<string, unknown> | undefined {
  return conn
    .prepare('SELECT * FROM asset_files WHERE asset_id = ? AND file_role = ?')
    .get(assetId, fileRole);
}

export function getJobById(
  conn: AssetQueryConnection,
  jobId: string
): Record<string, unknown> | undefined {
  return conn.prepare('SELECT * FROM generation_jobs WHERE job_id = ?').get(jobId);
}
