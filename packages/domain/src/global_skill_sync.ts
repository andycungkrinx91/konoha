/**
 * src/global_skill_sync.ts — Ownership-Aware Global Synchronization and
 * Targeted Diff-and-Patch Upgrade Engine across all 8 Supported AI Harnesses.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveDomainRepoRoot } from './repo_root.js';
import { loadKernel } from './workspace_bridge.js';
import { CANONICAL_SKILL_NAMES } from './canonical_skills.js';

const { configBackupManager, configMerger } = loadKernel();
const { getHomeDir, getKonohaRoot, computeSha256, backupConfigFile } = configBackupManager;
const loadOwnershipManifest = (options?: SyncGlobalSkillsOptions & { home?: string }): OwnershipManifest =>
  configBackupManager.loadOwnershipManifest(options) as OwnershipManifest;
const saveOwnershipManifest = (
  manifest: OwnershipManifest,
  options?: SyncGlobalSkillsOptions & { home?: string }
): void => {
  configBackupManager.saveOwnershipManifest(manifest, options);
};
const { applyTargetedTextPatch } = configMerger;

const ALLOWED_SKILL_EXTS = new Set(['.md', '.yaml', '.yml', '.json', '.py', '.js', '.ts']);

export interface OwnershipRecord {
  client: string;
  scope: string;
  created_by_konoha: boolean;
  owned_keys: string[];
  owned_sections: string[];
  backups: string[];
  latest_backup?: string;
  latest_sha256?: string | null;
  konoha_baseline_sha256?: string | null;
  updated_at?: string;
}

export interface OwnershipManifest {
  version: number;
  updated_at: string;
  files: Record<string, OwnershipRecord>;
}

export interface GlobalHarnessSkillTarget {
  client: string;
  skillsDir: string;
  soulPath: string | null;
}

export interface CanonicalSkillFileItem {
  relPath: string;
  topSkill: string;
  sourcePath: string;
  content: string;
  sha256: string;
}

export interface SyncGlobalSkillsOptions {
  home?: string;
  homeDir?: string;
  konohaRoot?: string;
  konohaHome?: string;
  templatesRoot?: string | null;
  clients?: string[];
  [key: string]: unknown;
}

export interface SyncResourceResult {
  action: 'installed' | 'unchanged' | 'patched' | 'skipped_existing_user_file' | 'conflict_preserved';
  path: string;
  client: string;
  hunksApplied?: number;
  wholesale?: boolean;
  reason?: string;
}

export interface GlobalSkillSyncStats {
  ok: boolean;
  home: string;
  templatesRoot: string;
  installed: number;
  patched: number;
  unchanged: number;
  skippedUserFiles: number;
  conflicts: SyncResourceResult[];
  clientsSynced: string[];
}

export function getGlobalHarnessSkillTargets(homeDir?: string): GlobalHarnessSkillTarget[] {
  const home = homeDir || getHomeDir();
  return [
    { client: 'global', skillsDir: path.join(home, '.agents', 'skills'), soulPath: path.join(home, '.agents', 'SOUL.md') },
    { client: 'antigravity', skillsDir: path.join(home, '.gemini', 'antigravity-cli', 'skills'), soulPath: path.join(home, '.gemini', 'SOUL.md') },
    { client: 'antigravity', skillsDir: path.join(home, '.gemini', 'skills'), soulPath: null },
    { client: 'cursor', skillsDir: path.join(home, '.cursor', 'skills'), soulPath: path.join(home, '.cursor', 'SOUL.md') },
    { client: 'claude', skillsDir: path.join(home, '.claude', 'skills'), soulPath: path.join(home, '.claude', 'SOUL.md') },
    { client: 'opencode', skillsDir: path.join(home, '.config', 'opencode', 'skills'), soulPath: path.join(home, '.config', 'opencode', 'SOUL.md') },
    { client: 'commandcode', skillsDir: path.join(home, '.commandcode', 'skills'), soulPath: path.join(home, '.commandcode', 'SOUL.md') },
    { client: 'codex', skillsDir: path.join(home, '.codex', 'skills'), soulPath: path.join(home, '.codex', 'SOUL.md') },
    { client: 'pi', skillsDir: path.join(home, '.pi', 'agent', 'skills'), soulPath: path.join(home, '.pi', 'SOUL.md') },
    { client: 'omp', skillsDir: path.join(home, '.omp', 'agent', 'skills'), soulPath: path.join(home, '.omp', 'SOUL.md') }
  ];
}

export function resolveCanonicalTemplatesRoot(customRoot: string | null = null): string {
  if (customRoot && fs.existsSync(customRoot)) return path.resolve(customRoot);
  const repoRoot = resolveDomainRepoRoot();
  const envRoot = process.env.KONOHA_UPGRADE_SOURCE_ROOT || process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT || '';
  const candidates = [
    path.resolve(__dirname, 'templates', 'skills'),
    path.resolve(repoRoot, 'src', 'templates', 'skills'),
    path.resolve(repoRoot, 'dist', 'templates', 'skills'),
    path.resolve(repoRoot, 'templates', 'skills'),
    path.resolve(__dirname, '..', '..', '..', 'src', 'templates', 'skills'),
    path.resolve(__dirname, '..', '..', '..', 'dist', 'templates', 'skills'),
    path.join(getKonohaRoot(), 'dist', 'templates', 'skills'),
    envRoot ? path.join(envRoot, 'src', 'templates', 'skills') : '',
    path.resolve(__dirname, '..', 'src', 'templates', 'skills'),
    path.resolve(__dirname, '..', 'templates', 'skills')
  ].filter(Boolean);
  return candidates.find((c) => fs.existsSync(c)) || candidates[0];
}

export function collectCanonicalSkillFiles(templatesRoot: string): CanonicalSkillFileItem[] {
  const files: CanonicalSkillFileItem[] = [];
  if (!fs.existsSync(templatesRoot)) return files;

  function walk(currDir: string): void {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(currDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const fullPath = path.join(currDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALLOWED_SKILL_EXTS.has(ext)) continue;
        const relPath = path.relative(templatesRoot, fullPath).replace(/\\/g, '/');
        const topSkill = relPath.split('/')[0];
        if (!CANONICAL_SKILL_NAMES.has(topSkill)) continue;
        const content = fs.readFileSync(fullPath, 'utf8');
        files.push({ relPath, topSkill, sourcePath: fullPath, content, sha256: computeSha256(content) });
      }
    }
  }

  walk(templatesRoot);
  return files;
}

function _escapeRegexLiteral(value: unknown): string {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function _hasKonohaAuthoredSkillSignature(
  raw: string,
  sourceItem: { topSkill?: string; relPath?: string } | null | undefined
): boolean {
  if (!raw || !sourceItem || !sourceItem.topSkill || !CANONICAL_SKILL_NAMES.has(sourceItem.topSkill)) {
    return false;
  }
  const rel = String(sourceItem.relPath || '').replace(/\\/g, '/');
  if (rel === `${sourceItem.topSkill}/SKILL.md` || rel.endsWith('/SKILL.md')) {
    if (
      sourceItem.topSkill === 'konoha' &&
      (/^#\s*(?:🍃\s*)?Konoha\s+(?:Maintenance|MCP)/m.test(raw) || raw.includes('Konoha MCP Tools Orchestrator'))
    ) {
      return true;
    }
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) return false;
    const nameRegex = new RegExp(`^name:\\s*['"]?${_escapeRegexLiteral(sourceItem.topSkill)}['"]?\\s*$`, 'm');
    if (!nameRegex.test(fmMatch[1])) return false;
    return (
      /konoha/i.test(raw) ||
      raw.includes('Standard Operating Procedures') ||
      raw.includes('miqdadbadjuber/anti-slop') ||
      raw.includes('i-have-adhd')
    );
  }
  return (
    /konoha/i.test(raw) ||
    raw.includes('antislop') ||
    raw.includes('i-have-adhd') ||
    raw.includes('src/workflow/') ||
    (sourceItem.topSkill === 'akatsuki-skill' && /akatsuki/i.test(raw)) ||
    (sourceItem.topSkill === 'yamanaka-skill' && /yamanaka/i.test(raw))
  );
}

function _isImplicitlyKonohaManagedSkillFile(
  destPath: string,
  sourceItem: { topSkill?: string; relPath?: string; sha256?: string } | null | undefined,
  existingRecord: OwnershipRecord | null
): boolean {
  if (existingRecord && (existingRecord.created_by_konoha || existingRecord.konoha_baseline_sha256)) return true;
  if (!sourceItem || !sourceItem.topSkill || !CANONICAL_SKILL_NAMES.has(sourceItem.topSkill)) return false;
  try {
    const raw = fs.readFileSync(destPath, 'utf8');
    if (computeSha256(raw) === sourceItem.sha256) return true;
    if (!existingRecord && _hasKonohaAuthoredSkillSignature(raw, sourceItem)) return true;
    return false;
  } catch {
    return false;
  }
}

function _recordBackup(record: OwnershipRecord, backupRes: { backupPath?: string | null } | null | undefined): void {
  if (!backupRes || !backupRes.backupPath) return;
  record.latest_backup = backupRes.backupPath;
  if (!Array.isArray(record.backups)) record.backups = [];
  if (!record.backups.includes(backupRes.backupPath)) record.backups.push(backupRes.backupPath);
}

// A 3-way baseline is only valid when it hashes identically to Konoha's recorded baseline.
function _resolveMergeBaseline(
  existingRecord: OwnershipRecord | null,
  currentContent: string,
  currentSha256: string
): { text: string | null; untrusted: boolean } {
  if (!existingRecord) return { text: null, untrusted: false };
  const backupPath = existingRecord.latest_backup;
  if (backupPath && fs.existsSync(backupPath)) {
    try {
      const backupText = fs.readFileSync(backupPath, 'utf8');
      if (!existingRecord.konoha_baseline_sha256 || computeSha256(backupText) === existingRecord.konoha_baseline_sha256) {
        return { text: backupText, untrusted: false };
      }
      return { text: null, untrusted: true };
    } catch {
      /* unreadable backup: fall through to current-content check */
    }
  }
  if (existingRecord.konoha_baseline_sha256 === currentSha256) return { text: currentContent, untrusted: false };
  return { text: null, untrusted: false };
}

