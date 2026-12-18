'use strict';

import type { FrameworkSpec, HeroLayoutPatternSpec } from './build_spec_common';
import { extractStatusLanguageMetadata } from '@konoha/kernel';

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
  language_contract?: unknown;
}

export function collectUniqueSkills(...sources: Array<unknown>): string[] {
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

export function appendPreGate1ProvenanceSections(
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
    const langMeta = extractStatusLanguageMetadata(brief, 'gate1_plan_sections');
    const briefLines: string[] = [
      `## Brief & Architecture Boundaries`,
      `- **Objective:** ${brief.objective || 'Execute engineering workflow according to plan.'}`,
      ...(langMeta ? [`- **Language Contract:** \`${langMeta.anchor}\``] : []),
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

export function appendArchitectureAndPhases(
  sections: string[],
  ctx: {
    fw: FrameworkSpec | null;
    heroLayout: HeroLayoutPatternSpec | null;
    slug: string;
    leadAgent: string;
    requirements: string[];
    securityAudit: boolean;
    wantsReport: boolean;
  }
): void {
  const { fw, heroLayout, slug, leadAgent, requirements, securityAudit, wantsReport } = ctx;
  if (fw && heroLayout) {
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

export function appendDeliverablesAndCriteria(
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
