
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
import type { DoctorContext } from '../lib/cli_types.js';
import { messageOf } from '../lib/cli_types.js';

/** Global spinner the doctor run advances from one check to the next. */
interface DoctorSpinner {
  start: (text: string) => void;
  stop: () => void;
  success: (text?: string) => void;
  warn: (text?: string) => void;
  error: (text?: string) => void;
  update?: (text: string) => void;
}
/** The prepared-statement surface of the SQLite handle the governance checks use. */
interface DbConn {
  prepare: (sql: string) => { get: (...p: unknown[]) => unknown; all: (...p: unknown[]) => unknown[] };
  close: () => void;
}
/** One hook command as the client config stores it. */
interface HookCommand {
  command?: string;
  [key: string]: unknown;
}
/** The subset of an MCP config document the doctor checks read. */
interface McpConfigLike {
  mcpServers?: Record<string, { command?: string; args?: unknown[]; env?: Record<string, string | undefined>; [key: string]: unknown }>;
  [key: string]: unknown;
}
const agentManager = require('../../src/agent_manager');
const { fileExists, dbRecovery, swallow } = require('@konoha/kernel');
const {
  HOME,
  DB_PATH,
  DEFAULT_SKILLS_DIRS,
  MCP_CONFIG_PATH,
  GEMINI_MD_PATH,
  FILE_TOOLS_MCP_PATH,
  UI_PORT
} = require('../lib/paths');
const { updateGeminiMd, detectSkillsDirs, detectCustomSkills, syncTemplateSkills } = require('../lib/runtime_lifecycle');
const { registerHooks, registerMcp } = require('../lib/runtime_mcp');
const { AISLOP_PACKAGE } = require('@konoha/kernel');
const { confirmPrompt } = require('../lib/prompt');
const { createEmbedProgress, MIGRATION_PHASES } = require('../lib/embed_progress');
const { checkPortActive, getServiceStatus } = require('../lib/ui_commands');
const { repairInstalledServiceIfStale } = require('../lib/ui_service');

async function executeMigrationRun(skillsDirs: Array<{ path?: string }>): Promise<boolean> {
  const migrate = require('../../src/migrate');
  const progress = createEmbedProgress('Doctor embeddings', MIGRATION_PHASES);
  const attempt = async (opts: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      return await migrate.runMigration({ ...opts, onProgress: progress.onProgress, logSink: progress.detail });
    } catch (err) {
      return { ok: false, reason: messageOf(err) || 'migration failed' };
    }
  };

  let result = null;
  for (const s of skillsDirs) {
    const skills = detectCustomSkills(s.path);
    if (skills.length === 0) continue;
    result = await attempt({ skillsDir: s.path, skills, rebuildEmbeddings: true });
    if (result && result.ok !== false) break;
  }
  if (!result || result.ok === false) {
    result = await attempt({ rebuildEmbeddings: true });
  }

  // Settle once, after every attempt: settling inside the loop would print a
  // diagnosis for a directory whose failure a later attempt recovered from.
  if (!result || result.ok === false) {
    // Not an embedding failure, so no embed diagnosis: the caller records FAILED
    // on the database row and the reason belongs there.
    progress.abort((result && result.reason) || 'migration failed');
    return false;
  }
  // The caller only asks "was the database created?". Embedding is an
  // enhancement on top of it: an offline machine with no cached model still has
  // a working FTS5 database, so a failed embed fails the bar and is reported by
  // `checkEmbeddingHealth`, but must not turn this into a FAILED database.
  const embed = (result.embed ?? null) as { ok?: boolean; failure?: string; skipped?: boolean; chunksIndexed?: number } | null;
  if (embed && embed.ok === false && embed.failure) {
    progress.fail(embed.failure);
  } else if (embed && embed.ok && !embed.skipped) {
    progress.succeed(`${embed.chunksIndexed || 0} chunks embedded`);
  } else {
    progress.succeed('migration complete');
  }
  return true;
}

function readSchemaVersion(): number | null {
  const Database = require('@konoha/kernel').SqliteDatabase;
  const conn = new Database(DB_PATH, { readOnly: true });
  try {
    return Number(Object.values(conn.prepare('PRAGMA user_version').get())[0]);
  } finally {
    conn.close();
  }
}

