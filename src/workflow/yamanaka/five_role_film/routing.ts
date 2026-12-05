/**
 * Pure LangGraph conditional edge resolvers for Yamanaka five-role film orchestration.
 * Zero I/O, zero MCP imports (pure workflow domain).
 */

export const MAX_VIDEO_REMEDIATION_ATTEMPTS = 2;

export interface FiveRoleFilmRoutingState {
  errorClass?: string | null;
  skipImagePrep?: boolean;
  qaPassed?: boolean;
  remediationAttempts?: number;
  affectedStage?: string | null;
}

export function routeAfterVideoIntake(state: FiveRoleFilmRoutingState): string | string[] {
  if (state.errorClass === 'invalid_input') return 'yamanaka_fail';
  if (state.skipImagePrep) return ['inoichi_story_plan'];
  return ['inoichi_story_plan', 'ino_image_prep'];
}

export function routeAfterVideoCoord(state: FiveRoleFilmRoutingState): string {
  return state.errorClass ? 'yamanaka_fail' : 'sai_audio_master';
}

export function routeAfterInojinReview(state: FiveRoleFilmRoutingState): string {
  if (state.qaPassed) return 'yamanaka_delivery';
  if ((state.remediationAttempts || 0) < MAX_VIDEO_REMEDIATION_ATTEMPTS) {
    return 'targeted_remediation';
  }
  return 'yamanaka_fail';
}

export function routeAfterVideoRemediation(state: FiveRoleFilmRoutingState): string {
  const stage = state.affectedStage;
  if (stage === 'audio' || stage === 'subtitle') return 'sai_audio_master';
  if (stage === 'choreography') return 'inoichi_story_plan';
  return 'sai_visual_render';
}
