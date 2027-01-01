/**
 * Pre-execution sensitive-shell classifier for harnesses whose PostToolUse hook
 * cannot natively replace built-in shell output before it reaches the model
 * (Cursor `postToolUse` is MCP-only; Command Code `PostToolUse` is advisory-only).
 *
 * For those harnesses, post-execution warnings or quarantine cannot retract
 * already-delivered shell stdout/stderr. Commands touching sensitive sources
 * MUST be refused fail-closed before execution unless routed through a
 * pre-model-sanitizing wrapper (`konoha leak-check --wrap -- <cmd>` or
 * `konoha vault run ...`).
 *
 * Layer: @konoha/primitives (zero runtime imports).
 */

export interface SensitiveShellViolation {
  category: 'pre_model_redaction';
  matched: string;
  reason: string;
}

const PRE_SANITIZED_WRAPPER_RE = /^(?:(?:sudo\s+|rtk(?:\s+-[A-Za-z-]+(?:\s+\S+)?)*\s+)*)(?:(?:node(?:\.exe)?\s+(?:["'][^"']*cli\.js["']|\S*cli\.js)|konoha(?:\.cmd|\.exe)?)\s+(?:leak-check\s+.*--wrap\b|vault\s+run\b))/i;

const SENSITIVE_SHELL_RULES: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: 'environment dump (env/printenv/export/set)',
    pattern: /(?:^|[;&|\r\n(]\s*)(?:(?:sudo|rtk)\s+)*(?:printenv(?:\s|$)|env(?:\s*$|\s+-|\s*[|;&>])|export(?:\s+-p|\s*$|\s*[|;&>])|set(?:\s*$|\s*[|;&>])|declare\s+-[A-Za-z]*[px]|compgen\s+-e\b)/i
  },
  {
    label: 'cloud/secret CLI inspection (kubectl/aws/gcloud/az/vault/gh/op/doppler/infisical)',
    pattern: /(?:^|[;&|\r\n(]\s*)(?:(?:sudo|rtk)\s+)*(?:kubectl\s+(?:get\s+secrets?|describe\s+secrets?|logs|exec|config\s+view)|helm\s+get\s+(?:values|all|manifest)|aws\s+(?:secretsmanager|ssm|sts|iam|logs|configure)|gcloud\s+(?:auth|secrets|logging|config)|az\s+(?:keyvault|account|monitor)|vault\s+(?:read|kv\s+get|token)|doppler\s+secrets|infisical\s+secrets|op\s+(?:read|item\s+get)|gh\s+auth\s+(?:token|status))/i
  },
  {
    label: 'container/host log or env inspection (docker/podman/journalctl/dmesg)',
    pattern: /(?:^|[;&|\r\n(]\s*)(?:(?:sudo|rtk)\s+)*(?:(?:docker|podman)\s+(?:inspect|logs|exec|config)|journalctl\b|dmesg\b|systemctl\s+show\b)/i
  },
  {
    label: 'database/cache CLI query (psql/mysql/redis-cli/mongosh/sqlite3)',
    pattern: /(?:^|[;&|\r\n(]\s*)(?:(?:sudo|rtk)\s+)*(?:psql|mysql|mariadb|redis-cli|mongosh|mongo|sqlite3|sqlcmd|clickhouse-client)\b/i
  },
  {
    label: 'network/API fetch (curl/wget/http/xh)',
    pattern: /(?:^|[;&|\r\n(]\s*)(?:(?:sudo|rtk)\s+)*(?:curl|wget|httpie|http|xh)\s+/i
  },
  {
    label: 'sensitive file/log/config inspection',
    pattern: /(?:^|[;&|\r\n(]\s*)(?:(?:sudo|rtk)\s+)*(?:cat|head|tail|less|more|bat|grep|egrep|fgrep|rg|awk|sed|jq|yq|strings|xxd|hexdump|base64|openssl)\b[^\r\n;&|]*(?:\/var\/log\/|\/etc\/|\.(?:log|sql|dump|bak|cfg|conf|ini|env|pem|key|p12|pfx|kubeconfig|netrc|pgpass|npmrc|pypirc)\b|(?:secret|token|cred|credential|password|passwd|auth|cookie|session|vault|kube|docker\/config))/i
  }
];

export function isPreSanitizedShellCommand(cmd: string): boolean {
  if (typeof cmd !== 'string') return false;
  const trimmed = cmd.trim();
  if (!trimmed) return false;
  // Never allow chained unsanitized commands after a wrapped invocation.
  if (/[;\r\n]|&&|\|\||`|\$\(/.test(trimmed)) return false;
  return PRE_SANITIZED_WRAPPER_RE.test(trimmed);
}

export function checkNonReplaceableShellCommand(
  cmd: string,
  clientLabel = 'This client'
): SensitiveShellViolation | null {
  if (typeof cmd !== 'string') return null;
  const trimmed = cmd.trim();
  if (!trimmed) return null;
  if (isPreSanitizedShellCommand(trimmed)) return null;

  for (const rule of SENSITIVE_SHELL_RULES) {
    if (rule.pattern.test(trimmed)) {
      return {
        category: 'pre_model_redaction',
        matched: rule.label,
        reason:
          `PRE-MODEL REDACTION REQUIRED (fail-closed): ${clientLabel} cannot natively replace built-in shell output before it reaches the model. ` +
          `Blocked sensitive shell command (${rule.label}) prior to execution. ` +
          'Safe alternative: wrap with `konoha leak-check --wrap -- <cmd>` (sanitizes stdout/stderr fail-closed before output), ' +
          'use `konoha vault run <alias> --tool <t> -- ...`, or use Konoha MCP tools.'
      };
    }
  }
  return null;
}

/**
 * Emit a standalone zero-dependency JS helper function string for generated
 * Cursor and Command Code hook scripts so both enforce identical fail-closed
 * pre-execution refusal without external imports.
 */
export function buildNonReplaceableShellGuardSource(): string {
  return `function konohaCheckNonReplaceableShellCommand(cmd, clientLabel) {
  if (typeof cmd !== 'string') return null;
  const trimmed = cmd.trim();
  if (!trimmed) return null;
  const label = clientLabel || 'This client';
  const isWrapped = !/[;\\r\\n]|&&|\\|\\||\`|\\$\\(/.test(trimmed)
    && /^(?:(?:sudo\\s+|rtk(?:\\s+-[A-Za-z-]+(?:\\s+\\S+)?)*\\s+)*)(?:(?:node(?:\\.exe)?\\s+(?:["'][^"']*cli\\.js["']|\\S*cli\\.js)|konoha(?:\\.cmd|\\.exe)?)\\s+(?:leak-check\\s+.*--wrap\\b|vault\\s+run\\b))/i.test(trimmed);
  if (isWrapped) return null;
  const rules = [
    { label: 'environment dump (env/printenv/export/set)', re: /(?:^|[;&|\\r\\n(]\\s*)(?:(?:sudo|rtk)\\s+)*(?:printenv(?:\\s|$)|env(?:\\s*$|\\s+-|\\s*[|;&>])|export(?:\\s+-p|\\s*$|\\s*[|;&>])|set(?:\\s*$|\\s*[|;&>])|declare\\s+-[A-Za-z]*[px]|compgen\\s+-e\\b)/i },
    { label: 'cloud/secret CLI inspection (kubectl/aws/gcloud/az/vault/gh/op/doppler/infisical)', re: /(?:^|[;&|\\r\\n(]\\s*)(?:(?:sudo|rtk)\\s+)*(?:kubectl\\s+(?:get\\s+secrets?|describe\\s+secrets?|logs|exec|config\\s+view)|helm\\s+get\\s+(?:values|all|manifest)|aws\\s+(?:secretsmanager|ssm|sts|iam|logs|configure)|gcloud\\s+(?:auth|secrets|logging|config)|az\\s+(?:keyvault|account|monitor)|vault\\s+(?:read|kv\\s+get|token)|doppler\\s+secrets|infisical\\s+secrets|op\\s+(?:read|item\\s+get)|gh\\s+auth\\s+(?:token|status))/i },
    { label: 'container/host log or env inspection (docker/podman/journalctl/dmesg)', re: /(?:^|[;&|\\r\\n(]\\s*)(?:(?:sudo|rtk)\\s+)*(?:(?:docker|podman)\\s+(?:inspect|logs|exec|config)|journalctl\\b|dmesg\\b|systemctl\\s+show\\b)/i },
    { label: 'database/cache CLI query (psql/mysql/redis-cli/mongosh/sqlite3)', re: /(?:^|[;&|\\r\\n(]\\s*)(?:(?:sudo|rtk)\\s+)*(?:psql|mysql|mariadb|redis-cli|mongosh|mongo|sqlite3|sqlcmd|clickhouse-client)\\b/i },
    { label: 'network/API fetch (curl/wget/http/xh)', re: /(?:^|[;&|\\r\\n(]\\s*)(?:(?:sudo|rtk)\\s+)*(?:curl|wget|httpie|http|xh)\\s+/i },
    { label: 'sensitive file/log/config inspection', re: /(?:^|[;&|\\r\\n(]\\s*)(?:(?:sudo|rtk)\\s+)*(?:cat|head|tail|less|more|bat|grep|egrep|fgrep|rg|awk|sed|jq|yq|strings|xxd|hexdump|base64|openssl)\\b[^\\r\\n;&|]*(?:\\/var\\/log\\/|\\/etc\\/|\\.(?:log|sql|dump|bak|cfg|conf|ini|env|pem|key|p12|pfx|kubeconfig|netrc|pgpass|npmrc|pypirc)\\b|(?:secret|token|cred|credential|password|passwd|auth|cookie|session|vault|kube|docker\\/config))/i }
  ];
  for (let i = 0; i < rules.length; i++) {
    if (rules[i].re.test(trimmed)) {
      return {
        category: 'pre_model_redaction',
        matched: rules[i].label,
        reason: 'PRE-MODEL REDACTION REQUIRED (fail-closed): ' + label + ' cannot natively replace built-in shell output before it reaches the model. Blocked sensitive shell command (' + rules[i].label + ') prior to execution. Safe alternative: wrap with \`konoha leak-check --wrap -- <cmd>\` (sanitizes stdout/stderr fail-closed before output), use \`konoha vault run <alias> --tool <t> -- ...\`, or use Konoha MCP tools.'
      };
    }
  }
  return null;
}`;
}
