'use strict';

/**
 * Inherited-Model Vision-to-DSL Synthesizer for Konoha 3D Pipeline.
 * Production Realistic PBR contracts guarded by Circuit Breaker.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as modelRouter from './model_router';
import * as specSchema from './spec_schema';
import * as promptSynthesizer from './prompt_synthesizer';
import * as creatureSynthesizer from './creature_synthesizer';
import * as specBrief from './spec_brief';
import * as dslParser from './dsl_parser';
import * as visionHelpers from './vision_spec_helpers';
import * as circuitBreaker from '@konoha/kernel';
import * as tokenSampler from '../../token_sampler';

const {
  resolveChatTargets, sendChatMessage, isImageGenerationModel,
  createTargetFailoverState, shouldSkipTarget, recordTargetFailure, isMultimodalRejectionError
} = modelRouter;
const {
  createDefaultSceneSpec, resolveEffectiveArchetype, customizeSpecFromPrompt,
  parseTurnaroundIntent, extractLabelText, stripLabelText
} = specSchema;
const { synthesizeSceneFromPrompt } = promptSynthesizer;
const { parseTailCount } = creatureSynthesizer;
const {
  PROMPT_CACHE_KEY, generateObjectBrief, buildObjectBriefFromAnalysis,
  critiqueRender, normalizeObjectBrief, alignSpecToBriefRatio
} = specBrief;
const { parseKonohaDSL, specToDSL } = dslParser;
const {
  structuralJsonToSpec,
  normalizeSpecNodeMaterials,
  specFromBriefComponents,
  appendDetailPartsForVision,
  toSynthesisSpec,
  toDslSceneSpec
} = visionHelpers;
const { globalCircuitRegistry } = circuitBreaker;
const { countTiktoken } = tokenSampler;

export type SynthesisSpecLike = visionHelpers.SynthesisSpecLike;

export interface SynthesisResult {
  spec: SynthesisSpecLike;
  dsl?: string | null;
  source: string;
  model_used: string;
  fallback_reason?: string;
  tokens: specBrief.TokenTelemetry;
}

function sanitizeError(msg: unknown): string {
  return String(msg || '')
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/\$\$[A-Z0-9_]+:[A-Z0-9_]+\$\$/g, '[REDACTED]')
    .replace(/(?:key|token|auth|bearer|credential)[:\s=]+[^\s,;"']+/gi, '$1: [REDACTED]');
}

let cachedDslSkillPrompt: string | null = null;
function getDslSkillPrompt(): string {
  if (cachedDslSkillPrompt) return cachedDslSkillPrompt;
  const skillCandidates = [
    path.join(__dirname, '..', '..', '..', 'src', 'templates', 'skills', 'yamanaka-skill', 'references', 'konoha-3d-dsl.md'),
    path.join(__dirname, '..', '..', 'templates', 'skills', 'yamanaka-skill', 'references', 'konoha-3d-dsl.md')
  ];
  let skillText = '';
  try {
    const skillPath = skillCandidates.find((p) => fs.existsSync(p));
    if (skillPath) {
      skillText = fs.readFileSync(skillPath, 'utf8');
      skillText = skillText.replace(/^---[\s\S]*?---\n*/, '').trim();
    }
  } catch { /* intentional best-effort fallback: spec generation degrades to the deterministic path */ }

  cachedDslSkillPrompt = `You are Yamanaka, the Konoha elite 3D architectural sculptor and generative shinobi.
You construct complete, production-grade 3D assets strictly adhering to the Konoha 3D mini-DSL skill specification.

=== AUTHORITATIVE KONOHA 3D DSL SKILL SPECIFICATION ===
${skillText}
=== END SKILL SPECIFICATION ===

=== PRODUCTION & PHOTOREALISTIC 3D STUDIO SPECIFICATION CONTRACT ===
1. OUTPUT: Output ONLY the raw Konoha 3D DSL script or clean JSON scene spec. Never include markdown conversational filler.
2. GEOMETRY & CURVATURE:
   - Match the true physical silhouette of the prompted object: use roundedBox + pockets/panels/straps for bags, backpacks, furniture, and electronics; reserve lathe/cylinder strictly for genuinely radially symmetric objects (bottles, cups, wheels, pillars) so non-cylindrical objects never collapse into tapered pots or jars.
   - Always emit canonical dimension keys (width, height, depth, radius, radiusTop, radiusBottom) and construct cohesive, multi-part assemblies with realistic proportions.
3. PHYSICAL MATERIALS (MeshPhysicalMaterial):
   - Full metallic range [0.0, 1.0]: polished chrome, titanium, aluminum, satin gold.
   - Micro-roughness [0.01, 0.98]: smooth optical glass, brushed metals, matte polymer.
   - Clearcoat up to 1.0 for car paint, lacquered carbon fiber, and glazed ceramics.
   - Transmission up to 1.0 with realistic IOR (1.45 to 1.58) for glass and crystals.
   - Emissive glow [0.0, 8.0] for optical sensors, HUD indicators, and laser lines.
4. GROUNDING & SCALE:
   - Lowest part MUST touch ground at y=0 (min_y = 0).
   - Aggregate dimensions must fit inside a 3.0 x 3.0 x 3.0 bounding extent.
   - Symmetrically balanced or dynamically centered around x=0.
5. COMPONENT HIERARCHY:
   - Include 14 to 32 detailed, layered subcomponents (primary hull/body, secondary structural tiers, bevel trims, inset panels/windows, vents, surface hardware, emissive accents, grounded base at y=0). Keep output concise with zero comments.
6. ORGANIC & CREATURE ANATOMY:
   - For creatures/quadrupeds build full anatomy: ribcage, spine, pelvis, neck, skull, muzzle, jaw, eyes (with pupil), ears, and 4 articulated limbs whose paws touch y=0.
   - Every separate tail plume must be its own named node (tail_1 ... tail_N) radially fanned so they never overlap in any orthographic view.
7. MATERIAL EXTENSION: physical materials also accept sheen [0..1], sheenRoughness [0..1], sheenColor hex, and subsurface [0..1] for fur, velvet and skin.
8. If the prompt asks for turnaround / orthographic reference views, include: "turnaround": { "enabled": true, "views": ["front","side","back","top"], "aspectRatio": "16:9", "background": "#d4d4d8", "flatStudioLighting": true, "noShadows": true }.`;

  return cachedDslSkillPrompt;
}

