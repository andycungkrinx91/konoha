/**
 * Konoha Jonin Live Browser Monitor & Interactive Motion/3D Quality Gate.
 */

import * as http from 'http';
import * as https from 'https';
import { spawn, type ChildProcess } from 'child_process';
export { verifyInteractiveExperienceWithPlaywright } from './live_browser_playwright.js';

export interface ViewportSpec {
  name?: string;
  width: number;
  height: number;
}

export const DEFAULT_VIEWPORTS: ViewportSpec[] = [
  { name: 'mobile', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 }
];

const EMOJI_CODEPOINT_RE = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;

export interface FetchHtmlResult {
  ok: boolean;
  status: number;
  html: string;
  error?: string;
}

function collectHttpResponse(
  res: http.IncomingMessage,
  resolve: (result: FetchHtmlResult) => void
): void {
  let body = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => {
    if (body.length < 256 * 1024) body += chunk;
  });
  res.on('end', () => {
    const code = res.statusCode || 0;
    resolve({ ok: code >= 200 && code < 400, status: code, html: body });
  });
}

export function fetchHtmlPage(url: string, timeoutMs = 4000): Promise<FetchHtmlResult> {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(url);
      const client = parsed.protocol === 'https:' ? https : http;
      const req = client.get(
        url,
        { timeout: timeoutMs, headers: { 'User-Agent': 'Konoha-Jonin-LiveMonitor/2.2.22' } },
        (res) => collectHttpResponse(res, resolve)
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, status: 0, html: '', error: 'timeout' });
      });
      req.on('error', (err) => resolve({ ok: false, status: 0, html: '', error: err.message }));
    } catch (err) {
      resolve({
        ok: false,
        status: 0,
        html: '',
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
}

export interface WaitDevServerOptions {
  maxAttempts?: number;
  intervalMs?: number;
  timeoutMs?: number;
}

export interface DevServerState {
  ready: boolean;
  attempts: number;
  status: number;
  html: string;
}

export async function waitForDevServer(
  url: string,
  options: WaitDevServerOptions = {}
): Promise<DevServerState> {
  const maxAttempts = Number.isFinite(options.maxAttempts) ? (options.maxAttempts as number) : 15;
  const intervalMs = Number.isFinite(options.intervalMs) ? (options.intervalMs as number) : 500;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetchHtmlPage(url, options.timeoutMs || 2500);
    if (res.ok && res.html) {
      return { ready: true, attempts: attempt, status: res.status, html: res.html };
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
  return { ready: false, attempts: maxAttempts, status: 0, html: '' };
}

export function resolveSystemBrowserCommand(
  url: string,
  platform: NodeJS.Platform | string = process.platform
): { command: string; args: string[] } {
  const safeUrl = String(url || 'http://localhost:3000').trim();
  if (platform === 'darwin') return { command: 'open', args: [safeUrl] };
  if (platform === 'win32') return { command: 'cmd', args: ['/c', 'start', '', safeUrl] };
  return { command: 'xdg-open', args: [safeUrl] };
}

export interface OpenBrowserOptions {
  autoOpen?: boolean;
  headless?: boolean;
  platform?: NodeJS.Platform | string;
}

export interface OpenBrowserResult {
  opened: boolean;
  skipped_reason?: string;
  error?: string;
  command?: string;
  args?: string[];
}

export async function openSystemBrowser(
  url: string,
  options: OpenBrowserOptions = {}
): Promise<OpenBrowserResult> {
  const autoOpen = options.autoOpen !== false;
  const isCi = Boolean(
    process.env.CI || process.env.KONOHA_HEADLESS_TEST === '1' || options.headless === true
  );
  const spec = resolveSystemBrowserCommand(url, options.platform || process.platform);
  if (!autoOpen || isCi) {
    return {
      opened: false,
      skipped_reason: !autoOpen ? 'autoOpen_disabled' : 'ci_or_headless_mode',
      command: spec.command,
      args: spec.args
    };
  }
  let child: ChildProcess;
  try {
    child = spawn(spec.command, spec.args, { detached: true, stdio: 'ignore' });
  } catch (err) {
    return {
      opened: false,
      error: err instanceof Error ? err.message : String(err),
      command: spec.command,
      args: spec.args
    };
  }
  const failure = await new Promise<Error | null>((resolve) => {
    child.once('spawn', () => resolve(null));
    child.once('error', (err) => resolve(err));
  });
  if (failure) {
    return { opened: false, error: failure.message, command: spec.command, args: spec.args };
  }
  child.unref();
  return { opened: true, command: spec.command, args: spec.args };
}

export function inspectMotionAnd3dCapabilities(html = '', sourceCode = '') {
  const combined = `${String(html || '')}\n${String(sourceCode || '')}`;
  const capabilities = {
    cinematic_page_transitions:
      /(?:AnimatePresence|animate\.enter|animate\.leave|transition:|data-page-transition|page-transition)/i.test(
        combined
      ),
    spring_physics:
      /(?:stiffness|damping|useSpring|\bSpring\b|type:\s*['"]?spring|data-spring-physics)/i.test(
        combined
      ),
    gesture_interactions:
      /(?:onPointerMove|onpointermove|pointermove|whileHover|whileTap|\bdrag\b|data-gesture-surface)/i.test(
        combined
      ),
    scroll_storytelling:
      /(?:useScroll|\bscroll\s*\(|\binView\s*\(|ScrollTrigger|data-scroll-story|scrollY)/i.test(
        combined
      ),
    layout_state_transitions:
      /(?:\blayoutId\b|\blayout\b|\bflip\b|AnimatePresence|animate\.enter|data-layout-state)/i.test(
        combined
      ),
    motion_choreography:
      /(?:staggerChildren|\bstagger\s*\(|delayChildren|data-choreography)/i.test(combined),
    interactive_3d_scene:
      /(?:data-3d-stage|WebGLRenderer|TresCanvas|NgtCanvas|@react-three\/fiber|@threlte\/core|ShaderMaterial|PerspectiveCamera)/i.test(
        combined
      ),
    responsive_behavior: /(?:name=["']viewport["']|100dvh|@media|grid-cols)/i.test(combined),
    reduced_motion_support: /(?:prefers-reduced-motion|useReducedMotion|reducedMotion)/i.test(
      combined
    )
  };
  const passedCount = Object.values(capabilities).filter(Boolean).length;
  return {
    all_capabilities_present: passedCount === Object.keys(capabilities).length,
    score: `${passedCount}/${Object.keys(capabilities).length}`,
    capabilities
  };
}

export interface InspectHtmlOptions {
  sourceCode?: string;
  requireMotionAnd3d?: boolean;
}

export function inspectRenderedHtml(
  html = '',
  viewports: ViewportSpec[] = DEFAULT_VIEWPORTS,
  options: InspectHtmlOptions = {}
) {
  const raw = String(html || '');
  const hasMetaGenerator =
    /<meta\s+[^>]*name=["']generator["'][^>]*content=["']Build by konoha["'][^>]*>/i.test(raw) ||
    /<meta\s+[^>]*content=["']Build by konoha["'][^>]*name=["']generator["'][^>]*>/i.test(raw);
  const hasFooterSignature =
    /<footer[\s\S]*?Build by konoha[\s\S]*?<\/footer>/i.test(raw) ||
    /\bBuild by konoha\b/.test(raw);
  const strippedScripts = raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');
  const hasEmoji = EMOJI_CODEPOINT_RE.test(strippedScripts);
  const hasResponsiveViewportMeta = /<meta\s+[^>]*name=["']viewport["'][^>]*>/i.test(raw);
  const motion3d = inspectMotionAnd3dCapabilities(raw, options.sourceCode || '');

  const viewportChecks = (
    Array.isArray(viewports) && viewports.length > 0 ? viewports : DEFAULT_VIEWPORTS
  ).map((vp) => ({
    name: vp.name || `${vp.width}x${vp.height}`,
    width: vp.width,
    height: vp.height,
    passed: Boolean(raw.length > 0 && !hasEmoji && hasMetaGenerator && hasFooterSignature)
  }));

  const issues: string[] = [];
  if (!hasMetaGenerator) {
    issues.push('Missing <meta name="generator" content="Build by konoha"> in document head.');
  }
  if (!hasFooterSignature) {
    issues.push('Missing visible "Build by konoha" signature in footer.');
  }
  if (hasEmoji) {
    issues.push('Detected prohibited emoji characters in rendered markup.');
  }
  if (options.requireMotionAnd3d && !motion3d.all_capabilities_present) {
    const missing = Object.entries(motion3d.capabilities)
      .filter(([, ok]) => !ok)
      .map(([k]) => k);
    issues.push(`Missing required Motion/3D capabilities: ${missing.join(', ')}`);
  }

  return {
    passed: issues.length === 0,
    has_meta_generator: hasMetaGenerator,
    has_footer_signature: hasFooterSignature,
    has_responsive_viewport_meta: hasResponsiveViewportMeta,
    zero_emoji_verified: !hasEmoji,
    motion_3d_audit: motion3d,
    viewports: viewportChecks,
    issues
  };
}

export async function runLiveBrowserMonitor(
  options: WaitDevServerOptions &
    OpenBrowserOptions &
    InspectHtmlOptions & {
      url?: string;
      port?: number;
      html?: string;
      buildId?: string;
      viewports?: ViewportSpec[];
    } = {}
) {
  const url = options.url || `http://localhost:${options.port || 3000}`;
  const htmlOverride = typeof options.html === 'string' ? options.html : null;
  const buildId = String(options.buildId || `live-${Date.now().toString(36)}`);
  const serverState =
    htmlOverride === null
      ? await waitForDevServer(url, options)
      : { ready: true, attempts: 0, status: 200, html: htmlOverride || '' };

  const browserLaunch: OpenBrowserResult = serverState.ready
    ? await openSystemBrowser(url, options)
    : { opened: false, skipped_reason: 'server_not_ready' };

  const inspection = serverState.ready
    ? inspectRenderedHtml(serverState.html, options.viewports, options)
    : {
        passed: false,
        has_meta_generator: false,
        has_footer_signature: false,
        has_responsive_viewport_meta: false,
        zero_emoji_verified: false,
        viewports: [],
        issues: [`Dev server at ${url} did not respond within timeout.`]
      };

  return {
    status: serverState.ready && inspection.passed ? 'passed' : 'failed',
    url,
    build_id: buildId,
    fresh: true,
    verified_at: new Date().toISOString(),
    server_ready: serverState.ready,
    browser_launch: browserLaunch,
    inspection
  };
}
