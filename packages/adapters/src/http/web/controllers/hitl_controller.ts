'use strict';

/**
 * src/web/controllers/hitl_controller.ts — Interactive HITL picker over HTTP.
 *
 * Two routes:
 *
 *   GET  /api/v1/hitl/picker?task_dir=…&sig=…  → the picker page for the pending gate
 *   POST /api/v1/hitl/verdict                  → `{ task_dir, choice, refinement, sig }`
 *
 * Both authenticate with a per-gate capability signature — an HMAC of the task
 * directory keyed by the persisted session token — because the human opening a
 * link has no cookie jar, and handing them the master token would put it in
 * every transcript and gate payload. The signature is scoped to one directory,
 * so one gate's URL cannot approve another. Both routes are exempted from the
 * cookie check in `src/web_server.js` for that reason; the check happens here.
 *
 * The verdict path is `runSannin`, the same resume entry every other transport
 * uses, so a click and a typed reply land in exactly one place.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

interface WorkflowGatesMod {
  buildGate1Prompt: (status: Record<string, unknown>, taskDir: string, taskId: string, plan?: string, options?: { client?: string }) => string;
  buildGate2Prompt: (status: Record<string, unknown>, taskDir: string, taskId: string, opts: { confidence: number; report?: string; client?: string }) => string;
  parseGateChoice: (choice: unknown, refinement?: unknown) => { action: string } | null;
}

interface HitlPickerMod {
  renderPickerPage: (prompt: unknown, opts: { taskDir: string }) => string;
  verifyTaskDirSignature: (taskDir: string, signature: unknown, secrets: string[]) => boolean;
  VERDICT_ENDPOINT: string;
}

interface WorkflowCommonMod {
  loadWorkflowStatus: (taskDir: string) => unknown;
}

interface ControllersCommonMod {
  sendSafeError: (res: ServerResponse, err: unknown, where: string) => void;
  handleChunkLimit: (chunk: unknown, state: ChunkState, res: ServerResponse | null, req: IncomingMessage) => boolean;
  MAX_BODY_BYTES: number;
}

interface ToolDispatchMod {
  executeTool: (name: string, args: Record<string, unknown>) => Promise<string>;
}

interface ChunkState {
  bytesCount: number;
  destroyed: boolean;
  maxBytes: number;
}

interface GateContext {
  sessionToken?: string | null;
  previousSessionToken?: string | null;
  previousTokenExpiresAt?: number | null;
}

interface HitlRoute {
  parsedUrl: URL;
  pathname: string;
  method: string;
}

interface VerdictBody {
  task_dir?: unknown;
  choice?: unknown;
  refinement?: unknown;
  sig?: unknown;
}

import { requireHostModule } from '../../../host_bridges.js';

const { buildGate1Prompt, buildGate2Prompt, parseGateChoice } = requireHostModule<WorkflowGatesMod>('mcp/workflow_gates');
const { renderPickerPage, verifyTaskDirSignature, VERDICT_ENDPOINT } = requireHostModule<HitlPickerMod>('mcp/hitl_picker');
const { loadWorkflowStatus } = requireHostModule<WorkflowCommonMod>('mcp/workflow_common');
const {
  sendSafeError,
  handleChunkLimit,
  MAX_BODY_BYTES
} = require('./common') as ControllersCommonMod;

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    // The URL carries a capability signature, so nothing may leak it onward.
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
  });
  res.end(html);
}

async function readBody(
  req: IncomingMessage & { _res?: ServerResponse },
  res: ServerResponse | null = null,
  maxBytes: number = MAX_BODY_BYTES
): Promise<VerdictBody | null> {
  const targetRes = res || req._res || null;
  const { BodyParseError } = require('./safety') as { BodyParseError: new (m: string, c?: number) => Error };
  return new Promise((resolve, reject) => {
    let raw = '';
    let settled = false;
    const state: ChunkState = { bytesCount: 0, destroyed: false, maxBytes };
    const settleResolve = (val: VerdictBody | null): void => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const settleReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      // The HMAC is verified only after the whole body is read, so an unbounded buffer
      // here lets an unauthenticated caller exhaust memory before the check runs.
      if (handleChunkLimit(chunk, state, targetRes, req)) raw += chunk;
    });
    req.on('end', () => {
      if (state.destroyed) return settleResolve(null);
      if (!raw) return settleResolve({});
      try {
        settleResolve(JSON.parse(raw) as VerdictBody);
      } catch (err) {
        settleReject(new BodyParseError(err instanceof Error ? err.message : 'Invalid JSON body', 400));
      }
    });
    req.on('error', (err) => {
      settleReject(err);
    });
    req.on('close', () => {
      if (!settled) {
        if (state.destroyed) settleResolve(null);
        else settleReject(new BodyParseError('Request aborted before body completed', 400));
      }
    });
  });
}

function resolveTaskDirPath(candidate: unknown): string | null {
  const raw = String(candidate || '').trim();
  if (!raw) return null;
  return path.resolve(raw);
}

function resolveTaskDir(candidate: unknown): string | null {
  const resolved = resolveTaskDirPath(candidate);
  if (!resolved) return null;
  // A verdict endpoint that accepts any path is a way to make the server read
  // arbitrary workflow state; only directories that actually hold a status file
  // are gates.
  if (!fs.existsSync(path.join(resolved, 'status.json'))) return null;
  return resolved;
}

function _statusFor(taskDir: string): Record<string, unknown> | null {
  const loaded = loadWorkflowStatus(taskDir);
  return loaded && typeof loaded === 'object' ? loaded as Record<string, unknown> : null;
}

function _pendingPrompt(status: Record<string, unknown>, taskDir: string): { interactive_prompt: unknown } | null {
  const taskId = path.basename(taskDir);
  // The LangGraph nodes record the gate in `hitl_gate` and leave `phase` at the
  // node that raised it (`plan`, `review`), so keying off `phase` alone makes
  // every graph-driven gate answer 409 and the picker never renders.
  const pending = status.hitl_gate || status.status;
  const clientOpt = typeof status.client === 'string' && status.client ? status.client : undefined;
  if (
    !status.human_signed_off &&
    (pending === 'pending_human_signoff' || pending === 'delivery_signoff' || pending === 'Gate 2 (Delivery Sign-Off)' || status.phase === 'delivery_signoff')
  ) {
    return JSON.parse(buildGate2Prompt(status, taskDir, taskId, {
      confidence: Number(status.confidence) || 100,
      report: typeof status.report === 'string' ? status.report : undefined,
      ...(clientOpt ? { client: clientOpt } : {})
    })) as { interactive_prompt: unknown };
  }
  if (
    !status.plan_approved &&
    (pending === 'pending_plan_approval' || pending === 'plan_approval' || pending === 'Gate 1 (Plan Approval)' || status.phase === 'plan_approval')
  ) {
    return JSON.parse(buildGate1Prompt(status, taskDir, taskId, undefined, clientOpt ? { client: clientOpt } : undefined)) as { interactive_prompt: unknown };
  }
  return null;
}

function _gateSecrets(ctx: GateContext | null | undefined): string[] {
  if (!ctx) return [];
  const grace = ctx.previousTokenExpiresAt && ctx.previousTokenExpiresAt > Date.now();
  return [ctx.sessionToken, grace ? ctx.previousSessionToken : null].filter(Boolean) as string[];
}

async function handleHitlRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: GateContext | null | undefined,
  route: HitlRoute
): Promise<boolean> {
  const { parsedUrl, pathname, method } = route;
  if (pathname === '/api/v1/hitl/picker' && method === 'GET') {
    const candidateDir = resolveTaskDirPath(parsedUrl.searchParams.get('task_dir'));
    if (!candidateDir) { sendJson(res, 404, { error: 'No pending gate for that task directory.' }); return true; }
    if (!verifyTaskDirSignature(candidateDir, parsedUrl.searchParams.get('sig'), _gateSecrets(ctx))) {
      sendJson(res, 403, { error: 'Forbidden: the picker link is missing or has a stale signature.' });
      return true;
    }
    const taskDir = resolveTaskDir(candidateDir);
    if (!taskDir) { sendJson(res, 404, { error: 'No pending gate for that task directory.' }); return true; }
    const status = _statusFor(taskDir);
    const prompt = status ? _pendingPrompt(status, taskDir) : null;
    if (!prompt) { sendJson(res, 409, { error: 'That task has no pending HITL gate.' }); return true; }
    sendHtml(res, 200, renderPickerPage(prompt.interactive_prompt, { taskDir }));
    return true;
  }

  if (pathname === VERDICT_ENDPOINT && method === 'POST') {
    let body: VerdictBody | null;
    try {
      body = await readBody(req, res);
    } catch (err) {
      sendSafeError(res, err, 'hitl#readBody');
      return true;
    }
    // null when the streaming byte cap already sent 413; reject non-object JSON literals cleanly.
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      if (!res.writableEnded) sendJson(res, 400, { error: 'JSON object body is required.' });
      return true;
    }
    const candidateDir = resolveTaskDirPath(body.task_dir);
    if (!candidateDir) { sendJson(res, 400, { error: 'task_dir must name a task holding a pending gate.' }); return true; }
    if (!verifyTaskDirSignature(candidateDir, body.sig, _gateSecrets(ctx))) {
      sendJson(res, 403, { error: 'Forbidden: this verdict was not submitted from a signed picker page.' });
      return true;
    }
    const taskDir = resolveTaskDir(candidateDir);
    if (!taskDir) { sendJson(res, 400, { error: 'task_dir must name a task holding a pending gate.' }); return true; }
    const choice = parseGateChoice(body.choice, body.refinement);
    if (!choice) { sendJson(res, 400, { error: 'choice is required; submit one of the rendered option labels.' }); return true; }

    // `executeTool` is the graph-aware resume: it applies the verdict and runs
    // on until the workflow parks on the next gate or completes. The synchronous
    // `runSannin` only answers with routing metadata, so a click would leave the
    // workflow frozen and the human staring at a stale page.
    const { executeTool } = requireHostModule<ToolDispatchMod>('mcp/tool_dispatch');
    let payload: unknown = {};
    try {
      const raw = await executeTool('sannin', {
        task_dir: taskDir,
        choice: body.choice,
        refinement: body.refinement
      });
      payload = JSON.parse(raw);
    } catch (err) {
      // The verdict failure can carry a task path; the picker page gets a fixed message.
      sendSafeError(res, err, 'hitl#verdict');
      return true;
    }
    sendJson(res, 200, { ok: true, verdict: choice.action, result: payload });
    return true;
  }

  return false;
}

export { handleHitlRoutes };