/**
 * Subagent execution runner, prompt budget shaping, skill autoloading, and contract assembly.
 * Re-unifies prompt-budget calculation with the synchronous agent execution lifecycle.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getAdvisorAgentDefinition, isResidentSupervisorAgent, sliceBytesPreservingHeadMiddleTail, slicePreservingHeadMiddleTail, getActiveClient, getWorkspaceRoot, selectBilingualSkillSection, swallow, type SupportedTaskLanguage } from '@konoha/kernel';
import { enforceOrInitializeTaskLanguageContract, extractExplicitLanguageOption, type ResolvedBoundaryLanguageContext } from './language_contract_boundary';
import { formatProjectContext as _formatProjectContext, loadBaseProjectContext as _loadBaseProjectContext } from './project_context_prompt';
import { REMEDIATION_INVARIANT } from './remediation_contract';

type AnyRec = Record<string, unknown>;
type StrOpt = string | null | undefined;
interface DbConnection { prepare: (sql: string) => { get: (...params: unknown[]) => unknown; all: (...params: unknown[]) => unknown[] }; close: () => void; }
interface AgentDbRow { name?: string; title?: string; purpose?: string; skills?: string; constraints_text?: string; instructions?: string; model?: string; }
interface ParsedTaskOptions {
  task: unknown; context: unknown; constraints: unknown; skills: string[] | null;
  tasteDials: Record<string, number | undefined> | null; projectPath: string | null; taskDir: string | null;
  sessionId: string | null; flowHash: string | null; taskId: string | null; client: string | null;
  worktree: string | { worktree_path?: string } | null; isChildWorker?: boolean;
  observedInputTokens?: unknown; agentInputTokenQuota?: unknown; piSubagentSupported?: boolean; retrievalOptions?: Record<string, unknown>; explicitLanguage?: string | null; languageContract?: unknown;
}
interface AgentDbMetadata { title: string; purpose: string; agentConstraints: string; personaInstructions: string; skillsList: string[]; assignedModel: string; }
interface PreparedAgentRun {
  earlyReturn?: string; agentName: string; opts: ParsedTaskOptions; dbAgentName: string; spawnClient: string;
  resolvedProjPath: string; resolvedSessionId: string; sdlcConfig: AnyRec; effTaskDir: string;
  steerCtx: { block?: string; pending: unknown[] }; meta: AgentDbMetadata; skillsList: string[];
  instructions: string; skillsContent: string[]; soulBehaviorBlock: string; sharedRows: unknown[]; tasteSkillBlock: string; docDesignBlock: string; langCtx?: ResolvedBoundaryLanguageContext | null;
}
interface ClientDetectionModule {
  detectActiveClient: () => string; resolveFirstSpawnClient: (c: StrOpt[], f?: string) => string;
  getSessionKey: (p: string, s: string) => string; getAndIncrementSessionTurn: (k: string) => number;
  pickRawClient: (c: StrOpt[]) => string; resolveDetectedSpawnClient: (r: string, f?: string) => string; getActiveSessionId: (p: string, c: string) => string;
}

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try { return require(candidate) as T; } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

const { buildDisciplineContract, COMPACT_REMINDER } = _requireModule<{
  buildDisciplineContract: (opts?: { maxBytes?: number; includeAdhd?: boolean; includeAntislop?: boolean }) => string; COMPACT_REMINDER: string;
}>(['./discipline_contract', '../../src/mcp/discipline_contract']);
const { getDb } = _requireModule<{ getDb: () => DbConnection }>(['../../src/db']);
const personaMemory = (require('@konoha/domain') as {
  personaMemory: { getFlowSkills: (flowHash: string) => unknown[]; getSoul: (opts: { agentName: string; projectPath: string }) => { behavior_directive?: string } | null };
}).personaMemory;
const clientDetection = _requireModule<ClientDetectionModule>(['./client_detection', '../../src/mcp/client_detection']);
const { fuzzyResolveSkill, logToolCall } = _requireModule<{
  fuzzyResolveSkill: (name: string, conn: DbConnection) => string | null; logToolCall: (agentName: string, meta: string, res: string, dbAgentName: string) => void;
}>(['./skills', '../../src/mcp/skills']);
const { getResolvedTaskDir, loadWorkflowStatus, saveWorkflowStatus } = _requireModule<{
  getResolvedTaskDir: (taskDir: string | null, projectPath: string, sessionId: string) => string;
  loadWorkflowStatus: (taskDir: string) => AnyRec; saveWorkflowStatus: (taskDir: string, status: AnyRec) => void;
}>(['./workflow_common', '../../src/mcp/workflow_common']);
const { prepareAgentTurnEnvelope } = (require('@konoha/kernel') as {
  contextCompaction: { prepareAgentTurnEnvelope: (opts: AnyRec) => { instructions: string; todoSync: { todos: unknown; walkthrough_steps: unknown; client_todo_directive: unknown }; quotaCheck: unknown } };
}).contextCompaction;
const { syncTodoAndWalkthrough, formatTodoSyncBlock, markAgentTodoInProgress } = _requireModule<{
  syncTodoAndWalkthrough: (...args: unknown[]) => unknown; formatTodoSyncBlock: (...args: unknown[]) => unknown; markAgentTodoInProgress: (...args: unknown[]) => unknown;
}>(['./todo_walkthrough_sync', '../../src/mcp/todo_walkthrough_sync']);
const { buildSpawnDirective } = _requireModule<{ buildSpawnDirective: (opts: AnyRec) => string }>(['./lazy_subagent', '../../src/mcp/lazy_subagent']);
const { buildSubagentMcpBlock } = _requireModule<{ buildSubagentMcpBlock: (client: string, agentName: string, opts?: AnyRec) => string }>(['./subagent_tool_contract', '../../src/mcp/subagent_tool_contract']);
const { consumeAdvisorSteerContext } = _requireModule<{
  consumeAdvisorSteerContext: (taskDir: string, agentName: string, options?: { taskId?: string | null; includeBroadcast?: boolean }) => { block?: string; pending: unknown[] };
}>(['../workflow/kage-reviewer/advisor_monitor', '../../src/workflow/kage-reviewer/advisor_monitor']);
const { resolveTaskId, readSharedContext, formatSharedContextBlock, SC_MAX_BYTES } = _requireModule<{
  resolveTaskId: (opts: { taskDir: string }) => string; readSharedContext: (opts: AnyRec) => unknown[];
  formatSharedContextBlock: (rows: unknown[], maxBytes: number) => string; SC_MAX_BYTES: number;
}>(['./shared_context', '../../src/mcp/shared_context']);
const { authorizeSkillAccess, lookupSkillTags, findUnauthorizedSkill, workflowKageSdlcReadiness } = require('@konoha/domain') as {
  authorizeSkillAccess: (opts: { skillName: string; tags: unknown; agentName: string }) => { authorized: boolean };
  lookupSkillTags: (conn: DbConnection, skillName: string) => unknown;
  findUnauthorizedSkill: (skills: string[], agentName: string, conn: DbConnection | null) => { denied: AnyRec } | null;
  workflowKageSdlcReadiness: { isKonohaRepository: (projectPath: unknown) => boolean };
};
const isKonohaRepository = workflowKageSdlcReadiness?.isKonohaRepository || (() => false);

export { _loadBaseProjectContext, buildSubagentMcpBlock };

const RESEARCH_AGENTS = new Set(['chunin']);

export const PROMPT_CEILING_BYTES = 8000;
export const SYSTEM_PROMPT_FLOOR_BYTES = 1500;
export const MIN_SKILL_PREVIEW_BYTES = 600;
const REMEDIATION_FALLBACK = `${REMEDIATION_INVARIANT} ${COMPACT_REMINDER}`;

function _closeConn(conn: DbConnection | null): void {
  // Windows keeps open SQLite handles locked during temp-dir teardown; close explicitly.
  try { conn?.close(); } catch (err) { swallow(err, 'memory_subagent_runner:closeConn'); }
}

export function autoloadSkillsFromPrompt(
  prompt: StrOpt,
  conn: DbConnection,
  maxMatches = 3,
  options: { agentName?: StrOpt } = {}
): string[] {
  const { selectAutoloadSkills } = _requireModule<{
    selectAutoloadSkills: (p: StrOpt, c: DbConnection, max?: number, agent?: StrOpt) => string[];
  }>(['./skills_retrieval', '../../src/mcp/skills_retrieval']);
  return selectAutoloadSkills(prompt, conn, maxMatches, options?.agentName);
}

export function buildResearchFetchRule(agentName: string): string {
  if (!RESEARCH_AGENTS.has(agentName)) return '';
  return '- RESEARCH RETRIEVAL: Fetch every source through `rtk curl <url>`; never bare curl, wget, or raw fetch. Keep URLs and citation ids verbatim.\n';
}

export function resolveDisciplineBlock(headroomBytes: number): string {
  if (headroomBytes > COMPACT_REMINDER.length) {
    const contract = buildDisciplineContract({ maxBytes: headroomBytes });
    if (contract) return contract;
  }
  for (const candidate of [REMEDIATION_FALLBACK, REMEDIATION_INVARIANT]) {
    if (Buffer.byteLength(candidate, 'utf8') + 1 <= headroomBytes) return candidate;
  }
  return '';
}

export function clampToBytes(text: StrOpt, maxBytes: number): string {
  return sliceBytesPreservingHeadMiddleTail(text || '', maxBytes, { markerLabel: 'prompt-cap' });
}

export function truncateAtBoundary(text: StrOpt, maxChars: number): string {
  const s = text || '';
  return s.length <= maxChars ? s : slicePreservingHeadMiddleTail(s, maxChars, { markerLabel: 'truncated' });
}

export function cleanRedundantPersonaText(text: StrOpt): string {
  if (!text) return '';
  return text
    .replace(/Base personality: High Effort \+ Instruct Style —[^.]+\./gi, '')
    .replace(/and adhere strictly to base personality:[^.]+\./gi, '')
    .replace(/Call konoha\.find_skill for skills\.[\s\S]*?(?=Call the code_search|\. [A-Z]|$)/gi, '')
    .replace(/Call the code_search tools? \(code_search\/code_symbol\) directly for codebase search\. Do NOT mix them\.?/gi, '')
    .replace(/Do NOT call `?code_search`? tools[^.]+./gi, '')
    .replace(/NEVER use `?code_search`? for skills\.?/gi, '')
    .replace(/NEVER use grep, glob, find[^.]+\./gi, '')
    .replace(/Always use `?konoha`? MCP tools[^.]+\./gi, '')
    .replace(/\s*\.\s*\./g, '.').replace(/^\s*\.\s*/, '').replace(/\s+/g, ' ').trim();
}

