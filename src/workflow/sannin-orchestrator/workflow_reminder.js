#!/usr/bin/env node
/**
 * src/workflow/sannin-orchestrator/workflow_reminder.js — Konoha workflow re-engagement hook.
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


const fs = require('fs');

function loadHookBase() {
  const candidates = [
    './dist/hook-base',
    '../../../dist/hook-base',
    './hook-base',
    '../../hook-base'
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (err) {
      const msg = err && err.message ? String(err.message) : '';
      const isMissing = err && (err.code === 'MODULE_NOT_FOUND' || msg.includes('Compiled TypeScript output is missing'));
      if (!isMissing) throw err;
    }
  }
  return null;
}

const REMINDER = [
  '[konoha] Scoped Workflow Contract (active when invoked via `/konoha <prompt>` or `/<subagent-name> <prompt>`):',
  'For `/konoha <prompt>`: preserve the `/konoha ` prefix when calling `konoha.sannin` (`prompt: "/konoha ..."`), and execute Konoha Main Orchestrator -> Sannin -> Kage -> applicable LangGraph workflow -> agent delegation -> governance & verification -> Final Gate -> delivery.',
  'HITL Gate Rule (Gate 1 Plan Approval & Gate 2 Delivery Sign-Off): whenever `konoha.sannin` returns `status: "awaiting_human"` (or `hitlPending: true` / `hitl_gate`), STOP immediately, render `picker.preview` and invoke `picker.tool` with `picker.call` (or surface `picker.url`), and resume ONLY via `konoha.sannin({ task_dir, choice, refinement })` with the user answer verbatim (never omit `choice` or skip Gate 1/Gate 2).',
  'For `/<subagent-name> <prompt>`: execute ONLY the requested subagent directly according to its specialization (do NOT route through Sannin or full SDLC workflow), followed by mandatory Kage review before delivery.',
  'For normal messages without `/konoha` or `/<subagent-name>`: preserve the AI client native behavior without Konoha interception.',
  'Within Konoha workflows: call konoha.find_skill first; code search via konoha code_search/code_symbol/code_impact; bounded file tools via konoha.read_file_head/range/file_info/get_file_structure/token_efficient_grep/find_files_clean;',
  '[TODO SYNC] Keep client native TODOs and walkthrough synchronized on every transition using client_todo_directive (TodoWrite/todowrite/update_plan/todo_write/task.md); on 100k input-token quota LangGraph compaction, resume directly from LATEST CONDITION CHECKPOINT;',
  'completion requires kage review (confidence >= 98%, ai_slop_findings = 0, aislop score 100/100) and @advisor approval review before final delivery sign-off. Keep @advisor idle from turn 0 (<= 8,192 tok/turn) to watch plan/TODO/goal compliance and directly steer drifted agents.'
].join(' ');

// Check if stdin provides a UserPromptSubmit/SessionStart payload without `/konoha` or `/<subagent-name>`
let shouldSkipReminder = false;
try {
  const hb = loadHookBase();
  if (process.env.KONOHA_MANAGED_CONTEXT === '1' || process.env.KONOHA_TASK_ID || process.env.KONOHA_ACTIVE_SESSION === '1') {
    shouldSkipReminder = false;
  } else if (hb && !process.stdin.isTTY) {
    const rawStdin = fs.readFileSync(0, 'utf-8').trim();
    if (rawStdin) {
      const parsed = JSON.parse(rawStdin);
      const userPrompt = parsed && (parsed.prompt || parsed.user_prompt || parsed.userPrompt || parsed.message || parsed.content || parsed.lastUserInput);
      const isCmd = typeof userPrompt === 'string' && hb.isKonohaInvocationPrompt(userPrompt);
      const isSession = parsed && hb.isKonohaSessionActive(parsed);
      if (!isCmd && !isSession) {
        shouldSkipReminder = true;
      }
    }
  }
} catch (_) { /* non-blocking check */ }

if (shouldSkipReminder) {
  process.exit(0);
}

// Detect active client for hook-specific output format (retained for future client-specific formatting)
const _activeClient = (() => {
  if (process.env.COMMANDCODE_HOOK_EVENT) return 'commandcode';
  if (process.env.ANTIGRAVITY_SESSION || Object.keys(process.env).some(k => k.startsWith('AGY_'))) return 'antigravity';
  if (process.env.CURSOR_SESSION || process.env.CURSOR_TRACE_ID) return 'cursor';
  if (process.env.OPENCODE_SESSION) return 'opencode';
  if (process.env.PI_SESSION || process.env.PI_DEV) return 'pi';
  if (process.env.CODEX_SESSION || process.env.CODEX_SANDBOX) return 'codex';
  if (process.env.OMP_SESSION || process.env.OMP_CLIENT || process.env.ACTIVE_CLIENT === 'omp') return 'omp';
  if (process.env.CLAUDE_CODE_HOOK || process.env.CLAUDE_CODE_SESSION) return 'claudecode';
  return 'generic';
})();

// Command Code hook mode: emit the SessionStart JSON envelope so the
// reminder is injected as first-turn context (startup, resume, clear).
if (process.env.COMMANDCODE_HOOK_EVENT === 'SessionStart') {
  process.stdout.write(JSON.stringify({
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: REMINDER
    }
  }) + '\n');
  process.exit(0);
}

// Universal output: active Konoha sessions across all clients receive the
// scoped workflow reminder on stdout.
process.stdout.write(REMINDER + '\n');
