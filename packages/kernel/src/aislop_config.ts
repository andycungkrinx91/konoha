/**
 * src/aislop_config.ts — Global per-harness aislop configuration storage & resolution.
 *
 * Stores and loads `config.yml` and `.aislopignore` inside each client harness's
 * global config directory (and global `~/.konoha/aislop/` fallback) so `aislop`
 * never writes `.aislop/` or `.aislopignore` into user project workspaces.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { YamlObject } from '@konoha/primitives';
import { ensureDir, fileExists } from './platform_utils.js';
import { loadPrimitives } from './primitives_bridge.js';
import { ensureBackupBeforeModify } from './config_backup_manager.js';

const { parseYaml } = loadPrimitives();

export type SupportedAislopClient =
  | 'antigravity'
  | 'cursor'
  | 'claudecode'
  | 'opencode'
  | 'commandcode'
  | 'codex'
  | 'pi'
  | 'omp'
  | 'konoha';

export interface ClientAislopPaths {
  client: SupportedAislopClient;
  dir: string;
  configPath: string;
  ignorePath: string;
}

export interface AislopNormalizedConfig {
  version: number;
  engines: Record<string, boolean>;
  quality: Record<string, unknown>;
  lint: Record<string, unknown>;
  security: Record<string, unknown>;
  imports: { provided: string[] };
  scoring: {
    weights: Record<string, number>;
    thresholds: { good: number; ok: number };
    smoothing: number;
    maxPerRule: number;
  };
  ci: { failBelow: number; format: 'json'; failOnMissingTools: boolean; baseline?: string };
  telemetry: { enabled: boolean };
  fix: { checks: string[]; checkTimeoutMs: number };
  rules: Record<string, 'error' | 'warning' | 'off'>;
  overrides: unknown[];
  exclude: string[];
  include: string[];
}

export interface ResolvedAislopConfig {
  client: SupportedAislopClient;
  source: 'explicit' | 'env' | 'client' | 'global' | 'default';
  configDir: string;
  configPath: string;
  ignorePath: string;
  ignorePatterns: string[];
  disabledRules: string[];
  config: AislopNormalizedConfig;
}

const CLIENT_AISLOP_REL_DIRS: Record<SupportedAislopClient, string[]> = {
  antigravity: ['.gemini', 'aislop'],
  cursor: ['.cursor', 'aislop'],
  claudecode: ['.claude', 'aislop'],
  opencode: ['.config', 'opencode', 'aislop'],
  commandcode: ['.commandcode', 'aislop'],
  codex: ['.codex', 'aislop'],
  pi: ['.pi', 'agent', 'aislop'],
  omp: ['.omp', 'agent', 'aislop'],
  konoha: ['.konoha', 'aislop']
};

const ALL_CLIENT_HARNESSES: SupportedAislopClient[] = [
  'antigravity',
  'cursor',
  'claudecode',
  'opencode',
  'commandcode',
  'codex',
  'pi',
  'omp'
];

export const DEFAULT_GLOBAL_AISLOP_EXCLUDES = [
  '.cursor', '.gemini', '.agents', '.commandcode', '.claude', '.omp', '.pi',
  '.opencode', '.codex', '.vscode', '.github', '.aislop', 'node_modules/**',
  '.git', 'dist', 'build', 'coverage', '.svelte-kit', '.next', '.turbo', '.output', '.cache'
];

export const DEFAULT_GLOBAL_AISLOP_IGNORE_PATTERNS = [
  'node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.svelte-kit',
  '.turbo', '.output', '.cache', '.aislop', '.cursor', '.claude', '.gemini',
  '.codex', '.commandcode', '.opencode', '.pi', '.omp', '.agents', '*.min.js', '*.min.css'
];

const DEFAULT_WEIGHTS: Record<string, number> = {
  format: 0.3,
  lint: 0.6,
  'code-quality': 0.8,
  'ai-slop': 1,
  architecture: 1,
  security: 1.5
};

function _resolveHome(home?: string | null): string {
  return home || process.env.HOME || process.env.USERPROFILE || os.homedir();
}

export function normalizeAislopClient(client?: string | null): SupportedAislopClient {
  const raw = String(client || '').toLowerCase().trim();
  if (!raw || raw === 'unattributed' || raw === 'konoha' || raw === 'global') return 'konoha';
  if (raw.includes('antigravity') || raw.includes('agy') || raw.includes('gemini')) return 'antigravity';
  if (raw.includes('cursor')) return 'cursor';
  if (raw.includes('claude')) return 'claudecode';
  if (raw.includes('opencode')) return 'opencode';
  if (raw.includes('commandcode') || raw.includes('command-code')) return 'commandcode';
  if (raw.includes('codex') || raw.includes('openai')) return 'codex';
  if (raw === 'omp' || raw.includes('oh-my-pi')) return 'omp';
  if (raw === 'pi' || raw.includes('pi.dev') || raw.endsWith('-pi') || raw.startsWith('pi-')) return 'pi';
  return 'konoha';
}

export function getClientAislopPaths(
  client?: string | null,
  options: { home?: string | null; konohaHome?: string | null } = {}
): ClientAislopPaths {
  const norm = normalizeAislopClient(client);
  const home = _resolveHome(options.home);
  const dir = norm === 'konoha' && options.konohaHome
    ? path.join(options.konohaHome, 'aislop')
    : path.join(home, ...CLIENT_AISLOP_REL_DIRS[norm]);
  return {
    client: norm,
    dir,
    configPath: path.join(dir, 'config.yml'),
    ignorePath: path.join(dir, '.aislopignore')
  };
}

export function buildClientAislopEnv(
  client?: string | null,
  options: { home?: string | null; konohaHome?: string | null } = {}
): Record<string, string> {
  const paths = getClientAislopPaths(client, options);
  return {
    AISLOP_NO_HISTORY: '1',
    AISLOP_NO_TELEMETRY: '1',
    AISLOP_NO_UPDATE_NOTIFIER: '1',
    AISLOP_CONFIG_DIR: paths.dir,
    AISLOP_CONFIG_PATH: paths.configPath,
    AISLOP_IGNORE_PATH: paths.ignorePath
  };
}

export function buildDefaultAislopConfigYaml(): string {
  const excludes = DEFAULT_GLOBAL_AISLOP_EXCLUDES.map((item) => `  - "${item}"`).join('\n');
  return [
    'version: 1',
    'ci:',
    '  failBelow: 100',
    '  format: json',
    '  failOnMissingTools: false',
    'engines:',
    '  format: true',
    '  lint: true',
    '  code-quality: true',
    '  ai-slop: true',
    '  architecture: false',
    '  security: true',
    'quality:',
    '  maxFunctionLoc: 80',
    '  maxFileLoc: 450',
    '  maxNesting: 3',
    '  maxParams: 4',
    '  knip: auto',
    'lint:',
    '  typecheck: false',
    '  expoDoctor: false',
    'security:',
    '  audit: true',
    '  auditTimeout: 25000',
    'telemetry:',
    '  enabled: false',
    'exclude:',
    excludes,
    ''
  ].join('\n');
}

export function buildDefaultAislopIgnoreContent(): string {
  return [
    '# Global aislop ignore rules (stored in client harness config directory)',
    ...DEFAULT_GLOBAL_AISLOP_IGNORE_PATTERNS,
    ''
  ].join('\n');
}

function _asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function _stringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function _num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function _bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function _normalizeRules(raw: Record<string, unknown>): Record<string, 'error' | 'warning' | 'off'> {
  const out: Record<string, 'error' | 'warning' | 'off'> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val === 'error' || val === 'warning' || val === 'off') out[key] = val;
  }
  return out;
}

export function normalizeAislopConfigObject(rawInput: unknown, extraExcludes: string[] = []): AislopNormalizedConfig {
  const raw = _asRecord(rawInput);
  const rawEngines = _asRecord(raw.engines);
  const rawQuality = _asRecord(raw.quality);
  const rawLint = _asRecord(raw.lint);
  const rawCsharp = _asRecord(rawLint.csharp);
  const rawCpp = _asRecord(rawLint.cpp);
  const rawSecurity = _asRecord(raw.security);
  const rawImports = _asRecord(raw.imports);
  const rawScoring = _asRecord(raw.scoring);
  const rawThresholds = _asRecord(rawScoring.thresholds);
  const rawCi = _asRecord(raw.ci);
  const rawTelemetry = _asRecord(raw.telemetry);
  const rawFix = _asRecord(raw.fix);
  const rawRules = _asRecord(raw.rules);
  const rawWeights = _asRecord(rawScoring.weights);

  const weights: Record<string, number> = { ...DEFAULT_WEIGHTS };
  for (const [k, v] of Object.entries(rawWeights)) {
    if (typeof v === 'number' && Number.isFinite(v)) weights[k] = v;
  }

  const baseExclude = _stringArray(raw.exclude, DEFAULT_GLOBAL_AISLOP_EXCLUDES);
  const exclude = [...new Set([...baseExclude, ...extraExcludes])];
  const knipVal = rawQuality.knip;
  const knip = knipVal === 'always' || knipVal === 'off' ? knipVal : 'auto';
  const baseline = typeof rawCi.baseline === 'string' && rawCi.baseline.trim() ? rawCi.baseline : undefined;

  return {
    version: _num(raw.version, 1),
    engines: {
      format: _bool(rawEngines.format, true),
      lint: _bool(rawEngines.lint, true),
      'code-quality': _bool(rawEngines['code-quality'], true),
      'ai-slop': _bool(rawEngines['ai-slop'], true),
      architecture: _bool(rawEngines.architecture, false),
      security: _bool(rawEngines.security, true)
    },
    quality: {
      maxFunctionLoc: _num(rawQuality.maxFunctionLoc, 80),
      maxFileLoc: _num(rawQuality.maxFileLoc, 450),
      maxNesting: _num(rawQuality.maxNesting, 3),
      maxParams: _num(rawQuality.maxParams, 4),
      knip
    },
    lint: {
      typecheck: _bool(rawLint.typecheck, false),
      expoDoctor: _bool(rawLint.expoDoctor, false),
      csharp: {
        projectEvaluation: _bool(rawCsharp.projectEvaluation, false),
        jb: _bool(rawCsharp.jb, true),
        roslynator: _bool(rawCsharp.roslynator, true),
        jbSeverityFloor: typeof rawCsharp.jbSeverityFloor === 'string' ? rawCsharp.jbSeverityFloor : 'WARNING',
        jbExcludeTypes: _stringArray(rawCsharp.jbExcludeTypes, ['InconsistentNaming'])
      },
      cpp: {
        cppcheck: _bool(rawCpp.cppcheck, true),
        clangTidy: _bool(rawCpp.clangTidy, true),
        cppcheckEnable: typeof rawCpp.cppcheckEnable === 'string' ? rawCpp.cppcheckEnable : 'warning,performance,portability',
        jb: _bool(rawCpp.jb, false),
        jbSeverityFloor: typeof rawCpp.jbSeverityFloor === 'string' ? rawCpp.jbSeverityFloor : 'WARNING',
        jbExcludeTypes: _stringArray(rawCpp.jbExcludeTypes, [])
      }
    },
    security: {
      audit: _bool(rawSecurity.audit, true),
      auditTimeout: _num(rawSecurity.auditTimeout, 25000)
    },
    imports: { provided: _stringArray(rawImports.provided, []) },
    scoring: {
      weights,
      thresholds: {
        good: _num(rawThresholds.good, 75),
        ok: _num(rawThresholds.ok, 50)
      },
      smoothing: _num(rawScoring.smoothing, 5),
      maxPerRule: _num(rawScoring.maxPerRule, 40)
    },
    ci: {
      failBelow: _num(rawCi.failBelow, 100),
      format: 'json',
      failOnMissingTools: _bool(rawCi.failOnMissingTools, false),
      ...(baseline ? { baseline } : {})
    },
    telemetry: { enabled: _bool(rawTelemetry.enabled, false) },
    fix: {
      checks: _stringArray(rawFix.checks, []),
      checkTimeoutMs: _num(rawFix.checkTimeoutMs, 120000)
    },
    rules: _normalizeRules(rawRules),
    overrides: Array.isArray(raw.overrides) ? raw.overrides : [],
    exclude,
    include: _stringArray(raw.include, [])
  };
}

export function readIgnorePatternsFile(ignorePath: string): string[] {
  if (!ignorePath || !fileExists(ignorePath)) return [];
  try {
    return fs
      .readFileSync(ignorePath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
  } catch {
    return [];
  }
}

function _loadBackupManager(): { ensureBackupBeforeModify: (file: string, opts: Record<string, unknown>) => unknown } {
  return { ensureBackupBeforeModify };
}

export function ensureClientAislopConfig(
  client: string,
  options: { home?: string | null; konohaHome?: string | null; force?: boolean; silent?: boolean } = {}
): { ok: boolean; client: SupportedAislopClient; configPath: string; ignorePath: string; written: string[] } {
  const paths = getClientAislopPaths(client, options);
  ensureDir(paths.dir);
  const written: string[] = [];
  const targets: Array<{ file: string; content: string }> = [
    { file: paths.configPath, content: buildDefaultAislopConfigYaml() },
    { file: paths.ignorePath, content: buildDefaultAislopIgnoreContent() }
  ];

  for (const target of targets) {
    if (!options.force && fileExists(target.file)) continue;
    if (fileExists(target.file)) {
      const backupMgr = _loadBackupManager();
      if (backupMgr && typeof backupMgr.ensureBackupBeforeModify === 'function') {
        backupMgr.ensureBackupBeforeModify(target.file, { client: paths.client, scope: 'global', ...options });
      }
    }
    fs.writeFileSync(target.file, target.content, 'utf8');
    written.push(target.file);
  }
  return { ok: true, client: paths.client, configPath: paths.configPath, ignorePath: paths.ignorePath, written };
}

function _pushCandidate(candidates: Array<{ client: SupportedAislopClient; source: 'explicit' | 'env' | 'client' | 'global'; configPath: string; ignorePath: string }>, client: SupportedAislopClient, source: 'explicit' | 'env' | 'client' | 'global', configPath: string, ignorePath: string): void {
  if (!configPath) return;
  const resolved = path.resolve(configPath);
  if (!candidates.some((c) => path.resolve(c.configPath) === resolved)) {
    candidates.push({ client, source, configPath: resolved, ignorePath });
  }
}

function _buildCandidateList(options: { client?: string | null; home?: string | null; konohaHome?: string | null; configPath?: string | null; ignorePath?: string | null }) {
  const home = _resolveHome(options.home);
  const candidates: Array<{ client: SupportedAislopClient; source: 'explicit' | 'env' | 'client' | 'global'; configPath: string; ignorePath: string }> = [];

  if (options.configPath) {
    const dir = path.dirname(options.configPath);
    _pushCandidate(candidates, normalizeAislopClient(options.client), 'explicit', options.configPath, options.ignorePath || path.join(dir, '.aislopignore'));
  }

  const envConfig = process.env.AISLOP_CONFIG_PATH || (process.env.AISLOP_CONFIG_DIR ? path.join(process.env.AISLOP_CONFIG_DIR, 'config.yml') : '');
  if (envConfig) {
    const envDir = process.env.AISLOP_CONFIG_DIR || path.dirname(envConfig);
    _pushCandidate(candidates, normalizeAislopClient(options.client), 'env', envConfig, options.ignorePath || process.env.AISLOP_IGNORE_PATH || path.join(envDir, '.aislopignore'));
  }

  const activeClient = normalizeAislopClient(options.client);
  if (activeClient !== 'konoha') {
    const p = getClientAislopPaths(activeClient, options);
    _pushCandidate(candidates, activeClient, 'client', p.configPath, options.ignorePath || p.ignorePath);
  }

  const konohaPaths = getClientAislopPaths('konoha', options);
  _pushCandidate(candidates, 'konoha', 'global', konohaPaths.configPath, options.ignorePath || konohaPaths.ignorePath);

  if (activeClient === 'konoha') {
    for (const c of ALL_CLIENT_HARNESSES) {
      const p = getClientAislopPaths(c, options);
      _pushCandidate(candidates, c, 'client', p.configPath, options.ignorePath || p.ignorePath);
    }
  }

  const homeAislopDir = path.join(home, '.aislop');
  _pushCandidate(candidates, 'konoha', 'global', path.join(homeAislopDir, 'config.yml'), options.ignorePath || path.join(homeAislopDir, '.aislopignore'));
  return candidates;
}

function _mergeProjectOverlay(base: ResolvedAislopConfig, projectPath: string): ResolvedAislopConfig {
  const projConfigPath = path.join(projectPath, '.aislop', 'config.yml');
  const projIgnorePath = path.join(projectPath, '.aislopignore');
  const hasProjCfg = fileExists(projConfigPath);
  const projIgnorePatterns = readIgnorePatternsFile(projIgnorePath);
  if (!hasProjCfg && projIgnorePatterns.length === 0) return base;

  let projParsed: YamlObject = {};
  if (hasProjCfg) {
    try {
      const obj = parseYaml(fs.readFileSync(projConfigPath, 'utf8'));
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) projParsed = obj as YamlObject;
    } catch {
      return base;
    }
  }
  const projNorm = normalizeAislopConfigObject(projParsed, projIgnorePatterns);
  const rawProj = _asRecord(projParsed);
  const mergedConfig: AislopNormalizedConfig = {
    ...base.config,
    ...(hasProjCfg ? {
      engines: rawProj.engines ? { ...base.config.engines, ..._normalizeBoolMap(rawProj.engines, base.config.engines) } : base.config.engines,
      quality: rawProj.quality ? { ...base.config.quality, ..._asRecord(rawProj.quality) } : base.config.quality,
      lint: rawProj.lint ? { ...base.config.lint, ..._asRecord(rawProj.lint) } : base.config.lint,
      security: rawProj.security ? { ...base.config.security, ..._asRecord(rawProj.security) } : base.config.security,
      ci: rawProj.ci ? { ...base.config.ci, ...projNorm.ci } : base.config.ci,
      rules: rawProj.rules ? { ...base.config.rules, ...projNorm.rules } : base.config.rules,
      overrides: Array.isArray(rawProj.overrides) ? projNorm.overrides : base.config.overrides,
      include: Array.isArray(rawProj.include) ? projNorm.include : base.config.include
    } : {}),
    imports: { provided: [...new Set([...base.config.imports.provided, ...(hasProjCfg ? projNorm.imports.provided : [])])] },
    exclude: [...new Set([...base.config.exclude, ...(hasProjCfg ? projNorm.exclude : projIgnorePatterns)])]
  };
  const disabledRules = Object.entries(mergedConfig.rules).filter(([, sev]) => sev === 'off').map(([id]) => id);
  return {
    ...base,
    configPath: hasProjCfg ? path.resolve(projConfigPath) : base.configPath,
    ignorePath: fileExists(projIgnorePath) ? path.resolve(projIgnorePath) : base.ignorePath,
    ignorePatterns: [...new Set([...base.ignorePatterns, ...projIgnorePatterns])],
    disabledRules: [...new Set([...base.disabledRules, ...disabledRules])],
    config: mergedConfig
  };
}

function _normalizeBoolMap(input: unknown, fallback: Record<string, boolean>): Record<string, boolean> {
  const rec = _asRecord(input);
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(fallback)) out[k] = _bool(rec[k], v);
  return out;
}

export function resolveClientAislopConfig(
  options: { client?: string | null; home?: string | null; konohaHome?: string | null; configPath?: string | null; ignorePath?: string | null; projectPath?: string | null } = {}
): ResolvedAislopConfig {
  const applyProject = (resolved: ResolvedAislopConfig): ResolvedAislopConfig =>
    !options.configPath && options.projectPath ? _mergeProjectOverlay(resolved, options.projectPath) : resolved;
  const candidates = _buildCandidateList(options);
  for (const cand of candidates) {
    if (!fileExists(cand.configPath)) continue;
    let parsed: YamlObject = {};
    try {
      const obj = parseYaml(fs.readFileSync(cand.configPath, 'utf8'));
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj as YamlObject;
    } catch {
      continue;
    }
    const ignorePatterns = readIgnorePatternsFile(cand.ignorePath);
    const config = normalizeAislopConfigObject(parsed, ignorePatterns);
    const disabledRules = Object.entries(config.rules)
      .filter(([, sev]) => sev === 'off')
      .map(([ruleId]) => ruleId);

    return applyProject({
      client: cand.client,
      source: cand.source,
      configDir: path.dirname(cand.configPath),
      configPath: cand.configPath,
      ignorePath: cand.ignorePath,
      ignorePatterns,
      disabledRules,
      config
    });
  }

  const fallback = getClientAislopPaths(options.client || 'konoha', options);
  const config = normalizeAislopConfigObject({}, DEFAULT_GLOBAL_AISLOP_IGNORE_PATTERNS);
  return applyProject({
    client: fallback.client,
    source: 'default',
    configDir: fallback.dir,
    configPath: fallback.configPath,
    ignorePath: fallback.ignorePath,
    ignorePatterns: [...DEFAULT_GLOBAL_AISLOP_IGNORE_PATTERNS],
    disabledRules: [],
    config
  });
}
