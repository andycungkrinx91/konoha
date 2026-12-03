
/**
 * bin/commands/data.js — SQLite Database Maintenance, Export & Persona Memory Management.
 *
 * Subcommands:
 * - view: Database statistics (skills count, sessions, memory items, file size)
 * - memory: List persona memories, rules, and episodic records
 * - add: Persist new rule or preference for an agent persona
 * - search: Query persona memories across agents
 * - delete: Remove persona memory by ID
 * - export: Generate Markdown export of indexed skills and knowledge
 * - prune: Clean historical session tokens and usage logs
 * - vacuum: Defragment and shrink SQLite file
 * - backup: Online SQLite hot snapshot via VACUUM INTO
 * - rebuild-fts: Reconstruct FTS5 full-text search index
 * - check: Verify database integrity without modifying anything
 * - restore [path]: Recover from a verified backup, archiving the damaged file first
 */

import { messageOf } from '../lib/cli_types.js';

/** The subset of the SQLite connection these commands use. */
interface ConnLike {
  prepare: (sql: string) => {
    get: (...params: unknown[]) => Record<string, unknown> | undefined;
    all: (...params: unknown[]) => Array<Record<string, unknown>>;
    run: (...params: unknown[]) => { changes?: number };
  };
  close: () => void;
}

const fs = require("fs");
const path = require("path");

const { DB_PATH, KONOHA } = require("../lib/paths");
const {
  C,
  log,
  info,
  warn,
  error,
  success,
  header,
  chidoriTransition
} = require("../lib/format");

const { fileExists } = require("../lib/prompt");
const { removedSynonymMessage } = require("../lib/canonical_synonyms");
const dataBrain = require("./data_brain");


function cmdDataHelp() {
  log(`
${C.cyan}konoha data${C.reset} — Manage SQLite active session history, persona memories, and database size

${C.bold}USAGE${C.reset}
  konoha data <subcommand>

${C.bold}SUBCOMMANDS${C.reset}
  ${C.cyan}view${C.reset}              📊 See how much disk size, skills, and persona memories are in your database.
  ${C.cyan}memory [agent]${C.reset}    🧠 List saved persona rules, preferences, and episodic memory per agent.
  ${C.cyan}add <agent> <txt>${C.reset} ➕ Save a persistent rule or preference for an agent persona.
  ${C.cyan}search <query>${C.reset}    🔍 Search saved knowledge and memories across agents.
  ${C.cyan}delete <id>${C.reset}       🗑️ Remove a saved memory item by ID.
  ${C.cyan}correct <id> <t>${C.reset}  ✏️ Correct/supersede a memory while preserving audit history.
  ${C.cyan}withdraw <id>${C.reset}     🚫 Withdraw or invalidate a memory without losing audit history.
  ${C.cyan}history <id>${C.reset}      📜 View provenance, audit timeline, and supersession chain.
  ${C.cyan}graph <id>${C.reset}        🕸️ Traverse deterministic knowledge relations and evidence.
  ${C.cyan}maintain [--apply]${C.reset} 🔧 Run conservative memory maintenance (dry-run by default).
  ${C.cyan}revert <id>${C.reset}       ↩️ Revert a reversible audit event or maintenance run.
  ${C.cyan}export${C.reset}            📤 Export indexed skills and database knowledge into a Markdown report.
  ${C.cyan}prune${C.reset}             🧹 Clean up old active sessions and usage logs (preserves memories), then vacuum.
  ${C.cyan}vacuum${C.reset}            ⚡ Defragment and compress SQLite database file directly.
  ${C.cyan}backup [path]${C.reset}     💾 Create an online, consistent SQLite database snapshot using VACUUM INTO.
  ${C.cyan}rebuild-fts${C.reset}       🔄 Rebuild FTS5 full-text search indexes for skills and persona memories.
  ${C.cyan}check${C.reset}             🩺 Verify database integrity without modifying anything; exits 1 if damaged.
  ${C.cyan}restore [path]${C.reset}    ♻️ Recover from a verified backup (archives the damaged database first).

${C.bold}EXAMPLES${C.reset}
  ${C.dim}1. View current database statistics:${C.reset}
     konoha data view

  ${C.dim}2. List saved persona memories for an agent:${C.reset}
     konoha data memory anbu

  ${C.dim}3. Add a persistent rule for an agent:${C.reset}
     konoha data add anbu "Always use parameterized queries and WAL mode in SQLite" --type rule

  ${C.dim}4. Search saved memories across all agents:${C.reset}
     konoha data search "SQLite WAL"

  ${C.dim}5. Prune usage logs while preserving saved memories:${C.reset}
     konoha data prune

  ${C.dim}6. Export skills and persona memories to a Markdown file:${C.reset}
     konoha data export
`);
}

