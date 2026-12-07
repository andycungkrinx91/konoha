import { messageOf } from './cli_types.js';


const fs = require('fs');
const path = require('path');

const {
  HOME,
  PROJECT_ROOT,
  SKILLS_DB_DIR,
  DB_PATH,
  SERVER_PATH,
  FILE_TOOLS_MCP_PATH,
  MCP_CONFIG_PATH,
  DEFAULT_SKILLS_DIRS,
  SRC_DIR,
  TEMPLATES_DIR,
  resolvePackagedSkillsDir
} = require('./paths');
const { fileExists, ensureDir, checkPython } = require('./prompt');
const { info, warn, success, getCliVersion } = require('./format');
const { installUv } = require('./extension');
const agentManager = require('../../src/agent_manager');
const {
  ensureCoreDirectories,
  installFileTools
} = require('./runtime_mcp');
const {
  copyIfDifferent,
  installCliRuntime
} = require('./runtime_install');

let currentCwd = HOME;
try {
  currentCwd = process.cwd();
} catch (_) {
  if (process.env.PWD) {
    try {
      if (fs.existsSync(process.env.PWD)) currentCwd = process.env.PWD;
    } catch (_) { /* intentional best-effort fallback */ }
  }
}

function hasCompleteDatabaseSchema(_ = null) {
  if (!fileExists(DB_PATH)) return false;
  const Database = require('@konoha/kernel').SqliteDatabase;
  let db: { prepare: (s: string) => { all: () => Array<{ name: string }> }; close: () => void } | null = null;
  try {
    db = new Database(DB_PATH, { readonly: true });
    const required = ['skills', 'skills_fts', 'tool_calls', 'active_sessions', 'agents', 'bridges'];
    const rows = db!.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const actual = new Set(rows.map((r: { name: string }) => r.name));
    for (const req of required) {
      if (!actual.has(req)) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    try { if (db) db.close(); } catch { /* best-effort close */ }
  }
}

function countSkillsInDir(dir: string): number {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.filter((e: { name: string; isDirectory: () => boolean; isFile: () => boolean }) =>
      (e.isDirectory() && fileExists(path.join(dir, e.name, 'SKILL.md'))) ||
      (e.isFile() && e.name.endsWith('-skill.md'))
    ).length;
  } catch {
    return 0;
  }
}

function detectSkillsDirs() {
  const found = [];
  for (const dir of DEFAULT_SKILLS_DIRS) {
    if (!fileExists(dir)) continue;
    const count = countSkillsInDir(dir);
    if (count > 0) found.push({ path: dir, count });
  }
  return found;
}

function detectCustomSkills(skillsDir: string): string[] {
  try {
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
    const skills = [];
    for (const e of entries) {
      if (e.isDirectory() && fileExists(path.join(skillsDir, e.name, 'SKILL.md'))) {
        skills.push(e.name);
      } else if (e.isFile() && e.name.endsWith('-skill.md')) {
        skills.push(e.name);
      }
    }
    return skills;
  } catch {
    return [];
  }
}

function hasCanonicalGeninSkill(skillsDir: string): boolean {
  return fileExists(path.join(skillsDir, 'genin-skill', 'SKILL.md'));
}

