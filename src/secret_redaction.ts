'use strict';

/**
 * Redact common secret patterns in payload strings written to disk.
 * Protects against accidental exfiltration via payload logs when
 * logRequests=true is enabled.
 */
function redactSecrets(str: string): string;
function redactSecrets<T>(str: T): T;
function redactSecrets(str: unknown): unknown {
  if (typeof str !== 'string') return str;
  return str
    .replace(/((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\b(https?|wss?|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?|amqp):\/\/[^:\s/@]+:[^@\s/]+@/gi, '$1://[REDACTED]@')
    .replace(/([?&](?:token|api[_-]?key|apikey|access_token|refresh_token|client_secret|secret|password)=)[^&\s"'#]+/gi, '$1[REDACTED]')
    .replace(/("(?:api[_-]?key|x-api-key|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|session[_-]?token|authorization|password|secret|private[_-]?key|credential|dsn|connection[_-]?string)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"');
}

/** Recursively redact sensitive keys and secret-bearing strings from a JSON-compatible value */
function redactPayloadKeys(obj: unknown): unknown {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return redactSecrets(obj);
  if (typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(redactPayloadKeys);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const lk = k.toLowerCase();
    if (lk.match(/(api.?key|password|secret|auth_|bearer|credential|token|authorization|x-api|private[_-]?key|dsn|connection.?string)/)) {
      out[k] = '***REDACTED***';
    } else {
      out[k] = redactPayloadKeys(v);
    }
  }
  return out;
}

export { redactSecrets, redactPayloadKeys };
