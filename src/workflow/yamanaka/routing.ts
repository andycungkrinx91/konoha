/**
 * Pure LangGraph edge resolvers for the Yamanaka 3D graph.
 * Extracted from graph.js to keep that module inside the 700-line ceiling.
 * State in, node name out — no I/O, no mutation.
 */

export const MAX_YAMANAKA_REPAIR_ATTEMPTS = 3;

export interface YamanakaState {
  refineMode?: boolean;
  errorCode?: string | null;
  scoreSpecPre?: { passed?: boolean };
  scoreSpecPost?: { passed?: boolean };
  repairAttempts?: number;
  postRepairAttempts?: number;
  pendingPatch?: unknown[] | null;
  [key: string]: unknown;
}

/** Refine forks skip object_brief + synthesize_dsl: the edited parent spec is already built. */
export function routeAfterInit(state: YamanakaState): string {
  return state.refineMode ? 'refine_request' : 'chunin_search';
}

export function routeAfterRefine(state: YamanakaState): string {
  return state.errorCode ? 'settle_refine_failure' : 'validate_pre';
}

export function routePreValidation(state: YamanakaState): string {
  if (state.scoreSpecPre?.passed) return 'build_base';
  if ((state.repairAttempts || 0) < MAX_YAMANAKA_REPAIR_ATTEMPTS) return 'repair';
  return 'build_base';
}

export function routeAfterFix(state: YamanakaState): string {
  if (Array.isArray(state.pendingPatch) && state.pendingPatch.length > 0) {
    return 'rebuild';
  }
  return 'validate';
}

export function routePostValidation(state: YamanakaState): string {
  if (state.scoreSpecPost?.passed) return 'promote';
  // Post-gate repairs carry their own budget: sharing the pre-gate counter meant three
  // DSL repairs left nothing for a mesh that only failed after refinement.
  if ((state.postRepairAttempts || 0) < MAX_YAMANAKA_REPAIR_ATTEMPTS) return 'repair';
  return 'promote';
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
