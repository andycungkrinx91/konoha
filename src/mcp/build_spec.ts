'use strict';

import db = require('../db');
import configAccess = require('@konoha/kernel');
import skills = require('./skills');
import * as buildSpecCommon from './build_spec_common';
import * as framerRea from '../workflow/chunin-intel/framer_marketplace_rea';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

export interface BuildTextOptions {
  agentName?: string | null;
  tasteDials?: unknown;
}

interface TextDirectivesOptions {
  displayFramework: string;
  name: string;
  description: string;
  frameworkSpec: ReturnType<typeof buildSpecCommon.validateBuildInput>['frameworkSpec'];
  validatedDials: ReturnType<typeof buildSpecCommon.validateBuildInput>['tasteDials'];
}

function resolveTextSkills(displayFramework: string, agentName: string | null): string[] {
  const rawSkills = agentName ? skills.getAgentSkills(agentName) : null;
  const resolved = rawSkills || skills.getAgentSkills('jonin') || ['jonin-skill'];
  const agentSkills = resolved.map((s) => String(s));

  const fwLower = displayFramework.toLowerCase();
  const basePrefix = fwLower.includes('svelte')
    ? 'svelte'
    : (fwLower.includes('next') || fwLower.includes('react')
      ? 'nextjs'
      : (fwLower.includes('nuxt') ? 'nuxt' : (fwLower.includes('angular') ? 'angular' : null)));

  const frameworkSkills = [
    'jonin-skill/reference-style-design',
    'jonin-skill/tailwind-design-system',
    'jonin-skill/build-directives-manifest',
    'jonin-skill/source-fidelity-directives',
    'jonin-skill/framer-motion-animator',
    'jonin-skill/svg-animation-motion-expert',
    'jonin-skill/web-3d-graphics-expert',
    'jonin-skill/glsl-shader-expert'
  ];
  if (basePrefix) {
    frameworkSkills.push(
      `jonin-skill/${basePrefix}-ui-expert`,
      `jonin-skill/${basePrefix}-code-expert`,
      `jonin-skill/motion-${basePrefix}`
    );
  }
  frameworkSkills.push('jonin-skill/taste-skill-frontend-expert');

  for (const s of frameworkSkills) {
    if (!agentSkills.includes(s)) agentSkills.push(s);
  }
  return agentSkills;
}

function assembleTextDirectives(options: TextDirectivesOptions): string[] {
  const { displayFramework, name, description, frameworkSpec, validatedDials } = options;
  const directives = [
    `Build a dynamic, distinctive, professionally composed ${displayFramework} website named '${name}' from this description: '${description}'.`,
    `Design Brief Mandate: author this brief before any code — ${buildSpecCommon.DESIGN_BRIEF_FIELDS.join(', ')} — then derive art direction, IA, and motion from it. No default page composition.`,
    `Standard Project Scaffolding Command: When scaffolding a fresh project, use the official framework CLI command: '${frameworkSpec.scaffold_command || ''}'.`,
    'Use Taste-Skill references only as a craft checklist after the brief is authored; they are not the design source of truth.',
    'Framer Marketplace Component Discovery & Chunin Playwright REA: Use https://www.framer.com/marketplace/components/ as the primary component discovery source. Have @chunin run Playwright REA on live previews (hover, click, animation, scroll, responsive); never extract protected source or inject Marketplace iframes — recreate natively and record provenance.',
    'Online Design Reference Research: Research online design references via konoha.web_search before coding and draft a reference style board anchored in jonin-skill/reference-style-design to establish domain art direction, spatial depth, lighting, and 3D motion.',
    'Mandatory 3-Agent Collaboration (@jonin + @chunin + @yamanaka): @chunin checks latest stable npm versions & live design refs before scaffolding, @yamanaka produces 1 interactive scroll-driven .glb model (lazy-loaded with static poster fallback, wired via primary_glb_path), and @jonin builds the full application.',
    `Use framework-native routing: ${frameworkSpec.routing}`,
    'Install dependencies cleanly in a fresh independent project package.json (never restrict to or depend on Konoha workspace package.json) with pnpm via rtk (`rtk pnpm add <packages> --silent`) and run every command in validation_commands.',
    'Framework Versions (minimum baseline -> Chunin-verified latest npm targets): Next.js 16.3+ (Next 16.5.0, React 19, custom Tailwind 4.3.5), SvelteKit 2 + Svelte 5 Runes (Svelte 5.60.2 / @sveltejs/kit 3.5.0, scoped <style>), Nuxt 4.3+ (Nuxt 4.7.1, Vue 3.5), Angular 20+ Signals (@angular/core 22.3.2, standalone, SCSS).',
    `Apply Taste-Skill dials: DESIGN_VARIANCE=${validatedDials.design_variance}/10, MOTION_INTENSITY=${validatedDials.motion_intensity}/10, VISUAL_DENSITY=${validatedDials.visual_density}/10, with one-line rationale for each.`,
    'Anti-Template Gate: (1) domain brief authored, (2) sections map to objectives, (3) zero unrequested commerce/SaaS/cart/pricing/testimonials, (4) fresh layout, (5) motion/3D justified, (6) responsive 375/768/1440.',
    'Theme Strategy: implement 3 theme modes (light, dark, and system matching prefers-color-scheme, dark #0c0a0a default), persisted in localStorage with zero-FOUC inline initialization; ZERO emojis or emoticons in UI copy, headings, buttons, badges, or metadata (Phosphor vector icons only).',
    'Required Konoha Branding & Metadata: Render visible footer `Build by konoha` and `<meta name="generator" content="Build by konoha">` in HTML `<head>`.',
    'Real-Time Live Browser Monitoring & Tests: Preview live via `konoha dev` (`konoha run dev` / `pnpm dev`), ship smoke/interaction tests (`pnpm test`), and update the project maintenance skill in Konoha RAG.',
    'Optional Figma/OpenDesign: Honor `*.fig`, `design-tokens.json`, `opendesign.json`, or live Figma/OpenDesign MCP tools when present.',
    'Run Taste-Skill audits: zero em-dash/en-dash, Pre-Flight Check, no repeated section layouts, hero discipline, and brand fidelity.',
    "SSR & Hydration Safety: Interactive client components using localStorage/window/document MUST use 'use client' (Next.js) and a mounted guard for 0 hydration errors.",
    'Essential Dependencies: install icon/utility packages during scaffolding with `rtk pnpm add ... --silent`.',
    ...buildSpecCommon.humanBuiltFingerprintDirectives('build_from_text'),
    ...buildSpecCommon.frameworkStylingDirectives(displayFramework),
    ...buildSpecCommon.unifiedModernUiUxDirectives(displayFramework, 'build_from_text'),
    "Mandatory package.json Scripts Invariant: Provide working 'pnpm dev', 'pnpm lint', 'pnpm build', and 'pnpm start' (plus 'pnpm check' for SvelteKit) with 0 errors, 0 warnings, and ai_slop_clean: true."
  ];
  return Array.from(new Set(directives));
}

