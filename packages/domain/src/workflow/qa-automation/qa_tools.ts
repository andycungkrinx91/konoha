/**
 * src/workflow/qa-automation/qa_tools.ts — Token-efficient QA automation tools for Konoha.
 * Provides qa_codify (deterministic flow -> Playwright compiler)
 * and qa_e2e_run (Playwright test runner with compact capped summaries).
 */

'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import { stripAnsi, getSha256, qaCodify } from './qa_codify';
import { resolveTargetProjectDir, localPlaywrightBin, playwrightExec, playwrightExecAsync, PLAYWRIGHT_ARTIFACT_ARGS } from './qa_runner';
import * as qaRetention from './qa_retention';

interface FailureEntry {
  title: string;
  location: string;
  error: string;
  trace: string | null;
  screenshot: string | null;
}

interface QaTotals {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  durationMs: number;
}

interface QaWalkState {
  fileHashes: Record<string, string>;
  totals: QaTotals;
  failureEntries: FailureEntry[];
  flakyNames: string[];
}

interface QaRunState {
  run_id: string;
  status: string;
  headed: boolean;
  started_at: string;
  logs: Array<{ ts: string; stream: 'stdout' | 'stderr'; text: string }>;
  abortController: AbortController;
}

interface QaRunArgs {
  project_path?: string;
  projectPath?: string;
  grep?: string | null;
  last_failed?: boolean;
  lastFailed?: boolean;
  max_failures?: number | string;
  mock_report?: string | Record<string, unknown> | null;
  headed?: boolean;
  timeout_ms?: number | string;
  timeoutMs?: number | string;
  onLog?: (stream: 'stdout' | 'stderr', text: string) => void;
}

interface SpecResultItem {
  duration?: number;
  error?: { message?: string; stack?: string };
  attachments?: Array<{ name?: string; path?: string }>;
}

interface SpecTestItem {
  status?: string;
  results?: SpecResultItem[];
}

interface SpecItem {
  title?: string;
  file?: string;
  line?: number;
  tests?: SpecTestItem[];
}

interface SuiteItem {
  file?: string;
  specs?: SpecItem[];
  suites?: SuiteItem[];
}

interface PlaywrightReportJson {
  suites?: SuiteItem[];
  errors?: Array<{ message?: string } | string>;
}

const _activeQaRuns = new Map<string, QaRunState>();

function recordSuiteFileHash(file: string, resolvedProject: string, fileHashes: Record<string, string>): void {
  if (fileHashes[file]) return;
  const fullSpecPath = path.isAbsolute(file) ? file : path.join(resolvedProject, file);
  if (!fs.existsSync(fullSpecPath)) return;
  try {
    fileHashes[file] = getSha256(fs.readFileSync(fullSpecPath, 'utf8')).slice(0, 16);
  } catch (_) { /* best effort */ }
}

function extractTestFailure(sp: SpecItem, resList: SpecResultItem[]): FailureEntry {
  const lastRes = resList[resList.length - 1];
  let errSnippet = '';
  if (lastRes && lastRes.error) {
    const rawMsg = stripAnsi(lastRes.error.message || lastRes.error.stack || '');
    errSnippet = rawMsg.split('\n').slice(0, 12).join('\n').trim();
  }
  const traceAtt = (lastRes && lastRes.attachments) ? lastRes.attachments.find((a) => a.name === 'trace') : null;
  const shotAtt = (lastRes && lastRes.attachments) ? lastRes.attachments.find((a) => a.name === 'screenshot') : null;
  return {
    title: sp.title || 'Untitled test',
    location: `${sp.file || 'unknown'}:${sp.line || 0}`,
    error: errSnippet,
    trace: traceAtt && traceAtt.path ? traceAtt.path : null,
    screenshot: shotAtt && shotAtt.path ? shotAtt.path : null
  };
}

