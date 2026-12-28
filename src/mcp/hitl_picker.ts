'use strict';

/**
 * src/mcp/hitl_picker.ts — Interactive picker binding for HITL gates.
 *
 * A gate is a decision, not a paragraph. Printing "1. approve / 2. reject" and
 * asking the human to retype a label makes the human do the client's UI work,
 * and it loses the answer to typos. Every harness Konoha deploys into already
 * has some way to ask a structured question; this module names that mechanism
 * per client so a gate payload can hand the client a control instead of prose.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { mapClientName } from '@konoha/kernel';
import type PickerServerMod = require('./hitl_picker_server');
import { formatWorkspacePlanDiagnosticNote } from './workspace_plan';
import {
  GATE1_COMPACT_PLAN_THRESHOLD,
  buildAskQuestionPreview,
  buildGatePreviewMarkdown,
  renderGatePreviewHtml,
  type HitlGatePromptLike
} from './gate_payload';

export interface PickerOption {
  label: string;
  description?: string;
  accepts_text?: boolean;
}

export type HitlGatePrompt = HitlGatePromptLike;

export interface PickerBindingDef {
  transport: 'native_tool' | 'web_picker' | 'chat_choice';
  tool?: 'ask' | 'AskUserQuestion' | 'ask_question';
  includeWebUrl?: boolean;
}

export interface PickerPayload {
  transport: 'native_tool' | 'web_picker' | 'chat_choice';
  submit_tool: 'sannin';
  submit_args: string[];
  custom_choice_label: string | null;
  tool?: string;
  call?: Record<string, unknown>;
  url?: string;
  open_when?: string;
  preview?: string;
  instruction: string;
}

// `src/mcp` is mirrored flat into `~/.konoha/mcp`, so `../../bin` is only right
// in the repo and in `~/.konoha/src/mcp`; the flat copy needs `../bin` and
// `dist/mcp` needs `../../bin`.
const SKILLS_DB_DIR: string = (() => {
  for (const candidate of ['../../bin/lib/paths', '../bin/lib/paths']) {
    try {
      const pathsMod = require(candidate) as { SKILLS_DB_DIR: string };
      return pathsMod.SKILLS_DB_DIR;
    } catch (err) {
      if ((err as { code?: string } | null)?.code !== 'MODULE_NOT_FOUND') {
        process.stderr.write(`[hitl_picker] paths lookup warning: ${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  }
  throw new Error('bin/lib/paths is unreachable; the install is incomplete — re-run `konoha upgrade`.');
})();

/**
 * The session token the web server persists (mode 0600).
 */
