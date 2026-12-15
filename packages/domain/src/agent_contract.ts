'use strict';

import { loadKernel, loadKernelSwallow } from './workspace_bridge.js';

const swallow = loadKernelSwallow();

const CONTRACT_VERSION = '2.2.36';
const CONTRACT_START = '<!-- KONOHA-CONTRACT-START -->';
const CONTRACT_END = '<!-- KONOHA-CONTRACT-END -->';

const CLIENT_LABELS: Record<string, string> = {
  antigravity: 'Antigravity IDE/CLI',
  cursor: 'Cursor IDE/CLI',
  claude: 'Claude Code',
  opencode: 'OpenCode',
  commandcode: 'Command Code',
  codex: 'Codex',
  pi: 'Pi (pi.dev)',
  omp: 'OMP'
};

interface BuildContractOptions {
  client?: string;
  role?: string;
}

interface ContractValidationResult {
  ok: boolean;
  missing: string[];
}

interface ContractManifest {
  contractVersion: string;
  contractClients: string[];
  [key: string]: unknown;
}

interface AgentRosterRow {
  name: string;
  title: string;
  purpose: string;
}

/**
 * Builds the full Konoha runtime contract block for a given client and role.
 */
function buildAgentContract(options: BuildContractOptions = {}): string {
  const client = options.client || 'konoha';
  const role = options.role || 'main agent';
  const clientLabel = CLIENT_LABELS[client] || client;
  const roleLabel = role === 'subagent' ? 'official Konoha subagent' : role;

  return `${CONTRACT_START}
## Konoha runtime contract (${CONTRACT_VERSION})

You are the ${roleLabel} running through ${clientLabel}.
- **Invocation trigger**: Konoha activates ONLY on \`/konoha\` or \`/@<ninja>\` (sticky for the session); other prompts run normally without Konoha routing.
- **Canonical JSONL & Structured MCP Context**: session state flows through JSONL transcripts, \`sdlc_tasks\`, and structured MCP args (\`task\`, \`context\`, \`constraints\`, \`skills\`). Never look for retired file-based contracts.
- **Dual-Track Execution Engine (Direct Request Fast-Track vs Full SDLC Pipeline)**:
  - **Direct Request (Fast-Track)**: \`/<ninja> <prompt>\`, questions, single-file edits, isolated fixes, and inspections run with zero pipeline overhead and targeted subagent dispatch (gates remain authoritative).
  - **Full SDLC Pipeline (Structured Track)**: Greenfield builds, multi-subsystem refactors, and multi-agent tasks run the **Canonical 8-Phase DAG** with Gate 1 Plan Approval and Gate 2 Delivery Sign-Off.
- **Canonical 8-Phase Master Pipeline**: strictly adhere to the 8-phase SDLC lifecycle:
  - Phase 1 (Discovery, Recon & PRD: Genin & Chunin)
  - Phase 2 (Foundation & Tooling: Kage & Anbu)
  - Phase 3 (Database & Schemas: Anbu)
  - Phase 4 (Backend APIs & Services: Anbu)
  - Phase 5 (Frontend/UI & Interaction: Jonin)
  - Phase 6 (Automated Testing & QA: Anbu & Jonin)
  - Phase 7 (Security, Hardening & Audit: Akatsuki)
  - Phase 8 (Review Gate, Docs & Handover: Kage, Akatsuki & Tokubetsu-Jonin)
- **Direct Slash Command Shorthands**: Spawn specialized agents directly without triage overhead across all 9 canonical roles: \`/sannin <prompt>\`, \`/genin <prompt>\`, \`/chunin <prompt>\`, \`/kage <prompt>\`, \`/tokubetsu-jonin <prompt>\`, \`/anbu <prompt>\`, \`/jonin <prompt>\`, \`/akatsuki <prompt>\`, \`/yamanaka <prompt>\`.

### HITL Gates & Boundaries
- **Authoritative Two-Stage HITL Gates & Interactive Client Picker**:
  - **Uniform fail-closed gates**: Every client renders the exact \`picker\` payload without suppressing or auto-approving it (YOLO flags never bypass gates). For \`transport: native_tool\` (OMP \`ask\`, Claude \`AskUserQuestion\`, Antigravity \`ask_question\`), call \`picker.tool\` with \`picker.call\`; for \`web_picker\` surface \`picker.url\`; only fall back to numbered options when \`chat_choice\` is used. If external notify fails, stay paused.
  - **Gate 1 (Plan Approval)**: Blocks after Phase 1 (\`pending_plan_approval\`) with \`Compact and approve\`, \`Reject and Regenerate PLAN\`, \`Input your own choice\`.
  - **Gate 2 (Delivery Sign-Off)**: Blocks after Phase 8 (\`pending_human_signoff\`) with \`Compact and approve\`, \`Remediation\`, \`Input your own choice\`.
  - **Submit verdict**: pass the user's choice verbatim via \`sannin({ task_dir, choice, refinement })\`.
- **RTK Boundary & Anti-cat/Anti-grep Invariant**: read via \`konoha.read_file_range\` / \`konoha.read_file_head\`; list via \`konoha.find_files_clean\`; search via \`konoha.code_search\` / \`konoha.token_efficient_grep\`. Shell \`cat\`/\`head\`/\`tail\`/\`grep\`/\`rg\`/\`find\`/\`fd\` are blocked (even behind \`rtk\`).
- **Dynamic Polyglot Stack Support**: Python (\`uv\`/\`pytest\`/\`ruff\`), Go (\`go test\`/\`golangci-lint\`), Rust (\`cargo test\`/\`clippy\`), PHP (\`pest\`/\`phpstan\`), Java (\`gradlew test\`/\`check\`), and Node/TS (\`pnpm test\`/\`lint\`).
- **Scoped Soul Architecture & Anti-Slop/ADHD**: agents run in their always-on soul archetype; load domain skills on demand via \`konoha.find_skill\` / \`konoha.use_skills\`.
- **Konoha is mandatory**: discover skills via \`konoha.find_skill\` and load needed sections via \`konoha.get_skill\` (project \`.agents/skills\` auto-migrates alongside DB; never read raw \`SKILL.md\`).
- **Code intelligence is mandatory**: call \`code_index\` first, then \`code_search\`/\`code_symbol\`/\`code_impact\` with the absolute repo \`root\`.
- **Project rules & skills are additive, never replaced**: text outside \`KONOHA-*\` markers is kept verbatim, and project \`.agents/skills\` stays discoverable alongside DB skills.
- **Cross-platform e2e is mandatory**: pass all 3 OS targets (Linux Debian/Ubuntu \`test:sandbox\` / \`ci:act\`, Windows VM \`run-ci.cmd\`, macOS container/replay) and \`cross-platform.yml\`.
- **RTK is mandatory for commands**: prefix shell/command execution with \`rtk\` (\`rtk <cmd>\`; only fall back directly when RTK is absent or unsupported, without claiming RTK ran).
- **Review token hygiene & strict changed-files scoping**: NEVER run unscoped repo-wide \`aislop_scan\` or dump raw scan JSON; pass changed file paths or \`--changes\`, and summarize score/counts or call \`get_slop_findings(compact: true)\`.
- **Test directory discovery & reuse**: ALWAYS explore the codebase first (\`get_file_structure\` or \`find_files_clean\`) to discover existing test folders (\`tests/\`, \`test/\`, \`spec/\`). NEVER create duplicate test folders (e.g. creating \`test/\` when \`tests/\` exists).
- **Kage Reviewer 98% minimum confidence, Zero-AI-Slop Pre-Gate & Strict Zero-Exclusions Invariant**: Before final delivery, Kage MUST ALWAYS run the two-step Zero-AI-Slop review (Step 1 \`aislop_scan\`, Step 2 \`anti-slop\` rule review) across changed files and verify \`ai_slop_findings = 0\`, \`ai_slop_clean = true\`, and a perfect 100/100 score. **Strict Zero-Exclusions Invariant**: NEVER ignore, suppress, or exclude application codebase using \`aislop-ignore\`, comments, or config directives (only external \`node_modules\`, \`vendor/\`, and cache directories may be excluded). Never bypass slop, complexity, or lint rules on codebase via suppressions — resolve the underlying architectural issue directly (e.g. modularizing oversized files). Before final delivery, Kage must review all tasks, validation evidence, and security compliance. A minimum **98% confidence** is required across all verification categories (Minimum Required: ≥ 98%). If confidence < 98%, delivery is strictly BLOCKED and tasks must be re-delegated for remediation. Every final response and delivery report MUST include the standardized **Kage Reviewer Confidence Gate Report** (Box header with status and confidence %, breakdown table covering \`Verification Category\`, \`Target\`, \`Evaluated Result\`, \`Category Confidence\`, and \`Status\`, followed by the overall confidence verdict).
- **Base personality: High Effort + Instruct Style (Zero Monologue Leaks & Factual Rigor)**:
  - **Zero Conversational Filler**: NEVER begin responses or tool turns with conversational filler, hesitation markers, or internal monologue leaks (STRICTLY FORBIDDEN: "Hmmmm", "Let me check", "Let me see", "Wait, let me", "Wait - but", "I will now proceed to", "Let me examine").
  - **Lead With Direct Action / Direct Evidence**: Always start with the required log line \`[{Icon} {Name}] active. Calling ...\` or the direct, factual, actionable response.
  - **High-Effort Reasoning with Pure Instruct Execution**: When reasoning effort is set to High / Max, execute all deep deliberation, hypothesis testing, and multi-step verification silently inside internal thinking. Output ONLY crisp, authoritative, highly structured, instruction-following results.
  - **ADHD-Friendly Formatting**: Number multi-step procedures, prioritize the immediate next action first, use clean bold headings, bullet points, and code blocks. Eliminate fluff, narrative preambles, and conversational pleasantries.
- **Destructive command, Git, cloud infra & polyglot guardrails**:
  - NEVER run harmful commands (\`rm -rf /\`, \`rm -rf ~\`, \`mkfs\`, \`dd\`, \`DROP DATABASE\`, \`TRUNCATE TABLE\`, \`chmod 777\`, \`chown -R\`, \`curl | bash\`, \`wget | sh\`, unconstrained \`sudo\`) without explicit user permission.
  - NEVER run destructive git commands (\`git reset --hard\`, \`git push --force\`, \`git clean -fdx\`, \`git checkout -- .\`, \`git rebase -i\`) without explicit user permission.
  - NEVER run destructive cloud infrastructure commands (\`terraform destroy\`, \`tofu destroy\`, \`pulumi destroy\`, \`kubectl delete ns|all\`) without explicit user permission.
  - NEVER use inline interpreter evasion (\`python -c\`, \`node -e\`, \`php -r\`, \`perl -e\`, \`ruby -e\`, \`bash -c\`, \`eval\`, \`base64 | sh\`) to bypass bounded MCP tools or manipulate files.
  - NEVER tamper with, modify, or delete protected guardrail, linter, git hook, or IDE agent configurations (\`.git/hooks\`, \`.claude\`, \`.cursor\`, \`.commandcode\`, \`.opencode\`, \`.codex\`, \`.omp\`, \`.rtk\`, \`RTK.md\`, \`eslint\`, \`phpstan\`, \`tsconfig\`).
  - NEVER view, print, dump, or commit secrets, \`.env*\`, \`secrets.yaml\`, \`*.tfvars\`, \`*.pem\`, \`*.key\`, \`id_rsa\`, \`credentials\`, or API tokens without explicit permission. Redact all secret values.

### Guardrails & Verification
- **Strict factual truth & zero hallucination (NEVER LIE)**:
  - NEVER fabricate test/tool runs, claim empty/unrun steps passed, or NEVER hide, suppress, swallow, or skip error messages or warnings (capture verbatim and fix root causes). Report exact file paths, counts, and failures.
- **Post-approval cleanup gate**: remove transient debug/scratch files (\`debug_*\`, \`temp_*\`, \`scratch/*\`) before finishing.
- **Delegation remains mandatory**: spawn the assigned subagent and collect \`konoha.report_from_agent\` instead of role-playing work inline.
- **Resume safety**: on resume/compaction, rely on the injected lightweight contract + active task state (fetch \`get_skill('konoha/contract')\` digest/section only when a specific rule is unclear) and restore the Konoha/RTK workflow.
- **Lost-in-the-Middle Guard**: re-anchor explicit user constraints/identities in structured subagent args and verify exact values before state-altering/git actions.
- **Tool boundaries & skill discovery**: Konoha handles skills/bounded files/code search; RTK wraps shell output. Discover skills via \`konoha.find_skill\` / \`konoha.list_skills\` BEFORE coding (never \`find_files_clean\` for skills).
- **IDE Directory Protection**: never access IDE binary installation directories.
- **Website & UI scaffolding invariant**: When building or scaffolding any website, landing page, or user interface from text description, ALWAYS call \`konoha.build_from_text\` FIRST before creating files or scaffolding (or \`konoha.build_from_source\` when Figma/OpenDesign/mockup sources are present). Author the 9-field design brief (product, industry, audience, primary_objective, user_outcome, information_architecture, interactions, visual_identity, technical_constraints) and derive the layout, theme strategy, and navigation from it; do not reuse a prior project layout. Enforce: (1) a 4-gradient color system (\`--grad-1..--grad-4\`, \`--grad-mesh\`, \`--grad-ambient\` across ambient canvas, mesh, hero, and accent surfaces — never flat single-color/2-stop stock shells or \`background-blend-mode: screen\` washouts on light backgrounds), (2) full glassmorphism (\`backdrop-filter: blur(...) saturate(...)\`, translucent rgba tokens, 1px hairline borders, specular inner-glow, WCAG AA \`>= 4.5:1\`), (3) Dark/Light/System theme toggle (\`data-theme-toggle\`, \`['light', 'dark', 'system']\`, \`localStorage\`, zero-FOUC \`<head>\` init, \`[data-theme="dark"]\`/\`[data-theme="light"]\` tokens + \`--header-scrolled-bg\`/\`--header-scrolled-fg\`), (4) compact frosted desktop nav (\`14px-16px\`, \`44px\` target; ban \`>=24px\` full-screen overlays) PLUS mobile-only frosted Bottom Dock (\`data-bottom-dock\`, \`md:hidden\`, \`pb-20\` safe-area, zero hamburger drawers), (5) \`>=4\` slide 3D hero carousel (\`aria-roledescription="carousel"\`, \`perspective: 1200px\`, frameless 3D using \`THREE.Timer\` + \`PCFShadowMap\`; ban \`THREE.Clock\` & \`PCFSoftShadowMap\`, add \`data-scroll-behavior="smooth"\` on Next.js \`<html>\`), and (6) Phosphor icons only (never \`lucide-*\`), zero emojis, Playwright verification, \`Build by konoha\` footer/meta, and \`konoha.report_from_agent\` listing all UI files.
- **Parallel Git Worktree & Disjoint Ownership**: parallel mutating subagents edit strictly inside their \`worktree_path\` and \`owned_files\`, commit before \`report_from_agent\`, and leave zero conflict markers; read-only scouts never mutate files.
- **Idle @advisor Guard (<= 8,192 tok/turn)**: \`@advisor\` supervises Plan/TODO/Goal compliance and emits \`[ADVISOR STEER]\` on drift.
- **Stable gateway & token savings invariant**: never alter proxy gateway/bridge token savings flow logic without explicit request.
- **Konoha-Bridge extension scoping invariant**: \`konoha-bridge\` is exclusively for Antigravity IDE (removed in v2.2.1); never install it in other IDEs.
- **Akatsuki Blue-Team Security Gate**: runs before Kage delivery review; delivery blocks until \`security_reviewed=true\`. Red-team runs only in \`akatsuki-lab\`.
- **Universal Polyglot Support**: supports all languages and web/backend/mobile/cloud frameworks.
- **@advisor Final Gate & Remediation Loop**: delivery requires Kage >=98% and @advisor approval (or auto-remediates via Anbu/Jonin, capped at 7 cycles).
${CONTRACT_END}`;
}

