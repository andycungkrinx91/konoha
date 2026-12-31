
/**
 * bin/commands/help.js — Educational CLI Help Menu & Command Catalog.
 */

const { C, log, drawLogo } = require("../lib/format");
const { UI_PORT } = require("../lib/paths");


async function cmdHelp() {
  drawLogo(false); // Print static logo for help menu
  
  log(`
  ${C.bold}🍃 Welcome to Konoha — The Ninja Agent Village Management Tool! 🍃${C.reset}
  ${C.dim}========================================================================
  Konoha helps you manage a team of specialized AI subagents (Ninjas) across
  Antigravity IDE/CLI, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, and OMP.
  It stores agent "skills" (instructions, rules, scripts) in a local SQLite FTS5
  database and exposes them via a searchable MCP server, providing massive token
  savings (~60-90%) while keeping agents highly capable.
  ========================================================================${C.reset}

${C.bold}USAGE${C.reset}
  konoha <command> [options]

${C.bold}CORE COMMANDS${C.reset}
  ${C.cyan}agent${C.reset}             👤 Configure Ninja subagents (list, create, toggle skills, models config, delete, status).
  ${C.cyan}akatsuki${C.reset}          ⚔️  Manage Red-Team/Blue-Team security lab operations, sandboxes, and tooling.
  ${C.cyan}auth${C.reset}              🔐 Manage web console authentication credentials and password reset.
  ${C.cyan}bridge${C.reset}            🌉 Manage Konoha Bridge Router (status, list, create, delete, enable, disable).
  ${C.cyan}clean${C.reset}             🧹 Clean stale backups, dead PIDs, and reclaim disk space in ~/.konoha.
  ${C.cyan}code${C.reset}              🔎 Inspect or refresh the native AST + FTS5 code-intelligence index.
  ${C.cyan}config${C.reset}            ⚙️  View and manage CLI configurations (list, get, set, unset).
  ${C.cyan}cve${C.reset}               🛡️  Query local CVE intelligence, severity lists, and hybrid FTS5/vector indexer.
  ${C.cyan}data${C.reset}              🧠 Manage SQLite active session history, persona memories, and database size.
  ${C.cyan}db${C.reset}                🛠️  SQLite database integrity checks and disaster recovery (check, restore).
  ${C.cyan}detect-ai${C.reset}         🛡️  Scan website URL or project files for AI fingerprints (Human-Built Index).
  ${C.cyan}detect-docs${C.reset}       📄 Scan documents or text with local structure and writing-pattern heuristics.
  ${C.cyan}dev, run${C.reset}          ⚡ Launch live dev server with real-time browser preview (konoha run dev, --once, --no-open).
  ${C.cyan}doctor${C.reset}            🩺 Run environment diagnostics to detect/fix integration issues.
  ${C.cyan}embed${C.reset}             ⚡ Rebuild vector embeddings for all skills (implies --rebuild-embeddings).
  ${C.cyan}help, -h${C.reset}          ❓ Show this educational help menu and command catalog.
  ${C.cyan}init${C.reset}              🚀 Setup MCP servers, migrate local skills, and configure supported clients.
  ${C.cyan}leak-check${C.reset}        🛡️  Scan local session/task artifacts for leaked credentials and manage quarantine latches.
  ${C.cyan}migrate${C.reset}           🔄 Re-index/migrate your custom skills database (run after editing skills).
  ${C.cyan}mode${C.reset}              Switch HITL (gates ask) vs YOLO (both gates skipped).
  ${C.cyan}project${C.reset}           📁 Manage persistent project workspaces, detected stacks, and invariants.
  ${C.cyan}queue${C.reset}             📬 Background task prompt queue and execution worker.
  ${C.cyan}reinstall${C.reset}         🔄 Force clean re-installation and replace existing configuration (implies --force).
  ${C.cyan}run-agent${C.reset}         🥷 Execute a single Ninja subagent via CLI bridge with mandatory Kage review.
  ${C.cyan}savings${C.reset}           📊 View your total token savings (Today, 7 days, All time).
  ${C.cyan}search${C.reset}            🔍 Zero-API-key multi-source web search (SearXNG, DuckDuckGo, Wikipedia).
  ${C.cyan}service${C.reset}           ⚙️  Manage background system daemon service (systemd / launchd) for Web UI.
  ${C.cyan}skill${C.reset}             📚 Manage skills (list installed, search the public registry, add/remove).
  ${C.cyan}soul${C.reset}              🔥 Display Ninja's Soul doctrine, tenets, and archetype spirits.
  ${C.cyan}status${C.reset}            🩺 Check installation health, database size, and loaded skills.
  ${C.cyan}task${C.reset}              📋 Native SDLC governance tasks, readiness gates, and audits.
  ${C.cyan}telegram${C.reset}          ✈️  Manage Telegram bot task reporting and two-way remote prompting.
  ${C.cyan}test${C.reset}              🧪 Perform verification tests on the MCP server.
  ${C.cyan}tui${C.reset}               🥷 Launch interactive Terminal User Interface (TUI) for subagents and skills.
  ${C.cyan}ui${C.reset}                 🌐 Run the local Web Configuration UI in the foreground (start, build; port ${UI_PORT}).
  ${C.cyan}uninstall${C.reset}         🗑️  Safely remove Konoha MCP server (leaves custom skill files intact).
  ${C.cyan}upgrade${C.reset}          🔄 Upgrade Konoha CLI to the latest version from npm registry.
  ${C.cyan}vault${C.reset}             🔐 Zero-Leakage Credential Vault TUI, CLI & brokered execution (list, add, run, audit).
  ${C.cyan}version, -v${C.reset}       ✨ Display current version and check for updates from npm registry.
  ${C.cyan}webhook, webhooks${C.reset}           🔗 Manage outbound webhook integrations (Bearer, API Key, JWT).
  ${C.cyan}yamanaka${C.reset}          🎨 Generate 2D anime or 3D assets with curated studio presets.

${C.bold}GLOBAL OPTIONS${C.reset}
  ${C.dim}--force${C.reset}            Force clean re-installation (used with init).
  ${C.dim}--skills-dir${C.reset}       Specify a custom directory to scan for skill folders (used with migrate).
  ${C.dim}--clean${C.reset}            Clean stale records before re-indexing (used with migrate).

${C.bold}QUICK-START EXAMPLES FOR BEGINNERS${C.reset}
  ${C.dim}1. Setup everything for the first time:${C.reset}
     pnpm dlx konoha-mcp init  # (or: npm install -g konoha-mcp && konoha init)

  ${C.dim}2. Re-index skills & synchronize vector embeddings (init already embeds;${C.reset}
  ${C.dim}   run this after bulk skill changes or a --no-embed install):${C.reset}
     konoha migrate --clean --rebuild-embeddings  # (or: konoha embed)

  ${C.dim}3. Verify MCP server connection:${C.reset}
     konoha test

  ${C.dim}4. Search for a custom skill on the registry and install it:${C.reset}
     konoha skill search golang

  ${C.dim}5. Interactively configure subagent skills or explore TUI:${C.reset}
     konoha tui                  # (or: konoha agent list --tui)
     konoha agent skill genin   # (interactive skill assignment)
     konoha agent models        # (interactive model selection)

  ${C.dim}6. View byte-weighted token savings metrics:${C.reset}
     konoha savings

  ${C.dim}7. Inspect database storage and session history:${C.reset}
     konoha data view

  ${C.dim}8. Scan a website or document for AI markers:${C.reset}
     konoha detect-ai https://example.com
     konoha detect-docs report.pdf

  ${C.dim}9. Configure Telegram remote task notifications:${C.reset}
     konoha telegram config --token <BOT_TOKEN> --chat-id <CHAT_ID>
     konoha telegram test
`);
}




export { cmdHelp, };
