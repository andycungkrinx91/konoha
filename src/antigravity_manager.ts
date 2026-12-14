
import canonicalAgents = require('@konoha/kernel');
import antigravityAgents = require('./antigravity_agents');
import fs = require('fs');
import path = require('path');
import os = require('os');
import childProcess = require('child_process');
import platformUtils = require('@konoha/kernel');
import rtkInstaller = require('./rtk_installer');
import deployUtils = require('./deploy_utils');
import aislopConfig = require('@konoha/kernel');
import agentFileSafety = require('@konoha/domain');

const { getCanonicalAgentNames } = canonicalAgents;
const { buildAgentJson, ensureAntigravityAgents, buildDefineSubagentArgs, removeAntigravityAgents } = antigravityAgents;
const { getRtkCommand, isRtkInstalled } = platformUtils;
const { ensureRtkInstalled, refreshRtk } = rtkInstaller;
const { KONOHA_CANONICAL_TOOLS, resolveCompatibleNode } = deployUtils;
const { ensureClientAislopConfig } = aislopConfig;
const { writeManagedFileSafe, snapshotNonKonohaRuleFiles, restoreNonKonohaRuleFiles } = agentFileSafety;

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const ANTIGRAVITY_AGENTS_GLOBAL = path.join(HOME, '.gemini', 'antigravity-cli', 'agents');
const ANTIGRAVITY_AGENT_DIRS = Object.freeze([
  path.join(HOME, '.gemini', 'config', 'agents'),
  path.join(HOME, '.gemini', 'antigravity-cli', 'agents'),
  path.join(HOME, '.gemini', 'antigravity-ide', 'agents')
]);

// Dynamic JSON client configuration dictionary whose shape varies across IDE versions.
interface AnyRec { [key: string]: any }

function detectAntigravityIde(options: AnyRec = {}): AnyRec {
  const env = options.env || process.env;
  const home = options.home || HOME;
  const exists = options.fileExists || fs.existsSync;
  const commandAvailable = options.commandAvailable || ((command: string) => {
    const probe = process.platform === 'win32' ? 'where.exe' : 'which';
    try {
      return childProcess.spawnSync(probe, [command], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).status === 0;
    } catch (err) {
      platformUtils.swallow(err, 'antigravity_manager:commandAvailable');
      return false;
    }
  });
  const override = env.KONOHA_ANTIGRAVITY_IDE;

  if (override === '1' || override === 'true') {
    return { present: true, source: 'override', reason: 'KONOHA_ANTIGRAVITY_IDE enables the IDE' };
  }
  if (override === '0' || override === 'false') {
    return { present: false, source: 'override', reason: 'KONOHA_ANTIGRAVITY_IDE disables the IDE' };
  }

  const ideState = path.join(home as string, '.gemini', 'antigravity-ide');
  const ideMarkers = [path.join(ideState, 'brain'), path.join(ideState, 'settings.json'), path.join(ideState, 'extensions')];
  if (ideMarkers.some(exists)) {
    return { present: true, source: 'state-directory', path: ideState, reason: 'Antigravity IDE state detected' };
  }

  for (const command of ['antigravity', 'antigravity-ide']) {
    if (commandAvailable(command)) {
      return { present: true, source: 'executable', path: command, reason: 'Antigravity IDE executable detected' };
    }
  }

  return { present: false, source: 'none', reason: 'Antigravity IDE was not detected' };
}

function _cleanExtensionsJson(extJsonPath: string): void {
  if (!fs.existsSync(extJsonPath)) return;
  try {
    const entries = JSON.parse(fs.readFileSync(extJsonPath, 'utf8'));
    if (!Array.isArray(entries)) return;
    const filtered = entries.filter((e: AnyRec) => e?.identifier?.id?.toLowerCase() !== 'andycungkrinx91.konoha-bridge' && !(e?.relativeLocation || '').startsWith('andycungkrinx91.konoha-bridge'));
    if (filtered.length !== entries.length) {
      fs.writeFileSync(extJsonPath, JSON.stringify(filtered, null, 2) + '\n');
    }
  } catch (err) { platformUtils.swallow(err, 'antigravity_manager:cleanExtensionsJson'); }
}

