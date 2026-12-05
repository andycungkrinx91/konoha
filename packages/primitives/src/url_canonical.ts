/**
 * URL canonicalization shared by web search and the Chunin knowledge store.
 *
 * Kept at the `@konoha/primitives` leaf layer so callers can dedupe URLs
 * without pulling in the database, Node builtins, or the embedding pipeline.
 */

interface UrlSearchParamsLike {
  entries(): IterableIterator<[string, string]>;
  append(name: string, value: string): void;
}

interface UrlInstanceLike {
  protocol: string;
  hostname: string;
  pathname: string;
  search: string;
  hash: string;
  readonly searchParams: UrlSearchParamsLike;
  toString(): string;
}

type UrlConstructorLike = new (input: string) => UrlInstanceLike;

/** Tracking parameters that never change which page is served. */
export const TRACKING_PARAM_RE =
  /^(utm_[a-z_]+|fbclid|gclid|mc_cid|mc_eid|ref|ref_src|source|igshid|yclid|_ga)$/i;

function parseHttpUrl(rawInput: string): UrlInstanceLike | null {
  const ctorValue: unknown = Reflect.get(globalThis, 'URL');
  if (typeof ctorValue !== 'function') {
    throw new Error('Global URL constructor is unavailable in this runtime');
  }
  const UrlCtor = ctorValue as UrlConstructorLike;
  try {
    return new UrlCtor(rawInput);
  } catch {
    return null;
  }
}

/**
 * Canonicalizes a URL for dedupe: forces https, lowercases the host, drops
 * tracking parameters, sorts the rest, and removes a trailing slash, an index
 * page or a fragment. Two spellings of the same page collapse to one key.
 */
export function canonicalizeUrl(rawUrl: unknown): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';

  const parsed = parseHttpUrl(rawUrl.trim());
  if (!parsed) return '';
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';

  parsed.protocol = 'https:';
  parsed.hostname = parsed.hostname.toLowerCase();
  parsed.hash = '';

  const keep: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (TRACKING_PARAM_RE.test(key)) continue;
    keep.push([key, value]);
  }
  keep.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  parsed.search = '';
  for (const [key, value] of keep) parsed.searchParams.append(key, value);

  let out = parsed.toString();
  // 'https://a.com' renders as 'https://a.com/'. Strip a trailing slash from a
  // non-root path whether or not a query is present, so '/a/?b=2' and '/a?b=2'
  // are the same page.
  if (parsed.pathname && parsed.pathname !== '/' && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    out = parsed.toString();
  }
  if (parsed.pathname === '/' && !parsed.search) out = out.replace(/\/$/, '');
  out = out.replace(/\/index\.html?$/i, '');
  return out;
}
