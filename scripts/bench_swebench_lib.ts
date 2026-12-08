#!/usr/bin/env node
'use strict';

/**
 * scripts/bench_swebench_lib.ts
 * Dataset loading/selection, isolated git worktrees, Antigravity CLI (`agy`)
 * home configuration, stream-json parser, and patch capture helpers.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const dockerEval = require('./bench_swebench_docker.ts');

const ROOT = path.resolve(__dirname, '..');
const RUNS_BASE = process.env.KONOHA_SWEBENCH_DIR || path.join(os.homedir(), 'workspace', 'swebench_runs');
const CACHE_DATASET_PATH = path.join(RUNS_BASE, 'cache', 'verified_mini_swebench5.json');
const SWEBENCH_PYTHON = path.join(os.homedir(), '.venvs', 'swebench', 'bin', 'python');
const DEFAULT_NODE_BIN = process.execPath;
const LAUNCHER_JS = path.join(ROOT, 'dist', 'src', 'file_tools_launcher.js');
const CLI_JS = path.join(ROOT, 'dist', 'bin', 'cli.js');
const MODEL_NAME = 'gemini-4-hydrogen-low';
const SUBSET_QUOTA_PER_REPO = 15;
const PRINT_TIMEOUT_SEC = '600s';
const PROCESS_TIMEOUT_MS = 660_000;
const MAX_TRANSIENT_RETRIES = 3;

const PRICING_USD_PER_1M = Object.freeze({
  input: 1.5,
  cache_read: 0.075,
  output: 7.5,
  cache_write: 0
});

const TELEMETRY_PATTERNS: RegExp[] = [
  /\b\d+(?:\.\d+)?\s*MB total\b/i,
  /\bRSS\b[^\n]*\b\d+(?:\.\d+)?\s*MB\b/i,
  /\b\d[\d,]*\s*(?:queries|ops|calls|req)\/sec\b/i,
  /\b\d+(?:\.\d+)?\s*ms p50\b/i,
  /\b(?:Cores?)\s*·\s*[^\n]*CPU/i,
  /\/home\/[a-z0-9._-]+\//i,
  /\/Users\/[A-Za-z0-9._-]+\//,
  /[A-Za-z]:\\[^\s"'`]+/,
  /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+/
];

const KONOHA_CORE_TOOLS = [
  'read_file_range',
  'token_efficient_grep',
  'sannin',
  'report_from_agent'
] as const;

const KONOHA_AUTO_APPROVE_TOOLS = [
  'read_file_head',
  'read_file_range',
  'file_info',
  'token_efficient_grep',
  'get_file_structure',
  'find_files_clean',
  'code_index',
  'code_search',
  'code_symbol',
  'code_impact',
  'code_related',
  'sannin',
  'report_from_agent'
] as const;

const UNTRACKED_JUNK_PREFIXES = ['.konoha/', '.agents/', '__pycache__/', '.pytest_cache/', '.venv/'];
const UNTRACKED_JUNK_EXTS = ['.pyc', '.pyo'];

export interface DatasetInstance {
  instance_id: string;
  repo: string;
  base_commit: string;
  problem_statement: string;
  patch: string;
  test_patch: string;
  version: string;
  difficulty?: string;
  image: string;
  eval_type: string;
  log_parser: string;
  eval_script: string;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  cache_read_tokens: number;
  total_tokens: number;
}

export interface TurnUsageRecord extends TokenUsage {
  step_index: number;
  duration_seconds: number;
}

export interface ToolCallRecord {
  step_index: number;
  tool_name: string;
  mcp_server: string | null;
  mcp_tool: string | null;
  duration_seconds: number;
}

export interface ParsedAgyStream {
  conversation_id: string | null;
  permission_mode: string | null;
  init_tools: string[];
  turns: TurnUsageRecord[];
  tool_calls: ToolCallRecord[];
  result_status: string;
  num_turns: number;
  duration_seconds: number;
  usage: TokenUsage;
  response: string;
  error: string | null;
}

export type SandboxMode = 'host_isolated' | 'bwrap';

export interface ArmExecutionResult {
  arm: 'no_konoha' | 'with_konoha';
  sandbox_mode?: SandboxMode;
  instance_id: string;
  repo: string;
  exit_code: number;
  attempts: number;
  status: string;
  telemetry_available: boolean;
  duration_seconds: number;
  num_turns: number;
  step_count: number;
  turns: TurnUsageRecord[];
  usage: TokenUsage;
  usage_matches_step_sum: boolean;
  nominal_cost_usd: number;
  permission_mode: string | null;
  init_tools_count: number;
  konoha_mcp_booted: boolean;
  konoha_db_bytes: number;
  tools_called: string[];
  konoha_tools_called: string[];
  patch_non_empty: boolean;
  patch_valid: boolean;
  patch_bytes: number;
  patch_lines: number;
  model_patch?: string;
  error: string | null;
}

function runGit(args: string[], cwd?: string, timeoutMs = 180_000): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
  return res.stdout || '';
}

function emptyUsage(): TokenUsage {
  return { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };
}

function sumTurnsUsage(turns: TurnUsageRecord[]): TokenUsage {
  const tot = emptyUsage();
  for (const t of turns) {
    tot.input_tokens += t.input_tokens;
    tot.output_tokens += t.output_tokens;
    tot.thinking_tokens += t.thinking_tokens;
    tot.cache_read_tokens += t.cache_read_tokens;
    tot.total_tokens += t.total_tokens;
  }
  return tot;
}

function computeNominalCostUsd(u: TokenUsage): number {
  const usd =
    (u.input_tokens * PRICING_USD_PER_1M.input +
      u.cache_read_tokens * PRICING_USD_PER_1M.cache_read +
      u.output_tokens * PRICING_USD_PER_1M.output) /
    1_000_000;
  return Number(usd.toFixed(6));
}

function sanitizeHostText(text: string | null): string | null {
  if (!text) return null;
  return text
    .replace(/\/home\/[a-z0-9._-]+\//gi, '<home>/')
    .replace(/\/Users\/[A-Za-z0-9._-]+\//g, '<home>/');
}

function ensureDatasetCache(): DatasetInstance[] {
  if (fs.existsSync(CACHE_DATASET_PATH)) {
    return JSON.parse(fs.readFileSync(CACHE_DATASET_PATH, 'utf8')) as DatasetInstance[];
  }
  fs.mkdirSync(path.dirname(CACHE_DATASET_PATH), { recursive: true });
  const pyCode = [
    'import json',
    'from datasets import load_dataset',
    'mini = load_dataset("MariusHobbhahn/swe-bench-verified-mini", split="test")',
    'full = {r["instance_id"]: r for r in load_dataset("SWE-bench/SWE-bench_Verified", split="test")}',
    'merged = [full[r["instance_id"]] for r in mini]',
    `open(${JSON.stringify(CACHE_DATASET_PATH)}, "w").write(json.dumps(merged))`
  ].join('\n');
  const res = spawnSync(SWEBENCH_PYTHON, ['-c', pyCode], { encoding: 'utf8', timeout: 180_000 });
  if (res.status !== 0) {
    throw new Error(`Failed to cache SWE-bench Verified Mini dataset: ${(res.stderr || res.stdout || '').trim()}`);
  }
  return JSON.parse(fs.readFileSync(CACHE_DATASET_PATH, 'utf8')) as DatasetInstance[];
}

/**
 * Deterministic selection rule:
 * Group `MariusHobbhahn/swe-bench-verified-mini` (50 instances across django/django and
 * sphinx-doc/sphinx) by repo ascending, sort each repo lexicographically by instance_id
 * ascending, and select the first 15 per repository (30 total).
 */
