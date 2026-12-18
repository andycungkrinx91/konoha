
import { messageOf } from '../lib/cli_types.js';
import type { DoctorContext } from '../lib/cli_types.js';

const fs = require('fs');
const path = require('path');
const { fileExists, ensureDir, swallow, isSamePath, getRuntimeStatus } = require('@konoha/kernel');
const { copyFile } = require('../lib/prompt');
const {
  PROJECT_ROOT,
  SRC_DIR,
  DIST_SRC_DIR,
  TEMPLATES_DIR,
  SKILLS_DB_DIR,
  FILE_TOOLS_MCP_PATH,
  FILE_TOOLS_ROUTER_PATH,
  FILE_TOOLS_LAUNCHER_PATH
} = require('../lib/paths');
const deployUtils = require('../../src/deploy_utils');
const { installFileTools, installRuntimePackageDependencies, listBrokenOrStaleDependencies, syncRuntimeSubdirectories, ensureWorkspaceLinksInRuntime } = require('../../src/deploy_installer');
const { assessSourceRootFreshness, copyRuntimeAssets, copyRecursive, installCliRuntime } = require('../lib/runtime_install');
const { pruneRemovedMirrorFiles, pruneStaleDistArtifacts, verifyRuntimeSyncParity } = require('../lib/mirror_prune');
const { smokeTestKonohaFilesMcp } = require('../lib/runtime_mcp');
const { checkPython } = require('../lib/runtime_lifecycle');

function isUsableDoctorSourceRoot(candidate: string): boolean {
  if (!candidate) return false;
  if (isSamePath(candidate, SKILLS_DB_DIR)) return false;
  const resolved = path.resolve(candidate);
  if (!fileExists(path.join(resolved, 'dist', 'src')) || !fileExists(path.join(resolved, 'package.json'))) return false;
  const vsRunning = assessSourceRootFreshness(resolved);
  if (vsRunning.stale) return false;
  const vsInstalled = assessSourceRootFreshness(resolved, SKILLS_DB_DIR);
  return !vsInstalled.stale;
}

function resolveAuthoritativeDoctorSourceRoot(): string | null {
  const candidates: string[] = [];
  if (process.env.KONOHA_UPGRADE_SOURCE_ROOT) candidates.push(process.env.KONOHA_UPGRADE_SOURCE_ROOT);
  candidates.push(PROJECT_ROOT);
  const markerPath = path.join(SKILLS_DB_DIR, '.package_root');
  if (fileExists(markerPath)) {
    try {
      const recorded = fs.readFileSync(markerPath, 'utf-8').trim();
      if (recorded) candidates.push(recorded);
    } catch (err) {
      swallow(err, 'doctor_runtime#resolveAuthoritativeDoctorSourceRoot:marker');
    }
  }
  for (const cand of candidates) {
    if (isUsableDoctorSourceRoot(cand)) return path.resolve(cand);
  }
  return null;
}

function updateOutdatedFileContent(srcPath: string, destPath: string, label: string, context: DoctorContext): void {
  try {
    const srcContent = fs.readFileSync(srcPath, 'utf-8');
    const destContent = fs.readFileSync(destPath, 'utf-8');
    if (srcContent !== destContent) {
      copyFile(srcPath, destPath);
      context.record(label, 'REPAIRED', 'Updated outdated file from package templates');
      context.incrementRepairs();
      return;
    }
    context.record(label, 'HEALTHY', 'File is present and healthy');
  } catch (e) {
    context.record(label, 'FAILED', `Error checking content: ${messageOf(e)}`);
    context.markError();
  }
}

interface RestoreMissingFileOptions {
  srcExists: boolean;
  label: string;
  context: DoctorContext;
}