const DSL_SYSTEM_PROMPT = getDslSkillPrompt();

function detectMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.webp') return 'image/webp';
  return 'application/octet-stream';
}

function parseDslOrJson(text: unknown): { spec: SynthesisSpecLike; dsl: string | null } | null {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();

  try {
    const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsedJson = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      if (parsedJson && Array.isArray(parsedJson.nodes) && parsedJson.nodes.length > 0) {
        const structural = structuralJsonToSpec(parsedJson);
        if (structural) return { spec: structural, dsl: null };
      }
      if (parsedJson && parsedJson.nodes) {
        const rawSpec = (parsedJson.spec || parsedJson) as SynthesisSpecLike;
        return {
          spec: normalizeSpecNodeMaterials(rawSpec, (parsedJson.materials || {}) as Record<string, Record<string, unknown>>),
          dsl: null
        };
      }
    }
  } catch { /* intentional best-effort fallback: spec generation degrades to the deterministic path */ }

  try {
    const cleanDsl = trimmed.replace(/^```[a-zA-Z0-9_-]*\n?/m, '').replace(/\n?```$/m, '').trim();
    const dslResult = parseKonohaDSL(cleanDsl);
    const parsedSpec = dslResult && dslResult.spec;
    if (parsedSpec && Array.isArray(parsedSpec.nodes) && parsedSpec.nodes.length > 0) {
      const normalized = normalizeSpecNodeMaterials({
        name: parsedSpec.name,
        archetype: parsedSpec.archetype,
        target_polycount: parsedSpec.target_polycount,
        background: parsedSpec.background,
        camera: parsedSpec.camera && parsedSpec.camera.position && parsedSpec.camera.fov !== undefined && parsedSpec.camera.target
          ? { position: parsedSpec.camera.position, fov: parsedSpec.camera.fov, target: parsedSpec.camera.target }
          : undefined,
        lights: parsedSpec.lights,
        nodes: parsedSpec.nodes.map((n) => ({
          name: n.name,
          geometry: n.geometry || { type: 'box', params: {} },
          material: { ...n.material },
          transform: n.transform || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
        }))
      });
      return { spec: normalized, dsl: cleanDsl };
    }
  } catch { /* intentional best-effort fallback: spec generation degrades to the deterministic path */ }

  return null;
}

