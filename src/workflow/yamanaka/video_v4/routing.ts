/**
 * Pure LangGraph conditional edge resolvers for Yamanaka v4 video orchestration.
 * Supports story_spec validation routing and per-shot selective remediation.
 */

export const MAX_V4_REMEDIATION_ATTEMPTS = 2;

export interface VideoV4RoutingState {
  errorClass?: string | null;
  skipImagePrep?: boolean;
  qaPassed?: boolean;
  remediationAttempts?: number;
  affectedStage?: string | null;
}

export function routeV4AfterIntake(state: VideoV4RoutingState): string {
  if (state.errorClass === 'invalid_input') return 'yamanaka_fail';
  return 'chunin_reference_search';
}

export function routeV4AfterChunin(state: VideoV4RoutingState): string | string[] {
  if (state.errorClass) return 'yamanaka_fail';
  if (state.skipImagePrep) return ['inoichi_story_plan'];
  return ['inoichi_story_plan', 'ino_image_prep'];
}

export function routeV4AfterCoord(state: VideoV4RoutingState): string {
  return state.errorClass ? 'yamanaka_fail' : 'sai_audio_master';
}

export function routeV4AfterInojinReview(state: VideoV4RoutingState): string {
  if (state.qaPassed) return 'yamanaka_delivery';
  if ((state.remediationAttempts || 0) < MAX_V4_REMEDIATION_ATTEMPTS) {
    return 'targeted_remediation';
  }
  return 'yamanaka_fail';
}

export function routeV4AfterRemediation(state: VideoV4RoutingState): string {
  const stage = state.affectedStage;
  if (stage === 'audio' || stage === 'subtitle') return 'sai_audio_master';
  if (stage === 'choreography' || stage === 'story_spec') return 'inoichi_story_plan';
  return 'sai_visual_render';
}
