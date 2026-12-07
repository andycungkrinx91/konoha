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
}

function _processTranscriptLine(line: string, state: TranscriptInputState): void {
  if (!line.trim()) return;
  try {
    const record = JSON.parse(line) as { type?: string; source?: string; content?: string; text?: string } | null;
    if (record && record.type === 'USER_INPUT') {
      state.lastInput = record.content || record.text || null;
      state.hasResponseAfterInput = false;
    } else if (record && (record.type === 'PLANNER_RESPONSE' || record.source === 'MODEL')) {
      state.hasResponseAfterInput = true;
    }
  } catch (_) {
    // ignore parsing errors for corrupted or partial lines
  }
}

async function getLastUserInput(transcriptPath: string | null | undefined): Promise<{ lastInput: string | null; isNewInput: boolean }> {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return { lastInput: null, isNewInput: false };
  }
  return new Promise((resolve) => {
    const fileStream = fs.createReadStream(transcriptPath);
    const rl = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity
    });

    const state: TranscriptInputState = { lastInput: null, hasResponseAfterInput: false };
    rl.on('line', (line: string) => _processTranscriptLine(line, state));

    rl.on('close', () => {
      resolve({ lastInput: state.lastInput, isNewInput: state.lastInput !== null && !state.hasResponseAfterInput });
    });

    fileStream.on('error', () => {
      rl.close();
      resolve({ lastInput: null, isNewInput: false });
    });
  });
}

// Transcript state uses canonical JSONL records; routing uses structured MCP args.
const SELF_NUDGE = {
  injectSteps: [
    {
      ephemeralMessage:
        "A user prompt or conversation resume action has been received. User instructions and constraints arrive via canonical JSONL transcript context / <USER_REQUEST>. Execute the Konoha orchestration workflow immediately via direct structured MCP tool arguments (sannin/genin/kage/chunin/jonin/anbu/tokubetsu-jonin/akatsuki/yamanaka). Preserve any `/konoha ` prefix when calling `konoha.sannin`. Whenever `konoha.sannin` returns `status: \"awaiting_human\"` (Gate 1 or Gate 2), STOP immediately, display `picker.preview`, call `picker.tool` (`ask_question` / native picker) or surface `picker.url`, and resume ONLY via `konoha.sannin({ task_dir, choice, refinement })` with the user's answer verbatim. Keep @advisor running idle from turn 0 to watch all agents against Plan, TODOs, and User Goals and steer drifted agents directly. Adopt High Effort + Instruct Style base personality: strictly NO conversational filler ('hmmmm', 'let me', 'wait - but'), lead with direct action, strictly no lies, zero hallucination. Delivery requires Kage review (>=98% confidence, 0 slop findings) and @advisor approval review before delivery sign-off. The original task remains authoritative; follow-ups refine it. Never drop or replace the original goal."
    }
  ]
};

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
  } catch (_) {
    /* intentional fallback: queue failure must never crash prompt hook */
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

    const { lastInput, isNewInput } = await getLastUserInput(transcriptPath);
    const isScopedKonoha = isKonohaInvocationPrompt(lastInput) || isKonohaSessionActive(context);
    if (!isScopedKonoha || !isNewInput || !isConfirmedSelf(transcriptPath)) {
      process.exit(0);
    }

    const nudge = JSON.parse(JSON.stringify(SELF_NUDGE)) as { injectSteps: Array<{ ephemeralMessage: string }> };
    const pendingInboxMsg = _peekPendingInboxMessage();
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