function readSessionToken(): string | null {
  try {
    const token = fs.readFileSync(path.join(SKILLS_DB_DIR, 'web_token'), 'utf8').trim();
    return token || null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      process.stderr.write(`[hitl_picker] readSessionToken error: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    return null;
  }
}

/**
 * Derive an HMAC capability scoped to one task directory.
 */
function signTaskDir(taskDir: string | null | undefined, secret?: string | null): string | null {
  const key = secret || readSessionToken();
  if (!key || !taskDir) return null;
  return crypto.createHmac('sha256', key).update(String(taskDir)).digest('hex').slice(0, 32);
}

/**
 * Verify a candidate signature against current or grace-window secrets.
 */
function verifyTaskDirSignature(
  taskDir: string | null | undefined,
  signature: string | null | undefined,
  secrets?: string | null | Array<string | null | undefined>
): boolean {
  if (!signature) return false;
  const rawList = Array.isArray(secrets) ? secrets : [secrets];
  const candidates = rawList.filter((s): s is string => typeof s === 'string' && s.length > 0);
  const supplied = Buffer.from(String(signature), 'utf8');
  return candidates.some((secret) => {
    const expected = signTaskDir(taskDir, secret);
    if (!expected) return false;
    const want = Buffer.from(expected, 'utf8');
    return want.length === supplied.length && crypto.timingSafeEqual(want, supplied);
  });
}

const PICKER_BINDINGS: Readonly<Record<string, PickerBindingDef>> = Object.freeze({
  // Harnesses with a documented structured-question tool. Antigravity uses
  // `ask_question` and also retains the signed web picker fallback link.
  omp: { transport: 'native_tool', tool: 'ask' },
  claudecode: { transport: 'native_tool', tool: 'AskUserQuestion' },
  antigravity: { transport: 'native_tool', tool: 'ask_question', includeWebUrl: true },
  // Harnesses Konoha drives through a file/config surface with no question tool
  // of its own; the Konoha picker page is the control.
  // No question tool in the harness: the native surface is the chat itself, so
  // the gate renders as numbered options the human answers inline. A loopback
  // page is never the first thing the human sees.
  cursor: { transport: 'chat_choice' },
  codex: { transport: 'chat_choice' },
  opencode: { transport: 'chat_choice' },
  commandcode: { transport: 'chat_choice' },
  pi: { transport: 'chat_choice' },
  gemini: { transport: 'chat_choice' }
});

const FALLBACK_BINDING: Readonly<PickerBindingDef> = Object.freeze({ transport: 'chat_choice' });

const VERDICT_ENDPOINT = '/api/v1/hitl/verdict';

function _normalizePickerClient(client?: string | null): string {
  const raw = String(client || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'gemini' || raw === 'gemini-cli' || raw.startsWith('gemini-')) return 'gemini';
  const mapped = mapClientName(raw);
  return mapped ? mapped.toLowerCase() : raw;
}

function resolvePickerBinding(client?: string | null): PickerBindingDef {
  const key = _normalizePickerClient(client);
  return PICKER_BINDINGS[key] || FALLBACK_BINDING;
}

function escapeHtml(value: unknown): string {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineForm(prompt: HitlGatePrompt): string {
  const options = prompt.options || [];
  const gateName = prompt.gate_name || prompt.title || 'HITL Gate';
  const isCompactPlan = Boolean(prompt.gate !== 'gate_2' && prompt.plan_path && typeof prompt.plan === 'string' && prompt.plan.length > GATE1_COMPACT_PLAN_THRESHOLD);
  const previewHtml = isCompactPlan
    ? `<p>Plan artifact: <code>${escapeHtml(prompt.plan_path)}</code></p>`
    : renderGatePreviewHtml(prompt, escapeHtml);
  const radios = options.map((opt) => {
    const desc = !isCompactPlan && opt.description ? ` — ${escapeHtml(opt.description)}` : '';
    return `<label><input type="radio" name="choice" value="${escapeHtml(opt.label)}"> ${escapeHtml(opt.label)}${desc}</label>`;
  }).join('\n');
  const refinement = options.some((opt) => opt.accepts_text)
    ? '<label>Custom instruction <textarea name="refinement"></textarea></label>'
    : '';
  return `<form>\n${previewHtml}\n<fieldset>\n<legend>${escapeHtml(gateName)}</legend>\n${radios}\n</fieldset>\n${refinement}\n</form>`;
}

/** `AskUserQuestion` rejects a header longer than 12 characters. */
function gateHeader(prompt: HitlGatePrompt): string {
  return prompt.gate === 'gate_2' ? 'Gate 2' : 'Gate 1';
}

function buildNativeToolCall(
  prompt: HitlGatePrompt,
  tool: string,
  options: { pickerUrl?: string } = {}
): Record<string, unknown> {
  if (tool === 'ask') {
    return { html: renderInlineForm(prompt), i: `${prompt.gate_name || 'HITL gate'} verdict` };
  }
  if (tool === 'ask_question') {
    return {
      questions: [
        {
          question: buildAskQuestionPreview(prompt, {
            webPickerUrl: options.pickerUrl,
            summaryOnly: prompt.gate !== 'gate_2'
          }),
          options: (prompt.options || []).map((opt) => opt.label),
          is_multi_select: false
        }
      ]
    };
  }
  return {
    questions: [
      {
        question: prompt.question,
        header: gateHeader(prompt),
        multiSelect: false,
        options: (prompt.options || []).map((opt) => ({
          label: opt.label,
          description: opt.description
        }))
      }
    ]
  };
}

function buildPickerUrl({ baseUrl, taskDir }: { baseUrl?: string; taskDir?: string }): string {
  const root = String(baseUrl || '').replace(/\/+$/, '');
  let pageRoot = root;
  try {
    const target = new URL(root);
    target.port = String((Number(target.port) || 80) + 1);
    pageRoot = target.origin;
    const { ensurePickerServer } = require('./hitl_picker_server') as typeof PickerServerMod;
    const server = ensurePickerServer({ port: Number(target.port), host: target.hostname });
    if (!server) throw new Error(`cannot bind ${target.host}`);
  } catch (err) {
    // stdout is MCP framing, so the diagnosis goes to stderr.
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[konoha picker] ${msg}\n`);
  }
  const query = new URLSearchParams();
  if (taskDir) query.set('task_dir', taskDir);
  const signature = signTaskDir(taskDir);
  if (signature) query.set('sig', signature);
  const suffix = query.toString();
  return `${pageRoot}/api/v1/hitl/picker${suffix ? `?${suffix}` : ''}`;
}

