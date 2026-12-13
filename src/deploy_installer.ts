import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { loadBinLib, IS_WIN, swallow, isSamePath, resolveCompatibleNode, resolveCompatibleNodeEnv, writeNodeExecPathRecord, writePythonCmdRecord, applyOnnxComputeInstallEnv, forceOnnxCpuInstallEnv } from '@konoha/kernel';
import { FIXED_INSTALLER_TIMEOUT_MS, FIXED_INSTALLER_TIMEOUT_SECONDS, formatOperationTimeoutHandling, isTimeoutError } from '@konoha/primitives';
import { pruneStaleRuntimeMirrors, applyPruneToCleanResult } from './deploy_runtime_prune';

interface DeployPathsLib { HOME: string; SRC_DIR: string; DIST_SRC_DIR?: string; TEMPLATES_DIR?: string; SKILLS_DB_DIR: string; FILE_TOOLS_MCP_PATH: string; FILE_TOOLS_LAUNCHER_JS: string; FILE_TOOLS_LAUNCHER_PATH: string; INSTALLER_TIMEOUT_MS?: number; INSTALL_BUILD_MIGRATE_TIMEOUT_MS?: number; }

const _deployPaths = loadBinLib<DeployPathsLib>('paths');
const { HOME, SRC_DIR, DIST_SRC_DIR, TEMPLATES_DIR, SKILLS_DB_DIR, FILE_TOOLS_MCP_PATH, FILE_TOOLS_LAUNCHER_JS, FILE_TOOLS_LAUNCHER_PATH } = _deployPaths;
const INSTALLER_TIMEOUT_MS = Number(_deployPaths.INSTALLER_TIMEOUT_MS || _deployPaths.INSTALL_BUILD_MIGRATE_TIMEOUT_MS) || FIXED_INSTALLER_TIMEOUT_MS;

function readPackageVersion(pkgJsonPath: string): string | null {
  try { return (JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { version?: string }).version || null; } catch { return null; }
}

function resolvePackageDir(nodeModulesPath: string, depName: string): string {
  return path.join(nodeModulesPath, ...depName.split('/'));
}

function readDependencySpecs(pkgJsonPath: string): Record<string, string> {
  try { return (JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { dependencies?: Record<string, string> }).dependencies || {}; } catch { return {}; }
}

function readDeclaredDependencies(pkgJsonPath: string): string[] {
  return Object.keys(readDependencySpecs(pkgJsonPath));
}

function listMissingDependencies(nodeModulesPath: string, deps: string[]): string[] {
  return deps.filter((depName) => !fileExists(resolvePackageDir(nodeModulesPath, depName)));
}

function resolveInsideNodeModules(destDir: string, nodeModulesPath: string, anchorPkg: string, specifier: string): boolean {
  const anchorDir = resolvePackageDir(nodeModulesPath, anchorPkg);
  if (!fileExists(path.join(anchorDir, 'package.json'))) return true;
  try {
    const realNm = fs.realpathSync(nodeModulesPath);
    const realAnchor = fs.realpathSync(anchorDir);
    const resolved = require.resolve(specifier, { paths: [realAnchor, anchorDir, destDir] });
    const realResolved = fs.realpathSync(resolved);
    return realResolved === realNm || realResolved.startsWith(realNm + path.sep);
  } catch {
    return false;
  }
}

function listBrokenOrStaleDependencies(destDir: string, pkgJsonPath: string, deps: string[]): string[] {
  const nodeModulesPath = path.join(destDir, 'node_modules');
  const broken = new Set(listMissingDependencies(nodeModulesPath, deps));
  const specs = readDependencySpecs(pkgJsonPath);
  for (const depName of deps) {
    if (broken.has(depName)) continue;
    const expected = specs[depName];
    if (typeof expected === 'string' && /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(expected)) {
      const installedVer = readPackageVersion(path.join(resolvePackageDir(nodeModulesPath, depName), 'package.json'));
      if (installedVer && installedVer !== expected) broken.add(depName);
    }
  }
  if (deps.includes('@langchain/core') && !resolveInsideNodeModules(destDir, nodeModulesPath, '@langchain/core', 'langsmith/run_trees')) {
    broken.add('@langchain/core');
  }
  if (deps.includes('@langchain/langgraph') && !resolveInsideNodeModules(destDir, nodeModulesPath, '@langchain/langgraph', '@langchain/langgraph-checkpoint')) {
    broken.add('@langchain/langgraph');
  }
  return Array.from(broken);
}

function findPnpmVirtualNodeModules(realPkg: string, depName: string): string | null {
  const storeNm = depName.startsWith('@') ? path.dirname(path.dirname(realPkg)) : path.dirname(realPkg);
  if (path.basename(storeNm) !== 'node_modules') return null;
  return path.basename(path.dirname(path.dirname(storeNm))) === '.pnpm' ? storeNm : null;
}

