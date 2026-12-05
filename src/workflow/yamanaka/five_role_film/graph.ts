/**
 * LangGraph StateGraph wrapper for the Yamanaka 5-role film pipeline inside Konoha workflow domain.
 * Pure workflow layer: communicates only via adapter callbacks and standard fs/child_process (no src/mcp imports).
 */
import * as fs from 'fs';
import * as path from 'path';
import { Annotation, END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import { AgentHandoff, YAMANAKA_VIDEO_DOCTRINE, buildVideoHandoff } from './souls';
import {
  routeAfterInojinReview,
  routeAfterVideoCoord,
  routeAfterVideoIntake,
  routeAfterVideoRemediation,
} from './routing';

export const FiveRoleFilmAnnotation = Annotation.Root({
  threadId: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => '' }),
  soundLanguage: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => 'ja' }),
  translateTo: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => 'id' }),
  skipImagePrep: Annotation<boolean>({ reducer: (x, y) => y ?? x, default: () => false }),
  errorClass: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  qaPassed: Annotation<boolean>({ reducer: (x, y) => y ?? x, default: () => false }),
  remediationAttempts: Annotation<number>({ reducer: (x, y) => (y !== undefined ? y : (x || 0)), default: () => 0 }),
  affectedStage: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  handoffs: Annotation<AgentHandoff[]>({ reducer: (x, y) => (y ? [...(x || []), ...y] : (x || [])), default: () => [] }),
  stageStatus: Annotation<Record<string, string>>({ reducer: (x, y) => ({ ...x, ...y }), default: () => ({}) }),
  injectedDefectStage: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  deliveryStatus: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => 'pending' }),
});

export interface FiveRoleFilmAdapters {
  onStage?: (stage: string, state: typeof FiveRoleFilmAnnotation.State) => Promise<Partial<typeof FiveRoleFilmAnnotation.State>> | Partial<typeof FiveRoleFilmAnnotation.State>;
  checkpointDir?: string;
}

const VALID_SOUND = new Set(['ja', 'en', 'id']);
const VALID_SUB = new Set(['id', 'en', 'ja', 'none']);

export function resolveFilmPipelineEntry(filmRoot?: string): string {
  const base = filmRoot || process.env.KONOHA_FILM_ROOT || path.resolve(process.cwd(), '..', 'konoha-anime-film');
  return path.join(base, 'yamanaka-film', 'run_film.mjs');
}

