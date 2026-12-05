'use strict';

/**
 * Local Client Coding Agent & ACP (Agent Client Protocol) stdio transport for Yamanaka.
 * Executes ACP JSON-RPC sessions (initialize -> session/new -> session/prompt) for
 * ACP-capable harnesses (agy, command-code) and headless single-turn CLI runs across
 * installed coding agents (claude, codex, opencode, omp, pi, cursor-agent, command-code, agy).
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import {
  ACP_CAPABLE_CLIENTS,
  buildClientAgentChatTargets,
  buildNonInteractiveClientEnv,
  canonicalClientKey,
  resolveAntigravityAcpSession,
  resolveClientHarnessExecutable,
  resolveEffectivePathEnv
} from './client_agent_targets';

export interface ClientChatProgress {
  model: string;
  contentLength: number;
  reasoningLength: number;
  usage: unknown;
}

export interface ClientAgentTarget {
  kind: string;
  target_url: string;
  baseUrl: string;
  model: string;
  client?: string;
  transport?: 'acp' | 'cli';
  harnessBin?: string;
  acpSupported?: boolean;
  homeDir?: string;
  pathEnv?: string;
  capabilities?: unknown;
}

export interface ClientAgentChatArgs {
  messages?: Array<{ role: string; content: unknown }>;
  system?: string;
  userText?: string;
  imageBuffer?: Buffer | null;
  mimeType?: string;
  extraImages?: Array<{ buffer?: Buffer; mimeType?: string }>;
  model?: string | null;
  timeoutMs?: number;
  onProgress?: (progress: ClientChatProgress) => void;
}

export interface ClientAgentChatResult {
  text: string;
  content: string;
  reasoning: string;
  model_used: string;
  usage: unknown;
  raw: unknown;
}

export interface ClientAgentError extends Error {
  status?: number;
  model?: string;
  baseUrl?: string;
  networkFailure?: boolean;
  authRequired?: boolean;
  rateLimited?: boolean;
}

const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const DEFAULT_CLIENT_TIMEOUT_MS = 90000;

let antigravityCallChain: Promise<void> = Promise.resolve();

/** Serialize all Antigravity requests so concurrent callers never burst parallel sessions. */
async function enqueueAntigravityCall<T>(fn: () => Promise<T>): Promise<T> {
  const waitPrev = antigravityCallChain;
  let release!: () => void;
  antigravityCallChain = new Promise<void>((res) => { release = res; });
  await waitPrev;
  try {
    return await fn();
  } finally {
    release();
  }
}

type SpawnedIoChild = ChildProcessByStdio<Writable, Readable, Readable>;

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') parts.push(item);
    else if (item && typeof item === 'object') {
      const obj = item as { type?: unknown; text?: unknown };
      if ((obj.type === 'text' || obj.type === 'input_text' || obj.type === 'output_text' || obj.text) && typeof obj.text === 'string') {
        parts.push(obj.text);
      }
    }
  }
  return parts.join('\n');
}

function buildPlainPrompt(chatArgs: ClientAgentChatArgs): string {
  if (Array.isArray(chatArgs.messages) && chatArgs.messages.length > 0) {
    const sections: string[] = [];
    for (const msg of chatArgs.messages) {
      const text = extractTextFromContent(msg.content).trim();
      if (!text) continue;
      if (msg.role === 'system') sections.push(`System Instructions:\n${text}`);
      else if (msg.role === 'assistant') sections.push(`Assistant:\n${text}`);
      else sections.push(text);
    }
    if (sections.length > 0) return sections.join('\n\n');
  }
  const parts: string[] = [];
  if (chatArgs.system) parts.push(`System Instructions:\n${chatArgs.system}`);
  if (chatArgs.userText) parts.push(chatArgs.userText);
  return parts.join('\n\n');
}

function makeClientError(
  message: string,
  extra: Partial<Pick<ClientAgentError, 'status' | 'model' | 'baseUrl' | 'networkFailure' | 'authRequired' | 'rateLimited'>> = {}
): ClientAgentError {
  const err = new Error(message) as ClientAgentError;
  Object.assign(err, extra);
  return err;
}

