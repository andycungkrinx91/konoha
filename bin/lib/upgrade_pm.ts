const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  swallow
} = require('@konoha/kernel');

function withOnnxInstallSkipEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    ONNXRUNTIME_NODE_INSTALL: 'skip',
    npm_config_onnxruntime_node_install: 'skip',
    ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip',
    npm_config_onnxruntime_node_install_cuda: 'skip'
  };
}

const { getConfigValue } = require('./config_defaults');
const { FIXED_INSTALLER_TIMEOUT_MS } = require('@konoha/primitives');
const { buildWinCmdInvocation } = require('./runtime_shims');
const { resolveCompatibleNodeEnv } = require('../../src/deploy_utils');
import {
  UNSAFE_PATH_CHARS_RE,
  isAbsoluteCrossPlatformPath,
  parsePmMajorVersion,
  parseYarnGlobalDirOutput,
  resolveYarnCacheCleanArgs,
  cleanYarnCache,
  collectPlatformGlobalRootHints,
  classifyPmFromPath,
  detectOwningPackageManager,
  pickGlobalPackageCandidate
} from './upgrade_pm_roots.js';
import type { PmName } from './upgrade_pm_roots.js';

export type { PmName };
export {
  parseYarnGlobalDirOutput,
  resolveYarnCacheCleanArgs,
  cleanYarnCache,
  collectPlatformGlobalRootHints,
  classifyPmFromPath,
  detectOwningPackageManager,
  pickGlobalPackageCandidate
};

/** One package-manager fallback candidate. */
export interface PmCandidate {
  name?: string;
  cmd: string;
  args: string[];
  [key: string]: unknown;
}

export interface InstallAttempt {
  success: boolean;
  error?: string;
  rawOutput?: string;
  permissionDenied?: boolean;
  timedOut?: boolean;
}

export interface InstallRetryVariant {
  labelSuffix: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

const EALLOWSCRIPTS_RE = /\bEALLOWSCRIPTS\b|allow-scripts|install-scripts/i;
const INVALID_CACHE_CFG_RE = /invalid config\s+cache=|cache=false/i;
const PNPM_BIN_DIR_PATH_RE = /ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH|ERR_PNPM_NO_GLOBAL_BIN_DIR|configured global bin directory\s+"[^"]+"\s+is not in\s+PATH/i;
const PNPM_MATURE_AGE_RE = /ERR_PNPM_NO_MATURE_MATCHING_VERSION|minimumReleaseAge/i;
const PNPM_BUILD_APPROVAL_RE = /Packages awaiting approval|pnpm approve|ERR_PNPM_.*APPROVAL/i;
const NETWORK_TIMEOUT_RE = /TimeoutError|aborted due to timeout|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ERR_PNPM_FETCH_|error \(23\)/i;
export const PNPM_MANDATORY_ALLOW_BUILDS = ['onnxruntime-node', 'protobufjs'] as const;
const pnpmAllowBuildSupportCache = new Map<string, boolean>();

export const PM_FETCH_TIMEOUT_MS = FIXED_INSTALLER_TIMEOUT_MS;
export const PM_FETCH_RETRIES = 5;
export const PM_FETCH_RETRY_MIN_MS = 10000;
export const PM_FETCH_RETRY_MAX_MS = 120000;
export const PM_NETWORK_CONCURRENCY = 1;

/**
 * Build cross-OS package-manager install arguments tuned for large tarballs
 * (`konoha-mcp` + `onnxruntime-node` > 240 MB combined) so concurrent downloads
 * do not hit default 30s-60s fetch timeouts on Windows, macOS, or Linux.
 */
/**
 * Detect whether `pnpm` is v10+ and supports `--allow-build` so mandatory
 * native packages (`onnxruntime-node`, `protobufjs`) build non-interactively
 * without stalling or being skipped under `CI=true`.
 */
function probePnpmMajorFromResult(res: { status?: number | null; stdout?: unknown } | null): number | null {
  if (!res || res.status !== 0) return null;
  return parsePmMajorVersion(res.stdout);
}

