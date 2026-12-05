#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const cacheMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'yamanaka_asset_cache'));
const serverMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'threlte_video_server'));
const rendererMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'threlte_video_renderer'));
const audioMaster = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'stem_audio_master'));
const animeStory = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story'));
const arenaAudio = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'arena_combat', 'audio'));
const { KONOHA_DIR } = require('@konoha/kernel').runtimeState;

function makeMono22kWav(durationSec = 0.25, freqHz = 440) {
  const sampleRate = 22050;
  const channels = 1;
  const frameCount = Math.max(1, Math.round(durationSec * sampleRate));
  const pcm = Buffer.alloc(frameCount * 2);
  for (let i = 0; i < frameCount; i += 1) {
    const sample = Math.sin((Math.PI * 2 * freqHz * i) / sampleRate) * 0.4;
    pcm.writeInt16LE(Math.round(sample * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function readWavFmt(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length >= 44, `WAV too short: ${filePath}`);
  assert.strictEqual(buf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.strictEqual(buf.subarray(8, 12).toString('ascii'), 'WAVE');
  return {
    audioFormat: buf.readUInt16LE(20),
    channels: buf.readUInt16LE(22),
    sampleRate: buf.readUInt32LE(24),
    bitsPerSample: buf.readUInt16LE(34),
    bytes: buf.length
  };
}

function httpGetRaw(url) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    http.get(url, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    }).on('error', reject);
  });
}