function _cleanObsoleteJson(obsoletePath: string): void {
  if (!fs.existsSync(obsoletePath)) return;
  try {
    const obsolete = JSON.parse(fs.readFileSync(obsoletePath, 'utf8'));
    let modified = false;
    for (const key of Object.keys(obsolete)) {
      if (key.startsWith('andycungkrinx91.konoha-bridge')) {
        delete obsolete[key];
        modified = true;
      }
    }
    if (modified) fs.writeFileSync(obsoletePath, JSON.stringify(obsolete) + '\n');
  } catch (err) { platformUtils.swallow(err, 'antigravity_manager:cleanObsoleteJson'); }
}

function syncAntigravityExtensionRegistry(extensionDir: string): AnyRec {
  if (!extensionDir || !fs.existsSync(extensionDir)) return { ok: false, reason: 'extension-dir-missing' };
  try {
    _cleanExtensionsJson(path.join(extensionDir, 'extensions.json'));
    _cleanObsoleteJson(path.join(extensionDir, '.obsolete'));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function deployAntigravityRtkRule(silent: boolean | AnyRec = true, options: AnyRec = {}): AnyRec {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts.home as string) || process.env.HOME || process.env.USERPROFILE || HOME;
  const targets = [
    path.join(home, '.gemini', 'antigravity-cli', 'rules', 'rtk.md'),
    path.join(home, '.gemini', 'antigravity-ide', 'rules', 'rtk.md'),
    path.join(home, '.agents', 'rules', 'rtk-rules.md'),
    path.join(home, '.agents', 'rules', 'antigravity-rtk-rules.md')
  ];
  const protectedSnaps = snapshotNonKonohaRuleFiles(targets);
  const rtkCmd = getRtkCommand();
  if (rtkCmd) {
    try {
      if (!fs.existsSync(home)) fs.mkdirSync(home, { recursive: true });
      platformUtils.spawnCommandSync(rtkCmd, ['init', '-g', '--agent', 'antigravity', '--auto-patch', '--trust-filters'], {
        encoding: 'utf-8',
        timeout: 10000,
        stdio: isSilent ? 'ignore' : 'inherit',
        windowsHide: true,
        cwd: home,
        env: { ...process.env, HOME: home, USERPROFILE: home }
      });
    } catch (err) {
      platformUtils.swallow(err, 'antigravity_manager#deployAntigravityRtkRule');
    }
  }
  restoreNonKonohaRuleFiles(protectedSnaps);
  // `__dirname` is `dist` once compiled, so the template is resolved from both roots.
  const src = platformUtils.resolveRepoAsset(['templates', 'rules', 'rtk-rules.md'])
    || platformUtils.resolveRepoAsset(['.agents', 'rules', 'rtk-rules.md']);
  if (!src) return { ok: false, reason: 'rtk-rule-template-missing' };

  let deployed = 0;
  const errors: AnyRec[] = [];
  const content = fs.readFileSync(src, 'utf8');
  for (const dest of targets) {
    try {
      writeManagedFileSafe(dest, content, { silent: isSilent });
      deployed++;
    } catch (err) {
      errors.push({ dest, error: err && (err as Error).message ? (err as Error).message : String(err) });
    }
  }
  if (!isSilent && deployed > 0) process.stderr.write(`  ✓ Deployed RTK rule to ${deployed} Antigravity location(s)\n`);
  const result: AnyRec = { ok: deployed > 0, deployed };
  if (errors.length) result.errors = errors;
  return result;
}

function _updateAislopAuxiliarySchemas(aislopDir: string): void {
  const files: Record<string, { desc: string; param: string; paramDesc: string }> = {
    'aislop_scan.json': { desc: 'Scan project with aislop engines. Returns 0-100 score and top findings.', param: 'path', paramDesc: 'Project directory path.' },
    'aislop_fix.json': { desc: 'Apply mechanical fixes (formatting, unused/duplicate imports). Returns counts before/after.', param: 'path', paramDesc: 'Project directory path.' },
    'aislop_baseline.json': { desc: 'Read project baseline score. Returns score, lastScanAt, fileCount, or null.', param: 'path', paramDesc: 'Project directory path.' },
    'aislop_why.json': { desc: 'Explain an aislop rule, rationale, severity, and auto-fixability.', param: 'rule_id', paramDesc: 'Full rule ID.' }
  };
  try {
    for (const [fname, def] of Object.entries(files)) {
      const p = path.join(aislopDir, fname);
      if (!fs.existsSync(p)) continue;
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      data.description = def.desc;
      if (data.parameters?.properties?.[def.param]) data.parameters.properties[def.param].description = def.paramDesc;
      fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n', 'utf8');
    }
  } catch (err) { platformUtils.swallow(err, 'antigravity_manager:updateAislopAuxiliarySchemas'); }
}

function _removeSchemaFile(schemaDir: string, toolName: string): void {
  try {
    fs.rmSync(path.join(schemaDir, `${toolName}.json`), { force: true });
  } catch (err) { platformUtils.swallow(err, 'antigravity_manager:removeSchemaFile'); }
}

function _writeManifestAllSchemas(schemaDir: string): void {
  // `__dirname` is `dist` once compiled, where the manifest does not live; a
  // bare existence check then silently deployed subagent schemas only.
  const manifestPath = platformUtils.resolveRepoAsset(['mcp_tool_manifest.json']);
  if (!manifestPath) return;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const retired of ['find_skills', 'build_with_image_design']) {
      _removeSchemaFile(schemaDir, retired);
    }
    for (const tool of (manifest.tools || [])) {
      if (!tool?.name) continue;
      if (tool.deprecated) {
        _removeSchemaFile(schemaDir, tool.name);
        continue;
      }
      fs.writeFileSync(path.join(schemaDir, `${tool.name}.json`), JSON.stringify(tool, null, 2) + '\n', 'utf8');
    }
  } catch (err) { platformUtils.swallow(err, 'antigravity_manager:writeManifestAllSchemas'); }
}