function restoreMissingFile(srcPath: string, destPath: string, options: RestoreMissingFileOptions): void {
  const { srcExists, label, context } = options;
  try {
    ensureDir(path.dirname(destPath));
    if (srcExists) {
      copyFile(srcPath, destPath);
      context.record(label, 'REPAIRED', 'Restored missing file from package templates');
      context.incrementRepairs();
    } else {
      context.record(label, 'FAILED', `Source file ${path.basename(srcPath)} not found in package`);
      context.markError();
    }
  } catch (e) {
    context.record(label, 'FAILED', `Error: ${messageOf(e)}`);
    context.markError();
  }
}

function checkAndRepairFile(srcName: string, destPath: string, label: string, context: DoctorContext, sourceDir: string = DIST_SRC_DIR): void {
  const srcPath = path.join(sourceDir, srcName);
  const srcExists = fileExists(srcPath);

  if (fileExists(destPath)) {
    if (srcExists) {
      updateOutdatedFileContent(srcPath, destPath, label, context);
      return;
    }
    context.record(label, 'HEALTHY', 'File is present and healthy');
    return;
  }
  restoreMissingFile(srcPath, destPath, { srcExists, label, context });
}

function repairCoreModules(context: DoctorContext, sourceRoot: string | null = resolveAuthoritativeDoctorSourceRoot()): void {
  try {
    const compiledDir = sourceRoot ? path.join(sourceRoot, 'dist', 'src') : (fileExists(DIST_SRC_DIR) ? DIST_SRC_DIR : SRC_DIR);
    const sourceStaticDir = sourceRoot
      ? (fileExists(path.join(sourceRoot, 'src', 'mcp_tool_manifest.json')) ? path.join(sourceRoot, 'src') : compiledDir)
      : (fileExists(path.join(SRC_DIR, 'mcp_tool_manifest.json')) ? SRC_DIR : compiledDir);
    const runtimeDistSrc = path.join(SKILLS_DB_DIR, 'dist', 'src');
    const entries = fs.readdirSync(compiledDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.js')) {
        checkAndRepairFile(entry.name, path.join(runtimeDistSrc, entry.name), `Runtime Module (${entry.name})`, context, compiledDir);
      }
    }
    if (fileExists(path.join(sourceStaticDir, 'mcp_tool_manifest.json'))) {
      checkAndRepairFile('mcp_tool_manifest.json', path.join(runtimeDistSrc, 'mcp_tool_manifest.json'), 'Runtime Module (mcp_tool_manifest.json)', context, sourceStaticDir);
    }
  } catch (e) {
    context.record('Runtime Modules', 'FAILED', messageOf(e));
    context.markError();
  }
}

function hasRuntimeGrammars(pkgGrammarsDir: string, grammarsDest: string): boolean {
  if (!fileExists(pkgGrammarsDir)) return false;
  return fs.readdirSync(pkgGrammarsDir).every((entry: string) => {
    const srcFile = path.join(pkgGrammarsDir, entry);
    const destFile = path.join(grammarsDest, entry);
    if (!fileExists(destFile)) return false;
    try {
      return fs.readFileSync(srcFile).equals(fs.readFileSync(destFile));
    } catch {
      return false;
    }
  });
}

function syncAndVerifyRuntimeParity(sourceRoot: string, context: DoctorContext): void {
  const srcDist = path.join(sourceRoot, 'dist');
  const destDist = path.join(SKILLS_DB_DIR, 'dist');
  const skipRelPaths = new Set<string>();
  if (fileExists(path.join(sourceRoot, 'src', 'templates')) || fileExists(path.join(srcDist, 'templates'))) skipRelPaths.add('templates');
  for (const staticFile of ['mcp_tool_manifest.json', 'file_tools_launcher.sh']) {
    if (fileExists(path.join(sourceRoot, 'src', staticFile)) || fileExists(path.join(srcDist, 'src', staticFile))) {
      skipRelPaths.add(`src/${staticFile}`);
    }
  }
  if (fileExists(srcDist) && fileExists(destDist)) {
    pruneStaleDistArtifacts(srcDist, destDist);
    pruneRemovedMirrorFiles(srcDist, destDist, { skipRelPaths });
  }
  ensureWorkspaceLinksInRuntime(SKILLS_DB_DIR, sourceRoot);
  let parity = verifyRuntimeSyncParity(sourceRoot, SKILLS_DB_DIR);
  let parityRepaired = false;
  if (!parity.ok) {
    installCliRuntime({ sourceRoot, throwOnError: false });
    parity = verifyRuntimeSyncParity(sourceRoot, SKILLS_DB_DIR);
    parityRepaired = parity.ok;
  }
  if (parity.ok) {
    context.record(
      'Runtime Mirror Parity',
      parityRepaired ? 'REPAIRED' : 'HEALTHY',
      parityRepaired
        ? `Repaired ${parity.checked} runtime file(s) from ${sourceRoot}`
        : `${parity.checked} runtime file(s) verified byte-identical`
    );
    if (parityRepaired) context.incrementRepairs();
  } else {
    context.record(
      'Runtime Mirror Parity',
      'FAILED',
      `${parity.mismatches.length} mismatch(es) remain: ${parity.mismatches.slice(0, 3).join(', ')}`
    );
    context.markError();
  }
}