function _queryAgentRow(rowConn: DbConnection, name: string): AgentDbRow | undefined {
  const fetchWith = (cols: string): AgentDbRow | undefined => {
    const stmt = rowConn.prepare(`SELECT ${cols} FROM agents WHERE name = ?`);
    return (stmt.get(name) || stmt.get(`mcp_${name}`)) as AgentDbRow | undefined;
  };
  try {
    return fetchWith('name, title, purpose, skills, constraints_text, instructions, model');
  } catch (colErr) {
    if (colErr instanceof Error && colErr.message.includes('no such column: model')) {
      return fetchWith('name, title, purpose, skills, constraints_text, instructions');
    }
    throw colErr;
  }
}

function _safeParseSkills(skillsRaw: string | undefined): string[] {
  if (!skillsRaw) return [];
  try {
    const parsed = JSON.parse(skillsRaw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch (err) {
    swallow(err, 'memory_subagent_runner:safeParseSkills');
    return [];
  }
}

export function getMainModel(): string {
  let conn: DbConnection | null = null;
  let model = 'Gemini 3.1 Pro (High)';
  try {
    conn = getDb();
    for (const candidate of ['sannin', 'kage']) {
      const row = conn.prepare('SELECT model_tier FROM agents WHERE name = ?').get(candidate) as { model_tier?: string } | undefined;
      if (row?.model_tier) { model = row.model_tier; break; }
    }
  } catch (err) { swallow(err, 'memory_subagent_runner:getMainModel'); }
  finally { _closeConn(conn); }
  return model;
}

function applySingleDiffMatch(filePath: string, original: string, replacement: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!original.trim()) { fs.writeFileSync(filePath, replacement, 'utf8'); return; }
  if (!fs.existsSync(filePath)) return;
  const fileContent = fs.readFileSync(filePath, 'utf8');
  if (fileContent.includes(original)) { fs.writeFileSync(filePath, fileContent.replace(original, () => replacement), 'utf8'); return; }
  const origLf = original.replace(/\r\n/g, '\n');
  const fileLf = fileContent.replace(/\r\n/g, '\n');
  if (fileLf.includes(origLf)) fs.writeFileSync(filePath, fileLf.replace(origLf, () => replacement), 'utf8');
}

export function applyFileEdits(content: string): void {
  const workspace = getWorkspaceRoot() || process.cwd();
  const pattern = /FILE:\s*(.*?)\r?\n<<<<<<<\s*original\r?\n([\s\S]*?)\r?\n=======\r?\n([\s\S]*?)\r?\n>>>>>>>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    let filePath = match[1].trim();
    if (!path.isAbsolute(filePath)) filePath = path.resolve(workspace, filePath);
    applySingleDiffMatch(filePath, match[2], match[3]);
  }
}

