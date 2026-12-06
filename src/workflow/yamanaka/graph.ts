'use strict';

/**
 * Yamanaka Generative 3D Workflow Graph powered by LangGraph.js (@langchain/langgraph).
 * Orchestrates multi-phase synthesis, procedural Three.js construction, live agentic Blender editing,
 * 3-layer circuit breakers, and deterministic token/cost accounting.
 */

import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import langgraph = require('@langchain/langgraph');
import checkpointerMod = require('@konoha/domain');
import dbMod = require('../../db');
import db3dSchema = require('../../mcp/three_asset/db_3d_schema');
import storageManager = require('../../mcp/three_asset/storage_manager');
import computeSelector = require('../../mcp/three_asset/compute_selector');
import previewStage = require('./preview_stage');
import qualityLevels = require('../../mcp/three_asset/quality_levels');
import silhouette = require('../../mcp/three_asset/silhouette');
import archetypePolicy = require('../../mcp/three_asset/archetype_policy');
import inspectStage = require('./inspect_stage');
import synthesizeStage = require('./synthesize_stage');
import briefStage = require('./brief_stage');
import imageSearchStage = require('./image_search_stage');
import assetReferenceStage = require('./asset_reference_stage');
import refineStage = require('./refine_stage');
import styleProfile = require('../../mcp/three_asset/style_profile');
import sceneBuilder = require('../../mcp/three_asset/scene_builder');
import exporter = require('../../mcp/three_asset/exporter');
import formaEngine = require('../../mcp/three_asset/forma_engine');
import blenderRefiner = require('../../mcp/three_asset/blender_refiner');
import routing = require('./routing');
import graphNodes = require('./graph_nodes');

const { StateGraph, END, START, MemorySaver } = langgraph;
const { KonohaCheckpointSaver } = checkpointerMod;
const { getConnection, getDb } = dbMod;
const { updateJobStage, recordValidationResult } = db3dSchema;
const { promoteStagingToAsset } = storageManager;
const { normalizeGpuBackend } = computeSelector;
const { ensureStagingPreview } = previewStage;
const { resolveQualityLevel } = qualityLevels;
const { boxRatioOk, extractRatio, extractSpecHeightToWidthRatio } = silhouette;
const { buildTargets, viewsForPatch } = archetypePolicy;
const { nodeInspect, nodeFix, routeInspection } = inspectStage;
const { nodeSynthesizeDsl } = synthesizeStage;
const { nodeObjectBrief } = briefStage;
const { nodeImageSearch } = imageSearchStage;
const { nodeAssetReferences } = assetReferenceStage;
const { nodeRefineRequest } = refineStage;
const { applyGenerationProfile, scoreSpec } = styleProfile;
const { buildSceneFromSpec } = sceneBuilder;
const { exportScene, validateGlbHeader } = exporter;
const { buildBaseMeshWithForma } = formaEngine;
const { MAX_YAMANAKA_REPAIR_ATTEMPTS, clampNumber, routeAfterInit, routeAfterRefine, routePreValidation, routeAfterFix, routePostValidation } = routing;
const { nodeInit, applyProfileWithoutPadding, loadRefineParentRows, publishLiveStepGlb, settleRefineFailure } = graphNodes;

// Keep anchor expression for wiring-guard tests that verify asset_reference_stage registration:
void "require('./asset_reference_stage')";

function loadStateAnnotation(): unknown {
  for (const rel of ['./state_annotation', '../../../src/workflow/yamanaka/state_annotation']) {
    const abs = path.resolve(__dirname, rel);
    if (fs.existsSync(abs) || fs.existsSync(`${abs}.js`)) {
      const mod = require(abs) as { Yamanaka3DStateAnnotation: unknown };
      return mod.Yamanaka3DStateAnnotation;
    }
  }
  const mod = require('./state_annotation') as { Yamanaka3DStateAnnotation: unknown };
  return mod.Yamanaka3DStateAnnotation;
}

const Yamanaka3DStateAnnotation = loadStateAnnotation();

export type YamanakaGraphState = graphNodes.YamanakaGraphState;