function buildPickerBinding(
  prompt: HitlGatePrompt,
  options: { client?: string | null; baseUrl?: string; taskDir?: string } = {}
): PickerPayload {
  const binding = resolvePickerBinding(options.client);
  const pickerUrl = (binding.transport === 'chat_choice')
    ? undefined
    : ((binding.transport !== 'native_tool' || binding.includeWebUrl) ? buildPickerUrl(options) : undefined);
  const pickerCall = (binding.transport === 'native_tool' && binding.tool)
    ? buildNativeToolCall(prompt, binding.tool, { pickerUrl })
    : undefined;
  const isCompactNativePlan = Boolean(
    binding.transport === 'native_tool'
    && prompt.gate !== 'gate_2'
    && typeof prompt.plan === 'string'
    && prompt.plan.length > GATE1_COMPACT_PLAN_THRESHOLD
    && prompt.plan_path
    && prompt.workspace_plan_reason !== 'unmarked_user_plan_exists'
  );
  const compactWsLine = prompt.workspace_plan_path
    ? `\n- **Workspace Plan:** \`${prompt.workspace_plan_path}\``
    : (() => {
        const note = formatWorkspacePlanDiagnosticNote(prompt.workspace_plan_reason, prompt.workspace_plan_existing_path);
        return note ? `\n- **Workspace Plan:** ${note}` : '';
      })();
  const preview = isCompactNativePlan
    ? `### Gate 1 · Plan Review — Plan Approval Required\n- **Plan Artifact:** \`${prompt.plan_path}\`${compactWsLine}${pickerUrl ? `\n- **Web picker:** ${pickerUrl}` : ''}`
    : buildGatePreviewMarkdown(prompt, {
      webPickerUrl: pickerUrl,
      summaryOnly: binding.transport === 'native_tool'
    });
  let instruction: string;
  if (binding.transport === 'chat_choice') {
    instruction = 'Print options from picker.preview as a numbered list, wait for user answer, and resume with sannin({ task_dir, choice, refinement }). Never open a browser page.';
  } else if (binding.transport !== 'native_tool') {
    instruction = 'Render picker.preview verbatim and surface picker.url; submit via sannin({ task_dir, choice, refinement }).';
  } else if (binding.tool === 'ask') {
    instruction = 'Call ask with picker.call; pass {choice, refinement} to sannin({task_dir, choice, refinement}). Do not print a numbered list.';
  } else if (binding.tool === 'ask_question') {
    instruction = 'Call ask_question with picker.call first; pass choice (+ refinement) to sannin({task_dir, choice, refinement}). Use picker.preview/url only if ask_question is unavailable.';
  } else {
    instruction = `Call ${binding.tool} with picker.call; do not print a numbered list.`;
  }

  const picker: PickerPayload = {
    transport: binding.transport,
    submit_tool: 'sannin',
    submit_args: ['task_dir', 'choice', 'refinement'],
    custom_choice_label: prompt.refinement_option || null,
    preview,
    instruction
  };

  if (binding.transport === 'native_tool' && binding.tool) {
    picker.tool = binding.tool;
    picker.call = pickerCall;
    if (pickerUrl) picker.url = pickerUrl;
  } else {
    picker.url = pickerUrl;
    picker.open_when = 'A gate is pending and this harness has no question tool.';
  }

  return picker;
}