async function cmdData(args: string[]) {
  await chidoriTransition('data');
  const subcommand = args[0];
  const subArgs = args.slice(1);

  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    cmdDataHelp();
    process.exit(0);
  }

  switch (subcommand) {
    case 'view':
      await cmdDataView();
      break;
    case 'memory':
      await cmdDataMemory(subArgs);
      break;
    case 'add':
      await cmdDataAdd(subArgs);
      break;
    case 'search':
      await cmdDataSearch(subArgs);
      break;
    case 'delete':
      await cmdDataDelete(subArgs);
      break;
    case 'correct':
      await dataBrain.cmdDataCorrect(subArgs);
      break;
    case 'withdraw':
      await dataBrain.cmdDataWithdraw(subArgs);
      break;
    case 'history':
      await dataBrain.cmdDataHistory(subArgs);
      break;
    case 'graph':
      await dataBrain.cmdDataGraph(subArgs);
      break;
    case 'maintain':
      await dataBrain.cmdDataMaintain(subArgs);
      break;
    case 'revert':
      await dataBrain.cmdDataRevert(subArgs);
      break;
    case 'prune':
      await cmdDataPrune(subArgs);
      break;
    case 'export':
      await cmdDataExport();
      break;
    case 'vacuum':
      await cmdDataVacuum();
      break;
    case 'backup':
      await cmdDataBackup(subArgs);
      break;
    case 'rebuild-fts':
      await cmdDataRebuildFts();
      break;
    case 'check':
      await cmdDataCheck();
      break;
    case 'restore':
      await cmdDataRestore(subArgs);
      break;
    case 'memories':
    case 'list':
      error(removedSynonymMessage('data', subcommand));
      process.exitCode = 1;
      return;
    case 'save':
      error(removedSynonymMessage('data', 'save'));
      process.exitCode = 1;
      return;
    case 'find':
      error(removedSynonymMessage('data', 'find'));
      process.exitCode = 1;
      return;
    case 'remove':
    case 'rm':
      error(removedSynonymMessage('data', subcommand));
      process.exitCode = 1;
      return;
    default:
      error(`Unknown data subcommand: ${subcommand}`);
      cmdDataHelp();
      process.exitCode = 1;
      return;
  }
}


function _readDbStats(conn: { prepare: (sql: string) => { get: () => { c?: number } | undefined }; pragma: (sql: string, opts?: { simple?: boolean }) => unknown }) {
  const count = (sql: string, label: string): number => {
    try {
      return Number(conn.prepare(sql).get()?.c || 0);
    } catch (err) {
      if (!/no such table/i.test(messageOf(err))) warn(`Stats lookup (${label}) failed: ${messageOf(err)}`);
      return 0;
    }
  };
  let freelistSize = 0;
  try {
    freelistSize = Number(conn.pragma('freelist_count', { simple: true })) * Number(conn.pragma('page_size', { simple: true }));
  } catch (err) { warn(`Freelist inspection failed: ${messageOf(err)}`); }
  return {
    skillsCount: count('SELECT COUNT(*) as c FROM skills', 'skills'),
    toolCallsCount: count('SELECT COUNT(*) as c FROM tool_calls', 'tool_calls'),
    sessionsCount: count('SELECT COUNT(*) as c FROM active_sessions', 'active_sessions'),
    freelistSize
  };
}