function computeTokenTelemetry(
  inputText: string,
  outputText: string,
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number } | null = null
): specBrief.TokenTelemetry {
  if (usage && usage.prompt_tokens !== undefined) {
    const input_tokens = usage.prompt_tokens || 0;
    const output_tokens = usage.completion_tokens || 0;
    const total_tokens = usage.total_tokens || (input_tokens + output_tokens);
    const est_cost_usd = usage.cost || (input_tokens * 0.000003 + output_tokens * 0.000015);
    return { input_tokens, output_tokens, total_tokens, est_cost_usd, token_source: 'provider_usage' };
  }

  const input_tokens = countTiktoken(inputText || '');
  const output_tokens = countTiktoken(outputText || '');
  const total_tokens = input_tokens + output_tokens;
  const est_cost_usd = Number((input_tokens * 0.000003 + output_tokens * 0.000015).toFixed(6));
  return { input_tokens, output_tokens, total_tokens, est_cost_usd, token_source: 'tokenizer_estimate' };
}

function makeFallbackImageResult(archetype: string, name: string, modelUsed: string, reason: string): SynthesisResult {
  return {
    spec: toSynthesisSpec(createDefaultSceneSpec(archetype, name)),
    source: reason === 'No image provided' ? 'procedural_default' : 'procedural_fallback',
    model_used: modelUsed,
    fallback_reason: reason,
    tokens: { input_tokens: 0, output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 }
  };
}

function countTailNodes(spec: SynthesisSpecLike | null | undefined): number {
  if (!spec || !Array.isArray(spec.nodes)) return 0;
  const ids = new Set<string>();
  for (const n of spec.nodes) {
    const m = String(n.name || '').match(/tail[_-]?(\d+)/i);
    if (m) ids.add(m[1]);
  }
  return ids.size;
}

async function enrichSynthesizedSpec(
  prompt: string,
  spec: SynthesisSpecLike,
  name: string,
  targetPolycount: number,
  requestedArchetype: string
): Promise<SynthesisSpecLike> {
  const tailCount = parseTailCount(prompt);
  const nodeCount = spec && Array.isArray(spec.nodes) ? spec.nodes.length : 0;
  const needsCreature = spec && spec.archetype === 'game-creature';
  const sparse = nodeCount < 18 || (tailCount > 1 && countTailNodes(spec) < tailCount);
  if (needsCreature && sparse) {
    const rawRicher = synthesizeSceneFromPrompt(prompt, name, targetPolycount, requestedArchetype);
    if (rawRicher && rawRicher.archetype === 'game-creature' && rawRicher.nodes.length > nodeCount) {
      return toSynthesisSpec(rawRicher);
    }
  }
  if (needsCreature || !spec) return spec;

  const targetArch = String(requestedArchetype || spec.archetype || 'application').toLowerCase();
  if ((!spec.archetype || spec.archetype === 'application') && targetArch !== 'application') {
    spec.archetype = targetArch;
  }
  let baseline: specSchema.TemplateSceneSpec | null = null;
  try {
    baseline = createDefaultSceneSpec(targetArch, name, targetPolycount);
  } catch { /* intentional best-effort fallback: an unknown archetype simply skips the floor */ }
  const floor = baseline && Array.isArray(baseline.nodes) ? baseline.nodes.length : 0;
  if (floor > (spec.nodes?.length || 0)) {
    const baseNodes = spec.nodes || [];
    appendDetailPartsForVision(baseNodes.length + (floor - baseNodes.length), baseNodes);
    spec.nodes = baseNodes;
  }
  return spec;
}

type ChatProgressHandler = NonNullable<Parameters<typeof sendChatMessage>[1]>['onProgress'];