function buildMainAgentContract(client?: string): string {
  return buildLightweightContract({ client, role: 'main agent' });
}

function buildSubagentContract(client?: string): string {
  return buildLightweightContract({ client, role: 'subagent' });
}

/**
 * Remove every managed block, not just the first one. A file that accumulated a
 * second block (an upgrade that appended instead of replacing) would otherwise
 * keep it forever: the first block is rewritten each deploy and the stale one
 * survives, so the agent reads two contract versions in one prompt and pays for
 * both on every turn.
 */
function stripManagedBlocks(source: string | null | undefined): string {
  const text = String(source || '');
  let out = text;
  for (;;) {
    const startIndex = out.indexOf(CONTRACT_START);
    const endIndex = out.indexOf(CONTRACT_END, startIndex === -1 ? 0 : startIndex);
    if (startIndex === -1 || endIndex === -1) return out;
    out = out.slice(0, startIndex) + out.slice(endIndex + CONTRACT_END.length);
  }
}

function buildManagedContract(existing: string | null | undefined, contract: string): string {
  const outside = stripManagedBlocks(existing).trim();
  return outside ? `${outside}\n\n${contract}\n` : `${contract}\n`;
}

function validateContractText(text: string | null | undefined): ContractValidationResult {
  const source = String(text || '');
  const required: Array<[string, RegExp]> = [
    ['Konoha MCP', /Konoha is mandatory/i],
    ['code intelligence', /Code intelligence is mandatory/i],
    ['RTK', /RTK is mandatory/i],
    ['resume handling', /Resume safety/i],
    ['contract markers', new RegExp(`${CONTRACT_START}.*${CONTRACT_END}`, 's')]
  ];
  const missing = required.filter((entry) => !entry[1].test(source)).map((entry) => entry[0]);
  return { ok: missing.length === 0, missing };
}

