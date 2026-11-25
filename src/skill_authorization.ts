/**
 * Red-skill classification, the fail-closed authorization gate, and the
 * main-vs-lab DB path boundary. No env var, option, or parameter may bypass
 * red-skill authorization.
 */

'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { normalizeAgentName } from './canonical_agents';

const SKILL_AUTHORIZATION_DENIED = 'SKILL_AUTHORIZATION_DENIED';
const LAB_DB_ISOLATION_VIOLATION = 'LAB_DB_ISOLATION_VIOLATION';

const RED_SKILLS = Object.freeze(new Set(['akatsuki-skill']));
// Roots match on a boundary so namespaced/derived rows stay red:
//   akatsuki-skill, akatsuki-skill/<ref>, akatsuki-skill@global-<harness>,
//   akatsuki-skill@proj-<hash>, akatsuki-skill-fixture
const RED_SKILL_ROOTS = Object.freeze(['akatsuki-skill']);
const RED_SKILL_ROOT_PATTERN = /^(?:akatsuki-skill)(?:[-_/@]|$)/;
const RED_MODE_AGENTS = Object.freeze(new Set(['akatsuki']));
const RED_SKILL_PREFIXES = Object.freeze(['pentest', 'patch-diff-exploit']);
const RED_SKILL_PATTERN = /^(?:pentest|patch-diff-exploit)(?:[-_/]|$)/;
const RED_SKILL_TAGS = Object.freeze(['red-team', 'pentest', 'offensive']);

const DEFAULT_LAB_DIR_NAME = 'akatsuki-lab';

export interface SkillClassification {
  red: boolean;
  mode: 'red' | 'blue';
  requires_lab: boolean;
  reason: string | null;
}

export interface AuthorizeSkillParams {
  skill?: string;
  skillName?: string;
  tags?: string[] | string;
  agentName?: string;
  agent_name?: string;
  via?: string;
}

export interface AuthorizeSkillResult {
  authorized: boolean;
  code?: string;
  reason?: string;
  identity: string | null;
}

export interface AuthorizationDeniedPayload {
  error: string;
  code: string;
  skill: string;
  identity: string | null;
  reason: string;
  requires_lab: boolean;
  remediation: string;
}

export interface SkillQueryConnLike {
  prepare(sql: string): { all(...params: unknown[]): Array<Record<string, unknown>> };
}

function _normalizeTags(tags: unknown): string[] {
  if (!tags) return [];
  let raw: unknown = tags;
  if (typeof tags === 'string') {
    const trimmed = tags.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) raw = parsed;
      } catch (_) { /* fall back to delimited split */ }
    }
    if (!Array.isArray(raw)) raw = trimmed.split(/[,;\s]+/);
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Classify a skill as red (offensive/privileged, lab-required) or blue.
 */
function classifySkill(skillName: string, tags?: string[] | string): SkillClassification {
  const normalized = normalizeAgentName(skillName);
  const tagList = _normalizeTags(tags);

  let red = false;
  if (normalized && RED_SKILLS.has(normalized)) {
    red = true;
  } else if (normalized && RED_SKILL_ROOT_PATTERN.test(normalized)) {
    red = true;
  } else if (normalized && RED_SKILL_PATTERN.test(normalized)) {
    red = true;
  } else if (tagList.some((t) => RED_SKILL_TAGS.includes(t))) {
    red = true;
  }

  if (!red) {
    return { red: false, mode: 'blue', requires_lab: false, reason: null };
  }
  return {
    red: true,
    mode: 'red',
    requires_lab: true,
    reason: `Skill "${skillName}" is classified red (offensive/privileged) and requires the akatsuki-lab sandbox.`
  };
}

function _extractDetectedAgent(detected: unknown): string | null {
  if (typeof detected === 'string' && detected.trim()) return detected.trim();
  if (!detected || typeof detected !== 'object') return null;
  const agent = (detected as { agent?: unknown }).agent;
  return typeof agent === 'string' && agent.trim() ? agent.trim() : null;
}

function _resolveIdentity(params: AuthorizeSkillParams): string | null {
  const raw = params && (params.agentName || params.agent_name);
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  for (const candidate of ['./mcp/client_detection', '../src/mcp/client_detection']) {
    try {
      const detection = require(candidate) as { detectActiveAgent?: () => unknown };
      if (detection && typeof detection.detectActiveAgent === 'function') {
        return _extractDetectedAgent(detection.detectActiveAgent());
      }
      return null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') continue;
      return null;
    }
  }
  return null;
}

