/**
 * Headless CLI harness discovery, invocation builder, model resolution, and
 * structured error extraction. One open-harness path serves every supported
 * client; per-client differences live in the tables below, never in control flow.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileExists, userBinDirs, swallow, quoteCmdArg, slicePreservingHeadMiddleTail, mapClientName } from '@konoha/kernel';

export interface HarnessCommandOptions {
  agent?: string;
  prompt?: string;
  fullPrompt?: string;
  harnessBin?: string;
  pathEnv?: string;
  readOnly?: boolean;
  model?: string;
  projectPath?: string;
  cwd?: string;
}

export interface HarnessCommandSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
  stdinPayload?: string;
  resolvedModel?: string | null;
}

/** Harness binaries in preference order paired with their registered client key. */
export const HARNESS_PATH_ORDER: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ['omp', 'omp'], ['claude', 'claude'], ['codex', 'codex'], ['cursor', 'cursor-agent'],
  ['opencode', 'opencode'], ['commandcode', 'command-code'], ['antigravity', 'agy'], ['pi', 'pi']
]);

/** Harness client key -> headless binary that can run a prompt non-interactively. */
export const HARNESS_BINARIES: Readonly<Record<string, string>> = Object.freeze({
  claude: 'claude', cursor: 'cursor-agent', codex: 'codex', opencode: 'opencode',
  commandcode: 'command-code', omp: 'omp', antigravity: 'agy', pi: 'pi'
});

/** Fallback executable names searched per client (primary name first). */
export const HARNESS_BINARY_CANDIDATES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  claude: ['claude'],
  cursor: ['cursor-agent', 'agent'],
  codex: ['codex'],
  opencode: ['opencode'],
  commandcode: ['command-code', 'commandcode'],
  omp: ['omp'],
  antigravity: ['agy', 'antigravity'],
  pi: ['pi']
});

export function canonicalClientKey(client?: string | null): string {
  const raw = typeof client === 'string' ? client.trim() : '';
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (lower === 'open-code' || lower.includes('open-code')) return 'opencode';
  const mapped = (mapClientName(raw) || lower).toLowerCase();
  if (mapped === 'claudecode') return 'claude';
  if (mapped === 'unattributed' && lower !== 'unattributed') return lower;
  return mapped;
}

function _isExecutableCandidate(candidate: string, isWindows: boolean): boolean {
  try {
    const stat = fs.statSync(candidate);
    // POSIX has no PATHEXT: a non-executable sibling file would turn a valid lookup into EACCES.
    return stat.isFile() && (isWindows || (stat.mode & 0o111) !== 0);
  } catch (err) {
    swallow(err, 'subagent_spawner_harness:stat_executable');
    return false;
  }
}

/**
 * Dirs to search when the caller names none: the post-ensure PATH first (what the
 * child will actually inherit), then the absolute user-bin dirs. The old pre-ensure
 * PATH is deliberately not used here, because the gate must see every dir the spawn
 * will see or it reports a binary present on disk as missing.
 */
function _searchDirs(pathEnv?: string): string[] {
  if (typeof pathEnv === 'string') return pathEnv.split(path.delimiter).filter(Boolean);
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of userBinDirs()) {
    if (dir && !dirs.includes(dir) && fileExists(dir)) dirs.push(dir);
  }
  return dirs;
}

export function findExecutableOnPath(bin: string, pathEnv?: string): string | null {
  const isWindows = process.platform === 'win32';
  const exts = isWindows ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of _searchDirs(pathEnv)) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      if (_isExecutableCandidate(candidate, isWindows)) return candidate;
    }
  }
  return null;
}

