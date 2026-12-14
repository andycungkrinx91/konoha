
import { messageOf } from './cli_types.js';

const fs = require('fs');
const path = require('path');
const { HOME, PROJECT_ROOT, SKILLS_DB_DIR } = require('./paths');
const {
  backupAllDetectedClients,
  verifyBackupIntegrity,
  formatBackupSummaryLines,
  restoreFromBackupSnapshot,
  dbRecovery,
  swallow
} = require('@konoha/kernel');

/** Everything the install lifecycle stages read from the caller. */
interface InstallLifecycleOptions {
  home?: string;
  homeDir?: string;
  projectRoot?: string;
  konohaRoot?: string;
  konohaHome?: string;
  clients?: string[] | null;
  simulateBackupFailure?: boolean;
  onBackupSummary?: (summary: Record<string, unknown>) => void;
  forceUiBuild?: boolean;
  skipUi?: boolean;
  skillsDir?: string | null;
  skipEmbeddings?: boolean;
  timeBudgetSeconds?: number;
  initStep?: (payload: Record<string, unknown>) => unknown;
  installStep?: (payload: Record<string, unknown>) => unknown;
  [key: string]: unknown;
}

function getKonohaRoot(): string {
  return process.env.KONOHA_HOME || SKILLS_DB_DIR || path.join(HOME, '.konoha');
}

function _verifyBackupEntry(entry: {
  existed?: boolean;
  backupPath?: string;
  sourcePath?: string;
} | null): void {
  if (!entry || !entry.existed || !entry.backupPath || !entry.sourcePath) return;
  const check = verifyBackupIntegrity(entry.sourcePath, entry.backupPath);
  if (!check.ok) {
    throw new Error(`Configuration backup integrity check failed for ${entry.sourcePath}: ${check.error}`);
  }
}

function executePreInstallBackup(options: InstallLifecycleOptions = {}) {
  const homeDir = options.home || options.homeDir || process.env.HOME || process.env.USERPROFILE || HOME;
  const projectRoot = options.projectRoot || process.cwd();
  const konohaRoot = options.konohaRoot || options.konohaHome || getKonohaRoot();
  const backupSummary = backupAllDetectedClients({
    home: homeDir,
    homeDir,
    projectRoot,
    konohaRoot,
    clients: options.clients || null,
    simulateBackupFailure: options.simulateBackupFailure
  });

  for (const entry of (backupSummary.backups || [])) {
    _verifyBackupEntry(entry);
  }

  backupSummary.summaryLines = formatBackupSummaryLines(backupSummary);
  if (typeof options.onBackupSummary === 'function') {
    options.onBackupSummary(backupSummary);
  }

  return backupSummary;
}

/**
 * Bring the database to the current schema. `PRAGMA user_version` tracks the
 * schema only; the app version lives in package.json and must never be written
 * here, or a schema bump and a release bump become indistinguishable.
 */
export type TransactionalDbMigrationResult =
  | {
      ok: true;
      schemaVersion: number;
      expectedSchemaVersion: number;
      appVersion: string;
      dbPath: string;
      recovered?: boolean;
      recoveryNotice?: string;
    }
  | {
      ok: false;
      code?: string;
      dbPath: string;
      reason: string;
      recoveryHint?: string;
    };