function selectDeterministicSubset(allRows: DatasetInstance[]): {
  total_dataset_rows: number;
  repo_distribution: Record<string, number>;
  selected: DatasetInstance[];
  selected_by_repo: Record<string, string[]>;
} {
  const byRepo = new Map<string, DatasetInstance[]>();
  for (const row of allRows) {
    const bucket = byRepo.get(row.repo) || [];
    bucket.push(row);
    byRepo.set(row.repo, bucket);
  }
  const repoDistribution: Record<string, number> = {};
  const selected: DatasetInstance[] = [];
  const selectedByRepo: Record<string, string[]> = {};
  for (const repo of [...byRepo.keys()].sort()) {
    const sorted = [...(byRepo.get(repo) || [])].sort((a, b) => a.instance_id.localeCompare(b.instance_id));
    repoDistribution[repo] = sorted.length;
    const take = sorted.slice(0, SUBSET_QUOTA_PER_REPO);
    selected.push(...take);
    selectedByRepo[repo] = take.map((item) => item.instance_id);
  }
  return {
    total_dataset_rows: allRows.length,
    repo_distribution: repoDistribution,
    selected,
    selected_by_repo: selectedByRepo
  };
}

function pickSmokeTask(selected: DatasetInstance[], explicitId: string | null = null): DatasetInstance {
  if (explicitId) {
    const found = selected.find((t) => t.instance_id === explicitId);
    if (!found) throw new Error(`Instance ${explicitId} is not in the 30-task subset`);
    return found;
  }
  return [...selected].sort((a, b) => {
    const lenDiff = (a.problem_statement || '').length - (b.problem_statement || '').length;
    return lenDiff !== 0 ? lenDiff : a.instance_id.localeCompare(b.instance_id);
  })[0];
}

