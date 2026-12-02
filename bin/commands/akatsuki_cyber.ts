
const { C, log, info, error, success, header } = require('../lib/format');

function _argValue(args: string[], flag: string): string | null {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
}

async function cmdAkatsukiCyberPack(subArgs: string[] = []) {
  const action = subArgs[0] ? subArgs[0].toLowerCase() : 'status';
  const cyberPack = require('@konoha/domain').cyberPack;
  const db = require('../../src/db');

  let conn = null;
  try {
    conn = db.getConnection(null, false);
  } catch (_) {
    conn = null;
  }

  try {
    if (action === 'status') {
      const status = cyberPack.status(conn);
      log('');
      header('AKATSUKI CYBER PACK');
      log(`  ${C.bold}State:${C.reset}      ${status.state}`);
      log(`  ${C.bold}Indexed:${C.reset}    ${status.rows} skills`);
      log(`  ${C.bold}Pack dir:${C.reset}   ${status.packDir}`);
      log(`  ${C.bold}Consent:${C.reset}    ${status.consent}`);
      log('');
      if (status.state !== 'opted-in') {
        info('Opt in with: konoha akatsuki cyber-pack install --confirm');
      }
      log('');
      return;
    }

    if (action === 'install') {
      const confirm = subArgs.includes('--confirm');
      log('');
      log(`  ${C.yellow}${cyberPack.CONSENT_TEXT}${C.reset}`);
      log('');
      const result = await cyberPack.install({
        confirm,
        conn,
        archivePath: _argValue(subArgs, '--archive'),
        manifestPath: _argValue(subArgs, '--manifest'),
        version: _argValue(subArgs, '--version'),
        log: (msg: string) => log(`  ${C.green}✓${C.reset} ${msg}`)
      });
      success(`Cyber pack ${result.version} installed. Run "konoha migrate" to index it.`);
      log('');
      return;
    }

    if (action === 'remove') {
      const result = cyberPack.remove({ conn, log: (msg: string) => log(`  ${C.cyan}•${C.reset} ${msg}`) });
      success(`Cyber pack removed (${result.removedRows} rows, ${result.removedChunks} chunks).`);
      log('');
      return;
    }

    error(`Unknown cyber-pack action "${action}". Supported: status, install --confirm, remove`);
    process.exitCode = 1;
  } finally {
    try { if (conn) conn.close(); } catch (_) { /* ignore */ }
  }
}

function cmdAkatsukiHelp() {
  log(`
${C.bold}Usage:${C.reset}
  konoha akatsuki <subcommand>

${C.bold}Subcommands:${C.reset}
  ${C.cyan}status${C.reset}                          Show Akatsuki security controls, engine, mode, env, and lab status
  ${C.cyan}init [--engine auto|docker|lxc|both]${C.reset} Initialize sandbox containers across auto-detected engines
  ${C.cyan}tools [list|search <query>|custom]${C.reset}   Query Kali tool catalog (360+ tools) or custom profiles
  ${C.cyan}mode [blue|red]${C.reset}                 Switch between defensive Blue-Team and offensive Red-Team mode
  ${C.cyan}env [docker|lxc]${C.reset}                View or set container execution environment (docker / lxc)
  ${C.cyan}enable${C.reset}                          Alias for "mode red" (automated sandbox setup)
  ${C.cyan}disable${C.reset}                         Alias for "mode blue" (stop sandbox and fail-closed)
  ${C.cyan}redteam enable${C.reset}                  Alias for "mode red"
  ${C.cyan}redteam disable${C.reset}                 Alias for "mode blue"
  ${C.cyan}cyber-pack [status|install|remove]${C.reset} Opt-in red-team skill pack (never bundled; requires --confirm)

${C.bold}Security Policy:${C.reset}
  Red-Team execution is strictly confined to the ${C.bold}akatsuki-lab${C.reset} container.
  Direct host execution is strictly denied.
  The cyber pack is opt-in, fetched from a signed release asset, and indexed only after consent.
  Toggles and modes are CLI/TUI exclusive and hidden from the Web UI.
`);
}

export { cmdAkatsukiCyberPack, cmdAkatsukiHelp };