function processSpecTests(sp: SpecItem, totals: QaTotals, failureEntries: FailureEntry[], flakyNames: string[]): void {
  totals.total++;
  for (const t of (sp.tests || [])) {
    for (const r of (t.results || [])) {
      totals.durationMs += (r.duration || 0);
    }
    if (t.status === 'expected') totals.passed++;
    else if (t.status === 'unexpected') {
      totals.failed++;
      failureEntries.push(extractTestFailure(sp, t.results || []));
    } else if (t.status === 'skipped') totals.skipped++;
    else if (t.status === 'flaky') {
      totals.flaky++;
      flakyNames.push(sp.title || 'flaky test');
    }
  }
}

function walkSuiteItem(s: SuiteItem, resolvedProject: string, state: QaWalkState): void {
  if (s.file) {
    recordSuiteFileHash(s.file, resolvedProject, state.fileHashes);
  }
  for (const sp of (s.specs || [])) {
    processSpecTests(sp, state.totals, state.failureEntries, state.flakyNames);
  }
  for (const child of (s.suites || [])) {
    walkSuiteItem(child, resolvedProject, state);
  }
}

function truncateErrorsOnce(failures: FailureEntry[], maxErrLen: number): void {
  for (const f of failures) {
    if (f.error && f.error.length > maxErrLen) {
      f.error = f.error.slice(0, maxErrLen) + '... (truncated)';
    }
  }
}

function capSummaryPayload(result: Record<string, unknown>, displayedFailures: FailureEntry[]): void {
  let maxErrLen = 120;
  while (JSON.stringify(result).length > 1950 && maxErrLen >= 20) {
    truncateErrorsOnce(displayedFailures, maxErrLen);
    maxErrLen -= 20;
  }
  if (JSON.stringify(result).length > 1950) {
    delete result.summary_lines;
    delete result.housekeeping;
  }
  if (JSON.stringify(result).length > 1950) {
    for (const f of displayedFailures) {
      if (f.title && f.title.length > 40) f.title = f.title.slice(0, 40) + '...';
    }
  }
}

function extractJsonFromStdout(stdout: string | null | undefined, reportPath: string): PlaywrightReportJson | null {
  if (!stdout) return null;
  const rawOut = stdout.trim();
  const firstBrace = rawOut.indexOf('{');
  const lastBrace = rawOut.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1) return null;
  try {
    const parsed = JSON.parse(rawOut.slice(firstBrace, lastBrace + 1)) as PlaywrightReportJson;
    fs.writeFileSync(reportPath, JSON.stringify(parsed, null, 2), 'utf8');
    return parsed;
  } catch (_) {
    return null;
  }
}

function parseTestReport(reportPath: string, testRun: { stdout?: string } | null): PlaywrightReportJson | null {
  if (fs.existsSync(reportPath)) {
    try {
      return JSON.parse(fs.readFileSync(reportPath, 'utf8')) as PlaywrightReportJson;
    } catch (_) { /* fallback */ }
  }
  return extractJsonFromStdout(testRun ? testRun.stdout : null, reportPath);
}

function probePlaywrightInstalled(resolvedProject: string, rawProjectPath?: string): boolean {
  const hasLocalPw = localPlaywrightBin(resolvedProject)
    || (rawProjectPath ? localPlaywrightBin(path.resolve(rawProjectPath)) : null);
  if (!hasLocalPw) return false;
  return playwrightExec(resolvedProject, ['exec', 'playwright', '--version']).status === 0;
}