/**
 * Authorize access to a skill for a given identity.
 */
function authorizeSkillAccess(params?: AuthorizeSkillParams | null): AuthorizeSkillResult {
  const opts = params || {};
  const skillName = opts.skillName || opts.skill || '';
  const classification = classifySkill(skillName, opts.tags);
  const identity = _resolveIdentity(opts);
  const normalizedIdentity = normalizeAgentName(identity || '');

  if (!classification.red) {
    return { authorized: true, identity };
  }

  if (!normalizedIdentity) {
    return {
      authorized: false,
      code: SKILL_AUTHORIZATION_DENIED,
      identity: null,
      reason: 'No authenticated agent identity; red skills require @akatsuki.'
    };
  }

  if (!RED_MODE_AGENTS.has(normalizedIdentity)) {
    return {
      authorized: false,
      code: SKILL_AUTHORIZATION_DENIED,
      identity,
      reason: 'Agents other than @akatsuki may never invoke red skills. Red execution requires isolated akatsuki-lab dispatch by @akatsuki.'
    };
  }

  return { authorized: true, identity };
}

/**
 * Stable, JSON-serializable denial payload.
 */
function authorizationDeniedResult(
  authResult: Partial<AuthorizeSkillResult> | null | undefined,
  skillName: unknown
): AuthorizationDeniedPayload {
  const res = authResult || {};
  return {
    error: SKILL_AUTHORIZATION_DENIED,
    code: SKILL_AUTHORIZATION_DENIED,
    skill: String(skillName == null ? '' : skillName),
    identity: res.identity || null,
    reason: res.reason || 'Red skills require @akatsuki.',
    requires_lab: true,
    remediation: 'Red skills are reserved for @akatsuki inside akatsuki-lab. Delegate the security task to @akatsuki (workflow_type: "red_team").'
  };
}

function getMainDbPath(): string {
  const override = process.env.KONOHA_DB_PATH;
  if (override && String(override).trim()) return path.resolve(override);
  return path.join(os.homedir(), '.konoha', 'konoha.db');
}

function getLabDbDir(): string {
  const override = process.env.KONOHA_LAB_DB_ROOT;
  if (override && String(override).trim()) return path.resolve(override);
  return path.join(os.homedir(), '.konoha', DEFAULT_LAB_DIR_NAME);
}

/**
 * True when p resolves strictly inside the lab DB root and is not the main DB.
 */
function isLabDbPath(p: unknown): boolean {
  if (typeof p !== 'string' || !p.trim()) return false;
  const target = path.resolve(p);
  if (target === getMainDbPath()) return false;
  const root = getLabDbDir();
  const rel = path.relative(root, target);
  if (!rel) return false;
  if (rel === '..' || rel.startsWith(`..${path.sep}`)) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}

function assertLabDbPath(p: string): void {
  if (isLabDbPath(p) && !_escapesViaSymlink(p) && !_sharesInodeWithMainDb(p)) return;
  const err = new Error(
    `Lab DB writes are restricted to ${getLabDbDir()}; got ${p}.`
  ) as Error & { code?: string };
  err.code = LAB_DB_ISOLATION_VIOLATION;
  throw err;
}

/**
 * True when p is a hardlink to the main DB. realpath resolves symlinks but not
 * hardlinks, so a lab-root path can be a second name for the same inode; opening
 * it would run lab DDL against the main store.
 */
function _sharesInodeWithMainDb(p: string): boolean {
  const target = _statOrAbsent(_realizeExistingPrefix(p));
  if (target === null) return false; // does not exist yet: no hardlink to detect
  const main = _statOrAbsent(_realizeExistingPrefix(getMainDbPath()));
  if (main === null) return false; // no main DB yet: nothing to alias
  return target.dev === main.dev && target.ino === main.ino;
}

/**
 * statSync, but only ENOENT/ENOTDIR mean "absent". Any other failure (EACCES,
 * EIO, ELOOP) leaves separation unproven, so it fails closed by throwing the
 * isolation violation rather than letting the caller proceed.
 */
function _statOrAbsent(p: string): fs.Stats | null {
  try {
    return fs.statSync(p);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    const violation = new Error(
      `Lab DB path cannot be stat'ed, isolation unproven: ${p} (${e.code || e.message})`
    ) as Error & { code?: string };
    violation.code = LAB_DB_ISOLATION_VIOLATION;
    throw violation;
  }
}

