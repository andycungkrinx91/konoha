/**
 * `/konoha` slash command deployment.
 *
 * A slash command is a client-side prompt template, not a server route: the
 * MCP server cannot register one. Each client reads prompt files from its own
 * directory, so `/konoha` only exists in a client whose directory Konoha writes.
 *
 * Fail closed: a client is written only when its prompt-file contract is
 * confirmed from that client's installed bundle and its config root already
 * exists. Presence of the config root is the gate — a root that is absent is
 * never created, so a client the user does not run receives nothing. `pi` and
 * `antigravity` expose commands only through their own plugin/extension
 * packaging, which Konoha cannot author safely, so they are reported as
 * unsupported instead of being given a file that may never load.
 */

import * as fs from 'fs';
import * as path from 'path';

const COMMAND_NAME = 'konoha';

// Ownership marker. Konoha rewrites only a file carrying this line, so a user
// file is never clobbered and a reworded body never makes our own file look
// user-authored. Same convention as agent profiles (`generated_by: konoha`).
const KONOHA_COMMAND_MARKER = /^generated_by:\s*konoha\s*$/m;

const KONOHA_COMMAND_BODY = `---
description: Run the Konoha multi-agent workflow for this request
generated_by: konoha
agent: konoha-workflow
---

/konoha $ARGUMENTS

Run the Konoha workflow for: $ARGUMENTS

1. Skills first: call \`konoha.find_skill\` and \`konoha.get_skill\` for the task domain BEFORE planning or editing code.
2. Classify & Triage: Website build intent (build/create/scaffold/make + website, web app, landing page, UI, frontend, dashboard, storefront, portfolio, or a named framework) is Branch B; everything else is Branch A.
3. Branch A: call \`konoha.sannin\` first with \`prompt: "/konoha $ARGUMENTS"\` (preserve the \`/konoha\` prefix) for triage, Gate 1 Plan Approval, and the resolved task dir, then delegate to specialists (\`genin\`, \`kage\`, \`jonin\`, \`anbu\`, \`chunin\`, \`yamanaka\`, \`akatsuki\`, \`tokubetsu_jonin\`).
4. Branch B: call \`konoha.sannin\` first with \`prompt: "/konoha $ARGUMENTS"\` (preserve the \`/konoha\` prefix) for triage and Gate 1 Plan Approval, call \`konoha.build_from_text\` (or \`build_from_source\` for mockups), load \`jonin-skill\` references via \`konoha.get_skill\`, then delegate to \`konoha.jonin\`.
5. Mandatory Lazy Spawning & Delegation: whenever \`konoha.sannin\` returns \`status: "spawn_pending"\`, you MUST spawn EVERY listed specialist via its exact \`spawn_directive\` (client native subagent tool or \`rtk konoha run-agent ... --execute\`). NEVER write project code inline during \`spawn_pending\`.
6. Mandatory RTK & Bounded Tools: use \`konoha.code_search\`, \`konoha.find_files_clean\`, \`konoha.read_file_head\`, \`konoha.read_file_range\`, and \`konoha.token_efficient_grep\` (never raw \`cat\`/\`grep\`/\`find\`/\`ls\`). Prefix shell commands with \`rtk <cmd>\`.
7. Mandatory Aislop & Gate 2: before reporting completion, run \`aislop_scan\` / \`konoha.anti_slop\` (scan-only, 0 findings, 100/100; fix manually), record validation evidence via \`konoha.report_from_agent\`, then call \`konoha.sannin({ task_dir })\` for Kage review (>=98% confidence) and Gate 2 delivery sign-off. Do NOT conclude before Gate 2 completes.
8. HITL Gate Rule (Gate 1 Plan Approval & Gate 2 Delivery Sign-Off): whenever \`konoha.sannin\` returns \`status: "awaiting_human"\` (or \`hitlPending: true\` / \`hitl_gate\`), STOP immediately. For \`transport: native_tool\`, invoke \`picker.tool\` with \`picker.call\` first; print \`picker.preview\` or surface \`picker.url\` only when that tool is unavailable. For \`transport: chat_choice\`, print numbered options in the chat and wait for the human's reply. Then resume ONLY by passing the user's exact answer via \`konoha.sannin({ task_dir, choice, refinement })\`. Never omit \`choice\` on a pending gate or auto-skip Gate 1 or Gate 2.

If the request is empty, ask what to build or fix and stop.
`;

