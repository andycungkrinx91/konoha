/**
 * Konoha file-tools router — Node orchestration spawning Python workers.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const platform = require('./platform_utils');
const { loadManifest } = require('./mcp/manifest');
const MCP_MANIFEST = loadManifest();

// Support both dev (require bin/lib/paths) and deployed (~/.konoha/) contexts.
const devPaths = (() => {
  try { return require('../bin/lib/paths'); } catch (_) { return null; }
})();


const { readFileRange: readFileRangeWorker } = require('./file_tools/read_file_range');
const { readFileHead: readFileHeadWorker } = require('./file_tools/read_file_head');
const { fileInfo: fileInfoWorker } = require('./file_tools/file_info');
const { tokenEfficientGrep: tokenEfficientGrepWorker } = require('./file_tools/token_efficient_grep');
const { getFileStructure: getFileStructureWorker } = require('./file_tools/get_file_structure');
const { findFilesClean: findFilesCleanWorker } = require('./file_tools/find_files_clean');
const CODE_INTEL_TOOLS = require('./code_intel/tools');
const { normalizeToolArguments, validateToolArguments } = require('./mcp/arg_validation');

// Allow paths under the Konoha install directory (~/\.konoha/).
// This ensures the MCP server can work on workspace-internal paths
// even when the IDE workspace is something else (e.g. a brain/session dir).
const HOME = os.homedir();
const KONOHA_DIR = path.join(HOME, '.konoha');
let konoHaReal = null;
try { konoHaReal = fs.realpathSync(KONOHA_DIR); } catch { konoHaReal = path.resolve(KONOHA_DIR); }
const KONOHA_DIR_NORM = platform.normPath(konoHaReal);

// In dev mode (running from the source repo rather than ~/.konoha/), the
// repository root is also an allowed root so tests and local dev against the
// repo itself are not rejected by the workspace guard.
const DEV_PROJECT_ROOT_NORM = devPaths
  ? platform.normPath(devPaths.PROJECT_ROOT)
  : null;

let workspaceRoot = null;


function isIdeInstallationDirectory(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  const norm = dirPath.replace(/\\/g, '/').toLowerCase();
  if (
    norm.includes('/appdata/local/programs/antigravity') ||
    norm.includes('/program files/antigravity') ||
    norm.includes('/program files (x86)/antigravity') ||
    norm.includes('/antigravity ide') ||
    norm.includes('/antigravity-ide')
  ) {
    return true;
  }
  try {
    if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
      const entries = fs.readdirSync(dirPath);
      const isIde = entries.some(f => {
        const fl = f.toLowerCase();
        return (
          fl === 'antigravity ide.exe' ||
          fl === 'antigravity.exe' ||
          fl === 'antigravity ide.visualelementsmanifest.xml' ||
          fl === 'dxcompiler.dll'
        );
      }) || (entries.includes('resources.pak') && entries.includes('v8_context_snapshot.bin'));
      if (isIde) return true;
    }
  } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  return false;
}

function _matchConversationWorkspace(mapping, convId) {
  for (const [p, id] of Object.entries(mapping)) {
    if (id === convId && fs.existsSync(p) && !isIdeInstallationDirectory(p)) {
      return p;
    }
  }
  return null;
}

function _resolveAntigravityWorkspaceFromCache(cacheDir, convId) {
  if (!convId) return null;
  const lastConvFile = path.join(cacheDir, 'last_conversations.json');
  if (!fs.existsSync(lastConvFile)) return null;
  try {
    const mapping = JSON.parse(fs.readFileSync(lastConvFile, 'utf8'));
    return _matchConversationWorkspace(mapping, convId);
  } catch (_) { /* intentional best-effort fallback */ }
  return null;
}