async function tryImageVisionTarget(
  target: modelRouter.ChatTarget,
  ctx: {
    prompt: string;
    name: string;
    targetPolycount: number;
    effectiveArch: string;
    brief: specBrief.ObjectBrief | null;
    userText: string;
    imageBuffer: Buffer;
    mimeType: string;
    requestedModel: string | null;
    circuit: circuitBreaker.CircuitBreaker;
    failover: ReturnType<typeof createTargetFailoverState>;
    chatSender?: typeof sendChatMessage;
    stream?: boolean;
    onProgress?: ChatProgressHandler;
  }
): Promise<SynthesisResult | null> {
  const sendChat = ctx.chatSender || sendChatMessage;
  try {
    const response = await sendChat(target, {
      system: DSL_SYSTEM_PROMPT,
      userText: ctx.userText,
      imageBuffer: ctx.imageBuffer,
      mimeType: ctx.mimeType,
      model: target.model || ctx.requestedModel,
      max_tokens: 12288,
      timeoutMs: 90000,
      cacheKey: PROMPT_CACHE_KEY,
      stream: ctx.stream !== false,
      onProgress: ctx.onProgress
    });
    const parsed = parseDslOrJson(response.text);
    if (parsed) {
      ctx.circuit.recordSuccess();
      const enriched = alignSpecToBriefRatio(
        await enrichSynthesizedSpec(ctx.prompt || ctx.name, parsed.spec, ctx.name, ctx.targetPolycount, ctx.effectiveArch),
        ctx.brief
      );
      return {
        spec: enriched,
        dsl: parsed.dsl,
        source: 'vision',
        model_used: response.model_used,
        tokens: computeTokenTelemetry(ctx.userText, response.text, response.usage as Record<string, number> | null)
      };
    }
  } catch (err) {
    recordTargetFailure(target, err, ctx.failover);
    process.stderr.write(`[vision_spec] Vision target attempt failed: ${sanitizeError((err as Error).message)}\n`);
  }
  return null;
}

async function generateSceneSpecFromImage(
  options: {
    image_path?: string;
    prompt?: string;
    name?: string;
    archetype?: string;
    model?: string | null;
    target_polycount?: number;
    object_brief?: specBrief.ObjectBrief | null;
    reference_analysis?: Record<string, unknown> | null;
    stream?: boolean;
    onProgress?: ChatProgressHandler;
    targetResolver?: (opts: modelRouter.RouterOptions) => modelRouter.ChatTarget[];
    chatSender?: typeof sendChatMessage;
  } & modelRouter.RouterOptions = {}
): Promise<SynthesisResult> {
  const { image_path: imagePath, prompt = '', name = 'HeroModel', archetype = 'application', model: requestedModel = null, target_polycount = 50000, object_brief: brief = null } = options;
  if (!imagePath || !fs.existsSync(imagePath)) return makeFallbackImageResult(archetype, name, 'default', 'No image provided');
  const hasInjectedLlm = Boolean(options.chatSender || options.targetResolver);
  const circuit = globalCircuitRegistry.getOrCreate('yamanaka-llm-synthesis', 3, 60);
  if (!hasInjectedLlm && !circuit.allowRequest()) return makeFallbackImageResult(archetype, name, 'circuit-breaker-open', 'LLM synthesis circuit breaker is OPEN');
  const resolveTargets = options.targetResolver || resolveChatTargets;
  const targets = resolveTargets(options);
  if (targets.length === 0) return makeFallbackImageResult(archetype, name, 'threejs-procedural-engine', 'No vision targets available');

  const effectiveArch = resolveEffectiveArchetype(prompt || name, archetype);
  const refAnalysis = options.reference_analysis && !options.reference_analysis.error ? options.reference_analysis : null;
  const analysisHint = refAnalysis ? ` Reference metrics: height/width ratio ${refAnalysis.height_to_width_ratio}, symmetry ${refAnalysis.symmetry_x_score}, palette ${(Array.isArray(refAnalysis.dominant_colors) ? refAnalysis.dominant_colors : []).join(' ')}.` : '';
  const promptHint = prompt ? ` User Prompt: "${prompt}".` : '';
  const userText = `Examine this reference image.${promptHint} Deconstruct its 3D form, layered subcomponents, PBR materials, and silhouette into a production-grade Konoha 3D DSL script (16-32 nodes). Name: ${name}, Archetype: ${effectiveArch}, Polycount: ${target_polycount}.${analysisHint} Output raw DSL only.`;
  const failover = createTargetFailoverState();
  const ctx = {
    prompt,
    name,
    targetPolycount: target_polycount,
    effectiveArch,
    brief,
    userText,
    imageBuffer: fs.readFileSync(imagePath),
    mimeType: detectMimeType(imagePath),
    requestedModel,
    circuit,
    failover,
    chatSender: options.chatSender,
    stream: options.stream,
    onProgress: options.onProgress
  };
  for (const target of targets) {
    if (isImageGenerationModel(target.model) || shouldSkipTarget(target, failover)) continue;
    const res = await tryImageVisionTarget(target, ctx);
    if (res) return res;
  }
  circuit.recordFailure();
  return makeFallbackImageResult(effectiveArch, name, 'default', 'All vision targets failed or returned invalid DSL');
}

