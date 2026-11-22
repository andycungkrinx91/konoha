/**
 * Standalone Workflow Dispatcher for Yamanaka (3D Model Generator).
 * Delegates through the canonical LangGraph StateGraph (runYamanaka3DGraph).
 */
const { runYamanaka3DGraph } = require('./graph') as {
  runYamanaka3DGraph: (...args: unknown[]) => unknown;
};

export const dispatchYamanakaWorkflow = runYamanaka3DGraph;

export { runYamanaka3DGraph };
