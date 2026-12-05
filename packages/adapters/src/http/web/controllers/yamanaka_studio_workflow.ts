'use strict';

/**
 * LangGraph v4 audio/render workflow bridge and HTTP byte-range streaming helpers
 * extracted from yamanaka_studio_helpers.ts to keep every adapter module compact.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import { swallow } from '@konoha/kernel';
import { requireHostModule } from '../../../host_bridges.js';
import type {
  AnimeJobRecord,
  AnyRec,
  StorySpecV4
} from './yamanaka_studio_helpers';

const threlteRenderer = requireHostModule<any>('mcp/three_asset/threlte_video_renderer');
const storageManager = requireHostModule<any>('mcp/three_asset/storage_manager');
const videoV4Graph = requireHostModule<any>('workflow/yamanaka/video_v4/graph');
const audioMaster = requireHostModule<any>('workflow/yamanaka/video_v4/audio_master');

const { isFfmpegAvailable } = threlteRenderer;
const { getOutputRoot } = storageManager;

const VALID_V4_SOUND = new Set(['ja', 'en', 'id']);
const VALID_V4_SUBTITLE = new Set(['id', 'en', 'ja', 'none']);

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

/** Execute the production Yamanaka v4 LangGraph workflow for HTTP/SSE anime jobs. */
export async function runAnimeV4Workflow(ctx: {
  job: AnimeJobRecord;
  jobDir: string;
  spec: StorySpecV4;
  audioDeps?: StudioAudioMasterDeps;
  renderRunner: (
    spec: StorySpecV4,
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

  const app = videoV4Graph.buildYamanakaVideoV4Graph({
    checkpointDir: path.join(ctx.jobDir, 'graph_checkpoints'),
    discoverAssets: async () => ({}),
    masterAudio: async (st: AnyRec) => {
      const activeSpec = (st.storySpec as StorySpecV4) || ctx.spec;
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
        offline: autoOffline,
        allowNoFfmpegFallback: !ffmpegReady,
        edgeTtsBin: audioDeps.edgeTtsBin,
        piperBin: audioDeps.piperBin,
        piperModelPath: audioDeps.piperModelPath,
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
        engine: audioRes.engineUsed,
        cuesSynthesized: audioRes.cuesSynthesized,
        timestamp: new Date().toISOString()
      });

      return { masterAudioPath: audioRes.masterAudioPath };
    },
    renderVisual: async (st: AnyRec) => {
      const activeSpec = (st.storySpec as StorySpecV4) || ctx.spec;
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
      soundLanguage: VALID_V4_SOUND.has(rawSound) ? rawSound : 'en',
      translateTo: VALID_V4_SUBTITLE.has(rawSub) ? rawSub : 'none',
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
