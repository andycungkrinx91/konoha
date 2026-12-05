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

  const specs: Array<[string, string[]]> = [
    ['doctor_3d', ['check3DToolchain', 'record3DChecks', 'get3DStatus']],
    ['mcp/structured_judgment', ['judgeRoute', 'judgeDrift', 'clearJudgmentCache', 'SJ_AMBIGUITY_MARGIN']],
    ['mcp/three_asset/db_3d_quality_ladder', ['QUALITY_LADDER_MIGRATION_ID', 'applyQualityLadderMigration']],
    ['mcp/three_asset/db_3d_schema', ['MIGRATION_ID', 'runGate1PreCheckAudit', 'verifyAndApplyCanonicalSchema', 'applyQualityLadderMigration', 'createJobRecord', 'promoteAssetTransaction']],
    ['mcp/three_asset/db_3d_promotion', ['executePromotion']],
    ['mcp/three_asset/storage_manager', ['getOutputRoot', 'initJobDirectories', 'promoteStagingToAsset', 'resolveSafeAssetDownloadPath', 'recoverOrphanedJobs']],
    ['mcp/three_asset/model_router_chat', ['sendChatMessage']],
    ['mcp/three_asset/model_router', ['resolveStageModels', 'resolve9RouterBaseUrl', 'normalizeModelId', 'resolveInherited3DModel', 'resolveChatTargets', 'sendChatMessage']],
    ['mcp/three_asset/spec_brief', ['alignSpecToBriefRatio', 'PROMPT_CACHE_KEY', 'generateObjectBrief', 'critiqueRender']],
    ['mcp/three_asset/vision_spec_helpers', ['structuralJsonToSpec', 'normalizeSpecNodeMaterials', 'specFromBriefComponents']],
    ['mcp/three_asset/vision_spec', ['DSL_SYSTEM_PROMPT', 'parseDslOrJson', 'generateSceneSpecFromImage', 'generateSceneSpecFromPrompt', 'enrichSynthesizedSpec']],
    ['mcp/three_asset/index', ['resolveOutputDirectory', 'generate3DAsset', 'getThree']],
    ['workflow/yamanaka/asset_reference_stage', ['validateAssetReference', 'nodeAssetReferences']],
    ['workflow/yamanaka/image_search_stage', ['nodeImageSearch', 'buildImageQueries', 'normalizeSources', 'formatReferenceContext']],
    ['workflow/yamanaka/brief_stage', ['nodeObjectBrief']],
    ['workflow/yamanaka/inspect_stage', ['deriveCodeScore', 'nodeInspect', 'nodeFix', 'routeInspection']],
    ['workflow/yamanaka/refine_stage', ['REFINE_SOURCE_MODE', 'nodeRefineRequest', 'resolveParentSpec', 'applyRefineIntent', 'compareSpecStructure']],
    ['workflow/yamanaka/synthesize_stage', ['nodeSynthesizeDsl']],
    ['workflow/yamanaka/graph_nodes', ['nodeInit', 'applyProfileWithoutPadding', 'loadRefineParentRows']],
    ['workflow/yamanaka/graph', ['buildYamanaka3DGraph', 'runYamanaka3DGraph', 'nodeValidatePre', 'nodeValidatePost', 'nodeRepair']],
    ['workflow/yamanaka/workflows', ['dispatchYamanakaWorkflow', 'runYamanaka3DGraph']]
  ];

  for (const [modRel, expectedKeys] of specs) {
    assert.ok(fs.existsSync(path.join(ROOT, 'src', `${modRel}.ts`)), `missing src/${modRel}.ts`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', `${modRel}.js`)), false, `unexpected shim src/${modRel}.js`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'dist', `${modRel}.js`)), false, `unexpected flat dist/${modRel}.js`);
    const compiledPath = path.join(ROOT, 'dist', 'src', `${modRel}.js`);
    assert.ok(fs.existsSync(compiledPath), `missing ${compiledPath}`);
    const distMod = require(compiledPath);
    for (const key of expectedKeys) {
      assert.ok(distMod[key] !== undefined, `missing export dist/src/${modRel}.${key}`);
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
