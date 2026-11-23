/**
 * src/mcp/anti_slop.js — Zero-AI-Slop Scanner & Quality Gate Subsystem.
 *
 * Implements Workstream A of PLAN_REFINE_WORKFLOW.md:
 * - Deterministic, non-hallucinating verification of Zero-AI-Slop compliance.
 * - Programmatic execution of @aislop/cli (or RTK-wrapped execution) over changed files.
 * - Semantic pattern matching for robotic commentary, disclaimers, and syntax narration comments.
 * - Final validation gate for Kage review and delivery approval.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { getWorkspaceRoot } = require('./runtime_state');
const { logToolCall } = require('./skills');

/**
 * Resolve aislop's config the way the active client expects.
 *
 * This module is optional at require time: a partial install once shipped `anti_slop.js`
 * without `aislop_config.js`, and a top-level require of it took the whole MCP server down
 * with MODULE_NOT_FOUND — every one of the 57 tools died for one missing helper. The scan
 * itself does not depend on it: with no resolver, aislop runs on its own defaults, and
 * `configSource.source` says so, so a degraded scan is visible rather than silently wrong.
 */
function _loadConfigResolver() {
  try {
    return require('../aislop_config').resolveClientAislopConfig;
  } catch (err) {
    if (!err || err.code !== 'MODULE_NOT_FOUND') throw err;
    process.stderr.write('[konoha] aislop_config unavailable, scanning with aislop defaults\n');
    return null;
  }
}

const _resolveClientAislopConfig = _loadConfigResolver();

/** Config used when the resolver is missing: no paths, and a source that admits the gap. */
function _fallbackAislopConfig(options = {}) {
  return {
    client: options.client || null,
    source: 'missing-aislop-config-module',
    configPath: null,
    ignorePath: null,
    configDir: null
  };
}

function resolveClientAislopConfig(options = {}) {
  if (!_resolveClientAislopConfig) return _fallbackAislopConfig(options);
  return _resolveClientAislopConfig(options);
}

const AISLOP_PACKAGE = 'aislop@latest';

const EXCLUDE_DIRS = new Set([
  'node_modules', '.git', '.svelte-kit', 'dist', 'build', '.next',
  '.turbo', '.output', 'coverage', '.cache', '.agents', '.claude',
  '.cursor', '.gemini', '.codex', '.pi', '.commandcode', '.omp',
  '.antigravity', '.aislop'
]);

const BANNED_PATTERNS = [
  {
    rule: 'placeholder-code',
    regex: new RegExp('(?:\\b(?:TODO:?\\s*implement|FIXME:?\\s*implement|NotImplementedError\\s*\\(\\s*["\']implement)|\\/\\/\\s*placeholder\\s*(?:$|[.:!\\-\\n])|\\/\\*\\s*placeholder\\s*\\*\\/|\\.\\.\\.rest of code\\.\\.\\.)', 'i'),
    message: 'Forbidden lazy placeholder or unimplemented stub detected.'
  },
  {
    rule: 'ai-conversational-filler',
    regex: new RegExp('\\b(?:' + ['As an AI(?:\\s+language\\s+model)?', 'Certainly,?\\s+here\\s+is', 'Here is ' + 'the (?:code|implementation|file)', 'I hope this helps!', 'In this file, we have'].join('|') + ')\\b', 'i'),
    message: 'Robotic AI commentary, disclaimer, or conversational filler detected.'
  },
  {
    rule: 'syntax-narration-comment',
    regex: new RegExp('(?:\\/\\/\\s*Import (?:the )?[a-zA-Z0-9_-]+ (?:library|module|package)|\\/\\/\\s*Define (?:the )?[a-zA-Z0-9_-]+ (?:variable|constant|function)|\\/\\/\\s*Return (?:the )?result|\\/\\/\\s*Constructor function)\\b', 'i'),
    message: 'Low-value AI syntax narration comment detected.'
  }
];