function _resolveAgentDbMetadata(dbAgentName: string): AgentDbMetadata {
  const meta: AgentDbMetadata = { title: dbAgentName, purpose: '', agentConstraints: '', personaInstructions: '', skillsList: [], assignedModel: 'inherit' };
  let rowConn: DbConnection | null = null;
  let hasRow = false;
  try {
    rowConn = getDb();
    const row = _queryAgentRow(rowConn, dbAgentName);
    if (row) {
      hasRow = true;
      meta.title = row.title || meta.title;
      meta.purpose = row.purpose || meta.purpose;
      meta.agentConstraints = cleanRedundantPersonaText(row.constraints_text || meta.agentConstraints);
      meta.personaInstructions = cleanRedundantPersonaText(row.instructions || meta.personaInstructions);
      if (row.model) meta.assignedModel = row.model;
      meta.skillsList = _safeParseSkills(row.skills);
    }
  } catch (e) {
    process.stderr.write(`[mcp konoha] Error reading agent row from DB: ${e instanceof Error ? e.message : String(e)}\n`);
  } finally { _closeConn(rowConn); }

  // Resident supervisors sit outside the 9-ninja roster, so seedAgents omits their DB row.
  if (!hasRow && isResidentSupervisorAgent(dbAgentName)) {
    const def = (getAdvisorAgentDefinition() || {}) as Record<string, string | undefined>;
    meta.title = def.title || meta.title;
    meta.purpose = def.purpose || meta.purpose;
    meta.agentConstraints = cleanRedundantPersonaText(def.constraints || '');
    meta.personaInstructions = cleanRedundantPersonaText(def.instructions || '');
  }
  return meta;
}

function _detectPackageFramework(pkgPath: string): string | null {
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const pkg = fs.readFileSync(pkgPath, 'utf8').toLowerCase();
    if (pkg.includes('next')) return 'nextjs';
    if (pkg.includes('svelte')) return 'svelte';
    if (pkg.includes('nuxt')) return 'nuxt';
    if (pkg.includes('angular') || pkg.includes('@angular')) return 'angular';
  } catch (err) { swallow(err, 'memory_subagent_runner:detectPackageFramework'); }
  return null;
}

function _resolveJoninSkills(resolvedProjPath: string, instructions: string, context: unknown, currentSkills: string[]): string[] {
  const cleaned = currentSkills.filter((s) => !s.toLowerCase().startsWith('antislop'));
  if (cleaned.length > 0) return cleaned;
  let targetFw = resolvedProjPath && fs.existsSync(resolvedProjPath) ? _detectPackageFramework(path.join(resolvedProjPath, 'package.json')) : null;
  if (!targetFw) {
    const combined = `${instructions} ${typeof context === 'string' ? context : ''}`.toLowerCase();
    targetFw = (combined.includes('next') || combined.includes('react')) ? 'nextjs'
      : combined.includes('svelte') ? 'svelte'
      : combined.includes('nuxt') ? 'nuxt'
      : combined.includes('angular') ? 'angular' : 'nextjs';
  }
  return ['jonin-skill/reference-style-design', `jonin-skill/${targetFw}-ui-expert`, `jonin-skill/motion-${targetFw}`, `jonin-skill/${targetFw}-code-expert`, 'jonin-skill/taste-skill-frontend-expert', 'jonin-skill'];
}

function _buildTasteSkillBlock(tasteDials: Record<string, number | undefined> | null): string {
  const dials = tasteDials || {};
  const varDial = dials.design_variance !== undefined ? dials.design_variance : 8;
  const motDial = dials.motion_intensity !== undefined ? dials.motion_intensity : 7;
  const densDial = dials.visual_density !== undefined ? dials.visual_density : 6;
  return (
    '### Taste-Skill Design Engine: Design Brief & Anti-Template Directives (First-Pass 6-Gate):\n' +
    '- 1) Theme: Light/Dark/System [data-theme-toggle] (localStorage/matchMedia/0-FOUC <head>) + --header-scrolled-bg/--header-scrolled-fg (>=4.5:1).\n' +
    '- Anti-Template Gate: 9-field design brief + konoha.build_from_text first; 375/768/1440; zero emojis; Phosphor icons.\n' +
    `- Dials: DESIGN_VARIANCE=${varDial}/10 | MOTION_INTENSITY=${motDial}/10 | VISUAL_DENSITY=${densDial}/10\n` +
    '- 4-gradient color system & full glassmorphism: 2) --g1..--g4/--grad-1..--grad-4 analogous OKLCH (C<=0.13 light/<=0.10 dark, monotonic L gap>=0.12, tinted --bg; ban 234-355deg, neon cyan C>0.14, electric lime, #3B82F6/blue-*, orange->pink/teal->purple/cyan->magenta, screen washout), applied var(--grad-mesh)/var(--grad-ambient). 3) Single blur (20px light/24px dark via --glass-blur + saturate(180%)), token-tinted --glass-bg, 1px --glass-border, inset 0 1px 0 var(--glass-highlight), @supports fallback, >=4.5:1 worst-case stop contrast (NO glass-on-glass stacking or neon glow; ban bg-white/bg-[var(--bg-surface)]). 4) Never CSS-only: JS-driven Motion/Three.js(WebGL ALLOWED)/Canvas/WAAPI/RAF/gsap with lifecycle cleanup & token-driven JS colors. 5) w-full hero_layout_pattern (<img>/3D). 6) Compact nav + md:hidden data-bottom-dock (no drawer).\n' +
    '- Hygiene: Three.js allowed; ban ONLY THREE.Clock & PCFSoftShadowMap (use THREE.Timer+PCFShadowMap), <html data-scroll-behavior="smooth"> (Next.js), Build by konoha meta+footer, rtk npx aislop scan --changes.\n'
  );
}

const COMPACT_DOC_CORE = '[doc-design-core] document/spreadsheet/presentation/diagram_create, animation_export, FTS5 skills, T01-T20 light mode, AI <3.0%, CV>=0.85.\n';
const _compactTasteCore = (full: string): string =>
  `[taste-core] Light/Dark/System [data-theme-toggle] (0-FOUC)+--header-scrolled-bg/fg; ${(full.match(/- Dials:[^\n]+/)?.[0] || 'DESIGN_VARIANCE=8/10 | MOTION_INTENSITY=7/10 | VISUAL_DENSITY=6/10').replace(/^- Dials:\s*/, '')}; analogous OKLCH --g1..4/--grad-1..4+var(--grad-mesh/ambient); single-blur glass (--glass-blur 20px/24px, token tint, @supports, no glass-on-glass, >=4.5:1); JS-driven Motion/Three.js allowed+lifecycle+token JS colors; w-full hero; THREE.Timer+PCFShadowMap; aislop 0.\n`;