export function syncSingleManagedResource(
  params: {
    destPath: string;
    templateContent: string;
    templateSha256: string;
    meta: { client: string; topSkill?: string; relPath?: string; sha256?: string };
  },
  manifest: OwnershipManifest,
  options: SyncGlobalSkillsOptions = {}
): SyncResourceResult {
  const { destPath, templateContent, templateSha256, meta } = params;
  const absDest = path.resolve(destPath);
  const existingRecord: OwnershipRecord | null = manifest.files[absDest] || null;

  if (!fs.existsSync(absDest)) {
    fs.mkdirSync(path.dirname(absDest), { recursive: true });
    fs.writeFileSync(absDest, templateContent, 'utf8');
    manifest.files[absDest] = {
      client: meta.client, scope: 'global', created_by_konoha: true,
      konoha_baseline_sha256: templateSha256, latest_sha256: templateSha256,
      owned_keys: [], owned_sections: ['WHOLE_SKILL_RESOURCE'], backups: [],
      updated_at: new Date().toISOString()
    };
    return { action: 'installed', path: absDest, client: meta.client };
  }

  const currentContent = fs.readFileSync(absDest, 'utf8');
  const currentSha256 = computeSha256(currentContent);
  if (!_isImplicitlyKonohaManagedSkillFile(absDest, meta, existingRecord)) {
    return {
      action: 'skipped_existing_user_file', path: absDest, client: meta.client,
      reason: 'Pre-existing user-owned file not managed by Konoha (--ignore-existing)'
    };
  }

  if (currentSha256 === templateSha256) {
    manifest.files[absDest] = {
      ...existingRecord,
      client: meta.client, scope: 'global',
      created_by_konoha: existingRecord ? Boolean(existingRecord.created_by_konoha) : true,
      konoha_baseline_sha256: templateSha256, latest_sha256: templateSha256,
      owned_keys: (existingRecord && existingRecord.owned_keys) || [],
      owned_sections: (existingRecord && existingRecord.owned_sections) || ['WHOLE_SKILL_RESOURCE'],
      backups: (existingRecord && existingRecord.backups) || [],
      updated_at: new Date().toISOString()
    };
    return { action: 'unchanged', path: absDest, client: meta.client };
  }

  const konohaOwnsWholeResource = Boolean(existingRecord) &&
    existingRecord!.created_by_konoha === true &&
    Array.isArray(existingRecord!.owned_keys) && existingRecord!.owned_keys.length === 0 &&
    Array.isArray(existingRecord!.owned_sections) && existingRecord!.owned_sections.includes('WHOLE_SKILL_RESOURCE');

  if (!existingRecord || existingRecord.latest_sha256 === currentSha256 || konohaOwnsWholeResource) {
    const backupRes = backupConfigFile(absDest, { ...options, client: meta.client, scope: 'global' });
    fs.writeFileSync(absDest, templateContent, 'utf8');
    const refreshedRecord: OwnershipRecord = manifest.files[absDest] || existingRecord || {
      client: meta.client, scope: 'global', created_by_konoha: true,
      owned_keys: [], owned_sections: ['WHOLE_SKILL_RESOURCE'], backups: []
    };
    _recordBackup(refreshedRecord, backupRes);
    refreshedRecord.client = meta.client;
    refreshedRecord.scope = 'global';
    refreshedRecord.created_by_konoha = true;
    refreshedRecord.konoha_baseline_sha256 = templateSha256;
    refreshedRecord.latest_sha256 = templateSha256;
    refreshedRecord.owned_keys = refreshedRecord.owned_keys || [];
    refreshedRecord.owned_sections = refreshedRecord.owned_sections || ['WHOLE_SKILL_RESOURCE'];
    refreshedRecord.updated_at = new Date().toISOString();
    manifest.files[absDest] = refreshedRecord;
    return { action: 'patched', path: absDest, client: meta.client, hunksApplied: 0, wholesale: true };
  }

  const { text: baselineText, untrusted: baselineUntrusted } = _resolveMergeBaseline(existingRecord, currentContent, currentSha256);
  if (!baselineText && baselineUntrusted) {
    return {
      action: 'conflict_preserved', path: absDest, client: meta.client,
      reason: 'Recorded baseline backup no longer matches konoha_baseline_sha256; preserving user file untouched.'
    };
  }

  const patchResult = applyTargetedTextPatch(currentContent, baselineText, templateContent);
  if (patchResult.conflict) {
    return { action: 'conflict_preserved', path: absDest, client: meta.client, reason: patchResult.reason };
  }

  const backupRes = backupConfigFile(absDest, { ...options, client: meta.client, scope: 'global' });
  fs.writeFileSync(absDest, patchResult.content, 'utf8');
  const updatedSha = computeSha256(patchResult.content);
  const refreshedRecord: OwnershipRecord = manifest.files[absDest] || existingRecord || {
    client: meta.client, scope: 'global', created_by_konoha: true,
    owned_keys: [], owned_sections: ['WHOLE_SKILL_RESOURCE'], backups: []
  };
  _recordBackup(refreshedRecord, backupRes);
  refreshedRecord.client = meta.client;
  refreshedRecord.scope = 'global';
  refreshedRecord.created_by_konoha = refreshedRecord.created_by_konoha !== false;
  refreshedRecord.konoha_baseline_sha256 = templateSha256;
  refreshedRecord.latest_sha256 = updatedSha;
  refreshedRecord.updated_at = new Date().toISOString();
  manifest.files[absDest] = refreshedRecord;
  return { action: 'patched', path: absDest, client: meta.client, hunksApplied: patchResult.hunksApplied };
}