function repairFileToolsSubsystem(context: DoctorContext, sourceRoot: string | null = resolveAuthoritativeDoctorSourceRoot()): void {
  const compiledDir = sourceRoot ? path.join(sourceRoot, 'dist', 'src') : (fileExists(DIST_SRC_DIR) ? DIST_SRC_DIR : SRC_DIR);
  const sourceSrcDir = sourceRoot
    ? (fileExists(path.join(sourceRoot, 'src')) ? path.join(sourceRoot, 'src') : compiledDir)
    : (fileExists(SRC_DIR) ? SRC_DIR : compiledDir);
  const staticDirFor = (name: string) => fileExists(path.join(sourceSrcDir, name)) ? sourceSrcDir : compiledDir;
  const runtimeDistSrc = path.join(SKILLS_DB_DIR, 'dist', 'src');
  checkAndRepairFile('file_tools_mcp.js', FILE_TOOLS_MCP_PATH, 'File Tools MCP (file_tools_mcp.js)', context, compiledDir);
  checkAndRepairFile('file_tools_router.js', FILE_TOOLS_ROUTER_PATH, 'File Tools Router (file_tools_router.js)', context, compiledDir);
  checkAndRepairFile('file_tools_launcher.js', path.join(runtimeDistSrc, 'file_tools_launcher.js'), 'File Tools Launcher (file_tools_launcher.js)', context, compiledDir);
  checkAndRepairFile('tools_savings_logger.js', path.join(runtimeDistSrc, 'tools_savings_logger.js'), 'Tools Savings Logger (tools_savings_logger.js)', context, compiledDir);
  checkAndRepairFile('file_tools_launcher.sh', FILE_TOOLS_LAUNCHER_PATH, 'File Tools Launcher (file_tools_launcher.sh)', context, staticDirFor('file_tools_launcher.sh'));
  checkAndRepairFile('mcp_tool_manifest.json', path.join(runtimeDistSrc, 'mcp_tool_manifest.json'), 'MCP Tool Manifest (mcp_tool_manifest.json)', context, staticDirFor('mcp_tool_manifest.json'));

  if (fileExists(FILE_TOOLS_LAUNCHER_PATH) && process.platform !== 'win32') {
    try { fs.chmodSync(FILE_TOOLS_LAUNCHER_PATH, 0o755); } catch (err) { swallow(err, 'doctor_runtime#repairFileToolsSubsystem:chmod'); }
  }

  deployUtils.writeNodeExecPathRecord();
  deployUtils.writePythonCmdRecord(checkPython());

  const pkgRoot = sourceRoot || path.resolve(SRC_DIR, '..');
  const pkgAssetsDir = path.join(pkgRoot, 'assets');
  const pkgGrammarsDir = path.join(pkgAssetsDir, 'grammars');
  const grammarsDest = path.join(SKILLS_DB_DIR, 'assets', 'grammars');
  // Measure grammar presence before syncRuntimeSubdirectories() copies assets/grammars.
  const hadGrammars = hasRuntimeGrammars(pkgGrammarsDir, grammarsDest);

  const syncedSubdirs = syncRuntimeSubdirectories(sourceSrcDir, SKILLS_DB_DIR);
  if (syncedSubdirs > 0) {
    context.record('Runtime Subdirectories', 'REPAIRED', `Synced ${syncedSubdirs} outdated or missing file(s)`);
    context.incrementRepairs();
  } else {
    context.record('Runtime Subdirectories', 'HEALTHY', 'All runtime subdirectories verified');
  }

  if (fileExists(pkgAssetsDir) && !isSamePath(pkgAssetsDir, path.join(SKILLS_DB_DIR, 'assets'))) {
    copyRuntimeAssets(pkgAssetsDir, copyRecursive);
    context.record(
      'Runtime Grammars (assets/grammars)',
      hadGrammars ? 'HEALTHY' : 'REPAIRED',
      hadGrammars
        ? 'Runtime assets and grammars verified'
        : 'Restored runtime assets and grammars from package'
    );
    if (!hadGrammars) context.incrementRepairs();
  }

  if (sourceRoot) {
    syncAndVerifyRuntimeParity(sourceRoot, context);
  }

  purgeInvalidRuntimeMirrors(context);
}

