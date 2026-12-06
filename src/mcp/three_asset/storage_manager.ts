'use strict';

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import * as configAccess from '@konoha/kernel';
import * as db3dSchema from './db_3d_schema';
import {
  ASSET_MANIFEST_FILENAME,
  writeAssetHandoffManifest,
  type YamanakaAssetHandoffManifest
} from './asset_handoff';

const { getConfigValue } = configAccess;
const { promoteAssetTransaction, updateJobStage } = db3dSchema;

export interface JobDirectoriesResult {
  root: string;
  jobId: string;
  nonce: string;
  jobDir: string;
  inputDir: string;
  logsDir: string;
  stagingDir: string;
  intermediateDir: string;
  jobRel: string;
  stagingRel: string;
}

export interface FileIntegrityInfo {
  byte_size: number;
  sha256: string;
  mtime: Date;
}

export interface PromoteStagingInput {
  jobId: string;
  nonce: string;
  assetId: string;
  stagingFiles?: {
    modelGlb?: string;
    previewPng?: string;
  };
  metadata?: Record<string, unknown>;
  validationSummary?: {
    refinementOk?: boolean;
    postValidation?: {
      passed?: boolean;
      overall_score?: number;
    };
    validations?: db3dSchema.ValidationRecordInput[];
  };
  conn: db3dSchema.SqliteDbConnection;
  overrideRoot?: string | null;
}

export interface ResolvedAssetDownloadPath {
  absPath: string;
  mimeType: string;
  byteSize?: number;
  sha256?: string;
  isLiveStaging: boolean;
  promotedFallback?: boolean;
}

/**
 * Resolve canonical 3D storage output directory root.
 * Dynamic resolution: overrideDir -> env.KONOHA_3D_OUTPUT_DIR -> ~/.konoha/3d-output
 */
function getOutputRoot(overrideDir: string | null = null): string {
  if (overrideDir) return path.resolve(overrideDir);
  const configured = getConfigValue('three_d_output_dir') || process.env.KONOHA_3D_OUTPUT_DIR;
  if (configured) return path.resolve(String(configured));
  const konohaHome = process.env.KONOHA_HOME || path.join(os.homedir(), '.konoha');
  return path.join(konohaHome, '3d-output');
}