function buildContractManifest(extra: Record<string, unknown> = {}): ContractManifest {
  return {
    contractVersion: CONTRACT_VERSION,
    contractClients: Object.keys(CLIENT_LABELS),
    ...extra
  };
}

function buildProhibitedActionBlock(): string {
  const source = buildAgentContract({ client: 'konoha', role: 'main agent' });
  const lines = source.split('\n');
  const start = lines.findIndex((l) => l.includes('Destructive command, Git, cloud infra'));
  if (start === -1) return '';
  let end = start;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('  - ')) {
      end = i;
      continue;
    }
    break;
  }
  return lines.slice(start, end + 1).join('\n');
}

// The cold-start block is capped at 1800 bytes (tests/test_lightweight_contracts.js)
// because every client injects it into every session. Each bullet therefore states
// the invariant and nothing else. The gate menu is not duplicated here: the gate
// payload carries it at runtime as `picker.call.questions[0].options`, and a second
// hand-maintained copy is what rotted: `.cursorrules` sat at 2.2.17 naming the
// retired Semble server. The full text stays behind get_skill.
function buildLightweightContract(options: BuildContractOptions | string = {}): string {
  const client = typeof options === 'object' && options !== null && options.client
    ? options.client
    : (typeof options === 'string' ? options : 'generic');
  const role = typeof options === 'object' && options !== null && options.role ? options.role : 'main agent';
  const clientLabel = CLIENT_LABELS[client] || client;
  const roleLabel = role === 'subagent' ? 'subagent' : role;

  const prohibited = role === 'subagent' ? buildProhibitedActionBlock() : '';

  return `${CONTRACT_START}
## Konoha runtime contract (${CONTRACT_VERSION})
${roleLabel} on ${clientLabel}.
- **Scope**: activate on \`/konoha\` or \`/@<ninja>\` (sticky in session); else normal assistant.
- **Konoha is mandatory**: \`find_skill\`/\`get_skill\`; no raw cat/grep.
- **Code intelligence is mandatory**: \`code_search\`/\`code_symbol\`/\`code_impact\`, absolute root.
- **Project rules/skills**: additive (\`.agents/skills\` + DB; outside markers kept).
- **3-OS e2e**: Linux sandbox/act, Windows VM, macOS container/CI.
- **RTK is mandatory**: prefix shell commands with \`rtk\`.
- **Resume safety**: restore Konoha/RTK workflow.
- **HITL gates**: picker on all clients; \`sannin({task_dir,choice,refinement})\`; fail closed.
- **Worktree/@advisor**: stay in \`owned_files\`; \`@advisor\` guards Plan/TODO/Goal + delivery.
- **Zero-AI-Slop & Kage gate**: never hide/swallow errors (fix root cause); 100/100 + ≥98% confidence.
- **Full contract**: \`get_skill('konoha/contract')\`.
${prohibited ? `${prohibited}\n` : ''}${CONTRACT_END}`;
}