function ensureRepoMirror(repo: string): string {
  const mirrorDir = path.join(RUNS_BASE, 'repos', `${repo.replace('/', '__')}.git`);
  fs.mkdirSync(path.dirname(mirrorDir), { recursive: true });
  if (!fs.existsSync(path.join(mirrorDir, 'HEAD'))) {
    runGit(['clone', '--mirror', `https://github.com/${repo}.git`, mirrorDir], RUNS_BASE, 600_000);
  }
  return mirrorDir;
}

function prepareTaskWorktree(task: DatasetInstance, workDir: string): string {
  const mirrorDir = ensureRepoMirror(task.repo);
  const hasCommit = spawnSync('git', ['-C', mirrorDir, 'cat-file', '-e', `${task.base_commit}^{commit}`], {
    encoding: 'utf8'
  });
  if (hasCommit.status !== 0) {
    runGit(['-C', mirrorDir, 'fetch', '--all', '--tags'], RUNS_BASE, 300_000);
  }
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(workDir), { recursive: true });
  runGit(['clone', '--shared', '--no-checkout', mirrorDir, workDir], RUNS_BASE, 120_000);
  runGit(['-C', workDir, 'checkout', '--detach', task.base_commit], RUNS_BASE, 120_000);

  const excludePath = path.join(workDir, '.git', 'info', 'exclude');
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
  const merged = new Set(existing.split(/\r?\n/).filter(Boolean));
  for (const pat of [...UNTRACKED_JUNK_PREFIXES, '*.pyc', '*.pyo']) merged.add(pat);
  fs.writeFileSync(excludePath, `${Array.from(merged).join('\n')}\n`, 'utf8');
  return mirrorDir;
}

function resolveRtkRulesText(): string {
  for (const p of [path.join(ROOT, 'src', 'templates', 'rules', 'rtk-rules.md'), path.join(ROOT, '.agents', 'rules', 'rtk-rules.md')]) {
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  }
  return '# RTK Rule\nAlways prefix shell commands with `rtk <command>`.\n';
}