function detectWorkspaceRoot() {
  const envCandidates = [
    process.env.WORKSPACE_ROOT,
    process.env.KONOHA_WORKSPACE,
    process.env.PROJECT_DIR,
    process.env.INIT_CWD
  ];
  for (const c of envCandidates) {
    if (c && typeof c === 'string' && fs.existsSync(c) && !isIdeInstallationDirectory(c)) {
      return c;
    }
  }

  let curClient = '';
  try {
    const runtimeState = require('./mcp/runtime_state');
    curClient = runtimeState.getActiveClient() || '';
  } catch (_) { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }

  if (curClient === 'antigravity') {
    const HOME = os.homedir();
    const convId = process.env.ANTIGRAVITY_CONVERSATION_ID;
    const cacheDirs = [
      path.join(HOME, '.gemini', 'antigravity-cli', 'cache'),
      path.join(HOME, '.gemini', 'antigravity-ide', 'cache')
    ];
    for (const cacheDir of cacheDirs) {
      const match = _resolveAntigravityWorkspaceFromCache(cacheDir, convId);
      if (match) return match;
    }
  }

  return null;
}

function setWorkspaceRoot(root) {
  if (root && isIdeInstallationDirectory(root)) {
    workspaceRoot = null;
    return;
  }
  workspaceRoot = root ? platform.stripWinExtendedPrefix(root) : null;
  try {
    const runtimeState = require('./mcp/runtime_state');
    runtimeState.setWorkspaceRoot(workspaceRoot);
  } catch (_) { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
}

function getWorkspaceRoot() {
  let ws = null;
  if (workspaceRoot && !isIdeInstallationDirectory(workspaceRoot)) {
    ws = workspaceRoot;
  } else {
    const detected = detectWorkspaceRoot();
    if (detected && !isIdeInstallationDirectory(detected)) {
      workspaceRoot = detected;
      ws = detected;
    } else {
      const cwd = process.cwd();
      ws = !isIdeInstallationDirectory(cwd) ? cwd : os.homedir();
    }
  }
  return ws ? platform.stripWinExtendedPrefix(ws) : ws;
}

// Extra project roots an operator opted into, path.delimiter-separated in
// KONOHA_ALLOWED_ROOTS (the same shape as KONOHA_ALLOWED_DB_ROOTS). Empty by
// default, so the boundary only widens for a root that is named explicitly.
function getAllowedRoots() {
  const raw = process.env.KONOHA_ALLOWED_ROOTS;
  if (!raw || typeof raw !== 'string') return [];
  const roots = [];
  for (const part of raw.split(path.delimiter)) {
    const entry = part && part.trim();
    if (!entry) continue;
    let real;
    try {
      real = fs.realpathSync(path.resolve(platform.expandUser(entry)));
    } catch {
      continue; // An entry that does not exist authorizes nothing.
    }
    roots.push(platform.normPath(platform.stripWinExtendedPrefix(real)));
  }
  return roots;
}

// Resolve a path through symlinks, tolerating one that does not exist yet: fall
// back to resolving its deepest existing ancestor and re-appending the rest, so a
// path under a symlinked parent (macOS /var -> /private/var) still matches a root.
function realpathOrSelf(target) {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch (_) {
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch (_) {
      return resolved;
    }
  }
}

function uriToPath(uri) {
  return platform.uriToPath(uri);}

function resolveInputPath(rawPath) {
  let p = rawPath;
  if (p && typeof p === 'object') {
    p = p.path || p.file_path || p.filepath || p.dir_path || p.dir;
  }
  if (!p || typeof p !== 'string') {
    throw new Error('path is required');
  }
  const expanded = platform.expandUser(p);
  const base = getWorkspaceRoot();
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(base, expanded);
  let real;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    real = resolved;
  }
  real = platform.stripWinExtendedPrefix(real);
  assertWithinAllowed(real);
  return real;
}

/**
 * Allow a path if it's inside the workspace root, inside ~/.konoha/,
 * or inside any IDE agent scratch directory (~/.gemini/, ~/.claude/,
 * ~/.cursor/, etc).
 */
