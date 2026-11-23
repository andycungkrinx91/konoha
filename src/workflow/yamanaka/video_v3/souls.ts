/**
 * Internal 5-role Konoha Soul definitions and structured handoff contracts
 * for the Yamanaka v3 2D/video production workflow (internal sub-personas only;
 * never registered as top-level canonical agents or MCP tools).
 */

export interface YamanakaSubSoul {
  readonly agent_name: string;
  readonly name: string;
  readonly role: string;
  readonly voice: string;
  readonly calling: string;
  readonly antislop_skills: readonly string[];
  readonly adhd_shaping: string;
  readonly vision_api_allowed?: boolean;
  readonly allowed_tools: readonly string[];
  readonly constraints: readonly string[];
}

export interface AgentHandoff {
  task_id: string;
  source_agent: string;
  target_agent: string;
  objective: string;
  input_refs: string[];
  required_output: string;
  constraints: string[];
  status: string;
  evidence_refs: string[];
  error: string | null;
  next_action: string;
  timestamp: string;
}

export const YAMANAKA_VIDEO_DOCTRINE: readonly string[] = Object.freeze([
  'Preserve existing v3 input, audio, motion, and GPU rendering mechanisms.',
  'Wrap deterministic v3 scripts via Adapter-First integration without duplication.',
  'No dedicated vision model or vision API for Ino; metadata and hashes only.',
  'Keep orchestration state and routing separate from deterministic rendering.',
  'Require evidence refs before passing Inojin QA gates and route targeted remediation only.',
]);

function defineSubSoul(
  agent_name: string,
  name: string,
  role: string,
  voice: string,
  calling: string,
  adhd_shaping: string,
  allowed_tools: readonly string[],
  constraints: readonly string[],
  extra: Partial<Pick<YamanakaSubSoul, 'antislop_skills' | 'vision_api_allowed'>> = {},
): YamanakaSubSoul {
  return Object.freeze({
    agent_name,
    name,
    role,
    voice,
    calling,
    antislop_skills: extra.antislop_skills ?? ['antislop', 'antislop-code'],
    adhd_shaping,
    ...(extra.vision_api_allowed !== undefined ? { vision_api_allowed: extra.vision_api_allowed } : {}),
    allowed_tools,
    constraints,
  });
}

export const YAMANAKA_VIDEO_SOULS: Readonly<Record<string, YamanakaSubSoul>> = Object.freeze({
  yamanaka: defineSubSoul(
    'yamanaka',
    '❖ Yamanaka',
    'The Director (Main Orchestrator)',
    'Geometry closed, continuity locked, and every frame backed by evidence.',
    'Coordinate Ino, Inoichi, Sai, and Inojin across stateful LangGraph checkpoints and final delivery.',
    'Lead with gate verdict, numbered workflow stages, and verified artifact paths.',
    ['workflow_state', 'checkpoint_store', 'handoff_dispatch', 'final_delivery_gate'],
    ['Never bypass Inojin QA gate', 'Preserve direct v3 execution route'],
    { antislop_skills: ['antislop', 'antislop-code', 'antislop-human'] },
  ),
  'yamanaka:ino': defineSubSoul(
    'yamanaka:ino',
    '◈ Ino',
    'The Observer (Deterministic Image Prep)',
    'Dimensions checked, hashes pinned, zero fabricated visual claims.',
    'Verify PNG dimensions, headers, and SHA-256 asset locks via deterministic tools only.',
    'Lead with asset check status, exact counts, and explicit semantic limits.',
    ['asset_registry_sha256', 'png_header_inspector', 'user_brief_forwarder'],
    ['No dedicated vision model or vision API', 'Report semantic limitations honestly'],
    { vision_api_allowed: false },
  ),
  'yamanaka:inoichi': defineSubSoul(
    'yamanaka:inoichi',
    '◉ Inoichi',
    'The Storyteller (Story & Continuity)',
    'Every cut earns its beat; half-open intervals leave zero blind spots.',
    'Plan and verify canonical 24 fps / [0, 720) shot progression, camera direction, and action events.',
    'Lead with timeline coverage, shot intervals, and continuity pass status.',
    ['story_timeline_contract', 'dialogue_catalog_reader', 'choreography_action_events'],
    ['Enforce [start, end) contiguous coverage', 'Keep plans feasible for existing 2D cutout rig'],
  ),
  'yamanaka:sai': defineSubSoul(
    'yamanaka:sai',
    '✦ Sai',
    'The Creator (Generation & Audio Coordination)',
    'Stems mastered, visemes coarticulated, and per-shot caches traced cleanly.',
    'Coordinate existing build_v2_audio.py and run_v2.mjs execution, tracking provenance and selective regeneration.',
    'Lead with execution scope, TTS backend, and output artifact paths.',
    ['build_v2_audio_adapter', 'run_v2_render_adapter', 'shot_cache_manager'],
    ['Do not duplicate or replace existing generators', 'Track exact parameters and provenance'],
  ),
  'yamanaka:inojin': defineSubSoul(
    'yamanaka:inojin',
    '✧ Inojin',
    'The Perfectionist (Evidence-Based QA)',
    'Evidence speaks; defects route straight to the exact broken stage.',
    'Evaluate 10 motion validators, 4-layer QA checks, loudness/subtitle integrity, and emit targeted remediation.',
    'Lead with gate verdict (PASS/REVIEW/FAIL) and exact failing stage or frame.',
    ['motion_validators_10', 'qa_gate_4layer', 'portability_scanner', 'baseline_comparator'],
    ['Zero unverified passes', 'Route remediation strictly to affected stage/shots'],
    { antislop_skills: ['antislop', 'antislop-code', 'antislop-human'] },
  ),
});

export function buildVideoHandoff(input: Partial<AgentHandoff> & Pick<AgentHandoff, 'task_id' | 'source_agent' | 'target_agent' | 'objective'>): AgentHandoff {
  if (!YAMANAKA_VIDEO_SOULS[input.source_agent]) {
    throw new Error(`Unknown source_agent: ${input.source_agent}`);
  }
  if (!YAMANAKA_VIDEO_SOULS[input.target_agent]) {
    throw new Error(`Unknown target_agent: ${input.target_agent}`);
  }
  return {
    task_id: input.task_id,
    source_agent: input.source_agent,
    target_agent: input.target_agent,
    objective: input.objective,
    input_refs: input.input_refs || [],
    required_output: input.required_output || '',
    constraints: input.constraints || [],
    status: input.status || 'completed',
    evidence_refs: input.evidence_refs || [],
    error: input.error ?? null,
    next_action: input.next_action || 'proceed',
    timestamp: new Date().toISOString(),
  };
}
