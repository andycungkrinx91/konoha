#!/usr/bin/env node
'use strict';

/**
 * tests/test_trust_benchmark.ts
 * Regression tests for the Konoha paired trust benchmark harness, committed
 * provider-reported dataset, arithmetic invariants, and docs/BENCHMARK.md sync.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const {
  ACTIVE_DELEGATES,
  parseOpenCodeJsonStream,
  sumTurns,
  extractJsonObject,
  gradeResponse,
  validateTrustBenchmark,
  loadTrustBenchmark
} = require('../scripts/bench_trust.ts');

const ROOT = path.resolve(__dirname, '..');
const BENCHMARK_DOC = path.join(ROOT, 'docs', 'BENCHMARK.md');

console.log('Running test_trust_benchmark.ts...');

// Parser and deterministic grader unit checks
const sampleStream = [
  JSON.stringify({ type: 'tool_use', part: { tool: 'konoha_read_file_range' } }),
  JSON.stringify({
    type: 'step_finish',
    part: { tokens: { input: 1000, output: 40, reasoning: 10, cache: { read: 500, write: 0 }, total: 1550 } }
  }),
  JSON.stringify({ type: 'text', part: { text: '```json\n{"version":"2.2.26"}\n```' } }),
  JSON.stringify({
    type: 'step_finish',
    part: { tokens: { input: 120, output: 15, reasoning: 0, cache: { read: 1400, write: 0 }, total: 1535 } }
  })
].join('\n');

const parsed = parseOpenCodeJsonStream(sampleStream);
assert.strictEqual(parsed.telemetryAvailable, true);
assert.strictEqual(parsed.turns.length, 2);
assert.deepStrictEqual(parsed.toolsCalled, ['konoha_read_file_range']);
const totals = sumTurns(parsed.turns);
assert.strictEqual(totals.input_tokens, 1120);
assert.strictEqual(totals.output_tokens, 55);
assert.strictEqual(totals.cache_read_tokens, 1900);
assert.strictEqual(totals.total_tokens, 3085);

assert.deepStrictEqual(extractJsonObject(parsed.text), { version: '2.2.26' });
assert.strictEqual(gradeResponse(parsed.text, { version: '2.2.26' }).passed, true);
assert.strictEqual(gradeResponse(parsed.text, { version: '0.0.0' }).passed, false);
assert.strictEqual(gradeResponse('not json', { version: '2.2.26' }).passed, false);
console.log('  ✓ Stream parser, turn summation, and deterministic grader verified.');

// Committed trust benchmark artifact validation
const doc = loadTrustBenchmark();
assert.ok(doc, 'docs/benchmarks/trust-benchmark.json must exist and validate');
assert.strictEqual(doc.token_source, 'provider_reported');
assert.strictEqual(doc.byte_inference_used, false);
assert.strictEqual(doc.paired_tasks.length, doc.sample_size.paired_tasks);
assert.strictEqual(doc.delegates.length, ACTIVE_DELEGATES.length);
assert.ok(doc.delegates.every((d: { delegate: string }) => d.delegate !== 'yamanaka'));
assert.ok(Array.isArray(doc.unmeasurable_metrics) && doc.unmeasurable_metrics.length >= 2);
assert.ok(Array.isArray(doc.uncertainty_and_limitations) && doc.uncertainty_and_limitations.length >= 3);
console.log(`  ✓ Committed trust-benchmark.json valid (${doc.paired_tasks.length} paired tasks, ${doc.delegates.length} delegates).`);

// CLI --check contract
const cliRes = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'bench_trust.ts'), '--check'], {
  cwd: ROOT,
  encoding: 'utf8'
});
assert.strictEqual(cliRes.status, 0, `bench_trust --check failed: ${cliRes.stderr || cliRes.stdout}`);
console.log('  ✓ scripts/bench_trust.ts --check exits with code 0.');

// Induced failure checks: byte-inferred or tampered totals must fail validation
const badByteInference = JSON.parse(JSON.stringify(doc));
badByteInference.byte_inference_used = true;
assert.throws(() => validateTrustBenchmark(badByteInference), /byte_inference_used/);

const badTotals = JSON.parse(JSON.stringify(doc));
badTotals.paired_tasks[0].no_konoha.totals.total_tokens += 1;
assert.throws(() => validateTrustBenchmark(badTotals), /!== sum\(turns\)/);

const badPathLeak = JSON.parse(JSON.stringify(doc));
badPathLeak.uncertainty_and_limitations.push('/home/alice/secret');
assert.throws(() => validateTrustBenchmark(badPathLeak), /host home paths/);
console.log('  ✓ Induced failure checks reject byte inference, tampered totals, and host paths.');

// docs/BENCHMARK.md synchronization check
const md = fs.readFileSync(BENCHMARK_DOC, 'utf8');
assert.ok(md.includes('Paired Trust Benchmark'), 'docs/BENCHMARK.md must include Paired Trust Benchmark section');
assert.ok(md.includes('docs/benchmarks/trust-benchmark.json'), 'docs/BENCHMARK.md must reference trust-benchmark.json');
assert.ok(md.includes(String(doc.summary.no_konoha.total_tokens)), 'docs/BENCHMARK.md must render no-Konoha total tokens');
assert.ok(md.includes(String(doc.summary.with_konoha.total_tokens)), 'docs/BENCHMARK.md must render with-Konoha total tokens');
for (const delegate of ACTIVE_DELEGATES) {
  assert.ok(md.includes(`\`${delegate}\``), `docs/BENCHMARK.md must list delegate ${delegate}`);
}
console.log('  ✓ docs/BENCHMARK.md synchronized with trust-benchmark.json.');

// SWE-bench Antigravity (`agy`) harness checks (bench_swebench*.ts)
const sweBench = require('../scripts/bench_swebench.ts');
const sweLib = require('../scripts/bench_swebench_lib.ts');
const sweDocker = require('../scripts/bench_swebench_docker.ts');
const sweEnv = require('../scripts/bench_swebench_env.ts');
const sweAnalyze = require('../scripts/bench_swebench_analyze.ts');

const syntheticAgyStream = [
  JSON.stringify({
    event: 'init',
    conversation_id: 'conv_test_1',
    init: { permission_mode: 'always-proceed', tools: ['call_mcp_tool', 'edit_file'] }
  }),
  JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 1,
      state: 'DONE',
      step_type: 'agent_response',
      duration_seconds: 1.5,
      usage: { input_tokens: 1000, output_tokens: 50, thinking_tokens: 10, cache_read_tokens: 200, total_tokens: 1050 }
    }
  }),
  JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 2,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'call_mcp_tool',
      duration_seconds: 0.4,
      tool_info: { parameters: { ServerName: 'konoha', ToolName: 'read_file_range' } }
    }
  }),
  JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 3,
      state: 'DONE',
      step_type: 'agent_response',
      duration_seconds: 1.2,
      usage: { input_tokens: 500, output_tokens: 25, thinking_tokens: 5, cache_read_tokens: 800, total_tokens: 525 }
    }
  }),
  JSON.stringify({
    event: 'result',
    result: {
      conversation_id: 'conv_test_1',
      status: 'SUCCESS',
      response: 'Fixed issue.',
      duration_seconds: 3.1,
      num_turns: 1,
      usage: { input_tokens: 1500, output_tokens: 75, thinking_tokens: 15, cache_read_tokens: 1000, total_tokens: 1575 }
    }
  })
].join('\n');

const agyParsed = sweLib.parseAgyStreamJson(syntheticAgyStream);
assert.strictEqual(agyParsed.result_status, 'SUCCESS');
assert.strictEqual(agyParsed.permission_mode, 'always-proceed');
assert.strictEqual(agyParsed.turns.length, 2);
assert.strictEqual(agyParsed.tool_calls.length, 1);
assert.strictEqual(agyParsed.tool_calls[0].mcp_server, 'konoha');
assert.strictEqual(agyParsed.tool_calls[0].mcp_tool, 'read_file_range');
assert.strictEqual(
  sweLib.usageEquals(agyParsed.usage, sweLib.sumTurnsUsage(agyParsed.turns)),
  true,
  'agy result usage must equal sum of agent_response step turns'
);

const syntheticPool: Array<Record<string, unknown>> = [
  { instance_id: 'django__django-11885', repo: 'django/django', difficulty: '15 min - 1 hour' },
  { instance_id: 'sphinx-doc__sphinx-7590', repo: 'sphinx-doc/sphinx', difficulty: '1-4 hours' }
];
const syntheticRepos = [
  'astropy/astropy', 'django/django', 'matplotlib/matplotlib', 'mwaskom/seaborn',
  'pallets/flask', 'psf/requests', 'pydata/xarray', 'pylint-dev/pylint',
  'pytest-dev/pytest', 'scikit-learn/scikit-learn', 'sphinx-doc/sphinx', 'sympy/sympy'
];
for (const repo of syntheticRepos) {
  const count = repo === 'django/django' ? 200 : repo === 'sympy/sympy' ? 60 : repo === 'pallets/flask' ? 1 : 20;
  for (let i = count; i >= 1; i -= 1) {
    const id = `${repo.replace('/', '__')}-${String(i).padStart(4, '0')}`;
    const diff = repo === 'pallets/flask' ? '<15 min fix' : (i % 10 === 0 ? '1-4 hours' : i % 3 === 0 ? '<15 min fix' : '15 min - 1 hour');
    syntheticPool.push({
      instance_id: id, repo, difficulty: diff, base_commit: 'abc123', problem_statement: 'Fix bug',
      patch: '', test_patch: '', version: '1.0', image: `swebench/sweb.eval.x86_64.${id}:latest`,
      eval_type: 'pass_and_fail', log_parser: 'parse_log_pytest', eval_script: 'pytest'
    });
  }
}
const subset = sweLib.selectDeterministicSubset(syntheticPool, 50);
assert.strictEqual(subset.excluded_count, 2, 'Dev-set exclusions must filter excluded IDs before quota allocation');
assert.strictEqual(subset.selected.length, 50, 'Default 50-task subset must select exact 50 tasks');
assert.strictEqual(subset.harder_count, 35, '70% difficulty weighting must select 35 harder tasks across 50');
assert.strictEqual(Object.keys(subset.selected_by_repo).length, 12);
assert.ok(Object.values(subset.selected_by_repo).every((ids: unknown) => Array.isArray(ids) && ids.length >= 1), 'Every repo must get min-1 quota');
assert.strictEqual(subset.selected.some((t: { instance_id: string }) => t.instance_id === 'django__django-11885' || t.instance_id === 'sphinx-doc__sphinx-7590'), false);
const smoke10 = sweEnv.pickSmokeSubset(subset.selected);
const ablate20 = sweEnv.pickAblationSubset(subset.selected);
assert.strictEqual(smoke10.length, 10);
assert.strictEqual(ablate20.length, 20);
assert.strictEqual(smoke10.filter((t: unknown) => ablate20.includes(t)).length, 0, 'smoke10 and ablation20 slices must not overlap');

const telOut = sweEnv.extractArmTelemetryDetails([
  JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { parameters: {}, output: 'ok' } } }),
  JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'konoha', ToolName: 'code_symbol' }, output: JSON.stringify({ name: 'X', index_incomplete: true, impact_summary: { total_refs: 2 } }) } } })
].join('\n'), path.join(ROOT, 'nonexistent-tel.db'), Date.now());
assert.strictEqual(telOut.raw_read_file_calls, 1);
assert.strictEqual(telOut.index_incomplete_calls, 1);
assert.strictEqual(telOut.impact_summary_calls, 1);

const makeSyntheticArm = (arm: 'no_konoha' | 'with_konoha', resolved: boolean) => ({
  arm, instance_id: 'django__django-0001', repo: 'django/django', exit_code: 0, attempts: 1, status: 'SUCCESS',
  telemetry_available: true, duration_seconds: 2.5, num_turns: 1, step_count: agyParsed.turns.length,
  turns: JSON.parse(JSON.stringify(agyParsed.turns)), usage: { ...agyParsed.usage }, usage_matches_step_sum: true,
  nominal_cost_usd: sweLib.computeNominalCostUsd(agyParsed.usage), permission_mode: 'always-proceed', init_tools_count: 2,
  konoha_mcp_booted: arm === 'with_konoha', konoha_db_bytes: arm === 'with_konoha' ? 4096 : 0,
  tools_called: arm === 'with_konoha' ? ['call_mcp_tool:konoha/read_file_range'] : ['edit_file'],
  konoha_tools_called: arm === 'with_konoha' ? ['read_file_range'] : [],
  patch_non_empty: true, patch_valid: true, patch_bytes: 100, patch_lines: 5, error: null,
  grade: {
    status: resolved ? 'resolved' : 'unresolved', resolved,
    fail_to_pass_passed: resolved ? 1 : 0, fail_to_pass_total: 1, pass_to_pass_passed: 10, pass_to_pass_total: 10, reason: null
  }
});

const syntheticArtifact = sweBench.buildArtifact({
  cliVersion: '1.5.25',
  gitHead: 'deadbeef',
  dockerWorkers: 4,
  selection: subset,
  paired: [
    {
      instance_id: 'django__django-0001',
      repo: 'django/django',
      base_commit: 'abc123',
      difficulty: '<15 min fix',
      no_konoha: makeSyntheticArm('no_konoha', false),
      with_konoha: makeSyntheticArm('with_konoha', true),
      delta: { resolved_delta: 1, total_tokens_delta: 0, total_tokens_pct: 0, input_tokens_delta: 0, output_tokens_delta: 0, cost_usd_delta: 0 }
    }
  ]
});
sweBench.validateArtifact(syntheticArtifact);

const badSweTotals = JSON.parse(JSON.stringify(syntheticArtifact));
badSweTotals.instances[0].no_konoha.usage.total_tokens += 1;
assert.throws(() => sweBench.validateArtifact(badSweTotals), /!= sum\(turns\)/);

const badSweByteInf = JSON.parse(JSON.stringify(syntheticArtifact));
badSweByteInf.byte_inference_used = true;
assert.throws(() => sweBench.validateArtifact(badSweByteInf), /byte_inference_used/);

const badSweHostLeak = JSON.parse(JSON.stringify(syntheticArtifact));
badSweHostLeak.instances[0].with_konoha.error = '/home/alice/secret/path';
assert.throws(() => sweBench.validateArtifact(badSweHostLeak), /leaked host/);

assert.strictEqual(sweAnalyze.exactMcNemarTest(7, 0).significant_p05, true, '7 vs 0 discordant pairs must reach p < 0.05');
assert.strictEqual(sweAnalyze.exactMcNemarTest(4, 1).interpretation, 'not distinguishable from noise');
const bootEq = sweAnalyze.pairedBootstrapDiffCi(Array.from({ length: 50 }, (_, i) => ({ noResolved: i < 40, withResolved: i < 40 })), 1000, 7);
assert.strictEqual(bootEq.non_inferior_at_margin, true);
assert.ok(sweAnalyze.wilcoxonSignedRank([[100, 60], [120, 70], [90, 50], [110, 65], [130, 80], [95, 55], [105, 62]]).p_value < 0.05);
const analyzed50 = sweAnalyze.analyzeArtifact(syntheticArtifact);
assert.strictEqual(analyzed50.grouped_repos.Django.total, 1);
const missingV2Cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'bench_swebench_analyze.ts'), '--artifact', path.join(ROOT, 'docs', 'benchmarks', 'trust-benchmark.json'), '--v2', path.join(ROOT, 'nonexistent-v2.json')], { cwd: ROOT, encoding: 'utf8' });
assert.strictEqual(missingV2Cli.status, 1, 'Explicit missing --v2 artifact must fail non-zero');
assert.ok((missingV2Cli.stderr || '').includes('Missing v2 SWE-bench artifact'));

const badSweId = JSON.parse(JSON.stringify(syntheticArtifact));
badSweId.benchmark = 'konoha-swebench-invalid';
assert.throws(() => sweBench.validateArtifact(badSweId), /Invalid benchmark identifier/);

const badSweSandboxMode = JSON.parse(JSON.stringify(syntheticArtifact));
badSweSandboxMode.sandbox_mode = 'invalid_mode';
assert.throws(() => sweBench.validateArtifact(badSweSandboxMode), /sandbox_mode/);

const cleanupNoImg = sweDocker.selectSwebenchCleanupTargets(
  ['sweb.eval.django__django-0001.run1', 'sweb.eval.django__django-0001.other', 'wacalls', 'portofolio-git-1'],
  'run1',
  ['swebench/sweb.eval.x86_64.django_1776_django-0001:latest', 'wacalls:latest', 'git-gmail:latest'],
  false
);
assert.deepStrictEqual(cleanupNoImg.containers, ['sweb.eval.django__django-0001.run1']);
assert.deepStrictEqual(cleanupNoImg.images, []);

const cleanupWithImg = sweDocker.selectSwebenchCleanupTargets(
  ['sweb.eval.django__django-0001.run1', 'wacalls'],
  'run1',
  ['swebench/sweb.eval.x86_64.django_1776_django-0001:latest', 'swebench/sweb.eval.x86_64.django_1776_django-0001:latest', 'wacalls:latest'],
  true
);
assert.deepStrictEqual(cleanupWithImg.containers, ['sweb.eval.django__django-0001.run1']);
assert.deepStrictEqual(cleanupWithImg.images, ['swebench/sweb.eval.x86_64.django_1776_django-0001:latest']);

assert.strictEqual(sweDocker.DOCKER_EVAL_TIMEOUT_MS, 5_400_000, 'Docker eval timeout must allow 90 min for image pulls');
const timeoutReason = sweDocker.formatMissingReportReason({ status: null, signal: 'SIGTERM', error: new Error('spawnSync python ETIMEDOUT') });
assert.ok(timeoutReason.includes('SIGTERM') && timeoutReason.includes('ETIMEDOUT') && !timeoutReason.includes('eval exit 1'));
assert.strictEqual(sweDocker.formatMissingReportReason({ status: 1, signal: null, error: null }), 'missing report.json (eval exit 1)');
const parsedGrade = sweDocker.parseDockerReportEntry({
  resolved: false,
  patch_successfully_applied: false,
  tests_status: { FAIL_TO_PASS: { success: [], failure: ['t1'] }, PASS_TO_PASS: { success: ['p1', 'p2'], failure: [] } }
});
assert.strictEqual(parsedGrade.status, 'unresolved');
assert.strictEqual(parsedGrade.fail_to_pass_total, 1);
assert.strictEqual(parsedGrade.pass_to_pass_passed, 2);
assert.strictEqual(parsedGrade.reason, 'patch failed to apply');

// Security: strict base env allowlist, pinned PATH, bwrap sandbox wrapper & zero hardcoded user paths
const savedSecEnv: Record<string, string | undefined> = {
  PATH: process.env.PATH, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK, ANTIGRAVITY_CSRF_TOKEN: process.env.ANTIGRAVITY_CSRF_TOKEN,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY, AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
  DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  DISPLAY: process.env.DISPLAY, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY
};
process.env.PATH = `/tmp/untrusted-bin:${process.env.PATH || ''}`;
process.env.SSH_AUTH_SOCK = '/tmp/fake-ssh.sock';
process.env.ANTIGRAVITY_CSRF_TOKEN = 'fake-csrf-tok';
process.env.OPENAI_API_KEY = 'sk-fake-openai';
process.env.AWS_SECRET_ACCESS_KEY = 'aws-fake-secret';
process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/run/user/1000/bus';
process.env.XDG_RUNTIME_DIR = '/run/user/1000';
process.env.DISPLAY = ':99';
process.env.WAYLAND_DISPLAY = 'wayland-99';
let cleanedEnv: Record<string, string> = {};
try {
  const isoHome = '/tmp/konoha-clean-env-home';
  cleanedEnv = sweLib.buildCleanBaseEnv(isoHome);
  assert.strictEqual(cleanedEnv.HOME, isoHome);
  assert.strictEqual(cleanedEnv.PATH, sweLib.buildPinnedPath());
  assert.strictEqual(cleanedEnv.PATH.includes('/usr/local/bin'), false, 'buildPinnedPath must exclude /usr/local/bin');
  assert.strictEqual(sweDocker.buildPinnedPath('/usr/local/bin/node').split(path.delimiter).includes('/usr/local/bin'), false, 'buildPinnedPath must exclude /usr/local/bin even when node lives there');
  assert.strictEqual(sweDocker.buildPinnedPath('/opt/hostedtoolcache/node/24.22.2/x64/bin/node').split(path.delimiter).includes('/opt/hostedtoolcache/node/24.22.2/x64/bin'), true, 'buildPinnedPath must keep non-/usr/local node dirs');
  assert.strictEqual(cleanedEnv.PATH.includes('/tmp/untrusted-bin'), false, 'buildCleanBaseEnv must strip untrusted PATH entries');
  for (const forbidden of [
    'SSH_AUTH_SOCK', 'ANTIGRAVITY_CSRF_TOKEN', 'OPENAI_API_KEY', 'AWS_SECRET_ACCESS_KEY',
    'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY'
  ]) {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(cleanedEnv, forbidden), false, `buildCleanBaseEnv must exclude ${forbidden}`);
  }
} finally {
  for (const [k, v] of Object.entries(savedSecEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
const promptTmpRoot = fs.mkdtempSync(path.join(ROOT, '.konoha-swebench-prompt-test-'));
try {
  const isoHomePrompt = path.join(promptTmpRoot, 'home');
  const isoWorkPrompt = path.join(promptTmpRoot, 'work');
  fs.mkdirSync(isoWorkPrompt, { recursive: true });
  const konohaBenchEnv = sweLib.buildKonohaEnv(isoHomePrompt);
  assert.strictEqual(konohaBenchEnv.KONOHA_MCP_PROFILE, 'code', 'SWE-bench Konoha env must select code MCP profile');
  sweLib.setupIsolatedHome('with_konoha', isoHomePrompt, isoWorkPrompt);

  const gemMd = fs.readFileSync(path.join(isoHomePrompt, '.gemini', 'GEMINI.md'), 'utf8');
  const cfgGemMd = fs.readFileSync(path.join(isoHomePrompt, '.gemini', 'config', 'GEMINI.md'), 'utf8');
  assert.strictEqual(gemMd, cfgGemMd, 'Both GEMINI.md files must match');
  assert.strictEqual(/read schemas in/i.test(gemMd), false, 'GEMINI.md must not instruct reading raw schema JSON directories');
  for (const sig of [
    'code_symbol{name,root?}', 'code_impact{name,root?}', 'code_search{query,root?,limit?}',
    'code_related{file?,symbol?,root?}', 'get_file_structure{dir?}', 'find_files_clean{dir,pattern?}',
    'read_file_head{path,max_lines?}', 'read_file_range{path,start_line,end_line}',
    'token_efficient_grep{pattern,dir,glob?}', 'ENV=VAL rtk cmd'
  ]) {
    assert.ok(gemMd.includes(sig), `GEMINI.md missing compact signature/hint: ${sig}`);
  }

  const agySettings = JSON.parse(fs.readFileSync(path.join(isoHomePrompt, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
  const agyApproved = new Set<string>(agySettings?.tools?.autoApprove || agySettings?.autoApprove || []);
  const mcpCfg = JSON.parse(fs.readFileSync(path.join(isoHomePrompt, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8'));
  const mcpApproved = new Set<string>(mcpCfg?.mcpServers?.konoha?.autoApprove || []);
  for (const toolName of [
    'read_file_range', 'token_efficient_grep', 'sannin', 'report_from_agent',
    'code_symbol', 'code_impact', 'code_search', 'code_related',
    'get_file_structure', 'find_files_clean', 'read_file_head'
  ]) {
    assert.ok(mcpApproved.has(toolName), `mcp_config.json autoApprove missing code profile tool: ${toolName}`);
    assert.ok(agyApproved.has(`mcp(konoha/${toolName})`), `settings.json autoApprove missing mcp(konoha/${toolName})`);
    assert.ok(agyApproved.has(`konoha/${toolName}`), `settings.json autoApprove missing konoha/${toolName}`);
  }

  const sampleTask = { repo: 'django/django', instance_id: 'django__django-10000', problem_statement: 'Fix QuerySet filtering bug.' };
  const promptNo = sweLib.buildPrompt(sampleTask, 'no_konoha');
  const promptYes = sweLib.buildPrompt(sampleTask, 'with_konoha');
  for (const symmetricToken of ['find /', 'python3 -c "import', 'pytest', 'py_compile', 'git diff']) {
    assert.ok(promptNo.includes(symmetricToken), `no_konoha prompt missing symmetric hygiene guidance: ${symmetricToken}`);
    assert.ok(promptYes.includes(symmetricToken), `with_konoha prompt missing symmetric hygiene guidance: ${symmetricToken}`);
  }
  assert.strictEqual(/read schemas in/i.test(promptYes), false, 'with_konoha prompt must not tell agent to read raw schema dirs');
  assert.strictEqual(promptNo.includes('Konoha MCP'), false, 'no_konoha prompt must stay clean of Konoha MCP directives');
  assert.ok(gemMd.includes('impact_summary') && gemMd.includes('get_id') && gemMd.includes('code_related') && gemMd.includes('+-80'), 'GEMINI.md must include impact_summary, code_related, enclosing context, and sibling hint');
  assert.ok(promptYes.includes('code_symbol{name,root?}') && promptYes.includes('ENV=VAL rtk cmd') && promptYes.includes('impact_summary') && promptYes.includes('full affected test module'), 'with_konoha prompt must include inline schemas, caller/sibling/module-test hints, and rtk ordering');

  const fakeSitePkg = path.join(promptTmpRoot, 'site-packages');
  fs.mkdirSync(fakeSitePkg, { recursive: true });
  fs.writeFileSync(path.join(fakeSitePkg, 'django.egg-link'), '/testbed\n.\n', 'utf8');
  fs.writeFileSync(path.join(fakeSitePkg, 'easy-install.pth'), '/testbed\n/usr/lib/third_party\n', 'utf8');
  fs.writeFileSync(path.join(fakeSitePkg, '__editable__.pkg_1_0.pth'), 'import __editable___pkg_finder; __editable___pkg_finder.install()\n', 'utf8');
  fs.writeFileSync(path.join(fakeSitePkg, '__editable___pkg_finder.py'), "MAPPING = {'pkg': '/testbed/pkg'}\n", 'utf8');
  const stripStats = sweEnv.stripTestbedLinksInSitePackages(fakeSitePkg);
  assert.strictEqual(stripStats.removedEggLinks, 1);
  assert.strictEqual(stripStats.removedEditableFinders, 1);
  assert.strictEqual(fs.existsSync(path.join(fakeSitePkg, 'django.egg-link')), false);
  assert.strictEqual(fs.existsSync(path.join(fakeSitePkg, '__editable__.pkg_1_0.pth')), false);
  assert.strictEqual(fs.readFileSync(path.join(fakeSitePkg, 'easy-install.pth'), 'utf8'), '/usr/lib/third_party\n');

  const tbBwrap = sweDocker.buildBwrapAgyArgs({
    platform: 'linux', homeDir: '/var/lib/test-user', uid: 1000, bwrapBin: '/usr/bin/bwrap', agyBin: '/var/lib/test-user/.local/bin/agy',
    rtkBin: null, proxyBusSocketPath: '/tmp/b.sock', netProxySocketPath: '/tmp/n.sock',
    isolatedHome: '/tmp/h', workDir: '/tmp/w', testbedEnvDir: '/tmp/tb-env', pythonPath: '/tmp/w', agyArgs: ['-p', 'OK'],
    etcPaths: ['/etc/passwd'], pathExistsFn: (p: string) => ['/etc/passwd', '/tmp/b.sock', '/tmp/n.sock', '/tmp/tb-env'].includes(p)
  }).args.join(' ');
  assert.ok(tbBwrap.includes('/usr/bin/python3 -c'), 'bwrap bridge must invoke /usr/bin/python3 explicitly');
  assert.ok(tbBwrap.includes('--dir /opt/miniconda3 --dir /opt/miniconda3/envs --ro-bind /tmp/tb-env /opt/miniconda3/envs/testbed'));
  assert.ok(tbBwrap.includes('--setenv CONDA_PREFIX /opt/miniconda3/envs/testbed') && tbBwrap.includes('--setenv PYTHONPATH /tmp/w'));
  assert.ok(tbBwrap.includes('--setenv PATH /opt/miniconda3/envs/testbed/bin:'), 'testbed bin must prepend PATH');
} finally {
  tryRmSyncWithRetry(promptTmpRoot, { label: 'swebench_prompt_test' });
}
const extraBindDir = path.join(ROOT, 'docs');
for (const nonLinux of ['darwin', 'win32'] as const) {
  assert.throws(
    () => sweDocker.buildBwrapAgyArgs({
      platform: nonLinux, homeDir: '/home/test-user', uid: 1000, agyBin: '/usr/bin/true',
      proxyBusSocketPath: ROOT, netProxySocketPath: ROOT, isolatedHome: '/tmp/konoha-iso-home',
      workDir: '/tmp/konoha-work', agyArgs: []
    }),
    /requires Linux bwrap/
  );
}
for (const [label, patchOpts, rx] of [
  ['bus', { proxyBusSocketPath: '/nonexistent/konoha-missing.bus', netProxySocketPath: ROOT }, /proxyBusSocketPath/],
  ['net', { proxyBusSocketPath: ROOT, netProxySocketPath: '/nonexistent/konoha-missing-net.sock' }, /netProxySocketPath/],
  ['host', { proxyBusSocketPath: '/run/user/1000/bus', netProxySocketPath: ROOT }, /proxyBusSocketPath|host/]
] as Array<[string, Record<string, unknown>, RegExp]>) {
  assert.throws(
    () => sweDocker.buildBwrapAgyArgs({
      platform: 'linux', homeDir: '/home/test-user', uid: 1000, bwrapBin: '/usr/bin/bwrap', agyBin: '/usr/bin/true',
      isolatedHome: '/tmp/konoha-iso-home', workDir: '/tmp/konoha-work', agyArgs: [], ...patchOpts
    }),
    rx,
    `Invalid ${label} socket must fail closed`
  );
}
const bwrapProbe = sweDocker.buildBwrapAgyArgs({
  platform: 'linux',
  homeDir: '/var/lib/test-user',
  uid: 1000,
  bwrapBin: '/usr/bin/bwrap',
  agyBin: '/var/lib/test-user/.local/bin/agy',
  rtkBin: null,
  nodeExecPath: '/var/lib/test-user/.nvm/node/bin/node',
  extraRoBinds: [extraBindDir, '/nonexistent/konoha-missing-robind'],
  proxyBusSocketPath: ROOT,
  netProxySocketPath: ROOT,
  isolatedHome: '/tmp/konoha-iso-home',
  workDir: '/tmp/konoha-work',
  agyArgs: ['-p', 'Reply OK'],
  ...(process.platform !== 'linux'
    ? { pathExistsFn: (p: string) => p === '/etc/passwd' || p === '/etc/ssl' || fs.existsSync(p) }
    : {})
});
assert.strictEqual(bwrapProbe.command, '/usr/bin/bwrap');
const bwrapJoined = bwrapProbe.args.join(' ');
for (const expectedFlag of [
  '--unshare-pid', '--unshare-net', '--unshare-ipc',
  '--ro-bind /usr /usr', '--tmpfs /usr/local', '--symlink usr/bin /bin', '--symlink usr/lib /lib',
  '--symlink usr/lib64 /lib64', '--symlink usr/sbin /sbin', '--dir /etc',
  '--ro-bind /etc/passwd /etc/passwd', '--ro-bind /etc/ssl /etc/ssl',
  '--tmpfs /var', '--tmpfs /home', '--tmpfs /opt', '--tmpfs /mnt', '--tmpfs /media', '--tmpfs /srv',
  '--tmpfs /var/lib/test-user', '--tmpfs /run',
  `--ro-bind ${ROOT} /run/user/1000/bus`, `--ro-bind ${ROOT} /run/konoha/net.sock`,
  '--setenv DBUS_SESSION_BUS_ADDRESS unix:path=/run/user/1000/bus',
  '--setenv HTTPS_PROXY http://127.0.0.1:18080',
  `--ro-bind ${extraBindDir} ${extraBindDir}`,
  '--bind /tmp/konoha-work /tmp/konoha-work', '--bind /tmp/konoha-iso-home /tmp/konoha-iso-home', '--chdir /tmp/konoha-work'
]) {
  assert.ok(bwrapJoined.includes(expectedFlag), `buildBwrapAgyArgs missing ${expectedFlag}: ${bwrapJoined}`);
}
assert.ok(!bwrapJoined.includes('--ro-bind / /'), 'must use minimal allowlisted rootfs instead of --ro-bind / /');
assert.ok(!bwrapJoined.includes('--ro-bind /etc /etc'), 'must not bind full /etc directory');
assert.ok(!bwrapJoined.includes('/etc/service_key'), 'must never bind /etc/service_key');
assert.ok(!bwrapJoined.includes('--ro-bind /run/user/1000/bus /run/user/1000/bus'), 'must never bind host session bus');
assert.ok(!bwrapJoined.includes('/nonexistent/konoha-missing-robind'), 'nonexistent extraRoBinds path must be skipped');
assert.ok(!bwrapJoined.includes('socat') && bwrapJoined.includes('python3 -c') && bwrapJoined.includes('AF_UNIX'), 'bwrap proxy bridge must use python3 stdlib without socat');

const simBwrap = sweDocker.buildBwrapAgyArgs({
  platform: 'linux',
  homeDir: '/var/lib/test-user',
  uid: 1000,
  bwrapBin: '/usr/bin/bwrap',
  agyBin: '/var/lib/test-user/.local/bin/agy',
  rtkBin: null,
  nodeExecPath: '/var/lib/test-user/.nvm/node/bin/node',
  proxyBusSocketPath: '/tmp/sim-bus.sock',
  netProxySocketPath: '/tmp/sim-net.sock',
  isolatedHome: '/tmp/konoha-iso-home',
  workDir: '/tmp/konoha-work',
  agyArgs: ['-p', 'OK'],
  etcPaths: ['/etc/passwd', '/etc/ssl', '/etc/service_key'],
  pathExistsFn: (p: string) => ['/etc/passwd', '/etc/ssl', '/etc/service_key', '/tmp/sim-bus.sock', '/tmp/sim-net.sock'].includes(p)
});
const simJoined = simBwrap.args.join(' ');
assert.ok(simJoined.includes('--ro-bind /etc/passwd /etc/passwd') && simJoined.includes('--ro-bind /etc/ssl /etc/ssl'), 'Simulated Linux /etc allowlist must bind /etc/passwd and /etc/ssl');
assert.ok(!simJoined.includes('/etc/service_key'), 'etcPaths override must still reject non-allowlisted /etc/service_key');
assert.strictEqual(/[A-Za-z]:\\/.test(simJoined), false, 'Linux container paths must never receive Win32 drive prefixes');

for (const fname of ['bench_swebench.ts', 'bench_swebench_lib.ts', 'bench_swebench_docker.ts', 'bench_swebench_env.ts', 'bench_swebench_analyze.ts']) {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', fname), 'utf8');
  assert.strictEqual(/(['"`])\/(?:home|Users)\/[A-Za-z0-9._-]+/.test(src), false, `${fname} must not hardcode /home/ or /Users/ paths`);
}
const errCleanup = sweDocker.cleanupSwebenchDockerResources('nonexistent_run_id_xyz', ['swebench/sweb.eval.x86_64.nonexistent:latest'], true);
assert.ok(
  Array.isArray(errCleanup.cleanup_errors)
    && errCleanup.cleanup_errors.length >= 1
    && errCleanup.cleanup_errors.some((e: string) => e.includes('docker image inspect')),
  `missing image inspect must surface in cleanup_errors: ${JSON.stringify(errCleanup.cleanup_errors)}`
);

if (fs.existsSync(sweBench.ARTIFACT_PATH)) {
  const sweCliRes = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'bench_swebench.ts'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  assert.strictEqual(sweCliRes.status, 0, `bench_swebench --check failed: ${sweCliRes.stderr || sweCliRes.stdout}`);
}

function collectAllowedRootSegs(bounds: readonly string[], prefix: '/home' | '/opt'): string[] {
  const segs = new Set<string>();
  const rx = prefix === '/home' ? /^\/home\/([^/]+)/ : /^\/opt\/([^/]+)/;
  for (const bound of bounds) {
    if (!bound) continue;
    const isPosix = bound.startsWith('/');
    let resolved = isPosix ? path.posix.normalize(bound) : path.resolve(bound);
    try {
      if ((!isPosix || process.platform !== 'win32') && fs.existsSync(resolved)) resolved = fs.realpathSync(resolved);
    } catch (err) { if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw err; }
    const match = resolved.replace(/\\/g, '/').match(rx);
    if (match) segs.add(match[1]);
  }
  return [...segs];
}

function findUnexpectedDirEntries(entries: readonly string[], allowed: readonly string[]): string[] {
  const allow = new Set(allowed);
  return entries.filter((entry) => !allow.has(entry));
}

assert.deepStrictEqual(
  collectAllowedRootSegs(['/home/runner/work', '/opt/hostedtoolcache/node/24.22.2/bin/node'], '/opt'),
  ['hostedtoolcache'],
  'Hosted runner node under /opt/hostedtoolcache must allow only hostedtoolcache in /opt'
);
assert.deepStrictEqual(
  collectAllowedRootSegs([ROOT, '/usr/bin/node'], '/opt'),
  [],
  'Non-/opt bounds must allow zero /opt entries'
);
assert.deepStrictEqual(findUnexpectedDirEntries(['hostedtoolcache'], ['hostedtoolcache']), []);
assert.deepStrictEqual(findUnexpectedDirEntries(['hostedtoolcache', 'unknown-opt-tool'], ['hostedtoolcache']), ['unknown-opt-tool']);

async function runLiveBwrapIsolationCheck(): Promise<void> {
  if (process.platform !== 'linux' || !fs.existsSync('/usr/bin/bwrap') || typeof process.getuid !== 'function') {
    return;
  }
  const uid = process.getuid();
  const net = require('net');
  const hostServer = net.createServer();
  await new Promise<void>((resolve, reject) => {
    hostServer.once('error', reject);
    hostServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = hostServer.address();
  const hostPort = typeof addr === 'object' && addr ? addr.port : 0;
  assert.ok(hostPort > 0, 'Host probe TCP server must bind ephemeral port');
  const effectRoot = fs.mkdtempSync(path.join(ROOT, '.konoha-bwrap-test-'));
  const isoHomeEffect = path.join(effectRoot, 'home');
  const workDirEffect = path.join(effectRoot, 'work');
  fs.mkdirSync(isoHomeEffect, { recursive: true });
  fs.mkdirSync(workDirEffect, { recursive: true });
  const envHome = require('os').homedir();
  const realHome = (() => {
    try { return require('os').userInfo().homedir || envHome; } catch { return envHome; }
  })();
  const effectBounds = [ROOT, isoHomeEffect, workDirEffect, process.execPath];
  const allowedHomeSegs = collectAllowedRootSegs(effectBounds, '/home');
  const allowedOptSegs = collectAllowedRootSegs(effectBounds, '/opt');
  const proxy = sweDocker.startSwebenchSandboxProxies({ uid });
  try {
    const childScript = `
      const fs = require('fs');
      const path = require('path');
      const { spawnSync } = require('child_process');
      const allowedHome = new Set(${JSON.stringify(allowedHomeSegs)});
      const homeEntries = fs.readdirSync('/home');
      if (homeEntries.some((n) => !allowedHome.has(n))) throw new Error('Sibling /home leaked: ' + homeEntries.join(','));
      const allowedOpt = new Set(${JSON.stringify(allowedOptSegs)});
      const unexpectedOpt = fs.readdirSync('/opt').filter((n) => !allowedOpt.has(n));
      if (unexpectedOpt.length !== 0) throw new Error('Unexpected /opt entries inside bwrap: ' + unexpectedOpt.join(','));
      for (const hRoot of ${JSON.stringify([...new Set([envHome, realHome])])}) {
        if (fs.existsSync(path.join(hRoot, '.ssh'))) throw new Error('~/.ssh visible inside bwrap');
        if (fs.existsSync(path.join(hRoot, '.konoha'))) throw new Error('host ~/.konoha visible inside bwrap');
      }
      if (fs.existsSync('/run/docker.sock')) throw new Error('/run/docker.sock visible inside bwrap');
      if (fs.existsSync('/tmp/.X11-unix')) throw new Error('/tmp/.X11-unix visible inside bwrap');
      if (fs.existsSync('/var/snap/lxd') || fs.existsSync('/var/snap')) throw new Error('/var/snap visible inside bwrap');
      for (const hiddenEtc of ['/etc/service_key', '/etc/machine-id', '/etc/hostname', '/etc/docker']) {
        if (fs.existsSync(hiddenEtc)) throw new Error(hiddenEtc + ' visible inside bwrap');
      }
      if (!fs.existsSync('/etc/passwd') || !fs.existsSync('/etc/ssl')) throw new Error('Expected /etc allowlist entries missing inside bwrap');
      for (const mp of ['/mnt', '/media', '/srv', '/var', '/usr/local']) {
        if (fs.readdirSync(mp).length !== 0) throw new Error(mp + ' not empty inside bwrap');
      }
      const runUser = fs.readdirSync('/run/user/${uid}');
      if (runUser.length !== 1 || runUser[0] !== 'bus') throw new Error('Unexpected /run/user entries: ' + runUser.join(','));
      if (process.env.DISPLAY !== undefined || process.env.WAYLAND_DISPLAY !== undefined) throw new Error('Display env leaked');
      const pyVerify = [
        "import socket",
        "try:",
        "    import secretstorage",
        "    c = secretstorage.dbus_init()",
        "    assert len([i for col in secretstorage.get_all_collections(c) for i in col.get_all_items()]) == 0",
        "    assert len(list(secretstorage.search_items(c, {'service': 'ssh'}))) == 0",
        "except ModuleNotFoundError:",
        "    import gi; gi.require_version('Gio', '2.0'); gi.require_version('GLib', '2.0')",
        "    from gi.repository import Gio, GLib",
        "    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)",
        "    vget = lambda p, i, n: bus.call_sync('org.freedesktop.secrets', p, 'org.freedesktop.DBus.Properties', 'Get', GLib.Variant('(ss)', (i, n)), GLib.VariantType('(v)'), Gio.DBusCallFlags.NONE, 5000, None).unpack()[0]",
        "    assert sum(len(vget(cp, 'org.freedesktop.Secret.Collection', 'Items')) for cp in vget('/org/freedesktop/secrets', 'org.freedesktop.Secret.Service', 'Collections')) == 0",
        "    u, l = bus.call_sync('org.freedesktop.secrets', '/org/freedesktop/secrets', 'org.freedesktop.Secret.Service', 'SearchItems', GLib.Variant('(a{ss})', ({'service': 'ssh'},)), GLib.VariantType('(aoao)'), Gio.DBusCallFlags.NONE, 5000, None).unpack()",
        "    assert len(u) == 0 and len(l) == 0",
        "s = socket.socket(); s.settimeout(1.0)",
        "try:",
        "    s.connect(('127.0.0.1', ${hostPort}))",
        "    raise AssertionError('Host loopback port reachable inside --unshare-net')",
        "except OSError:",
        "    pass",
        "finally:",
        "    s.close()",
        "ax = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); ax.settimeout(1.0)",
        "try:",
        "    ax.connect(b'\\\\x00/tmp/.X11-unix/X0')",
        "    raise AssertionError('Abstract X11 socket reachable inside --unshare-net')",
        "except OSError:",
        "    pass",
        "finally:",
        "    ax.close()",
        "for req in (b'CONNECT evil.com:443 HTTP/1.1\\\\r\\\\n\\\\r\\\\n', b'CONNECT 127.0.0.1:443 HTTP/1.1\\\\r\\\\n\\\\r\\\\n', b'CONNECT www.googleapis.com:80 HTTP/1.1\\\\r\\\\n\\\\r\\\\n', b'GET http://www.googleapis.com/ HTTP/1.1\\\\r\\\\n\\\\r\\\\n'):",
        "    px = socket.socket(); px.settimeout(3.0); px.connect(('127.0.0.1', 18080)); px.sendall(req)",
        "    resp = px.recv(256); px.close()",
        "    assert b'403 Forbidden' in resp, f'Expected 403 for {req!r}, got {resp!r}'",
        "print('PY_ISOLATION_OK')"
      ].join('\\n');
      for (const prefix of ['', "import sys; sys.modules['secretstorage'] = None\\n"]) {
        const py = spawnSync('python3', ['-c', prefix + pyVerify], { encoding: 'utf8', timeout: 8000 });
        if (py.status !== 0 || py.stdout.trim() !== 'PY_ISOLATION_OK') throw new Error('Python isolation check failed: ' + py.stdout + py.stderr);
      }
      console.log('BWRAP_EFFECT_OK');
    `;
    const wrappedEffect = sweDocker.buildBwrapAgyArgs({
      repoRoot: ROOT,
      proxyBusSocketPath: proxy.busSocketPath,
      netProxySocketPath: proxy.netSocketPath,
      agyBin: process.execPath,
      isolatedHome: isoHomeEffect,
      workDir: workDirEffect,
      agyArgs: ['-e', childScript]
    });
    const effRes = spawnSync(wrappedEffect.command, wrappedEffect.args, { cwd: workDirEffect, env: cleanedEnv, encoding: 'utf8', timeout: 15_000 });
    assert.strictEqual(effRes.status, 0, `Live bwrap effect test failed: ${effRes.stderr || effRes.stdout}`);
    assert.ok(effRes.stdout.includes('BWRAP_EFFECT_OK'), `Missing effect marker: ${effRes.stdout}`);
  } finally {
    proxy.stop();
    hostServer.close();
    tryRmSyncWithRetry(effectRoot, { label: 'effect_root' });
    assert.strictEqual(fs.existsSync(proxy.busSocketPath), false, 'Keyring proxy socket must be unlinked on cleanup');
    assert.strictEqual(fs.existsSync(proxy.netSocketPath), false, 'Net proxy socket must be unlinked on cleanup');
  }
}

runLiveBwrapIsolationCheck()
  .then(() => {
    console.log('  ✓ SWE-bench agy stream parser, 50-task dev-excluded weighted selector, statistical analyzer, and Docker cleanup target scoping verified.');
    console.log('All tests in test_trust_benchmark.ts passed cleanly!');
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