async function cmdDataView() {
  if (!fileExists(DB_PATH)) {
    error('SQLite database not found.');
    return;
  }
  try {
    const { getDb } = require('../../src/db');
    const conn = getDb(DB_PATH);
    let stats: { skillsCount: number; toolCallsCount: number; sessionsCount: number; freelistSize: number };
    try {
      stats = _readDbStats(conn);
    } finally {
      try { conn.close(); } catch (_) { /* already closed */ }
    }
    const dbSize = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    const sizeMb = (dbSize / (1024 * 1024)).toFixed(2);
    const freeMb = (stats.freelistSize / (1024 * 1024)).toFixed(2);

    log(`\n${C.cyan}📊 Konoha Database Statistics${C.reset}`);
    log(`════════════════════════════════════════════════════════════`);
    log(`  ${C.bold}Database path:${C.reset}  ${DB_PATH}`);
    log(`  ${C.bold}Disk Size:${C.reset}      ${sizeMb} MB`);
    log(`  ${C.bold}Indexed Skills:${C.reset} ${stats.skillsCount} skills`);
    log(`  ${C.bold}Usage Logs:${C.reset}     ${stats.toolCallsCount} records`);
    log(`  ${C.bold}Active Sessions:${C.reset} ${stats.sessionsCount} sessions`);
    log(`  ${C.bold}Prunable Space:${C.reset}  ${freeMb} MB (vacuumable)`);
    log(`════════════════════════════════════════════════════════════`);
    log(`Use ${C.cyan}konoha data prune${C.reset} to clear usage logs and shrink database size.\n`);
  } catch (err) {
    error(`Failed to view database statistics: ${messageOf(err)}`);
  }
}

function pruneSearxngLogs() {
  const searxngDir = path.join(KONOHA, 'searxng');
  const pruneFiles = ['search.log', 'instances_cache.json', 'best_instance.json'];
  let searxngSavedBytes = 0;
  pruneFiles.forEach(f => {
    const fp = path.join(searxngDir, f);
    if (!fs.existsSync(fp)) return;
    try {
      const size = fs.statSync(fp).size;
      fs.unlinkSync(fp);
      searxngSavedBytes += size;
    } catch (err) {
      warn(`Could not remove ${fp}: ${messageOf(err)}`);
    }
  });
  return searxngSavedBytes;
}

function pruneMemoriesByArgs(projectFilter?: string) {
  const personaMemory = require('@konoha/domain').personaMemory;
  info('Pruning episodic memory context...');
  if (projectFilter) {
    const res = personaMemory.pruneProjectMemories(projectFilter || undefined, {}, DB_PATH);
    success(`Pruned ${res.deleted} memory item(s) for project (${res.project_hash || projectFilter}).`);
  } else {
    const res = personaMemory.pruneMemories({}, DB_PATH);
    success(`Pruned ${res.deleted} episodic memory item(s) from database.`);
  }
}

async function cmdDataPrune(args: string[] = []) {
  if (!fileExists(DB_PATH)) {
    error('SQLite database not found.');
    return;
  }
  try {
    let projectFilter = null;
    for (let i = 0; i < args.length; i++) {
      if ((args[i] === '--project' || args[i] === '-p') && args[i + 1]) {
        projectFilter = args[++i];
      }
    }

    if (args.includes('--memories') || args.includes('memories') || args.includes('--memory') || projectFilter) {
      pruneMemoriesByArgs(projectFilter || undefined);
    }

    const retentionIdx = args.findIndex(a => a === '--retention' || a === '--days');
    const hasRetention = retentionIdx !== -1 && args[retentionIdx + 1];
    const retentionDays = hasRetention ? (parseInt(args[retentionIdx + 1], 10) || 90) : null;

    info('Pruning database (clearing session history, old usage logs)...');
    const sizeBefore = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    if (hasRetention) {
      const { pruneToolCalls } = require('../../src/tools_savings_logger');
      pruneToolCalls(retentionDays, DB_PATH);
    }
    const { getDb } = require('../../src/db');
    const conn = getDb(DB_PATH);
    try {
      if (!hasRetention) {
        conn.prepare("DELETE FROM tool_calls;").run();
      }
      conn.prepare("DELETE FROM active_sessions;").run();
      conn.exec("VACUUM");
    } finally {
      try { conn.close(); } catch (_) { /* already closed */ }
    }
    const sizeAfter = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    const saved = Math.max(sizeBefore - sizeAfter, 0);

    const searxngSavedBytes = pruneSearxngLogs();
    const totalSavedBytes = saved + searxngSavedBytes;
    const sizeBeforeMb = (sizeBefore / (1024 * 1024)).toFixed(2);
    const sizeAfterMb = (sizeAfter / (1024 * 1024)).toFixed(2);
    const savedMb = (totalSavedBytes / (1024 * 1024)).toFixed(2);

    success('Successfully pruned active session mappings, usage logs, and SearXNG logs/caches!');
    log(`  ${C.bold}Size Before:${C.reset} ${sizeBeforeMb} MB`);
    log(`  ${C.bold}Size After:${C.reset}  ${sizeAfterMb} MB`);
    log(`  ${C.bold}Disk Reclaimed:${C.reset} ${C.green}${savedMb} MB${C.reset}`);
  } catch (err) {
    error(`Failed to prune database: ${messageOf(err)}`);
  }
}

