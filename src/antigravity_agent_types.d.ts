/**
 * Shared Antigravity agent shape.
 *
 * `upstream-node_agents.ts` and `upstream-node_manager.ts` both end with `export =`,
 * so neither can carry named exports. An interface declared locally and used by
 * the values they export leaks as a private name (TS4082). Keeping it in a
 * declaration-only module lets both import it by name.
 */
export interface AntigravityAgentDef {
  name: string;
  description?: string;
  instructions?: string;
  constraints?: string;
  skills?: string[];
  model?: string;
}