function runTransactionalDatabaseMigration(options: InstallLifecycleOptions = {}): TransactionalDbMigrationResult {
  const konohaRoot = options.konohaRoot || getKonohaRoot();
  fs.mkdirSync(konohaRoot, { recursive: true });
  const db = require('../../src/db');
  const { CURRENT_SCHEMA_VERSION } = require('@konoha/kernel').dbSchemaFacade;
  const targetDbPath = options.konohaRoot ? path.join(konohaRoot, 'konoha.db') : undefined;
  const resolvedDbPath = path.resolve(targetDbPath || db.DB_PATH);

  const precheck = dbRecovery.recoverOrDiagnoseCorruptDb(resolvedDbPath);
  if (!precheck.ok) {
    return {
      ok: false,
      code: precheck.code,
      dbPath: precheck.dbPath,
      reason: precheck.reason,
      recoveryHint: precheck.recoveryHint
    };
  }
  let recovered = Boolean(precheck.recovered);
  let recoveryNotice = precheck.recoveryNotice;
  if (recovered && recoveryNotice) {
    process.stderr.write(`[konoha db] ${recoveryNotice}\n`);
  }

  const openAndMigrate = (): TransactionalDbMigrationResult => {
    let conn: { prepare: (s: string) => { get: () => { user_version?: number } | undefined }; close: () => void } | null = null;
    try {
      conn = targetDbPath ? db.getDb(targetDbPath) : db.getDb();
      db.setupSchema(conn);
      const versionRow = conn!.prepare('PRAGMA user_version').get();
      const schemaVersion = versionRow ? (versionRow.user_version || 0) : 0;
      return {
        ok: true,
        ...(recovered ? { recovered: true, recoveryNotice } : {}),
        schemaVersion,
        expectedSchemaVersion: CURRENT_SCHEMA_VERSION,
        appVersion: require(path.join(require('@konoha/kernel').resolvePackageRoot(__dirname), 'package.json')).version,
        dbPath: targetDbPath || db.DB_PATH
      };
    } finally {
      try { if (conn) conn.close(); } catch (err) { swallow(err, 'install_lifecycle:openAndMigrate:close'); }
    }
  };

  try {
    return openAndMigrate();
  } catch (err) {
    if (!dbRecovery.isSqliteNotADbError(err)) {
      return { ok: false, dbPath: resolvedDbPath, reason: messageOf(err) };
    }
    const rawMsg = messageOf(err);
    const diag = dbRecovery.recoverOrDiagnoseCorruptDb(resolvedDbPath, rawMsg);
    if (diag.ok && diag.recovered) {
      recovered = true;
      recoveryNotice = diag.recoveryNotice || `Recovered corrupted database from verified backup: ${resolvedDbPath}`;
      process.stderr.write(`[konoha db] ${recoveryNotice}\n`);
      try {
        return openAndMigrate();
      } catch (retryErr) {
        return {
          ok: false,
          code: 'SQLITE_NOTADB',
          dbPath: resolvedDbPath,
          reason: messageOf(retryErr),
          recoveryHint: dbRecovery.buildSqliteNotADbRecoveryHint(resolvedDbPath)
        };
      }
    }
    return {
      ok: false,
      code: 'SQLITE_NOTADB',
      dbPath: resolvedDbPath,
      reason: diag.ok ? rawMsg : diag.reason,
      recoveryHint: diag.ok ? dbRecovery.buildSqliteNotADbRecoveryHint(resolvedDbPath) : diag.recoveryHint
    };
  }
}

async function runEmbedAndMigrationStage(options: InstallLifecycleOptions = {}) {
  const konohaRoot = options.konohaRoot || getKonohaRoot();

  const dbMig = runTransactionalDatabaseMigration({ konohaRoot });
  if (!dbMig.ok) {
    return {
      ok: false,
      stage: 'db_migration',
      ...(dbMig.code ? { code: dbMig.code } : {}),
      ...(dbMig.dbPath ? { dbPath: dbMig.dbPath } : {}),
      reason: dbMig.reason,
      ...(dbMig.recoveryHint ? { recoveryHint: dbMig.recoveryHint } : {})
    };
  }

  const migrate = require('../../src/migrate');
  const skipEmbeddings = Boolean(options.skipEmbeddings || process.env.KONOHA_SKIP_LIFECYCLE_EMBED === '1');

  // Run a second pass without embeddings if the first one fails: on a machine
  // without the embedding model, indexing is still better than no skills at all.
  let result;
  try {
    result = await migrate.runMigration({
      dbPath: dbMig.dbPath,
      skillsDir: options.skillsDir && fs.existsSync(options.skillsDir) ? options.skillsDir : null,
      rebuildEmbeddings: !skipEmbeddings,
      skipEmbeddings,
      timeBudgetSeconds: options.timeBudgetSeconds
    });
  } catch (err) {
    return { ok: false, stage: 'embed', reason: messageOf(err), dbMigration: dbMig };
  }

  if (result && result.ok === false && result.code === 'SQLITE_NOTADB') {
    return {
      ok: false,
      stage: 'db_migration',
      code: result.code,
      dbPath: result.dbPath,
      reason: result.reason,
      recoveryHint: result.recoveryHint,
      dbMigration: dbMig
    };
  }

  if (result && result.ok === false && !skipEmbeddings) {
    try {
      result = await migrate.runMigration({
        dbPath: dbMig.dbPath,
        skillsDir: options.skillsDir && fs.existsSync(options.skillsDir) ? options.skillsDir : null,
        skipEmbeddings: true,
        rebuildEmbeddings: false,
        timeBudgetSeconds: options.timeBudgetSeconds
      });
    } catch (err) {
      return { ok: false, stage: 'embed', reason: messageOf(err), dbMigration: dbMig };
    }
  }

  return {
    ok: Boolean(result && result.ok !== false),
    stage: 'embed',
    indexed: result ? result.indexed : 0,
    deferredSkills: result ? (result.deferredSkills || 0) : 0,
    missingRequired: result ? result.missingRequired : undefined,
    dbMigration: dbMig
  };
}