function probePnpmFromPnpmHome(
  pnpmHome: string,
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv,
  probeCwd?: string
): number | null {
  const candidates = [
    path.win32.join(pnpmHome, 'bin', 'pnpm.cmd'),
    path.win32.join(pnpmHome, 'bin', 'pnpm.exe'),
    path.win32.join(pnpmHome, 'pnpm.cmd'),
    path.win32.join(pnpmHome, 'pnpm.exe'),
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const res = /\.cmd$/i.test(candidate)
      ? spawnPmSync(candidate, ['--version'], isWin, { cwd: probeCwd, env: spawnEnv, timeout: 30000 })
      : spawnSync(candidate, ['--version'], {
          encoding: 'utf8',
          timeout: 30000,
          windowsHide: true,
          cwd: probeCwd,
          env: spawnEnv,
        });
    const major = probePnpmMajorFromResult(res);
    if (major !== null) return major;
  }
  return null;
}

function probePnpmVersionWindowsFallback(
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv,
  cwd?: string
): number | null {
  const probeCwd = resolveNeutralPmCwd() || cwd;
  for (const cmd of ['pnpm.cmd', 'pnpm']) {
    const major = probePnpmMajorFromResult(
      spawnPmSync(cmd, ['--version'], isWin, { cwd: probeCwd, env: spawnEnv, timeout: 30000 })
    );
    if (major !== null) return major;
  }

  if (spawnEnv.PNPM_HOME) {
    const homeMajor = probePnpmFromPnpmHome(spawnEnv.PNPM_HOME, isWin, spawnEnv, probeCwd);
    if (homeMajor !== null) return homeMajor;
  }

  const exeMajor = probePnpmMajorFromResult(
    spawnSync('pnpm.exe', ['--version'], {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
      cwd: probeCwd,
      env: spawnEnv,
    })
  );
  if (exeMajor !== null) return exeMajor;

  const npmExec = spawnEnv.npm_execpath;
  if (npmExec && path.isAbsolute(npmExec) && /pnpm\.(?:c?js)$/i.test(npmExec)) {
    return probePnpmMajorFromResult(
      spawnSync(process.execPath, [npmExec, '--version'], {
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
        cwd: probeCwd,
        env: spawnEnv,
      })
    );
  }
  return null;
}

export function supportsPnpmAllowBuild(
  pnpmCmd: string,
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv,
  cwd?: string
): boolean {
  const key = `${pnpmCmd}::${isWin ? 'win' : 'posix'}`;
  const cached = pnpmAllowBuildSupportCache.get(key);
  if (cached !== undefined) return cached;

  let supported = false;
  try {
    const probeCwd = resolveNeutralPmCwd() || cwd;
    const res = spawnPmSync(pnpmCmd, ['--version'], isWin, { cwd: probeCwd, env: spawnEnv, timeout: 30000 });
    let major = probePnpmMajorFromResult(res);
    if (major === null && isWin && pnpmCmd === 'pnpm') {
      major = probePnpmVersionWindowsFallback(isWin, spawnEnv, probeCwd);
    }
    supported = major !== null && major >= 10;
  } catch (err) {
    swallow(err, 'upgrade_pm:supports_allow_build');
  }
  pnpmAllowBuildSupportCache.set(key, supported);
  return supported;
}

export function appendPnpmAllowBuildFlag(
  args: string[],
  pnpmCmd: string,
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv,
  cwd?: string
): string[] {
  if (args.some((a) => a.startsWith('--allow-build')) || !supportsPnpmAllowBuild(pnpmCmd, isWin, spawnEnv, cwd)) {
    return args;
  }
  const flag = `--allow-build=${PNPM_MANDATORY_ALLOW_BUILDS.join(',')}`;
  const next = [...args];
  if (next.length > 0 && !next[next.length - 1].startsWith('-')) {
    next.splice(next.length - 1, 0, flag);
  } else {
    next.push(flag);
  }
  return next;
}

export function buildResilientPmInstallArgs(pm: PmName, pkgTarget: string): string[] {
  if (pm === 'pnpm') {
    return [
      'add', '--global', '--force',
      `--fetch-timeout=${PM_FETCH_TIMEOUT_MS}`,
      `--network-concurrency=${PM_NETWORK_CONCURRENCY}`,
      `--fetch-retries=${PM_FETCH_RETRIES}`,
      `--fetch-retry-mintimeout=${PM_FETCH_RETRY_MIN_MS}`,
      `--fetch-retry-maxtimeout=${PM_FETCH_RETRY_MAX_MS}`,
      pkgTarget
    ];
  }
  if (pm === 'yarn') {
    return [
      'global', 'add', pkgTarget, '--force',
      '--network-timeout', String(PM_FETCH_TIMEOUT_MS),
      '--network-concurrency', String(PM_NETWORK_CONCURRENCY)
    ];
  }
  return [
    'install', '--global', '--force', '--prefer-online', '--no-cache',
    `--fetch-timeout=${PM_FETCH_TIMEOUT_MS}`,
    `--fetch-retries=${PM_FETCH_RETRIES}`,
    `--fetch-retry-mintimeout=${PM_FETCH_RETRY_MIN_MS}`,
    `--fetch-retry-maxtimeout=${PM_FETCH_RETRY_MAX_MS}`,
    `--maxsockets=${PM_NETWORK_CONCURRENCY}`,
    pkgTarget
  ];
}