export function resolveHarnessBinary(client: string, pathEnv?: string): { bin: string; executablePath: string | null } | null {
  const canonical = canonicalClientKey(client);
  const primary = HARNESS_BINARIES[canonical];
  if (!primary) return null;
  const candidates = HARNESS_BINARY_CANDIDATES[canonical] || [primary];
  const isWindows = process.platform === 'win32';
  const exts = isWindows ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of _searchDirs(pathEnv)) {
    for (const cand of candidates) {
      for (const ext of exts) {
        const candidate = path.join(dir, cand + ext);
        if (_isExecutableCandidate(candidate, isWindows)) return { bin: cand, executablePath: candidate };
      }
    }
  }
  return { bin: primary, executablePath: null };
}

export function resolveInstalledHarnessClient(pathEnv?: string): string | null {
  for (const [client] of HARNESS_PATH_ORDER) {
    if (resolveHarnessBinary(client, pathEnv)?.executablePath) return client;
  }
  return null;
}

function _windowsShimSpec(binPath: string, args: string[], stdinPayload?: string, resolvedModel?: string | null): HarnessCommandSpec {
  const line = [binPath, ...args].map(quoteCmdArg).join(' ');
  return {
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
    ...(stdinPayload !== undefined ? { stdinPayload } : {}),
    ...(resolvedModel !== undefined ? { resolvedModel } : {})
  };
}

function _platformHarnessSpec(spec: HarnessCommandSpec, pathEnv?: string): HarnessCommandSpec {
  const command = path.isAbsolute(spec.command) ? spec.command : (findExecutableOnPath(spec.command, pathEnv) || spec.command);
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) return { ...spec, command };
  return _windowsShimSpec(command, spec.args, spec.stdinPayload, spec.resolvedModel);
}

function _roleSystemPrompt(agent: string, readOnly: boolean): string {
  return `You are the Konoha @${agent} subagent.${readOnly ? ' Operate strictly read-only.' : ''}`;
}

interface ClaudeModelSettings {
  model: string;
  anthropicModel: string;
  opus: string;
  sonnet: string;
  haiku: string;
}

function _getClaudeConfigDir(): string {
  if (process.env.CLAUDE_CONFIG_DIR && process.env.CLAUDE_CONFIG_DIR.trim()) {
    return path.resolve(process.env.CLAUDE_CONFIG_DIR.trim());
  }
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  return path.join(home, '.claude');
}

function _readClaudeModelSettings(): ClaudeModelSettings {
  let settings: ClaudeModelSettings = { model: '', anthropicModel: '', opus: '', sonnet: '', haiku: '' };
  const settingsPath = path.join(_getClaudeConfigDir(), 'settings.json');
  if (!fs.existsSync(settingsPath)) return settings;
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
      model?: unknown;
      env?: Record<string, unknown>;
    };
    const env = (parsed && typeof parsed.env === 'object' && parsed.env) ? parsed.env : {};
    const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    settings = {
      model: str(parsed?.model),
      anthropicModel: str(env.ANTHROPIC_MODEL),
      opus: str(env.ANTHROPIC_DEFAULT_OPUS_MODEL),
      sonnet: str(env.ANTHROPIC_DEFAULT_SONNET_MODEL) || str(env.ANTHROPIC_SMALL_FAST_MODEL),
      haiku: str(env.ANTHROPIC_DEFAULT_HAIKU_MODEL) || str(env.ANTHROPIC_SMALL_FAST_MODEL)
    };
  } catch (err) {
    swallow(err, 'subagent_spawner_harness:read_claude_settings');
  }
  return settings;
}

function _resolveSettingsAliasModel(cfg: ClaudeModelSettings): string | null {
  if (cfg.anthropicModel) return cfg.anthropicModel;
  const raw = cfg.model.toLowerCase();
  if (!raw || raw === 'opus' || raw === 'default') return cfg.opus || cfg.sonnet || cfg.haiku || null;
  if (raw === 'sonnet') return cfg.sonnet || cfg.opus || cfg.haiku || null;
  if (raw === 'haiku') return cfg.haiku || cfg.sonnet || cfg.opus || null;
  return cfg.model;
}

