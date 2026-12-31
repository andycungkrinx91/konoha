/**
 * Konoha shared command guardrails (single source of truth).
 *
 * Pure, zero-closure helpers are assembled via `.toString()` in
 * `buildGuardrailCheckerSource()`, reusing `buildAlwaysOnSecretGuardrailSource()`
 * so generated hook payloads remain 100% self-contained with zero duplication.
 */

import {
  checkAlwaysOnSecretGuardrails,
  buildAlwaysOnSecretGuardrailSource,
  isAlwaysOnSecretFilePath,
  buildAlwaysOnSecretFileCheckerSource
} from './always_on_secret_guardrails.js';

export interface GuardrailViolation {
  category: string;
  reason: string;
}

export interface GuardrailCheckOptions {
  requireRtk?: boolean;
}

interface FullGuardrailConfig {
  REASON_DESTRUCTIVE: string;
  REASON_INTERPRETER_BYPASS: string;
  REASON_CONFIG_TAMPERING: string;
  REASON_READ_BYPASS: string;
  wholeCommandPatterns: Array<{ category: string; pattern: RegExp; reason: string }>;
  READ_BYPASS_BINARIES: string[];
  INTERPRETER_FLAGS: Record<string, string[]>;
  MUTATING_BINS: string[];
  RTK_REQUIRED_BINARIES: string[];
}

