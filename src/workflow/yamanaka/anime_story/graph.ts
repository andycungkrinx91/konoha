/**
 * LangGraph StateGraph orchestrator for Yamanaka story-driven anime production.
 * Pure workflow layer: zero src/mcp imports, Adapter-First execution, per-shot remediation.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Annotation, END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import type { ResolvedCue, SpokenCue } from '@konoha/motion' with { 'resolution-mode': 'import' };
import { AgentHandoff } from '../five_role_film/souls';
import { StoryAssetQuerySpec, AnimeStorySpec, AnimeStoryValidation, validateAnimeStorySpec } from './story_schema';
import { ReferenceAssetContract, ReferenceValidationResult, validateChuninReferenceManifest } from './reference_contract';
import { compilePromptToStorySpec } from './prompt_to_spec';
import { YAMANAKA_STORY_DOCTRINE, buildAnimeStoryHandoff } from './souls';
import {
  routeAfterReferenceSearch,
  routeAfterStoryCoord,
  routeAfterQualityReview,
  routeAfterStoryIntake,
  routeAfterStoryRemediation,
} from './routing';

function loadMotion(): typeof import('@konoha/motion', { with: { 'resolution-mode': 'import' } }) {
  return require('@konoha/motion') as typeof import('@konoha/motion', { with: { 'resolution-mode': 'import' } });
}

export const AnimeStoryAnnotation = Annotation.Root({
  threadId: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => '' }),
  prompt: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  storySpec: Annotation<AnimeStorySpec | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  storyValidation: Annotation<AnimeStoryValidation | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  assetQueries: Annotation<readonly StoryAssetQuerySpec[]>({ reducer: (x, y) => y ?? x, default: () => [] }),
  references: Annotation<readonly Partial<ReferenceAssetContract>[] | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  audioAssets: Annotation<readonly Partial<ReferenceAssetContract>[]>({ reducer: (x, y) => y ?? x, default: () => [] }),
  referenceValidation: Annotation<ReferenceValidationResult | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  masterAudioPath: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  soundLanguage: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => 'ja' }),
  translateTo: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => 'id' }),
  skipImagePrep: Annotation<boolean>({ reducer: (x, y) => y ?? x, default: () => false }),
  errorClass: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  qaPassed: Annotation<boolean>({ reducer: (x, y) => y ?? x, default: () => false }),
  remediationAttempts: Annotation<number>({ reducer: (x, y) => (y !== undefined ? y : (x || 0)), default: () => 0 }),
  affectedStage: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  targetShot: Annotation<number | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  handoffs: Annotation<AgentHandoff[]>({ reducer: (x, y) => (y ? [...(x || []), ...y] : (x || [])), default: () => [] }),
  stageStatus: Annotation<Record<string, string>>({ reducer: (x, y) => ({ ...x, ...y }), default: () => ({}) }),
  injectedDefectStage: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  injectedTargetShot: Annotation<number | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  contactFrames: Annotation<number[]>({ reducer: (x, y) => y ?? x, default: () => [] }),
  resolvedCues: Annotation<readonly ResolvedCue[]>({ reducer: (x, y) => y ?? x, default: () => [] }),
  renderedVideoPath: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  computeBackend: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  deliveryStatus: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => 'pending' }),
});

export interface AnimeStoryAdapters {
  onStage?: (
    stage: string,
    state: typeof AnimeStoryAnnotation.State,
  ) => Promise<Partial<typeof AnimeStoryAnnotation.State>> | Partial<typeof AnimeStoryAnnotation.State>;
  compilePrompt?: (
    prompt: string,
    state: typeof AnimeStoryAnnotation.State,
  ) => Promise<AnimeStorySpec> | AnimeStorySpec;
  synthesizeStoryboard?: (
    prompt: string,
    spec: AnimeStorySpec,
    state: typeof AnimeStoryAnnotation.State,
  ) => Promise<AnimeStorySpec | null>;
  discoverAssets?: (
    state: typeof AnimeStoryAnnotation.State,
  ) => Promise<Partial<typeof AnimeStoryAnnotation.State>> | Partial<typeof AnimeStoryAnnotation.State>;
  masterAudio?: (
    state: typeof AnimeStoryAnnotation.State,
  ) => Promise<Partial<typeof AnimeStoryAnnotation.State>> | Partial<typeof AnimeStoryAnnotation.State>;
  renderVisual?: (
    state: typeof AnimeStoryAnnotation.State,
  ) => Promise<Partial<typeof AnimeStoryAnnotation.State>> | Partial<typeof AnimeStoryAnnotation.State>;
  checkpointDir?: string;
}

const VALID_SOUND = new Set(['ja', 'en', 'id']);
const VALID_SUB = new Set(['id', 'en', 'ja', 'none']);

function persistStoryCheckpoint(checkpointDir: string | undefined, st: typeof AnimeStoryAnnotation.State, node: string): void {
  if (!checkpointDir || !st.threadId) return;
  fs.mkdirSync(checkpointDir, { recursive: true });
  fs.writeFileSync(
    path.join(checkpointDir, `${st.threadId}.json`),
    JSON.stringify({ threadId: st.threadId, lastNode: node, doctrine: YAMANAKA_STORY_DOCTRINE, stageStatus: st.stageStatus }, null, 2),
  );
}

function validateIntakeState(st: typeof AnimeStoryAnnotation.State): Partial<typeof AnimeStoryAnnotation.State> | null {
  if (!VALID_SOUND.has(st.soundLanguage) || !VALID_SUB.has(st.translateTo)) {
    return { errorClass: 'invalid_input', stageStatus: { yamanaka_intake: 'failed' }, deliveryStatus: 'failed_invalid_input' };
  }
  if (!st.storySpec) return null;
  const val = validateAnimeStorySpec(st.storySpec);
  if (val.ok) return null;
  return { storyValidation: val, errorClass: 'invalid_input', stageStatus: { yamanaka_intake: 'failed' }, deliveryStatus: 'failed_invalid_input' };
}

async function runYamanakaIntakeNode(
  st: typeof AnimeStoryAnnotation.State,
  adapters: AnimeStoryAdapters,
  runHook: (stage: string, s: typeof AnimeStoryAnnotation.State) => Promise<Partial<typeof AnimeStoryAnnotation.State>>
): Promise<Partial<typeof AnimeStoryAnnotation.State>> {
  let effectiveSpec = st.storySpec;
  if (st.prompt && !effectiveSpec) {
    effectiveSpec = adapters.compilePrompt
      ? await adapters.compilePrompt(st.prompt, st)
      : compilePromptToStorySpec(st.prompt, {
          soundLanguage: st.soundLanguage,
          translateTo: st.translateTo,
        });
  }
  const specObj = effectiveSpec as (AnimeStorySpec & { llmArtwork?: unknown }) | undefined;
  if (effectiveSpec && st.prompt && adapters.synthesizeStoryboard && !specObj?.llmArtwork) {
    const enriched = await adapters.synthesizeStoryboard(st.prompt, effectiveSpec, st);
    if (enriched) {
      effectiveSpec = enriched;
    }
  }
  const effectiveQueries = st.assetQueries && st.assetQueries.length > 0
    ? st.assetQueries
    : (effectiveSpec?.assetQueries || []);
  const effectiveState: typeof AnimeStoryAnnotation.State = {
    ...st,
    storySpec: effectiveSpec,
    assetQueries: effectiveQueries,
  };

  const invalid = validateIntakeState(effectiveState);
  if (invalid) {
    return { storySpec: effectiveSpec, assetQueries: effectiveQueries, ...invalid };
  }
  const extra = await runHook('yamanaka_intake', effectiveState);
  persistStoryCheckpoint(adapters.checkpointDir, effectiveState, 'yamanaka_intake');
  return {
    storySpec: effectiveSpec,
    assetQueries: effectiveQueries,
    handoffs: [buildAnimeStoryHandoff({ task_id: `${st.threadId}:chunin`, source_agent: 'yamanaka', target_agent: 'yamanaka:chunin', objective: 'Search and license-verify editable internet references' })],
    stageStatus: { yamanaka_intake: 'completed' },
    ...extra,
  };
}

type StoryStageHook = (stage: string, st: typeof AnimeStoryAnnotation.State) => Promise<Record<string, unknown>>;

async function runChuninSearchNode(
  st: typeof AnimeStoryAnnotation.State,
  adapters: AnimeStoryAdapters,
  runHook: StoryStageHook
) {
  const discovered = adapters.discoverAssets ? await adapters.discoverAssets(st) : {};
  const mergedState: typeof AnimeStoryAnnotation.State = { ...st, ...discovered };
  const referenceValidation = mergedState.references ? validateChuninReferenceManifest(mergedState.references) : null;
  if (referenceValidation && !referenceValidation.ok) {
    return {
      ...discovered,
      referenceValidation,
      errorClass: 'invalid_reference_license',
      handoffs: [buildAnimeStoryHandoff({ task_id: `${st.threadId}:chunin_fail`, source_agent: 'yamanaka:chunin', target_agent: 'yamanaka', objective: 'Reject non-editable or incomplete internet reference metadata', status: 'rejected', error: referenceValidation.errors.join('; ') })],
      stageStatus: { chunin_reference_search: 'failed' },
    };
  }
  const extra = await runHook('chunin_reference_search', mergedState);
  persistStoryCheckpoint(adapters.checkpointDir, mergedState, 'chunin_reference_search');
  return {
    ...discovered,
    referenceValidation,
    handoffs: [buildAnimeStoryHandoff({ task_id: `${st.threadId}:chunin_done`, source_agent: 'yamanaka:chunin', target_agent: 'yamanaka', objective: 'Deliver verified editable internet references for Yamanaka adaptation' })],
    stageStatus: { chunin_reference_search: 'completed' },
    ...extra,
  };
}

async function runInoichiStoryPlanNode(
  st: typeof AnimeStoryAnnotation.State,
  runHook: StoryStageHook
) {
  const storyValidation = st.storySpec ? validateAnimeStorySpec(st.storySpec) : null;
  if (storyValidation && !storyValidation.ok) {
    return { storyValidation, errorClass: 'invalid_input', stageStatus: { inoichi_story_plan: 'failed' } };
  }
  let resolvedCues: readonly ResolvedCue[] = st.resolvedCues;
  if (st.storySpec) {
    const { resolveCues, validateCues, MOTION_LIMITS } = loadMotion();
    const fps = st.storySpec.fps > 0 ? st.storySpec.fps : MOTION_LIMITS.defaultFps;
    const durationSec = st.storySpec.totalFrames / fps;
    const spokenCues: SpokenCue[] = (st.storySpec.cues || []).map((c) => ({ id: c.id, speaker: c.speaker, start: c.start, end: c.end }));
    const motionCueCheck = validateCues(spokenCues, durationSec);
    if (!motionCueCheck.ok) {
      return {
        storyValidation: { ok: false, problems: motionCueCheck.problems, durationSeconds: durationSec, speakers: storyValidation?.speakers || [] },
        errorClass: 'invalid_input',
        stageStatus: { inoichi_story_plan: 'failed' },
      };
    }
    resolvedCues = resolveCues(spokenCues, fps, MOTION_LIMITS.maxCueLeadFrames);
  }
  const extra = await runHook('inoichi_story_plan', st);
  return {
    storyValidation,
    resolvedCues,
    handoffs: [buildAnimeStoryHandoff({ task_id: `${st.threadId}:inoichi`, source_agent: 'yamanaka:inoichi', target_agent: 'yamanaka', objective: 'Verify contiguous AnimeStorySpec shots, @konoha/motion cues, and speaker coverage' })],
    stageStatus: { inoichi_story_plan: 'completed' },
    ...extra,
  };
}

async function runSaiVisualRenderNode(
  st: typeof AnimeStoryAnnotation.State,
  adapters: AnimeStoryAdapters,
  runHook: StoryStageHook
) {
  const visualOut = adapters.renderVisual ? await adapters.renderVisual(st) : {};
  let contactFrames = Array.isArray(visualOut.contactFrames) && visualOut.contactFrames.length > 0
    ? visualOut.contactFrames
    : st.contactFrames;
  if ((!contactFrames || contactFrames.length === 0) && st.storySpec) {
    const { MOTION_LIMITS, planContactSheet } = loadMotion();
    const fps = st.storySpec.fps > 0 ? st.storySpec.fps : MOTION_LIMITS.defaultFps;
    const plan = planContactSheet(st.storySpec.totalFrames / fps, fps, {
      keyTimes: (st.storySpec.shots || []).map((s) => s.a / fps),
    });
    contactFrames = plan.frames.map((f) => f.frame);
  }
  const hookState = { ...st, ...visualOut, contactFrames };
  const extra = await runHook('sai_visual_render', hookState);
  persistStoryCheckpoint(adapters.checkpointDir, hookState, 'sai_visual_render');
  return {
    ...visualOut,
    contactFrames,
    handoffs: [buildAnimeStoryHandoff({ task_id: `${st.threadId}:qa`, source_agent: 'yamanaka:sai', target_agent: 'yamanaka:inojin', objective: 'Submit story render, water wakes, and contact sheet for QA' })],
    stageStatus: { sai_visual_render: 'completed' },
    ...extra,
  };
}

export function buildAnimeStoryGraph(adapters: AnimeStoryAdapters = {}) {
  const runHook: StoryStageHook = async (stage, st) =>
    adapters.onStage ? await adapters.onStage(stage, st) : {};

  const graph = new StateGraph(AnimeStoryAnnotation)
    .addNode('yamanaka_intake', (st) => runYamanakaIntakeNode(st, adapters, runHook))
    .addNode('chunin_reference_search', (st) => runChuninSearchNode(st, adapters, runHook))
    .addNode('ino_image_prep', async (st) => {
      const extra = await runHook('ino_image_prep', st);
      return {
        handoffs: [buildAnimeStoryHandoff({ task_id: `${st.threadId}:ino`, source_agent: 'yamanaka:ino', target_agent: 'yamanaka', objective: 'Deterministic SVG rig & biome hash lock (no vision API)' })],
        stageStatus: { ino_image_prep: 'completed' },
        ...extra,
      };
    })
    .addNode('inoichi_story_plan', (st) => runInoichiStoryPlanNode(st, runHook))
    .addNode('yamanaka_coordinate', async (st) => {
      const extra = await runHook('yamanaka_coordinate', st);
      persistStoryCheckpoint(adapters.checkpointDir, st, 'yamanaka_coordinate');
      return {
        handoffs: [buildAnimeStoryHandoff({ task_id: `${st.threadId}:sai`, source_agent: 'yamanaka', target_agent: 'yamanaka:sai', objective: 'Dispatch multi-speaker audio and biome GPU render' })],
        stageStatus: { yamanaka_coordinate: 'completed' },
        ...extra,
      };
    })
    .addNode('sai_audio_master', async (st) => {
      const audioOut = adapters.masterAudio ? await adapters.masterAudio(st) : {};
      const hookState: typeof AnimeStoryAnnotation.State = { ...st, ...audioOut };
      const extra = await runHook('sai_audio_master', hookState);
      persistStoryCheckpoint(adapters.checkpointDir, hookState, 'sai_audio_master');
      return { ...audioOut, stageStatus: { sai_audio_master: 'completed' }, ...extra };
    })
    .addNode('sai_visual_render', (st) => runSaiVisualRenderNode(st, adapters, runHook))
    .addNode('inojin_qa_review', async (st) => {
      const extra = await runHook('inojin_qa_review', st);
      const inject = st.injectedDefectStage && st.remediationAttempts === 0 ? st.injectedDefectStage : null;
      const passed = extra.qaPassed !== undefined ? extra.qaPassed : !inject;
      persistStoryCheckpoint(adapters.checkpointDir, st, 'inojin_qa_review');
      return {
        qaPassed: passed,
        affectedStage: inject || extra.affectedStage || null,
        targetShot: inject ? (st.injectedTargetShot ?? null) : (extra.targetShot ?? null),
        handoffs: [buildAnimeStoryHandoff({ task_id: `${st.threadId}:verdict`, source_agent: 'yamanaka:inojin', target_agent: 'yamanaka', objective: 'Evidence-based anime story QA gate', status: passed ? 'completed' : 'rejected' })],
        stageStatus: { inojin_qa_review: passed ? 'passed' : 'rejected' },
        ...extra,
      };
    })
    .addNode('targeted_remediation', async (st) => ({
      remediationAttempts: (st.remediationAttempts || 0) + 1,
      stageStatus: { targeted_remediation: `attempt_${(st.remediationAttempts || 0) + 1}` },
    }))
    .addNode('yamanaka_delivery', async () => ({
      deliveryStatus: 'delivered_pending_human_signoff',
      stageStatus: { yamanaka_delivery: 'completed' },
    }))
    .addNode('yamanaka_fail', async (st) => ({
      deliveryStatus: st.errorClass === 'invalid_input'
        ? 'failed_invalid_input'
        : st.errorClass === 'invalid_reference_license'
          ? 'failed_invalid_reference'
          : 'failed_qa_budget_exhausted',
      stageStatus: { yamanaka_fail: 'terminated' },
    }))
    .addEdge(START, 'yamanaka_intake')
    .addConditionalEdges('yamanaka_intake', routeAfterStoryIntake, ['chunin_reference_search', 'yamanaka_fail'])
    .addConditionalEdges('chunin_reference_search', routeAfterReferenceSearch, ['inoichi_story_plan', 'ino_image_prep', 'yamanaka_fail'])
    .addEdge('inoichi_story_plan', 'yamanaka_coordinate')
    .addEdge('ino_image_prep', 'yamanaka_coordinate')
    .addConditionalEdges('yamanaka_coordinate', routeAfterStoryCoord, ['sai_audio_master', 'yamanaka_fail'])
    .addEdge('sai_audio_master', 'sai_visual_render')
    .addEdge('sai_visual_render', 'inojin_qa_review')
    .addConditionalEdges('inojin_qa_review', routeAfterQualityReview, ['yamanaka_delivery', 'targeted_remediation', 'yamanaka_fail'])
    .addConditionalEdges('targeted_remediation', routeAfterStoryRemediation, ['sai_audio_master', 'sai_visual_render', 'inoichi_story_plan'])
    .addEdge('yamanaka_delivery', END)
    .addEdge('yamanaka_fail', END);

  return graph.compile({ checkpointer: new MemorySaver() });
}