function _extractSetModelCommand(text: string): string | null {
  if (!text || !text.includes('Set model to')) return null;
  const clean = text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/<[^>]+>/g, ' ');
  const m = clean.match(/Set model to\s+([^\s()]+)/i);
  return m && m[1] ? m[1].trim() : null;
}

function _extractBlockSetModel(blocks: unknown): string | null {
  if (!Array.isArray(blocks)) return null;
  for (const block of blocks as Array<{ text?: unknown }>) {
    if (typeof block?.text !== 'string') continue;
    const switched = _extractSetModelCommand(block.text);
    if (switched) return switched;
  }
  return null;
}

function _parseTranscriptLineModel(line: string): string | null {
  try {
    const obj = JSON.parse(line) as {
      content?: unknown;
      message?: { model?: unknown; content?: unknown };
    };
    if (typeof obj?.content === 'string') {
      const switched = _extractSetModelCommand(obj.content);
      if (switched) return switched;
    }
    const blockModel = _extractBlockSetModel(obj?.message?.content);
    if (blockModel) return blockModel;
    const msgModel = typeof obj?.message?.model === 'string' ? obj.message.model.trim() : '';
    return (msgModel && msgModel !== '<synthetic>' && msgModel !== 'default') ? msgModel : null;
  } catch (err) {
    swallow(err, 'subagent_spawner_harness:parse_transcript_line');
    return null;
  }
}

function _readModelFromClaudeTranscript(filePath: string): string | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const tail = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean).slice(-120);
    for (let i = tail.length - 1; i >= 0; i--) {
      const found = _parseTranscriptLineModel(tail[i]);
      if (found) return found;
    }
  } catch (err) {
    swallow(err, 'subagent_spawner_harness:read_claude_transcript');
  }
  return null;
}

function _matchPrefixedModel(rawModel: string, cfg: ClaudeModelSettings): string {
  if (!rawModel || rawModel.includes('/')) return rawModel;
  const known = [cfg.anthropicModel, cfg.opus, cfg.sonnet, cfg.haiku].filter(Boolean);
  for (const full of known) {
    if (full === rawModel || full.endsWith(`/${rawModel}`)) return full;
  }
  return rawModel;
}

function _findModelInClaudeSlugDir(slugDir: string, sessEnv: string): string | null {
  if (!fs.existsSync(slugDir)) return null;
  if (sessEnv) {
    const directModel = _readModelFromClaudeTranscript(path.join(slugDir, `${sessEnv}.jsonl`));
    if (directModel) return directModel;
  }
  try {
    const files = fs.readdirSync(slugDir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => {
        const p = path.join(slugDir, f);
        try { return { p, mtime: fs.statSync(p).mtimeMs }; } catch { return { p, mtime: 0 }; }
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const item of files.slice(0, 2)) {
      const found = _readModelFromClaudeTranscript(item.p);
      if (found) return found;
    }
  } catch (err) {
    swallow(err, 'subagent_spawner_harness:scan_slug_dir');
  }
  return null;
}

export function resolveClaudeSessionModel(options: { model?: string; projectPath?: string; cwd?: string } = {}): string | null {
  if (typeof options.model === 'string' && options.model.trim()) return options.model.trim();
  const envExplicit = (process.env.KONOHA_CLAUDE_MODEL || process.env.ANTHROPIC_MODEL || '').trim();
  if (envExplicit) return envExplicit;

  const cfg = _readClaudeModelSettings();
  const projectTarget = options.cwd || options.projectPath || '';
  const projectsRoot = path.join(_getClaudeConfigDir(), 'projects');
  if (!projectTarget || !fs.existsSync(projectTarget) || !fs.existsSync(projectsRoot)) {
    return _resolveSettingsAliasModel(cfg);
  }

  const variants = [path.resolve(projectTarget)];
  try {
    const rp = fs.realpathSync(variants[0]);
    if (rp && !variants.includes(rp)) variants.push(rp);
  } catch (err) {
    swallow(err, 'subagent_spawner_harness:realpath_project');
  }
  const sessEnv = (process.env.CLAUDE_CONVERSATION_ID || process.env.CLAUDE_CODE_SESSION_ID || '').trim();
  for (const variant of variants) {
    const slugDir = path.join(projectsRoot, variant.replace(/[^a-zA-Z0-9-]/g, '-'));
    const found = _findModelInClaudeSlugDir(slugDir, sessEnv);
    if (found) return _matchPrefixedModel(found, cfg);
  }
  return _resolveSettingsAliasModel(cfg);
}

export function isModelNotFoundExit(stdout: string, stderr: string): boolean {
  const combined = `${stdout || ''}\n${stderr || ''}`;
  return /api_error_status[^0-9]*404|status[^0-9]*404|model_not_found|selected model \([^)]+\)|invalid_request_error.*model|model[^\n]*does not exist/i.test(combined);
}

