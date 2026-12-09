#!/usr/bin/env node
/**
 * Antigravity PreInvocation hook — session agent.json cache + orchestrator nudge.
 * NOTE: injectSteps toolCall for define_subagent breaks on this Antigravity build
 * ("unknown injected step type"). Registration is handled via:
 *   1) orchestrator define_subagent (sanitized by PreToolUse hook)
 *   2) ~/.gemini/antigravity-cli/agents/<name>/agent.json cache
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

type ParseYamlFn = ((raw: string) => unknown) | null;
let cachedParseYaml: ParseYamlFn | undefined;
function getParseYaml(): ParseYamlFn {
  if (cachedParseYaml !== undefined) return cachedParseYaml;
  for (const modId of ['@konoha/primitives', './agent_manager']) {
    try {
      const mod = require(modId) as { parseYaml?: unknown };
      if (typeof mod?.parseYaml === 'function') {
        cachedParseYaml = mod.parseYaml as (raw: string) => unknown;
        return cachedParseYaml;
      }
    } catch (_) { /* try next YAML parser candidate */ }
  }
  cachedParseYaml = null;
  return cachedParseYaml;
}
const { readStdinJson, brainDirFromTranscript } = require('./hook-base');

// Canonical roster source. The hook stays self-contained: if the module cannot
// be resolved (standalone hook install), fall back to a frozen literal list.
const CANONICAL_NINJA_FALLBACK = ['sannin', 'genin', 'kage', 'chunin', 'jonin', 'anbu', 'tokubetsu-jonin', 'akatsuki', 'yamanaka', 'advisor'];
let cachedCanonicalAgentNames: string[] | null = null;
function getCanonicalAgentNames(): string[] {
  if (cachedCanonicalAgentNames) return cachedCanonicalAgentNames;
  try {
    const mod = require('@konoha/kernel');
    const names = typeof mod.getDeployableAgentNames === 'function'
      ? mod.getDeployableAgentNames()
      : mod.getCanonicalAgentNames();
    if (Array.isArray(names) && names.length > 0) {
      cachedCanonicalAgentNames = names;
      return cachedCanonicalAgentNames;
    }
  } catch (_) { /* standalone hook: fall back to literal roster */ }
  cachedCanonicalAgentNames = CANONICAL_NINJA_FALLBACK.slice();
  return cachedCanonicalAgentNames;
}

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
// Self-contained: derive agent paths from HOME rather than importing bin/lib/paths.
const USER_AGENTS_YAML = path.join(HOME, '.agents', 'agents.yaml');
const GLOBAL_CLI_AGENTS_DIR = path.join(HOME, '.gemini', 'antigravity-cli', 'agents');
const GLOBAL_IDE_AGENTS_DIR = path.join(HOME, '.gemini', 'antigravity-ide', 'agents');
const GLOBAL_CONFIG_AGENTS_DIR = path.join(HOME, '.gemini', 'config', 'agents');

export function cleanStaleSessionAgents(base: string): string[] {
  const allowed = new Set(getCanonicalAgentNames().map((n) => String(n).toLowerCase()));
  const found: string[] = [];
  try {
    if (!base || !fs.existsSync(base)) return found;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!allowed.has(entry.name.toLowerCase())) found.push(entry.name);
    }
  } catch (_) { /* intentional best-effort: reporting must never crash the runtime */ }
  return found;
}

interface SessionAgentInput {
  name: string;
  title?: string;
  description?: string;
  model?: string;
  instructions?: string;
  constraints?: string;
  skills?: string[];
}

function _extractInstructionsFromAgentJson(json: Record<string, unknown>, customAgent: Record<string, unknown> | undefined): string | undefined {
  if (Array.isArray(customAgent?.systemPromptSections)) {
    const parts = (customAgent.systemPromptSections as Array<{ content?: unknown }>)
      .map((section) => (typeof section?.content === 'string' ? section.content : ''))
      .filter(Boolean);
    if (parts.length > 0) return parts.join('\n\n');
  }
  return typeof json.instructions === 'string' ? json.instructions : undefined;
}

