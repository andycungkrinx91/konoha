
/**
 * bin/commands/migrate.js — Skill Migration, Vector Embedding & Database Re-Indexing.
 */


const { C, log, info, warn, error, success, header } = require("../lib/format");
const { createEmbedProgress, MIGRATION_PHASES } = require("../lib/embed_progress");

const { moveUnusedSkills, detectSkillsDirs, syncTemplateSkills } = require("../lib/runtime");
const { executePreInstallBackup, runTransactionalDatabaseMigration } = require("../lib/install_lifecycle");
const { FIXED_MIGRATE_TIMEOUT_SECONDS, formatOperationTimeoutHandling, isTimeoutError } = require('@konoha/primitives');
const { measureEmbeddingCoverage } = require('./init_migration');
const agentManager = require("../../src/agent_manager");


function cmdMigrateHelp() {
  log(`
${C.cyan}konoha migrate${C.reset} — Re-index skills and rebuild the SQLite FTS5 database

${C.bold}USAGE${C.reset}
  konoha migrate [options]
  konoha embed

${C.bold}OPTIONS${C.reset}
  ${C.cyan}--skills-dir <dir>${C.reset}       Specify a custom directory to scan for skill folders.
  ${C.cyan}--force${C.reset}                  Prune unused/unembedded skills before migration.
  ${C.cyan}--clean${C.reset}                  Clean existing database tables before migrating.
  ${C.cyan}--rebuild-embeddings${C.reset}   Rebuild vector embeddings for all skill chunks.
  ${C.cyan}--skip-embeddings${C.reset}      Skip generating neural embeddings (FTS5 search only).
  ${C.cyan}--time-budget <sec>${C.reset}    Maximum time budget in seconds for embedding backfill.

${C.bold}EXAMPLES${C.reset}
  konoha migrate
  konoha migrate --clean --rebuild-embeddings
  konoha embed  # (implies --rebuild-embeddings)
  konoha migrate --force
  konoha migrate --skills-dir ./my-skills
`);
}

/**
 * Index skills and rebuild the FTS5/vector database.
 *
 * Runs in-process: a spawned child node made every failure an opaque status
 * code, doubled peak memory, and needed a timeout budget the caller could not
 * actually enforce from the inside.
 */
interface MigrationOptions {
  skillsDir?: string | null;
  skillsDirs?: string[];
  clean?: boolean;
  rebuildEmbeddings?: boolean;
  skipEmbeddings?: boolean;
  skillsOnly?: boolean;
  timeBudgetSeconds?: number;
  onProgress?: (event: unknown) => void | null;
  logSink?: ((line: string) => void) | null;
}

async function runInProcessMigration(options: MigrationOptions = {}) {
  const migrate = require('../../src/migrate');
  return migrate.runMigration({
    skillsDir: options.skillsDir || null,
    skillsDirs: options.skillsDirs || [],
    clean: options.clean || false,
    rebuildEmbeddings: options.rebuildEmbeddings || false,
    skipEmbeddings: options.skipEmbeddings || false,
    skillsOnly: options.skillsOnly || false,
    timeBudgetSeconds: options.timeBudgetSeconds,
    onProgress: options.onProgress,
    logSink: options.logSink
  });
}

/** Message of a thrown value, for logging. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Keep the historical behaviour: if a full run fails, retry without embeddings
 * so the skills are at least searchable through FTS5.
 */
async function runMigrationWithFallback(options: MigrationOptions = {}) {
  const first = await runInProcessMigration(options);
  if (first && (first.ok !== false || first.code === 'SQLITE_NOTADB')) return first;
  return runInProcessMigration({
    skillsDir: options.skillsDir || null,
    skillsDirs: options.skillsDirs,
    clean: options.clean || false,
    skipEmbeddings: true,
    skillsOnly: true,
    logSink: options.logSink
  });
}

interface MigrationFlags {
  hasRebuildEmbeddings: boolean;
  hasSkipEmbeddings: boolean;
  hasSkillsOnly?: boolean;
  timeBudgetSeconds?: number;
}
interface MigrationProgress {
  onProgress?: (event: unknown) => void;
  detail?: (line: string) => void;
  [key: string]: unknown;
}

function parseTimeBudgetArg(args: string[]): number | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--time-budget' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } else if (arg.startsWith('--time-budget=')) {
      const parsed = Number(arg.slice('--time-budget='.length));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return undefined;
}

const PIPELINE_CACHE_KEY_RE = /(?:^|[/\\])(?:vector_pipeline|kernel[/\\](?:dist|src)[/\\]index)\.(?:js|ts)$/;