function _isBlockManagedSoul(filePath: string): boolean {
  try { return fs.readFileSync(filePath, 'utf8').includes('<!-- KONOHA-START -->'); } catch { return false; }
}

function _tallyAction(stats: GlobalSkillSyncStats, res: SyncResourceResult): void {
  if (res.action === 'installed') stats.installed++;
  else if (res.action === 'patched') stats.patched++;
  else if (res.action === 'unchanged') stats.unchanged++;
  else if (res.action === 'skipped_existing_user_file') stats.skippedUserFiles++;
  else if (res.action === 'conflict_preserved') stats.conflicts.push(res);
}

function _syncSkillFiles(
  target: GlobalHarnessSkillTarget,
  canonicalFiles: readonly CanonicalSkillFileItem[],
  manifest: OwnershipManifest,
  ctx: { stats: GlobalSkillSyncStats; options: SyncGlobalSkillsOptions }
): void {
  for (const item of canonicalFiles) {
    const res = syncSingleManagedResource(
      {
        destPath: path.join(target.skillsDir, item.relPath),
        templateContent: item.content,
        templateSha256: item.sha256,
        meta: { client: target.client, topSkill: item.topSkill, relPath: item.relPath, sha256: item.sha256 }
      },
      manifest,
      ctx.options
    );
    _tallyAction(ctx.stats, res);
  }
}