function verifySkillDatabaseContract(python = null, requiredSkill = 'genin-skill') {
  if (!fileExists(DB_PATH)) {
    return { ok: false, reason: 'skills database is unavailable' };
  }
  const Database = require('@konoha/kernel').SqliteDatabase;
  let db: { prepare: (s: string) => { get: (v?: string) => unknown; all: () => Array<{ name: string }> }; close: () => void } | null = null;
  try {
    db = new Database(DB_PATH, { readonly: true });
    const hasRequired = !!db!.prepare('SELECT 1 FROM skills WHERE name = ?').get(requiredSkill);
    const legacy = db!.prepare("SELECT name FROM skills WHERE name LIKE 'deep-code-explorer%' OR skill_name = 'deep-code-explorer'").all().map((r: { name: string }) => r.name);
    if (!hasRequired) {
      return { ok: false, reason: `required skill ${requiredSkill} is not indexed` };
    }
    if (legacy.length > 0) {
      return { ok: false, reason: `legacy skill rows remain: ${legacy.join(', ')}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: messageOf(err) };
  } finally {
    try { if (db) db.close(); } catch { /* best-effort close */ }
  }
}

function syncTemplateSkills(options = {}) {
  try {
    return syncTemplateSkillsOrThrow(options);
  } catch (_) {
    return 0;
  }
}

function syncTemplateSkillsOrThrow(options = {}) {
  const { syncAllGlobalClientSkills } = require('@konoha/domain');
  const res = syncAllGlobalClientSkills(options);
  return (res.installed || 0) + (res.patched || 0);
}

interface FingerprintState {
  maxMtime: number;
  count: number;
  totalSize: number;
}

function processFingerprintEntry(p: string, stack: string[], state: FingerprintState): void {
  try {
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      stack.push(p);
    } else {
      state.count++;
      state.totalSize += st.size;
      if (st.mtimeMs > state.maxMtime) state.maxMtime = st.mtimeMs;
    }
  } catch { /* best-effort */ }
}

function _treeFingerprint(root: string): string | null {
  const state: FingerprintState = { maxMtime: 0, count: 0, totalSize: 0 };
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      processFingerprintEntry(path.join(dir, entry.name), stack, state);
    }
  }
  return `${state.maxMtime.toFixed(0)}:${state.count}:${state.totalSize}`;
}

function copyFileIfChanged(s: string, d: string): void {
  try {
    const ss = fs.statSync(s);
    let needsCopy = true;
    try {
      const ds = fs.statSync(d);
      needsCopy = ss.mtimeMs > ds.mtimeMs || ss.size !== ds.size;
    } catch { /* best-effort */ }
    if (needsCopy) {
      fs.copyFileSync(s, d);
      try { fs.utimesSync(d, ss.atime, ss.mtime); } catch { /* best-effort */ }
    }
  } catch { /* best-effort */ }
}

function walkCopySkills(dir: string, srcRoot: string, destRoot: string): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(dir, entry.name);
    const d = path.join(destRoot, path.relative(srcRoot, s));
    if (entry.isDirectory()) {
      ensureDir(d);
      walkCopySkills(s, srcRoot, destRoot);
    } else if (entry.isFile()) {
      copyFileIfChanged(s, d);
    }
  }
}

function copySkillsDirFast(srcRoot: string, destRoot: string): void {
  if (!fileExists(srcRoot)) return;
  ensureDir(destRoot);
  const srcFp = _treeFingerprint(srcRoot);
  const fpMarker = destRoot + '.fingerprint';
  let destFp = null;
  try { destFp = fs.readFileSync(fpMarker, 'utf-8').trim(); } catch { /* best-effort */ }
  if (srcFp === destFp) return;

  walkCopySkills(srcRoot, srcRoot, destRoot);
  try { fs.writeFileSync(fpMarker, srcFp); } catch { /* best-effort */ }
}

function checkAutoSetupNeeded(
  force: boolean,
  statePath: string,
  cliVer: string,
  agentsYamlPath: string
): { needed: boolean; versionChanged: boolean } {
  if (!force && (!fileExists(DB_PATH) || !fileExists(SERVER_PATH))) {
    return { needed: false, versionChanged: false };
  }
  if (!fileExists(statePath)) {
    return { needed: true, versionChanged: true };
  }
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const prevVersion = state?.version || null;
    let agentsMtime = 0;
    try { agentsMtime = fs.statSync(agentsYamlPath).mtimeMs; } catch { /* best-effort */ }
    const coreFilesExist = fileExists(DB_PATH) && fileExists(SERVER_PATH) && fileExists(FILE_TOOLS_MCP_PATH) && fileExists(MCP_CONFIG_PATH);
    if (!force && coreFilesExist && state?.version === cliVer && state?.agentsMtime === agentsMtime) {
      return { needed: false, versionChanged: false };
    }
    return { needed: true, versionChanged: prevVersion !== cliVer };
  } catch {
    return { needed: true, versionChanged: true };
  }
}

function copyRuntimeConfigFiles() {
  ensureCoreDirectories();
  try {
    const entries = fs.readdirSync(SRC_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && (entry.name.endsWith('.js') || entry.name === 'mcp_tool_manifest.json')) {
        copyIfDifferent(path.join(SRC_DIR, entry.name), path.join(SKILLS_DB_DIR, entry.name));
      }
    }
  } catch (_) { /* best-effort */ }

  const legacyPyFiles = ['server.py', 'vector_search.py', 'db.py', 'migrate.py', 'db_stats.py', 'db_savings.py', 'db_bridges.py', 'agent_stats.py', 'persona_memory.py', 'circuit_breaker.py'];
  legacyPyFiles.forEach(f => {
    const legacyPath = path.join(SKILLS_DB_DIR, f);
    if (fileExists(legacyPath)) {
      try { fs.unlinkSync(legacyPath); } catch { /* best-effort */ }
    }
  });

  installCliRuntime();
  installFileTools(true);
  const pkgSrc = path.join(PROJECT_ROOT, 'package.json');
  const pkgDest = path.join(SKILLS_DB_DIR, 'package.json');
  if (fileExists(pkgSrc)) copyIfDifferent(pkgSrc, pkgDest);

  const docsSrc = path.join(PROJECT_ROOT, 'docs');
  const docsDest = path.join(SKILLS_DB_DIR, 'docs');
  if (fileExists(docsSrc) && path.resolve(docsSrc) !== path.resolve(docsDest)) {
    try {
      fs.cpSync(docsSrc, docsDest, { recursive: true, force: true });
    } catch (err) {
      warn(`Failed to copy docs from ${docsSrc} to ${docsDest}: ${messageOf(err)}`);
    }
  }
}

function runBootstrapProcess(bootstrapOptions: Record<string, unknown>): Promise<boolean> {
  const migrate = require('../../src/migrate');
  const attempt = async (opts: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      return await migrate.runMigration(opts);
    } catch (err) {
      return { ok: false, reason: messageOf(err) };
    }
  };
  return (async () => {
    let result = await attempt(bootstrapOptions);
    if (result && result.ok !== false) return true;
    const fallbackResult = await attempt({
      skillsDir: bootstrapOptions.skillsDir,
      skills: bootstrapOptions.skills,
      requireSkill: bootstrapOptions.requireSkill,
      skillsOnly: true,
      skipEmbeddings: true
    });
    return Boolean(fallbackResult && fallbackResult.ok !== false);
  })();
}

async function bootstrapSkillsMigration(pkgSkillsDir: string): Promise<unknown> {
  process.env.KONOHA_SEMANTIC_SEARCH = process.env.KONOHA_SEMANTIC_SEARCH || '1';
  const skipEmbeddings = process.env.KONOHA_SEMANTIC_SEARCH === '0' || process.env.KONOHA_SEMANTIC_SEARCH === 'false';

  if (fileExists(pkgSkillsDir)) {
    const skills = detectCustomSkills(pkgSkillsDir);
    if (skills.length > 0) {
      const done = await runBootstrapProcess({
        skillsDir: pkgSkillsDir,
        skills,
        requireSkill: ['genin-skill'],
        skipEmbeddings,
        rebuildEmbeddings: !skipEmbeddings
      });
      if (done) return;
    }
  }

  try {
    await require('../../src/migrate').runMigration({
      requireSkill: ['genin-skill'],
      skipEmbeddings,
      rebuildEmbeddings: !skipEmbeddings
    });
  } catch (err) {
    warn(`Skills bootstrap migration skipped: ${messageOf(err)}`);
  }
}

async function ensureAutoSetup(force = false) {
  const AUTO_SETUP_STATE_PATH = path.join(SKILLS_DB_DIR, '.auto_setup_state.json');
  const cliVer = getCliVersion();
  const agentsYamlPath = path.join(HOME, '.agents', 'agents.yaml');
  const { needed, versionChanged } = checkAutoSetupNeeded(force, AUTO_SETUP_STATE_PATH, cliVer, agentsYamlPath);
  if (!needed) return;

  copyRuntimeConfigFiles();

  syncTemplateSkills();
  const pkgSkillsDir = resolvePackagedSkillsDir();

  installUv(true);

  if (!fileExists(agentsYamlPath)) {
    try { agentManager.loadAgents(false, true); } catch (_) { /* best-effort */ }
  }

  const _forceRefresh = { force: force || versionChanged };

  if (_forceRefresh.force) {
    try {
      const deployUtils = require('../../src/deploy_utils');
      deployUtils.cleanKonohaRuntimeDir({ silent: true, vacuumDatabase: versionChanged });
    } catch (_) { /* best-effort runtime cleanup */ }
    installFileTools(true);
  }

  if (!fileExists(DB_PATH) || versionChanged || _forceRefresh.force) {
    if (!hasCanonicalGeninSkill(pkgSkillsDir)) {
      throw new Error(`Packaged canonical skill missing: ${path.join(pkgSkillsDir, 'genin-skill', 'SKILL.md')}`);
    }
    await bootstrapSkillsMigration(pkgSkillsDir);
  }

  writeAutoSetupMarkers(cliVer);
}

function writeAutoSetupMarkers(cliVer: string = getCliVersion()): void {
  const autoSetupStatePath = path.join(SKILLS_DB_DIR, '.auto_setup_state.json');
  const agentsYamlPath = path.join(HOME, '.agents', 'agents.yaml');
  try {
    ensureDir(SKILLS_DB_DIR);
    let agentsMtime = 0;
    try { agentsMtime = fs.statSync(agentsYamlPath).mtimeMs; } catch { /* best-effort */ }
    fs.writeFileSync(autoSetupStatePath, JSON.stringify({ version: cliVer, agentsMtime, timestamp: Date.now() }), 'utf8');
    const doneMarker = path.join(SKILLS_DB_DIR, '.autosetup-done');
    if (!fileExists(doneMarker)) fs.writeFileSync(doneMarker, `${Date.now()}\n`);
  } catch (err) {
    warn(`Failed to write auto-setup state marker: ${messageOf(err)}`);
  }
}

function _buildActiveSkillsSet(agents: Array<{ skills?: string[] }>): Set<string> {
  const activeSkills = new Set<string>();
  for (const agent of agents) {
    if (Array.isArray(agent.skills)) {
      for (const s of agent.skills) {
        const parent = s.split('/')[0];
        const cleanParent = parent.endsWith('.md') ? parent.slice(0, -3) : parent;
        activeSkills.add(cleanParent.toLowerCase());
      }
    }
  }
  return activeSkills;
}

function isCanonicalSkill(skillName: string, cleanName: string): boolean {
  const templateSkillsDir = path.join(TEMPLATES_DIR, 'skills');
  return fs.existsSync(path.join(templateSkillsDir, skillName)) ||
         fs.existsSync(path.join(templateSkillsDir, cleanName)) ||
         fs.existsSync(path.join(templateSkillsDir, `${cleanName}-skill.md`));
}

interface SkillDirEntry {
  name: string;
  isFile: () => boolean;
}

function backupUnusedSkill(
  entry: SkillDirEntry,
  skillsDir: string,
  backupSkillsDir: string,
  yyyymmdd: string
): void {
  const skillName = entry.name;
  const cleanName = skillName.endsWith('.md') ? skillName.slice(0, -3) : skillName;
  if (isCanonicalSkill(skillName, cleanName)) return;

  const srcPath = path.join(skillsDir, skillName);
  const destPath = path.join(backupSkillsDir, `${cleanName}-${yyyymmdd}${entry.isFile() ? '.md' : ''}`);

  info(`🧹 Found unused/unembedded skill "${skillName}". Moving to backup...`);
  try {
    fs.mkdirSync(backupSkillsDir, { recursive: true });
    if (fs.existsSync(destPath)) fs.rmSync(destPath, { recursive: true, force: true });
    fs.renameSync(srcPath, destPath);
    success(`✓ Moved: ${skillName} ➔ ${destPath}`);
  } catch (err) {
    warn(`⚠️ Failed to move ${skillName}: ${messageOf(err)}`);
  }
}

function _pruneSkillsDir(
  skillsDir: string,
  activeSkills: Set<string>,
  backupSkillsDir: string,
  yyyymmdd: string
): void {
  if (!fileExists(skillsDir)) return;
  const absSkillsDir = path.resolve(skillsDir);
  const projectAgentsSkills = path.resolve(currentCwd, '.agents', 'skills');
  const projectAgentSkills = path.resolve(currentCwd, '.agent', 'skills');
  if ((absSkillsDir === projectAgentsSkills || absSkillsDir === projectAgentSkills) && currentCwd !== HOME) {
    info(`Skipping pruning for project-level skills directory: ${skillsDir}`);
    return;
  }

  let entries = [];
  try { entries = fs.readdirSync(skillsDir, { withFileTypes: true }); } catch (_) { return; }

  for (const entry of entries) {
    const isSkill = (entry.isDirectory() && fileExists(path.join(skillsDir, entry.name, 'SKILL.md'))) ||
                    (entry.isFile() && entry.name.endsWith('-skill.md'));
    if (!isSkill) continue;
    const cleanName = entry.name.endsWith('.md') ? entry.name.slice(0, -3) : entry.name;
    if (!activeSkills.has(cleanName.toLowerCase())) {
      backupUnusedSkill(entry, skillsDir, backupSkillsDir, yyyymmdd);
    }
  }
}

function updateGeminiMd(silent = false) {
  agentManager.regenerateAndDeploy(silent);
}

function moveUnusedSkills(_skillsDirs: string[], _agents: Array<{ skills?: string[] }>): void {
  // Ownership boundary invariant: Konoha NEVER moves or deletes external user skills
  // from global or project-level skill directories. External skills are indexed in-place.
}

function copyModelRepoFiles(repoSrc: string, repoDest: string): void {
  const coreFiles = ['config.json', 'tokenizer.json', 'tokenizer_config.json', path.join('onnx', 'model_quantized.onnx')];
  for (const rel of coreFiles) {
    const srcFile = path.join(repoSrc, rel);
    const destFile = path.join(repoDest, rel);
    if (!fileExists(srcFile) || path.resolve(srcFile) === path.resolve(destFile)) continue;
    ensureDir(path.dirname(destFile));
    fs.copyFileSync(srcFile, destFile);
  }
}

function copyBundledModelAssets(modelsSrc: string, modelsDest: string): void {
  for (const orgEntry of fs.readdirSync(modelsSrc, { withFileTypes: true })) {
    if (!orgEntry.isDirectory() || orgEntry.name.startsWith('.')) continue;
    const orgSrc = path.join(modelsSrc, orgEntry.name);
    for (const repoEntry of fs.readdirSync(orgSrc, { withFileTypes: true })) {
      if (!repoEntry.isDirectory() || repoEntry.name.startsWith('.')) continue;
      copyModelRepoFiles(path.join(orgSrc, repoEntry.name), path.join(modelsDest, orgEntry.name, repoEntry.name));
    }
  }
}

function parseSafeDaemonPid(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const pid = Number(trimmed);
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || pid === process.ppid) return null;
  return pid;
}

function killPidSafe(pid: number): void {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || pid === process.ppid) return;
  const { execSync } = require('child_process') as typeof import('child_process');
  try {
    if (process.platform === 'win32') execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore', windowsHide: true });
    else process.kill(pid, 'SIGTERM');
  } catch { /* process already exited */ }
}

function terminateDaemonPidFile(pidPath: string, pidName: string): string | null {
  if (!fs.existsSync(pidPath)) return null;
  try {
    const pid = parseSafeDaemonPid(fs.readFileSync(pidPath, 'utf8'));
    if (pid === null) return null;
    killPidSafe(pid);
    try { fs.rmSync(pidPath, { force: true, maxRetries: 3 }); } catch { /* advisory */ }
    return `${pidName}:${pid}`;
  } catch {
    return null;
  }
}

async function stopActiveKonohaDaemons(options: { konohaRoot?: string; uiPort?: number; allowInSandbox?: boolean } = {}): Promise<{ stopped: string[] }> {
  const stopped: string[] = [];
  if (process.env.KONOHA_TEST_SANDBOX === '1' && !options.allowInSandbox) return { stopped };
  const konohaRoot = options.konohaRoot || process.env.KONOHA_HOME || SKILLS_DB_DIR || path.join(HOME, '.konoha');
  if (!fs.existsSync(konohaRoot)) return { stopped };

  const pidNames = new Set<string>(['ui.pid', 'bridge.pid']);
  if (typeof options.uiPort === 'number') pidNames.add(`ui-${options.uiPort}.pid`);
  try {
    for (const entry of fs.readdirSync(konohaRoot)) {
      if (/^ui-\d+\.pid$/.test(entry)) pidNames.add(entry);
    }
  } catch { /* non-fatal */ }

  for (const pidName of pidNames) {
    const entry = terminateDaemonPidFile(path.join(konohaRoot, pidName), pidName);
    if (entry) stopped.push(entry);
  }
  return { stopped };
}

export { checkPython, checkAutoSetupNeeded, hasCompleteDatabaseSchema, detectSkillsDirs, detectCustomSkills, hasCanonicalGeninSkill, verifySkillDatabaseContract, syncTemplateSkills, syncTemplateSkillsOrThrow, copySkillsDirFast, ensureAutoSetup, writeAutoSetupMarkers, updateGeminiMd, moveUnusedSkills, copyBundledModelAssets, stopActiveKonohaDaemons };
