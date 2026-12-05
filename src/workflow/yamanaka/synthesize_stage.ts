'use strict';

/**
 * Scene-spec synthesis stage of the Yamanaka 3D workflow: routes DSL payloads,
 * reference images and text prompts through the vision/spec pipeline, locks the
 * stage-1 reference analysis, stamps the resolved output size and records token
 * telemetry. Extracted from graph.js to keep the graph module under the 700-line
 * lint ceiling.
 */

import * as fs from 'fs';
import dbMod = require('../../db');
import * as db3dSchema from '../../mcp/three_asset/db_3d_schema';
import * as visionSpec from '../../mcp/three_asset/vision_spec';
import * as imageAnalysis from '../../mcp/three_asset/image_analysis';
import * as archetypePolicy from '../../mcp/three_asset/archetype_policy';
import * as modelRouter from '../../mcp/three_asset/model_router';
import * as dslParser from '../../mcp/three_asset/dsl_parser';
import * as specBrief from '../../mcp/three_asset/spec_brief';

const { getConnection } = dbMod;
const { updateJobStage, record3DLlmRequest } = db3dSchema;
const { generateSceneSpecFromPrompt, generateSceneSpecFromImage, parseDslOrJson } = visionSpec;
const { analyzeReferenceImage } = imageAnalysis;
const { buildTargets } = archetypePolicy;
const { resolveStageModels } = modelRouter;
const { specToDSL } = dslParser;

export interface SynthesizeDslState {
  jobId?: string;
  dslPayload?: unknown;
  imagePath?: string | null;
  stagingDir?: string | null;
  prompt?: string;
  domainArchetype?: string;
  qualityPreset?: string;
  modelUsed?: string | null;
  targetPolycount?: number;
  objectBrief?: specBrief.ObjectBrief | null;
  referenceAnalysis?: Record<string, unknown> | null;
  outputSize?: {
    width?: number;
    height?: number;
    aspect_ratio?: string;
    orientation?: string;
  } | null;
  [key: string]: unknown;
}

export interface SynthesizeDslConfig {
  configurable?: {
    onAction?: (event: Record<string, unknown>) => void;
    [key: string]: unknown;
  };
}

function _unpackSynthesisResult(res: visionSpec.SynthesisResult, fallbackSource: string): {
  spec: visionSpec.SynthesisSpecLike;
  dsl: string | null | undefined;
  modelUsed: string;
  inTok: number;
  outTok: number;
  totalTok: number;
  cost: number;
  tokenSource: string;
} {
  const tok = res.tokens || { input_tokens: 0, output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 };
  return {
    spec: res.spec,
    dsl: res.dsl,
    modelUsed: res.model_used,
    inTok: tok.input_tokens || 0,
    outTok: tok.output_tokens || 0,
    totalTok: tok.total_tokens || 0,
    cost: tok.est_cost_usd || 0.0,
    tokenSource: tok.token_source || fallbackSource
  };
}

async function nodeSynthesizeDsl(state: SynthesizeDslState, config: SynthesizeDslConfig = {}): Promise<Record<string, unknown>> {
  const conn = getConnection();
  const onAction = config.configurable?.onAction || (() => undefined);
  const onSynthesisEvent = (event: string, payload: Record<string, unknown>): void => {
    try {
      onAction({
        event,
        job_id: state.jobId,
        ...payload,
        timestamp: new Date().toISOString()
      });
    } catch { /* intentional best-effort fallback: optional 3D stage; base scene still produced */ }
  };
  let spec: visionSpec.SynthesisSpecLike | null = null;
  let dsl: unknown = null;
  let modelUsed = state.modelUsed || 'inherited';
  let inTok = 0;
  let outTok = 0;
  let totalTok = 0;
  let cost = 0.0;
  let tokenSource = 'tokenizer_estimate';

  if (state.dslPayload) {
    const parsed = parseDslOrJson(state.dslPayload);
    spec = parsed?.spec || null;
    dsl = parsed?.dsl || state.dslPayload;
  } else if (state.imagePath && fs.existsSync(state.imagePath)) {
    const analyzed = state.referenceAnalysis
      ? null
      : await analyzeReferenceImage(state.imagePath, { outputDir: state.stagingDir || undefined });
    const referenceAnalysis: Record<string, unknown> | null =
      state.referenceAnalysis || (analyzed ? { ...analyzed } : null);
    if (referenceAnalysis && !referenceAnalysis.error && state.jobId) {
      updateJobStage(conn, state.jobId, {
        reference_analysis_json: JSON.stringify(referenceAnalysis)
      });
    }
    const res = await generateSceneSpecFromImage({
      image_path: state.imagePath,
      prompt: state.prompt,
      archetype: state.domainArchetype,
      model: state.modelUsed,
      target_polycount: state.targetPolycount || 50000,
      object_brief: state.objectBrief || null,
      reference_analysis: referenceAnalysis && !referenceAnalysis.error ? referenceAnalysis : null,
      onAction: onSynthesisEvent
    });
    if (referenceAnalysis && !referenceAnalysis.error) {
      state = { ...state, referenceAnalysis };
    }
    ({ spec, dsl, modelUsed, inTok, outTok, totalTok, cost, tokenSource } = _unpackSynthesisResult(res, tokenSource));
  } else {
    const res = await generateSceneSpecFromPrompt(state.prompt || 'Futuristic production 3D model', {
      archetype: state.domainArchetype,
      model: state.modelUsed,
      target_polycount: state.targetPolycount || 50000,
      object_brief: state.objectBrief || null,
      onAction: onSynthesisEvent
    });
    ({ spec, dsl, modelUsed, inTok, outTok, totalTok, cost, tokenSource } = _unpackSynthesisResult(res, tokenSource));
  }

  if (totalTok > 0 && state.jobId) {
    record3DLlmRequest(conn, {
      job_id: state.jobId,
      request_kind: state.imagePath ? 'image_vision' : 'dsl_synthesis',
      provider: 'yamanaka_router',
      model: modelUsed,
      input_tokens: inTok,
      output_tokens: outTok,
      total_tokens: totalTok,
      token_source: tokenSource,
      est_cost_usd: cost
    });
  }

  const resolvedArchetype = (spec && spec.archetype) || state.domainArchetype;
  const archetypeTargets = buildTargets(resolvedArchetype, state.qualityPreset, state.objectBrief || null);
  if (spec && state.outputSize) {
    spec.output_size = {
      width: state.outputSize.width,
      height: state.outputSize.height,
      aspect_ratio: state.outputSize.aspect_ratio,
      orientation: state.outputSize.orientation
    };
  }
  const stageModels = resolveStageModels({ routing: modelUsed });

  if (state.jobId) {
    updateJobStage(conn, state.jobId, {
      status: 'parsing_dsl',
      domain_archetype: resolvedArchetype,
      dsl_payload_json: JSON.stringify(spec || {}),
      model_used: modelUsed,
      input_tokens: inTok,
      output_tokens: outTok,
      total_tokens: totalTok,
      est_cost_usd: cost
    });
  }

  return {
    status: 'parsing_dsl',
    domainArchetype: resolvedArchetype,
    archetypeTargets,
    archetypeMode: archetypeTargets.mode,
    stageModels,
    referenceAnalysis: state.referenceAnalysis || null,
    spec,
    dslPayload: dsl || (spec ? specToDSL(spec as Parameters<typeof specToDSL>[0]) : ''),
    modelUsed,
    inputTokens: inTok,
    outputTokens: outTok,
    totalTokens: totalTok,
    estCostUsd: cost
  };
}

export {
  nodeSynthesizeDsl
};