// Migration: the first 2.2.23 build shipped this body without the marker, so a
// file it wrote would otherwise read as user-owned and never upgrade again.
// Derived, not duplicated; drop once no markerless file is in the field.
const LEGACY_COMMAND_BODY = KONOHA_COMMAND_BODY.replace('generated_by: konoha\n', '');

// Prompt-file contract per client, confirmed from the installed bundle:
//   claudecode  ~/.local/share/claude/versions/<v>  -> `.claude/commands/`
//   cursor      cursor-agent bundle                 -> `.cursor/commands/`
//   opencode    opencode binary                     -> `<config>/opencode/command/`
//   commandcode dist/bundled/.../custom-slash-commands.md -> `~/.commandcode/commands/`
//   codex + omp omp's prompt loader reads `~/.codex/prompts`, so one file serves both
// Each client also has a project form. Two are documented in the installed
// bundle and were read there: command-code's reference lists
// `.commandcode/commands/` beside the user directory, and omp's loader lists
// `.codex/prompts/` beside `~/.codex/prompts`. The other three are the
// documented project path of the same client but were not read out of the
// bundle, so they carry the same assumption as the user path above.
// `projectDir` is set only where the project shape differs (opencode).
const COMMAND_TARGETS = Object.freeze([
  { client: 'claudecode', configRoot: '.claude', dir: ['.claude', 'commands'] },
  { client: 'cursor', configRoot: '.cursor', dir: ['.cursor', 'commands'] },
  { client: 'opencode', configRoot: path.join('.config', 'opencode'), dir: ['.config', 'opencode', 'command'], projectDir: ['.opencode', 'command'] },
  { client: 'commandcode', configRoot: '.commandcode', dir: ['.commandcode', 'commands'] },
  { client: 'codex', configRoot: '.codex', dir: ['.codex', 'prompts'], alsoServes: ['omp'] }
]);

const UNSUPPORTED_CLIENTS = Object.freeze([
  { client: 'pi', reason: 'pi loads commands only through its extension packaging; no prompt directory is exposed' },
  { client: 'antigravity', reason: 'antigravity loads commands only from installed plugins; no user prompt directory is exposed' }
]);

function resolveHome(home: unknown): string {
  return home || process.env.HOME || process.env.USERPROFILE || require('os').homedir();
}

/**
 * Classifies a command file without touching it.
 * @returns {{present?:true, unchanged?:true, skip?:string}}
 */
interface CommandFileState {
  present?: boolean;
  unchanged?: true;
  skip?: string;
}

function inspectCommandFile(file: string): CommandFileState {
  if (!fs.existsSync(file)) return { present: false };
  const current = fs.readFileSync(file, 'utf8');
  if (current === KONOHA_COMMAND_BODY) return { present: true, unchanged: true };
  if (current === LEGACY_COMMAND_BODY) return { present: true };
  if (!KONOHA_COMMAND_MARKER.test(current)) return { skip: `user-owned ${file} left untouched` };
  return { present: true };
}

/**
 * Writes Konoha's command file unless a user authored one there. Konoha's own
 * file is rewritten so upgrades land.
 * @returns {{unchanged?:true, skip?:string}}
 */
function writeCommandFile(file: string): CommandFileState {
  const state = inspectCommandFile(file);
  if (state.skip || state.unchanged) return state;
  fs.writeFileSync(file, KONOHA_COMMAND_BODY, { encoding: 'utf8', mode: 0o644 });
  return {};
}

