/**
 * Structural shape of the SQLite connection the kernel hands out.
 *
 * Declared structurally rather than imported from `node:sqlite` so contracts
 * stay free of a runtime dependency, and so an in-memory test double satisfies
 * the same type without a cast.
 */
export interface SqlStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqlConnection {
  prepare(sql: string): SqlStatement;
  exec(sql: string): void;
  close(): void;
}

/**
 * Persistence boundary, implemented by `src/db.js`.
 *
 * Domain modules receive this by injection instead of requiring `../db`
 * directly. That is what lets a domain test run against an in-memory
 * implementation and what removes the last domain-to-infrastructure edge.
 */
export interface DbPort {
  getConnection(): SqlConnection;
  openRawConnection(): SqlConnection;
  hasFts5Support(): boolean;
  sanitizeFts5Query(input: string): string;
  setupSchema(): void;
  ensureSchema(): void;
  backupDatabase(destination?: string): string;
  rebuildAllFts(): void;
  validateCanonicalSchema(): void;
}