export function probeYarnGlobalModulesDir(
  yarnCmd: string,
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv,
  cwd?: string
): string | null {
  const verRes = spawnPmSync(yarnCmd, ['--version'], isWin, { cwd, env: spawnEnv, timeout: 30000 });
  if (verRes.status !== 0) return null;
  const major = parsePmMajorVersion(verRes.stdout);
  if (major === null || major >= 2) return null;
  const dirRes = spawnPmSync(yarnCmd, ['global', 'dir'], isWin, { cwd, env: spawnEnv, timeout: 30000 });
  if (dirRes.status !== 0) return null;
  return parseYarnGlobalDirOutput(dirRes.stdout, isWin);
}

export function probePmGlobalRoot(
  baseCmd: PmName,
  isWin: boolean,
  baseEnv: NodeJS.ProcessEnv,
  neutralCwd: string | undefined
): string[] {
  const resolved = resolvePmCommand(baseCmd, isWin, baseEnv, neutralCwd);
  if (baseCmd === 'yarn') {
    if (!resolved) return [];
    try {
      const yarnRoot = probeYarnGlobalModulesDir(resolved, isWin, baseEnv, neutralCwd);
      return yarnRoot ? [yarnRoot] : [];
    } catch (err) {
      swallow(err, 'upgrade_pm:probe_yarn_global_root');
      return [];
    }
  }
  const resolvedCmd = resolved || baseCmd;
  try {
    const res = spawnPmSync(resolvedCmd, ['root', '-g'], isWin, { cwd: neutralCwd, env: baseEnv, timeout: 30000 });
    const found: string[] = [];
    if (res.stdout) found.push(String(res.stdout));
    if (res.status !== 0 && baseCmd === 'pnpm') {
      const parsedBinDir = parsePnpmGlobalBinDirFromError(`${res.stderr ?? ''}\n${res.stdout ?? ''}`);
      if (parsedBinDir) {
        const retryRes = spawnPmSync(resolvedCmd, ['root', '-g'], isWin, { cwd: neutralCwd, env: buildPmSpawnEnv(baseEnv, parsedBinDir), timeout: 30000 });
        if (retryRes.stdout) found.push(String(retryRes.stdout));
      }
    }
    return found;
  } catch (err) {
    swallow(err, 'upgrade_pm:probe_global_root');
    return [];
  }
}

/**
 * Use a neutral directory for global PM probes and installs so local project
 * `.npmrc`, `pnpm-workspace.yaml`, or `package.json#packageManager` fields
 * never hijack `konoha upgrade`.
 */
export function resolveNeutralPmCwd(): string | undefined {
  try {
    const tmp = os.tmpdir();
    if (tmp && fs.existsSync(tmp)) return tmp;
    const home = os.homedir();
    if (home && fs.existsSync(home)) return home;
  } catch (err) {
    swallow(err, 'upgrade_pm:resolve_neutral_cwd');
  }
  return undefined;
}

/**
 * Build a child environment for global package-manager commands: preserve caller
 * PATH while ensuring Node >= 24 (`process.execPath` dir) is reachable, strip
 * parent lifecycle/prefix variables, and allow confirmed upgrades to install
 * newly published releases even when cooldown configs are active.
 */