async function cmdDataVacuum() {
  if (!fileExists(DB_PATH)) {
    error('SQLite database not found.');
    return;
  }
  try {
    info('Vacuuming database (compressing SQLite files and reclaiming disk space)...');
    const sizeBefore = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    const { getDb } = require('../../src/db');
    const conn = getDb(DB_PATH);
    try { conn.exec("VACUUM"); } finally { try { conn.close(); } catch (_) { /* already closed */ } }
    const sizeAfter = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    const saved = Math.max(sizeBefore - sizeAfter, 0);

    const sizeBeforeMb = (sizeBefore / (1024 * 1024)).toFixed(2);
    const sizeAfterMb = (sizeAfter / (1024 * 1024)).toFixed(2);
    const savedMb = (saved / (1024 * 1024)).toFixed(2);

    success('Successfully vacuumed database!');
    log(`  ${C.bold}Size Before:${C.reset} ${sizeBeforeMb} MB`);
    log(`  ${C.bold}Size After:${C.reset}  ${sizeAfterMb} MB`);
    log(`  ${C.bold}Disk Reclaimed:${C.reset} ${C.green}${savedMb} MB${C.reset}`);
  } catch (err) {
    error(`Failed to vacuum database: ${messageOf(err)}`);
    process.exitCode = 1;
  }
}

async function cmdDataRebuildFts() {
  try {
    const { getConnection, rebuildAllFts } = require('../../src/db');
    const conn = getConnection(DB_PATH);
    try {
      const res = rebuildAllFts(conn);
      if (res.rebuilt) {
        success(`Successfully rebuilt FTS5 full-text indexes: ${res.tables.join(', ')}.`);
      } else {
        warn(`FTS5 rebuild skipped: ${res.reason || 'not supported'}.`);
      }
    } finally {
      try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
    }
  } catch (err) {
    error(`Failed to rebuild FTS5 indexes: ${messageOf(err)}`);
    process.exitCode = 1;
  }
}

async function cmdDataBackup(args: string[] = []) {
  try {
    const { backupDatabase } = require('../../src/db');
    const targetPath = args[0] || null;
    info('Creating online SQLite database backup...');
    const result = backupDatabase(targetPath, DB_PATH);
    const sizeMb = (result.sizeBytes / (1024 * 1024)).toFixed(2);
    success(`Successfully created database backup (${sizeMb} MB)!`);
    log(`  ${C.bold}Destination:${C.reset} ${result.targetPath}`);
    if (Array.isArray(result.sidecars) && result.sidecars.length > 0) {
      log(`  ${C.bold}Sidecars:${C.reset}    ${result.sidecars.join(', ')} (mode 0600)`);
    }
  } catch (err) {
    error(`Failed to create database backup: ${messageOf(err)}`);
    process.exitCode = 1;
  }
}

function _safeExportQuery<T>(fn: () => T, fallback: T, site: string): { value: T; error: string | null } {
  try {
    return { value: fn(), error: null };
  } catch (err) {
    require('@konoha/kernel').swallow(err, `data:export:${site}`);
    return { value: fallback, error: messageOf(err) };
  }
}