function _recoverOrFailCorruptDatabase(
  context: DoctorContext,
  failureReason: string,
  appVersion: string,
  expectedSchemaVersion: number
): void {
  const recovered = dbRecovery.autoRecoverIfNeeded(DB_PATH);
  const postIntegrity = recovered ? dbRecovery.checkIntegrity(DB_PATH) : { ok: false };
  if (!recovered || !postIntegrity.ok) {
    const hint = dbRecovery.buildSqliteNotADbRecoveryHint(DB_PATH);
    context.record('Database File (konoha.db)', 'FAILED', `${failureReason}. ${hint}`);
    context.markError();
    return;
  }
  try {
    const recoveredVersion = readSchemaVersion();
    context.incrementRepairs();
    if (recoveredVersion !== expectedSchemaVersion) {
      context.record(
        'Database File (konoha.db)',
        'WARN',
        `Recovered from verified backup at schema ${recoveredVersion} (expected ${expectedSchemaVersion}), app ${appVersion} — run konoha migrate`
      );
      return;
    }
    context.record(
      'Database File (konoha.db)',
      'REPAIRED',
      `Recovered from verified backup (schema ${recoveredVersion}, app ${appVersion})`
    );
  } catch (postErr) {
    const hint = dbRecovery.buildSqliteNotADbRecoveryHint(DB_PATH);
    context.record('Database File (konoha.db)', 'FAILED', `Post-recovery schema unreadable (${messageOf(postErr)}). ${hint}`);
    context.markError();
  }
}

async function checkDatabaseAndMigrations(context: DoctorContext): Promise<void> {
  if (fileExists(DB_PATH)) {
    const { CURRENT_SCHEMA_VERSION } = require('@konoha/kernel').dbSchemaFacade;
    const appVersion = require(path.join(require('@konoha/kernel').resolvePackageRoot(__dirname), 'package.json')).version;
    const integrity = dbRecovery.checkIntegrity(DB_PATH);
    let schemaVersion: number | null = null;
    let schemaErrMsg: string | null = null;

    if (integrity.ok) {
      try {
        schemaVersion = readSchemaVersion();
      } catch (err) {
        schemaErrMsg = messageOf(err);
      }
    }

    if (!integrity.ok || schemaErrMsg !== null) {
      const failureReason = !integrity.ok
        ? `${integrity.status}: ${(integrity.details || []).join('; ') || 'integrity check failed'}`
        : `schema unreadable: ${schemaErrMsg}`;
      _recoverOrFailCorruptDatabase(context, failureReason, appVersion, CURRENT_SCHEMA_VERSION);
      return;
    }

    if (schemaVersion !== CURRENT_SCHEMA_VERSION) {
      context.record(
        'Database File (konoha.db)',
        'WARN',
        `schema ${schemaVersion} (expected ${CURRENT_SCHEMA_VERSION}), app ${appVersion} — run konoha migrate`
      );
      return;
    }
    context.record('Database File (konoha.db)', 'HEALTHY', `schema ${CURRENT_SCHEMA_VERSION}, app ${appVersion}`);
    return;
  }

  let skillsDirs = detectSkillsDirs();
  if (skillsDirs.length === 0) {
    syncTemplateSkills();
    skillsDirs = detectSkillsDirs();
  }
  const migrationSuccess = await executeMigrationRun(skillsDirs);

  if (migrationSuccess && fileExists(DB_PATH)) {
    context.record('Database File (konoha.db)', 'REPAIRED', 'Re-created and indexed skills');
    context.incrementRepairs();
  } else {
    context.record('Database File (konoha.db)', 'FAILED', 'Failed to create database via migration script');
    context.markError();
  }
}

function verifyMcpConfigContent(config: McpConfigLike, nodeCmd: string): boolean {
  const expectedAislopArgs = ['-y', '-p', AISLOP_PACKAGE, 'aislop-mcp'];
  const servers = config.mcpServers || {};
  const aislopOk = servers['aislop'] && JSON.stringify(servers['aislop'].args || []) === JSON.stringify(expectedAislopArgs);
  const konohaServer = servers['konoha'];
  const konohaOk = konohaServer &&
    konohaServer.args &&
    (konohaServer.args[0] === FILE_TOOLS_MCP_PATH || konohaServer.args[0] === path.join(HOME, '.konoha', 'dist', 'src', 'file_tools_launcher.js')) &&
    (konohaServer.command === nodeCmd || konohaServer.command === 'node');
  return Boolean(konohaOk && aislopOk);
}