function _buildTokubetsuDocBlock(): string {
  return (
    '### Tokubetsu-Jonin Document Engineering & Design Directives:\n' +
    '- Native Tools: document_create (DOCX/PDF), spreadsheet_create (XLSX), presentation_create (PPTX), diagram_create (SVG), animation_export (WebP).\n' +
    '- Skills via FTS5/RAG: Query konoha.find_skill and konoha.get_skill; never read raw markdown directly.\n' +
    '- Fonts & Themes: Inter, JetBrains Mono. 20 Production Themes (T01-T20). Pure light mode, zero dark fills.\n' +
    '- Quality Gate: Heuristic penalty < 3.0, flagged paragraph ratio < 3.0%, active voice, no formulaic clichés, metadata scrubbed (not proof of authorship).\n'
  );
}

function _loadSkillsContent(skillsList: string[], agentName: string, targetLang: SupportedTaskLanguage = 'en'): string[] {
  if (!Array.isArray(skillsList) || skillsList.length === 0) return [];
  let skillConn: DbConnection | null = null;
  const skillsContent: string[] = [];
  try {
    skillConn = getDb();
    const queryStmt = skillConn.prepare('SELECT content, type FROM skills WHERE name = ?');
    const seen = new Set<string>();
    for (const skillName of skillsList) {
      if (skillsContent.length >= 3) break;
      const resolved = skillName ? (fuzzyResolveSkill(skillName, skillConn) || skillName) : '';
      if (!resolved || seen.has(resolved)) continue;
      seen.add(resolved);
      if (!authorizeSkillAccess({ skillName: resolved, tags: lookupSkillTags(skillConn, resolved), agentName }).authorized) continue;
      const row = queryStmt.get(resolved) as { content?: string; type?: string } | undefined;
      if (!row?.content) continue;
      const langBody = selectBilingualSkillSection(row.content.trim(), targetLang).content;
      const body = langBody.replace(/^---[\s\S]*?---\s*/, '').trim() || langBody.trim();
      const preview = body.substring(0, 320).trim() + (body.length > 320 ? '... (Call konoha.get_skill)' : '');
      skillsContent.push(`### ${row.type === 'skill' ? 'Skill' : 'Reference'}: ${resolved}\n\n${preview}`);
    }
  } catch (e) {
    process.stderr.write(`[mcp ${agentName}] Error loading skill definitions: ${e instanceof Error ? e.message : String(e)}\n`);
  } finally { _closeConn(skillConn); }
  return skillsContent;
}

function _unsupportedSpawnError(raw: string): AnyRec | null {
  if (!raw || !raw.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(raw) as AnyRec;
    if (parsed && (parsed.error_code === 'UNSUPPORTED_NATIVE_SPAWN' || parsed.code === 'SKILL_AUTHORIZATION_DENIED')) return parsed;
  } catch (err) { swallow(err, 'memory_subagent_runner:unsupportedSpawnError'); }
  return null;
}

function _resolveSpawnDirective(params: {
  isChildWorker: boolean; client: string; agent: string; skills: string[];
  projectPath: string; prompt: string; worktreePath?: string; worktree?: unknown; piSubagentSupported?: boolean; languageAnchor?: string | null;
}): { spawnDirective?: string; spawnError?: AnyRec } {
  if (params.isChildWorker) return { spawnDirective: undefined, spawnError: undefined };
  const raw = buildSpawnDirective({
    ...params,
    worktreePath: params.worktreePath || undefined,
    worktree: params.worktree || null
  });
  const spawnError = _unsupportedSpawnError(raw);
  return spawnError ? { spawnDirective: undefined, spawnError } : { spawnDirective: raw || undefined, spawnError: undefined };
}

function _buildTaskInstructions(opts: ParsedTaskOptions, dorResult: { ready?: boolean; missing?: string[] }): string {
  let out = typeof opts.task === 'string' ? opts.task.trim() : '';
  if (dorResult && !dorResult.ready && Array.isArray(dorResult.missing) && dorResult.missing.length > 0) {
    out += '\n\n### Definition-of-Readiness (DoR) Advisory Hints:\n' + dorResult.missing.map((m) => `- ${m}`).join('\n');
  }
  for (const [title, val] of [['Context & Relevant Code Paths', opts.context], ['Execution Constraints', opts.constraints]] as const) {
    const text = typeof val === 'string' ? val.trim() : (Array.isArray(val) ? val.join('\n') : '');
    if (text) out += `\n\n### ${title}:\n${text}`;
  }
  if (opts.worktree) {
    try {
      const { buildWorktreeDirective } = _requireModule<{ buildWorktreeDirective: (w: unknown) => string }>(['./worktree_isolation', '../../src/mcp/worktree_isolation']);
      const d = buildWorktreeDirective(typeof opts.worktree === 'string' ? { worktree_path: opts.worktree } : opts.worktree);
      if (d) out += `\n\n${d}`;
    } catch (err) { swallow(err, 'memory_subagent_runner:buildWorktreeDirective'); }
  }
  return out;
}

