'use strict';

/**
 * LangGraph anime audio/render workflow bridge and HTTP byte-range streaming helpers
 * extracted from yamanaka_studio_helpers.ts to keep every adapter module compact.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import { swallow } from '@konoha/kernel';
import common = require('./common');
import { requireHostModule } from '../../../host_bridges.js';
import type {
  AnimeJobRecord,
  AnyRec,
  AnimeStorySpec
} from './yamanaka_studio_helpers';

const { sendJson, sendSafeError } = common;

const threlteRenderer = requireHostModule<any>('mcp/three_asset/threlte_video_renderer');
const storageManager = requireHostModule<any>('mcp/three_asset/storage_manager');
const animeStoryGraph = requireHostModule<any>('workflow/yamanaka/anime_story/graph');
const audioMaster = requireHostModule<any>('workflow/yamanaka/anime_story/audio_master');

const { isFfmpegAvailable } = threlteRenderer;
const { getOutputRoot } = storageManager;

const VALID_SOUND_LANGUAGES = new Set(['ja', 'en', 'id']);
const VALID_SUBTITLE_LANGUAGES = new Set(['id', 'en', 'ja', 'none']);

export interface AnimeRenderRunnerResult {
  videoPath?: string;
  frameCount?: number;
  contactFrames?: unknown[];
  compute?: { effectiveMode?: string; backend?: string; encoder?: string; autoFallbackApplied?: boolean };
}

export interface StudioAudioMasterDeps {
  offline?: boolean;
  ffmpegAvailable?: boolean;
  edgeTtsBin?: string;
  piperBin?: string;
  piperModelPath?: string;
  gttsBin?: string;
  useMp3Pm?: boolean;
  cacheDir?: string;
  ffmpegBin?: string;
  targetResolver?: (...args: unknown[]) => unknown[];
  chatSender?: (...args: unknown[]) => Promise<unknown>;
  ffmpegRunner?: (args: readonly string[]) => Promise<void>;
}

/** Verify candidate audioMixPath remains strictly contained inside baseDir (default anime-studio root). */
export function resolveContainedAnimeAudioPath(rawPath: unknown, baseDir?: string): string | null {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) return null;
  const root = path.resolve(baseDir || path.join(getOutputRoot(), 'anime-studio'));
  const cleaned = rawPath.trim();
  const absCandidate = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(root, cleaned);
  if (!absCandidate.startsWith(root + path.sep)) return null;
  return absCandidate;
}

