'use strict';

import * as path from 'node:path';
import {
  BUILD_FRAMEWORKS,
  DESIGN_BRIEF_FIELDS,
  inferDomainHints,
  pickHeroLayoutPattern,
  resolveFrameworkRoutingRefs,
  type FrameworkSpec,
  type HeroLayoutPatternSpec
} from './build_spec_common';
import { readPlanArtifact } from './gate_payload';
import { WORKSPACE_PLAN_MARKER, isWorkspacePlanOwnedByTask, readWorkspacePlanFile } from './workspace_plan';
import { workflowParseTasks } from './workflow_common';
import {
  buildDomainSpecializedTasks,
  extractPromptRequirementClauses,
  hasNonScaffoldConstraint,
  hasReadOnlyReviewIntent,
  isSecurityAuditIntent,
  normalizeSpecialistId,
  resolveGate1RefinementRouting
} from './gate1_refinement_router';

export interface GatePlanTask {
  id: string;
  agent: string;
  task: string;
  content?: string;
  status: string;
  priority?: string;
  parallel_group?: string;
}

export interface Gate1TriageMetadata {
  intent?: string;
  track?: string;
  risk?: string;
  lead_agent?: string;
  scope?: string;
  dor_ready?: boolean;
  recorded_at?: string;
}

export interface Gate1ExplorationMetadata {
  status?: string;
  rationale?: string;
  findings?: string[];
  files_inspected?: string[];
  recorded_at?: string;
}

export interface Gate1BriefMetadata {
  objective?: string;
  plan_reference?: string;
  architecture_boundaries?: {
    zero_slop?: boolean;
    circuit_breaker_active?: boolean;
    token_budget?: number;
    max_remediations?: number;
  };
  validation_criteria?: string;
}

export interface CompileGate1PlanInput {
  prompt: string;
  selectedAgent?: string;
  executionTrack?: string;
  routedSkills?: string[];
  selectedSkills?: string[];
  activeSkills?: string[];
  triage?: Gate1TriageMetadata | null;
  exploration?: Gate1ExplorationMetadata | null;
  brief?: Gate1BriefMetadata | null;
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
  leadAgent?: string;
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
  const nameLabel = '\\b(?:with\\s+name|named|called|title(?:\\s*(?:is|:))?|(?:(?:site|web(?:site)?|app|project|store|brand)\\s+)?name(?:\\s+(?:of\\s+)?(?:site|web(?:site)?|app|project|store|brand))?\\s*(?:is|:))';
  const quoted = new RegExp(`${nameLabel}\\s+[\`"']([^\`"']{2,80})[\`"']`, 'i').exec(goal);
  if (quoted && quoted[1]) return quoted[1].trim();
  const unquoted = new RegExp(`${nameLabel}\\s+([A-Z0-9][A-Za-z0-9 &_-]{1,60}?)(?=\\s+(?:with|using|for|that|which|and|in|on)\\b|[.,;!?]|$)`, 'i').exec(goal);
  if (unquoted && unquoted[1]) return unquoted[1].trim();
  const clean = goal.replace(/^(?:please\s+)?(?:build|create|make|develop|implement|fix|refactor|audit|write)\s+(?:(?:me|us)\s+)?(?:a\s+|an\s+|the\s+|new\s+)?/i, '').trim();
  return clean.length > 72 ? `${clean.slice(0, 69)}...` : (clean || 'Konoha Task');
}

export function resolveFrontendRoutedRefs(goal: string, agent: string): string[] {
  const fw = _hasBackendOnlyOverride(goal) ? null : detectFrameworkSpec(goal, agent);
  return fw ? resolveFrameworkRoutingRefs(fw.canonical) : [];
}

const BACKEND_OVERRIDE_RE = /\b(?:backend|rest\s+api|graphql|grpc|microservice|database|postgres|sqlite|webhook|cron|cli\s+tool|daemon|worker\s+queue)\b/i;
const EXPLICIT_FRONTEND_TECH_RE = /\b(?:next\.?js|nextjs|sveltekit|svelte\s*5?|nuxt\.?js|nuxt|vue\s*3?|vuejs|angular|react|frontend|ui|landing\s*page|website|web\s*app)\b/i;

