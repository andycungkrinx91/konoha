/**
 * Konoha Tier A Always-On Secret & Vault Perimeter Guardrails.
 *
 * All helpers are pure, zero-closure functions assembled via `.toString()` by
 * `buildAlwaysOnSecretGuardrailSource()` and `buildAlwaysOnSecretFileCheckerSource()`
 * so generated hook payloads across all 8 clients remain 100% self-contained.
 */

import type { GuardrailViolation } from './guardrails.js';
import { DOT_VAULT_FILE_RE, KONOHA_VAULT_ENTRY_SOURCE } from './path_safety.js';
import { VAULT_CLI_ALLOWED_ACTIONS } from './vault_constants.js';

var _VAULT_ENTRY_SRC = KONOHA_VAULT_ENTRY_SOURCE;
var _DOT_VAULT_RE = DOT_VAULT_FILE_RE;
var _VAULT_ALLOWED_ACTIONS = VAULT_CLI_ALLOWED_ACTIONS.slice();

interface SecretGuardConfig {
  REASON_SECRETS: string;
  REASON_VAULT_CLI: string;
  SECRET_READERS: string[];
  INTERPRETER_READERS: string[];
  SHELL_WRAPPERS: string[];
  VAULT_ALLOWED_ACTIONS: string[];
  SECRET_EXACT_NAMES: string[];
  FILE_FULL_PATH_PATTERNS: RegExp[];
  SHELL_FULL_PATH_PATTERNS: RegExp[];
  FILE_PART_PATTERNS: RegExp[];
  SHELL_PART_PATTERNS: RegExp[];
}