function _assembleSystemPrompt(data: {
  dbAgentName: string; title: string; purpose: string; agentConstraints: string; personaInstructions: string;
  projectContextBlock: string; soulBehaviorBlock: string; tasteSkillBlock: string; docDesignBlock: string;
  skillsList: string[]; skillsContent: string[]; effFlowHash: string | null; agentName: string; client: string; maxBytes?: number;
}): string {
  const { dbAgentName, title, purpose, agentConstraints, personaInstructions, projectContextBlock, soulBehaviorBlock, tasteSkillBlock, docDesignBlock, skillsList, skillsContent, effFlowHash, agentName, client } = data;
  const staticHeader = (
    '[Konoha Token Preservation: Active - High-Efficiency Context]\n\n' +
    'IMPORTANT: The TASK INSTRUCTIONS at the bottom are the complete, authoritative task. ' +
    'Never reinterpret, narrow, or replace them. Fix the ORIGINAL task first, then report any new bug; never abandon prior work.\n\n'
  );
  const MAX_PERSONA_BYTES = 1100;
  const ceilingBytes = typeof data.maxBytes === 'number' && Number.isFinite(data.maxBytes) ? Math.floor(data.maxBytes) : PROMPT_CEILING_BYTES;
  const prefix = `${staticHeader}You are @${dbAgentName} (${title}).\nPurpose: ${purpose}\n`;
  const constraintsBlock = `Constraints: ${truncateAtBoundary(agentConstraints, 600)}\n\n`;
  const instructionsPrefix = 'Instructions: ';
  const TRUNCATE_SUFFIX_LEN = 16;
  const personaCap = Math.max(0, MAX_PERSONA_BYTES - (prefix.length + constraintsBlock.length + instructionsPrefix.length + 1) - TRUNCATE_SUFFIX_LEN);
  const isReadOnlyRole = dbAgentName === 'genin' || dbAgentName === 'chunin' || dbAgentName === 'kage' || dbAgentName === 'advisor';
  const DIFF_FOOTER = isReadOnlyRole
    ? ''
    : 'Conflict Diff Format:\nFILE: path/to/file\n<<<<<<< original\n[orig]\n=======\n[replacement]\n>>>>>>>\n';

  const flowSkillsHeader = effFlowHash && skillsList.length > 0 ? `Active Flow Skills (Bound to Flow ${effFlowHash}): ${skillsList.join(', ')}\n\n` : '';
  let skillsSection = '';
  if (skillsContent.length > 0) skillsSection = (flowSkillsHeader || 'Available Skills:\n') + skillsContent.join('\n\n') + '\n\n';
  else if (skillsList.length > 0) skillsSection = flowSkillsHeader || `Available Skills:\nOn-Demand Reference Skills: ${skillsList.join(', ')}\n\n`;

  const effectiveClient = clientDetection.resolveFirstSpawnClient([client, getActiveClient(), clientDetection.detectActiveClient()], 'universal');
  const mcpBlock = buildSubagentMcpBlock(effectiveClient, agentName);
  const compactTasteBlock = tasteSkillBlock ? _compactTasteCore(tasteSkillBlock) : '';
  type SlotMode = 'full' | 'compact' | 'omit';
  const renderSlot = (full: string, compact: string, mode: SlotMode, omitMarker: string): string =>
    !full ? '' : `${mode === 'full' ? full : (mode === 'compact' ? compact : omitMarker)}\n`;
  const buildBody = (pChars: number, tMode: SlotMode, dMode: SlotMode, compactCtx = false): string => [
    `${prefix}${instructionsPrefix}${(pChars > 0 ? truncateAtBoundary(personaInstructions, pChars) : '') || '(see TASK INSTRUCTIONS)'}\n${constraintsBlock}`,
    tMode === 'omit' ? renderSlot(tasteSkillBlock, compactTasteBlock, 'omit', 'Invariant: [taste-block omitted: budget]') : '',
    dMode === 'omit' ? renderSlot(docDesignBlock, COMPACT_DOC_CORE, 'omit', 'Invariant: [doc-design-block omitted: budget]') : '',
    projectContextBlock ? `${compactCtx ? truncateAtBoundary(projectContextBlock, 150) : projectContextBlock}\n` : '',
    soulBehaviorBlock ? `${soulBehaviorBlock}\n` : '',
    tMode !== 'omit' ? renderSlot(tasteSkillBlock, compactTasteBlock, tMode, 'Invariant: [taste-block omitted: budget]') : '',
    dMode !== 'omit' ? renderSlot(docDesignBlock, COMPACT_DOC_CORE, dMode, 'Invariant: [doc-design-block omitted: budget]') : '',
    `${mcpBlock}\n`
  ].join('');
  // Keep disciplines & skill preview; downgrade directives full -> compact core -> explicit omit marker (never silent drop).
  const requiredSkillReserve = Math.min(Buffer.byteLength(skillsSection, 'utf8'), MIN_SKILL_PREVIEW_BYTES);
  const tailReserve = Buffer.byteLength(DIFF_FOOTER, 'utf8') + 2 + requiredSkillReserve;
  const reserve = Buffer.byteLength(buildDisciplineContract(), 'utf8') + tailReserve;
  const minReserve = Math.min(Buffer.byteLength(buildDisciplineContract({ includeAdhd: false, includeAntislop: true }), 'utf8'), 420) + tailReserve;
  const jTaste: SlotMode = dbAgentName === 'jonin' ? 'full' : 'compact';
  const compactFallback = buildBody(0, 'compact', 'compact', true);
  const candidates = [
    buildBody(personaCap, 'full', 'full'), buildBody(Math.min(personaCap, 600), 'full', 'full'),
    buildBody(Math.min(personaCap, 600), 'full', 'compact'), buildBody(Math.min(personaCap, 400), jTaste, 'compact'),
    buildBody(Math.min(personaCap, 200), jTaste, 'compact'), buildBody(0, jTaste, 'compact'),
    buildBody(0, jTaste, 'compact', true)
  ];
  let prompt = candidates.find((c) => ceilingBytes - Buffer.byteLength(c, 'utf8') >= reserve)
    || candidates.find((c) => ceilingBytes - Buffer.byteLength(c, 'utf8') >= minReserve)
    || (dbAgentName === 'jonin' && ceilingBytes - Buffer.byteLength(compactFallback, 'utf8') >= minReserve
      ? compactFallback
      : buildBody(0, 'omit', 'omit', true));

  const disciplineBlock = resolveDisciplineBlock(ceilingBytes - Buffer.byteLength(prompt, 'utf8') - Buffer.byteLength(DIFF_FOOTER, 'utf8') - requiredSkillReserve - 1);
  if (disciplineBlock) prompt += `${disciplineBlock}\n`;
  const skillsBudget = ceilingBytes - Buffer.byteLength(prompt, 'utf8') - Buffer.byteLength(DIFF_FOOTER, 'utf8');
  if (Buffer.byteLength(skillsSection, 'utf8') > skillsBudget) {
    skillsSection = skillsBudget > TRUNCATE_SUFFIX_LEN ? `${sliceBytesPreservingHeadMiddleTail(skillsSection, skillsBudget - 1, { markerLabel: 'truncated' })}\n` : '';
  }
  return clampToBytes(prompt + skillsSection + DIFF_FOOTER, ceilingBytes);
}

