/**
 * Shared standalone-safe PostToolUse / tool_result fail-closed sanitizer &
 * session quarantine latch snippet injected into all generated client hooks,
 * Pi/OMP extensions, and OpenCode plugins.
 *
 * Layer: @konoha/primitives (zero runtime imports; emitted source uses only
 * Node built-ins `fs`, `path`, `os`, `crypto` already imported by each host hook).
 */

export function buildPostToolSanitizerHelperSource(): string {
  return `
const KONOHA_POST_REDACTED = '[REDACTED]';
const KONOHA_POST_REDACTED_KEY = '[REDACTED_PRIVATE_KEY]';
const KONOHA_POST_PLACEHOLDER_RE = /^(?:\\[?(?:vault_)?redacted(?:_(?:private_key|secret|pii))?\\]?|\\*{2,}redacted\\*{2,}|<redacted>|\\[masked\\]|redacted|none|null|undefined|true|false|\\$\\{?[A-Za-z_][A-Za-z0-9_]*\\}?)$/i;
const KONOHA_POST_NON_SECRET_KEY_RE = /^(?:tokens?_(?:saved|used|budget|limit|count|total|input|output|cached|prompt|completion|ratio|savings|per_sec)|(?:input|output|cached|prompt|completion|total|max|min|saved)_tokens?|tokenizer|tokenize|commit_hash|git_hash|flow_hash|prompt_hash|content_hash|request_id|trace_id|span_id|correlation_id|session_id|task_id|dispatch_id|client_id|user_id|project_id|agent_id)$/;
const KONOHA_POST_NON_SECRET_SUFFIX_RE = /_(?:count|counts|saved|budget|limit|usage|stats|metrics|enabled|disabled|required|mode|status|state|kind|type|alias|aliases|names|path|paths|file|files|dir|dirs|fingerprint|fingerprints|length|size|ttl|at|ms|seconds|version|policy|policies|hits|findings|redacted|masked|verified|valid|ok|label|title|description|summary|hint|message|error|code|reason)$/;
const KONOHA_POST_SENSITIVE_KEY_RE = /(?:^|_)(?:api_?key|x_api_?key|secret_?key|private_?key|private_?key_?pem|access_?key|access_?key_?id|secret_?access_?key|signing_?key|encryption_?key|master_?key|ssh_?key|client_?key|tls_?key|consumer_?key|app_?key|password|passwd|passphrase|pwd|db_pass|redis_pass|smtp_pass|secret|secret_value|token|authorization|proxy_authorization|cookie|set_cookie|credential|credentials|dsn|connection_string|connectionstring)$/;
const KONOHA_POST_SIBLING_LABELS = new Set(['name', 'key', 'field', 'env', 'env_var', 'envVar', 'var', 'variable', 'header', 'param', 'parameter']);
const KONOHA_POST_SIBLING_VALUES = new Set(['value', 'val', 'raw', 'rawValue', 'raw_value', 'data', 'text', 'content', 'secret']);
const KONOHA_POST_NON_SECRET_COLON = new Set(['sha256', 'sha512', 'sha384', 'sha1', 'md5', 'blake2b', 'blake3', 'http', 'https', 'ftp', 'sftp', 'ssh', 'git', 'file', 'data', 'urn', 'mailto', 'tel', 'ws', 'wss', 'docker', 'oci', 'ghcr', 'npm', 'pnpm', 'node', 'ts', 'js', 'err', 'error', 'warn', 'info', 'debug', 'trace', 'span', 'req', 'sess', 'task', 'mcp', 'konoha', 'agent', 'client', 'child_spawn_verified', 'hmac-sha256', 'onnxruntime', 'provider', 'node_modules', 'package', 'module', 'stage', 'phase']);

function konohaPostResolveLatchDir() {
  if (typeof process !== 'undefined' && process.env && process.env.KONOHA_LEAK_LATCH_DIR && process.env.KONOHA_LEAK_LATCH_DIR.trim()) {
    return path.resolve(process.env.KONOHA_LEAK_LATCH_DIR.trim());
  }
  const kh = (typeof process !== 'undefined' && process.env && process.env.KONOHA_HOME && process.env.KONOHA_HOME.trim())
    ? path.resolve(process.env.KONOHA_HOME.trim())
    : path.join((typeof process !== 'undefined' && process.env && (process.env.HOME || process.env.USERPROFILE)) || os.homedir(), '.konoha');
  return path.join(kh, 'tmp', 'leak_latches');
}

function konohaPostFingerprintKey(latchDir) {
  if (typeof process !== 'undefined' && process.env && process.env.KONOHA_LEAK_FINGERPRINT_KEY && process.env.KONOHA_LEAK_FINGERPRINT_KEY.trim()) {
    return process.env.KONOHA_LEAK_FINGERPRINT_KEY.trim();
  }
  const keyPath = path.join(latchDir, '.fingerprint_key');
  try {
    fs.mkdirSync(latchDir, { recursive: true, mode: 0o700 });
    if (fs.existsSync(keyPath) && !fs.lstatSync(keyPath).isSymbolicLink()) {
      const existing = fs.readFileSync(keyPath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const fresh = crypto.randomBytes(32).toString('hex');
    try { fs.writeFileSync(keyPath, fresh + '\\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' }); return fresh; }
    catch (_) { if (fs.existsSync(keyPath)) return fs.readFileSync(keyPath, 'utf8').trim() || fresh; }
  } catch (_) { /* fallback below */ }
  return crypto.createHash('sha256').update('konoha-hook-hmac:' + String(process.pid) + ':' + latchDir).digest('hex');
}

function konohaPostLatchFilePath(sessionId) {
  const sid = String(sessionId || '').trim() || 'default';
  const dir = konohaPostResolveLatchDir();
  const digest = crypto.createHash('sha256').update(sid).digest('hex').slice(0, 32);
  return { dir, sid, filePath: path.join(dir, 'latch_' + digest + '.json') };
}

function konohaGetSessionLeakLatch(sessionId) {
  const info = konohaPostLatchFilePath(sessionId);
  if (!fs.existsSync(info.filePath)) return null;
  try {
    if (fs.lstatSync(info.filePath).isSymbolicLink()) throw new Error('symlink');
    const parsed = JSON.parse(fs.readFileSync(info.filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.sessionId !== 'string') throw new Error('corrupt');
    return parsed;
  } catch (_) {
    return { schemaVersion: 1, sessionId: info.sid, latchedAt: new Date().toISOString(), toolName: 'unknown', reason: 'corrupt_latch_file', findings: [] };
  }
}

function konohaLatchSessionOnLeak(sessionId, toolName, findings, reason) {
  const info = konohaPostLatchFilePath(sessionId);
  const safeFindings = (Array.isArray(findings) ? findings : []).map(function (f) {
    return {
      type: String((f && f.type) || 'unknown'),
      count: typeof (f && f.count) === 'number' && f.count > 0 ? Math.floor(f.count) : 1,
      timestamp: String((f && f.timestamp) || new Date().toISOString()),
      fingerprint: (f && typeof f.fingerprint === 'string' && f.fingerprint.indexOf('hmac-sha256:') === 0) ? f.fingerprint : 'hmac-sha256:unavailable'
    };
  });
  const prev = konohaGetSessionLeakLatch(info.sid);
  const record = {
    schemaVersion: 1,
    sessionId: info.sid,
    latchedAt: (prev && prev.latchedAt) || new Date().toISOString(),
    toolName: String(toolName || (prev && prev.toolName) || 'unknown'),
    reason: String(reason || 'credential_leak_detected'),
    findings: prev && Array.isArray(prev.findings) ? prev.findings.concat(safeFindings) : safeFindings
  };
  try {
    fs.mkdirSync(info.dir, { recursive: true, mode: 0o700 });
    if (fs.existsSync(info.filePath) && fs.lstatSync(info.filePath).isSymbolicLink()) return record;
    const tmp = info.filePath + '.tmp.' + process.pid + '.' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, info.filePath);
  } catch (_) { /* fail-closed response still emitted */ }
  return record;
}

function konohaPostIsSensitiveKey(rawKey) {
  const norm = String(rawKey || '').trim().toLowerCase().replace(/[\\s-]+/g, '_');
  if (!norm || KONOHA_POST_NON_SECRET_KEY_RE.test(norm) || KONOHA_POST_NON_SECRET_SUFFIX_RE.test(norm)) return false;
  return KONOHA_POST_SENSITIVE_KEY_RE.test(norm);
}

function konohaPostIsPlaceholder(val) {
  const t = String(val || '').trim();
  return !t || KONOHA_POST_PLACEHOLDER_RE.test(t);
}

function konohaPostEntropy(str) {
  const freq = {};
  for (let i = 0; i < str.length; i++) freq[str[i]] = (freq[str[i]] || 0) + 1;
  let h = 0;
  for (const k of Object.keys(freq)) { const p = freq[k] / str.length; h -= p * Math.log2(p); }
  return h;
}

function konohaPostFallbackSanitize(input, key, ts) {
  const map = {};
  let totalHits = 0;
  function record(type, raw) {
    const fp = 'hmac-sha256:' + crypto.createHmac('sha256', key).update(String(raw)).digest('hex');
    const mk = type + ':' + fp;
    if (map[mk]) map[mk].count += 1;
    else map[mk] = { type, count: 1, timestamp: ts, fingerprint: fp };
    totalHits += 1;
  }
  function scanStr(str, depth) {
    if (!str || typeof str !== 'string') return str;
    const trimmed = str.trim();
    if (depth < 12 && trimmed.length >= 2 && trimmed.length <= 524288 && (trimmed[0] === '{' || trimmed[0] === '[' || (trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"'))) {
      try {
        const parsed = JSON.parse(trimmed);
        const before = totalHits;
        if (parsed && typeof parsed === 'object') {
          const cleaned = walk(parsed, depth + 1, new WeakSet());
          if (totalHits > before) return JSON.stringify(cleaned);
          return str;
        }
        if (typeof parsed === 'string') {
          const inner = scanStr(parsed, depth + 1);
          if (totalHits > before) return JSON.stringify(inner);
          return str;
        }
      } catch (_) { /* continue regex scan */ }
    }
    let out = str;
    if (depth < 10 && out.indexOf('{\\\\"') !== -1) {
      out = out.replace(/\\{\\\\"[\\s\\S]{2,8192}?\\\\"\\}/g, function (seg) {
        const unesc = seg.replace(/\\\\"/g, '"').replace(/\\\\\\\\/g, '\\\\');
        const before = totalHits;
        const cleaned = scanStr(unesc, depth + 1);
        return totalHits > before ? cleaned.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') : seg;
      });
    }
    out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, function (m) { record('private_key', m); return KONOHA_POST_REDACTED_KEY; });
    out = out.replace(/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g, function (m) { record('jwt', m); return KONOHA_POST_REDACTED; });
    out = out.replace(/(?<![A-Za-z0-9_])(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-svcacct-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|sbp_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}|whsec_[A-Za-z0-9]{16,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|sq0csp-[A-Za-z0-9_-]{16,}|dop_v1_[a-f0-9]{32,}|shpat_[A-Fa-f0-9]{24,}|shpca_[A-Fa-f0-9]{24,}|shppa_[A-Fa-f0-9]{24,}|lin_api_[A-Za-z0-9]{20,}|dapi[a-f0-9]{32})(?![A-Za-z0-9_-])/g, function (m) { record('provider_token', m); return KONOHA_POST_REDACTED; });
    out = out.replace(/\\b(https?|wss?|postgres(?:ql)?|mysql|mariadb|redis|rediss|mongodb(?:\\+srv)?|amqp|amqps|ftp|sftp):\\/\\/([^:\\s/@"'<>]+):([^@\\s/"'<>]+)@/gi, function (m, s, u, p) { if (konohaPostIsPlaceholder(p)) return m; record('url_credential', u + ':' + p); return s + '://' + KONOHA_POST_REDACTED + '@'; });
    out = out.replace(/([?&](?:token|api[_-]?key|apikey|access_token|refresh_token|client_secret|secret|password|passwd|sig|signature)=)([^&\\s"'#<>]+)/gi, function (m, pfx, v, off, src) {
      if (konohaPostIsPlaceholder(v)) return m;
      if (/^[?&]sig=$/i.test(pfx) && /https?:\\/\\/(?:127\\.0\\.0\\.1|localhost)(?::\\d+)?\\/api\\/v1\\/hitl\\/picker\\?[^\\s"'<>]*$/i.test(src.slice(Math.max(0, off - 512), off))) return m;
      record('query_param_secret', v); return pfx + KONOHA_POST_REDACTED;
    });
    out = out.replace(/((?:^|[\\r\\n]\\s*)(?:proxy-)?authorization\\s*:\\s*(?:(?:bearer|basic|token|digest|apikey)\\s+)?)([^\\r\\n]+)/gim, function (m, pfx, v) { if (konohaPostIsPlaceholder(v)) return m; record('auth_header', v.trim()); return pfx + KONOHA_POST_REDACTED; });
    out = out.replace(/((?:^|[\\r\\n]\\s*)(?:set-cookie|cookie|x-api-key|x-auth-token)\\s*:\\s*)([^\\r\\n]+)/gim, function (m, pfx, v) { if (konohaPostIsPlaceholder(v)) return m; record('auth_header', v.trim()); return pfx + KONOHA_POST_REDACTED; });
    out = out.replace(/\\b(Bearer\\s+)([A-Za-z0-9._~+/=-]{8,})/gi, function (m, pfx, tok) { if (konohaPostIsPlaceholder(tok)) return m; if (tok.length < 16 && !(/[0-9._~+/=-]/.test(tok) || (/[A-Z]/.test(tok) && /[a-z]/.test(tok)))) return m; record('auth_header', tok); return pfx + KONOHA_POST_REDACTED; });
    out = out.replace(/(?<![A-Za-z0-9_/:.-])\\d{7,12}:[A-Za-z0-9_-]{30,60}(?![A-Za-z0-9_-])/g, function (m) { record('id_delimited_token', m); return KONOHA_POST_REDACTED; });
    out = out.replace(/(?<![A-Za-z0-9_/:."'-])([A-Za-z0-9][A-Za-z0-9_.-]{2,31}):([A-Za-z0-9_+=/~-]{16,})(?![A-Za-z0-9_./:-])/g, function (m, pfx, sec) {
      if (KONOHA_POST_NON_SECRET_COLON.has(pfx.toLowerCase()) || /\\.(?:ts|js|json|md|py|go|rs|ya?ml|txt|log|sh)$/i.test(pfx) || konohaPostIsPlaceholder(sec)) return m;
      if (/^[A-Za-z]+(?:[-_][A-Za-z]+)*$/.test(sec) || !/(?:\\d|[+/=])/.test(sec)) return m;
      const cls = Number(/[a-z]/.test(sec)) + Number(/[A-Z]/.test(sec)) + Number(/\\d/.test(sec)) + Number(/[_+=/~-]/.test(sec));
      if (cls < 2 || konohaPostEntropy(sec) < 3.2) return m;
      record('id_delimited_token', m); return KONOHA_POST_REDACTED;
    });
    out = out.replace(/("([^"\\\\]{1,64})"\\s*:\\s*)"((?:\\\\.|[^"\\\\]){4,})"/g, function (m, pfx, k, v) { if (!konohaPostIsSensitiveKey(k) || konohaPostIsPlaceholder(v)) return m; record('inline_secret_kv', v); return pfx + '"' + KONOHA_POST_REDACTED + '"'; });
    out = out.replace(/(\\\\"([^"\\\\]{1,64})\\\\"\\s*:\\s*\\\\")([^"\\\\]{4,})(\\\\")/g, function (m, pfx, k, v, sfx) { if (!konohaPostIsSensitiveKey(k) || konohaPostIsPlaceholder(v)) return m; record('inline_secret_kv', v); return pfx + KONOHA_POST_REDACTED + sfx; });
    out = out.replace(/(?<![A-Za-z0-9_.-])([A-Za-z_][A-Za-z0-9_]{1,63})=((?:"[^"\\r\\n]{4,}"|'[^'\\r\\n]{4,}'|[^\\s"'\`;&|<>]{4,}))/g, function (m, k, rv) {
      if (!konohaPostIsSensitiveKey(k)) return m;
      const q = (rv[0] === '"' && rv[rv.length - 1] === '"') || (rv[0] === "'" && rv[rv.length - 1] === "'") ? rv[0] : '';
      const un = q ? rv.slice(1, -1) : rv;
      if (konohaPostIsPlaceholder(un)) return m;
      record('inline_secret_kv', un); return q ? k + '=' + q + KONOHA_POST_REDACTED + q : k + '=' + KONOHA_POST_REDACTED;
    });
    return out;
  }
  function walk(val, depth, anc) {
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') return scanStr(val, depth);
    if (typeof val !== 'object') return val;
    if (anc.has(val)) return '[CIRCULAR]';
    if (depth >= 14) { const s = JSON.stringify(val); return s && scanStr(s, depth) !== s ? '[REDACTED_DEEP_VALUE]' : '[MAX_DEPTH]'; }
    anc.add(val);
    try {
      if (Array.isArray(val)) return val.map(function (it) { return walk(it, depth + 1, anc); });
      const entries = Object.entries(val);
      let sibSecret = false;
      for (const [k, v] of entries) { if (KONOHA_POST_SIBLING_LABELS.has(k) && typeof v === 'string' && konohaPostIsSensitiveKey(v)) { sibSecret = true; break; } }
      const out = {};
      for (const [k, v] of entries) {
        if (sibSecret && KONOHA_POST_SIBLING_VALUES.has(k) && typeof v === 'string' && !konohaPostIsPlaceholder(v)) { record('sensitive_pair', v); out[k] = KONOHA_POST_REDACTED; }
        else if (typeof v === 'string' && konohaPostIsSensitiveKey(k) && !konohaPostIsPlaceholder(v)) { record('sensitive_property', v); out[k] = KONOHA_POST_REDACTED; }
        else out[k] = walk(v, depth + 1, anc);
      }
      return out;
    } finally { anc.delete(val); }
  }
  const sanitized = walk(input, 0, new WeakSet());
  const findings = Object.values(map);
  return { sanitized, redacted: findings.length > 0, totalHits, findings };
}

function konohaPostLoadSharedSanitizer() {
  if (typeof require !== 'function') return null;
  const home = (typeof process !== 'undefined' && process.env && (process.env.HOME || process.env.USERPROFILE)) || os.homedir();
  const kh = (typeof process !== 'undefined' && process.env && process.env.KONOHA_HOME) ? path.resolve(process.env.KONOHA_HOME) : path.join(home, '.konoha');
  const cands = ['@konoha/primitives', path.join(kh, 'packages', 'primitives', 'dist', 'index.js'), path.join(kh, 'node_modules', '@konoha', 'primitives', 'dist', 'index.js')];
  for (let i = 0; i < cands.length; i++) {
    try {
      const m = require(cands[i]);
      if (m && typeof m.sanitizeToolResultFailClosed === 'function') return m.sanitizeToolResultFailClosed;
    } catch (_) { /* try next */ }
  }
  return null;
}

function konohaPostToolSanitize(ctx) {
  const ts = new Date().toISOString();
  const client = String((ctx && ctx.client) || 'unknown');
  const toolName = String((ctx && ctx.toolName) || 'unknown');
  const sessionId = String((ctx && ctx.sessionId) || '').trim() || (client + '_default');
  const latchDir = konohaPostResolveLatchDir();
  const fpKey = konohaPostFingerprintKey(latchDir);

  function buildResult(isFailClosed, isLeak, reason, findings) {
    const latch = konohaLatchSessionOnLeak(sessionId, toolName, findings, reason);
    const notice = {
      ok: false,
      fail_closed: true,
      quarantined: true,
      incident: isLeak ? 'credential_leak_detected' : 'sanitizer_fail_closed',
      reason,
      client,
      tool: toolName,
      session_id: sessionId,
      latched_at: latch.latchedAt,
      findings: latch.findings,
      timestamp: ts,
      guidance: 'Raw tool output was withheld and session quarantined. Inspect with \`konoha leak-check\`, rotate exposed secrets, and clear with \`konoha leak-check --clear-latch ' + sessionId + '\`.'
    };
    return { action: 'redact', failClosed: isFailClosed, leakDetected: isLeak, findings: latch.findings, notice, noticeText: JSON.stringify(notice) };
  }

  if (typeof process !== 'undefined' && process.env && process.env.KONOHA_RESULT_SANITIZER_DISABLED === '1') {
    return buildResult(true, false, 'sanitizer_disabled', []);
  }
  if (ctx && ctx.malformedInput) {
    return buildResult(true, false, 'malformed_hook_payload', []);
  }
  const rawOutput = ctx ? ctx.output : undefined;
  if (rawOutput === undefined || rawOutput === null || rawOutput === '') {
    return { action: 'allow', failClosed: false, leakDetected: false, findings: [], notice: null, noticeText: '' };
  }

  try {
    const shared = konohaPostLoadSharedSanitizer();
    if (shared) {
      const res = shared(rawOutput, { toolName, sessionId, fingerprintKey: fpKey, replaceOnLeak: true, timestamp: ts });
      if (!res || typeof res !== 'object') return buildResult(true, false, 'invalid_replacement_shape', []);
      if (res.failClosed) return buildResult(true, false, res.reason || 'sanitizer_fail_closed', res.findings || []);
      if (res.leakDetected) return buildResult(false, true, 'credential_leak_detected', res.findings || []);
      return { action: 'allow', failClosed: false, leakDetected: false, findings: [], notice: null, noticeText: '' };
    }
    const local = konohaPostFallbackSanitize(rawOutput, fpKey, ts);
    if (!local || typeof local.redacted !== 'boolean' || !Array.isArray(local.findings)) {
      return buildResult(true, false, 'invalid_replacement_shape', []);
    }
    if (local.redacted) return buildResult(false, true, 'credential_leak_detected', local.findings);
    return { action: 'allow', failClosed: false, leakDetected: false, findings: [], notice: null, noticeText: '' };
  } catch (_) {
    return buildResult(true, false, 'sanitizer_threw', []);
  }
}

function konohaBuildQuarantineBlockReason(latch, sessionId) {
  const sid = String((latch && latch.sessionId) || sessionId || 'default');
  return 'SESSION QUARANTINED (fail-closed): Tool execution is blocked because a credential leak or sanitizer failure occurred earlier in session "' + sid + '". Safe alternative: rotate exposed secrets, inspect local artifacts with \`konoha leak-check\`, and clear the latch with \`konoha leak-check --clear-latch ' + sid + '\`.';
}
`;
}
