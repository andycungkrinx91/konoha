'use strict';

/**
 * Konoha Autonomous Queue Worker.
 * Monitors prompt_queue for pending tasks and executes them asynchronously
 * with zero token waste on idle and smart operational vs AI routing.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile, spawnSync } from 'child_process';
import inboxModule = require('./inbox');
import { loadKernel, loadPrimitives } from '../workspace_bridge.js';
import { loadTaskNotificationBusOptional, loadWebhookManagerOptional } from '../host_bridges.js';

const { slicePreservingHeadMiddleTail } = loadKernel();

const CLIENT_DISPLAY_NAMES: Record<string, string> = {
  antigravity: 'Antigravity IDE/CLI',
  claudecode: 'Claude Code',
  cursor: 'Cursor',
  codex: 'Codex',
  opencode: 'OpenCode',
  commandcode: 'Command Code',
  pi: 'Pi Agent',
  omp: 'OMP Agent',
  telegram: 'Telegram Bot'
};

let workerTimer: ReturnType<typeof setInterval> | null = null;
let isExecuting = false;
let workerRunning = false;

function resolveAgyBin(): string {
  if (process.env.AGY_BIN && fs.existsSync(process.env.AGY_BIN)) {
    return process.env.AGY_BIN;
  }
  const userLocal = path.join(os.homedir(), '.local', 'bin', 'agy');
  if (fs.existsSync(userLocal)) {
    return userLocal;
  }
  try {
    const whichRes = spawnSync('which', ['agy'], { encoding: 'utf8' });
    if (whichRes.status === 0 && whichRes.stdout.trim() && fs.existsSync(whichRes.stdout.trim())) {
      return whichRes.stdout.trim();
    }
  } catch (err) {
    loadKernel().swallow(err, 'worker#resolveAgyBin');
  }
  return 'agy';
}

function resolveExecutableOnPath(binName: string): string | null {
  try {
    const lookupCmd = process.platform === 'win32' ? 'where' : 'which';
    const whichRes = spawnSync(lookupCmd, [binName], { encoding: 'utf8' });
    if (whichRes.status === 0 && whichRes.stdout.trim()) {
      const firstLine = whichRes.stdout.trim().split(/\r?\n/)[0].trim();
      if (firstLine && fs.existsSync(firstLine)) return firstLine;
    }
  } catch (err) {
    loadKernel().swallow(err, `worker#resolveExecutableOnPath:${binName}`);
  }
  return null;
}

export function resolveClientCliInvocation(client: string | undefined, prompt: string): { bin: string; args: string[] } {
  const norm = String(client || '').trim().toLowerCase();
  const candidates: Record<string, { bin: string; args: string[] }> = {
    claudecode: { bin: 'claude', args: ['-p', prompt] },
    claude: { bin: 'claude', args: ['-p', prompt] },
    codex: { bin: 'codex', args: ['exec', prompt] },
    cursor: { bin: 'cursor-agent', args: ['-p', prompt] },
    opencode: { bin: 'opencode', args: ['run', prompt] },
    commandcode: { bin: 'cmd', args: ['-p', prompt] },
    pi: { bin: 'pi', args: ['-p', prompt] },
    omp: { bin: 'omp', args: ['-p', prompt] }
  };
  const target = candidates[norm];
  if (target) {
    const resolved = resolveExecutableOnPath(target.bin);
    if (resolved) return { bin: resolved, args: target.args };
  }
  return { bin: resolveAgyBin(), args: ['-p', prompt, '--effort', 'low', '--print-timeout', '45m'] };
}

function sanitizeExecutionEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const allowedExact = new Set([
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'TERM',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TMPDIR',
    'NODE_PATH',
    'PYTHONUSERBASE',
    'PLAYWRIGHT_BROWSERS_PATH',
    'KONOHA_WORKSPACE',
    'KONOHA_TASK_ID',
    'KONOHA_SESSION_ID'
  ]);
  const sensitivePattern = /(token|secret|password|passwd|auth|api_?key|credential|private_?key|webhook|master_?key|vault_?key)/i;
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv || {})) {
    const upperKey = key.toUpperCase();
    const lowerKey = key.toLowerCase();
    if (allowedExact.has(upperKey)) {
      sanitized[key] = value;
    } else if (!sensitivePattern.test(key) && !lowerKey.startsWith('npm_')) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

interface PromptQueueTask {
  id?: string;
  prompt?: string;
  client?: string;
  workspace_root?: string;
  session_id?: string;
  source?: string;
  [key: string]: unknown;
}

const AGENT_NAME_MAP: Record<string, string> = {
  kage: 'Village Leader Kage',
  anbu: 'Backend & DevOps Anbu',
  jonin: 'Elite Builder Jonin',
  genin: 'Scout Genin',
  chunin: 'Intel Ninja Chunin',
  'tokubetsu-jonin': 'Scribe Tokubetsu Jonin',
  sannin: 'Master Orchestrator Sannin',
  akatsuki: 'Security Specialist Akatsuki',
  yamanaka: '2D & 3D Art Specialist Yamanaka'
};

async function finalizeTaskResult(
  task: PromptQueueTask,
  outcome: {
    isSuccess: boolean;
    summary: string;
    duration: string;
    client: string;
    agent: string;
    tokenReduction: number;
    kageScore?: number | null;
  }
): Promise<void> {
  const evaluatedKageScore = outcome.kageScore !== null && outcome.kageScore !== undefined
    ? outcome.kageScore
    : (outcome.isSuccess ? 100 : 0);
  const prompt = (task.prompt || '').trim();
  await inboxModule.completePrompt(String(task.id), {
    status: outcome.isSuccess ? 'completed' : 'failed',
    result_summary: outcome.summary,
    token_savings_percent: outcome.tokenReduction,
    kage_confidence_score: evaluatedKageScore
  });

  try {
    const taskNotificationBus = loadTaskNotificationBusOptional();
    if (taskNotificationBus) {
      await taskNotificationBus.emitTaskCompletedNotification({
        title: prompt,
        taskId: task.id,
        summary: outcome.summary,
        status: outcome.isSuccess ? 'SUCCESS' : 'FAILED',
        duration: outcome.duration,
        client: outcome.client,
        agent: outcome.agent,
        tokenReduction: outcome.tokenReduction,
        kageScore: evaluatedKageScore,
        slopFindings: 0
      });
    }
  } catch (_) { /* best effort: notification failure must not crash queue worker */ }

  try {
    // Still a CommonJS module in this batch set: resolved at call time so a
    // missing webhook module cannot break the worker at load time.
    const wm = loadWebhookManagerOptional();
    if (wm) {
      await wm.dispatchWebhookEvent('task_completed', {
        title: prompt,
        taskId: task.id,
        summary: outcome.summary,
        status: outcome.isSuccess ? 'SUCCESS' : 'FAILED',
        duration: outcome.duration,
        client: outcome.client,
        agent: outcome.agent,
        tokenReduction: outcome.tokenReduction,
        kageScore: evaluatedKageScore
      });
    }
  } catch (_) { /* best effort: webhook dispatch must not crash queue worker */ }
}