// Earlier releases mirrored src/<sub>/*.js flattened into ~/.konoha/<sub>/, which
// dropped nested trees (langgraph/{nodes,edges}/, qa-automation/) while the
// deployed file_tools_router.js still requires ./mcp/runtime_state and
// ./workflow/qa-automation/qa_tools from the runtime root. A complete copy is
// legitimate and load-bearing; only a flattened one is broken. Detect flattening
// by the absence of the nested directory the mirrored code itself requires.
const RUNTIME_MIRROR_REQUIREMENTS = [
  { sub: 'mcp', required: path.join('langgraph', 'index.js') },
  { sub: 'workflow', required: path.join('qa-automation', 'qa_tools.js') }
];

function isFlattenedMirror(mirrorDir: string, requiredRelPath: string): boolean {
  if (!fileExists(mirrorDir)) return false;
  if (fileExists(path.join(mirrorDir, requiredRelPath))) return false;
  try {
    const entries = fs.readdirSync(mirrorDir, { withFileTypes: true });
    const hasFiles = entries.some((e: { isFile: () => boolean }) => e.isFile());
    const hasDirs = entries.some((e: { isDirectory: () => boolean }) => e.isDirectory());
    // A tree that lost its required nested path but still holds loose files is
    // the flattened mirror produced by the retired syncSubdirectoryFiles pass.
    return hasFiles && !hasDirs;
  } catch {
    return false;
  }
}

function purgeInvalidRuntimeMirrors(context: DoctorContext): void {
  for (const { sub, required } of RUNTIME_MIRROR_REQUIREMENTS) {
    const dir = path.join(SKILLS_DB_DIR, sub);
    if (!isFlattenedMirror(dir, required)) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      context.record(`${sub} legacy mirror`, 'REPAIRED', `Removed flattened mirror missing ${required}`);
      context.incrementRepairs();
    } catch (e) {
      context.record(`${sub} legacy mirror`, 'FAILED', messageOf(e));
      context.markError();
    }
  }
}

function installMissingFileTools(context: DoctorContext, sourceRoot: string | null = null): void {
  if (fileExists(FILE_TOOLS_MCP_PATH)) return;
  try {
    installFileTools(true, null, sourceRoot ? { sourceRoot } : undefined);
    if (fileExists(FILE_TOOLS_MCP_PATH)) {
      context.record('File Tools MCP (konoha)', 'REPAIRED', 'Installed konoha MCP server and Python helpers');
      context.incrementRepairs();
      return;
    }
  } catch (e) {
    context.record('File Tools MCP (konoha)', 'FAILED', messageOf(e));
    context.markError();
    return;
  }
  context.record('File Tools MCP (konoha)', 'FAILED', 'file_tools_mcp.js missing after install');
  context.markError();
}

