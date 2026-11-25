'use strict';

import * as crypto from 'node:crypto';

const { sanitizePromptForRouting } = require('./sannin_keyword_scoring') as typeof import('./sannin_keyword_scoring');

interface WorkstreamEntry {
  agent: string;
  domain: string;
  ready_to_dispatch: boolean;
  task?: string;
}

interface ParsedInvocation {
  invocationMode: string;
  explicitSlash: boolean;
  targetAgent: string | null;
  cleanPrompt: string;
}

function parseKonohaCommandInvocation(prompt = ''): ParsedInvocation {
  if (!prompt || typeof prompt !== 'string') {
    return { invocationMode: 'konoha_orchestrator', explicitSlash: false, targetAgent: null, cleanPrompt: '' };
  }
  const trimmed = prompt.trim().replace(/^@sannin\b\s*/i, '');
  const slashMatch = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
  if (!slashMatch) {
    return { invocationMode: 'konoha_orchestrator', explicitSlash: false, targetAgent: null, cleanPrompt: trimmed };
  }
  const rawCmd = slashMatch[1].toLowerCase().replace(/-/g, '_');
  const rest = (slashMatch[2] || '').trim();
  if (rawCmd === 'konoha' || rawCmd === 'sannin') {
    return {
      invocationMode: 'konoha_orchestrator',
      explicitSlash: true,
      targetAgent: null,
      cleanPrompt: rest || trimmed.replace(/^\/(konoha|sannin)\b\s*/i, '').trim()
    };
  }
  const directSubagents = ['genin', 'chunin', 'kage', 'tokubetsu_jonin', 'anbu', 'jonin', 'akatsuki', 'yamanaka'];
  if (directSubagents.includes(rawCmd)) {
    return { invocationMode: 'direct_subagent', explicitSlash: true, targetAgent: rawCmd, cleanPrompt: rest || trimmed };
  }
  return { invocationMode: 'konoha_orchestrator', explicitSlash: false, targetAgent: null, cleanPrompt: trimmed };
}

function classifyExecutionTrack(prompt = ''): string {
  if (!prompt || typeof prompt !== 'string') return 'full_sdlc';
  const parsed = parseKonohaCommandInvocation(prompt);
  if (parsed.invocationMode === 'direct_subagent') return 'fast_track';
  const p = (parsed.cleanPrompt || prompt).trim();
  if (p.startsWith('fast_track:') || p.startsWith('[fast_track]') || p.startsWith('DIRECT:')) return 'fast_track';
  if (p.startsWith('full_sdlc:') || p.startsWith('[full_sdlc]') || p.startsWith('SDLC:')) return 'full_sdlc';
  if (/^\/[a-zA-Z_-]+(?:\s+|$)/.test(p)) return 'fast_track';

  const isFullSdlcSignal = /\b(build|create|design|refactor|architect|implement|microservice|fullstack|marketplace|subsystem|greenfield|pipeline|system|lifecycle|architecture)\b/i.test(p);
  if (isFullSdlcSignal) return 'full_sdlc';

  const wordCount = p.split(/\s+/).filter(Boolean).length;
  const isDirectDevopsOrSearch = /\b(search for|lookup|find symbol|query|check logs|status of|restart|ping|inspect error|question|explain)\b/i.test(p);
  const isSmallBugFix = /\b(fix typo|fix spelling|rename variable|remove log|comment out|update version|bump version|typo fix|quick fix)\b/i.test(p);

  if (isSmallBugFix) return 'fast_track';

  const isImplementationWork = /\b(add|implement|create|build|write|fix|migrate|refactor|update|remove|delete|rename|move|extract|convert|replace|integrate|wire|hook|connect|upgrade|downgrade|install|configure|setup|set|make|support|enable|disable|handle|validate|parse|render|display|store|fetch|send|persist|deploy|test|cover|document)\b/i.test(p);
  if (isImplementationWork) return 'full_sdlc';
  if (isDirectDevopsOrSearch) return 'fast_track';
  if (wordCount <= 12) return 'fast_track';
  return 'full_sdlc';
}

function detectParallelWorkstreams(prompt = ''): WorkstreamEntry[] {
  if (!prompt || typeof prompt !== 'string') return [];
  const p = sanitizePromptForRouting(prompt);
  if (!p) return [];
  const workstreams: WorkstreamEntry[] = [];
  if (/\b(explore|trace|map dependencies|symbol search|codebase survey|scout)\b/i.test(p)) {
    workstreams.push({ agent: 'genin', domain: 'exploration', ready_to_dispatch: true });
  }
  if (/\b(research|benchmark|rfc|upstream docs|literature|compare libraries|citation)\b/i.test(p)) {
    workstreams.push({ agent: 'chunin', domain: 'research', ready_to_dispatch: true });
  }
  if (/\b(architecture review|system design|threat model review|adr|risk assessment|kage review)\b/i.test(p)) {
    workstreams.push({ agent: 'kage', domain: 'architecture', ready_to_dispatch: true });
  }
  if (/\b(frontend|ui|css|html|tailwind|component|react|vue|svelte|page|screen|client-side)\b/i.test(p)) {
    workstreams.push({ agent: 'jonin', domain: 'frontend', ready_to_dispatch: true });
  }
  if (/\b(backend|api|database|db|migration|endpoint|server|controller|service|sql|schema|postgres|redis)\b/i.test(p)) {
    workstreams.push({ agent: 'anbu', domain: 'backend', ready_to_dispatch: true });
  }
  if (/\b(docs|documentation|user guide|api spec|readme|architecture doc|tutorial|manual)\b/i.test(p)) {
    workstreams.push({ agent: 'tokubetsu-jonin', domain: 'documentation', ready_to_dispatch: true });
  }
  if (/\b(security audit|penetration test|pentest|red team|blue team|vulnerability|cve|owasp|threat model)\b/i.test(p)) {
    workstreams.push({ agent: 'akatsuki', domain: 'security', ready_to_dispatch: true });
  }
  if (/\b(3d model|three\.js|threejs|blender|manifold|glb|gltf|spatial asset)\b/i.test(p)) {
    workstreams.push({ agent: 'yamanaka', domain: 'spatial_3d', ready_to_dispatch: true });
  }
  return workstreams;
}

function computeFlowHash(sessionId?: string | null, taskId?: string | null, prompt?: string | null): string {
  const normPrompt = (prompt || '').trim().replace(/\s+/g, ' ').substring(0, 300);
  const raw = `${sessionId || 'default'}:${taskId || 'root'}:${normPrompt}`;
  return crypto.createHash('sha256').update(raw).digest('hex').substring(0, 12);
}

export {
  parseKonohaCommandInvocation,
  classifyExecutionTrack,
  detectParallelWorkstreams,
  computeFlowHash
};
export type { ParsedInvocation, WorkstreamEntry };