/**
 * Anti-exfiltration argument parser and SSRF target extractor for curl
 * invocations inside the Konoha Credentials Vault broker.
 */

'use strict';

import { checkRawUrlSafety } from './ssrf.js';

const CURL_SAFE_BOOL_SHORT = new Set<string>(['s', 'S', 'f', 'g', 'G', 'I', 'l', 'N', 'q', '0', '1', '2', '4', '6']);
const CURL_SAFE_VALUE_SHORT = new Set<string>(['X', 'H', 'd', 'F', 'A', 'e', 'm', 'r']);
const CURL_BLOCKED_SHORT = new Set<string>(['v', 'i', 'D', 'K', 'T', 'L', 'w', 'x', 'u', 'b', 'o', 'O', 'J', 'c', 'n', 'k', 'E']);

const CURL_SAFE_BOOL_LONG = new Set<string>([
  '--silent', '--show-error', '--fail', '--fail-with-body', '--globoff', '--get', '--head',
  '--no-buffer', '--ipv4', '--ipv6', '--compressed', '--http1.1', '--http2', '--tr-encoding',
  '--raw', '--no-alpn', '--no-npn'
]);

const CURL_SAFE_VALUE_LONG = new Set<string>([
  '--request', '--header', '--data', '--data-raw', '--data-binary', '--data-ascii',
  '--data-urlencode', '--form', '--form-string', '--json', '--user-agent', '--referer',
  '--max-time', '--connect-timeout', '--range', '--url', '--retry', '--retry-delay',
  '--retry-max-time', '--limit-rate', '--expect100-timeout', '--keepalive-time',
  '--speed-limit', '--speed-time'
]);

const CURL_BLOCKED_EXACT = new Set<string>([
  '-v', '--verbose', '--trace', '--trace-ascii', '--trace-config',
  '-D', '--dump-header', '-i', '--include', '-K', '--config',
  '-T', '--upload-file', '-w', '--write-out',
  '-L', '--location', '--location-trusted', '--next', '-:', ':',
  '-x', '--proxy', '--socks4', '--socks4a', '--socks5', '--socks5-hostname', '--preproxy',
  '--resolve', '--connect-to', '--doh-url', '--unix-socket', '--abstract-unix-socket', '--request-target',
  '-u', '--user', '-b', '--cookie', '--oauth2-bearer',
  '-o', '--output', '-O', '--remote-name', '--remote-name-all', '-J', '--remote-header-name',
  '--output-dir', '-c', '--cookie-jar', '--stderr', '--alt-svc', '--hsts', '--etag-save',
  '-n', '--netrc', '--netrc-optional', '--netrc-file',
  '-k', '--insecure', '--cacert', '--capath', '--cert', '--key',
  '--dns-servers', '--interface', '--proto', '--proto-redir', '--proto-default', '--max-redirs',
  '--libcurl', '--ssl-no-revoke', '--doh-insecure', '--proxy-insecure'
]);

const CURL_BLOCKED_PREFIXES = [
  '--trace=', '--trace-ascii=', '--trace-config=', '--config=', '--dump-header=',
  '--upload-file=', '--write-out=', '--proxy=', '--socks4=', '--socks4a=', '--socks5=',
  '--socks5-hostname=', '--preproxy=', '--resolve=', '--connect-to=', '--doh-url=',
  '--unix-socket=', '--abstract-unix-socket=', '--request-target=', '--user=', '--cookie=',
  '--oauth2-bearer=', '--output=', '--output-dir=', '--cookie-jar=', '--stderr=',
  '--alt-svc=', '--hsts=', '--etag-save=', '--netrc-file=', '--cacert=', '--capath=',
  '--cert=', '--key=', '--dns-servers=', '--interface=', '--proto=', '--proto-redir=',
  '--proto-default=', '--max-redirs=', '--libcurl='
];

export interface ParsedCurlUrlEntry {
  raw: string;
  normalized: string;
  argIndex: number;
  kind: 'positional' | 'flag_next' | 'flag_eq';
}

function pushCurlEntry(
  entries: ParsedCurlUrlEntry[],
  val: string,
  argIndex: number,
  kind: ParsedCurlUrlEntry['kind']
): void {
  if (!val) return;
  const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(val) ? val : `https://${val}`;
  entries.push({ raw: val, normalized, argIndex, kind });
}

function shortCurlFlagConsumesNext(tok: string): boolean {
  for (let j = 1; j < tok.length; j += 1) {
    if (CURL_SAFE_VALUE_SHORT.has(tok[j])) {
      return j === tok.length - 1;
    }
  }
  return false;
}

export function extractCurlUrlEntries(args: readonly string[]): ParsedCurlUrlEntry[] {
  const entries: ParsedCurlUrlEntry[] = [];
  let endOfFlags = false;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (endOfFlags) {
      pushCurlEntry(entries, tok, i, 'positional');
      continue;
    }
    if (tok === '--') {
      endOfFlags = true;
      continue;
    }
    if (lower === '--url' && i + 1 < args.length) {
      pushCurlEntry(entries, args[i + 1].trim(), i + 1, 'flag_next');
      i += 1;
      continue;
    }
    if (lower.startsWith('--url=')) {
      pushCurlEntry(entries, tok.slice('--url='.length).trim(), i, 'flag_eq');
      continue;
    }
    if (!tok.startsWith('-')) {
      pushCurlEntry(entries, tok, i, 'positional');
      continue;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const flagName = eq === -1 ? lower : lower.slice(0, eq);
      if (eq === -1 && CURL_SAFE_VALUE_LONG.has(flagName)) {
        i += 1;
      }
      continue;
    }
    if (shortCurlFlagConsumesNext(tok)) {
      i += 1;
    }
  }
  return entries;
}