function assembleSpec(
  prompt: string,
  name: string,
  targetPolycount: number,
  ...archArgs: [string, string, (specBrief.ObjectBrief | null)?]
): SynthesisSpecLike {
  const [effectiveArch, requestedArchetype, brief = null] = archArgs;
  const rawSemantic = synthesizeSceneFromPrompt(prompt, name, targetPolycount, requestedArchetype);
  const semanticSpec = rawSemantic ? toSynthesisSpec(rawSemantic) : null;
  const briefSpec = !semanticSpec ? specFromBriefComponents(brief, name, effectiveArch, targetPolycount) : null;
  const fallbackSpec = semanticSpec || briefSpec || toSynthesisSpec(createDefaultSceneSpec(effectiveArch, name));
  if (fallbackSpec && fallbackSpec.nodes && (semanticSpec || briefSpec)) {
    fallbackSpec.archetype = (semanticSpec || briefSpec)?.archetype || effectiveArch;
  }
  customizeSpecFromPrompt(fallbackSpec, prompt);
  if (fallbackSpec) {
    fallbackSpec.__prompt = prompt;
    fallbackSpec.turnaround = parseTurnaroundIntent(prompt, fallbackSpec.turnaround);
    alignSpecToBriefRatio(fallbackSpec, brief);
  }
  return fallbackSpec;
}

function makeScaffoldedResult(fallbackSpec: SynthesisSpecLike, fallbackReason: string): SynthesisResult {
  return {
    spec: fallbackSpec,
    source: 'scaffolded_dsl',
    dsl: specToDSL(toDslSceneSpec(fallbackSpec)),
    model_used: 'scaffolded-dsl-engine',
    fallback_reason: fallbackReason,
    tokens: { input_tokens: 0, output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 }
  };
}

function buildPromptSynthesisUserText(prompt: string, name: string, effectiveArch: string, targetPolycount: number, brief: specBrief.ObjectBrief | null): string {
  const turnaroundIntent = parseTurnaroundIntent(prompt, null);
  const labelText = extractLabelText(prompt);
  const shapePrompt = stripLabelText(prompt);
  const briefBlock = brief
    ? `\nObject Brief (authoritative proportions): ${JSON.stringify({ components: brief.components, real_world_dimensions_m: brief.real_world_dimensions_m, proportions: brief.proportions, materials: brief.materials })}`
    : '';
  const labelBlock = labelText.length
    ? `\nBrand/label text (surface texture text only, never geometry): ${labelText.join(', ')}`
    : '';
  return `Prompt Concept: "${shapePrompt}".${briefBlock}${labelBlock}
Resolved Archetype: ${effectiveArch}
Target Polycount: ${targetPolycount || 50000}
Asset Name: ${name}
Turnaround Reference Requested: ${turnaroundIntent.enabled ? `yes, views ${turnaroundIntent.views.join(', ')} at ${turnaroundIntent.aspectRatio}` : 'no'}

Task: Construct a complete, prompt-faithful, high-fidelity Konoha 3D DSL script (or raw JSON scene spec) that accurately depicts "${shapePrompt}".
Model the exact requested subject with recognizable, named structural subcomponents (for example: for "2 side windows" build two distinct framed windows side-by-side with frames, mullions, sills, and transmissive glass panes; for "glass eye" build a layered spherical sclera, recessed colored iris ring, dark pupil, and clear transmissive cornea dome). Never substitute an unrelated generic box, desk, or screen.
Use realistic curved/chamfered primitives, MeshPhysicalMaterial PBR finishes, and ground min_y = 0.
Output strictly raw Konoha 3D DSL script or JSON scene spec only.`;
}