/** Execute the production Yamanaka anime story LangGraph workflow for HTTP/SSE anime jobs. */
export async function runAnimeStoryWorkflow(ctx: {
  job: AnimeJobRecord;
  jobDir: string;
  spec: AnimeStorySpec;
  audioDeps?: StudioAudioMasterDeps;
  renderRunner: (
    spec: AnimeStorySpec,
    outDir: string,
    opts: {
      computeMode: string;
      width: number;
      height: number;
      audioPath?: string | null;
      onProgress: (prog: { percent: number; phase?: string; frameIndex?: number; totalFrames?: number }) => void;
    }
  ) => Promise<AnimeRenderRunnerResult>;
  onEmitEvent: (eventData: AnyRec, closeAfter?: boolean) => void;
}): Promise<{ result: AnimeRenderRunnerResult; deliveryStatus: string; stages: string[] }> {
  const captured: { renderResult: AnimeRenderRunnerResult | null } = { renderResult: null };
  const stages: string[] = [];

  const app = animeStoryGraph.buildAnimeStoryGraph({
    checkpointDir: path.join(ctx.jobDir, 'graph_checkpoints'),
    discoverAssets: async () => ({}),
    masterAudio: async (st: AnyRec) => {
      const activeSpec = (st.storySpec as AnimeStorySpec) || ctx.spec;
      const providedMix = resolveContainedAnimeAudioPath(activeSpec.audioMixPath, ctx.jobDir);
      if (providedMix && fs.existsSync(providedMix)) {
        const mixUrl = `/api/v1/yamanaka/anime/${ctx.job.job_id}/audio?track=mix`;
        ctx.job.audio_url = mixUrl;
        ctx.job.mix_url = mixUrl;
        ctx.onEmitEvent({
          event: 'audio_mix_ready',
          job_id: ctx.job.job_id,
          mix_url: mixUrl,
          audio_url: mixUrl,
          mixPath: providedMix,
          timestamp: new Date().toISOString()
        });
        return { masterAudioPath: providedMix };
      }

      const audioDeps = ctx.audioDeps || {};
      const ffmpegReady = audioDeps.ffmpegAvailable ?? Boolean(isFfmpegAvailable());
      const autoOffline = audioDeps.offline ?? (
        process.env.NODE_ENV === 'test' &&
        !audioDeps.edgeTtsBin &&
        !audioDeps.piperBin &&
        !process.env.KONOHA_EDGE_TTS_BIN &&
        !process.env.KONOHA_PIPER_BIN
      );
      const audioRes = await audioMaster.masterEpisodeAudio(activeSpec, ctx.jobDir, {
        soundLanguage: st.soundLanguage as string | undefined,
        translateTo: st.translateTo as string | undefined,
        model: typeof activeSpec.modelId === 'string' && activeSpec.modelId.trim() ? activeSpec.modelId.trim() : undefined,
        offline: autoOffline,
        allowNoFfmpegFallback: !ffmpegReady,
        edgeTtsBin: audioDeps.edgeTtsBin,
        piperBin: audioDeps.piperBin,
        piperModelPath: audioDeps.piperModelPath,
        gttsBin: audioDeps.gttsBin,
        useMp3Pm: audioDeps.useMp3Pm,
        cacheDir: audioDeps.cacheDir,
        ffmpegBin: audioDeps.ffmpegBin,
        targetResolver: audioDeps.targetResolver,
        chatSender: audioDeps.chatSender,
        ffmpegRunner: audioDeps.ffmpegRunner,
        onCueSynthesized: (ev: { cueId: string; speaker: string; language: string; engine: string }) => {
          ctx.onEmitEvent({
            event: 'audio_cue_synthesized',
            job_id: ctx.job.job_id,
            cueId: ev.cueId,
            speaker: ev.speaker,
            language: ev.language,
            engine: ev.engine,
            timestamp: new Date().toISOString()
          });
        },
        onDubReady: (ev: { dubLanguage: string; dubPath: string; warning?: string }) => {
          const dubUrl = `/api/v1/yamanaka/anime/${ctx.job.job_id}/audio?track=dub`;
          ctx.job.dub_audio_url = dubUrl;
          ctx.onEmitEvent({
            event: 'audio_dub_ready',
            job_id: ctx.job.job_id,
            dubLanguage: ev.dubLanguage,
            dub_audio_url: dubUrl,
            dubPath: ev.dubPath,
            ...(ev.warning ? { warning: ev.warning } : {}),
            timestamp: new Date().toISOString()
          });
        }
      });

      const mixUrl = `/api/v1/yamanaka/anime/${ctx.job.job_id}/audio?track=mix`;
      ctx.job.audio_url = mixUrl;
      ctx.job.mix_url = mixUrl;
      ctx.job.audioLanguage = audioRes.audioLanguage;
      ctx.job.dubLanguage = audioRes.dubLanguage;
      ctx.job.audioEngine = audioRes.engineUsed;
      ctx.onEmitEvent({
        event: 'audio_mix_ready',
        job_id: ctx.job.job_id,
        mix_url: mixUrl,
        audio_url: mixUrl,
        mixPath: audioRes.mixPath,
        audioLanguage: audioRes.audioLanguage,
        ...(audioRes.subtitleLanguage ? { subtitleLanguage: audioRes.subtitleLanguage } : {}),
        engine: audioRes.engineUsed,
        cuesSynthesized: audioRes.cuesSynthesized,
        timestamp: new Date().toISOString()
      });

      const updatedSpec = Array.isArray(audioRes.subtitleCues) && audioRes.subtitleCues.length > 0
        ? {
            ...activeSpec,
            cues: audioRes.subtitleCues,
            subtitleCues: audioRes.subtitleCues,
            audioLanguage: audioRes.audioLanguage,
            dubLanguage: audioRes.dubLanguage
          }
        : undefined;

      return {
        masterAudioPath: audioRes.masterAudioPath,
        ...(updatedSpec ? { storySpec: updatedSpec } : {})
      };
    },
    renderVisual: async (st: AnyRec) => {
      const activeSpec = (st.storySpec as AnimeStorySpec) || ctx.spec;
      const masterAudio = typeof st.masterAudioPath === 'string' && st.masterAudioPath.trim()
        ? st.masterAudioPath
        : undefined;
      const rendered = await ctx.renderRunner(activeSpec, ctx.jobDir, {
        computeMode: ctx.job.computeMode,
        width: ctx.job.width,
        height: ctx.job.height,
        ...(masterAudio ? { audioPath: masterAudio } : {}),
        onProgress: (prog) => {
          ctx.job.progress = prog.percent;
          ctx.onEmitEvent({
            event: 'render_progress',
            job_id: ctx.job.job_id,
            status: 'rendering',
            phase: prog.phase,
            frameIndex: prog.frameIndex,
            totalFrames: prog.totalFrames,
            percent: prog.percent,
            computeMode: ctx.job.computeMode,
            effectiveMode: ctx.job.effectiveMode,
            backend: ctx.job.backend,
            encoder: ctx.job.encoder,
            timestamp: new Date().toISOString()
          });
        }
      });
      if (!rendered?.videoPath || !fs.existsSync(rendered.videoPath)) {
        throw new Error('Anime renderer completed without writing an output MP4 file');
      }
      captured.renderResult = rendered;
      return {
        renderedVideoPath: rendered.videoPath,
        contactFrames: Array.isArray(rendered.contactFrames) ? rendered.contactFrames : [],
        computeBackend: rendered.compute?.backend || ctx.job.backend
      };
    },
    onStage: async (stage: string, st: AnyRec) => {
      stages.push(stage);
      const isQaStage = stage === 'inojin_qa_review';
      const outputValid = Boolean(captured.renderResult?.videoPath && fs.existsSync(captured.renderResult.videoPath));
      ctx.onEmitEvent({
        event: 'graph_stage',
        job_id: ctx.job.job_id,
        stage,
        status: 'rendering',
        deliveryStatus: st.deliveryStatus,
        ...(isQaStage ? { qaPassed: outputValid } : {}),
        timestamp: new Date().toISOString()
      });
      return isQaStage ? { qaPassed: outputValid } : {};
    }
  });

  const rawSound = typeof (ctx.spec.audioLanguage ?? ctx.spec.soundLanguage) === 'string'
    ? String(ctx.spec.audioLanguage ?? ctx.spec.soundLanguage).trim().toLowerCase()
    : 'en';
  const rawSub = typeof (ctx.spec.dubLanguage ?? ctx.spec.translateTo) === 'string'
    ? String(ctx.spec.dubLanguage ?? ctx.spec.translateTo).trim().toLowerCase()
    : 'none';
  const hasSourceImages = Array.isArray(ctx.spec.sourceImages) && ctx.spec.sourceImages.length > 0;
  const finalState = await app.invoke(
    {
      threadId: ctx.job.job_id,
      prompt: ctx.job.prompt,
      storySpec: ctx.spec,
      soundLanguage: VALID_SOUND_LANGUAGES.has(rawSound) ? rawSound : 'en',
      translateTo: VALID_SUBTITLE_LANGUAGES.has(rawSub) ? rawSub : 'none',
      skipImagePrep: !hasSourceImages
    },
    { configurable: { thread_id: ctx.job.job_id } }
  );

  const finalRender = captured.renderResult;
  if (finalState?.errorClass || !finalState?.qaPassed || !finalRender?.videoPath || !fs.existsSync(finalRender.videoPath)) {
    const problems = Array.isArray(finalState?.storyValidation?.problems) ? finalState.storyValidation.problems.join('; ') : '';
    throw new Error(problems || String(finalState?.errorClass || 'Anime renderer completed without writing an output MP4 file'));
  }

  return {
    result: finalRender,
    deliveryStatus: String(finalState.deliveryStatus || 'delivered_pending_human_signoff'),
    stages
  };
}