interface SmokeResult {
  ok: boolean;
  error?: string;
  toolCount?: number;
}

function retryRefreshLauncher(context: DoctorContext, fileToolsSmoke: SmokeResult, directSmoke: SmokeResult, sourceRoot: string | null = null): void {
  context.record('konoha MCP smoke test', 'WARNING', `Launcher failed (${fileToolsSmoke.error}); direct node OK (${directSmoke.toolCount} tools)`);
  try {
    installFileTools(true, null, sourceRoot ? { sourceRoot } : undefined);
    const retry = smokeTestKonohaFilesMcp(true);
    if (retry.ok) {
      context.record('konoha launcher', 'REPAIRED', 'Launcher script refreshed');
      context.incrementRepairs();
    }
  } catch (err) { swallow(err, 'doctor_runtime#retryRefreshLauncher'); }
}

function testAndRepairFileToolsSmoke(context: DoctorContext, sourceRoot: string | null = null): void {
  installMissingFileTools(context, sourceRoot);

  const fileToolsSmoke = smokeTestKonohaFilesMcp(true);
  if (fileToolsSmoke.ok) {
    context.record('konoha MCP smoke test', 'HEALTHY', `${fileToolsSmoke.toolCount} tools via launcher`);
    return;
  }

  const directSmoke = smokeTestKonohaFilesMcp(false);
  if (directSmoke.ok) {
    retryRefreshLauncher(context, fileToolsSmoke, directSmoke, sourceRoot);
    return;
  }

  if (installFileTools(true, null, sourceRoot ? { sourceRoot } : undefined)) {
    const repairedSmoke = smokeTestKonohaFilesMcp(true);
    if (repairedSmoke.ok) {
      context.record('konoha MCP smoke test', 'REPAIRED', 'Synced runtime subdirectories and verified MCP smoke test');
      context.incrementRepairs();
      return;
    }
    context.record('konoha MCP smoke test', 'FAILED', repairedSmoke.error || directSmoke.error || fileToolsSmoke.error);
    context.markError();
    return;
  }

  context.record('konoha MCP smoke test', 'FAILED', directSmoke.error || fileToolsSmoke.error);
  context.markError();
}

function resolveDependencyRepairSourceRoot(): string {
  const localRoot = fileExists(path.join(path.resolve(SRC_DIR, '..'), 'package.json'))
    ? path.resolve(SRC_DIR, '..')
    : path.resolve(DIST_SRC_DIR, '..', '..');
  if (!isSamePath(localRoot, SKILLS_DB_DIR)) return localRoot;
  const markerPath = path.join(SKILLS_DB_DIR, '.package_root');
  if (!fileExists(markerPath)) return localRoot;
  try {
    const recorded = fs.readFileSync(markerPath, 'utf-8').trim();
    if (
      recorded &&
      !isSamePath(recorded, SKILLS_DB_DIR) &&
      fileExists(path.join(recorded, 'package.json')) &&
      fileExists(path.join(recorded, 'node_modules'))
    ) {
      return path.resolve(recorded);
    }
  } catch { /* fall back to localRoot */ }
  return localRoot;
}

function checkAndRepairRuntimeDependencies(context: DoctorContext): void {
  const pkgPath = path.join(SKILLS_DB_DIR, 'package.json');
  if (!fileExists(pkgPath)) return;
  let declaredDeps: string[] = [];
  try {
    declaredDeps = Object.keys((JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { dependencies?: Record<string, string> }).dependencies || {});
  } catch {
    declaredDeps = [];
  }
  if (declaredDeps.length === 0) return;
  const brokenBefore = listBrokenOrStaleDependencies(SKILLS_DB_DIR, pkgPath, declaredDeps);
  if (brokenBefore.length === 0) {
    context.record('Runtime Dependencies (node_modules)', 'HEALTHY', 'All runtime and transitive dependencies verified');
    return;
  }
  const sourceRoot = resolveDependencyRepairSourceRoot();
  installRuntimePackageDependencies(SKILLS_DB_DIR, false, sourceRoot);
  const brokenAfter = listBrokenOrStaleDependencies(SKILLS_DB_DIR, pkgPath, declaredDeps);
  if (brokenAfter.length === 0) {
    context.record('Runtime Dependencies (node_modules)', 'REPAIRED', `Repaired broken/missing dependencies: ${brokenBefore.join(', ')}`);
    context.incrementRepairs();
    return;
  }
  context.record('Runtime Dependencies (node_modules)', 'FAILED', `Unresolved dependencies: ${brokenAfter.join(', ')}`);
  context.markError();
}