function collectCandidateFiles(dir, maxFiles = 100) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  function processEntry(currDir, e) {
    if (results.length >= maxFiles) return;
    if (e.name.startsWith('.') && e.name !== '.agents') return;
    if (EXCLUDE_DIRS.has(e.name)) return;

    const full = path.join(currDir, e.name);
    if (e.isDirectory()) {
      walk(full);
      return;
    }
    if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (['.js', '.ts', '.jsx', '.tsx', '.vue', '.svelte', '.py', '.json', '.yaml', '.yml', '.md', '.html', '.css'].includes(ext)) {
        results.push(full);
      }
    }
  }

  function walk(currDir) {
    if (results.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(currDir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of entries) processEntry(currDir, e);
  }

  walk(dir);
  return results;
}

function parseScannerJsonOutput(raw, defaultErrorMsg) {
  const rawStr = String(raw || '').trim();
  const jsonStart = rawStr.indexOf('{');
  const jsonEnd = rawStr.lastIndexOf('}');
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
    return {
      ok: false,
      pass: false,
      available: true,
      score: 0,
      errors: 1,
      warnings: 0,
      findings: [{ rule: 'invalid_scanner_output', message: defaultErrorMsg, severity: 'error' }],
      error: 'invalid_json_output'
    };
  }
  try {
    const jsonStr = rawStr.slice(jsonStart, jsonEnd + 1);
    const parsed = JSON.parse(jsonStr);
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings
      : (Array.isArray(parsed.diagnostics) ? parsed.diagnostics : []);
    const score = typeof parsed.score === 'number' ? parsed.score : 100;
    const errors = findings.filter(f => f.severity === 'error' || f.level === 'error').length;
    const warnings = findings.filter(f => f.severity === 'warning' || f.level === 'warning').length;
    const totalIssues = findings.length;
    const pass = totalIssues === 0 && score === 100;
    return {
      ok: pass,
      pass,
      available: true,
      score,
      findings,
      errors,
      warnings,
      total_issues: totalIssues,
      error: null
    };
  } catch (e) {
    return {
      ok: false,
      pass: false,
      available: true,
      score: 0,
      errors: 1,
      warnings: 0,
      findings: [{ rule: 'invalid_scanner_output', message: e.message, severity: 'error' }],
      error: e.message
    };
  }
}