function renderPickerPage(
  prompt: HitlGatePrompt,
  options: { taskDir?: string; signature?: string } = {}
): string {
  const choices = prompt.options || [];
  const taskDir = options.taskDir || '';
  const signature = options.signature || signTaskDir(taskDir) || '';
  const gateName = prompt.gate_name || prompt.title || 'HITL Gate';
  const previewHtml = renderGatePreviewHtml(prompt, escapeHtml);

  const cards = choices.map((opt, index) => {
    const id = `opt-${index}`;
    return `<label class="card" for="${id}">
  <input type="radio" id="${id}" name="choice" value="${escapeHtml(opt.label)}">
  <span class="label">${escapeHtml(opt.label)}</span>
  <span class="desc">${escapeHtml(opt.description || '')}</span>
</label>`;
  }).join('\n');

  const needsText = choices.some((opt) => opt.accepts_text);

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(gateName)}</title>
<style>
:root{color-scheme:dark light}
body{margin:0;padding:2rem 1rem;font:16px/1.5 system-ui,sans-serif;background:#0f172a;color:#f8fafc}
main{max-width:44rem;margin:0 auto}
h1{font-size:1.15rem;letter-spacing:.02em;margin:0 0 .35rem}
p.q{margin:0 0 1.25rem;color:#cbd5e1}
.preview{border:1px solid #334155;border-radius:.75rem;padding:1rem;margin:0 0 1.4rem;background:#111827}
.preview-head{border-bottom:1px solid #334155;padding-bottom:.7rem;margin-bottom:.85rem}
.preview-head h2{font-size:1rem;margin:0 0 .45rem;color:#fbbf24;text-decoration:underline;text-underline-offset:4px}
.meta{display:flex;flex-wrap:wrap;gap:.4rem;font-size:.8rem}
.pill{display:inline-block;padding:.15rem .5rem;border-radius:999px;border:1px solid #334155;background:#0f172a;color:#cbd5e1;font-family:ui-monospace,monospace;font-size:.78rem;word-break:break-all}
.pill.warn{border-color:#d97706;color:#fbbf24}
.preview-sec{margin-top:.85rem}
.preview-sec h3{font-size:.85rem;text-transform:uppercase;letter-spacing:.04em;color:#94a3b8;margin:0 0 .35rem}
.pre-plan{margin:0;padding:.7rem;border-radius:.5rem;border:1px solid #1e293b;background:#0f172a;color:#e2e8f0;font:13px/1.45 ui-monospace,monospace;white-space:pre-wrap;word-break:break-word}
.preview-list{margin:0;padding-left:1.2rem;color:#cbd5e1;font-size:.88rem}
.preview-list li{margin:.25rem 0;word-break:break-word}
.card{display:block;border:1px solid #334155;border-radius:.6rem;padding:.85rem 1rem;margin-bottom:.6rem;cursor:pointer}
.card:hover{border-color:#64748b}
.card input{margin-right:.6rem}
.label{font-weight:600}
.desc{display:block;margin:.3rem 0 0 1.6rem;color:#94a3b8;font-size:.9rem}
textarea{width:100%;min-height:4.5rem;margin-top:.5rem;padding:.6rem;border-radius:.5rem;border:1px solid #334155;background:#111827;color:inherit;font:inherit}
button{margin-top:1rem;padding:.65rem 1.4rem;border-radius:.5rem;border:0;background:#22c55e;color:#052e16;font-weight:700;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
#status{margin-top:1rem;color:#94a3b8;min-height:1.4rem}
</style></head>
<body><main>
<h1>${escapeHtml(gateName)}</h1>
<p class="q">${escapeHtml(prompt.question || '')}</p>
${previewHtml}
<form id="picker">
${cards}
${needsText ? '<textarea id="refinement" placeholder="Custom instruction (used only when you pick the free-text option)"></textarea>' : ''}
<button type="submit" id="submit">Submit verdict</button>
<div id="status" role="status" aria-live="polite"></div>
</form>
</main>
<script>
const CONFIG = ${JSON.stringify({ taskDir, signature, endpoint: VERDICT_ENDPOINT }).replace(/</g, '\\u003c')};
const form = document.getElementById('picker');
const statusEl = document.getElementById('status');
const submit = document.getElementById('submit');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const picked = new FormData(form).get('choice');
  const refinementEl = document.getElementById('refinement');
  const refinement = refinementEl ? refinementEl.value.trim() : '';
  if (!picked) { statusEl.textContent = 'Pick an option first.'; return; }
  submit.disabled = true;
  statusEl.textContent = 'Submitting…';
  try {
    const res = await fetch(CONFIG.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_dir: CONFIG.taskDir, choice: picked, refinement, sig: CONFIG.signature })
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.error || ('HTTP ' + res.status));
    statusEl.textContent = 'Verdict submitted: ' + picked + '. You can close this tab.';
  } catch (err) {
    submit.disabled = false;
    statusEl.textContent = 'Failed: ' + err.message;
  }
});
</script>
</body></html>`;
}

export {
  PICKER_BINDINGS,
  VERDICT_ENDPOINT,
  _normalizePickerClient,
  resolvePickerBinding,
  readSessionToken,
  signTaskDir,
  verifyTaskDirSignature,
  buildNativeToolCall,
  renderInlineForm,
  buildPickerUrl,
  buildPickerBinding,
  renderPickerPage
};
