'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isCanonicalAgent, normalizeAgentName, swallow } from '@konoha/kernel';

export interface AgentProfileMetadata {
  agent: string;
  id: string;
}

export interface OpenBotTranscriptMatch {
  agent: string;
  id: string;
  convId: string;
  transcriptPath: string;
}

const PROFILE_CACHE_TTL_MS = 60_000;
const PROFILE_READ_BYTES = 65_536;
const MAX_DIRS_TO_SCAN = 50;

const openBotProfileCache = new Map<string, OpenBotTranscriptMatch & { cachedAtMs: number }>();

export function resetOpenBotProfileCache(): void {
  openBotProfileCache.clear();
}

export function extractOpenBotAgentIdFromPath(targetPath: string | null | undefined): string {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return '';
  const match = targetPath.match(/(?:^|[\\/])Agents[\\/](agent-[0-9a-f-]{8,})(?:$|[\\/])/i);
  return match ? match[1].trim().toLowerCase() : '';
}

export function extractAgentProfileFromChunk(chunk: string): AgentProfileMetadata | null {
  const firstLine = chunk.split('\n')[0] || '';
  let searchText = chunk;
  if (firstLine.trim().startsWith('{')) {
    try {
      const lineObj = JSON.parse(firstLine) as { content?: string };
      if (typeof lineObj?.content === 'string') searchText = lineObj.content;
    } catch (parseErr) {
      swallow(parseErr, 'client_detection_profiles:parse_transcript_head');
    }
  }

  let profileMatch = searchText.match(/<agent_profile>\s*([\s\S]*?)\s*<\/agent_profile>/i);
  if (!profileMatch && searchText !== chunk) {
    profileMatch = chunk.match(/<agent_profile>\s*([\s\S]*?)\s*<\/agent_profile>/i);
  }
  if (!profileMatch) return null;

  const unescaped = profileMatch[1]
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"');

  let candidateName = '';
  let candidateId = '';
  try {
    const parsed = JSON.parse(unescaped) as { id?: string; name?: string };
    candidateName = String(parsed?.name || '');
    candidateId = String(parsed?.id || '');
  } catch (parseErr) {
    swallow(parseErr, 'client_detection_profiles:parse_agent_profile');
    const nameMatch = unescaped.match(/"name"\s*:\s*"@?([^"]+)"/i);
    const idMatch = unescaped.match(/"id"\s*:\s*"([^"]+)"/i);
    candidateName = nameMatch ? nameMatch[1] : '';
    candidateId = idMatch ? idMatch[1] : '';
  }

  const normalizedAgent = normalizeAgentName(candidateName);
  if (!isCanonicalAgent(normalizedAgent)) return null;
  return {
    agent: normalizedAgent,
    id: candidateId.trim().toLowerCase()
  };
}

export function readAgentProfileFromFile(filePath: string): AgentProfileMetadata | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const fd = fs.openSync(filePath, 'r');
    let chunk = '';
    try {
      const buf = Buffer.alloc(PROFILE_READ_BYTES);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      chunk = buf.toString('utf8', 0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
    return extractAgentProfileFromChunk(chunk);
  } catch (err) {
    swallow(err, 'client_detection_profiles:read_agent_profile');
    return null;
  }
}

export function extractAgentProfileFromConvDir(convDir: string): AgentProfileMetadata | null {
  const logsDir = path.join(convDir, '.system_generated', 'logs');
  for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
    const profile = readAgentProfileFromFile(path.join(logsDir, name));
    if (profile) return profile;
  }
  return null;
}