export function resolveClaudeFallbackModels(
  options: { model?: string; projectPath?: string; cwd?: string } = {},
  failedModel?: string | null,
  stdout = ''
): string[] {
  const cfg = _readClaudeModelSettings();
  const rejected = new Set<string>();
  if (failedModel && failedModel.trim()) rejected.add(failedModel.trim());
  const selectedMatch = stdout.match(/selected model \(([^)]+)\)/i);
  if (selectedMatch && selectedMatch[1]) rejected.add(selectedMatch[1].trim());
  if (selectedMatch && /claude-opus/i.test(selectedMatch[1] || '') && !cfg.opus) rejected.add('opus');

  const rawCandidates = [
    (process.env.ANTHROPIC_MODEL || '').trim(),
    cfg.opus,
    cfg.sonnet,
    cfg.haiku,
    options.cwd || options.projectPath ? resolveClaudeSessionModel({ projectPath: options.projectPath, cwd: options.cwd }) || '' : '',
    'sonnet',
    'haiku'
  ];
  const unique: string[] = [];
  for (const cand of rawCandidates) {
    if (!cand || rejected.has(cand) || unique.includes(cand)) continue;
    unique.push(cand);
  }
  return unique.slice(0, 2);
}

function _parseStructuredErrorLine(line: string): string | null {
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return null;
    const msg = obj.error || (obj.is_error ? obj.result : '') || obj.message;
    const status = obj.api_error_status || obj.status;
    if (typeof msg !== 'string' || !msg.trim()) return null;
    const prefix = status ? `[${String(status)}] ` : '';
    return `${prefix}${msg.trim()}`.slice(0, 320);
  } catch (err) {
    swallow(err, 'subagent_spawner_harness:parse_structured_error');
    return null;
  }
}

export function extractStructuredSpawnError(stdout: string, stderr: string): string {
  const errTrim = (stderr || '').trim();
  const outTrim = (stdout || '').trim();
  if (outTrim) {
    const lines = outTrim.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      const parsed = _parseStructuredErrorLine(lines[i]);
      if (parsed) return parsed;
    }
  }
  if (errTrim) return errTrim.slice(0, 240);
  return outTrim ? outTrim.slice(0, 240) : '';
}

