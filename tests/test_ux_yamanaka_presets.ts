// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

import type * as httpType from 'node:http';
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  YAMANAKA_PRESETS,
  YAMANAKA_PRESET_IDS,
  listYamanakaPresets,
  resolveYamanakaPreset
} = require('../dist/src/workflow/yamanaka/presets');
const { normalizeYamanakaGraphInputs } = require('../dist/src/workflow/yamanaka/graph');
const { startWebServer } = require('../dist/src/web_server');
const { createYamanakaStudioController } = require('../packages/adapters/dist/http/web/controllers/yamanaka_studio_controller');
const router = require('../dist/src/file_tools_router');

interface HttpJsonResponse {
  status?: number;
  data: Record<string, any>;
}

function requestJson(
  options: httpType.RequestOptions,
  token: string,
  body: unknown = null
): Promise<HttpJsonResponse> {
  const headers: Record<string, string> = { ...(options.headers as Record<string, string> || {}) };
  if (token) headers['X-Konoha-Web-Token'] = token;
  if (body !== null && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const req = http.request({ ...options, headers }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let parsed: Record<string, any> = {};
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = { raw };
        }
        resolve({ status: res.statusCode, data: parsed });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(JSON.stringify(body));
    req.end();
  });
}

function runCli(args: string[]): string {
  const cliEntry = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
  return execFileSync(process.execPath, [cliEntry, ...args], {
    env: { ...process.env, NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 30000
  });
}

async function runTests(): Promise<void> {
  // Preset catalog and resolution rules
  const list = listYamanakaPresets();
  assert.strictEqual(list.length, 5, 'Must expose all 5 plain-language presets');
  for (const id of ['product_shot', 'character', 'room', 'logo_3d', 'cinematic']) {
    assert.ok(YAMANAKA_PRESET_IDS.includes(id), `Preset id '${id}' missing from YAMANAKA_PRESET_IDS`);
    assert.ok(YAMANAKA_PRESETS[id], `Preset '${id}' missing from YAMANAKA_PRESETS`);
    const resolved = resolveYamanakaPreset(id);
    assert.strictEqual(resolved.preset.id, id);
    assert.ok(['2d', '3d'].includes(resolved.mode), `${id} mode must be 2d or 3d`);
    assert.ok(['low', 'normal', 'high', 'ultra'].includes(resolved.quality_preset), `${id} quality_preset must match quality_levels`);
    assert.ok(resolved.target_polycount > 0 && resolved.texture_resolution >= 256, `${id} numeric targets must be valid`);
  }

  // Override precedence
  const overridden = resolveYamanakaPreset('product_shot', {
    mode: '2d',
    quality_preset: 'ultra',
    target_polycount: 95000,
    compute: 'cpu',
    enable_pbr: false
  });
  assert.strictEqual(overridden.mode, '2d');
  assert.strictEqual(overridden.quality_preset, 'ultra');
  assert.strictEqual(overridden.target_polycount, 95000);
  assert.strictEqual(overridden.compute, 'cpu');
  assert.strictEqual(overridden.enable_pbr, false);

  const normalizedGraph = normalizeYamanakaGraphInputs({
    prompt: 'Sculpt a stylized warrior statue',
    preset: 'character',
    compute: 'cpu'
  });
  assert.strictEqual(normalizedGraph.preset, 'character');
  assert.strictEqual(normalizedGraph.qualityPreset, 'high');
  assert.strictEqual(normalizedGraph.domainArchetype, 'game-character');
  assert.strictEqual(normalizedGraph.requestedComputeMode, 'cpu');

  assert.throws(() => resolveYamanakaPreset('nonexistent_preset'), /Unknown Yamanaka preset/);
  assert.throws(() => resolveYamanakaPreset('product_shot', { mode: '4d' }), /Invalid Yamanaka mode/);
  console.log('✓ Presets catalog, override precedence, graph normalization, and validation verified');

  // MCP schema & tool dispatch wiring
  const yamanakaSchema = router.listToolSchemas().find((t: { name: string }) => t.name === 'yamanaka');
  assert.ok(yamanakaSchema && yamanakaSchema.inputSchema.properties.preset, 'yamanaka schema must expose preset');
  assert.ok(yamanakaSchema.inputSchema.properties.mode, 'yamanaka schema must expose mode');
  assert.doesNotThrow(() => router.validateToolArguments('yamanaka', {
    task: 'Render isometric lounge room',
    preset: 'room',
    mode: '3d'
  }));
  assert.throws(() => router.validateToolArguments('yamanaka', {
    task: 'Render invalid preset',
    preset: 'bad_preset'
  }));
  const dispatchRes = router.dispatchTool('yamanaka', {
    task: 'Render studio watch close-up',
    preset: 'product_shot',
    mode: '3d'
  });
  const dispatchParsed = JSON.parse(dispatchRes.text);
  assert.ok(
    dispatchRes.text.includes('Yamanaka Studio Preset: product_shot') || dispatchParsed.status === 'spawn_pending' || dispatchParsed.error === undefined,
    'yamanaka dispatch with preset must not reject valid preset'
  );
  console.log('✓ MCP yamanaka schema and preset validation verified');

  // HTTP REST endpoints (/api/v1/yamanaka/presets, storyboard/generate, anime/generate)
  const port = process.env.KONOHA_YAMANAKA_PRESETS_PORT
    ? parseInt(process.env.KONOHA_YAMANAKA_PRESETS_PORT, 10)
    : 14232;
  const srv = await startWebServer({ port, host: '127.0.0.1' });
  try {
    const base = { hostname: '127.0.0.1', port };
    const presetsRes = await requestJson({ ...base, path: '/api/v1/yamanaka/presets', method: 'GET' }, srv.token);
    assert.strictEqual(presetsRes.status, 200, 'GET /api/v1/yamanaka/presets must return 200');
    assert.strictEqual(presetsRes.data.success, true);
    assert.strictEqual(presetsRes.data.presets.length, 5);

    const sbRes = await requestJson({ ...base, path: '/api/v1/yamanaka/storyboard/generate', method: 'POST' }, srv.token, {
      prompt: 'Anime rooftop duel under rain',
      preset: 'cinematic'
    });
    assert.strictEqual(sbRes.status, 200, 'POST storyboard/generate with valid preset must succeed');
    assert.strictEqual(sbRes.data.preset, 'cinematic');
    assert.strictEqual(sbRes.data.spec.fps, 30, 'cinematic preset must supply 30 fps default');

    const badSbRes = await requestJson({ ...base, path: '/api/v1/yamanaka/storyboard/generate', method: 'POST' }, srv.token, {
      prompt: 'Bad preset test',
      preset: 'invalid_preset_name'
    });
    assert.strictEqual(badSbRes.status, 400, 'Invalid preset on HTTP API must return 400');

    // Verify anime/generate accepts preset with deterministic stubbed renderRunner
    const stubController = createYamanakaStudioController({
      ffmpegProbe: () => true,
      chromiumProbe: () => true,
      renderRunner: async () => ({ videoPath: __filename, frameCount: 12, contactFrames: [] })
    });
    const fakeReq = new (require('node:events').EventEmitter)();
    (fakeReq as Record<string, unknown>).headers = {};
    let capturedStatus = 0;
    let capturedBody = '';
    const fakeRes = {
      statusCode: 0,
      headers: {},
      setHeader() {},
      writeHead(code: number) { capturedStatus = code; },
      end(chunk?: string) { capturedBody = String(chunk || ''); }
    };
    const animePromise = stubController.handleYamanakaStudioRoutes(
      fakeReq,
      fakeRes,
      {},
      new URL('http://127.0.0.1/api/v1/yamanaka/anime/generate'),
      '/api/v1/yamanaka/anime/generate',
      'POST'
    );
    fakeReq.emit('data', Buffer.from(JSON.stringify({ prompt: 'Logo reveal pulse', preset: 'logo_3d' })));
    fakeReq.emit('end');
    await animePromise;
    assert.strictEqual(capturedStatus, 202, 'handleAnimeGenerate must accept valid preset and return 202');
    const animePayload = JSON.parse(capturedBody);
    assert.strictEqual(animePayload.preset, 'logo_3d');
    assert.strictEqual(animePayload.mode, '3d');
    console.log('✓ HTTP /api/v1/yamanaka/presets and POST preset acceptance verified');
  } finally {
    await srv.instance.stop();
  }

  // CLI konoha yamanaka commands
  const listOut = runCli(['yamanaka', '--list-presets', '--json']);
  const listParsed = JSON.parse(listOut);
  assert.strictEqual(listParsed.presets.length, 5, 'CLI --list-presets must return 5 presets');

  const cfgOut = runCli(['yamanaka', 'Minimalist porcelain mug', '--preset', 'product_shot', '--mode', '2d', '--json']);
  const cfgParsed = JSON.parse(cfgOut);
  assert.strictEqual(cfgParsed.ok, true);
  assert.strictEqual(cfgParsed.preset, 'product_shot');
  assert.strictEqual(cfgParsed.mode, '2d', 'CLI --mode must override preset defaultMode');
  assert.strictEqual(cfgParsed.config.quality_preset, 'high');

  const cliEntry = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
  const badCli = spawnSync(process.execPath, [cliEntry, 'yamanaka', 'Test', '--preset', 'unknown_xyz'], {
    env: { ...process.env, NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 15000
  });
  assert.notStrictEqual(badCli.status, 0, 'CLI must exit non-zero for invalid preset');
  console.log('✓ CLI konoha yamanaka --list-presets, preset config, override, and error handling verified');

  console.log('\nAll test_ux_yamanaka_presets tests passed successfully!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
