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

const { parseYaml } = (() => {
  try { return require('./agent_manager'); }
  catch (_) {
    try { return require('@konoha/primitives'); }
    catch (__) { return { parseYaml: null }; }
  }
})();
const { readStdinJson, brainDirFromTranscript } = require('./hook-base');

// Canonical roster source. The hook stays self-contained: if the module cannot
// be resolved (standalone hook install), fall back to a frozen literal list.
const CANONICAL_NINJA_FALLBACK = ['sannin', 'genin', 'kage', 'chunin', 'jonin', 'anbu', 'tokubetsu-jonin', 'akatsuki', 'yamanaka'];
function getCanonicalAgentNames(): string[] {
  try {
    const mod = require('@konoha/kernel');
    const names = mod.getCanonicalAgentNames();
    if (Array.isArray(names) && names.length > 0) return names;
  } catch (_) { /* standalone hook: fall back to literal roster */ }
  return CANONICAL_NINJA_FALLBACK.slice();
}

const HOME = os.homedir();
// Self-contained: derive agent paths from HOME rather than importing bin/lib/paths.
const USER_AGENTS_YAML = path.join(HOME, '.agents', 'agents.yaml');
const GLOBAL_CLI_AGENTS_DIR = path.join(HOME, '.gemini', 'antigravity-cli', 'agents');
const GLOBAL_IDE_AGENTS_DIR = path.join(HOME, '.gemini', 'antigravity-ide', 'agents');
const GLOBAL_CONFIG_AGENTS_DIR = path.join(HOME, '.gemini', 'antigravity-cli', 'mcp');

/**
 * Official ninja roster — the directory names Konoha itself deploys into a
 * session's `.agents/agents/` directory. `cleanStaleSessionAgents` reports any
 * other entry but never removes it: a custom or third-party agent is not
 * Konoha's to delete, and the global roster dirs are the authority.
 */
const _OFFICIAL_NINJAS = getCanonicalAgentNames();

/**
 * Report directories under `base` whose name is not in the official ninja
 * roster. Leaked `define_subagent` artifacts and stale `test-*` debug agents
 * can shadow the real roster and break `Agent(name: ...)` invocations, so they
 * are surfaced to the caller.
 *
 * Ownership boundary invariant: this never deletes anything. Konoha does not
 * own custom or third-party agent directories inside `agents/` or session
 * `brain/` directories, so removal stays with the user.
 *
 * @returns {string[]} non-roster directory names found (empty on any error)
 */
export function cleanStaleSessionAgents(base: string): string[] {
  const allowed = new Set(_OFFICIAL_NINJAS.map((n) => String(n).toLowerCase()));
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

function loadAgentsFromGlobalDir(): Array<{ name: string; description?: string; instructions?: string; constraints?: string; skills?: string[] }> {
  const dirs = [GLOBAL_CLI_AGENTS_DIR, GLOBAL_IDE_AGENTS_DIR, GLOBAL_CONFIG_AGENTS_DIR];
  const seen = new Set<string>();
  const agents: Array<{ name: string; description?: string; instructions?: string; constraints?: string; skills?: string[] }> = [];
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
        seen.add(d.name.toLowerCase());
        agents.push({ name: json.name || d.name });
      }
    } catch (_) { /* intentional best-effort fallback: failure here must never crash the runtime */ }
  }
  return agents;
}

export function loadAgents(): Array<{ name: string; description?: string; instructions?: string; constraints?: string; skills?: string[] }> {
  try {
    if (fs.existsSync(USER_AGENTS_YAML)) {
      const agents = parseYaml(fs.readFileSync(USER_AGENTS_YAML, 'utf-8'));
      if (Array.isArray(agents) && agents.length > 0) return agents;
    }
  } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }
  return loadAgentsFromGlobalDir();
}

export function deploySessionAgents(agents: Array<{ name: string; description?: string; instructions?: string; constraints?: string; skills?: string[] }>, brainDir: string | null): void {
  if (!brainDir) return;
  const base = path.join(brainDir, '.agents', 'agents');
  // Report, never delete: a non-roster directory may be the user's own agent.
  const stale = cleanStaleSessionAgents(base);
  if (stale.length > 0) {
    process.stderr.write(`⚠ Antigravity session has non-roster agent dirs (not removed): ${stale.join(', ')}\n`);
  }
  const antigravityManager = require('./antigravity_manager');
  for (const agent of agents) {
    try {
      const destDir = path.join(base, agent.name);
      fs.mkdirSync(destDir, { recursive: true });
      const payload = antigravityManager.buildAgentJson({
        name: agent.name,
        description: agent.description,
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
  loadAgents
};