export function buildPmSpawnEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraPathDir?: string | null
): NodeJS.ProcessEnv {
  const { env: compatibleEnv } = resolveCompatibleNodeEnv(baseEnv, { preserveCallerPathOrder: true }) as {
    env: NodeJS.ProcessEnv;
  };
  const env: NodeJS.ProcessEnv = { ...compatibleEnv };
  delete env.INIT_CWD;
  delete env.npm_config_local_prefix;
  delete env.npm_lifecycle_event;
  delete env.npm_lifecycle_script;
  delete env.npm_package_json;

  env.CI = env.CI || 'true';
  env.COREPACK_ENABLE_DOWNLOAD_PROMPT = '0';
  env.npm_config_min_release_age = '0';
  env.npm_config_minimum_release_age = '0';
  env.npm_config_fetch_timeout = String(PM_FETCH_TIMEOUT_MS);
  env.npm_config_fetch_retries = String(PM_FETCH_RETRIES);
  env.npm_config_fetch_retry_mintimeout = String(PM_FETCH_RETRY_MIN_MS);
  env.npm_config_fetch_retry_maxtimeout = String(PM_FETCH_RETRY_MAX_MS);
  env.npm_config_maxsockets = String(PM_NETWORK_CONCURRENCY);
  env.npm_config_network_concurrency = String(PM_NETWORK_CONCURRENCY);

  Object.assign(env, withOnnxInstallSkipEnv(env));

  if (extraPathDir && extraPathDir.trim()) {
    const cleanDir = extraPathDir.trim();
    if (!UNSAFE_PATH_CHARS_RE.test(cleanDir) && isAbsoluteCrossPlatformPath(cleanDir)) {
      const parts = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
      const normalize = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
      const endsWithBin = /[\\/]bin$/i.test(cleanDir);
      const candidatePathDirs = endsWithBin ? [cleanDir] : [cleanDir, path.join(cleanDir, 'bin')];
      for (const dirEntry of candidatePathDirs.reverse()) {
        if (!parts.some((p) => normalize(p) === normalize(dirEntry))) {
          parts.unshift(dirEntry);
        }
      }
      env.PATH = parts.join(path.delimiter);
      if (process.platform === 'win32' || Object.prototype.hasOwnProperty.call(env, 'Path')) {
        env.Path = env.PATH;
      }
      env.PNPM_HOME = endsWithBin ? path.dirname(cleanDir) : cleanDir;
    }
  }
  return env;
}

export function normalizeWinSpawnEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const pathKeys = Object.keys(env).filter((k) => k.toLowerCase() === 'path');
  if (pathKeys.length === 0) return env;
  const value = env.PATH || env.Path || env[pathKeys[0]];
  for (const k of pathKeys) delete env[k];
  if (value !== undefined) env.Path = value;
  return env;
}

export function collectPmCommandCandidates(
  baseName: PmName,
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv
): string[] {
  if (!isWin) return [baseName];
  const pathValue = String(spawnEnv.PATH || spawnEnv.Path || '');
  const dirs = pathValue.split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    const key = candidate.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(candidate);
    }
  };
  for (const ext of ['.cmd', '.exe']) {
    for (const dir of dirs) {
      const fullPath = path.join(dir, `${baseName}${ext}`);
      if (fs.existsSync(fullPath)) add(fullPath);
    }
  }
  add(`${baseName}.cmd`);
  add(baseName);
  return candidates;
}

export function spawnPmSync(
  cmd: string,
  args: string[],
  isWin: boolean,
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    stdio?: unknown;
  } = {}
) {
  const spawnOpts = {
    encoding: 'utf8' as const,
    timeout: options.timeout ?? 30000,
    windowsHide: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.env ? { env: isWin ? normalizeWinSpawnEnv(options.env) : options.env } : {}),
    ...(options.stdio ? { stdio: options.stdio } : {})
  };
  if (isWin) {
    return spawnSync(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', buildWinCmdInvocation(cmd, args)],
      { ...spawnOpts, windowsVerbatimArguments: true }
    );
  }
  return spawnSync(cmd, args, spawnOpts);
}

/**
 * Probe a package-manager executable. On Windows, resolve concrete `.cmd`/`.exe`
 * paths from PATH first so `cmd.exe /d /s /c` does not have to search PATH for a
 * bare quoted filename, and fall back to `<pm>.cmd` then `<pm>` (standalone pnpm).
 */
export function resolvePmCommand(
  baseName: PmName,
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv,
  cwd?: string
): string | null {
  const candidates = collectPmCommandCandidates(baseName, isWin, spawnEnv);
  for (const candidate of candidates) {
    try {
      const res = spawnPmSync(candidate, ['--version'], isWin, { cwd, env: spawnEnv, timeout: 30000 });
      if (res.status === 0) return candidate;
    } catch (err) { swallow(err, 'upgrade_pm:probe_pm'); }
  }
  return null;
}