function resolveScanCommand(isWin) {
  try {
    const whichCmd = isWin ? 'where.exe' : 'which';
    const whichOpts = { encoding: 'utf-8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
    const aislopWhich = spawnSync(whichCmd, ['aislop'], whichOpts);
    const hasAislop = aislopWhich.status === 0 && Boolean(aislopWhich.stdout.trim());
    const rtkWhich = spawnSync(whichCmd, ['rtk'], whichOpts);
    const hasRtk = rtkWhich.status === 0 && Boolean(rtkWhich.stdout.trim());

    if (hasRtk && hasAislop) {
      return { scanCmd: 'rtk', scanArgs: ['aislop', 'scan', '--json'] };
    }
    if (hasAislop) {
      const binPath = aislopWhich.stdout.trim().split('\n')[0].trim();
      if (binPath && fs.existsSync(binPath)) {
        return { scanCmd: binPath, scanArgs: ['scan', '--json'] };
      }
    }
  } catch (_) { /* fallback to npx */ }
  return {
    scanCmd: isWin ? 'npx.cmd' : 'npx',
    scanArgs: ['-y', '--prefer-offline', AISLOP_PACKAGE, 'scan', '--json']
  };
}

function _resolveScanClient(options = {}) {
  if (options.client) return String(options.client);
  try {
    const { detectActiveClient } = require('./client_detection');
    const detected = detectActiveClient();
    if (detected && detected !== 'unattributed') return detected;
  } catch (_) { /* best-effort client detection */ }
  return process.env.ACTIVE_CLIENT || process.env.KONOHA_CLIENT || 'konoha';
}

function _resolveAislopIndexEntry(isWin) {
  try {
    const pkgPath = require.resolve('aislop/package.json');
    const candidate = path.join(path.dirname(pkgPath), 'dist', 'index.js');
    if (fs.existsSync(candidate)) return candidate;
  } catch (_) { /* check global bin and npx cache */ }

  try {
    const whichCmd = isWin ? 'where.exe' : 'which';
    const res = spawnSync(whichCmd, ['aislop'], { encoding: 'utf-8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (res.status === 0 && res.stdout.trim()) {
      const realBin = fs.realpathSync(res.stdout.trim().split('\n')[0].trim());
      const pkgDir = path.resolve(path.dirname(realBin), '..');
      const idx = path.join(pkgDir, 'dist', 'index.js');
      if (fs.existsSync(idx)) return idx;
    }
  } catch (_) { /* check npx cache next */ }

  try {
    const homes = new Set([process.env.HOME, process.env.USERPROFILE, os.homedir()]);
    try { const u = os.userInfo().homedir; if (u) homes.add(u); } catch (_) { /* ignore */ }
    const candidates = [];
    for (const h of homes) {
      if (!h) continue;
      const npxDir = path.join(h, '.npm', '_npx');
      if (!fs.existsSync(npxDir)) continue;
      for (const entry of fs.readdirSync(npxDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const idx = path.join(npxDir, entry.name, 'node_modules', 'aislop', 'dist', 'index.js');
        if (fs.existsSync(idx)) candidates.push({ idx, mtime: fs.statSync(idx).mtimeMs });
      }
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    if (candidates.length > 0) return candidates[0].idx;
  } catch (_) { /* ignore missing cache */ }
  return null;
}

function _toRelativeTargetFiles(projectPath, targetFiles) {
  if (!Array.isArray(targetFiles) || targetFiles.length === 0) return [];
  const resolvedRoot = path.resolve(projectPath);
  const out = [];
  for (const f of targetFiles) {
    if (!f) continue;
    const abs = path.isAbsolute(f) ? path.resolve(f) : path.resolve(resolvedRoot, f);
    const rel = path.relative(resolvedRoot, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    out.push(rel.split(path.sep).join('/'));
  }
  return out;
}

function _buildAislopEnv(resolvedCfg) {
  return {
    ...process.env,
    NO_COLOR: '1',
    AISLOP_NO_HISTORY: '1',
    AISLOP_NO_TELEMETRY: '1',
    AISLOP_NO_UPDATE_NOTIFIER: '1',
    AISLOP_CONFIG_DIR: resolvedCfg.configDir,
    AISLOP_CONFIG_PATH: resolvedCfg.configPath,
    AISLOP_IGNORE_PATH: resolvedCfg.ignorePath
  };
}

function _attachConfigSource(result, resolvedCfg) {
  const { client, source, configPath, ignorePath } = resolvedCfg;
  return { ...result, configSource: { client, source, configPath, ignorePath } };
}

function _failScan(rule, message, resolvedCfg) {
  return _attachConfigSource({
    ok: false,
    pass: false,
    available: false,
    score: 0,
    errors: 1,
    warnings: 0,
    findings: [{ rule, message, severity: 'error' }],
    error: message
  }, resolvedCfg);
}

function _executeViaRunner(projectPath, aislopIndexPath, resolvedCfg, relFiles, options) {
  const runnerPath = path.resolve(__dirname, '..', 'aislop_scan_runner.js');
  const includePatterns = relFiles.length > 0
    ? relFiles
    : (Array.isArray(resolvedCfg.config.include) ? resolvedCfg.config.include : []);
  const changesMode = typeof options.changes === 'boolean' ? options.changes : relFiles.length === 0;
  const payload = {
    aislopIndexPath,
    projectPath: path.resolve(projectPath),
    config: resolvedCfg.config,
    scanOptions: {
      changes: changesMode,
      staged: Boolean(options.staged),
      verbose: Boolean(options.verbose),
      json: true,
      sarif: false,
      exclude: resolvedCfg.config.exclude,
      include: includePatterns
    }
  };
  return spawnSync(process.execPath, [runnerPath], {
    cwd: projectPath,
    input: JSON.stringify(payload),
    env: _buildAislopEnv(resolvedCfg),
    encoding: 'utf-8',
    timeout: options.timeoutMs || 30000,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true
  });
}

function _executeViaCliFallback({ projectPath, resolvedCfg, relFiles, targetFiles, isWin, options }) {
  const resolved = options.customCmd
    ? { scanCmd: options.customCmd, scanArgs: ['-y', '--prefer-offline', AISLOP_PACKAGE, 'scan', '--json'] }
    : resolveScanCommand(isWin);
  const scanCmd = resolved.scanCmd;
  const scanArgs = [...resolved.scanArgs];
  for (const pattern of resolvedCfg.config.exclude || []) scanArgs.push('--exclude', pattern);
  for (const ruleId of resolvedCfg.disabledRules || []) scanArgs.push('--ignore', ruleId);
  if (relFiles.length > 0) scanArgs.push('--include', relFiles.join(','));
  else if (targetFiles.length === 1 && options.customCmd) scanArgs.push(targetFiles[0]);
  else if (options.changes !== false) scanArgs.push('--changes');

  const spawnOpts = {
    cwd: projectPath,
    env: _buildAislopEnv(resolvedCfg),
    encoding: 'utf-8',
    timeout: options.timeoutMs || 30000,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true
  };
  return (isWin && /\.cmd$/i.test(scanCmd))
    ? spawnSync(`"${scanCmd}" ${scanArgs.join(' ')}`, { ...spawnOpts, shell: true })
    : spawnSync(scanCmd, scanArgs, spawnOpts);
}

function executeAislopScan(projectPath, options = {}) {
  const clientName = _resolveScanClient(options);
  const resolvedCfg = resolveClientAislopConfig({
    client: clientName,
    home: options.home,
    konohaHome: options.konohaHome,
    configPath: options.configPath,
    ignorePath: options.ignorePath
  });

  if (options.mockOutput !== undefined) {
    return _attachConfigSource(
      parseScannerJsonOutput(options.mockOutput, 'Corrupt or non-JSON scanner output'),
      resolvedCfg
    );
  }

  const isWin = process.platform === 'win32';
  const targetFiles = Array.isArray(options.targetFiles)
    ? options.targetFiles
    : (Array.isArray(options.changedFiles) ? options.changedFiles : []);
  const relFiles = _toRelativeTargetFiles(projectPath, targetFiles);

  try {
    const aislopIndexPath = options.customCmd ? null : _resolveAislopIndexEntry(isWin);
    const runnerExists = Boolean(aislopIndexPath && fs.existsSync(path.resolve(__dirname, '..', 'aislop_scan_runner.js')));
    const res = runnerExists
      ? _executeViaRunner(projectPath, aislopIndexPath, resolvedCfg, relFiles, options)
      : _executeViaCliFallback({ projectPath, resolvedCfg, relFiles, targetFiles, isWin, options });

    if (res.error) {
      return _failScan('scanner_execution_failed', res.error.message, resolvedCfg);
    }

    if (res.status !== 0 && (!res.stdout || !res.stdout.includes('{'))) {
      const errMsg = (res.stderr || '').trim() || `Scanner exited with status ${res.status}`;
      return _failScan('scanner_nonzero_exit', errMsg, resolvedCfg);
    }

    return _attachConfigSource(
      parseScannerJsonOutput(res.stdout, 'No valid JSON found in scanner output'),
      resolvedCfg
    );
  } catch (err) {
    return _failScan('scanner_failure', err.message, resolvedCfg);
  }
}

function runAislopScanEngine(projectPath, targetFiles = []) {
  return executeAislopScan(projectPath, { targetFiles });
}

function checkLineFindings(line, i, filePath) {
  if (line.includes('aislop-ignore') || line.includes('eslint-disable')) return [];
  return BANNED_PATTERNS
    .filter(bp => bp.regex.test(line))
    .map(bp => ({
      file: filePath, line: i + 1, rule: bp.rule, message: bp.message, snippet: line.trim().substring(0, 120)
    }));
}

function runSemanticAntiSlopCheck(filePath) {
  if (filePath.endsWith('anti_slop.js')) return [];
  const fileFindings = [];
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      fileFindings.push(...checkLineFindings(lines[i], i, filePath));
    }
  } catch (_) { /* ignore unreadable files */ }
  return fileFindings;
}

function _getChangedFilesFromTaskDir(td) {
  const statusPath = path.join(td, 'status.json');
  if (!fs.existsSync(statusPath)) return [];
  try {
    const st = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    return Array.isArray(st.changed_files) ? st.changed_files : [];
  } catch (_) {
    return [];
  }
}

function resolveTargetFiles(args, root) {
  if (Array.isArray(args.files) && args.files.length > 0) return args.files;
  if (Array.isArray(args.changed_files) && args.changed_files.length > 0) return args.changed_files;
  if (typeof args.files === 'string' && args.files.trim()) {
    return args.files.split(',').map(f => f.trim()).filter(Boolean);
  }
  const td = args.task_dir || args.taskDir;
  if (td) {
    const fromStatus = _getChangedFilesFromTaskDir(td);
    if (fromStatus.length > 0) return fromStatus;
  }
  return collectCandidateFiles(root, 50);
}

/**
 * runAntiSlopAudit — Final Zero-AI-Slop verification tool.
 * Evaluates both scanner findings and semantic anti-slop rules across changed/target files.
 *
 * @param {object} args - { project_path, files, changed_files, task_id, task_dir, strict }
 * @param {string|null} agentName - Calling agent
 * @returns {string} JSON string result
 */
function runAntiSlopAudit(args = {}, agentName = null) {
  process.stderr.write(`[mcp konoha] tool_call: anti_slop(args=${JSON.stringify(args)})\n`);

  const root = args.project_path || args.path || getWorkspaceRoot() || process.cwd();
  const targetFiles = resolveTargetFiles(args, root);

  const resolvedFiles = targetFiles
    .map(f => path.isAbsolute(f) ? f : path.resolve(root, f))
    .filter(f => fs.existsSync(f) && fs.statSync(f).isFile());

  const engineResult = runAislopScanEngine(root, resolvedFiles);

  const semanticFindings = [];
  for (const rf of resolvedFiles) {
    const ff = runSemanticAntiSlopCheck(rf);
    if (ff.length > 0) semanticFindings.push(...ff);
  }

  const allFindings = [
    ...(engineResult.findings || []),
    ...semanticFindings
  ];

  const totalFindings = allFindings.length;
  const isClean = totalFindings === 0 && (engineResult.score === 100 || engineResult.findings.length === 0);
  const finalScore = isClean ? 100 : Math.max(0, 100 - (totalFindings * 15));

  const taskId = args.task_id || args.taskId || args.id;
  if (taskId) {
    try {
      const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager');
      sdlcManager.recordSlopResult(taskId, {
        clean: isClean,
        findings_count: totalFindings,
        score: finalScore,
        findings: allFindings
      }, 0);
    } catch (_) { /* best-effort */ }
  }

  const relativeFilesScanned = resolvedFiles.map(f => path.relative(root, f) || f);
  const payload = {
    status: isClean ? 'success' : 'failed',
    clean: isClean,
    ai_slop_clean: isClean,
    ai_slop_findings: totalFindings,
    score: finalScore,
    findings: allFindings,
    files_scanned: relativeFilesScanned,
    summary: isClean
      ? 'Zero AI Slop verified across all changes (Score: 100/100, 0 findings).'
      : `AI Slop detected: ${totalFindings} findings (Score: ${finalScore}/100). Remediation required.`
  };

  const resStr = JSON.stringify(payload);
  logToolCall('anti_slop', `files=${resolvedFiles.length}`, resStr, agentName);
  return resStr;
}

module.exports = {
  BANNED_PATTERNS,
  runAntiSlopAudit,
  executeAislopScan,
  runAislopScanEngine
};