async function main() {
  console.log('Running test_yamanaka_asset_cache_and_audio.js...');

  assert.strictEqual(
    cacheMod.resolveAssetCacheRoot(),
    path.join(KONOHA_DIR, 'cache', 'yamanaka-assets')
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_cache_audio_'));
  const cacheDir = path.join(tmpDir, 'isolated-cache');
  try {
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK3sAAAAASUVORK5CYII=',
      'base64'
    );
    const localPngPath = path.join(tmpDir, 'backdrop.png');
    fs.writeFileSync(localPngPath, pngBytes);

    const visualLocal = await cacheMod.cacheVisualAsset(localPngPath, { cacheDir });
    const expectedPngHash = crypto.createHash('sha256').update(pngBytes).digest('hex');
    assert.strictEqual(visualLocal.sha256, expectedPngHash);
    assert.strictEqual(visualLocal.filePath, path.join(cacheDir, 'visual', `${expectedPngHash}.png`));
    assert.strictEqual(visualLocal.loopbackUrl, `/cached-assets/${expectedPngHash}.png`);
    assert.strictEqual(visualLocal.cached, false);
    assert.ok(fs.existsSync(visualLocal.filePath));

    const visualHit = await cacheMod.cacheVisualAsset(localPngPath, { cacheDir });
    assert.strictEqual(visualHit.cached, true);
    assert.strictEqual(visualHit.filePath, visualLocal.filePath);

    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>', 'utf8');
    const visualRemote = await cacheMod.cacheVisualAsset('https://cdn.example.test/sky?id=1', {
      cacheDir,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'image/svg+xml' : null) },
        arrayBuffer: async () => svgBytes.buffer.slice(svgBytes.byteOffset, svgBytes.byteOffset + svgBytes.byteLength)
      })
    });
    assert.ok(visualRemote.filePath.endsWith('.svg'));
    assert.ok(visualRemote.loopbackUrl.startsWith('/cached-assets/'));
    assert.ok(fs.existsSync(visualRemote.filePath));

    const mono22kWav = makeMono22kWav(0.2, 440);
    const localAudioPath = path.join(tmpDir, 'voice_22k.wav');
    fs.writeFileSync(localAudioPath, mono22kWav);

    const normLocal = await cacheMod.cacheAndNormalizeAudio(localAudioPath, { cacheDir });
    const expectedAudioHash = crypto.createHash('sha256').update(mono22kWav).digest('hex');
    assert.strictEqual(normLocal.sha256, expectedAudioHash);
    assert.strictEqual(normLocal.filePath, path.join(cacheDir, 'audio', `${expectedAudioHash}.wav`));
    assert.strictEqual(normLocal.sampleRate, 44100);
    assert.strictEqual(normLocal.channels, 2);
    assert.strictEqual(normLocal.codec, 'pcm_s16le');
    assert.strictEqual(normLocal.cached, false);
    const normFmt = readWavFmt(normLocal.filePath);
    assert.strictEqual(normFmt.audioFormat, 1);
    assert.strictEqual(normFmt.sampleRate, 44100);
    assert.strictEqual(normFmt.channels, 2);
    assert.strictEqual(normFmt.bitsPerSample, 16);

    const normHit = await cacheMod.cacheAndNormalizeAudio(localAudioPath, { cacheDir });
    assert.strictEqual(normHit.cached, true);

    const remoteAudioWav = makeMono22kWav(0.15, 660);
    const normRemote = await cacheMod.cacheAndNormalizeAudio('https://unlicensed-host.example.test/sfx-clip', {
      cacheDir,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'audio/wav' },
        arrayBuffer: async () => remoteAudioWav.buffer.slice(
          remoteAudioWav.byteOffset,
          remoteAudioWav.byteOffset + remoteAudioWav.byteLength
        )
      })
    });
    const remoteFmt = readWavFmt(normRemote.filePath);
    assert.strictEqual(remoteFmt.sampleRate, 44100);
    assert.strictEqual(remoteFmt.channels, 2);

    await assert.rejects(() => cacheMod.cacheVisualAsset('', { cacheDir }), /non-empty/);
    await assert.rejects(() => cacheMod.cacheVisualAsset(path.join(tmpDir, 'missing.png'), { cacheDir }), /not found/);
    await assert.rejects(() => cacheMod.cacheVisualAsset('ftp://bad.example.test/x.png', { cacheDir }), /Unsupported/);
    await assert.rejects(() => cacheMod.cacheAndNormalizeAudio('https://err.example.test/audio.mp3', {
      cacheDir,
      fetchFn: async () => ({ ok: false, status: 404, statusText: 'Not Found', arrayBuffer: async () => new ArrayBuffer(0) })
    }), /404/);

    const visualOnlyDir = path.join(cacheDir, 'visual');
    const started = await serverMod.startEpisodePreviewServer({ cacheDir: visualOnlyDir });
    try {
      const baseOrigin = new URL(started.stageUrl).origin;
      const assetRes = await httpGetRaw(`${baseOrigin}${visualLocal.loopbackUrl}`);
      assert.strictEqual(assetRes.status, 200);
      assert.strictEqual(assetRes.headers['content-type'], 'image/png');
      assert.deepStrictEqual(assetRes.body, pngBytes);

      const traversalRes = await httpGetRaw(`${baseOrigin}/cached-assets/..%2Faudio%2F${expectedAudioHash}.wav`);
      assert.strictEqual(traversalRes.status, 404);

      const missingRes = await httpGetRaw(`${baseOrigin}/cached-assets/missing.png`);
      assert.strictEqual(missingRes.status, 404);
    } finally {
      await serverMod.closeEpisodeResources(null, started.server);
    }

    const realPlaywright = require('playwright');
    const abortedExternal: ReturnType<typeof JSON.parse>[] = [];
    const wrappedPw = {
      chromium: {
        launch: async (opts) => {
          const browser = await realPlaywright.chromium.launch(opts);
          const origNewPage = browser.newPage.bind(browser);
          browser.newPage = async (pageOpts) => {
            const page = await origNewPage(pageOpts);
            const origRoute = page.route.bind(page);
            page.route = async (pattern, handler) => origRoute(pattern, (route) => {
              const url = route.request().url();
              if (url.includes('example.invalid')) abortedExternal.push(url);
              return handler(route);
            });
            return page;
          };
          return browser;
        }
      }
    };

    const loopbackHtml = `<!DOCTYPE html><html><body>
      <div data-testid="anime-episode-stage"><canvas id="c" width="64" height="64"></canvas></div>
      <script>
        window.__cachedFetchOk = false;
        window.__blockedFetchFailed = false;
        window.__loadEpisodeSpec = async (spec) => {
          const res = await fetch(spec.cachedPlateUrl);
          window.__cachedFetchOk = res.ok && (await res.arrayBuffer()).byteLength > 0;
          try { await fetch('https://example.invalid/blocked.png'); } catch { window.__blockedFetchFailed = true; }
        };
        window.__renderFrame = () => ({ ok: true });
      </script></body></html>`;

    const srv = await serverMod.startEpisodePreviewServer({ cacheDir: visualOnlyDir, stageHtml: loopbackHtml });
    let browser = null;
    try {
      const opened = await serverMod.openStageSession(
        wrappedPw,
        serverMod.SWIFTSHADER_CHROMIUM_ARGS,
        srv.stageUrl,
        { cachedPlateUrl: visualLocal.loopbackUrl },
        64,
        64
      );
      browser = opened.browser;
      const flags = await opened.page.evaluate(() => ({
        cachedFetchOk: (window as unknown as Record<string, unknown>).__cachedFetchOk,
        blockedFetchFailed: (window as unknown as Record<string, unknown>).__blockedFetchFailed
      }), null);
      assert.strictEqual(flags.cachedFetchOk, true, 'Loopback /cached-assets plate must load over 127.0.0.1');
      assert.strictEqual(flags.blockedFetchFailed, true, 'Outbound non-localhost fetch must still be aborted');
      assert.ok(abortedExternal.some((u) => u.includes('example.invalid')));
    } finally {
      await serverMod.closeEpisodeResources(browser, srv.server);
    }

    const ffArgs = audioMaster.buildAudioMasterFfmpegArgs({
      voicesPath: '/tmp/v.wav',
      combatSfxPath: '/tmp/c.wav',
      ambientSfxPath: '/tmp/a.wav',
      bgmPath: '/tmp/b.wav',
      outputPath: '/tmp/mix.wav'
    });
    const filterIdx = ffArgs.indexOf('-filter_complex');
    assert.ok(filterIdx >= 0);
    const filterStr = ffArgs[filterIdx + 1];
    assert.ok(filterStr.includes('[bgm][voices]sidechaincompress'), 'Must duck bgm against voices');
    assert.ok(filterStr.includes('amix=inputs=4:duration=longest'), 'Must mix all 4 stems');
    assert.ok(filterStr.includes('loudnorm=I=-16:TP=-1.5:LRA=11'), 'Must apply EBU R128 loudnorm');
    assert.throws(() => audioMaster.buildAudioMasterFfmpegArgs({ voicesPath: '', combatSfxPath: 'c', ambientSfxPath: 'a', bgmPath: 'b', outputPath: 'm' }), /voicesPath/);

    const sliceSpec = {
      title: 'Evening Study Tea',
      version: '4.0',
      biome: 'study_room',
      sceneType: 'slice_of_life',
      fps: 24,
      totalFrames: 12,
      aiImageGeneration: false,
      waterWakePhysics: false,
      characters: [{ id: 'aoi', name: 'Aoi', species: 'scholar', sourceType: 'procedural_svg' }],
      shots: [{ id: 1, name: 'study', a: 0, b: 12, light: 'day' }],
      cues: [{ id: 'c1', speaker: 'aoi', start: 0.05, end: 0.4, voiceFile: normLocal.filePath }],
      motionCues: [{ id: 'm1', actor: 'aoi', motion: 'work', start: 0.1, end: 0.45 }]
    };

    const masterOutDir = path.join(tmpDir, 'master-out');
    const adapter = audioMaster.createSaiAudioMasterAdapter({ outDir: masterOutDir });
    const mastered = await adapter({ threadId: 't_slice', storySpec: sliceSpec });
    assert.strictEqual(mastered.masteringBackend, 'ffmpeg');
    assert.strictEqual(mastered.sampleRate, 44100);
    assert.strictEqual(mastered.channels, 2);
    assert.deepStrictEqual(mastered.generatedFallbackStems, ['voices', 'combat_sfx', 'ambient_sfx', 'bgm']);
    assert.ok(fs.existsSync(mastered.mixAudioPath));
    const mixFmt = readWavFmt(mastered.mixAudioPath);
    assert.strictEqual(mixFmt.sampleRate, 44100);
    assert.strictEqual(mixFmt.channels, 2);
    assert.strictEqual(mixFmt.bitsPerSample, 16);

    const graphOutDir = path.join(tmpDir, 'v4-graph-out');
    const audioStageAdapter = audioMaster.createSaiAudioMasterAdapter({ outDir: graphOutDir });
    let visualReceivedMixWav = false;
    const app = animeStory.buildAnimeStoryGraph({
      masterAudio: audioStageAdapter,
      renderVisual: rendererMod.createSaiVisualRenderAdapter({
        outDir: graphOutDir,
        runner: async (spec, dir) => {
          visualReceivedMixWav = fs.existsSync(path.join(dir, 'mix.wav'));
          return {
            videoPath: path.join(dir, 'episode.mp4'),
            contactFrames: rendererMod.extractContactFrames(spec),
            frameCount: spec.totalFrames,
            compute: { effectiveMode: 'cpu', backend: 'CPU', encoder: 'libx264', autoFallbackApplied: false }
          };
        }
      })
    });
    const v4Run = await app.invoke(
      { threadId: 'v4_audio_visual', storySpec: sliceSpec, soundLanguage: 'ja', translateTo: 'id' },
      { configurable: { thread_id: 'v4_audio_visual' } }
    );
    assert.strictEqual(v4Run.deliveryStatus, 'delivered_pending_human_signoff');
    assert.strictEqual(v4Run.masterAudioPath, path.join(graphOutDir, 'mix.wav'));
    assert.strictEqual(visualReceivedMixWav, true, 'sai_audio_master must write mix.wav before sai_visual_render');

    const withExternalAudioAssets = await adapter({
      threadId: 't_ext_assets',
      storySpec: sliceSpec,
      audioAssets: [{ role: 'bgm', title: 'Custom BGM', assetUrl: normRemote.filePath, assetKind: 'audio' }]
    });
    assert.strictEqual(withExternalAudioAssets.stemPaths.bgm, path.resolve(normRemote.filePath));
    assert.strictEqual(withExternalAudioAssets.generatedFallbackStems.includes('bgm'), false);

    const emptyStems = arenaAudio.renderStems({
      title: 'Empty',
      version: '4.0',
      biome: 'arena_combat',
      fps: 24,
      totalFrames: 12,
      width: 128,
      height: 72,
      aiImageGeneration: false,
      layout: { bannerLeft: '', bannerRight: '', floorTint: '#111111', crowdSeed: 1, audienceRows: 1, audiencePerRow: 1 },
      fighters: [],
      shots: [],
      beats: [],
      cues: []
    });
    assert.ok(emptyStems.bgm.length > 0);

    await assert.rejects(() => adapter({ threadId: 'missing_spec' }), /storySpec/);
    await assert.rejects(
      () => audioMaster.createSaiAudioMasterAdapter({ outDir: tmpDir, stems: { bgm: path.join(tmpDir, 'nope.wav') } })({ storySpec: sliceSpec }),
      /does not exist/
    );
    await assert.rejects(
      () => audioMaster.masterAudioStems({
        voicesPath: normLocal.filePath,
        combatSfxPath: normLocal.filePath,
        ambientSfxPath: normLocal.filePath,
        bgmPath: normLocal.filePath,
        outputPath: path.join(tmpDir, 'bad-bin.wav'),
        ffmpegBin: 'nonexistent-ffmpeg-binary-check'
      }),
      /ENOENT|spawn/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('test_yamanaka_asset_cache_and_audio.js PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