function _hasBackendOnlyOverride(goal: string): boolean {
  return BACKEND_OVERRIDE_RE.test(goal) && !EXPLICIT_FRONTEND_TECH_RE.test(goal);
}

export function detectFrameworkSpec(goal: string, agent: string): FrameworkSpec | null {
  if (isSecurityAuditIntent(goal) || hasNonScaffoldConstraint(goal)) return null;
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

  for (const clause of extractPromptRequirementClauses(goal)) {
    if (!reqs.some((r) => r.toLowerCase().includes(clause.toLowerCase().slice(0, 40)))) {
      reqs.push(clause);
    }
  }

  return reqs;
}

function _buildSlug(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return slug || 'konoha-app';
}

function _isSingleRawPromptStub(item: unknown, goalLower: string): boolean {
  if (!item || typeof item !== 'object') return true;
  const rec = item as Record<string, unknown>;
  const desc = cleanGoalPrompt(rec.task || rec.content || '');
  if (!desc) return true;
  if (!goalLower) return false;
  const descLower = desc.toLowerCase();
  if (descLower === goalLower) return true;
  const withoutSlice = descLower.replace(/\s*\([^()]*\bslice\)\s*$/i, '').trim();
  return withoutSlice !== descLower && withoutSlice === goalLower;
}

export function isRawPromptTaskStub(tasks: unknown, rawPrompt: string): boolean {
  if (!Array.isArray(tasks) || tasks.length === 0) return true;
  const goalLower = cleanGoalPrompt(rawPrompt).toLowerCase();
  if (tasks.length === 1) return _isSingleRawPromptStub(tasks[0], goalLower);
  return tasks.every((t) => _isSingleRawPromptStub(t, goalLower));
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
  return tasks;
}

