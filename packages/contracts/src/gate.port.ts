/**
 * Human-in-the-loop gate boundary, implemented by `src/mcp/gate_status.js`.
 *
 * Gates are fail-closed: an unrecognised status must normalise to a
 * non-approved value rather than defaulting to approval. The implementation
 * owns that mapping; this contract only fixes the names consumers may rely on.
 */
export interface GatePort {
  normalizeStatus(status: unknown): string;
  toDisplayStatus(status: unknown): string;
  readonly DISPLAY: Readonly<Record<string, string>>;
  readonly RAW_TO_DISPLAY: Readonly<Record<string, string>>;
}
