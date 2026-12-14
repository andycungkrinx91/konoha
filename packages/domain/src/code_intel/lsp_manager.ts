/**
 * Complementary LSP Workspace Manager for Konoha Native Code Intelligence.
 *
 * Lazily spawns stdio LSP servers for the 16 supported programming languages when
 * semantic precision (`definition`, `references`, `hover`, `callHierarchy`) enriches
 * `code_symbol`, `code_impact`, `code_related`, `code_context`, and `code_status`.
 *
 * Enforces an LRU server pool cap, `.unref()` idle TTL timers, process-exit cleanup
 * hooks, strict workspace path containment, and fail-open degradation whenever a
 * language server binary is absent or times out.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { swallow } from '@konoha/kernel';
import {
  SUPPORTED_LANGUAGES,
  isLanguageExcluded,
  isLanguageSupported,
  getCapability,
  detectLanguageByPath,
  getLspCandidates
} from './capabilities';
import { LspClient, type IncomingCallItem, type NormalizedLocation } from './lsp_client';

const DEFAULT_MAX_CLIENTS = 4;
const DEFAULT_IDLE_TTL_MS = 60000;

export type LspCommandSpecInput =
  | string
  | readonly unknown[]
  | { command?: string; args?: readonly string[]; languageId?: string | null };

export interface LspManagerOptions {
  maxClients?: number | null;
  idleTtlMs?: number | null;
  timeoutMs?: number | null;
}

export interface AcquireClientOptions {
  timeoutMs?: number;
  commandOverride?: LspCommandSpecInput;
}

export interface ServerSpecSuccess {
  available: true;
  language: string;
  languageId: string;
  command: string;
  args: string[];
}

export interface ServerSpecFailure {
  available: false;
  reason: string;
  language?: string;
}

export type ServerSpecResult = ServerSpecSuccess | ServerSpecFailure;

export type AcquireClientResult =
  | { available: true; client: LspClient; spec: ServerSpecSuccess }
  | { available: false; reason: string };

export interface AnchorSymbolLike {
  relPath?: string;
  rootHash?: string;
  rootPath?: string;
  language?: string;
  startLine?: number;
  name?: string;
}

export interface LspPoolEntry {
  key: string;
  rootPath: string;
  language: string;
  command: string;
  client: LspClient;
  idleTimer: NodeJS.Timeout | null;
  startedAt: number;
  lastUsedAt: number;
}

function _parsePositiveInt(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function _isLspFeatureEnabled(): boolean {
  const raw = String(process.env.KONOHA_LSP_ENABLE || '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

function _isExecutableFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch (err) {
    swallow(err, 'lsp_manager#isExecutableFile');
    return false;
  }
}

function _findExecutable(cmd: unknown): string | null {
  if (!cmd || typeof cmd !== 'string') return null;
  if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) {
    return _isExecutableFile(cmd) ? path.resolve(cmd) : null;
  }
  const pathEnv = process.env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, ext && !cmd.toLowerCase().endsWith(ext.toLowerCase()) ? `${cmd}${ext}` : cmd);
      if (_isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

function _parseCommandSpec(
  spec: LspCommandSpecInput | null | undefined
): { command: string; args: string[]; languageId: string | null } | null {
  if (!spec) return null;
  if (Array.isArray(spec)) {
    if (!spec.length) return null;
    return { command: String(spec[0]), args: spec.slice(1).map(String), languageId: null };
  }
  if (typeof spec === 'object' && 'command' in spec && spec.command) {
    return {
      command: spec.command,
      args: Array.isArray(spec.args) ? [...spec.args] : [],
      languageId: spec.languageId || null
    };
  }
  const raw = String(spec).trim();
  if (!raw) return null;
  // Env vars can only be strings, so honour quoting here (`"C:\Program Files\..." arg`).
  const parts: string[] = [];
  const tokenRe = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(raw)) !== null) {
    parts.push(match[1] !== undefined ? match[1] : (match[2] !== undefined ? match[2] : match[3]));
  }
  if (!parts.length) return null;
  return { command: parts[0], args: parts.slice(1), languageId: null };
}

function _findSymbolColumn(sourceText: string, line1: number | undefined, symbolName?: string): number {
  const lines = String(sourceText || '').split('\n');
  const rawLine = lines[Math.max(0, (line1 || 1) - 1)] || '';
  if (symbolName) {
    const idx = rawLine.indexOf(symbolName);
    if (idx >= 0) return idx;
  }
  const firstNonSpace = rawLine.search(/\S/);
  return firstNonSpace >= 0 ? firstNonSpace : 0;
}

function _resolveSafeFile(rootPath: string, relPath: string): string | null {
  if (!rootPath || !relPath) return null;
  const root = path.resolve(rootPath);
  const target = path.resolve(root, relPath);
  const rel = path.relative(root, target);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  return target;
}

class LspManager {
  maxClients: number | null;
  idleTtlMs: number | null;
  timeoutMs: number | null;
  pool: Map<string, LspPoolEntry>;
  inFlightAcquires: Map<string, Promise<AcquireClientResult>>;
  _exitHookInstalled: boolean;

  constructor(options: LspManagerOptions = {}) {
    this.maxClients = options.maxClients ?? null;
    this.idleTtlMs = options.idleTtlMs ?? null;
    this.timeoutMs = options.timeoutMs ?? null;
    this.pool = new Map();
    this.inFlightAcquires = new Map();
    this._exitHookInstalled = false;
  }

  _effectiveMaxClients(): number {
    return this.maxClients ?? _parsePositiveInt(process.env.KONOHA_LSP_MAX_CLIENTS, DEFAULT_MAX_CLIENTS);
  }

  _effectiveIdleTtlMs(): number {
    return this.idleTtlMs ?? _parsePositiveInt(process.env.KONOHA_LSP_IDLE_MS, DEFAULT_IDLE_TTL_MS);
  }

  _installExitHooks(): void {
    if (this._exitHookInstalled) return;
    this._exitHookInstalled = true;
    process.once('exit', () => {
      this.forceKillAllSync();
    });
  }

  resolveServerSpec(
    language: string | null | undefined,
    relPath = '',
    options: AcquireClientOptions = {}
  ): ServerSpecResult {
    if (!_isLspFeatureEnabled()) return { available: false, reason: 'disabled_by_env' };
    const lang = language || detectLanguageByPath(relPath);
    if (!lang || isLanguageExcluded(lang) || !isLanguageSupported(lang)) {
      return { available: false, reason: 'unsupported_language' };
    }
    const cap = getCapability(lang);
    if (!cap) return { available: false, reason: 'unsupported_language' };

    const candidates = getLspCandidates(lang, relPath);
    const defaultLangId = candidates[0] ? candidates[0].languageId : cap.id;

    const overrideSpec = _parseCommandSpec(
      options.commandOverride ||
      process.env[`KONOHA_LSP_COMMAND_${cap.id.toUpperCase()}`] ||
      process.env.KONOHA_LSP_COMMAND_OVERRIDE
    );
    if (overrideSpec) {
      const bin = _findExecutable(overrideSpec.command);
      if (!bin) return { available: false, reason: `server binary missing: ${overrideSpec.command}` };
      return {
        available: true,
        language: cap.id,
        languageId: overrideSpec.languageId || defaultLangId,
        command: bin,
        args: overrideSpec.args
      };
    }

    for (const c of candidates) {
      const bin = _findExecutable(c.command);
      if (bin) {
        return {
          available: true,
          language: cap.id,
          languageId: c.languageId || cap.id,
          command: bin,
          args: [...c.args]
        };
      }
    }
    return {
      available: false,
      language: cap.id,
      reason: `no LSP binary on PATH (tried: ${candidates.map((c) => c.command).join(', ') || 'none'})`
    };
  }

  _resetIdleTimer(entry: LspPoolEntry): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    const ttl = this._effectiveIdleTtlMs();
    if (!(ttl > 0)) return;
    entry.idleTimer = setTimeout(() => {
      this.pool.delete(entry.key);
      entry.client.close().catch((err) => swallow(err, 'lsp_manager.idle_evict'));
    }, ttl);
    if (typeof entry.idleTimer.unref === 'function') entry.idleTimer.unref();
  }

  async _evictIfFull(excludeKey: string | null = null): Promise<void> {
    const cap = Math.max(1, this._effectiveMaxClients());
    const closing: Array<Promise<void>> = [];
    while (this.pool.size >= cap) {
      const oldestKey = this.pool.keys().next().value;
      if (!oldestKey || oldestKey === excludeKey) break;
      const victim = this.pool.get(oldestKey);
      this.pool.delete(oldestKey);
      if (victim) {
        if (victim.idleTimer) clearTimeout(victim.idleTimer);
        closing.push(victim.client.close().catch((err) => swallow(err, 'lsp_manager.lru_evict')));
      }
    }
    if (closing.length > 0) await Promise.all(closing);
  }

  async acquireClient(
    rootPath: string,
    language: string | null | undefined,
    relPath = '',
    options: AcquireClientOptions = {}
  ): Promise<AcquireClientResult> {
    const spec = this.resolveServerSpec(language, relPath, options);
    if (!spec.available) return { available: false, reason: spec.reason };

    const absRoot = path.resolve(rootPath);
    const key = `${absRoot}::${spec.command}::${spec.args.join(' ')}`;
    this._installExitHooks();
    const pendingAcquire = this.inFlightAcquires.get(key);
    if (pendingAcquire) return pendingAcquire;

    const effectiveTimeout = options.timeoutMs ?? this.timeoutMs ?? undefined;
    const acquirePromise = (async (): Promise<AcquireClientResult> => {
      const deadExisting = this.pool.get(key);
      if (deadExisting && !deadExisting.client.isAlive()) {
        if (deadExisting.idleTimer) clearTimeout(deadExisting.idleTimer);
        this.pool.delete(key);
        await deadExisting.client.close().catch((err) => swallow(err, 'lsp_manager.dead_client_close'));
      }
      await this._evictIfFull(key);

      const client = new LspClient({
        command: spec.command,
        args: spec.args,
        rootPath: absRoot,
        timeoutMs: effectiveTimeout
      });
      try {
        await client.start();
      } catch (err) {
        await client.close().catch((closeErr) => swallow(closeErr, 'lsp_manager.start_failure_close'));
        const msg = err instanceof Error ? err.message : String(err);
        return { available: false, reason: msg };
      }

      const entry: LspPoolEntry = {
        key,
        rootPath: absRoot,
        language: spec.language,
        command: spec.command,
        client,
        idleTimer: null,
        startedAt: client.startedAt,
        lastUsedAt: Date.now()
      };
      this.pool.set(key, entry);
      this._resetIdleTimer(entry);
      return { available: true, client, spec };
    })().finally(() => {
      this.inFlightAcquires.delete(key);
    });

    this.inFlightAcquires.set(key, acquirePromise);
    return acquirePromise;
  }

  async _openDocumentFromRoot(
    client: LspClient,
    rootPath: string,
    relPath: string,
    languageId: string
  ): Promise<{ uri: string; text: string } | null> {
    const abs = _resolveSafeFile(rootPath, relPath);
    if (!abs || !fs.existsSync(abs)) return null;
    let text: string;
    try {
      text = fs.readFileSync(abs, 'utf8');
    } catch (err) {
      process.stderr.write(`[lsp_manager] Failed to read ${abs}: ${err instanceof Error ? err.message : String(err)}\n`);
      return null;
    }
    const uri = client.ensureDocumentOpen(abs, languageId, text);
    return { uri, text };
  }

  async _acquireAnchorDocument(
    rootPath: string | undefined,
    relPath: string | undefined,
    language: string | null | undefined,
    options: AcquireClientOptions,
    missingReason: string
  ): Promise<
    | { ok: true; client: LspClient; spec: ServerSpecSuccess; doc: { uri: string; text: string } }
    | { ok: false; lsp_available: false; reason: string }
  > {
    if (!rootPath || !relPath) return { ok: false, lsp_available: false, reason: missingReason };
    const acquired = await this.acquireClient(rootPath, language, relPath, options);
    if (!acquired.available) return { ok: false, lsp_available: false, reason: acquired.reason };

    const doc = await this._openDocumentFromRoot(acquired.client, rootPath, relPath, acquired.spec.languageId);
    if (!doc) return { ok: false, lsp_available: false, reason: 'anchor_file_unreadable' };
    return { ok: true, client: acquired.client, spec: acquired.spec, doc };
  }

  async enrichSymbol({
    rootPath,
    symbols = [],
    name,
    timeoutMs,
    commandOverride
  }: {
    rootPath?: string;
    symbols?: AnchorSymbolLike[];
    name?: string;
    timeoutMs?: number;
    commandOverride?: LspCommandSpecInput;
  } = {}): Promise<
    | { lsp_available: false; reason: string }
    | { lsp_available: true; server: string; hover?: string; definitions: NormalizedLocation[]; references: NormalizedLocation[]; incoming_calls: IncomingCallItem[] }
  > {
    const anchor = symbols[0];
    const prep = await this._acquireAnchorDocument(
      rootPath,
      anchor?.relPath,
      anchor?.language,
      { timeoutMs, commandOverride },
      'no_anchor_symbol'
    );
    if (!prep.ok) return { lsp_available: false, reason: prep.reason };

    const line0 = Math.max(0, Number(anchor?.startLine || 1) - 1);
    const char0 = _findSymbolColumn(prep.doc.text, anchor?.startLine, name || anchor?.name);
    const reqOpts = { timeoutMs };
    const [definitions, references, hover, incomingCalls] = await Promise.all([
      prep.client.definition(prep.doc.uri, line0, char0, reqOpts).catch((): NormalizedLocation[] => []),
      prep.client.references(prep.doc.uri, line0, char0, reqOpts).catch((): NormalizedLocation[] => []),
      prep.client.hover(prep.doc.uri, line0, char0, reqOpts).catch(() => ''),
      prep.client.callHierarchyIncoming(prep.doc.uri, line0, char0, reqOpts).catch((): IncomingCallItem[] => [])
    ]);

    return {
      lsp_available: true,
      server: path.basename(prep.spec.command),
      ...(hover ? { hover } : {}),
      definitions: definitions.slice(0, 10),
      references: references.slice(0, 25),
      incoming_calls: incomingCalls.slice(0, 15)
    };
  }

  async enrichImpact({
    rootPath,
    anchorSymbol,
    name,
    timeoutMs,
    commandOverride
  }: {
    rootPath?: string;
    anchorSymbol?: AnchorSymbolLike;
    name?: string;
    timeoutMs?: number;
    commandOverride?: LspCommandSpecInput;
  } = {}): Promise<
    | { lsp_available: false; reason: string }
    | { lsp_available: true; server: string; references: NormalizedLocation[]; incoming_calls: IncomingCallItem[] }
  > {
    const prep = await this._acquireAnchorDocument(
      rootPath,
      anchorSymbol?.relPath,
      anchorSymbol?.language,
      { timeoutMs, commandOverride },
      'no_anchor_symbol'
    );
    if (!prep.ok) return { lsp_available: false, reason: prep.reason };

    const line0 = Math.max(0, Number(anchorSymbol?.startLine || 1) - 1);
    const char0 = _findSymbolColumn(prep.doc.text, anchorSymbol?.startLine, name || anchorSymbol?.name);
    const reqOpts = { timeoutMs };
    const [references, incomingCalls] = await Promise.all([
      prep.client.references(prep.doc.uri, line0, char0, reqOpts).catch((): NormalizedLocation[] => []),
      prep.client.callHierarchyIncoming(prep.doc.uri, line0, char0, reqOpts).catch((): IncomingCallItem[] => [])
    ]);

    return {
      lsp_available: true,
      server: path.basename(prep.spec.command),
      references: references.slice(0, 30),
      incoming_calls: incomingCalls.slice(0, 20)
    };
  }

  async enrichRelated({
    rootPath,
    relPath,
    line = 1,
    character = 0,
    symbol,
    language,
    timeoutMs,
    commandOverride
  }: {
    rootPath?: string;
    relPath?: string;
    line?: number;
    character?: number;
    symbol?: string;
    language?: string | null;
    timeoutMs?: number;
    commandOverride?: LspCommandSpecInput;
  } = {}): Promise<
    | { lsp_available: false; reason: string }
    | { lsp_available: true; server: string; related: Array<{ relPath: string; reasons: string[]; lines: number[] }> }
  > {
    const lang = language || detectLanguageByPath(relPath);
    const prep = await this._acquireAnchorDocument(
      rootPath,
      relPath,
      lang,
      { timeoutMs, commandOverride },
      'no_anchor_file'
    );
    if (!prep.ok) return { lsp_available: false, reason: prep.reason };

    const line0 = Math.max(0, Number(line || 1) - 1);
    const char0 = symbol ? _findSymbolColumn(prep.doc.text, line, symbol) : Math.max(0, Number(character || 0));
    const reqOpts = { timeoutMs };
    const [definitions, references] = await Promise.all([
      prep.client.definition(prep.doc.uri, line0, char0, reqOpts).catch((): NormalizedLocation[] => []),
      prep.client.references(prep.doc.uri, line0, char0, reqOpts).catch((): NormalizedLocation[] => [])
    ]);

    const fileMap = new Map<string, { relPath: string; kinds: Set<string>; lines: number[] }>();
    const record = (loc: NormalizedLocation | null | undefined, kind: string): void => {
      if (!loc || !loc.relPath || loc.relPath === relPath) return;
      if (!fileMap.has(loc.relPath)) {
        fileMap.set(loc.relPath, { relPath: loc.relPath, kinds: new Set(), lines: [] });
      }
      const entry = fileMap.get(loc.relPath) as { relPath: string; kinds: Set<string>; lines: number[] };
      entry.kinds.add(kind);
      if (entry.lines.length < 5) entry.lines.push(loc.line);
    };
    definitions.forEach((d) => record(d, 'lsp_definition'));
    references.forEach((r) => record(r, 'lsp_reference'));

    return {
      lsp_available: true,
      server: path.basename(prep.spec.command),
      related: [...fileMap.values()].map((e) => ({
        relPath: e.relPath,
        reasons: [...e.kinds],
        lines: e.lines
      }))
    };
  }

  async enrichContext({
    rootPath,
    relPath,
    startLine = 1,
    character = 0,
    language,
    timeoutMs,
    commandOverride
  }: {
    rootPath?: string;
    relPath?: string;
    startLine?: number;
    character?: number;
    language?: string | null;
    timeoutMs?: number;
    commandOverride?: LspCommandSpecInput;
  } = {}): Promise<
    | { lsp_available: false; reason: string }
    | { lsp_available: true; server: string; hover?: string }
  > {
    if (!(startLine > 0)) {
      return { lsp_available: false, reason: 'no_context_span' };
    }
    const lang = language || detectLanguageByPath(relPath);
    const prep = await this._acquireAnchorDocument(
      rootPath,
      relPath,
      lang,
      { timeoutMs, commandOverride },
      'no_context_span'
    );
    if (!prep.ok) return { lsp_available: false, reason: prep.reason };

    const char0 = character > 0 ? character : _findSymbolColumn(prep.doc.text, startLine, '');
    const hover = await prep.client.hover(prep.doc.uri, Math.max(0, startLine - 1), char0, { timeoutMs }).catch(() => '');
    return {
      lsp_available: true,
      server: path.basename(prep.spec.command),
      ...(hover ? { hover } : {})
    };
  }

  getStatusSnapshot(): {
    enabled: boolean;
    max_clients: number;
    idle_ttl_ms: number;
    active_count: number;
    active_servers: Array<{ root: string; language: string; command: string; pid: number | null; alive: boolean; last_used_at: string }>;
    available_binaries: Record<string, string | null>;
  } {
    const enabled = _isLspFeatureEnabled();
    const detectedByLang: Record<string, string | null> = {};
    for (const lang of SUPPORTED_LANGUAGES) {
      const candidates = getLspCandidates(lang, '');
      const hit = candidates.find((c) => Boolean(_findExecutable(c.command)));
      detectedByLang[lang] = hit ? hit.command : null;
    }
    const active = [];
    for (const entry of this.pool.values()) {
      active.push({
        root: entry.rootPath,
        language: entry.language,
        command: path.basename(entry.command),
        pid: entry.client.pid,
        alive: entry.client.isAlive(),
        last_used_at: new Date(entry.lastUsedAt).toISOString()
      });
    }
    return {
      enabled,
      max_clients: this._effectiveMaxClients(),
      idle_ttl_ms: this._effectiveIdleTtlMs(),
      active_count: active.length,
      active_servers: active,
      available_binaries: detectedByLang
    };
  }

  forceKillAllSync(): void {
    for (const entry of this.pool.values()) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      entry.client.forceKillSync();
    }
    this.pool.clear();
  }

  async shutdownAll(): Promise<void> {
    const closing: Array<Promise<void>> = [];
    for (const entry of this.pool.values()) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      closing.push(entry.client.close().catch((err) => swallow(err, 'lsp_manager.shutdown_all')));
    }
    this.pool.clear();
    await Promise.all(closing);
  }
}

const defaultManager = new LspManager();

export {
  LspManager,
  defaultManager,
  _findExecutable
};