function buildExportMarkdown(conn: ConnLike) {
  const skillsQ = _safeExportQuery(() => conn.prepare("SELECT name, skill_name, type, tags, content, byte_size, line_count FROM skills ORDER BY name ASC").all(), [] as Array<Record<string, unknown>>, 'skills');
  const sessionsQ = _safeExportQuery(() => conn.prepare("SELECT client, workspace_root, session_id, last_active_at FROM active_sessions ORDER BY last_active_at DESC").all(), [] as Array<Record<string, unknown>>, 'sessions');
  const defaultStats = { count: 0, bytes_saved: 0, tokens_saved: 0 };
  const telemetryQ = _safeExportQuery(() => (conn.prepare("SELECT COUNT(*) as count, COALESCE(SUM(bytes_saved), 0) as bytes_saved, COALESCE(SUM(tokens_saved), 0) as tokens_saved FROM tool_calls").get() || defaultStats) as typeof defaultStats, defaultStats, 'tool_calls');
  const agentsQ = _safeExportQuery(() => conn.prepare("SELECT name, icon, model_tier, description FROM agents").all(), [] as Array<Record<string, unknown>>, 'agents');
  const brainQ = _safeExportQuery(() => (require('@konoha/domain') as { exportMemoryBrain: (o: Record<string, unknown>) => string }).exportMemoryBrain({ format: 'markdown', includeInactive: true, dbPath: DB_PATH }), '', 'memory_brain');

  let content = `# 🍃 Konoha Persona & Knowledge Export\n\nGenerated Database Dump: ${DB_PATH}\nThis file contains the structured skills, agent identities, and active sessions database.\n\n## 👤 Special Agent Village Roster\n`;
  content += agentsQ.error ? `Failed to load agents configuration from database: ${agentsQ.error}.\n` : agentsQ.value.map((a) => `- **${a.icon || '👤'} ${a.name}** (Model: ${a.model_tier}): ${a.description}\n`).join('');
  content += `\n## 📚 Indexed Reference Skills\n`;
  content += skillsQ.error ? `Failed to load indexed skills: ${skillsQ.error}.\n` : (!skillsQ.value.length ? `No skills currently indexed in the SQLite database.\n` : skillsQ.value.map((s) => `### 📦 ${s.name} (${s.type})\n- **Skill Group**: ${s.skill_name}\n- **Tags**: ${s.tags || ''}\n- **Size**: ${s.byte_size} bytes (${s.line_count} lines)\n\n#### Instruction Content:\n\`\`\`markdown\n${String(s.content ?? '').trim()}\n\`\`\`\n\n---\n\n`).join(''));
  content += `## 📊 Active Workspace Sessions\n`;
  content += sessionsQ.error ? `Failed to load active sessions: ${sessionsQ.error}.\n` : (!sessionsQ.value.length ? `No active workspace sessions recorded.\n` : `| Client | Workspace Root | Session ID | Last Active |\n| --- | --- | --- | --- |\n` + sessionsQ.value.map((sess) => `| ${sess.client} | ${sess.workspace_root} | ${sess.session_id} | ${sess.last_active_at} |\n`).join(''));
  content += `\n## 📉 Token Telemetry Summary\n`;
  content += telemetryQ.error ? `- **Error loading telemetry**: ${telemetryQ.error}\n\n` : `- **Total Tool Invocations**: ${telemetryQ.value.count || 0}\n- **Cumulative Bytes Saved**: ${telemetryQ.value.bytes_saved || 0} bytes\n- **Cumulative Tokens Saved**: ${telemetryQ.value.tokens_saved || 0} tokens\n\n`;
  content += brainQ.error ? `Failed to export persona memory brain: ${brainQ.error}.\n` : (brainQ.value ? `${brainQ.value}\n` : '');
  return content;
}

async function cmdDataExport() {
  if (!fileExists(DB_PATH)) {
    error('SQLite database not found.');
    process.exitCode = 1;
    return;
  }
  try {
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yy = String(now.getFullYear()).slice(-2);
    const ms = String(now.getMilliseconds()).padStart(3, '0');
    const filename = `konoha-persona-${dd}${mm}${yy}${ms}.md`;
    const exportPath = path.join(process.cwd(), filename);

    info(`Exporting database to Markdown at ${exportPath}...`);
    const { getDb } = require('../../src/db');
    const conn = getDb(DB_PATH);
    let content = '';
    try {
      content = buildExportMarkdown(conn);
    } finally {
      try { conn.close(); } catch (_) { /* already closed */ }
    }

    fs.writeFileSync(exportPath, content, 'utf-8');
    success(`Successfully exported database knowledge base to ${exportPath}!`);
  } catch (err) {
    error(`Failed to export database: ${messageOf(err)}`);
    process.exitCode = 1;
  }
}

function parseMemoryArgs(args: string[]) {
  let agentFilter = null;
  let projectFilter = null;
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--project' || args[i] === '-p') && args[i + 1]) {
      projectFilter = args[++i];
    } else if (!args[i].startsWith('-') && !agentFilter) {
      agentFilter = args[i];
    }
  }
  return { agentFilter, projectFilter };
}