function testServerMcpSmoke(context: DoctorContext): void {
  const serverSmoke = smokeTestKonohaFilesMcp(false, { serverPath: path.join(SKILLS_DB_DIR, 'dist', 'src', 'server.js') });
  if (serverSmoke.ok) {
    context.record('konoha server MCP smoke test', 'HEALTHY', `${serverSmoke.toolCount} tools via server.js`);
    return;
  }
  context.record('konoha server MCP smoke test', 'FAILED', serverSmoke.error || 'server.js failed to boot');
  context.markError();
}

interface DoctorEpFallbackEntry {
  pipeline?: string;
  device?: string;
  stage?: string;
  error?: string;
}

interface DoctorPipelineEpState {
  selected?: string | null;
  attempted?: string[];
  fallbackReasons?: DoctorEpFallbackEntry[];
}

interface DoctorOnnxRuntimeStatus {
  semanticStatus?: string;
  executionProvider?: {
    selected?: string | null;
    attempted?: string[];
    fallbackReasons?: DoctorEpFallbackEntry[];
    embed?: DoctorPipelineEpState | null;
    rerank?: DoctorPipelineEpState | null;
  } | null;
  reason?: string;
}

function _formatPipelineFallbackNote(fallbacks: readonly DoctorEpFallbackEntry[]): string {
  if (fallbacks.length === 0) return '';
  const items = fallbacks.map((f) => `${f.device || 'unknown'}:${f.stage || 'init'}`);
  return ` (fallback: ${items.join(', ')})`;
}

function _collectPipelineFallbacks(
  pipeline: 'embed' | 'rerank',
  epState: DoctorPipelineEpState | null | undefined,
  sharedFallbacks: readonly DoctorEpFallbackEntry[]
): DoctorEpFallbackEntry[] {
  if (epState && Array.isArray(epState.fallbackReasons)) {
    return epState.fallbackReasons;
  }
  return sharedFallbacks.filter((entry) => entry.pipeline === pipeline);
}

function formatOnnxComputeModeDetail(status: DoctorOnnxRuntimeStatus): string {
  const semanticStatus = status.semanticStatus || 'unknown';
  const reasonSuffix = status.reason ? ` (${status.reason})` : '';
  const ep = status.executionProvider;
  const sharedFallbacks = Array.isArray(ep?.fallbackReasons) ? ep.fallbackReasons : [];
  const embedSel = ep?.embed?.selected ?? null;
  const rerankSel = ep?.rerank?.selected ?? null;
  const embedFallbacks = _collectPipelineFallbacks('embed', ep?.embed, sharedFallbacks);
  const rerankFallbacks = _collectPipelineFallbacks('rerank', ep?.rerank, sharedFallbacks);
  const hasPerPipelineDetail = Boolean(ep?.embed || ep?.rerank);
  const hasFallbacks = embedFallbacks.length > 0 || rerankFallbacks.length > 0 || sharedFallbacks.length > 0;

  if (!hasPerPipelineDetail) {
    const provider = ep?.selected || 'cpu (lazy runtime selection)';
    const fallbackNote = _formatPipelineFallbackNote(sharedFallbacks);
    return `semantic=${semanticStatus}, executionProvider=${provider}${fallbackNote}${reasonSuffix}`;
  }

  if (!embedSel && !rerankSel && !ep?.selected && !hasFallbacks) {
    return `semantic=${semanticStatus}, executionProvider=cpu (lazy runtime selection)${reasonSuffix}`;
  }

  if (embedSel && embedSel === rerankSel && !hasFallbacks) {
    return `semantic=${semanticStatus}, executionProvider=${embedSel}${reasonSuffix}`;
  }

  const provider = ep?.selected || (embedSel && rerankSel ? (embedSel === rerankSel ? embedSel : 'mixed') : (embedSel ?? rerankSel)) || 'none';
  const embedLabel = `embed=${embedSel ?? 'lazy'}${_formatPipelineFallbackNote(embedFallbacks)}`;
  const rerankLabel = `rerank=${rerankSel ?? 'lazy'}${_formatPipelineFallbackNote(rerankFallbacks)}`;
  return `semantic=${semanticStatus}, executionProvider=${provider} [${embedLabel}, ${rerankLabel}]${reasonSuffix}`;
}

