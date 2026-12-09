'use strict';

/**
 * Opt-in runtime Generative UI streaming engine routed exclusively through
 * Konoha's existing model router (`src/mcp/three_asset/model_router.ts`).
 */

import modelRouter = require('../three_asset/model_router');
import {
  buildGenerativeUiSystemPrompt,
  KuiStreamDecoder,
  type KuiDecodeEvent
} from './dsl';
import type { KuiComponentNode, KuiMetaFrame, KuiValidationError } from './schema';
import {
  normalizeGenerativeUiTarget,
  renderGenerativeUi,
  type GenerativeUiTarget,
  type RenderedGenerativeUi
} from './renderer';

const {
  resolveChatTargets,
  sendChatMessage,
  isImageGenerationModel,
  createTargetFailoverState,
  shouldSkipTarget,
  recordTargetFailure
} = modelRouter;

export type GenerativeUiStreamEvent =
  | { type: 'meta'; frame: KuiMetaFrame; line: number }
  | { type: 'component'; node: KuiComponentNode; rendered: RenderedGenerativeUi; line: number }
  | { type: 'error'; error: KuiValidationError; rawLine: string; line: number }
  | { type: 'done'; line: number };

export interface StreamGenerativeUiOptions {
  prompt: string;
  target?: string;
  seed?: string;
  theme?: 'dark' | 'light';
  componentName?: string;
  model?: string | null;
  routerOptions?: modelRouter.RouterOptions;
  targets?: modelRouter.ChatTarget[];
  targetResolver?: (opts: modelRouter.RouterOptions) => modelRouter.ChatTarget[];
  chatSender?: typeof modelRouter.sendChatMessage;
  onEvent?: (event: GenerativeUiStreamEvent) => void;
  timeoutMs?: number;
  maxTokens?: number;
}

export interface StreamGenerativeUiResult {
  ok: boolean;
  code?: 'NO_ROUTER_TARGETS' | 'ROUTER_INFERENCE_FAILED' | 'NO_VALID_COMPONENTS';
  error?: string;
  target: GenerativeUiTarget;
  modelUsed: string | null;
  nodes: KuiComponentNode[];
  rejected: KuiValidationError[];
  rendered: RenderedGenerativeUi | null;
}

class StreamReducer {
  readonly target: GenerativeUiTarget;
  seed: string;
  theme: 'dark' | 'light';
  readonly componentName?: string;
  readonly nodes: KuiComponentNode[] = [];
  readonly rejected: KuiValidationError[] = [];
  private readonly onEvent?: (event: GenerativeUiStreamEvent) => void;

  constructor(options: { target: GenerativeUiTarget; seed: string; theme: 'dark' | 'light'; componentName?: string; onEvent?: (event: GenerativeUiStreamEvent) => void }) {
    this.target = options.target;
    this.seed = options.seed;
    this.theme = options.theme;
    this.componentName = options.componentName;
    this.onEvent = options.onEvent;
  }

  apply(ev: KuiDecodeEvent): GenerativeUiStreamEvent {
    if (ev.kind === 'meta') {
      if (ev.frame.seed) this.seed = ev.frame.seed;
      if (ev.frame.theme) this.theme = ev.frame.theme;
      const out: GenerativeUiStreamEvent = { type: 'meta', frame: ev.frame, line: ev.line };
      this.onEvent?.(out);
      return out;
    }
    if (ev.kind === 'rejected') {
      this.rejected.push(ev.error);
      const out: GenerativeUiStreamEvent = { type: 'error', error: ev.error, rawLine: ev.rawLine, line: ev.line };
      this.onEvent?.(out);
      return out;
    }
    if (ev.kind === 'done') {
      const out: GenerativeUiStreamEvent = { type: 'done', line: ev.line };
      this.onEvent?.(out);
      return out;
    }
    const existingIdx = this.nodes.findIndex((n) => n.id === ev.node.id);
    if (existingIdx >= 0) this.nodes[existingIdx] = ev.node;
    else this.nodes.push(ev.node);
    const rendered = this.snapshot();
    const out: GenerativeUiStreamEvent = { type: 'component', node: ev.node, rendered, line: ev.line };
    this.onEvent?.(out);
    return out;
  }