/** Initialize job and staging directories under the 3D output root */
function initJobDirectories(jobId: string, nonce: string, overrideRoot: string | null = null): JobDirectoriesResult {
  const root = getOutputRoot(overrideRoot);
  const jobRel = path.join('jobs', jobId);
  const stagingRel = path.join('.staging', `${jobId}_${nonce}`);

  const jobDir = path.join(root, jobRel);
  const inputDir = path.join(jobDir, 'input');
  const logsDir = path.join(jobDir, 'logs');
  const stagingDir = path.join(root, stagingRel);
  const intermediateDir = path.join(stagingDir, 'intermediate');

  fs.mkdirSync(inputDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(intermediateDir, { recursive: true });

  return {
    root,
    jobId,
    nonce,
    jobDir,
    inputDir,
    logsDir,
    stagingDir,
    intermediateDir,
    jobRel,
    stagingRel
  };
}

/** Atomically writes state snapshot to jobs/<jobId>/job.json */
function writeJobSnapshot(jobId: string, stateSnapshot: unknown, overrideRoot: string | null = null): string {
  const root = getOutputRoot(overrideRoot);
  const jobDir = path.join(root, 'jobs', jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const targetPath = path.join(jobDir, 'job.json');
  const tempPath = path.join(jobDir, `job.json.tmp.${Date.now()}`);
  const payload = JSON.stringify(stateSnapshot, null, 2);

  fs.writeFileSync(tempPath, payload, 'utf8');
  fs.renameSync(tempPath, targetPath);
  return targetPath;
}

/** Verify file exists, size > 0, and compute SHA256 */
function verifyFileIntegrity(absPath: string): FileIntegrityInfo {
  if (!fs.existsSync(absPath)) {
    throw new Error(`File integrity check failed: file does not exist at ${absPath}`);
  }
  const stat = fs.statSync(absPath);
  if (stat.size <= 0) {
    throw new Error(`File integrity check failed: file is empty (0 bytes) at ${absPath}`);
  }
  const buffer = fs.readFileSync(absPath);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    byte_size: stat.size,
    sha256,
    mtime: stat.mtime
  };
}

function statNonEmpty(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

/** Enforce the 5 Mandatory Staging Cleanup Conditions and atomically promote to asset */
function promoteStagingToAsset({
  jobId,
  nonce,
  assetId,
  stagingFiles = {},
  metadata = {},
  validationSummary = {},
  conn,
  overrideRoot = null
}: PromoteStagingInput): {
  assetId: string;
  assetDir: string;
  primaryGlbPath: string;
  previewPngPath: string;
  manifestPath: string;
  manifest: YamanakaAssetHandoffManifest;
  promoted: boolean;
} {
  const root = getOutputRoot(overrideRoot);
  const stagingDir = path.join(root, '.staging', `${jobId}_${nonce}`);
  const assetRel = path.join('assets', assetId);
  const assetDir = path.join(root, assetRel);

  if (validationSummary.refinementOk !== true) {
    throw new Error(`[PROMOTION BLOCKED]: Condition 1 failed - refinement stage did not succeed (refinementOk=${validationSummary.refinementOk})`);
  }

  if (!validationSummary.postValidation || validationSummary.postValidation.passed !== true) {
    throw new Error('[PROMOTION BLOCKED]: Condition 2 failed - post-refinement 11-row validation did not pass');
  }

  const stagingGlb = stagingFiles.modelGlb || path.join(stagingDir, 'model.glb');
  const stagingPng = stagingFiles.previewPng || path.join(stagingDir, 'preview.png');

  if (!fs.existsSync(stagingGlb)) {
    throw new Error(`[PROMOTION BLOCKED]: Condition 3 failed - final model.glb missing at ${stagingGlb}`);
  }
  if (!fs.existsSync(stagingPng)) {
    throw new Error(`[PROMOTION BLOCKED]: Condition 3 failed - final preview.png missing at ${stagingPng}`);
  }

  const glbMeta = verifyFileIntegrity(stagingGlb);
  const pngMeta = verifyFileIntegrity(stagingPng);

  fs.mkdirSync(assetDir, { recursive: true });
  const finalGlbPath = path.join(assetDir, 'model.glb');
  const finalPngPath = path.join(assetDir, 'preview.png');

  fs.copyFileSync(stagingGlb, finalGlbPath);
  fs.copyFileSync(stagingPng, finalPngPath);

  const finalGlbMeta = verifyFileIntegrity(finalGlbPath);
  const finalPngMeta = verifyFileIntegrity(finalPngPath);

  if (finalGlbMeta.sha256 !== glbMeta.sha256 || finalPngMeta.sha256 !== pngMeta.sha256) {
    throw new Error('[PROMOTION BLOCKED]: Checksum mismatch during promotion copy');
  }

  const assetRecord: Record<string, unknown> = {
    asset_id: assetId,
    job_id: jobId,
    nonce,
    display_name: metadata.display_name || metadata.prompt || 'Generated 3D Asset',
    source_mode: metadata.source_mode || 'text_to_3d',
    profile: metadata.profile || 'production_pbr',
    quality_preset: metadata.quality_preset || 'standard',
    domain_archetype: metadata.domain_archetype || 'auto',
    dsl_version: metadata.dsl_version || '1.0.0',
    refinement_backend: metadata.refinement_backend || 'deterministic_only',
    blender_version: metadata.blender_version || null,
    dcc_mcp_version: metadata.dcc_mcp_version || null,
    effective_compute_mode: metadata.effective_compute_mode || 'cpu',
    model_used: metadata.model_used || null,
    vertex_count: Math.max(1, Number(metadata.vertex_count) || 100),
    triangle_count: Math.max(1, Number(metadata.triangle_count) || 200),
    is_watertight_manifold: metadata.is_watertight_manifold ? 1 : 0,
    pre_blender_score: metadata.pre_blender_score || 0.0,
    post_blender_score: validationSummary.postValidation.overall_score || 95.0,
    input_tokens: metadata.input_tokens || 0,
    output_tokens: metadata.output_tokens || 0,
    total_tokens: metadata.total_tokens || 0,
    est_cost_usd: metadata.est_cost_usd || 0.0,
    asset_status: 'ready'
  };

  for (const [k, v] of Object.entries(metadata || {})) {
    if (v !== undefined && assetRecord[k] === undefined) {
      assetRecord[k] = v;
    }
  }

  const fileRecords: Array<Record<string, unknown>> = [
    {
      file_role: 'primary_glb',
      rel_path: path.join(assetRel, 'model.glb'),
      mime_type: 'model/gltf-binary',
      byte_size: finalGlbMeta.byte_size,
      sha256: finalGlbMeta.sha256
    },
    {
      file_role: 'preview_png',
      rel_path: path.join(assetRel, 'preview.png'),
      mime_type: 'image/png',
      byte_size: finalPngMeta.byte_size,
      sha256: finalPngMeta.sha256
    }
  ];

  const extraArtifacts = [
    { src: 'scene.gltf', role: 'export_gltf', mime: 'model/gltf+json' },
    { src: 'scene.bin', role: null, mime: 'application/octet-stream' },
    { src: 'model.obj', role: 'export_obj', mime: 'model/obj' },
    { src: 'model.stl', role: 'export_stl', mime: 'model/stl' },
    { src: 'model.ply', role: null, mime: 'application/x-ply' },
    { src: 'model.usdz', role: null, mime: 'model/vnd.usdz+zip' }
  ];
  for (const item of extraArtifacts) {
    const srcPath = path.join(stagingDir, item.src);
    if (statNonEmpty(srcPath)) {
      const dstPath = path.join(assetDir, item.src);
      fs.copyFileSync(srcPath, dstPath);
      if (item.role) {
        const meta = verifyFileIntegrity(dstPath);
        fileRecords.push({
          file_role: item.role,
          rel_path: path.join(assetRel, item.src),
          mime_type: item.mime,
          byte_size: meta.byte_size,
          sha256: meta.sha256
        });
      }
    }
  }

  const stagingTexDir = path.join(stagingDir, 'textures');
  if (fs.existsSync(stagingTexDir)) {
    const dstTexDir = path.join(assetDir, 'textures');
    fs.mkdirSync(dstTexDir, { recursive: true });
    for (const texFile of fs.readdirSync(stagingTexDir)) {
      const srcTex = path.join(stagingTexDir, texFile);
      if (statNonEmpty(srcTex)) {
        fs.copyFileSync(srcTex, path.join(dstTexDir, texFile));
      }
    }
  }

  const { manifestPath, manifest } = writeAssetHandoffManifest(assetDir, {
    assetId,
    jobId,
    assetDir,
    assetRel,
    primaryGlbPath: finalGlbPath,
    previewPngPath: finalPngPath,
    displayName: String(assetRecord.display_name || 'Generated 3D Asset'),
    archetype: String(assetRecord.domain_archetype || 'auto'),
    profile: String(assetRecord.profile || 'production_pbr'),
    qualityPreset: String(assetRecord.quality_preset || 'normal'),
    sourceMode: String(assetRecord.source_mode || 'text_to_3d'),
    format: String(metadata.format || 'glb'),
    formats: metadata.formats as Record<string, unknown> | undefined,
    spec: (metadata.spec as Record<string, unknown> | null | undefined) || null,
    materials: Array.isArray(metadata.materials) ? metadata.materials : undefined,
    vertexCount: Number(assetRecord.vertex_count) || undefined,
    triangleCount: Number(assetRecord.triangle_count) || undefined,
    meshCount: Number(metadata.mesh_count) || undefined,
    watertight: Boolean(assetRecord.is_watertight_manifold),
    manifold: metadata.manifold !== undefined ? Boolean(metadata.manifold) : Boolean(assetRecord.is_watertight_manifold),
    degenerateTriangles: Number(metadata.degenerate_triangles) || 0,
    nonManifoldEdges: Number(metadata.non_manifold_edges) || 0,
    createdAt: String(assetRecord.created_at || new Date().toISOString())
  });
  const manifestMeta = verifyFileIntegrity(manifestPath);
  fileRecords.push({
    file_role: 'metadata_json',
    rel_path: path.join(assetRel, ASSET_MANIFEST_FILENAME),
    mime_type: 'application/json',
    byte_size: manifestMeta.byte_size,
    sha256: manifestMeta.sha256
  });

  promoteAssetTransaction(conn, {
    job: { job_id: jobId },
    asset: assetRecord,
    files: fileRecords,
    validations: validationSummary.validations || []
  });

  try {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    updateJobStage(conn, jobId, { staging_cleaned: 1 });
  } catch (_) {
    // Non-fatal if directory already removed
  }

  return {
    assetId,
    assetDir,
    primaryGlbPath: finalGlbPath,
    previewPngPath: finalPngPath,
    manifestPath,
    manifest,
    promoted: true
  };
}

/** Scan staging area for intermediate files if recovery needed after failure/crash */
function recoverJobFromStaging(jobId: string, overrideRoot: string | null = null): {
  jobId: string;
  stagingDir: string;
  intermediateDir: string;
  intermediateFiles: string[];
} | null {
  const root = getOutputRoot(overrideRoot);
  const stagingParent = path.join(root, '.staging');
  if (!fs.existsSync(stagingParent)) return null;

  const entries = fs.readdirSync(stagingParent);
  const match = entries.find((e) => e.startsWith(`${jobId}_`));
  if (!match) return null;

  const stagingDir = path.join(stagingParent, match);
  const intermediateDir = path.join(stagingDir, 'intermediate');

  const files = fs.existsSync(intermediateDir) ? fs.readdirSync(intermediateDir) : [];
  return {
    jobId,
    stagingDir,
    intermediateDir,
    intermediateFiles: files.map((f) => path.join(intermediateDir, f))
  };
}

function resolveStagingLiveGlb(root: string, jobId: string): string | null {
  const stagingParent = path.join(root, '.staging');
  if (!fs.existsSync(stagingParent)) return null;
  const match = fs.readdirSync(stagingParent).find((e) => e.startsWith(`${jobId}_`));
  if (!match) return null;
  const stagingDir = path.join(stagingParent, match);
  const candidates = [
    path.join(stagingDir, 'intermediate', 'live_step.glb'),
    path.join(stagingDir, 'model.glb'),
    path.join(stagingDir, 'base.glb')
  ];
  for (const candidate of candidates) {
    if (statNonEmpty(candidate)) return candidate;
  }
  return null;
}

function resolveStagingLivePng(root: string, jobId: string): string | null {
  const stagingParent = path.join(root, '.staging');
  if (!fs.existsSync(stagingParent)) return null;
  const match = fs.readdirSync(stagingParent).find((e) => e.startsWith(`${jobId}_`));
  if (!match) return null;
  const stagingDir = path.join(stagingParent, match);
  const candidates = [
    path.join(stagingDir, 'intermediate', 'live_preview.png'),
    path.join(stagingDir, 'preview.png')
  ];
  for (const candidate of candidates) {
    if (statNonEmpty(candidate)) return candidate;
  }
  return null;
}

function resolvePromotedLiveGlb(
  conn: db3dSchema.SqliteDbConnection | null | undefined,
  jobId: string,
  root: string,
  fileRole = 'primary_glb'
): ResolvedAssetDownloadPath | null {
  if (!conn) return null;
  let row: Record<string, unknown> | undefined;
  try {
    row = conn.prepare(`
      SELECT af.rel_path, af.mime_type, af.byte_size, af.sha256
      FROM assets a
      JOIN asset_files af ON af.asset_id = a.asset_id
      WHERE a.job_id = ? AND af.file_role = ?
    `).get(jobId, fileRole);
  } catch {
    return null;
  }
  if (!row || typeof row.rel_path !== 'string') return null;
  const absPath = path.resolve(root, row.rel_path);
  const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  const realPath = fs.existsSync(absPath) ? fs.realpathSync(absPath) : absPath;
  if (!realPath.startsWith(realRoot)) {
    throw new Error(`[SECURITY ALERT]: Directory traversal attempted for job ${jobId} path ${absPath}`);
  }
  if (!statNonEmpty(absPath)) return null;
  return {
    absPath,
    mimeType: String(row.mime_type || ''),
    byteSize: Number(row.byte_size || 0),
    sha256: String(row.sha256 || ''),
    isLiveStaging: false,
    promotedFallback: true
  };
}

/** Secure asset download path resolution with traversal guard and live-staging support */
function resolveSafeAssetDownloadPath(
  assetIdOrJobId: string,
  fileRole: string,
  conn: db3dSchema.SqliteDbConnection | null | undefined,
  overrideRoot: string | null = null
): ResolvedAssetDownloadPath | null {
  const root = getOutputRoot(overrideRoot);

  if (fileRole === 'live_staging_glb' || fileRole.startsWith('staging:')) {
    const liveGlb = resolveStagingLiveGlb(root, assetIdOrJobId);
    if (liveGlb) {
      return { absPath: liveGlb, mimeType: 'model/gltf-binary', isLiveStaging: true };
    }
    return resolvePromotedLiveGlb(conn, assetIdOrJobId, root);
  }

  if (fileRole === 'live_staging_png') {
    const livePng = resolveStagingLivePng(root, assetIdOrJobId);
    if (livePng) {
      return { absPath: livePng, mimeType: 'image/png', isLiveStaging: true };
    }
    return resolvePromotedLiveGlb(conn, assetIdOrJobId, root, 'preview_png');
  }

  if (!conn) {
    throw new Error('Database connection required to resolve promoted asset');
  }

  const diskFallbacks: Record<string, { file: string; mime: string }> = {
    export_gltf: { file: 'scene.gltf', mime: 'model/gltf+json' },
    gltf: { file: 'scene.gltf', mime: 'model/gltf+json' },
    export_obj: { file: 'model.obj', mime: 'model/obj' },
    obj: { file: 'model.obj', mime: 'model/obj' },
    export_stl: { file: 'model.stl', mime: 'model/stl' },
    stl: { file: 'model.stl', mime: 'model/stl' },
    ply: { file: 'model.ply', mime: 'application/x-ply' },
    usdz: { file: 'model.usdz', mime: 'model/vnd.usdz+zip' },
    metadata_json: { file: ASSET_MANIFEST_FILENAME, mime: 'application/json' },
    manifest: { file: ASSET_MANIFEST_FILENAME, mime: 'application/json' },
    manifest_json: { file: ASSET_MANIFEST_FILENAME, mime: 'application/json' }
  };
  let row = conn.prepare(`
    SELECT rel_path, mime_type, byte_size, sha256
    FROM asset_files
    WHERE asset_id = ? AND file_role = ?
  `).get(assetIdOrJobId, fileRole);

  if (!row && diskFallbacks[fileRole] && /^[a-zA-Z0-9_-]+$/.test(assetIdOrJobId || '')) {
    const fb = diskFallbacks[fileRole];
    const candidateRel = path.join('assets', assetIdOrJobId, fb.file);
    const candidateAbs = path.resolve(root, candidateRel);
    if (statNonEmpty(candidateAbs)) {
      const meta = verifyFileIntegrity(candidateAbs);
      row = { rel_path: candidateRel, mime_type: fb.mime, byte_size: meta.byte_size, sha256: meta.sha256 };
    }
  }

  if (!row || typeof row.rel_path !== 'string') return null;

  const absPath = path.resolve(root, row.rel_path);
  const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  const realPath = fs.existsSync(absPath) ? fs.realpathSync(absPath) : absPath;

  if (!realPath.startsWith(realRoot)) {
    throw new Error(`[SECURITY ALERT]: Directory traversal attempted for asset ${assetIdOrJobId} path ${absPath}`);
  }

  if (!fs.existsSync(absPath)) {
    throw new Error(`Asset file missing from disk at ${absPath}`);
  }

  return {
    absPath,
    mimeType: String(row.mime_type || ''),
    byteSize: Number(row.byte_size || 0),
    sha256: String(row.sha256 || ''),
    isLiveStaging: false
  };
}

const ORPHANED_JOB_STAGES = Object.freeze([
  'pending', 'synthesizing_spec', 'parsing_dsl', 'building_base_mesh',
  'validating_base_mesh', 'refining_blender', 'validating_final_asset',
  'generating_previews', 'promoting_asset', 'recovering'
]);

/** Marks generation jobs abandoned by a previous daemon process as failed */
function recoverOrphanedJobs(
  conn: db3dSchema.SqliteDbConnection | null | undefined,
  options: { staleAfterMs?: number } = {}
): string[] {
  const staleAfterMs = options.staleAfterMs || 15 * 60 * 1000;
  const now = Date.now();
  if (!conn || typeof conn.prepare !== 'function') return [];
  let active: Record<string, unknown>[] = [];
  try {
    const placeholders = ORPHANED_JOB_STAGES.map(() => '?').join(',');
    active = conn.prepare(
      `SELECT job_id, status, created_at FROM generation_jobs WHERE status IN (${placeholders})`
    ).all(...ORPHANED_JOB_STAGES);
  } catch {
    return [];
  }
  const recovered: string[] = [];
  for (const job of active) {
    const startedMs = Date.parse(String(job.created_at || '')) || 0;
    if (now - startedMs < staleAfterMs) continue;
    try {
      conn.prepare(
        "UPDATE generation_jobs SET status = 'failed', error_stage = ?, error_code = ?, error_message = ?, completed_at = ? WHERE job_id = ?"
      ).run(job.status, 'ORPHANED_JOB_RECOVERED', `Job abandoned in stage '${job.status}' by a previous daemon process`, new Date().toISOString(), job.job_id);
      recovered.push(String(job.job_id));
    } catch {
      continue;
    }
  }
  return recovered;
}

export {
  getOutputRoot,
  initJobDirectories,
  writeJobSnapshot,
  verifyFileIntegrity,
  promoteStagingToAsset,
  recoverJobFromStaging,
  recoverOrphanedJobs,
  resolveStagingLiveGlb,
  resolveStagingLivePng,
  resolveSafeAssetDownloadPath
};