/** SOUL.md is block-managed by deploy_utils.syncSoulAcrossClients. */
function _syncSoul(
  target: GlobalHarnessSkillTarget,
  soul: { content: string | null; sha256: string | null },
  manifest: OwnershipManifest,
  ctx: { stats: GlobalSkillSyncStats; options: SyncGlobalSkillsOptions }
): void {
  if (!target.soulPath || !soul.content || !soul.sha256) return;
  if (_isBlockManagedSoul(target.soulPath)) { ctx.stats.unchanged++; return; }
  const res = syncSingleManagedResource(
    {
      destPath: target.soulPath,
      templateContent: soul.content,
      templateSha256: soul.sha256,
      meta: { client: target.client, topSkill: 'konoha', relPath: 'SOUL.md', sha256: soul.sha256 }
    },
    manifest,
    ctx.options
  );
  _tallyAction(ctx.stats, res);
}

export function syncAllGlobalClientSkills(options: SyncGlobalSkillsOptions = {}): GlobalSkillSyncStats {
  const home = getHomeDir(options);
  const templatesRoot = resolveCanonicalTemplatesRoot(options.templatesRoot ?? null);
  const canonicalFiles = collectCanonicalSkillFiles(templatesRoot);
  const targets = getGlobalHarnessSkillTargets(home);
  const manifest = loadOwnershipManifest({ ...options, home });

  const stats: GlobalSkillSyncStats = {
    ok: true, home, templatesRoot,
    installed: 0, patched: 0, unchanged: 0, skippedUserFiles: 0,
    conflicts: [], clientsSynced: []
  };
  const requestedClients = Array.isArray(options.clients) && !options.clients.includes('all')
    ? new Set(['global', ...options.clients.map((c) => (c === 'claudecode' ? 'claude' : c))])
    : null;
  const soulSrcPath = path.resolve(templatesRoot, '..', 'SOUL.md');
  const soulContent = fs.existsSync(soulSrcPath) ? fs.readFileSync(soulSrcPath, 'utf8') : null;
  const soul = { content: soulContent, sha256: soulContent ? computeSha256(soulContent) : null };
  const ctx = { stats, options: { ...options, home } };

  for (const target of targets) {
    if (requestedClients && !requestedClients.has(target.client)) continue;
    if (!stats.clientsSynced.includes(target.client)) stats.clientsSynced.push(target.client);
    _syncSkillFiles(target, canonicalFiles, manifest, ctx);
    _syncSoul(target, soul, manifest, ctx);
  }
  const legacyMirrors: GlobalHarnessSkillTarget[] = [
    { client: 'opencode', skillsDir: path.join(home, '.opencode', 'skills'), soulPath: null },
    { client: 'omp', skillsDir: path.join(home, '.omp', 'skills'), soulPath: null },
    { client: 'pi', skillsDir: path.join(home, '.pi', 'skills'), soulPath: null }
  ];
  for (const legacy of legacyMirrors) {
    if (requestedClients && !requestedClients.has(legacy.client)) continue;
    if (fs.existsSync(path.join(legacy.skillsDir, 'konoha'))) {
      _syncSkillFiles(legacy, canonicalFiles, manifest, ctx);
    }
  }
  saveOwnershipManifest(manifest, { ...options, home });
  return stats;
}
