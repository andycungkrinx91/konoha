'use strict';

/**
 * Node helper routines for the Yamanaka 3D LangGraph pipeline (init, profile-without-padding,
 * refine parent hydration, refine error settlement, and promotion metadata builders).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import dbMod = require('../../db');
import * as db3dSchema from '../../mcp/three_asset/db_3d_schema';
import * as db3dQueries from '../../mcp/three_asset/db_3d_queries';
import * as storageManager from '../../mcp/three_asset/storage_manager';
import * as computeSelector from '../../mcp/three_asset/compute_selector';
import * as styleProfile from '../../mcp/three_asset/style_profile';
import * as outputSizeMod from '../../mcp/three_asset/output_size';
import * as refineStage from './refine_stage';

const { getConnection } = dbMod;
const { createJobRecord, updateJobStage } = db3dSchema;
const { getJobById, getAssetById } = db3dQueries;
const { initJobDirectories, getOutputRoot } = storageManager;
const { resolveStageCompute, normalizeGpuBackend } = computeSelector;
const { applyGenerationProfile } = styleProfile;
const { resolveOutputSize, clampOutputSizeForVram, withWarningSuffix } = outputSizeMod;
const { REFINE_SOURCE_MODE } = refineStage;

export interface YamanakaGraphState {
  jobId?: string;
  nonce?: string;
  prompt?: string;
  negativePrompt?: string;
  imagePath?: string | null;
  sourceMode?: string;
  status?: string;
  profile?: string;
  qualityPreset?: string;
  targetPolycount?: number;
  textureResolution?: number;
  enablePbr?: boolean;
  requestedComputeMode?: string;
  requestedGpuBackend?: string | null;
  resolvedGpuBackend?: string | null;
  effectiveComputeMode?: string;
  computeFallbackReason?: string | null;
  gpuFallbackReason?: string | null;
  domainArchetype?: string;
  modelUsed?: string | null;
  dslPayload?: string | null;
  spec?: { nodes?: unknown[]; [key: string]: unknown } | null;
  stagingRelDir?: string;
  stagingDir?: string;
  intermediateDir?: string;
  baseGlbPath?: string | null;
  liveGlbPath?: string | null;
  refinedGlbPath?: string | null;
  geometryEngine?: string;
  formaScriptPath?: string | null;
  formaPreviewPath?: string | null;
  formaFallbackReason?: string | null;
  refinementBackend?: string;
  blenderVersion?: string | null;
  dccMcpVersion?: string | null;
  previewPngPath?: string | null;
  manifestPath?: string | null;
  manifest?: Record<string, unknown> | null;
  assetId?: string | null;
  vertexCount?: number;
  triangleCount?: number;
  meshCount?: number;
  scoreSpecPre?: { passed?: boolean; score?: number; rows?: unknown[] } | null;
  scoreSpecPost?: { passed?: boolean; score?: number; rows?: unknown[] } | null;
  repairAttempts?: number;
  postRepairAttempts?: number;
  repairFromPostGate?: boolean;
  repairApplied?: boolean;
  liveAgentSteps?: unknown[];
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estCostUsd?: number;
  objectBrief?: Record<string, unknown> | null;
  referenceAnalysis?: Record<string, unknown> | null;
  referenceSources?: unknown[];
  referenceSearchStatus?: string | null;
  archetypeTargets?: {
    mode?: string;
    silhouetteIoU?: number;
    symmetryMin?: number;
    boxRatioTolerance?: number;
    expectedHeightToWidthRatio?: number;
    [key: string]: unknown;
  } | null;
  archetypeMode?: string | null;
  outputSize?: { width?: number; height?: number; aspect_ratio?: string; orientation?: string; [key: string]: unknown } | null;
  outputSizeWarning?: string | null;
  lastIteration?: {
    score?: number;
    box_ratio_ok?: boolean | null;
    silhouette_iou?: number | null;
    symmetry?: number | null;
    [key: string]: unknown;
  } | null;
  iteration?: number;
  iterationHistory?: Array<{ score?: number; [key: string]: unknown }>;
  patchesApplied?: Array<Record<string, unknown>>;
  stageModels?: { critique_model?: string | null; routing_model?: string | null; [key: string]: unknown } | null;
  inspectionGridPath?: string | null;
  sceneReport?: Record<string, unknown> | null;
  critique?: Record<string, unknown> | null;
  pendingPatch?: unknown[] | null;
  gpuVramTotalBytes?: number;
  parentJobId?: string | null;
  parentAssetId?: string | null;
  refineInstruction?: string | null;
  refineMode?: boolean;
  parentJob?: refineStage.RefineParentJob | null;
  parentAsset?: refineStage.RefineParentAsset | null;
  parentSpec?: Record<string, unknown> | null;
  refineDiff?: Record<string, unknown> | null;
  errorStage?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  [key: string]: unknown;
}

interface RefineError extends Error {
  code?: string;
  stage?: string;
}

async function nodeInit(state: YamanakaGraphState): Promise<Record<string, unknown>> {
  const jobId = state.jobId || `job_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const nonce = state.nonce || crypto.randomBytes(8).toString('hex');
  const preferredBackend = normalizeGpuBackend(state.requestedGpuBackend);
  const compute = resolveStageCompute(
    state.requestedComputeMode || 'auto',
    preferredBackend ? { preferredBackend } : {}
  ) as { requestedMode: string; effectiveMode: string; backend: string | null; fallbackReason: string | null };
  const resolvedOutput = state.outputSize && state.outputSize.width
    ? resolveOutputSize(state.outputSize)
    : resolveOutputSize({});
  const outputSize = clampOutputSizeForVram(resolvedOutput, {
    effectiveComputeMode: compute.effectiveMode,
    vramTotalBytes: state.gpuVramTotalBytes || 0
  }) as { width: number; height: number; aspect_ratio: string; orientation: string };
  const outputSizeWarning = withWarningSuffix(outputSize);

  const dirs = initJobDirectories(jobId, nonce);
  const conn = getConnection();

  const inheritedImagePath = state.parentJob && state.parentJob.input_image_rel_path
    ? path.join(getOutputRoot(), 'inputs', state.parentJob.input_image_rel_path)
    : null;
  const imgPath = state.imagePath && fs.existsSync(state.imagePath) ? state.imagePath : inheritedImagePath;
  const hasImg = Boolean(imgPath && fs.existsSync(imgPath));
  const imgSha = hasImg && imgPath
    ? (state.parentJob && state.parentJob.input_image_sha256 ? state.parentJob.input_image_sha256
      : crypto.createHash('sha256').update(fs.readFileSync(imgPath)).digest('hex'))
    : null;
  const resolvedSourceMode = state.refineMode
    ? REFINE_SOURCE_MODE
    : (hasImg ? 'image_to_3d' : (state.sourceMode || 'text_to_3d'));

  createJobRecord(conn, {
    job_id: jobId,
    nonce,
    source_mode: resolvedSourceMode,
    status: 'synthesizing_spec',
    prompt: state.prompt || null,
    negative_prompt: state.negativePrompt || null,
    input_image_rel_path: hasImg && imgPath ? path.basename(imgPath) : null,
    input_image_sha256: imgSha,
    profile: state.profile || 'production_pbr',
    quality_preset: state.qualityPreset || 'standard',
    requested_compute_mode: compute.requestedMode,
    effective_compute_mode: compute.effectiveMode,
    compute_fallback_reason: compute.fallbackReason,
    dsl_version: '1.0.0',
    dsl_payload_json: '{}',
    domain_archetype: state.domainArchetype || 'auto',
    staging_rel_dir: dirs.stagingRel,
    staging_cleaned: 0,
    output_width: outputSize.width,
    output_height: outputSize.height,
    output_aspect_ratio: outputSize.aspect_ratio,
    output_orientation: outputSize.orientation,
    model_used: state.modelUsed || 'default',
    parent_job_id: state.refineMode ? (state.parentJobId || null) : null,
    parent_asset_id: state.refineMode ? (state.parentAssetId || null) : null,
    refine_instruction: state.refineMode ? (state.refineInstruction || null) : null
  });

  return {
    jobId,
    nonce,
    status: 'synthesizing_spec',
    effectiveComputeMode: compute.effectiveMode,
    resolvedGpuBackend: compute.backend,
    computeFallbackReason: compute.fallbackReason,
    stagingRelDir: dirs.stagingRel,
    stagingDir: dirs.stagingDir,
    intermediateDir: dirs.intermediateDir,
    outputSize,
    outputSizeWarning
  };
}

function applyProfileWithoutPadding(
  rawSpec: YamanakaGraphState['spec'],
  profileName: string | undefined
): YamanakaGraphState['spec'] {
  if (!rawSpec || !Array.isArray(rawSpec.nodes)) return rawSpec;
  const original = rawSpec.nodes.length;
  const normalized = applyGenerationProfile(rawSpec, profileName);
  if (!normalized || !Array.isArray(normalized.nodes) || normalized.nodes.length === original) return normalized;
  return { ...normalized, nodes: normalized.nodes.slice(0, original) };
}

/** Hydrates the refine parent rows for refine_request; a missing parent stays null and fails loud. */
function loadRefineParentRows(state: YamanakaGraphState): {
  parentJob?: refineStage.RefineParentJob | null;
  parentAsset?: refineStage.RefineParentAsset | null;
} {
  if (!state.refineMode) return {};
  const conn = getConnection();
  return {
    parentJob: state.parentJob || (state.parentJobId ? (getJobById(conn, state.parentJobId) as refineStage.RefineParentJob | undefined) || null : null),
    parentAsset: state.parentAsset || (state.parentAssetId ? (getAssetById(conn, state.parentAssetId) as refineStage.RefineParentAsset | undefined) || null : null)
  };
}

