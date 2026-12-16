
import { messageOf } from '../lib/cli_types.js';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const agentManager = require('../../src/agent_manager');
const cursorManager = require('../../src/cursor_manager');
const mcpClientsManager = require('../../src/mcp_clients_manager');
const opencodeManager = require('../../src/opencode_manager');
const codexManager = require('../../src/codex_manager');
const piManager = require('../../src/pi_manager');
const ompManager = require('../../src/omp_manager');
const antigravityManager = require('../../src/antigravity_manager');
const deployUtils = require('../../src/deploy_utils');
const { installFileTools } = require('../../src/deploy_installer');
const {
  PROJECT_ROOT,
  SKILLS_DB_DIR,
  SERVER_PATH,
  USER_AGENTS_YAML_PATH,
  MIGRATION_TIMEOUT_MS,
  UI_PORT,
  resolvePackagedSkillsDir
} = require('../lib/paths');
const { fileExists, ensureDir, swallow } = require('@konoha/kernel');
const {
  C,
  header,
  log,
  warn,
  error,
  drawLogo,
  getCliVersion
} = require('../lib/format');
const { confirmPrompt, checkPython, startSpinner } = require('../lib/prompt');
const {
  ensureCoreDirectories
} = require('../lib/runtime_mcp');
const {
  hasCompleteDatabaseSchema,
  detectSkillsDirs,
  hasCanonicalGeninSkill
} = require('../lib/runtime_lifecycle');
const {
  installCliRuntime,
  reconcileGlobalCommand,
  resolveEffectiveSourceRoot
} = require('../lib/runtime_install');
const { verifyRuntimeSyncParity } = require('../lib/mirror_prune');
const { migrateLegacyClientConfigPaths } = require('./doctor_clients');
const { purgePackageCaches } = require('../lib/runtime_mcp');
const { probeRuntimeMcpBoot } = require('../lib/runtime_boot_probe');
const { installUv } = require('../lib/extension');
const { parseRequestedClients, setupClientIntegrations } = require('./init_clients');
const { executeInitMigration, renderInitSummary, measureEmbeddingCoverage, verifyRuntimeDeployment } = require('./init_migration');
const { createEmbedProgress, INIT_PHASES } = require('../lib/embed_progress');
const {
  executePreInstallBackup,
  runTransactionalDatabaseMigration
} = require('../lib/install_lifecycle');
const { cmdInitHelp, installCyberPackAfterInit } = require('./init_help');

/** Options `konoha init` passes through the install stages. */
interface InitOptions {
  onProgress?: (step: number, name: string, detail: string) => void;
  python?: string;
  skillsDirs?: Array<{ path?: string }>;
  pkgSkillsDir?: string;
  [key: string]: unknown;
}
/** The client-presence flags the install reports and gates on. */
interface ClientFlags {
  python?: string;
  allowCursor: boolean;
  allowClaudeCode: boolean;
  allowOpenCode: boolean;
  allowCommandCode: boolean;
  allowCodex: boolean;
  allowPi: boolean;
  allowOmp: boolean;
  allowAntigravity: boolean;
  [key: string]: unknown;
}


function recordAutoSetupState(): void {
  const marker = path.join(SKILLS_DB_DIR, '.autosetup-done');
  const statePath = path.join(SKILLS_DB_DIR, '.auto_setup_state.json');
  try {
    ensureDir(path.dirname(marker));
    fs.writeFileSync(marker, `${Date.now()}\n`);
  } catch (err) {
    // Silent best-effort used to hide the one signal that explains a seed gate
    // failing with exit status 0: the marker is a required seed sentinel, so a
    // swallowed write makes CI report an incomplete seed with no cause.
    log(`  ! Could not write ${marker}: ${messageOf(err)}`);
  }
  try {
    let agentsMtime = 0;
    try { agentsMtime = fs.statSync(USER_AGENTS_YAML_PATH).mtimeMs; } catch (err) { swallow(err, 'init:recordAutoSetupState:agentsStat'); }
    fs.writeFileSync(
      statePath,
      JSON.stringify({ version: getCliVersion(), agentsMtime, timestamp: Date.now() }),
      'utf8'
    );
  } catch (err) {
    log(`  ! Could not write ${statePath}: ${messageOf(err)}`);
  }
}

