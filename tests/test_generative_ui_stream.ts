#!/usr/bin/env node
/**
 * Regression & Security Suite: Konoha Opt-In Runtime Generative UI (`kui-1`)
 *
 * Verifies:
 * 1. Chunked streaming validation and 4-framework rendering parity (`nextjs`, `sveltekit`, `nuxt`, `angular`)
 *    with Phosphor icons and Konoha glassmorphic design tokens.
 * 2. Strict Zod rejection of unknown components, malformed props, and invalid JSON chunks.
 * 3. XSS and URL scheme guards rejecting `<script>`, event handlers, HTML entities, `javascript:`, and `data:`.
 * 4. Model-router-only inference + target failover with zero external OpenUI/Thesys gateways.
 * 5. Unchanged `build_from_text` and `build_from_source` output shape and behaviour.
 */
'use strict';

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const {
  KUI_FORMAT_VERSION,
  GENERATIVE_UI_TARGETS,
  KuiStreamDecoder,
  validateKuiFrame,
  buildGenerativeUiThemeTokens,
  buildKuiTree,
  escapeStyleTagContent,
  renderGenerativeUi,
  renderGenerativeUiForAllTargets,
  renderHtmlPreviewDocument,
  iterateGenerativeUiChunks,
  consumeGenerativeUiChunks,
  streamGenerativeUi
} = require(path.join(ROOT, 'dist', 'src', 'mcp', 'generative_ui', 'index'));
const { buildFromText, buildFromSource, DESIGN_BRIEF_FIELDS } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'build_spec'));
const runtimeState = require(path.join(ROOT, 'dist', 'src', 'mcp', 'runtime_state'));

const VALID_STREAM_LINES = [
  '```kui',
  JSON.stringify({ v: 1, type: 'meta', title: 'Telemetry Studio', seed: 'telemetry-studio', theme: 'dark' }),
  JSON.stringify({
    v: 1,
    id: 'hero1',
    type: 'hero',
    props: {
      eyebrow: 'Runtime Stream',
      title: 'Konoha Live Metrics & < 5ms Latency',
      summary: 'Glassmorphic runtime views streamed safely from model router.',
      slides: [
        { title: 'Edge Ingress', subtitle: 'Validated per chunk', badge: 'Live', imageUrl: 'https://cdn.example.com/edge.webp' },
        { title: 'Router Failover', subtitle: 'Local 9router pool', badge: 'Auto' },
        { title: 'Zero XSS', subtitle: 'Strict Zod allowlist', badge: 'Safe' }
      ],
      primaryAction: { label: 'Inspect Docs', href: 'https://konoha.local/docs' }
    }
  }),
  JSON.stringify({ v: 1, id: 'sec1', type: 'section', props: { title: 'Cluster Health', layout: 'bento', columns: 3 } }),
  JSON.stringify({ v: 1, id: 'm1', parent: 'sec1', type: 'metric', props: { label: 'Throughput', value: '14.2k/s', delta: '+18%', trend: 'up', icon: 'chart-line-up', accent: 1 } }),
  JSON.stringify({ v: 1, id: 'c1', parent: 'sec1', type: 'card', props: { title: 'Router Pool', subtitle: 'Active targets healthy', badge: 'OK', icon: 'shield-check', href: '/bridges', ctaLabel: 'Open' } }),
  JSON.stringify({ v: 1, id: 'b1', parent: 'sec1', type: 'badge', props: { label: 'Verified', tone: 'success', icon: 'check-circle' } }),
  JSON.stringify({ v: 1, id: 'btn1', parent: 'sec1', type: 'button', props: { label: 'Refresh', action: 'refresh_cluster', variant: 'glass', icon: 'lightning' } }),
  JSON.stringify({ v: 1, id: 'img1', parent: 'sec1', type: 'media', props: { src: '/assets/cluster-map.webp', alt: 'Topology map', aspect: '16/9' } }),
  JSON.stringify({ v: 1, id: 'lst1', parent: 'sec1', type: 'list', props: { items: [{ title: 'Node A', detail: 'Ready', icon: 'pulse', href: '#node-a' }] } }),
  JSON.stringify({ v: 1, id: 'tbl1', parent: 'sec1', type: 'table', props: { caption: 'Regions', columns: ['Region', 'State'], rows: [['ap-1', 'online']] } }),
  JSON.stringify({ v: 1, id: 'cal1', parent: 'sec1', type: 'callout', props: { title: 'Notice', body: 'All tokens generated with 0 cloud relays.', tone: 'info', icon: 'info' } }),
  JSON.stringify({ v: 1, type: 'done' }),
  '```'
];

function sliceIntoArbitraryChunks(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}