function publishLiveStepGlb(intermediateDir: string | undefined, baseGlbPath: string): string | null {
  if (!intermediateDir) return null;
  const liveStepPath = path.join(intermediateDir, 'live_step.glb');
  fs.mkdirSync(intermediateDir, { recursive: true });
  const tmpPath = `${liveStepPath}.tmp`;
  fs.copyFileSync(baseGlbPath, tmpPath);
  fs.renameSync(tmpPath, liveStepPath);
  return liveStepPath;
}

/** An inexpressible refine fails the CHILD job loudly; the parent asset is never touched. */
async function settleRefineFailure(state: YamanakaGraphState): Promise<never> {
  const conn = getConnection();
  const message = String(state.errorMessage || 'Refine request failed').slice(0, 500);
  if (state.jobId) {
    updateJobStage(conn, state.jobId, {
      status: 'failed',
      error_stage: 'refine_request',
      error_code: state.errorCode || 'REFINE_FAILED',
      error_message: message
    });
  }
  const err = new Error(message) as RefineError;
  err.code = state.errorCode || 'REFINE_FAILED';
  err.stage = 'refine_request';
  throw err;
}

export {
  nodeInit,
  applyProfileWithoutPadding,
  loadRefineParentRows,
  publishLiveStepGlb,
  settleRefineFailure
};