function _parseTaskOptions(task: unknown, context: unknown, constraints: unknown, rest: unknown[]): ParsedTaskOptions {
  const [skills = null, tasteDials = null, projectPath = null, taskDir = null, sessionId = null, flowHash = null, taskId = null, client = null, worktree = null] = rest;
  if (typeof task === 'object' && task !== null) {
    const opts = task as AnyRec;
    return {
      task: opts.task || null, context: opts.context || null, constraints: opts.constraints || null,
      skills: (opts.skills as string[] | null) || null,
      tasteDials: (opts.tasteDials || opts.taste_dials || null) as Record<string, number | undefined> | null,
      projectPath: (opts.projectPath || opts.project_path || projectPath || null) as string | null,
      taskDir: (opts.taskDir || opts.task_dir || taskDir || null) as string | null,
      sessionId: (opts.sessionId || opts.session_id || sessionId || null) as string | null,
      flowHash: (opts.flowHash || opts.flow_hash || flowHash || null) as string | null,
      taskId: (opts.taskId || opts.task_id || taskId || null) as string | null,
      client: (opts.client || client || null) as string | null,
      worktree: (opts.worktree || opts.worktree_path || worktree || null) as string | { worktree_path?: string } | null,
      isChildWorker: Boolean(opts.isChildWorker),
      observedInputTokens: opts.observedInputTokens ?? opts.input_tokens,
      agentInputTokenQuota: opts.agentInputTokenQuota ?? opts.agent_input_token_quota,
      piSubagentSupported: typeof opts.piSubagentSupported === 'boolean'
        ? opts.piSubagentSupported
        : (typeof opts.pi_subagent_supported === 'boolean' ? opts.pi_subagent_supported : undefined),
      retrievalOptions: (opts.retrievalOptions && typeof opts.retrievalOptions === 'object'
        ? opts.retrievalOptions
        : (opts.retrieval_options && typeof opts.retrieval_options === 'object' ? opts.retrieval_options : undefined)) as Record<string, unknown> | undefined,
      explicitLanguage: extractExplicitLanguageOption(opts), languageContract: opts.languageContract
    };
  }
  return {
    task, context, constraints, skills: (skills as string[] | null) ?? null,
    tasteDials: (tasteDials as Record<string, number | undefined> | null) ?? null,
    projectPath: (projectPath as string | null) ?? null, taskDir: (taskDir as string | null) ?? null,
    sessionId: (sessionId as string | null) ?? null, flowHash: (flowHash as string | null) ?? null,
    taskId: (taskId as string | null) ?? null, client: (client as string | null) ?? null,
    worktree: (worktree as string | { worktree_path?: string } | null) ?? null
  };
}

function _buildFixedTailBlocks(dbAgentName: string, skillsList: string[], flowHash: string | null, isKonohaRepo = false): string {
  const dualBoundaryAnchor = (
    '## Critical Invariants & Non-Negotiables (Dual-Boundary Anchor)\n\n' +
    '- STRICT FACTUAL TRUTH: Never fabricate test results or simulated output.\n' +
    (isKonohaRepo
      ? '- NO-PUSH / COMMIT: Never git push, publish, or tag. Local author: `andycungkrinx91 <andy.silva270114@gmail.com>`.\n' +
        '- PROXY GATEWAY: Preserve local OpenAI proxy (port 19999).\n'
      : '- NO-PUSH / COMMIT: Never git push, publish, or tag without explicit user authorization.\n') +
    '- BOUNDED & CODE INTEL: Use Konoha MCP bounded tools and `mcp__konoha__code_search`/`code_symbol`/`code_impact` (abs root); no shell cat/head/grep.\n' +
    '- RTK IS MANDATORY: Prefix shell and test runs with `rtk <command>`; fetch web pages with `rtk curl <url>`, never bare curl/wget/fetch.\n' +
    (RESEARCH_AGENTS.has(dbAgentName) ? buildResearchFetchRule(dbAgentName) : '') +
    (dbAgentName === 'genin' ? '- GENIN READ-ONLY: Strictly read-only; never write, edit, or delete files.\n' : '') +
    '- ZERO-AI-SLOP & KAGE 98% CONFIDENCE GATE: Embody soul archetype; run `rtk aislop scan --changes` (100/100, 0 findings); block delivery if confidence < 98%.\n\n'
  );
  const executionProtocol = (
    `You are ${dbAgentName}. Hand this contract to the spawned \`${dbAgentName}\` subagent; do not execute it yourself.\n\n` +
    '## Execution Protocol\n\n' +
    `0. Activate skills: \`konoha.use_skills(skills=${JSON.stringify(skillsList)}${flowHash ? `, flow_hash="${flowHash}"` : ''})\`.\n` +
    '1. Search with `code_search`; prefix shell commands with `rtk`.\n' +
    `2. Embody ${dbAgentName} soul; keep context, constraints, and boundaries intact.\n` +
    (dbAgentName === 'genin'
      ? '3. Genin Read-Only: explore only; never create, edit, or delete files.\n'
      : '3. Execute TASK INSTRUCTIONS in the spawned subagent.\n') +
    '4. Validate (0 errors/warnings) + `rtk aislop scan --changes` (0 findings).\n' +
    '5. Report evidence via `report_from_agent`, then `@kage` review.\n\n'
  );
  return `${dualBoundaryAnchor}${executionProtocol}`;
}

function _resolveSkillsAndAuth(
  dbAgentName: string,
  opts: ParsedTaskOptions,
  instructions: string,
  resolvedProjPath: string,
  initialSkills: string[]
): { skillsList: string[]; deniedSkillBlock: { denied: AnyRec } | null } {
  let skillsList = Array.isArray(opts.skills) && opts.skills.length > 0 ? [...opts.skills] : initialSkills;
  if (opts.flowHash) {
    try {
      const flowSkills = personaMemory.getFlowSkills(opts.flowHash).filter((x): x is string => typeof x === 'string');
      if (flowSkills.length > 0) {
        skillsList = Array.isArray(opts.skills) && opts.skills.length > 0 ? Array.from(new Set([...skillsList, ...flowSkills])) : flowSkills;
      }
    } catch (err) { swallow(err, 'memory_subagent_runner:getFlowSkills'); }
  }
  let conn: DbConnection | null = null;
  let deniedSkillBlock: { denied: AnyRec } | null = null;
  try { conn = getDb(); } catch (err) { swallow(err, 'memory_subagent_runner:getDb'); }
  try {
    if (conn && skillsList.length === 0 && instructions) {
      try {
        const auto = autoloadSkillsFromPrompt(instructions, conn, 3, { agentName: dbAgentName }).filter(
          (skillName) => authorizeSkillAccess({ skillName, tags: lookupSkillTags(conn as DbConnection, skillName), agentName: dbAgentName }).authorized
        );
        if (auto.length > 0) skillsList = auto;
      } catch (err) { swallow(err, 'memory_subagent_runner:autoloadSkillsFromPrompt'); }
    }
    if (dbAgentName === 'jonin') {
      skillsList = _resolveJoninSkills(resolvedProjPath, instructions, opts.context, skillsList);
    } else if (skillsList.some((s) => s.startsWith('jonin-skill'))) {
      skillsList = skillsList.filter((s) => !s.toLowerCase().startsWith('antislop'));
    }
    deniedSkillBlock = findUnauthorizedSkill(skillsList, dbAgentName, conn);
  } finally { _closeConn(conn); }
  return { skillsList, deniedSkillBlock };
}