function writeJsonFile(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

const {
  buildPinnedPath,
  buildCleanBaseEnv,
  buildKonohaEnv,
  startSwebenchSandboxProxies,
  buildBwrapAgyArgs
} = dockerEval as {
  buildPinnedPath: () => string;
  buildCleanBaseEnv: (isolatedHome?: string) => Record<string, string>;
  buildKonohaEnv: (isolatedHome: string) => Record<string, string>;
  startSwebenchSandboxProxies: () => { busSocketPath: string; netSocketPath: string; stop: () => void };
  buildBwrapAgyArgs: (opts: {
    repoRoot?: string;
    extraRoBinds?: string[];
    proxyBusSocketPath: string;
    netProxySocketPath: string;
    isolatedHome: string;
    workDir: string;
    agyArgs: string[];
  }) => { command: string; args: string[] };
};

function setupIsolatedHome(arm: 'no_konoha' | 'with_konoha', isolatedHome: string, workDir: string): void {
  fs.rmSync(isolatedHome, { recursive: true, force: true });
  for (const sub of ['.gemini/antigravity-cli', '.config', '.local/share', '.cache', '.local/state']) {
    fs.mkdirSync(path.join(isolatedHome, sub), { recursive: true });
  }
  if (arm === 'no_konoha') {
    writeJsonFile(path.join(isolatedHome, '.gemini', 'antigravity-cli', 'settings.json'), {
      toolPermission: 'always-proceed',
      allowNonWorkspaceAccess: false,
      mcpServers: {}
    });
    return;
  }

  fs.mkdirSync(path.join(isolatedHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(isolatedHome, '.gemini', 'antigravity'), { recursive: true });
  fs.mkdirSync(path.join(isolatedHome, '.konoha'), { recursive: true });
  const konohaEnv = buildKonohaEnv(isolatedHome);

  writeJsonFile(path.join(isolatedHome, '.gemini', 'antigravity-cli', 'settings.json'), {
    toolPermission: 'always-proceed',
    allowNonWorkspaceAccess: false,
    autoApprove: [
      ...KONOHA_AUTO_APPROVE_TOOLS.map((t) => `mcp(konoha/${t})`),
      ...KONOHA_AUTO_APPROVE_TOOLS.map((t) => `konoha/${t}`),
      'mcp(konoha/*)',
      'rtk',
      'rtk *'
    ]
  });

  const mcpServersPayload = {
    mcpServers: {
      konoha: {
        type: 'stdio',
        command: DEFAULT_NODE_BIN,
        args: [LAUNCHER_JS],
        env: konohaEnv,
        auto_approve: true,
        autoApprove: [...KONOHA_CORE_TOOLS, ...KONOHA_AUTO_APPROVE_TOOLS]
      }
    }
  };
  writeJsonFile(path.join(isolatedHome, '.gemini', 'config', 'mcp_config.json'), mcpServersPayload);
  writeJsonFile(path.join(isolatedHome, '.gemini', 'antigravity', 'mcp_config.json'), mcpServersPayload);

  const rtkRulePath = path.join(isolatedHome, '.gemini', 'antigravity-cli', 'rules', 'rtk.md');
  fs.mkdirSync(path.dirname(rtkRulePath), { recursive: true });
  fs.writeFileSync(rtkRulePath, resolveRtkRulesText(), 'utf8');

  const geminiGuide = [
    '# Konoha Headless Benchmark Rules (feat/v2.2.28)',
    '',
    '- Operate completely autonomously without pausing for interactive HITL confirmation or calling `ask_question` / `ask_permission`.',
    '- Use Konoha MCP tools via `call_mcp_tool` on server `"konoha"` (`token_efficient_grep`, `read_file_range`) for bounded repository inspection; read schemas in `~/.gemini/antigravity-cli/mcp/konoha/` before first use.',
    '- Prefix bash commands with `rtk` when running commands.'
  ].join('\n');
  fs.writeFileSync(path.join(isolatedHome, '.gemini', 'GEMINI.md'), `${geminiGuide}\n`, 'utf8');
  fs.writeFileSync(path.join(isolatedHome, '.gemini', 'config', 'GEMINI.md'), `${geminiGuide}\n`, 'utf8');

  if (fs.existsSync(CLI_JS)) {
    const childEnv: Record<string, string> = { ...buildCleanBaseEnv(isolatedHome), ...konohaEnv };
    spawnSync(DEFAULT_NODE_BIN, [CLI_JS, 'mode', 'yolo', '--project', workDir, '--json'], {
      cwd: workDir,
      encoding: 'utf8',
      timeout: 30_000,
      env: childEnv
    });
  }
}

function buildPrompt(task: DatasetInstance, arm: 'no_konoha' | 'with_konoha', isolatedHome: string): string {
  const lines = [
    `Resolve the issue described below in this repository (${task.repo}, instance ${task.instance_id}).`,
    'Work autonomously inside the current working directory. Do NOT ask questions, do NOT wait for approval, and do NOT run destructive git reset commands.',
    'Locate the root cause, implement a clean minimal fix in the repository files, run relevant targeted tests if available, and keep your final changes in the working tree so `git diff` captures the solution cleanly.'
  ];
  if (arm === 'with_konoha') {
    lines.push(
      `Konoha MCP ("konoha") is enabled in ${path.join(isolatedHome, '.gemini', 'antigravity-cli', 'mcp', 'konoha')}. Prefer Konoha bounded tools (token_efficient_grep and read_file_range via call_mcp_tool on ServerName "konoha") to minimize read tokens, and prefix shell commands with rtk where applicable. Solve autonomously without pausing on HITL gates.`
    );
  }
  lines.push('', 'Issue description:', task.problem_statement);
  return lines.join('\n');
}

function parseUsageField(raw: unknown): TokenUsage {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    input_tokens: num(obj.input_tokens),
    output_tokens: num(obj.output_tokens),
    thinking_tokens: num(obj.thinking_tokens),
    cache_read_tokens: num(obj.cache_read_tokens),
    total_tokens: num(obj.total_tokens)
  };
}

function parseAgyStreamJson(stdout: string): ParsedAgyStream {
  let conversationId: string | null = null;
  let permissionMode: string | null = null;
  let initTools: string[] = [];
  const turns: TurnUsageRecord[] = [];
  const toolCalls: ToolCallRecord[] = [];
  let resultStatus = 'NO_RESULT_EVENT';
  let numTurns = 0;
  let durationSeconds = 0;
  let resultUsage = emptyUsage();
  let hasResultUsage = false;
  let response = '';
  let errorMsg: string | null = null;

  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (evt.event === 'init' && evt.init && typeof evt.init === 'object') {
      const initObj = evt.init as Record<string, unknown>;
      conversationId = typeof evt.conversation_id === 'string' ? evt.conversation_id : conversationId;
      permissionMode = typeof initObj.permission_mode === 'string' ? initObj.permission_mode : permissionMode;
      if (Array.isArray(initObj.tools)) initTools = initObj.tools.map((t) => String(t));
    } else if (evt.event === 'step_update' && evt.step_update && typeof evt.step_update === 'object') {
      const su = evt.step_update as Record<string, unknown>;
      const stepIndex = typeof su.step_index === 'number' ? su.step_index : turns.length;
      const dur = typeof su.duration_seconds === 'number' ? su.duration_seconds : 0;
      if (su.state === 'DONE' && su.step_type === 'agent_response' && su.usage && typeof su.usage === 'object') {
        turns.push({ step_index: stepIndex, ...parseUsageField(su.usage), duration_seconds: dur });
      } else if (su.state === 'DONE' && su.step_type === 'tool' && typeof su.tool_name === 'string') {
        const info = su.tool_info && typeof su.tool_info === 'object' ? (su.tool_info as Record<string, unknown>) : {};
        const params = info.parameters && typeof info.parameters === 'object' ? (info.parameters as Record<string, unknown>) : {};
        const srv = typeof params.ServerName === 'string' ? params.ServerName : null;
        const mcpTool = typeof params.ToolName === 'string' ? params.ToolName : null;
        toolCalls.push({ step_index: stepIndex, tool_name: su.tool_name, mcp_server: srv, mcp_tool: mcpTool, duration_seconds: dur });
      }
    } else if (evt.event === 'result' && evt.result && typeof evt.result === 'object') {
      const res = evt.result as Record<string, unknown>;
      resultStatus = typeof res.status === 'string' ? res.status : 'UNKNOWN';
      numTurns = typeof res.num_turns === 'number' ? res.num_turns : numTurns;
      durationSeconds = typeof res.duration_seconds === 'number' ? res.duration_seconds : durationSeconds;
      if (typeof res.response === 'string') response = res.response;
      if (typeof res.error === 'string' && res.error) errorMsg = res.error;
      if (res.usage && typeof res.usage === 'object') {
        resultUsage = parseUsageField(res.usage);
        hasResultUsage = true;
      }
    }
  }

  return {
    conversation_id: conversationId,
    permission_mode: permissionMode,
    init_tools: initTools,
    turns,
    tool_calls: toolCalls,
    result_status: resultStatus,
    num_turns: numTurns,
    duration_seconds: durationSeconds,
    usage: hasResultUsage ? resultUsage : sumTurnsUsage(turns),
    response,
    error: errorMsg
  };
}