export function parseRangeHeader(rawRange: string | undefined, fileSize: number): { start: number; end: number } | null {
  if (!rawRange) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rawRange.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffixLen = Number(match[2]);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return null;
    start = Math.max(0, fileSize - suffixLen);
    end = fileSize - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(fileSize - 1, Number(match[2])) : fileSize - 1;
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= fileSize) {
    return null;
  }
  return { start, end };
}

/** Stream a validated local media file with HTTP Range 206 support. */
export function streamMediaFile(
  req: IncomingMessage,
  res: ServerResponse,
  realFile: string,
  size: number,
  contentType: string,
  dispositionFilename: string,
  errorTag: string
): true {
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  if (rangeHeader) {
    const range = parseRangeHeader(rangeHeader, size);
    if (!range) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return true;
    }
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': range.end - range.start + 1,
      'Content-Disposition': `inline; filename="${dispositionFilename}"`
    });
    const stream = fs.createReadStream(realFile, { start: range.start, end: range.end });
    stream.on('error', (err) => { swallow(err, `${errorTag}Range`); if (!res.writableEnded) res.end(); });
    stream.pipe(res);
    return true;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Content-Length': size,
    'Content-Disposition': `inline; filename="${dispositionFilename}"`
  });
  const stream = fs.createReadStream(realFile);
  stream.on('error', (err) => { swallow(err, `${errorTag}Stream`); if (!res.writableEnded) res.end(); });
  stream.pipe(res);
  return true;
}

