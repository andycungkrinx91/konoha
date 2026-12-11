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
import { loadHookBaseOptional, type HookBaseHost } from '../../host_bridges.js';
import { upsertActiveWorkflowSession } from './active_sessions.js';

interface HookStdinPayload extends Record<string, unknown> {
  prompt?: unknown;
  user_prompt?: unknown;
  userPrompt?: unknown;
  message?: unknown;
  content?: unknown;
  lastUserInput?: unknown;
}

function loadHookBase(): HookBaseHost | null {
  return loadHookBaseOptional();
}

export const REMINDER = [
  '[konoha] Scoped Workflow Contract (active when invoked via `/konoha <prompt>` or `/<subagent-name> <prompt>`):',
  'For `/konoha <prompt>`: preserve the `/konoha ` prefix when calling `konoha.sannin` (`prompt: "/konoha ..."`), and execute Konoha Main Orchestrator -> Sannin -> Kage -> applicable LangGraph workflow -> agent delegation -> governance & verification -> Final Gate -> delivery.',
  'HITL Gate Rule (Gate 1 Plan Approval & Gate 2 Delivery Sign-Off): whenever `konoha.sannin` returns `status: "awaiting_human"` (or `hitlPending: true` / `hitl_gate`), STOP immediately, render `picker.preview` and invoke `picker.tool` with `picker.call` (or surface `picker.url`), and resume ONLY via `konoha.sannin({ task_dir, choice, refinement })` with the user answer verbatim (never omit `choice` or skip Gate 1/Gate 2).',
  'For `/<subagent-name> <prompt>`: execute ONLY the requested subagent directly according to its specialization (do NOT route through Sannin or full SDLC workflow), followed by mandatory Kage review before delivery.',
  'For normal messages without `/konoha` or `/<subagent-name>`: preserve the AI client native behavior without Konoha interception.',
  'Within Konoha workflows: call konoha.find_skill and konoha.get_skill BEFORE planning/coding; code search via konoha code_search/code_symbol/code_impact; bounded file tools via konoha.read_file_head/range/file_info/get_file_structure/token_efficient_grep/find_files_clean; prefix shell commands with rtk <cmd>; whenever konoha.sannin returns status="spawn_pending", spawn EVERY listed specialist via its exact spawn_directive (never write project code inline during spawn_pending); run aislop_scan / konoha.anti_slop (scan-only, 0 findings, 100/100; fix manually) before reporting;',
  '[TODO SYNC] Keep client native TODOs and walkthrough synchronized on every transition using client_todo_directive (TodoWrite/todowrite/update_plan/todo_write/task.md); on 100k input-token quota LangGraph compaction, resume directly from LATEST CONDITION CHECKPOINT;',
  'completion requires kage review (confidence >= 98%, ai_slop_findings = 0, aislop score 100/100) and @advisor approval review before final delivery sign-off. Keep @advisor idle from turn 0 (<= 8,192 tok/turn) to watch plan/TODO/goal compliance and directly steer drifted agents.'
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

function shouldSkipHookReminder(env: NodeJS.ProcessEnv): boolean {
  if (env.KONOHA_MANAGED_CONTEXT === '1' || env.KONOHA_TASK_ID || env.KONOHA_ACTIVE_SESSION === '1') {
    return false;
  }
  const hb = loadHookBase();
  if (!hb || process.stdin.isTTY) return false;
  let rawStdin = '';
  try {
    rawStdin = fs.readFileSync(0, 'utf-8').trim();
  } catch (err: unknown) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'EAGAIN' || code === 'EOF' || code === 'EINVAL') return false;
    throw err;
  }
  if (!rawStdin) return false;
  const parsed = parseHookStdinJson(rawStdin);
  if (!parsed) return false;
  const userPrompt = parsed.prompt || parsed.user_prompt || parsed.userPrompt || parsed.message || parsed.content || parsed.lastUserInput;
  const isCmd = typeof userPrompt === 'string' && hb.isKonohaInvocationPrompt(userPrompt);
  const isSession = hb.isKonohaSessionActive(parsed);
  if (isCmd || isSession) {
    try {
      const sessionId = typeof parsed.session_id === 'string'
        ? parsed.session_id
        : (typeof parsed.sessionId === 'string' ? parsed.sessionId : '');
      const projectPath = typeof parsed.cwd === 'string'
        ? parsed.cwd
        : (typeof parsed.project_path === 'string'
          ? parsed.project_path
          : (typeof parsed.projectPath === 'string' ? parsed.projectPath : ''));
      const taskDir = typeof parsed.task_dir === 'string'
        ? parsed.task_dir
        : (typeof parsed.taskDir === 'string' ? parsed.taskDir : '');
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
    } catch { /* best-effort session marker */ }
  }
  return !isCmd && !isSession;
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
  if (shouldSkipHookReminder(env)) {
    process.exit(0);
  }

  void detectActiveHookClient(env);

  if (env.COMMANDCODE_HOOK_EVENT === 'SessionStart' || env.COMMANDCODE_HOOK_EVENT === 'UserPromptSubmit') {
    process.stdout.write(JSON.stringify({
      suppressOutput: true,
      hookSpecificOutput: {
        hookEventName: env.COMMANDCODE_HOOK_EVENT,
        additionalContext: REMINDER
      }
    }) + '\n');
    process.exit(0);
  }

  process.stdout.write(REMINDER + '\n');
}

const isCliEntrypoint = (
  require.main === module
  || Boolean(require.main && /[\\/]workflow_reminder\.js$/.test(require.main.filename))
) && !process.env.KONOHA_DISABLE_CLI_AUTO_RUN;

if (isCliEntrypoint) {
  runWorkflowReminder();
}