function checkOnnxComputeMode(context: DoctorContext): void {
  try {
    const status = getRuntimeStatus() as DoctorOnnxRuntimeStatus;
    context.record('ONNX Compute Mode', 'HEALTHY', formatOnnxComputeModeDetail(status));
  } catch (err) {
    context.record('ONNX Compute Mode', 'WARN', `Runtime status check skipped: ${messageOf(err)}`);
  }
}

function checkAndRepairRuntimeFiles(context: DoctorContext): void {
  const sourceRoot = resolveAuthoritativeDoctorSourceRoot();
  repairCoreModules(context, sourceRoot);
  repairFileToolsSubsystem(context, sourceRoot);
  checkAndRepairRuntimeDependencies(context);
  checkOnnxComputeMode(context);
  testAndRepairFileToolsSmoke(context, sourceRoot);
  testServerMcpSmoke(context);
}

/**
 * `konoha doctor --clean-cyber-pack`
 *
 * Removes the opt-in cyber pack from an existing install: DB backup, indexed
 * rows, on-disk copies, then state `removed`. Idempotent.
 */
function cleanCyberPack(context: DoctorContext): void {
  const cyberPack = require('@konoha/domain').cyberPack;
  const db = require('../../src/db');
  let conn = null;
  try {
    conn = db.getConnection(null, false);
    const before = cyberPack.status(conn);
    if (before.state === 'removed' && before.rows === 0) {
      context.record('Cyber pack', 'HEALTHY', 'already clean');
      return;
    }
    const result = cyberPack.remove({ conn });
    context.record(
      'Cyber pack',
      'REPAIRED',
      `removed ${result.removedRows} rows, ${result.removedChunks} chunks, ${result.removedDirs.length} dirs; backup ${result.backupPath}`
    );
    context.incrementRepairs();
  } catch (e) {
    context.record('Cyber pack', 'FAILED', messageOf(e));
    context.markError();
  } finally {
    try { if (conn) conn.close(); } catch (_) { /* ignore */ }
  }
}

/**
 * `konoha doctor --restore-anbu`
 *
 * Re-copies the ANBU skill template and its agents.yaml row. Never restores the
 * cyber pack.
 */
function restoreAnbu(context: DoctorContext): void {
  const { syncTemplateSkills } = require('../lib/runtime_lifecycle');
  const anbuSrc = path.join(TEMPLATES_DIR, 'skills', 'anbu-skill');
  if (!fileExists(anbuSrc)) {
    context.record('ANBU skill', 'FAILED', `Template missing: ${anbuSrc}`);
    context.markError();
    return;
  }
  try {
    const synced = syncTemplateSkills();
    context.record('ANBU skill', 'REPAIRED', `Re-synced ${synced} skill file(s) from package templates`);
    context.incrementRepairs();
  } catch (e) {
    context.record('ANBU skill', 'FAILED', messageOf(e));
    context.markError();
  }
}

export { checkAndRepairFile, checkAndRepairRuntimeFiles, repairFileToolsSubsystem, purgeInvalidRuntimeMirrors, cleanCyberPack, restoreAnbu, checkOnnxComputeMode, formatOnnxComputeModeDetail };