async function disposePipelinesBestEffort(): Promise<void> {
  const seen = new Set<(timeoutMs?: number) => Promise<void>>();
  const keys = Object.keys(require.cache).filter((k) => PIPELINE_CACHE_KEY_RE.test(k));
  try {
    const resolved = require.resolve('@konoha/kernel');
    if (require.cache[resolved] && !keys.includes(resolved)) keys.push(resolved);
  } catch (err) {
    if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[migrate:dispose_resolve_kernel] ${errorMessage(err)}\n`);
  }
  for (const key of keys) {
    try {
      const exp = require.cache[key]?.exports as {
        hasLoadedPipelines?: () => boolean;
        disposePipelines?: (timeoutMs?: number) => Promise<void>;
      } | undefined;
      if (!exp || typeof exp.disposePipelines !== 'function' || seen.has(exp.disposePipelines)) continue;
      seen.add(exp.disposePipelines);
      if (typeof exp.hasLoadedPipelines === 'function' && !exp.hasLoadedPipelines()) continue;
      await exp.disposePipelines(2000);
    } catch (err) {
      if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[migrate:dispose_pipelines] ${errorMessage(err)}\n`);
    }
  }
}

async function runCustomDirMigration(
  customDir: string,
  cleanArgs: string[],
  flags: MigrationFlags,
  progress: MigrationProgress | null
): Promise<Record<string, unknown> | null> {
  try {
    const result = await runMigrationWithFallback({
      skillsDir: customDir,
      clean: cleanArgs.includes('--clean'),
      rebuildEmbeddings: flags.hasRebuildEmbeddings,
      skipEmbeddings: flags.hasSkipEmbeddings,
      skillsOnly: Boolean(flags.hasSkillsOnly),
      timeBudgetSeconds: flags.timeBudgetSeconds,
      onProgress: progress && progress.onProgress ? progress.onProgress : undefined,
      logSink: progress && progress.detail ? progress.detail : undefined
    });
    if (result && result.ok === false) {
      if (result.code === 'SQLITE_NOTADB') return result;
      throw new Error((result.missingRequired || []).join(', ') || result.reason || 'Migration failed');
    }
    success('Migration complete!');
    return result;
  } catch (e) {
    const msg = errorMessage(e);
    warn(`Migration timed out or partially failed: ${msg}`);
    if (isTimeoutError(e)) {
      const cov = measureEmbeddingCoverage();
      warn(formatOperationTimeoutHandling({
        operation: 'migrate',
        timeoutSeconds: flags.timeBudgetSeconds || FIXED_MIGRATE_TIMEOUT_SECONDS,
        pendingSkills: cov?.canonicalPending,
        pendingReferences: cov?.referencePending
      }));
    }
    warn('Run "konoha migrate" again to finish remaining references.');
    return { ok: false, error: msg };
  }
}

async function runAutoDirsMigration(
  skillsDirs: Array<{ path: string }>,
  cleanArgs: string[],
  flags: MigrationFlags,
  progress: MigrationProgress | null
): Promise<Record<string, unknown> | null> {
  try {
    const last = await runMigrationWithFallback({
      skillsDirs: skillsDirs.map((d: { path: string }) => d.path),
      clean: cleanArgs.includes('--clean'),
      rebuildEmbeddings: flags.hasRebuildEmbeddings,
      skipEmbeddings: flags.hasSkipEmbeddings,
      skillsOnly: Boolean(flags.hasSkillsOnly),
      timeBudgetSeconds: flags.timeBudgetSeconds,
      onProgress: progress && progress.onProgress ? progress.onProgress : undefined,
      logSink: progress && progress.detail ? progress.detail : undefined
    });
    if (last && last.ok === false) {
      if (last.code === 'SQLITE_NOTADB') return last;
      throw new Error((last.missingRequired || []).join(', ') || last.reason || 'Migration failed');
    }
    success('Migration complete for all skill directories!');
    return last;
  } catch (e) {
    const msg = errorMessage(e);
    error(`Migration failed: ${msg}`);
    if (isTimeoutError(e)) {
      const cov = measureEmbeddingCoverage();
      warn(formatOperationTimeoutHandling({
        operation: 'migrate',
        timeoutSeconds: flags.timeBudgetSeconds || FIXED_MIGRATE_TIMEOUT_SECONDS,
        pendingSkills: cov?.canonicalPending,
        pendingReferences: cov?.referencePending
      }));
    }
    return { ok: false, error: msg };
  }
}

function syncPostMigrationWorkspaces() {
  try {
    agentManager.regenerateAndDeploy({ force: true, silent: true });
    success('Global rules, skills, and client configurations synchronized.');
  } catch (e) {
    warn(`Auto-synchronization skipped: ${errorMessage(e)}`);
  }
}

