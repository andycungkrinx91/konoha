'use strict';

/**
 * Refine-fork stage of the Yamanaka 3D workflow.
 *
 * A refine run forks a brand-new job + asset from an existing parent asset. This node loads the
 * parent job row, CLONES the parent's own scene spec and patches only the targeted node(s) with
 * the user edit prompt, then seeds `spec`/`dslPayload` so the run joins the graph AFTER
 * object_brief and synthesize_dsl: the edited spec is the geometry input that validate_pre
 * scores and build_base meshes.
 */

import * as visionSpec from '../../mcp/three_asset/vision_spec';
import * as refineDsl from '../../mcp/three_asset/refine_dsl';

const { parseDslOrJson } = visionSpec;
const { parseRefineIntent, applyIntentToSpec, compileRefineIntentToDsl } = refineDsl;

const REFINE_SOURCE_MODE = 'dsl_direct';

export interface RefineParentJob {
  job_id?: string;
  dsl_payload_json?: unknown;
  input_image_rel_path?: string | null;
  input_image_sha256?: string | null;
  [key: string]: unknown;
}

export interface RefineParentAsset {
  asset_id?: string;
  job_id?: string;
  asset_status?: string;
  spec_json?: unknown;
  [key: string]: unknown;
}

export interface RefineStageState {
  parentJob?: RefineParentJob | null;
  parentAsset?: RefineParentAsset | null;
  parentAssetId?: string | null;
  refineInstruction?: string | null;
  domainArchetype?: string;
  [key: string]: unknown;
}

function _normalizeSpecCandidate(candidate: unknown): refineDsl.RefineSceneSpec | null {
  if (!candidate) return null;
  if (typeof candidate === 'string') {
    const parsed = parseDslOrJson(candidate);
    const spec = parsed && parsed.spec;
    return spec && Array.isArray(spec.nodes) && spec.nodes.length > 0 ? (spec as refineDsl.RefineSceneSpec) : null;
  }
  if (typeof candidate === 'object') {
    const obj = candidate as refineDsl.RefineSceneSpec;
    if (Array.isArray(obj.nodes) && obj.nodes.length > 0) return obj;
  }
  return null;
}

/** Resolves the parent's persisted scene spec from job DSL payload or asset model metadata */
function resolveParentSpec(
  parentJob: RefineParentJob | null | undefined,
  parentAsset: RefineParentAsset | null | undefined = null
): { spec: refineDsl.RefineSceneSpec | null; origin: string | null } {
  const fromJob = _normalizeSpecCandidate(parentJob && parentJob.dsl_payload_json);
  if (fromJob) return { spec: fromJob, origin: 'parent_job.dsl_payload_json' };
  const fromAsset = _normalizeSpecCandidate(parentAsset && parentAsset.spec_json);
  if (fromAsset) return { spec: fromAsset, origin: 'parent_asset.spec_json' };
  return { spec: null, origin: null };
}

function validateRefineParent(
  parentJob: RefineParentJob | null | undefined,
  parentAsset: RefineParentAsset | null | undefined,
  assetId: string
): { error_code: string; error: string } | null {
  if (!parentAsset) {
    return { error_code: 'PARENT_ASSET_NOT_FOUND', error: `Asset '${assetId}' not found` };
  }
  if (parentAsset.asset_status !== 'ready') {
    return {
      error_code: 'PARENT_ASSET_NOT_REFINABLE',
      error: `Asset '${assetId}' is '${parentAsset.asset_status}' and cannot be refined`
    };
  }
  if (!parentJob) {
    return {
      error_code: 'PARENT_JOB_MISSING',
      error: `Parent job '${parentAsset.job_id}' for asset '${assetId}' no longer exists`
    };
  }
  return null;
}

