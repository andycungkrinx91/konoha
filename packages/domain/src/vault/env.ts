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
    'PATH|HOME|USER|LOGNAME|USERPROFILE|XDG_.*|TMPDIR|TMP|TEMP|COMSPEC|PATHEXT|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|' +
    'CURL_.*|NETRC|SSLKEYLOGFILE|PSQLRC|PG.*|MYSQL_.*|RSYNC_.*|GH_.*|GITHUB_.*|HELM_.*|KUBECTL_.*|KUBECONFIG|KUBE_.*|' +
    'TF_.*|TERRAFORM_.*|GIT_.*|OPENSSL_.*|SSL_CERT_.*|REQUESTS_CA_BUNDLE|.*_CA_.*|.*_PROXY|' +
    'LD_.*|DYLD_.*|GCONV_PATH|HOSTALIASES|RESOLV_.*|' +
    'PERL.*|RUBY.*|PYTHON.*|NODE_.*|BUN_.*|DENO_.*|' +
    'BASH_ENV|BASH_FUNC_.*|ENV|ZDOTDIR|CDPATH|IFS|SHELL|SHELLOPTS|PS4|PROMPT_COMMAND|' +
    'PAGER|MANPAGER|EDITOR|VISUAL|LESSOPEN|LESSCLOSE|DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|' +
    'JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|DOTNET_STARTUP_HOOKS|GOPATH|CARGO_HOME|RUSTC_WRAPPER|' +
    'SSH_.*|AWS_.*|DOCKER_.*|KONOHA_.*' +
  ')$',
  'i'
);

const SAFE_ENV_KEY_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function isSafeInheritedEnvKey(key: string): boolean {
  if (SAFE_POSIX_ENV_KEYS.has(key) || SAFE_WINDOWS_ENV_KEYS.has(key)) {
    return true;
  }
  return SAFE_LC_KEY_RE.test(key);
}

function hasCaseInsensitiveKey(obj: Record<string, string>, targetKey: string): boolean {
  const lower = targetKey.toLowerCase();
  for (const existing of Object.keys(obj)) {
    if (existing.toLowerCase() === lower) return true;
  }
  return false;
}

/**
 * Filter agent-supplied `envOverrides` using a strict key-format allowlist and
 * security blocklist so callers cannot inject OS path/temp/home overrides,
 * tool-config hijacks, loader hijacks, proxy redirects, or credential vars.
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
    if (value.includes('\0')) continue;
    if (!SAFE_ENV_KEY_NAME_RE.test(key)) continue;
    if (BLOCKED_OVERRIDE_KEY_RE.test(key)) continue;
    safe[key] = value;
  }
  return safe;
}

/**
 * Construct a strict allowlist-only child environment.
 * Only explicit OS-baseline keys are copied from `baseEnv`; sanitized `userOverrides`
 * may only add non-baseline, non-broker-injected keys; broker-injected `extra`
 * always takes precedence.
 */
export function buildVaultChildEnv(
  extra?: Record<string, string>,
  baseEnv: NodeJS.ProcessEnv = process.env,
  userOverrides?: Record<string, string>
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
  if (userOverrides && typeof userOverrides === 'object') {
    const safeOverrides = sanitizeUserEnvOverrides(userOverrides);
    for (const [key, value] of Object.entries(safeOverrides)) {
      if (hasCaseInsensitiveKey(childEnv, key)) continue;
      if (extra && hasCaseInsensitiveKey(extra, key)) continue;
      childEnv[key] = value;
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