async function cmdDataMemory(args: string[]) {
  if (!fileExists(DB_PATH)) {
    error('SQLite database not found.');
    return;
  }
  try {
    const { agentFilter, projectFilter } = parseMemoryArgs(args);
    const personaMemory = require('@konoha/domain').personaMemory;
    const mems = personaMemory.listMemories({
      agentName: agentFilter || null,
      projectPath: projectFilter || null,
      limit: 50,
      allSessions: true,
      dbPath: DB_PATH
    });
    const filterLabel = projectFilter ? `(Project: ${path.basename(projectFilter)})` : (agentFilter ? `(@${agentFilter})` : '');
    header(`🧠 Konoha Saved Persona Memories ${filterLabel}`);
    if (!mems || mems.length === 0) {
      log(`  ${C.dim}No saved memories found. Use ${C.cyan}konoha data add <agent> <content>${C.dim} to save rules/learnings.${C.reset}\n`);
      return;
    }
    mems.forEach((m: Record<string, unknown>, idx: number) => {
      const typeBadge = `[${String(m.memory_type ?? 'rule').toUpperCase()}]`;
      log(`  ${C.cyan}${idx + 1}.${C.reset} ${C.bold}@${m.agent_name}${C.reset} ${C.yellow}${typeBadge}${C.reset} ${C.bold}${m.title || ''}${C.reset} ${C.dim}(ID: ${m.id})${C.reset}`);
      log(`     ${m.content}`);
      if (m.tags) log(`     ${C.dim}Tags: ${m.tags}${C.reset}`);
      log('');
    });
    success(`Total: ${mems.length} saved memory item(s).`);
  } catch (err) {
    error(`Failed to retrieve persona memories: ${messageOf(err)}`);
  }
}

async function cmdDataAdd(args: string[]) {
  if (args.length < 2) {
    error('Usage: konoha data add <agent> <content> [--title <title>] [--type <type>] [--tags <tags>]');
    process.exitCode = 1;
    return;
  }
  const agent = args[0];
  let content = '';
  let title = '';
  let type = 'rule';
  let tags = '';
  let importance = 1;

  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--title' && i + 1 < args.length) {
      title = args[++i];
    } else if (args[i] === '--type' && i + 1 < args.length) {
      type = args[++i];
    } else if (args[i] === '--tags' && i + 1 < args.length) {
      tags = args[++i];
    } else if (args[i] === '--importance' && i + 1 < args.length) {
      importance = parseInt(args[++i], 10) || 1;
    } else {
      content += (content ? ' ' : '') + args[i];
    }
  }

  try {
    if (fileExists(DB_PATH)) {
      const personaMemory = require('@konoha/domain').personaMemory;
      const memId = personaMemory.saveMemory({
        agentName: agent,
        content,
        title,
        memoryType: type,
        tags,
        importance,
        dbPath: DB_PATH
      });
      success(`Saved persona memory for @${agent}! (ID: ${memId})`);
      log(`  ${C.bold}Content:${C.reset} ${content}\n`);
    } else {
      error('SQLite database not found.');
      process.exitCode = 1;
    }
  } catch (err) {
    error(`Failed to add persona memory: ${messageOf(err)}`);
    process.exitCode = 1;
  }
}

async function cmdDataSearch(args: string[]) {
  if (args.length === 0) {
    error('Usage: konoha data search <query> [--agent <name>]');
    process.exitCode = 1;
    return;
  }
  let query = '';
  let agentFilter = 'global';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--agent' && i + 1 < args.length) {
      agentFilter = args[++i];
    } else {
      query += (query ? ' ' : '') + args[i];
    }
  }

  try {
    if (fileExists(DB_PATH)) {
      const personaMemory = require('@konoha/domain').personaMemory;
      const mems = personaMemory.queryMemories({
        agentName: agentFilter,
        query,
        limit: 10,
        allSessions: true,
        dbPath: DB_PATH
      });
      header(`🔍 Search Results for "${query}"`);
      if (!mems || mems.length === 0) {
        log(`  ${C.dim}No matching memories found.${C.reset}\n`);
        return;
      }
      mems.forEach((m: Record<string, unknown>, idx: number) => {
        const typeBadge = `[${String(m.memory_type ?? 'rule').toUpperCase()}]`;
        log(`  ${C.cyan}${idx + 1}.${C.reset} ${C.bold}@${m.agent_name}${C.reset} ${C.yellow}${typeBadge}${C.reset} ${C.bold}${m.title || ''}${C.reset} ${C.dim}(ID: ${m.id})${C.reset}`);
        log(`     ${m.content}\n`);
      });
    } else {
      error('SQLite database not found.');
    }
  } catch (err) {
    error(`Failed to search persona memories: ${messageOf(err)}`);
  }
}