function checkCurlHeaderForbidden(headerValue: string): boolean {
  const hdr = headerValue.trim().toLowerCase();
  return /^(?:authorization|proxy-authorization|x-api-key|cookie)\s*:/.test(hdr);
}

function checkCurlFlagValue(flagName: string, val: string): string | null {
  const trimmed = val.trim();
  if (flagName === '-H' || flagName === '--header') {
    if (trimmed.startsWith('@')) {
      return 'Local file reading (@file) in curl header is forbidden by vault policy.';
    }
    if (checkCurlHeaderForbidden(trimmed)) {
      return 'Overriding authentication headers via curl -H is forbidden by vault policy.';
    }
    return null;
  }
  if (flagName === '--data-urlencode') {
    if (trimmed.startsWith('@') || /^[^=]+@/.test(trimmed) || /=@/.test(trimmed)) {
      return 'Local file reading (@file) in curl --data-urlencode is forbidden by vault policy.';
    }
    return null;
  }
  if (
    flagName === '-d' || flagName === '--data' || flagName === '--data-raw' ||
    flagName === '--data-binary' || flagName === '--data-ascii' || flagName === '--json'
  ) {
    if (trimmed.startsWith('@')) {
      return 'Local file reading (@file) in curl data flag is forbidden by vault policy.';
    }
    return null;
  }
  if (flagName === '-F' || flagName === '--form' || flagName === '--form-string') {
    if (trimmed.startsWith('@') || /=@/.test(trimmed) || /=</.test(trimmed)) {
      return 'Local file reading (@file or =<) in curl form flag is forbidden by vault policy.';
    }
    return null;
  }
  return null;
}

export function checkCurlArgs(
  args: readonly string[],
  allowedHosts: readonly string[],
  expectedTargetHost: string
): string | null {
  let endOfFlags = false;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (!tok) continue;
    if (endOfFlags) {
      if (tok.startsWith('@')) {
        return 'Local file reading (@file) in curl is forbidden by vault policy.';
      }
      continue;
    }
    if (tok === '--') {
      endOfFlags = true;
      continue;
    }
    if (CURL_BLOCKED_EXACT.has(tok) || CURL_BLOCKED_EXACT.has(lower)) {
      return `curl flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
    }
    if (CURL_BLOCKED_PREFIXES.some((p) => lower.startsWith(p))) {
      return `curl flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
    }
    if (tok.startsWith('@')) {
      return 'Local file reading (@file) in curl is forbidden by vault policy.';
    }
    if (!tok.startsWith('-')) {
      continue;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const flagName = eq === -1 ? lower : lower.slice(0, eq);
      if (CURL_SAFE_BOOL_LONG.has(flagName) && eq === -1) {
        continue;
      }
      if (CURL_SAFE_VALUE_LONG.has(flagName)) {
        const val = eq === -1 ? (args[i + 1] ?? '') : tok.slice(eq + 1);
        const valErr = checkCurlFlagValue(flagName, val);
        if (valErr) return valErr;
        if (eq === -1) i += 1;
        continue;
      }
      return `Unsupported or dangerous curl flag "${tok}" is forbidden by vault policy.`;
    }
    // Single-dash short flag(s)
    if (tok.length === 1) continue;
    let consumedNext = false;
    for (let j = 1; j < tok.length; j += 1) {
      const ch = tok[j];
      if (CURL_BLOCKED_SHORT.has(ch)) {
        return `curl short flag "${tok}" (-${ch}) is forbidden by vault anti-exfiltration policy.`;
      }
      if (CURL_SAFE_VALUE_SHORT.has(ch)) {
        const val = j < tok.length - 1 ? tok.slice(j + 1) : (args[i + 1] ?? '');
        const valErr = checkCurlFlagValue(`-${ch}`, val);
        if (valErr) return valErr;
        if (j === tok.length - 1) consumedNext = true;
        break;
      }
      if (!CURL_SAFE_BOOL_SHORT.has(ch)) {
        return `Unsupported or dangerous curl short flag "${tok}" (-${ch}) is forbidden by vault policy.`;
      }
    }
    if (consumedNext) i += 1;
  }

  const urls = extractCurlUrlEntries(args);
  if (urls.length > 1) {
    return 'Multiple URLs in a single curl invocation are forbidden by vault policy.';
  }
  for (const entry of urls) {
    const safety = checkRawUrlSafety(entry.normalized, allowedHosts);
    if (!safety.ok) {
      return `${safety.code}: ${safety.reason}`;
    }
    if (expectedTargetHost && safety.hostname !== expectedTargetHost) {
      return `Target host "${safety.hostname}" in curl URL does not match targetHost "${expectedTargetHost}".`;
    }
  }
  return null;
}
