#!/usr/bin/env node
'use strict';

/**
 * Verifies Client Coding Agent discovery (including agy models CLI slug parsing,
 * caching, and unauthenticated fallback), AnimeStorySpec 4-shot defaults and stage
 * discrimination, non-duplicating 2D LLM artwork validation, and HTTP 404 failover.
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { spawnSync }: typeof import('node:child_process') = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const {
  discoverClientModels,
  _resetAntigravityModelCacheForTest,
  _resolveAgyModelsSpawnSpec
} = require(path.join(ROOT, 'dist/src/client_model_discovery'));
const { getConnection, setupSchema, closeConnection } = require(path.join(ROOT, 'dist/src/db'));
const { closeInboxConnection } = require(path.join(ROOT, 'packages/domain/dist/queue/inbox'));
const { closeConnection: closeCodeIntelConnection } = require(path.join(ROOT, 'packages/domain/dist/code_intel/store'));
const { SqliteDatabase } = require('@konoha/kernel');
const modelRouter = require(path.join(ROOT, 'dist/src/mcp/three_asset/model_router'));
const { resolveClientSpawnSpec } = require(path.join(ROOT, 'dist/src/mcp/three_asset/client_agent_targets'));
const { synthesize2DScenesWithLlm } = require(path.join(ROOT, 'dist/src/workflow/yamanaka/anime_story/llm_2d_art_synthesizer'));
const { compilePromptToStorySpec, resolveStageKind } = require(path.join(ROOT, 'dist/src/workflow/yamanaka/anime_story/prompt_to_spec'));
const { validateAnimeStorySpec } = require(path.join(ROOT, 'dist/src/workflow/yamanaka/anime_story/story_schema'));
const { createYamanakaStudioController } = require(path.join(ROOT, 'packages/adapters/dist/http/web/controllers/yamanaka_studio_controller'));
const modelGuard = require(path.join(ROOT, 'apps/web/src/lib/features/studio3d/modelSelectionGuard.ts'));
const { writeFakeCli } = require('./helpers/fake_cli.ts');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

function seedClientFixtureHome(routerUrl: string, adacodeUrl: string): {
  homeDir: string;
  agyBin: string;
  agyCallsFile: string;
  agyUnauthBin: string;
} {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-client-2d-'));
  for (const rel of ['.claude', '.codex', '.gemini/antigravity-cli', '.commandcode', '.pi/agent', '.config/opencode', '.omp/agent', 'bin']) {
    fs.mkdirSync(path.join(homeDir, rel), { recursive: true });
  }

  const binDir = path.join(homeDir, 'bin');
  const agyCallsFile = path.join(homeDir, 'agy_calls.log');
  const agyBin = writeFakeCli(binDir, 'agy', {
    callLogPath: agyCallsFile,
    expectedFirstArg: 'models',
    stderr: 'Fetching available models...',
    stdout: [
      'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
      'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
      'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
      'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)'
    ],
    exitCode: 0
  });
  const agyUnauthBin = writeFakeCli(binDir, 'agy_unauth', {
    stderr: 'Error: Please sign in to view available models. Launch the CLI without arguments to sign in.',
    exitCode: 1
  });

  fs.writeFileSync(path.join(homeDir, '.claude.json'), '{}', 'utf8');
  fs.writeFileSync(
    path.join(homeDir, '.claude', 'settings.json'),
    JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: routerUrl,
        ANTHROPIC_AUTH_TOKEN: 'test-token',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'smd/deepseek-v4.1-flash-1017',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'smd/deepseek-v4.1-flash'
      },
      model: 'opus'
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(homeDir, '.codex', 'config.toml'), 'model = "gpt-4o-custom"\n', 'utf8');
  fs.writeFileSync(
    path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json'),
    JSON.stringify({ model: 'Gemini 4 Hydrogen (High)' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.commandcode', 'config.json'),
    JSON.stringify({ provider: 'command-code', model: 'zai-org/GLM-5.3' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.pi', 'agent', 'settings.json'),
    JSON.stringify({ modelThinkingLevels: { 'localllm-dattio/glm-5.3': 'minimal' } }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.config', 'opencode', 'opencode.json'),
    JSON.stringify({
      provider: {
        adacode: {
          options: { baseURL: adacodeUrl, apiKey: 'test-adacode-key' },
          models: {
            'adacode-2.0-pro': { name: 'AdaCode 2.0 Pro' },
            'adacode-img': { name: 'AdaCode Image', imageOutput: true }
          }
        }
      }
    }),
    'utf8'
  );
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
      '  tiny: 9router/nla/glm-5.3-flash:off',
      '  slow: 9router/ag/gemini-3.8-flash-high:high',
      '  web: web/parallel',
      '  image: openai/gpt-image-2'
    ].join('\n'),
    'utf8'
  );

  const ompDb = new SqliteDatabase(path.join(homeDir, '.omp', 'agent', 'models.db'));
  try {
    ompDb.exec('CREATE TABLE IF NOT EXISTS model_cache (models TEXT)');
    const cached = [
      { id: 'zai-org/GLM-5.3', name: 'GLM-5.3', provider: 'commandcode' },
      { id: 'unconfigured-factory-only', name: 'Unconfigured Factory', provider: 'factory-droid' },
      { id: 'ag/gemini-3.8-flash-low', name: 'Gemini 3.8 Low', provider: '9router' }
    ];
    ompDb.prepare('INSERT INTO model_cache (models) VALUES (?)').run(JSON.stringify(cached));
  } finally {
    ompDb.close();
  }
  return { homeDir, agyBin, agyCallsFile, agyUnauthBin };
}

function makeLayeredSvg(accent: string, label: string): string {
  return `<svg viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg"><g id="layer-bg"><rect width="640" height="360" fill="#0f172a"/></g><g id="layer-mid"><rect x="40" y="60" width="560" height="220" fill="#1e293b"/></g><g id="layer-hero"><circle cx="320" cy="180" r="70" fill="${accent}"/><text x="20" y="30">${label}</text></g><g id="layer-fg"><line x1="0" y1="340" x2="640" y2="340" stroke="${accent}"/></g></svg>`;
}

function startMockServer(handler: (body: Record<string, unknown>, res: import('node:http').ServerResponse) => void): Promise<{
  server: import('node:http').Server;
  baseUrl: string;
}> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch (_) {
          parsed = {};
        }
        handler(parsed, res);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/v1` });
    });
  });
}

async function invokeControllerJson(
  handler: (req: unknown, res: unknown, ctx: unknown, url: URL, pathname: string, method: string) => Promise<boolean> | boolean,
  pathname: string,
  bodyObj: Record<string, unknown>
): Promise<{ status: number; json: Record<string, unknown> }> {
  let status = 200;
  let raw = '';
  const fakeReq = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    on(ev: string, fn: (chunk?: unknown) => void) {
      if (ev === 'data') fn(Buffer.from(JSON.stringify(bodyObj)));
      if (ev === 'end') fn();
      return fakeReq;
    }
  };
  const fakeRes = {
    writeHead(s: number) { status = s; },
    end(chunk?: unknown) { raw = String(chunk || ''); }
  };
  await handler(fakeReq, fakeRes, {}, new URL(`http://127.0.0.1${pathname}`), pathname, 'POST');
  return { status, json: JSON.parse(raw || '{}') as Record<string, unknown> };
}

async function run(): Promise<void> {
  console.log('Running test_client_agent_model_discovery_and_2d_failover...');

  const routerCalls: string[] = [];
  const adacodeCalls: string[] = [];

  const mockRouter = await startMockServer((body, res) => {
    const model = String(body.model || '');
    routerCalls.push(model);
    const prefix = model.split('/')[0] || 'unknown';
    const provLabel = prefix === 'ag' ? 'antigravity' : prefix;
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `No active credentials for provider: ${provLabel}`, code: 'model_not_found' } }));
  });

  const mockAdacode = await startMockServer((body, res) => {
    const model = String(body.model || '');
    adacodeCalls.push(model);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-test',
      model,
      choices: [{
        message: {
          content: JSON.stringify({
            scenes: [
              { shotId: 'shot_1', name: 'hero_view', caption: 'Hero', svg: makeLayeredSvg('#38bdf8', 'Hero') },
              { shotId: 'shot_2', name: 'detail_closeup', caption: 'Detail', svg: makeLayeredSvg('#f59e0b', 'Detail') }
            ]
          })
        }
      }]
    }));
  });

  const { homeDir: fixtureHome, agyBin, agyCallsFile, agyUnauthBin } = seedClientFixtureHome(mockRouter.baseUrl, mockAdacode.baseUrl);
  const dbPath = path.join(fixtureHome, 'konoha_test.db');
  const prevDbEnv = process.env.KONOHA_DB_PATH;
  const prevAgyEnv = process.env.KONOHA_AGY_BIN;
  process.env.KONOHA_DB_PATH = dbPath;
  process.env.KONOHA_AGY_BIN = agyBin;
  _resetAntigravityModelCacheForTest();
  const conn = getConnection(dbPath);
  setupSchema(conn);

  try {
    // Direct coding agent discovery including agy models CLI slugs + caching + signed-out suppression
    const clientModels = discoverClientModels(fixtureHome) as Array<Record<string, unknown>>;
    const byId = new Map(clientModels.map((m) => [String(m.id), m]));
    assert.strictEqual(byId.get('smd/deepseek-v4.1-flash-1017')?.source, 'client:claudecode');
    assert.strictEqual(byId.get('smd/deepseek-v4.1-flash')?.source, 'client:claudecode');
    assert.strictEqual(byId.has('opus'), false, 'Bare Claude alias opus must not duplicate resolved ANTHROPIC_DEFAULT_OPUS_MODEL');
    assert.strictEqual(byId.get('gpt-4o-custom')?.source, 'client:codex');
    assert.strictEqual(byId.get('gemini-4-hydrogen-high')?.source, 'client:antigravity');
    assert.strictEqual(byId.get('gemini-4-hydrogen-high')?.model_name, 'Gemini 4 Hydrogen (High)');
    assert.strictEqual(byId.get('gemini-4-hydrogen-high')?.isDefault, true);
    assert.strictEqual(byId.get('gemini-4-hydrogen-xhigh')?.source, 'client:antigravity');
    assert.strictEqual(byId.get('gemini-4-hydrogen-low')?.source, 'client:antigravity');
    assert.strictEqual(byId.has('Gemini 4 Hydrogen (High)'), false, 'Display label must not be emitted as model id');
    assert.strictEqual(byId.get('zai-org/GLM-5.3')?.source, 'client:command-code', 'OMP cache must not swallow commandcode');
    assert.strictEqual(byId.get('localllm-dattio/glm-5.3')?.source, 'client:pi');
    assert.strictEqual(byId.get('adacode/adacode-2.0-pro')?.source, 'client:opencode');
    assert.strictEqual(byId.has('unconfigured-factory-only'), false, 'Unconfigured OMP factory-droid cache rows must be excluded');
    assert.strictEqual(byId.has('web/parallel'), false, 'Utility role web must be excluded');
    assert.strictEqual(byId.has('openai/gpt-image-2'), false, 'Utility role image must be excluded');

    discoverClientModels(fixtureHome);
    assert.strictEqual(fs.readFileSync(agyCallsFile, 'utf8').trim().split('\n').length, 1, 'agy models result must be cached across immediate calls');

    process.env.KONOHA_AGY_BIN = agyUnauthBin;
    _resetAntigravityModelCacheForTest();
    const unauthModels = discoverClientModels(fixtureHome) as Array<Record<string, unknown>>;
    assert.strictEqual(unauthModels.some((m) => m.source === 'client:antigravity'), false, 'Signed-out agy must emit zero models rather than scraping display labels');

    process.env.KONOHA_AGY_BIN = '';
    _resetAntigravityModelCacheForTest();
    const absentModels = discoverClientModels(fixtureHome) as Array<Record<string, unknown>>;
    assert.strictEqual(absentModels.some((m) => m.source === 'client:antigravity'), false, 'Absent agy binary must emit zero models');

    process.env.KONOHA_AGY_BIN = agyBin;
    _resetAntigravityModelCacheForTest();
    console.log('  ✓ agy models CLI slug parsing, default matching, TTL cache, and signed-out/absent handling verified');

    // discoverAll3DModels() preserves Client Coding Agents even when 9router is configured
    const catalog = await modelRouter.discoverAll3DModels({ homeDir: fixtureHome, conn });
    const clientGroupIds = new Set((catalog.groups.client_agents || []).map((m: { id: string }) => m.id));
    for (const expectedId of [
      'smd/deepseek-v4.1-flash-1017',
      'smd/deepseek-v4.1-flash',
      'gemini-4-hydrogen-high',
      'gpt-4o-custom',
      'adacode/adacode-2.0-pro',
      'zai-org/GLM-5.3',
      'localllm-dattio/glm-5.3'
    ]) {
      assert.ok(clientGroupIds.has(expectedId), `groups.client_agents must retain ${expectedId} when 9router is configured`);
    }
    assert.strictEqual(clientGroupIds.has('adacode/adacode-img'), false, 'Image-generation model must be excluded from text catalog');
    const targetList = modelRouter.resolveChatTargets({ homeDir: fixtureHome, conn }) as Array<{ model: string }>;
    assert.strictEqual(targetList.some((t) => /:off$/i.test(String(t.model))), false, 'Effort suffix :off must be stripped');
    console.log('  ✓ discoverAll3DModels preserves Client Coding Agents (including agy slugs) when 9router is configured');

    // UI helper, Agents.svelte, and controller dedupe check in isolated child HOME
    const grouped = modelGuard.partitionAgentBridgeModels([
      { id: 'smd/deepseek-v4.1-flash', model_name: 'smd/deepseek-v4.1-flash', bridge: 'claude', source: 'client:claudecode' },
      { id: 'ag/gemini-3.8-flash-high', bridge: '9router', source: '9router', owned_by: '9router' },
      { id: 'local-vllm-qwen', model_name: 'qwen', bridge: 'local-vllm', source: 'bridge' }
    ]);
    assert.strictEqual(grouped.clientAgentModels.length, 1);
    assert.strictEqual(grouped.nineRouterModels.length, 1);
    assert.strictEqual(grouped.otherModels.length, 1);
    const agentsSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/lib/features/agents/Agents.svelte'), 'utf8');
    assert.ok(agentsSrc.includes('<optgroup label="Client Coding Agents">'), 'Agents.svelte must render Client Coding Agents optgroup');

    const child = spawnSync(
      process.execPath,
      ['-e', `
        const assert = require('node:assert/strict');
        const { handleBridgesModels } = require(${JSON.stringify(path.join(ROOT, 'packages/adapters/dist/http/web/controllers/bridge_models_controller'))});
        const { listYamanaka2DModels } = require(${JSON.stringify(path.join(ROOT, 'packages/adapters/dist/http/web/controllers/yamanaka_source_images'))});
        (async () => {
          let payload = '';
          await handleBridgesModels({ writeHead() {}, end(b) { payload = String(b || ''); } }, '/api/v1/bridges/models');
          const res = JSON.parse(payload);
          const ids = res.models.map((m) => m.id);
          assert.strictEqual(new Set(ids).size, ids.length, 'handleBridgesModels must deduplicate ids');
          assert.ok(res.models.some((m) => m.source === 'client:command-code' && m.id === 'zai-org/GLM-5.3'));
          assert.ok(res.models.some((m) => m.source === 'client:antigravity' && m.id === 'gemini-4-hydrogen-high'));
          const y2d = await listYamanaka2DModels();
          assert.ok('nine_router' in y2d, 'listYamanaka2DModels must expose nine_router status');
          assert.ok(y2d.groups.client_agents.some((m) => m.id === 'zai-org/GLM-5.3'));
        })();
      `],
      { env: { ...process.env, HOME: fixtureHome, USERPROFILE: fixtureHome, KONOHA_DB_PATH: dbPath, KONOHA_AGY_BIN: agyBin }, encoding: 'utf8' }
    );
    assert.strictEqual(child.status, 0, `Isolated controller probe failed: ${child.stderr}`);
    console.log('  ✓ /api/v1/bridges/models, /api/v1/yamanaka/models, and /agents optgroup verified');

    // AnimeStorySpec 4-shot default on 4-6s presets, stage discrimination, and validator rejection
    const mugSpec4s = compilePromptToStorySpec('Minimalist matte ceramic mug', { preset: 'product_shot', durationSeconds: 4, fps: 24 });
    assert.strictEqual(mugSpec4s.shots.length, 4, '4s product_shot must default to 4 shots');
    assert.strictEqual(mugSpec4s.stage, 'art');
    assert.strictEqual(mugSpec4s.threlteStage.engine, 'art');
    assert.ok(Array.isArray(mugSpec4s.beatFrames) && mugSpec4s.beatFrames.length >= 4);
    assert.strictEqual(validateAnimeStorySpec(mugSpec4s).ok, true);

    const cineNonNinja = compilePromptToStorySpec('Rain-swept neon alley rooftops', { preset: 'cinematic', durationSeconds: 6, fps: 24 });
    assert.strictEqual(cineNonNinja.shots.length, 4, '6s cinematic must default to 4 shots');
    assert.strictEqual(cineNonNinja.stage, 'art');
    assert.strictEqual(resolveStageKind('Rain-swept neon alley rooftops', 'cinematic', 'sprite'), 'sprite');
    const cineExplicitSprite = compilePromptToStorySpec('Rain-swept neon alley rooftops', { preset: 'cinematic', stage: 'sprite', shotCount: 6, durationSeconds: 12 });
    assert.strictEqual(cineExplicitSprite.shots.length, 6);
    assert.strictEqual(cineExplicitSprite.stage, 'sprite');
    assert.strictEqual(cineExplicitSprite.threlteStage.engine, 'sprite');
    assert.strictEqual(validateAnimeStorySpec({ ...mugSpec4s, stage: 'bogus' }).ok, false, 'Invalid top-level stage must fail validation');
    assert.strictEqual(validateAnimeStorySpec({ ...mugSpec4s, threlteStage: { ...mugSpec4s.threlteStage, engine: 'bogus' } }).ok, false, 'Invalid threlteStage.engine must fail validation');
    console.log('  ✓ 4-shot quick-generate defaults, stage discrimination, and invalid stage rejection verified');

    // Controller rejects fewer scenes without silently duplicating scenes[0] and wires LLM art into anime/generate
    const twoSceneCtrl = createYamanakaStudioController({
      ffmpegProbe: () => false,
      chromiumProbe: () => false,
      artSynthesizer: async () => ({
        ok: true,
        mode: 'llm_svg',
        modelUsed: 'mock-2-only',
        scenes: [
          { shotId: '1', name: 'only_one', caption: 'First', svg: makeLayeredSvg('#38bdf8', 'One') },
          { shotId: '2', name: 'only_two', caption: 'Second', svg: makeLayeredSvg('#f43f5e', 'Two') }
        ],
        attemptedModels: ['mock-2-only']
      })
    });
    const strictFailRes = await invokeControllerJson(twoSceneCtrl.handleYamanakaStudioRoutes, '/api/v1/yamanaka/storyboard/generate', {
      prompt: 'Cozy cyberpunk noodle stand',
      preset: 'cinematic',
      requireLlmArt: true
    });
    assert.strictEqual(strictFailRes.status, 502);
    assert.strictEqual(strictFailRes.json.llm_error, true);
    assert.match(String(strictFailRes.json.error || ''), /2 distinct 2D scene\(s\) for 4 shots/);

    const warnRes = await invokeControllerJson(twoSceneCtrl.handleYamanakaStudioRoutes, '/api/v1/yamanaka/storyboard/generate', {
      prompt: 'Cozy cyberpunk noodle stand',
      preset: 'cinematic',
      requireLlmArt: false
    });
    assert.strictEqual(warnRes.status, 200);
    const warnPanels = warnRes.json.panels as Array<Record<string, unknown>>;
    assert.strictEqual(warnPanels.length, 4);
    assert.ok(typeof warnPanels[0].svg === 'string' && typeof warnPanels[1].svg === 'string');
    assert.strictEqual(warnPanels[2].svg, undefined, 'Missing shot 3 must NOT silently duplicate scenes[0]');
    assert.strictEqual(warnPanels[3].svg, undefined, 'Missing shot 4 must NOT silently duplicate scenes[0]');
    assert.match(String(warnRes.json.llm_warning || ''), /2 distinct 2D scene/);

    const badStageRes = await invokeControllerJson(twoSceneCtrl.handleYamanakaStudioRoutes, '/api/v1/yamanaka/storyboard/generate', {
      prompt: 'Cozy cyberpunk noodle stand',
      stage: 'invalid_engine'
    });
    assert.strictEqual(badStageRes.status, 400);

    const fakeVideoPath = path.join(fixtureHome, 'fake_episode.mp4');
    fs.writeFileSync(fakeVideoPath, 'ftypisom-test', 'utf8');
    const fourSceneCtrl = createYamanakaStudioController({
      ffmpegProbe: () => false,
      chromiumProbe: () => false,
      renderRunner: async () => ({
        videoPath: fakeVideoPath,
        contactFrames: [0],
        frameCount: 1,
        compute: { effectiveMode: 'cpu', backend: 'CPU', encoder: 'libx264', autoFallbackApplied: false }
      }),
      artSynthesizer: async (opts: { shots?: Array<{ id?: unknown }> }) => ({
        ok: true,
        mode: 'llm_svg',
        modelUsed: 'mock-4-scene',
        scenes: (opts.shots || []).map((s, idx) => ({
          shotId: String(s.id ?? idx + 1),
          name: `scene_${idx + 1}`,
          caption: `Shot ${idx + 1}`,
          svg: makeLayeredSvg(['#38bdf8', '#f59e0b', '#a855f7', '#22c55e'][idx % 4], `Scene-${idx + 1}`),
          layers: { hero: makeLayeredSvg('#38bdf8', `Hero-${idx + 1}`) }
        })),
        attemptedModels: ['mock-4-scene']
      })
    });
    const animeLlmRes = await invokeControllerJson(fourSceneCtrl.handleYamanakaStudioRoutes, '/api/v1/yamanaka/anime/generate', {
      prompt: 'Rain-swept neon ramen stall',
      preset: 'cinematic',
      requireLlmArt: true
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(animeLlmRes.status, 202);
    const animeSpec = animeLlmRes.json.story_spec as Record<string, unknown>;
    assert.strictEqual(animeSpec.stage, 'art');
    assert.strictEqual(((animeSpec.llmArtwork as Record<string, unknown>)?.scenes as unknown[])?.length, 4);
    console.log('  ✓ Controller non-duplication on fewer LLM scenes & anime/generate LLM synthesis verified');

    // 2D LLM synthesis HTTP 404 prefix-skip failover past multiple failing 9router targets
    const res2d = await synthesize2DScenesWithLlm({
      prompt: 'futuristic neon ramen stall at midnight',
      preset: 'storyboard',
      shots: [{ id: 'shot_1', name: 'hero' }, { id: 'shot_2', name: 'detail' }],
      targetResolver: () => [
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'ag/gemini-3.8-flash-high' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'ag/gemini-3.8-flash-low' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'nla/deepseek-v4.1-flash' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'nla/glm-5.3-flash' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'SC/deepseek/deepseek-v4-1-flash' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'oc/jev-1.13-free' },
        { kind: 'adacode', target_url: mockAdacode.baseUrl, baseUrl: mockAdacode.baseUrl, apiKey: 'k', model: 'adacode/adacode-2.0-pro' }
      ]
    });
    assert.strictEqual(res2d.ok, true, `Expected 2D failover to succeed, got: ${JSON.stringify(res2d)}`);
    assert.strictEqual(res2d.modelUsed, 'adacode-2.0-pro');
    assert.strictEqual(res2d.scenes.length, 2);
    assert.deepStrictEqual(routerCalls, [
      'ag/gemini-3.8-flash-high',
      'nla/deepseek-v4.1-flash',
      'SC/deepseek/deepseek-v4-1-flash',
      'oc/jev-1.13-free'
    ], 'Duplicate ag/* and nla/* prefixes on 9router must be skipped after 404');
    assert.deepStrictEqual(adacodeCalls, ['adacode-2.0-pro']);
    const winCmdSpec = _resolveAgyModelsSpawnSpec('C:\\Users\\test\\bin\\agy.cmd', 'win32', 'C:\\Windows\\System32\\cmd.exe');
    assert.deepStrictEqual(winCmdSpec, {
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', '"C:\\Users\\test\\bin\\agy.cmd" models'],
      windowsVerbatimArguments: true
    });
    const posixSpec = _resolveAgyModelsSpawnSpec('/tmp/bin/agy', 'linux', 'cmd.exe');
    assert.deepStrictEqual(posixSpec, { command: '/tmp/bin/agy', args: ['models'] });
    const winAcpSpec = resolveClientSpawnSpec('D:\\a\\bin\\agy_acp_mock.cmd', ['acp', '--app-data-dir', 'D:\\a\\antigravity-acp'], 'win32', 'C:\\Windows\\System32\\cmd.exe');
    assert.deepStrictEqual(winAcpSpec, {
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', '""D:\\a\\bin\\agy_acp_mock.cmd" "acp" "--app-data-dir" "D:\\a\\antigravity-acp""'],
      windowsVerbatimArguments: true
    });
    const posixAcpSpec = resolveClientSpawnSpec('/tmp/bin/agy', ['acp'], 'linux', 'cmd.exe');
    assert.deepStrictEqual(posixAcpSpec, { command: '/tmp/bin/agy', args: ['acp'] });

    // Cursor cli-config.json (object model + modelParameters) and signed-in antigravity-acp fallback discovery
    const cursorAcpHome = fs.mkdtempSync(path.join(fixtureHome, 'cursor-acp-'));
    fs.mkdirSync(path.join(cursorAcpHome, '.cursor'), { recursive: true });
    fs.mkdirSync(path.join(cursorAcpHome, '.gemini', 'antigravity-acp'), { recursive: true });
    fs.writeFileSync(
      path.join(cursorAcpHome, '.cursor', 'cli-config.json'),
      JSON.stringify({
        model: { modelId: 'gpt-5.6-luna', displayName: 'GPT-5.6 Luna 272K Medium' },
        modelParameters: { default: [], 'composer-2.5': [], 'claude-opus-4-8': [] }
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(cursorAcpHome, '.gemini', 'antigravity-acp', 'antigravity-oauth-token'), 'fixture-tok', 'utf8');
    const cursorOnly = discoverClientModels(cursorAcpHome) as Array<Record<string, unknown>>;
    const cursorIds = new Set(cursorOnly.filter((m) => m.source === 'client:cursor').map((m) => String(m.id)));
    assert.ok(cursorIds.has('gpt-5.6-luna') && cursorIds.has('composer-2.5') && cursorIds.has('claude-opus-4-8'));
    assert.strictEqual(cursorIds.has('default'), false);

    const mockAcpScript = writeFakeCli(cursorAcpHome, 'agy_acp_mock', {
      nodeScript: `'use strict';
const args = process.argv.slice(2);
if (args[0] === 'models') { process.stderr.write('Error: Please sign in\\n'); process.exit(1); }
if (args[0] === 'acp') {
  if (!args.includes('--app-data-dir') || !args.includes('antigravity-acp')) process.exit(2);
  let buf = '';
  process.stdin.on('data', (d) => {
    buf += d.toString('utf8');
    const lines = buf.split(/\\r?\\n/);
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim().startsWith('{')) continue;
      const m = JSON.parse(line);
      if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } }) + '\\n');
      if (m.method === 'session/new') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', models: { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }, { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' }] } } }) + '\\n');
    }
  });
}
`
    });
    process.env.KONOHA_AGY_BIN = mockAcpScript;
    _resetAntigravityModelCacheForTest();
    const acpCatalog = await modelRouter.discoverAll3DModels({ homeDir: cursorAcpHome, conn });
    const acpIds = new Set((acpCatalog.groups.client_agents || []).map((m: { id: string }) => m.id));
    assert.ok(acpIds.has('gemini-4-neon-high') && acpIds.has('claude-opus-5-5-high'), 'Signed-in antigravity-acp session must populate Antigravity models when agy models is unauthenticated');
    assert.ok(acpIds.has('gpt-5.6-luna') && acpIds.has('composer-2.5'), 'Cursor cli-config models must appear in discoverAll3DModels');
    console.log('  ✓ 2D LLM synthesis skipped dead prefixes after 404 and failed over to live fallback provider');
  } finally {
    for (const closeFn of [closeConnection, closeInboxConnection, closeCodeIntelConnection]) {
      try {
        closeFn();
      } catch (_) {
        if (closeFn === closeConnection) {
          try { conn.close(); } catch (_) { /* best-effort */ }
        }
      }
    }
    if (prevDbEnv === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbEnv;
    if (prevAgyEnv === undefined) delete process.env.KONOHA_AGY_BIN;
    else process.env.KONOHA_AGY_BIN = prevAgyEnv;
    _resetAntigravityModelCacheForTest();
    mockRouter.server.closeAllConnections?.();
    mockAdacode.server.closeAllConnections?.();
    await new Promise<void>((r) => mockRouter.server.close(() => r()));
    await new Promise<void>((r) => mockAdacode.server.close(() => r()));
    tryRmSyncWithRetry(fixtureHome, {
      recursive: true,
      force: true,
      maxRetries: 10,
      ignoreRetryablePlatforms: ['win32'],
      label: 'test_client_agent_model_discovery_and_2d_failover'
    });
  }
}

run().catch((err) => {
  console.error('test_client_agent_model_discovery_and_2d_failover failed:', err);
  process.exit(1);
});