function loadAgentsFromGlobalDir(): SessionAgentInput[] {
  const dirs = [GLOBAL_CLI_AGENTS_DIR, GLOBAL_IDE_AGENTS_DIR, GLOBAL_CONFIG_AGENTS_DIR];
  const seen = new Set<string>();
  const agents: SessionAgentInput[] = [];
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const subdirs = fs.readdirSync(dir, { withFileTypes: true })
        .filter((d: import('fs').Dirent) => d.isDirectory());
      for (const d of subdirs) {
        if (seen.has(d.name.toLowerCase())) continue;
        const agentPath = path.join(dir, d.name, 'agent.json');
        if (!fs.existsSync(agentPath)) continue;
        const json = JSON.parse(fs.readFileSync(agentPath, 'utf-8')) as Record<string, unknown>;
        const customAgent = (json.config as { customAgent?: Record<string, unknown> } | undefined)?.customAgent;
        const instructions = _extractInstructionsFromAgentJson(json, customAgent);
        const model = typeof customAgent?.model === 'string'
          ? customAgent.model
          : (typeof json.model === 'string' ? json.model : undefined);
        const description = typeof json.description === 'string' ? json.description : undefined;
        const constraints = typeof json.constraints === 'string' ? json.constraints : undefined;
        const skills = Array.isArray(json.skills)
          ? (json.skills as unknown[]).filter((s): s is string => typeof s === 'string')
          : undefined;
        seen.add(d.name.toLowerCase());
        agents.push({
          name: typeof json.name === 'string' && json.name ? json.name : d.name,
          ...(description !== undefined ? { description } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(instructions !== undefined ? { instructions } : {}),
          ...(constraints !== undefined ? { constraints } : {}),
          ...(skills !== undefined ? { skills } : {})
        });
      }
    } catch (_) { /* intentional best-effort fallback: failure here must never crash the runtime */ }
  }
  return agents;
}

export function loadAgents(): SessionAgentInput[] {
  try {
    if (fs.existsSync(USER_AGENTS_YAML)) {
      const parseYaml = getParseYaml();
      if (parseYaml) {
        const agents = parseYaml(fs.readFileSync(USER_AGENTS_YAML, 'utf-8'));
        if (Array.isArray(agents) && agents.length > 0) return agents as SessionAgentInput[];
      }
    }
  } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }
  return loadAgentsFromGlobalDir();
}

function resolveDeployableSessionAgents(agents: SessionAgentInput[]): SessionAgentInput[] {
  try {
    const mod = require('@konoha/kernel');
    if (typeof mod.getDeployableAgents === 'function') {
      return mod.getDeployableAgents(agents) as SessionAgentInput[];
    }
  } catch (_) { /* standalone hook: fall back to inline supervisor entry */ }
  const list = Array.isArray(agents) ? agents.slice() : [];
  const seen = new Set(list.map((a) => String(a && a.name ? a.name : '').trim().toLowerCase()));
  if (!seen.has('advisor')) {
    list.push({
      name: 'advisor',
      title: 'Goal & Delivery Advisor',
      description: 'Read-only resident supervisor watching worker turns and checking final delivery against user intent and plan.',
      instructions: 'Monitor worker output for drift, missed plan steps, or unverified claims. Read-only — never modify project files.',
      constraints: 'Read-only supervisor; report concise alignment checks only.',
      skills: []
    });
  }
  return list;
}

export function deploySessionAgents(agents: SessionAgentInput[], brainDir: string | null): void {
  if (!brainDir) return;
  const base = path.join(brainDir, '.agents', 'agents');
  // Report, never delete: a non-roster directory may be the user's own agent.
  const stale = cleanStaleSessionAgents(base);
  if (stale.length > 0) {
    process.stderr.write(`⚠ Antigravity session has non-roster agent dirs (not removed): ${stale.join(', ')}\n`);
  }
  const antigravityManager = require('./antigravity_manager');
  for (const agent of resolveDeployableSessionAgents(agents)) {
    try {
      const destDir = path.join(base, agent.name);
      fs.mkdirSync(destDir, { recursive: true });
      const payload = antigravityManager.buildAgentJson({
        name: agent.name,
        title: agent.title,
        description: agent.description,
        ...(agent.model ? { model: agent.model } : {}),
        instructions: agent.instructions,
        constraints: agent.constraints || '',
        skills: agent.skills || [],
      });
      fs.writeFileSync(path.join(destDir, 'agent.json'), JSON.stringify(payload, null, 2) + '\n', 'utf-8');
    } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }
  }
}


function isFirstInvocation(invocationNum: number): boolean {
  return invocationNum === 0 || invocationNum === 1;
}

async function main(): Promise<void> {
  try {
    const context = await readStdinJson();
    if (!context) {
      process.stdout.write('{}\n');
      process.exit(0);
    }

    const { conversationId, invocationNum, transcriptPath } = context;


    // ALWAYS deploy agent.json at first invocation.
    // Harmless for subagent sessions (files just sit unused) but essential
    // for orchestrator sessions (Antigravity uses these to validate
    // invoke_subagent calls). Deploying unconditionally avoids the
    // invocation-0 chicken-and-egg detection problem.
    if (conversationId && isFirstInvocation(invocationNum)) {
      const agents = loadAgents();
      const brainDir = brainDirFromTranscript(transcriptPath);
      deploySessionAgents(agents, brainDir);
    }

    process.stdout.write('{}\n');
    process.exit(0);
  } catch {
    process.stdout.write('{}\n');
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  cleanStaleSessionAgents,
  deploySessionAgents,
  loadAgents,
  loadAgentsFromGlobalDir
};
