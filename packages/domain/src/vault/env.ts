/**
 * Strict allowlist-only child environment builder for the Konoha Credentials Vault broker.
 *
 * Security invariant: child processes NEVER inherit host credentials (`KUBECONFIG`,
 * `SSH_AUTH_SOCK`, `AWS_*`, `KONOHA_MASTER_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, etc.).
 */

'use strict';

const SAFE_POSIX_ENV_KEYS = new Set<string>([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'TERM',
  'TMPDIR',
  'TZ',
  'LC_ALL',
  'LC_CTYPE'
]);

const SAFE_WINDOWS_ENV_KEYS = new Set<string>([
  'SystemRoot',
  'SYSTEMROOT',
  'COMSPEC',
  'ComSpec',
  'WINDIR',
  'PATHEXT',
  'USERPROFILE',
  'TEMP',
  'TMP',
  'APPDATA',
  'LOCALAPPDATA'
]);

const SAFE_LC_KEY_RE = /^LC_[A-Z0-9_]+$/;

const BLOCKED_OVERRIDE_KEY_RE = new RegExp(
  '^(?:' +
    'LD_PRELOAD|LD_LIBRARY_PATH|LD_AUDIT|DYLD_.*|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|' +
    'PYTHONPATH|PYTHONSTARTUP|RUBYOPT|PERL5OPT|BASH_ENV|ENV|ZDOTDIR|CDPATH|' +
    'KUBECONFIG|SSH_AUTH_SOCK|SSH_ASKPASS|SSH_ASKPASS_REQUIRE|GIT_ASKPASS|' +
    'AWS_.*|GH_TOKEN|GITHUB_TOKEN|PGPASSWORD|PGPASSFILE|MYSQL_PWD|' +
    'DOCKER_AUTH_CONFIG|DOCKER_CONFIG|KONOHA_MASTER_KEY|KONOHA_.*KEY|' +
    'HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY' +
  ')$',
  'i'
);

function isSafeInheritedEnvKey(key: string): boolean {
  if (SAFE_POSIX_ENV_KEYS.has(key) || SAFE_WINDOWS_ENV_KEYS.has(key)) {
    return true;
  }
  return SAFE_LC_KEY_RE.test(key);
}

/**
 * Filter agent-supplied `envOverrides` so callers cannot inject loader hijacks,
 * proxy redirects, or credential-bearing environment variables.
 */
export function sanitizeUserEnvOverrides(
  overrides?: Record<string, string>
): Record<string, string> {
  const safe: Record<string, string> = {};
  if (!overrides || typeof overrides !== 'object') {
    return safe;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (!key || typeof value !== 'string') continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (BLOCKED_OVERRIDE_KEY_RE.test(key)) continue;
    safe[key] = value;
  }
  return safe;
}

/**
 * Construct a strict allowlist-only child environment.
 * Only explicit OS-baseline keys are copied from `baseEnv`; all other host
 * environment variables are dropped before merging broker-injected `extra`.
 */
export function buildVaultChildEnv(
  extra?: Record<string, string>,
  baseEnv: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const childEnv: Record<string, string> = {};
  if (baseEnv && typeof baseEnv === 'object') {
    for (const [key, value] of Object.entries(baseEnv)) {
      if (typeof value !== 'string') continue;
      if (isSafeInheritedEnvKey(key)) {
        childEnv[key] = value;
      }
    }
  }
  if (extra && typeof extra === 'object') {
    for (const [key, value] of Object.entries(extra)) {
      if (!key || typeof value !== 'string') continue;
      childEnv[key] = value;
    }
  }
  return childEnv;
}