function getTextCriticalSkills(fwBase: string | null): string[] {
  const list: Array<string | null> = [
    fwBase ? `jonin-skill/${fwBase}-ui-expert` : null,
    fwBase ? `jonin-skill/${fwBase}-code-expert` : null,
    fwBase ? `jonin-skill/motion-${fwBase}` : null,
    'jonin-skill/framer-motion-animator',
    'jonin-skill/svg-animation-motion-expert',
    'jonin-skill/web-3d-graphics-expert',
    'jonin-skill/glsl-shader-expert',
    'jonin-skill/reference-style-design',
    'jonin-skill/build-directives-manifest',
    'jonin-skill/tailwind-design-system',
    'jonin-skill/taste-skill-frontend-expert'
  ];
  return list.filter((s): s is string => Boolean(s));
}

function safeCloseDb(conn: Database | null): void {
  if (!conn) return;
  try { conn.close(); } catch (_) { /* intentional fallback */ }
}

function loadEmbeddedTextSkills(displayFramework: string): ReturnType<typeof buildSpecCommon.loadSkillContentForBuild> {
  let skillBlocks: ReturnType<typeof buildSpecCommon.loadSkillContentForBuild> = [];
  const fwLower = displayFramework.toLowerCase();
  const fwBase = fwLower.includes('svelte')
    ? 'svelte'
    : (fwLower.includes('next') || fwLower.includes('react')
      ? 'nextjs'
      : (fwLower.includes('nuxt') ? 'nuxt' : (fwLower.includes('angular') ? 'angular' : null)));
  const criticalSkills = getTextCriticalSkills(fwBase);
  let textConn: Database | null = null;
  try {
    textConn = db.getDb();
    skillBlocks = buildSpecCommon.loadSkillContentForBuild(criticalSkills, textConn);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(`[mcp konoha] Error loading skill content for build_from_text: ${msg}\n`);
  } finally {
    safeCloseDb(textConn);
  }
  return skillBlocks;
}