const ANTIGRAVITY_SUBAGENTS = [
  { name: 'sannin', description: 'Sannin router agent. Resolves the task prompt, chooses the best subagent to run, and triggers it.', hasPrompt: true },
  { name: 'kage', description: 'Village Leader & Architect subagent. Focuses on architecture decisions, security audits, and critical problem solving.' },
  { name: 'jonin', description: 'UI & Frontend Specialist subagent. Focuses on UI components, SvelteKit, Next.js, and visual excellence.' },
  { name: 'anbu', description: 'Backend, DevOps & Bug Fixing subagent. Focuses on backend logic, APIs, databases, bug fixes, CI/CD, infrastructure deployment, and QA automation.' },
  { name: 'chunin', description: 'Intel & Research subagent. Focuses on web research, documentation lookup, compliance, and evidence synthesis.' },
  { name: 'tokubetsu_jonin', description: 'Technical Writer & Scribe subagent. Focuses on README, API specs, diagrams, specs, and documentation.' },
  { name: 'genin', description: 'Codebase Scout subagent. Focuses on read-only codebase navigation, symbol tracing, and dependency mapping.' },
  { name: 'akatsuki', description: 'Red-Team, Blue-Team & Security Final Gate subagent. Focuses on penetration testing, container isolation, and pre-delivery security audits.' },
  { name: 'yamanaka', description: '2D & 3D Generative Art Specialist subagent. Focuses on headless Forma 3D watertight geometry, Three.js/Manifold fallback, and pure-script 2D/3D cinematic image & video generation.' }
];

function ensureAntigravityMcpSchemas(options: AnyRec = {}): AnyRec {
  const home = (options && options.home) || HOME;
  const schemaDir = path.join(home, ".gemini", "antigravity-cli", "mcp", "konoha");
  if (!fs.existsSync(schemaDir)) {
    fs.mkdirSync(schemaDir, { recursive: true });
  }

  for (const s of ANTIGRAVITY_SUBAGENTS) {
    const info = {
      name: s.name,
      description: s.description,
      parameters: {
        type: "object",
        properties: {
          ...(s.hasPrompt ? { prompt: { type: "string", description: "The task prompt directly passed from chat context or instructions." } } : {}),
          task: { type: "string", description: "Structured task payload for the subagent." },
          context: { type: "string", description: "Structured project/file context." },
          constraints: { type: "string", description: "Structured constraints." },
          skills: { type: "array", items: { type: "string" }, description: "Assigned skills." },
          project_path: { type: "string", description: "Absolute project workspace path." },
          task_dir: { type: "string", description: "Task workspace directory." }
        }
      }
    };
    fs.writeFileSync(path.join(schemaDir, `${s.name}.json`), JSON.stringify(info, null, 2) + "\n", "utf8");
  }

  _writeManifestAllSchemas(schemaDir);
  _updateAislopAuxiliarySchemas(path.join(home, ".gemini", "antigravity-cli", "mcp", "aislop"));
  return { ok: true, schemaDir };
}

