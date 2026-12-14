#!/usr/bin/env node
/**
 * src/workflow/sannin-orchestrator/workflow_reminder.ts — Konoha workflow re-engagement hook.
 *
 * Dual-mode output:
 *  - Claude Code (UserPromptSubmit / SessionStart): plain text on stdout is
 *    added to the model context — covers every prompt and resumed/compacted
 *    sessions.
 *  - Command Code (SessionStart): prints the JSON envelope with
 *    `additionalContext` (detected via COMMANDCODE_HOOK_EVENT=SessionStart).
 *
 * The reminder re-engages the Konoha workflow ONLY inside active `/konoha`
 * or `/<subagent-name>` sessions (including resumed/compacted/cleared turns),
 * leaving normal non-Konoha prompts unintercepted.
 */

import * as fs from 'node:fs';
import { swallow } from '@konoha/kernel';
import { loadHookBaseOptional, type HookBaseHost } from '../../host_bridges.js';
import { upsertActiveWorkflowSession, resolveWorkflowReminderOutput } from './active_sessions.js';

interface HookStdinPayload extends Record<string, unknown> {
  prompt?: unknown;
  user_prompt?: unknown;
  userPrompt?: unknown;
  message?: unknown;
  content?: unknown;
  lastUserInput?: unknown;
  source?: unknown;
  reason?: unknown;
  hook_event_name?: unknown;
}

function loadHookBase(): HookBaseHost | null {
  return loadHookBaseOptional();
}

export const REMINDER = [
  '[konoha] /konoha or /<ninja> active:',
  'Call find_skill+get_skill first, then sannin({prompt:"/konoha ..."}).',
  'On awaiting_human (Gate 1/2): STOP, render picker.preview/picker.tool, resume via sannin({task_dir,choice,refinement}).',
  'On spawn_pending: spawn EVERY specialist via spawn_directive (never code inline).',
  'Use konoha bounded file/code tools + rtk <cmd>, aislop_scan 100/100, report_from_agent, then sannin({task_dir}) for Kage (>=98%) + Gate 2.'
].join(' ');

function parseHookStdinJson(rawStdin: string): HookStdinPayload | null {
  try {
    const parsed: unknown = JSON.parse(rawStdin);
    return parsed && typeof parsed === 'object' ? (parsed as HookStdinPayload) : null;
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

interface ReminderContext {
  skip: boolean;
  sessionId: string;
  projectPath: string;
  taskDir: string;
  client: string;
  forceCompactOrResume: boolean;
}

function resolveReminderContext(env: NodeJS.ProcessEnv): ReminderContext {
  const fallbackClient = detectActiveHookClient(env);
  const envForce = env.COMMANDCODE_HOOK_EVENT === 'SessionStart';
  const forcedActive = env.KONOHA_MANAGED_CONTEXT === '1' || Boolean(env.KONOHA_TASK_ID) || env.KONOHA_ACTIVE_SESSION === '1';
  const base: ReminderContext = {
    skip: !forcedActive,
    sessionId: env.KONOHA_SESSION_ID || '',
    projectPath: env.KONOHA_WORKSPACE_ROOT || '',
    taskDir: env.KONOHA_TASK_DIR || '',
    client: fallbackClient !== 'generic' ? fallbackClient : '',
    forceCompactOrResume: envForce
  };
  const hb = loadHookBase();
  if (!hb || process.stdin.isTTY) return base;
  let rawStdin = '';
  try {
    rawStdin = fs.readFileSync(0, 'utf-8').trim();
  } catch (err: unknown) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'EAGAIN' || code === 'EOF' || code === 'EINVAL') return base;
    throw err;
  }
  if (!rawStdin) return base;
  const parsed = parseHookStdinJson(rawStdin);
  if (!parsed) return base;
  const userPrompt = parsed.prompt || parsed.user_prompt || parsed.userPrompt || parsed.message || parsed.content || parsed.lastUserInput;
  const isCmd = typeof userPrompt === 'string' && hb.isKonohaInvocationPrompt(userPrompt);
  const isSession = hb.isKonohaSessionActive(parsed);
  const sessionId = typeof parsed.session_id === 'string'
    ? parsed.session_id
    : (typeof parsed.sessionId === 'string' ? parsed.sessionId : base.sessionId);
  const projectPath = typeof parsed.cwd === 'string'
    ? parsed.cwd
    : (typeof parsed.project_path === 'string'
      ? parsed.project_path
      : (typeof parsed.projectPath === 'string' ? parsed.projectPath : base.projectPath));
  const taskDir = typeof parsed.task_dir === 'string'
    ? parsed.task_dir
    : (typeof parsed.taskDir === 'string' ? parsed.taskDir : base.taskDir);
  const hookEvent = String(parsed.hook_event_name || env.COMMANDCODE_HOOK_EVENT || '');
  const sourceStr = String(parsed.source || parsed.reason || '').toLowerCase();
  const forceCompactOrResume = envForce || hookEvent === 'SessionStart' || /resume|compact|clear/.test(sourceStr);

  if (isCmd || isSession || forcedActive) {
    try {
      if (taskDir || sessionId || projectPath) {
        const hookClient = detectActiveHookClient(env);
        const explicitKonoha = typeof userPrompt === 'string' && /^\s*(?:>\s*)?(?:\/konoha|@konoha|Run the Konoha workflow for:|<command-name>\s*\/konoha\s*<\/command-name>|<command-message>\s*konoha\s*<\/command-message>)/i.test(userPrompt);
        upsertActiveWorkflowSession({
          ...(taskDir ? { taskDir } : {}),
          ...(hookClient && hookClient !== 'generic' ? { client: hookClient } : {}),
          projectPath,
          sessionId,
          phase: 'active',
          status: 'active',
          ...(explicitKonoha ? { explicitKonoha: true } : {}),
          preserveWorkflowFieldsIfPresent: true
        });
      }
    } catch (err) { swallow(err, 'workflow_reminder#upsertActiveSession'); }
  }
  return {
    skip: !forcedActive && !isCmd && !isSession,
    sessionId,
    projectPath,
    taskDir,
    client: fallbackClient !== 'generic' ? fallbackClient : '',
    forceCompactOrResume
  };
}

