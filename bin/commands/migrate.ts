
/**
 * bin/commands/migrate.js — Skill Migration, Vector Embedding & Database Re-Indexing.
 */


const { C, log, info, warn, error, success, header } = require("../lib/format");
const { createEmbedProgress, MIGRATION_PHASES } = require("../lib/embed_progress");

const { moveUnusedSkills, detectSkillsDirs, syncTemplateSkills } = require("../lib/runtime");
const { executePreInstallBackup, runTransactionalDatabaseMigration } = require("../lib/install_lifecycle");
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
  if (first && first.ok !== false) return first;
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
}
interface MigrationProgress {
  onProgress?: (event: unknown) => void;
  detail?: (line: string) => void;
  [key: string]: unknown;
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
      onProgress: progress && progress.onProgress ? progress.onProgress : undefined,
      logSink: progress && progress.detail ? progress.detail : undefined
    });
    if (result && result.ok === false) {
      throw new Error((result.missingRequired || []).join(', ') || result.reason || 'Migration failed');
    }
    success('Migration complete!');
    return result;
  } catch (e) {
    const msg = errorMessage(e);
    warn(`Migration timed out or partially failed: ${msg}`);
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
      onProgress: progress && progress.onProgress ? progress.onProgress : undefined,
      logSink: progress && progress.detail ? progress.detail : undefined
    });
    if (last && last.ok === false) {
      throw new Error((last.missingRequired || []).join(', ') || last.reason || 'Migration failed');
    }
    success('Migration complete for all skill directories!');
    return last;
  } catch (e) {
    const msg = errorMessage(e);
    error(`Migration failed: ${msg}`);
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
  syncTemplateSkills();
  header('📊 Re-running Skills Migration');
  try {
    const backupSummary = executePreInstallBackup({ projectRoot: process.cwd() });
    for (const line of (backupSummary.summaryLines || [])) {
      info(line.trim());
    }
    runTransactionalDatabaseMigration();
  } catch (backupErr) {
    const backupMessage = errorMessage(backupErr);
    error(`Pre-migration configuration backup verification failed: ${backupMessage}`);
    process.exit(1);
  }

  const hasForce = args.includes('--force');
  const flags = {
    hasRebuildEmbeddings: args.includes('--rebuild-embeddings'),
    hasSkipEmbeddings: args.includes('--skip-embeddings')
  };
  if (hasForce) {
    info('Pruning unused/unembedded skills to prevent duplicate content...');
    const agents = agentManager.loadAgents();
    const skillsDirs = detectSkillsDirs();
    moveUnusedSkills(skillsDirs, agents);
  }

  const cleanArgs = args.includes('--clean') ? ['--clean'] : [];
  const customDirIdx = args.indexOf('--skills-dir');

  const progress = createEmbedProgress('Embeddings', MIGRATION_PHASES);
  const run = customDirIdx >= 0 && args[customDirIdx + 1]
    ? await runCustomDirMigration(args[customDirIdx + 1], cleanArgs, flags, progress)
    : await runAutoDirsMigration(detectSkillsDirs(), cleanArgs, flags, progress);

  const embed = run ? (run.embed as Record<string, unknown> | undefined) : undefined;
  if (!run || run.ok === false) {
    progress.abort(`migration failed: ${typeof run?.error === 'string' ? run.error : 'see the errors above'}`);
    process.exitCode = 1;
    return;
  } else if (embed && embed.ok === false && embed.failure) {
    // Skills are searchable through FTS5; only vectors are missing. Print the
    // cause and remedies, keep the exit code at 0 so scripts do not treat a
    // failed model download as a broken install.
    progress.fail(embed.failure);
    warn(`Semantic search is unavailable until embeddings are rebuilt: ${C.cyan}konoha doctor --fix${C.reset}`);
  } else if (embed && embed.ok && !embed.skipped) {
    progress.succeed(`${embed.chunksIndexed || 0} chunks embedded`);
  } else {
    progress.succeed(embed && embed.skipped ? 'migration complete (embeddings skipped)' : 'migration complete');
  }

  syncPostMigrationWorkspaces();
}



export { cmdMigrate, cmdMigrateHelp };