async function cmdMigrate(args: string[] = []): Promise<void> {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdMigrateHelp();
    return;
  }
  const isEmbedOnly = args.includes('--embed-only');
  const customDirIdx = args.indexOf('--skills-dir');
  const hasCustomDir = customDirIdx >= 0 && Boolean(args[customDirIdx + 1]);

  if (!isEmbedOnly && !hasCustomDir) {
    syncTemplateSkills();
  }
  header(isEmbedOnly ? '📊 Rebuilding Skill Embeddings' : '📊 Re-running Skills Migration');
  let dbMig: { ok?: boolean; code?: string; dbPath?: string; reason?: string; recoveryHint?: string; recovered?: boolean; recoveryNotice?: string };
  try {
    if (!isEmbedOnly) {
      const backupSummary = executePreInstallBackup({ projectRoot: process.cwd() });
      for (const line of (backupSummary.summaryLines || [])) {
        info(line.trim());
      }
    }
    dbMig = runTransactionalDatabaseMigration();
  } catch (backupErr) {
    const backupMessage = errorMessage(backupErr);
    error(`Pre-migration configuration backup verification failed: ${backupMessage}`);
    process.exit(1);
  }
  if (!dbMig || !dbMig.ok) {
    if (dbMig && dbMig.code === 'SQLITE_NOTADB') {
      error(`Database file is corrupted or not a valid SQLite database: ${dbMig.dbPath || ''}`);
      if (dbMig.reason) error(`  Reason: ${dbMig.reason}`);
      if (dbMig.recoveryHint) warn(dbMig.recoveryHint);
    } else {
      error(`Database migration failed: ${(dbMig && dbMig.reason) || 'unknown database error'}`);
      if (dbMig && dbMig.recoveryHint) warn(dbMig.recoveryHint);
    }
    process.exit(1);
  }
  if (dbMig.recovered && dbMig.recoveryNotice) {
    warn(dbMig.recoveryNotice);
  }

  const startedAt = Date.now();
  const hasForce = args.includes('--force');
  const flags: MigrationFlags = {
    hasRebuildEmbeddings: args.includes('--rebuild-embeddings'),
    hasSkipEmbeddings: args.includes('--skip-embeddings'),
    hasSkillsOnly: args.includes('--skills-only'),
    timeBudgetSeconds: parseTimeBudgetArg(args)
  };
  if (hasForce) {
    info('Pruning unused/unembedded skills to prevent duplicate content...');
    const agents = agentManager.loadAgents();
    const skillsDirs = detectSkillsDirs();
    moveUnusedSkills(skillsDirs, agents);
  }

  const cleanArgs = args.includes('--clean') ? ['--clean'] : [];

  const progress = createEmbedProgress('Embeddings', MIGRATION_PHASES);
  try {
    const run = hasCustomDir
      ? await runCustomDirMigration(args[customDirIdx + 1], cleanArgs, flags, progress)
      : await runAutoDirsMigration(detectSkillsDirs(), cleanArgs, flags, progress);

    const embed = run ? (run.embed as Record<string, unknown> | undefined) : undefined;
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    if (!run || run.ok === false) {
      const reasonText = typeof run?.reason === 'string'
        ? run.reason
        : (typeof run?.error === 'string' ? run.error : 'see the errors above');
      progress.abort(`migration failed: ${reasonText}`);
      if (run && run.code === 'SQLITE_NOTADB' && typeof run.recoveryHint === 'string') {
        warn(run.recoveryHint);
      }
      process.exitCode = 1;
      return;
    } else if (embed && embed.ok === false && embed.failure) {
      // Skills are searchable through FTS5; only vectors are missing. Print the
      // cause and remedies, keep the exit code at 0 so scripts do not treat a
      // failed model download as a broken install.
      progress.fail(embed.failure);
      warn(`Semantic search is unavailable until embeddings are rebuilt: ${C.cyan}konoha doctor --fix${C.reset}`);
    } else if (embed && embed.ok && !embed.skipped) {
      progress.succeed(`${embed.chunksIndexed || 0} chunks embedded (${elapsedSec}s)`);
    } else {
      progress.succeed(embed && embed.skipped ? 'migration complete (embeddings skipped)' : 'migration complete');
    }

    if (run.timedOut || run.deferredSkills || (embed && embed.timedOut)) {
      const cov = measureEmbeddingCoverage();
      warn(formatOperationTimeoutHandling({
        operation: 'migrate',
        timeoutSeconds: flags.timeBudgetSeconds || FIXED_MIGRATE_TIMEOUT_SECONDS,
        deferredSkills: typeof run.deferredSkills === 'number' ? run.deferredSkills : undefined,
        pendingSkills: cov?.canonicalPending,
        pendingReferences: cov?.referencePending,
        committedChunks: embed && typeof embed.chunksIndexed === 'number' ? embed.chunksIndexed : undefined
      }));
    }

    if (!isEmbedOnly) {
      syncPostMigrationWorkspaces();
    }
  } finally {
    await disposePipelinesBestEffort();
  }
}



export { cmdMigrate, cmdMigrateHelp };