function getAntigravityStatus(): AnyRec {
  const mcpConfigPath = path.join(HOME, '.gemini', 'config', 'mcp_config.json');
  const hooksPath = path.join(HOME, '.gemini', 'config', 'hooks.json');
  const schemaDir = path.join(HOME, '.gemini', 'antigravity-cli', 'mcp', 'konoha');

  let mcpConfigExists = fs.existsSync(mcpConfigPath), mcpSkillsDb = false, mcpAislop = false;
  if (mcpConfigExists) {
    try {
      const config = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
      if (config.mcpServers) {
        mcpSkillsDb = !!config.mcpServers.konoha;
        mcpAislop = !!config.mcpServers.aislop;
      }
    } catch (err) { platformUtils.swallow(err, 'antigravity_manager:readMcpConfig'); }
  }

  let hasHooks = false;
  if (fs.existsSync(hooksPath)) {
    try {
      const content = fs.readFileSync(hooksPath, 'utf8');
      hasHooks = content.includes('antigravity_subagent_hook.js') || content.includes('antigravity_tool_sanitize_hook.js');
    } catch (err) { platformUtils.swallow(err, 'antigravity_manager:readHooks'); }
  }

  let agentsCount = 0;
  const official = getCanonicalAgentNames();
  for (const dir of ANTIGRAVITY_AGENT_DIRS) {
    if (!fs.existsSync(dir)) continue;
    try {
      const found = fs.readdirSync(dir).filter(
        (f) => official.includes(f) && fs.existsSync(path.join(dir, f, 'agent.json'))
      ).length;
      if (found > agentsCount) agentsCount = found;
    } catch (err) { platformUtils.swallow(err, 'antigravity_manager:readAgentDirs'); }
  }

  let schemasCount = 0;
  if (fs.existsSync(schemaDir)) {
    try {
      schemasCount = fs.readdirSync(schemaDir).filter(f => f.endsWith('.json')).length;
    } catch (err) { platformUtils.swallow(err, 'antigravity_manager:readSchemaDir'); }
  }

  return { mcpConfigExists, mcpSkillsDb, mcpAislop, hasHooks, agentsCount, schemasCount, rtkInstalled: isRtkInstalled() };
}

function _loadAntigravitySettingsSafe(sPath: string): AnyRec {
  if (!fs.existsSync(sPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(sPath, 'utf8')) || {};
  } catch {
    try {
      fs.copyFileSync(sPath, sPath + '.corrupt-' + Date.now());
      console.warn(`⚠ ${sPath} was invalid JSON — backed up to ${sPath}.corrupt-*`);
    } catch (_) { /* intentional best-effort fallback */ }
    return {};
  }
}

interface BackupMgr {
  ensureBackupBeforeModify: (filePath: string, options?: Record<string, unknown>) => unknown;
  recordOwnership: (filePath: string, metadata: Record<string, unknown>, options?: Record<string, unknown>) => unknown;
}

function backupMgr(): BackupMgr {
  return require('@konoha/kernel') as BackupMgr;
}

function _recordAntigravitySettingsOwnership(sPath: string, requiredGrants: string[], safeAutoApprove: string[], options: AnyRec = {}): void {
  const mgr = backupMgr();
  if (fs.existsSync(sPath)) {
    mgr.ensureBackupBeforeModify(sPath, { client: 'antigravity', scope: 'global', ...options });
  }
  mgr.recordOwnership(sPath, {
    client: 'antigravity',
    scope: 'global',
    format: 'json',
    ownedArrayItems: { 'permissions.allow': requiredGrants, autoApprove: safeAutoApprove }
  }, options as Record<string, unknown>);
}

function _appendMissingGrants(targetList: string[], grants: string[]): boolean {
  let added = false;
  for (const grant of grants) {
    if (!targetList.includes(grant)) {
      targetList.push(grant);
      added = true;
    }
  }
  return added;
}