export function parsePnpmGlobalBinDirFromError(rawOutput: string): string | null {
  if (!rawOutput) return null;
  // pnpm wraps long paths inside box-drawing continuations (`\n  │ ...`)
  const collapsed = rawOutput.replace(/\r?\n\s*[│|]\s*/g, '');
  const match = collapsed.match(/configured global bin directory\s+"([^"]+)"/i);
  const rawMatch = match?.[1] || collapsed.match(/configured global bin directory\s+'([^']+)'/i)?.[1] || '';
  let cleaned = rawMatch.trim();
  if (/^[A-Za-z]:\\\\/.test(cleaned)) {
    cleaned = cleaned.replace(/\\\\+/g, '\\');
  }
  if (!cleaned || UNSAFE_PATH_CHARS_RE.test(cleaned) || !isAbsoluteCrossPlatformPath(cleaned)) return null;
  return cleaned;
}

export function resolvePnpmBinDir(
  pnpmCmd: string,
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv,
  cwd?: string,
  rawErrorOutput = ''
): string | null {
  const fromError = parsePnpmGlobalBinDirFromError(rawErrorOutput);
  if (fromError) return fromError;

  try {
    const res = spawnPmSync(pnpmCmd, ['bin', '-g'], isWin, { cwd, env: spawnEnv, timeout: 30000 });
    if (res.status === 0) {
      const out = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop()?.trim();
      if (out && !UNSAFE_PATH_CHARS_RE.test(out) && isAbsoluteCrossPlatformPath(out)) return out;
    }
    const errText = `${res.stderr ?? ''}\n${res.stdout ?? ''}`;
    const parsed = parsePnpmGlobalBinDirFromError(errText);
    if (parsed) return parsed;
  } catch (err) { swallow(err, 'upgrade_pm:resolve_pnpm_bin'); }

  const envHome = (spawnEnv.PNPM_HOME || process.env.PNPM_HOME || '').trim();
  if (envHome && !UNSAFE_PATH_CHARS_RE.test(envHome) && isAbsoluteCrossPlatformPath(envHome)) {
    const nestedBin = path.join(envHome, 'bin');
    if (!isWin && fs.existsSync(nestedBin)) return nestedBin;
    return envHome;
  }

  const homeDir = spawnEnv.HOME || spawnEnv.USERPROFILE || os.homedir();
  const defaults = isWin
    ? [path.join(spawnEnv.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local'), 'pnpm')]
    : [
        path.join(homeDir, '.local', 'share', 'pnpm', 'bin'),
        path.join(homeDir, '.local', 'share', 'pnpm'),
        path.join(homeDir, 'Library', 'pnpm', 'bin'),
        path.join(homeDir, 'Library', 'pnpm')
      ];
  return defaults.find((d) => fs.existsSync(d)) || null;
}

/**
 * Build the direct npm registry tarball URL for a `konoha-mcp@<semver>` target
 * so failed metadata resolution can fall back to the prebuilt artifact instead
 * of a raw git checkout that requires devDependencies (`typescript`) to pack.
 */
export function buildRegistryTarballUrl(pkgTarget: string): string | null {
  if (!pkgTarget || /\.tgz$/i.test(pkgTarget) || !pkgTarget.startsWith('konoha-mcp@')) {
    return null;
  }
  const cleanVer = pkgTarget.slice('konoha-mcp@'.length).replace(/^v/, '').trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(cleanVer)) return null;
  const registryUrl = String(getConfigValue('npm_registry_url') || '').replace(/\/+$/, '');
  if (!registryUrl || /[\s"'\\`$&|<>^%]/.test(registryUrl)) return null;
  try {
    const parsed = new URL(registryUrl);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) return null;
  } catch (err) {
    swallow(err, 'upgrade_pm:parse_registry_url');
    return null;
  }
  return `${registryUrl}/konoha-mcp/-/konoha-mcp-${cleanVer}.tgz`;
}

function isNodeEvalTestStub(pm: PmCandidate, args: readonly string[]): boolean {
  const base = path.basename(String(pm.cmd || '')).toLowerCase();
  return (base === 'node' || base === 'node.exe') && args[0] === '-e';
}

export function buildInstallRetryAttempts(
  pm: PmCandidate,
  args: string[],
  attempt: InstallAttempt,
  context: { isWin: boolean; spawnEnv: NodeJS.ProcessEnv; cwd?: string }
): InstallRetryVariant[] {
  if (attempt.success || isNodeEvalTestStub(pm, args)) return [];
  const raw = `${attempt.rawOutput || ''}\n${attempt.error || ''}`;
  const pmName = String(pm.name || path.basename(pm.cmd)).toLowerCase();
  const variants: InstallRetryVariant[] = [];

  if (pmName.includes('npm') && !pmName.includes('pnpm')) {
    let nextArgs = [...args];
    const reasons: string[] = [];
    if (INVALID_CACHE_CFG_RE.test(raw) && nextArgs.includes('--no-cache')) {
      nextArgs = nextArgs.filter((a) => a !== '--no-cache');
      reasons.push('without --no-cache');
    }
    if (EALLOWSCRIPTS_RE.test(raw) && !nextArgs.includes('--ignore-scripts')) {
      nextArgs.push('--ignore-scripts');
      reasons.push('--ignore-scripts');
    }
    if (NETWORK_TIMEOUT_RE.test(raw) && !nextArgs.some((a) => a.startsWith('--fetch-timeout='))) {
      nextArgs.push(`--fetch-timeout=${PM_FETCH_TIMEOUT_MS}`, `--maxsockets=${PM_NETWORK_CONCURRENCY}`);
      reasons.push('extended fetch-timeout + single socket');
    }
    if (reasons.length > 0) {
      variants.push({ labelSuffix: `${reasons.join(' + ')} retry`, args: nextArgs });
    }
  }

  if (pmName.includes('pnpm')) {
    if (PNPM_BUILD_APPROVAL_RE.test(raw) && !args.some((a) => a.startsWith('--allow-build'))) {
      const flag = `--allow-build=${PNPM_MANDATORY_ALLOW_BUILDS.join(',')}`;
      const next = [...args];
      if (next.length > 0 && !next[next.length - 1].startsWith('-')) next.splice(next.length - 1, 0, flag);
      else next.push(flag);
      variants.push({ labelSuffix: `--allow-build=${PNPM_MANDATORY_ALLOW_BUILDS.join(',')} retry`, args: next });
    } else if (PNPM_BIN_DIR_PATH_RE.test(raw)) {
      const binDir = resolvePnpmBinDir(pm.cmd, context.isWin, context.spawnEnv, context.cwd, raw);
      if (binDir) {
        const retryArgs = PNPM_MATURE_AGE_RE.test(raw) && !args.some((a) => a.startsWith('--config.minimum-release-age'))
          ? [...args, '--config.minimum-release-age=0']
          : [...args];
        variants.push({
          labelSuffix: 'PNPM_HOME PATH retry',
          args: retryArgs,
          env: buildPmSpawnEnv(context.spawnEnv, binDir)
        });
      }
    } else if (PNPM_MATURE_AGE_RE.test(raw) && !args.some((a) => a.startsWith('--config.minimum-release-age'))) {
      variants.push({
        labelSuffix: 'minimum-release-age=0 retry',
        args: [...args, '--config.minimum-release-age=0']
      });
    } else if (NETWORK_TIMEOUT_RE.test(raw) && (!args.some((a) => a.startsWith('--fetch-timeout=')) || !args.some((a) => a.startsWith('--network-concurrency=')))) {
      const retryArgs = [...args];
      if (!retryArgs.some((a) => a.startsWith('--fetch-timeout='))) retryArgs.push(`--fetch-timeout=${PM_FETCH_TIMEOUT_MS}`);
      if (!retryArgs.some((a) => a.startsWith('--network-concurrency='))) retryArgs.push(`--network-concurrency=${PM_NETWORK_CONCURRENCY}`);
      variants.push({
        labelSuffix: `fetch-timeout=${PM_FETCH_TIMEOUT_MS} + network-concurrency=1 retry`,
        args: retryArgs
      });
    }
  }

  if (pmName.includes('yarn') && NETWORK_TIMEOUT_RE.test(raw) && !args.includes('--network-timeout')) {
    variants.push({
      labelSuffix: `network-timeout=${PM_FETCH_TIMEOUT_MS} + network-concurrency=1 retry`,
      args: [...args, '--network-timeout', String(PM_FETCH_TIMEOUT_MS), '--network-concurrency', String(PM_NETWORK_CONCURRENCY)]
    });
  }

  return variants;
}
