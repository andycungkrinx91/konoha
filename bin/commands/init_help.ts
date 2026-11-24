
const { C, header, log, success, error } = require('../lib/format');

function cmdInitHelp() {
  header('Konoha Installer Help');
  log(`
  Usage: konoha init [options]

  Initializes the Konoha environment:
  1. Checks requirements (Node.js >= 24, uv for Python tools).
  2. Creates ~/.konoha directory structure.
  3. Copies runtime and migration files.
  4. Discovers skills directories (~/.agents/skills).
  5. Seeds canonical subagent skills and builds their vector embeddings (~/.konoha/konoha.db).
  6. Registers Konoha & Aislop MCP tools with your AI coding assistants.
  7. Configures multi-agent team rules (Antigravity, Cursor, Claude Code, OpenCode, Codex, Pi, OMP).

  Options:
    -h, --help               Show this help message
    -y, --yes                Auto-approve all confirmation prompts (non-interactive)
    --force                  Reinstall and refresh runtime files
    --client=<name>          Append Konoha config into specific client (cursor, claude, opencode, omp, codex, pi, antigravity, commandcode, all)
    --project                Deprecated no-op (Konoha configures global user harness settings only)
    --no-project             Skip project-level configuration updates (always enforced)
    --with-red-team          Opt in to the cyber pack (offensive/dual-use reference
                             material; fetched from a release asset, sha256-verified)
    --no-embed               Skip vector embedding of skills (search stays keyword-only
                             until you run "konoha migrate")
  `);
}

async function installCyberPackAfterInit() {
  const cyberPack = require('../../src/cyber_pack');
  const db = require('../../src/db');
  header('🔴 Opting In To The Cyber Pack');
  log(`  ${C.yellow}${cyberPack.CONSENT_TEXT}${C.reset}\n`);
  let conn = null;
  try {
    conn = db.getConnection(null, false);
    const result = await cyberPack.install({ confirm: true, conn, log: (m: string) => log(`  ${C.green}✓${C.reset} ${m}`) });
    success(`Cyber pack ${result.version} installed. Run "konoha migrate" to index it.`);
  } catch (e) {
    const _msg = e instanceof Error ? e.message : String(e);
    error(`Cyber pack install failed: ${_msg}`);
    process.exitCode = 1;
  } finally {
    try { if (conn) conn.close(); } catch (_) { /* ignore */ }
  }
}

export { cmdInitHelp, installCyberPackAfterInit };
