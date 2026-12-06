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
    `Build a distinctive ${displayFramework} site '${name}': '${description}'.`,
    'Design Brief Mandate: author all 9 design_brief fields before coding; no default page layout.',
    `Scaffold CLI: '${frameworkSpec.scaffold_command || ''}'.`,
    'Taste-Skill references are a post-brief craft checklist, not the design source.',
    'Framer REA: discover components on framer.com/marketplace/components via @chunin Playwright REA; recreate natively (no iframes or protected extraction).',
    'Research design refs via konoha.web_search before coding.',
    `Use framework-native routing: ${frameworkSpec.routing}`,
    'Install deps in fresh independent package.json via `rtk pnpm add <packages> --silent`; pass validation_commands.',
    `Taste-Skill dials: DESIGN_VARIANCE=${validatedDials.design_variance}/10, MOTION_INTENSITY=${validatedDials.motion_intensity}/10, VISUAL_DENSITY=${validatedDials.visual_density}/10.`,
    'Anti-Template Gate: (1) brief authored, (2) sections match goals, (3) zero unrequested commerce/SaaS/cart/pricing/testimonials, (4) fresh layout, (5) motion/3D justified, (6) 375/768/1440.',
    'Live preview via `konoha dev` (`konoha run dev` / `pnpm dev`), ship `pnpm test`, update project skill.',
    'Optional Figma/OpenDesign: honor `*.fig`, `design-tokens.json`, `opendesign.json`, or Figma MCP tools.',
    'Taste-Skill audits: zero em/en-dash, pre-flight, no repeated layouts, hero discipline, brand fidelity.',
    "SSR/Hydration: use `'use client'` + mounted guard around localStorage/window/document in Next.js.",
    ...buildSpecCommon.humanBuiltFingerprintDirectives('build_from_text'),
    ...buildSpecCommon.frameworkStylingDirectives(displayFramework),
    ...buildSpecCommon.unifiedModernUiUxDirectives(displayFramework, 'build_from_text', name),
    `Scripts: 'pnpm dev', 'pnpm lint', 'pnpm build', 'pnpm start'${displayFramework === 'SvelteKit' ? ", 'pnpm check'" : ''} (0 errors/warnings).`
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
    `Motion & 3D (${motion3dBlueprint.display}): ${motion3dBlueprint.motion_architecture.primary_library} + ${motion3dBlueprint.three_d_rendering_approach.primary_stack.join(' + ')}.`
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
    taste_skill_read: 'Craft checklist after design brief is authored.',
    taste_skill_audits: ['em_dash', 'pre_flight', 'section_layout_repetition', 'hero_discipline', 'preservation', 'brand_fidelity', 'zero_ai_slop', 'sdlc_readiness'],
    design_tokens: {
      perspective: '1200px',
      tilt_max: '12deg',
      transition: '300ms',
      entrance: '500ms',
      hero_content_entrance: '600ms',
      ...buildSpecCommon.buildReferenceDesignTokens(name, frameworkSpec.canonical),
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
  DESKTOP_NAV_PATTERNS,
  CARD_MOTION_TYPES,
  FRAMEWORK_CARD_MOTION_SPECS,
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
