/**
 * LangGraph state annotation for the Yamanaka 3D workflow: one channel per value the stage
 * nodes exchange, with the reducer each channel needs (last-write-wins unless noted).
 */

import { Annotation } from '@langchain/langgraph';

function lastWrite<T>(x: T, y: T | undefined): T {
  return y ?? x;
}

function definedOr<T>(fallback: T): (x: T, y: T | undefined) => T {
  return (x: T, y: T | undefined): T => (y !== undefined ? y : (x || fallback));
}

function strictDefined<T>(x: T, y: T | undefined): T {
  return y !== undefined ? y : x;
}

function sumNumbers(x: number, y: number | undefined): number {
  return (x || 0) + (y || 0);
}

export const Yamanaka3DStateAnnotation = Annotation.Root({
  jobId: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  nonce: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  prompt: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  negativePrompt: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  imagePath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  sourceMode: Annotation<string>({ reducer: lastWrite, default: () => 'text_to_3d' }),
  status: Annotation<string>({ reducer: lastWrite, default: () => 'pending' }),
  profile: Annotation<string>({ reducer: lastWrite, default: () => 'production_pbr' }),
  qualityPreset: Annotation<string>({ reducer: lastWrite, default: () => 'standard' }),
  targetPolycount: Annotation<number>({ reducer: lastWrite, default: () => 50000 }),
  textureResolution: Annotation<number>({ reducer: lastWrite, default: () => 2048 }),
  enablePbr: Annotation<boolean>({ reducer: lastWrite, default: () => true }),
  requestedComputeMode: Annotation<string>({ reducer: lastWrite, default: () => 'auto' }),
  // Per-run GPU backend pin (OPTIX/CUDA/...); null keeps the probe's default policy.
  requestedGpuBackend: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  resolvedGpuBackend: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  effectiveComputeMode: Annotation<string>({ reducer: lastWrite, default: () => 'cpu' }),
  computeFallbackReason: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  gpuFallbackReason: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  domainArchetype: Annotation<string>({ reducer: lastWrite, default: () => 'auto' }),
  modelUsed: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  dslPayload: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  spec: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  stagingRelDir: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  stagingDir: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  intermediateDir: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  baseGlbPath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  liveGlbPath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  refinedGlbPath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  geometryEngine: Annotation<string>({ reducer: lastWrite, default: () => 'forma_3d' }),
  formaScriptPath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  formaPreviewPath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  formaFallbackReason: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  refinementBackend: Annotation<string>({ reducer: lastWrite, default: () => 'deterministic_only' }),
  blenderVersion: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  dccMcpVersion: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  previewPngPath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  manifestPath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  manifest: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  assetId: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  vertexCount: Annotation<number>({ reducer: lastWrite, default: () => 0 }),
  triangleCount: Annotation<number>({ reducer: lastWrite, default: () => 0 }),
  meshCount: Annotation<number>({ reducer: lastWrite, default: () => 0 }),
  scoreSpecPre: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  scoreSpecPost: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  repairAttempts: Annotation<number>({ reducer: definedOr(0), default: () => 0 }),
  // The DSL gate and the post-Blender gate are different quality checks; sharing one
  // budget let pre-gate repairs exhaust it, so a mesh that only failed after
  // refinement was promoted without ever getting a post-gate repair.
  postRepairAttempts: Annotation<number>({ reducer: definedOr(0), default: () => 0 }),
  // Ephemeral: marks the next `repair` as post-gate so it charges postRepairAttempts.
  repairFromPostGate: Annotation<boolean>({ reducer: definedOr(false), default: () => false }),
  repairApplied: Annotation<boolean>({ reducer: definedOr(false), default: () => false }),
  liveAgentSteps: Annotation<unknown[]>({
    reducer: (x: unknown[], y: unknown[] | undefined): unknown[] => (y ? [...(x || []), ...y] : (x || [])),
    default: () => []
  }),
  inputTokens: Annotation<number>({ reducer: sumNumbers, default: () => 0 }),
  outputTokens: Annotation<number>({ reducer: sumNumbers, default: () => 0 }),
  totalTokens: Annotation<number>({ reducer: sumNumbers, default: () => 0 }),
  estCostUsd: Annotation<number>({
    reducer: (x: number, y: number | undefined): number => Number(((x || 0) + (y || 0)).toFixed(6)),
    default: () => 0.0
  }),
  objectBrief: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  referenceAnalysis: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  referenceSources: Annotation<unknown[]>({ reducer: lastWrite, default: () => [] }),
  referenceSearchStatus: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  assetDocketPath: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  assetReferences: Annotation<unknown[]>({ reducer: lastWrite, default: () => [] }),
  assetAttributionManifest: Annotation<unknown[]>({ reducer: lastWrite, default: () => [] }),
  assetReferenceStatus: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  assetReferenceContext: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  archetypeTargets: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  archetypeMode: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  outputSize: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  outputSizeWarning: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  inspection: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  iteration: Annotation<number>({ reducer: definedOr(0), default: () => 0 }),
  lastIteration: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  iterationHistory: Annotation<unknown[]>({ reducer: lastWrite, default: () => [] }),
  patchesApplied: Annotation<unknown[]>({ reducer: lastWrite, default: () => [] }),
  stageModels: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  inspectionGridPath: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  sceneReport: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  critique: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  pendingPatch: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  inspectShouldStop: Annotation<boolean>({ reducer: strictDefined, default: () => false }),
  finalScore: Annotation<number | null>({ reducer: strictDefined, default: () => null }),
  gpuVramTotalBytes: Annotation<number>({ reducer: lastWrite, default: () => 0 }),
  parentJobId: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  parentAssetId: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  refineInstruction: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  refineMode: Annotation<boolean>({ reducer: strictDefined, default: () => false }),
  parentJob: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  parentAsset: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  parentSpec: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  refineDiff: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  errorStage: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  errorCode: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  errorMessage: Annotation<string | null>({ reducer: lastWrite, default: () => null })
});
