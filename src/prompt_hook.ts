'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { readStdinJson, isConfirmedSelf, isKonohaInvocationPrompt, isKonohaSessionActive } from './hook-base';

type InboxMod = typeof import('./queue/inbox');

interface TranscriptInputState {
  lastInput: string | null;
  hasResponseAfterInput: boolean;
  userInputCount: number;
}

function _processTranscriptLine(line: string, state: TranscriptInputState): void {
  if (!line.trim()) return;
  try {
    const record = JSON.parse(line) as { type?: string; source?: string; content?: string; text?: string } | null;
    if (record && record.type === 'USER_INPUT') {
      state.lastInput = record.content || record.text || null;
      state.hasResponseAfterInput = false;
      state.userInputCount += 1;
    } else if (record && (record.type === 'PLANNER_RESPONSE' || record.source === 'MODEL')) {
      state.hasResponseAfterInput = true;
    }
  } catch (err) {
    if (process.env.KONOHA_DEBUG_HOOKS) {
      process.stderr.write(`[konoha-prompt-hook] _processTranscriptLine error: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
}

async function getLastUserInput(transcriptPath: string | null | undefined): Promise<{ lastInput: string | null; isNewInput: boolean; userInputCount: number }> {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return { lastInput: null, isNewInput: false, userInputCount: 0 };
  }
  return new Promise((resolve) => {
    const fileStream = fs.createReadStream(transcriptPath);
    const rl = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity
    });

    const state: TranscriptInputState = { lastInput: null, hasResponseAfterInput: false, userInputCount: 0 };
    rl.on('line', (line: string) => _processTranscriptLine(line, state));

    rl.on('close', () => {
      resolve({ lastInput: state.lastInput, isNewInput: state.lastInput !== null && !state.hasResponseAfterInput, userInputCount: state.userInputCount });
    });

    fileStream.on('error', () => {
      rl.close();
      resolve({ lastInput: null, isNewInput: false, userInputCount: 0 });
    });
  });
}

// Transcript state uses canonical JSONL records; routing uses structured MCP args.
const SELF_NUDGE = {
  injectSteps: [
    {
      ephemeralMessage:
        'Execute Konoha via structured MCP args (preserve `/konoha ` in `konoha.sannin`). On `status: "awaiting_human"`, STOP, render `picker.preview`, call `picker.tool` (`ask_question`) or surface `picker.url`, and resume ONLY via `sannin({ task_dir, choice, refinement })`. Keep `@advisor` idle from turn 0; ship only after Kage review (>=98%, 0 slop). Lead with direct action, zero filler.'
    }
  ]
};

const PROMPT_HOOK_STATE_TTL_MS = 24 * 60 * 60 * 1000;
const PROMPT_HOOK_STATE_MAX_ENTRIES = 500;

function _shouldEmitTranscriptNudge(transcriptPath: string, userInputCount: number): boolean {
  try {
    const konohaHome = process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(os.homedir(), '.konoha');
    const runtimeDir = path.join(konohaHome, 'runtime');
    const stateFile = path.join(runtimeDir, 'prompt_hook_state.json');
    if (fs.existsSync(runtimeDir) && fs.lstatSync(runtimeDir).isSymbolicLink()) return userInputCount <= 1;
    let state: Record<string, { count: number; updatedAt: number }> = {};
    if (fs.existsSync(stateFile) && !fs.lstatSync(stateFile).isSymbolicLink()) {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (parsed && typeof parsed === 'object') state = parsed as typeof state;
    }
    const now = Date.now();
    const validEntries = Object.entries(state).filter(
      ([, v]) => v && typeof v === 'object' && typeof v.updatedAt === 'number' && (now - v.updatedAt) <= PROMPT_HOOK_STATE_TTL_MS
    );
    if (validEntries.length > PROMPT_HOOK_STATE_MAX_ENTRIES) {
      validEntries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      validEntries.length = PROMPT_HOOK_STATE_MAX_ENTRIES;
    }
    state = Object.fromEntries(validEntries);
    const prev = state[transcriptPath];
    const shouldEmit = !prev || userInputCount <= 1 || userInputCount < prev.count;
    state[transcriptPath] = { count: userInputCount, updatedAt: now };
    fs.mkdirSync(runtimeDir, { recursive: true });
    if (fs.lstatSync(runtimeDir).isSymbolicLink()) return userInputCount <= 1;
    if (fs.existsSync(stateFile) && fs.lstatSync(stateFile).isSymbolicLink()) return userInputCount <= 1;
    const tmpFile = `${stateFile}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    try {
      fs.writeFileSync(tmpFile, JSON.stringify(state), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fs.renameSync(tmpFile, stateFile);
    } catch (writeErr) {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        /* ignore cleanup failure */
      }
      throw writeErr;
    }
    return shouldEmit;
  } catch {
    return userInputCount <= 1;
  }
}

function _peekPendingInboxMessage(): string | null {
  try {
    const konohaDir = process.env.KONOHA_HOME
      ? path.resolve(process.env.KONOHA_HOME)
      : path.join(os.homedir(), '.konoha');
    const candidateDb = process.env.KONOHA_DB_PATH || path.join(konohaDir, 'konoha.db');
    if (candidateDb !== ':memory:' && !fs.existsSync(candidateDb)) return null;

    const inbox = require('./queue/inbox') as InboxMod;
    const pending = inbox.getNextPendingPrompt();
    if (!pending) return null;
    return `[INBOUND PROMPT QUEUE] Task #${pending.id} waiting from ${pending.source}: "${pending.prompt}". Execute via Konoha subagents.`;
  } catch (err) {
    if (process.env.KONOHA_DEBUG_HOOKS) {
      process.stderr.write(`[konoha-prompt-hook] _peekPendingInboxMessage error: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    return null;
  }
}

async function main(): Promise<void> {
  try {
    const context = await readStdinJson();
    if (!context) process.exit(0);

    const transcriptPath = typeof context.transcriptPath === 'string'
      ? context.transcriptPath
      : (typeof context.transcript_path === 'string' ? context.transcript_path : '');
    if (!transcriptPath) process.exit(0);

    const { lastInput, isNewInput, userInputCount } = await getLastUserInput(transcriptPath);
    const isScopedKonoha = isKonohaInvocationPrompt(lastInput) || isKonohaSessionActive(context);
    if (!isScopedKonoha || !isNewInput || !isConfirmedSelf(transcriptPath)) {
      process.exit(0);
    }

    const emitNudge = _shouldEmitTranscriptNudge(transcriptPath, userInputCount);
    const pendingInboxMsg = _peekPendingInboxMessage();
    if (!emitNudge && !pendingInboxMsg) {
      process.exit(0);
    }

    const nudge: { injectSteps: Array<{ ephemeralMessage: string }> } = emitNudge
      ? (JSON.parse(JSON.stringify(SELF_NUDGE)) as { injectSteps: Array<{ ephemeralMessage: string }> })
      : { injectSteps: [] };
    if (pendingInboxMsg) {
      nudge.injectSteps.push({ ephemeralMessage: pendingInboxMsg });
    }
    console.log(JSON.stringify(nudge));
  } catch {
    process.exit(0);
  }
}

const isCliEntrypoint = (
  require.main === module
  || Boolean(require.main && /[\\/]prompt_hook\.js$/.test(require.main.filename))
) && !process.env.KONOHA_DISABLE_CLI_AUTO_RUN;

if (isCliEntrypoint) {
  void main();
}