export function detectActiveHookClient(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COMMANDCODE_HOOK_EVENT) return 'commandcode';
  if (env.ANTIGRAVITY_SESSION || Object.keys(env).some((k) => k.startsWith('AGY_'))) return 'antigravity';
  if (env.CURSOR_SESSION || env.CURSOR_TRACE_ID) return 'cursor';
  if (env.OPENCODE_SESSION) return 'opencode';
  if (env.PI_SESSION || env.PI_DEV) return 'pi';
  if (env.CODEX_SESSION || env.CODEX_SANDBOX) return 'codex';
  if (env.OMP_SESSION || env.OMP_CLIENT || env.ACTIVE_CLIENT === 'omp') return 'omp';
  if (env.CLAUDE_CODE_HOOK || env.CLAUDE_CODE_SESSION) return 'claudecode';
  return 'generic';
}

export function runWorkflowReminder(env: NodeJS.ProcessEnv = process.env): void {
  const ctx = resolveReminderContext(env);
  if (ctx.skip) {
    process.exit(0);
  }

  const resolved = resolveWorkflowReminderOutput({
    taskDir: ctx.taskDir,
    projectPath: ctx.projectPath,
    sessionId: ctx.sessionId,
    client: ctx.client,
    fullReminder: REMINDER,
    forceCompactOrResume: ctx.forceCompactOrResume
  });
  if (!resolved.emit || !resolved.text) {
    process.exit(0);
  }

  if (env.COMMANDCODE_HOOK_EVENT === 'SessionStart' || env.COMMANDCODE_HOOK_EVENT === 'UserPromptSubmit') {
    process.stdout.write(JSON.stringify({
      suppressOutput: true,
      hookSpecificOutput: {
        hookEventName: env.COMMANDCODE_HOOK_EVENT,
        additionalContext: resolved.text
      }
    }) + '\n');
    process.exit(0);
  }

  process.stdout.write(resolved.text + '\n');
}

const isCliEntrypoint = (
  require.main === module
  || Boolean(require.main && /[\\/]workflow_reminder\.js$/.test(require.main.filename))
) && !process.env.KONOHA_DISABLE_CLI_AUTO_RUN;

if (isCliEntrypoint) {
  runWorkflowReminder();
}