function _buildFrontendTasks(
  title: string,
  fw: FrameworkSpec,
  requirements: string[],
  refinement: string,
  heroLayout: HeroLayoutPatternSpec
): GatePlanTask[] {
  const slug = _buildSlug(title);
  const reqSummary = requirements.length > 0
    ? requirements.join(' ')
    : `Implement the core domain features and pages for ${title}.`;
  const tasks: GatePlanTask[] = [
    {
      id: 'task_1',
      agent: 'jonin',
      task: `Scaffold ${fw.display} workspace (${slug}), author the Design Brief (${DESIGN_BRIEF_FIELDS.slice(0, 4).join(', ')}), apply non-purple 4-gradient tokens (--grad-1..--grad-4, var(--grad-mesh)/var(--grad-ambient), no screen washout), and wire Light/Dark/System [data-theme-toggle] (localStorage + matchMedia prefers-color-scheme, 0-FOUC <head> script, --header-scrolled-bg/--header-scrolled-fg).`,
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
      task: `Call konoha.build_from_text first; ship hero layout [${heroLayout.id}] (carousel optional if multi-slide, >=4 slides when used), Light/Dark/System data-theme-toggle, 4-gradient-system, full-glassmorphism across all/nested cards, banners, carousels, menus & dock, full Motion choreography across cards, banners, carousels, scroll & menu effects (never CSS-only), mobile-only data-bottom-dock, THREE.Timer+PCFShadowMap, Phosphor icons, and report via konoha.report_from_agent.`,
      status: 'pending',
      priority: 'high'
    },
    {
      id: 'task_4',
      agent: 'jonin',
      task: 'Add automated smoke & Playwright responsive UI tests (375/768/1440 viewports) and verify real-time live builder via `konoha dev --once`.',
      status: 'pending',
      priority: 'medium'
    },
    {
      id: 'task_5',
      agent: 'anbu',
      task: `Run framework CLI validation (${fw.validation.join(' + ')}) exiting with code 0 (0 errors and 0 warnings).`,
      status: 'pending',
      priority: 'medium'
    },
    {
      id: 'task_6',
      agent: 'akatsuki',
      task: 'Run `konoha.akatsuki` Blue Mode security audit (CSP, XSS/script-injection hardening, auth/payment validation, `auditErrorSuppression`, 0 High/Critical CVEs).',
      status: 'pending',
      priority: 'high'
    },
    {
      id: 'task_7',
      agent: 'kage',
      task: 'Run Zero-AI-Slop two-step gate (`aislop scan --changes` 100/100, `antislop` 0 findings) and `@advisor` / Kage final delivery gate (>= 98% confidence).',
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

function _appendArchitectureAndPhases(
  sections: string[],
  ctx: {
    fw: FrameworkSpec | null;
    heroLayout: HeroLayoutPatternSpec | null;
    title: string;
    leadAgent: string;
    requirements: string[];
    securityAudit: boolean;
    wantsReport: boolean;
  }
): void {
  const { fw, heroLayout, title, leadAgent, requirements, securityAudit, wantsReport } = ctx;
  if (fw && heroLayout) {
    const slug = _buildSlug(title);
    const scaffoldCmd = fw.scaffold_command.replace('<project-name>', slug);
    sections.push([
      `## Architecture & Tech Stack`,
      `- **Framework:** ${fw.display} (\`${fw.canonical}\`)`,
      `- **Package Manager:** pnpm (use \`pnpm\` exclusively; never \`npm\` or \`yarn\`)`,
      `- **Scaffolding:** \`${scaffoldCmd}\``,
      `- **Routing:** ${fw.routing}`,
      `- **Required Scripts:** ${fw.required_scripts.map((s) => `\`${s}\``).join(', ')}`,
      `- **UI/Motion/3D Contract:** Call \`konoha.build_from_text\` (or \`build_from_source\`) first and \`konoha.report_from_agent\` with all UI files. Apply non-purple 4-gradient color system (\`--grad-1..--grad-4\`, applied \`var(--grad-mesh)\`/\`var(--grad-ambient)\`, no \`background-blend-mode: screen\` washout), Full Glassmorphism (\`backdrop-filter: blur(18px) saturate(180%)\`, 1px hairline border, inset 0 1px 0, WCAG AA >= 4.5:1 across all/nested cards, banners, carousels, menus & dock; ban flat \`bg-white\`/\`bg-[var(--bg-surface)]\`), full Framer Motion choreography (\`motion/react\`, \`motion-v\`, \`svelte/motion\`, \`motion\` across cards, banners, carousels, scroll & menu effects — never CSS-only), Light/Dark/System \`data-theme-toggle\` (\`light|dark|system\`, \`localStorage\`, \`matchMedia\`, 0-FOUC \`<head>\`, \`--header-scrolled-bg\`/\`--header-scrolled-fg\`), compact desktop nav + mobile-only \`data-bottom-dock\` (\`md:hidden\`, \`pb-20\`, zero drawer), creative full-width \`w-full\` hero \`${heroLayout.id}\` (${heroLayout.structure}; multi-slide carousel optional), \`THREE.Timer\` + \`PCFShadowMap\`,${fw.canonical === 'nextjs' ? ' `<html data-scroll-behavior="smooth">`,' : ''} Phosphor icons (no \`lucide-*\`, 0 emojis), and \`Build by konoha\` footer + meta.`,
      `- **Live Preview:** Launch real-time builder with \`konoha dev\` (\`konoha run dev\` / \`pnpm dev\`).`
    ].join('\n'));
    sections.push([
      `## Implementation Phases`,
      `1. **Phase 1 — Architecture & Tokens:** Author Design Brief, call \`konoha.build_from_text\`, scaffold ${fw.display}, wire 4-gradient tokens, uniform glassmorphism surfaces, typography, Light/Dark/System \`data-theme-toggle\` (0-FOUC + scrolled header tokens), and ${fw.canonical === 'nextjs' ? '`<html data-scroll-behavior="smooth">` shell' : 'semantic root layout shell'}.`,
      `2. **Phase 2 — Domain Data & Core Features:** Implement typed data modules and interactive flows${requirements.length > 0 ? ' (catalog/data seeding, filtering, and payment/checkout flows)' : ''}.`,
      `3. **Phase 3 — Hero, Nav, Motion & 3D:** Build creative \`${heroLayout.id}\` full-width \`w-full\` hero, full Motion choreography across cards, banners, carousels, scroll timelines, and menu/dock effects, compact desktop nav + mobile-only \`data-bottom-dock\`, frameless \`THREE.Timer\`/\`PCFShadowMap\` 3D stage, and 375/768/1440 responsive layouts.`,
      `4. **Phase 4 — Verification Gate:** Run tests, Playwright browser checks across light/dark/system, \`konoha dev --once\`, \`${fw.validation.join('`, `')}\`, \`aislop scan --changes\`, and Kage review.`
    ].join('\n'));
    return;
  }
  if (securityAudit) {
    sections.push([
      `## Architecture & Approach`,
      `- **Execution Model:** Authorized non-destructive security audit routed through \`@${leadAgent}\`${wantsReport ? ' with `@tokubetsu-jonin` report generation' : ''} and Kage delivery verification.`,
      `- **Boundaries:** Read-only / non-destructive verification only; zero unrequested scaffolding or fabricated CVEs.`
    ].join('\n'));
    sections.push([
      `## Implementation Phases`,
      `1. **Phase 1 — Reconnaissance & Checks:** Inspect headers, TLS, cookies, stack fingerprint, and OWASP Top-10 exposure.`,
      `2. **Phase 2 — CVE & Risk Mapping:** Correlate detected components against verified CVEs and classify severity + remediation.`,
      `3. **Phase 3 — Artifact Synthesis:** ${wantsReport ? 'Compile findings into the requested publication-grade report.' : 'Summarize verified security findings and remediations.'}`,
      `4. **Phase 4 — Verification & Delivery Gate:** Confirm factual accuracy, \`aislop\` cleanliness, and Kage sign-off (>= 98% confidence).`
    ].join('\n'));
    return;
  }
  if (leadAgent === 'tokubetsu-jonin' || (wantsReport && leadAgent === 'genin')) {
    sections.push([
      `## Architecture & Approach`,
      `- **Execution Model:** Read-only codebase inspection (\`@genin\`) paired with publication-grade documentation/report generation (\`@tokubetsu-jonin\` via \`konoha.document_create\`) and Kage delivery verification.`,
      `- **Boundaries:** Zero unrequested code edits or scaffolding; every file path, symbol, metric, and finding in the artifact must come directly from observed workspace sources.`
    ].join('\n'));
    sections.push([
      `## Implementation Phases`,
      `1. **Phase 1 — Codebase Discovery:** Map workspace structure, entrypoints, dependencies, security/quality hotspots, and test coverage in read-only mode.`,
      `2. **Phase 2 — Evidence Synthesis:** Cross-verify findings, exact file paths, and metrics against source code.`,
      `3. **Phase 3 — Report Generation:** Author the publication-grade artifact with zero AI slop via \`konoha.document_create\`.`,
      `4. **Phase 4 — Verification & Delivery Gate:** Validate factual accuracy, rendering hygiene, and Kage sign-off (>= 98% confidence).`
    ].join('\n'));
    return;
  }
  if (leadAgent === 'genin') {
    sections.push([
      `## Architecture & Approach`,
      `- **Execution Model:** Read-only codebase exploration and technical review routed through \`@genin\` with Kage delivery verification.`,
      `- **Boundaries:** Strictly read-only inspection; zero unrequested code edits, scaffolding, or fabricated symbol claims.`
    ].join('\n'));
    sections.push([
      `## Implementation Phases`,
      `1. **Phase 1 — Discovery & Dependency Mapping:** Map entrypoints, modules, and call flows using bounded code-intelligence tools.`,
      `2. **Phase 2 — Deep Analysis:** Inspect edge cases, architectural boundaries, error handling, and test gaps.`,
      `3. **Phase 3 — Evidence Synthesis:** Compile verified findings with exact file paths and line references.`,
      `4. **Phase 4 — Verification & Delivery Gate:** Confirm factual accuracy and complete Kage review (>= 98% confidence).`
    ].join('\n'));
    return;
  }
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

function _appendDeliverablesAndCriteria(
  sections: string[],
  ctx: {
    fw: FrameworkSpec | null;
    heroLayout: HeroLayoutPatternSpec | null;
    goal: string;
    leadAgent: string;
    securityAudit: boolean;
    wantsReport: boolean;
    targetPath: string | null;
  }
): void {
  const { fw, heroLayout, goal, leadAgent, securityAudit, wantsReport, targetPath } = ctx;
  if (fw && heroLayout) {
    sections.push([
      `## Target Deliverables`,
      `- Production-ready ${fw.display} application with \`package.json\` scripts (${fw.required_scripts.map((s) => `\`${s}\``).join(', ')}, \`pnpm test\`).`,
      `- Typed domain data modules, responsive pages matching the Architecture contract above (hero \`${heroLayout.id}\`, Light/Dark/System \`data-theme-toggle\`, 4-gradient + glass UI, mobile \`data-bottom-dock\`).`,
      `- Automated smoke/Playwright verification script wired into the project test runner.`
    ].join('\n'));
    sections.push([
      `## Verification & Acceptance Criteria`,
      `- [ ] ${fw.validation.map((v) => `\`${v}\``).join(' and ')} exit with code 0 (0 errors, 0 warnings).`,
      `- [ ] Automated tests and Playwright responsive checks (375px / 768px / 1440px) pass with 0 console/hydration errors.`,
      `- [ ] \`konoha dev --once\` confirms live HTTP readiness and guarded browser launch.`,
      `- [ ] \`aislop scan --changes\` reports 0 findings (100/100 Healthy) and Kage delivery confidence >= 98%.`
    ].join('\n'));
    return;
  }
  if (securityAudit) {
    sections.push([
      `## Target Deliverables`,
      `- Verified security assessment and CVE/OWASP findings for: ${goal}`,
      ...(targetPath ? [`- Publication-grade report artifact generated at \`${targetPath}\`.`] : [])
    ].join('\n'));
    sections.push([
      `## Verification & Acceptance Criteria`,
      `- [ ] Every reported vulnerability and CVE is backed by observed tool/scan evidence (zero fabricated claims).`,
      `- [ ] \`aislop scan --changes\` reports 0 findings and Kage delivery confidence >= 98%.`
    ].join('\n'));
    return;
  }
  if (leadAgent === 'tokubetsu-jonin' || (wantsReport && leadAgent === 'genin')) {
    sections.push([
      `## Target Deliverables`,
      `- Verified technical review findings grounded in inspected workspace files for: ${goal}`,
      `- Publication-grade report artifact${targetPath ? ` at \`${targetPath}\`` : ''} generated via \`konoha.document_create\`.`
    ].join('\n'));
    sections.push([
      `## Verification & Acceptance Criteria`,
      `- [ ] Every referenced file, symbol, and metric matches observed workspace state (zero AI slop or fabricated claims).`,
      `- [ ] Kage delivery confidence >= 98% with verified report output.`
    ].join('\n'));
    return;
  }
  if (leadAgent === 'genin') {
    sections.push([
      `## Target Deliverables`,
      `- Evidence-backed codebase review and architectural summary for: ${goal}`
    ].join('\n'));
    sections.push([
      `## Verification & Acceptance Criteria`,
      `- [ ] Every cited file path, symbol, and behavior is verified against read-only tool output.`,
      `- [ ] Kage delivery confidence >= 98%.`
    ].join('\n'));
    return;
  }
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