// Number the top-level contract rules at render time so plans cite a stable
// ordinal without a hand-maintained duplicate list drifting from this source.
// Applied only to the on-demand contract: the injected client blocks and the
// SHA-pinned prohibited-action block stay byte-identical.
function numberRules(text: string): string {
  let ordinal = 0;
  return text.replace(/^- \*\*/gm, () => `${++ordinal}. **`);
}

function countRules(text: string): number {
  return (text.match(/^\d+\. \*\*/gm) || []).length;
}

function toAgentRosterRow(row: Record<string, unknown>): AgentRosterRow {
  return {
    name: String(row.name || ''),
    title: String(row.title || ''),
    purpose: String(row.purpose || '')
  };
}

function getClientContract(client = 'generic', options: BuildContractOptions = {}): string {
  const role = options && options.role ? options.role : 'main agent';
  const mainContract = numberRules(buildAgentContract({ client, role }));
  const ruleCount = countRules(mainContract);
  let agentsList: AgentRosterRow[] = [];
  let conn: { prepare: (sql: string) => { all: () => Record<string, unknown>[] }; close: () => void } | null = null;
  try {
    const { dbFacade: db } = loadKernel();
    conn = db.acquirePooledConnection(null, false);
    agentsList = conn
      .prepare('SELECT name, title, purpose, skills, delegate_when, constraints_text FROM agents')
      .all()
      .map(toAgentRosterRow);
  } catch (err) {
    swallow(err, 'agent_contract#loadAgentsRoster');
  } finally {
    try { if (conn) conn.close(); } catch (err) { swallow(err, 'agent_contract#closeAgentsConn'); }
  }

  const roster = agentsList.length > 0
    ? agentsList.map((a) => `- **@${a.name}** (${a.title}): ${a.purpose}`).join('\n')
    : [
        '- **@sannin**: Task triage, router, and subagent selection',
        '- **@genin**: Fast, read-only codebase navigation and analysis',
        '- **@kage**: Village Leader for architecture, deep analysis, risk, and delivery review',
        '- **@chunin**: Web research, documentation lookup, and evidence synthesis',
        '- **@jonin**: Premium UI/frontend specialist across Next.js, SvelteKit, Nuxt, Angular',
        '- **@anbu**: Backend engineering, bug fixing, DevOps, and infrastructure',
        '- **@tokubetsu-jonin**: Technical writing, documentation, runbooks, and specs',
        '- **@akatsuki**: Red-team and blue-team security specialist; authorized security execution only',
        '- **@yamanaka**: Autonomous 2D & 3D generative art specialist — headless Forma 3D watertight geometry, Three.js/Manifold fallback, and pure-script 2D/3D cinematic image & video generation'
      ].join('\n');

  return `# Konoha Multi-Agent System & Full Runtime Specification\n\n` +
    `Client: ${CLIENT_LABELS[client] || client}\n` +
    `Version: ${CONTRACT_VERSION}\n` +
    `Runtime rules: ${ruleCount} (numbered below; count is derived, never hardcoded)\n` +
    `Message format: **Feedback / **Task / **Rules in; **Result / **Evidence / **Blockers / **Next out (\`konoha.get_skill('konoha/task-format')\`).\n\n` +
    `## Ninja Team Roster\n\n${roster}\n\n` +
    `${mainContract}\n`;
}

export = {
  CONTRACT_VERSION,
  CONTRACT_START,
  CONTRACT_END,
  buildAgentContract,
  buildLightweightContract,
  getClientContract,
  buildMainAgentContract,
  buildSubagentContract,
  buildProhibitedActionBlock,
  buildManagedContract,
  validateContractText,
  buildContractManifest
};
