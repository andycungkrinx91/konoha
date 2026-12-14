
/**
 * bin/commands/version.js — CLI Version Reporting & Registry Update Checks.
 */

import { messageOf } from '../lib/cli_types.js';

const { C, log, header } = require("../lib/format");
const { resolveInstalledVersion, getLatestVersion } = require('../lib/upgrade_registry');
const { semverCompare } = require('../lib/upgrade_verify');


function cmdVersionHelp() {
  log(`
${C.cyan}konoha version${C.reset} — Display current version and check for updates from npm registry

${C.bold}USAGE${C.reset}
  konoha version

${C.bold}EXAMPLES${C.reset}
  konoha version
`);
}

async function cmdVersion(args: string[] = []): Promise<void> {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdVersionHelp();
    return;
  }
  const currentVersion = resolveInstalledVersion();

  header('✨ Konoha Version');
  log(`  ${C.bold}Current Version:${C.reset}  ${C.green}${currentVersion}${C.reset}\n`);

  const skipRemoteCheck = Array.isArray(args) && args.includes('--no-check');
  if (skipRemoteCheck) {
    return;
  }

  const { startSpinner } = require("../lib/prompt");
  const bypassCache = Array.isArray(args) && args.includes('--refresh');
  const spinner = startSpinner('Checking for latest release from npm registry...');
  try {
    const latestVersion = await getLatestVersion({ bypassCache });
    const cleanLatest = latestVersion.replace(/^v/, '');
    const cleanCurrent = currentVersion.replace(/^v/, '');
    const cmp = semverCompare(cleanLatest, cleanCurrent);

    if (cmp > 0) {
      spinner.warn(`Update available! Latest: ${C.green}${cleanLatest}${C.reset} (current: ${C.yellow}${cleanCurrent}${C.reset})`);
      log('');
      log(`  To upgrade to the latest version, run:`);
      log(`    ${C.cyan}konoha upgrade${C.reset}`);
      log('');
    } else {
      spinner.success(`You are already running the latest version of Konoha (${currentVersion}).`);
    }
  } catch (err) {
    spinner.error(`Failed to check for updates: ${messageOf(err)}`);
  }
}



export { cmdVersion, cmdVersionHelp };
