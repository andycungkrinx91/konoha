
/**
 * bin/commands/clean.js — Purge Stale Runtime Files, Temp Artifacts & Vacuum.
 */

const { C, log, warn, header } = require("../lib/format");
const { startSpinner } = require("../lib/prompt");
const deployUtils = require("../../src/deploy_utils");
const { reconcileGlobalCommand } = require("../lib/runtime_install");
const { migrateLegacyClientConfigPaths } = require("./doctor_clients");


function cmdCleanHelp() {
  header('🧹 Konoha Clean Help');
  log(`
${C.bold}DESCRIPTION${C.reset}
  Clean stale runtime artifacts, legacy databases, dead PIDs, old backups,
  and orphaned modules from ~/.konoha/ to reclaim disk space.

${C.bold}USAGE${C.reset}
  konoha clean [options]

${C.bold}OPTIONS${C.reset}
  ${C.cyan}--no-vacuum${C.reset}   Skip SQLite database VACUUM and WAL truncation.
  ${C.cyan}--help, -h${C.reset}    Show this help message.

${C.bold}EXAMPLES${C.reset}
  konoha clean
`);
}

function printPurgedArtifacts(details: string[] | null | undefined): void {
  if (!details || details.length === 0) return;
  log(`\n${C.dim}Purged artifacts:${C.reset}`);
  details.slice(0, 20).forEach((d: string) => log(`  ${C.dim}- ${d}${C.reset}`));
  if (details.length > 20) {
    log(`  ${C.dim}...and ${details.length - 20} more files.${C.reset}`);
  }
}

async function cmdClean(args: string[] = []) {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdCleanHelp();
    return;
  }
  header('🧹 Cleaning Konoha Runtime');
  const spinner = startSpinner('Cleaning stale runtime files from ~/.konoha/...');
  try {
    // Migrate legacy client configs and global ~/.local/bin/konoha shims before
    // pruning legacy ~/.konoha/bin/ and ~/.konoha/*.js files so clean never breaks them.
    try { migrateLegacyClientConfigPaths(); } catch { /* best-effort */ }
    try { reconcileGlobalCommand(); } catch { /* best-effort */ }
    const cleanResult = deployUtils.cleanKonohaRuntimeDir({
      silent: false,
      vacuumDatabase: !args.includes('--no-vacuum'),
    });
    const mb = (cleanResult.reclaimedBytes / (1024 * 1024)).toFixed(2);
    const quarantinedDetails = (cleanResult.details || []).filter((d: string) => d.includes('(quarantined'));
    if (cleanResult.purgedFiles > 0) {
      spinner.success(`Cleaned ${cleanResult.purgedFiles} stale files (${mb} MB reclaimed) from ~/.konoha/`);
      printPurgedArtifacts(cleanResult.details);
    } else if (quarantinedDetails.length > 0) {
      spinner.success(`Quarantined ${quarantinedDetails.length} legacy runtime directory(s) to backups/.`);
      printPurgedArtifacts(cleanResult.details);
    } else {
      spinner.success('~/.konoha/ runtime is already clean.');
    }
    for (const q of quarantinedDetails) {
      warn(`Quarantined legacy directory: ${q}`);
    }
    if (cleanResult.errors && cleanResult.errors.length > 0) {
      cleanResult.errors.forEach((e: string) => warn(`Cleanup notice: ${e}`));
    }
    try {
      const wsResult = deployUtils.pruneWorkspacePollution(process.cwd());
      if (wsResult.removed.length > 0) {
        log(`\n${C.dim}Cleaned ${wsResult.removed.length} workspace client/skill pollution item(s):${C.reset}`);
        wsResult.removed.slice(0, 10).forEach((p: string) => log(`  ${C.dim}- ${p}${C.reset}`));
      }
    } catch (_) { /* best-effort */ }
  } catch (err) {
    const _msg = err instanceof Error ? err.message : String(err);
    spinner.error(`Failed to clean ~/.konoha/: ${_msg}`);
  }
}



export { cmdClean, cmdCleanHelp, };
