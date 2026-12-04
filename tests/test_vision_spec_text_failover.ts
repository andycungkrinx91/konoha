#!/usr/bin/env node
'use strict';

/**
 * Regression proof for three_asset model filtering and multi-provider text failover:
 *  1. Image-generation models (imageOutput: true, image-preview, dall-e, imagen,
 *     gpt-image, flux, sdxl, midjourney, comfyui) are excluded from discoverAll3DModels()
 *     and resolveChatTargets(), while user-selected text models are honored first.
 *  2. HTTP 404 (No active credentials for provider / model_not_found) records the dead
 *     provider prefix per baseUrl, skips subsequent targets sharing that prefix without
 *     duplicate 404 requests, and fails over cleanly past 4+ dead targets to a live
 *     fallback provider (e.g. adacode/adacode-2.0-pro).
 *  3. critiqueRender() and critiqueAndRepairSpec() do not truncate at targets.slice(0, 2)
 *     and fall back from rejected multimodal image input to text-only critique/repair.
 *  4. When all targets fail, synthesis throws clearly and critique/brief return structured failure.
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { SqliteDatabase, globalCircuitRegistry } = require('@konoha/kernel');

const {
  isImageGenerationModel,
  discoverAll3DModels,
  resolveChatTargets,
  resolveStageModels
} = require('../dist/src/mcp/three_asset/model_router');
const { generateObjectBrief, critiqueRender } = require('../dist/src/mcp/three_asset/spec_brief');
const { generateSceneSpecFromPrompt, critiqueAndRepairSpec } = require('../dist/src/mcp/three_asset/vision_spec');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+X9sAAAAASUVORK5CYII=',
  'base64'
);

interface RecordedCall {
  model: string;
  hasImage: boolean;
}

function startLoopbackServer(
  handler: (body: { model?: string; messages?: Array<{ content?: unknown }> }, res: import('node:http').ServerResponse) => void
): Promise<{ server: import('node:http').Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
            model?: string;
            messages?: Array<{ content?: unknown }>;
          };
          handler(parsed, res);
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: String(err) } }));
        }
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected numeric server address'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/v1` });
    });
  });
}

function hasMultimodalImage(messages: Array<{ content?: unknown }> | undefined): boolean {
  if (!Array.isArray(messages)) return false;
  return messages.some(
    (m) =>
      Array.isArray(m.content) &&
      m.content.some((part) => Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'image_url'))
  );
}

function buildTempFixtureHome(routerUrl: string, adacodeUrl: string): { homeDir: string; gridPath: string } {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vision-failover-'));
  fs.mkdirSync(path.join(homeDir, '.omp', 'agent'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.config', 'opencode'), { recursive: true });

  fs.writeFileSync(
    path.join(homeDir, '.omp', 'agent', 'models.yml'),
    `providers:\n  9router:\n    baseUrl: ${routerUrl}\n    apiKey: test-router-key\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.omp', 'agent', 'config.yml'),
    [
      'modelRoles:',
      '  default: 9router/nla/deepseek-v4.1-flash',
      '  task: 9router/ag/gemini-3.8-flash-high',
      '  vision: 9router/SC/deepseek/deepseek-v4-1-flash',
      '  plan: 9router/ag/gemini-3.8-flash-low',
      '  smol: 9router/dall-e-3',
      '  tiny: 9router/flux-pro'
    ].join('\n'),
    'utf8'
  );

  const ompDb = new SqliteDatabase(path.join(homeDir, '.omp', 'agent', 'models.db'));
  try {
    ompDb.exec('CREATE TABLE IF NOT EXISTS model_cache (models TEXT)');
    const cachedModels = [
      { id: 'custom-image-flagged', name: 'Custom Image Flagged', provider: '9router', imageOutput: true },
      { id: 'gemini-2.5-flash-image-preview', name: 'Gemini Image Preview', provider: '9router' },
      { id: 'imagen-3.0-generate', name: 'Imagen 3', provider: '9router' },
      { id: 'sdxl-turbo', name: 'SDXL Turbo', provider: '9router' },
      { id: 'midjourney-v6', name: 'Midjourney', provider: '9router' },
      { id: 'comfyui-workflow', name: 'ComfyUI', provider: '9router' },
      { id: 'gpt-image-1', name: 'GPT Image 1', provider: '9router' },
      { id: 'ag/gemini-3.8-flash-high', name: 'Gemini 3.8 High', provider: '9router' }
    ];
    ompDb.prepare('INSERT INTO model_cache (models) VALUES (?)').run(JSON.stringify(cachedModels));
  } finally {
    ompDb.close();
  }

  fs.writeFileSync(
    path.join(homeDir, '.config', 'opencode', 'opencode.json'),
    JSON.stringify({
      provider: {
        adacode: {
          options: { baseURL: adacodeUrl, apiKey: 'test-adacode-key' },
          models: {
            'custom-image-opencode': { name: 'Custom Opencode Image', imageOutput: true },
            'dall-e-3': { name: 'DALL-E 3' },
            'adacode-2.0-pro': { name: 'AdaCode 2.0 Pro' },
            'claude-sonnet-4-6': { name: 'Claude Sonnet 4.6' }
          }
        }
      }
    }),
    'utf8'
  );

  const gridPath = path.join(homeDir, 'grid.png');
  fs.writeFileSync(gridPath, TINY_PNG);
  return { homeDir, gridPath };
}

function resetFailoverCircuits(): void {
  globalCircuitRegistry.getOrCreate('yamanaka-3d-brief', 3, 60).recordSuccess();
  globalCircuitRegistry.getOrCreate('yamanaka-3d-critique', 3, 60).recordSuccess();
  globalCircuitRegistry.getOrCreate('yamanaka-llm-synthesis', 3, 60).recordSuccess();
}

async function run(): Promise<void> {
  console.log('Running test_vision_spec_text_failover...');

  const routerCalls: RecordedCall[] = [];
  const adacodeCalls: RecordedCall[] = [];
  let forceAllDead = false;

  const routerServer = await startLoopbackServer((body, res) => {
    const model = String(body.model || '');
    routerCalls.push({ model, hasImage: hasMultimodalImage(body.messages) });
    const provider = model.includes('/') ? model.split('/')[0] : 'unknown';
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `No active credentials for provider: ${provider}`, code: 'model_not_found' } }));
  });

  const adacodeServer = await startLoopbackServer((body, res) => {
    const model = String(body.model || '');
    const withImage = hasMultimodalImage(body.messages);
    adacodeCalls.push({ model, hasImage: withImage });

    if (forceAllDead) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'No active credentials for provider: adacode', code: 'model_not_found' } }));
      return;
    }

    if (model.includes('claude-sonnet-4-6')) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Trial ended for claude-sonnet-4-6' } }));
      return;
    }

    if (withImage) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Model adacode-2.0-pro is text-only; image_url is not supported' } }));
      return;
    }

    const userMsg = JSON.stringify(body.messages || []);
    let payload: Record<string, unknown>;
    if (userMsg.includes('critique') || userMsg.includes('Compare the multi-view render grid')) {
      payload = { score: 88, issues: [], summary: 'Proportions verified via text-only critique fallback.' };
    } else if (userMsg.includes('Decompose the subject')) {
      payload = {
        components: [
          { name: 'seat_panel', description: 'Carved wooden seat', relative_bbox: { w: 0.48, h: 0.06, d: 0.46 }, material: 'oak', color: '#8b5a2b' },
          { name: 'backrest', description: 'Slatted backrest', relative_bbox: { w: 0.46, h: 0.5, d: 0.06 }, material: 'oak', color: '#8b5a2b' }
        ],
        real_world_dimensions_m: { width_m: 0.5, height_m: 0.9, depth_m: 0.5 },
        proportions: { height_to_width_ratio: 1.8, notes: 'Standard dining chair' },
        materials: ['oak'],
        label_text: []
      };
    } else {
      payload = {
        name: 'WoodenChair',
        archetype: 'furniture',
        nodes: [
          { name: 'seat_panel', geometry: { type: 'roundedBox', params: { size: [0.5, 0.06, 0.5], radius: 0.01 } }, material: { type: 'physical', color: '#8b5a2b', roughness: 0.6 }, transform: { position: [0, 0.45, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
          { name: 'leg_fl', geometry: { type: 'cylinder', params: { radiusTop: 0.03, radiusBottom: 0.025, height: 0.45, radialSegments: 24 } }, material: { type: 'physical', color: '#78350f', roughness: 0.6 }, transform: { position: [-0.2, 0.225, 0.2], rotation: [0, 0, 0], scale: [1, 1, 1] } }
        ]
      };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }], usage: { prompt_tokens: 40, completion_tokens: 30 } }));
  });

  const prevRouterUrl = process.env.KONOHA_9ROUTER_URL;
  const { homeDir, gridPath } = buildTempFixtureHome(routerServer.baseUrl, adacodeServer.baseUrl);
  process.env.KONOHA_9ROUTER_URL = routerServer.baseUrl;

  try {
    // Image-generation model filtering
    const imageCases: unknown[] = [
      'gemini-2.5-flash-image-preview',
      'dall-e-3',
      'imagen-3.0-generate',
      'gpt-image-1',
      'flux-1-pro',
      'sdxl-turbo',
      'midjourney-v6',
      'comfyui-xl',
      { id: 'custom-photo-model', imageOutput: true },
      { id: 'custom-kind-image', kind: 'image' }
    ];
    for (const sample of imageCases) {
      assert.strictEqual(isImageGenerationModel(sample), true, `Must classify ${JSON.stringify(sample)} as image-gen`);
    }
    assert.strictEqual(isImageGenerationModel('adacode/adacode-2.0-pro'), false);
    assert.strictEqual(isImageGenerationModel('ag/gemini-3.8-flash-high'), false);

    const catalog = await discoverAll3DModels({ homeDir });
    assert.ok(catalog.models.length > 0, 'Catalog must still discover valid text models');
    for (const m of catalog.models) {
      assert.strictEqual(isImageGenerationModel(m), false, `discoverAll3DModels leaked image model: ${m.id}`);
    }
    const leakedIds = ['custom-image-flagged', 'custom-image-opencode', 'dall-e-3', 'flux-pro', 'gpt-image-1', 'imagen-3.0-generate', 'sdxl-turbo', 'midjourney-v6', 'comfyui-workflow', 'gemini-2.5-flash-image-preview'];
    for (const bad of leakedIds) {
      assert.strictEqual(catalog.models.some((m: { id: string }) => m.id.includes(bad)), false, `Catalog must exclude ${bad}`);
    }
    assert.ok(catalog.models.some((m: { id: string }) => m.id === 'adacode/adacode-2.0-pro'), 'Catalog must include live text model');

    const defaultTargets = resolveChatTargets({ homeDir, model: null });
    assert.ok(defaultTargets.length >= 5, 'resolveChatTargets must include 9router + fallback adacode targets');
    for (const t of defaultTargets) {
      assert.strictEqual(isImageGenerationModel(t.model), false, `resolveChatTargets leaked image model ${t.model}`);
    }
    const selectedTargets = resolveChatTargets({ homeDir, model: 'adacode/adacode-2.0-pro' });
    assert.strictEqual(selectedTargets[0].model, 'adacode/adacode-2.0-pro', 'Selected text model must rank first');
    const shortSelected = resolveChatTargets({ homeDir, model: 'adacode-2.0-pro' });
    assert.strictEqual(shortSelected[0].model, 'adacode/adacode-2.0-pro', 'Unprefixed selected text model must rank first');
    const stageModels = resolveStageModels({ homeDir, model: 'dall-e-3', critique: 'gpt-image-1', catalogModels: ['flux-pro', 'adacode/claude-sonnet-4-6'] });
    assert.strictEqual(isImageGenerationModel(stageModels.routing_model), false, 'Routing model must exclude image models');
    assert.strictEqual(stageModels.critique_model, 'adacode/claude-sonnet-4-6', 'Critique model must pick text model over image model');
    console.log('  ✓ Image-generation model filtering & selected text model priority verified');

    // Object brief: skip duplicate dead 9router prefix (ag) and fail over to live adacode
    resetFailoverCircuits();
    routerCalls.length = 0;
    adacodeCalls.length = 0;
    const briefRes = await generateObjectBrief('wooden chair', { homeDir, offline: false });
    assert.ok(briefRes.brief && briefRes.brief.components.length >= 2, `Expected live brief from adacode, got ${JSON.stringify(briefRes)}`);
    assert.strictEqual(briefRes.model_used, 'adacode-2.0-pro');
    assert.strictEqual(routerCalls.length, 3, `Expected exactly 3 9router calls (skipping duplicate ag prefix), got ${routerCalls.length}`);
    assert.strictEqual(routerCalls.filter((c) => c.model.startsWith('ag/')).length, 1, 'Duplicate ag prefix must be skipped');
    assert.strictEqual(adacodeCalls.length, 1);

    // Prompt synthesis: skip duplicate dead prefix and fail over past 9router to live adacode
    resetFailoverCircuits();
    routerCalls.length = 0;
    adacodeCalls.length = 0;
    const promptRes = await generateSceneSpecFromPrompt('wooden chair', { homeDir, offline: false });
    assert.strictEqual(promptRes.source, 'prompt_synthesis');
    assert.strictEqual(promptRes.model_used, 'adacode-2.0-pro');
    assert.strictEqual(routerCalls.length, 3, 'Prompt synthesis must skip duplicate dead ag prefix on 9router');
    assert.strictEqual(adacodeCalls.length, 1);

    // Critique render: must NOT truncate at targets.slice(0, 2); falls back from 400 image rejection to text-only
    resetFailoverCircuits();
    routerCalls.length = 0;
    adacodeCalls.length = 0;
    const critiqueRes = await critiqueRender({ gridPath, prompt: 'wooden chair', homeDir, offline: false });
    assert.ok(critiqueRes.critique && critiqueRes.critique.score === 88, `Expected live text-only critique fallback, got ${JSON.stringify(critiqueRes)}`);
    assert.strictEqual(critiqueRes.model_used, 'adacode-2.0-pro');
    assert.strictEqual(critiqueRes.mode, 'text_only');
    assert.strictEqual(routerCalls.length, 3, 'Critique must skip duplicate dead ag prefix on 9router');
    assert.deepStrictEqual(
      adacodeCalls.map((c) => c.hasImage),
      [true, false],
      'Critique must try multimodal first and fall back to text-only when rejected'
    );

    // critiqueAndRepairSpec: must fail over past dead 9router targets and fall back to text-only repair
    resetFailoverCircuits();
    routerCalls.length = 0;
    adacodeCalls.length = 0;
    const repairRes = await critiqueAndRepairSpec({
      dslScript: 'box seat 0.5 0.06 0.5 at 0 0.45 0',
      image_path: gridPath,
      preview_png_path: gridPath,
      homeDir
    });
    assert.strictEqual(repairRes.applied, true, `Expected critiqueAndRepairSpec to succeed via text fallback: ${JSON.stringify(repairRes)}`);
    assert.strictEqual(repairRes.model_used, 'adacode-2.0-pro');
    assert.strictEqual(routerCalls.length, 3, 'critiqueAndRepairSpec must skip duplicate dead prefix on 9router');
    console.log('  ✓ HTTP 404 prefix-skip failover & text-only critique fallback verified');

    // Negative path: when every target returns 404/failure, fail loudly without duplicate prefix retries
    resetFailoverCircuits();
    forceAllDead = true;
    routerCalls.length = 0;
    adacodeCalls.length = 0;
    const deadBrief = await generateObjectBrief('wooden chair', { homeDir, offline: false });
    assert.strictEqual(deadBrief.brief, null);
    assert.strictEqual(deadBrief.fallback_reason, 'All brief targets failed');
    assert.strictEqual(routerCalls.filter((c) => c.model.startsWith('ag/')).length, 1);
    assert.strictEqual(adacodeCalls.filter((c) => c.model.includes('claude-sonnet-4-6')).length, 0, 'Dead adacode prefix must skip second adacode model');

    resetFailoverCircuits();
    await assert.rejects(
      () => generateSceneSpecFromPrompt('custom uncatalogued orbital resonator xyz', { homeDir, offline: false }),
      /3D LLM synthesis failed/i
    );
    resetFailoverCircuits();
    const deadCritique = await critiqueRender({ gridPath, prompt: 'wooden chair', homeDir, offline: false });
    assert.strictEqual(deadCritique.critique, null);
    assert.strictEqual(deadCritique.fallback_reason, 'All critique targets failed');
    console.log('  ✓ All-targets-failed negative paths and prefix deduplication verified');
  } finally {
    if (prevRouterUrl === undefined) delete process.env.KONOHA_9ROUTER_URL;
    else process.env.KONOHA_9ROUTER_URL = prevRouterUrl;
    resetFailoverCircuits();
    await new Promise<void>((resolve) => routerServer.server.close(() => resolve()));
    await new Promise<void>((resolve) => adacodeServer.server.close(() => resolve()));
    fs.rmSync(homeDir, { recursive: true, force: true });
  }

  console.log('\nAll test_vision_spec_text_failover tests passed!');
}

run().catch((err) => {
  console.error('test_vision_spec_text_failover failed:', err);
  process.exit(1);
});
