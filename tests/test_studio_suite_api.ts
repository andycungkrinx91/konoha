#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_studio_suite_api.js
 *
 * Verifies CPU/iGPU hardware compute detection, Threlte render config resolution,
 * 3D setup hardware/catalog extensions, and all /api/v1/yamanaka/* Studio endpoints
 * (capabilities, storyboard generation, async anime render, SSE streaming + replay,
 * jobs listing, path-confined MP4 delivery, and error/validation rejections).
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const QA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-studio-suite-'));
const TEST_HOME = path.join(QA_ROOT, 'home');
fs.mkdirSync(path.join(TEST_HOME, '.codex'), { recursive: true });
fs.writeFileSync(path.join(TEST_HOME, '.codex', 'config.toml'), 'model = "test/sandbox-model"\n');
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
process.env.KONOHA_DB_PATH = path.join(QA_ROOT, 'studio_test.db');
process.env.KONOHA_3D_OUTPUT_DIR = path.join(QA_ROOT, '3d-output');
process.env.KONOHA_BLENDER_DISABLED = '1';

const { getConnection, setupSchema, closeConnection } = require(path.join(ROOT, 'dist', 'src', 'db'));
const { closeInboxConnection } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'queue', 'inbox'));
const { closeConnection: closeCodeIntelConnection } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'store'));
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const db3dSchema = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'db_3d_schema'));
const computeSelector = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'compute_selector'));
const threlteRenderer = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'threlte_video_renderer'));
const { startWebServer } = require(path.join(ROOT, 'dist', 'src', 'web_server'));
const { createYamanakaStudioController } = require(path.join(ROOT, 'dist', 'src', 'web', 'controllers', 'yamanaka_studio_controller'));

function requestJson(base, pathname, method = 'GET', body: unknown = null, headers = {}) {
  return new Promise<{ status?: number; headers: Record<string, unknown>; body: string; buffer: Buffer; json: ReturnType<typeof JSON.parse> }>((resolve, reject) => {
    const payload = body === null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request(
      {
        host: base.host,
        port: base.port,
        path: pathname,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, body: text, buffer: buf, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function readSseEvents(base, pathname, headers = {}, timeoutMs = 45000) {
  return new Promise<{ status?: number; headers: Record<string, unknown>; events: Array<ReturnType<typeof JSON.parse>> }>((resolve, reject) => {
    const events: Array<ReturnType<typeof JSON.parse>> = [];
    let settled = false;
    const req = http.request({ host: base.host, port: base.port, path: pathname, method: 'GET', headers }, (res) => {
      let buffer = '';
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        req.destroy();
        reject(new Error(`SSE timed out for ${pathname} after ${timeoutMs}ms (received ${events.length} events)`));
      }, timeoutMs);

      res.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const parts = buffer.split('\n\n');
        buffer = parts.pop() || '';
        for (const frame of parts) {
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const parsed = JSON.parse(raw);
              events.push(parsed);
              if (parsed.event === 'job_completed' || parsed.event === 'job_failed') {
                clearTimeout(timer);
                if (!settled) {
                  settled = true;
                  req.destroy();
                  resolve({ status: res.statusCode, headers: res.headers, events });
                }
                return;
              }
            } catch (err) {
              clearTimeout(timer);
              if (!settled) {
                settled = true;
                req.destroy();
                reject(err);
              }
            }
          }
        }
      });

      res.on('end', () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve({ status: res.statusCode, headers: res.headers, events });
        }
      });
      res.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    req.end();
  });
}

function verifyComputeAndConfigMatrix() {
  assert.deepStrictEqual(computeSelector.COMPUTE_MODES, ['auto', 'gpu', 'igpu', 'cpu']);

  const hw = computeSelector.detectComputeHardware();
  assert.strictEqual(typeof hw.hasGpu, 'boolean');
  assert.strictEqual(typeof hw.hasIgpu, 'boolean');
  assert.ok(hw.igpuName === null || typeof hw.igpuName === 'string');
  assert.ok(Array.isArray(hw.renderModesSupported) && hw.renderModesSupported.includes('cpu'));
  assert.ok(['gpu', 'igpu', 'cpu'].includes(hw.recommendedMode));

  const lspciParsed = computeSelector.classifyLinuxLspciOutput([
    '00:02.0 VGA compatible controller [0300]: Intel Corporation Alder Lake-P GT2 [Iris Xe Graphics] [8086:46a6] (rev 0c)',
    '01:00.0 3D controller [0302]: NVIDIA Corporation GA107M [GeForce RTX 3050 Mobile] [10de:25a2] (rev a1)'
  ].join('\n'));
  assert.match(lspciParsed.igpuName, /Intel Corporation.*Iris Xe/i);

  const lspciAmdParsed = computeSelector.classifyLinuxLspciOutput(
    '04:00.0 VGA compatible controller [0300]: Advanced Micro Devices, Inc. [AMD/ATI] Cezanne [1002:1638] (rev c4)'
  );
  assert.match(lspciAmdParsed.igpuName, /Cezanne/i);

  const winParsed = computeSelector.parseWindowsVideoControllers(JSON.stringify([
    { Name: 'Intel(R) UHD Graphics 770', PNPDeviceID: 'PCI\\VEN_8086&DEV_4680' },
    { Name: 'NVIDIA GeForce RTX 4070', PNPDeviceID: 'PCI\\VEN_10DE&DEV_2786' }
  ]));
  assert.strictEqual(winParsed.igpuName, 'Intel(R) UHD Graphics 770');
  assert.strictEqual(winParsed.discreteVendor, 'nvidia');

  const igpuOnlyStage = computeSelector.resolveStageCompute('igpu', {
    hardwareOverrides: { hasGpu: false, hasIgpu: true, igpuName: 'Intel Iris Xe' }
  });
  assert.strictEqual(igpuOnlyStage.effectiveMode, 'igpu');
  assert.strictEqual(igpuOnlyStage.backend, 'IGPU');
  assert.strictEqual(igpuOnlyStage.autoFallbackApplied, false);

  const igpuOnlyCfg = threlteRenderer.resolveThrelteRenderConfig({
    computeMode: 'igpu',
    hardwareOverrides: { hasGpu: false, hasIgpu: true, igpuName: 'Intel Iris Xe' }
  });
  assert.strictEqual(igpuOnlyCfg.effectiveMode, 'igpu');
  assert.strictEqual(igpuOnlyCfg.encoder, 'libx264');
  assert.deepStrictEqual(igpuOnlyCfg.chromiumArgs, threlteRenderer.IGPU_CHROMIUM_ARGS);
  assert.strictEqual(igpuOnlyCfg.autoFallbackApplied, false);

  const igpuFallbackCfg = threlteRenderer.resolveThrelteRenderConfig({
    computeMode: 'igpu',
    hardwareOverrides: { hasGpu: false, hasIgpu: false }
  });
  assert.strictEqual(igpuFallbackCfg.effectiveMode, 'cpu');
  assert.strictEqual(igpuFallbackCfg.backend, 'CPU');
  assert.strictEqual(igpuFallbackCfg.encoder, 'libx264');
  assert.deepStrictEqual(igpuFallbackCfg.chromiumArgs, threlteRenderer.SWIFTSHADER_CHROMIUM_ARGS);
  assert.strictEqual(igpuFallbackCfg.autoFallbackApplied, true);
  assert.ok(igpuFallbackCfg.fallbackReason && igpuFallbackCfg.fallbackReason.length > 0);

  const forcedCpuCfg = threlteRenderer.resolveThrelteRenderConfig({
    computeMode: 'cpu',
    hardwareOverrides: { hasGpu: true, hasIgpu: true, primaryBackend: 'CUDA', hasNvenc: true }
  });
  assert.strictEqual(forcedCpuCfg.effectiveMode, 'cpu');
  assert.strictEqual(forcedCpuCfg.backend, 'CPU');
  assert.strictEqual(forcedCpuCfg.encoder, 'libx264');
  assert.deepStrictEqual(forcedCpuCfg.chromiumArgs, threlteRenderer.SWIFTSHADER_CHROMIUM_ARGS);
  assert.strictEqual(forcedCpuCfg.autoFallbackApplied, false);

  const conn = getConnection(process.env.KONOHA_DB_PATH);
  try {
    setupSchema(conn);
    db3dSchema.createJobRecord(conn, {
      job_id: 'job_igpu_db_compat_1',
      nonce: 'nonce_igpu_compat_1',
      source_mode: 'text_to_3d',
      status: 'pending',
      requested_compute_mode: 'igpu',
      effective_compute_mode: 'igpu',
      staging_rel_dir: '.staging/job_igpu_db_compat_1'
    });
    const inserted = db3dSchema.getJobById(conn, 'job_igpu_db_compat_1');
    assert.ok(inserted && inserted.effective_compute_mode === 'gpu');
  } finally {
    conn.close();
  }
  console.log('  ✓ Compute detection, iGPU/CPU fallback, and 3D DB constraint mapping verified.');
}

async function verifyStudioControllerDirectFlows() {
  const okController = createYamanakaStudioController({
    audioDeps: { offline: true, useMp3Pm: false },
    renderRunner: async (spec, outDir, opts) => {
      if (typeof opts.onProgress === 'function') {
        opts.onProgress({ phase: 'stage_ready', frameIndex: 0, totalFrames: spec.totalFrames, percent: 10 });
        opts.onProgress({ phase: 'rendering_frames', frameIndex: spec.totalFrames, totalFrames: spec.totalFrames, percent: 95 });
      }
      const videoPath = path.join(outDir, 'episode.mp4');
      fs.writeFileSync(videoPath, Buffer.from('\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isomFAKEVIDEO', 'binary'));
      return {
        videoPath,
        contactFrames: [0, Math.max(0, spec.totalFrames - 1)],
        frameCount: spec.totalFrames,
        compute: { effectiveMode: 'cpu', backend: 'CPU', encoder: 'libx264', autoFallbackApplied: false }
      };
    }
  });

  const failController = createYamanakaStudioController({
    audioDeps: { offline: true, useMp3Pm: false },
    renderRunner: async () => {
      throw new Error('Simulated renderer crash: missing shader stage');
    }
  });

  const makeMockServer = (ctrl) => http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();
    ctrl.handleYamanakaStudioRoutes(req, res, {}, parsedUrl, pathname, method).then((handled) => {
      if (!handled && !res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not Found' }));
      }
    }).catch((err) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    });
  });

  const okSrv = makeMockServer(okController);
  const failSrv = makeMockServer(failController);
  await new Promise((r) => okSrv.listen(0, '127.0.0.1', r));
  await new Promise((r) => failSrv.listen(0, '127.0.0.1', r));

  try {
    const okBase = { host: '127.0.0.1', port: okSrv.address().port };
    const genOk = await requestJson(okBase, '/api/v1/yamanaka/anime/generate', 'POST', {
      prompt: 'Sakura courtyard evening tea duel for 8 seconds',
      computeMode: 'cpu',
      width: 640,
      height: 360,
      use_llm: false
    });
    assert.strictEqual(genOk.status, 202);
    assert.strictEqual(genOk.json.success, true);
    assert.strictEqual(genOk.json.render_config.effectiveMode, 'cpu');

    const sseOk = await readSseEvents(okBase, genOk.json.stream_url);
    const names = sseOk.events.map((e) => e.event);
    assert.ok(names.includes('job_started'));
    assert.ok(names.includes('spec_compiled'));
    assert.ok(names.includes('render_progress'));
    assert.ok(names.includes('job_completed'));
    const doneEv = sseOk.events.find((e) => e.event === 'job_completed');
    assert.strictEqual(doneEv.video_url, genOk.json.video_url);

    // Late replay on completed SSE stream must finish immediately with job_completed
    const replayOk = await readSseEvents(okBase, genOk.json.stream_url);
    assert.ok(replayOk.events.some((e) => e.event === 'job_completed'));

    // Video download + HTTP Range 206 + traversal rejection
    const vidFull = await requestJson(okBase, genOk.json.video_url, 'GET');
    assert.strictEqual(vidFull.status, 200);
    assert.strictEqual(vidFull.headers['content-type'], 'video/mp4');
    assert.ok(vidFull.buffer.includes(Buffer.from('ftyp')));

    const vidRange = await requestJson(okBase, genOk.json.video_url, 'GET', null, { Range: 'bytes=0-11' });
    assert.strictEqual(vidRange.status, 206);
    assert.strictEqual(vidRange.buffer.length, 12);

    const traversalRes = await requestJson(okBase, '/api/v1/yamanaka/anime/%2e%2e%2fetc/video', 'GET');
    assert.strictEqual(traversalRes.status, 400);

    // Failing job must emit job_failed with verbatim error and return 404 on video
    const failBase = { host: '127.0.0.1', port: failSrv.address().port };
    const genFail = await requestJson(failBase, '/api/v1/yamanaka/anime/generate', 'POST', {
      prompt: 'Failing render test for 8 seconds',
      computeMode: 'cpu',
      use_llm: false
    });
    assert.strictEqual(genFail.status, 202);
    const sseFail = await readSseEvents(failBase, genFail.json.stream_url);
    const failEv = sseFail.events.find((e) => e.event === 'job_failed');
    assert.ok(failEv, 'Failing job must emit job_failed');
    assert.match(failEv.error, /Simulated renderer crash: missing shader stage/);

    const replayFail = await readSseEvents(failBase, genFail.json.stream_url);
    assert.ok(replayFail.events.some((e) => e.event === 'job_failed'));

    const missingVid = await requestJson(failBase, genFail.json.video_url, 'GET');
    assert.strictEqual(missingVid.status, 404);
  } finally {
    okSrv.closeAllConnections?.();
    failSrv.closeAllConnections?.();
    await Promise.all([
      new Promise<void>((r) => okSrv.close(() => r())),
      new Promise<void>((r) => failSrv.close(() => r()))
    ]);
  }
  console.log('  ✓ Studio controller SSE completion, replay, failure surfacing, Range 206, and path confinement verified.');
}

async function runHttpIntegrationSuite() {
  const srv = await startWebServer({ port: 0, host: '127.0.0.1' });
  const boundPort = srv.port || srv.server.address().port;
  assert.ok(boundPort > 0, 'startWebServer({ port: 0 }) must expose the bound ephemeral port');
  const base = { host: '127.0.0.1', port: boundPort };
  const authHeaders = { 'X-Konoha-Web-Token': srv.token };

  try {
    // Auth & CSRF gates
    const unauthCap = await requestJson(base, '/api/v1/yamanaka/capabilities', 'GET');
    assert.strictEqual(unauthCap.status, 401);
    const noCsrfStory = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', { prompt: 'hello' });
    assert.strictEqual(noCsrfStory.status, 403);

    // 3D setup hardware + models catalog updates
    const setupStatus = await requestJson(base, '/api/v1/3d/setup/status', 'GET', null, authHeaders);
    assert.strictEqual(setupStatus.status, 200);
    assert.strictEqual(setupStatus.json.success, true);
    assert.strictEqual(typeof setupStatus.json.hardware.hasIgpu, 'boolean');
    assert.ok(Array.isArray(setupStatus.json.hardware.renderModesSupported));
    assert.ok(['gpu', 'igpu', 'cpu'].includes(setupStatus.json.hardware.recommendedMode));

    const setupModels = await requestJson(base, '/api/v1/3d/setup/models', 'GET', null, authHeaders);
    assert.strictEqual(setupModels.status, 200);
    assert.deepStrictEqual(setupModels.json.catalogs.compute_modes, ['auto', 'gpu', 'igpu', 'cpu']);

    // GET /api/v1/yamanaka/capabilities
    const capRes = await requestJson(base, '/api/v1/yamanaka/capabilities', 'GET', null, authHeaders);
    assert.strictEqual(capRes.status, 200);
    assert.strictEqual(capRes.json.success, true);
    assert.deepStrictEqual(capRes.json.compute_modes, ['auto', 'gpu', 'igpu', 'cpu']);
    assert.ok(capRes.json.render_configs.auto && capRes.json.render_configs.gpu && capRes.json.render_configs.igpu && capRes.json.render_configs.cpu);
    assert.strictEqual(typeof capRes.json.ffmpeg_available, 'boolean');
    assert.strictEqual(typeof capRes.json.chromium_available, 'boolean');
    assert.ok(Array.isArray(capRes.json.biomes) && capRes.json.biomes.length > 0);
    assert.ok(Array.isArray(capRes.json.scene_types) && capRes.json.scene_types.length > 0);
    assert.deepStrictEqual(capRes.json.lighting_presets, ['studio', 'anime-cel', 'sunset', 'cyberpunk']);
    assert.deepStrictEqual(capRes.json.vfx_themes, ['none', 'ambient', 'dust_motes', 'petals', 'rain', 'embers', 'runic']);

    // POST /api/v1/yamanaka/storyboard/generate (failing & happy paths)
    const emptyPromptRes = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', { prompt: '   ' }, authHeaders);
    assert.strictEqual(emptyPromptRes.status, 400);
    assert.strictEqual(emptyPromptRes.json.success, false);

    const badPresetRes = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', {
      prompt: 'Kage trains in forest',
      lightingPreset: 'neon-invalid'
    }, authHeaders);
    assert.strictEqual(badPresetRes.status, 400);

    const storyRes = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', {
      prompt: 'Kage and Chunin clash on a sunset village bridge for 12 seconds',
      title: 'Bridge Clash',
      durationSeconds: 12,
      fps: 24,
      shotCount: 3,
      lightingPreset: 'sunset',
      vfxTheme: 'petals'
    }, authHeaders);
    assert.strictEqual(storyRes.status, 200);
    assert.strictEqual(storyRes.json.success, true);
    assert.strictEqual(storyRes.json.validation.ok, true);
    assert.strictEqual(storyRes.json.panels.length, 3);
    for (const panel of storyRes.json.panels) {
      assert.ok(panel.shotId && panel.name);
      assert.strictEqual(typeof panel.startFrame, 'number');
      assert.strictEqual(typeof panel.endFrame, 'number');
      assert.strictEqual(typeof panel.startSec, 'number');
      assert.strictEqual(typeof panel.endSec, 'number');
      assert.ok(panel.light && panel.sceneType && panel.vfxTheme);
      assert.strictEqual(typeof panel.subtitleText, 'string');
      assert.ok(typeof panel.cameraHint === 'string' && panel.cameraHint.length > 0);
      assert.ok(Array.isArray(panel.actors) && panel.actors.length > 0);
    }

    // POST /api/v1/yamanaka/anime/generate validation rejections
    const emptyAnime = await requestJson(base, '/api/v1/yamanaka/anime/generate', 'POST', {}, authHeaders);
    assert.strictEqual(emptyAnime.status, 400);
    const badMode = await requestJson(base, '/api/v1/yamanaka/anime/generate', 'POST', {
      prompt: 'Test prompt',
      computeMode: 'quantum_tpu'
    }, authHeaders);
    assert.strictEqual(badMode.status, 400);
    const badSpec = await requestJson(base, '/api/v1/yamanaka/anime/generate', 'POST', {
      storySpec: { ...storyRes.json.spec, aiImageGeneration: true }
    }, authHeaders);
    assert.strictEqual(badSpec.status, 400);
    const audioLeakSpec = await requestJson(base, '/api/v1/yamanaka/anime/generate', 'POST', {
      storySpec: { ...storyRes.json.spec, audioMixPath: '/etc/passwd' }
    }, authHeaders);
    assert.strictEqual(audioLeakSpec.status, 400);

    // Real webServer POST /api/v1/yamanaka/anime/generate (2-frame tiny spec via CPU)
    const miniSpec = {
      ...storyRes.json.spec,
      fps: 24,
      totalFrames: 2,
      shots: [{ id: 1, name: 'quick_establish', a: 0, b: 2, light: 'sunset', sceneType: 'combat', vfxTheme: 'petals' }],
      cues: [],
      motionCues: [{ id: 'm1', actor: storyRes.json.spec.characters[0].id, motion: 'idle', start: 0, end: 0.08 }],
      cameraRail: {
        easing: 'linear',
        trauma: 0,
        keyframes: [
          { frame: 0, position: [0, 1.4, 5], target: [0, 0.9, 0], fov: 40 },
          { frame: 2, position: [0.5, 1.4, 4.8], target: [0, 0.9, 0], fov: 40 }
        ]
      }
    };
    const animeRes = await requestJson(base, '/api/v1/yamanaka/anime/generate', 'POST', {
      storySpec: miniSpec,
      computeMode: 'cpu',
      width: 128,
      height: 72
    }, authHeaders);
    assert.strictEqual(animeRes.status, 202);
    assert.strictEqual(animeRes.json.success, true);
    assert.ok(animeRes.json.job_id);
    assert.strictEqual(animeRes.json.render_config.effectiveMode, 'cpu');
    assert.strictEqual(animeRes.json.render_config.encoder, 'libx264');

    const sseRes = await readSseEvents(base, animeRes.json.stream_url, authHeaders, 90000);
    const terminal = sseRes.events.find((e) => e.event === 'job_completed' || e.event === 'job_failed');
    assert.ok(terminal, 'Live SSE stream must reach a terminal event');

    const jobsRes = await requestJson(base, '/api/v1/yamanaka/anime/jobs', 'GET', null, authHeaders);
    assert.strictEqual(jobsRes.status, 200);
    assert.strictEqual(jobsRes.json.success, true);
    const listedJob = jobsRes.json.jobs.find((j) => j.job_id === animeRes.json.job_id);
    assert.ok(listedJob, 'GET /api/v1/yamanaka/anime/jobs must include dispatched job');

    if (terminal.event === 'job_completed') {
      const videoRes = await requestJson(base, animeRes.json.video_url, 'GET', null, authHeaders);
      assert.strictEqual(videoRes.status, 200);
      assert.strictEqual(videoRes.headers['content-type'], 'video/mp4');
      assert.ok(videoRes.buffer.subarray(0, 16).includes(Buffer.from('ftyp')));
      console.log(`  ✓ End-to-end CPU anime render succeeded via Web Server (${videoRes.buffer.length} bytes).`);
    } else {
      assert.ok(typeof terminal.error === 'string' && terminal.error.length > 0, 'job_failed must include verbatim error');
      const notReadyVid = await requestJson(base, animeRes.json.video_url, 'GET', null, authHeaders);
      assert.strictEqual(notReadyVid.status, 404);
      console.log(`  ✓ Live render surfaced verbatim error cleanly: ${terminal.error}`);
    }

    const unknownStream = await requestJson(base, '/api/v1/yamanaka/anime/nonexistent_job_xyz/stream', 'GET', null, authHeaders);
    assert.strictEqual(unknownStream.status, 404);
    const unknownVideo = await requestJson(base, '/api/v1/yamanaka/anime/nonexistent_job_xyz/video', 'GET', null, authHeaders);
    assert.strictEqual(unknownVideo.status, 404);

    // 4.9 MB & exact 5 MB image upload regression via live Web Server + >5 MB per-file and >10 MiB body rejections
    const makePngBuf = (bytes: number): Buffer => {
      const buf = Buffer.alloc(bytes, 0x7a);
      buf[0] = 0x89; buf[1] = 0x50; buf[2] = 0x4e; buf[3] = 0x47;
      buf[4] = 0x0d; buf[5] = 0x0a; buf[6] = 0x1a; buf[7] = 0x0a;
      return buf;
    };
    const raw49Mb = makePngBuf(Math.floor(4.9 * 1024 * 1024));
    const upload49Res = await requestJson(base, '/api/v1/yamanaka/source-images', 'POST', {
      images: [{
        filename: 'photo_4_9mb.png',
        label: '4.9MB Test Photo',
        data_base64: `data:image/png;base64,${raw49Mb.toString('base64')}`
      }]
    }, authHeaders);
    assert.strictEqual(upload49Res.status, 200, `4.9 MB upload must succeed (got ${upload49Res.status}: ${upload49Res.body})`);
    assert.strictEqual(upload49Res.json.images[0].size_bytes, raw49Mb.length);

    const raw5Mb = makePngBuf(5 * 1024 * 1024);
    const upload5MbRes = await requestJson(base, '/api/v1/yamanaka/source-images', 'POST', {
      images: [{
        filename: 'large_5mb_photo.png',
        label: '5MB Test Photo',
        data_base64: `data:image/png;base64,${raw5Mb.toString('base64')}`
      }]
    }, authHeaders);
    assert.strictEqual(upload5MbRes.status, 200, `5 MB upload must succeed (got ${upload5MbRes.status}: ${upload5MbRes.body})`);
    assert.strictEqual(upload5MbRes.json.success, true);
    assert.strictEqual(upload5MbRes.json.images[0].size_bytes, raw5Mb.length);
    const fetchedUploaded = await requestJson(base, upload5MbRes.json.images[0].url, 'GET', null, authHeaders);
    assert.strictEqual(fetchedUploaded.status, 200);
    assert.strictEqual(fetchedUploaded.buffer.length, raw5Mb.length);

    // Symlinked output root regression (macOS /var -> /private/var symlink parity)
    const realOutTarget = path.join(QA_ROOT, 'real-3d-output');
    const symlinkOutDir = path.join(QA_ROOT, 'symlink-3d-output');
    fs.mkdirSync(realOutTarget, { recursive: true });
    fs.symlinkSync(realOutTarget, symlinkOutDir, process.platform === 'win32' ? 'junction' : 'dir');
    const prevOutDir = process.env.KONOHA_3D_OUTPUT_DIR;
    process.env.KONOHA_3D_OUTPUT_DIR = symlinkOutDir;
    try {
      const symUpload = await requestJson(base, '/api/v1/yamanaka/source-images', 'POST', {
        images: [{ filename: 'symlink_parity.png', data_base64: `data:image/png;base64,${makePngBuf(64).toString('base64')}` }]
      }, authHeaders);
      assert.strictEqual(symUpload.status, 200, `Upload under symlinked output dir must succeed (got ${symUpload.status}: ${symUpload.body})`);
      const symGet = await requestJson(base, symUpload.json.images[0].url, 'GET', null, authHeaders);
      assert.strictEqual(symGet.status, 200);
    } finally {
      process.env.KONOHA_3D_OUTPUT_DIR = prevOutDir;
    }

    const over5MbBuf = makePngBuf(5 * 1024 * 1024 + 1);
    const over5MbRes = await requestJson(base, '/api/v1/yamanaka/source-images', 'POST', {
      images: [{ filename: 'over_5mb.png', data_base64: `data:image/png;base64,${over5MbBuf.toString('base64')}` }]
    }, authHeaders);
    assert.strictEqual(over5MbRes.status, 413);
    assert.match(String(over5MbRes.json?.error || ''), /5 MB per-file limit/);

    const tooLargeBodyBuf = makePngBuf(11 * 1024 * 1024);
    const oversizeRes = await requestJson(base, '/api/v1/yamanaka/source-images', 'POST', {
      images: [{ filename: 'too_big.png', data_base64: `data:image/png;base64,${tooLargeBodyBuf.toString('base64')}` }]
    }, authHeaders);
    assert.strictEqual(oversizeRes.status, 413);
    assert.match(String(oversizeRes.json?.error || ''), /10 MiB limit/);

    const twoInOneOverCap = await requestJson(base, '/api/v1/yamanaka/source-images', 'POST', {
      images: [
        { filename: 'batch_a.png', data_base64: `data:image/png;base64,${raw49Mb.toString('base64')}` },
        { filename: 'batch_b.png', data_base64: `data:image/png;base64,${raw49Mb.toString('base64')}` }
      ]
    }, authHeaders);
    assert.strictEqual(twoInOneOverCap.status, 413);
    assert.match(String(twoInOneOverCap.json?.error || ''), /10 MiB limit/);

    // Verify 40 sequential single-image uploads succeed end-to-end and feed a 40-panel storyboard
    const tinyPngB64 = `data:image/png;base64,${makePngBuf(64).toString('base64')}`;
    const fortyRefs: Array<{ id: string; url: string; label: string }> = [];
    for (let i = 0; i < 40; i += 1) {
      const seqUp = await requestJson(base, '/api/v1/yamanaka/source-images', 'POST', {
        images: [{ filename: `seq_${i + 1}.png`, label: `Seq ${i + 1}`, data_base64: tinyPngB64 }]
      }, authHeaders);
      assert.strictEqual(seqUp.status, 200, `Sequential image ${i + 1}/40 must succeed (got ${seqUp.status}: ${seqUp.body})`);
      fortyRefs.push(seqUp.json.images[0]);
    }
    const fortyImgsStory = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', {
      prompt: 'Product showcase sequence across 40 photos',
      sourceImages: fortyRefs,
      fps: 24,
      use_llm: false
    }, authHeaders);
    assert.strictEqual(fortyImgsStory.status, 200, `40 sequential sourceImages storyboard must succeed: ${fortyImgsStory.body}`);
    assert.strictEqual(fortyImgsStory.json.panels.length, 40);
    assert.strictEqual(fortyImgsStory.json.spec.totalFrames, 80 * 24);

    // Verify strict 1 MiB limit remains enforced on non-upload JSON endpoints
    const nonUploadTooLarge = await requestJson(base, '/api/v1/3d/setup/install', 'POST', {
      pad: 'a'.repeat(1200 * 1024)
    }, authHeaders);
    assert.strictEqual(nonUploadTooLarge.status, 413);
    assert.match(String(nonUploadTooLarge.json?.error || ''), /1 MiB limit/);

    // Unified 4..180s / 40-scene storyboard generation regression + out-of-range rejections
    const story180s = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', {
      prompt: 'Quiet seaside town walk with 40 expressive moments across sunrise and twilight',
      durationSeconds: 180,
      shotCount: 40,
      fps: 24,
      use_llm: false
    }, authHeaders);
    assert.strictEqual(story180s.status, 200, `180s / 40-scene storyboard must succeed: ${story180s.body}`);
    assert.strictEqual(story180s.json.spec.totalFrames, 4320);
    assert.strictEqual(story180s.json.panels.length, 40);
    const badDuration = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', {
      prompt: 'Too long duration test',
      durationSeconds: 181
    }, authHeaders);
    assert.strictEqual(badDuration.status, 400);
    const badShotCount = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', {
      prompt: 'Too many shots test',
      shotCount: 61
    }, authHeaders);
    assert.strictEqual(badShotCount.status, 400);

    // Creative universal auto mode ("auto" / "prompt-driven" dropdown values + animal river fidelity)
    const autoDuckRes = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', {
      prompt: 'Duck with her mother go home in afternoon throuhg the river',
      preset: 'auto',
      biome: 'auto',
      sceneType: 'auto',
      lightingPreset: 'auto',
      vfxTheme: 'auto',
      use_llm: false
    }, authHeaders);
    assert.strictEqual(autoDuckRes.status, 200, `Auto duck river storyboard must succeed: ${autoDuckRes.body}`);
    assert.strictEqual(autoDuckRes.json.spec.biome, 'river_meadow');
    assert.strictEqual(autoDuckRes.json.spec.lightingPreset, 'sunset');
    assert.strictEqual(autoDuckRes.json.spec.threlteStage.vfxTheme, 'ambient');
    assert.strictEqual(autoDuckRes.json.spec.characters[0].species, 'duckling');
    assert.strictEqual(autoDuckRes.json.spec.characters[1].species, 'mother_duck');

    const spaceAutoRes = await requestJson(base, '/api/v1/yamanaka/storyboard/generate', 'POST', {
      prompt: 'Lone explorer drifting past a glowing nebula in deep space',
      biome: 'auto',
      sceneType: 'prompt-driven',
      lightingPreset: 'auto',
      vfxTheme: 'auto',
      use_llm: false
    }, authHeaders);
    assert.strictEqual(spaceAutoRes.status, 200);
    assert.strictEqual(spaceAutoRes.json.spec.biome, 'space_cosmos');
    assert.notStrictEqual(spaceAutoRes.json.spec.biome, 'village_bridge');
  } finally {
    await srv.stop();
  }
  console.log('  ✓ Live Web Server /api/v1/yamanaka/* & /api/v1/3d/setup/* integration checks passed.');
}

async function main() {
  console.log('Running test_studio_suite_api.js...');
  try {
    verifyComputeAndConfigMatrix();
    await verifyStudioControllerDirectFlows();
    await runHttpIntegrationSuite();
    console.log('\n✔ test_studio_suite_api.js PASSED\n');
  } finally {
    for (const closeFn of [closeConnection, closeInboxConnection, closeCodeIntelConnection]) {
      try {
        closeFn();
      } catch (_) { /* best-effort DB cleanup */ }
    }
    tryRmSyncWithRetry(QA_ROOT, {
      recursive: true,
      force: true,
      maxRetries: 10,
      ignoreRetryablePlatforms: ['win32'],
      label: 'test_studio_suite_api'
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