export function serializeSpawnContext(context: unknown, maxLen = 300): string {
  if (context === null || context === undefined) return '';
  let langAnchor = '';
  if (typeof context === 'object' && !Array.isArray(context)) {
    const rec = context as Record<string, unknown>;
    const { extractStatusLanguageMetadata, isValidLanguageContractAnchor } = require('@konoha/kernel') as typeof import('@konoha/kernel');
    const meta = extractStatusLanguageMetadata(rec, 'serializeSpawnContext');
    if (meta) langAnchor = meta.anchor;
    else if (rec.language_anchor !== undefined && rec.language_anchor !== null && String(rec.language_anchor).trim()) {
      if (!isValidLanguageContractAnchor(rec.language_anchor)) {
        throw new Error('[serializeSpawnContext] Invalid unanchored language_anchor format');
      }
      langAnchor = rec.language_anchor.trim();
    }
  }
  let raw = '';
  if (typeof context === 'string') {
    raw = context.trim();
  } else {
    try {
      raw = JSON.stringify(context);
    } catch (err) {
      swallow(err, 'subagent_spawner_harness:serialize_context');
      raw = String(context);
    }
  }
  if (raw.length <= maxLen) return langAnchor && !raw.includes(langAnchor) && (langAnchor.length + 1 + raw.length <= maxLen) ? `${langAnchor} ${raw}` : raw;
  if (langAnchor && langAnchor.length + 12 <= maxLen) {
    const budgetForBody = maxLen - langAnchor.length - 1;
    return `${langAnchor} ${slicePreservingHeadMiddleTail(raw, budgetForBody, { markerLabel: 'spawn-ctx' })}`.slice(0, maxLen);
  }
  return slicePreservingHeadMiddleTail(raw, maxLen, { markerLabel: 'spawn-ctx' });
}