function normalizeModelFlag(client: string, rawModel: string): string {
  const cleaned = String(rawModel || '').trim().replace(/:(?:none|low|medium|high|max|auto|xhigh|thinking)$/i, '');
  if (!cleaned || cleaned === 'default' || cleaned === 'inherit') return '';
  if (client === 'opencode') return cleaned;
  const slashIdx = cleaned.indexOf('/');
  if (slashIdx > 0 && cleaned.slice(0, slashIdx).toLowerCase() === client) {
    return cleaned.slice(slashIdx + 1);
  }
  return cleaned;
}

function _spawnArgsForPlatform(command: string, args: string[]): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) {
    return { command, args };
  }
  const quote = (value: string): string => `"${value.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;
  const line = [command, ...args].map(quote).join(' ');
  return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
}

function _terminateChild(child: SpawnedIoChild): void {
  try {
    child.kill('SIGTERM');
    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already exited */ }
    }, 300);
    if (typeof killTimer.unref === 'function') killTimer.unref();
  } catch { /* already exited */ }
}

function _buildChildEnvWithHome(client: string, homeDir?: string): NodeJS.ProcessEnv {
  const env = buildNonInteractiveClientEnv(client, process.env);
  if (client === 'claude') {
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
  }
  if (homeDir) {
    env.HOME = homeDir;
    env.USERPROFILE = homeDir;
  }
  return env;
}

function _acpSpawnCommand(client: string, executablePath: string, homeDir?: string): { command: string; args: string[] } {
  if (client === 'antigravity') {
    const session = resolveAntigravityAcpSession(homeDir);
    if (session) {
      return {
        command: executablePath,
        args: [
          'acp', '--disable-telemetry', '--sandbox', '--include-default-customizations=false',
          '--gemini-dir', session.geminiDir, '--app-data-dir', session.appDataDir
        ]
      };
    }
    return { command: executablePath, args: ['acp', '--disable-telemetry', '--sandbox'] };
  }
  return { command: executablePath, args: ['acp'] };
}

function _dispatchAcpMessage(
  trimmed: string,
  pending: Map<number, { ok: (res: Record<string, any>) => void; fail: (err: Error) => void }>,
  requestedModel: string,
  targetUrl: string,
  client: string,
  onNotify: (msg: Record<string, any>) => void
): void {
  if (!trimmed.startsWith('{')) return;
  let msg: Record<string, any>;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (typeof msg.id === 'number' && pending.has(msg.id)) {
    const waiter = pending.get(msg.id)!;
    pending.delete(msg.id);
    if (!msg.error) {
      waiter.ok((msg.result || {}) as Record<string, any>);
      return;
    }
    const code = Number(msg.error.code);
    const errMsg = String(msg.error.message || 'ACP JSON-RPC error');
    const rateLimited = code === 429 || /\b429\b|rate.?limit|quota|too many requests|resource.?exhausted/i.test(errMsg);
    const authErr = !rateLimited && (code === -32000 || /auth|sign in|login|credentials|unauthorized/i.test(errMsg));
    waiter.fail(makeClientError(`ACP ${client} error (${code}): ${errMsg}`, {
      status: rateLimited ? 429 : authErr ? 401 : 400,
      authRequired: authErr,
      rateLimited,
      model: requestedModel,
      baseUrl: targetUrl
    }));
    return;
  }
  if (msg.method) onNotify(msg);
}

function _buildAcpPromptBlocks(promptText: string, chatArgs: ClientAgentChatArgs): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [{ type: 'text', text: promptText }];
  if (!chatArgs.imageBuffer) return blocks;
  blocks.push({ type: 'image', data: chatArgs.imageBuffer.toString('base64'), mimeType: chatArgs.mimeType || 'image/png' });
  for (const extra of chatArgs.extraImages || []) {
    if (!extra?.buffer) continue;
    blocks.push({ type: 'image', data: extra.buffer.toString('base64'), mimeType: extra.mimeType || 'image/png' });
  }
  return blocks;
}

function _spawnClientProcess(
  executablePath: string,
  args: string[],
  client: string,
  requestedModel: string,
  targetUrl: string,
  homeDir?: string
): SpawnedIoChild {
  const spawnSpec = _spawnArgsForPlatform(executablePath, args);
  const env = _buildChildEnvWithHome(client, homeDir);
  try {
    return spawn(spawnSpec.command, spawnSpec.args, {
      cwd: process.cwd(),
      env,
      shell: false,
      windowsHide: true,
      ...(spawnSpec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      stdio: ['pipe', 'pipe', 'pipe']
    }) as SpawnedIoChild;
  } catch (err) {
    throw makeClientError(`Failed to spawn ${executablePath}: ${(err as Error).message}`, {
      model: requestedModel,
      baseUrl: targetUrl,
      networkFailure: true
    });
  }
}

async function runAcpSessionChat(
  client: string,
  executablePath: string,
  requestedModel: string,
  targetUrl: string,
  chatArgs: ClientAgentChatArgs,
  homeDir?: string
): Promise<ClientAgentChatResult> {
  const timeoutMs = chatArgs.timeoutMs || DEFAULT_CLIENT_TIMEOUT_MS;
  const acpCmd = _acpSpawnCommand(client, executablePath, homeDir);
  const promptText = buildPlainPrompt(chatArgs);
  const child = _spawnClientProcess(acpCmd.command, acpCmd.args, client, requestedModel, targetUrl, homeDir);
  child.stdin.on('error', () => { /* ignore EPIPE if ACP child exits before flush */ });

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdoutBuf = '';
    let stderrText = '';
    let contentText = '';
    let reasoningText = '';
    let usage: unknown = null;
    let nextId = 1;
    const pending = new Map<number, { ok: (res: Record<string, any>) => void; fail: (err: Error) => void }>();

    const done = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      _terminateChild(child);
      fn();
    };

    const failAll = (err: Error): void => {
      for (const entry of pending.values()) entry.fail(err);
      pending.clear();
      done(() => reject(err));
    };

    const timer = setTimeout(() => {
      failAll(makeClientError(`ACP request timed out after ${timeoutMs}ms on ${client}`, {
        model: requestedModel,
        baseUrl: targetUrl,
        networkFailure: true
      }));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    const rpcRequest = (method: string, params: Record<string, unknown>): Promise<Record<string, any>> =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { ok: res, fail: rej });
        try {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        } catch (writeErr) {
          pending.delete(id);
          rej(writeErr as Error);
        }
      });

    const handleAcpNotification = (msg: Record<string, any>): void => {
      if (msg.method !== 'session/update' || !msg.params || typeof msg.params !== 'object') return;
      const update = (msg.params as Record<string, any>).update as Record<string, any> | undefined;
      if (!update) return;
      const kind = String(update.sessionUpdate || '');
      const text = typeof update.content?.text === 'string'
        ? update.content.text
        : (typeof update.text === 'string' ? update.text : '');
      if (!text) return;
      if (kind === 'agent_message_chunk') contentText += text;
      else if (kind === 'agent_thought_chunk') reasoningText += text;
      chatArgs.onProgress?.({ model: requestedModel, contentLength: contentText.length, reasoningLength: reasoningText.length, usage });
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        _dispatchAcpMessage(line.trim(), pending, requestedModel, targetUrl, client, handleAcpNotification);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrText.length < 4096) stderrText += chunk.toString('utf8');
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      failAll(makeClientError(`ACP ${client} failed: ${err.message}`, {
        model: requestedModel,
        baseUrl: targetUrl,
        networkFailure: true
      }));
    });

    child.on('close', (code) => {
      if (settled) return;
      failAll(makeClientError(`ACP ${client} exited prematurely with code ${code}: ${stderrText.trim().slice(0, 200)}`, {
        model: requestedModel,
        baseUrl: targetUrl,
        networkFailure: true
      }));
    });

    (async () => {
      try {
        const initRes = await rpcRequest('initialize', {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'konoha', version: '2.2.26' }
        });
        if (chatArgs.imageBuffer && !initRes?.agentCapabilities?.promptCapabilities?.image) {
          throw makeClientError(`ACP ${client} does not support image input`, { status: 400, model: requestedModel, baseUrl: targetUrl });
        }
        const sessRes = await rpcRequest('session/new', { cwd: process.cwd(), mcpServers: [] });
        const sessionId = String(sessRes?.sessionId || sessRes?.session_id || '');
        if (!sessionId) {
          throw makeClientError(`ACP ${client} returned empty sessionId`, { status: 500, model: requestedModel, baseUrl: targetUrl });
        }
        const modelFlag = normalizeModelFlag(client, requestedModel);
        if (modelFlag) {
          await rpcRequest('session/set_model', { sessionId, modelId: modelFlag }).catch((modelErr: Error) => {
            if (!/-32601|method not found|unsupported/i.test(String(modelErr?.message || ''))) throw modelErr;
          });
        }
        const promptRes = await rpcRequest('session/prompt', { sessionId, prompt: _buildAcpPromptBlocks(promptText, chatArgs) });
        if (!contentText && typeof promptRes?.text === 'string') contentText = promptRes.text;
        if (promptRes?.usage) usage = promptRes.usage;
        if (chatArgs.onProgress && (contentText.length > 0 || reasoningText.length > 0)) {
          chatArgs.onProgress({ model: requestedModel, contentLength: contentText.length, reasoningLength: reasoningText.length, usage });
        }
        done(() => resolve({
          text: contentText,
          content: contentText,
          reasoning: reasoningText,
          model_used: requestedModel,
          usage,
          raw: { transport: 'acp', client, sessionId }
        }));
      } catch (err) {
        done(() => reject(err));
      }
    })();
  });
}

function buildCliChatArgs(client: string, model: string, promptText: string): string[] {
  const m = normalizeModelFlag(client, model);
  switch (client) {
    case 'claude':
      return ['-p', promptText, '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--tools', '', '--permission-mode', 'plan', ...(m ? ['--model', m] : [])];
    case 'antigravity':
      return ['-p', promptText, '--output-format', 'stream-json', '--mode', 'plan', '--disable-slash-commands', '--sandbox', ...(m ? ['--model', m] : [])];
    case 'codex':
      return ['exec', '--json', '--sandbox', 'read-only', ...(m ? ['--model', m] : []), promptText];
    case 'opencode':
      return ['run', '--format', 'json', ...(m ? ['--model', m] : []), promptText];
    case 'omp':
      return ['-p', '--mode', 'json', '--no-session', '--offline', ...(m ? ['--model', m] : []), promptText];
    case 'pi':
      return ['-p', '--mode', 'json', '--no-session', ...(m ? ['--model', m] : []), promptText];
    case 'cursor':
      return ['-p', promptText, '--output-format', 'stream-json', '--stream-partial-output', '--mode', 'plan', ...(m ? ['--model', m] : [])];
    case 'commandcode':
      return ['-p', promptText, '--output-format', 'json', '--permission-mode', 'plan', ...(m ? ['-m', m] : [])];
    default:
      return ['-p', promptText];
  }
}

const KNOWN_CLI_ENVELOPE_TYPES = new Set([
  'system', 'init', 'session', 'thread.started', 'turn.started', 'turn.completed',
  'message_start', 'message_end', 'content_block_start', 'content_block_stop',
  'step_start', 'step_finish', 'agent_start', 'agent_end', 'ping', 'done'
]);

function extractCliLineDelta(
  obj: Record<string, any>,
  acc: { deltaText: string; resultText: string; reasoning: string; usage: unknown }
): boolean {
  if (obj.usage) acc.usage = obj.usage;
  if (obj.type === 'result' && typeof obj.result === 'string') {
    acc.resultText = obj.result;
    return true;
  }
  if (obj.type === 'text' && typeof obj.part?.text === 'string') {
    acc.deltaText += obj.part.text;
    return true;
  }
  if (obj.type === 'item.completed' && obj.item) {
    const it = obj.item as Record<string, unknown>;
    if ((it.type === 'agent_message' || it.type === 'message') && typeof it.text === 'string') acc.resultText += it.text;
    else if (it.type === 'reasoning' && typeof it.text === 'string') acc.reasoning += it.text;
    return true;
  }
  if (obj.type === 'message_update' && obj.assistantMessageEvent) {
    const ev = obj.assistantMessageEvent as Record<string, unknown>;
    if (ev.type === 'text_delta' && typeof ev.delta === 'string') acc.deltaText += ev.delta;
    else if (ev.type === 'thinking_delta' && typeof ev.delta === 'string') acc.reasoning += ev.delta;
    return true;
  }
  const msgObj = (obj.message && typeof obj.message === 'object') ? (obj.message as Record<string, any>) : null;
  if (obj.type === 'assistant' && msgObj && Array.isArray(msgObj.content)) {
    const text = extractTextFromContent(msgObj.content);
    if (text) acc.resultText = text;
    return true;
  }
  const delta = (obj.delta && typeof obj.delta === 'object') ? (obj.delta as Record<string, unknown>) : (obj.event?.delta as Record<string, unknown> | undefined);
  if (delta && typeof delta.text === 'string') {
    acc.deltaText += delta.text;
    return true;
  }
  if (typeof obj.content === 'string' && !obj.role) {
    acc.deltaText += obj.content;
    return true;
  }
  if (typeof obj.text === 'string' && obj.type !== 'error') {
    acc.deltaText += obj.text;
    return true;
  }
  return typeof obj.type === 'string' && KNOWN_CLI_ENVELOPE_TYPES.has(obj.type);
}

async function runCliSingleTurnChat(
  client: string,
  executablePath: string,
  requestedModel: string,
  targetUrl: string,
  chatArgs: ClientAgentChatArgs,
  homeDir?: string
): Promise<ClientAgentChatResult> {
  if (chatArgs.imageBuffer) {
    throw makeClientError(`Client CLI ${client} headless mode does not support image_url multimodal input`, {
      status: 400,
      model: requestedModel,
      baseUrl: targetUrl
    });
  }

  const promptText = buildPlainPrompt(chatArgs);
  const rawArgs = buildCliChatArgs(client, requestedModel, promptText);
  const timeoutMs = chatArgs.timeoutMs || DEFAULT_CLIENT_TIMEOUT_MS;
  const child = _spawnClientProcess(executablePath, rawArgs, client, requestedModel, targetUrl, homeDir);
  try { child.stdin.end(); } catch { /* ignore */ }

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdoutBytes = 0;
    const rawChunks: string[] = [];
    const plainLines: string[] = [];
    let lineBuf = '';
    let stderrText = '';
    const acc = { deltaText: '', resultText: '', reasoning: '', usage: null as unknown };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      _terminateChild(child);
      reject(makeClientError(`Client CLI ${client} timed out after ${timeoutMs}ms`, {
        model: requestedModel,
        baseUrl: targetUrl,
        networkFailure: true
      }));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    const processLine = (rawLine: string): void => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      if (trimmed.startsWith('{')) {
        try {
          if (extractCliLineDelta(JSON.parse(trimmed) as Record<string, any>, acc)) return;
        } catch { /* fall through to plain line capture */ }
      }
      plainLines.push(rawLine);
    };

    const interactiveAuthRe = /(?:Please visit the URL to log in|Waiting for authentication|Paste the authorization code|Please sign in to view available models|Launch the CLI without arguments to sign in)/i;
    const abortIfInteractiveAuth = (chunkStr: string): boolean => {
      if (settled || !interactiveAuthRe.test(chunkStr)) return false;
      settled = true;
      clearTimeout(timer);
      _terminateChild(child);
      reject(makeClientError(`Client CLI ${client} requires interactive authentication; aborted headless run without browser login`, {
        status: 401,
        authRequired: true,
        model: requestedModel,
        baseUrl: targetUrl
      }));
      return true;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= MAX_CAPTURE_BYTES || settled) return;
      stdoutBytes += chunk.length;
      const text = chunk.toString('utf8');
      if (abortIfInteractiveAuth(text)) return;
      rawChunks.push(text);
      lineBuf += text;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() || '';
      for (const line of lines) processLine(line);
      if (chatArgs.onProgress) {
        const len = (acc.deltaText || acc.resultText || plainLines.join('\n')).length;
        if (len > 0 || acc.reasoning.length > 0) {
          chatArgs.onProgress({
            model: requestedModel,
            contentLength: len,
            reasoningLength: acc.reasoning.length,
            usage: acc.usage
          });
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (abortIfInteractiveAuth(text)) return;
      if (stderrText.length < 4096) stderrText += text;
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(makeClientError(`Client CLI ${client} failed: ${err.message}`, {
        model: requestedModel,
        baseUrl: targetUrl,
        networkFailure: true
      }));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (lineBuf.trim()) processLine(lineBuf);
      if (code !== 0) {
        const detail = (stderrText || rawChunks.join('')).trim().slice(0, 240);
        const rateLimited = /\b429\b|rate.?limit|quota|too many requests|resource.?exhausted/i.test(detail);
        const authErr = !rateLimited && /sign in|login|auth|unauthorized|credentials/i.test(detail);
        reject(makeClientError(`Client CLI ${client} exited with code ${code}${detail ? `: ${detail}` : ''}`, {
          status: rateLimited ? 429 : authErr ? 401 : 500,
          authRequired: authErr,
          rateLimited,
          model: requestedModel,
          baseUrl: targetUrl
        }));
        return;
      }
      const text = (acc.deltaText || acc.resultText || plainLines.join('\n')).trim();
      if (chatArgs.onProgress && text.length > 0) {
        chatArgs.onProgress({
          model: requestedModel,
          contentLength: text.length,
          reasoningLength: acc.reasoning.length,
          usage: acc.usage
        });
      }
      resolve({
        text,
        content: text,
        reasoning: acc.reasoning,
        model_used: requestedModel,
        usage: acc.usage,
        raw: { transport: 'cli', client }
      });
    });
  });
}

/**
 * Execute a chat request against a local Client Coding Agent via ACP stdio or headless CLI.
 * When `transport` is `'acp'` (default for ACP-capable binaries unless disabled) and ACP fails
 * with auth/protocol rejection (not multimodal rejection), falls back cleanly to headless CLI `-p`.
 */
async function executeClientAgentChat(
  target: ClientAgentTarget,
  chatArgs: ClientAgentChatArgs,
  requestedModel: string
): Promise<ClientAgentChatResult> {
  const client = canonicalClientKey(target.client || target.baseUrl.replace(/^acp:\/\/|^cli:\/\//, '').split('/')[0] || 'antigravity');
  const resolved = resolveClientHarnessExecutable(client, {
    harnessBin: target.harnessBin,
    homeDir: target.homeDir,
    pathEnv: target.pathEnv
  });
  if (!resolved) {
    throw makeClientError(`No installed harness executable found for client agent '${client}'`, {
      model: requestedModel,
      baseUrl: target.target_url || target.baseUrl,
      networkFailure: true
    });
  }

  const targetUrl = target.target_url || target.baseUrl || `acp://${client}`;
  const shouldTryAcp = target.transport === 'acp' || (target.transport !== 'cli' && (target.acpSupported ?? resolved.acpSupported));

  if (client === 'antigravity') {
    // ToS guard: serialize Antigravity invocations and fail loudly on first ACP error with zero CLI fallback retries.
    return enqueueAntigravityCall(() =>
      shouldTryAcp
        ? runAcpSessionChat(client, resolved.executablePath, requestedModel, targetUrl, chatArgs, target.homeDir)
        : runCliSingleTurnChat(client, resolved.executablePath, requestedModel, targetUrl, chatArgs, target.homeDir)
    );
  }

  if (shouldTryAcp) {
    try {
      return await runAcpSessionChat(client, resolved.executablePath, requestedModel, targetUrl, chatArgs, target.homeDir);
    } catch (acpErr) {
      const errObj = acpErr as ClientAgentError;
      if (target.transport === 'acp' && !errObj.authRequired) throw acpErr;
      if (/does not support image input/i.test(String(errObj?.message || ''))) throw acpErr;
      return runCliSingleTurnChat(client, resolved.executablePath, requestedModel, targetUrl, chatArgs, target.homeDir);
    }
  }

  return runCliSingleTurnChat(client, resolved.executablePath, requestedModel, targetUrl, chatArgs, target.homeDir);
}

export {
  ACP_CAPABLE_CLIENTS,
  resolveEffectivePathEnv,
  resolveClientHarnessExecutable,
  buildClientAgentChatTargets,
  executeClientAgentChat
};