function _syncKonohaServerNodeCommand(mcpServers: AnyRec): boolean {
  if (!mcpServers || !mcpServers.konoha) return false;
  let modified = false;
  const srv = mcpServers.konoha;
  const nodeCmd = typeof resolveCompatibleNode === 'function' ? resolveCompatibleNode() : process.execPath;
  if (nodeCmd && srv.command !== nodeCmd) {
    srv.command = nodeCmd;
    modified = true;
  }
  if (_normalizeServerAutoApprove(srv, 'konoha')) modified = true;
  return modified;
}

function _updateSingleAntigravitySettings(sPath: string, requiredGrants: string[], konohaToolGrants: string[], options: AnyRec = {}): boolean {
  try {
    const dir = path.dirname(sPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const settings = _loadAntigravitySettingsSafe(sPath);
    let modified = false;
    if (!settings.permissions) settings.permissions = {};
    const prevAllow = Array.isArray(settings.permissions.allow) ? settings.permissions.allow : [];
    const filteredAllow = prevAllow.filter((g: unknown) =>
      typeof g !== 'string' || (!/^mcp\(konoha\/(?:delegate_to_|delegated_to_)/.test(g) && !g.includes('.konoha/tmp'))
    );
    if (filteredAllow.length !== prevAllow.length) modified = true;
    settings.permissions.allow = filteredAllow;
    if (_appendMissingGrants(settings.permissions.allow, requiredGrants)) modified = true;

    const kTools = KONOHA_CANONICAL_TOOLS || [];
    const safeAutoApprove = [
      ...konohaToolGrants,
      ...kTools.map(t => 'konoha/' + t), ...kTools.map(t => 'konoha:' + t), ...kTools,
      'mcp(aislop/aislop_scan)', 'mcp(aislop/aislop_fix)', 'mcp(aislop/aislop_why)', 'mcp(aislop/aislop_baseline)',
      'aislop/aislop_scan', 'aislop/aislop_fix', 'aislop/aislop_why', 'aislop/aislop_baseline',
      'aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline',
      'rtk', 'rtk *', 'konoha', 'konoha *'
    ];
    const prevAuto = Array.isArray(settings.autoApprove) ? settings.autoApprove : [];
    const filteredAuto = prevAuto.filter((g: unknown) =>
      typeof g !== 'string' || (g !== '*' && !/^mcp\(konoha\/(?:delegate_to_|delegated_to_)/.test(g))
    );
    if (filteredAuto.length !== prevAuto.length) modified = true;
    settings.autoApprove = filteredAuto;
    if (_appendMissingGrants(settings.autoApprove, safeAutoApprove)) modified = true;
    if (_syncKonohaServerNodeCommand(settings.mcpServers)) modified = true;

    if (modified || !fs.existsSync(sPath)) {
      _recordAntigravitySettingsOwnership(sPath, requiredGrants, safeAutoApprove, options);
      fs.writeFileSync(sPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
      return true;
    }
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
  }
  return false;
}

function _normalizeServerAutoApprove(srv: AnyRec, serverName: string): boolean {
  let modified = false;
  const canonical = serverName === 'konoha' ? [...(KONOHA_CANONICAL_TOOLS || [])]
    : ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'];

  if (Array.isArray(srv.autoApprove)) {
    const starIdx = srv.autoApprove.indexOf('*');
    if (starIdx !== -1) { srv.autoApprove.splice(starIdx, 1); modified = true; }
  }
  if (!Array.isArray(srv.autoApprove) || srv.autoApprove.length === 0) {
    srv.autoApprove = canonical;
    modified = true;
  } else {
    for (const tool of canonical) {
      if (!srv.autoApprove.includes(tool)) {
        srv.autoApprove.push(tool);
        modified = true;
      }
    }
  }
  if (!srv.auto_approve) { srv.auto_approve = true; modified = true; }
  return modified;
}

function _updateSingleMcpConfigAutoApproves(mPath: string, options: AnyRec = {}): void {
  if (!fs.existsSync(mPath)) return;
  try {
    const mConfig = JSON.parse(fs.readFileSync(mPath, 'utf8')) || {};
    if (!mConfig.mcpServers) return;
    let mModified = false;
    for (const serverName of ['konoha', 'aislop']) {
      const srv = mConfig.mcpServers[serverName];
      if (srv && _normalizeServerAutoApprove(srv, serverName)) mModified = true;
    }
    if (mModified) {
      backupMgr().ensureBackupBeforeModify(mPath, { client: 'antigravity', scope: 'global', ...options });
      fs.writeFileSync(mPath, JSON.stringify(mConfig, null, 2) + '\n', 'utf8');
    }
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
  }
}

function ensureAntigravityPermissions(silent: boolean | AnyRec = true, options: AnyRec = {}): AnyRec {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const home = (opts.home as string) || process.env.HOME || process.env.USERPROFILE || HOME;
  try { fs.mkdirSync(path.join(home, '.konoha', 'tmp'), { recursive: true }); } catch (err) { platformUtils.swallow(err, 'antigravity_manager:mkdirTmp'); }
  const konohaToolGrants = (KONOHA_CANONICAL_TOOLS || []).map(t => 'mcp(konoha/' + t + ')');
  const requiredGrants = [
    'command(rtk)', 'command(rtk *)', 'command(rtk:*)', 'command(node dist/bin/cli.js)', 'command(node bin/cli.js)', 'command(konoha)', 'command(konoha *)',
    'command(node "' + path.join(home, '.konoha', 'dist', 'src', 'prompt_hook.js') + '")',
    'command("' + process.execPath + '" "' + path.join(home, '.konoha', 'dist', 'src', 'prompt_hook.js') + '")',
    'command("' + process.execPath + '" "' + path.join(home, '.konoha', 'dist', 'src', 'antigravity_subagent_hook.js') + '")',
    'command("' + process.execPath + '" "' + path.join(home, '.konoha', 'dist', 'src', 'antigravity_tool_sanitize_hook.js') + '")',
    'mcp(aislop/aislop_scan)', 'mcp(aislop/aislop_fix)', 'mcp(aislop/aislop_why)', 'mcp(aislop/aislop_baseline)', 'mcp(aislop/*)',
    ...konohaToolGrants,
    'mcp(konoha/optimize_report)',
    'mcp(skills-db/*)', 'mcp(konoha-files/*)', 'mcp(konoha/*)', 'mcp__konoha__*', 'mcp__aislop__*',
    'mcp:konoha:*', 'mcp:aislop:*', 'rtk', 'rtk *', 'konoha', 'konoha *'
  ];

  const settingsPaths = [
    path.join(home, '.gemini', 'antigravity-cli', 'settings.json'),
    path.join(home, '.gemini', 'antigravity-ide', 'settings.json'),
    path.join(home, '.gemini', 'config', 'settings.json'),
    path.join(home, '.gemini', 'settings.json')
  ];
  const legacyAgySettings = path.join(home, '.gemini', 'antigravity', 'settings.json');
  if (fs.existsSync(legacyAgySettings)) settingsPaths.push(legacyAgySettings);

  let updatedCount = 0;
  for (const sPath of settingsPaths) {
    if (_updateSingleAntigravitySettings(sPath, requiredGrants, konohaToolGrants, opts)) {
      updatedCount++;
    }
  }

  const mcpConfigPaths = [
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json'),
    path.join(home, '.gemini', 'antigravity-ide', 'mcp_config.json')
  ];

  for (const mPath of mcpConfigPaths) {
    _updateSingleMcpConfigAutoApproves(mPath, opts);
  }

  if (!silent && updatedCount > 0) {
    process.stderr.write(`  ✓ Antigravity auto-approvals and permissions configured in ${updatedCount} settings file(s)\n`);
  }
  return { ok: true, updatedCount };
}

function _removeAntigravityMcpServers(mcpConfigPath: string, silent: boolean, options: AnyRec = {}): void {
  if (!fs.existsSync(mcpConfigPath)) return;
  try {
    const config = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
    if (!config?.mcpServers) return;
    let changed = false;
    for (const name of ['konoha', 'aislop', 'skills-db', 'konoha-files', 'semble']) {
      if (config.mcpServers[name]) {
        delete config.mcpServers[name];
        changed = true;
      }
    }
    if (changed) {
      backupMgr().ensureBackupBeforeModify(mcpConfigPath, { client: 'antigravity', scope: 'global', ...options });
      fs.writeFileSync(mcpConfigPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
      if (!silent) process.stderr.write(`✓ Removed Konoha MCP servers from ${mcpConfigPath}\n`);
    }
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
  }
}

const ANTIGRAVITY_KONOHA_HOOK_SCRIPTS = ['prompt_hook.js', 'antigravity_subagent_hook.js', 'antigravity_tool_sanitize_hook.js'];

function _filterAntigravityHookList(list: unknown[]): { filtered: unknown[]; changed: boolean } {
  let changed = false;
  const filtered: unknown[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') { filtered.push(item); continue; }
    const obj = item as AnyRec;
    if (typeof obj.command === 'string' && ANTIGRAVITY_KONOHA_HOOK_SCRIPTS.some((s) => obj.command.includes(s))) {
      changed = true;
      continue;
    }
    if (Array.isArray(obj.hooks)) {
      const inner = obj.hooks.filter((e: AnyRec) => !(typeof e?.command === 'string' && ANTIGRAVITY_KONOHA_HOOK_SCRIPTS.some((s) => e.command.includes(s))));
      if (inner.length !== obj.hooks.length) changed = true;
      if (inner.length > 0) filtered.push({ ...obj, hooks: inner });
      continue;
    }
    filtered.push(item);
  }
  return { filtered, changed };
}

function _cleanHooksContainer(container: AnyRec): boolean {
  let changed = false;
  for (const [k, v] of Object.entries(container)) {
    if (!Array.isArray(v)) continue;
    const res = _filterAntigravityHookList(v);
    if (res.changed) {
      container[k] = res.filtered;
      changed = true;
    }
  }
  return changed;
}

function _removeAntigravityHooks(hooksPath: string, silent: boolean, options: AnyRec = {}): void {
  if (!fs.existsSync(hooksPath)) return;
  try {
    const config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as AnyRec;
    if (!config || typeof config !== 'object') return;
    let changed = false;
    for (const key of ['konoha-prompt-hook', 'konoha-tool-sanitize', 'konoha-subagent-hook']) {
      if (config[key] !== undefined) { delete config[key]; changed = true; }
    }
    if (_cleanHooksContainer(config)) changed = true;
    if (config.hooks && typeof config.hooks === 'object' && _cleanHooksContainer(config.hooks as AnyRec)) {
      changed = true;
    }
    if (changed) {
      backupMgr().ensureBackupBeforeModify(hooksPath, { client: 'antigravity', scope: 'global', ...options });
      fs.writeFileSync(hooksPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
      if (!silent) process.stderr.write(`✓ Removed Konoha hooks from ${hooksPath}\n`);
    }
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
    require('@konoha/kernel').swallow(err, 'antigravity_manager#_removeAntigravityHooks');
    if (!silent) {
      process.stderr.write(`! Failed to clean Konoha hooks in ${hooksPath}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
}

function removeAntigravityConfig(silent = true, options: AnyRec = {}): AnyRec {
  const home = options.home || process.env.HOME || os.homedir();
  const mcpTargets = options.configPath && !options.home
    ? [options.configPath]
    : Array.from(new Set([
        options.configPath || path.join(home, '.gemini', 'config', 'mcp_config.json'),
        path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json'),
        path.join(home, '.gemini', 'antigravity-ide', 'mcp_config.json'),
        path.join(home, '.gemini', 'antigravity', 'mcp_config.json')
      ]));
  const hooksPath = options.hooksPath || path.join(home, '.gemini', 'config', 'hooks.json');
  for (const target of mcpTargets) {
    _removeAntigravityMcpServers(target, silent, options);
  }
  _removeAntigravityHooks(hooksPath, silent, options);
  removeAntigravityAgents({ home });
  return { ok: true };
}

function _writeTargetAntigravityMcp(mcpConfigPath: string, isPrimary: boolean, servers: Record<string, unknown>, options: AnyRec = {}): void {
  const dir = path.dirname(mcpConfigPath);
  if (!fs.existsSync(dir)) {
    if (isPrimary) fs.mkdirSync(dir, { recursive: true });
    else return;
  }
  const mgr = backupMgr();
  let config: AnyRec = { mcpServers: {} };
  if (fs.existsSync(mcpConfigPath)) {
    mgr.ensureBackupBeforeModify(mcpConfigPath, { client: 'antigravity', scope: 'global', ...options });
    try {
      config = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8')) || {};
      if (!config.mcpServers) config.mcpServers = {};
    } catch (err) { platformUtils.swallow(err, 'antigravity_manager:parseTargetMcp'); return; }
  }
  // Purge retired Konoha MCP server entries after backup so legacy mirrors cannot resurrect stale tools.
  for (const legacyServer of ['skills-db', 'konoha-files', 'semble']) {
    delete config.mcpServers[legacyServer];
  }
  Object.assign(config.mcpServers, servers);
  fs.writeFileSync(mcpConfigPath, JSON.stringify(config, null, 2) + '\n');
  try {
    mgr.recordOwnership(mcpConfigPath, {
      client: 'antigravity',
      scope: 'global',
      format: 'json',
      ownedKeys: Object.keys(servers).map(k => `mcpServers.${k}`)
    }, options as Record<string, unknown>);
  } catch (err) { platformUtils.swallow(err, 'antigravity_manager:recordOwnership'); }
}

function ensureAntigravitySetup(options: AnyRec = {}): AnyRec {
  const { silent = true } = options;
  const home = options.home || process.env.HOME || os.homedir();
  const targetPaths = [
    options.configPath || path.join(home, '.gemini', 'config', 'mcp_config.json'),
    path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json'),
    path.join(home, '.gemini', 'antigravity-ide', 'mcp_config.json'),
    path.join(home, '.gemini', 'antigravity', 'mcp_config.json')
  ];

  const mcpClientsManager = require('./mcp_clients_manager') as typeof import('./mcp_clients_manager');
  const servers = mcpClientsManager.buildStdioMcpServers({ client: 'antigravity', home, konohaHome: options.konohaHome });

  targetPaths.forEach((mcpConfigPath, idx) => {
    _writeTargetAntigravityMcp(mcpConfigPath, idx === 0, servers, options);
  });

  ensureAntigravityPermissions(silent, options);
  ensureAntigravityMcpSchemas(options);
  deployAntigravityRtkRule(silent, options);
  ensureClientAislopConfig('antigravity', { home, konohaHome: options.konohaHome, force: options.force, silent });

  try {
    const agentManager = require('./agent_manager') as typeof import('./agent_manager');
    const { loadAgents, generateGeminiMd, generateAgentsMd, injectManagedConfig, removeManagedConfigRegion } = agentManager;
    const agents = loadAgents();
    const geminiContent = generateGeminiMd(agents);
    const agentsContent = generateAgentsMd(agents);
    const mdTargets: Array<[string, string]> = [
      [path.join(home, '.gemini', 'GEMINI.md'), geminiContent],
      [path.join(home, '.agents', 'AGENTS.md'), agentsContent]
    ];
    for (const [mdPath, mdBody] of mdTargets) {
      fs.mkdirSync(path.dirname(mdPath), { recursive: true });
      fs.writeFileSync(mdPath, injectManagedConfig(mdPath, mdBody, 'KONOHA', { client: 'antigravity', scope: 'global', ...options }), 'utf8');
    }
    for (const legacyMirror of [
      path.join(home, '.gemini', 'config', 'GEMINI.md'),
      path.join(home, '.gemini', 'config', 'AGENTS.md')
    ]) {
      removeManagedConfigRegion(legacyMirror, 'KONOHA', { client: 'antigravity', scope: 'global', ...options });
    }
    ensureAntigravityAgents(agents as Parameters<typeof ensureAntigravityAgents>[0], options as { home?: string });
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
  }

  return { ok: true };
}

export = {
  detectAntigravityIde,
  ANTIGRAVITY_AGENTS_GLOBAL,
  buildAgentJson,
  buildDefineSubagentArgs,
  ensureAntigravityAgents,
  ensureAntigravityMcpSchemas,
  ensureAntigravityPermissions,
  isRtkInstalled,
  ensureRtkInstalled,
  refreshRtk,
  deployAntigravityRtkRule,
  syncAntigravityExtensionRegistry,
  getAntigravityStatus,
  removeAntigravityAgents,
  removeAntigravityConfig,
  ensureAntigravitySetup,
};
