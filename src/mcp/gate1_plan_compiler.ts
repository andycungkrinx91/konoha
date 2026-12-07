'use strict';

import * as path from 'node:path';
import {
  BUILD_FRAMEWORKS,
  DESIGN_BRIEF_FIELDS,
  inferDomainHints,
  type FrameworkSpec
} from './build_spec_common';
import { readPlanArtifact } from './gate_payload';
import { WORKSPACE_PLAN_MARKER, readWorkspacePlanFile } from './workspace_plan';

export interface GatePlanTask {
  id: string;
  agent: string;
  task: string;
  content?: string;
  status: string;
  priority?: string;
  parallel_group?: string;
}

export interface CompileGate1PlanInput {
  prompt: string;
  selectedAgent?: string;
  executionTrack?: string;
  routedSkills?: string[];
  parallelWorkstreams?: Array<{ agent?: string; domain?: string; task?: string; parallel_group?: string }>;
  existingTasks?: GatePlanTask[];
  projectPath?: string;
  refinement?: string;
  iteration?: number;
}

export interface CompiledGate1Plan {
  planMarkdown: string;
  tasks: GatePlanTask[];
  framework: string | null;
  projectTitle: string;
}

const INVOCATION_PREFIX_RE = /^(?:\/?konoha\b|\/?@(?:sannin|kage|genin|jonin|anbu|chunin|akatsuki|tokubetsu[-_]jonin|yamanaka)\b)\s*/i;

export function cleanGoalPrompt(rawPrompt: unknown): string {
  let text = String(rawPrompt ?? '').replace(/\s+/g, ' ').trim();
  while (INVOCATION_PREFIX_RE.test(text)) {
    text = text.replace(INVOCATION_PREFIX_RE, '').trim();
  }
  return text;
}

