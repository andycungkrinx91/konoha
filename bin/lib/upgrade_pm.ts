const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { swallow } = require('@konoha/kernel');

const { getConfigValue } = require('./config_defaults');
const { buildWinCmdInvocation } = require('./runtime_shims');
const { resolveCompatibleNodeEnv } = require('../../src/deploy_utils');

export type PmName = 'npm' | 'pnpm' | 'yarn';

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

const UNSAFE_PATH_CHARS_RE = /[\0\r\n"&|<>^%]/;

function isAbsoluteCrossPlatformPath(candidate: string): boolean {
  return path.posix.isAbsolute(candidate) || path.win32.isAbsolute(candidate);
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

  env.COREPACK_ENABLE_DOWNLOAD_PROMPT = '0';
  env.npm_config_min_release_age = '0';
  env.npm_config_minimum_release_age = '0';

  if (extraPathDir && extraPathDir.trim()) {
    const cleanDir = extraPathDir.trim();
    if (!UNSAFE_PATH_CHARS_RE.test(cleanDir) && isAbsoluteCrossPlatformPath(cleanDir)) {
      const parts = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
      const normalize = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
      if (!parts.some((p) => normalize(p) === normalize(cleanDir))) {
        env.PATH = [cleanDir, ...parts].join(path.delimiter);
      }
      if (process.platform === 'win32' || Object.prototype.hasOwnProperty.call(env, 'Path')) {
        env.Path = env.PATH;
      }
      env.PNPM_HOME = cleanDir;
    }
  }
  return env;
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
    ...(options.env ? { env: options.env } : {}),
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
 * Probe a package-manager executable. On Windows, standalone pnpm installs
 * `pnpm.exe` without `pnpm.cmd`, so fall back from `<pm>.cmd` to `<pm>`.
 */
export function resolvePmCommand(
  baseName: PmName,
  isWin: boolean,
  spawnEnv: NodeJS.ProcessEnv,
  cwd?: string
): string | null {
  const candidates = isWin ? [`${baseName}.cmd`, baseName] : [baseName];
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

  const envHome = (spawnEnv.PNPM_HOME || process.env.PNPM_HOME || '').trim();
  if (envHome && !UNSAFE_PATH_CHARS_RE.test(envHome) && isAbsoluteCrossPlatformPath(envHome)) {
    return envHome;
  }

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

  const homeDir = spawnEnv.HOME || spawnEnv.USERPROFILE || os.homedir();
  const defaults = isWin
    ? [path.join(spawnEnv.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local'), 'pnpm')]
    : [
        path.join(homeDir, '.local', 'share', 'pnpm', 'bin'),
        path.join(homeDir, '.local', 'share', 'pnpm'),
        path.join(homeDir, 'Library', 'pnpm')
      ];
  return defaults.find((d) => fs.existsSync(d)) || null;
}

export function classifyPmFromPath(candidatePath: string | null | undefined): PmName | null {
  if (!candidatePath) return null;
  const norm = String(candidatePath).replace(/\\/g, '/').toLowerCase();
  if (/\/\.pnpm\/|\/share\/pnpm\/|\/local\/pnpm\/|\/library\/pnpm\/|\/pnpm\/global\/|\/pnpm-global\//.test(norm)) return 'pnpm';
  if (/\/yarn\//.test(norm)) return 'yarn';
  if (/\/npm\/|\/node_modules\/(?:konoha-mcp|konoha)\b/.test(norm)) return 'npm';
  return null;
}

export function detectOwningPackageManager(opts: {
  scriptPath?: string;
  globalPkgRoot?: string | null;
  konohaHome?: string;
}): PmName | null {
  const scriptLower = String(opts.scriptPath || '').toLowerCase();
  if (scriptLower.includes('pnpm')) return 'pnpm';
  if (scriptLower.includes('yarn')) return 'yarn';
  if (scriptLower.includes('npm')) return 'npm';

  const fromPkgRoot = classifyPmFromPath(opts.globalPkgRoot);
  if (fromPkgRoot) return fromPkgRoot;

  if (opts.konohaHome) {
    try {
      const pkgRootFile = path.join(opts.konohaHome, '.package_root');
      if (fs.existsSync(pkgRootFile)) {
        const recorded = fs.readFileSync(pkgRootFile, 'utf8').trim();
        const fromRecorded = classifyPmFromPath(recorded);
        if (fromRecorded) return fromRecorded;
      }
    } catch (err) { swallow(err, 'upgrade_pm:read_package_root'); }
  }
  return null;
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
  } catch {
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

  if (pmName.includes('npm')) {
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
    if (reasons.length > 0) {
      variants.push({ labelSuffix: `${reasons.join(' + ')} retry`, args: nextArgs });
    }
  }

  if (pmName.includes('pnpm')) {
    if (PNPM_BIN_DIR_PATH_RE.test(raw)) {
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
    }
  }

  return variants;
}
