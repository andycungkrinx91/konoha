'use strict';

/**
 * Object-brief stage of the Yamanaka 3D workflow: locks components, real-world
 * dimensions, proportions and materials BEFORE the scene spec. Image mode derives the
 * brief from the stage-1 analysis instead of a fresh text call. Extracted from graph.js
 * so the graph module keeps room for the refine-fork wiring under the 700-line ceiling.
 */

import * as fs from 'fs';
import dbMod = require('../../db');
import * as db3dSchema from '../../mcp/three_asset/db_3d_schema';
import * as visionSpec from '../../mcp/three_asset/vision_spec';
import * as imageAnalysis from '../../mcp/three_asset/image_analysis';
import * as archetypePolicy from '../../mcp/three_asset/archetype_policy';
import * as imageSearchStage from './image_search_stage';

const { getConnection } = dbMod;
const { updateJobStage } = db3dSchema;
const { generateObjectBrief, buildObjectBriefFromAnalysis } = visionSpec;
const { analyzeReferenceImage } = imageAnalysis;
const { buildTargets } = archetypePolicy;
const { formatReferenceContext } = imageSearchStage;

export interface BriefStageState {
  jobId?: string;
  objectBrief?: unknown;
  domainArchetype?: string;
  qualityPreset?: string;
  dslPayload?: unknown;
  referenceAnalysis?: (Record<string, unknown> & { error?: unknown }) | null;
  imagePath?: string | null;
  stagingDir?: string | null;
  prompt?: string;
  modelUsed?: string | null;
  referenceSources?: imageSearchStage.ReferenceSourceEntry[];
  assetReferenceContext?: string;
  [key: string]: unknown;
}

async function nodeObjectBrief(state: BriefStageState): Promise<Record<string, unknown>> {
  if (state.objectBrief) return {};
  const targets = buildTargets(state.domainArchetype, state.qualityPreset, null);
  const baseReturn = {
    archetypeTargets: targets,
    archetypeMode: targets.mode
  };
  if (state.dslPayload) return baseReturn;

  const conn = getConnection();
  let brief: unknown = null;
  let referenceAnalysis = state.referenceAnalysis || null;
  let tokens = { input_tokens: 0, output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 };
  let briefModel: string | null = null;

  if (state.imagePath && fs.existsSync(state.imagePath)) {
    if (!referenceAnalysis) {
      const analyzed = await analyzeReferenceImage(state.imagePath, {
        outputDir: state.stagingDir || undefined
      });
      referenceAnalysis = { ...analyzed };
      if (referenceAnalysis && !referenceAnalysis.error && state.jobId) {
        updateJobStage(conn, state.jobId, {
          reference_analysis_json: JSON.stringify(referenceAnalysis)
        });
      }
    }
    brief = buildObjectBriefFromAnalysis(referenceAnalysis, state.domainArchetype);
  } else if (state.prompt) {
    const res = await generateObjectBrief(state.prompt, {
      archetype: state.domainArchetype,
      model: state.modelUsed,
      referenceContext: [formatReferenceContext(state.referenceSources), state.assetReferenceContext || '']
        .filter(Boolean)
        .join('\n\n')
    });
    brief = res.brief || null;
    tokens = res.tokens || tokens;
    briefModel = res.model_used || null;
  }

  const resolvedTargets = buildTargets(
    state.domainArchetype,
    state.qualityPreset,
    brief && typeof brief === 'object' ? (brief as Record<string, unknown>) : null
  );
  if (brief && state.jobId) {
    updateJobStage(conn, state.jobId, { object_brief_json: JSON.stringify(brief) });
  }
  return {
    objectBrief: brief,
    referenceAnalysis: referenceAnalysis && !referenceAnalysis.error ? referenceAnalysis : state.referenceAnalysis,
    archetypeTargets: resolvedTargets,
    archetypeMode: resolvedTargets.mode,
    modelUsed: briefModel || state.modelUsed,
    inputTokens: tokens.input_tokens || 0,
    outputTokens: tokens.output_tokens || 0,
    totalTokens: tokens.total_tokens || 0,
    estCostUsd: tokens.est_cost_usd || 0.0
  };
}

export {
  nodeObjectBrief
};
