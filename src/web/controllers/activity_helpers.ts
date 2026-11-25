'use strict';

/**
 * Normalizers and canonical agent loading shared by the live activity controller.
 * Extracted so the controller stays under the 700-line lint ceiling.
 */

function _loadAgents(): unknown {
  try { return require('../../agent_manager').loadAgents(); } catch (_) { return []; }
}

type AnyRec = Record<string, unknown>;

export const AGENT_ROLE_LABELS: Record<string, string> = {
  sannin: 'MCP Router & Orchestrator',
  kage: 'Village Leader & Architect',
  jonin: 'UI & Frontend Specialist',
  anbu: 'Backend, DevOps & Security',
  chunin: 'Research & Intel Specialist',
  genin: 'Read-Only Codebase Scout',
  'tokubetsu-jonin': 'Technical Writing & Scribe',
  akatsuki: 'Red-Team & Blue-Team Security',
  yamanaka: 'Generative 3D Subsystem'
};

export function normalizeAgentId(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase().replace(/^@/, '').replace(/_/g, '-');
  if (!s) return 'sannin';
  if (s.includes('tokubetsu')) return 'tokubetsu-jonin';
  if (s.includes('sannin') || s === 'router' || s === 'orchestrator') return 'sannin';
  if (s.includes('kage')) return 'kage';
  if (s.includes('jonin')) return 'jonin';
  if (s.includes('anbu')) return 'anbu';
  if (s.includes('chunin')) return 'chunin';
  if (s.includes('genin')) return 'genin';
  if (s.includes('akatsuki')) return 'akatsuki';
  if (s.includes('yamanaka')) return 'yamanaka';
  return s;
}

export function normalizeClientId(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'unknown' || s === 'default') return 'antigravity';
  if (s.includes('antigravity') || s.includes('gemini')) return 'antigravity';
  if (s.includes('cursor')) return 'cursor';
  if (s.includes('claude')) return 'claudecode';
  if (s.includes('opencode')) return 'opencode';
  if (s.includes('command')) return 'commandcode';
  if (s.includes('codex')) return 'codex';
  if (s === 'pi' || s.startsWith('pi-')) return 'pi';
  if (s.includes('omp')) return 'omp';
  return s;
}

export function parseTimestampMs(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts > 1e12 ? ts : ts * 1000;
  const raw = String(ts).trim();
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function loadCanonicalAgents(): AnyRec[] {
  try {
    const loaded = _loadAgents() as unknown;
    const list: AnyRec[] = Array.isArray(loaded) ? loaded : Object.values((loaded || {}) as AnyRec);
    const filtered = list
      .map((a) => ({
        id: normalizeAgentId(a.name || a.id),
        name: (a.name || a.id || 'sannin') as string,
        icon: (a.icon || '*') as string,
        role: AGENT_ROLE_LABELS[normalizeAgentId(a.name || a.id)] || (a.description as string) || 'Specialist Agent',
        model: (a.model || 'inherit') as string,
        skills_count: Array.isArray(a.skills) ? a.skills.length : 0
      }))
      .filter((a) => a.id !== 'yamanaka');
    if (filtered.length > 0) return filtered;
  } catch (_) {
    // Fallback to default list
  }
  return Object.entries(AGENT_ROLE_LABELS)
    .filter(([id]) => id !== 'yamanaka')
    .map(([id, role]) => ({ id, name: id, icon: '*', role, model: 'inherit', skills_count: 1 }));
}

export function normalizeExecutionStatus(rawStatus: unknown): string {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'queued' || s === 'pending') return 'queued';
  if (s === 'in_progress' || s === 'executing' || s === 'running' || s === 'remediating' || s === 'orchestrating' || s === 'active') return 'running';
  if (s === 'completed' || s === 'verified' || s === 'done') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'rejected' || s === 'circuit_broken') return 'failed';
  if (s === 'paused' || s === 'blocked' || s === 'standby' || s === 'idle') return 'paused';
  if (s === 'pending_plan_approval' || s === 'pending_human_signoff' || s === 'awaiting-approval' || s === 'awaiting_approval') return 'awaiting-approval';
  return 'queued';
}
