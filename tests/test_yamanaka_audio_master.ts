#!/usr/bin/env node
'use strict';

/**
 * Verifies real multi-speaker speech synthesis (`edge-tts` + `piper` fallback),
 * batch LLM cue translation (`translateCues`), FFmpeg `adelay`/`amix`/`loudnorm`
 * mixing (`mix.wav` + `dub_<lang>.wav`), AnimeStorySpec audio schema validation, and
 * strict/error paths.
 */

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { spawnSync } = require('node:child_process');
const { writeFakeCli } = require('./helpers/fake_cli.ts');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const { compilePromptToStorySpec, validateAnimeStorySpec } = require(
  path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story')
);
const audioMaster = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'audio_master'));
const stemMaster = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'stem_audio_master'));
const cinematicAudio = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'cinematic_audio_synth'));
const mp3pmFetcher = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'mp3pm_audio_fetcher'));
const arenaAudio = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'arena_combat', 'audio'));
const studioCtrlMod = require(path.join(ROOT, 'packages', 'adapters', 'dist', 'http', 'web', 'controllers', 'yamanaka_studio_controller'));

function makeToneWavBuffer(freqHz = 330, durationSec = 0.25): Buffer {
  const sampleRate = 44100;
  const frames = Math.max(1, Math.round(sampleRate * durationSec));
  const buf = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i += 1) {
    const val = Math.sin((Math.PI * 2 * freqHz * i) / sampleRate) * 0.35;
    buf[i * 2] = val;
    buf[i * 2 + 1] = val;
  }
  return arenaAudio.toWav(buf);
}

function assertValidStereoPcmWav(filePath: string): void {
  const raw = fs.readFileSync(filePath);
  assert.ok(raw.length > 44, `Expected non-empty WAV at ${filePath}`);
  assert.strictEqual(raw.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.strictEqual(raw.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.strictEqual(raw.readUInt16LE(20), 1);
  assert.strictEqual(raw.readUInt16LE(22), 2);
  assert.strictEqual(raw.readUInt32LE(24), 44100);
}

function createFakeTtsClis(binDir: string, logFile: string): { edgeBin: string; piperBin: string; fakeWavBytes: Buffer } {
  const wavFixturePath = path.join(path.dirname(binDir), 'fixture_voice.wav');
  const fakeWavBytes = makeToneWavBuffer(440, 0.22);
  fs.writeFileSync(wavFixturePath, fakeWavBytes);

  const edgeBin = writeFakeCli(binDir, 'edge-tts', {
    nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: 'edge-tts', args }) + '\\n');
if (process.env.MOCK_EDGE_FAIL === '1') {
  process.stderr.write('Simulated edge-tts network error\\n');
  process.exit(1);
}
const outIdx = args.indexOf('--write-media');
if (outIdx === -1 || !args[outIdx + 1]) process.exit(2);
fs.copyFileSync(${JSON.stringify(wavFixturePath)}, args[outIdx + 1]);
`
  });

  const piperBin = writeFakeCli(binDir, 'piper', {
    nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
let stdinText = '';
process.stdin.on('data', (d) => { stdinText += d.toString('utf8'); });
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: 'piper', args, stdinText: stdinText.trim() }) + '\\n');
  if (process.env.MOCK_PIPER_FAIL === '1') {
    process.stderr.write('Simulated piper failure\\n');
    process.exit(1);
  }
  const fIdx = args.indexOf('-f');
  if (fIdx === -1 || !args[fIdx + 1]) process.exit(2);
  fs.copyFileSync(${JSON.stringify(wavFixturePath)}, args[fIdx + 1]);
});
`
  });

  return { edgeBin, piperBin, fakeWavBytes };
}

