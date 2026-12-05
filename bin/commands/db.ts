
/**
 * bin/commands/db.js — SQLite Database Health, Integrity Checks & Recovery.
 *
 * Subcommands:
 * - check: Run PRAGMA integrity_check and quick_check on target DB.
 * - restore: Restore database from verified backup or salvage damaged tables.
 */

const fs = require('fs');
const path = require('path');
const { DB_PATH } = require('../lib/paths');
const { C, log, info, error, success, chidoriTransition } = require('../lib/format');
const { backupDatabase } = require('@konoha/kernel');
const { checkIntegrity, restoreDatabase, validateDatabasePath } = require('@konoha/kernel').dbRecovery;

function cmdDbHelp() {
  log(`
${C.cyan}konoha db${C.reset} — SQLite database integrity diagnostics and disaster recovery

${C.bold}USAGE${C.reset}
  konoha db <subcommand> [path] [options]

${C.bold}SUBCOMMANDS${C.reset}
  ${C.cyan}check [path]${C.reset}                         Perform PRAGMA integrity and quick checks.
  ${C.cyan}backup [path] [--to <bcp>] [--force]${C.reset}   Create online SQLite backup + vault sidecars.
  ${C.cyan}restore [path] [--from <bcp>] [--force]${C.reset}  Restore from verified backup or salvage tables.

${C.bold}OPTIONS${C.reset}
  ${C.cyan}--from, -b <backupPath>${C.reset}   Explicit path to a verified backup snapshot.
  ${C.cyan}--to, -o <backupPath>${C.reset}     Explicit destination path for \`konoha db backup\`.
  ${C.cyan}--force, -f${C.reset}               Force overwrite of destination database.

${C.bold}EXAMPLES${C.reset}
  ${C.dim}1. Check default database integrity:${C.reset}
     konoha db check

  ${C.dim}2. Check custom database file:${C.reset}
     konoha db check /path/to/database.db

  ${C.dim}3. Restore database from latest automatic backup:${C.reset}
     konoha db restore

  ${C.dim}4. Restore database from specific backup snapshot:${C.reset}
     konoha db restore /path/to/database.db --from /path/to/snapshot.db --force
`);
}

function resolveCheckTargetArg(args: string[] = []): string {
  if (!args || args.length === 0) return DB_PATH;
  const raw = args[0] === '--' ? args[1] : args[0];
  if (!raw) return DB_PATH;
  if (args[0] !== '--' && raw.startsWith('-')) {
    error(`Invalid option or leading-hyphen path without '--': ${raw}`);
    process.exit(1);
  }
  const v = validateDatabasePath(raw, { mustExist: false, requireDbExtension: true });
  if (!v.ok) {
    error(`Invalid database path (${v.code}): ${v.reason}`);
    process.exit(1);
  }
  return v.resolved;
}

async function cmdDbCheck(args: string[] = []): Promise<void> {
  const targetDb = resolveCheckTargetArg(args);
  info(`Checking database integrity for: ${targetDb}`);

  if (!fs.existsSync(targetDb)) {
    error(`Database file does not exist: ${targetDb}`);
    process.exit(1);
  }

  const result = checkIntegrity(targetDb);
  if (result.ok) {
    success(`Database integrity verified: ${targetDb}`);
    log(`  ${C.bold}Status:${C.reset}  ${C.green}HEALTHY (PRAGMA integrity_check passed)${C.reset}\n`);
    process.exit(0);
  } else {
    error(`Database corruption detected in: ${targetDb}`);
    log(`  ${C.bold}Status:${C.reset}  ${C.red}${result.status}${C.reset}`);
    result.details.forEach((d: string) => log(`  ${C.red}✖ ${d}${C.reset}`));
    log(`\nRun ${C.cyan}konoha db restore ${targetDb}${C.reset} to restore from verified backup.\n`);
    process.exit(1);
  }
}

interface RestoreArgs {
  targetDb: string;
  backupPath: string | null;
  force: boolean;
}

function parseRestoreArgs(args: string[] = []): RestoreArgs {
  let rawTarget = null;
  let rawBackup = null;
  let force = false;
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && (arg === '--from' || arg === '-b')) {
      if (!args[i + 1]) {
        error(`Option ${arg} requires a backup path.`);
        process.exit(1);
      }
      rawBackup = args[++i];
    } else if (!afterDoubleDash && (arg === '--force' || arg === '-f')) {
      force = true;
    } else if (!afterDoubleDash && arg.startsWith('-')) {
      error(`Unknown option for db restore: ${arg}`);
      process.exit(1);
    } else if (!rawTarget) {
      rawTarget = arg;
    }
  }

  const targetDb = rawTarget || DB_PATH;
  const vTarget = validateDatabasePath(targetDb, { mustExist: false, requireDbExtension: true });
  if (!vTarget.ok) {
    error(`Invalid target database path (${vTarget.code}): ${vTarget.reason}`);
    process.exit(1);
  }

  let backupPath = null;
  if (rawBackup) {
    const vBackup = validateDatabasePath(rawBackup, { mustExist: false, requireDbExtension: true });
    if (!vBackup.ok) {
      error(`Invalid backup path (${vBackup.code}): ${vBackup.reason}`);
      process.exit(1);
    }
    backupPath = vBackup.resolved;
  }

  return { targetDb: vTarget.resolved, backupPath, force };
}