function runPlaywrightSuite(
  resolvedProject: string,
  projectOutput: ReturnType<typeof qaRetention.getProjectOutputDirs>,
  reportPath: string,
  args: { grep?: string | null; lastFailed?: boolean; maxFailures?: number | null; projectPath?: string }
): { ok: true; reportJson: PlaywrightReportJson } | { ok: false; error: string; detail?: string; fix?: string } {
  if (!probePlaywrightInstalled(resolvedProject, args.projectPath)) {
    return { ok: false, error: 'Playwright not found or not installed in project.', fix: 'pnpm exec playwright install chromium' };
  }
  const pwArgs = ['exec', 'playwright', 'test', '--reporter=json', '--output', projectOutput.artifactsDir, ...PLAYWRIGHT_ARTIFACT_ARGS];
  if (args.grep) pwArgs.push('--grep', args.grep);
  if (args.lastFailed) pwArgs.push('--last-failed');
  if (args.maxFailures !== null && args.maxFailures !== undefined && args.maxFailures > 0) {
    pwArgs.push(`--max-failures=${args.maxFailures}`);
  }

  const testRun = playwrightExec(resolvedProject, pwArgs, { PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath });
  const reportJson = parseTestReport(reportPath, testRun);
  if (!reportJson) {
    const errText = stripAnsi(testRun.stderr || testRun.stdout || 'Test execution failed').slice(0, 500);
    return { ok: false, error: 'Playwright test execution failed to produce JSON output', detail: errText };
  }
  return { ok: true, reportJson };
}

function obtainReportJson(
  mockReport: string | Record<string, unknown> | null | undefined,
  reportContext: { resolvedProject: string; projectOutput: ReturnType<typeof qaRetention.getProjectOutputDirs> },
  reportPath: string,
  pwOptions: { grep?: string | null; lastFailed?: boolean; maxFailures?: number | null; projectPath?: string }
): ReturnType<typeof runPlaywrightSuite> {
  if (mockReport) {
    const reportJson = (typeof mockReport === 'string' ? JSON.parse(mockReport) : mockReport) as PlaywrightReportJson;
    fs.writeFileSync(reportPath, JSON.stringify(reportJson, null, 2), 'utf8');
    return { ok: true, reportJson };
  }
  const { resolvedProject, projectOutput } = reportContext;
  return runPlaywrightSuite(resolvedProject, projectOutput, reportPath, pwOptions);
}

function processReportSuites(reportJson: PlaywrightReportJson, resolvedProject: string, state: QaWalkState): void {
  if (!reportJson || !Array.isArray(reportJson.suites)) return;
  for (const s of reportJson.suites) {
    walkSuiteItem(s, resolvedProject, state);
  }
}

function buildSummaryLines(
  gitignoreRes: ReturnType<typeof qaRetention.ensureQaGitignore>,
  retentionRes: ReturnType<typeof qaRetention.runQaRetention>
): string[] {
  const lines: string[] = [];
  if (gitignoreRes.status === 'added' && gitignoreRes.entries_added > 0) {
    lines.push(`gitignore: added ${gitignoreRes.entries_added} entries`);
  }
  lines.push(retentionRes.lookup_available
    ? `retention: kept ${retentionRes.kept}, pruned ${retentionRes.pruned}`
    : `retention: evidence lookup unavailable, kept ${retentionRes.kept}`);
  return lines;
}

function buildFinalQaReport({
  reportJson, resolvedProject, qaTmpDir, gitignoreRes, runId, reportPath, extra = {}
}: {
  reportJson: PlaywrightReportJson;
  resolvedProject: string;
  qaTmpDir: string;
  gitignoreRes: ReturnType<typeof qaRetention.ensureQaGitignore>;
  runId: string;
  reportPath: string;
  extra?: Record<string, unknown>;
}): Record<string, unknown> {
  const state: QaWalkState = {
    fileHashes: {},
    totals: { total: 0, passed: 0, failed: 0, skipped: 0, flaky: 0, durationMs: 0 },
    failureEntries: [],
    flakyNames: []
  };
  processReportSuites(reportJson, resolvedProject, state);
  qaRetention.copyFailureEvidence(
    state.failureEntries.map((f) => ({ trace: f.trace || undefined, screenshot: f.screenshot || undefined })),
    qaTmpDir
  );
  const retentionRes = qaRetention.runQaRetention(runId);
  const summaryLines = buildSummaryLines(gitignoreRes, retentionRes);
  const displayedFailures = state.failureEntries.slice(0, 5);
  const truncatedCount = state.failureEntries.length - displayedFailures.length;
  const result: Record<string, unknown> = {
    status: state.totals.failed === 0 ? 'passed' : 'failed',
    run_id: runId,
    ...extra,
    report_path: reportPath,
    totals: state.totals,
    duration_ms: state.totals.durationMs,
    file_hashes: state.fileHashes,
    failures: displayedFailures,
    truncated_failures: truncatedCount > 0 ? truncatedCount : 0,
    flaky_tests: state.flakyNames,
    housekeeping: { gitignore: gitignoreRes, retention: retentionRes },
    summary_lines: summaryLines
  };
  capSummaryPayload(result, displayedFailures);
  return result;
}