  snapshot(): RenderedGenerativeUi {
    return renderGenerativeUi(this.nodes, {
      target: this.target,
      seed: this.seed,
      theme: this.theme,
      componentName: this.componentName
    });
  }
}

function createStreamReducer(
  targetFramework: GenerativeUiTarget,
  options: { seed?: string; theme?: 'dark' | 'light'; componentName?: string; onEvent?: (event: GenerativeUiStreamEvent) => void }
): StreamReducer {
  return new StreamReducer({
    target: targetFramework,
    seed: options.seed || 'konoha-runtime-ui',
    theme: options.theme || 'dark',
    componentName: options.componentName,
    onEvent: options.onEvent
  });
}

export async function* iterateGenerativeUiChunks(
  chunks: AsyncIterable<string> | Iterable<string>,
  options: { target?: string; seed?: string; theme?: 'dark' | 'light'; componentName?: string } = {}
): AsyncGenerator<GenerativeUiStreamEvent> {
  const target = normalizeGenerativeUiTarget(options.target);
  const decoder = new KuiStreamDecoder();
  const reducer = createStreamReducer(target, options);

  for await (const chunk of chunks) {
    for (const ev of decoder.pushChunk(chunk)) {
      yield reducer.apply(ev);
    }
  }
  for (const ev of decoder.flush()) {
    yield reducer.apply(ev);
  }
}

export async function consumeGenerativeUiChunks(
  chunks: AsyncIterable<string> | Iterable<string>,
  options: { target?: string; seed?: string; theme?: 'dark' | 'light'; componentName?: string; onEvent?: (event: GenerativeUiStreamEvent) => void } = {}
): Promise<StreamGenerativeUiResult> {
  const target = normalizeGenerativeUiTarget(options.target);
  const decoder = new KuiStreamDecoder();
  const reducer = createStreamReducer(target, options);

  for await (const chunk of chunks) {
    for (const ev of decoder.pushChunk(chunk)) {
      reducer.apply(ev);
    }
  }
  for (const ev of decoder.flush()) {
    reducer.apply(ev);
  }

  if (reducer.nodes.length === 0) {
    return {
      ok: false,
      code: 'NO_VALID_COMPONENTS',
      error: reducer.rejected[0]?.message || 'Stream yielded zero valid components',
      target,
      modelUsed: null,
      nodes: [],
      rejected: reducer.rejected,
      rendered: null
    };
  }
  return {
    ok: true,
    target,
    modelUsed: null,
    nodes: reducer.nodes,
    rejected: reducer.rejected,
    rendered: reducer.snapshot()
  };
}

function applyChunkToReducer(decoder: KuiStreamDecoder, reducer: StreamReducer, chunk: string): void {
  for (const ev of decoder.pushChunk(chunk)) {
    reducer.apply(ev);
  }
}

function flushDecoderToReducer(decoder: KuiStreamDecoder, reducer: StreamReducer): void {
  for (const ev of decoder.flush()) {
    reducer.apply(ev);
  }
}

function decodeFullTextIntoReducer(fullText: string, decoder: KuiStreamDecoder, reducer: StreamReducer): void {
  for (const chunk of fullText.split(/(?<=\n)/)) {
    applyChunkToReducer(decoder, reducer, chunk);
  }
  flushDecoderToReducer(decoder, reducer);
}

function reconcileStreamWithFullText(params: {
  fullText: string;
  streamedText: string;
  sawContentDelta: boolean;
  decoder: KuiStreamDecoder;
  reducer: StreamReducer;
  targetFramework: GenerativeUiTarget;
  options: StreamGenerativeUiOptions;
}): StreamReducer {
  const { fullText, streamedText, sawContentDelta, decoder, reducer, targetFramework, options } = params;
  if (!sawContentDelta) {
    decodeFullTextIntoReducer(fullText, decoder, reducer);
    return reducer;
  }
  if (fullText === streamedText) {
    flushDecoderToReducer(decoder, reducer);
    return reducer;
  }
  if (fullText.length > streamedText.length && fullText.startsWith(streamedText)) {
    applyChunkToReducer(decoder, reducer, fullText.slice(streamedText.length));
    flushDecoderToReducer(decoder, reducer);
    return reducer;
  }
  // Authoritative fullText diverged from streamed deltas: rebuild from scratch so fullText wins cleanly.
  const freshDecoder = new KuiStreamDecoder();
  const freshReducer = createStreamReducer(targetFramework, options);
  decodeFullTextIntoReducer(fullText, freshDecoder, freshReducer);
  return freshReducer;
}