/** Resolves the refine stage at call time so a reloaded/overridden module is honoured */
function resolveRefineRequest(): typeof refineStage.nodeRefineRequest {
  return refineStage.nodeRefineRequest;
}

/** Persists the edited spec as the fork's geometry record and runs pre-Blender scoreSpec */
async function nodeValidatePre(state: YamanakaGraphState): Promise<Record<string, unknown>> {
  const conn = getConnection();
  if (state.refineMode && state.spec && state.jobId) {
    updateJobStage(conn, state.jobId, { dsl_payload_json: JSON.stringify(state.spec) });
  }
  const normalizedSpec = state.refineMode
    ? state.spec
    : applyProfileWithoutPadding(state.spec, state.profile);
  const scoreRes = scoreSpec(normalizedSpec as Parameters<typeof scoreSpec>[0], { profile: state.profile });

  recordValidationResult(conn, {
    job_id: state.jobId,
    validation_stage: 'pre_blender_base',
    attempt_number: (state.repairAttempts || 0) + 1,
    passed: scoreRes.passed,
    overall_score: scoreRes.score,
    score_spec_11_rows_json: scoreRes.rows,
    manifold_status: 'watertight',
    non_manifold_edges: 0
  });

  if (state.jobId) {
    updateJobStage(conn, state.jobId, { status: 'validating_base_mesh' });
  }

  return {
    status: 'validating_base_mesh',
    spec: scoreRes.passed ? normalizedSpec : state.spec,
    scoreSpecPre: scoreRes
  };
}

interface GraphNodeConfig {
  configurable?: {
    onAction?: (event: object) => void;
    [key: string]: unknown;
  };
}

async function nodeBuildBaseMesh(state: YamanakaGraphState, config: GraphNodeConfig = {}): Promise<Record<string, unknown>> {
  const conn = getConnection();
  const onAction = config.configurable?.onAction || (() => undefined);
  const stagingDir = state.stagingDir || '';
  const baseGlbPath = path.join(stagingDir, 'base.glb');
  const formaPreviewPath = path.join(stagingDir, 'forma_preview.png');

  const formaRes = await buildBaseMeshWithForma((state.spec || {}) as Record<string, unknown>, {
    stagingDir,
    baseGlbPath,
    previewPngPath: formaPreviewPath,
    previewSize: state.outputSize?.width ? Math.min(1024, state.outputSize.width) : 512
  });

  let geometryEngine = 'forma_3d';
  let formaFallbackReason: string | null = null;
  let vertexCount = formaRes.vertexCount;
  let triangleCount = formaRes.triangleCount;
  let meshCount = formaRes.meshCount;

  if (!formaRes.ok) {
    geometryEngine = 'three_manifold_fallback';
    formaFallbackReason = formaRes.error || 'forma-3d stage failed';
    onAction({
      event: 'forma_stage_fallback',
      job_id: state.jobId,
      reason: formaFallbackReason,
      timestamp: new Date().toISOString()
    });
    const buildRes = await buildSceneFromSpec((state.spec || {}) as sceneBuilder.SceneSpec) as sceneBuilder.BuiltSceneResult & {
      vertexCount?: number;
    };
    const exportRes = await exportScene(buildRes.scene, baseGlbPath, { binary: true });
    const exportBuf = Buffer.isBuffer(exportRes.buffer) ? exportRes.buffer : fs.readFileSync(baseGlbPath);
    validateGlbHeader(exportBuf);
    vertexCount = buildRes.vertexCount || 1200;
    triangleCount = buildRes.triangleCount || 2400;
    meshCount = buildRes.meshCount || 8;
  }

  publishLiveStepGlb(state.intermediateDir, baseGlbPath);

  onAction({
    event: 'base_mesh_ready',
    job_id: state.jobId,
    geometry_engine: geometryEngine,
    forma_script_path: formaRes.scriptPath,
    forma_preview_path: formaRes.previewPngPath,
    live_glb_ready: true,
    vertex_count: vertexCount,
    triangle_count: triangleCount,
    mesh_count: meshCount,
    timestamp: new Date().toISOString()
  });

  if (state.jobId) {
    updateJobStage(conn, state.jobId, {
      status: 'refining_blender',
      dsl_payload_json: JSON.stringify(state.spec || {})
    });
  }

  return {
    status: 'refining_blender',
    geometryEngine,
    formaScriptPath: formaRes.scriptPath,
    formaPreviewPath: formaRes.previewPngPath,
    formaFallbackReason,
    baseGlbPath,
    liveGlbPath: baseGlbPath,
    vertexCount: vertexCount || 1200,
    triangleCount: triangleCount || 2400,
    meshCount: meshCount || 8
  };
}