async function cmdDataDelete(args: string[]) {
  if (args.length === 0) {
    error('Usage: konoha data delete <id>');
    process.exit(1);
  }
  const memId = args[0];
  try {
    if (fileExists(DB_PATH)) {
      const personaMemory = require('@konoha/domain').personaMemory;
      const deleted = personaMemory.deleteMemory(memId, DB_PATH);
      if (deleted) {
        success(`Deleted memory item ID: ${memId}`);
      } else {
        warn(`Memory item ID "${memId}" not found.`);
      }
    } else {
      error('SQLite database not found.');
    }
  } catch (err) {
    error(`Failed to delete memory: ${messageOf(err)}`);
  }
}



/**
 * Verify the live database and report integrity, schema version and backup count.
 * Read-only: exits 1 when the database is not healthy so it can gate scripts.
 */
async function cmdDataCheck() {
  try {
    const { checkDatabase, findLatestVerifiedBackup } = require('@konoha/kernel').dbRecovery;
    if (!fs.existsSync(DB_PATH)) {
      error(`Database not found: ${DB_PATH}`);
      process.exit(1);
    }
    const result = checkDatabase(DB_PATH);
    log(`  ${C.bold}Database:${C.reset} ${DB_PATH}`);
    log(`  ${C.bold}Integrity:${C.reset} ${result.ok ? 'OK' : 'DAMAGED'}`);
    const appVersion = require(path.join(require('@konoha/kernel').resolvePackageRoot(__dirname), 'package.json')).version;
    log(`  ${C.bold}Schema:${C.reset} v${result.userVersion} (current v${result.schemaVersion})`);
    log(`  ${C.bold}App:${C.reset} v${appVersion}`);
    if (result.userVersion !== result.schemaVersion) {
      warn(`Schema version ${result.userVersion} does not match the expected v${result.schemaVersion}; run konoha migrate.`);
    }
    log(`  ${C.bold}Foreign keys:${C.reset} ${result.foreignKeyViolations} violation(s)`);
    log(`  ${C.bold}FTS5:${C.reset} ${result.ftsAvailable ? 'available' : 'missing'}`);
    const backup = findLatestVerifiedBackup(DB_PATH);
    log(`  ${C.bold}Backup:${C.reset} ${backup || 'none available'}`);
    if (result.ok) success('Database integrity check passed.');
    else error('Database integrity check failed.');
    if (!result.ok) process.exit(1);
  } catch (err) {
    error(`Failed to check database: ${messageOf(err)}`);
    process.exit(1);
  }
}

/**
 * Restore from a verified backup. Archives the current file before copying and
 * never initializes an empty database; a failed restore leaves the original intact.
 */
async function cmdDataRestore(args: string[] = []) {
  try {
    const { restoreDatabase } = require('@konoha/kernel').dbRecovery;
    if (!fs.existsSync(DB_PATH) && !args[0]) {
      error(`Database not found: ${DB_PATH}`);
      process.exit(1);
    }
    info('Verifying backup before restore...');
    const outcome = restoreDatabase({ dbPath: DB_PATH, backupPath: args[0] || undefined });
    if (!outcome.restored) {
      error(`Restore did not complete: ${outcome.details}`);
      process.exit(1);
    }
    success('Database restored from a verified backup.');
    log(`  ${C.bold}Source:${C.reset} ${outcome.source}`);
    if (outcome.archived) log(`  ${C.bold}Previous database preserved at:${C.reset} ${outcome.archived}`);
    if (Array.isArray(outcome.restoredSidecars) && outcome.restoredSidecars.length > 0) {
      log(`  ${C.bold}Sidecars:${C.reset} ${outcome.restoredSidecars.join(', ')} (mode 0600)`);
    }
  } catch (err) {
    error(`Failed to restore database: ${messageOf(err)}`);
    process.exit(1);
  }
}

export { cmdData, cmdDataCheck, cmdDataRestore, cmdDataHelp, cmdDataView, cmdDataPrune, cmdDataVacuum, cmdDataRebuildFts, cmdDataBackup, cmdDataExport, cmdDataMemory, cmdDataAdd, cmdDataSearch, cmdDataDelete };