/** Resolve the audio WAV file on disk for the requested Yamanaka track (`mix` or `dub`). */
export function resolveAudioFileForTrack(jobDir: string, job: AnimeJobRecord, track: string): { path: string; name: string } | null {
  if (track === 'dub') {
    const lang = typeof job.dubLanguage === 'string' && /^(?:en|id|ja)$/.test(job.dubLanguage)
      ? job.dubLanguage
      : null;
    if (lang) {
      return { path: path.resolve(jobDir, `dub_${lang}.wav`), name: `dub_${lang}.wav` };
    }
    const found = fs.readdirSync(jobDir).find((f) => /^dub_(?:en|id|ja)\.wav$/.test(f));
    return found ? { path: path.resolve(jobDir, found), name: found } : null;
  }
  return { path: path.resolve(jobDir, 'mix.wav'), name: 'mix.wav' };
}

/** Validate realpath containment inside `jobDir` and stream a generated audio/video artifact. */
export function serveValidatedJobMedia(opts: {
  req: IncomingMessage;
  res: ServerResponse;
  jobDir: string;
  candidatePath: string | null;
  ready: boolean;
  contentType: string;
  dispositionFilename: string;
  missingError: string;
  invalidPathError: string;
  emptyError: string;
  errorTag: string;
}): true {
  const { req, res, jobDir, candidatePath, ready } = opts;
  if (!ready || !candidatePath || !candidatePath.startsWith(jobDir + path.sep) || !fs.existsSync(candidatePath)) {
    return sendJson(res, 404, { success: false, error: opts.missingError });
  }
  try {
    const realDir = fs.realpathSync(jobDir);
    const realFile = fs.realpathSync(candidatePath);
    if (!realFile.startsWith(realDir + path.sep)) {
      return sendJson(res, 404, { success: false, error: opts.invalidPathError });
    }
    const stat = fs.statSync(realFile);
    if (!stat.isFile() || stat.size <= 0) {
      return sendJson(res, 404, { success: false, error: opts.emptyError });
    }
    return streamMediaFile(req, res, realFile, stat.size, opts.contentType, opts.dispositionFilename, opts.errorTag);
  } catch (err) {
    return sendSafeError(res, err, opts.errorTag, { success: false });
  }
}

/** Load Yamanaka preset definitions via the host bridge. */
export function loadYamanakaPresetsModule(): {
  listYamanakaPresets: () => unknown[];
  resolveYamanakaPreset: (presetId: unknown, overrides?: Record<string, unknown>) => Record<string, any>;
} {
  return requireHostModule('workflow/yamanaka/presets');
}

/** Resolve and validate optional `preset`/`mode` overrides onto a studio request body. */
export function resolvePresetRequestBody(body: AnyRec): {
  ok: true;
  presetResolved: Record<string, any> | null;
  enrichedBody: AnyRec;
} | {
  ok: false;
  error: string;
} {
  const rawPresetStr = typeof body.preset === 'string' ? body.preset.trim().toLowerCase() : '';
  const isAutoPreset = /^(?:auto|prompt|prompt[-_\s]*driven|default)$/i.test(rawPresetStr);
  const effectivePresetArg = isAutoPreset ? undefined : body.preset;
  if (effectivePresetArg === undefined && body.mode === undefined) {
    return {
      ok: true,
      presetResolved: null,
      enrichedBody: isAutoPreset ? { ...body, preset: undefined } : body
    };
  }
  try {
    const presetResolved = loadYamanakaPresetsModule().resolveYamanakaPreset(effectivePresetArg, {
      mode: body.mode,
      compute: body.computeMode ?? body.compute_mode
    });
    const enrichedBody: AnyRec = {
      ...body,
      preset: effectivePresetArg,
      fps: body.fps ?? presetResolved.fps,
      durationSeconds: body.durationSeconds ?? presetResolved.duration_sec
    };
    return { ok: true, presetResolved, enrichedBody };
  } catch (presetErr) {
    return { ok: false, error: presetErr instanceof Error ? presetErr.message : String(presetErr) };
  }
}