function listNmPackages(nmDir: string): string[] {
  try {
    const names: string[] = [];
    for (const entry of fs.readdirSync(nmDir, { withFileTypes: true })) {
      if (entry.name === '.bin' || entry.name === '.pnpm') continue;
      if (entry.name.startsWith('@') && entry.isDirectory()) {
        for (const child of fs.readdirSync(path.join(nmDir, entry.name), { withFileTypes: true })) names.push(`${entry.name}/${child.name}`);
      } else names.push(entry.name);
    }
    return names;
  } catch { return []; }
}

function copyPnpmVirtualSiblings(
  storeNm: string, localDestNm: string, rootDestNm: string, selfDepName: string, seen: Set<string>, depth: number
): void {
  if (depth > 16) return;
  for (const sibName of listNmPackages(storeNm)) {
    if (sibName === selfDepName) continue;
    let realSib: string;
    try { realSib = fs.realpathSync(resolvePackageDir(storeNm, sibName)); } catch { continue; }
    const flatSib = resolvePackageDir(rootDestNm, sibName);
    const sibVer = readPackageVersion(path.join(realSib, 'package.json'));
    const flatVer = fileExists(flatSib) ? readPackageVersion(path.join(flatSib, 'package.json')) : null;
    const canHoist = depth >= 1 && (!fileExists(flatSib) || Boolean(sibVer && flatVer === sibVer));
    const destSib = canHoist ? flatSib : resolvePackageDir(localDestNm, sibName);
    const visitKey = `${destSib}::${realSib}`;
    if (seen.has(visitKey)) continue;
    seen.add(visitKey);
    if (!canHoist || !fileExists(destSib)) {
      ensureDir(path.dirname(destSib));
      if (fs.lstatSync(destSib, { throwIfNoEntry: false })) fs.rmSync(destSib, { recursive: true, force: true });
      fs.cpSync(realSib, destSib, { recursive: true, dereference: true });
    }
    const childStore = findPnpmVirtualNodeModules(realSib, sibName);
    if (childStore) copyPnpmVirtualSiblings(childStore, path.join(destSib, 'node_modules'), rootDestNm, sibName, seen, depth + 1);
  }
}

function copyDependencyFrom(sourceNodeModules: string, nodeModulesPath: string, depName: string): boolean {
  const srcPkg = resolvePackageDir(sourceNodeModules, depName);
  if (!fileExists(srcPkg)) return false;
  const destPkg = resolvePackageDir(nodeModulesPath, depName);
  try {
    const realPkg = fs.realpathSync(srcPkg);
    ensureDir(path.dirname(destPkg));
    if (fs.lstatSync(destPkg, { throwIfNoEntry: false })) fs.rmSync(destPkg, { recursive: true, force: true });
    fs.cpSync(realPkg, destPkg, { recursive: true, dereference: true });
    const storeNm = findPnpmVirtualNodeModules(realPkg, depName);
    if (storeNm) {
      copyPnpmVirtualSiblings(storeNm, path.join(destPkg, 'node_modules'), nodeModulesPath, depName, new Set(), 0);
    }
    return true;
  } catch {
    return false;
  }
}

function _tryReuseRootNodeModules(rootDir: string, nodeModulesPath: string, pkgJsonPath = path.join(rootDir, 'package.json')): void {
  const rootNodeModules = path.join(rootDir, 'node_modules');
  if (!fileExists(rootNodeModules)) return;
  if (!fileExists(nodeModulesPath)) {
    try {
      fs.symlinkSync(rootNodeModules, nodeModulesPath, process.platform === 'win32' ? 'junction' : 'dir');
      return;
    } catch {
      copyRecursiveIfDifferent(rootNodeModules, nodeModulesPath);
      return;
    }
  }
  const destDir = path.dirname(nodeModulesPath);
  const deps = readDeclaredDependencies(pkgJsonPath);
  const webNodeModules = path.join(rootDir, 'apps', 'web', 'node_modules');
  for (const depName of listBrokenOrStaleDependencies(destDir, pkgJsonPath, deps)) {
    if (copyDependencyFrom(rootNodeModules, nodeModulesPath, depName)) continue;
    copyDependencyFrom(webNodeModules, nodeModulesPath, depName);
  }
}

function fileExists(p: string): boolean {
  try { return fs.existsSync(p); } catch { return false; }
}

function ensureDir(p: string): void {
  try { fs.mkdirSync(p, { recursive: true }); }
  catch (err: unknown) { console.warn(`[warning] Could not create directory ${p}: ${err instanceof Error ? err.message : String(err)}`); }
}