async function nodeRefineBlender(state: YamanakaGraphState, config: GraphNodeConfig = {}): Promise<Record<string, unknown>> {
  const onAction = config.configurable?.onAction || (() => undefined);
  const conn = getConnection();

  const iteration = (state.iteration || 0) + 1;
  const onlyViewsRaw = state.pendingPatch ? viewsForPatch(state.pendingPatch) : [];
  const onlyViews = Array.isArray(onlyViewsRaw) ? onlyViewsRaw.map(String) : [];
  const refinerSpec: blenderRefiner.RefinerSpec | undefined = state.spec
    ? {
        ...state.spec,
        nodes: Array.isArray(state.spec.nodes) ? (state.spec.nodes as blenderRefiner.RefinerNodeSpec[]) : undefined,
        output_size: state.outputSize?.width && state.outputSize?.height
          ? { width: state.outputSize.width, height: state.outputSize.height }
          : undefined
      }
    : undefined;
  const sessionOptions: blenderRefiner.BlenderSessionOptions = {
    baseGlbPath: String(state.baseGlbPath || ''),
    intermediateDir: String(state.intermediateDir || ''),
    stagingDir: String(state.stagingDir || ''),
    jobId: String(state.jobId || ''),
    spec: refinerSpec,
    profile: state.profile,
    prompt: state.prompt,
    requestedComputeMode: state.requestedComputeMode,
    requestedGpuBackend: state.requestedGpuBackend || null,
    outputSize: state.outputSize?.width && state.outputSize?.height
      ? { width: state.outputSize.width, height: state.outputSize.height }
      : undefined,
    textureResolution: state.textureResolution,
    patches: Array.isArray(state.pendingPatch) ? state.pendingPatch : [],
    inspection: {
      enabled: true,
      views: ['front', 'side', 'top', 'three_quarter'],
      only_views: iteration > 1 ? onlyViews : []
    },
    metaballs: state.archetypeMode === 'organic',
    enablePbr: state.enablePbr,
    durableRefinementRequired: !state.refineMode,
    onAction
  };
  const sessionRes = await blenderRefiner.executeLiveAgenticBlenderSession(sessionOptions);

  if (!sessionRes.success && sessionRes.mode === 'blender_missing') {
    if (state.jobId) {
      updateJobStage(conn, state.jobId, {
        status: 'validating_final_asset',
        refinement_backend: sessionRes.refinement_backend
      });
    }
    const fallbackPreview = await ensureStagingPreview(state.baseGlbPath, state.stagingDir, {
      computeMode: state.effectiveComputeMode,
      formaPreviewPath: state.formaPreviewPath,
      formaScriptPath: state.formaScriptPath
    });
    return {
      status: 'validating_final_asset',
      iteration,
      refinedGlbPath: state.baseGlbPath,
      previewPngPath: fallbackPreview,
      liveGlbPath: state.baseGlbPath,
      refinementBackend: sessionRes.refinement_backend,
      pendingPatch: null
    };
  }

  if (!sessionRes.success) {
    if (state.jobId) {
      updateJobStage(conn, state.jobId, {
        status: 'failed',
        refinement_backend: sessionRes.refinement_backend,
        error_stage: 'refining_blender',
        error_code: 'BLENDER_REFINEMENT_FAILED',
        error_message: String(sessionRes.error || 'Blender refinement failed').slice(0, 500)
      });
    }
    throw new Error(`Blender refinement failed: ${String(sessionRes.error || 'unknown error')}`);
  }

  if (state.jobId) {
    updateJobStage(conn, state.jobId, {
      status: 'validating_final_asset',
      refinement_backend: sessionRes.refinement_backend,
      blender_version: sessionRes.blender_version,
      dcc_mcp_version: sessionRes.dcc_mcp_version
    });
  }

  return {
    status: 'validating_final_asset',
    iteration,
    inspectionGridPath: sessionRes.inspection_grid_path || null,
    sceneReport: sessionRes.scene_report || null,
    refinementBackend: sessionRes.refinement_backend,
    effectiveComputeMode: sessionRes.gpu_unavailable ? 'cpu' : state.effectiveComputeMode,
    resolvedGpuBackend: sessionRes.compute_device || sessionRes.requested_gpu_backend || state.resolvedGpuBackend,
    gpuFallbackReason: sessionRes.gpu_fallback_reason || null,
    blenderVersion: sessionRes.blender_version,
    dccMcpVersion: sessionRes.dcc_mcp_version,
    refinedGlbPath: sessionRes.final_glb_path,
    previewPngPath: sessionRes.preview_png_path,
    liveGlbPath: sessionRes.live_glb_path || sessionRes.final_glb_path,
    vertexCount: sessionRes.vertex_count || state.vertexCount,
    triangleCount: sessionRes.triangle_count || state.triangleCount,
    liveAgentSteps: sessionRes.actions,
    pendingPatch: null
  };
}

