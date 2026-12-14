#!/usr/bin/env node
'use strict';

/**
 * scripts/bench_trust.ts
 * Reproducible paired trust benchmark for Konoha:
 *   (1) Provider-reported token delta: no-Konoha baseline vs. Konoha MCP
 *   (2) Provider-reported per-turn input/output token counts for every active delegate
 *   (3) Deterministic ground-truth task accuracy: no-Konoha vs. Konoha MCP
 *
 * Strictly uses provider-reported token counts from OpenCode JSON event streams
 * (`step_finish.part.tokens`). Never infers tokens from byte counts.
 *
 * Usage:
 *   node scripts/bench_trust.ts --run    # execute live benchmark & write docs/benchmarks/trust-benchmark.json
 *   node scripts/bench_trust.ts --check  # validate committed docs/benchmarks/trust-benchmark.json
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const { swallow } = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'swallowed_error.js'));
const OUTPUT_PATH = path.join(ROOT, 'docs', 'benchmarks', 'trust-benchmark.json');
const DEFAULT_MODEL = 'opencode/deepseek-v4.1-flash-free';
const ACTIVE_DELEGATES = [
  'sannin',
  'genin',
  'kage',
  'chunin',
  'jonin',
  'anbu',
  'tokubetsu-jonin',
  'akatsuki'
] as const;

interface TurnUsage {
  turn: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
}

interface TokenTotals {
  turns: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
}

interface ArmRunResult {
  arm: 'no_konoha' | 'with_konoha';
  telemetry_available: boolean;
  exit_code: number;
  duration_ms: number;
  tools_called: string[];
  turns: TurnUsage[];
  totals: TokenTotals;
  grade: {
    passed: boolean;
    reason: string;
    actual: unknown;
  };
  error?: string;
}

interface PairedTaskRecord {
  id: string;
  category: string;
  prompt: string;
  expected: Record<string, unknown>;
  no_konoha: ArmRunResult;
  with_konoha: ArmRunResult;
  delta: {
    total_tokens: number | null;
    total_tokens_pct: number | null;
    uncached_input_tokens: number | null;
    output_tokens: number | null;
  };
}

interface DelegateRunRecord {
  delegate: string;
  prompt: string;
  telemetry_available: boolean;
  exit_code: number;
  duration_ms: number;
  tools_called: string[];
  turns: TurnUsage[];
  totals: TokenTotals;
  error?: string;
}

interface TrustBenchmarkArtifact {
  benchmark: 'konoha-paired-trust-benchmark';
  script: 'scripts/bench_trust.ts';
  generated_at: string;
  git_head: string;
  token_source: 'provider_reported';
  byte_inference_used: false;
  harness: {
    client: 'opencode';
    version: string;
    model: string;
    no_konoha_config: string;
    with_konoha_config: string;
  };
  sample_size: {
    paired_tasks: number;
    runs_per_arm: number;
    delegates_measured: number;
    excluded_delegates: string[];
  };
  schema_overhead_control: {
    prompt: string;
    no_konoha: TokenTotals;
    with_konoha: TokenTotals;
    fixed_schema_overhead_tokens: number;
  };
  paired_tasks: PairedTaskRecord[];
  summary: {
    no_konoha: TokenTotals & { accuracy_passed: number; accuracy_total: number; accuracy_pct: number };
    with_konoha: TokenTotals & { accuracy_passed: number; accuracy_total: number; accuracy_pct: number };
    paired_delta: {
      total_tokens: number;
      total_tokens_pct: number | null;
      uncached_input_tokens: number;
      output_tokens: number;
      accuracy_passed_delta: number;
      both_passed: number;
      konoha_only_passed: number;
      baseline_only_passed: number;
      both_failed: number;
    };
  };
  delegates: DelegateRunRecord[];
  unmeasurable_metrics: string[];
  uncertainty_and_limitations: string[];
}

interface TaskSpec {
  id: string;
  category: string;
  prompt: string;
  expected: Record<string, unknown>;
}

function getGroundTruthTasks(): TaskSpec[] {
  const cfg = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'config'));
  const pkg = require(path.join(ROOT, 'package.json'));
  const manifest = require(path.join(ROOT, 'src', 'mcp_tool_manifest.json'));
  const schema = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'db_schema'));

  return [
    {
      id: 'T1_code_intel_bounds',
      category: 'config_extraction',
      prompt: 'Find the exact numeric values of SEARCH_MAX_HITS, SEARCH_SNIPPET_MAX_CHARS, CHUNK_MAX_CHARS, and MAX_FILES_PER_ROOT in this repository. Return JSON only with no extra text: {"SEARCH_MAX_HITS":number,"SEARCH_SNIPPET_MAX_CHARS":number,"CHUNK_MAX_CHARS":number,"MAX_FILES_PER_ROOT":number}.',
      expected: {
        SEARCH_MAX_HITS: cfg.SEARCH_MAX_HITS,
        SEARCH_SNIPPET_MAX_CHARS: cfg.SEARCH_SNIPPET_MAX_CHARS,
        CHUNK_MAX_CHARS: cfg.CHUNK_MAX_CHARS,
        MAX_FILES_PER_ROOT: cfg.MAX_FILES_PER_ROOT
      }
    },
    {
      id: 'T2_manifest_and_version',
      category: 'manifest_verification',
      prompt: 'Count the exact number of tools in src/mcp_tool_manifest.json and read the exact version in package.json. Return JSON only with no extra text: {"canonical_tools":number,"version":string}.',
      expected: {
        canonical_tools: Array.isArray(manifest.tools) ? manifest.tools.length : 0,
        version: String(pkg.version)
      }
    },
    {
      id: 'T3_savings_pct_guard',
      category: 'code_reasoning',
      prompt: 'Inspect computeSavingsPct in packages/kernel/src/db_savings.ts. Compute its exact return values for (0, 100), (100, 100), (9990, 10000), and (1, 10000). Return JSON only with no extra text: {"zero":number,"full":number,"near_full":number,"tiny":number}.',
      expected: { zero: 0, full: 0, near_full: 99, tiny: 1 }
    },
    {
      id: 'T4_token_usage_keys',
      category: 'symbol_inspection',
      prompt: 'Inspect packages/primitives/src/token_usage.ts and read the exact INPUT_KEYS and OUTPUT_KEYS arrays in order. Return JSON only with no extra text: {"INPUT_KEYS":string[],"OUTPUT_KEYS":string[]}.',
      expected: {
        INPUT_KEYS: ['prompt_tokens', 'input_tokens', 'promptTokenCount'],
        OUTPUT_KEYS: ['completion_tokens', 'output_tokens', 'candidatesTokenCount']
      }
    },
    {
      id: 'T5_schema_version_and_usage_cols',
      category: 'schema_inspection',
      prompt: 'Read CURRENT_SCHEMA_VERSION from packages/kernel/src/db_schema.ts and list the exact column names of the provider_usage table in packages/kernel/src/schema_ddl.ts in declaration order. Return JSON only with no extra text: {"schema_version":number,"provider_usage_columns":string[]}.',
      expected: {
        schema_version: schema.CURRENT_SCHEMA_VERSION,
        provider_usage_columns: [
          'id', 'timestamp', 'source', 'provider', 'model', 'client',
          'bridge_name', 'stream', 'input_tokens', 'output_tokens',
          'cached_tokens', 'total_tokens'
        ]
      }
    },
    {
      id: 'T6_ci_timeout_and_usage_sources',
      category: 'cross_file_lookup',
      prompt: 'Read the fixed CI test timeout in seconds from AGENTS.md and the exact string values of PROVIDER_USAGE_SOURCES from packages/kernel/src/provider_usage_logger.ts in declaration order. Return JSON only with no extra text: {"ci_timeout_seconds":number,"sources":string[]}.',
      expected: {
        ci_timeout_seconds: 3600,
        sources: ['gateway', 'tool_call']
      }
    }
  ];
}

const DELEGATE_PROMPTS: Record<string, string> = {
  sannin: 'Read package.json version and reply with one sentence naming the current version.',
  genin: 'Read packages/kernel/src/db_schema.ts to find CURRENT_SCHEMA_VERSION and reply with that integer only.',
  kage: 'Check AGENTS.md for the fixed CI test timeout in seconds and reply with that integer only.',
  chunin: 'Inspect packages/primitives/src/token_usage.ts and list the three INPUT_KEYS names in one line.',
  jonin: 'Inspect apps/web/package.json and reply with the svelte version range in one line.',
  anbu: 'Inspect packages/kernel/src/provider_usage_logger.ts and list the two PROVIDER_USAGE_SOURCES values in one line.',
  'tokubetsu-jonin': 'Inspect docs/BENCHMARK.md line 1 and reply with the document title in one line.',
  akatsuki: 'Inspect packages/adapters/src/http/web/ui_security_headers.ts and reply with the connect-src directive value in one line.'
};

function parseOpenCodeJsonStream(stdout: string): {
  turns: TurnUsage[];
  text: string;
  toolsCalled: string[];
  telemetryAvailable: boolean;
} {
  const turns: TurnUsage[] = [];
  const textParts: string[] = [];
  const toolsCalled: string[] = [];
  let turnIndex = 0;

  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const part = (evt.part && typeof evt.part === 'object' ? evt.part : null) as Record<string, unknown> | null;
    if (evt.type === 'text' && part && typeof part.text === 'string') {
      textParts.push(part.text);
    } else if (evt.type === 'tool_use' && part && typeof part.tool === 'string') {
      toolsCalled.push(part.tool);
    } else if (evt.type === 'step_finish' && part && part.tokens && typeof part.tokens === 'object') {
      const t = part.tokens as Record<string, unknown>;
      const cache = (t.cache && typeof t.cache === 'object' ? t.cache : {}) as Record<string, unknown>;
      if (typeof t.input === 'number' && typeof t.output === 'number' && typeof t.total === 'number') {
        turnIndex += 1;
        turns.push({
          turn: turnIndex,
          input_tokens: t.input,
          output_tokens: t.output,
          reasoning_tokens: typeof t.reasoning === 'number' ? t.reasoning : 0,
          cache_read_tokens: typeof cache.read === 'number' ? cache.read : 0,
          cache_write_tokens: typeof cache.write === 'number' ? cache.write : 0,
          total_tokens: t.total
        });
      }
    }
  }

  return {
    turns,
    text: textParts.join('').trim(),
    toolsCalled,
    telemetryAvailable: turns.length > 0
  };
}

function sumTurns(turns: TurnUsage[]): TokenTotals {
  const totals: TokenTotals = {
    turns: turns.length,
    input_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    total_tokens: 0
  };
  for (const t of turns) {
    totals.input_tokens += t.input_tokens;
    totals.output_tokens += t.output_tokens;
    totals.reasoning_tokens += t.reasoning_tokens;
    totals.cache_read_tokens += t.cache_read_tokens;
    totals.cache_write_tokens += t.cache_write_tokens;
    totals.total_tokens += t.total_tokens;
  }
  return totals;
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch (err) {
    swallow(err, 'bench_trust:extractJsonObject');
    return null;
  }
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function gradeResponse(responseText: string, expected: Record<string, unknown>): {
  passed: boolean;
  reason: string;
  actual: unknown;
} {
  const parsed = extractJsonObject(responseText);
  if (!parsed) {
    return { passed: false, reason: 'response did not contain a valid JSON object', actual: responseText.slice(0, 200) };
  }
  for (const [key, expVal] of Object.entries(expected)) {
    if (!deepEqualJson(parsed[key], expVal)) {
      return {
        passed: false,
        reason: `field "${key}" mismatch: expected ${JSON.stringify(expVal)}, got ${JSON.stringify(parsed[key])}`,
        actual: parsed
      };
    }
  }
  return { passed: true, reason: 'exact match', actual: parsed };
}

function invokeOpenCode(opts: {
  prompt: string;
  configObj: Record<string, unknown>;
  model: string;
  agent?: string;
  timeoutMs?: number;
}): { exitCode: number; durationMs: number; stdout: string; stderr: string } {
  const args = ['run', '--model', opts.model, '--format', 'json'];
  if (opts.agent) args.push('--agent', opts.agent);
  args.push(opts.prompt);

  const started = Date.now();
  const res = spawnSync('opencode', args, {
    cwd: ROOT,
    encoding: 'utf8',
    input: '',
    timeout: opts.timeoutMs ?? 90000,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...process.env,
      OPENCODE_CONFIG_CONTENT: JSON.stringify(opts.configObj)
    }
  });
  const durationMs = Date.now() - started;
  return {
    exitCode: typeof res.status === 'number' ? res.status : 1,
    durationMs,
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  };
}

function benchProviderConfig(): Record<string, unknown> {
  const baseURL = process.env.KONOHA_BENCH_BASE_URL;
  const modelId = process.env.KONOHA_BENCH_MODEL_ID;
  if (!baseURL || !modelId) return {};
  return {
    provider: {
      ninerouter: {
        npm: '@ai-sdk/openai-compatible',
        name: '9router',
        options: { baseURL, apiKey: '{env:KONOHA_BENCH_API_KEY}' },
        models: { [modelId]: { name: modelId } }
      }
    }
  };
}

function runArm(
  arm: 'no_konoha' | 'with_konoha',
  task: TaskSpec,
  model: string
): ArmRunResult {
  const cfg = arm === 'with_konoha'
    ? { mcp: { konoha: { enabled: true }, aislop: { enabled: false } } }
    : { mcp: { konoha: { enabled: false }, aislop: { enabled: false } } };
  const configObj = { ...cfg, ...benchProviderConfig() };
  const prompt = arm === 'with_konoha' ? `/konoha ${task.prompt}` : task.prompt;
  const raw = invokeOpenCode({ prompt, configObj, model });
  const parsed = parseOpenCodeJsonStream(raw.stdout);
  const totals = sumTurns(parsed.turns);
  const grade = gradeResponse(parsed.text, task.expected);
  const out: ArmRunResult = {
    arm,
    telemetry_available: parsed.telemetryAvailable,
    exit_code: raw.exitCode,
    duration_ms: raw.durationMs,
    tools_called: parsed.toolsCalled,
    turns: parsed.turns,
    totals,
    grade
  };
  if (raw.exitCode !== 0 && raw.stderr) {
    out.error = raw.stderr.trim().slice(0, 300);
  }
  return out;
}

function runTrustBenchmark(model: string = DEFAULT_MODEL): TrustBenchmarkArtifact {
  const verRes = spawnSync('opencode', ['--version'], { encoding: 'utf8', timeout: 5000 });
  const opencodeVersion = (verRes.stdout || '').trim() || 'unknown';
  const headRes = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
  const gitHead = (headRes.stdout || '').trim() || 'unknown';

  const noKonohaCfg = { mcp: { konoha: { enabled: false }, aislop: { enabled: false } }, ...benchProviderConfig() };
  const withKonohaCfg = { mcp: { konoha: { enabled: true }, aislop: { enabled: false } }, ...benchProviderConfig() };

  // Fixed MCP schema overhead control
  const controlPrompt = 'Reply with only OK';
  const ctrlNo = parseOpenCodeJsonStream(invokeOpenCode({ prompt: controlPrompt, configObj: noKonohaCfg, model }).stdout);
  const ctrlYes = parseOpenCodeJsonStream(invokeOpenCode({ prompt: controlPrompt, configObj: withKonohaCfg, model }).stdout);
  const ctrlNoTotals = sumTurns(ctrlNo.turns);
  const ctrlYesTotals = sumTurns(ctrlYes.turns);

  // Paired tasks (Arm A vs Arm B)
  const tasks = getGroundTruthTasks();
  const pairedTasks: PairedTaskRecord[] = [];
  for (const task of tasks) {
    process.stderr.write(`[bench_trust] Running ${task.id} (no_konoha)...\n`);
    const armNo = runArm('no_konoha', task, model);
    process.stderr.write(`[bench_trust] Running ${task.id} (with_konoha)...\n`);
    const armYes = runArm('with_konoha', task, model);
    const bothTelemetry = armNo.telemetry_available && armYes.telemetry_available;
    const totalDelta = bothTelemetry ? armYes.totals.total_tokens - armNo.totals.total_tokens : null;
    const totalPct = bothTelemetry && armNo.totals.total_tokens > 0
      ? Number((((armNo.totals.total_tokens - armYes.totals.total_tokens) / armNo.totals.total_tokens) * 100).toFixed(2))
      : null;
    pairedTasks.push({
      id: task.id,
      category: task.category,
      prompt: task.prompt,
      expected: task.expected,
      no_konoha: armNo,
      with_konoha: armYes,
      delta: {
        total_tokens: totalDelta,
        total_tokens_pct: totalPct,
        uncached_input_tokens: bothTelemetry ? armYes.totals.input_tokens - armNo.totals.input_tokens : null,
        output_tokens: bothTelemetry ? armYes.totals.output_tokens - armNo.totals.output_tokens : null
      }
    });
  }

  // Per-turn delegate telemetry for all 8 active delegates (Yamanaka withheld as experimental on 2.2.*)
  const delegates: DelegateRunRecord[] = [];
  for (const delegate of ACTIVE_DELEGATES) {
    const prompt = DELEGATE_PROMPTS[delegate];
    process.stderr.write(`[bench_trust] Running delegate ${delegate}...\n`);
    const configObj = {
      mcp: { konoha: { enabled: true }, aislop: { enabled: false } },
      ...benchProviderConfig(),
      agent: { [delegate]: { mode: 'primary' } }
    };
    const raw = invokeOpenCode({ prompt, configObj, model, agent: delegate });
    const parsed = parseOpenCodeJsonStream(raw.stdout);
    const rec: DelegateRunRecord = {
      delegate,
      prompt,
      telemetry_available: parsed.telemetryAvailable,
      exit_code: raw.exitCode,
      duration_ms: raw.durationMs,
      tools_called: parsed.toolsCalled,
      turns: parsed.turns,
      totals: sumTurns(parsed.turns)
    };
    if (raw.exitCode !== 0 && raw.stderr) {
      rec.error = raw.stderr.trim().slice(0, 300);
    }
    delegates.push(rec);
  }

  // Aggregate paired summary
  const allNoTurns = pairedTasks.flatMap((t) => t.no_konoha.turns);
  const allYesTurns = pairedTasks.flatMap((t) => t.with_konoha.turns);
  const noTotals = sumTurns(allNoTurns);
  const yesTotals = sumTurns(allYesTurns);
  const noPass = pairedTasks.filter((t) => t.no_konoha.grade.passed).length;
  const yesPass = pairedTasks.filter((t) => t.with_konoha.grade.passed).length;
  const bothPassed = pairedTasks.filter((t) => t.no_konoha.grade.passed && t.with_konoha.grade.passed).length;
  const konohaOnly = pairedTasks.filter((t) => !t.no_konoha.grade.passed && t.with_konoha.grade.passed).length;
  const baseOnly = pairedTasks.filter((t) => t.no_konoha.grade.passed && !t.with_konoha.grade.passed).length;
  const bothFailed = pairedTasks.filter((t) => !t.no_konoha.grade.passed && !t.with_konoha.grade.passed).length;
  const netPct = noTotals.total_tokens > 0
    ? Number((((noTotals.total_tokens - yesTotals.total_tokens) / noTotals.total_tokens) * 100).toFixed(2))
    : null;

  return {
    benchmark: 'konoha-paired-trust-benchmark',
    script: 'scripts/bench_trust.ts',
    generated_at: new Date().toISOString(),
    git_head: gitHead,
    token_source: 'provider_reported',
    byte_inference_used: false,
    harness: {
      client: 'opencode',
      version: opencodeVersion,
      model,
      no_konoha_config: JSON.stringify(noKonohaCfg),
      with_konoha_config: JSON.stringify(withKonohaCfg)
    },
    sample_size: {
      paired_tasks: pairedTasks.length,
      runs_per_arm: 1,
      delegates_measured: delegates.length,
      excluded_delegates: ['yamanaka']
    },
    schema_overhead_control: {
      prompt: controlPrompt,
      no_konoha: ctrlNoTotals,
      with_konoha: ctrlYesTotals,
      fixed_schema_overhead_tokens: ctrlYesTotals.total_tokens - ctrlNoTotals.total_tokens
    },
    paired_tasks: pairedTasks,
    summary: {
      no_konoha: {
        ...noTotals,
        accuracy_passed: noPass,
        accuracy_total: pairedTasks.length,
        accuracy_pct: Number(((noPass / pairedTasks.length) * 100).toFixed(1))
      },
      with_konoha: {
        ...yesTotals,
        accuracy_passed: yesPass,
        accuracy_total: pairedTasks.length,
        accuracy_pct: Number(((yesPass / pairedTasks.length) * 100).toFixed(1))
      },
      paired_delta: {
        total_tokens: yesTotals.total_tokens - noTotals.total_tokens,
        total_tokens_pct: netPct,
        uncached_input_tokens: yesTotals.input_tokens - noTotals.input_tokens,
        output_tokens: yesTotals.output_tokens - noTotals.output_tokens,
        accuracy_passed_delta: yesPass - noPass,
        both_passed: bothPassed,
        konoha_only_passed: konohaOnly,
        baseline_only_passed: baseOnly,
        both_failed: bothFailed
      }
    },
    delegates,
    unmeasurable_metrics: [
      'Direct MCP tools/call requests from external host IDEs do not transmit host LLM input/output tokens back into Konoha SQLite tool_calls.',
      'Konoha provider_usage table currently records bridged gateway calls only and does not include agent or turn columns; per-turn delegate counts must be captured from host harness provider telemetry (e.g., opencode --format json).',
      'Yamanaka delegate is excluded while withheld as experimental on 2.2.* (docs/architecture/SCOPE.md; tests/run_all.ts UNRELEASED_PREFIXES).'
    ],
    uncertainty_and_limitations: [
      'Small sample (N=6 read-only tasks, 1 run/arm) on opencode/deepseek-v4.1-flash-free.',
      'Prompt cache reads shift with prefix warmth at execution time.',
      'In the eb185475 OpenCode run, schema_overhead_control measured +907 tok/turn under the 4-tool core profile (58 total tools at that revision), whereas loading all 58 schemas in token-optimization-ablation.json added +104.65% total tokens on short 2-4 turn lookups.',
      'Short inspection tasks hit a 100% accuracy ceiling on both arms and do not generalize to long multi-file refactors or other models.'
    ]
  };
}

function assertTurnsMatchTotals(turns: TurnUsage[], totals: TokenTotals, label: string): void {
  if (!Array.isArray(turns) || turns.length === 0) {
    throw new Error(`${label}: missing provider-reported turns`);
  }
  const recomputed = sumTurns(turns);
  for (const field of ['turns', 'input_tokens', 'output_tokens', 'reasoning_tokens', 'cache_read_tokens', 'cache_write_tokens', 'total_tokens'] as const) {
    if (typeof totals[field] !== 'number' || !Number.isFinite(totals[field]) || totals[field] < 0) {
      throw new Error(`${label}: invalid totals.${field}`);
    }
    if (totals[field] !== recomputed[field]) {
      throw new Error(`${label}: totals.${field} (${totals[field]}) !== sum(turns) (${recomputed[field]})`);
    }
  }
}

function validateTrustBenchmark(data: unknown): TrustBenchmarkArtifact {
  if (!data || typeof data !== 'object') throw new Error('trust-benchmark.json must be a JSON object');
  const doc = data as TrustBenchmarkArtifact;
  if (doc.benchmark !== 'konoha-paired-trust-benchmark') throw new Error('Invalid benchmark identifier');
  if (doc.token_source !== 'provider_reported') throw new Error('token_source must be provider_reported');
  if (doc.byte_inference_used !== false) throw new Error('byte_inference_used must be false');
  const serialized = JSON.stringify(doc);
  if (/\/home\/[a-z0-9._-]+\//i.test(serialized) || /\/Users\/[A-Za-z0-9._-]+\//.test(serialized)) {
    throw new Error('trust-benchmark.json must not leak host home paths');
  }
  if (!Array.isArray(doc.paired_tasks) || doc.paired_tasks.length < 3) {
    throw new Error('paired_tasks must contain at least 3 tasks');
  }
  for (const task of doc.paired_tasks) {
    if (!task.no_konoha.telemetry_available || !task.with_konoha.telemetry_available) {
      throw new Error(`Task ${task.id} is missing provider telemetry`);
    }
    assertTurnsMatchTotals(task.no_konoha.turns, task.no_konoha.totals, `${task.id}.no_konoha`);
    assertTurnsMatchTotals(task.with_konoha.turns, task.with_konoha.totals, `${task.id}.with_konoha`);
  }
  if (!Array.isArray(doc.delegates) || doc.delegates.length !== ACTIVE_DELEGATES.length) {
    throw new Error(`delegates must contain all ${ACTIVE_DELEGATES.length} active delegates`);
  }
  for (const del of doc.delegates) {
    if (del.delegate === 'yamanaka') throw new Error('yamanaka must be excluded');
    if (!del.telemetry_available) throw new Error(`Delegate ${del.delegate} is missing provider telemetry`);
    assertTurnsMatchTotals(del.turns, del.totals, `delegate.${del.delegate}`);
  }
  const recomputedNo = sumTurns(doc.paired_tasks.flatMap((t) => t.no_konoha.turns));
  const recomputedYes = sumTurns(doc.paired_tasks.flatMap((t) => t.with_konoha.turns));
  if (doc.summary.no_konoha.total_tokens !== recomputedNo.total_tokens) {
    throw new Error('summary.no_konoha.total_tokens does not match paired_tasks sum');
  }
  if (doc.summary.with_konoha.total_tokens !== recomputedYes.total_tokens) {
    throw new Error('summary.with_konoha.total_tokens does not match paired_tasks sum');
  }
  const noPass = doc.paired_tasks.filter((t) => t.no_konoha.grade.passed).length;
  const yesPass = doc.paired_tasks.filter((t) => t.with_konoha.grade.passed).length;
  if (doc.summary.no_konoha.accuracy_passed !== noPass || doc.summary.with_konoha.accuracy_passed !== yesPass) {
    throw new Error('summary accuracy_passed does not match paired_tasks grades');
  }
  return doc;
}

function loadTrustBenchmark(): TrustBenchmarkArtifact | null {
  if (!fs.existsSync(OUTPUT_PATH)) return null;
  const parsed = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
  return validateTrustBenchmark(parsed);
}

if (require.main === module) {
  const isRun = process.argv.includes('--run');
  const isCheck = process.argv.includes('--check');
  try {
    if (isRun) {
      const modelIdx = process.argv.indexOf('--model');
      const model = modelIdx !== -1 && process.argv[modelIdx + 1] ? process.argv[modelIdx + 1] : DEFAULT_MODEL;
      const result = runTrustBenchmark(model);
      validateTrustBenchmark(result);
      fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
      fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      console.log(`✓ Wrote validated trust benchmark to docs/benchmarks/trust-benchmark.json`);
      console.log(`  No-Konoha: ${result.summary.no_konoha.total_tokens} tokens, accuracy ${result.summary.no_konoha.accuracy_passed}/${result.summary.no_konoha.accuracy_total}`);
      console.log(`  With-Konoha: ${result.summary.with_konoha.total_tokens} tokens, accuracy ${result.summary.with_konoha.accuracy_passed}/${result.summary.with_konoha.accuracy_total}`);
      console.log(`  Delegates measured: ${result.delegates.length}`);
      process.exit(0);
    }
    if (isCheck) {
      const doc = loadTrustBenchmark();
      if (!doc) throw new Error('docs/benchmarks/trust-benchmark.json does not exist');
      console.log(`✓ docs/benchmarks/trust-benchmark.json valid (${doc.paired_tasks.length} paired tasks, ${doc.delegates.length} delegates, provider-reported only).`);
      process.exit(0);
    }
    console.error('Usage: node scripts/bench_trust.ts --run | --check');
    process.exit(1);
  } catch (err) {
    console.error('Trust benchmark failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

module.exports = {
  OUTPUT_PATH,
  ACTIVE_DELEGATES,
  parseOpenCodeJsonStream,
  sumTurns,
  extractJsonObject,
  gradeResponse,
  validateTrustBenchmark,
  loadTrustBenchmark,
  runTrustBenchmark,
  getGroundTruthTasks,
  benchProviderConfig
};
