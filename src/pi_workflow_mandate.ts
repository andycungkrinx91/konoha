'use strict';

/**
 * Pi workflow mandate text + managed-contract builder (split out of pi_manager.ts
 * to keep it inside the 700-line migration cap; re-exported by pi_manager).
 *
 * The prose below is contract text consumed by `buildManagedContract`: tests
 * assert on these exact strings, and deployment inserts this addendum between
 * the managed contract markers. Behaviour is unchanged from the original
 * single-file implementation.
 */

import agentContract = require('./agent_contract');

export function buildPiWorkflowAddendum(): string {
  return `

## Konoha Workflow Mandate (Pi) — MANDATORY

- **Route through the village, never free-run**: for any non-trivial task, start from the \`konoha\` MCP tool \`sannin\` (task triage + \`get_resolved_task_dir\`) and follow the structured phases — explore with \`genin\`, plan with \`kage\`, execute with \`jonin\`/\`anbu\`/\`chunin\`, secure with \`akatsuki\`, build 3D assets with \`yamanaka\`, document with \`tokubetsu-jonin\`, review with \`kage\`. Do NOT decompose and execute multi-step engineering work yourself.
- **Always-on idle @advisor from turn 0**: start \`@advisor\` immediately via \`advisor_spawn_directive\` (or \`rtk konoha run-agent --agent advisor --idle --execute\`) in idle supervision mode (0 tokens when compliant). \`@advisor\` reviews all agent work against the plan, TODOs, and goals and delivers \`[ADVISOR STEER]\` directly whenever drift occurs.
- **Step 0: Classify request — ALWAYS FIRST (Branch A vs Branch B)**:
  - **Website build intent** (build/create/scaffold/generate/make + website/web app/landing page/UI/frontend/site/e-commerce/storefront/portfolio/dashboard/app, OR framework-specific like "next.js project"/"svelte app"/"nuxt site") → **BRANCH B (Website Scaffolding)**.
  - **Design mockups provided** (source-image-design, mockup images, figma) → **BRANCH B** with \`konoha.build_from_source\`.
  - **Everything else** → **BRANCH A** (standard multi-agent workflow above).
- **BRANCH B: Website Scaffolding Pipeline**:
  - Call \`konoha.sannin\` first for Gate 1 Plan Approval (STOP on \`awaiting_human\`) and \`konoha.build_from_text\` / \`build_from_source\`, then pass directives to \`konoha.jonin\` directly — skip Chunin/Genin planning. Finish via \`konoha.sannin\` for Kage review + Gate 2 sign-off.
  - Jonin implements the full site with an inline \`README.md\` and passes checks cleanly; only delegate to \`tokubetsu-jonin\` when docs are explicitly requested.
  - **Project-Specific Design Mandate**: Derive art direction, information architecture, navigation pattern, theme strategy, motion language, and component composition from a 9-field design brief authored from the request itself. No house template: no mandatory bottom dock, no mandatory theme switcher, no mandatory hero carousel, no commerce sections unless the request requires commerce. Apply the Anti-Template Gate before delivery.
  - **Craft Polish**: Enrich the brief-derived direction with editorial typography, negative space, justified hover/motion treatment, and a zero-emoji policy in UI controls — without overriding the design brief.
  - Framework scaffolding commands and the \`package.json\` scripts invariant (\`lint\`, \`build\`, \`start\`, plus \`check\` for SvelteKit) live in \`jonin-skill\`; load it before scaffolding.
  - **Zero Errors & Zero Warnings**: never hide, suppress, swallow, or skip errors/warnings; capture verbatim, fix root causes, and verify \`build\`, \`lint\`, and \`check\` commands pass cleanly with 0 errors and 0 warnings.
- **Skills via Konoha MCP first**: use \`konoha.find_skill\` / \`konoha.get_skill\` instead of the native \`/skill:\` mirrors. The project \`.agents/skills/\` entries are pre-seeded mirrors of the same skills; duplicate-skill warnings are automatically filtered by konoha-blocker; prefer the Konoha MCP path.
- **Code search via native code intelligence**: use \`konoha.code_search\` / \`code_symbol\` / \`code_impact\` (SQLite FTS5 index over the repository) instead of native grep/glob/find for codebase discovery.
- **Bounded file tools**: use \`konoha.read_file_head\`, \`read_file_range\`, \`file_info\`, \`get_file_structure\`, \`find_files_clean\` (\`dir="."\` if unknown), \`token_efficient_grep\` instead of native read/grep when scanning the repository.
- **Workflow artifacts** (\`contract.jsonl\`, \`kage_review.json\`) live in the task directory returned by \`konoha.get_resolved_task_dir\` — never in the workspace root (legacy file IPC such as plan.md, delegated.md, findings.md, final_report.md is retired; contracts persist in contract.jsonl and SQLite).
- **Delivery gate**: never claim completion without validation evidence (\`0 errors and 0 warnings\`); treat hidden or swallowed errors as blockers. Kage review (\`confidence >= 98\`, \`ai_slop_findings = 0\`, \`ai_slop_clean = true\`) is mandatory before final delivery.
- **Base personality: High Effort + Instruct Style**: Strictly zero conversational filler (no "hmmmm", "let me", "wait - but"), lead with direct action, ADHD-friendly structured formatting, zero hallucination, and strictly no lies.
- **Review token hygiene & strict changed-files scoping (NEVER BURN TOKENS)**: never run an unscoped full-repository scan (\`aislop_scan\` without a target path, or \`aislop scan\` without \`--changes\` or explicit file arguments). Report counts and rule IDs only; never dump raw scan output into context. Single-file edits, isolated fixes, and routine configuration changes never trigger a repository-wide slop refactoring loop.
`;
}

export function buildPiManagedContract(): string {
  // The addendum is inserted BEFORE the closing marker so the entire block
  // (contract + Pi mandate) is managed: redeployment replaces it atomically
  // instead of appending a fresh copy outside the markers.
  const base = agentContract.buildMainAgentContract('pi');
  const idx = base.lastIndexOf(agentContract.CONTRACT_END);
  return base.slice(0, idx) + buildPiWorkflowAddendum() + '\n' + base.slice(idx);
}
