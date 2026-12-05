#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const renderer = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'threlte_video_renderer'));
const previewRenderer = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'preview_renderer'));
const animeStory = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story'));
const arena = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'arena_combat'));
const serverMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'threlte_video_server'));
const { validateSceneSpec, createDefaultSceneSpec } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'spec_schema'));
const { buildSceneFromSpec } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'scene_builder'));
const { exportScene } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'exporter'));

const ARENA_SPEC = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'src', 'workflow', 'yamanaka', 'arena_combat', 'examples', 'jinwoo-vs-naruto-90s.json'), 'utf8')
);

const DUCKLING_SPEC = {
  title: 'Kawa no Chiisana Ahiru (Threlte Render Test)',
  version: '4.0',
  biome: 'river_meadow',
  fps: 24,
  totalFrames: 576,
  aiImageGeneration: false,
  waterWakePhysics: true,
  characters: [
    { id: '01_mother_duck', name: 'Sora (Mother Duck)', species: 'mother_duck', sourceType: 'procedural_svg', pitchShift: 0.96 },
    { id: '02_duckling', name: 'Koko (Little Duckling)', species: 'duckling', sourceType: 'procedural_svg', pitchShift: 1.24 }
  ],
  shots: [
    { id: 1, name: 'morning_river_glide', a: 0, b: 144, light: 'day' },
    { id: 2, name: 'rapids_playful_splash', a: 144, b: 288, light: 'day' },
    { id: 3, name: 'mother_rescue_nudge', a: 288, b: 432, light: 'day' },
    { id: 4, name: 'golden_river_finale', a: 432, b: 576, light: 'golden' }
  ],
  cues: [
    { id: 's1_koko', speaker: '02_duckling', start: 0.8, end: 3.4 },
    { id: 's1_sora', speaker: '01_mother_duck', start: 3.8, end: 5.7 }
  ],
  lightingPreset: 'sunset',
  cameraRail: {
    easing: 'quintic',
    trauma: 0.2,
    keyframes: [
      { frame: 0, position: [0, 1.5, 5], target: [0, 0.7, 0], dutchDeg: -2, fov: 42 },
      { frame: 576, position: [2.4, 1.8, 4.2], target: [0, 0.8, 0], dutchDeg: 3, fov: 38 }
    ]
  },
  threlteStage: {
    preset: 'sunset',
    anamorphic: true,
    bloomStrength: 0.6,
    dofFocus: 4.5,
    dofAperture: 0.0008,
    renderMode: 'manual'
  }
};

const SLICE_OF_LIFE_DIALOGUE_SPEC = {
  title: 'Evening Study Tea — Slice of Life Dialogue',
  version: '4.0',
  biome: 'sky_tower',
  sceneType: 'slice_of_life',
  fps: 24,
  totalFrames: 480,
  aiImageGeneration: false,
  waterWakePhysics: false,
  characters: [
    { id: '01_mentor', name: 'Sensei', species: 'human_apprentice', sourceType: 'procedural_svg', pitchShift: 0.94 },
    { id: '02_student', name: 'Aoi', species: 'human_apprentice', sourceType: 'procedural_svg', pitchShift: 1.08 }
  ],
  shots: [
    { id: 1, name: 'study_desk_wide', a: 0, b: 160, light: 'indoor' },
    { id: 2, name: 'tea_pour_closeup', a: 160, b: 320, light: 'sunset' },
    { id: 3, name: 'window_lantern_ambient', a: 320, b: 480, light: 'ambient' }
  ],
  cues: [
    { id: 'd1', speaker: '01_mentor', start: 1.0, end: 4.5 },
    { id: 'd2', speaker: '02_student', start: 7.5, end: 11.0 },
    { id: 'd3', speaker: '01_mentor', start: 14.0, end: 18.0 }
  ],
  motionCues: [
    { id: 'm1_pour', actor: '01_mentor', motion: 'pour', start: 6.5, end: 8.0 },
    { id: 'm2_lantern', actor: '02_student', motion: 'glance', start: 15.0, end: 17.5 }
  ],
  lightingPreset: 'studio',
  cameraRail: {
    easing: 'linear',
    trauma: 0,
    keyframes: [
      { frame: 0, position: [0, 1.3, 4.2], target: [0, 0.9, 0], fov: 40 },
      { frame: 480, position: [1.1, 1.4, 3.6], target: [0, 0.9, 0], fov: 36 }
    ]
  },
  threlteStage: {
    preset: 'studio',
    anamorphic: false,
    bloomStrength: 0.35,
    renderMode: 'manual'
  }
};

