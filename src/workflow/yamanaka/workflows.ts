'use strict';

/**
 * Standalone Workflow Dispatcher for Yamanaka (2D/3D Pure-Script Art & Headless Forma 3D Studio).
 * Delegates 3D geometry through the canonical LangGraph StateGraph (runYamanaka3DGraph)
 * and 4-mode pure-script 2D/3D image & video creation through runYamanakaCreativeStudio.
 */

import graphMod = require('./graph');
import creativeStudio = require('./creative_studio');

const { runYamanaka3DGraph } = graphMod;
const {
  runYamanakaCreativeStudio,
  inferCreativeOutputType,
  resolveCreativeArtStyle,
  CREATIVE_ART_STYLES,
  CREATIVE_OUTPUT_TYPES
} = creativeStudio;
const dispatchYamanakaWorkflow = runYamanaka3DGraph;
const dispatchYamanakaCreativeWorkflow = runYamanakaCreativeStudio;

export {
  dispatchYamanakaWorkflow,
  dispatchYamanakaCreativeWorkflow,
  runYamanaka3DGraph,
  runYamanakaCreativeStudio,
  inferCreativeOutputType,
  resolveCreativeArtStyle,
  CREATIVE_ART_STYLES,
  CREATIVE_OUTPUT_TYPES
};