function _getSecretGuardConfig(): SecretGuardConfig {
  return {
    REASON_SECRETS:
      'VAULT / SECRET PERIMETER BLOCKED: reading, dumping, or exfiltrating protected secret files ' +
      '(.konoha/konoha.db*, .konoha/vault*, .konoha/.vault_key, .konoha/config.json, .konoha/keys/, ' +
      '.ssh/, .kube/config, .aws/, .gnupg/, .docker/config.json, .config/gh/, .config/gcloud/, ' +
      '.env*, secrets.*, *.pem, *.key, credentials*) or dumping environment variables is strictly forbidden. ' +
      'Safe alternative: use konoha vault_list / vault_run for brokered execution without exposing raw secrets, or ask the human operator to manage credentials via `konoha vault`.',
    REASON_VAULT_CLI:
      'VAULT / SECRET PERIMETER BLOCKED: only read-only/brokered vault subcommands (' +
      _VAULT_ALLOWED_ACTIONS.join(', ') +
      ') are allowed from an AI agent shell; secret reads, unlocks, mutations, and policy changes require the human operator CLI. ' +
      'Safe alternative: use konoha MCP `vault_list` / `vault_run` or ask the human operator to run `konoha vault` interactively.',
    SECRET_READERS: [
      'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'less', 'more',
      'bat', 'wc', 'strings', 'xxd', 'od', 'awk', 'gawk', 'mawk', 'nawk', 'sed',
      'file', 'nl', 'zcat', 'sqlite3', 'duckdb', 'base64', 'hexdump', 'dd',
      'tar', 'zip', 'cp', 'mv', 'ln', 'install', 'scp', 'rsync', 'curl', 'wget',
      'python', 'python3', 'ipython', 'pypy', 'pypy3', 'node', 'nodejs', 'bun',
      'deno', 'tsx', 'ts-node', 'perl', 'ruby', 'php', 'lua', 'luajit', 'r',
      'rscript', 'julia', 'powershell', 'pwsh', 'type', 'get-content', 'gc',
      'tac', 'rev', 'sort', 'uniq', 'cut', 'paste', 'fold', 'pr', 'tr', 'tee',
      'jq', 'yq', 'diff', 'comm', 'cmp', 'iconv', 'gzip', 'gunzip', 'bzip2',
      'xz', 'openssl', 'gpg', 'uuencode', 'split', 'source', '.', 'nc', 'ncat',
      'socat', 'vim', 'nvim', 'nano', 'ed', 'ex', 'pg', 'view'
    ],
    INTERPRETER_READERS: [
      'python', 'python3', 'ipython', 'pypy', 'pypy3', 'node', 'nodejs', 'bun',
      'deno', 'tsx', 'ts-node', 'perl', 'ruby', 'php', 'lua', 'luajit', 'r',
      'rscript', 'julia', 'powershell', 'pwsh'
    ],
    SHELL_WRAPPERS: ['bash', 'sh', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish', 'cmd'],
    VAULT_ALLOWED_ACTIONS: _VAULT_ALLOWED_ACTIONS,
    SECRET_EXACT_NAMES: [
      '.npmrc', '.netrc', '.git-credentials', '.pypirc',
      '.vault_key', '.vault_salt', '.session_token'
    ],
    FILE_FULL_PATH_PATTERNS: [
      new RegExp('(?:^|\\/)\\.konoha\\/(?:keys(?:\\/|$)|' + _VAULT_ENTRY_SRC + '(?:\\/|$)|\\.session_token(?:\\/|$)|config\\.json(?:\\/|$)|[^/]*\\.db(?:[^/]*)(?:\\/|$))', 'i'),
      /(?:^|\/)\.kube\/config(?:\/|$)/i,
      /(?:^|\/)\.aws(?:\/|$)/i,
      /(?:^|\/)\.docker\/config\.json(?:\/|$)/i,
      /(?:^|\/)\.gnupg(?:\/|$)/i,
      /(?:^|\/)\.config\/(?:gh|gcloud)(?:\/|$)/i,
      /(?:^|\/)proc\/(?:self|\d+)\/environ(?:\/|$)/i
    ],
    SHELL_FULL_PATH_PATTERNS: [
      new RegExp('(?:^|\\/)\\.konoha\\/(?:keys(?:\\/|$)|' + _VAULT_ENTRY_SRC + '(?:\\/|$)|\\.session_token(?:\\/|$)|config\\.json(?:\\/|$)|[^/]*\\.db(?:[^/]*)(?:\\/|$)|[^/]*[*?[]|[^/]*vault[^/]*)', 'i'),
      /(?:^|\/)\.kube\/(?:config(?:\/|$)|[^/]*[*?[])/i,
      /(?:^|\/)\.aws(?:\/|$)/i,
      /(?:^|\/)\.docker\/(?:config\.json(?:\/|$)|[^/]*[*?[])/i,
      /(?:^|\/)\.gnupg(?:\/|$)/i,
      /(?:^|\/)\.config\/(?:gh|gcloud)(?:\/|$)/i,
      /(?:^|\/)proc\/(?:self|\d+)\/environ(?:\/|$)/i
    ],
    FILE_PART_PATTERNS: [
      /^\.env(?:\.|$)/i,
      /^secrets\.(?:ya?ml|json|toml|ini|env)$/i,
      /\.(?:tfvars|pem|key|p12|pfx|jks|keystore|p8|ppk|ovpn)$/i,
      /^id_(?:rsa|ed25519|ecdsa|dsa)(?:$|\.(?!pub$).*)/i,
      /^credentials(?:\.(?:json|ya?ml|toml|ini|txt|env|bak))?$/i,
      /^konoha\.db(?:[-.].*)?$/i,
      /\.db\.backup/i,
      /^kubeconfig(?:\..+)?$/i,
      /\.kubeconfig$/i,
      _DOT_VAULT_RE
    ],
    SHELL_PART_PATTERNS: [
      /^\.env(?:\.|[*?[]|$)/i,
      /^secrets\.(?:ya?ml|json|toml|ini|env)$/i,
      /\.(?:tfvars|pem|key|p12|pfx|jks|keystore|p8|ppk|ovpn)$/i,
      /^id_(?:rsa|ed25519|ecdsa|dsa)(?:$|\.(?!pub$).*)/i,
      /^credentials(?:\.(?:json|ya?ml|toml|ini|txt|env|bak))?$/i,
      /^konoha\.db(?:[-.].*)?$/i,
      /\.db\.backup/i,
      /^kubeconfig(?:\..+)?$/i,
      /\.kubeconfig$/i,
      _DOT_VAULT_RE
    ]
  };
}

function _stripSecretQuotes(token: string): string {
  return token.replace(/^['"]/, '').replace(/['"]$/, '');
}

function _normalizeSecretBinName(token: string): string {
  var s = token.replace(/^[({]+/, '').replace(/[)}]+$/, '');
  s = s.replace(/['"]/g, '').replace(/^.*[/\\]/, '');
  return s.toLowerCase().replace(/\.exe$/, '');
}

function _isSecretRedirToken(token: string): boolean {
  return /^(?:\d*[<>]+|&>)/.test(token);
}

function _collapseSecretPosixPath(cleaned: string): string {
  var rawSegs = cleaned.split('/');
  var normSegs: string[] = [];
  for (var i = 0; i < rawSegs.length; i++) {
    var seg = rawSegs[i];
    if (!seg || seg === '.') continue;
    if (seg !== '..') {
      normSegs.push(seg);
      continue;
    }
    if (normSegs.length > 0 && normSegs[normSegs.length - 1] !== '..') {
      normSegs.pop();
    } else {
      normSegs.push('..');
    }
  }
  return (cleaned.startsWith('/') ? '/' : '') + normSegs.join('/');
}

function _normalizeSecretPathCandidate(raw: string, forShell: boolean): string {
  var s = _stripSecretQuotes(raw.trim());
  if (forShell) {
    s = _stripSecretQuotes(s.replace(/^[<>@]+/, ''));
    s = _stripSecretQuotes(s.replace(/[)}]+$/, ''));
  }
  var winPrefixes = [
    '\\\\?\\UNC\\', '\\\\?\\unc\\', '\\\\?\\',
    '//?/UNC/', '//?/unc/', '//?/',
    '\\??\\UNC\\', '\\??\\unc\\', '\\??\\'
  ];
  for (var wp = 0; wp < winPrefixes.length; wp++) {
    if (s.startsWith(winPrefixes[wp])) {
      s = s.slice(winPrefixes[wp].length);
      break;
    }
  }
  s = s.replace(/^file:\/\//i, '');
  var cleaned = s.replace(/\\/g, '/').replace(/\/+/g, '/');
  return cleaned.replace(/^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$USERPROFILE|\$env:USERPROFILE)(?=\/|$)/i, '');
}

function _matchesSecretSegment(
  segment: string,
  exactNames: string[],
  partPatterns: RegExp[]
): boolean {
  var lower = segment.toLowerCase();
  if (exactNames.indexOf(lower) !== -1) return true;
  for (var pp = 0; pp < partPatterns.length; pp++) {
    if (partPatterns[pp].test(lower)) return true;
  }
  return false;
}

function _matchesSecretCandidate(
  cand: string,
  fullPatterns: RegExp[],
  exactNames: string[],
  partPatterns: RegExp[]
): boolean {
  for (var fp = 0; fp < fullPatterns.length; fp++) {
    if (fullPatterns[fp].test(cand)) return true;
  }
  if (/(?:^|\/)\.ssh(?:\/|$)/i.test(cand) && !/\.pub$/i.test(cand)) return true;
  var parts = cand.split('/').filter(Boolean);
  for (var i = 0; i < parts.length; i++) {
    if (_matchesSecretSegment(parts[i], exactNames, partPatterns)) return true;
  }
  return false;
}

function _matchesSecretPath(
  candidate: string,
  forShell: boolean,
  fullPatterns: RegExp[],
  exactNames: string[],
  partPatterns: RegExp[]
): boolean {
  var cleaned = _normalizeSecretPathCandidate(candidate, forShell);
  if (!cleaned) return false;
  if (_matchesSecretCandidate(cleaned, fullPatterns, exactNames, partPatterns)) return true;
  var collapsed = _collapseSecretPosixPath(cleaned);
  if (collapsed && collapsed !== cleaned) {
    return _matchesSecretCandidate(collapsed, fullPatterns, exactNames, partPatterns);
  }
  return false;
}

function _execAlwaysOnSecretFilePath(filePath: unknown): boolean {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  var cfg = _getSecretGuardConfig();
  return _matchesSecretPath(
    filePath,
    false,
    cfg.FILE_FULL_PATH_PATTERNS,
    cfg.SECRET_EXACT_NAMES,
    cfg.FILE_PART_PATTERNS
  );
}

function _isSecretPathToken(token: string, cfg: SecretGuardConfig): boolean {
  var raw = _stripSecretQuotes(token);
  if (!raw) return false;
  if (_matchesSecretPath(raw, true, cfg.SHELL_FULL_PATH_PATTERNS, cfg.SECRET_EXACT_NAMES, cfg.SHELL_PART_PATTERNS)) {
    return true;
  }
  var eqIdx = raw.indexOf('=');
  if (eqIdx === -1 || eqIdx >= raw.length - 1) return false;
  return _matchesSecretPath(
    raw.slice(eqIdx + 1),
    true,
    cfg.SHELL_FULL_PATH_PATTERNS,
    cfg.SECRET_EXACT_NAMES,
    cfg.SHELL_PART_PATTERNS
  );
}

function _checkInputRedirectionSecrets(stage: string, cfg: SecretGuardConfig): GuardrailViolation | null {
  var re = /(?:^|[\s;|&({A-Za-z0-9_])(?:\d*<)(?!<)\s*("([^"]+)"|'([^']+)'|([^\s;|&)'"`]+))/g;
  var m: RegExpExecArray | null;
  while ((m = re.exec(stage)) !== null) {
    var target = m[2] || m[3] || m[4] || '';
    if (target && _matchesSecretPath(target, true, cfg.SHELL_FULL_PATH_PATTERNS, cfg.SECRET_EXACT_NAMES, cfg.SHELL_PART_PATTERNS)) {
      return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
  }
  return null;
}

function _consumeWrapperFlags(tokens: string[], valueFlags: string[]): void {
  while (tokens.length && tokens[0].startsWith('-')) {
    var fl = tokens.shift() as string;
    if (fl === '--') break;
    if (valueFlags.indexOf(fl) !== -1 && tokens.length) tokens.shift();
  }
}

function _stripLeadingWrappers(rawTokens: string[]): string[] {
  var tokens = rawTokens.slice();
  var rtkSeen = false;
  var rtkValueFlags = ['-f', '--file', '-o', '--output', '-c', '--config'];
  var sudoValueFlags = ['-u', '-g', '-C', '-h', '-p', '-r', '-t', '-U'];
  var simpleWrappers = ['builtin', 'exec', 'nohup', 'time', 'busybox'];
  var guard = 0;
  while (tokens.length && guard++ < 24) {
    var t = tokens[0];
    if (t === '(' || t === '{' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      tokens.shift();
      continue;
    }
    if (t.startsWith('(') || t.startsWith('{')) {
      tokens[0] = t.replace(/^[({]+/, '');
      if (!tokens[0]) tokens.shift();
      continue;
    }
    var head = _normalizeSecretBinName(t);
    if (head === 'sudo' || head === 'doas') {
      tokens.shift();
      _consumeWrapperFlags(tokens, sudoValueFlags);
      continue;
    }
    if (head === 'command') {
      if (tokens.length > 1 && (tokens[1] === '-v' || tokens[1] === '-V')) break;
      tokens.shift();
      _consumeWrapperFlags(tokens, []);
      continue;
    }
    if (simpleWrappers.indexOf(head) !== -1) {
      tokens.shift();
      _consumeWrapperFlags(tokens, []);
      continue;
    }
    if (head === 'nice' || head === 'stdbuf') {
      tokens.shift();
      _consumeWrapperFlags(tokens, ['-n', '-i', '-o', '-e']);
      continue;
    }
    if (head === 'timeout') {
      tokens.shift();
      _consumeWrapperFlags(tokens, ['-s', '-k', '--signal', '--kill-after']);
      if (tokens.length && /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[0])) tokens.shift();
      continue;
    }
    if (head === 'rtk' && !rtkSeen) {
      rtkSeen = true;
      tokens.shift();
      _consumeWrapperFlags(tokens, rtkValueFlags);
      if (tokens.length && _normalizeSecretBinName(tokens[0]) === 'bypass') {
        tokens.shift();
        while (tokens.length && tokens[0] === '--') tokens.shift();
      }
      continue;
    }
    break;
  }
  return tokens;
}

function _isVersionedInterpreter(binLower: string): boolean {
  return /^(?:python|pypy|ipython|node(?:js)?|ruby|php|perl|pwsh|lua|luajit|bun|deno|julia)(?:\d+(?:\.\d+)*)?$/.test(binLower);
}

function _resolveVaultCliScanStart(tokens: string[], binLower: string): number {
  if (binLower === 'konoha' || binLower === 'konoha-cli' || binLower === 'konoha-mcp') return 1;
  var pkgRunners = ['npx', 'pnpm', 'npm', 'yarn', 'bunx'];
  if (pkgRunners.indexOf(binLower) !== -1) {
    var runnerValueFlags = ['-p', '--package', '-C', '--dir', '--prefix', '--filter'];
    for (var r = 1; r < tokens.length; r++) {
      var rt = _stripSecretQuotes(tokens[r]);
      if (rt === 'exec' || rt === 'dlx' || rt === 'run' || rt === '--') continue;
      if (rt.startsWith('-')) {
        if (runnerValueFlags.indexOf(rt) !== -1) r++;
        continue;
      }
      var runnerBin = rt.replace(/\\/g, '/').replace(/^.*\//, '').toLowerCase().replace(/@.*$/, '').replace(/\.exe$/, '');
      return (runnerBin === 'konoha' || runnerBin === 'konoha-cli' || runnerBin === 'konoha-mcp') ? r + 1 : -1;
    }
    return -1;
  }
  var isJsRunner = ['node', 'nodejs', 'tsx', 'ts-node', 'bun'].indexOf(binLower) !== -1
    || /^(?:node(?:js)?|bun)\d+(?:\.\d+)*$/.test(binLower);
  if (!isJsRunner) return -1;
  var nodeValueFlags = ['-r', '--require', '--import', '--loader', '-C', '--conditions'];
  for (var n = 1; n < tokens.length; n++) {
    var nt = _stripSecretQuotes(tokens[n]);
    if (nt === '--') continue;
    if (nt.startsWith('-')) {
      if (nodeValueFlags.indexOf(nt) !== -1) n++;
      continue;
    }
    var scriptNorm = nt.replace(/\\/g, '/');
    return /(?:^|\/)(?:(?:bin|apps\/cli\/src)\/cli\.(?:ts|js|mjs|cjs)|konoha(?:\.(?:ts|js|mjs|cjs))?)$/i.test(scriptNorm) ? n + 1 : -1;
  }
  return -1;
}

function _checkVaultCli(
  tokens: string[],
  binLower: string,
  cfg: SecretGuardConfig
): GuardrailViolation | null {
  var scanStart = _resolveVaultCliScanStart(tokens, binLower);
  if (scanStart === -1) return null;
  var vaultIdx = -1;
  for (var v = scanStart; v < tokens.length; v++) {
    var vt = _stripSecretQuotes(tokens[v]).toLowerCase();
    if (!vt || vt.startsWith('-')) continue;
    if (vt === 'vault') vaultIdx = v;
    break;
  }
  if (vaultIdx === -1) return null;
  for (var a = vaultIdx + 1; a < tokens.length; a++) {
    var act = _stripSecretQuotes(tokens[a]).toLowerCase();
    if (!act) continue;
    if (act === '--help' || act === '-h') return null;
    if (act.startsWith('-')) continue;
    if (cfg.VAULT_ALLOWED_ACTIONS.indexOf(act) !== -1) return null;
    return { category: 'vault-secret', reason: cfg.REASON_VAULT_CLI };
  }
  return null;
}

function _findMatchingParen(text: string, start: number): number {
  var depth = 1;
  for (var j = start; j < text.length && depth > 0; j++) {
    if (text[j] === '(') depth++;
    else if (text[j] === ')') depth--;
    if (depth === 0) return j;
  }
  return -1;
}

function _extractShellSubstitutions(text: string): string[] {
  var found: string[] = [];
  var btRe = /`([^`]+)`/g;
  var bt: RegExpExecArray | null;
  while ((bt = btRe.exec(text)) !== null) {
    if (bt[1] && bt[1].trim()) found.push(bt[1]);
  }
  for (var i = 0; i < text.length - 1; i++) {
    if (text[i] !== '$' || text[i + 1] !== '(') continue;
    var closeIdx = _findMatchingParen(text, i + 2);
    if (closeIdx === -1) continue;
    var inner = text.slice(i + 2, closeIdx).trim();
    if (inner) found.push(inner);
    i = closeIdx;
  }
  return found;
}

function _splitOutsideQuotes(input: string, pipeOnly: boolean): string[] {
  var out: string[] = [];
  var cur = '';
  var quote = '';
  for (var i = 0; i < input.length; i++) {
    var ch = input[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === '\\' && i + 1 < input.length) cur += input[++i];
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      cur += ch + input[++i];
      continue;
    }
    var isSingleSplit = pipeOnly
      ? (ch === '|' && input[i + 1] !== '|')
      : (ch === ';' || ch === '\n' || ch === '\r');
    if (isSingleSplit) {
      out.push(cur);
      cur = '';
      continue;
    }
    if (!pipeOnly && ch === '&') {
      if (input[i + 1] === '&') {
        out.push(cur);
        cur = '';
        i++;
        continue;
      }
      var prevCh = i > 0 ? input[i - 1] : '';
      if (prevCh !== '>' && prevCh !== '<' && input[i + 1] !== '>') {
        out.push(cur);
        cur = '';
        continue;
      }
    }
    if (!pipeOnly && ch === '|' && input[i + 1] === '|') {
      out.push(cur);
      cur = '';
      i++;
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function _checkEnvBuiltins(
  tokens: string[],
  binLower: string,
  rawStage: string,
  cfg: SecretGuardConfig
): GuardrailViolation | null {
  if (binLower === 'export' || binLower === 'set') {
    var args: string[] = [];
    for (var i = 1; i < tokens.length; i++) {
      var t = _stripSecretQuotes(tokens[i]);
      if (_isSecretRedirToken(t)) break;
      args.push(t);
    }
    if (args.length === 0) return { category: 'secrets', reason: cfg.REASON_SECRETS };
    if (binLower === 'export' && args.some(function (a) { return /^-[A-Za-z]*p[A-Za-z]*$/.test(a); })) {
      return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
    return null;
  }
  if (binLower === 'declare' || binLower === 'typeset') {
    var hasDumpFlag = false;
    var hasAssignment = false;
    for (var di = 1; di < tokens.length; di++) {
      var dt = _stripSecretQuotes(tokens[di]);
      if (_isSecretRedirToken(dt)) break;
      if (/^-[A-Za-z]*[xp][A-Za-z]*$/.test(dt)) { hasDumpFlag = true; continue; }
      if (!dt.startsWith('-') && dt.indexOf('=') !== -1) hasAssignment = true;
    }
    return (hasDumpFlag && !hasAssignment) ? { category: 'secrets', reason: cfg.REASON_SECRETS } : null;
  }
  if (binLower === 'get-childitem' || binLower === 'gci' || binLower === 'dir' || binLower === 'ls') {
    for (var pi = 1; pi < tokens.length; pi++) {
      if (/^env:/i.test(_stripSecretQuotes(tokens[pi]))) {
        return { category: 'secrets', reason: cfg.REASON_SECRETS };
      }
    }
    return null;
  }
  if (binLower === 'powershell' || /^pwsh(?:\d+(?:\.\d+)*)?$/.test(binLower)) {
    if (/\b(?:get-childitem|gci|dir|ls)\s+['"]?env:/i.test(rawStage) ||
        /\[(?:system\.)?environment\]::getenvironmentvariables/i.test(rawStage)) {
      return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
  }
  return null;
}

function _checkEnvCommand(
  tokens: string[],
  rawStage: string,
  depth: number,
  cfg: SecretGuardConfig
): GuardrailViolation | null {
  var envValueFlags = ['-u', '--unset', '-C', '--chdir', '-P', '-a'];
  var cmdIdx = -1;
  var splitStrArg: string | null = null;
  for (var ei = 1; ei < tokens.length; ei++) {
    var et = _stripSecretQuotes(tokens[ei]);
    if (_isSecretRedirToken(et)) break;
    if (et === '--') {
      if (ei + 1 < tokens.length && !_isSecretRedirToken(_stripSecretQuotes(tokens[ei + 1]))) cmdIdx = ei + 1;
      break;
    }
    if (et === '-S' || et === '--split-string') {
      if (ei + 1 < tokens.length) splitStrArg = tokens.slice(ei + 1).join(' ');
      break;
    }
    if (et.startsWith('-S') && et.length > 2) {
      splitStrArg = [et.slice(2)].concat(tokens.slice(ei + 1)).join(' ');
      break;
    }
    if (et.startsWith('-')) {
      if (envValueFlags.indexOf(et) !== -1) ei++;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(et)) continue;
    cmdIdx = ei;
    break;
  }
  if (splitStrArg !== null) return _scanSecretCommandText(_stripSecretQuotes(splitStrArg.trim()), depth + 1, cfg);
  if (cmdIdx === -1) return { category: 'secrets', reason: cfg.REASON_SECRETS };
  var nestedTokens = _stripLeadingWrappers(tokens.slice(cmdIdx));
  return _checkTokensForSecretViolation(nestedTokens, rawStage, depth + 1, cfg);
}

function _checkSecretReaders(
  tokens: string[],
  binLower: string,
  rawStage: string,
  cfg: SecretGuardConfig
): GuardrailViolation | null {
  var isInterpreter = cfg.INTERPRETER_READERS.indexOf(binLower) !== -1 || _isVersionedInterpreter(binLower);
  if (isInterpreter || cfg.SECRET_READERS.indexOf(binLower) !== -1) {
    for (var ti = 1; ti < tokens.length; ti++) {
      if (_isSecretPathToken(tokens[ti], cfg)) return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
    if (binLower === 'jq' && /(?:^|[\s'"(|,;[{])(?:\$ENV\b|env\b)/.test(rawStage)) {
      return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
    if ((binLower === 'awk' || binLower === 'gawk' || binLower === 'mawk' || binLower === 'nawk') && /\bENVIRON\b/.test(rawStage)) {
      return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
    if (!isInterpreter) return null;
    if (/\b(?:process\.env|Deno\.env|Bun\.env|os\.environ|os\.getenv)\b/i.test(rawStage) ||
        /\bENV(?:\.to_h|\.each|\.inspect|\[)|%ENV\b|\$ENV\{|\$_ENV\b|\bgetenv\s*\(/i.test(rawStage)) {
      return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
    var subTokens = rawStage.split(/[\s"'()[\],;<>@]+/).filter(Boolean);
    for (var subi = 1; subi < subTokens.length; subi++) {
      if (_isSecretPathToken(subTokens[subi], cfg)) return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
    return null;
  }
  if (binLower === 'git' && tokens.length > 1 && (tokens[1] === 'add' || tokens[1] === 'commit')) {
    for (var gi = 2; gi < tokens.length; gi++) {
      if (_isSecretPathToken(tokens[gi], cfg)) return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
  }
  return null;
}

function _extractXargsPayload(tokens: string[], cfg: SecretGuardConfig): { payload: string[]; flagViolation: GuardrailViolation | null } {
  var xargsValueFlags = ['-a', '--arg-file', '-d', '--delimiter', '-E', '-I', '-L', '-n', '-P', '-s'];
  var idx = 1;
  while (idx < tokens.length) {
    var xt = _stripSecretQuotes(tokens[idx]);
    if (xt === '--') { idx++; break; }
    if (!xt.startsWith('-')) break;
    if ((xt === '-a' || xt === '--arg-file') && idx + 1 < tokens.length && _isSecretPathToken(tokens[idx + 1], cfg)) {
      return { payload: [], flagViolation: { category: 'secrets', reason: cfg.REASON_SECRETS } };
    }
    if (xt.startsWith('--arg-file=') && _isSecretPathToken(xt.slice('--arg-file='.length), cfg)) {
      return { payload: [], flagViolation: { category: 'secrets', reason: cfg.REASON_SECRETS } };
    }
    if (xargsValueFlags.indexOf(xt) !== -1 && idx + 1 < tokens.length) idx += 2;
    else idx++;
  }
  return { payload: tokens.slice(idx), flagViolation: null };
}

function _checkXargsCommand(
  tokens: string[],
  depth: number,
  cfg: SecretGuardConfig
): GuardrailViolation | null {
  var parsed = _extractXargsPayload(tokens, cfg);
  if (parsed.flagViolation) return parsed.flagViolation;
  if (!parsed.payload.length) return null;
  var nested = _stripLeadingWrappers(parsed.payload);
  return _checkTokensForSecretViolation(nested, nested.join(' '), depth + 1, cfg);
}

function _checkFindCommand(
  tokens: string[],
  depth: number,
  cfg: SecretGuardConfig
): GuardrailViolation | null {
  var hasSecretTarget = false;
  var inRootArgs = true;
  for (var fi = 1; fi < tokens.length; fi++) {
    var ft = _stripSecretQuotes(tokens[fi]);
    if (!ft) continue;
    if (ft === '-exec' || ft === '-execdir' || ft === '-ok' || ft === '-okdir') {
      inRootArgs = false;
      var execTokens: string[] = [];
      for (var ei = fi + 1; ei < tokens.length; ei++) {
        var et = _stripSecretQuotes(tokens[ei]);
        if (et === ';' || et === '\\;' || et === '+') { fi = ei; break; }
        execTokens.push(tokens[ei]);
        if (ei === tokens.length - 1) fi = ei;
      }
      if (execTokens.length > 0) {
        var nestedExec = _stripLeadingWrappers(execTokens);
        var execV = _checkTokensForSecretViolation(nestedExec, nestedExec.join(' '), depth + 1, cfg);
        if (execV) return execV;
        if (hasSecretTarget && nestedExec.length > 0) {
          var execBin = _normalizeSecretBinName(nestedExec[0]);
          if (cfg.SECRET_READERS.indexOf(execBin) !== -1 || _isVersionedInterpreter(execBin) || cfg.SHELL_WRAPPERS.indexOf(execBin) !== -1) {
            return { category: 'secrets', reason: cfg.REASON_SECRETS };
          }
        }
      }
      continue;
    }
    if (ft.startsWith('-') || ft === '!' || ft === '(' || ft === ')') {
      inRootArgs = false;
      if ((ft === '-name' || ft === '-iname' || ft === '-path' || ft === '-ipath' || ft === '-wholename') && fi + 1 < tokens.length) {
        if (_isSecretPathToken(tokens[fi + 1], cfg)) hasSecretTarget = true;
        fi++;
      }
      continue;
    }
    if (inRootArgs) {
      if (_isSecretPathToken(tokens[fi], cfg)) {
        return { category: 'secrets', reason: cfg.REASON_SECRETS };
      }
      if (/(?:^|\/)\.konoha\/?$/i.test(_normalizeSecretPathCandidate(tokens[fi], true))) {
        hasSecretTarget = true;
      }
    }
  }
  return null;
}

function _checkTokensForSecretViolation(
  tokens: string[],
  rawStage: string,
  depth: number,
  cfg: SecretGuardConfig
): GuardrailViolation | null {
  if (!tokens.length || depth > 6) return null;
  var binLower = _normalizeSecretBinName(tokens[0]);
  if (!binLower) return null;

  var vaultV = _checkVaultCli(tokens, binLower, cfg);
  if (vaultV) return vaultV;
  if (binLower === 'printenv') return { category: 'secrets', reason: cfg.REASON_SECRETS };
  if (binLower === 'env') return _checkEnvCommand(tokens, rawStage, depth, cfg);
  if (binLower === 'xargs') return _checkXargsCommand(tokens, depth, cfg);
  if (binLower === 'find') return _checkFindCommand(tokens, depth, cfg);

  if (cfg.SHELL_WRAPPERS.indexOf(binLower) !== -1) {
    var shellMatch = /(?:^|\s)(?:-[A-Za-z]*c|\/c)(?:\s+|(?=['"]))([\s\S]+)$/i.exec(rawStage);
    if (shellMatch && shellMatch[1]) {
      var innerV = _scanSecretCommandText(_stripSecretQuotes(shellMatch[1].trim()), depth + 1, cfg);
      if (innerV) return innerV;
    }
    for (var shi = 1; shi < tokens.length; shi++) {
      if (_isSecretPathToken(tokens[shi], cfg)) return { category: 'secrets', reason: cfg.REASON_SECRETS };
    }
  }

  return _checkEnvBuiltins(tokens, binLower, rawStage, cfg)
    || _checkSecretReaders(tokens, binLower, rawStage, cfg);
}

function _stageHasSecretSource(stageStr: string, cfg: SecretGuardConfig): boolean {
  var rawTokens = stageStr.trim().split(/\s+/).filter(Boolean);
  for (var i = 0; i < rawTokens.length; i++) {
    if (_isSecretPathToken(rawTokens[i], cfg)) return true;
  }
  return false;
}

function _scanSecretStage(stageStr: string, depth: number, cfg: SecretGuardConfig): GuardrailViolation | null {
  if (!stageStr.trim()) return null;
  var redirV = _checkInputRedirectionSecrets(stageStr, cfg);
  if (redirV) return redirV;
  var rawTokens = stageStr.trim().split(/\s+/).filter(Boolean);
  var cleanTokens = _stripLeadingWrappers(rawTokens);
  return _checkTokensForSecretViolation(cleanTokens, stageStr, depth, cfg);
}

function _scanSecretCommandText(
  text: string,
  depth: number,
  cfg: SecretGuardConfig
): GuardrailViolation | null {
  if (!text || !text.trim() || depth > 6) return null;
  var subs = _extractShellSubstitutions(text);
  for (var sb = 0; sb < subs.length; sb++) {
    var subV = _scanSecretCommandText(subs[sb], depth + 1, cfg);
    if (subV) return subV;
  }
  var segments = _splitOutsideQuotes(text, false);
  for (var s = 0; s < segments.length; s++) {
    if (!segments[s].trim()) continue;
    var stages = _splitOutsideQuotes(segments[s], true);
    var pipeHasSecretSource = false;
    for (var g = 0; g < stages.length; g++) {
      var violation = _scanSecretStage(stages[g], depth, cfg);
      if (violation) return violation;
      var stageTokens = _stripLeadingWrappers(stages[g].trim().split(/\s+/).filter(Boolean));
      if (pipeHasSecretSource && stageTokens.length > 0 && _normalizeSecretBinName(stageTokens[0]) === 'xargs') {
        var xargsParsed = _extractXargsPayload(stageTokens, cfg);
        var xargsWrapped = _stripLeadingWrappers(xargsParsed.payload);
        var xargsBin = xargsWrapped.length > 0 ? _normalizeSecretBinName(xargsWrapped[0]) : '';
        if (!xargsBin || cfg.SECRET_READERS.indexOf(xargsBin) !== -1 || _isVersionedInterpreter(xargsBin) || cfg.SHELL_WRAPPERS.indexOf(xargsBin) !== -1) {
          return { category: 'secrets', reason: cfg.REASON_SECRETS };
        }
      }
      if (_stageHasSecretSource(stages[g], cfg)) pipeHasSecretSource = true;
    }
  }
  return null;
}

function _execAlwaysOnSecretGuardrails(command: unknown): GuardrailViolation | null {
  if (typeof command !== 'string') return null;
  var cmd = command.trim();
  if (!cmd) return null;
  return _scanSecretCommandText(cmd, 0, _getSecretGuardConfig());
}

/** Returns the self-contained Tier A shell secret guardrail checker source. */
function buildAlwaysOnSecretGuardrailSource(): string {
  return [
    'function checkAlwaysOnSecretGuardrails(command) {',
    'var _VAULT_ENTRY_SRC = ' + JSON.stringify(KONOHA_VAULT_ENTRY_SOURCE) + ';',
    'var _DOT_VAULT_RE = new RegExp(' + JSON.stringify(DOT_VAULT_FILE_RE.source) + ', ' + JSON.stringify(DOT_VAULT_FILE_RE.flags) + ');',
    'var _VAULT_ALLOWED_ACTIONS = ' + JSON.stringify(VAULT_CLI_ALLOWED_ACTIONS) + ';',
    _getSecretGuardConfig.toString(),
    _stripSecretQuotes.toString(),
    _normalizeSecretBinName.toString(),
    _isVersionedInterpreter.toString(),
    _isSecretRedirToken.toString(),
    _collapseSecretPosixPath.toString(),
    _normalizeSecretPathCandidate.toString(),
    _matchesSecretSegment.toString(),
    _matchesSecretCandidate.toString(),
    _matchesSecretPath.toString(),
    _isSecretPathToken.toString(),
    _checkInputRedirectionSecrets.toString(),
    _consumeWrapperFlags.toString(),
    _stripLeadingWrappers.toString(),
    _resolveVaultCliScanStart.toString(),
    _checkVaultCli.toString(),
    _findMatchingParen.toString(),
    _extractShellSubstitutions.toString(),
    _splitOutsideQuotes.toString(),
    _checkEnvBuiltins.toString(),
    _checkEnvCommand.toString(),
    _checkSecretReaders.toString(),
    _extractXargsPayload.toString(),
    _checkXargsCommand.toString(),
    _checkFindCommand.toString(),
    _checkTokensForSecretViolation.toString(),
    _stageHasSecretSource.toString(),
    _scanSecretStage.toString(),
    _scanSecretCommandText.toString(),
    _execAlwaysOnSecretGuardrails.toString(),
    'return _execAlwaysOnSecretGuardrails(command);',
    '}'
  ].join('\n');
}

/** Returns the self-contained Tier A file-path secret checker source. */
function buildAlwaysOnSecretFileCheckerSource(): string {
  return [
    'function isAlwaysOnSecretFilePath(filePath) {',
    'var _VAULT_ENTRY_SRC = ' + JSON.stringify(KONOHA_VAULT_ENTRY_SOURCE) + ';',
    'var _DOT_VAULT_RE = new RegExp(' + JSON.stringify(DOT_VAULT_FILE_RE.source) + ', ' + JSON.stringify(DOT_VAULT_FILE_RE.flags) + ');',
    'var _VAULT_ALLOWED_ACTIONS = ' + JSON.stringify(VAULT_CLI_ALLOWED_ACTIONS) + ';',
    _getSecretGuardConfig.toString(),
    _stripSecretQuotes.toString(),
    _collapseSecretPosixPath.toString(),
    _normalizeSecretPathCandidate.toString(),
    _matchesSecretSegment.toString(),
    _matchesSecretCandidate.toString(),
    _matchesSecretPath.toString(),
    _execAlwaysOnSecretFilePath.toString(),
    'return _execAlwaysOnSecretFilePath(filePath);',
    '}'
  ].join('\n');
}

export {
  _execAlwaysOnSecretFilePath as isAlwaysOnSecretFilePath,
  _execAlwaysOnSecretGuardrails as checkAlwaysOnSecretGuardrails,
  buildAlwaysOnSecretGuardrailSource,
  buildAlwaysOnSecretFileCheckerSource
};
