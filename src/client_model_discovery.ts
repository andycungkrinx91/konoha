'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

export interface DiscoveredModel {
  id: string;
  model_name: string;
  bridge: string;
  owned_by: string;
  source: string;
  [key: string]: unknown;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function _addDiscoveredModel(discovered: DiscoveredModel[], seenIds: Set<string>, item: {
  id?: unknown;
  model_name?: unknown;
  bridge: string;
  owned_by: string;
  source: string;
}): void {
  const id = typeof item.id === 'string' ? item.id : '';
  if (id && !seenIds.has(id)) {
    seenIds.add(id);
    discovered.push({
      id,
      model_name: typeof item.model_name === 'string' && item.model_name ? item.model_name : id,
      bridge: item.bridge,
      owned_by: item.owned_by,
      source: item.source
    });
  }
}

function _parseOmpRowModels(row: Record<string, unknown>, discovered: DiscoveredModel[], seenIds: Set<string>): void {
  if (typeof row.models !== 'string' || !row.models) return;
  try {
    const list: unknown = JSON.parse(row.models);
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const m = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      if (!m) continue;
      _addDiscoveredModel(discovered, seenIds, {
        id: m.id,
        model_name: m.name || m.id,
        bridge: typeof m.provider === 'string' && m.provider ? m.provider : 'omp',
        owned_by: typeof m.provider === 'string' && m.provider ? m.provider : 'omp',
        source: 'client:omp'
      });
    }
  } catch (_) { /* ignore */ }
}

function _discoverOmpModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const ompDbPath = path.join(home, '.omp', 'agent', 'models.db');
  if (!fs.existsSync(ompDbPath)) return;
  const DatabaseCtor = (require('@konoha/kernel') as { SqliteDatabase: new (p: string, opts?: { readonly?: boolean; fileMustExist?: boolean }) => Database }).SqliteDatabase;
  const ompConn = new DatabaseCtor(ompDbPath, { readonly: true, fileMustExist: true });
  try {
    const rows = ompConn.prepare('SELECT models FROM model_cache').all();
    for (const row of rows) _parseOmpRowModels(row, discovered, seenIds);
  } finally {
    ompConn.close();
  }
}

function _discoverClaudeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const claudeJsonPath = path.join(home, '.claude.json');
  if (!fs.existsSync(claudeJsonPath)) return;
  try {
    const data = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')) as { models?: unknown; customModels?: unknown } | null;
    const cModels = data?.models || data?.customModels || [];
    if (!Array.isArray(cModels)) return;
    for (const m of cModels) {
      const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
      const id = typeof m === 'string' ? m : obj?.id;
      _addDiscoveredModel(discovered, seenIds, {
        id,
        model_name: obj && obj.name ? obj.name : id,
        bridge: 'claude',
        owned_by: 'claude',
        source: 'client:claudecode'
      });
    }
  } catch (err) {
    process.stderr.write(`[common] model discovery skipped for ${claudeJsonPath}: ${errMessage(err)}\n`);
  }
}

function _discoverOpenCodeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const opencodePath = path.join(home, '.config', 'opencode', 'opencode.json');
  if (!fs.existsSync(opencodePath)) return;
  try {
    const data = JSON.parse(fs.readFileSync(opencodePath, 'utf8')) as { models?: unknown } | null;
    if (!Array.isArray(data?.models)) return;
    for (const m of data.models) {
      const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
      const id = typeof m === 'string' ? m : obj?.id;
      _addDiscoveredModel(discovered, seenIds, {
        id,
        model_name: id,
        bridge: 'opencode',
        owned_by: 'opencode',
        source: 'client:opencode'
      });
    }
  } catch (err) {
    process.stderr.write(`[common] model discovery skipped for ${opencodePath}: ${errMessage(err)}\n`);
  }
}

function _collectPathModels(
  discovered: DiscoveredModel[],
  seenIds: Set<string>,
  paths: readonly string[],
  fields: readonly string[],
  meta: { bridge: string; owned_by: string; source: string }
): void {
  for (const candidate of paths) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Record<string, unknown>;
      const extra = Array.isArray(data.models) ? data.models : [];
      const models = [...fields.map((field) => data[field]), ...extra].filter(Boolean);
      for (const m of models) {
        const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
        const id = typeof m === 'string' ? m : obj?.id;
        _addDiscoveredModel(discovered, seenIds, {
          id,
          model_name: obj && obj.name ? obj.name : id,
          bridge: meta.bridge,
          owned_by: meta.owned_by,
          source: meta.source
        });
      }
    } catch (err) {
      process.stderr.write(`[common] model discovery skipped for ${candidate}: ${errMessage(err)}\n`);
    }
  }
}