async function main(): Promise<void> {
  console.log('Running test_yamanaka_audio_master...');
  const qaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-yamanaka-audio-'));
  const binDir = path.join(qaRoot, 'bin');
  const outDir = path.join(qaRoot, 'job_out');
  const callLog = path.join(qaRoot, 'tts_calls.jsonl');
  const prevOffline = process.env.KONOHA_OFFLINE;

  try {
    // Schema & prompt compiler validation for selectable audio fields
    const compiled = compilePromptToStorySpec('Two siblings walk by a river at dawn for 8 seconds', {
      durationSeconds: 8,
      shotCount: 4,
      fps: 24,
      audioLanguage: 'en',
      dubLanguage: 'id',
      audioEngine: 'edge-tts',
      voiceMap: { sibling_a: 'en-US-AriaNeural', sibling_b: 'en-US-GuyNeural' }
    });
    assert.ok(compiled.cues.length >= 2, '8s 4-shot prompt must produce at least 2 dialogue cues');
    assert.strictEqual(compiled.audioLanguage, 'en');
    assert.strictEqual(compiled.dubLanguage, 'id');
    assert.strictEqual(compiled.audioEngine, 'edge-tts');
    assert.deepStrictEqual(compiled.voiceMap, { sibling_a: 'en-US-AriaNeural', sibling_b: 'en-US-GuyNeural' });
    assert.strictEqual(validateAnimeStorySpec(compiled).ok, true);
    assert.strictEqual(validateAnimeStorySpec({ ...compiled, audioLanguage: 'zz' as any }).ok, false);
    assert.strictEqual(validateAnimeStorySpec({ ...compiled, dubLanguage: 'fr' as any }).ok, false);
    assert.strictEqual(validateAnimeStorySpec({ ...compiled, audioEngine: 'unknown' as any }).ok, false);
    assert.strictEqual(validateAnimeStorySpec({ ...compiled, voiceMap: { s1: 'bad\nvoice' } }).ok, false);

    // Voice map resolution and batch LLM translation (plus strict error path)
    assert.strictEqual(
      audioMaster.resolveCueVoice({ speaker: 'hero', speakerName: 'Hero' }, 'ja', 'edge-tts', { hero: 'ja-JP-KeitaNeural' }, 0),
      'ja-JP-KeitaNeural'
    );
    assert.strictEqual(
      audioMaster.resolveCueVoice({ speaker: 'hero', speakerName: 'Hero' }, 'id', 'piper', undefined, 0),
      'piper-id-news'
    );

    const noopTr = await audioMaster.translateCues(compiled.cues, 'en', 'en', { strict: true });
    assert.strictEqual(noopTr.translated, false);

    const translatedRes = await audioMaster.translateCues(compiled.cues.slice(0, 2), 'en', 'id', {
      targetResolver: () => [{ kind: 'custom', target_url: 'http://127.0.0.1:9/v1', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-tr' }],
      chatSender: async () => {
        const translations: Record<string, string> = {};
        for (const c of compiled.cues.slice(0, 2)) {
          translations[c.id] = `Dialog ID: ${c.id}`;
        }
        return { text: JSON.stringify({ translations }), content: '', reasoning: '', model_used: 'mock-tr', usage: null, raw: null };
      }
    });
    assert.strictEqual(translatedRes.translated, true);
    assert.strictEqual(translatedRes.cues[0].text, `Dialog ID: ${compiled.cues[0].id}`);

    await assert.rejects(
      () => audioMaster.translateCues(compiled.cues.slice(0, 1), 'en', 'id', { strict: true, targetResolver: () => [] }),
      /No LLM chat target configured/
    );

    // Edge-TTS, Piper fallback, offline bypass, and strict failures via fake_cli
    const { edgeBin, piperBin } = createFakeTtsClis(binDir, callLog);
    const clipsDir = path.join(outDir, 'clips');
    const c1 = compiled.cues[0];

    delete process.env.KONOHA_OFFLINE;
    const edgeRes = await audioMaster.synthesizeCueAudio(c1, {
      language: 'id',
      engine: 'edge-tts',
      voiceMap: { [c1.speaker]: 'id-ID-ArdiNeural' },
      outDir: clipsDir,
      edgeTtsBin: edgeBin,
      piperBin,
      strict: true
    });
    assert.strictEqual(edgeRes.engineUsed, 'edge-tts');
    assert.strictEqual(edgeRes.voice, 'id-ID-ArdiNeural');
    assertValidStereoPcmWav(edgeRes.wavPath);

    // Edge-TTS failure -> falls back to Piper cleanly
    process.env.MOCK_EDGE_FAIL = '1';
    try {
      const piperFallback = await audioMaster.synthesizeCueAudio(c1, {
        language: 'ja',
        engine: 'edge-tts',
        outDir: clipsDir,
        edgeTtsBin: edgeBin,
        piperBin,
        strict: true
      });
      assert.strictEqual(piperFallback.engineUsed, 'piper');
      assertValidStereoPcmWav(piperFallback.wavPath);
    } finally {
      delete process.env.MOCK_EDGE_FAIL;
    }

    // Offline mode forces Piper directly without invoking edge-tts
    const countBeforeOffline = fs.readFileSync(callLog, 'utf8').trim().split(/\r?\n/).length;
    process.env.KONOHA_OFFLINE = '1';
    const offlinePiper = await audioMaster.synthesizeCueAudio(c1, {
      language: 'en',
      engine: 'edge-tts',
      outDir: clipsDir,
      edgeTtsBin: edgeBin,
      piperBin,
      strict: true
    });
    assert.strictEqual(offlinePiper.engineUsed, 'piper');
    const offlineCalls = fs.readFileSync(callLog, 'utf8').trim().split(/\r?\n/).slice(countBeforeOffline).map((l: string) => JSON.parse(l));
    assert.strictEqual(offlineCalls.some((c: { bin: string }) => c.bin === 'edge-tts'), false);

    // Both TTS engines failing with strict:true raises explicit error
    process.env.MOCK_EDGE_FAIL = '1';
    process.env.MOCK_PIPER_FAIL = '1';
    await assert.rejects(
      () => audioMaster.synthesizeCueAudio(c1, {
        language: 'en',
        engine: 'edge-tts',
        outDir: clipsDir,
        edgeTtsBin: edgeBin,
        piperBin,
        offline: false,
        strict: true
      }),
      /TTS synthesis failed/
    );
    delete process.env.MOCK_EDGE_FAIL;
    delete process.env.MOCK_PIPER_FAIL;
    delete process.env.KONOHA_OFFLINE;

    // End-to-end masterEpisodeAudio with real ffmpeg mix.wav and dub_id.wav
    const synthEvents: Array<{ cueId: string; language: string; engine: string }> = [];
    const dubEvents: Array<{ dubLanguage: string; dubPath: string }> = [];
    const miniSpec = {
      ...compiled,
      fps: 24,
      totalFrames: 96,
      shots: [{ id: 1, name: 'open', a: 0, b: 96, light: 'day' }],
      cues: [
        { id: 'c1', speaker: compiled.characters[0].id, speakerName: compiled.characters[0].name, start: 0.2, end: 1.5, text: 'Good morning by the river.' },
        { id: 'c2', speaker: compiled.characters[compiled.characters.length - 1].id, start: 1.8, end: 3.4, text: 'Let us cross the bridge together.' }
      ],
      motionCues: []
    };

    const masterRes = await audioMaster.masterEpisodeAudio(miniSpec, outDir, {
      audioLanguage: 'en',
      dubLanguage: 'id',
      audioEngine: 'edge-tts',
      edgeTtsBin: edgeBin,
      piperBin,
      targetResolver: () => [{ kind: 'custom', target_url: 'http://127.0.0.1:9/v1', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-tr' }],
      chatSender: async () => ({
        text: JSON.stringify({ translations: { c1: 'Selamat pagi di tepi sungai.', c2: 'Ayo kita seberangi jembatan bersama.' } }),
        content: '', reasoning: '', model_used: 'mock-tr', usage: null, raw: null
      }),
      onCueSynthesized: (ev: { cueId: string; language: string; engine: string }) => synthEvents.push(ev),
      onDubReady: (ev: { dubLanguage: string; dubPath: string }) => dubEvents.push(ev)
    });

    assert.strictEqual(masterRes.masterAudioPath, path.join(outDir, 'mix.wav'));
    assert.strictEqual(masterRes.dubAudioPath, path.join(outDir, 'dub_id.wav'));
    assertValidStereoPcmWav(masterRes.masterAudioPath);
    assertValidStereoPcmWav(masterRes.dubAudioPath);
    assert.strictEqual(synthEvents.length, 4);
    assert.strictEqual(dubEvents.length, 1);

    // buildMasterMix fails loudly when ffmpeg exits non-zero
    await assert.rejects(
      () => audioMaster.buildMasterMix([{ cue: miniSpec.cues[0], wavPath: masterRes.cueAudioPaths[0] }], {
        outDir,
        outputFileName: 'bad_mix.wav',
        totalDurationSeconds: 2,
        ffmpegRunner: async () => { throw new Error('Simulated ffmpeg failure'); }
      }),
      /Simulated ffmpeg failure/
    );

    // mp3.pm search HTML parser, candidate failover on 404, disk cache, and SSRF URL checks
    assert.strictEqual(mp3pmFetcher.isSafeMp3PmUrl('https://cs1.mp3.pm/listen/123/river.mp3'), true);
    assert.strictEqual(mp3pmFetcher.isSafeMp3PmUrl('https://evil.example.com/payload.mp3'), false);
    const sfxSampleWav = makeToneWavBuffer(680, 0.35);
    const mp3Server = http.createServer((req: import('http').IncomingMessage, res: import('http').ServerResponse) => {
      const reqUrl = String(req.url || '/');
      if (reqUrl.startsWith('/s/f/')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        const origin = `http://127.0.0.1:${(mp3Server.address() as import('net').AddressInfo).port}`;
        res.end(`<ul class="mp3list">
          <li class="cplayer-sound-item" data-sound-id="111" data-sound-url="${origin}/cdn/missing.mp3"><i class="cplayer-data-sound-author">Bad Pop Remix</i><b class="cplayer-data-sound-title">Missing Remix</b><em class="cplayer-data-sound-time">03:10</em></li>
          <li class="cplayer-sound-item" data-sound-id="222" data-sound-url="${origin}/cdn/river_splash.wav"><i class="cplayer-data-sound-author">Nature Foley SFX</i><b class="cplayer-data-sound-title">River Water Splash SFX</b><em class="cplayer-data-sound-time">00:12</em></li>
        </ul>`);
        return;
      }
      if (reqUrl === '/cdn/river_splash.wav') {
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        res.end(sfxSampleWav);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    await new Promise<void>((r) => mp3Server.listen(0, '127.0.0.1', () => r()));
    const mp3Port = (mp3Server.address() as import('net').AddressInfo).port;
    const mp3CacheDir = path.join(qaRoot, 'mp3pm-cache');
    try {
      const fetched = await mp3pmFetcher.fetchAndCacheMp3PmAudio({
        query: 'water splash',
        role: 'sfx',
        baseUrl: `http://127.0.0.1:${mp3Port}`,
        cacheDir: mp3CacheDir
      });
      assert.ok(fetched && fs.existsSync(fetched.wavPath), 'mp3.pm fetcher must cache normalized WAV for matching SFX');
      assert.strictEqual(fetched.cached, false);
      assert.strictEqual(fetched.licence, mp3pmFetcher.MP3PM_LICENCE_STATUS, 'fetched stem must record its licence state');
      assert.ok(fetched.attribution.includes(fetched.title), 'fetched stem must record attribution');
      const cachedSecond = await mp3pmFetcher.fetchAndCacheMp3PmAudio({
        query: 'water splash',
        role: 'sfx',
        baseUrl: `http://127.0.0.1:${mp3Port}`,
        cacheDir: mp3CacheDir
      });
      assert.ok(cachedSecond && cachedSecond.cached === true, 'Second lookup must hit disk cache');
      assert.strictEqual(cachedSecond.licence, mp3pmFetcher.MP3PM_LICENCE_STATUS, 'cached stem must keep its licence state');
      const offlineRes = await mp3pmFetcher.fetchAndCacheMp3PmAudio({
        query: 'uncached breeze',
        role: 'sfx',
        offline: true,
        cacheDir: mp3CacheDir
      });
      assert.strictEqual(offlineRes, null, 'Offline mp3.pm query must return null cleanly');

      // Per-stem licence/attribution sidecar: the audit trail for the accepted mp3.pm risk.
      const audioLoc = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'audio_localization'));
      const attrDir = path.join(qaRoot, 'mp3pm-attribution');
      fs.mkdirSync(attrDir, { recursive: true });
      const attrPath = audioLoc.writeMp3PmAttribution(attrDir, [fetched]);
      const attr = JSON.parse(fs.readFileSync(attrPath, 'utf8'));
      assert.strictEqual(attr.stems.length, 1, 'sidecar must record one entry per stem');
      assert.strictEqual(attr.stems[0].licence, mp3pmFetcher.MP3PM_LICENCE_STATUS, 'sidecar must record the licence state');
      assert.strictEqual(attr.stems[0].sound_id, fetched.soundId, 'sidecar must record the stem id');
      assert.ok(attr.stems[0].attribution.includes(fetched.artist), 'sidecar must record attribution');
    } finally {
      mp3Server.closeAllConnections?.();
      await new Promise<void>((r) => mp3Server.close(() => r()));
    }

    // Cinematic BGM + realistic river/walking Foley stem synthesis & stem_audio_master
    const duckSpec = compilePromptToStorySpec('Little duck and her mom go to home throught the river at afternoon', {
      durationSeconds: 6,
      shotCount: 3,
      fps: 24,
      audioLanguage: 'ja',
      dubLanguage: 'id'
    });
    const cinBgm = cinematicAudio.renderCinematicBgmStem({ durationSeconds: 6, biome: duckSpec.biome, sceneType: duckSpec.sceneType, prompt: duckSpec.prompt });
    const cinFoley = cinematicAudio.renderSceneFoleyStem({ durationSeconds: 6, fps: 24, biome: duckSpec.biome, sceneType: duckSpec.sceneType, prompt: duckSpec.prompt, shots: duckSpec.shots, motionCues: duckSpec.motionCues });
    assert.strictEqual(arenaAudio.measureStem(cinBgm, 'bgm').nonSilent, true, 'Cinematic BGM must be non-silent');
    assert.strictEqual(arenaAudio.measureStem(cinFoley, 'ambient_sfx').nonSilent, true, 'Scene Foley (river + walking) must be non-silent');
    const stemDir = path.join(qaRoot, 'stem-duck');
    const stemMastered = await stemMaster.createSaiAudioMasterAdapter({ outDir: stemDir })({ threadId: 'duck_stems', storySpec: duckSpec });
    assertValidStereoPcmWav(stemMastered.mixAudioPath);

    // End-to-end Japanese voice (gtts fallback when edge-tts fails) + Indonesian subtitles + real FFmpeg AAC MP4 mux
    const gttsArgsLog = path.join(qaRoot, 'gtts_args.jsonl');
    const gttsFakeBin = writeFakeCli(binDir, 'gtts-cli', {
      nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
const langIdx = args.indexOf('-l');
const outIdx = args.indexOf('--output');
fs.appendFileSync(${JSON.stringify(gttsArgsLog)}, JSON.stringify({ text: args[0], lang: args[langIdx + 1] }) + '\\n');
fs.copyFileSync(${JSON.stringify(masterRes.cueAudioPaths[0])}, args[outIdx + 1]);`
    });
    process.env.MOCK_EDGE_FAIL = '1';
    const prevPiperBin = process.env.KONOHA_PIPER_BIN;
    process.env.KONOHA_PIPER_BIN = path.join(binDir, 'missing-piper');
    const capturedRender: {
      spec: { cues?: Array<{ subtitle?: string }>; totalFrames?: number } | null;
      audioPath: string | null;
    } = { spec: null, audioPath: null };
    try {
      const duckCtrl = studioCtrlMod.createYamanakaStudioController({
        ffmpegProbe: () => true,
        audioDeps: {
          offline: false,
          edgeTtsBin: edgeBin,
          gttsBin: gttsFakeBin,
          targetResolver: () => [{ kind: 'custom', target_url: 'http://127.0.0.1:9/v1', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-tr' }],
          chatSender: async (_t: unknown, args: { system?: string; userText?: string }) => {
            const m = String(args?.userText || '').match(/\[[\s\S]*\]/);
            const cuesIn = m ? JSON.parse(m[0]) as Array<{ id: string }> : [];
            const isJa = /Japanese/i.test(String(args?.system || '') + String(args?.userText || ''));
            const translations: Record<string, string> = {};
            for (const c of cuesIn) {
              translations[c.id] = isJa ? `お母さん、川を通ってお家へ帰ろう (${c.id})` : `Ibu, ayo kita pulang melewati sungai (${c.id})`;
            }
            return { text: JSON.stringify({ translations }), content: '', reasoning: '', model_used: 'mock-tr', usage: null, raw: null };
          }
        },
        renderRunner: async (spec: any, jobOutDir: string, opts: { audioPath?: string | null }) => {
          capturedRender.spec = spec;
          capturedRender.audioPath = opts.audioPath || null;
          const outMp4 = path.join(jobOutDir, 'episode.mp4');
          const mux = spawnSync('ffmpeg', [
            '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=orange:s=320x180:d=2:r=24',
            '-i', String(opts.audioPath), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-shortest', outMp4
          ], { encoding: 'utf8' });
          assert.strictEqual(mux.status, 0, `ffmpeg mux failed: ${mux.stderr}`);
          return { videoPath: outMp4, frameCount: spec.totalFrames, contactFrames: [0], compute: { effectiveMode: 'cpu', backend: 'CPU', encoder: 'libx264', autoFallbackApplied: false } };
        }
      });

      const srv = http.createServer((req: import('http').IncomingMessage, res: import('http').ServerResponse) => {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        duckCtrl.handleYamanakaStudioRoutes(req, res, {}, u, u.pathname, (req.method || 'GET').toUpperCase());
      });
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
      const ctrlPort = (srv.address() as import('net').AddressInfo).port;
      try {
        const genResp = await fetch(`http://127.0.0.1:${ctrlPort}/api/v1/yamanaka/anime/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: 'Little duck and her mom go to home throught the river at afternoon',
            audioLanguage: 'ja',
            translateAudio: 'id',
            use_llm: false,
            durationSeconds: 4,
            shotCount: 2,
            width: 320,
            height: 180
          })
        });
        const genJson = await genResp.json() as { job_id: string; stream_url: string };
        assert.strictEqual(genResp.status, 202);
        const sseRes = await fetch(`http://127.0.0.1:${ctrlPort}${genJson.stream_url}`);
        const sseText = await sseRes.text();
        assert.ok(sseText.includes('"event":"job_completed"'), `Expected job_completed in SSE: ${sseText.slice(0, 400)}`);

        const gttsCalls = fs.readFileSync(gttsArgsLog, 'utf8').trim().split(/\r?\n/).map((l: string) => JSON.parse(l) as { text: string; lang: string });
        assert.ok(gttsCalls.some((c) => c.lang === 'ja' && /[\u3040-\u30ff\u4e00-\u9faf]/.test(c.text)), 'Japanese TTS must receive localized Japanese text');
        assert.ok(gttsCalls.some((c) => c.lang === 'id' && /pulang melewati sungai/i.test(c.text)), 'Indonesian dub TTS must receive Indonesian text');
        assert.ok(capturedRender.spec && Array.isArray(capturedRender.spec.cues), 'renderRunner must receive translated subtitle cues');
        assert.ok(String(capturedRender.spec.cues[0]?.subtitle || '').includes('Ibu, ayo kita pulang melewati sungai'), `Rendered video cues must carry Indonesian subtitles, got: ${JSON.stringify(capturedRender.spec.cues[0])}`);
        assert.ok(capturedRender.audioPath && fs.existsSync(capturedRender.audioPath), 'renderRunner must receive mastered mix.wav');

        const probe = spawnSync('ffprobe', [
          '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,channels,sample_rate', '-of', 'json',
          path.join(path.dirname(String(capturedRender.audioPath)), 'episode.mp4')
        ], { encoding: 'utf8' });
        const probeJson = JSON.parse(probe.stdout) as { streams: Array<{ codec_type: string; codec_name: string; channels?: number }> };
        assert.ok(probeJson.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac' && s.channels === 2), 'Output MP4 must contain stereo AAC audio stream');
      } finally {
        srv.closeAllConnections?.();
        await new Promise<void>((r) => srv.close(() => r()));
      }
    } finally {
      delete process.env.MOCK_EDGE_FAIL;
      if (prevPiperBin === undefined) delete process.env.KONOHA_PIPER_BIN;
      else process.env.KONOHA_PIPER_BIN = prevPiperBin;
    }

    console.log('\n✔ test_yamanaka_audio_master PASSED\n');
  } finally {
    if (prevOffline === undefined) delete process.env.KONOHA_OFFLINE;
    else process.env.KONOHA_OFFLINE = prevOffline;
    tryRmSyncWithRetry(qaRoot, {
      recursive: true,
      force: true,
      maxRetries: 10,
      ignoreRetryablePlatforms: ['win32'],
      label: 'test_yamanaka_audio_master'
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