export function mergeOpenCodeChildConfig(existingRaw: string | undefined, agent: string, readOnly = false): string {
  let base: Record<string, unknown> = {};
  if (typeof existingRaw === 'string' && existingRaw.trim()) {
    try {
      const parsed = JSON.parse(existingRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch (err) { swallow(err, 'subagent_spawner_harness:parse_opencode_config'); }
  }
  const existingAgents = (base.agent && typeof base.agent === 'object' && !Array.isArray(base.agent))
    ? (base.agent as Record<string, unknown>)
    : {};
  const existingTarget = (existingAgents[agent] && typeof existingAgents[agent] === 'object')
    ? (existingAgents[agent] as Record<string, unknown>)
    : {};
  const existingPerm = (existingTarget.permission && typeof existingTarget.permission === 'object')
    ? (existingTarget.permission as Record<string, unknown>)
    : {};
  return JSON.stringify({
    ...base,
    agent: {
      ...existingAgents,
      [agent]: {
        ...existingTarget,
        mode: 'all',
        permission: {
          ...existingPerm,
          external_directory: 'allow',
          edit: readOnly ? 'deny' : 'allow',
          bash: readOnly ? 'deny' : 'allow'
        }
      }
    }
  });
}

export function harnessInvocation(client: string, options: HarnessCommandOptions = {}): HarnessCommandSpec | null {
  const { agent = 'anbu', prompt, fullPrompt, harnessBin, pathEnv, readOnly } = options;
  const canonicalClient = canonicalClientKey(client);
  const resolvedBin = harnessBin
    ? { bin: harnessBin, executablePath: harnessBin }
    : resolveHarnessBinary(canonicalClient, pathEnv);
  const bin = resolvedBin?.executablePath || resolvedBin?.bin || HARNESS_BINARIES[canonicalClient];
  if (!bin) return null;
  const lacksRoleFlag = canonicalClient === 'codex'
    || canonicalClient === 'cursor'
    || canonicalClient === 'commandcode'
    || canonicalClient === 'antigravity';
  const rawMessage = fullPrompt || prompt || '';
  const message = (!fullPrompt && lacksRoleFlag && rawMessage)
    ? `[Konoha Subagent] @${agent} | mode=${readOnly ? 'read-only' : 'workspace-write'}\n\n${rawMessage}`
    : rawMessage;
  const rolePrompt = _roleSystemPrompt(agent, Boolean(readOnly));
  const explicitModel = typeof options.model === 'string' && options.model.trim() ? options.model.trim() : null;
  const useStdinPrompt = process.platform === 'win32' && (Buffer.byteLength(message, 'utf8') > 2000 || /[\r\n]/.test(message));
  const withStdin = (args: string[], resolvedModel: string | null = explicitModel): HarnessCommandSpec => ({
    command: bin,
    args,
    ...(useStdinPrompt ? { stdinPayload: message } : {}),
    ...(resolvedModel ? { resolvedModel } : {})
  });

  switch (canonicalClient) {
    case 'claude': {
      const args = ['-p', ...(useStdinPrompt ? [] : [message]), '--output-format', 'json', '--append-system-prompt', rolePrompt];
      const model = resolveClaudeSessionModel(options);
      if (model) args.push('--model', model);
      if (readOnly) args.push('--disallowedTools', 'Write,Edit,Bash,NotebookEdit,Agent', '--permission-mode', 'plan');
      else args.push('--permission-mode', 'acceptEdits', '--dangerously-skip-permissions');
      return withStdin(args, model);
    }
    case 'codex':
      return withStdin([
        'exec', '--json', '--skip-git-repo-check',
        ...(explicitModel ? ['-m', explicitModel] : []),
        ...(readOnly ? ['--sandbox', 'read-only'] : ['--sandbox', 'workspace-write', '-c', 'approval_policy="never"']),
        useStdinPrompt ? '-' : message
      ]);
    case 'opencode':
      return withStdin([
        'run', '--format', 'json', '--agent', agent,
        ...(explicitModel ? ['-m', explicitModel] : []),
        ...(readOnly ? [] : ['--auto']),
        useStdinPrompt ? '-' : message
      ]);
    case 'omp':
      // OMP rejects `--agent` (exit 2), so specialist identity travels via appended system prompt.
      return withStdin([
        '-p', '--mode', 'json', '--no-session', '--append-system-prompt', rolePrompt,
        ...(explicitModel ? ['--model', explicitModel] : []),
        ...(readOnly ? ['--tools', 'read,grep,glob,find'] : ['--auto-approve', '--approval-mode=yolo']),
        ...(useStdinPrompt ? [] : [message])
      ]);
    case 'cursor':
      return withStdin([
        '-p', ...(useStdinPrompt ? [] : [message]), '--output-format', 'json', '--approve-mcps', '--trust',
        ...(explicitModel ? ['--model', explicitModel] : []),
        ...(readOnly ? ['--mode', 'plan'] : ['--force'])
      ]);
    case 'commandcode':
      return withStdin([
        '-p', ...(useStdinPrompt ? [] : [message]), '--output-format', 'json',
        '--trust', '--skip-onboarding',
        ...(explicitModel ? ['--model', explicitModel] : []),
        ...(readOnly ? ['--permission-mode', 'plan'] : ['--tools-all', '--permission-mode', 'yolo'])
      ]);
    case 'antigravity':
      return withStdin([
        '-p', ...(useStdinPrompt ? [] : [message]), '--output-format', 'json',
        ...(explicitModel ? ['--model', explicitModel] : []),
        ...(readOnly ? ['--mode', 'plan'] : ['--mode', 'auto', '--dangerously-skip-permissions'])
      ]);
    case 'pi':
      return withStdin([
        '-p', '--mode', 'json', '--no-session', '--append-system-prompt', rolePrompt,
        ...(explicitModel ? ['--model', explicitModel] : []),
        ...(readOnly ? ['--tools', 'read,grep,find,ls'] : ['--approve']),
        ...(useStdinPrompt ? [] : [message])
      ]);
    default:
      return null;
  }
}

export function buildHarnessCommand(client: string, options: HarnessCommandOptions = {}): HarnessCommandSpec | null {
  const spec = harnessInvocation(client, options);
  return spec ? _platformHarnessSpec(spec, options.pathEnv) : null;
}

export function windowsKillInvocation(pid: number | undefined, force = false): HarnessCommandSpec {
  const system32 = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe') : null;
  const taskkill = system32 && fs.existsSync(system32) ? system32 : 'taskkill';
  return { command: taskkill, args: ['/pid', String(pid ?? ''), '/T', ...(force ? ['/F'] : [])] };
}
