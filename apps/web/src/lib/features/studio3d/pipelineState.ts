/**
 * Two-stage Yamanaka 3D pipeline UI state reducer:
 * Stage 1: Forma (forma-3d / forma-mcp) watertight geometry + zero-GPU studio preview
 *          (with explicit Three.js + Manifold fallback on error)
 * Stage 2: Headless Forma 3D studio polish & PBR validation over Stage-1 base.glb
 */

export type StageStatus = 'pending' | 'running' | 'done' | 'fallback' | 'failed';
export type GeometryEngineId = 'forma_3d' | 'three_manifold_fallback';

export interface Studio3DPipelineState {
  activeStage: 'idle' | 'synthesis' | 'stage1_forma' | 'stage2_forma' | 'inspect' | 'completed' | 'failed';
  stage1Engine: GeometryEngineId;
  stage1Status: StageStatus;
  stage2Finisher: string;
  stage2Status: StageStatus;
  refineStep: number;
  fallbackReason: string | null;
  narrative: string;
}

export interface Studio3DSsePayload {
  event?: string;
  geometry_engine?: string;
  refinement_backend?: string;
  reason?: string;
  error?: string;
  step_number?: number;
  step_name?: string;
  tool_used?: string;
  elapsed_ms?: number;
  model?: string;
  nodes?: number;
  [key: string]: unknown;
}

export function createInitialPipelineState(): Studio3DPipelineState {
  return {
    activeStage: 'synthesis',
    stage1Engine: 'forma_3d',
    stage1Status: 'pending',
    stage2Finisher: 'forma_3d_headless',
    stage2Status: 'pending',
    refineStep: 0,
    fallbackReason: null,
    narrative: 'Preparing Stage 1 (Forma forma-3d) and Stage 2 (Headless Forma 3D studio finisher)...'
  };
}

export function formatEngineBadge(engine: string | null | undefined): string {
  if (engine === 'three_manifold_fallback') return 'Three.js + Manifold Fallback';
  return 'Forma (forma-3d)';
}

export function formatFinisherBadge(backend: string | null | undefined): string {
  if (!backend || backend === 'forma_3d_headless' || backend === 'live_session') {
    return 'Headless Forma 3D (forma-3d)';
  }
  if (backend === 'forma_3d_three_fallback' || backend === 'deterministic_only' || backend === 'forma_3d_only') {
    return 'Three.js + Manifold Fallback';
  }
  return String(backend);
}

export function reducePipelineEvent(
  prev: Studio3DPipelineState,
  payload: Studio3DSsePayload | null | undefined
): Studio3DPipelineState {
  const ev = String(payload?.event || '');
  if (!ev) return prev;

  if (ev === 'llm_synthesis_attempt' || ev === 'llm_synthesis_progress') {
    return {
      ...prev,
      activeStage: 'synthesis',
      stage1Status: prev.stage1Status === 'pending' ? 'pending' : prev.stage1Status,
      narrative: `Synthesizing 3D scene specification (${payload?.model || 'routed model'})...`
    };
  }

  if (ev === 'llm_synthesis_complete') {
    return {
      ...prev,
      activeStage: 'stage1_forma',
      stage1Status: 'running',
      narrative: `Stage 1 (Forma forma-3d): building watertight GLB & studio preview from ${payload?.nodes || 0} nodes...`
    };
  }

  if (ev === 'forma_stage_fallback') {
    const reason = String(payload?.reason || 'forma-3d unavailable');
    return {
      ...prev,
      activeStage: 'stage1_forma',
      stage1Engine: 'three_manifold_fallback',
      stage1Status: 'fallback',
      fallbackReason: reason,
      narrative: `Stage 1 fallback (Three.js + Manifold): ${reason}`
    };
  }

  if (ev === 'base_mesh_ready') {
    const engine: GeometryEngineId =
      payload?.geometry_engine === 'three_manifold_fallback' ? 'three_manifold_fallback' : 'forma_3d';
    const label = formatEngineBadge(engine);
    return {
      ...prev,
      activeStage: 'stage2_forma',
      stage1Engine: engine,
      stage1Status: engine === 'three_manifold_fallback' ? 'fallback' : 'done',
      stage2Status: 'running',
      narrative: `Stage 1 (${label}) watertight GLB ready -> handing off to Stage 2 Headless Forma 3D finisher...`
    };
  }

  if (ev === 'forma_refine_action') {
    const step = Number(payload?.step_number) || Math.max(1, prev.refineStep + 1);
    const stepName = String(payload?.step_name || payload?.tool_used || `Step ${step}`);
    return {
      ...prev,
      activeStage: 'stage2_forma',
      stage1Status: prev.stage1Status === 'pending' ? 'done' : prev.stage1Status,
      stage2Status: 'running',
      refineStep: step,
      narrative: `Stage 2 (Forma Finisher ${step}/6): ${stepName} (${payload?.elapsed_ms || 0} ms)`
    };
  }

  if (ev === 'inspect') {
    return {
      ...prev,
      activeStage: 'inspect',
      stage1Status: prev.stage1Status === 'pending' ? 'done' : prev.stage1Status,
      stage2Status: prev.stage2Status === 'running' ? 'done' : prev.stage2Status,
      narrative: 'Inspecting Stage-2 polished mesh geometry and silhouette coverage...'
    };
  }

  if (ev === 'job_completed') {
    const engine: GeometryEngineId =
      payload?.geometry_engine === 'three_manifold_fallback'
        ? 'three_manifold_fallback'
        : prev.stage1Engine;
    const finisher = String(payload?.refinement_backend || prev.stage2Finisher || 'forma_3d_headless');
    return {
      ...prev,
      activeStage: 'completed',
      stage1Engine: engine,
      stage1Status: engine === 'three_manifold_fallback' ? 'fallback' : 'done',
      stage2Finisher: finisher,
      stage2Status: finisher === 'deterministic_only' ? 'fallback' : 'done',
      narrative: `Completed: ${formatEngineBadge(engine)} -> ${formatFinisherBadge(finisher)}`
    };
  }

  if (ev === 'job_failed') {
    const errMsg = String(payload?.error || 'Generation halted');
    return {
      ...prev,
      activeStage: 'failed',
      stage1Status: prev.stage1Status === 'running' ? 'failed' : prev.stage1Status,
      stage2Status: prev.stage2Status === 'running' ? 'failed' : prev.stage2Status,
      narrative: errMsg
    };
  }

  return prev;
}