function _discoverCursorModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const winAppData = process.env.APPDATA ? [path.join(process.env.APPDATA, 'Cursor', 'User', 'settings.json')] : [];
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.cursor', 'argv.json'),
      path.join(home, '.cursor', 'mcp.json'),
      path.join(home, '.config', 'Cursor', 'User', 'settings.json'),
      path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'settings.json'),
      ...winAppData,
      path.join(home, 'AppData', 'Roaming', 'Cursor', 'User', 'settings.json')
    ],
    ['cursor.general.model', 'cursor.chat.defaultModel', 'model'],
    { bridge: 'cursor', owned_by: 'cursor', source: 'client:cursor' }
  );
}

function _discoverAntigravityModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.gemini', 'settings.json'),
      path.join(home, '.gemini', 'antigravity', 'config.json'),
      path.join(home, '.gemini', 'antigravity-cli', 'settings.json')
    ],
    ['model', 'defaultModel'],
    { bridge: 'antigravity', owned_by: 'antigravity', source: 'client:antigravity' }
  );
}

function _discoverCodexModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const tomlPath = path.join(home, '.codex', 'config.toml');
  if (fs.existsSync(tomlPath)) {
    try {
      const text = fs.readFileSync(tomlPath, 'utf8');
      const match = text.match(/model\s*=\s*["']([^"']+)["']/);
      if (match && match[1]) {
        _addDiscoveredModel(discovered, seenIds, {
          id: match[1],
          model_name: match[1],
          bridge: 'codex',
          owned_by: 'codex',
          source: 'client:codex'
        });
      }
    } catch { /* intentional best-effort fallback */ }
  }
}

function _discoverCommandCodeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.commandcode', 'config.json'),
      path.join(home, '.commandcode', 'settings.json')
    ],
    ['model'],
    { bridge: 'commandcode', owned_by: 'commandcode', source: 'client:command-code' }
  );
}

function _discoverPiModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.pi', 'agent', 'settings.json'),
      path.join(home, '.pi', 'agent', 'models.json')
    ],
    ['defaultModel'],
    { bridge: 'pi', owned_by: 'pi', source: 'client:pi' }
  );
}

function _readAgentModelsFromDb(): Array<{ model?: string }> {
  const { getConnection } = require('./db') as typeof import('./db');
  const conn = getConnection();
  try {
    return conn.prepare("SELECT DISTINCT model FROM agents WHERE model IS NOT NULL AND model != ''").all() as Array<{ model?: string }>;
  } finally {
    conn.close();
  }
}

function _discoverKonohaAgentModels(discovered: DiscoveredModel[], seenIds: Set<string>): void {
  let rows: Array<{ model?: string }>;
  try {
    rows = _readAgentModelsFromDb();
  } catch (err) {
    process.stderr.write(`[common] konoha agent model discovery skipped: ${errMessage(err)}\n`);
    return;
  }
  for (const r of rows) {
    if (!r.model) continue;
    _addDiscoveredModel(discovered, seenIds, {
      id: r.model,
      model_name: r.model,
      bridge: 'konoha-agent',
      owned_by: 'konoha',
      source: 'client:konoha-agents'
    });
  }
}

/** Discover configured model identifiers across local client coding agents and konoha.db. */
function discoverClientModels(): DiscoveredModel[] {
  const discovered: DiscoveredModel[] = [];
  const seenIds = new Set<string>();
  const home = os.homedir();
  const { swallow } = require('@konoha/kernel') as { swallow: (err: unknown, site: string) => void };

  const runStep = (site: string, fn: () => void): void => {
    try { fn(); } catch (err) { swallow(err, `client_model_discovery:${site}`); }
  };
  runStep('omp', () => _discoverOmpModels(discovered, seenIds, home));
  runStep('claude', () => _discoverClaudeModels(discovered, seenIds, home));
  runStep('cursor', () => _discoverCursorModels(discovered, seenIds, home));
  runStep('antigravity', () => _discoverAntigravityModels(discovered, seenIds, home));
  runStep('codex', () => _discoverCodexModels(discovered, seenIds, home));
  runStep('opencode', () => _discoverOpenCodeModels(discovered, seenIds, home));
  runStep('commandcode', () => _discoverCommandCodeModels(discovered, seenIds, home));
  runStep('pi', () => _discoverPiModels(discovered, seenIds, home));
  runStep('konoha_agents', () => _discoverKonohaAgentModels(discovered, seenIds));

  return discovered;
}

export { discoverClientModels };