function assertWithinAllowed(resolvedPath) {
  const { isTrustedKonohaTaskReadPath } = require('./file_tools/common');
  const pathNorm = platform.normPath(resolvedPath);

  // Explicit block for IDE binary installation directory
  if (isIdeInstallationDirectory(resolvedPath) || isIdeInstallationDirectory(pathNorm)) {
    throw new Error(`Access to IDE installation directory is forbidden: ${resolvedPath}`);
  }

  // Verified read-only Konoha task coordination files (e.g. walkthrough_todos.json)
  if (isTrustedKonohaTaskReadPath(resolvedPath)) {
    return;
  }

  const fwdPath = pathNorm.replace(/\\/g, '/');
  if (fwdPath.includes('/.konoha/keys/') || fwdPath.endsWith('/.konoha/keys')) {
    throw new Error(`Access to Konoha secret key directory is forbidden: ${resolvedPath}`);
  }

  // Konoha install directory — always allowed
  if (pathNorm === KONOHA_DIR_NORM || pathNorm.startsWith(KONOHA_DIR_NORM + path.sep) || pathNorm.startsWith(KONOHA_DIR_NORM + '/')) {
    return;
  }

  // Dev repository root (source checkout) — allowed in dev mode only
  if (DEV_PROJECT_ROOT_NORM && (pathNorm === DEV_PROJECT_ROOT_NORM || pathNorm.startsWith(DEV_PROJECT_ROOT_NORM + path.sep) || pathNorm.startsWith(DEV_PROJECT_ROOT_NORM + '/'))) {
    return;
  }

  // Inside home-scoped agent scratch dirs — IDE internal caches
  //    These paths are used by tools like read_file_head to inspect
  //    output files written by agent sub-sessions (e.g. Gemini brain/,
  //    Claude sessions, Cursor .md files).
  const HOME = os.homedir();
  const SCRATCH_PREFIXES = [
    path.join(HOME, '.gemini'),
    path.join(HOME, '.claude'),
    path.join(HOME, '.cursor'),
    path.join(HOME, '.vscode'),
    path.join(HOME, '.openai'),
    path.join(HOME, '.windsurf'),
    path.join(HOME, '.commandcode'),
    path.join(HOME, '.opencode'),
    path.join(HOME, '.config'),
    path.join(HOME, '.codex'),
    path.join(HOME, '.agents'),
    path.join(HOME, '.claude.json'),
    path.join(HOME, '.pi'),
    path.join(HOME, '.omp'),
  ].map(d => platform.normPath(d));
  for (const p of SCRATCH_PREFIXES) {
    if (pathNorm === p || pathNorm.startsWith(p + path.sep) || pathNorm.startsWith(p + '/')) {
      return;
    }
  }

  // Inside workspace root — if set
  const workspace = getWorkspaceRoot();
  if (!workspace) return;
  let wsReal;
  try {
    wsReal = fs.realpathSync(path.resolve(workspace));
  } catch {
    wsReal = path.resolve(workspace);
  }
  wsReal = platform.stripWinExtendedPrefix(wsReal);
  const wsNorm = platform.normPath(wsReal);

  // macOS exposes /var as a symlink to /private/var, and every root above is
  // realpath'd, so an input that still carries the unresolved form would never
  // match its own root. Compare both forms; containment must hold for the real
  // path, and a sibling of a named root still fails closed in both.
  const candidates = [pathNorm];
  const realNorm = platform.normPath(
    platform.stripWinExtendedPrefix(realpathOrSelf(resolvedPath))
  );
  if (realNorm !== pathNorm) candidates.push(realNorm);

  const containedIn = (root, candidate) => {
    const rel = path.relative(root, candidate);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  };

  if (candidates.some((candidate) => containedIn(wsNorm, candidate))) {
    return;
  }

  // Operator-allowlisted project roots, checked with the same containment rule
  // as the workspace so a sibling of a named root still fails closed.
  for (const allowed of getAllowedRoots()) {
    if (candidates.some((candidate) => containedIn(allowed, candidate))) {
      return;
    }
  }

  // Name the boundary and the remedy: a bare path leaves nothing to act on.
  throw new Error(
    `Path outside workspace: ${resolvedPath}. Allowed: the workspace root (${wsNorm}) or any root in KONOHA_ALLOWED_ROOTS. Set WORKSPACE_ROOT to the project, or add it to KONOHA_ALLOWED_ROOTS (path-delimiter separated) and restart the MCP server.`
  );
}