async function testChunkedHappyPathAndFourFrameworkParity(): Promise<void> {
  assert.strictEqual(KUI_FORMAT_VERSION, 1);
  const fullPayload = VALID_STREAM_LINES.join('\n');
  const chunks = sliceIntoArbitraryChunks(fullPayload, 29);

  const streamedEvents: Array<{ type: string }> = [];
  for await (const ev of iterateGenerativeUiChunks(chunks, { target: 'svelte' })) {
    streamedEvents.push(ev);
    assert.notStrictEqual(ev.type, 'error', `unexpected error in happy path: ${JSON.stringify(ev)}`);
  }
  const componentEvents = streamedEvents.filter((e) => e.type === 'component');
  assert.strictEqual(componentEvents.length, 10, 'must emit all 10 validated components incrementally');

  const consumed = await consumeGenerativeUiChunks(chunks, { target: 'nextjs', seed: 'telemetry-studio', theme: 'dark' });
  assert.strictEqual(consumed.ok, true);
  assert.strictEqual(consumed.rejected.length, 0);
  assert.strictEqual(consumed.nodes.length, 10);
  assert.ok(consumed.rendered);
  assert.ok(consumed.rendered.htmlPreview.includes('&lt; 5ms Latency'), 'benign angle bracket in text must be escaped safely');

  const allTargets = renderGenerativeUiForAllTargets(consumed.nodes, { seed: 'telemetry-studio', theme: 'dark' });
  const expectedIcons: Record<string, string> = {
    nextjs: '@phosphor-icons/react',
    sveltekit: '@phosphor-icons/svelte',
    nuxt: '@phosphor-icons/vue',
    angular: '@phosphor-icons/web'
  };

  for (const fw of GENERATIVE_UI_TARGETS) {
    const out = allTargets[fw];
    assert.strictEqual(out.target, fw);
    assert.strictEqual(out.iconPackage, expectedIcons[fw]);
    assert.ok(out.code.includes(expectedIcons[fw]), `${fw}: must use ${expectedIcons[fw]}`);
    assert.ok(out.code.includes('kui-glass'), `${fw}: must apply glassmorphic kui-glass surface`);
    assert.ok(out.css.includes('--grad-1:') && out.css.includes('--grad-4:'), `${fw}: must include 4-gradient tokens`);
    assert.ok(out.css.includes('--grad-mesh:') && out.css.includes('--grad-ambient:'), `${fw}: must include mesh/ambient tokens`);
    assert.ok(out.css.includes('prefers-color-scheme: dark') && out.css.includes('kui-scroll-progress'), `${fw}: must include system theme media query & scroll progress`);
    assert.ok(out.css.includes('backdrop-filter: blur(var(--glass-blur, 20px)) saturate(180%)'), `${fw}: must include tokenized glassmorphism blur+saturate`);
    assert.ok(out.css.includes('@supports not (backdrop-filter: blur(1px))'), `${fw}: must include @supports backdrop-filter solid fallback`);
    assert.ok(!out.code.includes('@openuidev') && !out.code.includes('lucide-'), `${fw}: must never emit openuidev or lucide-*`);
    assert.ok(out.code.includes('aria-roledescription="carousel"') && out.code.includes('3400') && out.code.includes('ArrowLeft') && out.code.includes('ArrowRight'), `${fw}: must include accessible interactive 3400ms hero carousel`);
    const motionMarkers: Record<string, string[]> = {
      nextjs: ["'motion/react'", 'AnimatePresence', 'LayoutGroup', 'useScroll'],
      sveltekit: ["'svelte/motion'", 'Spring', "'motion'", 'inView'],
      nuxt: ["'motion-v'", 'AnimatePresence', "'motion'", 'useSpring'],
      angular: ["'motion'", 'animate', 'afterNextRender', 'inView']
    };
    for (const marker of motionMarkers[fw] || []) {
      assert.ok(out.code.includes(marker), `${fw}: missing Motion primitive "${marker}"`);
    }
    assert.ok(out.htmlPreview.includes(`data-kui-target="${fw}"`), `${fw}: htmlPreview must identify target`);

    // Task A parity: list items, table columns/rows, and button action rendered in all 4 targets (including child nodes).
    assert.ok(out.code.includes('Node A') && out.code.includes('Ready'), `${fw}: must include list item data`);
    assert.ok(out.code.includes('Region') && out.code.includes('State') && out.code.includes('ap-1') && out.code.includes('online'), `${fw}: must include table columns and rows`);
    assert.ok(out.code.includes('refresh_cluster') && out.code.includes('data-kui-action'), `${fw}: must render button action control`);
    assert.ok(!/href=["']\s*["']/.test(out.code), `${fw}: must never render empty href on action buttons`);
    assert.ok(out.code.includes('<table') && out.code.includes('<ul') && out.code.includes('<button'), `${fw}: must emit semantic list, table, and button elements`);
  }

  // Verify child-node rendering parity explicitly across all 4 frameworks.
  assert.ok(allTargets.nextjs.code.includes('renderNodeBody(child'), 'nextjs: child nodes must share renderNodeBody');
  assert.ok(allTargets.sveltekit.code.includes('{@render renderNodeBody(child'), 'sveltekit: child nodes must share renderNodeBody snippet');
  assert.ok(
    allTargets.nuxt.code.includes('child.props.items') &&
      allTargets.nuxt.code.includes('child.props.columns') &&
      allTargets.nuxt.code.includes('child.props.action'),
    'nuxt: child nodes must render list items, table columns/rows, and button action'
  );
  assert.ok(
    allTargets.angular.code.includes("child.props['items']") &&
      allTargets.angular.code.includes("child.props['columns']") &&
      allTargets.angular.code.includes("child.props['action']"),
    'angular: child nodes must render list items, table columns/rows, and button action'
  );
}

function testReservedComponentNames(): void {
  const events = decodeKuiSample();
  const sampleNodes = events;
  const reserved = [
    'default', 'class', 'function', 'const', 'let', 'var', 'return', 'new', 'delete',
    'typeof', 'void', 'this', 'super', 'import', 'export', 'switch', 'case', 'break',
    'continue', 'do', 'else', 'if', 'for', 'while', 'try', 'catch', 'finally', 'throw',
    'in', 'of', 'instanceof', 'extends', 'implements', 'interface', 'package', 'private',
    'protected', 'public', 'static', 'yield', 'await', 'async', 'enum', 'null', 'true',
    'false', 'with', 'debugger', '123Bad', 'bad-name'
  ];
  for (const name of reserved) {
    const rendered = renderGenerativeUiForAllTargets(sampleNodes, { componentName: name });
    for (const fw of GENERATIVE_UI_TARGETS) {
      assert.strictEqual(rendered[fw].componentName, 'KonohaGenerativeView', `${fw}: reserved/invalid name "${name}" must fall back`);
    }
    assert.ok(rendered.nextjs.code.includes('export function KonohaGenerativeView()'), `nextjs must not emit invalid identifier for "${name}"`);
    assert.ok(rendered.angular.code.includes('export class KonohaGenerativeViewComponent'), `angular must not emit invalid class name for "${name}"`);
  }

  for (const legal of ['Default', 'Class', 'TelemetryDeck2']) {
    const rendered = renderGenerativeUiForAllTargets(sampleNodes, { componentName: legal });
    for (const fw of GENERATIVE_UI_TARGETS) {
      assert.strictEqual(rendered[fw].componentName, legal, `${fw}: legal case-sensitive name "${legal}" must be preserved`);
    }
    assert.ok(rendered.nextjs.code.includes(`export function ${legal}()`), `nextjs must accept legal name "${legal}"`);
    assert.ok(rendered.angular.code.includes(`export class ${legal}Component`), `angular must accept legal name "${legal}"`);
  }
}

function decodeKuiSample() {
  const decoder = new KuiStreamDecoder();
  const lines = [
    JSON.stringify({ v: 1, id: 'b1', type: 'badge', props: { label: 'OK' } }),
    JSON.stringify({ v: 1, id: 'btn1', type: 'button', props: { label: 'Run', action: 'run_job' } })
  ].join('\n');
  const out = [...decoder.pushChunk(lines), ...decoder.flush()];
  return out.filter((e): e is Extract<typeof e, { kind: 'component' }> => e.kind === 'component').map((e) => e.node);
}

async function testNegativeValidationAndSecurityRejection(): Promise<void> {
  const unknownRes = validateKuiFrame({ v: 1, id: 'x1', type: 'ScriptRunner', props: { title: 'Hi' } }, 1);
  assert.strictEqual(unknownRes.ok, false);
  assert.strictEqual(unknownRes.code, 'UNKNOWN_COMPONENT');

  const missingPropRes = validateKuiFrame({ v: 1, id: 'm1', type: 'metric', props: { label: 'CPU' } }, 2);
  assert.strictEqual(missingPropRes.ok, false);
  assert.strictEqual(missingPropRes.code, 'MALFORMED_PROPS');

  const extraPropRes = validateKuiFrame({ v: 1, id: 'b1', type: 'badge', props: { label: 'OK', rogue: true } }, 3);
  assert.strictEqual(extraPropRes.ok, false);
  assert.strictEqual(extraPropRes.code, 'MALFORMED_PROPS');

  const badTableRes = validateKuiFrame({ v: 1, id: 't1', type: 'table', props: { columns: ['A'], rows: [['1', '2']] } }, 4);
  assert.strictEqual(badTableRes.ok, false);
  assert.strictEqual(badTableRes.code, 'MALFORMED_PROPS');

  const xssPayloads = [
    { v: 1, id: 'xss1', type: 'card', props: { title: '<script>alert(1)</script>' } },
    { v: 1, id: 'xss2', type: 'callout', props: { title: 'Alert', body: '<img src=x onerror=alert(1)>' } },
    { v: 1, id: 'xss3', type: 'card', props: { title: 'Click" onclick="alert(1)' } },
    { v: 1, id: 'xss4', type: 'badge', props: { label: '&lt;script&gt;alert(1)&lt;/script&gt;' } }
  ];
  for (const payload of xssPayloads) {
    const res = validateKuiFrame(payload, 5);
    assert.strictEqual(res.ok, false, `XSS payload must fail: ${JSON.stringify(payload)}`);
    assert.strictEqual(res.code, 'XSS_PAYLOAD', `expected XSS_PAYLOAD for ${JSON.stringify(payload)}, got ${res.code}`);
  }

  const badUrls = [
    { v: 1, id: 'u1', type: 'button', props: { label: 'Go', href: 'javascript:alert(1)' } },
    { v: 1, id: 'u2', type: 'button', props: { label: 'Go', href: 'j&#x61;vascript:alert(1)' } },
    { v: 1, id: 'u3', type: 'button', props: { label: 'Go', href: 'java\tscript:alert(1)' } },
    { v: 1, id: 'u4', type: 'media', props: { src: 'data:text/html,<script>alert(1)</script>', alt: 'bad' } },
    { v: 1, id: 'u5', type: 'media', props: { src: 'data:image/svg+xml;base64,PHN2Zz4=', alt: 'svg' } },
    { v: 1, id: 'u6', type: 'button', props: { label: 'Go', href: 'vbscript:msgbox(1)' } },
    { v: 1, id: 'u7', type: 'card', props: { title: 'Proto', href: '//evil.example/redirect' } }
  ];
  for (const payload of badUrls) {
    const res = validateKuiFrame(payload, 6);
    assert.strictEqual(res.ok, false, `Disallowed URL must fail: ${JSON.stringify(payload)}`);
    assert.strictEqual(res.code, 'DISALLOWED_URL', `expected DISALLOWED_URL for ${JSON.stringify(payload)}, got ${res.code}`);
  }

  const decoder = new KuiStreamDecoder();
  const badJsonEvents = [...decoder.pushChunk('{not-json\n'), ...decoder.flush()];
  assert.strictEqual(badJsonEvents[0].kind, 'rejected');
  if (badJsonEvents[0].kind === 'rejected') {
    assert.strictEqual(badJsonEvents[0].error.code, 'MALFORMED_CHUNK');
  }

  const mixedStream = [
    JSON.stringify({ v: 1, id: 'safe1', type: 'badge', props: { label: 'Healthy', tone: 'success' } }),
    JSON.stringify({ v: 1, id: 'evil1', type: 'card', props: { title: '<script>window.__xss=1</script>', href: 'javascript:alert(1)' } }),
    JSON.stringify({ v: 1, id: 'evil2', type: 'RogueModal', props: { html: '<iframe src=x>' } }),
    JSON.stringify({ v: 1, id: 'safe2', type: 'metric', props: { label: 'Uptime', value: '99.99%' } })
  ].join('\n');

  const mixedResult = await consumeGenerativeUiChunks([mixedStream], { target: 'angular' });
  assert.strictEqual(mixedResult.ok, true);
  assert.strictEqual(mixedResult.nodes.length, 2, 'only validated nodes may pass to render');
  assert.strictEqual(mixedResult.rejected.length, 2, 'both unsafe/unknown frames must be rejected');
  assert.ok(mixedResult.rendered);
  assert.ok(!mixedResult.rendered.htmlPreview.includes('__xss'), 'rejected XSS payload must never render');
  assert.ok(!mixedResult.rendered.htmlPreview.includes('javascript:'), 'rejected URL must never render');
  assert.ok(!mixedResult.rendered.code.includes('RogueModal'), 'unknown component must never render');
}

async function testRouterOnlyInferenceAndNoExternalGateways(): Promise<void> {
  const noTargets = await streamGenerativeUi({
    prompt: 'Render service metrics',
    target: 'nuxt',
    targetResolver: () => []
  });
  assert.strictEqual(noTargets.ok, false);
  assert.strictEqual(noTargets.code, 'NO_ROUTER_TARGETS');
  assert.strictEqual(noTargets.rendered, null);

  let attempts = 0;
  const routed = await streamGenerativeUi({
    prompt: 'Render service metrics',
    target: 'nuxt',
    seed: 'router-check',
    targetResolver: () => [
      { kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', api_key: '', apiKey: '', model: 'broken-model' },
      { kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', api_key: '', apiKey: '', model: 'healthy-model' }
    ],
    chatSender: async (target) => {
      attempts += 1;
      if (target.model === 'broken-model') {
        const err = new Error('HTTP 503') as Error & { status?: number };
        err.status = 503;
        throw err;
      }
      return {
        text: [
          JSON.stringify({ v: 1, id: 'm9', type: 'metric', props: { label: 'Router Hits', value: '42', icon: 'pulse' } }),
          JSON.stringify({ v: 1, type: 'done' })
        ].join('\n'),
        content: '',
        reasoning: '',
        model_used: target.model,
        usage: null,
        raw: null
      };
    }
  });
  assert.strictEqual(attempts, 2, 'must fail over cleanly across Konoha router targets');
  assert.strictEqual(routed.ok, true);
  assert.strictEqual(routed.modelUsed, 'healthy-model');
  assert.strictEqual(routed.nodes.length, 1);
  assert.strictEqual(routed.rendered?.target, 'nuxt');

  const modDir = path.join(ROOT, 'src', 'mcp', 'generative_ui');
  for (const file of fs.readdirSync(modDir)) {
    const src = fs.readFileSync(path.join(modDir, file), 'utf8');
    assert.ok(!/openui\.com|api\.thesys|thesys\.dev|@openuidev/i.test(src), `${file} must not reference external OpenUI/Thesys gateways or packages`);
  }

  // Task C: progressive contentDelta streaming fires onEvent multiple times before sendChat resolves.
  const lineMeta = JSON.stringify({ v: 1, type: 'meta', seed: 'progressive-demo', theme: 'dark' });
  const lineMetric = JSON.stringify({ v: 1, id: 'pm1', type: 'metric', props: { label: 'Stream FPS', value: '60', icon: 'pulse' } });
  const lineList = JSON.stringify({ v: 1, id: 'pl1', type: 'list', props: { items: [{ title: 'Delta 1', detail: 'Arrived early' }] } });
  const lineDone = JSON.stringify({ v: 1, type: 'done' });
  const deltaSequence = [
    `${lineMeta}\n${lineMetric.slice(0, 20)}`,
    `${lineMetric.slice(20)}\n`,
    `${lineList}\n`,
    `${lineDone}\n`
  ];
  let settled = false;
  let preResolveEventCount = 0;
  const progressiveEvents: Array<{ type: string }> = [];

  const progressiveRes = await streamGenerativeUi({
    prompt: 'Stream telemetry progressively',
    target: 'sveltekit',
    onEvent: (ev) => {
      progressiveEvents.push(ev);
      if (!settled) preResolveEventCount += 1;
    },
    targetResolver: () => [
      { kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', api_key: '', apiKey: '', model: 'stream-model' }
    ],
    chatSender: async (target, chatArgs) => {
      let acc = '';
      for (const delta of deltaSequence) {
        acc += delta;
        chatArgs.onProgress?.({
          model: target.model,
          contentLength: acc.length,
          reasoningLength: 0,
          usage: null,
          contentDelta: delta
        } as Parameters<NonNullable<typeof chatArgs.onProgress>>[0]);
        await new Promise((r) => setTimeout(r, 5));
      }
      assert.ok(preResolveEventCount >= 3, `expected progressive events before resolve, got ${preResolveEventCount}`);
      settled = true;
      return { text: acc, content: acc, reasoning: '', model_used: target.model, usage: null, raw: null };
    }
  });

  assert.strictEqual(progressiveRes.ok, true);
  assert.strictEqual(progressiveRes.nodes.length, 2, 'progressive stream must not duplicate nodes when full text also returns');
  assert.strictEqual(progressiveEvents.filter((e) => e.type === 'component').length, 2);
  assert.ok(preResolveEventCount >= 3, 'onEvent must have fired multiple times before promise resolution');
}

async function testReconciliationEdgeCases(): Promise<void> {
  const routerTargets = [
    { kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', api_key: '', apiKey: '', model: 'reconcile-model' }
  ];
  const makeFrame = (id: string, label: string, value: string): string =>
    JSON.stringify({ v: 1, id, type: 'metric', props: { label, value, icon: 'pulse' } });
  const metaLine = (seed: string): string => JSON.stringify({ v: 1, type: 'meta', seed, theme: 'dark' });
  const doneLine = JSON.stringify({ v: 1, type: 'done' });

  // (a1) Longer non-matching prefix: deltas emitted m1; fullText rewrites header + adds m2 and m3.
  const mismatchLongText = [
    metaLine('auth-long'),
    makeFrame('m1', 'Authoritative One', '101'),
    makeFrame('m2', 'Authoritative Two', '202'),
    makeFrame('m3', 'Authoritative Three', '303'),
    doneLine
  ].join('\n');
  const mismatchLongRes = await streamGenerativeUi({
    prompt: 'Mismatch longer test',
    target: 'nextjs',
    targetResolver: () => routerTargets,
    chatSender: async (target, chatArgs) => {
      const staleDelta = `${metaLine('stale-draft')}\n${makeFrame('m1', 'Stale Draft', '0')}\n`;
      chatArgs.onProgress?.({ model: target.model, contentLength: staleDelta.length, reasoningLength: 0, usage: null, contentDelta: staleDelta });
      return { text: mismatchLongText, content: mismatchLongText, reasoning: '', model_used: target.model, usage: null, raw: null };
    }
  });
  assert.strictEqual(mismatchLongRes.ok, true);
  assert.deepStrictEqual(mismatchLongRes.nodes.map((n) => n.id), ['m1', 'm2', 'm3'], 'mismatch (longer) must keep all fullText components without drops or duplicates');
  assert.strictEqual(mismatchLongRes.rendered?.tokens.seed, 'auth-long', 'reconciled seed must come from authoritative fullText');
  assert.ok(mismatchLongRes.rendered?.code.includes('Authoritative One'), 'stale streamed props must be replaced by fullText');

  // (a2) Same-length / different-content: fullText has exact same byte length as streamed deltas, different ID/content.
  const sameLenDelta = `${metaLine('s-same')}\n${makeFrame('d1', 'Delta Metric A', '11')}\n${doneLine}`;
  const sameLenFull = `${metaLine('s-same')}\n${makeFrame('f1', 'Final Metric A', '99')}\n${doneLine}`;
  assert.strictEqual(sameLenFull.length, sameLenDelta.length, 'fixture lengths must match to isolate equal-length mismatch guard');
  const sameLenRes = await streamGenerativeUi({
    prompt: 'Mismatch equal length test',
    target: 'sveltekit',
    targetResolver: () => routerTargets,
    chatSender: async (target, chatArgs) => {
      chatArgs.onProgress?.({ model: target.model, contentLength: sameLenDelta.length, reasoningLength: 0, usage: null, contentDelta: sameLenDelta });
      return { text: sameLenFull, content: sameLenFull, reasoning: '', model_used: target.model, usage: null, raw: null };
    }
  });
  assert.strictEqual(sameLenRes.ok, true);
  assert.deepStrictEqual(sameLenRes.nodes.map((n) => n.id), ['f1'], 'equal-length divergent fullText must replace streamed node without duplicates');

  // (b) Shorter authoritative fullText: deltas streamed extra stale component(s) + bad line, provider final text is shorter.
  const badDeltaFrame = JSON.stringify({ v: 1, id: 'bad1', type: 'RogueWidget', props: {} });
  const shorterDelta = [
    metaLine('short-stream'),
    makeFrame('s1', 'Keep Metric', '10'),
    badDeltaFrame,
    makeFrame('s2', 'Stale Dropped One', '20'),
    makeFrame('s3', 'Stale Dropped Two', '30'),
    doneLine
  ].join('\n');
  const shorterFull = [
    metaLine('short-final'),
    makeFrame('s1', 'Keep Metric Revised', '11'),
    doneLine
  ].join('\n');
  assert.ok(shorterFull.length < shorterDelta.length, 'fixture fullText must be shorter than streamed text');
  const shorterRes = await streamGenerativeUi({
    prompt: 'Shorter rewrite test',
    target: 'nuxt',
    targetResolver: () => routerTargets,
    chatSender: async (target, chatArgs) => {
      chatArgs.onProgress?.({ model: target.model, contentLength: shorterDelta.length, reasoningLength: 0, usage: null, contentDelta: shorterDelta });
      return { text: shorterFull, content: shorterFull, reasoning: '', model_used: target.model, usage: null, raw: null };
    }
  });
  assert.strictEqual(shorterRes.ok, true);
  assert.deepStrictEqual(shorterRes.nodes.map((n) => n.id), ['s1'], 'shorter fullText must drop stale streamed nodes');
  assert.strictEqual(shorterRes.rejected.length, 0, 'shorter fullText reconciliation must drop stale streamed rejection errors');
  assert.strictEqual(shorterRes.rendered?.tokens.seed, 'short-final');
  assert.ok(shorterRes.rendered?.code.includes('Keep Metric Revised'), 'authoritative shorter node value must win');

  // (c) Existing fast paths intact: no-delta sender & longer matching-prefix sender produce exact expected nodes.
  const noDeltaFull = [metaLine('no-delta'), makeFrame('nd1', 'No Delta Node', '77'), makeFrame('nd2', 'Second Node', '88'), doneLine].join('\n');
  const noDeltaRes = await streamGenerativeUi({
    prompt: 'No delta path',
    target: 'angular',
    targetResolver: () => routerTargets,
    chatSender: async (target) => ({ text: noDeltaFull, content: noDeltaFull, reasoning: '', model_used: target.model, usage: null, raw: null })
  });
  assert.strictEqual(noDeltaRes.ok, true);
  assert.deepStrictEqual(noDeltaRes.nodes.map((n) => n.id), ['nd1', 'nd2']);

  const prefixPart = `${metaLine('prefix-ok')}\n${makeFrame('px1', 'Prefix Node', '1')}\n`;
  const tailPart = `${makeFrame('px2', 'Tail Node', '2')}\n${doneLine}`;
  const prefixRes = await streamGenerativeUi({
    prompt: 'Matching prefix tail path',
    target: 'nextjs',
    targetResolver: () => routerTargets,
    chatSender: async (target, chatArgs) => {
      chatArgs.onProgress?.({ model: target.model, contentLength: prefixPart.length, reasoningLength: 0, usage: null, contentDelta: prefixPart });
      return { text: `${prefixPart}${tailPart}`, content: `${prefixPart}${tailPart}`, reasoning: '', model_used: target.model, usage: null, raw: null };
    }
  });
  assert.strictEqual(prefixRes.ok, true);
  assert.deepStrictEqual(prefixRes.nodes.map((n) => n.id), ['px1', 'px2']);
}

function testBuildSpecsUnchanged(): void {
  for (const fw of ['nextjs', 'sveltekit', 'nuxt', 'angular'] as const) {
    const raw = buildFromText('studio-alpha', 'Architecture portfolio with 3D spatial archive.', fw);
    const spec = JSON.parse(raw);
    assert.strictEqual(spec.status, 'success');
    assert.strictEqual(spec.mode, 'build_from_text');
    assert.strictEqual(spec.framework, fw);
    assert.deepStrictEqual(spec.design_brief.fields, DESIGN_BRIEF_FIELDS);
    assert.ok(spec.design_tokens.gradient_palette.css_tokens_block.includes('--grad-1:'));
    assert.ok(Array.isArray(spec.directives) && spec.directives.length > 5);
    assert.ok(Array.isArray(spec.validation_commands) && spec.validation_commands.length >= 2);
    assert.ok(!raw.includes('kui-1') && !raw.includes('generative_ui'), 'build_from_text output must stay untouched by runtime DSL');
  }

  runtimeState.setWorkspaceRoot(ROOT);
  const srcDir = fs.mkdtempSync(path.join(ROOT, '.tmp-genui-src-'));
  try {
    fs.writeFileSync(path.join(srcDir, 'index.html'), '<!doctype html><html><body><h1>Studio</h1></body></html>');
    fs.writeFileSync(path.join(srcDir, 'preview.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const rawSource = buildFromSource('studio-src', srcDir, 'nextjs');
    const sourceSpec = JSON.parse(rawSource);
    assert.strictEqual(sourceSpec.status, 'success');
    assert.strictEqual(sourceSpec.mode, 'build_from_source');
    assert.strictEqual(sourceSpec.source_fidelity, true);
    assert.ok(sourceSpec.design_tokens.gradient_palette.css_tokens_block.includes('--grad-1:'));
    assert.strictEqual(sourceSpec.detected_images.length, 1);
    assert.ok(!rawSource.includes('kui-1'), 'build_from_source output must stay untouched by runtime DSL');
  } finally {
    tryRmSyncWithRetry(srcDir, { label: 'genui-src' });
  }
}

function testRendererDefenseInDepthHardening(): void {
  const baseTokens = buildGenerativeUiThemeTokens('hardening-seed', 'dark');
  const hostileCss = [
    baseTokens.cssStylesheet,
    '/* backtick ` backslash \\ interp ${process.exit(1)} */',
    '.breakout { content: "</style><script>alert(1)</script></STYLE>"; }'
  ].join('\n');
  const hostileTokens = { ...baseTokens, cssStylesheet: hostileCss };

  const minimalNodes = [
    { v: 1 as const, id: 'c_safe', type: 'card' as const, props: { title: 'Safe Card', href: 'https://konoha.local/ok' } }
  ];

  const expectedEscapedCss = JSON.stringify(escapeStyleTagContent(hostileCss));
  const ngOut = renderGenerativeUi(minimalNodes, { target: 'angular', tokens: hostileTokens });
  assert.ok(!ngOut.code.includes('styles: [`'), 'angular must emit JSON-stringified styles, never a template literal');
  assert.ok(
    ngOut.code.includes(`styles: [${expectedEscapedCss}]`),
    'angular styles array must JSON-escape backticks, backslashes, ${...} interpolations, and </style'
  );

  const nextOut = renderGenerativeUi(minimalNodes, { target: 'nextjs', tokens: hostileTokens });
  assert.ok(
    nextOut.code.includes(`const KUI_CSS = ${expectedEscapedCss};`),
    'nextjs KUI_CSS must JSON-escape backticks, backslashes, ${...} interpolations, and </style'
  );

  for (const fw of ['sveltekit', 'nuxt'] as const) {
    const out = renderGenerativeUi(minimalNodes, { target: fw, tokens: hostileTokens });
    const styleBlocks = out.code.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || [];
    assert.strictEqual(styleBlocks.length, 1, `${fw}: hostile </style> payload must not break out of single <style> block`);
    assert.ok(!/<\/style>/i.test(styleBlocks[0].slice(styleBlocks[0].indexOf('>') + 1, -'</style>'.length)), `${fw}: inner style body must not contain raw </style>`);
    assert.ok(!out.code.replace(styleBlocks[0], '').includes('<script>alert(1)</script>'), `${fw}: breakout script must remain neutralized inside <style>`);
    assert.ok(out.code.includes('<\\/style'), `${fw}: must escape </style inside stylesheet`);
  }

  const unvalidatedNodes = [
    {
      v: 1 as const,
      id: 'hero_bad',
      type: 'hero' as const,
      props: {
        title: 'Direct Renderer Test',
        summary: 'Bypassing Zod to verify renderer URL sanitization.',
        slides: [
          { title: 'Bad Slide', imageUrl: 'javascript:alert("img")' },
          { title: 'Good Slide', imageUrl: '/safe-slide.webp' }
        ],
        primaryAction: { label: 'Bad CTA', href: 'vbscript:msgbox(1)' }
      }
    },
    { v: 1 as const, id: 'card_bad', type: 'card' as const, props: { title: 'Card Bad', href: 'javascript:alert("card")' } },
    { v: 1 as const, id: 'media_bad', type: 'media' as const, props: { src: 'data:text/html,<script>alert(1)</script>', alt: 'Evil media' } },
    { v: 1 as const, id: 'btn_bad', type: 'button' as const, props: { label: 'Click', href: 'file:///etc/passwd', action: 'safe_fallback' } },
    {
      v: 1 as const,
      id: 'list_bad',
      type: 'list' as const,
      props: {
        items: [
          { title: 'Evil Item', href: '//evil.example/phish' },
          { title: 'Good Item', href: '#section-ok' }
        ]
      }
    }
  ];

  const disallowedTokens = ['javascript:', 'vbscript:', 'data:text/html', 'file:///etc/passwd', '//evil.example/phish'];
  for (const fw of GENERATIVE_UI_TARGETS) {
    const out = renderGenerativeUi(unvalidatedNodes, { target: fw, tokens: hostileTokens });
    for (const bad of disallowedTokens) {
      assert.ok(!out.code.toLowerCase().includes(bad), `${fw}: renderGenerativeUi code must strip disallowed URL "${bad}"`);
      assert.ok(!out.htmlPreview.toLowerCase().includes(bad), `${fw}: renderGenerativeUi htmlPreview must strip disallowed URL "${bad}"`);
    }
    assert.ok(out.code.includes('/safe-slide.webp') && out.code.includes('#section-ok'), `${fw}: safe URLs must be preserved`);
    assert.ok(out.htmlPreview.includes('/safe-slide.webp') && out.htmlPreview.includes('#section-ok'), `${fw}: safe URLs in htmlPreview must be preserved`);
    assert.ok(!out.htmlPreview.includes('data-kui-id="media_bad"'), `${fw}: media node with disallowed src must not emit broken/unsafe img`);
  }

  // Direct renderHtmlPreviewDocument call bypassing renderGenerativeUi entirely.
  const rawTree = buildKuiTree(unvalidatedNodes);
  const directHtml = renderHtmlPreviewDocument(rawTree, hostileTokens, 'nextjs');
  for (const bad of disallowedTokens) {
    assert.ok(!directHtml.toLowerCase().includes(bad), `renderHtmlPreviewDocument must strip disallowed URL "${bad}"`);
  }
  const htmlStyleBlocks = directHtml.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || [];
  assert.strictEqual(htmlStyleBlocks.length, 1, 'renderHtmlPreviewDocument must neutralize hostile </style> breakout');
  assert.ok(directHtml.includes('<\\/style'), 'renderHtmlPreviewDocument must escape </style inside <style>');
  assert.ok(directHtml.includes('/safe-slide.webp') && directHtml.includes('#section-ok'), 'renderHtmlPreviewDocument must preserve safe URLs');
}

async function main(): Promise<void> {
  console.log('Running test_generative_ui_stream...');
  await testChunkedHappyPathAndFourFrameworkParity();
  console.log('  ok   chunked streaming + 4-framework parity (Phosphor + glassmorphism + list/table/action)');
  testReservedComponentNames();
  console.log('  ok   reserved-word componentName guard + case-sensitive legal names');
  await testNegativeValidationAndSecurityRejection();
  console.log('  ok   Zod rejection + XSS/URL guards verified across unknown, malformed, XSS, and javascript:/data: payloads');
  testRendererDefenseInDepthHardening();
  console.log('  ok   renderer defense-in-depth CSS escaping (Angular/SvelteKit/Nuxt/HTML) + direct URL scheme sanitization verified');
  await testRouterOnlyInferenceAndNoExternalGateways();
  console.log('  ok   Konoha model-router-only inference, failover + progressive contentDelta streaming verified');
  await testReconciliationEdgeCases();
  console.log('  ok   prefix-mismatch, equal-length divergence, shorter fullText, and fast-path reconciliation verified');
  testBuildSpecsUnchanged();
  console.log('  ok   build_from_text and build_from_source unchanged');
  console.log('\nAll test_generative_ui_stream checks passed!');
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