export function _prepareAgentRun(
  agentName: string,
  task: unknown = null,
  context: unknown = null,
  constraints: unknown = null,
  rest: unknown[] = []
): PreparedAgentRun | { earlyReturn: string } {
  const opts = _parseTaskOptions(task, context, constraints, rest);
  const resolvedProjPath = opts.projectPath || getWorkspaceRoot() || process.cwd();
  const cd = _requireModule<ClientDetectionModule>(['./client_detection', '../../src/mcp/client_detection']);
  const rawClient = cd.pickRawClient([opts.client, getActiveClient(), cd.detectActiveClient()]);
  const spawnClient = cd.resolveDetectedSpawnClient(rawClient, 'universal');
  const resolvedSessionId = opts.sessionId || cd.getActiveSessionId(resolvedProjPath, rawClient);
  cd.getAndIncrementSessionTurn(cd.getSessionKey(resolvedProjPath, resolvedSessionId));

  if (typeof opts.task !== 'string' || !opts.task.trim() || /\b(read|check|load|process|open)\s+(prompt\.md|delegate\.md)\b/i.test(opts.task)) {
    return { earlyReturn: JSON.stringify({ status: 'error', reason: 'retired_file_ipc', error: 'File-based IPC (delegate.md / prompt.md) is retired and rejected. Pass task instructions, context, constraints, and skills via direct structured MCP arguments.' }) };
  }
  const sdlcManager = _requireModule<{
    getProjectSdlcConfig: (projectPath: string) => AnyRec; checkReadiness: (task: string, projectPath: string) => { ready?: boolean; missing?: string[] };
    getTask: (taskId: string) => { evidence?: AnyRec } | null; updateTask: (taskId: string, patch: AnyRec) => void;
  }>(['../workflow/kage-reviewer/sdlc_manager', '../../src/workflow/kage-reviewer/sdlc_manager']);
  const sdlcConfig = sdlcManager.getProjectSdlcConfig(resolvedProjPath);
  const dorResult = sdlcManager.checkReadiness(opts.task, resolvedProjPath);
  if (sdlcConfig.dor_mode === 'enforced' && !dorResult.ready) {
    return { earlyReturn: JSON.stringify({ status: 'blocked', phase: 'dor', message: 'DoR check failed in enforced mode.', missing: dorResult.missing, dor_result: dorResult }) };
  }
  let instructions = _buildTaskInstructions(opts, dorResult);
  const dbAgentName = (agentName.startsWith('mcp_') ? agentName.substring(4) : agentName).replace(/_/g, '-');
  const effTaskDir = getResolvedTaskDir(opts.taskDir, resolvedProjPath, resolvedSessionId);
  const explicitSt = opts.taskDir && fs.existsSync(path.join(effTaskDir, 'status.json')) ? loadWorkflowStatus(effTaskDir) : null;
  const langCtx = enforceOrInitializeTaskLanguageContract({ status: explicitSt as AnyRec | null, state: opts.languageContract ? { languageContract: opts.languageContract, explicitLanguage: opts.explicitLanguage } : undefined, incomingPrompt: typeof opts.task === 'string' ? opts.task : undefined, explicitLanguage: opts.explicitLanguage, contextLabel: '_prepareAgentRun', allowAutoInit: true });
  if (langCtx) instructions = `Language Contract: ${langCtx.anchor}\n\n${instructions}`;
  const steerCtx = consumeAdvisorSteerContext(effTaskDir, dbAgentName, { taskId: opts.taskId || null });
  if (steerCtx.block) instructions = `${steerCtx.block}\n\n${instructions}`;
  const sharedRows = readSharedContext({ taskId: resolveTaskId({ taskDir: effTaskDir }), excludeAgent: dbAgentName, projectPath: resolvedProjPath, sessionId: resolvedSessionId });
  const meta = _resolveAgentDbMetadata(dbAgentName);
  const { skillsList, deniedSkillBlock } = _resolveSkillsAndAuth(dbAgentName, opts, instructions, resolvedProjPath, meta.skillsList);
  if (deniedSkillBlock) {
    return { earlyReturn: JSON.stringify({ status: 'blocked', phase: 'skill_authorization', agent: dbAgentName, flow_hash: opts.flowHash || undefined, project_path: resolvedProjPath, session_id: resolvedSessionId, ...deniedSkillBlock.denied }) };
  }

  if (opts.taskId) {
    try {
      const existingTask = sdlcManager.getTask(opts.taskId);
      const existingEvidence = existingTask?.evidence && typeof existingTask.evidence === 'object' ? existingTask.evidence : {};
      sdlcManager.updateTask(opts.taskId, {
        status: 'in_progress',
        evidence: { ...existingEvidence, active_agent: dbAgentName, phase: 'execution', project_path: resolvedProjPath, skills_bound: skillsList }
      });
    } catch (err) { swallow(err, 'memory_subagent_runner:updateTask'); }
  }
  let soulBehaviorBlock = '';
  try {
    const soulInfo = personaMemory.getSoul({ agentName: dbAgentName, projectPath: resolvedProjPath });
    if (soulInfo?.behavior_directive) soulBehaviorBlock = `${soulInfo.behavior_directive}\n`;
  } catch (err) { swallow(err, 'memory_subagent_runner:getSoul'); }
  return {
    agentName, opts, dbAgentName, spawnClient, resolvedProjPath, resolvedSessionId, sdlcConfig, effTaskDir, steerCtx, meta, skillsList, langCtx,
    instructions, skillsContent: _loadSkillsContent(skillsList, agentName, langCtx?.contract.response_language || 'en'), soulBehaviorBlock, sharedRows,
    tasteSkillBlock: dbAgentName === 'jonin' ? _buildTasteSkillBlock(opts.tasteDials) : '',
    docDesignBlock: dbAgentName.includes('tokubetsu') ? _buildTokubetsuDocBlock() : ''
  };
}