async function tryPromptSynthesisTarget(
  target: modelRouter.ChatTarget,
  targetIndex: number,
  totalTargets: number,
  ctx: {
    prompt: string;
    name: string;
    targetPolycount: number;
    effectiveArch: string;
    requestedModel: string | null;
    userText: string;
    circuit: circuitBreaker.CircuitBreaker;
    emit: (event: string, payload: Record<string, unknown>) => void;
    brief: specBrief.ObjectBrief | null;
    chatSender?: typeof sendChatMessage;
    attemptErrors: string[];
    failover: ReturnType<typeof createTargetFailoverState>;
    stream?: boolean;
    onProgress?: ChatProgressHandler;
  }
): Promise<SynthesisResult | null> {
  ctx.emit('llm_synthesis_attempt', { model: target.model, attempt: targetIndex + 1, total_targets: totalTargets, provider: target.kind });
  const sendChat = ctx.chatSender || sendChatMessage;
  try {
    const response = await sendChat(target, {
      system: DSL_SYSTEM_PROMPT,
      userText: ctx.userText,
      model: target.model || ctx.requestedModel,
      max_tokens: 12288,
      timeoutMs: 90000,
      cacheKey: PROMPT_CACHE_KEY,
      stream: ctx.stream !== false,
      onProgress: (progress) => {
        ctx.emit('llm_synthesis_progress', { ...progress });
        if (ctx.onProgress) ctx.onProgress(progress);
      }
    });

    const parsed = parseDslOrJson(response.text);
    if (parsed) {
      ctx.circuit.recordSuccess();
      const enriched = alignSpecToBriefRatio(
        await enrichSynthesizedSpec(ctx.prompt, parsed.spec, ctx.name, ctx.targetPolycount, ctx.effectiveArch),
        ctx.brief
      );
      const telem = computeTokenTelemetry(ctx.userText, response.text, response.usage as Record<string, number> | null);
      ctx.emit('llm_synthesis_complete', { model: response.model_used, tokens: telem, nodes: enriched.nodes?.length || 0 });
      return { spec: enriched, dsl: parsed.dsl, source: 'prompt_synthesis', model_used: response.model_used, tokens: telem };
    }
    ctx.attemptErrors.push(`${target.model}: returned unparseable 3D DSL/JSON`);
    ctx.emit('llm_synthesis_invalid', { model: target.model, reason: 'unparseable output' });
  } catch (err) {
    recordTargetFailure(target, err, ctx.failover);
    const safeMsg = sanitizeError((err as Error).message);
    ctx.attemptErrors.push(`${target.model}: ${safeMsg}`);
    ctx.emit('llm_synthesis_error', { model: target.model, reason: safeMsg });
    process.stderr.write(`[vision_spec] Prompt target attempt failed: ${safeMsg}\n`);
  }
  return null;
}

function createActionEmitter(onAction: ((event: string, payload: Record<string, unknown>) => void) | null | undefined): (event: string, payload: Record<string, unknown>) => void {
  return (event, payload) => {
    if (typeof onAction !== 'function') return;
    try { onAction(event, payload); } catch { /* intentional best-effort fallback */ }
  };
}

