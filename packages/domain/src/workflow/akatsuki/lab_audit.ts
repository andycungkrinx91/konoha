'use strict';

/**
 * Red-skill audit writer.
 *
 * Appends authorization decisions to `red_skill_audit` in the Akatsuki Lab DB.
 * Auditing is subordinate to the decision: it never throws, never changes a
 * result, and never creates the lab store.
 */

export interface RedSkillAuditEvent {
  skillName?: string;
  agentName?: string | null;
  decision?: 'allowed' | 'denied' | string;
  code?: string | null;
  reason?: string | null;
  surface?: string | null;
  runId?: number | null;
}

export interface AuditRedSkillOptions {
  labConn?: import('./lab_db').LabDbConnection | null;
}

/**
 * Append a red-skill decision to the lab audit trail.
 *
 * A caller-supplied connection is used as-is. Otherwise the lab store is opened
 * in existing-file-only mode, which cannot create it: with no provisioned lab
 * there is simply no row.
 */
function auditRedSkill(event: RedSkillAuditEvent, options?: AuditRedSkillOptions): boolean {
  let labDb: typeof import('./lab_db') | null = null;
  let conn: import('./lab_db').LabDbConnection | null = null;
  let opened = false;
  try {
    labDb = require('./lab_db') as typeof import('./lab_db');
    conn = (options && options.labConn) || null;
    if (!conn) {
      conn = labDb.openLabAuditConnection();
      opened = conn !== null;
    }
    if (!conn) return false;
    return labDb.recordRedSkillAudit(event, conn);
  } catch (_) {
    return false;
  } finally {
    if (opened && labDb && conn) {
      try {
        labDb.closeLabDb(conn);
      } catch (_) { /* best-effort close */ }
    }
  }
}

export { auditRedSkill };