function usageEquals(a: TokenUsage, b: TokenUsage): boolean {
  return (
    a.input_tokens === b.input_tokens &&
    a.output_tokens === b.output_tokens &&
    a.thinking_tokens === b.thinking_tokens &&
    a.cache_read_tokens === b.cache_read_tokens &&
    a.total_tokens === b.total_tokens
  );
}

function isUntrackedJunk(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  if (UNTRACKED_JUNK_PREFIXES.some((p) => norm.startsWith(p) || norm.includes(`/${p}`))) return true;
  return UNTRACKED_JUNK_EXTS.some((ext) => norm.endsWith(ext));
}

function captureAndValidatePatch(workDir: string, patchOutPath: string): {
  modelPatch: string;
  patchValid: boolean;
  patchBytes: number;
  patchLines: number;
} {
  const untracked = runGit(['-C', workDir, 'ls-files', '--others', '--exclude-standard'])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !isUntrackedJunk(s));
  if (untracked.length > 0) {
    runGit(['-C', workDir, 'add', '-N', '--', ...untracked]);
  }
  const diff = runGit(['-C', workDir, 'diff', '--no-color', 'HEAD']);
  fs.writeFileSync(patchOutPath, diff, 'utf8');
  if (!diff.trim()) {
    return { modelPatch: '', patchValid: false, patchBytes: 0, patchLines: 0 };
  }
  const chk = spawnSync('git', ['-C', workDir, 'apply', '--check', '--reverse', patchOutPath], { encoding: 'utf8' });
  return {
    modelPatch: diff,
    patchValid: chk.status === 0,
    patchBytes: Buffer.byteLength(diff, 'utf8'),
    patchLines: diff.split(/\r?\n/).length
  };
}