async function runUiBuildStage(options: InstallLifecycleOptions = {}) {
  const konohaRoot = options.konohaRoot || getKonohaRoot();
  if (options.skipUi || process.env.KONOHA_SKIP_UI_LIFECYCLE === '1') {
    return { ok: true, stage: 'ui_build', skipped: true, konohaRoot };
  }

  try {
    const { cmdUiBuild } = require('./ui_build');
    const installedHandler = path.join(konohaRoot, 'apps', 'web', 'build', 'handler.js');
    const repoHandler = path.join(PROJECT_ROOT, 'apps', 'web', 'build', 'handler.js');

    if (options.forceUiBuild || (!fs.existsSync(installedHandler) && !fs.existsSync(repoHandler))) {
      await cmdUiBuild();
    }

    return { ok: true, stage: 'ui_build', konohaRoot };
  } catch (err) {
    return { ok: false, stage: 'ui_build', reason: messageOf(err), konohaRoot };
  }
}

function _buildStageFailure(opts: Record<string, unknown>): Record<string, unknown> {
  return {
    ok: false,
    failedStage: opts.failedStage,
    stageName: opts.stageName,
    error: messageOf(opts.err),
    backupSummary: opts.backupSummary,
    recoveryHint: opts.recoveryHint,
    stages: opts.stages
  };
}

async function runFullInstallationLifecycle(options: InstallLifecycleOptions = {}) {
  const konohaRoot = options.konohaRoot || getKonohaRoot();
  const stages = [];
  let backupSummary = null;

  try {
    backupSummary = executePreInstallBackup({
      homeDir: options.homeDir,
      projectRoot: options.projectRoot,
      clients: options.clients || null
    });
    stages.push({ stage: 1, name: 'backup_configs', ok: true, count: Object.keys(backupSummary.backups || {}).length });
  } catch (err) {
    return {
      ok: false,
      failedStage: 1,
      stageName: 'backup_configs',
      error: messageOf(err),
      recoveryHint: 'Verify read/write permissions on ~/.konoha/backups/configs/ before retrying.',
      stages
    };
  }

  if (typeof options.installStep === 'function') {
    try {
      await options.installStep({ konohaRoot, backupSummary });
      stages.push({ stage: 2, name: 'install_or_upgrade', ok: true });
    } catch (err) {
      return _buildStageFailure({ failedStage: 2, stageName: 'install_or_upgrade', err, backupSummary, recoveryHint: 'Use restoreFromBackupSnapshot to roll back any partial changes.', stages });
    }
  } else {
    stages.push({ stage: 2, name: 'install_or_upgrade', ok: true, skipped: true });
  }

  if (typeof options.initStep === 'function') {
    try {
      await options.initStep({ konohaRoot, backupSummary });
      stages.push({ stage: 3, name: 'konoha_init', ok: true, konohaRoot });
    } catch (err) {
      return _buildStageFailure({ failedStage: 3, stageName: 'konoha_init', err, backupSummary, recoveryHint: 'Run konoha doctor or restore configuration backups from ~/.konoha/backups/configs/.', stages });
    }
  } else {
    stages.push({ stage: 3, name: 'konoha_init', ok: true, konohaRoot });
  }

  const embedResult = await runEmbedAndMigrationStage({
    konohaRoot,
    skillsDir: options.skillsDir,
    skipEmbeddings: options.skipEmbeddings
  });
  stages.push({ name: 'konoha_embed_and_db_migration', ...embedResult, stage: 4 });
  if (!embedResult.ok) {
    return {
      ok: false,
      failedStage: 4,
      stageName: 'konoha_embed_and_db_migration',
      error: embedResult.reason || 'Embedding/database migration failed',
      backupSummary,
      recoveryHint: 'Run "konoha migrate --skip-embeddings" or "konoha db doctor" to inspect ~/.konoha/konoha.db.',
      stages
    };
  }

  const uiResult = await runUiBuildStage({
    konohaRoot,
    skipUi: options.skipUi,
    forceUiBuild: options.forceUiBuild
  });
  stages.push({ name: 'konoha_ui_build', ...uiResult, stage: 5 });
  if (!uiResult.ok) {
    return {
      ok: false,
      failedStage: 5,
      stageName: 'konoha_ui_build',
      error: uiResult.reason || 'Web UI build failed',
      backupSummary,
      recoveryHint: 'Run "konoha ui build" manually.',
      stages
    };
  }

  return {
    ok: true,
    konohaRoot,
    backupSummary,
    stages,
    rollbackAvailable: typeof restoreFromBackupSnapshot === 'function'
  };
}

export { getKonohaRoot, executePreInstallBackup, runTransactionalDatabaseMigration, runEmbedAndMigrationStage, runUiBuildStage, runFullInstallationLifecycle };