/**
 * True when p, resolved through the longest existing prefix, leaves the lab
 * root. A symlink inside the lab root pointing at the main DB would otherwise
 * satisfy the lexical containment check.
 */
function _escapesViaSymlink(p: string): boolean {
  const realTarget = _realizeExistingPrefix(p);
  if (realTarget === _realizeExistingPrefix(getMainDbPath())) return true;
  const realRoot = _realizeExistingPrefix(getLabDbDir());
  if (realTarget === realRoot) return true;
  const rel = path.relative(realRoot, realTarget);
  if (!rel || path.isAbsolute(rel)) return true;
  return rel === '..' || rel.startsWith(`..${path.sep}`);
}

/**
 * Resolve symlinks on the longest existing prefix of p and re-append the
 * components that do not exist yet, so a lab root that has never been created
 * still compares correctly. Uses lstat so a dangling symlink counts as
 * existing; an unresolvable prefix fails closed instead of being treated as
 * an ordinary new directory.
 */
function _realizeExistingPrefix(p: string): string {
  const resolved = path.resolve(p);
  const missing: string[] = [];
  let probe = resolved;
  for (;;) {
    if (_lexists(probe)) break;
    const parent = path.dirname(probe);
    if (parent === probe) return resolved;
    missing.unshift(path.basename(probe));
    probe = parent;
  }
  let real: string;
  try {
    real = fs.realpathSync(probe);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    const violation = new Error(
      `Lab DB path cannot be resolved (dangling symlink or unreadable prefix): ${probe} (${e.code || e.message})`
    ) as Error & { code?: string };
    violation.code = LAB_DB_ISOLATION_VIOLATION;
    throw violation;
  }
  return missing.length ? path.join(real, ...missing) : real;
}

function _lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return e.code !== 'ENOENT' && e.code !== 'ENOTDIR';
  }
}

function _lookupSkillRows(conn: SkillQueryConnLike | null | undefined, skillName: string): Array<Record<string, unknown>> {
  if (!conn || !skillName) return [];
  try {
    return conn.prepare('SELECT name, skill_name, tags FROM skills WHERE name = ? OR skill_name = ?').all(skillName, skillName);
  } catch (_) {
    try {
      return conn.prepare('SELECT name, tags FROM skills WHERE name = ?').all(skillName);
    } catch (_2) {
      return [];
    }
  }
}

function lookupSkillTags(conn: SkillQueryConnLike | null | undefined, skillName: string): string {
  const rows = _lookupSkillRows(conn, skillName);
  if (rows.length === 0) return '';
  const tagSet = new Set<string>();
  for (const row of rows) {
    for (const tag of _normalizeTags(row && row.tags)) {
      tagSet.add(tag);
    }
  }
  return [...tagSet].join(',');
}

function findUnauthorizedSkill(
  skillsList: string[] | null | undefined,
  agentName: string | undefined,
  conn: SkillQueryConnLike | null = null
): { skill: string; auth: AuthorizeSkillResult; denied: AuthorizationDeniedPayload } | null {
  if (!Array.isArray(skillsList) || skillsList.length === 0) return null;
  for (const skillName of skillsList) {
    if (!skillName) continue;
    const rows = _lookupSkillRows(conn, skillName);
    const tagSet = new Set<string>();
    const candidates = new Set<string>([skillName]);
    for (const row of rows) {
      if (row && typeof row.skill_name === 'string' && row.skill_name.trim()) candidates.add(row.skill_name.trim());
      if (row && typeof row.name === 'string' && row.name.trim()) candidates.add(row.name.trim());
      for (const tag of _normalizeTags(row && row.tags)) tagSet.add(tag);
    }
    const mergedTags = [...tagSet].join(',');
    for (const candidate of candidates) {
      const auth = authorizeSkillAccess({ skillName: candidate, tags: mergedTags, agentName });
      if (!auth.authorized) {
        return { skill: skillName, auth, denied: authorizationDeniedResult(auth, skillName) };
      }
    }
  }
  return null;
}

export {
  SKILL_AUTHORIZATION_DENIED,
  LAB_DB_ISOLATION_VIOLATION,
  RED_SKILLS,
  RED_SKILL_ROOTS,
  RED_MODE_AGENTS,
  RED_SKILL_PREFIXES,
  RED_SKILL_TAGS,
  classifySkill,
  authorizeSkillAccess,
  authorizationDeniedResult,
  lookupSkillTags,
  findUnauthorizedSkill,
  getMainDbPath,
  getLabDbDir,
  isLabDbPath,
  assertLabDbPath
};