function checkNodeAndToolchains(options: InitOptions): void {
  if (options.onProgress) options.onProgress(1, 'Dependencies', 'Checking Node.js environment...');
  const spinner1 = startSpinner('Checking Node.js environment...');
  const nodeVersion = process.version;
  const majorVersion = parseInt(nodeVersion.slice(1).split('.')[0], 10);
  if (majorVersion < 24) {
    spinner1.error(`Node.js >= 24 is required, found ${nodeVersion}`);
    log('  Install from: https://nodejs.org/');
    process.exit(1);
  }
  spinner1.success(`Node.js found: ${nodeVersion} (${process.execPath})`);

  const spinner1b = startSpinner('Checking uv (Python package manager)...');
  let uvInstalled = installUv(false);
  if (!uvInstalled) {
    try {
      execSync('uv --version', { stdio: 'ignore' });
      uvInstalled = true;
      spinner1b.success('uv is available on PATH.');
    } catch (err) {
      spinner1b.warn(`uv not found (${messageOf(err) || 'not on PATH'}) — aislop MCP will install lazily on first use.`);
    }
  } else {
    spinner1b.success('uv installed successfully.');
  }

}

function cleanStaleRuntimeFiles(): void {
  purgePackageCaches({ silent: true });
  const cleanSpinner = startSpinner('Cleaning stale runtime files from ~/.konoha/...');
  const cleanResult = deployUtils.cleanKonohaRuntimeDir({ silent: true, vacuumDatabase: true });
  if (cleanResult.purgedFiles > 0) {
    const mb = (cleanResult.reclaimedBytes / (1024 * 1024)).toFixed(2);
    cleanSpinner.success(`Cleaned ${cleanResult.purgedFiles} stale files (${mb} MB reclaimed) from ~/.konoha/`);
  } else {
    cleanSpinner.success('~/.konoha/ runtime is clean.');
  }
}

function deployRtkRules(args: string[]): void {
  const rtkSpinner = startSpinner('Checking RTK (Rust Token Killer)...');
  const _rtkInstall = args.includes('--force')
    ? antigravityManager.refreshRtk(false)
    : antigravityManager.ensureRtkInstalled(false);
  const rtkResult = antigravityManager.deployAntigravityRtkRule(true);
  if (rtkResult.ok) {
    rtkSpinner.success(`RTK rules deployed to ${rtkResult.deployed} Antigravity location(s).`);
  } else if (rtkResult.reason === 'rtk-not-installed') {
    rtkSpinner.warn('RTK could not be installed automatically (needs cargo, or network for the official install script).');
  } else {
    rtkSpinner.warn(`RTK rule deployment skipped: ${rtkResult.reason}`);
  }
}