async function generateSceneSpecFromPrompt(
  prompt: string,
  options: {
    name?: string;
    archetype?: string;
    model?: string | null;
    target_polycount?: number;
    onAction?: ((event: string, payload: Record<string, unknown>) => void) | null;
    offline?: boolean;
    use_llm?: boolean;
    allow_generic_fallback?: boolean;
    object_brief?: specBrief.ObjectBrief | null;
    stream?: boolean;
    onProgress?: ChatProgressHandler;
    targetResolver?: (opts: modelRouter.RouterOptions) => modelRouter.ChatTarget[];
    chatSender?: typeof sendChatMessage;
  } & modelRouter.RouterOptions = {}
): Promise<SynthesisResult> {
  const { name = 'HeroModel', archetype = 'auto', model: requestedModel = null, target_polycount = 50000, onAction = null } = options;
  const effectiveArch = resolveEffectiveArchetype(prompt, archetype);
  const brief = options.object_brief || null;
  const hasInjectedLlm = Boolean(options.chatSender || options.targetResolver);

  if (options.offline === true || options.use_llm === false || (process.env.NODE_ENV === 'test' && !hasInjectedLlm)) {
    const fallbackSpec = assembleSpec(prompt, name, target_polycount, effectiveArch, archetype, brief);
    return {
      spec: fallbackSpec,
      source: 'offline_procedural',
      dsl: specToDSL(toDslSceneSpec(fallbackSpec)),
      model_used: 'offline-procedural-synthesizer',
      tokens: { input_tokens: 0, output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 }
    };
  }
  const emit = createActionEmitter(onAction);

  const circuit = globalCircuitRegistry.getOrCreate('yamanaka-llm-synthesis', 3, 60);
  if (!hasInjectedLlm && !circuit.allowRequest()) {
    const matched = synthesizeSceneFromPrompt(prompt, name, target_polycount, archetype);
    if (!matched && !brief && options.allow_generic_fallback !== true) {
      throw new Error(`3D LLM synthesis circuit breaker is open for "${prompt}". Verify your Text/LLM endpoint (e.g. 9router) is reachable and retry.`);
    }
    const fallbackSpec = assembleSpec(prompt, name, target_polycount, effectiveArch, archetype, brief);
    return {
      spec: fallbackSpec,
      source: 'circuit_breaker_fallback',
      dsl: specToDSL(toDslSceneSpec(fallbackSpec)),
      model_used: 'circuit-breaker-open',
      tokens: { input_tokens: 0, output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 }
    };
  }

  const resolveTargets = options.targetResolver || resolveChatTargets;
  const targets = resolveTargets(options);
  if (targets.length === 0) {
    const matched = synthesizeSceneFromPrompt(prompt, name, target_polycount, archetype);
    if (!matched && !brief && options.allow_generic_fallback !== true) {
      throw new Error(`No active Text/LLM model endpoint configured to synthesize 3D prompt "${prompt}". Configure 9router or an LLM bridge in Settings and retry.`);
    }
    return makeScaffoldedResult(assembleSpec(prompt, name, target_polycount, effectiveArch, archetype, brief), 'No chat targets available');
  }

  const userText = buildPromptSynthesisUserText(prompt, name, effectiveArch, target_polycount, brief);
  const attemptErrors: string[] = [];
  const failover = createTargetFailoverState();
  const ctx = {
    prompt,
    name,
    targetPolycount: target_polycount,
    effectiveArch,
    requestedModel,
    userText,
    circuit,
    emit,
    brief,
    chatSender: options.chatSender,
    attemptErrors,
    failover,
    stream: options.stream,
    onProgress: options.onProgress
  };

  let attemptIdx = 0;
  for (const target of targets) {
    if (isImageGenerationModel(target.model) || shouldSkipTarget(target, failover)) continue;
    const res = await tryPromptSynthesisTarget(target, attemptIdx, targets.length, ctx);
    if (res) return res;
    attemptIdx += 1;
  }
  circuit.recordFailure();

  const matched = synthesizeSceneFromPrompt(prompt, name, target_polycount, archetype);
  if (!matched && !brief && options.allow_generic_fallback !== true) {
    const detail = attemptErrors.length > 0 ? attemptErrors.join('; ') : 'All targets failed or returned invalid DSL';
    emit('llm_synthesis_failed', { prompt, reason: detail });
    throw new Error(`3D LLM synthesis failed for "${prompt}": ${detail}. Check your selected Text/LLM model or 9router service and retry.`);
  }
  return makeScaffoldedResult(assembleSpec(prompt, name, target_polycount, effectiveArch, archetype, brief), 'All targets failed or returned invalid DSL');
}

async function critiqueAndRepairSpec(options: {
  dslScript?: string;
  image_path?: string | null;
  preview_png_path?: string | null;
  model?: string | null;
  stream?: boolean;
  onProgress?: ChatProgressHandler;
  targetResolver?: (opts: modelRouter.RouterOptions) => modelRouter.ChatTarget[];
  chatSender?: typeof sendChatMessage;
} & modelRouter.RouterOptions = {}): Promise<
  | { applied: true; spec: SynthesisSpecLike; dsl: string | null; model_used: string; tokens: specBrief.TokenTelemetry }
  | { applied: false; reason: string }
