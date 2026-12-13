/**
 * Redact common secret patterns in payload strings and objects before disk logging.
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
    .replace(/("(?:api[_-]?key|x-api-key|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|session[_-]?token|authorization|password|secret|private[_-]?key|credential|dsn|connection[_-]?string)"\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"[REDACTED]"');
}

/** Recursively redact sensitive keys and secret-bearing strings from a JSON-compatible value. */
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

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function _encodeUtf8(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
        i += 1;
        continue;
      }
      out.push(0xef, 0xbf, 0xbd);
    } else if (code >= 0xd800 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

function _toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += has1 ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : '=';
    out += has2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
  }
  return out;
}

function _toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/** Overwrite a Buffer or Uint8Array with zero bytes in place. */
function zeroBuffer(buf: Uint8Array | null | undefined): void {
  if (!buf || typeof buf.fill !== 'function') return;
  buf.fill(0);
}

/** Overwrite any number of Buffers or Uint8Arrays with zero bytes in place. */
function zeroBuffers(...bufs: Array<Uint8Array | null | undefined>): void {
  for (const buf of bufs) {
    zeroBuffer(buf);
  }
}

function _addVariant(variants: Set<string>, candidate: string): void {
  if (candidate && candidate.length >= 4) {
    variants.add(candidate);
  }
}

function _addEncodedVariants(variants: Set<string>, value: string): void {
  if (value.length < 4) return;
  const bytes = _encodeUtf8(value);
  _addVariant(variants, value);
  const jsonEscaped = JSON.stringify(value).slice(1, -1);
  if (jsonEscaped !== value) {
    _addVariant(variants, jsonEscaped);
  }
  const urlEnc = encodeURIComponent(value);
  _addVariant(variants, urlEnc);
  const urlPlus = urlEnc.replace(/%20/g, '+');
  if (urlPlus !== urlEnc) {
    _addVariant(variants, urlPlus);
  }
  const urlEncLower = urlEnc.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
  if (urlEncLower !== urlEnc) {
    _addVariant(variants, urlEncLower);
    const urlPlusLower = urlEncLower.replace(/%20/g, '+');
    if (urlPlusLower !== urlEncLower) {
      _addVariant(variants, urlPlusLower);
    }
  }
  const b64 = _toBase64(bytes);
  _addVariant(variants, b64);
  const b64NoPad = b64.replace(/=+$/, '');
  if (b64NoPad.length >= 6) {
    _addVariant(variants, b64NoPad);
    _addVariant(variants, b64NoPad.replace(/\+/g, '-').replace(/\//g, '_'));
  }
  if (value.length >= 6) {
    const hex = _toHex(bytes);
    _addVariant(variants, hex);
    _addVariant(variants, hex.toUpperCase());
  }
}

function _addMultilineVariants(variants: Set<string>, secret: string): void {
  if (!secret.includes('\n') && !secret.includes('\r')) return;
  const lf = secret.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const crlf = lf.replace(/\n/g, '\r\n');
  _addVariant(variants, lf);
  _addVariant(variants, crlf);
  for (const rawLine of lf.split('\n')) {
    const line = rawLine.trim();
    if (line.length >= 12) {
      variants.add(line);
    }
  }
}

function _collectSecretVariants(secrets: readonly string[]): string[] {
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length < 4) continue;
    const trimmed = secret.trim();
    _addEncodedVariants(variants, secret);
    if (trimmed !== secret && trimmed.length >= 4) {
      _addEncodedVariants(variants, trimmed);
    }
    _addMultilineVariants(variants, secret);
  }
  return Array.from(variants).sort((a, b) => b.length - a.length);
}

/**
 * Exact two-way secret scrubber: removes raw, trimmed, URL-encoded, base64/base64url,
 * hex (lower/upper), and multi-line PEM/kubeconfig variants of known secrets, then chains regex redaction.
 */
function scrubExactSecrets(
  text: string,
  secrets: readonly string[]
): { text: string; hits: number } {
  if (typeof text !== 'string' || !text) {
    return { text: typeof text === 'string' ? text : '', hits: 0 };
  }
  const variants = Array.isArray(secrets) && secrets.length > 0
    ? _collectSecretVariants(secrets)
    : [];
  let sentinel = '\uE000\uE001\uE002\uE003';
  let nonce = 0;
  while (
    text.includes(sentinel)
    || variants.some((v) => v.includes(sentinel) || sentinel.includes(v))
  ) {
    nonce += 1;
    sentinel = `\uE000${nonce.toString(36)}\uE001\uE002\uE003`;
  }
  let scrubbed = text;
  let hits = 0;
  for (const variant of variants) {
    if (!scrubbed.includes(variant)) continue;
    const parts = scrubbed.split(variant);
    hits += parts.length - 1;
    scrubbed = parts.join(sentinel);
  }
  if (hits > 0) {
    scrubbed = scrubbed.split(sentinel).join('[VAULT_REDACTED]');
  }
  const finalText = redactSecrets(scrubbed);
  if (finalText !== scrubbed) {
    hits += 1;
  }
  return { text: finalText, hits };
}

export { redactSecrets, redactPayloadKeys, scrubExactSecrets, zeroBuffer, zeroBuffers };