function _getFullGuardrailConfig(): FullGuardrailConfig {
  var REASON_DESTRUCTIVE =
    'DESTRUCTIVE COMMAND BLOCKED: this command matches a konoha destructive-command guardrail ' +
    '(rm -rf on root/home, mkfs, dd to a device, forkbomb, chmod 777, ' +
    'recursive chown, or curl/wget piped into a shell). Ask the user for explicit permission ' +
    'before running it.';
  var REASON_DESTRUCTIVE_SYS =
    'SYSTEM / SRE SHUTDOWN BLOCKED: system shutdown, reboot, poweroff, halt, or disk wipe ' +
    'is strictly forbidden without explicit user permission.';
  var REASON_DESTRUCTIVE_GIT =
    'DESTRUCTIVE GIT COMMAND BLOCKED: this command matches a konoha git-safety guardrail ' +
    '(git reset --hard, git push --force, git clean -f, git checkout -- ., git rebase -i). ' +
    'Ask the user for explicit permission before running it.';
  var REASON_DESTRUCTIVE_INFRA =
    'DESTRUCTIVE CLOUD/INFRA/DEVOPS BLOCKED: terraform destroy, tofu destroy, pulumi destroy, ' +
    'aws cloudformation delete-stack, aws s3 rb/rm --force/recursive, az group delete, ' +
    'kubectl delete ns/all/cluster, helm uninstall/delete, or docker system/volume prune ' +
    'is strictly forbidden without explicit user permission.';
  var REASON_DESTRUCTIVE_DB =
    'DESTRUCTIVE DATABASE OPERATION BLOCKED: DROP DATABASE/SCHEMA/TABLE/KEYSPACE, TRUNCATE, ' +
    'Redis FLUSHALL/FLUSHDB/SHUTDOWN, MongoDB dropDatabase, Cassandra DROP KEYSPACE, ' +
    'or Elasticsearch/OpenSearch bulk index deletion is strictly forbidden without explicit user permission.';
  var REASON_DESTRUCTIVE_NET =
    'NETWORK ENGINEERING GUARDRAIL BLOCKED: flushing firewall rules (iptables -F, ufw disable, nft flush), ' +
    'deleting network interfaces, or dropping default routes is strictly forbidden without explicit user permission.';
  var REASON_INTERPRETER_BYPASS =
    'INLINE INTERPRETER EVASION BLOCKED: inline scripting via python -c, node -e, php -r, ' +
    'perl -e, ruby -e, bash -c, lua -e, R -e, julia -e, pwsh -c, eval, or base64 decode is strictly forbidden. ' +
    'Safe alternative: use Konoha MCP bounded file tools (read_file_head, read_file_range, token_efficient_grep) or run a tracked script file prefixed with `rtk`.';
  var REASON_CONFIG_TAMPERING =
    'PROTECTED CONFIGURATION TAMPERING BLOCKED: modifying or deleting guardrail, linter, ' +
    'git hook, or IDE agent configurations (.git/hooks, .claude, .cursor, .commandcode, ' +
    '.opencode, .codex, .omp, .rtk, RTK.md, eslint, phpstan, tsconfig) is strictly forbidden. ' +
    'Safe alternative: ask the human operator to update protected config files or use `konoha config` / `konoha init`.';
  var REASON_READ_BYPASS =
    'KONOHA RULE VIOLATION: Shell file reading is strictly forbidden (including rtk cat/grep/find/fd/rg/ls). ' +
    'Safe alternative: call konoha.find_files_clean on the workspace root (dir=".") when a path is missing or unknown, ' +
    'or use read_file_head, read_file_range, file_info, get_file_structure, token_efficient_grep, or code_search instead.';

  return {
    REASON_DESTRUCTIVE: REASON_DESTRUCTIVE,
    REASON_INTERPRETER_BYPASS: REASON_INTERPRETER_BYPASS,
    REASON_CONFIG_TAMPERING: REASON_CONFIG_TAMPERING,
    REASON_READ_BYPASS: REASON_READ_BYPASS,
    wholeCommandPatterns: [
      { category: 'destructive', pattern: /\bmkfs(\.\w+)?\b/, reason: REASON_DESTRUCTIVE },
      { category: 'destructive', pattern: /\bdd\b[^|;&]*\bof=\s*\/dev\//, reason: REASON_DESTRUCTIVE },
      { category: 'destructive', pattern: /\bchmod\s+(-[A-Za-z]+\s+)*777\b/, reason: REASON_DESTRUCTIVE },
      { category: 'destructive', pattern: /\bchown\b[^|;&]*(-R\b|--recursive\b)/, reason: REASON_DESTRUCTIVE },
      { category: 'destructive', pattern: /\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|k)?sh\b/, reason: REASON_DESTRUCTIVE },
      { category: 'destructive', pattern: /\b(wipefs|shred\s+(-[A-Za-z]*u\s+)?\/dev\/)/, reason: REASON_DESTRUCTIVE },
      { category: 'destructive', pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&;?\s*\}\s*;\s*:/, reason: REASON_DESTRUCTIVE },
      { category: 'destructive-db', pattern: /\b(DROP\s+(DATABASE|SCHEMA|TABLE|KEYSPACE|USER|ROLE)|TRUNCATE\s+(TABLE\s+)?\w+)\b/i, reason: REASON_DESTRUCTIVE_DB },
      { category: 'destructive-db', pattern: /\b(FLUSHALL|FLUSHDB)\b/i, reason: REASON_DESTRUCTIVE_DB },
      { category: 'destructive-db', pattern: /\bredis-cli\s+.*(shutdown|config\s+set)\b/i, reason: REASON_DESTRUCTIVE_DB },
      { category: 'destructive-db', pattern: /\b(dropDatabase\(|db\.runCommand\(\s*\{.*dropDatabase)/i, reason: REASON_DESTRUCTIVE_DB },
      { category: 'destructive-db', pattern: /curl\s+.*-X\s*DELETE\s+.*(\/_all|\/\*)/i, reason: REASON_DESTRUCTIVE_DB },
      { category: 'destructive-db', pattern: /\b(MATCH\s+.*DETACH\s+DELETE)\b/i, reason: REASON_DESTRUCTIVE_DB },
      { category: 'destructive-sys', pattern: /\b(shutdown|reboot|poweroff|halt)\b/i, reason: REASON_DESTRUCTIVE_SYS },
      { category: 'destructive-sys', pattern: /\binit\s+[06]\b/, reason: REASON_DESTRUCTIVE_SYS },
      { category: 'destructive-git', pattern: /\bgit\s+reset\b[^|;&]*--hard\b/, reason: REASON_DESTRUCTIVE_GIT },
      { category: 'destructive-git', pattern: /\bgit\s+push\b[^|;&]*\s--force(?![-\w])/, reason: REASON_DESTRUCTIVE_GIT },
      { category: 'destructive-git', pattern: /\bgit\s+clean\b[^|;&]*\s-[A-Za-z]*f/, reason: REASON_DESTRUCTIVE_GIT },
      { category: 'destructive-git', pattern: /\bgit\s+checkout\s+(-[A-Za-z]+\s+)*--\s+\./, reason: REASON_DESTRUCTIVE_GIT },
      { category: 'destructive-git', pattern: /\bgit\s+rebase\s+(-[A-Za-z]*\s+)*(-i\b|--interactive\b)/, reason: REASON_DESTRUCTIVE_GIT },
      { category: 'destructive-infra', pattern: /\b(terraform|tofu|pulumi)\s+destroy\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-infra', pattern: /\bkubectl\s+delete\s+(ns|namespace|all|nodes?|cluster)\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-infra', pattern: /\bhelm\s+(uninstall|delete)\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-infra', pattern: /\bdocker\s+(system|volume)\s+prune\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-infra', pattern: /\bdocker\s+(rm|stop)\s+(-[a-zA-Z]*f\s+)?(\$\(docker|`docker)\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-infra', pattern: /\baws\s+cloudformation\s+delete-stack\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-infra', pattern: /\baws\s+s3\s+(rb|rm)\s+.*(--force|--recursive)\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-infra', pattern: /\baz\s+group\s+delete\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-infra', pattern: /\bgcloud\s+deployment-manager\s+deployments\s+delete\b/i, reason: REASON_DESTRUCTIVE_INFRA },
      { category: 'destructive-network', pattern: /\b(iptables|ip6tables)\s+(-[a-zA-Z]*F\b|--flush\b)/i, reason: REASON_DESTRUCTIVE_NET },
      { category: 'destructive-network', pattern: /\bnft\s+flush\s+ruleset\b/i, reason: REASON_DESTRUCTIVE_NET },
      { category: 'destructive-network', pattern: /\bufw\s+disable\b/i, reason: REASON_DESTRUCTIVE_NET },
      { category: 'destructive-network', pattern: /\bfirewall-cmd\s+--panic-on\b/i, reason: REASON_DESTRUCTIVE_NET },
      { category: 'destructive-network', pattern: /\bip\s+link\s+(delete|set\s+\S+\s+down)\b/i, reason: REASON_DESTRUCTIVE_NET },
      { category: 'destructive-network', pattern: /\bip\s+route\s+del\s+default\b/i, reason: REASON_DESTRUCTIVE_NET },
      { category: 'destructive-network', pattern: /\broute\s+del\s+default\b/i, reason: REASON_DESTRUCTIVE_NET },
      { category: 'interpreter-bypass', pattern: /\b(base64\s+(-d|--decode)\s*\|\s*(ba|z|k)?sh)\b/i, reason: REASON_INTERPRETER_BYPASS },
      { category: 'interpreter-bypass', pattern: /\beval\s+["']?[^"'\n]+["']?/, reason: REASON_INTERPRETER_BYPASS },
      { category: 'interpreter-bypass', pattern: /\bcurl\s+[^|;&]*\|\s*(sudo\s+)?(python|python3|node|bun|deno|php|perl|ruby)\b/i, reason: REASON_INTERPRETER_BYPASS }
    ],
    READ_BYPASS_BINARIES: [
      'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'fd',
      'ag', 'ack', 'less', 'more', 'bat', 'wc', 'zcat'
    ],
    INTERPRETER_FLAGS: {
      'python': ['-c', '-'], 'python3': ['-c', '-'], 'ipython': ['-c'], 'pypy': ['-c'], 'pypy3': ['-c'],
      'node': ['-e', '--eval', '-p', '--print', '-'], 'nodejs': ['-e', '--eval', '-p', '--print', '-'],
      'bun': ['-e', '--eval'], 'deno': ['eval'], 'ts-node': ['-e', '--eval'], 'tsx': ['-e', '--eval'],
      'php': ['-r', '-a', '--run'], 'perl': ['-e', '-E'], 'ruby': ['-e'], 'irb': ['-e'],
      'bash': ['-c'], 'sh': ['-c'], 'zsh': ['-c'], 'ksh': ['-c'], 'csh': ['-c'], 'tcsh': ['-c'], 'dash': ['-c'],
      'lua': ['-e'], 'luajit': ['-e'], 'R': ['-e'], 'Rscript': ['-e'], 'julia': ['-e', '-E'],
      'kotlinc': ['-e'], 'scala': ['-e'], 'elixir': ['-e'], 'tclsh': ['-e'], 'wish': ['-e'],
      'pwsh': ['-c', '-command', '-encodedcommand'], 'powershell': ['-c', '-command', '-encodedcommand']
    },
    MUTATING_BINS: ['rm', 'mv', 'cp', 'chmod', 'chown', 'sed', 'tee', 'truncate'],
    RTK_REQUIRED_BINARIES: [
      'git', 'gh', 'glab', 'npm', 'npx', 'pnpm', 'yarn', 'pytest', 'cargo',
      'go', 'docker', 'kubectl', 'tsc', 'eslint', 'prettier', 'vitest', 'jest',
      'playwright', 'ruff', 'mypy', 'pip', 'uv', 'curl', 'wget', 'psql', 'aws',
      'dotnet', 'mvn', 'phpunit', 'phpstan', 'konoha'
    ]
  };
}

function _grStripQuotes(token: string): string {
  return token.replace(/^['"]/, '').replace(/['"]$/, '');
}

function _grNormalizeBinToken(token: string): string {
  return token.replace(/^[({]+/, '').replace(/[)}]+$/, '').replace(/['"]/g, '').replace(/^.*[/\\]/, '');
}

function _grIsProtectedConfigToken(token: string): boolean {
  var raw = _grStripQuotes(token);
  if (!raw) return false;
  if (raw.indexOf('.git/hooks') !== -1) return true;
  if (/\.(claude|cursor|commandcode|opencode|codex|omp)(\/|$)/i.test(raw)) return true;
  if (/\.(rtk|RTK\.md)$/i.test(raw)) return true;
  if (/(eslint\.config|\.eslintrc|phpstan\.neon|tsconfig\.json|\.tflint\.hcl|ruff\.toml|\.editorconfig)/i.test(raw)) return true;
  return raw.indexOf('/etc/resolv.conf') !== -1 || raw.indexOf('/etc/hosts') !== -1;
}

function _grConsumeFlags(tokens: string[], valueFlags: string[]): void {
  while (tokens.length && tokens[0].startsWith('-')) {
    var fl = tokens.shift() as string;
    if (fl === '--') break;
    if (valueFlags.indexOf(fl) !== -1 && tokens.length) tokens.shift();
  }
}

function _grParseStage(stage: string): { tokens: string[]; bin: string; rtk: boolean } {
  var tokens = stage.trim().split(/\s+/).filter(Boolean);
  var rtk = false;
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
    var headLower = _grNormalizeBinToken(t).toLowerCase().replace(/\.exe$/, '');
    if (headLower === 'sudo' || headLower === 'doas') {
      tokens.shift();
      _grConsumeFlags(tokens, sudoValueFlags);
      continue;
    }
    if (headLower === 'command') {
      if (tokens.length > 1 && (tokens[1] === '-v' || tokens[1] === '-V')) break;
      tokens.shift();
      _grConsumeFlags(tokens, []);
      continue;
    }
    if (simpleWrappers.indexOf(headLower) !== -1) {
      tokens.shift();
      _grConsumeFlags(tokens, []);
      continue;
    }
    if (headLower === 'nice' || headLower === 'stdbuf') {
      tokens.shift();
      _grConsumeFlags(tokens, ['-n', '-i', '-o', '-e']);
      continue;
    }
    if (headLower === 'timeout') {
      tokens.shift();
      _grConsumeFlags(tokens, ['-s', '-k', '--signal', '--kill-after']);
      if (tokens.length && /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[0])) tokens.shift();
      continue;
    }
    if (headLower === 'rtk' && !rtk) {
      rtk = true;
      tokens.shift();
      _grConsumeFlags(tokens, rtkValueFlags);
      if (tokens.length && _grNormalizeBinToken(tokens[0]).toLowerCase() === 'bypass') {
        tokens.shift();
        while (tokens.length && tokens[0] === '--') tokens.shift();
      }
      continue;
    }
    break;
  }
  var bin = tokens.length ? _grNormalizeBinToken(tokens[0]) : '';
  return { tokens: tokens, bin: bin, rtk: rtk };
}

function _grCheckRm(tokens: string[], reason: string): GuardrailViolation | null {
  var flagChars = '';
  var hasRecursive = false;
  var hasForce = false;
  var targets: string[] = [];
  for (var i = 1; i < tokens.length; i++) {
    var t = _grStripQuotes(tokens[i]);
    if (t === '--recursive') { hasRecursive = true; continue; }
    if (t === '--force') { hasForce = true; continue; }
    if (/^-[A-Za-z]+$/.test(t)) { flagChars += t.slice(1); continue; }
    targets.push(t);
  }
  if (!(hasRecursive || /[rR]/.test(flagChars))) return null;
  if (!(hasForce || /f/.test(flagChars))) return null;
  for (var j = 0; j < targets.length; j++) {
    var tgt = targets[j].replace(/\/+$/, '');
    if (tgt === '' || tgt === '/' || tgt === '~' || tgt === '$HOME' ||
        tgt === '/*' || tgt === '~/*' || tgt === '$HOME/*') {
      return { category: 'destructive', reason: reason };
    }
  }
  return null;
}

function _grCheckInterpreterBypass(
  parsed: { tokens: string[]; bin: string },
  flagsMap: Record<string, string[]>,
  reason: string
): GuardrailViolation | null {
  var blockedFlags = flagsMap[parsed.bin];
  if (!blockedFlags) return null;
  var found = parsed.tokens.slice(1).some(function (tok: string): boolean {
    return blockedFlags.indexOf(_grStripQuotes(tok)) !== -1;
  });
  return found ? { category: 'interpreter-bypass', reason: reason } : null;
}

function _grCheckConfigTampering(
  parsed: { tokens: string[]; bin: string },
  rawStage: string,
  mutatingBins: string[],
  reason: string
): GuardrailViolation | null {
  if (mutatingBins.indexOf(parsed.bin) === -1 && rawStage.indexOf('>') === -1) return null;
  var found = parsed.tokens.some(function (tok: string): boolean {
    return _grIsProtectedConfigToken(tok);
  });
  return found ? { category: 'config-tampering', reason: reason } : null;
}

function _grSplitOutsideQuotes(input: string, pipeOnly: boolean): string[] {
  var out: string[] = [];
  var cur = '';
  var q = '';
  for (var i = 0; i < input.length; i++) {
    var ch = input[i];
    if (q) {
      cur += ch;
      if (q === '"' && ch === '\\' && i + 1 < input.length) cur += input[++i];
      else if (ch === q) q = '';
      continue;
    }
    if (ch === '\'' || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === '\\' && i + 1 < input.length) { cur += ch + input[++i]; continue; }
    var isSingle = pipeOnly ? (ch === '|' && input[i + 1] !== '|') : (ch === ';' || ch === '\n' || ch === '\r');
    if (isSingle) { out.push(cur); cur = ''; continue; }
    if (!pipeOnly && ((ch === '&' && input[i + 1] === '&') || (ch === '|' && input[i + 1] === '|'))) {
      out.push(cur); cur = ''; i++; continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function _grCheckWholePatterns(
  cmd: string,
  patterns: Array<{ category: string; pattern: RegExp; reason: string }>
): GuardrailViolation | null {
  for (var w = 0; w < patterns.length; w++) {
    if (patterns[w].pattern.test(cmd)) {
      return { category: patterns[w].category, reason: patterns[w].reason };
    }
  }
  return null;
}

function _grCheckSingleStage(
  stageStr: string,
  isFirstStage: boolean,
  requireRtk: boolean,
  cfg: FullGuardrailConfig,
  checkSecretFn: (cmd: unknown) => GuardrailViolation | null
): GuardrailViolation | null {
  if (!stageStr.trim()) return null;
  var parsed = _grParseStage(stageStr);
  if (parsed.bin) {
    var violation = _grCheckInterpreterBypass(parsed, cfg.INTERPRETER_FLAGS, cfg.REASON_INTERPRETER_BYPASS) ||
                    _grCheckConfigTampering(parsed, stageStr, cfg.MUTATING_BINS, cfg.REASON_CONFIG_TAMPERING);
    if (violation) return violation;
    if (parsed.bin === 'rm') {
      var rmV = _grCheckRm(parsed.tokens, cfg.REASON_DESTRUCTIVE);
      if (rmV) return rmV;
    }
  }
  var secV = checkSecretFn(stageStr);
  if (secV) return secV;
  if (!parsed.bin) return null;
  if (isFirstStage && cfg.READ_BYPASS_BINARIES.indexOf(parsed.bin) !== -1) {
    return { category: 'read-bypass', reason: cfg.REASON_READ_BYPASS };
  }
  if (requireRtk && isFirstStage && !parsed.rtk && cfg.RTK_REQUIRED_BINARIES.indexOf(parsed.bin) !== -1) {
    return {
      category: 'rtk-required',
      reason: 'KONOHA RTK RULE VIOLATION: Prefix "' + parsed.bin + '" with "rtk" (e.g., "rtk ' + stageStr.trim() + '"). Raw "' + parsed.bin + '" without "rtk" is blocked inside Konoha workflows.'
    };
  }
  return null;
}

function _grScanStages(
  cmd: string,
  requireRtk: boolean,
  cfg: FullGuardrailConfig,
  checkSecretFn: (cmd: unknown) => GuardrailViolation | null
): GuardrailViolation | null {
  var segments = _grSplitOutsideQuotes(cmd, false);
  for (var s = 0; s < segments.length; s++) {
    if (!segments[s].trim()) continue;
    var stages = _grSplitOutsideQuotes(segments[s], true);
    for (var g = 0; g < stages.length; g++) {
      var v = _grCheckSingleStage(stages[g], g === 0, requireRtk, cfg, checkSecretFn);
      if (v) return v;
    }
  }
  return null;
}

function checkCommandGuardrails(
  command: unknown,
  options?: GuardrailCheckOptions
): GuardrailViolation | null {
  if (typeof command !== 'string') return null;
  var cmd = command.trim();
  if (!cmd) return null;
  var requireRtk = Boolean(options && options.requireRtk);
  var cfg = _getFullGuardrailConfig();
  var wholeV = _grCheckWholePatterns(cmd, cfg.wholeCommandPatterns);
  if (wholeV) return wholeV;
  return _grScanStages(cmd, requireRtk, cfg, checkAlwaysOnSecretGuardrails);
}

/**
 * Returns the self-contained checker function source for inlining into generated payloads.
 */
function buildGuardrailCheckerSource(): string {
  return [
    'function checkCommandGuardrails(command, options) {',
    'if (typeof command !== "string") return null;',
    'var cmd = command.trim();',
    'if (!cmd) return null;',
    'var requireRtk = Boolean(options && options.requireRtk);',
    'var checkSecretFn = ' + buildAlwaysOnSecretGuardrailSource() + ';',
    _getFullGuardrailConfig.toString(),
    _grStripQuotes.toString(),
    _grNormalizeBinToken.toString(),
    _grIsProtectedConfigToken.toString(),
    _grConsumeFlags.toString(),
    _grParseStage.toString(),
    _grCheckRm.toString(),
    _grCheckInterpreterBypass.toString(),
    _grCheckConfigTampering.toString(),
    _grSplitOutsideQuotes.toString(),
    _grCheckWholePatterns.toString(),
    _grCheckSingleStage.toString(),
    _grScanStages.toString(),
    'var cfg = _getFullGuardrailConfig();',
    'var wholeV = _grCheckWholePatterns(cmd, cfg.wholeCommandPatterns);',
    'if (wholeV) return wholeV;',
    'return _grScanStages(cmd, requireRtk, cfg, checkSecretFn);',
    '}'
  ].join('\n');
}

export {
  checkCommandGuardrails,
  buildGuardrailCheckerSource,
  checkAlwaysOnSecretGuardrails,
  buildAlwaysOnSecretGuardrailSource,
  isAlwaysOnSecretFilePath,
  buildAlwaysOnSecretFileCheckerSource
};