export function _finalizeAgentRun(p: PreparedAgentRun, projectContextBlock: string): string {
  let { instructions } = p;
  const turnEnvelope = prepareAgentTurnEnvelope({
    opts: p.opts, dbAgentName: p.dbAgentName, spawnClient: p.spawnClient, resolvedProjPath: p.resolvedProjPath,
    resolvedSessionId: p.resolvedSessionId, sdlcConfig: p.sdlcConfig, effTaskDir: p.effTaskDir, instructions,
    extraBytes: Buffer.byteLength(`${p.skillsContent.join('\n\n')}${projectContextBlock}`, 'utf8'),
    todoHelpers: { syncTodoAndWalkthrough, formatTodoSyncBlock, markAgentTodoInProgress },
    workflowHelpers: { loadWorkflowStatus, saveWorkflowStatus }
  });
  instructions = turnEnvelope.instructions;
  const { todoSync, quotaCheck } = turnEnvelope;
  let taskBlock = `## TASK INSTRUCTIONS\n\n${instructions}\n`;
  // Sibling findings are task-scoped; reserve their bytes first so background recall trims before findings drop.
  const sharedBlock = formatSharedContextBlock(p.sharedRows, SC_MAX_BYTES);
  const promptCeiling = PROMPT_CEILING_BYTES - (sharedBlock ? Buffer.byteLength(sharedBlock, 'utf8') + 2 : 0);
  const tailCeiling = promptCeiling - SYSTEM_PROMPT_FLOOR_BYTES;
  const fixedTail = _buildFixedTailBlocks(p.dbAgentName, p.skillsList, p.opts.flowHash, isKonohaRepository(p.resolvedProjPath));
  if (Buffer.byteLength(fixedTail + taskBlock, 'utf8') > tailCeiling) {
    instructions = clampToBytes(instructions, Math.max(0, tailCeiling - Buffer.byteLength(fixedTail, 'utf8') - 24));
    taskBlock = `## TASK INSTRUCTIONS\n\n${instructions}\n`;
  }
  const tailBlocks = `${fixedTail}${taskBlock}`;
  const isChildWorker = Boolean(p.opts.isChildWorker || process.env.KONOHA_IS_CHILD_WORKER === '1');
  const systemPrompt = _assembleSystemPrompt({
    dbAgentName: p.dbAgentName, title: p.meta.title, purpose: p.meta.purpose, agentConstraints: p.meta.agentConstraints,
    personaInstructions: p.meta.personaInstructions, projectContextBlock, soulBehaviorBlock: p.soulBehaviorBlock,
    tasteSkillBlock: p.tasteSkillBlock, docDesignBlock: p.docDesignBlock, skillsList: p.skillsList, skillsContent: p.skillsContent,
    effFlowHash: p.opts.flowHash, agentName: p.agentName, client: p.spawnClient,
    maxBytes: promptCeiling - Buffer.byteLength(tailBlocks, 'utf8') - 2
  });
  const instruction = clampToBytes(`${systemPrompt}\n\n${tailBlocks}`.trim(), promptCeiling);
  const finalInstruction = sharedBlock ? `${instruction}\n\n${sharedBlock}` : instruction;
  const resolvedWorktreePath = p.opts.worktree ? (typeof p.opts.worktree === 'string' ? p.opts.worktree : p.opts.worktree.worktree_path) : undefined;
  const { spawnDirective, spawnError } = _resolveSpawnDirective({
    isChildWorker, client: p.spawnClient, agent: p.dbAgentName, skills: p.skillsList,
    projectPath: resolvedWorktreePath || p.resolvedProjPath, prompt: typeof p.opts.task === 'string' ? p.opts.task : '',
    worktreePath: resolvedWorktreePath,
    worktree: p.opts.worktree, piSubagentSupported: p.opts.piSubagentSupported, languageAnchor: p.langCtx?.anchor || null
  });
  if (spawnError && spawnError.code === 'SKILL_AUTHORIZATION_DENIED') {
    return JSON.stringify({ status: 'blocked', phase: 'skill_authorization', agent: p.dbAgentName, ...spawnError });
  }
  const preReportUiGate = p.dbAgentName === 'jonin' ? { hard_blocking: true, required_first_pass: ['css_grad_1_to_4_and_mesh', 'zero_purple_palette', 'all_card_full_glassmorphism', 'full_framer_motion_choreography', 'creative_hero_composition', 'full_width_hero_banner_image', 'compact_frosted_nav', 'dark_light_system_theme_toggle', 'frosted_bottom_menu_dock', 'runtime_hygiene'] } : undefined;
  const compactWalkthrough = Array.isArray(todoSync.walkthrough_steps)
    ? (todoSync.walkthrough_steps as Array<{ step?: unknown; id?: unknown; status?: unknown }>).map((s) => ({ step: s.step, id: s.id, status: s.status }))
    : todoSync.walkthrough_steps;
  const rawDir = (todoSync.client_todo_directive && typeof todoSync.client_todo_directive === 'object')
    ? todoSync.client_todo_directive as { native_tool?: unknown; progress_summary?: unknown; active_walkthrough_step?: unknown }
    : null;
  const compactDirective = rawDir
    ? { native_tool: rawDir.native_tool, progress_summary: rawDir.progress_summary, active_walkthrough_step: rawDir.active_walkthrough_step }
    : todoSync.client_todo_directive;
  const compactTodos = Array.isArray(todoSync.todos)
    ? (todoSync.todos as Array<{ id?: unknown; content?: unknown; status?: unknown; agent?: unknown }>).map((t) => ({
      id: t.id, content: t.content, status: t.status, agent: t.agent
    }))
    : todoSync.todos;
  const res = JSON.stringify({
    status: spawnError ? 'unsupported_native_spawn' : 'ready', phase: 'execution', agent: p.dbAgentName, model: p.meta.assignedModel,
    mandatory_next_step: p.dbAgentName === 'kage' ? 'delivery' : 'kage_review', flow_hash: p.opts.flowHash || undefined,
    project_path: p.resolvedProjPath, session_id: p.resolvedSessionId, task_dir: p.effTaskDir, worktree_path: resolvedWorktreePath,
    spawn_directive: spawnDirective, spawn_error: spawnError, pre_report_ui_gate: preReportUiGate,
    ...(p.langCtx ? { language_contract: p.langCtx.contract, language_anchor: p.langCtx.anchor } : {}),
    advisor_steers_delivered: p.steerCtx.pending.length > 0 ? p.steerCtx.pending : undefined,
    todos: compactTodos, walkthrough_steps: compactWalkthrough,
    client_todo_directive: compactDirective, quota_compaction: quotaCheck, instructions: finalInstruction
  });
  logToolCall(p.agentName, `project_path=${p.resolvedProjPath} session_id=${p.resolvedSessionId} task_dir=${p.effTaskDir}`, res, p.dbAgentName);
  return res;
}

export function runMcpAgent(
  agentName: string, task: unknown = null, context: unknown = null, constraints: unknown = null, ...rest: unknown[]
): string {
  const prep = _prepareAgentRun(agentName, task, context, constraints, rest);
  if ('earlyReturn' in prep && prep.earlyReturn !== undefined) return prep.earlyReturn;
  const ready = prep as PreparedAgentRun;
  return _finalizeAgentRun(ready, _formatProjectContext(ready.dbAgentName, ready.instructions, ready.resolvedProjPath, ready.resolvedSessionId));
}

export async function runMcpAgentAsync(
  agentName: string, task: unknown = null, context: unknown = null, constraints: unknown = null, ...rest: unknown[]
): Promise<string> {
  const asyncMod = _requireModule<{ runMcpAgentAsync: (a: string, t: unknown, c: unknown, r: unknown, ...rest: unknown[]) => Promise<string> }>([
    './memory_subagent_async', '../../src/mcp/memory_subagent_async'
  ]);
  return asyncMod.runMcpAgentAsync(agentName, task, context, constraints, ...rest);
}
