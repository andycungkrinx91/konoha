#!/usr/bin/env node
'use strict';

/**
 * Generate a transient CommonJS forwarder at `bin/cli.js` strictly during
 * `pnpm pack` (`prepack` -> `postpack`) so already-published v2.2.25 upgraders
 * locate the new v2.2.26 package root, verify `dist/bin/cli.js`, and complete
 * the runtime/shim transition without leaving a legacy JS shim in the repo.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PACK_BRIDGE_MARKER = '// @konoha-generated-v25-pack-bridge';

function buildV25BridgeScriptSource(): string {
  return [
    '#!/usr/bin/env node',
    PACK_BRIDGE_MARKER,
    "'use strict';",
    '',
    "const fs = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "const { spawnSync } = require('node:child_process');",
    '',
    'const PKG_NAMES = ["konoha-mcp", "konoha"];',
    '',
    'function resolveDirectCandidate(rootDir) {',
    '  if (!rootDir) return null;',
    '  const resolved = path.resolve(rootDir);',
    '  const cli = path.join(resolved, "dist", "bin", "cli.js");',
    '  return fs.existsSync(cli) ? { root: resolved, cli } : null;',
    '}',
    '',
    'function collectNodeModulesPkg(baseModulesDir, out) {',
    '  if (!baseModulesDir || !fs.existsSync(baseModulesDir)) return;',
    '  for (const name of PKG_NAMES) out.push(path.join(baseModulesDir, name));',
    '}',
    '',
    'function collectPnpmHashedRoots(storeRoot, out) {',
    '  if (!storeRoot || !fs.existsSync(storeRoot)) return;',
    '  const bases = [storeRoot, path.join(storeRoot, "global")];',
    '  for (const base of bases) {',
    '    let entries = [];',
    '    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }',
    '    for (const entry of entries) {',
    '      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;',
    '      collectNodeModulesPkg(path.join(base, entry.name, "node_modules"), out);',
    '    }',
    '  }',
    '}',
    '',
    'function probePkgManagerRoot(cmd) {',
    '  if (!/^[a-zA-Z0-9._-]+$/.test(String(cmd))) return null;',
    '  const isWin = process.platform === "win32";',
    '  try {',
    '    const res = isWin',
    '      ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `""${cmd}.cmd" "root" "-g""`], { encoding: "utf8", timeout: 10000, windowsVerbatimArguments: true, windowsHide: true })',
    '      : spawnSync(cmd, ["root", "-g"], { encoding: "utf8", timeout: 10000 });',
    '    const out = String(res.stdout || "").trim().split(/\\r?\\n/).filter(Boolean).pop();',
    '    return out || null;',
    '  } catch {',
    '    return null;',
    '  }',
    '}',
    '',
    'function findInstalledDistCli() {',
    '  const local = resolveDirectCandidate(path.resolve(__dirname, ".."));',
    '  if (local) return local;',
    '  const envCandidates = [',
    '    process.env.KONOHA_UPGRADE_SOURCE_ROOT,',
    '    process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT',
    '  ];',
    '  for (const envRoot of envCandidates) {',
    '    const hit = resolveDirectCandidate(envRoot);',
    '    if (hit) return hit;',
    '  }',
    '  const candidates = [];',
    '  const isWin = process.platform === "win32";',
    '  const execModules = isWin',
    '    ? path.resolve(process.execPath, "..", "node_modules")',
    '    : path.resolve(process.execPath, "..", "..", "lib", "node_modules");',
    '  collectNodeModulesPkg(execModules, candidates);',
    '  for (const p of [process.env.NPM_CONFIG_PREFIX, process.env.npm_config_prefix, process.env.PREFIX, process.env.PNPM_HOME]) {',
    '    if (!p) continue;',
    '    collectNodeModulesPkg(path.join(p, "lib", "node_modules"), candidates);',
    '    collectNodeModulesPkg(path.join(p, "node_modules"), candidates);',
    '    collectPnpmHashedRoots(p, candidates);',
    '  }',
    '  const homeDir = process.env.HOME || process.env.USERPROFILE || os.homedir();',
    '  if (isWin) {',
    '    const appData = process.env.APPDATA || path.join(homeDir, "AppData", "Roaming");',
    '    const localAppData = process.env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");',
    '    collectNodeModulesPkg(path.join(appData, "npm", "node_modules"), candidates);',
    '    collectPnpmHashedRoots(path.join(localAppData, "pnpm"), candidates);',
    '  } else {',
    '    collectPnpmHashedRoots(path.join(homeDir, ".local", "share", "pnpm"), candidates);',
    '    collectPnpmHashedRoots(path.join(homeDir, "Library", "pnpm"), candidates);',
    '    collectNodeModulesPkg(path.join(homeDir, ".npm-global", "lib", "node_modules"), candidates);',
    '    collectNodeModulesPkg(path.join(homeDir, ".local", "lib", "node_modules"), candidates);',
    '    collectNodeModulesPkg("/usr/local/lib/node_modules", candidates);',
    '    collectNodeModulesPkg("/opt/homebrew/lib/node_modules", candidates);',
    '    collectNodeModulesPkg("/usr/lib/node_modules", candidates);',
    '  }',
    '  for (const dir of candidates) {',
    '    const hit = resolveDirectCandidate(dir);',
    '    if (hit) return hit;',
    '  }',
    '  for (const pm of ["npm", "pnpm"]) {',
    '    const rootOut = probePkgManagerRoot(pm);',
    '    if (!rootOut) continue;',
    '    const pmCandidates = [];',
    '    collectNodeModulesPkg(rootOut, pmCandidates);',
    '    collectPnpmHashedRoots(path.dirname(rootOut), pmCandidates);',
    '    collectPnpmHashedRoots(rootOut, pmCandidates);',
    '    for (const dir of pmCandidates) {',
    '      const hit = resolveDirectCandidate(dir);',
    '      if (hit) return hit;',
    '    }',
    '  }',
    '  return null;',
    '}',
    '',
    'const target = findInstalledDistCli();',
    'if (!target) {',
    '  process.stderr.write(',
    '    "Cannot locate Konoha dist/bin/cli.js after v2.2.25 transition.\\n" +',
    '    "Re-install globally: npm install -g konoha-mcp@latest\\n"',
    '  );',
    '  process.exit(1);',
    '}',
    'if (!process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT) {',
    '  process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT = target.root;',
    '}',
    'if (require.main === module) {',
    '  const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : "";',
    '  if (!/bin[\\\\/]cli\\.js$/.test(entryFile)) {',
    '    process.argv[1] = target.cli;',
    '  }',
    '}',
    'module.exports = require(target.cli);',
    ''
  ].join('\n');
}

function getBridgePath(repoRoot: string = ROOT): string {
  return path.join(repoRoot, 'bin', 'cli.js');
}

function preparePackBridge(repoRoot: string = ROOT): string {
  const bridgePath = getBridgePath(repoRoot);
  fs.mkdirSync(path.dirname(bridgePath), { recursive: true });
  fs.writeFileSync(bridgePath, buildV25BridgeScriptSource(), { mode: 0o755 });
  return bridgePath;
}

function cleanupPackBridge(repoRoot: string = ROOT): boolean {
  const bridgePath = getBridgePath(repoRoot);
  if (!fs.existsSync(bridgePath)) return false;
  const content = fs.readFileSync(bridgePath, 'utf8');
  if (!content.includes(PACK_BRIDGE_MARKER)) return false;
  fs.rmSync(bridgePath, { force: true });
  return true;
}

if (require.main === module) {
  const action = process.argv[2];
  if (action === 'prepare') {
    preparePackBridge();
  } else if (action === 'cleanup') {
    cleanupPackBridge();
  } else {
    process.stderr.write('Usage: node scripts/pack_v25_bridge.ts <prepare|cleanup>\n');
    process.exit(1);
  }
}

module.exports = {
  PACK_BRIDGE_MARKER,
  buildV25BridgeScriptSource,
  preparePackBridge,
  cleanupPackBridge
};
