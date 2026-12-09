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

- **Route through the village, never free-run**: triage non-trivial tasks via \`konoha.sannin\` (\`get_resolved_task_dir\`), then follow phases across \`genin\`, \`kage\`, \`jonin\`, \`anbu\`, \`chunin\`, \`akatsuki\`, \`yamanaka\`, and \`tokubetsu-jonin\`; never execute multi-step work yourself. Start \`@advisor\` at turn 0 via \`advisor_spawn_directive\`.
- **Step 0: Classify request (Branch A vs B)**:
- **BRANCH B: Website Scaffolding Pipeline** (website/UI/frontend/app build intent or design mockups): call \`konoha.sannin\` (Gate 1) + \`build_from_text\`/\`build_from_source\`, delegate to \`konoha.jonin\` directly (skip Chunin/Genin; inline \`README.md\`), and finish via \`sannin\` for Kage + Gate 2. Everything else uses **BRANCH A** above.
- **Project-Specific Design Mandate**: derive brief-driven art direction/IA/nav/motion (no house template), load \`jonin-skill\`, and enforce Anti-Template Gate, a 4-gradient color system, full glassmorphism (\`blur() saturate()\`, hairline border, specular inner-glow, \`>=4.5:1\` contrast), and zero UI emoji.
- **Zero Errors & Zero Warnings**: never hide, suppress, swallow, or skip errors/warnings; fix root causes and pass \`build\`, \`lint\`, and \`check\` with 0 errors/warnings.
- **Tools, Hygiene & Full Contract**: prefer \`konoha.find_skill\`/\`get_skill\`, \`code_search\`/\`code_symbol\`/\`code_impact\`, \`read_file_head\`/\`read_file_range\`/\`find_files_clean\` (\`dir="."\`), \`token_efficient_grep\`, and \`contract.jsonl\` in task dir; scope \`aislop\` to \`--changes\` or explicit paths (counts/rule IDs only). Extended rules: \`konoha.get_skill('konoha/contract')\`.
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