function buildNonWebglStageFixtureHtml() {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><style>body{margin:0;background:#0f172a;overflow:hidden}</style></head>
<body>
<div data-testid="anime-episode-stage">
  <canvas id="stage-canvas" width="128" height="72"></canvas>
</div>
<script>
const canvas = document.getElementById('stage-canvas');
const ctx = canvas.getContext('2d');
let activeSpec = null;
window.__loadEpisodeSpec = (spec) => {
  activeSpec = spec;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
};
window.__renderFrame = (frameIndex, totalFrames) => {
  const ratio = totalFrames > 1 ? frameIndex / (totalFrames - 1) : 0;
  ctx.fillStyle = 'rgb(' + Math.round(24 + ratio * 180) + ', 42, 98)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(Math.round(12 + ratio * 72), 20, 24, 32);
  return { frameIndex, title: activeSpec && activeSpec.title ? activeSpec.title : '' };
};
</script>
</body>
</html>`;
}

async function main() {
  console.log('Running test_yamanaka_threlte_video_renderer.js...');

  const gpuCfg = renderer.resolveThrelteRenderConfig({
    computeMode: 'auto',
    hardwareOverrides: { hasGpu: true, primaryBackend: 'OPTIX' }
  });
  assert.strictEqual(gpuCfg.effectiveMode, 'gpu');
  assert.strictEqual(gpuCfg.backend, 'OPTIX');
  assert.strictEqual(gpuCfg.encoder, 'h264_nvenc');
  assert.deepStrictEqual(gpuCfg.chromiumArgs, renderer.GPU_CHROMIUM_ARGS);
  assert.strictEqual(gpuCfg.chromiumArgs.includes('--disable-gpu'), false);
  assert.strictEqual(gpuCfg.autoFallbackApplied, false);

  const forcedCpuCfg = renderer.resolveThrelteRenderConfig({
    computeMode: 'cpu',
    hardwareOverrides: { hasGpu: true, primaryBackend: 'CUDA' }
  });
  assert.strictEqual(forcedCpuCfg.effectiveMode, 'cpu');
  assert.strictEqual(forcedCpuCfg.backend, 'CPU');
  assert.strictEqual(forcedCpuCfg.encoder, 'libx264');
  assert.deepStrictEqual(forcedCpuCfg.chromiumArgs, renderer.SWIFTSHADER_CHROMIUM_ARGS);
  assert.strictEqual(forcedCpuCfg.autoFallbackApplied, false);

  const gpuFallbackCfg = renderer.resolveThrelteRenderConfig({
    computeMode: 'gpu',
    hardwareOverrides: { hasGpu: false }
  });
  assert.strictEqual(gpuFallbackCfg.effectiveMode, 'cpu');
  assert.strictEqual(gpuFallbackCfg.encoder, 'libx264');
  assert.deepStrictEqual(gpuFallbackCfg.chromiumArgs, renderer.SWIFTSHADER_CHROMIUM_ARGS);
  assert.strictEqual(gpuFallbackCfg.autoFallbackApplied, true);

  const autoNoGpuCfg = renderer.resolveThrelteRenderConfig({
    hardwareOverrides: { hasGpu: false }
  });
  assert.strictEqual(autoNoGpuCfg.effectiveMode, 'cpu');
  assert.strictEqual(autoNoGpuCfg.encoder, 'libx264');
  assert.deepStrictEqual(autoNoGpuCfg.chromiumArgs, renderer.SWIFTSHADER_CHROMIUM_ARGS);

  const gpuMuxArgs = renderer.buildFfmpegMuxArgs({
    fps: 24,
    effectiveMode: 'gpu',
    audioPath: '/tmp/sample/mix.wav',
    outputPath: '/tmp/sample/episode.mp4'
  });
  assert.ok(gpuMuxArgs.includes('-f') && gpuMuxArgs.includes('image2pipe'));
  assert.ok(gpuMuxArgs.includes('pipe:0'));
  assert.ok(gpuMuxArgs.includes('/tmp/sample/mix.wav'));
  assert.strictEqual(gpuMuxArgs[gpuMuxArgs.lastIndexOf('-c:v') + 1], 'h264_nvenc');
  assert.strictEqual(gpuMuxArgs[gpuMuxArgs.indexOf('-pix_fmt') + 1], 'yuv420p');
  assert.strictEqual(gpuMuxArgs[gpuMuxArgs.indexOf('-c:a') + 1], 'aac');
  assert.ok(gpuMuxArgs.includes('-shortest'));
  assert.strictEqual(gpuMuxArgs[gpuMuxArgs.length - 1], '/tmp/sample/episode.mp4');

  const cpuMuxArgs = renderer.buildFfmpegMuxArgs({
    fps: 30,
    encoder: 'libx264',
    audioPath: '/tmp/sample/mix.wav',
    outputPath: '/tmp/sample/cpu.mp4'
  });
  assert.strictEqual(cpuMuxArgs[cpuMuxArgs.lastIndexOf('-c:v') + 1], 'libx264');
  assert.strictEqual(cpuMuxArgs[cpuMuxArgs.indexOf('-c:a') + 1], 'aac');
  assert.ok(cpuMuxArgs.includes('-shortest'));

  const silentMuxArgs = renderer.buildFfmpegMuxArgs({
    fps: 24,
    effectiveMode: 'cpu',
    outputPath: '/tmp/sample/silent.mp4'
  });
  assert.ok(silentMuxArgs.includes('-an'));
  assert.strictEqual(silentMuxArgs.includes('-shortest'), false);

  assert.throws(() => renderer.buildFfmpegMuxArgs({ fps: 0, outputPath: 'out.mp4' }), /positive fps/);
  assert.throws(() => renderer.buildFfmpegMuxArgs({ fps: 24, outputPath: '' }), /non-empty outputPath/);

  const ducklingContacts = renderer.extractContactFrames(DUCKLING_SPEC);
  assert.deepStrictEqual(ducklingContacts, [0, 19, 91, 144, 288, 432, 575]);

  const sliceValidation = animeStory.validateAnimeStorySpec(SLICE_OF_LIFE_DIALOGUE_SPEC);
  assert.strictEqual(sliceValidation.ok, true, `Slice-of-life AnimeStorySpec failed: ${sliceValidation.problems.join('; ')}`);

  // @konoha/motion contact-sheet plan, camera track glide, and fail-loud static hold / overlap rejection
  const csPlan = renderer.buildEpisodeContactSheetPlan(SLICE_OF_LIFE_DIALOGUE_SPEC);
  assert.ok(Array.isArray(csPlan.frames) && csPlan.frames.length >= 6);
  assert.ok(csPlan.ffmpegFilter.includes("select='") && csPlan.outputPattern === 'sheet.png');
  const multiPagePlan = renderer.buildEpisodeContactSheetPlan({
    ...SLICE_OF_LIFE_DIALOGUE_SPEC,
    totalFrames: 2160
  });
  assert.ok(multiPagePlan.frames.length > 30 && multiPagePlan.outputPattern.includes('%02d'));
  const camTrack = renderer.buildEpisodeCameraTrack(SLICE_OF_LIFE_DIALOGUE_SPEC);
  const startPose = renderer.evaluateEpisodeCameraPose(camTrack, 0, 24);
  const endPose = renderer.evaluateEpisodeCameraPose(camTrack, 480, 24);
  assert.notDeepStrictEqual(startPose.position, endPose.position);
  const motionOk = renderer.validateEpisodeMotion(SLICE_OF_LIFE_DIALOGUE_SPEC);
  assert.strictEqual(motionOk.ok, true, 'Continuous slice-of-life motion must validate cleanly');

  const frozenMotion = renderer.validateEpisodeMotion({
    ...SLICE_OF_LIFE_DIALOGUE_SPEC,
    cameraRail: {
      keyframes: [
        { frame: 0, position: [0, 1.3, 4.2], target: [0, 0.9, 0] },
        { frame: 480, position: [0, 1.3, 4.2], target: [0, 0.9, 0] }
      ]
    }
  });
  assert.strictEqual(frozenMotion.ok, false, 'Static camera hold must fail @konoha/motion glide validation');
  assert.strictEqual(frozenMotion.glide.ok, false);

  const overlapMotion = renderer.validateEpisodeMotion({
    ...SLICE_OF_LIFE_DIALOGUE_SPEC,
    cues: [
      { id: 'c1', speaker: 'a', start: 0.5, end: 4.0 },
      { id: 'c2', speaker: 'b', start: 3.0, end: 6.0 }
    ]
  });
  assert.strictEqual(overlapMotion.ok, false, 'Overlapping dialogue cues must fail validateEpisodeMotion');
  assert.strictEqual(overlapMotion.cues.ok, false);

  // Loopback preview server serves SvelteKit /_app/immutable/entry/app.*.js cleanly and returns 404 on missing chunks
  const { server: previewSrv, stageUrl } = await serverMod.startEpisodePreviewServer();
  try {
    const http = require('http') as typeof import('http');
    interface HttpBodyResult { status: number | undefined; ct: string; text: string; }
    const getBody = (u: string): Promise<HttpBodyResult> => new Promise((resolve, reject) => {
      http.get(u, (r) => {
        const bufs: Buffer[] = [];
        r.on('data', (d: Buffer) => bufs.push(d));
        r.on('end', () => resolve({
          status: r.statusCode,
          ct: String(r.headers['content-type'] || ''),
          text: Buffer.concat(bufs).toString('utf8')
        }));
      }).on('error', reject);
    });
    const htmlRes = await getBody(stageUrl);
    if (htmlRes.status === 200) {
      const m = htmlRes.text.match(/_app\/immutable\/entry\/app\.[^"'\s]+\.js/);
      if (m) {
        const origin = new URL(stageUrl).origin;
        const jsRes = await getBody(`${origin}/${m[0]}`);
        assert.strictEqual(jsRes.status, 200, `Loopback server must serve ${m[0]}`);
        assert.match(jsRes.ct, /javascript/i);
        const missingJs = await getBody(`${origin}/_app/immutable/entry/app.nonexistent999.js`);
        assert.strictEqual(missingJs.status, 404);
      }
    }
  } finally {
    await new Promise<void>((r) => previewSrv.close(() => r()));
  }
  const sliceContacts = renderer.extractContactFrames(SLICE_OF_LIFE_DIALOGUE_SPEC);
  assert.deepStrictEqual(sliceContacts, [0, 24, 156, 160, 180, 320, 336, 360, 479]);

  const arenaContacts = renderer.extractContactFrames(ARENA_SPEC);
  const expectedArenaSeams = ARENA_SPEC.shots.map((s) => s.a);
  const expectedBeatFrames = arena.beatFrames(ARENA_SPEC);
  assert.strictEqual(arenaContacts[0], 0);
  assert.strictEqual(arenaContacts[arenaContacts.length - 1], ARENA_SPEC.totalFrames - 1);
  for (const seam of expectedArenaSeams) {
    assert.ok(arenaContacts.includes(seam), `Missing shot seam ${seam}`);
  }
  for (const bf of expectedBeatFrames) {
    assert.ok(arenaContacts.includes(bf), `Missing beat frame ${bf}`);
  }
  for (let i = 1; i < arenaContacts.length; i += 1) {
    assert.ok(arenaContacts[i] > arenaContacts[i - 1], 'contactFrames must be strictly sorted and deduplicated');
  }
  assert.throws(() => renderer.extractContactFrames({ totalFrames: 0 }), /positive integer totalFrames/);

  assert.deepStrictEqual(previewRenderer.resolvePreviewSize({}), { width: 512, height: 512 });
  assert.deepStrictEqual(previewRenderer.resolvePreviewSize({ width: 12, height: 99999 }), { width: 64, height: 8192 });
  assert.strictEqual(previewRenderer.validatePngHeader(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.strictEqual(previewRenderer.validatePngHeader(Buffer.from('not-a-png')), false);

  const handlerPath = path.join(ROOT, 'apps', 'web', 'build', 'handler.js');
  const hasBuiltWebStage = fs.existsSync(handlerPath);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_threlte_render_'));
  try {
    const missingGlbPreview = await previewRenderer.renderPreview(path.join(tmpDir, 'absent.glb'), tmpDir, 'missing');
    assert.strictEqual(missingGlbPreview.previewPath, null);
    assert.match(missingGlbPreview.error, /does not exist/);

    const sampleSpec = validateSceneSpec(createDefaultSceneSpec('game-prop', 'PreviewProbe', 2500));
    const builtSample = await buildSceneFromSpec(sampleSpec);
    const sampleGlbPath = path.join(tmpDir, 'sample.glb');
    await exportScene(builtSample.scene, sampleGlbPath, { binary: true });

    const remotePreview = await previewRenderer.renderPreview(sampleGlbPath, tmpDir, 'remote', {
      previewUrl: 'https://remote.example.com/3d/preview'
    });
    assert.strictEqual(remotePreview.previewPath, null);
    assert.match(remotePreview.error, /non-localhost/);

    const missingHandlerPreview = await previewRenderer.renderPreview(sampleGlbPath, tmpDir, 'no_handler', {
      webUiDir: tmpDir
    });
    assert.strictEqual(missingHandlerPreview.previewPath, null);
    assert.match(missingHandlerPreview.error, /unavailable/);

    if (hasBuiltWebStage) {
      const renderedPreview = await previewRenderer.renderPreview(sampleGlbPath, tmpDir, 'threlte_thumb', {
        width: 256,
        height: 256,
        timeoutMs: 25000
      });
      assert.ok(renderedPreview.previewPath && fs.existsSync(renderedPreview.previewPath), `Threlte /3d/preview failed: ${renderedPreview.error}`);
      assert.ok(renderedPreview.bytes > 500, 'Preview PNG should contain rendered GLB content');
      assert.strictEqual(previewRenderer.validatePngHeader(fs.readFileSync(renderedPreview.previewPath)), true);
      console.log(`  ✓ Verified declarative Threlte /3d/preview GLB capture (${renderedPreview.bytes} bytes).`);
    } else {
      console.log('  · Skipping live Threlte /3d/preview render (apps/web/build/handler.js absent).');
    }

    const miniDialogueSpec = {
      ...SLICE_OF_LIFE_DIALOGUE_SPEC,
      totalFrames: 4,
      width: 128,
      height: 72,
      shots: [{ id: 1, name: 'study_desk_short', a: 0, b: 4, light: 'indoor' }],
      cues: [{ id: 'd1', speaker: '01_mentor', start: 0.05, end: 0.15 }],
      motionCues: [{ id: 'm1', actor: '01_mentor', motion: 'work', start: 0.08, end: 0.14 }],
      cameraRail: undefined
    };

    const audioSpec = {
      ...ARENA_SPEC,
      fps: 24,
      totalFrames: 4,
      shots: [{ id: 1, name: 'short', a: 0, b: 4, camera: 'wide_drift', light: 'day' }],
      beats: [{ id: 'b0', actor: 'jinwoo', action: 'idle', start: 0, end: 0.125 }],
      cues: [],
      storyboard: undefined,
      cameraRail: undefined
    };
    const mixBuf = arena.toWav(arena.mixStems(arena.renderStems(audioSpec)));
    fs.writeFileSync(path.join(tmpDir, 'mix.wav'), mixBuf);

    const realPlaywright = require('playwright');
    const launchedArgSets: ReturnType<typeof JSON.parse>[] = [];
    const abortedExternalUrls: ReturnType<typeof JSON.parse>[] = [];
    const fallbackPlaywright = {
      chromium: {
        launch: async (opts) => {
          launchedArgSets.push([...opts.args]);
          if (opts.args.includes('--enable-gpu')) {
            throw new Error('Simulated EGL GPU launch failure');
          }
          const browser = await realPlaywright.chromium.launch(opts);
          const origNewPage = browser.newPage.bind(browser);
          browser.newPage = async (pageOpts) => {
            const page = await origNewPage(pageOpts);
            await page.addInitScript(() => {
              fetch('https://example.invalid/should-block.json').catch(() => {});
            });
            const origRoute = page.route.bind(page);
            page.route = async (pattern, handler) => origRoute(pattern, (route) => {
              const url = route.request().url();
              if (url.includes('example.invalid')) abortedExternalUrls.push(url);
              return handler(route);
            });
            return page;
          };
          return browser;
        }
      }
    };

    const renderOpts = {
      computeMode: 'gpu',
      hardwareOverrides: { hasGpu: true, primaryBackend: 'CUDA' },
      width: 128,
      height: 72,
      playwright: fallbackPlaywright,
      ...(hasBuiltWebStage ? {} : { stageHtml: buildNonWebglStageFixtureHtml() })
    };

    const e2eResult = await renderer.renderEpisodeWithThrelte(miniDialogueSpec, tmpDir, renderOpts);
    console.log(
      hasBuiltWebStage
        ? '  ✓ Rendered episode via built SvelteKit Threlte /3d/episode stage.'
        : '  · Rendered episode via 2D canvas declarative fixture (handler.js absent).'
    );

    assert.strictEqual(launchedArgSets.length, 2);
    assert.deepStrictEqual(launchedArgSets[0], renderer.GPU_CHROMIUM_ARGS);
    assert.deepStrictEqual(launchedArgSets[1], renderer.SWIFTSHADER_CHROMIUM_ARGS);
    assert.ok(abortedExternalUrls.some((u) => u.includes('example.invalid')), 'Outbound non-localhost request must be intercepted');
    assert.strictEqual(e2eResult.frameCount, 4);
    assert.deepStrictEqual(e2eResult.contactFrames, [0, 1, 2, 3]);
    assert.strictEqual(e2eResult.compute.effectiveMode, 'cpu');
    assert.strictEqual(e2eResult.compute.backend, 'CPU');
    assert.strictEqual(e2eResult.compute.encoder, 'libx264');
    assert.strictEqual(e2eResult.compute.autoFallbackApplied, true);
    assert.ok(fs.existsSync(e2eResult.videoPath), 'episode.mp4 must exist on disk');
    const mp4Head = fs.readFileSync(e2eResult.videoPath).subarray(0, 16);
    assert.ok(mp4Head.includes(Buffer.from('ftyp')), 'Output file must carry an ISO BMFF ftyp header');

    const invalidFixture = buildNonWebglStageFixtureHtml();
    await assert.rejects(
      () => renderer.renderEpisodeWithThrelte({ ...miniDialogueSpec, aiImageGeneration: true }, tmpDir, { stageHtml: invalidFixture }),
      /aiImageGeneration/
    );
    await assert.rejects(
      () => renderer.renderEpisodeWithThrelte(miniDialogueSpec, tmpDir, { stageUrl: 'https://remote.example.com/3d/episode' }),
      /non-localhost/
    );
    await assert.rejects(
      () => renderer.renderEpisodeWithThrelte(miniDialogueSpec, tmpDir, { audioPath: path.join(tmpDir, 'missing.wav'), stageHtml: invalidFixture }),
      /Audio file not found/
    );
    await assert.rejects(
      () => renderer.renderEpisodeWithThrelte(miniDialogueSpec, tmpDir, { computeMode: 'cpu', webUiDir: tmpDir }),
      /stage is unavailable|404/
    );

    let capturedRunnerArgs: ReturnType<typeof JSON.parse> = null;
    let qaObservedState: ReturnType<typeof JSON.parse> = null;
    const visualAdapter = renderer.createSaiVisualRenderAdapter({
      computeMode: 'auto',
      hardwareOverrides: { hasGpu: true, primaryBackend: 'CUDA' },
      outDir: path.join(tmpDir, 'graph-out'),
      runner: async (spec, outDir, opts) => {
        capturedRunnerArgs = { spec, outDir, opts };
        return {
          videoPath: path.join(outDir, 'episode.mp4'),
          contactFrames: renderer.extractContactFrames(spec),
          frameCount: spec.totalFrames,
          compute: {
            effectiveMode: 'gpu',
            backend: 'CUDA',
            encoder: 'h264_nvenc',
            autoFallbackApplied: false
          }
        };
      }
    });

    const app = animeStory.buildAnimeStoryGraph({
      renderVisual: visualAdapter,
      onStage: async (stage, state) => {
        if (stage === 'inojin_qa_review') {
          qaObservedState = {
            contactFrames: state.contactFrames,
            renderedVideoPath: state.renderedVideoPath,
            computeBackend: state.computeBackend
          };
        }
        return {};
      }
    });

    const graphRun = await app.invoke(
      { threadId: 'v4_threlte_slice_of_life_test', storySpec: SLICE_OF_LIFE_DIALOGUE_SPEC, soundLanguage: 'ja', translateTo: 'id' },
      { configurable: { thread_id: 'v4_threlte_slice_of_life_test' } }
    );

    assert.ok(capturedRunnerArgs, 'sai_visual_render must invoke runner');
    assert.strictEqual(capturedRunnerArgs.spec.sceneType, 'slice_of_life');
    assert.strictEqual(capturedRunnerArgs.outDir, path.join(tmpDir, 'graph-out'));
    assert.strictEqual(graphRun.deliveryStatus, 'delivered_pending_human_signoff');
    assert.deepStrictEqual(qaObservedState.contactFrames, [0, 24, 156, 160, 180, 320, 336, 360, 479]);
    assert.strictEqual(qaObservedState.renderedVideoPath, path.join(tmpDir, 'graph-out', 'episode.mp4'));
    assert.strictEqual(qaObservedState.computeBackend, 'CUDA');
    assert.deepStrictEqual(graphRun.contactFrames, [0, 24, 156, 160, 180, 320, 336, 360, 479]);
    assert.strictEqual(graphRun.computeBackend, 'CUDA');

    await assert.rejects(() => visualAdapter({ threadId: 'no_spec' }), /storySpec/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('test_yamanaka_threlte_video_renderer.js PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
