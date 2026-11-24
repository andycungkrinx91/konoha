'use strict';

/**
 * Shared shapes for the `bin/` CLI commands.
 *
 * Several command groups pass the same three things around: a subagent record, a
 * doctor context (the recorder every check writes into), and a caught error that
 * must become a message. They were untyped duck-typed objects in the JavaScript
 * sources, so each consumer re-derived the shape; declared once here, a shape
 * change is one edit instead of a hunt.
 */

/** One subagent as `agent_manager` loads it for the CLI. */
interface AgentRecord {
  name: string;
  title?: string;
  icon?: string;
  purpose?: string;
  instructions?: string;
  skills?: string[];
  delegationKeywords?: string[];
  models?: Record<string, unknown>;
  [key: string]: unknown;
}

/** The recorder injected into every doctor check. */
interface DoctorContext {
  record: (component: string, status: string, details: string) => void;
  incrementRepairs: () => void;
  markError: () => void;
}

/** One row of a doctor report. */
interface DoctorResultRow {
  component: string;
  status: string;
  details: string;
}

/** Options the client-configuration checks receive. */
interface ClientCheckOptions {
  home?: string;
  force?: boolean;
  silent?: boolean;
  [key: string]: unknown;
}

/** Message of a thrown value, for logging. Never throws on a non-Error. */
function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export type { AgentRecord, DoctorContext, DoctorResultRow, ClientCheckOptions };
export { messageOf };