export function buildFiveRoleFilmGraph(adapters: FiveRoleFilmAdapters = {}) {
  const runHook = async (stage: string, st: typeof FiveRoleFilmAnnotation.State) =>
    adapters.onStage ? await adapters.onStage(stage, st) : {};

  const maybeCheckpoint = (st: typeof FiveRoleFilmAnnotation.State, node: string) => {
    if (!adapters.checkpointDir || !st.threadId) return;
    fs.mkdirSync(adapters.checkpointDir, { recursive: true });
    fs.writeFileSync(
      path.join(adapters.checkpointDir, `${st.threadId}.json`),
      JSON.stringify({ threadId: st.threadId, lastNode: node, doctrine: YAMANAKA_VIDEO_DOCTRINE, stageStatus: st.stageStatus }, null, 2),
    );
  };

  const graph = new StateGraph(FiveRoleFilmAnnotation)
    .addNode('yamanaka_intake', async (st) => {
      if (!VALID_SOUND.has(st.soundLanguage) || !VALID_SUB.has(st.translateTo)) {
        return { errorClass: 'invalid_input', stageStatus: { yamanaka_intake: 'failed' }, deliveryStatus: 'failed_invalid_input' };
      }
      const extra = await runHook('yamanaka_intake', st);
      maybeCheckpoint(st, 'yamanaka_intake');
      return {
        handoffs: [buildVideoHandoff({ task_id: `${st.threadId}:plan`, source_agent: 'yamanaka', target_agent: 'yamanaka:inoichi', objective: 'Validate storyboard contract' })],
        stageStatus: { yamanaka_intake: 'completed' },
        ...extra,
      };
    })
    .addNode('ino_image_prep', async (st) => {
      const extra = await runHook('ino_image_prep', st);
      return {
        handoffs: [buildVideoHandoff({ task_id: `${st.threadId}:ino`, source_agent: 'yamanaka:ino', target_agent: 'yamanaka', objective: 'Deterministic image/hash prep (no vision API)' })],
        stageStatus: { ino_image_prep: 'completed' },
        ...extra,
      };
    })
    .addNode('inoichi_story_plan', async (st) => {
      const extra = await runHook('inoichi_story_plan', st);
      return {
        handoffs: [buildVideoHandoff({ task_id: `${st.threadId}:inoichi`, source_agent: 'yamanaka:inoichi', target_agent: 'yamanaka', objective: 'Verify 5-shot [0,720) continuity' })],
        stageStatus: { inoichi_story_plan: 'completed' },
        ...extra,
      };
    })
    .addNode('yamanaka_coordinate', async (st) => {
      const extra = await runHook('yamanaka_coordinate', st);
      maybeCheckpoint(st, 'yamanaka_coordinate');
      return {
        handoffs: [buildVideoHandoff({ task_id: `${st.threadId}:sai`, source_agent: 'yamanaka', target_agent: 'yamanaka:sai', objective: 'Run film audio mastering & render adapters' })],
        stageStatus: { yamanaka_coordinate: 'completed' },
        ...extra,
      };
    })
    .addNode('sai_audio_master', async (st) => {
      const extra = await runHook('sai_audio_master', st);
      maybeCheckpoint(st, 'sai_audio_master');
      return { stageStatus: { sai_audio_master: 'completed' }, ...extra };
    })
    .addNode('sai_visual_render', async (st) => {
      const extra = await runHook('sai_visual_render', st);
      maybeCheckpoint(st, 'sai_visual_render');
      return {
        handoffs: [buildVideoHandoff({ task_id: `${st.threadId}:qa`, source_agent: 'yamanaka:sai', target_agent: 'yamanaka:inojin', objective: 'Submit artifacts for 4-layer QA' })],
        stageStatus: { sai_visual_render: 'completed' },
        ...extra,
      };
    })
    .addNode('inojin_qa_review', async (st) => {
      const extra = await runHook('inojin_qa_review', st);
      const inject = st.injectedDefectStage && st.remediationAttempts === 0 ? st.injectedDefectStage : null;
      const passed = extra.qaPassed !== undefined ? extra.qaPassed : !inject;
      maybeCheckpoint(st, 'inojin_qa_review');
      return {
        qaPassed: passed,
        affectedStage: inject || extra.affectedStage || null,
        handoffs: [buildVideoHandoff({ task_id: `${st.threadId}:verdict`, source_agent: 'yamanaka:inojin', target_agent: 'yamanaka', objective: 'Evidence-based QA gate', status: passed ? 'completed' : 'rejected' })],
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
      deliveryStatus: st.errorClass === 'invalid_input' ? 'failed_invalid_input' : 'failed_qa_budget_exhausted',
      stageStatus: { yamanaka_fail: 'terminated' },
    }))
    .addEdge(START, 'yamanaka_intake')
    .addConditionalEdges('yamanaka_intake', routeAfterVideoIntake, ['inoichi_story_plan', 'ino_image_prep', 'yamanaka_fail'])
    .addEdge('inoichi_story_plan', 'yamanaka_coordinate')
    .addEdge('ino_image_prep', 'yamanaka_coordinate')
    .addConditionalEdges('yamanaka_coordinate', routeAfterVideoCoord, ['sai_audio_master', 'yamanaka_fail'])
    .addEdge('sai_audio_master', 'sai_visual_render')
    .addEdge('sai_visual_render', 'inojin_qa_review')
    .addConditionalEdges('inojin_qa_review', routeAfterInojinReview, ['yamanaka_delivery', 'targeted_remediation', 'yamanaka_fail'])
    .addConditionalEdges('targeted_remediation', routeAfterVideoRemediation, ['sai_audio_master', 'sai_visual_render', 'inoichi_story_plan'])
    .addEdge('yamanaka_delivery', END)
    .addEdge('yamanaka_fail', END);

  return graph.compile({ checkpointer: new MemorySaver() });
}