export function extractProjectTitle(goal: string): string {
  const quoted = /(?:with\s+name|named|called|title)\s+[`"']([^`"']{2,80})[`"']/i.exec(goal);
  if (quoted && quoted[1]) return quoted[1].trim();
  const unquoted = /(?:with\s+name|named|called)\s+([A-Z][A-Za-z0-9 &_-]{1,60}?)(?=\s+(?:with|using|for|that|which|and|in|on)\b|[.,;!?]|$)/i.exec(goal);
  if (unquoted && unquoted[1]) return unquoted[1].trim();
  const clean = goal.replace(/^(?:please\s+)?(?:build|create|make|develop|implement|fix|refactor|audit|write)\s+(?:a\s+|an\s+|new\s+)?/i, '').trim();
  return clean.length > 72 ? `${clean.slice(0, 69)}...` : (clean || 'Konoha Task');
}

export function detectFrameworkSpec(goal: string, agent: string): FrameworkSpec | null {
  const lower = goal.toLowerCase();
  if (/\b(?:next\.?js|nextjs)\b/.test(lower)) return BUILD_FRAMEWORKS.next;
  if (/\b(?:sveltekit|svelte\s*5|svelte)\b/.test(lower)) return BUILD_FRAMEWORKS.svelte;
  if (/\b(?:nuxt\.?js|nuxt|vue\s*3|vuejs)\b/.test(lower)) return BUILD_FRAMEWORKS.nuxt;
  if (/\b(?:angular|ng\s+signals)\b/.test(lower)) return BUILD_FRAMEWORKS.angular;
  if (/\breact\b/.test(lower) && /\b(?:website|web\s*app|store|landing|frontend|ui|portal|dashboard)\b/.test(lower)) {
    return BUILD_FRAMEWORKS.next;
  }
  if (agent === 'jonin' && /\b(?:website|web\s*app|store|landing\s*page|frontend|ecommerce|e-commerce|shop)\b/.test(lower)) {
    return BUILD_FRAMEWORKS.next;
  }
  return null;
}

function _extractExplicitRequirements(goal: string): string[] {
  const reqs: string[] = [];
  const lower = goal.toLowerCase();

  const itemCount = /\b(\d{1,4})\s+(?:sample\s+|dummy\s+|mock\s+)?(products?|items?|listings?|articles?|posts?|courses?|recipes?|properties|cars|services)\b/i.exec(goal);
  if (itemCount) {
    reqs.push(`Seed a typed dataset of ${itemCount[1]} realistic ${itemCount[2].toLowerCase()} with structured metadata, categories, pricing/attributes, and zero broken media.`);
  }
  if (/\bqris\b/i.test(lower)) {
    const isDummy = /\b(?:dummy|mock|simulat\w*|sandbox|demo)\b/i.test(lower);
    reqs.push(
      isDummy
        ? 'Implement a complete dummy/simulated QRIS payment flow (order summary, generated QRIS payload/QR visual, countdown timer, simulated payment confirmation state, and receipt view).'
        : 'Implement a QRIS payment flow with explicit order summary, QR payload rendering, status state transitions, and payment confirmation.'
    );
  } else if (/\b(?:checkout|payment|cart|stripe|midtrans|xendit)\b/i.test(lower)) {
    reqs.push('Implement the requested cart/checkout and payment interaction flow with deterministic state transitions and clear validation feedback.');
  }
  if (/\b(?:search|filter|sort|categor(?:y|ies))\b/i.test(lower) || /\b(?:store|shop|catalog|ecommerce|e-commerce)\b/i.test(lower)) {
    reqs.push('Provide interactive catalog browsing with category filtering, search, sorting, and detail/quick-view interactions.');
  }
  if (/\b(?:auth|login|signup|register|rbac|jwt|oauth)\b/i.test(lower)) {
    reqs.push('Implement secure authentication/authorization boundaries with input validation and protected routes.');
  }
  if (/\b(?:api|backend|database|postgres|sqlite|prisma|drizzle|webhook)\b/i.test(lower)) {
    reqs.push('Design typed API endpoints, schema/data persistence, error handling, and contract tests.');
  }
  if (/\b(?:pentest|security|audit|owasp|vulnerability|red[- ]?team|blue[- ]?team)\b/i.test(lower)) {
    reqs.push('Run structured threat/vulnerability analysis, static & dynamic verification, and remediation checks.');
  }
  if (/\b(?:doc|docs|documentation|manual|pdf|pptx|xlsx|docx|diagram)\b/i.test(lower)) {
    reqs.push('Produce publication-grade documentation/artifacts verified against the actual codebase.');
  }

  return reqs;
}

function _buildSlug(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return slug || 'konoha-app';
}

export function isRawPromptTaskStub(tasks: unknown, rawPrompt: string): boolean {
  if (!Array.isArray(tasks) || tasks.length === 0) return true;
  if (tasks.length > 1) return false;
  const only = tasks[0] as Record<string, unknown> | null;
  if (!only || typeof only !== 'object') return true;
  const desc = cleanGoalPrompt(only.task || only.content || '');
  const goal = cleanGoalPrompt(rawPrompt);
  if (!desc) return true;
  if (desc === goal) return true;
  return String(only.id || '') === 'task_1' && desc.toLowerCase() === goal.toLowerCase();
}

function _finalizeTasks(tasks: GatePlanTask[], agent: string, refinement: string): GatePlanTask[] {
  if (refinement) {
    tasks.splice(2, 0, {
      id: 'task_refinement',
      agent,
      task: `Apply Gate 1 user refinement: ${refinement}`,
      status: 'pending',
      priority: 'high'
    });
  }
  return tasks.map((t) => ({ ...t, content: t.task }));
}

function _buildFrontendTasks(
  title: string,
  fw: FrameworkSpec,
  requirements: string[],
  refinement: string
): GatePlanTask[] {
  const slug = _buildSlug(title);
  const reqSummary = requirements.length > 0
    ? requirements.join(' ')
    : `Implement the core domain features and pages for ${title}.`;
  const tasks: GatePlanTask[] = [
    {
      id: 'task_1',
      agent: 'jonin',
      task: `Scaffold ${fw.display} workspace (${slug}), author the Design Brief (${DESIGN_BRIEF_FIELDS.slice(0, 4).join(', ')}), and configure semantic design tokens & Tailwind/CSS theme.`,
      status: 'pending',
      priority: 'high'
    },
    {
      id: 'task_2',
      agent: 'jonin',
      task: `Implement domain data models, state management, and core application features: ${reqSummary}`,
      status: 'pending',
      priority: 'high'
    },
    {
      id: 'task_3',
      agent: 'jonin',
      task: `Call konoha.build_from_text first; build 4-gradient color system (--grad-1..--grad-4, --grad-mesh, --grad-ambient across dark and light — never screen-washout on light), Full Glassmorphism across all & nested cards, Light/Dark/System theme toggle (data-theme-toggle, localStorage, zero-FOUC head script, --header-scrolled-bg/--header-scrolled-fg), compact frosted desktop nav + mobile-only frosted Bottom Menu Dock (data-bottom-dock, md:hidden, pb-20, >=44px — zero hamburger drawer), >=4-slide 3D Hero Carousel (aria-roledescription="carousel", perspective: 1200px), THREE.Timer + PCFShadowMap (ban THREE.Clock & PCFSoftShadowMap), <html data-scroll-behavior="smooth">, Phosphor icons only (never lucide-*), and report via konoha.report_from_agent listing UI files.`,
      status: 'pending',
      priority: 'high'
    },
    {
      id: 'task_4',
      agent: 'jonin',
      task: `Add automated smoke & Playwright UI tests (375/768/1440 viewports), verify real-time live builder via \`konoha dev --once\`, and pass ${fw.validation.join(' + ')} with 0 errors and 0 warnings.`,
      status: 'pending',
      priority: 'medium'
    },
    {
      id: 'task_5',
      agent: 'kage',
      task: 'Run Zero-AI-Slop scan (`aislop scan --changes`), security & dependency audit, and Kage final delivery gate (>= 98% confidence).',
      status: 'pending',
      priority: 'medium'
    }
  ];
  return _finalizeTasks(tasks, 'jonin', refinement);
}

function _buildEngineeringTasks(
  goal: string,
  leadAgent: string,
  parallelWorkstreams: CompileGate1PlanInput['parallelWorkstreams'],
  refinement: string
): GatePlanTask[] {
  const workstreams = Array.isArray(parallelWorkstreams) ? parallelWorkstreams : [];
  if (workstreams.length > 1) {
    const tasks: GatePlanTask[] = workstreams.map((ws, idx) => {
      const text = ws.task || `Implement ${ws.domain || ws.agent || 'slice'} requirements for: ${goal}`;
      return {
        id: `task_${idx + 1}`,
        agent: ws.agent || leadAgent,
        task: text,
        content: text,
        status: 'pending',
        priority: 'high',
        parallel_group: ws.parallel_group || 'parallel_group_1'
      };
    });
    tasks.push({
      id: `task_${tasks.length + 1}`,
      agent: 'kage',
      task: 'Integrate slices, run automated tests, `aislop scan --changes`, and complete Kage final delivery review (>= 98% confidence).',
      content: 'Integrate slices, run automated tests, `aislop scan --changes`, and complete Kage final delivery review (>= 98% confidence).',
      status: 'pending',
      priority: 'medium'
    });
    return tasks;
  }

  const tasks: GatePlanTask[] = [
    {
      id: 'task_1',
      agent: 'genin',
      task: `Inspect target workspace architecture, entrypoints, dependencies, and existing tests for: ${goal}`,
      status: 'pending',
      priority: 'high'
    },
    {
      id: 'task_2',
      agent: leadAgent,
      task: `Implement the requested changes cleanly within layer and security boundaries: ${goal}`,
      status: 'pending',
      priority: 'high'
    },
    {
      id: 'task_3',
      agent: leadAgent,
      task: `Add or update automated unit/integration tests covering happy paths, edge cases, and regressions for: ${goal}`,
      status: 'pending',
      priority: 'high'
    },
    {
      id: 'task_4',
      agent: 'kage',
      task: `Verify build, typecheck, lint, tests (0 errors / 0 warnings), \`aislop scan --changes\` (0 findings), and Kage delivery gate (>= 98% confidence) for: ${goal}`,
      status: 'pending',
      priority: 'medium'
    }
  ];
  return _finalizeTasks(tasks, leadAgent, refinement);
}

export function compileGate1ActionPlan(input: CompileGate1PlanInput): CompiledGate1Plan {
  const goal = cleanGoalPrompt(input.prompt);
  const rawLead = String(input.selectedAgent || '').trim().toLowerCase();
  const leadAgent = (!rawLead || rawLead === 'sannin' || rawLead === 'auto') ? 'anbu' : rawLead;
  const track = String(input.executionTrack || 'full_sdlc').trim();
  const title = extractProjectTitle(goal);
  const fw = detectFrameworkSpec(goal, leadAgent);
  const requirements = _extractExplicitRequirements(goal);
  const domainHints = inferDomainHints(goal);
  const refinement = String(input.refinement || '').trim();
  const skillsList = Array.isArray(input.routedSkills)
    ? input.routedSkills.filter((s) => typeof s === 'string' && s.trim()).slice(0, 8)
    : [];

  const preserveExisting = Array.isArray(input.existingTasks)
    && input.existingTasks.length > 1
    && !refinement;
  const tasks: GatePlanTask[] = preserveExisting
    ? (input.existingTasks as GatePlanTask[]).map((t, i) => ({
      id: String(t.id || `task_${i + 1}`),
      agent: String(t.agent || leadAgent),
      task: cleanGoalPrompt(t.task || t.content || '') || `Execute step ${i + 1}`,
      content: cleanGoalPrompt(t.task || t.content || '') || `Execute step ${i + 1}`,
      status: String(t.status || 'pending'),
      ...(t.parallel_group ? { parallel_group: t.parallel_group } : {})
    }))
    : (fw
      ? _buildFrontendTasks(title, fw, requirements, refinement)
      : _buildEngineeringTasks(goal, leadAgent, input.parallelWorkstreams, refinement));

  const sections: string[] = [];

  const overviewLines = [
    `## Overview & Goal`,
    `- **Project / Scope:** ${title}`,
    `- **Objective:** ${goal}`,
    `- **Lead Specialist:** \`@${leadAgent}\` (Track: \`${track}\`)`,
    ...(input.projectPath ? [`- **Target Workspace:** \`${input.projectPath}\``] : []),
    ...(domainHints.length > 0 ? [`- **Domain Signals:** ${domainHints.join(', ')}`] : []),
    ...(skillsList.length > 0 ? [`- **Matched Skills:** ${skillsList.map((s) => `\`${s}\``).join(', ')}`] : []),
    ...(requirements.length > 0 ? ['', '### Explicit Requirements', ...requirements.map((r) => `- ${r}`)] : [])
  ];
  sections.push(overviewLines.join('\n'));

  if (fw) {
    const slug = _buildSlug(title);
    const scaffoldCmd = fw.scaffold_command.replace('<project-name>', slug);
    sections.push([
      `## Architecture & Tech Stack`,
      `- **Framework:** ${fw.display} (\`${fw.canonical}\`)`,
      `- **Scaffolding:** \`${scaffoldCmd}\``,
      `- **Routing:** ${fw.routing}`,
      `- **Required Scripts:** ${fw.required_scripts.map((s) => `\`${s}\``).join(', ')}`,
      `- **Modern UI/UX & Motion Standard:** Always call \`konoha.build_from_text\` (or \`build_from_source\`) first and \`konoha.report_from_agent\` listing all UI files. Enforce: 4-gradient color system (\`--grad-1..--grad-4\`, \`--grad-mesh\`, \`--grad-ambient\` across ambient canvas, mesh, hero, and accent surfaces — never flat shells or \`screen\` washout on light), Full Glassmorphism surfaces (\`backdrop-filter: blur(18px) saturate(180%)\`, translucent rgba tokens, 1px hairline borders, specular inner-glow, WCAG AA >= 4.5:1), Light/Dark/System theme toggle (\`data-theme-toggle\`, \`['light', 'dark', 'system']\`, \`localStorage\`, zero-FOUC \`<head>\` script, \`[data-theme="dark"]\`/\`[data-theme="light"]\`, \`--header-scrolled-bg\`/\`--header-scrolled-fg\`), compact frosted desktop nav (\`14px-16px\`, \`44px\`) PLUS mobile-only frosted Bottom Menu Dock (\`data-bottom-dock\`, \`md:hidden\`, \`pb-20\` safe-area, zero hamburger drawers), >=4-slide 3D Hero Carousel (\`aria-roledescription="carousel"\`, \`perspective: 1200px\`), \`THREE.Timer\` + \`PCFShadowMap\` (ban \`THREE.Clock\` & \`PCFSoftShadowMap\`), \`<html data-scroll-behavior="smooth">\` on smooth-scroll Next.js shells, Phosphor icons (never \`lucide-*\`), zero emojis, and \`Build by konoha\` footer + meta.`,
      `- **Live Preview:** Launch real-time builder with \`konoha dev\` (\`konoha run dev\` / \`pnpm dev\`) with automatic browser guards in headless/CI/Docker environments.`
    ].join('\n'));

    sections.push([
      `## Implementation Phases`,
      `1. **Phase 1 — Architecture & Design System:** Author the Design Brief, call \`konoha.build_from_text\`, scaffold the ${fw.display} app, configure semantic 4-gradient palette tokens (\`--grad-1..--grad-4\`, \`--grad-mesh\`, \`--grad-ambient\`), Light/Dark/System \`[data-theme]\` + scrolled header tokens + zero-FOUC \`<head>\` script, full glassmorphism tokens, typography, WCAG AA contrast (>= 4.5:1), and layout shell with \`<html data-scroll-behavior="smooth">\`.`,
      `2. **Phase 2 — Domain Data & Core Features:** Implement typed data modules and interactive user flows requested in the goal${requirements.length > 0 ? ' (catalog/data seeding, filtering, and payment/checkout flows as specified)' : ''}.`,
      `3. **Phase 3 — Interactive UI, Navigation, Motion & 3D:** Build visible 4-gradient layers, full glassmorphism on all & nested cards, working \`data-theme-toggle\` (Light/Dark/System), compact frosted desktop nav + mobile-only \`data-bottom-dock\` (zero hamburger drawer), >=4-slide 3D hero carousel (\`aria-roledescription="carousel"\`, \`THREE.Timer\` + \`PCFShadowMap\`), scroll choreography, and responsive 375/768/1440 layouts.`,
      `4. **Phase 4 — Verification & Delivery Gate:** Run automated tests, Playwright browser checks, \`konoha dev --once\`, \`${fw.validation.join('`, `')}\`, \`aislop scan --changes\`, and Kage review.`
    ].join('\n'));
  } else {
    sections.push([
      `## Architecture & Approach`,
      `- **Execution Model:** Plan-first SDLC routed through \`@${leadAgent}\` with Kage delivery verification.`,
      `- **Boundaries:** Preserve existing workspace conventions, keep source files <= 700 lines, avoid destructive commands or unrequested scope changes, and ship automated tests alongside every behavioral change.`
    ].join('\n'));

    sections.push([
      `## Implementation Phases`,
      `1. **Phase 1 — Discovery & Impact Analysis:** Inspect affected modules, contracts, and tests using bounded code-intelligence tools.`,
      `2. **Phase 2 — Core Implementation:** Apply minimal, modular changes addressing the objective with strict type and security hygiene.`,
      `3. **Phase 3 — Automated Testing:** Add/update targeted unit and integration tests covering regressions and edge cases.`,
      `4. **Phase 4 — Verification & Delivery Gate:** Run build, typecheck, lint, test suite, \`aislop scan --changes\`, and Kage review.`
    ].join('\n'));
  }

  sections.push([
    `## Tasks & TODOs`,
    ...tasks.map((t) => `- [ ] **${t.id}** (\`@${t.agent}\`): ${t.task}`)
  ].join('\n'));

  if (fw) {
    sections.push([
      `## Target Deliverables`,
      `- Production-ready ${fw.display} application with \`package.json\` scripts (${fw.required_scripts.map((s) => `\`${s}\``).join(', ')}, \`pnpm test\`).`,
      `- Typed domain data modules, responsive pages, 4-gradient ambient/mesh/hero/accent color system, full glassmorphism UI, Dark/Light/System \`data-theme-toggle\`, compact desktop nav + mobile-only \`data-bottom-dock\`, >=4-slide 3D hero carousel, and zero-warning 3D/scroll runtime.`,
      `- Automated smoke/Playwright verification script wired into the project test runner.`
    ].join('\n'));

    sections.push([
      `## Verification & Acceptance Criteria`,
      `- [ ] ${fw.validation.map((v) => `\`${v}\``).join(' and ')} exit with code 0 (0 errors, 0 warnings).`,
      `- [ ] Automated tests and Playwright responsive checks (375px / 768px / 1440px) pass with 0 console/hydration errors.`,
      `- [ ] \`konoha dev --once\` confirms live HTTP readiness and guarded browser launch.`,
      `- [ ] \`aislop scan --changes\` reports 0 findings (100/100 Healthy) and Kage delivery confidence >= 98%.`
    ].join('\n'));
  } else {
    sections.push([
      `## Target Deliverables`,
      `- Clean, tested implementation fulfilling: ${goal}`,
      `- Regression test coverage verifying the new or fixed behavior.`
    ].join('\n'));

    sections.push([
      `## Verification & Acceptance Criteria`,
      `- [ ] Build, typecheck, lint, and targeted test suite pass with 0 errors and 0 warnings.`,
      `- [ ] \`aislop scan --changes\` reports 0 findings and Kage delivery confidence >= 98%.`
    ].join('\n'));
  }

  if (refinement) {
    const rev = typeof input.iteration === 'number' && input.iteration > 0 ? ` (Revision ${input.iteration})` : '';
    sections.push([
      `## Refinement Applied${rev}`,
      `- **User Feedback:** ${refinement}`,
      `- Updated tasks and acceptance criteria above to reflect this refinement before execution.`
    ].join('\n'));
  }

  return {
    planMarkdown: sections.join('\n\n'),
    tasks,
    framework: fw ? fw.canonical : null,
    projectTitle: title
  };
}

