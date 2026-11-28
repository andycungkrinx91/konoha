#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Contract verification for Core TypeScript Migration Batch 21 modules:
 * structured_judgment, doctor_3d, three_asset/{db_3d_schema,db_3d_promotion,
 * storage_manager,model_router,spec_brief,vision_spec,index}, and
 * workflow/yamanaka/{image_search_stage,brief_stage,inspect_stage,refine_stage,
 * synthesize_stage,graph,workflows}.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function run() {
  console.log('Running test_core_ts_batch21...');

  const pairs = [
    ['src/doctor_3d', 'dist/doctor_3d', ['check3DToolchain', 'record3DChecks', 'get3DStatus']],
    ['src/mcp/structured_judgment', 'dist/mcp/structured_judgment', ['judgeRoute', 'judgeDrift', 'clearJudgmentCache', 'SJ_AMBIGUITY_MARGIN']],
    ['src/mcp/three_asset/db_3d_quality_ladder', 'dist/mcp/three_asset/db_3d_quality_ladder', ['QUALITY_LADDER_MIGRATION_ID', 'applyQualityLadderMigration']],
    ['src/mcp/three_asset/db_3d_schema', 'dist/mcp/three_asset/db_3d_schema', ['MIGRATION_ID', 'runGate1PreCheckAudit', 'verifyAndApplyCanonicalSchema', 'applyQualityLadderMigration', 'createJobRecord', 'promoteAssetTransaction']],
    ['src/mcp/three_asset/db_3d_promotion', 'dist/mcp/three_asset/db_3d_promotion', ['executePromotion']],
    ['src/mcp/three_asset/storage_manager', 'dist/mcp/three_asset/storage_manager', ['getOutputRoot', 'initJobDirectories', 'promoteStagingToAsset', 'resolveSafeAssetDownloadPath', 'recoverOrphanedJobs']],
    ['src/mcp/three_asset/model_router_chat', 'dist/mcp/three_asset/model_router_chat', ['sendChatMessage']],
    ['src/mcp/three_asset/model_router', 'dist/mcp/three_asset/model_router', ['resolveStageModels', 'resolve9RouterBaseUrl', 'normalizeModelId', 'resolveInherited3DModel', 'resolveChatTargets', 'sendChatMessage']],
    ['src/mcp/three_asset/spec_brief', 'dist/mcp/three_asset/spec_brief', ['alignSpecToBriefRatio', 'PROMPT_CACHE_KEY', 'generateObjectBrief', 'critiqueRender']],
    ['src/mcp/three_asset/vision_spec_helpers', 'dist/mcp/three_asset/vision_spec_helpers', ['structuralJsonToSpec', 'normalizeSpecNodeMaterials', 'specFromBriefComponents']],
    ['src/mcp/three_asset/vision_spec', 'dist/mcp/three_asset/vision_spec', ['DSL_SYSTEM_PROMPT', 'parseDslOrJson', 'generateSceneSpecFromImage', 'generateSceneSpecFromPrompt', 'enrichSynthesizedSpec']],
    ['src/mcp/three_asset/index', 'dist/mcp/three_asset/index', ['resolveOutputDirectory', 'generate3DAsset', 'getThree']],
    ['src/workflow/yamanaka/asset_reference_stage', 'dist/workflow/yamanaka/asset_reference_stage', ['validateAssetReference', 'nodeAssetReferences']],
    ['src/workflow/yamanaka/image_search_stage', 'dist/workflow/yamanaka/image_search_stage', ['nodeImageSearch', 'buildImageQueries', 'normalizeSources', 'formatReferenceContext']],
    ['src/workflow/yamanaka/brief_stage', 'dist/workflow/yamanaka/brief_stage', ['nodeObjectBrief']],
    ['src/workflow/yamanaka/inspect_stage', 'dist/workflow/yamanaka/inspect_stage', ['deriveCodeScore', 'nodeInspect', 'nodeFix', 'routeInspection']],
    ['src/workflow/yamanaka/refine_stage', 'dist/workflow/yamanaka/refine_stage', ['REFINE_SOURCE_MODE', 'nodeRefineRequest', 'resolveParentSpec', 'applyRefineIntent', 'compareSpecStructure']],
    ['src/workflow/yamanaka/synthesize_stage', 'dist/workflow/yamanaka/synthesize_stage', ['nodeSynthesizeDsl']],
    ['src/workflow/yamanaka/graph_nodes', 'dist/workflow/yamanaka/graph_nodes', ['nodeInit', 'applyProfileWithoutPadding', 'loadRefineParentRows']],
    ['src/workflow/yamanaka/graph', 'dist/workflow/yamanaka/graph', ['buildYamanaka3DGraph', 'runYamanaka3DGraph', 'nodeValidatePre', 'nodeValidatePost', 'nodeRepair']],
    ['src/workflow/yamanaka/workflows', 'dist/workflow/yamanaka/workflows', ['dispatchYamanakaWorkflow', 'runYamanaka3DGraph']]
  ];

  for (const [srcRel, distRel, expectedKeys] of pairs) {
    assert.ok(fs.existsSync(path.join(ROOT, `${srcRel}.ts`)), `missing ${srcRel}.ts`);
    assert.ok(fs.existsSync(path.join(ROOT, `${distRel}.js`)), `missing ${distRel}.js`);
    const shimMod = require(path.join(ROOT, srcRel));
    const distMod = require(path.join(ROOT, distRel));
    for (const key of expectedKeys) {
      assert.strictEqual(shimMod[key], distMod[key], `parity mismatch for ${srcRel}.${key}`);
      assert.ok(shimMod[key] !== undefined, `missing export ${srcRel}.${key}`);
    }
  }

  const visionSpec = require('../dist/src/mcp/three_asset/vision_spec');
  assert.ok(visionSpec.DSL_SYSTEM_PROMPT.includes('KONOHA 3D DSL'), 'DSL skill markdown must be loaded into prompt');

  const imageStage = require('../dist/src/workflow/yamanaka/image_search_stage');
  assert.deepStrictEqual(imageStage.buildImageQueries({ prompt: 'ceramic teapot' }), [
    'ceramic teapot reference images 2d',
    'ceramic teapot concept art reference'
  ]);

  const sj = require('../dist/src/mcp/structured_judgment');
  assert.strictEqual(typeof sj.clearJudgmentCache, 'function');

  console.log('✓ All test_core_ts_batch21 checks passed cleanly!');
}

run();