> {
  const { dslScript = '', image_path: imagePath = null, preview_png_path: previewPngPath = null, model: requestedModel = null } = options;
  if (!dslScript || (!imagePath && !previewPngPath)) return { applied: false, reason: 'Missing inputs for critique' };
  const hasInjectedLlm = Boolean(options.chatSender || options.targetResolver);
  const circuit = globalCircuitRegistry.getOrCreate('yamanaka-llm-synthesis', 3, 60);
  if (!hasInjectedLlm && !circuit.allowRequest()) return { applied: false, reason: 'Circuit breaker is OPEN' };
  const resolveTargets = options.targetResolver || resolveChatTargets;
  const targets = resolveTargets(options);
  if (targets.length === 0) return { applied: false, reason: 'No LLM target for critique' };
  const prevImage = previewPngPath && fs.existsSync(previewPngPath) ? fs.readFileSync(previewPngPath) : null;
  if (!prevImage) return { applied: false, reason: 'Preview image unreadable' };
  const critiquePrompt = `Compare this 3D preview render against reference requirements. Output the complete revised Konoha 3D DSL script only.\nCurrent DSL:\n${String(dslScript || '')}`;
  const textOnlyPrompt = `Review and refine this Konoha 3D DSL script for structural accuracy, proportions, materials, and grounding (min_y = 0) without image attachments. Output the complete revised Konoha 3D DSL script only.\nCurrent DSL:\n${String(dslScript || '')}`;
  const sendChat = options.chatSender || sendChatMessage;
  const failover = createTargetFailoverState();
  for (const target of targets) {
    if (isImageGenerationModel(target.model) || shouldSkipTarget(target, failover)) continue;
    const activeModel = target.model || requestedModel;
    try {
      const response = await sendChat(target, {
        system: DSL_SYSTEM_PROMPT,
        userText: critiquePrompt,
        imageBuffer: prevImage,
        mimeType: 'image/png',
        model: activeModel,
        timeoutMs: 25000,
        stream: options.stream !== false,
        onProgress: options.onProgress
      });
      const parsed = parseDslOrJson(response.text);
      if (parsed) {
        circuit.recordSuccess();
        return {
          applied: true,
          spec: parsed.spec,
          dsl: parsed.dsl,
          model_used: response.model_used,
          tokens: computeTokenTelemetry(critiquePrompt, response.text, response.usage as Record<string, number> | null)
        };
      }
    } catch (err) {
      if (isMultimodalRejectionError(err)) {
        try {
          const textRes = await sendChat(target, {
            system: DSL_SYSTEM_PROMPT,
            userText: textOnlyPrompt,
            model: activeModel,
            timeoutMs: 25000,
            stream: options.stream !== false,
            onProgress: options.onProgress
          });
          const parsedText = parseDslOrJson(textRes.text);
          if (parsedText) {
            circuit.recordSuccess();
            return {
              applied: true,
              spec: parsedText.spec,
              dsl: parsedText.dsl,
              model_used: textRes.model_used,
              tokens: computeTokenTelemetry(textOnlyPrompt, textRes.text, textRes.usage as Record<string, number> | null)
            };
          }
        } catch (textErr) {
          recordTargetFailure(target, textErr, failover);
          process.stderr.write(`[vision_spec] Text-only critique pass failed: ${sanitizeError((textErr as Error).message)}\n`);
          continue;
        }
      } else {
        recordTargetFailure(target, err, failover);
      }
      process.stderr.write(`[vision_spec] Critique pass failed: ${sanitizeError((err as Error).message)}\n`);
    }
  }
  circuit.recordFailure();
  return { applied: false, reason: 'Critique synthesis failed' };
}

export {
  generateObjectBrief,
  buildObjectBriefFromAnalysis,
  critiqueRender,
  normalizeObjectBrief,
  specFromBriefComponents,
  PROMPT_CACHE_KEY,
  DSL_SYSTEM_PROMPT,
  detectMimeType,
  parseDslOrJson,
  structuralJsonToSpec,
  computeTokenTelemetry,
  generateSceneSpecFromImage,
  generateSceneSpecFromPrompt,
  enrichSynthesizedSpec,
  critiqueAndRepairSpec
};