async function tryStreamTarget(params: {
  chatTarget: modelRouter.ChatTarget;
  sendChat: typeof modelRouter.sendChatMessage;
  system: string;
  promptText: string;
  targetFramework: GenerativeUiTarget;
  options: StreamGenerativeUiOptions;
}): Promise<{ result?: StreamGenerativeUiResult; emptyReason?: string }> {
  const { chatTarget, sendChat, system, promptText, targetFramework, options } = params;
  const decoder = new KuiStreamDecoder();
  const reducer = createStreamReducer(targetFramework, options);
  let sawContentDelta = false;
  let streamedText = '';

  const response = await sendChat(chatTarget, {
    system,
    userText: promptText,
    model: chatTarget.model || options.model,
    temperature: 0.2,
    max_tokens: options.maxTokens || 4096,
    timeoutMs: options.timeoutMs || 60000,
    stream: true,
    onProgress: (progress) => {
      const delta = (progress as { contentDelta?: unknown }).contentDelta;
      if (typeof delta !== 'string' || delta.length === 0) return;
      sawContentDelta = true;
      streamedText += delta;
      applyChunkToReducer(decoder, reducer, delta);
    }
  });

  const fullText = typeof response?.text === 'string' ? response.text : '';
  const finalReducer = reconcileStreamWithFullText({
    fullText,
    streamedText,
    sawContentDelta,
    decoder,
    reducer,
    targetFramework,
    options
  });

  const modelUsed = response.model_used || chatTarget.model || null;
  if (finalReducer.nodes.length > 0) {
    return {
      result: {
        ok: true,
        target: targetFramework,
        modelUsed,
        nodes: finalReducer.nodes,
        rejected: finalReducer.rejected,
        rendered: finalReducer.snapshot()
      }
    };
  }
  if (finalReducer.rejected.length > 0) {
    return {
      result: {
        ok: false,
        code: 'NO_VALID_COMPONENTS',
        error: finalReducer.rejected[0]?.message || 'Stream yielded zero valid components',
        target: targetFramework,
        modelUsed,
        nodes: [],
        rejected: finalReducer.rejected,
        rendered: null
      }
    };
  }
  return { emptyReason: 'Model returned empty Generative UI stream' };
}

export async function streamGenerativeUi(options: StreamGenerativeUiOptions): Promise<StreamGenerativeUiResult> {
  const targetFramework = normalizeGenerativeUiTarget(options.target);
  const promptText = (options.prompt || '').trim();
  if (!promptText) {
    throw new Error('prompt is required for streamGenerativeUi');
  }

  const resolver = options.targetResolver || resolveChatTargets;
  const targets = Array.isArray(options.targets)
    ? options.targets
    : resolver({ ...options.routerOptions, model: options.model ?? options.routerOptions?.model });

  if (targets.length === 0) {
    return {
      ok: false,
      code: 'NO_ROUTER_TARGETS',
      error: 'No Konoha model router targets available',
      target: targetFramework,
      modelUsed: null,
      nodes: [],
      rejected: [],
      rendered: null
    };
  }

  const sendChat = options.chatSender || sendChatMessage;
  const failover = createTargetFailoverState();
  const system = buildGenerativeUiSystemPrompt({ seed: options.seed, theme: options.theme });
  let lastError: string | null = null;

  for (const chatTarget of targets) {
    if (isImageGenerationModel(chatTarget.model) || shouldSkipTarget(chatTarget, failover)) continue;
    try {
      const outcome = await tryStreamTarget({
        chatTarget,
        sendChat,
        system,
        promptText,
        targetFramework,
        options
      });
      if (outcome.result) return outcome.result;
      lastError = outcome.emptyReason || lastError;
    } catch (err) {
      recordTargetFailure(chatTarget, err, failover);
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    code: 'ROUTER_INFERENCE_FAILED',
    error: lastError || 'All Konoha model router targets failed',
    target: targetFramework,
    modelUsed: null,
    nodes: [],
    rejected: [],
    rendered: null
  };
}
