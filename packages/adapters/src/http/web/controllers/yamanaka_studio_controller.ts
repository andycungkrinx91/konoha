'use strict';

/**
 * Yamanaka Studio HTTP & SSE Controller (/api/v1/yamanaka/*).
 * Provides hardware capability inspection, deterministic StorySpecV4 storyboard
 * generation, async Threlte 2D anime rendering jobs, live SSE progress streams,
 * and path-confined MP4 video delivery.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import common = require('./common');
import { swallow } from '@konoha/kernel';
import { requireHostModule } from '../../../host_bridges.js';

const computeSelector = requireHostModule<any>('mcp/three_asset/compute_selector');
const threlteRenderer = requireHostModule<any>('mcp/three_asset/threlte_video_renderer');
const promptToSpec = requireHostModule<any>('workflow/yamanaka/video_v4/prompt_to_spec');
const storySchema = requireHostModule<any>('workflow/yamanaka/video_v4/story_schema');
const llm2DArt = requireHostModule<any>('workflow/yamanaka/video_v4/llm_2d_art_synthesizer');
import {
  JOB_ID_RE,
  buildStoryboardPanels,
  checkChromiumAvailable,
  checkFfmpegAvailable,
  clampEvenDimension,
  decodeJobId,
  mergeLlmStoryboardIntoSpec,
  projectPanelsWithLlmScenes,
  persistJobMetadata,
  readJobFromDisk,
  resolveContainedAnimeAudioPath,
  resolveSafeJobDir,
  resolveStudioAnimeRoot,
  runAnimeV4Workflow,
  serializeJobSummary,
  streamMediaFile,
  synthesizeDistinctPanelScenes,
  validateSpecCompileOptions,
  type AnimeJobRecord,
  type AnyRec,
  type LlmArtworkSceneEntry,
  type StudioAudioMasterDeps,
  type StorySpecV4
} from './yamanaka_studio_helpers';
import {
  handleList2DModels,
  handleServeSourceImage,
  handleUploadSourceImages,
  validateSourceImageRefs
} from './yamanaka_source_images';

const { sendSafeError, sendJson, parseBody } = common;
const { COMPUTE_MODES, detectComputeHardware } = computeSelector;
const { resolveThrelteRenderConfig, renderEpisodeWithThrelte } = threlteRenderer;
const { compilePromptToStorySpecV4, resolveEffectivePreset } = promptToSpec;
const { synthesize2DScenesWithLlm } = llm2DArt;
const {
  BIOME_KINDS,
  SCENE_TYPES,
  LIGHTING_PRESETS,
  VFX_THEMES,
  AUDIO_LANGUAGES,
  DUB_LANGUAGES,
  AUDIO_ENGINES,
  validateStorySpecV4
} = storySchema;

const MAX_IN_MEMORY_JOBS = 100;
const TERMINAL_STATUSES = new Set(['completed', 'failed']);

interface StudioControllerDeps {
  renderRunner?: typeof renderEpisodeWithThrelte;
  ffmpegProbe?: () => boolean;
  chromiumProbe?: () => boolean;
  artSynthesizer?: typeof synthesize2DScenesWithLlm;
  audioDeps?: StudioAudioMasterDeps;
}

interface StudioRuntimeState {
  renderRunner: typeof renderEpisodeWithThrelte;
  ffmpegProbe: () => boolean;
  chromiumProbe: () => boolean;
  artSynthesizer: typeof synthesize2DScenesWithLlm;
  audioDeps?: StudioAudioMasterDeps;
  jobs: Map<string, AnimeJobRecord>;
  streams: Map<string, Set<ServerResponse>>;
}

function pruneTerminalJobs(state: StudioRuntimeState): void {
  if (state.jobs.size <= MAX_IN_MEMORY_JOBS) return;
  for (const [id, rec] of state.jobs) {
    if (TERMINAL_STATUSES.has(rec.status) && !state.streams.has(id)) {
      state.jobs.delete(id);
    }
    if (state.jobs.size <= MAX_IN_MEMORY_JOBS) break;
  }
}

function registerStreamClient(state: StudioRuntimeState, jobId: string, res: ServerResponse): void {
  if (!state.streams.has(jobId)) state.streams.set(jobId, new Set());
  state.streams.get(jobId)!.add(res);
  res.on('close', () => {
    const clients = state.streams.get(jobId);
    if (!clients) return;
    clients.delete(res);
    if (clients.size === 0) state.streams.delete(jobId);
  });
}

function emitJobEvent(state: StudioRuntimeState, job: AnimeJobRecord, jobDir: string, eventData: AnyRec, closeAfter = false): void {
  job.updated_at = String(eventData.timestamp || new Date().toISOString());
  job.events.push(eventData);
  if (job.events.length > 60) {
    job.events = [...job.events.slice(0, 2), ...job.events.slice(-57)];
  }
  persistJobMetadata(jobDir, job);

  const clients = state.streams.get(job.job_id);
  if (!clients || clients.size === 0) return;
  const payload = `data: ${JSON.stringify(eventData)}\n\n`;
  for (const client of clients) {
    try {
      if (!client.writableEnded) {
        client.write(payload);
        if (closeAfter) client.end();
      }
    } catch (err) {
      swallow(err, 'yamanaka_studio#sseWrite');
      clients.delete(client);
    }
  }
  if (closeAfter) state.streams.delete(job.job_id);
}

function handleGetCapabilities(state: StudioRuntimeState, res: ServerResponse): true {
  try {
    const hardware = detectComputeHardware();
    return sendJson(res, 200, {
      success: true,
      hardware,
      compute_modes: [...COMPUTE_MODES],
      render_configs: {
        auto: resolveThrelteRenderConfig({ computeMode: 'auto' }),
        gpu: resolveThrelteRenderConfig({ computeMode: 'gpu' }),
        igpu: resolveThrelteRenderConfig({ computeMode: 'igpu' }),
        cpu: resolveThrelteRenderConfig({ computeMode: 'cpu' })
      },
      ffmpeg_available: state.ffmpegProbe(),
      chromium_available: state.chromiumProbe(),
      biomes: [...BIOME_KINDS],
      scene_types: [...SCENE_TYPES],
      lighting_presets: [...LIGHTING_PRESETS],
      vfx_themes: [...VFX_THEMES],
      audio_languages: [...AUDIO_LANGUAGES],
      dub_languages: [...DUB_LANGUAGES],
      audio_engines: [...AUDIO_ENGINES]
    });
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_studio#capabilities', { success: false });
  }
}

function loadYamanakaPresetsModule(): {
  listYamanakaPresets: () => unknown[];
  resolveYamanakaPreset: (presetId: unknown, overrides?: Record<string, unknown>) => Record<string, any>;
} {
  const { requireHostModule } = require('../../../host_bridges');
  return requireHostModule('workflow/yamanaka/presets');
}

function resolvePresetRequestBody(body: AnyRec): {
  ok: true;
  presetResolved: Record<string, any> | null;
  enrichedBody: AnyRec;
} | {
  ok: false;
  error: string;
} {
  if (body.preset === undefined && body.mode === undefined) {
    return { ok: true, presetResolved: null, enrichedBody: body };
  }
  try {
    const presetResolved = loadYamanakaPresetsModule().resolveYamanakaPreset(body.preset, {
      mode: body.mode,
      compute: body.computeMode ?? body.compute_mode
    });
    const enrichedBody: AnyRec = {
      ...body,
      fps: body.fps ?? presetResolved.fps,
      durationSeconds: body.durationSeconds ?? presetResolved.duration_sec
    };
    return { ok: true, presetResolved, enrichedBody };
  } catch (presetErr) {
    return { ok: false, error: presetErr instanceof Error ? presetErr.message : String(presetErr) };
  }
}

async function handleStoryboardGenerate(
  state: StudioRuntimeState,
  req: IncomingMessage & { _res?: ServerResponse | null },
  res: ServerResponse
): Promise<true> {
  try {
    const body = (await parseBody(req, res)) ?? {};
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) {
      return sendJson(res, 400, { success: false, error: 'prompt must be a non-empty string' });
    }
    const presetCheck = resolvePresetRequestBody(body);
    if (!presetCheck.ok) {
      return sendJson(res, 400, { success: false, error: presetCheck.error });
    }
    const parsedOpts = validateSpecCompileOptions(presetCheck.enrichedBody);
    if (!parsedOpts.ok) {
      return sendJson(res, 400, { success: false, error: parsedOpts.error });
    }
    const sourceCheck = validateSourceImageRefs(body.sourceImages ?? body.source_images);
    if (!sourceCheck.ok) {
      return sendJson(res, 400, { success: false, error: sourceCheck.error });
    }
    const modelId = typeof body.model === 'string' && body.model.trim()
      ? body.model.trim().slice(0, 120)
      : '';
    const srcCount = sourceCheck.images.length;
    const presetId = presetCheck.presetResolved?.preset?.id ? String(presetCheck.presetResolved.preset.id) : undefined;
    const compileOptions = {
      ...parsedOpts.options,
      ...(presetId ? { preset: presetId } : {}),
      ...(srcCount >= 2 && !parsedOpts.options.shotCount ? { shotCount: Math.min(20, srcCount) } : {}),
      ...(srcCount >= 2 ? { durationSeconds: Math.max(Number(parsedOpts.options.durationSeconds || 4), Math.min(40, srcCount * 2)) } : {})
    };
    let spec = compilePromptToStorySpecV4(prompt, compileOptions);
    const validation = validateStorySpecV4(spec);
    if (!validation.ok) {
      return sendJson(res, 400, { success: false, error: validation.problems.join('; '), spec, validation });
    }

    const effectivePreset = resolveEffectivePreset(prompt, presetId);
    const requireLlmArt = body.requireLlmArt === true || body.require_llm_art === true;
    const skipLlm = body.use_llm === false || body.synthesizeArt === false || (process.env.NODE_ENV === 'test' && !requireLlmArt && state.artSynthesizer === synthesize2DScenesWithLlm);
    let llmArtwork: { mode: 'llm_svg'; modelUsed: string; scenes: LlmArtworkSceneEntry[] } | null = null;
    let partialScenes: LlmArtworkSceneEntry[] = [];
    let llmWarning: string | null = null;

    if (srcCount === 0 && !skipLlm) {
      const llmRes = await synthesizeDistinctPanelScenes(state.artSynthesizer, {
        prompt,
        preset: effectivePreset,
        model: modelId || null,
        shots: Array.isArray(spec.shots) ? spec.shots : [],
        characters: Array.isArray(spec.characters) ? spec.characters : []
      });
      if (llmRes.ok) {
        llmArtwork = llmRes.artwork;
        spec = mergeLlmStoryboardIntoSpec(spec, llmRes.artwork, parsedOpts.options.title);
      } else if (requireLlmArt) {
        return sendJson(res, 502, {
          success: false,
          llm_error: true,
          error: llmRes.error,
          model: modelId || null,
          attempted_models: llmRes.attemptedModels
        });
      } else {
        llmWarning = llmRes.error;
        partialScenes = llmRes.partialScenes || [];
      }
    }

    const panels = projectPanelsWithLlmScenes(buildStoryboardPanels(spec), llmArtwork?.scenes || partialScenes);
    const enrichedSpec = {
      ...spec,
      modelId: llmArtwork?.modelUsed || modelId,
      ...(presetId ? { stylePreset: presetId } : {}),
      ...(srcCount > 0 ? { sourceImages: sourceCheck.images } : {}),
      ...(llmArtwork ? { llmArtwork } : {})
    };
    return sendJson(res, 200, {
      success: true,
      preset: presetId ?? null,
      mode: presetCheck.presetResolved?.mode ?? '2d',
      model: modelId,
      model_used: llmArtwork?.modelUsed || modelId || null,
      art_source: srcCount > 0 ? 'uploaded_source' : (llmArtwork ? 'llm_svg' : 'deterministic_fallback'),
      ...(llmWarning ? { llm_warning: llmWarning } : {}),
      source_images_count: srcCount,
      spec: enrichedSpec,
      validation,
      panels
    });
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_studio#storyboard', { success: false });
  }
}

function resolveAnimeInputSpec(body: AnyRec): { ok: true; spec: StorySpecV4; prompt: string | null } | { ok: false; payload: AnyRec } {
  const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const rawSpec = body.storySpec;

  if (rawSpec !== undefined && rawSpec !== null) {
    if (typeof rawSpec !== 'object' || Array.isArray(rawSpec)) {
      return { ok: false, payload: { success: false, error: 'storySpec must be an object' } };
    }
    const candidate = { ...(rawSpec as StorySpecV4) } as StorySpecV4;
    if (
      body.audioLanguage !== undefined ||
      body.soundLanguage !== undefined ||
      body.dubLanguage !== undefined ||
      body.translateTo !== undefined ||
      body.audioEngine !== undefined ||
      body.voiceMap !== undefined
    ) {
      const audioCheck = validateSpecCompileOptions(body);
      if (!audioCheck.ok) return { ok: false, payload: { success: false, error: audioCheck.error } };
      if (audioCheck.options.audioLanguage) candidate.audioLanguage = audioCheck.options.audioLanguage;
      if (audioCheck.options.dubLanguage) candidate.dubLanguage = audioCheck.options.dubLanguage;
      if (audioCheck.options.audioEngine) candidate.audioEngine = audioCheck.options.audioEngine;
      if (audioCheck.options.voiceMap) candidate.voiceMap = audioCheck.options.voiceMap;
    }
    if (candidate.audioMixPath && !resolveContainedAnimeAudioPath(candidate.audioMixPath)) {
      return { ok: false, payload: { success: false, error: 'storySpec.audioMixPath must stay within the anime-studio directory' } };
    }
    const validation = validateStorySpecV4(candidate);
    if (!validation.ok) {
      return { ok: false, payload: { success: false, error: validation.problems.join('; '), validation } };
    }
    return { ok: true, spec: candidate, prompt: (rawPrompt || candidate.prompt || null) as string | null };
  }

  if (!rawPrompt) {
    return { ok: false, payload: { success: false, error: 'Either prompt or storySpec is required' } };
  }

  const parsedOpts = validateSpecCompileOptions(body);
  if (!parsedOpts.ok) {
    return { ok: false, payload: { success: false, error: parsedOpts.error } };
  }
  const presetId = typeof body.preset === 'string' && body.preset.trim() ? body.preset.trim() : undefined;
  const spec = compilePromptToStorySpecV4(rawPrompt, {
    ...parsedOpts.options,
    ...(presetId ? { preset: presetId } : {})
  });
  const validation = validateStorySpecV4(spec);
  if (!validation.ok) {
    return { ok: false, payload: { success: false, error: validation.problems.join('; '), validation } };
  }
  const specWithPreset = presetId ? ({ ...spec, stylePreset: presetId } as StorySpecV4) : spec;
  return { ok: true, spec: specWithPreset, prompt: rawPrompt };
}

function dispatchAnimeRender(state: StudioRuntimeState, job: AnimeJobRecord, jobDir: string, spec: StorySpecV4): void {
  setImmediate(async () => {
    try {
      job.status = 'rendering';
      const { result, deliveryStatus, stages } = await runAnimeV4Workflow({
        job,
        jobDir,
        spec,
        audioDeps: state.audioDeps
          ? { ...state.audioDeps, ffmpegAvailable: state.audioDeps.ffmpegAvailable ?? state.ffmpegProbe() }
          : { ffmpegAvailable: state.ffmpegProbe() },
        renderRunner: state.renderRunner,
        onEmitEvent: (eventData, closeAfter = false) => emitJobEvent(state, job, jobDir, eventData, closeAfter)
      });
      job.status = 'completed';
      job.progress = 100;
      job.effectiveMode = result.compute?.effectiveMode || job.effectiveMode;
      job.backend = result.compute?.backend || job.backend;
      job.encoder = result.compute?.encoder || job.encoder;
      job.autoFallbackApplied = Boolean(result.compute?.autoFallbackApplied ?? job.autoFallbackApplied);
      job.completed_at = new Date().toISOString();

      emitJobEvent(state, job, jobDir, {
        event: 'job_completed',
        job_id: job.job_id,
        status: 'completed',
        video_url: job.video_url,
        ...(job.audio_url ? { mix_url: job.audio_url, audio_url: job.audio_url } : {}),
        ...(job.dub_audio_url ? { dub_audio_url: job.dub_audio_url } : {}),
        frame_count: result.frameCount,
        contact_frames: result.contactFrames,
        compute: result.compute,
        delivery_status: deliveryStatus,
        workflow_stages: stages,
        timestamp: job.completed_at
      }, true);
    } catch (err) {
      swallow(err, 'yamanaka_studio#animeRender', { fatal: true });
      const errMsg = err instanceof Error ? err.message : String(err);
      job.status = 'failed';
      job.error = errMsg;
      job.completed_at = new Date().toISOString();
      emitJobEvent(state, job, jobDir, {
        event: 'job_failed',
        job_id: job.job_id,
        status: 'failed',
        error: errMsg,
        computeMode: job.computeMode,
        effectiveMode: job.effectiveMode,
        backend: job.backend,
        encoder: job.encoder,
        timestamp: job.completed_at
      }, true);
    } finally {
      pruneTerminalJobs(state);
    }
  });
}

function handleGetPresets(res: ServerResponse): true {
  const presetsMod = loadYamanakaPresetsModule();
  return sendJson(res, 200, { success: true, presets: presetsMod.listYamanakaPresets() });
}

async function handleAnimeGenerate(
  state: StudioRuntimeState,
  req: IncomingMessage & { _res?: ServerResponse | null },
  res: ServerResponse
): Promise<true> {
  try {
    const body = (await parseBody(req, res)) ?? {};
    const presetCheck = resolvePresetRequestBody(body);
    if (!presetCheck.ok) {
      return sendJson(res, 400, { success: false, error: presetCheck.error });
    }
    const { presetResolved, enrichedBody } = presetCheck;

    const computeMode = String(
      body.computeMode ?? body.compute_mode ?? (presetResolved ? presetResolved.compute : undefined) ?? 'auto'
    ).trim().toLowerCase();
    if (!COMPUTE_MODES.includes(computeMode)) {
      return sendJson(res, 400, {
        success: false,
        error: `Invalid computeMode '${computeMode}'`,
        allowed_compute_modes: [...COMPUTE_MODES]
      });
    }

    const resolved = resolveAnimeInputSpec(enrichedBody);
    if (!resolved.ok) return sendJson(res, 400, resolved.payload);
    let { spec, prompt } = resolved;

    const requireLlmArt = body.requireLlmArt === true || body.require_llm_art === true;
    const skipAnimeLlm = body.use_llm === false || body.synthesizeArt === false || (process.env.NODE_ENV === 'test' && !requireLlmArt && state.artSynthesizer === synthesize2DScenesWithLlm);
    const wantsLlmAnimeArt = !body.storySpec && Boolean(prompt) && !skipAnimeLlm && (requireLlmArt || body.use_llm === true || state.artSynthesizer !== synthesize2DScenesWithLlm);
    if (wantsLlmAnimeArt && prompt && (!spec.llmArtwork || !Array.isArray((spec.llmArtwork as AnyRec).scenes))) {
      const modelId = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 120) : null;
      const effectiveAnimePreset = resolveEffectivePreset(prompt, presetResolved?.preset?.id ? String(presetResolved.preset.id) : undefined);
      const llmRes = await synthesizeDistinctPanelScenes(state.artSynthesizer, {
        prompt,
        preset: effectiveAnimePreset,
        model: modelId,
        shots: Array.isArray(spec.shots) ? spec.shots : [],
        characters: Array.isArray(spec.characters) ? spec.characters : []
      });
      if (llmRes.ok) {
        spec = { ...mergeLlmStoryboardIntoSpec(spec, llmRes.artwork, typeof body.title === 'string' ? body.title : undefined), modelId: llmRes.artwork.modelUsed } as StorySpecV4;
      } else if (requireLlmArt) {
        return sendJson(res, 502, { success: false, llm_error: true, error: llmRes.error, attempted_models: llmRes.attemptedModels });
      }
    }

    const width = clampEvenDimension(body.width ?? spec.width ?? presetResolved?.width, 1280);
    const height = clampEvenDimension(body.height ?? spec.height ?? presetResolved?.height, 720);
    if (width === null || height === null) {
      return sendJson(res, 400, { success: false, error: 'width and height must be positive finite numbers' });
    }

    const renderConfig = resolveThrelteRenderConfig({ computeMode });
    const jobId = `anime_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const dirs = resolveSafeJobDir(jobId);
    if (!dirs) {
      return sendJson(res, 500, { success: false, error: 'Failed to initialize anime job directory' });
    }

    const nowIso = new Date().toISOString();
    const job: AnimeJobRecord = {
      job_id: jobId,
      status: 'queued',
      title: spec.title || 'Yamanaka Anime Episode',
      prompt,
      computeMode: renderConfig.requestedMode,
      effectiveMode: renderConfig.effectiveMode,
      backend: renderConfig.backend,
      encoder: renderConfig.encoder,
      autoFallbackApplied: renderConfig.autoFallbackApplied,
      fallbackReason: renderConfig.fallbackReason,
      width,
      height,
      fps: spec.fps,
      totalFrames: spec.totalFrames || 0,
      progress: 0,
      video_url: `/api/v1/yamanaka/anime/${jobId}/video`,
      stream_url: `/api/v1/yamanaka/anime/${jobId}/stream`,
      audio_url: null,
      mix_url: null,
      dub_audio_url: null,
      error: null,
      created_at: nowIso,
      updated_at: nowIso,
      completed_at: null,
      events: []
    };

    state.jobs.set(jobId, job);
    emitJobEvent(state, job, dirs.jobDir, {
      event: 'job_started',
      job_id: jobId,
      status: 'queued',
      computeMode: job.computeMode,
      effectiveMode: job.effectiveMode,
      backend: job.backend,
      encoder: job.encoder,
      autoFallbackApplied: job.autoFallbackApplied,
      fallbackReason: job.fallbackReason,
      timestamp: nowIso
    });
    emitJobEvent(state, job, dirs.jobDir, {
      event: 'spec_compiled',
      job_id: jobId,
      status: 'compiling',
      title: spec.title,
      fps: spec.fps,
      totalFrames: spec.totalFrames || 0,
      width,
      height,
      shots: spec.shots ? spec.shots.length : 0,
      timestamp: new Date().toISOString()
    });

    sendJson(res, 202, {
      success: true,
      job_id: jobId,
      preset: presetResolved?.preset?.id ?? null,
      mode: presetResolved?.mode ?? '2d',
      stream_url: job.stream_url,
      video_url: job.video_url,
      story_spec: spec,
      render_config: renderConfig
    });

    dispatchAnimeRender(state, job, dirs.jobDir, spec);
    return true;
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_studio#animeGenerate', { success: false });
  }
}

function handleListAnimeJobs(state: StudioRuntimeState, res: ServerResponse): true {
  try {
    const merged = new Map<string, AnimeJobRecord>(state.jobs);
    const root = path.resolve(resolveStudioAnimeRoot());
    if (fs.existsSync(root)) {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !JOB_ID_RE.test(entry.name) || merged.has(entry.name)) continue;
        const diskJob = readJobFromDisk(entry.name);
        if (diskJob) merged.set(diskJob.job_id, diskJob);
      }
    }

    const list = [...merged.values()]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, 100)
      .map(serializeJobSummary);

    return sendJson(res, 200, { success: true, jobs: list });
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_studio#listJobs', { success: false });
  }
}

function handleAnimeJobStream(state: StudioRuntimeState, res: ServerResponse, rawJobId: string): true {
  const jobId = decodeJobId(rawJobId);
  if (!jobId) return sendJson(res, 400, { success: false, error: 'Invalid anime job id' });

  const job = state.jobs.get(jobId) || readJobFromDisk(jobId);
  if (!job) return sendJson(res, 404, { success: false, error: `Anime job '${jobId}' not found` });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  for (const ev of job.events) {
    res.write(`data: ${JSON.stringify(ev)}\n\n`);
  }

  if (TERMINAL_STATUSES.has(job.status)) {
    res.end();
    return true;
  }

  registerStreamClient(state, jobId, res);
  return true;
}

function resolveAudioFileForTrack(jobDir: string, job: AnimeJobRecord, track: string): { path: string; name: string } | null {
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

function handleAnimeJobAudio(
  state: StudioRuntimeState,
  req: IncomingMessage,
  res: ServerResponse,
  parsedUrl: URL,
  rawJobId: string
): true {
  const jobId = decodeJobId(rawJobId);
  if (!jobId) return sendJson(res, 400, { success: false, error: 'Invalid anime job id' });
  const dirs = resolveSafeJobDir(jobId);
  if (!dirs) return sendJson(res, 400, { success: false, error: 'Invalid anime job path' });

  const job = state.jobs.get(jobId) || readJobFromDisk(jobId);
  const track = (parsedUrl.searchParams.get('track') || 'mix').trim().toLowerCase();
  const target = job ? resolveAudioFileForTrack(dirs.jobDir, job, track) : null;
  if (!job || job.status === 'failed' || !target || !target.path.startsWith(dirs.jobDir + path.sep) || !fs.existsSync(target.path)) {
    return sendJson(res, 404, { success: false, error: `Audio track '${track}' not ready or missing for job '${jobId}'` });
  }

  try {
    const realDir = fs.realpathSync(dirs.jobDir);
    const realAudio = fs.realpathSync(target.path);
    if (!realAudio.startsWith(realDir + path.sep)) {
      return sendJson(res, 404, { success: false, error: `Audio path invalid for job '${jobId}'` });
    }
    const stat = fs.statSync(realAudio);
    if (!stat.isFile() || stat.size <= 0) {
      return sendJson(res, 404, { success: false, error: `Audio track empty for job '${jobId}'` });
    }
    return streamMediaFile(req, res, realAudio, stat.size, 'audio/wav', `${jobId}_${target.name}`, 'yamanaka_studio#audio');
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_studio#audio', { success: false });
  }
}

function handleAnimeJobVideo(state: StudioRuntimeState, req: IncomingMessage, res: ServerResponse, rawJobId: string): true {
  const jobId = decodeJobId(rawJobId);
  if (!jobId) return sendJson(res, 400, { success: false, error: 'Invalid anime job id' });
  const dirs = resolveSafeJobDir(jobId);
  if (!dirs) return sendJson(res, 400, { success: false, error: 'Invalid anime job path' });

  const job = state.jobs.get(jobId) || readJobFromDisk(jobId);
  const candidateVideo = path.resolve(dirs.jobDir, 'episode.mp4');
  if (!job || job.status !== 'completed' || !candidateVideo.startsWith(dirs.jobDir + path.sep) || !fs.existsSync(candidateVideo)) {
    return sendJson(res, 404, { success: false, error: `Video not ready or missing for job '${jobId}'` });
  }

  try {
    const realDir = fs.realpathSync(dirs.jobDir);
    const realVideo = fs.realpathSync(candidateVideo);
    if (!realVideo.startsWith(realDir + path.sep)) {
      return sendJson(res, 404, { success: false, error: `Video path invalid for job '${jobId}'` });
    }
    const stat = fs.statSync(realVideo);
    if (!stat.isFile() || stat.size <= 0) {
      return sendJson(res, 404, { success: false, error: `Video not ready or empty for job '${jobId}'` });
    }
    return streamMediaFile(req, res, realVideo, stat.size, 'video/mp4', `${jobId}.mp4`, 'yamanaka_studio#video');
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_studio#video', { success: false });
  }
}

function createYamanakaStudioController(deps: StudioControllerDeps = {}) {
  const state: StudioRuntimeState = {
    renderRunner: deps.renderRunner || renderEpisodeWithThrelte,
    ffmpegProbe: deps.ffmpegProbe || checkFfmpegAvailable,
    chromiumProbe: deps.chromiumProbe || checkChromiumAvailable,
    artSynthesizer: deps.artSynthesizer || synthesize2DScenesWithLlm,
    audioDeps: deps.audioDeps,
    jobs: new Map<string, AnimeJobRecord>(),
    streams: new Map<string, Set<ServerResponse>>()
  };

  async function handleYamanakaStudioRoutes(
    req: IncomingMessage & { _res?: ServerResponse | null },
    res: ServerResponse,
    _ctx: unknown,
    ...routeArgs: unknown[]
  ): Promise<boolean> {
    const [parsedUrl, pathname, method] = routeArgs as [URL, string, string];
    if (!pathname.startsWith('/api/v1/yamanaka')) return false;

    if (pathname === '/api/v1/yamanaka/capabilities' && method === 'GET') return handleGetCapabilities(state, res);
    if (pathname === '/api/v1/yamanaka/presets' && method === 'GET') return handleGetPresets(res);
    if (pathname === '/api/v1/yamanaka/models' && method === 'GET') return await handleList2DModels(res);
    if (pathname === '/api/v1/yamanaka/source-images' && method === 'POST') return await handleUploadSourceImages(req, res);
    if (pathname.startsWith('/api/v1/yamanaka/source-images/') && method === 'GET') {
      const segment = pathname.slice('/api/v1/yamanaka/source-images/'.length);
      return segment.includes('/') ? false : handleServeSourceImage(res, segment);
    }
    if (pathname === '/api/v1/yamanaka/storyboard/generate' && method === 'POST') return await handleStoryboardGenerate(state, req, res);
    if (pathname === '/api/v1/yamanaka/anime/generate' && method === 'POST') return await handleAnimeGenerate(state, req, res);
    if (pathname === '/api/v1/yamanaka/anime/jobs' && method === 'GET') return handleListAnimeJobs(state, res);

    if (pathname.startsWith('/api/v1/yamanaka/anime/') && pathname.endsWith('/stream') && method === 'GET') {
      const segment = pathname.slice('/api/v1/yamanaka/anime/'.length, -'/stream'.length);
      return segment.includes('/') ? false : handleAnimeJobStream(state, res, segment);
    }
    if (pathname.startsWith('/api/v1/yamanaka/anime/') && pathname.endsWith('/audio') && method === 'GET') {
      const segment = pathname.slice('/api/v1/yamanaka/anime/'.length, -'/audio'.length);
      const safeUrl = parsedUrl instanceof URL ? parsedUrl : new URL(req.url || pathname, 'http://127.0.0.1');
      return segment.includes('/') ? false : handleAnimeJobAudio(state, req, res, safeUrl, segment);
    }
    if (pathname.startsWith('/api/v1/yamanaka/anime/') && pathname.endsWith('/video') && method === 'GET') {
      const segment = pathname.slice('/api/v1/yamanaka/anime/'.length, -'/video'.length);
      return segment.includes('/') ? false : handleAnimeJobVideo(state, req, res, segment);
    }

    return false;
  }

  return { handleYamanakaStudioRoutes };
}

const defaultController = createYamanakaStudioController();
const handleYamanakaStudioRoutes = defaultController.handleYamanakaStudioRoutes;

export {
  createYamanakaStudioController,
  handleYamanakaStudioRoutes
};
