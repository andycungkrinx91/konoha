'use strict';

/**
 * Standalone Workflow Dispatcher for Yamanaka (3D Model Generator).
 * Delegates through the canonical LangGraph StateGraph (runYamanaka3DGraph).
 */

import graphMod = require('./graph');

const { runYamanaka3DGraph } = graphMod;
const dispatchYamanakaWorkflow = runYamanaka3DGraph;

export {
  dispatchYamanakaWorkflow,
  runYamanaka3DGraph
};
