/**
 * src/config_merger.ts — Syntax-Aware Append-Only Configuration Merger
 * and Ownership-Aware Uninstaller across JSON, JSONC, YAML, TOML, XML, and Text.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  detectFormat,
  stripJsonComments,
  validateFileSyntax,
  backupConfigFile,
  ensureBackupBeforeModify,
  getHomeDir,
  loadOwnershipManifest,
  recordOwnership
} from './config_backup_manager.js';

const KONOHA_START_TAG = '<!-- KONOHA-START -->';
const KONOHA_END_TAG = '<!-- KONOHA-END -->';

type BackupOpts = Parameters<typeof backupConfigFile>[1];

export type ConfigMergeOptions = BackupOpts & {
  abortOnInvalidSyntax?: boolean;
  konohaOwnedKeys?: readonly string[];
  client?: string;
  scope?: string;
  startMarker?: string;
  endMarker?: string;
  startTag?: string;
  endTag?: string;
};

export interface TomlSectionEntry {
  header?: string;
  body?: string | string[];
}

export type TomlSectionsInput =
  | readonly TomlSectionEntry[]
  | Record<string, string | string[] | undefined>;

export interface LineDiffHunk {
  start: number;
  removed: string[];
  added: string[];
}

export interface LineDiffResult {
  changed: boolean;
  hunkCount: number;
  hunks: LineDiffHunk[];
}

export interface TargetedPatchResult {
  status: 'unchanged' | 'patched_clean' | 'merged_with_user_append' | 'conflict_preserved' | 'merged_clean';
  content: string;
  hunksApplied: number;
  conflict: boolean;
  reason?: string;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function _mergeUniqueArrayItems(existingVal: readonly unknown[], addVal: readonly unknown[]): unknown[] {
  const mergedArr = [...existingVal];
  for (const item of addVal) {
    if (!mergedArr.some((ex) => deepEqual(ex, item))) {
      mergedArr.push(item);
    }
  }
  return mergedArr;
}

/**
 * Append-only merge for JSON/JSONC objects: preserves user keys, appends missing
 * array entries without duplication, and updates explicitly owned Konoha keys.
 */
function mergeObjectAppendOnly(
  target: unknown,
  additions: Record<string, unknown> | null | undefined,
  prefix = '',
  ownedKeysOut: string[] = [],
  forceUpdateKeys: Set<string> = new Set()
): Record<string, unknown> {
  const result: Record<string, unknown> = isPlainObject(target) ? { ...target } : {};

  for (const [key, addVal] of Object.entries(additions || {})) {
    const keyPath = prefix ? `${prefix}.${key}` : key;
    const isKonohaKey =
      key === 'konoha' ||
      key.startsWith('konoha') ||
      forceUpdateKeys.has(keyPath) ||
      forceUpdateKeys.has(key);

    if (!(key in result) || result[key] === undefined) {
      result[key] = addVal;
      ownedKeysOut.push(keyPath);
      continue;
    }

    const existingVal = result[key];
    if (Array.isArray(existingVal) && Array.isArray(addVal)) {
      result[key] = _mergeUniqueArrayItems(existingVal, addVal);
      ownedKeysOut.push(keyPath);
    } else if (isPlainObject(existingVal) && isPlainObject(addVal)) {
      result[key] = mergeObjectAppendOnly(existingVal, addVal, keyPath, ownedKeysOut, forceUpdateKeys);
    } else if (isKonohaKey) {
      result[key] = addVal;
      ownedKeysOut.push(keyPath);
    }
  }

  return result;
}

