/**
 * LangGraph StateGraph orchestrator for Yamanaka v4 story-driven anime production.
 * Pure workflow layer: zero src/mcp imports, Adapter-First execution, per-shot remediation.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Annotation, END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import { AgentHandoff } from '../video_v3/souls';
import { AssetQuerySpecV4, StorySpecV4, StoryValidationV4, validateStorySpecV4 } from './story_schema';
import { ReferenceAssetContract, ReferenceValidationResult, validateChuninReferenceManifest } from './reference_contract';
import { compilePromptToStorySpecV4 } from './prompt_to_spec';
import { YAMANAKA_V4_DOCTRINE, buildVideoV4Handoff } from './souls';
import {
  routeV4AfterChunin,
  routeV4AfterCoord,
  routeV4AfterInojinReview,
  routeV4AfterIntake,
  routeV4AfterRemediation,
} from './routing';

export const VideoV4Annotation = Annotation.Root({
  threadId: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => '' }),
  prompt: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  storySpec: Annotation<StorySpecV4 | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  storyValidation: Annotation<StoryValidationV4 | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  assetQueries: Annotation<readonly AssetQuerySpecV4[]>({ reducer: (x, y) => y ?? x, default: () => [] }),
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
  renderedVideoPath: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  computeBackend: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  deliveryStatus: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => 'pending' }),
});

export interface VideoV4Adapters {
  onStage?: (
    stage: string,
    state: typeof VideoV4Annotation.State,
  ) => Promise<Partial<typeof VideoV4Annotation.State>> | Partial<typeof VideoV4Annotation.State>;
  compilePrompt?: (
    prompt: string,
    state: typeof VideoV4Annotation.State,
  ) => Promise<StorySpecV4> | StorySpecV4;
  synthesizeStoryboard?: (
    prompt: string,
    spec: StorySpecV4,
    state: typeof VideoV4Annotation.State,
  ) => Promise<StorySpecV4 | null>;
  discoverAssets?: (
    state: typeof VideoV4Annotation.State,
  ) => Promise<Partial<typeof VideoV4Annotation.State>> | Partial<typeof VideoV4Annotation.State>;
  masterAudio?: (
    state: typeof VideoV4Annotation.State,
  ) => Promise<Partial<typeof VideoV4Annotation.State>> | Partial<typeof VideoV4Annotation.State>;
  renderVisual?: (
    state: typeof VideoV4Annotation.State,
  ) => Promise<Partial<typeof VideoV4Annotation.State>> | Partial<typeof VideoV4Annotation.State>;
  checkpointDir?: string;
}

const VALID_SOUND = new Set(['ja', 'en', 'id']);
const VALID_SUB = new Set(['id', 'en', 'ja', 'none']);

function persistV4Checkpoint(checkpointDir: string | undefined, st: typeof VideoV4Annotation.State, node: string): void {
  if (!checkpointDir || !st.threadId) return;
  fs.mkdirSync(checkpointDir, { recursive: true });
  fs.writeFileSync(
    path.join(checkpointDir, `${st.threadId}.json`),
    JSON.stringify({ threadId: st.threadId, lastNode: node, doctrine: YAMANAKA_V4_DOCTRINE, stageStatus: st.stageStatus }, null, 2),
  );
}

function validateIntakeState(st: typeof VideoV4Annotation.State): Partial<typeof VideoV4Annotation.State> | null {
  if (!VALID_SOUND.has(st.soundLanguage) || !VALID_SUB.has(st.translateTo)) {
    return { errorClass: 'invalid_input', stageStatus: { yamanaka_intake: 'failed' }, deliveryStatus: 'failed_invalid_input' };
  }
  if (!st.storySpec) return null;
  const val = validateStorySpecV4(st.storySpec);
  if (val.ok) return null;
  return { storyValidation: val, errorClass: 'invalid_input', stageStatus: { yamanaka_intake: 'failed' }, deliveryStatus: 'failed_invalid_input' };
}

async function runYamanakaIntakeNode(
  st: typeof VideoV4Annotation.State,
  adapters: VideoV4Adapters,
  runHook: (stage: string, s: typeof VideoV4Annotation.State) => Promise<Partial<typeof VideoV4Annotation.State>>
): Promise<Partial<typeof VideoV4Annotation.State>> {
  let effectiveSpec = st.storySpec;
  if (st.prompt && !effectiveSpec) {
    effectiveSpec = adapters.compilePrompt
      ? await adapters.compilePrompt(st.prompt, st)
      : compilePromptToStorySpecV4(st.prompt, {
          soundLanguage: st.soundLanguage,
          translateTo: st.translateTo,
        });
  }
  const specObj = effectiveSpec as (StorySpecV4 & { llmArtwork?: unknown }) | undefined;
  if (effectiveSpec && st.prompt && adapters.synthesizeStoryboard && !specObj?.llmArtwork) {
    const enriched = await adapters.synthesizeStoryboard(st.prompt, effectiveSpec, st);
    if (enriched) {
      effectiveSpec = enriched;
    }
  }
  const effectiveQueries = st.assetQueries && st.assetQueries.length > 0
    ? st.assetQueries
    : (effectiveSpec?.assetQueries || []);
  const effectiveState: typeof VideoV4Annotation.State = {
    ...st,
    storySpec: effectiveSpec,
    assetQueries: effectiveQueries,
  };

  const invalid = validateIntakeState(effectiveState);
  if (invalid) {
    return { storySpec: effectiveSpec, assetQueries: effectiveQueries, ...invalid };
  }
  const extra = await runHook('yamanaka_intake', effectiveState);
  persistV4Checkpoint(adapters.checkpointDir, effectiveState, 'yamanaka_intake');
  return {
    storySpec: effectiveSpec,
    assetQueries: effectiveQueries,
    handoffs: [buildVideoV4Handoff({ task_id: `${st.threadId}:chunin`, source_agent: 'yamanaka', target_agent: 'yamanaka:chunin', objective: 'Search and license-verify editable internet references' })],
    stageStatus: { yamanaka_intake: 'completed' },
    ...extra,
  };
}

export function buildYamanakaVideoV4Graph(adapters: VideoV4Adapters = {}) {
  const runHook = async (stage: string, st: typeof VideoV4Annotation.State) =>
    adapters.onStage ? await adapters.onStage(stage, st) : {};

  const graph = new StateGraph(VideoV4Annotation)
    .addNode('yamanaka_intake', (st) => runYamanakaIntakeNode(st, adapters, runHook))
    .addNode('chunin_reference_search', async (st) => {
      const discovered = adapters.discoverAssets ? await adapters.discoverAssets(st) : {};
      const mergedState: typeof VideoV4Annotation.State = { ...st, ...discovered };
      const allReferences = mergedState.references;
      const referenceValidation = allReferences ? validateChuninReferenceManifest(allReferences) : null;
      if (referenceValidation && !referenceValidation.ok) {
        return {
          ...discovered,
          referenceValidation,
          errorClass: 'invalid_reference_license',
          handoffs: [buildVideoV4Handoff({ task_id: `${st.threadId}:chunin_fail`, source_agent: 'yamanaka:chunin', target_agent: 'yamanaka', objective: 'Reject non-editable or incomplete internet reference metadata', status: 'rejected', error: referenceValidation.errors.join('; ') })],
          stageStatus: { chunin_reference_search: 'failed' },
        };
      }
      const extra = await runHook('chunin_reference_search', mergedState);
      persistV4Checkpoint(adapters.checkpointDir, mergedState, 'chunin_reference_search');
      return {
        ...discovered,
        referenceValidation,
        handoffs: [buildVideoV4Handoff({ task_id: `${st.threadId}:chunin_done`, source_agent: 'yamanaka:chunin', target_agent: 'yamanaka', objective: 'Deliver verified editable internet references for Yamanaka adaptation' })],
        stageStatus: { chunin_reference_search: 'completed' },
        ...extra,
      };
    })
    .addNode('ino_image_prep', async (st) => {
      const extra = await runHook('ino_image_prep', st);
      return {
        handoffs: [buildVideoV4Handoff({ task_id: `${st.threadId}:ino`, source_agent: 'yamanaka:ino', target_agent: 'yamanaka', objective: 'Deterministic SVG rig & biome hash lock (no vision API)' })],
        stageStatus: { ino_image_prep: 'completed' },
        ...extra,
      };
    })
    .addNode('inoichi_story_plan', async (st) => {
      const storyValidation = st.storySpec ? validateStorySpecV4(st.storySpec) : null;
      if (storyValidation && !storyValidation.ok) {
        return { storyValidation, errorClass: 'invalid_input', stageStatus: { inoichi_story_plan: 'failed' } };
      }
      const extra = await runHook('inoichi_story_plan', st);
      return {
        storyValidation,
        handoffs: [buildVideoV4Handoff({ task_id: `${st.threadId}:inoichi`, source_agent: 'yamanaka:inoichi', target_agent: 'yamanaka', objective: 'Verify contiguous StorySpecV4 shots and speaker coverage' })],
        stageStatus: { inoichi_story_plan: 'completed' },
        ...extra,
      };
    })
    .addNode('yamanaka_coordinate', async (st) => {
      const extra = await runHook('yamanaka_coordinate', st);
      persistV4Checkpoint(adapters.checkpointDir, st, 'yamanaka_coordinate');
      return {
        handoffs: [buildVideoV4Handoff({ task_id: `${st.threadId}:sai`, source_agent: 'yamanaka', target_agent: 'yamanaka:sai', objective: 'Dispatch v4 multi-speaker audio and biome GPU render' })],
        stageStatus: { yamanaka_coordinate: 'completed' },
        ...extra,
      };
    })
    .addNode('sai_audio_master', async (st) => {
      const audioOut = adapters.masterAudio ? await adapters.masterAudio(st) : {};
      const hookState: typeof VideoV4Annotation.State = { ...st, ...audioOut };
      const extra = await runHook('sai_audio_master', hookState);
      persistV4Checkpoint(adapters.checkpointDir, hookState, 'sai_audio_master');
      return { ...audioOut, stageStatus: { sai_audio_master: 'completed' }, ...extra };
    })
    .addNode('sai_visual_render', async (st) => {
      const visualOut = adapters.renderVisual ? await adapters.renderVisual(st) : {};
      const hookState = { ...st, ...visualOut };
      const extra = await runHook('sai_visual_render', hookState);
      persistV4Checkpoint(adapters.checkpointDir, hookState, 'sai_visual_render');
      return {
        ...visualOut,
        handoffs: [buildVideoV4Handoff({ task_id: `${st.threadId}:qa`, source_agent: 'yamanaka:sai', target_agent: 'yamanaka:inojin', objective: 'Submit v4 render, water wakes, and contact sheet for QA' })],
        stageStatus: { sai_visual_render: 'completed' },
        ...extra,
      };
    })
    .addNode('inojin_qa_review', async (st) => {
      const extra = await runHook('inojin_qa_review', st);
      const inject = st.injectedDefectStage && st.remediationAttempts === 0 ? st.injectedDefectStage : null;
      const passed = extra.qaPassed !== undefined ? extra.qaPassed : !inject;
      persistV4Checkpoint(adapters.checkpointDir, st, 'inojin_qa_review');
      return {
        qaPassed: passed,
        affectedStage: inject || extra.affectedStage || null,
        targetShot: inject ? (st.injectedTargetShot ?? null) : (extra.targetShot ?? null),
        handoffs: [buildVideoV4Handoff({ task_id: `${st.threadId}:verdict`, source_agent: 'yamanaka:inojin', target_agent: 'yamanaka', objective: 'Evidence-based v4 QA gate', status: passed ? 'completed' : 'rejected' })],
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
    .addConditionalEdges('yamanaka_intake', routeV4AfterIntake, ['chunin_reference_search', 'yamanaka_fail'])
    .addConditionalEdges('chunin_reference_search', routeV4AfterChunin, ['inoichi_story_plan', 'ino_image_prep', 'yamanaka_fail'])
    .addEdge('inoichi_story_plan', 'yamanaka_coordinate')
    .addEdge('ino_image_prep', 'yamanaka_coordinate')
    .addConditionalEdges('yamanaka_coordinate', routeV4AfterCoord, ['sai_audio_master', 'yamanaka_fail'])
    .addEdge('sai_audio_master', 'sai_visual_render')
    .addEdge('sai_visual_render', 'inojin_qa_review')
    .addConditionalEdges('inojin_qa_review', routeV4AfterInojinReview, ['yamanaka_delivery', 'targeted_remediation', 'yamanaka_fail'])
    .addConditionalEdges('targeted_remediation', routeV4AfterRemediation, ['sai_audio_master', 'sai_visual_render', 'inoichi_story_plan'])
    .addEdge('yamanaka_delivery', END)
    .addEdge('yamanaka_fail', END);

  return graph.compile({ checkpointer: new MemorySaver() });
}