function buildFromText(
  name: string,
  description: string,
  framework: string,
  options: BuildTextOptions | string | null = {},
  legacyTasteDials?: unknown
): string {
  const agentName = (options && typeof options === 'object') ? (options.agentName ?? null) : (typeof options === 'string' ? options : null);
  const tasteDials = (options && typeof options === 'object' && !Array.isArray(options) && options.tasteDials !== undefined)
    ? options.tasteDials
    : legacyTasteDials;

  let frameworkSpec: ReturnType<typeof buildSpecCommon.validateBuildInput>['frameworkSpec'];
  let validatedDials: ReturnType<typeof buildSpecCommon.validateBuildInput>['tasteDials'];
  try {
    const validated = buildSpecCommon.validateBuildInput(name, description, framework, tasteDials);
    frameworkSpec = validated.frameworkSpec;
    validatedDials = validated.tasteDials;
  } catch (exc) {
    const msg = exc instanceof Error ? exc.message : String(exc);
    const res = JSON.stringify({ error: msg });
    skills.logToolCall('build_from_text', `name=${name}, framework=${framework}`, res, agentName);
    return res;
  }

  const displayFramework = frameworkSpec.display;
  const agentSkills = resolveTextSkills(displayFramework, agentName);
  const motion3dBlueprint = framerRea.getFrameworkMotion3dBlueprint(frameworkSpec.canonical);
  const directives = assembleTextDirectives({
    displayFramework, name, description, frameworkSpec, validatedDials
  });
  directives.push(
    `Motion & 3D Stack (${motion3dBlueprint.display}): Use ${motion3dBlueprint.motion_architecture.primary_library} for springs/gestures/layout/scroll and ${motion3dBlueprint.three_d_rendering_approach.primary_stack.join(' + ')} for interactive 3D scenes with shaders, lighting, particles, and GPU disposal.`
  );

  const spec = {
    status: 'success',
    project_name: name,
    framework: frameworkSpec.canonical,
    framework_display: displayFramework,
    mode: 'build_from_text',
    creation_mode: 'build_from_text',
    creation_modes_supported: ['build_from_image', 'build_from_text', 'build_from_source'],
    online_reference_research_required: true,
    chunin_pkg_check_required: true,
    yamanaka_3d_handoff_required: true,
    collaboration_contract: buildSpecCommon.UNIFIED_MODERN_UI_TOKENS.collaboration_contract,
    component_discovery_source: configAccess.getConfigValue('framer_marketplace_url'),
    chunin_playwright_rea_required: true,
    chunin_rea_findings: {
      discovery_source: configAccess.getConfigValue('framer_marketplace_url'),
      target_framework: motion3dBlueprint.framework,
      motion_library: motion3dBlueprint.motion_architecture.primary_library,
      motion_primitives: motion3dBlueprint.motion_architecture.primitives,
      three_d_stack: motion3dBlueprint.three_d_rendering_approach.primary_stack,
      dependencies: motion3dBlueprint.dependencies_and_versions,
      reference_docs: motion3dBlueprint.reference_docs
    },
    framer_licensing_boundaries: {
      evaluate_free_and_paid: true,
      no_protected_source_extraction: true,
      no_iframe_injection: true,
      native_framework_recreation: true
    },
    description,
    design_brief: buildSpecCommon.buildDesignBrief(name, description),
    taste_skill_source: process.env.KONOHA_TASTE_SKILL_DOCS || configAccess.getConfigValue('taste_skill_docs_url'),
    taste_skill_read: 'Reference Taste-Skill craft notes after the design brief is authored; they are a checklist, not the design source.',
    taste_skill_audits: ['em_dash', 'pre_flight', 'section_layout_repetition', 'hero_discipline', 'preservation', 'brand_fidelity', 'zero_ai_slop', 'sdlc_readiness'],
    design_tokens: {
      perspective: '1200px',
      tilt_max: '12deg',
      transition: '300ms',
      entrance: '500ms',
      hero_content_entrance: '600ms',
      ...buildSpecCommon.buildReferenceDesignTokens(),
      generator_meta: '<meta name="generator" content="Build by konoha">',
      footer_signature: 'Build by konoha',
      zero_emoji_policy: true
    },
    directives,
    required_skills: agentSkills,
    skill_load_sequence: agentSkills,
    delegate_constraints: directives,
    taste_dials: validatedDials,
    scaffold_command: frameworkSpec.scaffold_command || '',
    validation_commands: frameworkSpec.validation,
    embedded_skill_content: loadEmbeddedTextSkills(displayFramework)
  };

  const res = JSON.stringify(spec);
  skills.logToolCall('build_from_text', `name=${name}, description=${description}, framework=${framework}`, res, agentName);
  return res;
}

export {
  BUILD_FRAMEWORKS,
  CURATED_FONT_POOL,
  validateBuildInput,
  resolveBuildSourceDir,
  normalizeFrameworkName,
  loadSkillContentForBuild,
  DESIGN_BRIEF_FIELDS,
  buildDesignBrief,
  frameworkSourceSignals
} from './build_spec_common';
export {
  analyzeImageMetadata,
  buildFromSource
} from './build_spec_source';
export { buildFromText };