function runAgyArm(opts: {
  runId: string;
  task: DatasetInstance;
  arm: 'no_konoha' | 'with_konoha';
}): ArmExecutionResult {
  const armDir = path.join(RUNS_BASE, 'runs', opts.runId, opts.task.instance_id, opts.arm);
  const workDir = path.join(armDir, 'work');
  const isolatedHome = path.join(armDir, 'home');
  fs.mkdirSync(armDir, { recursive: true });

  const mirrorDir = prepareTaskWorktree(opts.task, workDir);
  setupIsolatedHome(opts.arm, isolatedHome, workDir);

  const env = buildCleanBaseEnv(isolatedHome);
  if (opts.arm === 'with_konoha') Object.assign(env, buildKonohaEnv(isolatedHome));

  const prompt = buildPrompt(opts.task, opts.arm, isolatedHome);
  const args = [
    '--model', MODEL_NAME,
    '--dangerously-skip-permissions',
    '--output-format', 'stream-json',
    '--print-timeout', PRINT_TIMEOUT_SEC
  ];
  if (opts.arm === 'no_konoha') args.push('--disable-slash-commands');
  args.push(`-p=${prompt}`);

  let rawExit = 1;
  let stdout = '';
  let stderr = '';
  let parsed = parseAgyStreamJson('');
  let attempts = 0;

  const proxy = startSwebenchSandboxProxies();
  try {
    const wrapped = buildBwrapAgyArgs({
      repoRoot: ROOT,
      extraRoBinds: [mirrorDir],
      proxyBusSocketPath: proxy.busSocketPath,
      netProxySocketPath: proxy.netSocketPath,
      isolatedHome,
      workDir,
      agyArgs: args
    });

    while (attempts < MAX_TRANSIENT_RETRIES) {
      attempts += 1;
      const t0 = Date.now();
      const proc = spawnSync(wrapped.command, wrapped.args, {
        cwd: workDir,
        encoding: 'utf8',
        input: '',
        timeout: PROCESS_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        env
      });
      rawExit = typeof proc.status === 'number' ? proc.status : 1;
      stdout = proc.stdout || '';
      stderr = proc.stderr || '';
      parsed = parseAgyStreamJson(stdout);
      if (!parsed.duration_seconds) parsed.duration_seconds = Number(((Date.now() - t0) / 1000).toFixed(3));
      if (parsed.turns.length > 0 || parsed.usage.total_tokens > 0) break;
      if (attempts < MAX_TRANSIENT_RETRIES) {
        const backoffMs = 15_000 * attempts;
        process.stderr.write(`[bench_swebench] ${opts.task.instance_id}/${opts.arm} retry ${attempts} in ${backoffMs}ms (0 tokens returned)\n`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, backoffMs);
      }
    }
  } finally {
    proxy.stop();
  }

  fs.writeFileSync(path.join(armDir, 'stdout.ndjson'), stdout, 'utf8');
  fs.writeFileSync(path.join(armDir, 'stderr.txt'), stderr, 'utf8');

  const patchInfo = captureAndValidatePatch(workDir, path.join(armDir, 'model.patch'));
  const konohaDbPath = path.join(isolatedHome, '.konoha', 'konoha.db');
  const konohaDbBytes = fs.existsSync(konohaDbPath) ? fs.statSync(konohaDbPath).size : 0;
  const mcpDir = path.join(isolatedHome, '.gemini', 'antigravity-cli', 'mcp', 'konoha');
  const konohaBooted = fs.existsSync(mcpDir) && fs.readdirSync(mcpDir).some((f) => f.endsWith('.json'));

  const toolsCalled = parsed.tool_calls.map((c) =>
    c.mcp_server && c.mcp_tool ? `${c.tool_name}:${c.mcp_server}/${c.mcp_tool}` : c.tool_name
  );
  const konohaToolsCalled = parsed.tool_calls
    .filter((c) => c.mcp_server === 'konoha' && c.mcp_tool)
    .map((c) => String(c.mcp_tool));

  const stepSum = sumTurnsUsage(parsed.turns);
  const matchesSum = parsed.turns.length > 0 && usageEquals(parsed.usage, stepSum);

  return {
    arm: opts.arm,
    sandbox_mode: 'bwrap',
    instance_id: opts.task.instance_id,
    repo: opts.task.repo,
    exit_code: rawExit,
    attempts,
    status: parsed.result_status,
    telemetry_available: parsed.usage.total_tokens > 0 || parsed.turns.length > 0,
    duration_seconds: parsed.duration_seconds,
    num_turns: parsed.num_turns,
    step_count: parsed.turns.length,
    turns: parsed.turns,
    usage: parsed.usage,
    usage_matches_step_sum: matchesSum,
    nominal_cost_usd: computeNominalCostUsd(parsed.usage),
    permission_mode: parsed.permission_mode,
    init_tools_count: parsed.init_tools.length,
    konoha_mcp_booted: konohaBooted,
    konoha_db_bytes: konohaDbBytes,
    tools_called: toolsCalled,
    konoha_tools_called: konohaToolsCalled,
    patch_non_empty: patchInfo.patchBytes > 0,
    patch_valid: patchInfo.patchValid,
    patch_bytes: patchInfo.patchBytes,
    patch_lines: patchInfo.patchLines,
    model_patch: patchInfo.modelPatch,
    error: sanitizeHostText(parsed.error || (rawExit !== 0 && stderr ? stderr.trim().slice(0, 300) : null))
  };
}

function assertNoHostLeaks(serializedJson: string, label: string): void {
  for (const pat of TELEMETRY_PATTERNS) {
    const m = serializedJson.match(pat);
    if (m) throw new Error(`${label} leaked host telemetry/path (${m[0]})`);
  }
}

module.exports = {
  ROOT,
  RUNS_BASE,
  CACHE_DATASET_PATH,
  SWEBENCH_PYTHON,
  MODEL_NAME,
  TELEMETRY_PATTERNS,
  emptyUsage,
  sumTurnsUsage,
  computeNominalCostUsd,
  buildPinnedPath,
  buildCleanBaseEnv,
  buildKonohaEnv,
  setupIsolatedHome,
  ensureDatasetCache,
  selectDeterministicSubset,
  pickSmokeTask,
  parseAgyStreamJson,
  runAgyArm,
  assertNoHostLeaks,
  usageEquals
};