function formatToolResult(data) {
  if (data.error) {
    return { text: JSON.stringify({ error: data.error }), isError: true };
  }
  if (typeof data.text === 'string') {
    if (data.total_lines !== undefined && !data.complete && data.next_range) {
      const start = data.start_line || (data.returned_range ? data.returned_range[0] : 1);
      const end = data.end_line || (data.returned_range ? data.returned_range[1] : data.line_count);
      const clampedHint = (data.pagination && data.pagination.is_clamped)
        ? ' (auto-clamped to chunk window; use next range to continue)'
        : '';
      const footer = `\n\n[Showing lines ${start}-${end} of ${data.total_lines}${clampedHint}. Next range: [${data.next_range.join(', ')}]. Remaining: ${data.remaining_lines} lines.]`;
      return { text: data.text + footer, isError: false };
    }
    return { text: data.text, isError: false };
  }
  if (Array.isArray(data.files)) {
    return { text: JSON.stringify(data), isError: false };
  }
  return { text: JSON.stringify(data), isError: false };
}

function readFileRange(args = {}) {
  const filePath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  let start_line = args.start_line !== undefined ? args.start_line : (
    args.StartLine !== undefined ? args.StartLine : (
      args.start !== undefined ? args.start : (
        args.line_start !== undefined ? args.line_start : (
          args.from !== undefined ? args.from : (
            args.offset !== undefined ? args.offset : (
              args.line !== undefined ? args.line : undefined
            )
          )
        )
      )
    )
  );
  let end_line = args.end_line !== undefined ? args.end_line : (
    args.EndLine !== undefined ? args.EndLine : (
      args.end !== undefined ? args.end : (
        args.line_end !== undefined ? args.line_end : (
          args.to !== undefined ? args.to : (
            args.limit !== undefined && start_line !== undefined ? (Number(start_line) + Number(args.limit) - 1) : (
              args.lines !== undefined && start_line !== undefined ? (Number(start_line) + Number(args.lines) - 1) : undefined
            )
          )
        )
      )
    )
  );

  if (Array.isArray(args.range) && args.range.length >= 2) {
    if (start_line === undefined) start_line = args.range[0];
    if (end_line === undefined) end_line = args.range[1];
  }

  if (start_line === undefined) {
    return { error: 'start_line is required' };
  }
  if (end_line === undefined) {
    end_line = start_line;
  }

  const resolved = resolveInputPath(filePath);
  return readFileRangeWorker({
    path: resolved,
    start_line: Number(start_line),
    end_line: Number(end_line),
    byte_budget: args.byte_budget || args.max_bytes,
    auto_paginate: args.auto_paginate !== undefined ? Boolean(args.auto_paginate) : true,
    workspace: getWorkspaceRoot()
  });
}

function readFileHead(args = {}) {
  const filePath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  const max_lines = args.max_lines !== undefined ? args.max_lines : (args.lines !== undefined ? args.lines : (args.limit !== undefined ? args.limit : args.count));
  const resolved = resolveInputPath(filePath);
  const payload = { path: resolved, workspace: getWorkspaceRoot() };
  if (max_lines !== undefined) {
    payload.max_lines = Number(max_lines);
  }
  return readFileHeadWorker(payload);
}

function fileInfo(args = {}) {
  const filePath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  const resolved = resolveInputPath(filePath);
  return fileInfoWorker({ path: resolved, workspace: getWorkspaceRoot() });
}

function tokenEfficientGrep(args = {}) {
  const pattern = args.pattern || args.Pattern;
  const { glob, file_glob, ignore_case, max_matches, CaseInsensitive } = args;
  if (!pattern) {
    return { error: 'pattern is required' };
  }
  const dirPath = args.dir || args.path || args.file_path || args.directory || args.dir_path || args.DirectoryPath || '.';
  const resolvedDir = resolveInputPath(dirPath);

  let finalDir = resolvedDir;
  let finalGlob = glob || file_glob || args.Glob;
  try {
    const stat = fs.statSync(resolvedDir);
    if (stat.isFile()) {
      finalDir = path.dirname(resolvedDir);
      // Only search this specific file
      finalGlob = path.basename(resolvedDir);
    }
  } catch (_) {
    // Ignore error, let worker handle if missing
  }

  const payload = { pattern, dir: finalDir, workspace: getWorkspaceRoot() };
  if (finalGlob) payload.glob = finalGlob;
  const effIgnoreCase = ignore_case !== undefined ? ignore_case : CaseInsensitive;
  if (effIgnoreCase !== undefined) payload.ignore_case = effIgnoreCase;
  if (max_matches !== undefined) payload.max_matches = max_matches;
  return tokenEfficientGrepWorker(payload);
}