function _parseExistingJsonOrJsonc(absPath: string, options: ConfigMergeOptions): Record<string, unknown> {
  if (!fs.existsSync(absPath)) return {};
  const raw = fs.readFileSync(absPath, 'utf8');
  if (!raw.trim()) return {};
  const fmt = detectFormat(absPath);
  try {
    return JSON.parse(fmt === 'jsonc' ? stripJsonComments(raw) : raw) as Record<string, unknown>;
  } catch (err: unknown) {
    if (options.abortOnInvalidSyntax !== false) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Cannot safely extend malformed JSON/JSONC file ${absPath}: ${msg}`);
    }
    return {};
  }
}

function mergeJsonConfigFile(
  filePath: string,
  additions: Record<string, unknown>,
  options: ConfigMergeOptions = {}
) {
  const absPath = path.resolve(filePath);
  const backupRes = backupConfigFile(absPath, options);
  if (!backupRes.ok) {
    throw new Error(`Aborted config modification on ${absPath}: backup failed (${backupRes.error})`);
  }

  const existingObj = _parseExistingJsonOrJsonc(absPath, options);
  const ownedKeys: string[] = [];
  const forceUpdateKeys = new Set(options.konohaOwnedKeys || []);
  const merged = mergeObjectAppendOnly(existingObj, additions, '', ownedKeys, forceUpdateKeys);

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const serialized = JSON.stringify(merged, null, 2) + '\n';
  const syntaxCheck = validateFileSyntax(absPath, serialized);
  if (!syntaxCheck.valid) {
    throw new Error(`Merged JSON failed syntax validation for ${absPath}: ${syntaxCheck.error}`);
  }

  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, absPath);

  recordOwnership(absPath, {
    client: options.client,
    scope: options.scope,
    ownedKeys
  }, options);

  return { ok: true, merged, ownedKeys, backupPath: backupRes.backupPath };
}

/**
 * Append-only TOML section merger preserving existing user keys and comments.
 */
function mergeTomlSectionsAppendOnly(
  existingToml: unknown,
  konohaSectionsMap: TomlSectionsInput = {}
): string {
  const normalizedMap: Record<string, string | string[]> = {};
  if (Array.isArray(konohaSectionsMap)) {
    for (const entry of konohaSectionsMap) {
      if (!entry || !entry.header) continue;
      const secName = String(entry.header).replace(/^\[|\]$/g, '').trim();
      normalizedMap[secName] = entry.body || '';
    }
  } else if (konohaSectionsMap && typeof konohaSectionsMap === 'object') {
    for (const [k, v] of Object.entries(konohaSectionsMap)) {
      if (v !== undefined) normalizedMap[k] = v;
    }
  }

  const lines = String(existingToml || '').split(/\r?\n/);
  const ownedSectionHeaders = new Set(Object.keys(normalizedMap).map((s) => `[${s}]`));
  const keptLines: string[] = [];
  let skippingOwnedSection = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const headerMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (headerMatch) {
      const fullHeader = `[${headerMatch[1].trim()}]`;
      skippingOwnedSection = ownedSectionHeaders.has(fullHeader);
    }
    if (!skippingOwnedSection) {
      keptLines.push(line);
    }
  }

  while (keptLines.length > 0 && keptLines[keptLines.length - 1].trim() === '') {
    keptLines.pop();
  }

  const sectionBlocks: string[] = [];
  for (const [secName, bodyLines] of Object.entries(normalizedMap)) {
    const body = Array.isArray(bodyLines) ? bodyLines.join('\n') : String(bodyLines || '').trim();
    sectionBlocks.push(`[${secName}]\n${body}`);
  }

  const prefix = keptLines.join('\n').trimEnd();
  const suffix = sectionBlocks.join('\n\n');
  return prefix ? `${prefix}\n\n${suffix}\n` : `${suffix}\n`;
}

function mergeTomlConfigFile(
  filePath: string,
  konohaSectionsMap: TomlSectionsInput,
  options: ConfigMergeOptions = {}
) {
  const absPath = path.resolve(filePath);
  const backupRes = backupConfigFile(absPath, options);
  if (!backupRes.ok) {
    throw new Error(`Aborted TOML modification on ${absPath}: backup failed (${backupRes.error})`);
  }

  const existing = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
  const merged = mergeTomlSectionsAppendOnly(existing, konohaSectionsMap);

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, merged, 'utf8');
  fs.renameSync(tmpPath, absPath);

  const ownedSections = Array.isArray(konohaSectionsMap)
    ? konohaSectionsMap.map((e) => String(e?.header || '').replace(/^\[|\]$/g, '').trim()).filter(Boolean)
    : Object.keys(konohaSectionsMap || {});
  recordOwnership(absPath, {
    client: options.client,
    scope: options.scope,
    ownedSections
  }, options);

  return { ok: true, content: merged, ownedSections, backupPath: backupRes.backupPath };
}

/**
 * Append-only YAML block merger.
 */
function mergeYamlConfigFile(filePath: string, konohaYamlBlock: unknown, options: ConfigMergeOptions = {}) {
  const absPath = path.resolve(filePath);
  const backupRes = backupConfigFile(absPath, options);
  if (!backupRes.ok) {
    throw new Error(`Aborted YAML modification on ${absPath}: backup failed (${backupRes.error})`);
  }

  const startMarker = options.startMarker || '# KONOHA-YAML-START';
  const endMarker = options.endMarker || '# KONOHA-YAML-END';
  const blockText = `${startMarker}\n${String(konohaYamlBlock || '').trim()}\n${endMarker}`;

  const existing = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
  let updated: string;
  if (existing.includes(startMarker) && existing.includes(endMarker)) {
    const startIdx = existing.indexOf(startMarker);
    const endIdx = existing.indexOf(endMarker) + endMarker.length;
    updated = existing.slice(0, startIdx) + blockText + existing.slice(endIdx);
  } else if (existing.trim()) {
    updated = `${existing.trimEnd()}\n\n${blockText}\n`;
  } else {
    updated = `${blockText}\n`;
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, updated, 'utf8');
  recordOwnership(absPath, {
    client: options.client,
    scope: options.scope,
    ownedSections: [startMarker]
  }, options);

  return { ok: true, content: updated, backupPath: backupRes.backupPath };
}

/**
 * Append-only XML node merger.
 */
function mergeXmlConfigFile(filePath: string, konohaXmlSnippet: unknown, options: ConfigMergeOptions = {}) {
  const absPath = path.resolve(filePath);
  const backupRes = backupConfigFile(absPath, options);
  if (!backupRes.ok) {
    throw new Error(`Aborted XML modification on ${absPath}: backup failed (${backupRes.error})`);
  }

  const startMarker = '<!-- KONOHA-XML-START -->';
  const endMarker = '<!-- KONOHA-XML-END -->';
  const wrapped = `${startMarker}\n${String(konohaXmlSnippet || '').trim()}\n${endMarker}`;

  const existing = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '<configuration>\n</configuration>\n';
  const syntax = validateFileSyntax(absPath, existing);
  if (!syntax.valid) {
    throw new Error(`Cannot safely extend malformed XML file ${absPath}: ${syntax.error}`);
  }

  let updated: string;
  if (existing.includes(startMarker) && existing.includes(endMarker)) {
    const sIdx = existing.indexOf(startMarker);
    const eIdx = existing.indexOf(endMarker) + endMarker.length;
    updated = existing.slice(0, sIdx) + wrapped + existing.slice(eIdx);
  } else {
    const lastCloseMatch = existing.match(/<\/[a-zA-Z0-9_:-]+\s*>\s*$/);
    if (lastCloseMatch && lastCloseMatch.index !== undefined) {
      updated = `${existing.slice(0, lastCloseMatch.index).trimEnd()}\n  ${wrapped}\n${existing.slice(lastCloseMatch.index)}`;
    } else {
      updated = `${existing.trimEnd()}\n${wrapped}\n`;
    }
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, updated, 'utf8');
  recordOwnership(absPath, {
    client: options.client,
    scope: options.scope,
    ownedSections: [startMarker]
  }, options);

  return { ok: true, content: updated, backupPath: backupRes.backupPath };
}

/**
 * Plain-text / Markdown append-only managed block injector.
 */
function mergeTextManagedBlock(filePath: string, managedContent: unknown, options: ConfigMergeOptions = {}) {
  const absPath = path.resolve(filePath);
  const backupRes = backupConfigFile(absPath, options);
  if (!backupRes.ok) {
    throw new Error(`Aborted text modification on ${absPath}: backup failed (${backupRes.error})`);
  }

  const startTag = options.startTag || KONOHA_START_TAG;
  const endTag = options.endTag || KONOHA_END_TAG;
  const trimmedBlock = String(managedContent || '').trim();
  const wrapped = trimmedBlock.startsWith(startTag)
    ? trimmedBlock
    : `${startTag}\n${trimmedBlock}\n${endTag}`;

  const existing = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';

  let updated: string;
  if (existing.includes(startTag) && existing.includes(endTag)) {
    const startIdx = existing.indexOf(startTag);
    const endIdx = existing.indexOf(endTag) + endTag.length;
    updated = existing.slice(0, startIdx) + wrapped + existing.slice(endIdx);
  } else if (existing.trim().length > 0) {
    updated = `${existing.trimEnd()}\n\n${wrapped}\n`;
  } else {
    updated = `${wrapped}\n`;
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, updated, 'utf8');
  recordOwnership(absPath, {
    client: options.client,
    scope: options.scope,
    ownedSections: [startTag]
  }, options);

  return { ok: true, content: updated, backupPath: backupRes.backupPath };
}

function _stripKonohaFromJsonObject(obj: Record<string, unknown>): void {
  if (isPlainObject(obj.mcpServers)) {
    delete obj.mcpServers.konoha;
    delete obj.mcpServers.semble;
    delete obj.mcpServers['konoha-file-tools'];
  }
  if (isPlainObject(obj.mcp)) {
    delete obj.mcp.konoha;
    delete obj.mcp.semble;
  }
  if (isPlainObject(obj.hooks)) {
    for (const hkKey of Object.keys(obj.hooks)) {
      const hookVal = obj.hooks[hkKey];
      if (Array.isArray(hookVal)) {
        obj.hooks[hkKey] = hookVal.filter((item) => !JSON.stringify(item).includes('konoha'));
      }
    }
  }
  if (Array.isArray(obj.instructions)) {
    obj.instructions = obj.instructions.filter((i) => !String(i).includes('konoha'));
  }
}

function _removeKonohaFromToml(absPath: string, record: { owned_sections?: string[] } | undefined) {
  const raw = fs.readFileSync(absPath, 'utf8');
  const rawOwned = (record && record.owned_sections) || ['mcp_servers.konoha', 'mcp_servers.aislop', 'mcp_servers.semble'];
  const owned = new Set(rawOwned.map((s) => String(s || '').trim().replace(/^\[|\]$/g, '').trim()));
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const m = line.trim().match(/^\[([^\]]+)\]$/);
    if (m) {
      const sec = m[1].trim();
      skipping =
        owned.has(sec) ||
        sec === 'mcp_servers.konoha' ||
        sec === 'mcp_servers.aislop' ||
        sec === 'mcp_servers.semble' ||
        sec.startsWith('mcp_servers.konoha.') ||
        sec.startsWith('mcp_servers.aislop.') ||
        sec.startsWith('mcp_servers.semble.');
    }
    if (!skipping) kept.push(line);
  }
  fs.writeFileSync(absPath, kept.join('\n').trimEnd() + '\n', 'utf8');
  return { ok: true, removed: true };
}

function removeKonohaOwnedEntries(filePath: string, options: ConfigMergeOptions = {}) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) return { ok: true, removed: false };

  const manifest = loadOwnershipManifest(options);
  const record = manifest.files[absPath];
  const fmt = detectFormat(absPath);

  if (fmt === 'json' || fmt === 'jsonc') {
    const raw = fs.readFileSync(absPath, 'utf8');
    if (!raw.trim()) return { ok: true, removed: false };
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(fmt === 'jsonc' ? stripJsonComments(raw) : raw) as Record<string, unknown>;
    } catch {
      return { ok: false, error: `Cannot parse ${absPath} for Konoha entry removal` };
    }
    _stripKonohaFromJsonObject(obj);
    fs.writeFileSync(absPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    return { ok: true, removed: true };
  }

  if (fmt === 'toml') {
    return _removeKonohaFromToml(absPath, record);
  }

  const raw = fs.readFileSync(absPath, 'utf8');
  const markers: readonly [string, string][] = [
    [KONOHA_START_TAG, KONOHA_END_TAG],
    ['# KONOHA-YAML-START', '# KONOHA-YAML-END'],
    ['<!-- KONOHA-XML-START -->', '<!-- KONOHA-XML-END -->']
  ];
  let updated = raw;
  for (const [sTag, eTag] of markers) {
    if (updated.includes(sTag) && updated.includes(eTag)) {
      const sIdx = updated.indexOf(sTag);
      const eIdx = updated.indexOf(eTag) + eTag.length;
      updated = (updated.slice(0, sIdx).trimEnd() + '\n' + updated.slice(eIdx).trimStart()).trim();
    }
  }
  fs.writeFileSync(absPath, updated ? `${updated}\n` : '', 'utf8');
  return { ok: true, removed: true };
}

function computeLineDiffPatch(oldText: unknown, newText: unknown): LineDiffResult {
  const oldLines = String(oldText || '').split(/\r?\n/);
  const newLines = String(newText || '').split(/\r?\n/);
  const hunks: LineDiffHunk[] = [];
  const maxLen = Math.max(oldLines.length, newLines.length);

  let i = 0;
  while (i < maxLen) {
    if (oldLines[i] === newLines[i]) {
      i++;
      continue;
    }
    const start = i;
    const removed: string[] = [];
    const added: string[] = [];
    while (i < maxLen && oldLines[i] !== newLines[i]) {
      if (i < oldLines.length) removed.push(oldLines[i]);
      if (i < newLines.length) added.push(newLines[i]);
      i++;
    }
    hunks.push({ start, removed, added });
  }

  return {
    changed: hunks.length > 0,
    hunkCount: hunks.length,
    hunks
  };
}

function applyTargetedTextPatch(
  existingText: unknown,
  baselineText: unknown,
  nextTemplateText: unknown
): TargetedPatchResult {
  const current = String(existingText || '');
  const baseline = String(baselineText || '');
  const target = String(nextTemplateText || '');

  if (current === target) {
    return { status: 'unchanged', content: current, hunksApplied: 0, conflict: false };
  }
  if (!baseline || current === baseline) {
    const diff = computeLineDiffPatch(baseline || current, target);
    return {
      status: 'patched_clean',
      content: target,
      hunksApplied: diff.hunkCount,
      conflict: false
    };
  }

  const baseLines = baseline.split(/\r?\n/);
  const currLines = current.split(/\r?\n/);
  const nextLines = target.split(/\r?\n/);

  if (currLines.length !== baseLines.length || nextLines.length !== baseLines.length) {
    if (current.startsWith(baseline.trimEnd())) {
      const userAppended = current.slice(baseline.trimEnd().length);
      return {
        status: 'merged_with_user_append',
        content: `${target.trimEnd()}${userAppended}`,
        hunksApplied: 1,
        conflict: false
      };
    }
    return {
      status: 'conflict_preserved',
      content: current,
      hunksApplied: 0,
      conflict: true,
      reason: 'User modified line structure in a Konoha-managed file; preserving user file untouched.'
    };
  }

  const merged: string[] = [];
  let hunksApplied = 0;
  for (let idx = 0; idx < baseLines.length; idx++) {
    const b = baseLines[idx];
    const c = currLines[idx];
    const n = nextLines[idx];
    if (c === b) {
      if (n !== b) hunksApplied++;
      merged.push(n);
    } else if (n === b || c === n) {
      merged.push(c);
    } else {
      return {
        status: 'conflict_preserved',
        content: current,
        hunksApplied: 0,
        conflict: true,
        reason: `Line ${idx + 1} modified by both user and Konoha upgrade; preserving user file untouched.`
      };
    }
  }

  return {
    status: 'merged_clean',
    content: merged.join('\n'),
    hunksApplied,
    conflict: false
  };
}

/** Rewrite stale flat or `src/`/`bin/` Konoha runtime paths in a config string to `dist/src/` and `dist/bin/`. */
function rewriteLegacyKonohaRuntimePaths(raw: string): { updated: string; changed: boolean } {
  const updated = raw
    .replace(/(\.konoha)(\\\\|\\|\/)bin(\\\\|\\|\/)cli\.js(?![\w.-])/g, '$1$2dist$2bin$3cli.js')
    .replace(/(\.konoha)(\\\\|\\|\/)src(\\\\|\\|\/)index\.js(?![\w.-])/g, '$1$2dist$2src$3file_tools_mcp.js')
    .replace(/(\.konoha)(\\\\|\\|\/)src(\\\\|\\|\/[A-Za-z0-9_./\\-]+\.js)(?![\w.-])/g, '$1$2dist$2src$3')
    .replace(/(\.konoha)(\\\\|\\|\/)workflow_reminder\.js(?![\w.-])/g, '$1$2dist$2src$2workflow$2sannin-orchestrator$2workflow_reminder.js')
    .replace(/(\.konoha)(\\\\|\\|\/)file_tools_launcher\.sh(?![\w.-])/g, '$1$2dist$2src$2file_tools_launcher.sh')
    .replace(/(\.konoha)(\\\\|\\|\/)(?:file_tools_launcher|file_tools_mcp)\.js(?![\w.-])/g, '$1$2dist$2src$2file_tools_launcher.js')
    .replace(/(\.konoha)(\\\\|\\|\/)((?:file_tools_router|server|migrate|prompt_hook|antigravity_subagent_hook|antigravity_tool_sanitize_hook|cursor_bootstrap|tools_savings_logger)\.js)(?![\w.-])/g, '$1$2dist$2src$2$3');
  return { updated, changed: updated !== raw };
}

export interface MigrateClientPathsOptions {
  home?: string;
  homeDir?: string;
  konohaRoot?: string;
  konohaHome?: string;
  client?: string;
  scope?: string;
}

/** Migrate legacy Konoha runtime paths across client config files, backing up changed home/managed configs first. */
function migrateClientRuntimePaths(
  configPaths: readonly string[],
  options: MigrateClientPathsOptions = {}
): { migrated: string[]; skipped: string[]; errors: string[] } {
  const migrated: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  const homeDir = path.resolve(getHomeDir(options));
  const hasExplicitRoot = Boolean(
    options.konohaRoot || options.konohaHome || process.env.KONOHA_HOME || process.env.KONOHA_SKILLS_DB_DIR
  );

  for (const cfgPath of configPaths) {
    if (!fs.existsSync(cfgPath)) {
      skipped.push(cfgPath);
      continue;
    }
    try {
      const original = fs.readFileSync(cfgPath, 'utf8');
      const { updated, changed } = rewriteLegacyKonohaRuntimePaths(original);
      if (!changed) {
        skipped.push(cfgPath);
        continue;
      }
      const resolvedCfg = path.resolve(cfgPath);
      if (hasExplicitRoot || resolvedCfg.startsWith(homeDir + path.sep)) {
        ensureBackupBeforeModify(resolvedCfg, options);
      }
      fs.writeFileSync(cfgPath, updated, 'utf8');
      migrated.push(cfgPath);
    } catch (err) {
      errors.push(`${cfgPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { migrated, skipped, errors };
}

export {
  KONOHA_START_TAG,
  KONOHA_END_TAG,
  mergeObjectAppendOnly,
  mergeJsonConfigFile,
  mergeJsonConfigFile as mergeJsonConfigAppendOnly,
  mergeTomlSectionsAppendOnly,
  mergeTomlConfigFile,
  mergeTomlConfigFile as mergeTomlConfigAppendOnly,
  mergeYamlConfigFile,
  mergeYamlConfigFile as mergeYamlConfigAppendOnly,
  mergeXmlConfigFile,
  mergeXmlConfigFile as mergeXmlConfigAppendOnly,
  mergeTextManagedBlock,
  mergeTextManagedBlock as mergePlainTextAppendOnly,
  removeKonohaOwnedEntries,
  computeLineDiffPatch,
  applyTargetedTextPatch,
  rewriteLegacyKonohaRuntimePaths,
  migrateClientRuntimePaths
};
