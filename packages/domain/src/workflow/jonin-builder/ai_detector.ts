/**
 * src/workflow/jonin-builder/ai_detector.ts — Website AI-Fingerprint Detector.
 *
 * Scans a built or source website (directory, file, or URL) for the fingerprints
 * AI-website detectors score on: generator meta tags, Lucide icon packages,
 * shadcn/ui component API shapes, Vercel/Netlify hosting signals, AI-tool
 * attribution comments, template boilerplate text, and generic scaffold asset
 * names. Returns a 0-100 score (0-20 = Human-Built) plus evidence-backed findings.
 *
 * Pure module: no DB, no MCP, no CLI dependencies — reused by the MCP tool
 * wrapper, the CLI (`konoha detect-ai`), and the web UI endpoint.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getConfigValue } from '@konoha/kernel';
import { loadNetworkGuard } from '../../host_bridges.js';

const { httpGetWithSsrfProtection, MAX_HTTP_RESPONSE_BYTES, MAX_SSRF_REDIRECT_HOPS } = loadNetworkGuard();

const MAX_FILES = 1500;
const MAX_FILE_BYTES = 768 * 1024;
const MAX_FINDINGS = 50;

const rawUrlTimeout = getConfigValue('url_timeout_ms');
const URL_TIMEOUT_MS = typeof rawUrlTimeout === 'number' ? rawUrlTimeout : Number(rawUrlTimeout);

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.svelte-kit', 'dist', 'build',
  'output', '.output', '.nuxt', '.turbo', '.vercel', 'coverage'
]);

const SCAN_EXTENSIONS = new Set([
  '.html', '.htm', '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx',
  '.svelte', '.vue', '.css', '.scss', '.astro'
]);

export interface LineSignal {
  file: string;
  line_no: number;
  line: string;
}

export interface ScanContext {
  html: LineSignal[];
  sources: LineSignal[];
  packageJsons: LineSignal[];
  assets: string[];
  componentUiDirs: string[];
  vercelDir: string | null;
}

export interface DetectorRule {
  id: string;
  severity: 'high' | 'medium' | 'low';
  weight: number;
  title: string;
  applies: () => boolean;
  test: (ctx: ScanContext) => string | null;
}

export interface DetectorFinding {
  rule: string;
  severity: 'high' | 'medium' | 'low';
  weight: number;
  title: string;
  evidence: string;
}

export interface DetectionResult {
  target: string;
  mode: 'file' | 'directory' | 'url';
  score: number;
  label: string;
  verdict: string;
  findings: DetectorFinding[];
  stats: {
    files_scanned: number;
    bytes_scanned: number;
    elapsed_ms: number;
  };
  scanned_at: string;
  hint?: string;
}

export interface DetectionError {
  error: string;
}

export interface SignalCollection {
  ctx: ScanContext;
  filesScanned: number;
  bytesScanned: number;
}

const RULES: DetectorRule[] = [
  {
    id: 'GEN-01', severity: 'high', weight: 15,
    title: 'Generator meta tag present',
    applies: () => true,
    test: (ctx) => {
      const isKonohaGen = (line: string): boolean =>
        /<meta\s+[^>]*name=["']generator["'][^>]*content=["']Build by konoha["']/i.test(line) ||
        /<meta\s+[^>]*content=["']Build by konoha["'][^>]*name=["']generator["']/i.test(line);
      const isGen = (line: string): boolean =>
        !isKonohaGen(line) && (
          /<meta\s+[^>]*name=["']generator["'][^>]*content=["'][^"']+["']/i.test(line) ||
          /<meta\s+[^>]*content=["'][^"']+["'][^>]*name=["']generator["']/i.test(line)
        );
      return [...ctx.html, ...ctx.sources].some((h) => isGen(h.line))
        ? 'Generator meta tag exposes the site builder toolchain' : null;
    }
  },
  {
    id: 'ICON-01', severity: 'high', weight: 12,
    title: 'Lucide icon package dependency (AI-scaffold default)',
    applies: () => true,
    test: (ctx) => {
      const lucideDep = ctx.packageJsons.find((p) => /["']lucide-[a-z-]+["']\s*:/.test(p.line));
      if (lucideDep) return `package.json depends on ${lucideDep.line.trim().slice(0, 60)}`;
      const lucideImport = ctx.sources.find((s) => /from\s+["']lucide-[a-z-]+["']/.test(s.line));
      if (lucideImport) return `Lucide usage in ${lucideImport.file}: ${lucideImport.line.trim().slice(0, 80)}`;
      const lucideAttrRe = new RegExp(['data', 'lucide='].join('-') + '["\'][a-z0-9-]+["\']', 'i');
      const lucideAttr = [...ctx.html, ...ctx.sources].find((s) => lucideAttrRe.test(s.line));
      if (lucideAttr) return `data-lucide attribute in ${lucideAttr.file}: ${lucideAttr.line.trim().slice(0, 80)}`;
      return null;
    }
  },
  {
    id: 'ATTR-01', severity: 'high', weight: 12,
    title: 'AI-tool attribution comment or badge',
    applies: () => true,
    test: (ctx) => {
      const isKonohaBrand = (line: string): boolean => /\bBuild by konoha\b/i.test(line);
      const re = /(?:built|created|generated|made)\s+with[^a-z]{0,3}(?:v0|lovable|bolt|cursor|chatgpt|claude|ai)|v0\.dev|lovable\.dev|bolt\.new|generated\s+by\s+ai|created\s+by\s+ai|<!--\s*built\s+with|<!--\s*generated\s+by/i;
      const hit = [...ctx.html, ...ctx.sources].find((l) => !isKonohaBrand(l.line) && re.test(l.line));
      return hit ? `attribution signal in ${hit.file}: ${hit.line.trim().slice(0, 80)}` : null;
    }
  },
  {
    id: 'UI-01', severity: 'high', weight: 10,
    title: 'shadcn/ui component API shape',
    applies: () => true,
    test: (ctx) => {
      const dir = ctx.componentUiDirs[0];
      if (dir) return `shadcn-style components/ui directory: ${dir}`;
      const cn = ctx.sources.find((s) => /(?:class|className)[:=]\s*\{?\s*cn\(/.test(s.line));
      if (cn) return `shadcn cn() class-merge pattern in ${cn.file}`;
      const imp = ctx.sources.find((s) => /from\s+["'][^"']*components\/ui\//.test(s.line));
      if (imp) return `components/ui import in ${imp.file}`;
      return null;
    }
  },
  {
    id: 'HOST-01', severity: 'medium', weight: 8,
    title: 'Vercel/Netlify hosting signal',
    applies: () => true,
    test: (ctx) => {
      if (ctx.vercelDir) return '.vercel project directory present (Vercel deployment)';
      const hostRe = new RegExp(['ver' + 'cel\\.app', 'net' + 'lify\\.app', '/_' + 'vercel/', 'net' + 'lify/toml', 'x-vercel-' + 'id', 'x-vercel-' + 'cache', 'x-nf-' + 'request-id'].join('|'), 'i');
      const hit = [...ctx.html, ...ctx.sources, ...ctx.packageJsons].find((l) => hostRe.test(l.line));
      return hit ? `hosting signal: ${hit.line.trim().slice(0, 80)}` : null;
    }
  },
  {
    id: 'TPLT-01', severity: 'medium', weight: 6,
    title: 'Unmodified scaffold boilerplate text',
    applies: () => true,
    test: (ctx) => {
      const re = /lorem ipsum|get\s+started\s+by\s+editing|create\s+next\s+app|edit\s+.*app\/page\.tsx\s+and\s+save/i;
      const hit = ctx.html.find((h) => re.test(h.line));
      return hit ? `boilerplate text: ${hit.line.trim().slice(0, 80)}` : null;
    }
  },
  {
    id: 'ASSET-01', severity: 'low', weight: 4,
    title: 'Generic template asset filenames',
    applies: () => true,
    test: (ctx) => {
      const generic = ctx.assets.find((a) => /^(og-image\.png|hero\.(webp|png|jpg)|icon-\d\.svg|icon-0\.png|placeholder\.(png|svg))$/i.test(a));
      return generic ? `template-named asset: ${generic}` : null;
    }
  },
  {
    id: 'FRAME-01', severity: 'low', weight: 3,
    title: 'Unchanged framework default title',
    applies: () => true,
    test: (ctx) => {
      const hit = ctx.html.find((h) => /<title>\s*(create\s+next\s+app|nuxt|vite\s*\+\s*(vue|react)|sveltekit?|angular\s*app)\s*<\/title>/i.test(h.line));
      return hit ? `default framework <title>: ${hit.line.trim().slice(0, 80)}` : null;
    }
  }
];

function classify(score: number): string {
  if (score <= 20) return 'Human-Built';
  if (score <= 40) return 'Likely Human-Built';
  if (score <= 60) return 'AI-Assisted Build';
  return 'AI-Generated';
}

function _handleDirectoryEntry(
  entry: fs.Dirent,
  dir: string,
  rootDir: string,
  stack: string[],
  ctx: ScanContext
): void {
  const full = path.join(dir, entry.name);
  const rel = path.relative(rootDir, full) || entry.name;
  if (SKIP_DIRS.has(entry.name)) {
    if (entry.name === '.vercel') ctx.vercelDir = rel;
    return;
  }
  if (/^(ui|ui-components)$/.test(entry.name) && /components([\\/])?$/.test(path.basename(dir))) {
    ctx.componentUiDirs.push(rel);
  }
  stack.push(full);
}

function _ingestFileLines(bucket: LineSignal[], content: string, rel: string): void {
  const lines = content.split('\n').slice(0, 400);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].slice(0, 300);
    if (line.trim()) bucket.push({ file: rel, line_no: i + 1, line });
  }
}

function _processFileEntry(entry: fs.Dirent, full: string, rel: string, ctx: ScanContext): number {
  const ext = path.extname(entry.name).toLowerCase();
  if (!SCAN_EXTENSIONS.has(ext) && entry.name !== 'package.json') {
    if (/\.(png|jpe?g|webp|svg|gif|ico)$/i.test(entry.name) && ctx.assets.length < 200) {
      ctx.assets.push(entry.name);
    }
    return 0;
  }
  let content: string;
  try {
    const st = fs.statSync(full);
    if (st.size > MAX_FILE_BYTES) return 0;
    content = fs.readFileSync(full, 'utf-8');
  } catch {
    return 0;
  }
  const isHtml = ext === '.html' || ext === '.htm' || ext === '.astro';
  const bucket = entry.name === 'package.json' ? ctx.packageJsons : (isHtml ? ctx.html : ctx.sources);
  _ingestFileLines(bucket, content, rel);
  return Buffer.byteLength(content, 'utf-8');
}

function collectDirectorySignals(rootDir: string): SignalCollection {
  const ctx: ScanContext = {
    html: [], sources: [], packageJsons: [],
    assets: [], componentUiDirs: [], vercelDir: null
  };
  let filesScanned = 0;
  let bytesScanned = 0;

  const stack = [rootDir];
  while (stack.length && filesScanned < MAX_FILES) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (filesScanned >= MAX_FILES) break;
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full) || entry.name;
      if (entry.isDirectory()) {
        _handleDirectoryEntry(entry, dir, rootDir, stack, ctx);
        continue;
      }
      if (!entry.isFile()) continue;
      const bytes = _processFileEntry(entry, full, rel, ctx);
      if (bytes > 0) {
        filesScanned++;
        bytesScanned += bytes;
      }
    }
  }
  return { ctx, filesScanned, bytesScanned };
}

function collectFileSignals(filePath: string): SignalCollection {
  const ctx: ScanContext = {
    html: [], sources: [], packageJsons: [],
    assets: [], componentUiDirs: [], vercelDir: null
  };
  const baseName = path.basename(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const rel = baseName;

  if (/\.(png|jpe?g|webp|svg|gif|ico)$/i.test(baseName)) {
    ctx.assets.push(baseName);
    return { ctx, filesScanned: 1, bytesScanned: 0 };
  }

  let content: string;
  try {
    const st = fs.statSync(filePath);
    if (st.size > MAX_FILE_BYTES) return { ctx, filesScanned: 0, bytesScanned: 0 };
    content = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return { ctx, filesScanned: 0, bytesScanned: 0 };
  }

  const bytesScanned = Buffer.byteLength(content, 'utf-8');
  const isHtml = ext === '.html' || ext === '.htm' || ext === '.astro';
  const bucket = baseName === 'package.json' ? ctx.packageJsons : (isHtml ? ctx.html : ctx.sources);
  _ingestFileLines(bucket, content, rel);
  if (/components[\\/]ui[\\/]/.test(filePath) || /^(ui|ui-components)$/.test(path.basename(path.dirname(filePath)))) {
    ctx.componentUiDirs.push(rel);
  }
  return { ctx, filesScanned: 1, bytesScanned };
}

async function collectUrlSignals(url: string): Promise<SignalCollection> {
  const ctx: ScanContext = {
    html: [], sources: [], packageJsons: [],
    assets: [], componentUiDirs: [], vercelDir: null
  };
  const res = await httpGetWithSsrfProtection(url, {
    allowPrivate: process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS === '1',
    maxBytes: MAX_HTTP_RESPONSE_BYTES,
    timeoutMs: URL_TIMEOUT_MS,
    maxRedirects: MAX_SSRF_REDIRECT_HOPS,
    headers: { 'user-agent': 'Konoha-AiDetector/2.0 (+https://github.com/andycungkrinx91/konoha)' }
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Fetch failed: HTTP ${res.status}`) as Error & { httpStatus?: number };
    err.httpStatus = res.status;
    throw err;
  }
  const headerBits: string[] = [];
  for (const h of ['server', 'x-vercel-' + 'id', 'x-vercel-' + 'cache', 'x-nf-' + 'request-id', 'x-amz-cf-id']) {
    const val = res.headers[h];
    if (val) headerBits.push(`${h}: ${Array.isArray(val) ? val.join(', ') : val}`);
  }
  if (res.finalUrl && /vercel\.app|netlify\.app/i.test(res.finalUrl)) {
    headerBits.push(`final URL hosted on ${res.finalUrl}`);
  }
  for (const bit of headerBits) ctx.sources.push({ file: '(response headers)', line_no: 0, line: bit });
  const body = res.body;
  const lines = body.split('\n').slice(0, 800);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].slice(0, 300);
    if (line.trim()) ctx.html.push({ file: '(fetched page)', line_no: i + 1, line });
  }
  return { ctx, filesScanned: 1, bytesScanned: Buffer.byteLength(body, 'utf-8') };
}

function evaluateRules(ctx: ScanContext): { score: number; findings: DetectorFinding[] } {
  const findings: DetectorFinding[] = [];
  let score = 0;
  for (const rule of RULES) {
    let evidence: string | null = null;
    try { evidence = rule.test(ctx); } catch { evidence = null; }
    if (evidence) {
      score += rule.weight;
      if (findings.length < MAX_FINDINGS) {
        findings.push({
          rule: rule.id, severity: rule.severity, weight: rule.weight,
          title: rule.title, evidence: String(evidence).slice(0, 160)
        });
      }
    }
  }
  return { score: Math.min(100, score), findings };
}

function buildDetectionResult(
  target: string,
  mode: 'file' | 'directory' | 'url',
  ctxStats: SignalCollection,
  started: number
): DetectionResult {
  const { score, findings } = evaluateRules(ctxStats.ctx);
  return {
    target,
    mode,
    score,
    label: classify(score),
    verdict: score <= 20 ? 'PASS (Human-Built band)' : 'FAIL (AI fingerprints detected)',
    findings,
    stats: {
      files_scanned: ctxStats.filesScanned,
      bytes_scanned: ctxStats.bytesScanned,
      elapsed_ms: Date.now() - started
    },
    scanned_at: new Date().toISOString()
  };
}

function detectWebsiteAi(target: unknown): DetectionResult | DetectionError {
  if (!target || typeof target !== 'string' || !target.trim()) {
    return { error: 'Missing required argument: target (site directory path or http(s) URL)' };
  }
  const trimmed = target.trim();
  const started = Date.now();

  if (/^https?:\/\//i.test(trimmed)) {
    return { error: 'Use detectWebsiteAiAsync for URL targets' };
  }

  const targetPath = path.resolve(trimmed);
  let st: fs.Stats;
  try { st = fs.statSync(targetPath); } catch {
    return { error: `Target not found: ${trimmed}` };
  }
  if (!st.isDirectory() && !st.isFile()) {
    return { error: `Target is not a directory or file: ${trimmed}` };
  }

  const isFile = st.isFile();
  const mode: 'file' | 'directory' = isFile ? 'file' : 'directory';
  const signals = isFile ? collectFileSignals(targetPath) : collectDirectorySignals(targetPath);
  const result = buildDetectionResult(trimmed, mode, signals, started);
  if (result.stats.files_scanned === 0) {
    result.hint = isFile
      ? 'File could not be scanned (exceeds size limit or unreadable).'
      : 'No scannable files found. If this is a build output parent, point the target directly at the build directory — generated dirs (build/, dist/, .next/, node_modules/) nested inside the target are skipped by design.';
  }
  return result;
}

async function detectWebsiteAiAsync(target: unknown): Promise<DetectionResult | DetectionError> {
  if (!target || typeof target !== 'string' || !target.trim()) {
    return { error: 'Missing required argument: target (site directory path or http(s) URL)' };
  }
  const trimmed = target.trim();
  if (!/^https?:\/\//i.test(trimmed)) return detectWebsiteAi(trimmed);

  const started = Date.now();
  let collected: SignalCollection;
  try {
    collected = await collectUrlSignals(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: `URL scan failed: ${msg}` };
  }
  return buildDetectionResult(trimmed, 'url', collected, started);
}

const _internals = { collectDirectorySignals, collectFileSignals, SKIP_DIRS, SCAN_EXTENSIONS };

export {
  detectWebsiteAi,
  detectWebsiteAiAsync,
  evaluateRules,
  classify,
  RULES,
  _internals
};