function deployFormaEngine(args: string[]): void {
  const formaSpinner = startSpinner('Checking Forma 3D (wrong-nebula/forma)...');
  try {
    const formaInstaller = require('../../src/forma_installer') as {
      ensureFormaInstalled: (silent?: boolean) => { ok: boolean; reason: string; binaryPath: string | null; fallback?: string };
      refreshForma: (silent?: boolean) => { ok: boolean; reason: string; binaryPath: string | null; fallback?: string };
    };
    const res = args.includes('--force')
      ? formaInstaller.refreshForma(true)
      : formaInstaller.ensureFormaInstalled(true);
    if (res.ok) {
      formaSpinner.success(`Forma 3D ready (${res.reason}: ${res.binaryPath || 'forma-3d'}).`);
    } else if (res.fallback) {
      formaSpinner.warn(`Forma 3D auto-install deferred (${res.reason}); runtime will use ${res.fallback}.`);
    } else {
      formaSpinner.warn(`Forma 3D install skipped: ${res.reason}`);
    }
  } catch (err) {
    formaSpinner.warn(`Forma 3D check skipped: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function makeClientChecker(requestedClients: string[] | null): (name: string, installed?: boolean) => boolean {
  if (!requestedClients) return (_name: string, installed?: boolean) => Boolean(installed);
  if (requestedClients.includes('all')) return () => true;
  return (name) => requestedClients.includes(name);
}

function detectAllClientFlags(args: string[]): ClientFlags {
  const requestedClients = parseRequestedClients(args);
  const shouldConfigure = makeClientChecker(requestedClients);
  const cursorInstalled = cursorManager.isCursorInstalled();
  const claudeInstalled = mcpClientsManager.isClaudeCodeInstalled();
  const openCodeInstalled = opencodeManager.isOpenCodeInstalled();
  const commandCodeInstalled = mcpClientsManager.isCommandCodeInstalled();
  const codexInstalled = codexManager.isCodexInstalled();
  const piInstalled = piManager.isPiInstalled();
  const ompInstalled = ompManager.isOmpInstalled();
  // Global-only harness configuration invariant: never inject client configs into project workspaces.
  const deployProject = false;
  const appendProject = false;

  return {
    explicitSelection: requestedClients !== null,
    requestedClients,
    deployProject,
    appendProject,
    cursorInstalled, claudeInstalled, openCodeInstalled, commandCodeInstalled, codexInstalled, piInstalled, ompInstalled,
    allowAntigravity: shouldConfigure('antigravity', true),
    allowCursor: shouldConfigure('cursor', cursorInstalled),
    allowClaudeCode: shouldConfigure('claude', claudeInstalled),
    allowOpenCode: shouldConfigure('opencode', openCodeInstalled),
    allowCommandCode: shouldConfigure('commandcode', commandCodeInstalled),
    allowCodex: shouldConfigure('codex', codexInstalled),
    allowPi: shouldConfigure('pi', piInstalled),
    allowOmp: shouldConfigure('omp', ompInstalled)
  };
}

async function handleExistingInstallation(clientFlags: ClientFlags, _args: string[], _options: InitOptions): Promise<boolean> {
  if (!fileExists(SERVER_PATH) || !hasCompleteDatabaseSchema(clientFlags.python)) {
    return false;
  }
  warn('Konoha MCP already installed; enforcing clean update to latest runtime.');
  return false;
}

/**
 * Run the `konoha migrate` migration in-process on an existing install.
 * Same fallback shape as bin/commands/migrate.js: full run first, then a
 * no-embeddings retry so skills are at least searchable through FTS5.
 * A failed migration is reported but does not fail the refresh — the user
 * can always run `konoha migrate` to finish it.
 */
async function migrateExistingInstallation(options: InitOptions = {}): Promise<void> {
  const progress = createEmbedProgress('Migrating existing installation', INIT_PHASES);
  const runOptions = {
    skillsDir: options.skillsDir || null,
    timeBudgetSeconds: options.timeBudgetSeconds,
    onProgress: progress.onProgress,
    logSink: progress.detail
  };
  try {
    const { runMigration } = require('../../src/migrate');
    header('📊 Migrating existing installation');
    let result = await runMigration({ ...runOptions, skipEmbeddings: Boolean(options.skipEmbeddings) });
    if (result && result.ok === false) {
      result = await runMigration({ ...runOptions, skipEmbeddings: true, skillsOnly: true });
    }
    if (result && result.ok === false) {
      progress.abort(result.reason || (result.missingRequired || []).join(', ') || 'migration did not complete');
      warn(`Migration did not complete (${result.reason || (result.missingRequired || []).join(', ') || 'unknown reason'}). Run "konoha migrate" to finish it.`);
    } else if (result && result.embed && result.embed.ok === false) {
      progress.fail(result.embed.failure);
      warn(`Semantic search is unavailable until embeddings are rebuilt: ${C.cyan}konoha doctor --fix${C.reset}`);
    } else {
      progress.succeed(result && result.embed && result.embed.skipped ? 'migration complete (embeddings skipped)' : 'migration complete');
    }
  } catch (err) {
    progress.abort(messageOf(err) || 'migration failed');
    warn(`Migration failed: ${messageOf(err)}. Run "konoha migrate" to finish it.`);
  }
}

async function promptInitializationConsent(args: string[], explicitSelection: boolean): Promise<boolean> {
  const isNonInteractive = explicitSelection || args.includes('--yes') || args.includes('-y') || process.env.CI === 'true';
  if (isNonInteractive) return true;
  return await confirmPrompt('Initialize Konoha runtime and SQLite database (~/.konoha/)?', true);
}

function verifyInitRuntimeParity(): void {
  const initSourceRoot = resolveEffectiveSourceRoot();
  if (
    path.resolve(PROJECT_ROOT) === path.resolve(SKILLS_DB_DIR) ||
    path.resolve(initSourceRoot) === path.resolve(SKILLS_DB_DIR) ||
    !fileExists(path.join(initSourceRoot, 'dist', 'src'))
  ) {
    return;
  }
  const parity = verifyRuntimeSyncParity(initSourceRoot, SKILLS_DB_DIR);
  if (!parity.ok) {
    error(`Runtime mirror parity check failed (${parity.mismatches.length} mismatch(es)): ${parity.mismatches.slice(0, 5).join(', ')}`);
    error('Re-run: konoha init --yes');
    process.exit(1);
  }
}

function finalizeInitClientIntegrations(
  clientFlags: ClientFlags,
  args: string[],
  options: InitOptions,
  pkgSkillsDir: string,
  progress: { phase: (name: string) => void }
): void {
  agentManager.loadAgents();
  try {
    deployUtils.ensureGlobalGitExcludes();
    deployUtils.sanitizePollutedProjectGitignore(process.cwd());
    const { syncAllGlobalClientSkills } = require('@konoha/domain');
    syncAllGlobalClientSkills({ clients: clientFlags.requestedClients || ['all'], templatesRoot: pkgSkillsDir });
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'init#finalizeInitClientIntegrations');
  }
  const hasClientsToSetup = clientFlags.explicitSelection || (
    clientFlags.allowAntigravity || clientFlags.allowCursor || clientFlags.allowClaudeCode ||
    clientFlags.allowOpenCode || clientFlags.allowCommandCode || clientFlags.allowCodex ||
    clientFlags.allowPi || clientFlags.allowOmp
  );
  if (hasClientsToSetup) {
    progress.phase('configuration');
    const setupAgents = agentManager.loadAgents();
    setupClientIntegrations({
      ...clientFlags,
      setupAgents,
      currentCwd: path.resolve(process.cwd()),
      onProgress: options.onProgress
    });
    if (clientFlags.allowAntigravity) deployRtkRules(args);
  }
  deployFormaEngine(args);
}

async function cmdInit(args: string[] = [], options: InitOptions = {}): Promise<void> {
  if (args.includes('help') || args.includes('--help') || args.includes('-h')) {
    cmdInitHelp();
    return;
  }
  // Validate an explicit client selection before anything has a side effect —
  // before the `--force` cache purge, before the UI stop, before any write — so
  // `--client=` or `--client=unknown` can never cause work before it fails.
  let explicitSelection = false;
  try {
    explicitSelection = parseRequestedClients(args) !== null;
  } catch (err) {
    error(messageOf(err));
    process.exitCode = 1;
    return;
  }

  if (args.includes('--force')) {
    purgePackageCaches({ silent: true });
    try {
      const { cmdUiStop } = require('../lib/ui_commands');
      await cmdUiStop([`--port=${UI_PORT}`]);
    } catch (err) { swallow(err, 'init:cmdUiStop'); }
  }
  drawLogo();

  header('🚀 Konoha Installer');
  log(`${C.dim}MCP Tools Orchestrator for Antigravity, Cursor, Claude Code, OpenCode, Command Code, and Codex${C.reset}`);
  log(`${C.dim}Reduces token usage by 60-90% via on-demand skill search${C.reset}\n`);

  const doInit = await promptInitializationConsent(args, explicitSelection);
  if (!doInit) {
    warn('Initialization aborted.');
    return;
  }

  const clientFlags = detectAllClientFlags(args);
  ensureCoreDirectories();
  let dbMig: { ok?: boolean; code?: string; dbPath?: string; reason?: string; recoveryHint?: string; recovered?: boolean; recoveryNotice?: string };
  try {
    const backupSummary = executePreInstallBackup({
      projectRoot: null,
      clients: clientFlags.requestedClients
    });
    for (const line of (backupSummary.summaryLines || [])) {
      log(`${C.dim}${line}${C.reset}`);
    }
    dbMig = runTransactionalDatabaseMigration();
  } catch (backupErr) {
    error(`Configuration backup verification failed: ${messageOf(backupErr)}`);
    process.exit(1);
  }
  if (!dbMig || !dbMig.ok) {
    error(`Database migration failed: ${(dbMig && dbMig.reason) || 'unknown database error'}`);
    if (dbMig && dbMig.recoveryHint) warn(dbMig.recoveryHint);
    process.exit(1);
  }
  if (dbMig.recovered && dbMig.recoveryNotice) {
    warn(dbMig.recoveryNotice);
  }
  checkNodeAndToolchains(options);
  const python = checkPython() || 'node';
  clientFlags.python = python;

  if (await handleExistingInstallation(clientFlags, args, options)) return;

  const pkgSkillsDir = resolvePackagedSkillsDir();
  if (!hasCanonicalGeninSkill(pkgSkillsDir)) {
    error(`Packaged canonical skill missing: ${path.join(pkgSkillsDir, 'genin-skill', 'SKILL.md')}`);
    process.exit(1);
  }

  cleanStaleRuntimeFiles();
  try {
    installCliRuntime({ throwOnError: true });
  } catch (syncErr) {
    error(`Runtime CLI sync failed: ${messageOf(syncErr)}`);
    error('Re-run: konoha init --yes');
    process.exit(1);
  }
  installFileTools(true);
  verifyInitRuntimeParity();
  // A fresh install must fail closed when the mirrored MCP server cannot boot:
  // a version string and a present file both stay green on a broken require chain.
  const explicitRecovery = args.includes('--yes') || args.includes('-y') || args.includes('--force');
  const bootProbe = explicitRecovery
    ? probeRuntimeMcpBoot(SKILLS_DB_DIR, { explicitRecovery: true })
    : probeRuntimeMcpBoot(SKILLS_DB_DIR);
  if (!bootProbe.ok) {
    error(`Runtime MCP server failed to boot: ${bootProbe.error || 'unknown error'}`);
    error('Re-run: konoha init --yes');
    process.exit(1);
  }

  header('🌱 Seeding Canonical Subagent Skills');
  const skillsDirs = detectSkillsDirs();
  const { CANONICAL_SKILL_NAMES } = require('@konoha/domain');
  const skills = Array.from(CANONICAL_SKILL_NAMES as Iterable<string>);
  const skipEmbed = args.includes('--no-embed');
  const migrationArgs = buildInitMigrationArgs({ pkgSkillsDir, skills, skipEmbed });

  const progress = createEmbedProgress('Installing Konoha', INIT_PHASES);
  const initRun = await executeInitMigration({
    skillsDirs,
    skills,
    migrationArgs,
    safeTimeoutMs: MIGRATION_TIMEOUT_MS,
    python,
    pkgSkillsDir,
    // The bar spans the client wiring that runs after the migration, so init
    // owns the settle and the migration must not close it early.
    progress
  });

  finalizeInitClientIntegrations(clientFlags, args, options, pkgSkillsDir, progress);

  // Settle before the summary block: the bar owns the last few lines on screen,
  // and the install summary must not print underneath a live bar.
  if (initRun && initRun.embedFailed) {
    progress.fail(initRun.embedFailure);
    warn(`Semantic search is unavailable until embeddings are rebuilt: ${C.cyan}konoha doctor --fix${C.reset}`);
  } else {
    const embedded = initRun && initRun.embed;
    progress.succeed(embedded && embedded.skipped
      ? 'installation complete (embeddings skipped)'
      : embedded && Number.isFinite(embedded.chunksIndexed)
        ? `${embedded.chunksIndexed} chunks embedded`
        : 'installation complete');
  }

  // Ensure existing client configs and ~/.local/bin/konoha shims are migrated
  // to dist/src and dist/bin whenever init runs over an older v2.2.25 install.
  try { migrateLegacyClientConfigPaths(); } catch (err) { swallow(err, 'init:migrateLegacyClientConfigPaths'); }
  try { reconcileGlobalCommand(); } catch (err) { swallow(err, 'init:reconcileGlobalCommand'); }

  // Write the marker and verify the deployment before the summary claims success:
  // the banner reads its paths from constants, so it used to print "Server: <path>"
  // for a server.js that a failed mirror swap had deleted.
  recordAutoSetupState();
  verifyRuntimeDeployment();

  const embedCoverage = skipEmbed ? null : measureEmbeddingCoverage();
  renderInitSummary({
    ...clientFlags,
    skipEmbed,
    embedCoverage,
    // A hard embed failure already printed its own cause and remedies; the
    // coverage block's "run konoha migrate again" would contradict them.
    embedFailed: Boolean(initRun && initRun.embedFailed)
  });
  if (args.includes('--with-red-team')) {
    await installCyberPackAfterInit();
  }
}

/**
 * Migration flags used to seed canonical skills during init.
 *
 * Embeddings are ON by default so skill search is semantic on first use.
 * `--no-embed` opts out for CI/containers; runMigrationAttempts still degrades
 * to --skip-embeddings on its own if the model cannot load.
 */
function buildInitMigrationArgs({ pkgSkillsDir, skills, skipEmbed = false }: { pkgSkillsDir: string; skills: string[]; skipEmbed?: boolean }): string[] {
  const out = ['--skills-dir', pkgSkillsDir, '--skills', ...skills];
  if (skipEmbed) out.push('--skip-embeddings');
  return out;
}

export { cmdInit, cmdInitHelp, detectAllClientFlags, buildInitMigrationArgs, handleExistingInstallation, migrateExistingInstallation };