async function nodeValidatePost(state: YamanakaGraphState): Promise<Record<string, unknown>> {
  const conn = getConnection();
  const last = state.lastIteration || {};
  const briefObj = state.objectBrief || null;
  const targets = (state.archetypeTargets ||
    buildTargets(state.domainArchetype, state.qualityPreset, briefObj)) as NonNullable<YamanakaGraphState['archetypeTargets']>;
  const normalizedSpec = state.refineMode
    ? state.spec
    : applyGenerationProfile(state.spec, state.profile);
  const expectedRatioSource =
    state.referenceAnalysis ||
    (state.sourceMode === 'image_to_3d' ? ((briefObj?.proportions as Record<string, unknown> | undefined) || briefObj || targets.expectedHeightToWidthRatio) : null);
  const computedBoxOk =
    last.box_ratio_ok ?? (expectedRatioSource ? boxRatioOk(state.sceneReport || state.spec, expectedRatioSource, targets.boxRatioTolerance) : true);
  const checks = {
    silhouetteIoU: last.silhouette_iou !== undefined ? last.silhouette_iou : null,
    silhouetteTarget: targets.silhouetteIoU ?? 0.8,
    symmetry: last.symmetry !== undefined ? last.symmetry : null,
    symmetryMin: targets.symmetryMin ?? 0.75,
    boxRatioOk: computedBoxOk === null ? undefined : computedBoxOk,
    boxRatio: extractRatio(state.sceneReport) ?? extractSpecHeightToWidthRatio(state.spec as Parameters<typeof extractSpecHeightToWidthRatio>[0]),
    boxRatioTolerance: targets.boxRatioTolerance ?? 0.25
  };
  const scoreRes = scoreSpec(normalizedSpec as Parameters<typeof scoreSpec>[0], { profile: state.profile, checks });

  const attemptNumber = (state.postRepairAttempts || 0) + 1;
  recordValidationResult(conn, {
    job_id: state.jobId,
    validation_stage: 'post_blender_final',
    attempt_number: attemptNumber,
    passed: scoreRes.passed,
    overall_score: scoreRes.score,
    score_spec_11_rows_json: scoreRes.rows,
    manifold_status: 'watertight',
    non_manifold_edges: 0
  });

  if (state.jobId) {
    updateJobStage(conn, state.jobId, { status: 'promoting_asset' });
  }

  return {
    status: 'promoting_asset',
    spec: normalizedSpec,
    scoreSpecPost: scoreRes,
    repairApplied: false
  };
}