export function findOpenBotAgentTranscript(
  agentId: string,
  brainRoots: string[],
  maxDirsToScan: number = MAX_DIRS_TO_SCAN
): OpenBotTranscriptMatch | null {
  const normalizedId = String(agentId || '').trim().toLowerCase();
  if (!normalizedId || !Array.isArray(brainRoots) || brainRoots.length === 0) return null;

  const cacheKey = `${normalizedId}|${brainRoots.join('|')}`;
  const cached = openBotProfileCache.get(cacheKey);
  const nowMs = Date.now();
  if (cached && (nowMs - cached.cachedAtMs) <= PROFILE_CACHE_TTL_MS && fs.existsSync(cached.transcriptPath)) {
    return {
      agent: cached.agent,
      id: cached.id,
      convId: cached.convId,
      transcriptPath: cached.transcriptPath
    };
  }

  const candidates: Array<{ convId: string; convDir: string; logPath: string; mtimeMs: number }> = [];
  for (const brainRoot of brainRoots) {
    if (!brainRoot || !fs.existsSync(brainRoot)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(brainRoot, { withFileTypes: true });
    } catch (err) {
      swallow(err, 'client_detection_profiles:readdir');
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const convDir = path.join(brainRoot, entry.name);
      const logsDir = path.join(convDir, '.system_generated', 'logs');
      const fullLog = path.join(logsDir, 'transcript_full.jsonl');
      const compactLog = path.join(logsDir, 'transcript.jsonl');
      const probePath = fs.existsSync(fullLog) ? fullLog : (fs.existsSync(compactLog) ? compactLog : '');
      if (!probePath) continue;
      try {
        const st = fs.statSync(probePath);
        candidates.push({ convId: entry.name, convDir, logPath: probePath, mtimeMs: st.mtimeMs });
      } catch (err) {
        swallow(err, 'client_detection_profiles:stat');
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const item of candidates.slice(0, maxDirsToScan)) {
    const profile = extractAgentProfileFromConvDir(item.convDir);
    if (!profile || profile.id !== normalizedId) continue;
    const compactPath = path.join(item.convDir, '.system_generated', 'logs', 'transcript.jsonl');
    const transcriptPath = fs.existsSync(compactPath) ? compactPath : item.logPath;
    const match: OpenBotTranscriptMatch = {
      agent: profile.agent,
      id: profile.id,
      convId: item.convId,
      transcriptPath
    };
    openBotProfileCache.set(cacheKey, { ...match, cachedAtMs: nowMs });
    return match;
  }
  return null;
}

export function encodeWorkspaceSlug(wsPath: string, client: 'claudecode' | 'cursor'): string {
  const normalized = String(wsPath || '').trim();
  if (!normalized) return '';
  if (client === 'cursor') {
    return normalized
      .replace(/^[\\/]+/, '')
      .replace(/^([a-zA-Z]):[\\/]?/, '$1-')
      .replace(/[^a-zA-Z0-9-]/g, '-');
  }
  return normalized.replace(/[^a-zA-Z0-9-]/g, '-');
}

export function looksLikeForeignWorkspaceSlug(entryName: string): boolean {
  return (
    entryName.startsWith('-') ||
    /^[a-zA-Z]--?/.test(entryName) ||
    /^(?:home|Users|tmp|var|opt|srv|mnt|Volumes)-/.test(entryName)
  );
}

export function resolveScopedProjectBrainDirs(
  baseDir: string,
  client: 'claudecode' | 'cursor',
  wsRootRaw: string | null | undefined
): string[] {
  if (!baseDir || !fs.existsSync(baseDir)) return [];
  const ws = typeof wsRootRaw === 'string' && wsRootRaw.trim() && wsRootRaw !== 'unknown'
    ? wsRootRaw.trim()
    : '';
  const matched: string[] = [];
  if (ws) {
    const candidates = [path.resolve(ws)];
    try {
      const rp = fs.realpathSync(candidates[0]);
      if (rp && !candidates.includes(rp)) candidates.push(rp);
    } catch { /* ignore */ }
    for (const cand of candidates) {
      const slug = encodeWorkspaceSlug(cand, client);
      if (!slug) continue;
      const full = path.join(baseDir, slug);
      if (fs.existsSync(full) && !matched.includes(full)) matched.push(full);
    }
  }

  const nonPathDirs: string[] = [];
  try {
    for (const entry of fs.readdirSync(baseDir)) {
      if (looksLikeForeignWorkspaceSlug(entry)) continue;
      const full = path.join(baseDir, entry);
      try {
        if (fs.statSync(full).isDirectory() && !matched.includes(full)) nonPathDirs.push(full);
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return matched.length > 0 ? [...matched, ...nonPathDirs] : nonPathDirs;
}
