/**
 * Pure LangGraph conditional edge resolvers for Yamanaka anime story orchestration.
 * Supports story_spec validation routing and per-shot selective remediation.
 */

export const MAX_REMEDIATION_ATTEMPTS = 2;

export interface AnimeStoryRoutingState {
  errorClass?: string | null;
  skipImagePrep?: boolean;
  qaPassed?: boolean;
  remediationAttempts?: number;
  affectedStage?: string | null;
}

export function routeAfterStoryIntake(state: AnimeStoryRoutingState): string {
  if (state.errorClass === 'invalid_input') return 'yamanaka_fail';
  return 'chunin_reference_search';
}

export function routeAfterReferenceSearch(state: AnimeStoryRoutingState): string | string[] {
  if (state.errorClass) return 'yamanaka_fail';
  if (state.skipImagePrep) return ['inoichi_story_plan'];
  return ['inoichi_story_plan', 'ino_image_prep'];
}

export function routeAfterStoryCoord(state: AnimeStoryRoutingState): string {
  return state.errorClass ? 'yamanaka_fail' : 'sai_audio_master';
}

export function routeAfterQualityReview(state: AnimeStoryRoutingState): string {
  if (state.qaPassed) return 'yamanaka_delivery';
  if ((state.remediationAttempts || 0) < MAX_REMEDIATION_ATTEMPTS) {
    return 'targeted_remediation';
  }
  return 'yamanaka_fail';
}

export function routeAfterStoryRemediation(state: AnimeStoryRoutingState): string {
  const stage = state.affectedStage;
  if (stage === 'audio' || stage === 'subtitle') return 'sai_audio_master';
  if (stage === 'choreography' || stage === 'story_spec') return 'inoichi_story_plan';
  return 'sai_visual_render';
}