function parseBackupArgs(args: string[] = []): { targetDb: string; outputPath: string; force: boolean } {
  let rawTargetDb: string | null = null;
  let rawOutputPath: string | null = null;
  let force = false;
  let endOfFlags = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (endOfFlags) {
      if (!rawTargetDb) rawTargetDb = arg;
      continue;
    }
    if (arg === '--') {
      endOfFlags = true;
      continue;
    }
    if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (arg === '--to' || arg === '-o') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        error(`Option ${arg} requires a destination backup path.`);
        process.exit(1);
      }
      rawOutputPath = next;
      i++;
    } else if (arg.startsWith('--to=')) {
      rawOutputPath = arg.slice('--to='.length);
    } else if (arg.startsWith('-')) {
      error(`Unknown option for db backup: ${arg}`);
      process.exit(1);
    } else if (!rawTargetDb) {
      rawTargetDb = arg;
    }
  }

  const vSource = validateDatabasePath(rawTargetDb || DB_PATH, { mustExist: true });
  if (!vSource.ok) {
    error(`Invalid source database path (${vSource.code}): ${vSource.reason}`);
    process.exit(1);
  }

  const defaultOut = path.join(path.dirname(vSource.resolved), 'backups', `konoha_backup_${Date.now()}.db`);
  const vOut = validateDatabasePath(rawOutputPath || defaultOut, { mustExist: false });
  if (!vOut.ok) {
    error(`Invalid backup destination path (${vOut.code}): ${vOut.reason}`);
    process.exit(1);
  }

  return { targetDb: vSource.resolved, outputPath: vOut.resolved, force };
}

async function cmdDbBackup(args: string[] = []): Promise<void> {
  const { targetDb, outputPath, force } = parseBackupArgs(args);
  info(`Creating SQLite backup + vault sidecars for: ${targetDb}`);
  try {
    const result = backupDatabase(outputPath, targetDb, force);
    success('Database backup created.');
    log(`  ${C.bold}Source:${C.reset}   ${targetDb}`);
    log(`  ${C.bold}Backup:${C.reset}   ${result.targetPath}`);
    log(`  ${C.bold}Size:${C.reset}     ${result.sizeBytes} bytes`);
    if (Array.isArray(result.sidecars) && result.sidecars.length > 0) {
      log(`  ${C.bold}Sidecars:${C.reset} ${result.sidecars.join(', ')} (mode 0600)`);
    }
    log('');
    process.exit(0);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error(`Database backup error: ${msg}`);
    process.exit(1);
  }
}

async function cmdDbRestore(args: string[] = []): Promise<void> {
  const { targetDb, backupPath, force } = parseRestoreArgs(args);

  info(`Initiating database recovery protocol for: ${targetDb}`);
  try {
    const result = restoreDatabase({
      dbPath: targetDb,
      backupPath,
      force
    });

    if (result.restored) {
      success('Database recovery successful!');
      log(`  ${C.bold}Method:${C.reset}   ${result.method}`);
      log(`  ${C.bold}Source:${C.reset}   ${result.source}`);
      log(`  ${C.bold}Target:${C.reset}   ${result.target}`);
      if (result.archived) {
        log(`  ${C.bold}Archived:${C.reset} ${result.archived}`);
      }
      if (Array.isArray(result.restoredSidecars) && result.restoredSidecars.length > 0) {
        log(`  ${C.bold}Sidecars:${C.reset} ${result.restoredSidecars.join(', ')} (mode 0600)`);
      }
      log(`  ${C.bold}Details:${C.reset}  ${result.details}\n`);
      process.exit(0);
    } else {
      error('Database recovery failed.');
      log(`  ${C.bold}Details:${C.reset} ${result.details}`);
      if (result.archived) {
        log(`  ${C.bold}Preserved file:${C.reset} ${result.archived}\n`);
      }
      process.exit(1);
    }
  } catch (err) {
    const _msg = err instanceof Error ? err.message : String(err);
    error(`Database restore error: ${_msg}`);
    process.exit(1);
  }
}

async function cmdDb(args: string[] = []): Promise<void> {
  await chidoriTransition('db');
  const subcommand = args[0];
  const subArgs = args.slice(1);

  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    cmdDbHelp();
    process.exit(0);
  }

  switch (subcommand) {
    case 'check':
      await cmdDbCheck(subArgs);
      break;
    case 'backup':
      await cmdDbBackup(subArgs);
      break;
    case 'restore':
      await cmdDbRestore(subArgs);
      break;
    default:
      error(`Unknown db subcommand: ${subcommand}`);
      cmdDbHelp();
      process.exit(1);
  }
}

export { cmdDb, cmdDbHelp, cmdDbCheck, cmdDbBackup, cmdDbRestore };