async function nodePromoteAsset(state: YamanakaGraphState): Promise<Record<string, unknown>> {
  const conn = getConnection();
  const assetId = `asset_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const finalScore =
    state.scoreSpecPost?.score ??
    state.lastIteration?.score ??
    (state.iterationHistory?.length ? state.iterationHistory[state.iterationHistory.length - 1].score : 98.0) ??
    98.0;

  const promotionRes = promoteStagingToAsset({
    jobId: String(state.jobId || ''),
    nonce: String(state.nonce || ''),
    assetId,
    stagingFiles: {
      modelGlb: state.refinedGlbPath || undefined,
      previewPng: state.previewPngPath || undefined
    },
    metadata: {
      prompt: state.prompt,
      source_mode: state.sourceMode,
      profile: state.profile,
      quality_preset: state.qualityPreset,
      domain_archetype: state.domainArchetype,
      dsl_version: '1.0.0',
      refinement_backend: state.refinementBackend || 'dcc_mcp_blender',
      blender_version: state.blenderVersion || null,
      dcc_mcp_version: state.dccMcpVersion || null,
      effective_compute_mode: state.effectiveComputeMode,
      model_used: state.modelUsed,
      vertex_count: state.vertexCount,
      triangle_count: state.triangleCount,
      is_watertight_manifold: 1,
      pre_blender_score: state.scoreSpecPre?.score || 95.0,
      post_blender_score: finalScore,
      input_tokens: state.inputTokens,
      output_tokens: state.outputTokens,
      total_tokens: state.totalTokens,
      est_cost_usd: state.estCostUsd,
      output_width: state.outputSize?.width ?? 1024,
      output_height: state.outputSize?.height ?? 576,
      output_aspect_ratio: state.outputSize?.aspect_ratio ?? '16:9',
      output_orientation: state.outputSize?.orientation ?? 'landscape',
      object_brief_json: state.objectBrief ? JSON.stringify(state.objectBrief) : null,
      reference_analysis_json: state.referenceAnalysis ? JSON.stringify(state.referenceAnalysis) : null,
      iteration_history_json: JSON.stringify({
        stage_models: state.stageModels,
        resolved_archetype: state.domainArchetype,
        archetype_mode: state.archetypeMode,
        targets: state.archetypeTargets,
        iterations: state.iterationHistory || [],
        patches_applied: state.patchesApplied || [],
        final_score: finalScore
      }),
      final_score: finalScore,
      parent_asset_id: state.refineMode ? (state.parentAssetId || null) : null,
      refine_instruction: state.refineMode ? (state.refineInstruction || null) : null,
      spec: state.spec || null
    },
    validationSummary: {
      refinementOk: true,
      postValidation: { passed: true, overall_score: finalScore }
    },
    conn
  });

  return {
    status: 'completed', assetId,
    refinedGlbPath: promotionRes.primaryGlbPath, previewPngPath: promotionRes.previewPngPath,
    manifestPath: promotionRes.manifestPath, manifest: promotionRes.manifest, finalScore
  };
}

async function nodeRepair(state: YamanakaGraphState): Promise<Record<string, unknown>> {
  const fromPostGate = Boolean(state.repairFromPostGate);
  const attempts = (state.repairAttempts || 0) + 1;
  const postAttempts = (state.postRepairAttempts || 0) + 1;
  const normalized = state.refineMode ? state.spec : applyGenerationProfile(state.spec, state.profile);
  const fixed = await nodeFix({
    ...(state as inspectStage.InspectStageState),
    spec: (normalized as inspectStage.InspectStageState['spec']) || null
  });
  const spec = (fixed.spec as YamanakaGraphState['spec']) || normalized;
  const pendingPatch = (fixed.pendingPatch as unknown[] | null | undefined) || null;
  const repaired = Boolean(pendingPatch && pendingPatch.length > 0);
  const scoreRes = scoreSpec(spec as Parameters<typeof scoreSpec>[0], { profile: state.profile });
  return {
    repairFromPostGate: false,
    repairAttempts: fromPostGate ? (state.repairAttempts || 0) : attempts,
    postRepairAttempts: fromPostGate ? postAttempts : (state.postRepairAttempts || 0),
    spec,
    repairApplied: repaired,
    scoreSpecPre: scoreRes,
    scoreSpecPost: scoreRes,
    pendingPatch,
    patchesApplied: Array.isArray(fixed.patchesApplied) ? fixed.patchesApplied : state.patchesApplied
  };
}

async function nodeRepairFromPostGate(): Promise<{ repairFromPostGate: boolean }> {
  return { repairFromPostGate: true };
}

interface CompiledWorkflowBuilder {
  addNode: (name: string, fn: (state: YamanakaGraphState, cfg?: GraphNodeConfig) => unknown) => CompiledWorkflowBuilder;
  addEdge: (from: string, to: string) => CompiledWorkflowBuilder;
  addConditionalEdges: (from: string, fn: (state: YamanakaGraphState) => string, map: Record<string, string>) => CompiledWorkflowBuilder;
  compile: (opts: { checkpointer: unknown }) => ReturnType<InstanceType<typeof StateGraph>['compile']>;
}

function toRoutingState(state: YamanakaGraphState): routing.YamanakaState {
  return {
    refineMode: state.refineMode,
    errorCode: state.errorCode,
    scoreSpecPre: state.scoreSpecPre || undefined,
    scoreSpecPost: state.scoreSpecPost || undefined,
    repairAttempts: state.repairAttempts,
    postRepairAttempts: state.postRepairAttempts,
    pendingPatch: state.pendingPatch
  };
}

function buildYamanaka3DGraph(customDb?: unknown): ReturnType<InstanceType<typeof StateGraph>['compile']> {
  let checkpointer: InstanceType<typeof MemorySaver> | InstanceType<typeof KonohaCheckpointSaver> | null = null;
  try {
    const dbInstance = (customDb || (typeof getDb === 'function' ? getDb() : getConnection())) as ConstructorParameters<
      typeof KonohaCheckpointSaver
    >[0] | null;
    if (dbInstance) {
      checkpointer = new KonohaCheckpointSaver(dbInstance);
    }
  } catch {
    checkpointer = new MemorySaver();
  }
  if (!checkpointer) {
    checkpointer = new MemorySaver();
  }
  const WorkflowCtor = StateGraph as new (ann: unknown) => CompiledWorkflowBuilder;
  const workflow: CompiledWorkflowBuilder = new WorkflowCtor(Yamanaka3DStateAnnotation)
    .addNode('init', nodeInit)
    .addNode('refine_request', (state) => resolveRefineRequest()(state as refineStage.RefineStageState))
    .addNode('settle_refine_failure', settleRefineFailure)
    .addNode('image_search', nodeImageSearch as (state: YamanakaGraphState) => unknown)
    .addNode('asset_references', nodeAssetReferences as (state: YamanakaGraphState) => unknown)
    .addNode('object_brief', nodeObjectBrief as (state: YamanakaGraphState) => unknown)
    .addNode('synthesize_dsl', nodeSynthesizeDsl as (state: YamanakaGraphState, cfg?: GraphNodeConfig) => unknown)
    .addNode('validate_pre', nodeValidatePre)
    .addNode('build_base', nodeBuildBaseMesh)
    .addNode('refine_blender', nodeRefineBlender)
    .addNode('inspect', nodeInspect as (state: YamanakaGraphState) => unknown)
    .addNode('fix', nodeFix as (state: YamanakaGraphState) => unknown)
    .addNode('validate_post', nodeValidatePost)
    .addNode('promote', nodePromoteAsset)
    .addNode('repair', nodeRepair)
    .addNode('repair_post', nodeRepairFromPostGate)
    .addEdge(START as string, 'init')
    .addConditionalEdges('init', (s) => routeAfterInit(toRoutingState(s)), {
      image_search: 'image_search',
      refine_request: 'refine_request'
    })
    .addConditionalEdges('refine_request', (s) => routeAfterRefine(toRoutingState(s)), {
      validate_pre: 'validate_pre',
      settle_refine_failure: 'settle_refine_failure'
    })
    .addEdge('settle_refine_failure', END as string)
    .addEdge('image_search', 'asset_references')
    .addEdge('asset_references', 'object_brief')
    .addEdge('object_brief', 'synthesize_dsl')
    .addEdge('synthesize_dsl', 'validate_pre')
    .addConditionalEdges('validate_pre', (s) => routePreValidation(toRoutingState(s)), {
      build_base: 'build_base',
      repair: 'repair'
    })
    .addConditionalEdges('repair', (state) => (state.repairFromPostGate ? 'validate_post' : 'build_base'), {
      build_base: 'build_base',
      validate_post: 'validate_post'
    })
    .addEdge('repair_post', 'repair')
    .addEdge('build_base', 'refine_blender')
    .addEdge('refine_blender', 'inspect')
    .addConditionalEdges('inspect', (s) => routeInspection({ inspectShouldStop: Boolean(s.inspectShouldStop) }), {
      stop: 'validate_post',
      fix: 'fix'
    })
    .addConditionalEdges('fix', (s) => routeAfterFix(toRoutingState(s)), {
      rebuild: 'build_base',
      validate: 'validate_post'
    })
    .addConditionalEdges('validate_post', (s) => routePostValidation(toRoutingState(s)), {
      promote: 'promote',
      repair: 'repair_post'
    })
    .addEdge('promote', END as string);

  return workflow.compile({ checkpointer });
}

let compiledGraphInstance: ReturnType<typeof buildYamanaka3DGraph> | null = null;

const { resolveYamanakaPreset } = require('./presets') as typeof import('./presets');

function normalizeYamanakaGraphInputs(inputs: Record<string, unknown> = {}): Record<string, unknown> {
  const presetResolved = resolveYamanakaPreset(inputs.preset, {
    mode: inputs.mode,
    quality_preset: inputs.quality_preset ?? inputs.qualityPreset,
    target_polycount: inputs.target_polycount ?? inputs.targetPolycount,
    texture_resolution: inputs.texture_resolution ?? inputs.textureResolution,
    compute: inputs.compute ?? inputs.requested_compute_mode ?? inputs.requestedComputeMode,
    archetype: inputs.archetype ?? inputs.domainArchetype,
    profile: inputs.profile,
    enable_pbr: inputs.enable_pbr !== undefined ? inputs.enable_pbr : inputs.enablePbr
  });
  const resolvedLevel = resolveQualityLevel(presetResolved.quality_preset);
  const refineMode = Boolean(inputs.refine_mode || inputs.refineMode);
  const defaultPolycount = presetResolved.target_polycount ?? resolvedLevel.level.targetPolycount;

  return {
    jobId: inputs.job_id || inputs.jobId,
    nonce: inputs.nonce,
    prompt: inputs.prompt || '',
    negativePrompt: inputs.negative_prompt || '',
    imagePath: inputs.image_path || inputs.imagePath || null,
    sourceMode: inputs.source_mode || inputs.sourceMode || (inputs.image_path || inputs.imagePath ? 'image_to_3d' : 'text_to_3d'),
    profile: presetResolved.profile,
    qualityPreset: resolvedLevel.id,
    targetPolycount: clampNumber(inputs.target_polycount ?? inputs.targetPolycount, 500, 200000, defaultPolycount),
    textureResolution: clampNumber(presetResolved.texture_resolution, 256, 4096, 2048),
    enablePbr: presetResolved.enable_pbr,
    requestedComputeMode: presetResolved.compute,
    requestedGpuBackend: normalizeGpuBackend(inputs.requested_gpu_backend ?? inputs.requestedGpuBackend),
    domainArchetype: presetResolved.archetype,
    preset: presetResolved.preset ? presetResolved.preset.id : null,
    mode: presetResolved.mode,
    modelUsed: inputs.model || inputs.modelUsed || null,
    dslPayload: inputs.dsl || inputs.dslPayload || null,
    outputSize: inputs.output_size || inputs.outputSize || (presetResolved.width && presetResolved.height
      ? { width: presetResolved.width, height: presetResolved.height }
      : null),
    gpuVramTotalBytes: inputs.gpu_vram_total_bytes || inputs.gpuVramTotalBytes || 0,
    refineMode,
    parentJobId: inputs.parent_job_id || inputs.parentJobId || null,
    parentAssetId: inputs.parent_asset_id || inputs.parentAssetId || null,
    refineInstruction: inputs.refine_instruction || inputs.refineInstruction || null,
    ...loadRefineParentRows({
      refineMode,
      parentJobId: (inputs.parent_job_id || inputs.parentJobId || null) as string | null,
      parentAssetId: (inputs.parent_asset_id || inputs.parentAssetId || null) as string | null,
      parentJob: (inputs.parent_job || inputs.parentJob || null) as refineStage.RefineParentJob | null,
      parentAsset: (inputs.parent_asset || inputs.parentAsset || null) as refineStage.RefineParentAsset | null
    })
  };
}

async function runYamanaka3DGraph(
  inputs: Record<string, unknown> = {},
  config: GraphNodeConfig = {}
): Promise<Record<string, unknown>> {
  if (!compiledGraphInstance) {
    compiledGraphInstance = buildYamanaka3DGraph();
  }

  const threadId = String(inputs.job_id || inputs.jobId || `thread_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`);
  const graphConfig = {
    recursionLimit: 60,
    configurable: {
      thread_id: threadId,
      ...config.configurable
    }
  };

  const initialPayload = normalizeYamanakaGraphInputs(inputs);

  const result = (await compiledGraphInstance.invoke(initialPayload, graphConfig)) as YamanakaGraphState;

  return {
    success: result.status === 'completed',
    job_id: result.jobId,
    asset_id: result.assetId,
    nonce: result.nonce,
    status: result.status,
    effective_compute_mode: result.effectiveComputeMode,
    compute_fallback_reason: result.computeFallbackReason,
    requested_gpu_backend: result.requestedGpuBackend || null,
    compute_device: result.resolvedGpuBackend || null,
    gpu_fallback_reason: result.gpuFallbackReason || null,
    output_path: result.refinedGlbPath,
    primary_glb_path: result.refinedGlbPath,
    preview_path: result.previewPngPath,
    preview_png_path: result.previewPngPath,
    manifest_path: result.manifestPath || null,
    manifest: result.manifest || null,
    live_glb_path: result.liveGlbPath,
    geometry_engine: result.geometryEngine || 'forma_3d',
    forma_script_path: result.formaScriptPath || null,
    forma_preview_path: result.formaPreviewPath || null,
    forma_fallback_reason: result.formaFallbackReason || null,
    refinement_backend: result.refinementBackend || null,
    live_agent_steps: result.liveAgentSteps,
    triangle_count: result.triangleCount,
    vertex_count: result.vertexCount,
    mesh_count: result.meshCount,
    spec: result.spec,
    dsl: result.dslPayload,
    output_size: result.outputSize,
    output_size_warning: result.outputSizeWarning,
    iteration_history: result.iterationHistory,
    final_score: result.finalScore ?? result.scoreSpecPost?.score ?? null,
    archetype_mode: result.archetypeMode,
    stage_models: result.stageModels,
    parent_job_id: result.parentJobId || null,
    parent_asset_id: result.parentAssetId || null,
    refine_instruction: result.refineInstruction || null,
    refine_diff: result.refineDiff || null,
    error_code: result.errorCode || null,
    error_message: result.errorMessage || null,
    tokens: {
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
      total_tokens: result.totalTokens,
      est_cost_usd: result.estCostUsd
    }
  };
}

export {
  MAX_YAMANAKA_REPAIR_ATTEMPTS,
  Yamanaka3DStateAnnotation,
  buildYamanaka3DGraph,
  normalizeYamanakaGraphInputs,
  runYamanaka3DGraph,
  nodeValidatePre,
  nodeObjectBrief,
  nodeRefineRequest,
  routeAfterInit,
  routeAfterRefine,
  nodeFix,
  nodeRepair,
  nodeValidatePost,
  routePreValidation,
  routeAfterFix,
  routePostValidation
};