function qaE2eRun(args: QaRunArgs = {}): Record<string, unknown> {
  const projectPath = args.project_path || args.projectPath || process.cwd();
  const grep = args.grep || null;
  const lastFailed = Boolean(args.last_failed || args.lastFailed);
  const maxFailures = args.max_failures !== undefined ? Number(args.max_failures) : null;
  const mockReport = args.mock_report || null;

  const resolvedProject = resolveTargetProjectDir(projectPath);
  const gitignoreRes = qaRetention.ensureQaGitignore(resolvedProject);
  const projectOutput = qaRetention.getProjectOutputDirs(resolvedProject);

  const runId = `qa-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const qaTmpDir = path.join(os.homedir(), '.konoha', 'tmp', 'qa', runId);
  fs.mkdirSync(qaTmpDir, { recursive: true });
  const reportPath = path.join(qaTmpDir, 'report.json');

  const pwRes = obtainReportJson(mockReport, { resolvedProject, projectOutput }, reportPath, { grep, lastFailed, maxFailures, projectPath });
  if (!pwRes.ok) {
    return { status: 'error', run_id: runId, report_path: reportPath, error: pwRes.error, detail: pwRes.detail, fix: pwRes.fix };
  }
  const reportJson = pwRes.reportJson;

  // A report carrying top-level errors means Playwright aborted before running a
  // single test. Reporting that as passed would be a fake green.
  const globalErrors = Array.isArray(reportJson.errors) ? reportJson.errors : [];
  if (globalErrors.length > 0) {
    const detail = stripAnsi(globalErrors.map((e) => (typeof e === 'object' && e && e.message) || String(e)).join('\n')).slice(0, 500);
    return { status: 'error', run_id: runId, report_path: reportPath, error: 'Playwright aborted before running any test', detail };
  }

  return buildFinalQaReport({ reportJson, resolvedProject, qaTmpDir, gitignoreRes, runId, reportPath });
}

function _buildAsyncQaArgs(projectOutput: ReturnType<typeof qaRetention.getProjectOutputDirs>, args: QaRunArgs): { pwArgs: string[]; wantHeaded: boolean } {
  const pwArgs = ['exec', 'playwright', 'test', '--reporter=json', '--output', projectOutput.artifactsDir, ...PLAYWRIGHT_ARTIFACT_ARGS];
  if (args.grep) pwArgs.push('--grep', args.grep);
  if (args.last_failed || args.lastFailed) pwArgs.push('--last-failed');
  const maxF = args.max_failures !== undefined ? Number(args.max_failures) : null;
  if (maxF !== null && maxF > 0) pwArgs.push(`--max-failures=${maxF}`);
  const wantHeaded = Boolean(args.headed) && !process.env.CI;
  if (wantHeaded) pwArgs.push('--headed');
  return { pwArgs, wantHeaded };
}

async function qaE2eRunAsync(args: QaRunArgs = {}): Promise<Record<string, unknown>> {
  if (args.mock_report) {
    return qaE2eRun(args);
  }
  const projectPath = args.project_path || args.projectPath || process.cwd();
  const resolvedProject = resolveTargetProjectDir(projectPath);
  const gitignoreRes = qaRetention.ensureQaGitignore(resolvedProject);
  const projectOutput = qaRetention.getProjectOutputDirs(resolvedProject);
  const runId = `qa-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const qaTmpDir = path.join(os.homedir(), '.konoha', 'tmp', 'qa', runId);
  fs.mkdirSync(qaTmpDir, { recursive: true });
  const reportPath = path.join(qaTmpDir, 'report.json');

  if (!probePlaywrightInstalled(resolvedProject, projectPath)) {
    return {
      status: 'error',
      ok: false,
      error: 'qa_blocked',
      reason: 'playwright-not-installed',
      run_id: runId,
      report_path: reportPath,
      fix: 'pnpm exec playwright install chromium'
    };
  }

  const { pwArgs, wantHeaded } = _buildAsyncQaArgs(projectOutput, args);

  const abortController = new AbortController();
  const runState: QaRunState = {
    run_id: runId,
    status: 'running',
    headed: wantHeaded,
    started_at: new Date().toISOString(),
    logs: [],
    abortController
  };
  _activeQaRuns.set(runId, runState);

  const logChunk = (stream: 'stdout' | 'stderr', chunk: string): void => {
    runState.logs.push({ ts: new Date().toISOString(), stream, text: chunk.slice(0, 400) });
    if (runState.logs.length > 100) runState.logs.shift();
    if (typeof args.onLog === 'function') args.onLog(stream, chunk);
  };

  const extraEnv: Record<string, string | undefined> = {
    PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath,
    ...(wantHeaded ? { KONOHA_PW_HEADED: '1' } : {})
  };
  const testRun = await playwrightExecAsync(resolvedProject, pwArgs, extraEnv, {
    timeoutMs: Number(args.timeout_ms || args.timeoutMs) || 300000,
    signal: abortController.signal,
    onLog: logChunk
  });

  if (testRun.cancelled) {
    runState.status = 'cancelled';
    return { status: 'cancelled', run_id: runId, report_path: reportPath };
  }
  if (testRun.timedOut) {
    runState.status = 'timed_out';
    return { status: 'error', reason: 'timeout', run_id: runId, report_path: reportPath, error: 'Playwright test execution timed out.' };
  }

  const reportJson = parseTestReport(reportPath, testRun);
  if (!reportJson) {
    runState.status = 'error';
    const errText = stripAnsi(testRun.stderr || testRun.stdout || 'Test execution failed').slice(0, 500);
    return { status: 'error', run_id: runId, report_path: reportPath, error: 'Playwright test execution failed to produce JSON output', detail: errText };
  }

  const globalErrors = Array.isArray(reportJson.errors) ? reportJson.errors : [];
  if (globalErrors.length > 0) {
    runState.status = 'error';
    const detail = stripAnsi(globalErrors.map((e) => (typeof e === 'object' && e && e.message) || String(e)).join('\n')).slice(0, 500);
    return { status: 'error', run_id: runId, report_path: reportPath, error: 'Playwright aborted before running any test', detail };
  }

  const result = buildFinalQaReport({
    reportJson,
    resolvedProject,
    qaTmpDir,
    gitignoreRes,
    runId,
    reportPath,
    extra: {
      headed: wantHeaded
    }
  });
  runState.status = String(result.status || 'passed');
  return result;
}

function getQaRunStatus(runId: unknown): Record<string, unknown> | null {
  const s = _activeQaRuns.get(String(runId || ''));
  if (!s) return null;
  return {
    run_id: s.run_id,
    status: s.status,
    headed: s.headed,
    started_at: s.started_at,
    logs: s.logs.slice(-50)
  };
}

function cancelQaRun(runId: unknown): { ok: boolean; found: boolean; run_id: unknown; status?: string } {
  const s = _activeQaRuns.get(String(runId || ''));
  if (!s) return { ok: false, found: false, run_id: runId };
  s.abortController.abort();
  s.status = 'cancelled';
  return { ok: true, found: true, run_id: s.run_id, status: 'cancelled' };
}

export {
  qaCodify,
  qaE2eRun,
  qaE2eRunAsync,
  getQaRunStatus,
  cancelQaRun,
  stripAnsi,
  getSha256
};
export {
  ensureQaGitignore,
  getProjectOutputDirs,
  copyFailureEvidence,
  runQaRetention
} from './qa_retention';