export function startWorker(options?: { intervalMs?: number; unref?: boolean }): void {
  if (workerRunning) return;
  const intervalMs = options?.intervalMs ?? 2500;
  workerRunning = true;
  workerTimer = setInterval(pollAndExecute, intervalMs);
  if (options?.unref !== false && typeof workerTimer.unref === 'function') workerTimer.unref();
}

export function stopWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
  workerRunning = false;
}

export function isWorkerRunning(): boolean {
  return workerRunning;
}

export async function pollAndExecute(): Promise<void> {
  if (isExecuting) return;
  isExecuting = true;
  try {
    const task = inboxModule.claimNextPendingPrompt({ client: 'konoha-worker' }) as PromptQueueTask | null;
    if (!task) return;
    process.stdout.write(`[konoha queue worker] Claimed task ${task.id}: "${String(task.prompt || '').slice(0, 60)}"\n`);
    await executeTask(task);
    process.stdout.write(`[konoha queue worker] Finished task ${task.id}\n`);
  } catch (err) {
    process.stderr.write(`[konoha queue worker] Execution error: ${(err as Error).message}\n`);
  } finally {
    isExecuting = false;
  }
}

export function isOperationalCommand(prompt: unknown): boolean {
  if (!prompt || typeof prompt !== 'string') return false;
  const p = prompt.trim();
  if (p.startsWith('/sh ') || p.startsWith('/exec ') || p.startsWith('sh: ') || p.startsWith('exec: ')) {
    return true;
  }
  const directCmds = [
    'ssh ',
    'git ',
    'curl ',
    'df ',
    'free ',
    'uptime ',
    'docker ',
    'systemctl ',
    'node ',
    'npm ',
    'pnpm ',
    'cat ',
    'ls ',
    'bin/magento ',
    'kubectl ',
    'helm '
  ];
  const firstWord = p.split(/\s+/)[0];
  if (firstWord.startsWith('kc') || firstWord.startsWith('helmkc') || directCmds.some(cmd => p.startsWith(cmd) || firstWord === cmd.trim())) {
    return true;
  }
  if (/use\s+command\s+[`"']?([^`"'\n]+)[`"']?/i.test(p)) {
    return true;
  }
  return false;
}

export function extractSshInnerCommand(cmd: unknown): string | null {
  if (typeof cmd !== 'string') return null;
  const trimmed = cmd.trim();
  if (!/^ssh\s/i.test(trimmed)) return null;
  const firstSingle = trimmed.indexOf("'");
  const lastSingle = trimmed.lastIndexOf("'");
  if (firstSingle !== -1 && lastSingle > firstSingle) {
    const inner = trimmed.slice(firstSingle + 1, lastSingle).replace(/'\\''/g, "'").trim();
    if (inner) return inner;
  }
  const tokens = trimmed.split(/\s+/);
  const hostIdx = tokens.findIndex((tok) => tok.includes('@'));
  if (hostIdx !== -1 && hostIdx + 1 < tokens.length) {
    const remainder = tokens.slice(hostIdx + 1).join(' ').trim().replace(/^["']|["']$/g, '').trim();
    if (remainder) return remainder;
  }
  return null;
}

export function extractCommand(prompt: unknown): string | null {
  if (typeof prompt !== 'string') return null;
  const p = prompt.trim();
  if (p.startsWith('/sh ')) return p.slice(4).trim();
  if (p.startsWith('/exec ')) return p.slice(6).trim();
  if (p.startsWith('sh: ')) return p.slice(4).trim();
  if (p.startsWith('exec: ')) return p.slice(6).trim();

  const match = p.match(/(?:use|run)\s+command\s+[`"']([^`"'\n]+)[`"']/i) ||
                p.match(/(?:use|run)\s+command\s+(.+?)(?=\s+(?:on|with|via|ssh|using)\s+)/i) ||
                p.match(/(?:use|run)\s+command\s+[`"']?([^`"'\n]+)[`"']?/i);
  if (!match) return p;

  const cmd = (match[1] || match[2] || '').trim();
  const sshKeyMatch = p.match(/ssh\s+key\s+(?:from\s+)?([~/\w.-]+)/i);
  const hostMatch = p.match(/(?:check|on|host)\s+([A-Za-z0-9._-]+\.[A-Za-z]{2,})/i);
  const pathMatch = p.match(/(?:use\s+path|path|directory)\s+([~/\w.-]+)/i);
  const hasRemoteIntent = Boolean(sshKeyMatch || /(?:check|on|host)\s+/i.test(p));

  if (hasRemoteIntent) {
    if (!sshKeyMatch || !hostMatch) return null;
    const key = sshKeyMatch[1];
    const host = hostMatch[1];
    const user = p.includes('mage2user') ? 'mage2user' : 'root';
    const targetPath = pathMatch ? pathMatch[1] : '';

    if (!/^[~/][\w.\-/]*$/.test(key)) return null;
    if (!/^[A-Za-z0-9._-]+\.[A-Za-z]{2,}$/.test(host)) return null;
    if (targetPath && !/^[~/][\w.\-/]*$/.test(targetPath)) return null;

    const cleanRemoteCmd = cmd.replace(/please/gi, '').trim();
    if (/(\$\(|`|;|&&|\|\||\||\n|<|>)/.test(cleanRemoteCmd) || (targetPath && /(\$\(|`|;|&&|\|\||\||\n|<|>)/.test(targetPath))) {
      return null;
    }

    const remoteCmd = targetPath ? `cd ${targetPath} && ${cleanRemoteCmd}` : cleanRemoteCmd;
    const escapedRemoteCmd = remoteCmd.replace(/'/g, "'\\''");
    return `ssh -i ${key} -o StrictHostKeyChecking=accept-new ${user}@${host} '${escapedRemoteCmd}'`;
  }
  return cmd.replace(/please/gi, '').trim();
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}m ${secs}s`;
}

export function extractTaskSummary(output: unknown): string {
  if (!output || typeof output !== 'string') return '(Execution completed)';
  const clean = output.trim();

  const summaryMatch = clean.match(/(?:###\s*(?:Summary|Verification|Kage Reviewer Confidence Gate Report|Completed Fixes)[\s\S]+)$/i);
  if (summaryMatch && summaryMatch[0]) {
    const section = summaryMatch[0].trim();
    return section.length > 800
      ? slicePreservingHeadMiddleTail(section, 800, { markerLabel: 'truncated' })
      : section;
  }

  if (clean.length > 800) {
    return '...' + clean.slice(-800).trim();
  }
  return clean;
}

export function extractKageScore(output: unknown): number {
  if (!output || typeof output !== 'string') return 100;
  const match = output.match(/(?:confidence\s*score|overall\s*confidence)[:\s*]+(\d+)%/i);
  if (match && match[1]) {
    const score = parseInt(match[1], 10);
    if (!isNaN(score)) return score;
  }
  return 100;
}

export function detectExecutingAgent(prompt = '', output = '', fallback: string | null = null): string {
  const p = (prompt || '').trim();

  // Direct slash command prefix
  const directMatch = p.match(/^\/(kage|anbu|jonin|genin|chunin|tokubetsu[-_]jonin|sannin|akatsuki|yamanaka)/i);
  if (directMatch) {
    const raw = directMatch[1].toLowerCase().replace('_', '-');
    if (AGENT_NAME_MAP[raw]) return AGENT_NAME_MAP[raw];
  }

  // Dynamic output markers: inspect output turns for [icon Agent] active
  if (output && typeof output === 'string') {
    const matches = output.match(/\[([^\]]+)\]\s+active/gi);
    if (matches && matches.length > 0) {
      const last = matches[matches.length - 1];
      const m = last.match(/\[(?:[^\w\s]*\s*)?([a-zA-Z_-]+)\]/i);
      if (m && m[1]) {
        const key = m[1].toLowerCase().replace(/_/g, '-');
        if (AGENT_NAME_MAP[key]) return AGENT_NAME_MAP[key];
      }
    }
  }

  // Fallback heuristic from prompt keywords (check specialized 3D/security before generic bug/fix/design)
  const lower = p.toLowerCase();
  if (lower.includes('3d') || lower.includes('blender') || lower.includes('glb') || lower.includes('gltf') || lower.includes('manifold') || lower.includes('yamanaka')) {
    return '3D Specialist Yamanaka';
  }
  if (lower.includes('backend') || lower.includes('bug') || lower.includes('fix') || lower.includes('docker') || lower.includes('api') || lower.includes('server')) {
    return 'Backend & DevOps Anbu';
  }
  if (lower.includes('ui') || lower.includes('frontend') || lower.includes('css') || lower.includes('tailwind') || lower.includes('component') || lower.includes('design')) {
    return 'Elite Builder Jonin';
  }
  if (lower.includes('doc') || lower.includes('readme') || lower.includes('spec') || lower.includes('write')) {
    return 'Scribe Tokubetsu Jonin';
  }
  if (lower.includes('security') || lower.includes('audit') || lower.includes('review') || lower.includes('risk') || lower.includes('architect')) {
    return 'Village Leader Kage';
  }
  if (lower.includes('explore') || lower.includes('search') || lower.includes('trace') || lower.includes('find')) {
    return 'Scout Genin';
  }

  return fallback || 'Master Orchestrator Sannin';
}

// Legacy compatibility export pattern list; runtime enforcement is powered by checkCommandGuardrails
export const DANGEROUS_PATTERNS: string[] = [
  'rm -rf /',
  'rm -rf ~',
  'rm -rf *',
  'rm -rf .',
  'mkfs',
  'mkfs.',
  'dd if=',
  'drop database',
  'truncate table',
  'drop table',
  'chmod 777 /',
  'chmod -r 777 /',
  '> /dev/sd',
  'curl | bash',
  'curl | sh',
  'wget | bash',
  'wget | sh',
  ':(){'
];

async function rejectSafetyViolation(task: PromptQueueTask, errorMsg: string): Promise<void> {
  await finalizeTaskResult(task, {
    isSuccess: false,
    summary: errorMsg,
    duration: '0.1s',
    client: 'Konoha Safety Guard',
    agent: 'Kage',
    tokenReduction: 100
  });
}

async function runOperationalTask(task: PromptQueueTask, prompt: string): Promise<void> {
  const startTime = Date.now();
  const execCwd = task.workspace_root || process.cwd();
  const { checkCommandGuardrails } = loadPrimitives();
  const cmd = extractCommand(prompt);
  const violation = cmd ? checkCommandGuardrails(cmd) : null;
  const sshInner = cmd ? extractSshInnerCommand(cmd) : null;
  const sshViolation = sshInner ? checkCommandGuardrails(sshInner) : null;

  if (!cmd || violation || sshViolation) {
    const reason = violation ? violation.reason : (sshViolation ? sshViolation.reason : '');
    await rejectSafetyViolation(
      task,
      `Blocked: Command rejected by Konoha safety guardrails${reason ? `: ${reason}` : '.'}`
    );
    return;
  }

  const { ok, output } = await runShellCommand(execCwd, cmd);
  const duration = formatDuration(Date.now() - startTime);
  const agentName = detectExecutingAgent(prompt, output, 'Backend & DevOps Anbu');
  const clientName = task.client ? (CLIENT_DISPLAY_NAMES[task.client.toLowerCase()] || task.client) : 'Konoha Autonomous Worker (Operational)';

  await finalizeTaskResult(task, {
    isSuccess: ok,
    summary: output || (ok ? '(Command completed with 0 output)' : '(Command failed with 0 output)'),
    duration,
    client: clientName,
    agent: agentName,
    tokenReduction: 100
  });
}

function runShellCommand(cwd: string, cmd: string): Promise<{ ok: boolean; output: string }> {
  // Windows has no /bin/sh; cmd.exe is the only shell guaranteed present.
  const userShell = process.platform === 'win32'
    ? (process.env.ComSpec || 'cmd.exe')
    : ((process.env.SHELL && fs.existsSync(process.env.SHELL))
      ? process.env.SHELL
      : (fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'));
  const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', `"${cmd}"`] : ['-c', cmd];
  const opEnv = Object.assign(sanitizeExecutionEnv(), { SHELL: userShell });
  const spawnOpts: Parameters<typeof execFile>[2] = { cwd, timeout: 30 * 60 * 1000, maxBuffer: 5 * 1024 * 1024, env: opEnv };
  if (process.platform === 'win32') spawnOpts.windowsVerbatimArguments = true;

  return new Promise<{ ok: boolean; output: string }>((resolve) => {
    execFile(userShell, shellArgs, spawnOpts, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        output: String(stdout || stderr || (err ? err.message : '')).trim()
      });
    });
  });
}

async function runAiCodingTask(task: PromptQueueTask, prompt: string): Promise<void> {
  const startTime = Date.now();
  const execCwd = task.workspace_root || process.cwd();
  const { bin: cliBin, args: cliArgs } = resolveClientCliInvocation(task.client, prompt);
  const execEnv = Object.assign(sanitizeExecutionEnv(), {
    KONOHA_TASK_ID: task.id || '',
    KONOHA_SESSION_ID: task.session_id || '',
    KONOHA_WORKSPACE: execCwd
  });

  const { stdout, stderr, exitError } = await runHeadlessCli(cliBin, cliArgs, execCwd, execEnv);
  const duration = formatDuration(Date.now() - startTime);
  const output = (stdout || stderr || (exitError ? exitError.message : '')).trim();
  const isSuccess = !exitError;
  const summary = isSuccess
    ? extractTaskSummary(output)
    : (output ? slicePreservingHeadMiddleTail(output, 500, { markerLabel: 'truncated' }) : '(Task failed with 0 output)');
  const kageScore = isSuccess ? extractKageScore(output) : 0;
  const agentName = detectExecutingAgent(prompt, output);
  const clientName = task.client ? (CLIENT_DISPLAY_NAMES[task.client.toLowerCase()] || task.client) : 'Antigravity Headless CLI';

  await finalizeTaskResult(task, {
    isSuccess,
    summary,
    duration,
    client: clientName,
    agent: agentName,
    tokenReduction: 94.2,
    kageScore
  });
}

function runHeadlessCli(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<{ stdout: string; stderr: string; exitError: Error | null }> {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, env, timeout: 45 * 60 * 1000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || ''), exitError: err instanceof Error ? err : null });
    });
  });
}

async function executeTask(task: PromptQueueTask): Promise<void> {
  const prompt = (task.prompt || '').trim();

  const guardrailViolation = loadPrimitives().checkCommandGuardrails(prompt);
  if (guardrailViolation) {
    await rejectSafetyViolation(task, `Blocked: Command rejected by Konoha safety guardrails: ${guardrailViolation.reason}`);
    return;
  }

  if (isOperationalCommand(prompt)) {
    await runOperationalTask(task, prompt);
    return;
  }

  await runAiCodingTask(task, prompt);
}