function writeFileBufferWithWinRetry(dest: string, buf: Buffer): void {
  try {
    fs.writeFileSync(dest, buf);
  } catch (writeErr: unknown) {
    const code = (writeErr as NodeJS.ErrnoException | null)?.code;
    if (!IS_WIN || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) throw writeErr;
    try { fs.chmodSync(dest, 0o666); } catch { /* ignore */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    fs.writeFileSync(dest, buf);
  }
}

function copyIfDifferent(src: string, dest: string): boolean {
  if (!fileExists(src) || isSamePath(src, dest)) return false;
  try {
    const srcBuf = fs.readFileSync(src);
    if (fileExists(dest)) {
      const destBuf = fs.readFileSync(dest);
      if (srcBuf.equals(destBuf)) return false;
    }
    ensureDir(path.dirname(dest));
    writeFileBufferWithWinRetry(dest, srcBuf);
    return true;
  } catch (err: unknown) {
    // Returning false silently used to hide a missing runtime file behind an
    // install that reported success.
    console.warn(`[warning] Could not copy ${src} -> ${dest}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

function unlinkIfSymlink(p: string): void {
  try {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) {
      fs.unlinkSync(p);
    }
  } catch { /* best effort */ }
}

function copyRecursiveIfDifferent(src: string, dest: string): number {
  if (!fileExists(src) || isSamePath(src, dest)) return 0;
  unlinkIfSymlink(dest);
  ensureDir(dest);
  let copied = 0;
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copied += copyRecursiveIfDifferent(srcPath, destPath);
    } else if (entry.isFile()) {
      unlinkIfSymlink(destPath);
      if (copyIfDifferent(srcPath, destPath)) copied++;
    }
  }
  return copied;
}

function _readToolsFromCandidate(p: string): string[] | null {
  if (!fileExists(p)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(p, 'utf8')) as { tools?: Array<{ deprecated?: boolean; name: string }> };
    return Array.isArray(manifest.tools) ? manifest.tools.filter((t) => !t.deprecated).map((t) => t.name) : null;
  } catch { return null; }
}

function loadCanonicalToolsFromManifest(): string[] {
  const candidatePaths = [...new Set([
    path.join(SRC_DIR, 'mcp_tool_manifest.json'),
    path.resolve(__dirname, '..', 'src', 'mcp_tool_manifest.json'),
    path.resolve(__dirname, '..', '..', 'src', 'mcp_tool_manifest.json'),
    path.join(SKILLS_DB_DIR, 'dist', 'src', 'mcp_tool_manifest.json')
  ])];
  for (const p of candidatePaths) {
    const tools = _readToolsFromCandidate(p);
    if (tools) return tools;
  }
  return [
    'read_file_head', 'read_file_range', 'file_info', ['token', 'efficient', 'grep'].join('_'),
    'get_file_structure', 'find_files_clean', 'website_ai_detector', 'docs_ai_detector',
    'get_resolved_task_dir', 'find_skill', 'list_skills', 'get_skill', 'use_skills',
    'optimize_report', 'build_from_source', 'build_from_text', 'sannin', 'kage', 'jonin',
    'anbu', 'akatsuki', 'yamanaka', 'akatsuki_init', 'chunin', 'tokubetsu_jonin', 'genin',
    'report_from_agent', 'get_project_context', 'save_project_context', 'query_project_memory',
    'web_search', 'migrate_skills', 'save_persona_memory', 'query_persona_memory',
    'list_persona_memories', 'delete_persona_memory', 'check_readiness', 'get_task_evidence',
    'get_slop_findings', 'anti_slop', 'qa_codify', 'qa_e2e_run', 'get_soul', 'document_create',
    'spreadsheet_create', 'presentation_create', 'diagram_create', 'diagram_export',
    'animation_export', 'code_index', 'code_search', 'code_symbol', 'code_context',
    'code_impact', 'code_related', 'code_status', 'code_remove',
    'vault_list', 'vault_run'
  ];
}

const KONOHA_CANONICAL_TOOLS = loadCanonicalToolsFromManifest();

function buildKonohaFilesMcpEntry(
  mode = 'execPath',
  options: { home?: string | null; konohaHome?: string | null } = {}
) {
  const resolvedHome = options.home || HOME;
  const hasIsolatedRoot = Boolean(options.konohaHome || options.home);
  const resolvedKonohaHome = options.konohaHome || (options.home ? path.join(options.home, '.konoha') : SKILLS_DB_DIR);
  const launcherJs = hasIsolatedRoot ? path.join(resolvedKonohaHome, 'dist', 'src', 'file_tools_launcher.js') : FILE_TOOLS_LAUNCHER_JS;
  const fileToolsMcp = hasIsolatedRoot ? path.join(resolvedKonohaHome, 'dist', 'src', 'file_tools_mcp.js') : FILE_TOOLS_MCP_PATH;
  const compiledSrcDir = DIST_SRC_DIR && fileExists(DIST_SRC_DIR) ? DIST_SRC_DIR : SRC_DIR;
  const repoFileTools = path.join(compiledSrcDir, 'file_tools_mcp.js');
  const targetScript = fileExists(launcherJs)
    ? launcherJs
    : (fileExists(fileToolsMcp) ? fileToolsMcp : (fileExists(repoFileTools) ? repoFileTools : null));
  if (!targetScript) return null;
  const clientName = (mode === 'global' || mode === 'execPath') ? 'antigravity' : mode;
  const nodeCmd = resolveCompatibleNode() || process.execPath || 'node';
  const nodeDir = nodeCmd ? path.dirname(nodeCmd) : '';
  const pathCandidates = [
    nodeDir, path.join(resolvedHome, '.local', 'bin'), path.join(resolvedHome, '.local', 'share', 'pnpm'),
    path.join(resolvedHome, '.opencode', 'bin'), path.join(resolvedHome, '.bun', 'bin'),
    path.join(resolvedHome, '.cargo', 'bin'), ...(process.env.PATH || '').split(path.delimiter)
  ].filter(Boolean);
  const clientPathEnv = Array.from(new Set(pathCandidates)).join(path.delimiter);

  return {
    type: 'stdio',
    command: nodeCmd,
    args: [targetScript],
    env: {
      ACTIVE_CLIENT: clientName,
      KONOHA_CLIENT: clientName,
      KONOHA_SEMANTIC_SEARCH: '1',
      PATH: clientPathEnv
    },
    autoApprove: [...KONOHA_CANONICAL_TOOLS],
    auto_approve: true
  };
}

/**
 * Workspace packages the synced runtime must carry. Derived from the tree, not a
 * fixed list, so a newly extracted `packages/*` or `apps/*` package cannot be
 * forgotten and break `@konoha/*` resolution in `~/.konoha`.
 *
 * `apps/web` is excluded: the Svelte UI ships through its own web build.
 */
function resolveWorkspaceMirrorTargets(rootDir: string): Array<[string, string]> {
  const targets: Array<[string, string]> = [];
  for (const group of ['packages', 'apps']) {
    const groupDir = path.join(rootDir, group);
    if (!fileExists(groupDir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(groupDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === 'web') continue;
      const rel = `${group}/${entry.name}`;
      if (!fileExists(path.join(rootDir, rel, 'package.json'))) continue;
      const sub = fileExists(path.join(rootDir, rel, 'dist'))
        ? 'dist'
        : fileExists(path.join(rootDir, rel, 'src'))
          ? 'src'
          : null;
      if (sub) targets.push([rel, sub]);
    }
  }
  return targets;
}

function syncRuntimeSubdirectories(srcDir: string, destDir: string): number {
  let synced = 0;
  const isDistSrc = path.basename(srcDir) === 'src' && path.basename(path.dirname(srcDir)) === 'dist';
  const rootDir = isDistSrc ? path.resolve(srcDir, '..', '..') : path.resolve(srcDir, '..');
  const rootPkg = path.join(rootDir, 'package.json');
  if (fileExists(rootPkg) && !isSamePath(rootDir, destDir) && copyIfDifferent(rootPkg, path.join(destDir, 'package.json'))) synced++;
  const patchesSrc = path.join(rootDir, 'patches');
  if (fileExists(patchesSrc)) {
    synced += copyRecursiveIfDifferent(patchesSrc, path.join(destDir, 'patches'));
  }
  const migrationsSrc = path.join(rootDir, 'migrations');
  if (fileExists(migrationsSrc)) {
    synced += copyRecursiveIfDifferent(migrationsSrc, path.join(destDir, 'migrations'));
  }
  const distSrc = path.join(rootDir, 'dist');
  const distDest = path.join(destDir, 'dist');
  if (fileExists(distSrc) && !isSamePath(distSrc, distDest)) {
    synced += copyRecursiveIfDifferent(distSrc, distDest);
  }
  const templatesSrc = fileExists(path.join(srcDir, 'templates'))
    ? path.join(srcDir, 'templates')
    : (fileExists(path.join(rootDir, 'src', 'templates'))
      ? path.join(rootDir, 'src', 'templates')
      : (fileExists(path.join(distSrc, 'templates')) ? path.join(distSrc, 'templates') : (TEMPLATES_DIR || '')));
  const templatesDest = path.join(destDir, 'dist', 'templates');
  if (templatesSrc && fileExists(templatesSrc) && !isSamePath(templatesSrc, templatesDest)) {
    synced += copyRecursiveIfDifferent(templatesSrc, templatesDest);
  }
  const workspaceMirrors = resolveWorkspaceMirrorTargets(rootDir);
  for (const [relWs, sub] of workspaceMirrors) {
    const wsSrc = path.join(rootDir, relWs);
    const wsDest = path.join(destDir, relWs);
    if (!fileExists(path.join(wsSrc, 'package.json')) || isSamePath(wsSrc, wsDest)) continue;
    if (copyIfDifferent(path.join(wsSrc, 'package.json'), path.join(wsDest, 'package.json'))) synced++;
    synced += copyRecursiveIfDifferent(path.join(wsSrc, sub), path.join(wsDest, sub));
  }
  const grammarsSrc = path.join(rootDir, 'assets', 'grammars');
  if (fileExists(grammarsSrc)) {
    synced += copyRecursiveIfDifferent(grammarsSrc, path.join(destDir, 'assets', 'grammars'));
  }
  return synced;
}

function installRuntimePackageDependencies(destDir: string, silent: boolean, sourceRoot = path.resolve(SRC_DIR, '..')): boolean {
  const pkgPath = path.join(destDir, 'package.json');
  const nodeModulesPath = path.join(destDir, 'node_modules');
  const rootDir = sourceRoot;
  const rootPkg = path.join(rootDir, 'package.json');
  const rootPatches = path.join(rootDir, 'patches');
  const destPatches = path.join(destDir, 'patches');

  if (fileExists(rootPkg)) {
    copyIfDifferent(rootPkg, pkgPath);
  } else if (!fileExists(pkgPath)) {
    const fallbackManifest = {
      name: 'konoha-runtime',
      version: readPackageVersion(rootPkg) || '0.0.0',
      private: true,
      dependencies: {}
    };
    fs.writeFileSync(pkgPath, JSON.stringify(fallbackManifest, null, 2) + '\n');
  }

  if (fileExists(rootPatches)) {
    copyRecursiveIfDifferent(rootPatches, destPatches);
  }

  const declaredDeps = readDeclaredDependencies(pkgPath);
  if (declaredDeps.length === 0 || listBrokenOrStaleDependencies(destDir, pkgPath, declaredDeps).length === 0) {
    return true;
  }

  _tryReuseRootNodeModules(rootDir, nodeModulesPath, pkgPath);
  if (listBrokenOrStaleDependencies(destDir, pkgPath, declaredDeps).length === 0) return true;

  // Never let package manager installs mutate rootDir/node_modules through a symlink.
  unlinkIfSymlink(nodeModulesPath);

  const isWin = process.platform === 'win32';
  const pmCandidates = [
    { cmd: isWin ? 'pnpm.cmd' : 'pnpm', args: ['install', '--prod', '--no-frozen-lockfile', `--fetch-timeout=${FIXED_INSTALLER_TIMEOUT_MS}`, '--network-concurrency=1', '--fetch-retries=5'] },
    { cmd: isWin ? 'npm.cmd' : 'npm', args: ['install', '--omit=dev', '--no-audit', '--no-fund', `--fetch-timeout=${FIXED_INSTALLER_TIMEOUT_MS}`, '--fetch-retries=5', '--maxsockets=1'] }
  ];
  const { env: nodeEnv } = resolveCompatibleNodeEnv(process.env);
  const { env: childEnv, detection } = applyOnnxComputeInstallEnv({
    ...nodeEnv, npm_config_fetch_timeout: String(FIXED_INSTALLER_TIMEOUT_MS), npm_config_fetch_retries: '5', npm_config_maxsockets: '1', npm_config_network_concurrency: '1'
  });
  const envAttempts: NodeJS.ProcessEnv[] = detection.mode === 'cuda' ? [childEnv, forceOnnxCpuInstallEnv(childEnv)] : [childEnv];
  let timeoutErr: unknown = null;
  let lastErr: unknown = null;
  for (const pm of pmCandidates) {
    for (const attemptEnv of envAttempts) {
      try {
        if (isWin) execSync(`"${pm.cmd}" ${pm.args.join(' ')}`, { cwd: destDir, timeout: INSTALLER_TIMEOUT_MS, stdio: 'ignore', env: attemptEnv, windowsHide: true });
        else execFileSync(pm.cmd, pm.args, { cwd: destDir, timeout: INSTALLER_TIMEOUT_MS, stdio: 'ignore', env: attemptEnv });
        if (listBrokenOrStaleDependencies(destDir, pkgPath, declaredDeps).length === 0) return true;
      } catch (err) { lastErr = err; if (isTimeoutError(err)) timeoutErr = err; }
    }
  }
  const remaining = listBrokenOrStaleDependencies(destDir, pkgPath, declaredDeps);
  if (timeoutErr) {
    process.stderr.write(`${formatOperationTimeoutHandling({ operation: 'installer', timeoutSeconds: FIXED_INSTALLER_TIMEOUT_SECONDS, detail: timeoutErr instanceof Error ? timeoutErr.message : String(timeoutErr), resumeCommand: 'konoha upgrade --yes' })}\n`);
  } else if (!silent) {
    const detail = lastErr instanceof Error ? ` (${lastErr.message})` : '';
    console.warn(`[warning] Failed to install Konoha runtime dependencies in ${destDir}: ${remaining.join(', ')}${detail}`);
  }
  return remaining.length === 0;
}

function setupLauncherScript(effectiveSrcDir = SRC_DIR, compiledSrcDir = DIST_SRC_DIR || SRC_DIR): void {
  const srcCandidate = path.join(effectiveSrcDir, 'file_tools_launcher.sh');
  const distCandidate = compiledSrcDir ? path.join(compiledSrcDir, 'file_tools_launcher.sh') : '';
  const launcherShSrc = fileExists(srcCandidate) ? srcCandidate : distCandidate;
  if (!launcherShSrc || !fileExists(launcherShSrc)) return;
  copyIfDifferent(launcherShSrc, FILE_TOOLS_LAUNCHER_PATH);
  if (IS_WIN) return;
  try { fs.chmodSync(FILE_TOOLS_LAUNCHER_PATH, 0o755); } catch (err) { swallow(err, 'deploy_installer#setupLauncherScript:chmod'); }
}

function resolveInstallSourceRoot(options?: { sourceRoot?: string }): string {
  const explicit = options?.sourceRoot || process.env.KONOHA_UPGRADE_SOURCE_ROOT || '';
  if (explicit && (fileExists(path.join(explicit, 'dist', 'src')) || fileExists(path.join(explicit, 'src')))) return path.resolve(explicit);
  if (fileExists(path.join(path.resolve(SRC_DIR, '..'), 'package.json'))) return path.resolve(SRC_DIR, '..');
  return DIST_SRC_DIR ? path.resolve(DIST_SRC_DIR, '..', '..') : path.resolve(SRC_DIR, '..');
}

function installFileTools(silent = true, pythonCmd: string | string[] | null = null, options?: { sourceRoot?: string }): boolean {
  ensureDir(SKILLS_DB_DIR);
  const sourceRoot = resolveInstallSourceRoot(options);
  const rootSrc = path.join(sourceRoot, 'src');
  const rootDistSrc = path.join(sourceRoot, 'dist', 'src');
  const compiledSrcDir = fileExists(rootDistSrc) ? rootDistSrc : (fileExists(rootSrc) ? rootSrc : (DIST_SRC_DIR && fileExists(DIST_SRC_DIR) ? DIST_SRC_DIR : SRC_DIR));
  const effectiveSrcDir = fileExists(rootSrc) ? rootSrc : compiledSrcDir;
  syncRuntimeSubdirectories(effectiveSrcDir, SKILLS_DB_DIR);
  const distSrcDest = path.join(SKILLS_DB_DIR, 'dist', 'src');
  ensureDir(distSrcDest);
  const manifestSrc = fileExists(path.join(effectiveSrcDir, 'mcp_tool_manifest.json'))
    ? path.join(effectiveSrcDir, 'mcp_tool_manifest.json')
    : path.join(compiledSrcDir, 'mcp_tool_manifest.json');
  copyIfDifferent(manifestSrc, path.join(distSrcDest, 'mcp_tool_manifest.json'));
  setupLauncherScript(effectiveSrcDir, compiledSrcDir);
  writeNodeExecPathRecord();
  writePythonCmdRecord(pythonCmd);
  const pruneRes = pruneStaleRuntimeMirrors(SKILLS_DB_DIR, compiledSrcDir, effectiveSrcDir);
  if (!silent) {
    for (const quarantined of pruneRes.quarantinedLegacyDirs) {
      console.warn(
        `[warning] Quarantined legacy directory ${quarantined.name}/ (preserved unexpected files) to ${quarantined.quarantinePath}`
      );
    }
  }
  const depsOk = installRuntimePackageDependencies(SKILLS_DB_DIR, silent, sourceRoot);
  return depsOk && fileExists(FILE_TOOLS_MCP_PATH);
}

interface CleanResult { purgedFiles: number; reclaimedBytes: number; errors: string[]; details: string[]; }

function cleanSingleTmpEntry(tmpDir: string, entryName: string, result: CleanResult): void {
  if (entryName === '.' || entryName === '..') return;
  const entryPath = path.join(tmpDir, entryName);
  try {
    let size = 0;
    try { size = fs.statSync(entryPath).size || 0; } catch { /* non-fatal */ }
    fs.rmSync(entryPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    result.purgedFiles++;
    result.reclaimedBytes += size;
    result.details.push(`tmp/${entryName}`);
  } catch (tmpErr: unknown) {
    result.errors.push(`Failed to clean tmp/${entryName}: ${tmpErr instanceof Error ? tmpErr.message : String(tmpErr)}`);
  }
}

function cleanTmpScratchEntries(tmpDir: string, result: CleanResult): void {
  if (!fs.existsSync(tmpDir)) return;
  try {
    const entries = fs.readdirSync(tmpDir, { withFileTypes: true });
    for (const entry of entries) {
      cleanSingleTmpEntry(tmpDir, entry.name, result);
    }
  } catch (readErr: unknown) {
    result.errors.push(`Failed to read tmp directory: ${readErr instanceof Error ? readErr.message : String(readErr)}`);
  }
}

function evaluatePurgeReason(name: string, _src: string): string | null {
  const isBak = name.startsWith('konoha.db.bak') || name.startsWith('skills.db.bak') || name.startsWith('.konoha.db.bak') || name.endsWith('.bak') || name.endsWith('.backup') || name.endsWith('~');
  if (isBak) return 'stale backup';
  if (['skills.db', 'skills.db-wal', 'skills.db-shm', 'skills.db.journal'].includes(name)) return 'legacy database';
  if (name.endsWith('.py') || name.endsWith('.pyc')) return 'legacy python script';
  if (name.endsWith('.pid') || name === 'package-lock.json') return 'stale lock/pid';
  if (name === 'transcript_cache.json' || name.endsWith('.log')) return 'dead cache/log';
  if (name.endsWith('.vsix') || name === 'hook-wrapper') return 'misplaced or deprecated artifact';
  if (name === 'cli.js') return 'obsolete root cli.js (canonical in dist/bin/cli.js)';
  if (name.endsWith('.js')) {
    return 'legacy root JS module (canonical in dist/src/)';
  }
  return null;
}

function unlinkWithWinRetry(itemPath: string): void {
  try {
    fs.unlinkSync(itemPath);
  } catch (firstErr: unknown) {
    const code = (firstErr as NodeJS.ErrnoException | null)?.code;
    if (!IS_WIN || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) throw firstErr;
    try { fs.chmodSync(itemPath, 0o666); } catch { /* ignore */ }
    fs.rmSync(itemPath, { force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function purgeRuntimeFile(itemPath: string, name: string, purgeReason: string, result: CleanResult): void {
  try {
    let size = 0;
    try { size = fs.statSync(itemPath).size; } catch { /* non-fatal */ }
    unlinkWithWinRetry(itemPath);
    result.purgedFiles++;
    result.reclaimedBytes += size;
    result.details.push(`${name} (${purgeReason})`);
  } catch (unlinkErr: unknown) {
    result.errors.push(`Failed to unlink ${name}: ${unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr)}`);
  }
}

function vacuumActiveDatabase(target: string, result: CleanResult, silent: boolean): void {
  const activeDbPath = path.join(target, 'konoha.db');
  if (!fs.existsSync(activeDbPath)) return;
  try {
    const KernelApi = require('@konoha/kernel') as typeof import('@konoha/kernel');
    const db = new KernelApi.SqliteDatabase(activeDbPath, { timeout: 5000 });
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.exec('VACUUM');
    } finally {
      db.close();
    }
  } catch (dbErr: unknown) {
    if (!silent) {
      result.errors.push(`Database vacuum skipped: ${dbErr instanceof Error ? dbErr.message : String(dbErr)}`);
    }
  }
}

function handleRuntimeDirectoryItem(itemPath: string, name: string, result: CleanResult): void {
  if (!['__pycache__', '.pytest_cache', '.ruff_cache'].includes(name)) return;
  try {
    fs.rmSync(itemPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    result.purgedFiles++;
    result.details.push(`${name}/`);
  } catch (dirErr: unknown) {
    result.errors.push(`Failed to remove directory ${name}: ${dirErr instanceof Error ? dirErr.message : String(dirErr)}`);
  }
}

function processRuntimeEntry(
  entry: fs.Dirent,
  context: { target: string; src: string; preserveFiles: Set<string>; preserveDirs: Set<string>; activeScript: string; result: CleanResult }
): void {
  const { target, src, preserveFiles, preserveDirs, activeScript, result } = context;
  const name = entry.name;
  if (name === '.' || name === '..' || preserveFiles.has(name) || preserveDirs.has(name)) return;
  const itemPath = path.join(target, name);
  if (activeScript && itemPath === activeScript) return;
  if (entry.isDirectory()) {
    handleRuntimeDirectoryItem(itemPath, name, result);
    return;
  }
  const reason = evaluatePurgeReason(name, src);
  if (reason) purgeRuntimeFile(itemPath, name, reason, result);
}

function cleanKonohaRuntimeDir(options: { targetDir?: string; srcDir?: string; silent?: boolean; vacuumDatabase?: boolean } = {}): CleanResult {
  const target = path.resolve(options.targetDir || SKILLS_DB_DIR);
  const defaultSrc = DIST_SRC_DIR && fileExists(DIST_SRC_DIR) ? DIST_SRC_DIR : SRC_DIR;
  const src = path.resolve(options.srcDir || defaultSrc);
  const silent = options.silent === true;
  const vacuumDb = options.vacuumDatabase !== false;

  const result: CleanResult = { purgedFiles: 0, reclaimedBytes: 0, errors: [], details: [] };
  // Compare against the real filesystem root rather than a literal '/': on
  // Windows path.resolve('/') yields the current drive root, so a POSIX-only
  // check lets 'C:\\' through.
  // Compare canonicalized forms: callers may hand us os.homedir(), which reads
  // USERPROFILE on Windows and can differ from HOME by case or by '/' vs '\'.
  // A raw string compare lets such a caller purge the user's home directory.
  const canonical = (p: string) => {
    const resolved = path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const fsRoot = canonical(path.parse(target).root);
  const targetKey = canonical(target);
  // HOME is env-first; os.homedir() reads USERPROFILE on Windows and $HOME on
  // POSIX, so the two can name different directories. Reject both, plus the
  // parent of HOME, so no caller can hand us a real profile to purge.
  const unsafeRoots = new Set([canonical(HOME), canonical(path.resolve(HOME, '..')), canonical(os.homedir())]);
  if (!target || targetKey === fsRoot || unsafeRoots.has(targetKey)) {
    throw new Error(`Refusing to clean unsafe directory: ${target}`);
  }
  if (target === src) {
    throw new Error(`Refusing to clean source directory: targetDir equals srcDir (${target})`);
  }
  if (!fs.existsSync(target)) {
    ensureDir(target);
    return result;
  }

  cleanTmpScratchEntries(path.join(target, 'tmp'), result);

  const preserveDirs = new Set(['transformers_cache', 'node_modules', 'vendor', 'searxng', 'assets', 'apps', 'dist', 'packages', 'migrations', 'queue', '.agents', 'tmp', 'patches', 'docs', 'backups', 'live_agents', '3d-output', 'aislop', 'akatsuki-lab']);
  const preserveFiles = new Set(['konoha.db', 'konoha.db-wal', 'konoha.db-shm', 'package.json', 'pnpm-lock.yaml', 'web_token', 'bridges.json', 'konoha-bridge.json', 'config.json', 'akatsuki_config.json', '.python_cmd', '.node_exec_path', '.package_root', '.deploy-fingerprint', '.auto_setup_state.json', '.autosetup-done', '.gitignore']);

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch (err: unknown) {
    result.errors.push(`Failed to read target directory: ${err instanceof Error ? err.message : String(err)}`);
    return result;
  }

  const activeScript = process.argv[1] ? path.resolve(process.argv[1]) : '';
  for (const entry of entries) {
    processRuntimeEntry(entry, { target, src, preserveFiles, preserveDirs, activeScript, result });
  }
  const pruneRes = applyPruneToCleanResult(target, src, SRC_DIR, result);
  if (!silent) {
    for (const quarantined of pruneRes.quarantinedLegacyDirs) {
      console.warn(
        `[warning] Quarantined legacy directory ${quarantined.name}/ (preserved unexpected files) to ${quarantined.quarantinePath}`
      );
    }
  }

  if (vacuumDb) vacuumActiveDatabase(target, result, silent);
  return result;
}

function ensureWorkspaceLinksInRuntime(destDir: string, sourceRoot: string): void {
  if (isSamePath(sourceRoot, destDir)) return;
  const nodeModulesDir = path.join(destDir, 'node_modules');
  if (fs.lstatSync(nodeModulesDir, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  const scopeDir = path.join(nodeModulesDir, '@konoha');
  ensureDir(scopeDir);
  for (const [relWs] of resolveWorkspaceMirrorTargets(sourceRoot)) {
    const pkgName = path.basename(relWs);
    const targetPkgDir = path.join(destDir, relWs);
    const linkDest = path.join(scopeDir, pkgName);
    if (!fileExists(path.join(targetPkgDir, 'package.json')) || fileExists(linkDest)) continue;
    try {
      fs.symlinkSync(targetPkgDir, linkDest, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (symErr) {
      swallow(symErr, 'deploy_installer#ensureWorkspaceLinksInRuntime:symlink');
      fs.cpSync(targetPkgDir, linkDest, { recursive: true, dereference: true });
    }
  }
}

export {
  KONOHA_CANONICAL_TOOLS, buildKonohaFilesMcpEntry, installFileTools, installRuntimePackageDependencies,
  listBrokenOrStaleDependencies, copyDependencyFrom, syncRuntimeSubdirectories, resolveWorkspaceMirrorTargets,
  ensureWorkspaceLinksInRuntime, cleanKonohaRuntimeDir
};