function _collectUniqueSkills(...sources: Array<unknown>): string[] {
  const out: string[] = [];
  for (const src of sources) {
    if (!Array.isArray(src)) continue;
    for (const item of src) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (trimmed && !out.includes(trimmed)) out.push(trimmed);
      }
    }
  }
  return out;
}

function _appendPreGate1ProvenanceSections(
  sections: string[],
  params: {
    track: string;
    leadAgent: string;
    refinement: string;
    iteration?: number;
    triage?: Gate1TriageMetadata | null;
    exploration?: Gate1ExplorationMetadata | null;
    brief?: Gate1BriefMetadata | null;
    actualSkills: string[];
  }
): void {
  const { track, leadAgent, refinement, iteration, triage, exploration, brief, actualSkills } = params;
  const triageStatus = triage ? 'recorded' : 'pending';
  const explorationStatus = exploration?.status === 'explored'
    ? 'explored'
    : (exploration?.status === 'not_required' ? 'not_required' : 'pending');
  const briefStatus = brief ? 'synthesized' : 'pending';
  const planStatus = refinement
    ? `refined${typeof iteration === 'number' && iteration > 0 ? ` (revision ${iteration})` : ''}`
    : 'compiled (awaiting Gate 1 approval)';

  sections.push([
    `## Phase Provenance`,
    `- **Triage:** ${triageStatus}`,
    `- **Exploration:** ${explorationStatus}`,
    `- **Brief:** ${briefStatus}`,
    `- **Plan:** ${planStatus}`
  ].join('\n'));

  const triageLines: string[] = [`## Triage & Exploration`];
  if (triage) {
    triageLines.push(`- **Intent / Track:** \`${triage.intent || track}\` / \`${triage.track || track}\``);
    if (triage.risk) triageLines.push(`- **Risk:** ${triage.risk}`);
    triageLines.push(`- **Triage Lead Agent:** \`@${triage.lead_agent || leadAgent}\``);
    triageLines.push(`- **DoR Ready:** ${triage.dor_ready !== false ? 'true' : 'false'}`);
  }
  if (exploration) {
    triageLines.push(`- **Exploration Status:** \`${exploration.status || 'not_required'}\``);
    triageLines.push(`- **Rationale:** ${exploration.rationale || 'No rationale recorded.'}`);
    if (Array.isArray(exploration.files_inspected) && exploration.files_inspected.length > 0) {
      triageLines.push(`- **Files Inspected:** ${exploration.files_inspected.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (Array.isArray(exploration.findings) && exploration.findings.length > 0) {
      for (const finding of exploration.findings) {
        triageLines.push(`- **Finding:** ${finding}`);
      }
    }
  } else {
    triageLines.push(`- **Exploration Status:** \`not_required\``);
    triageLines.push(`- **Rationale:** No prior exploration recorded.`);
  }
  sections.push(triageLines.join('\n'));

  if (brief) {
    const ab = brief.architecture_boundaries || {};
    const briefLines: string[] = [
      `## Brief & Architecture Boundaries`,
      `- **Objective:** ${brief.objective || 'Execute engineering workflow according to plan.'}`,
      `- **Architecture Boundaries:** zero_slop=${ab.zero_slop !== false}, circuit_breaker_active=${ab.circuit_breaker_active !== false}, token_budget=${ab.token_budget || 8192}, max_remediations=${ab.max_remediations || 7}`,
      `- **Validation Criteria:** ${brief.validation_criteria || 'All tests pass with 0 errors and 0 warnings.'}`
    ];
    sections.push(briefLines.join('\n'));
  }

  const skillLines: string[] = [`## Routed & Selected Skills`];
  if (actualSkills.length === 0) {
    skillLines.push(`- None required`);
  } else {
    for (const skillName of actualSkills) {
      skillLines.push(`- \`${skillName}\` — Agent: \`@${leadAgent}\` — Rationale: Pre-Gate-1 routed/selected skill for \`${track}\` execution`);
    }
  }
  sections.push(skillLines.join('\n'));
}

export function compileGate1ActionPlan(input: CompileGate1PlanInput): CompiledGate1Plan {
  const goal = cleanGoalPrompt(input.prompt);
  const refinement = String(input.refinement || '').trim();
  const rawLead = String(input.selectedAgent || '').trim().toLowerCase();
  const hasExplicitSpecialist = Boolean(rawLead && rawLead !== 'sannin' && rawLead !== 'auto');
  const backendOnly = _hasBackendOnlyOverride(goal);
  const reviewFallback = hasReadOnlyReviewIntent(goal) ? 'genin' : 'anbu';
  const defaultSpecialist = !backendOnly && detectFrameworkSpec(goal, 'jonin') ? 'jonin' : reviewFallback;
  const rerouted = resolveGate1RefinementRouting(goal, refinement, hasExplicitSpecialist ? rawLead : defaultSpecialist);
  const candidateLead = rerouted.leadAgent;
  const track = String(input.executionTrack || 'full_sdlc').trim();
  const title = extractProjectTitle(goal);
  const fw = (backendOnly || rerouted.nonScaffold || rerouted.securityAudit)
    ? null
    : detectFrameworkSpec(`${goal}\n${refinement}`, candidateLead);
  const requirements = _extractExplicitRequirements(goal);
  const domainHints = inferDomainHints(`${goal}\n${refinement}`);
  const actualPreGate1Skills = _collectUniqueSkills(
    input.routedSkills,
    input.selectedSkills,
    input.activeSkills
  );
  const rawSkills = actualPreGate1Skills;
  const fwRefs = fw ? resolveFrameworkRoutingRefs(fw.canonical) : [];
  const heroLayout = fw ? pickHeroLayoutPattern(title) : null;
  const preserveExisting = Array.isArray(input.existingTasks)
    && input.existingTasks.length > 1
    && !refinement
    && !isRawPromptTaskStub(input.existingTasks, goal);
  const useFrontendTasks = !preserveExisting && Boolean(fw);
  const leadAgent = useFrontendTasks ? 'jonin' : candidateLead;

  const isDisciplineSkill = (s: string) => s === 'i-have-adhd' || s.startsWith('antislop');
  const mergedSkills: string[] = [];
  for (const s of [...rawSkills.filter((x) => !isDisciplineSkill(x)), ...fwRefs]) {
    if (!mergedSkills.includes(s)) mergedSkills.push(s);
  }
  if (leadAgent === 'tokubetsu-jonin' && !mergedSkills.includes('tokubetsu-jonin-skill')) {
    mergedSkills.unshift('tokubetsu-jonin-skill');
  }
  const skillsList = mergedSkills.slice(0, 8);
  const specializedTasks = !preserveExisting && !fw
    ? buildDomainSpecializedTasks({
        goal,
        leadAgent,
        refinement,
        explicitAgents: rerouted.explicitAgents,
        parallelWorkstreams: input.parallelWorkstreams,
        artifact: rerouted.artifact
      })
    : null;
  const tasks: GatePlanTask[] = preserveExisting
    ? (input.existingTasks as GatePlanTask[]).map((t, i) => ({
      id: String(t.id || `task_${i + 1}`),
      agent: String(t.agent || leadAgent),
      task: cleanGoalPrompt(t.task || t.content || '') || `Execute step ${i + 1}`,
      status: String(t.status || 'pending'),
      ...(t.parallel_group ? { parallel_group: t.parallel_group } : {})
    }))
    : (fw && heroLayout
      ? _buildFrontendTasks(title, fw, requirements, refinement, heroLayout)
      : (specializedTasks || _buildEngineeringTasks(goal, leadAgent, input.parallelWorkstreams, refinement)));

  const sections: string[] = [
    [
      `## Overview & Goal`,
      `- **Project / Scope:** ${title}`,
      `- **Objective:** ${goal}`,
      `- **Lead Specialist:** \`@${leadAgent}\` (Track: \`${track}\`)`,
      ...(input.projectPath ? [`- **Target Workspace:** \`${input.projectPath}\``] : []),
      ...(domainHints.length > 0 ? [`- **Domain Signals:** ${domainHints.join(', ')}`] : []),
      ...(skillsList.length > 0 ? [`- **Matched Skills:** ${skillsList.map((s) => `\`${s}\``).join(', ')}`] : []),
      ...(requirements.length > 0 ? ['', '### Explicit Requirements', ...requirements.map((r) => `- ${r}`)] : [])
    ].join('\n')
  ];
  _appendPreGate1ProvenanceSections(sections, {
    track,
    leadAgent,
    refinement,
    iteration: input.iteration,
    triage: input.triage || null,
    exploration: input.exploration || null,
    brief: input.brief || null,
    actualSkills: actualPreGate1Skills
  });
  _appendArchitectureAndPhases(sections, {
    fw,
    heroLayout,
    title,
    leadAgent,
    requirements,
    securityAudit: rerouted.securityAudit,
    wantsReport: rerouted.artifact.wantsReport
  });
  sections.push([`## Tasks & TODOs`, ...tasks.map((t) => `- [ ] **${t.id}** (\`@${t.agent}\`): ${t.task}`)].join('\n'));
  _appendDeliverablesAndCriteria(sections, {
    fw,
    heroLayout,
    goal,
    leadAgent,
    securityAudit: rerouted.securityAudit,
    wantsReport: rerouted.artifact.wantsReport,
    targetPath: rerouted.artifact.targetPath
  });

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
    projectTitle: title,
    leadAgent
  };
}

export function ensureCompiledGate1Plan(
  status: Record<string, unknown>,
  taskDir: string,
  projectPath: string,
  options: { prompt?: string; forceRegenerate?: boolean } = {}
): string | null {
  const force = options.forceRegenerate === true;
  const rawPrompt = String(options.prompt || status.prompt || '').trim();
  if (!force) {
    const hydrateExisting = (existingPlan: string): null => {
      if (!(typeof status.plan === 'string' && status.plan.trim())) {
        status.plan = existingPlan;
      }
      if (isRawPromptTaskStub(status.tasks, rawPrompt)) {
        const parsed = workflowParseTasks(existingPlan);
        if (parsed.length > 0) status.tasks = parsed;
      }
      return null;
    };
    const existingArtifact = readPlanArtifact(taskDir);
    if (existingArtifact) return hydrateExisting(existingArtifact);
    if (typeof status.plan === 'string' && status.plan.trim()) return hydrateExisting(status.plan);
    const existingWs = readWorkspacePlanFile(projectPath, taskDir);
    const taskId = typeof status.task_id === 'string' ? status.task_id : '';
    if (existingWs && (!rawPrompt || (existingWs.trimStart().startsWith(WORKSPACE_PLAN_MARKER) && isWorkspacePlanOwnedByTask(existingWs, { taskId, prompt: rawPrompt })))) {
      return hydrateExisting(existingWs);
    }
  }

  if (!rawPrompt) return null;

  const explicitAgent = String(status.selected_agent || status.assigned_agent || '').trim();
  const nonStubTaskAgent = (!isRawPromptTaskStub(status.tasks, rawPrompt)
    && Array.isArray(status.tasks)
    && status.tasks[0]
    && typeof (status.tasks[0] as Record<string, unknown>).agent === 'string')
    ? String((status.tasks[0] as Record<string, unknown>).agent).trim()
    : '';
  let resolvedFallback = '';
  if (!explicitAgent || ['sannin', 'auto'].includes(explicitAgent.toLowerCase())) {
    if (nonStubTaskAgent) {
      resolvedFallback = nonStubTaskAgent;
    } else if (isSecurityAuditIntent(rawPrompt)) {
      resolvedFallback = 'akatsuki';
    } else {
      try {
        const { routeByKeywordsWithPrompt } = require('./workflow_sannin') as { routeByKeywordsWithPrompt: (dir: string | null, p: string) => string };
        resolvedFallback = normalizeSpecialistId(routeByKeywordsWithPrompt(taskDir, rawPrompt));
      } catch (_) {
        resolvedFallback = (!_hasBackendOnlyOverride(rawPrompt) && detectFrameworkSpec(rawPrompt, 'jonin')) ? 'jonin' : 'anbu';
      }
    }
  }
  const selectedAgent = (explicitAgent && !['sannin', 'auto'].includes(explicitAgent.toLowerCase()))
    ? normalizeSpecialistId(explicitAgent)
    : resolvedFallback;

  const compiled = compileGate1ActionPlan({
    prompt: rawPrompt,
    selectedAgent,
    executionTrack: typeof status.execution_track === 'string' ? status.execution_track : 'full_sdlc',
    routedSkills: _collectUniqueSkills(status.routed_skills, status.skills),
    selectedSkills: _collectUniqueSkills(status.selected_skills),
    activeSkills: _collectUniqueSkills(status.active_skills),
    triage: (status.triage && typeof status.triage === 'object') ? (status.triage as Gate1TriageMetadata) : null,
    exploration: (status.exploration && typeof status.exploration === 'object') ? (status.exploration as Gate1ExplorationMetadata) : null,
    brief: (status.brief && typeof status.brief === 'object') ? (status.brief as Gate1BriefMetadata) : null,
    parallelWorkstreams: Array.isArray(status.parallel_workstreams)
      ? (status.parallel_workstreams as CompileGate1PlanInput['parallelWorkstreams'])
      : [],
    existingTasks: Array.isArray(status.tasks) ? (status.tasks as GatePlanTask[]) : [],
    projectPath: projectPath ? path.resolve(projectPath) : '',
    refinement: typeof status.plan_refinement === 'string' ? status.plan_refinement : '',
    iteration: typeof status.plan_rejected_count === 'number' ? status.plan_rejected_count : 0
  });

  status.plan = compiled.planMarkdown;
  if (compiled.leadAgent) {
    status.selected_agent = compiled.leadAgent;
    status.assigned_agent = compiled.leadAgent;
  }
  if (force || isRawPromptTaskStub(status.tasks, rawPrompt)) {
    status.tasks = compiled.tasks;
  }
  return compiled.planMarkdown;
}