function checkMcpConfiguration(context: DoctorContext): void {
  let mcpHealthy = false;
  if (fileExists(MCP_CONFIG_PATH)) {
    try {
      const config = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, 'utf-8'));
      mcpHealthy = verifyMcpConfigContent(config, process.execPath);
    } catch (err) { swallow(err, 'doctor_services:checkMcpConfiguration'); }
  }

  if (mcpHealthy) {
    context.record('MCP Config (mcp_config.json)', 'HEALTHY', 'konoha and aislop are active');
    return;
  }

  try {
    registerMcp();
    context.record('MCP Config (mcp_config.json)', 'REPAIRED', 'Registered konoha and aislop in config');
    context.incrementRepairs();
  } catch (e) {
    context.record('MCP Config (mcp_config.json)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkGeminiAndAgentsConfig(context: DoctorContext): void {
  checkMcpConfiguration(context);

  let geminiHealthy = false;
  if (fileExists(GEMINI_MD_PATH)) {
    try {
      const content = fs.readFileSync(GEMINI_MD_PATH, 'utf-8');
      if (content.includes('find_skill')) geminiHealthy = true;
    } catch (err) { swallow(err, 'doctor_services:checkGeminiMd'); }
  }

  if (geminiHealthy) {
    context.record('GEMINI Instructions (GEMINI.md)', 'HEALTHY', 'Instructions are active');
  } else {
    try {
      updateGeminiMd();
      context.record('GEMINI Instructions (GEMINI.md)', 'REPAIRED', 'GEMINI.md instructions restored');
      context.incrementRepairs();
    } catch (e) {
      context.record('GEMINI Instructions (GEMINI.md)', 'FAILED', `Error: ${messageOf(e)}`);
      context.markError();
    }
  }

  const USER_AGENTS_YAML_PATH = path.join(HOME, '.agents', 'agents.yaml');
  let agentsHealthy = false;
  if (fileExists(USER_AGENTS_YAML_PATH)) {
    try {
      const content = fs.readFileSync(USER_AGENTS_YAML_PATH, 'utf-8');
      if (content.includes('name:') || content.includes('genin')) agentsHealthy = true;
    } catch (err) { swallow(err, 'doctor_services:checkAgentsYaml'); }
  }

  if (agentsHealthy) {
    context.record('AGENTS Definition (agents.yaml)', 'HEALTHY', 'Ninja ranks are active');
  } else {
    try {
      agentManager.loadAgents();
      context.record('AGENTS Definition (agents.yaml)', 'REPAIRED', 'agents.yaml configurations restored');
      context.incrementRepairs();
    } catch (e) {
      context.record('AGENTS Definition (agents.yaml)', 'FAILED', `Error: ${messageOf(e)}`);
      context.markError();
    }
  }
}

/**
 * `/konoha` exists only where a prompt file was deployed, and a parked
 * `.konoha-proposed` candidate means a foreign profile won and is silently in
 * effect. Both are invisible otherwise, which is exactly how a client ends up
 * with no `/konoha` and an unresolvable agent name.
 */
function checkClientCommandsAndConflicts(context: DoctorContext): void {
  let commands = null;
  try {
    commands = require('../../src/client_commands').deployKonohaCommands({ home: HOME, statusOnly: true });
  } catch (e) {
    context.record('Slash Command (/konoha)', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }

  if (commands) {
    const names = commands.deployed.filter((d: { scope?: string; client: string }) => d.scope === 'user').map((d: { client: string }) => d.client);
    const unsupported = commands.skipped
      .filter((s: { scope?: string; reason: string }) => s.scope === 'user' && !/not present for this user/.test(s.reason))
      .map((s: { client: string; reason: string }) => `${s.client} (${s.reason})`);
    if (names.length > 0) {
      context.record('Slash Command (/konoha)', 'HEALTHY', `Installed for: ${names.join(', ')}`);
    } else {
      context.record('Slash Command (/konoha)', 'WARNING', 'No /konoha command file is installed — run `konoha init`');
    }
    if (unsupported.length > 0) {
      context.record('Slash Command Coverage', 'WARNING', unsupported.join('; '));
    }
  }

  let conflicts = [];
  try {
    conflicts = require('@konoha/domain').agentFileSafety.listAgentConflicts(HOME);
  } catch (e) {
    context.record('Agent Profile Conflicts', 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
    return;
  }
  const foreign = conflicts.filter((c: { kind: string }) => c.kind === 'foreign');
  const residue = conflicts.filter((c: { kind: string }) => c.kind !== 'foreign');
  if (foreign.length === 0) {
    const detail = residue.length === 0
      ? 'No parked agent profiles'
      : `${residue.length} parked candidate(s) differ from Konoha's live profile; they are leftovers and can be removed`;
    context.record('Agent Profile Conflicts', 'HEALTHY', detail);
    return;
  }
  // Never auto-apply: the file in place is user-authored, so overwriting it
  // would destroy user config. Report the exact resolution instead.
  context.record(
    'Agent Profile Conflicts',
    'WARNING',
    `${foreign.length} foreign profile(s) in effect; Konoha's version parked at ${foreign[0].proposed}`
  );
}

function inspectPromptHooksStatus() {
  const HOOKS_CONFIG_PATH = path.join(HOME, '.gemini', 'config', 'hooks.json');
  if (!fileExists(HOOKS_CONFIG_PATH)) return { promptOk: false, sanitizeOk: false };
  try {
    const config = JSON.parse(fs.readFileSync(HOOKS_CONFIG_PATH, 'utf-8'));
    let promptOk = false;
    let sanitizeOk = false;
    if (config['konoha-prompt-hook']?.PreInvocation) {
      const hooks = config['konoha-prompt-hook'].PreInvocation;
      const hasPrompt = hooks.some((h: HookCommand) => h.command && /[\\/]dist[\\/]src[\\/]prompt_hook\.js/.test(h.command));
      const hasSubagent = hooks.some((h: HookCommand) => h.command && /[\\/]dist[\\/]src[\\/]antigravity_subagent_hook\.js/.test(h.command));
      if (hasPrompt && hasSubagent) promptOk = true;
    }
    if (config['konoha-tool-sanitize']?.PreToolUse) {
      sanitizeOk = config['konoha-tool-sanitize'].PreToolUse.some(
        (entry: { hooks?: HookCommand[] }) => entry.hooks && entry.hooks.some((h: HookCommand) => h.command && /[\\/]dist[\\/]src[\\/]antigravity_tool_sanitize_hook\.js/.test(h.command))
      );
    }
    return { promptOk, sanitizeOk };
  } catch {
    return { promptOk: false, sanitizeOk: false };
  }
}

async function promptForHookRegistration(globalSpinner: DoctorSpinner): Promise<boolean> {
  const isNonInteractive = process.argv.includes('--yes')
    || process.argv.includes('-y')
    || process.env.CI === 'true'
    || process.env.KONOHA_NON_INTERACTIVE === '1'
    || !process.stdin?.isTTY
    || !process.stdout?.isTTY;
  if (isNonInteractive) return true;
  globalSpinner.stop();
  try {
    const allow = await confirmPrompt('Allow registering prompt-saver hook in ~/.gemini/config/hooks.json?', true);
    globalSpinner.start('Running environment diagnostics...');
    return allow;
  } catch {
    globalSpinner.start('Running environment diagnostics...');
    return false;
  }
}

async function checkPromptHookConfig(context: DoctorContext, globalSpinner: DoctorSpinner): Promise<void> {
  const { promptOk, sanitizeOk } = inspectPromptHooksStatus() as { promptOk: boolean; sanitizeOk: boolean };
  if (promptOk && sanitizeOk) {
    context.record('Prompt Hook Config (hooks.json)', 'HEALTHY', 'subagent + prompt + sanitize hooks registered');
    return;
  }

  const allowHooks = await promptForHookRegistration(globalSpinner);
  if (allowHooks) {
    try {
      registerHooks(true, true);
      context.record('Prompt Hook Config (hooks.json)', 'REPAIRED', 'Registered subagent + prompt hooks in hooks.json');
      context.incrementRepairs();
    } catch (e) {
      context.record('Prompt Hook Config (hooks.json)', 'FAILED', `Error: ${messageOf(e)}`);
      context.markError();
    }
  } else {
    context.record('Prompt Hook Config (hooks.json)', 'WARNING', 'Prompt hook is not registered (user declined)');
  }
}

function restoreKageAntislopSkill(context: DoctorContext): boolean {
  try {
    const agents = agentManager.loadAgents(true, true);
    const kage = agents.find((a: { name: string }) => a.name === 'kage');
    if (!kage) return false;
    if (!Array.isArray(kage.skills)) kage.skills = [];
    if (!kage.skills.includes('antislop')) kage.skills.push('antislop');
    agentManager.saveAgents(agents);
    const dbAgents = require('@konoha/kernel');
    dbAgents.bulkImportAgents(agents, DB_PATH);
    context.incrementRepairs();
    context.record('Anti-Slop Gate (Kage)', 'REPAIRED', 'Restored and registered anti-slop skill for Kage reviewer');
    return true;
  } catch (err) {
    swallow(err, 'doctor_services:restoreKageAntislopSkill');
    return false;
  }
}

function checkAntiSlopGate(conn: DbConn, context: DoctorContext): void {
  let hasAntislopInDb = false;
  try {
    const row = conn.prepare("SELECT 1 FROM skills WHERE name = 'antislop' OR name = 'kage-skill/antislop' OR name LIKE '%antislop%' LIMIT 1").get();
    hasAntislopInDb = Boolean(row);
  } catch (err) {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
      require('@konoha/kernel').swallow(err, 'doctor_services:checkAntiSlopGate:skills');
    }
  }

  let kageSkills = '';
  try {
    const kageRow = conn.prepare("SELECT skills FROM agents WHERE name = 'kage'").get();
    kageSkills = (kageRow && (kageRow as { skills?: string }).skills) ? String((kageRow as { skills: string }).skills).toLowerCase() : '';
  } catch (err) {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
      require('@konoha/kernel').swallow(err, 'doctor_services:checkAntiSlopGate:agents');
    }
  }

  let hasAntislopSkill = kageSkills.includes('antislop') || kageSkills.includes('anti-slop') || kageSkills.includes('aislop') || (kageSkills.includes('kage-skill') && hasAntislopInDb);

  if (!hasAntislopSkill) {
    hasAntislopSkill = restoreKageAntislopSkill(context);
  }

  if (hasAntislopSkill) {
    context.record('Anti-Slop Gate (Kage)', 'HEALTHY', 'Anti-slop skill loaded for Kage reviewer');
    return;
  }
  context.record('Anti-Slop Gate (Kage)', 'WARNING', 'anti-slop skill not installed for kage (falls back to core zero-slop checks)');
}

function checkCrossProviderReview(conn: DbConn, context: DoctorContext): void {
  const enabledBridges = conn.prepare('SELECT count(*) as count FROM bridges WHERE enabled = 1').get();
  const bridgeCount = enabledBridges ? Number((enabledBridges as { count?: number }).count ?? 0) : 0;
  if (bridgeCount < 2) {
    context.record('Cross-Provider Review Setup', 'INFO', `${bridgeCount} bridge(s) enabled. Cross-provider review falls back to same-provider if configured.`);
  } else {
    context.record('Cross-Provider Review Setup', 'HEALTHY', `${bridgeCount} bridges enabled for independent second-opinion reviews`);
  }
}

function inspectGovernanceConn(conn: DbConn, context: DoctorContext): void {
  try {
    const dbModule = require('../../src/db');
    dbModule.setupSchema(conn);
    checkCrossProviderReview(conn, context);
    checkAntiSlopGate(conn, context);
  } finally {
    try { conn.close(); } catch (err) { swallow(err, 'doctor_services:inspectGovernanceConn:close'); }
  }
}

function checkDatabaseGovernance(context: DoctorContext): void {
  try {
    if (!fs.existsSync(DB_PATH)) {
      context.record('Database Governance', 'WARNING', 'Konoha database not initialized yet (run: konoha init)');
      return;
    }
    const dbModule = require('../../src/db');
    const conn = dbModule.getConnection(DB_PATH);
    inspectGovernanceConn(conn, context);
  } catch (err) {
    context.record('Database Governance', 'WARNING', `Unable to inspect database: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function _tryRepairWebUiService(context: DoctorContext): Promise<boolean> {
  const repair = repairInstalledServiceIfStale();
  if (!repair.repaired) return false;
  let uiActive = await checkPortActive(UI_PORT);
  for (let i = 0; i < 6 && !uiActive; i++) {
    await new Promise((r) => setTimeout(r, 400));
    uiActive = await checkPortActive(UI_PORT);
  }
  const svc = await getServiceStatus();
  context.incrementRepairs();
  context.record(
    `Konoha Web UI (http://127.0.0.1:${UI_PORT}/)`,
    'REPAIRED',
    `Updated stale OS service (${repair.reason}); daemon ${uiActive ? 'listening' : String(svc.state || 'restarted')}`
  );
  return true;
}

async function checkWebUiDaemon(context: DoctorContext): Promise<void> {
  try {
    const uiActive = await checkPortActive(UI_PORT);
    const svc = await getServiceStatus();
    if (!uiActive && svc.installed && await _tryRepairWebUiService(context)) {
      return;
    }
    if (uiActive) {
      context.record(`Konoha Web UI (http://127.0.0.1:${UI_PORT}/)`, 'HEALTHY', `Daemon is active${svc.installed ? ` (${svc.type} service ${svc.active ? 'active' : 'inactive'})` : ''}`);
      return;
    }
    context.record(`Konoha Web UI (http://127.0.0.1:${UI_PORT}/)`, 'WARNING', 'Web UI not running (run: konoha ui start or konoha service install)');
  } catch (err) {
    context.record(`Konoha Web UI (http://127.0.0.1:${UI_PORT}/)`, 'WARNING', `Unable to check Web UI daemon: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Embedding health: is semantic search usable, and how much of the corpus has
 * vectors? Reports the same cause/remedy schema as `konoha init` when it is not.
 *
 * A vector-less install still works (FTS5), so this is WARNING, not FAILED.
 */
function checkEmbeddingHealth(context: DoctorContext): void {
  const { isSemanticSearchEnabled, SEMANTIC_SEARCH_ENV } = require('@konoha/kernel');
  const { formatEmbedFailure, classifyEmbedFailure } = require('@konoha/kernel');

  if (!isSemanticSearchEnabled()) {
    const failure = classifyEmbedFailure({ message: `semantic embedding requested while ${SEMANTIC_SEARCH_ENV} disabled` });
    context.record(
      'Vector Embeddings (semantic search)',
      'WARNING',
      `disabled via ${SEMANTIC_SEARCH_ENV}. Fix: ${failure.fixes[0]}`
    );
    return;
  }

  let conn;
  try {
    const Database = require('@konoha/kernel').SqliteDatabase;
    conn = new Database(DB_PATH, { readOnly: true });
    const total = conn.prepare(
      "SELECT COUNT(*) n FROM skills s WHERE length(coalesce(s.content,'')) > 0"
    ).get().n;
    // A skill with a chunk row but a NULL vector is not embedded. Counting
    // chunk existence reported a half-embedded corpus as HEALTHY.
    const missing = conn.prepare(
      `SELECT COUNT(*) n FROM skills s WHERE length(coalesce(s.content,'')) > 0
         AND NOT EXISTS (SELECT 1 FROM skill_chunks k
                          WHERE k.skill_name = s.name AND k.embedding IS NOT NULL)`
    ).get().n;
    const vectors = conn.prepare('SELECT COUNT(*) n FROM skill_chunks WHERE embedding IS NOT NULL').get().n;

    if (total === 0) {
      context.record('Vector Embeddings (semantic search)', 'INFO', 'no skill content to embed yet');
    } else if (missing === 0) {
      context.record('Vector Embeddings (semantic search)', 'HEALTHY', `${vectors} chunk vectors, ${total} skills covered`);
    } else {
      context.record(
        'Vector Embeddings (semantic search)',
        'WARNING',
        `${missing}/${total} skills unembedded. Fix: konoha migrate --rebuild-embeddings`
      );
    }
  } catch (err) {
    // Unreadable database or missing vector table: explain, do not crash.
    const lines = formatEmbedFailure(classifyEmbedFailure(err));
    context.record('Vector Embeddings (semantic search)', 'WARNING', lines.join(' ').slice(0, 240));
  } finally {
    try { if (conn) conn.close(); } catch (err) { swallow(err, 'doctor_services:checkEmbeddingHealth:close'); }
  }
}

async function checkGovernanceAndServices(context: DoctorContext): Promise<void> {
  checkDatabaseGovernance(context);
  checkEmbeddingHealth(context);
  await checkWebUiDaemon(context);
}

/**
 * VPS preflight: the checks a hosting provider's scanner and a fresh box care
 * about. Every row is PASS/FAIL; any FAIL marks the run errored.
 *
 * @param {object} context doctor context (record/markError)
 */
async function checkVpsPreflight(context: DoctorContext): Promise<void> {

  const cyberPack = require('@konoha/domain').cyberPack;

  const major = parseInt(process.version.slice(1).split('.')[0], 10);
  context.record('VPS: Node.js', major >= 24 ? 'PASS' : 'FAIL', `${process.version} (need >= 24)`);
  if (major < 24) context.markError();

  const pnpm = spawnSync('pnpm', ['--version'], { encoding: 'utf8' });
  const pnpmOk = pnpm.status === 0;
  context.record('VPS: pnpm', pnpmOk ? 'PASS' : 'FAIL', pnpmOk ? pnpm.stdout.trim() : 'pnpm not found on PATH');
  if (!pnpmOk) context.markError();

  let freeGb = 0;
  try {
    const stat = fs.statfsSync(HOME);
    freeGb = (stat.bavail * stat.bsize) / 1024 ** 3;
  } catch (err) { swallow(err, 'doctor_services:checkVpsPreflight:statfs'); }
  const diskOk = freeGb >= 2;
  context.record('VPS: Disk', diskOk ? 'PASS' : 'FAIL', `${freeGb.toFixed(1)} GiB free at ${HOME} (need >= 2)`);
  if (!diskOk) context.markError();

  let writable = false;
  try {
    fs.accessSync(HOME, fs.constants.W_OK);
    writable = true;
  } catch (err) { swallow(err, 'doctor_services:checkVpsPreflight:access'); }
  context.record('VPS: ~/.konoha writable', writable ? 'PASS' : 'FAIL', HOME);
  if (!writable) context.markError();

  let state = 'absent';
  let rows = 0;
  try {
    const db = require('../../src/db');
    const conn = db.getConnection(null, false);
    try {
      const status = cyberPack.status(conn);
      state = status.state;
      rows = status.rows;
    } finally {
      conn.close();
    }
  } catch (err) { swallow(err, 'doctor_services:checkVpsPreflight:cyberPack'); }
  const packClean = state !== 'opted-in' && rows === 0;
  context.record('VPS: Cyber pack absent', packClean ? 'PASS' : 'FAIL', `state ${state}, ${rows} indexed rows`);
  if (!packClean) context.markError();

  // Skills deploy into client dirs (~/.omp/agent/skills, ~/.claude/skills, ...),
  // not ~/.konoha/skills. Any client dir carrying the skill counts as present.
  const skillPresent = (name: string) => {
    for (const dir of DEFAULT_SKILLS_DIRS) {
      if (fileExists(path.join(dir, name, 'SKILL.md'))) return path.join(dir, name, 'SKILL.md');
    }
    return null;
  };

  const anbuSkill = skillPresent('anbu-skill');
  context.record('VPS: ANBU skill present', anbuSkill ? 'PASS' : 'FAIL', anbuSkill || 'anbu-skill/SKILL.md not found in any client skills dir');
  if (!anbuSkill) context.markError();

  const akatsukiSkill = skillPresent('akatsuki-skill');
  context.record('VPS: Akatsuki blue-team gates', akatsukiSkill ? 'PASS' : 'FAIL', akatsukiSkill || 'akatsuki-skill/SKILL.md not found in any client skills dir');
  if (!akatsukiSkill) context.markError();

  const ports = [UI_PORT, UI_PORT + 1];
  // checkPortActive resolves a Promise: filtering on it directly made every port
  // look busy, so the preflight failed on any host.
  const probes = await Promise.all(ports.map((port) => checkPortActive(port)));
  const busy = ports.filter((_, i) => probes[i]);
  context.record('VPS: Ports free', busy.length === 0 ? 'PASS' : 'FAIL', busy.length ? `in use: ${busy.join(', ')}` : ports.join(', '));
  if (busy.length > 0) context.markError();
}

export { checkDatabaseAndMigrations, checkEmbeddingHealth, checkGeminiAndAgentsConfig, checkClientCommandsAndConflicts, inspectPromptHooksStatus, checkPromptHookConfig, checkGovernanceAndServices, checkVpsPreflight };