function recordDeployment(
  target: Record<string, unknown>,
  scope: string,
  file: string,
  outcome: CommandFileState,
  ctx: Record<string, any>
): void {
  if (outcome.skip) {
    ctx.skipped.push({ client: target.client, scope, reason: outcome.skip });
    return;
  }
  const unchanged = outcome.unchanged ? { unchanged: true } : {};
  ctx.deployed.push({ client: target.client, scope, path: file, ...unchanged });
  for (const alias of (target.alsoServes as string[] | undefined) || []) {
    ctx.deployed.push({ client: alias, scope, path: file, sharedWith: target.client, ...unchanged });
  }
}

// The client's own config root is the only signal that the client is installed,
// so it gates both scopes: a project copy is written only for a client whose
// global root exists. That keeps `--project` from scattering command files into
// repositories for clients the user does not run.
function deployScope(
  target: Record<string, unknown>,
  { scope, base, segments }: { scope: string; base: string; segments: string[] },
  ctx: Record<string, any>
): void {
  const { options, home } = ctx;
  if (!options.force && !fs.existsSync(path.join(String(home), String(target.configRoot)))) {
    ctx.skipped.push({ client: target.client, scope, reason: `${target.configRoot} not present for this user` });
    return;
  }
  const file = path.join(base, ...segments, `${COMMAND_NAME}.md`);
  if (options.statusOnly) {
    const state = inspectCommandFile(file);
    recordDeployment(target, scope, file, state.present ? state : { skip: `no command file at ${file}` }, ctx);
    return;
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    recordDeployment(target, scope, file, writeCommandFile(file), ctx);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    ctx.skipped.push({ client: target.client, scope, reason: `${e.code || 'error'}: ${e.message}` });
  }
}

// `--client=<x>` must narrow the command layer too. A target is selected when
// its own client, or a client it also serves, was requested.
function isSelected(target: Record<string, unknown>, options: Record<string, unknown>): boolean {
  const wanted = options.clients;
  if (!wanted) return true;
  const wantedList = wanted as string[];
  return [target.client, ...((target.alsoServes as string[] | undefined) || [])].some((name) =>
    wantedList.includes(String(name))
  );
}

function deployTarget(target: Record<string, unknown>, ctx: Record<string, any>): void {
  const { options, home } = ctx;
  if (!isSelected(target, options)) return;
  deployScope(target, { scope: 'user', base: String(home), segments: target.dir as string[] }, ctx);
}

/**
 * @param {object} [options]
 * @param {string} [options.home] overrides HOME (tests)
 * @param {string[]|null} [options.clients] restrict to these client names (init's `--client`)
 * @param {string|null} [options.projectRoot] also deploy the project-scoped copy
 * @param {boolean} [options.force] write even when the client config root is missing
 * @param {boolean} [options.statusOnly] report what is installed without writing (doctor)
 * @returns {{deployed: Array<{client:string,scope:string,path:string}>, skipped: Array<{client:string,scope:string,reason:string}>}}
 */
function deployKonohaCommands(options: Record<string, unknown> = {}): Record<string, unknown> {
  const home = resolveHome(options.home);
  const deployed: Record<string, unknown>[] = [];
  const skipped: Record<string, unknown>[] = [];
  const ctx = { options, home, deployed, skipped };
  for (const target of COMMAND_TARGETS) deployTarget(target, ctx);
  for (const entry of UNSUPPORTED_CLIENTS) {
    const wanted = options.clients as string[] | undefined;
    if (wanted && !wanted.includes(entry.client)) continue;
    skipped.push({ client: entry.client, scope: 'user', reason: entry.reason });
  }
  return { deployed, skipped };
}

export {
  COMMAND_NAME,
  KONOHA_COMMAND_BODY,
  LEGACY_COMMAND_BODY,
  COMMAND_TARGETS,
  UNSUPPORTED_CLIENTS,
  deployKonohaCommands
};