/** Compiles the instruction into an edited spec by cloning the parent and patching targeted nodes */
function applyRefineIntent(
  instruction: string,
  parentSpec: refineDsl.RefineSceneSpec
):
  | { error_code: string; error: string; intent?: undefined; spec?: undefined; dsl?: undefined }
  | { intent: refineDsl.ParsedRefineIntent; spec: refineDsl.RefineSceneSpec; dsl: string; error_code?: undefined } {
  const intent = parseRefineIntent(instruction, parentSpec);
  if ('error_code' in intent && intent.error_code) {
    return { error_code: intent.error_code, error: intent.error || intent.error_code };
  }
  const parsedIntent = intent as refineDsl.ParsedRefineIntent;
  const spec = applyIntentToSpec(parsedIntent, parentSpec);
  const dsl = compileRefineIntentToDsl(parsedIntent, spec);
  return { intent: parsedIntent, spec, dsl };
}

function _canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(_canonical);
  if (value && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) out[key] = _canonical(src[key]);
    return out;
  }
  return value;
}

function _stableFingerprint(value: unknown): string {
  return JSON.stringify(_canonical(value));
}

/** Structural comparison of the parent spec and the patched clone */
function compareSpecStructure(
  parentSpec: refineDsl.RefineSceneSpec | null | undefined,
  refinedSpec: refineDsl.RefineSceneSpec | null | undefined
): { identical: boolean; changed: string[] } {
  const parentNodes = (parentSpec && parentSpec.nodes) || [];
  const refinedNodes = (refinedSpec && refinedSpec.nodes) || [];
  const changed: string[] = [];
  for (const node of refinedNodes) {
    const before = parentNodes.find((n) => n && n.name === node.name);
    if (!before || _stableFingerprint(before) !== _stableFingerprint(node)) changed.push(String(node.name || ''));
  }
  const identical =
    changed.length === 0 &&
    parentNodes.length === refinedNodes.length &&
    _stableFingerprint(parentSpec && parentSpec.lights) === _stableFingerprint(refinedSpec && refinedSpec.lights);
  return { identical, changed };
}

async function nodeRefineRequest(state: RefineStageState): Promise<Record<string, unknown>> {
  const parentJob = state.parentJob || null;
  const parentAsset = state.parentAsset || null;
  const instruction = String(state.refineInstruction || '').trim();

  const parentError = validateRefineParent(parentJob, parentAsset, String(state.parentAssetId || parentAsset?.asset_id || ''));
  if (parentError) return parentError;
  if (!instruction) {
    return { error_code: 'REFINE_INSTRUCTION_REQUIRED', error: 'A non-empty refine instruction is required' };
  }

  const { spec: parentSpec, origin } = resolveParentSpec(parentJob, parentAsset);
  if (!parentSpec) {
    return {
      error_code: 'PARENT_SPEC_MISSING',
      error: `Parent job '${parentJob?.job_id}' has no persisted scene spec to refine (origin: ${origin || 'none'})`
    };
  }

  const applied = applyRefineIntent(instruction, parentSpec);
  if (applied.error_code) return { error_code: applied.error_code, error: applied.error };
  const { intent, spec, dsl } = applied as { intent: refineDsl.ParsedRefineIntent; spec: refineDsl.RefineSceneSpec; dsl: string };

  const fidelity = compareSpecStructure(parentSpec, spec);
  if (fidelity.identical) {
    return {
      error_code: 'REFINE_NO_OP',
      error: `refine instruction "${instruction.slice(0, 120)}" left every part unchanged`
    };
  }

  return {
    status: 'parsing_dsl',
    spec,
    dslPayload: dsl,
    parentSpec,
    refineDiff: {
      parent_node_count: (parentSpec.nodes || []).length,
      refined_node_count: (spec.nodes || []).length,
      targets: intent.targets,
      changed_nodes: fidelity.changed,
      tokens: intent.tokens,
      scale_factor: intent.scaleFactor,
      source_origin: origin
    },
    parentJobId: parentJob?.job_id,
    domainArchetype: parentSpec.archetype || state.domainArchetype
  };
}

export {
  REFINE_SOURCE_MODE,
  nodeRefineRequest,
  resolveParentSpec,
  validateRefineParent,
  applyRefineIntent,
  compareSpecStructure
};