export function ensureCompiledGate1Plan(
  status: Record<string, unknown>,
  taskDir: string,
  projectPath: string,
  options: { prompt?: string; forceRegenerate?: boolean } = {}
): string | null {
  const force = options.forceRegenerate === true;
  if (!force) {
    const existingArtifact = readPlanArtifact(taskDir);
    if (existingArtifact) return null;
    if (typeof status.plan === 'string' && status.plan.trim()) return null;
    const existingWs = readWorkspacePlanFile(projectPath, taskDir);
    if (existingWs && !existingWs.trimStart().startsWith(WORKSPACE_PLAN_MARKER)) {
      return null;
    }
  }

  const rawPrompt = String(options.prompt || status.prompt || '').trim();
  if (!rawPrompt) return null;

  const selectedAgent = String(status.selected_agent || status.assigned_agent || '').trim()
    || (Array.isArray(status.tasks) && status.tasks[0] && typeof (status.tasks[0] as Record<string, unknown>).agent === 'string'
      ? String((status.tasks[0] as Record<string, unknown>).agent)
      : 'anbu');

  const compiled = compileGate1ActionPlan({
    prompt: rawPrompt,
    selectedAgent,
    executionTrack: typeof status.execution_track === 'string' ? status.execution_track : 'full_sdlc',
    routedSkills: Array.isArray(status.routed_skills)
      ? (status.routed_skills as string[])
      : (Array.isArray(status.skills) ? (status.skills as string[]) : []),
    parallelWorkstreams: Array.isArray(status.parallel_workstreams)
      ? (status.parallel_workstreams as CompileGate1PlanInput['parallelWorkstreams'])
      : [],
    existingTasks: Array.isArray(status.tasks) ? (status.tasks as GatePlanTask[]) : [],
    projectPath: projectPath ? path.resolve(projectPath) : '',
    refinement: typeof status.plan_refinement === 'string' ? status.plan_refinement : '',
    iteration: typeof status.plan_rejected_count === 'number' ? status.plan_rejected_count : 0
  });

  status.plan = compiled.planMarkdown;
  if (force || isRawPromptTaskStub(status.tasks, rawPrompt)) {
    status.tasks = compiled.tasks;
  }
  return compiled.planMarkdown;
}