function getFileStructure(args = {}) {
  const filePath = args.path || args.file_path || args.filepath || args.dir_path || args.dir || args.DirectoryPath || '.';
  const resolved = resolveInputPath(filePath);
  return getFileStructureWorker({ path: resolved, workspace: getWorkspaceRoot() });
}

function findFilesClean(args = {}) {
  const pattern = args.pattern || args.Pattern || '*';
  const dirPath = args.dir || args.path || args.file_path || args.directory || args.dir_path || args.DirectoryPath || args.root_dir || args.rootDir || '.';
  const resolvedDir = resolveInputPath(dirPath);
  const payload = {
    pattern,
    dir: resolvedDir,
    workspace: getWorkspaceRoot()
  };
  if (args.limit !== undefined) payload.limit = args.limit;
  return findFilesCleanWorker(payload);
}

let _serverModule = null;
function getServerModule() {
  if (!_serverModule) {
    _serverModule = require('./server');
  }
  return _serverModule;
}

function _formatSkillToolText(raw) {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  let isError = false;
  try {
    const parsed = JSON.parse(text);
    isError = typeof parsed === 'object' && parsed !== null && parsed.error !== undefined;
  } catch (_) { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  return { text, isError };
}

async function runNodeSkillToolAsync(toolName, args) {
  try {
    return _formatSkillToolText(await getServerModule().executeTool(toolName, args));
  } catch (err) {
    return { error: err.message || String(err), text: JSON.stringify({ error: err.message || String(err) }), isError: true };
  }
}

function runNodeSkillTool(toolName, args) {
  try {
    return _formatSkillToolText(getServerModule().executeToolSync(toolName, args));
  } catch (err) {
    return { error: err.message || String(err), text: JSON.stringify({ error: err.message || String(err) }), isError: true };
  }
}

const TOOL_HANDLERS = {
  read_file_range: readFileRange,
  read_file_head: readFileHead,
  file_info: fileInfo,
  token_efficient_grep: tokenEfficientGrep,
  get_file_structure: getFileStructure,
  find_files_clean: findFilesClean,
  find_skill: (args) => runNodeSkillTool('find_skill', args),
  find_skills: (args) => runNodeSkillTool('find_skill', args),
  list_skills: (args) => runNodeSkillTool('list_skills', args),
  get_skill: (args) => runNodeSkillTool('get_skill', args),
  optimize_report: (args) => runNodeSkillTool('optimize_report', args),
  build_with_image_design: (args) => runNodeSkillTool('build_with_image_design', args),
  build_from_source: (args) => runNodeSkillTool('build_from_source', args),
  build_from_text: (args) => runNodeSkillTool('build_from_text', args),
  sannin: (args) => runNodeSkillTool('sannin', args),
  kage: (args) => runNodeSkillTool('kage', args),
  jonin: (args) => runNodeSkillTool('jonin', args),
  anbu: (args) => runNodeSkillTool('anbu', args),
  akatsuki: (args) => runNodeSkillTool('akatsuki', args),
  akatsuki_init: (args) => runNodeSkillTool('akatsuki_init', args),
  yamanaka: (args) => runNodeSkillTool('yamanaka', args),
  chunin: (args) => runNodeSkillTool('chunin', args),
  tokubetsu_jonin: (args) => runNodeSkillTool('tokubetsu_jonin', args),
  genin: (args) => runNodeSkillTool('genin', args),
  report_from_agent: (args) => runNodeSkillTool('report_from_agent', args),
  get_project_context: (args) => runNodeSkillTool('get_project_context', args),
  save_project_context: (args) => runNodeSkillTool('save_project_context', args),
  query_project_memory: (args) => runNodeSkillTool('query_project_memory', args),
  web_search: (args) => runNodeSkillTool('web_search', args),
  migrate_skills: (args) => runNodeSkillTool('migrate_skills', args),
  save_persona_memory: (args) => runNodeSkillTool('save_persona_memory', args),
  query_persona_memory: (args) => runNodeSkillTool('query_persona_memory', args),
  list_persona_memories: (args) => runNodeSkillTool('list_persona_memories', args),
  delete_persona_memory: (args) => runNodeSkillTool('delete_persona_memory', args),
  get_resolved_task_dir: (args) => runNodeSkillTool('get_resolved_task_dir', args),
  check_readiness: (args) => runNodeSkillTool('check_readiness', args),
  get_task_evidence: (args) => runNodeSkillTool('get_task_evidence', args),
  code_index: (args) => CODE_INTEL_TOOLS.code_index(args),
  code_search: (args) => CODE_INTEL_TOOLS.code_search(args),
  code_symbol: (args) => CODE_INTEL_TOOLS.code_symbol(args),
  code_context: (args) => CODE_INTEL_TOOLS.code_context(args),
  code_impact: (args) => CODE_INTEL_TOOLS.code_impact(args),
  code_related: (args) => CODE_INTEL_TOOLS.code_related(args),
  code_status: (args) => CODE_INTEL_TOOLS.code_status(args),
  code_remove: (args) => CODE_INTEL_TOOLS.code_remove(args),
  get_slop_findings: (args) => runNodeSkillTool('get_slop_findings', args),
  website_ai_detector: (args) => runNodeSkillTool('website_ai_detector', args),
  docs_ai_detector: (args) => runNodeSkillTool('docs_ai_detector', args),
  qa_codify: (args) => require('./workflow/qa-automation/qa_tools').qaCodify(args),
  qa_e2e_run: (args) => require('./workflow/qa-automation/qa_tools').qaE2eRun(args),
  use_skills: (args) => runNodeSkillTool('use_skills', args),
  anti_slop: (args) => runNodeSkillTool('anti_slop', args),
  get_soul: (args) => runNodeSkillTool('get_soul', args),
  document_create: (args) => runNodeSkillTool('document_create', args),
  spreadsheet_create: (args) => runNodeSkillTool('spreadsheet_create', args),
  presentation_create: (args) => runNodeSkillTool('presentation_create', args),
  diagram_create: (args) => runNodeSkillTool('diagram_create', args),
  diagram_export: (args) => runNodeSkillTool('diagram_export', args),
  animation_export: (args) => runNodeSkillTool('animation_export', args)
};

// Normalize + validate without running the handler. The async MCP transport
// needs the same guards `dispatchTool` applies before it can hand a graph tool
// to the LangGraph executor instead of the sync handler table.
const ASYNC_TOOL_HANDLERS = {
  sannin: (args) => runNodeSkillToolAsync('sannin', args),
  kage: (args) => runNodeSkillToolAsync('kage', args),
  jonin: (args) => runNodeSkillToolAsync('jonin', args),
  anbu: (args) => runNodeSkillToolAsync('anbu', args),
  akatsuki: (args) => runNodeSkillToolAsync('akatsuki', args),
  yamanaka: (args) => runNodeSkillToolAsync('yamanaka', args),
  chunin: (args) => runNodeSkillToolAsync('chunin', args),
  tokubetsu_jonin: (args) => runNodeSkillToolAsync('tokubetsu_jonin', args),
  genin: (args) => runNodeSkillToolAsync('genin', args),
  code_index: (args) => CODE_INTEL_TOOLS.code_index_async(args),
  code_search: (args) => CODE_INTEL_TOOLS.code_search_async(args),
  code_symbol: (args) => CODE_INTEL_TOOLS.code_symbol_async(args),
  code_context: (args) => CODE_INTEL_TOOLS.code_context_async(args),
  code_impact: (args) => CODE_INTEL_TOOLS.code_impact_async(args),
  code_related: (args) => CODE_INTEL_TOOLS.code_related_async(args),
  qa_e2e_run: (args) => require('./workflow/qa-automation/qa_tools').qaE2eRunAsync(args)
};

const { checkGeninToolAccess, applyGeninCodeIndexBounds, normalizeAgentName } = require('./mcp/genin_guard');

function prepareToolCall(name, rawArgs) {
  const args = normalizeToolArguments(name, rawArgs || {});
  const geninCheck = checkGeninToolAccess(name, args);
  if (!geninCheck.allowed) {
    return { args, error: geninCheck.error };
  }
  const schema = MCP_MANIFEST.tools.find((t) => t.name === name)?.inputSchema;
  const validationArgs = (args && typeof args === 'object' && !Array.isArray(args)) ? { ...args } : args;
  if (schema && schema.additionalProperties === false && validationArgs && typeof validationArgs === 'object') {
    if ((!schema.properties || !Object.prototype.hasOwnProperty.call(schema.properties, 'agent'))
        && normalizeAgentName(validationArgs.agent) !== 'akatsuki') {
      delete validationArgs.agent;
    }
    if ((!schema.properties || !Object.prototype.hasOwnProperty.call(schema.properties, 'agent_name'))
        && normalizeAgentName(validationArgs.agent_name) !== 'akatsuki') {
      delete validationArgs.agent_name;
    }
  }
  try {
    validateToolArguments(name, validationArgs);
  } catch (err) {
    return { args, error: err.message || String(err) };
  }
  const boundedArgs = applyGeninCodeIndexBounds(name, args, geninCheck.agent);
  return { args: boundedArgs, error: null };
}

function dispatchTool(name, rawArgs) {
  const prepared = prepareToolCall(name, rawArgs);
  const args = prepared.args;
  if (prepared.error) {
    return { text: JSON.stringify({ error: prepared.error }), isError: true };
  }
  const handler = TOOL_HANDLERS[name];
  if (!handler) {
    return { text: JSON.stringify({ error: `Unknown tool: ${name}` }), isError: true };
  }
  try {
    const result = handler(args);
    return formatToolResult(result);
  } catch (err) {
    return { text: JSON.stringify({ error: err.message || String(err) }), isError: true };
  }
}

async function dispatchToolAsync(name, rawArgs) {
  const prepared = prepareToolCall(name, rawArgs);
  const args = prepared.args;
  if (prepared.error) {
    return { text: JSON.stringify({ error: prepared.error }), isError: true };
  }
  const handler = ASYNC_TOOL_HANDLERS[name] || TOOL_HANDLERS[name];
  if (!handler) {
    return { text: JSON.stringify({ error: `Unknown tool: ${name}` }), isError: true };
  }
  try {
    const result = await handler(args);
    return formatToolResult(result);
  } catch (err) {
    return { text: JSON.stringify({ error: err.message || String(err) }), isError: true };
  }
}

// Deprecated compatibility tool names — hidden from tools/list to slim the
// per-session schema payload; dispatch paths remain functional for direct calls.
const DEPRECATED_LEGACY_TOOL_NAMES = new Set([
  'build_with_image_design',
  'find_skills',
]);

function listToolSchemas() {
  return MCP_MANIFEST.tools.filter((t) => !DEPRECATED_LEGACY_TOOL_NAMES.has(t.name));
}

function validateInstall() {
  const errors = [];
  if (!fs.existsSync(path.join(__dirname, 'file_tools_mcp.js'))) {
    errors.push('file_tools_mcp.js missing');
  }
  if (!fs.existsSync(path.join(__dirname, 'mcp_tool_manifest.json'))) {
    errors.push('mcp_tool_manifest.json missing');
  }
  for (const runtimeFile of ['server.js', 'migrate.js', 'tools_savings_logger.js', 'db.js', 'vector_search.js']) {
    if (!fs.existsSync(path.join(__dirname, runtimeFile))) errors.push(`${runtimeFile} missing`);
  }
  return errors;
}

const BOUNDED_FILE_TOOL_NAMES = Object.freeze(
  Object.keys(TOOL_HANDLERS).slice(0, 6)
);

module.exports = {
  BOUNDED_FILE_TOOL_NAMES,
  resolveInputPath,
  setWorkspaceRoot,
  getWorkspaceRoot,
  assertWithinAllowed,
  isIdeInstallationDirectory,
  uriToPath,
  dispatchTool,
  dispatchToolAsync,
  prepareToolCall,
  listToolSchemas,
  validateInstall,
  TOOL_HANDLERS,
  normalizeToolArguments,
  validateToolArguments,
  MCP_MANIFEST
};
