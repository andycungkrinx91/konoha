/**
 * Konoha Jonin Live Browser Monitor & Interactive Motion/3D Quality Gate.
 */

import * as http from 'http';
import * as https from 'https';
import { spawn, type ChildProcess } from 'child_process';
import {
  buildDevSpawnSpec,
  detectDevServerUrlFromOutput,
  isBrowserAutoOpenBlocked,
  normalizeLocalDevUrl,
  readDevProjectManifest,
  resolveDevPackageManager,
  spawnDevServerChild,
  terminateDevServerTree,
  type DevPackageManager
} from './dev_server_runner.js';
export { verifyInteractiveExperienceWithPlaywright } from './live_browser_playwright.js';
export {
  auditModernFrontendUi,
  auditProjectUiDirectory,
  collectProjectUiSource,
  type ModernUiAuditResult,
  type ProjectUiAuditResult
} from './modern_ui_audit.js';
import { auditModernFrontendUi, collectProjectUiSource } from './modern_ui_audit.js';
import {
  computeRenderedHtmlCacheKey,
  getCachedRenderedHtml,
  setCachedRenderedHtml
} from './ui_audit_cache.js';
export {
  buildDevSpawnSpec,
  detectDevServerUrlFromOutput,
  isBrowserAutoOpenBlocked,
  normalizeLocalDevUrl,
  resolveDevPackageManager
};
export type { BrowserOpenGuardOptions, BrowserOpenGuardResult, DevPackageManager } from './dev_server_runner.js';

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
  const safeUrl = normalizeLocalDevUrl(String(url || ''));
  if (!safeUrl) {
    throw new Error(`Refused unsafe or non-local browser URL: ${String(url || '').slice(0, 120)}`);
  }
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
  let spec: { command: string; args: string[] };
  try {
    spec = resolveSystemBrowserCommand(url, options.platform || process.platform);
  } catch (err) {
    return {
      opened: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
  const guard = isBrowserAutoOpenBlocked(options);
  if (guard.blocked) {
    return {
      opened: false,
      skipped_reason: guard.reason,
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
  projectDir?: string;
  requireMotionAnd3d?: boolean;
  requireModernUi?: boolean;
}

export function inspectRenderedHtml(
  html = '',
  viewports: ViewportSpec[] = DEFAULT_VIEWPORTS,
  options: InspectHtmlOptions = {}
) {
  const raw = String(html || '');
  const projectSource = options.projectDir ? collectProjectUiSource(options.projectDir).combined : '';
  const combinedSource = [options.sourceCode || '', projectSource].filter(Boolean).join('\n');
  const activeViewports = Array.isArray(viewports) && viewports.length > 0 ? viewports : DEFAULT_VIEWPORTS;
  const renderedCacheKey = computeRenderedHtmlCacheKey(
    raw,
    combinedSource,
    JSON.stringify(activeViewports),
    Boolean(options.requireMotionAnd3d),
    Boolean(options.requireModernUi)
  );
  const cachedInspection = getCachedRenderedHtml<Record<string, unknown>>(renderedCacheKey);
  if (cachedInspection) return cachedInspection as ReturnType<typeof _buildRenderedInspection>;
  return setCachedRenderedHtml(
    renderedCacheKey,
    _buildRenderedInspection(raw, combinedSource, activeViewports, options) as Record<string, unknown>
  ) as ReturnType<typeof _buildRenderedInspection>;
}

function _buildRenderedInspection(
  raw: string,
  combinedSource: string,
  activeViewports: ViewportSpec[],
  options: InspectHtmlOptions
) {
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
  const motion3d = inspectMotionAnd3dCapabilities(raw, combinedSource);
  const modernUi = auditModernFrontendUi(raw, combinedSource);

  const viewportChecks = activeViewports.map((vp) => ({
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
  if (options.requireModernUi && !modernUi.passed) {
    issues.push(...modernUi.issues);
  }

  return {
    passed: issues.length === 0,
    has_meta_generator: hasMetaGenerator,
    has_footer_signature: hasFooterSignature,
    has_responsive_viewport_meta: hasResponsiveViewportMeta,
    zero_emoji_verified: !hasEmoji,
    motion_3d_audit: motion3d,
    modern_ui_audit: modernUi,
    viewports: viewportChecks,
    issues,
    rejections: options.requireModernUi && !modernUi.passed ? (modernUi.rejections || []) : undefined
  };
}

async function collectLinkedStylesheetSource(baseUrl: string, html: string): Promise<string> {
  if (!html) return '';
  const hrefs: string[] = [];
  const linkRe = /<link\b[^>]*rel=["'][^"']*stylesheet[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html)) !== null && hrefs.length < 6) {
    hrefs.push(match[1]);
  }
  const chunks: string[] = [];
  for (const href of hrefs) {
    try {
      const targetUrl = new URL(href, baseUrl).toString();
      if (new URL(targetUrl).origin !== new URL(baseUrl).origin) continue;
      const res = await fetchHtmlPage(targetUrl, 2500);
      if (res.ok && res.html) chunks.push(res.html);
    } catch { /* ignore stylesheet fetch error */ }
  }
  return chunks.join('\n');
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

  const linkedCss =
    serverState.ready && htmlOverride === null
      ? await collectLinkedStylesheetSource(url, serverState.html)
      : '';
  const inspectionOptions: InspectHtmlOptions = {
    ...options,
    sourceCode: [options.sourceCode || '', linkedCss].filter(Boolean).join('\n'),
    requireModernUi: options.requireModernUi !== false
  };

  const inspection = serverState.ready
    ? inspectRenderedHtml(serverState.html, options.viewports, inspectionOptions)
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

export interface DevServerReadyInfo {
  url: string;
  package_manager: DevPackageManager;
  pid?: number;
  browser: OpenBrowserResult;
  elapsed_ms: number;
}

export interface StartDevServerOptions {
  projectDir?: string;
  port?: number;
  url?: string;
  openBrowser?: boolean;
  headless?: boolean;
  once?: boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
  openBrowserFn?: (url: string, opts: OpenBrowserOptions) => Promise<OpenBrowserResult>;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onReady?: (info: DevServerReadyInfo) => void;
  extraEnv?: Record<string, string>;
}

export interface DevServerRunResult {
  status: 'stopped';
  project_dir: string;
  package_manager: DevPackageManager;
  url: string;
  pid?: number;
  browser: OpenBrowserResult;
  elapsed_ms: number;
  once: boolean;
  exit_code: number | null;
  signal: NodeJS.Signals | null;
}

function appendLogTail(existing: string, chunk: string): string {
  const combined = existing + chunk;
  return combined.length > 4000 ? combined.slice(-4000) : combined;
}

async function waitForStartedDevServerReady(params: {
  child: ChildProcess;
  getCandidateUrl: () => string | null;
  getEarlyExit: () => { code: number | null; signal: NodeJS.Signals | null } | null;
  getLogTail: () => string;
  timeoutMs: number;
  pollIntervalMs: number;
}): Promise<{ url: string; status: number }> {
  const deadline = Date.now() + params.timeoutMs;
  while (Date.now() < deadline) {
    const exitInfo = params.getEarlyExit();
    if (exitInfo) {
      throw new Error(
        `Dev server exited before becoming ready (code=${exitInfo.code}, signal=${exitInfo.signal}): ${params.getLogTail().trim()}`
      );
    }
    const candidateUrl = params.getCandidateUrl();
    if (candidateUrl) {
      const remainingMs = Math.max(250, deadline - Date.now());
      const res = await fetchHtmlPage(candidateUrl, Math.min(2000, remainingMs));
      if (res.ok) {
        return { url: candidateUrl, status: res.status };
      }
    }
    await new Promise((r) => setTimeout(r, params.pollIntervalMs));
  }
  const lastUrl = params.getCandidateUrl();
  throw new Error(
    `Timed out after ${params.timeoutMs}ms waiting for dev server readiness${lastUrl ? ` (${lastUrl})` : ''}. ${params.getLogTail().trim()}`
  );
}

/**
 * Start a project's dev server in real time (`shell: false`), stream logs, wait for HTTP
 * readiness, open the local system browser when permitted by `isBrowserAutoOpenBlocked`,
 * and guarantee clean process-tree teardown on `--once` or shutdown signals.
 */
export async function startDevServerWithLiveBrowser(
  options: StartDevServerOptions = {}
): Promise<DevServerRunResult> {
  const startedAt = Date.now();
  const manifest = readDevProjectManifest(options.projectDir || process.cwd());
  let explicitUrl: string | null = null;
  if (options.url) {
    explicitUrl = normalizeLocalDevUrl(options.url);
    if (!explicitUrl) {
      throw new Error(`Invalid dev server URL "${options.url}": expected an http:// or https:// URL.`);
    }
  }
  const pm = resolveDevPackageManager(manifest.projectDir, manifest.packageManagerField);
  const spec = buildDevSpawnSpec(pm, options.port);
  const timeoutMs = Number.isFinite(options.timeoutMs) && (options.timeoutMs as number) > 0
    ? (options.timeoutMs as number)
    : 30000;
  const pollIntervalMs = Number.isFinite(options.pollIntervalMs) && (options.pollIntervalMs as number) > 0
    ? (options.pollIntervalMs as number)
    : 200;

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...options.extraEnv
  };
  if (options.port !== undefined) {
    childEnv.PORT = String(options.port);
  }

  const child = spawnDevServerChild(spec, manifest.projectDir, childEnv);
  let earlyExit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let spawnError: Error | null = null;
  let detectedUrl: string | null = null;
  let logTail = '';
  let lineBuffer = '';
  let shutdownSignal: NodeJS.Signals | null = null;
  let stopping = false;

  const handleOutputChunk = (chunk: Buffer | string, isErr: boolean): void => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    logTail = appendLogTail(logTail, text);
    lineBuffer = appendLogTail(lineBuffer, text);
    if (!detectedUrl) {
      detectedUrl = detectDevServerUrlFromOutput(lineBuffer) || detectDevServerUrlFromOutput(text);
    }
    if (isErr) {
      if (options.onStderr) options.onStderr(text);
      else process.stderr.write(text);
    } else if (options.onStdout) {
      options.onStdout(text);
    } else {
      process.stdout.write(text);
    }
  };

  child.stdout?.on('data', (chunk: Buffer | string) => handleOutputChunk(chunk, false));
  child.stderr?.on('data', (chunk: Buffer | string) => handleOutputChunk(chunk, true));
  child.once('error', (err) => {
    spawnError = err;
    earlyExit = { code: 1, signal: null };
  });
  child.once('close', (code, signal) => {
    if (!earlyExit) earlyExit = { code, signal };
  });

  const stopChildOnce = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await terminateDevServerTree(child);
  };

  const onSignal = (sig: NodeJS.Signals): void => {
    shutdownSignal = sig;
    void stopChildOnce();
  };
  const signals: NodeJS.Signals[] = process.platform === 'win32'
    ? ['SIGINT', 'SIGTERM', 'SIGBREAK']
    : ['SIGINT', 'SIGTERM'];
  for (const sig of signals) process.on(sig, onSignal);

  try {
    const ready = await waitForStartedDevServerReady({
      child,
      getCandidateUrl: () => explicitUrl || detectedUrl || (options.port !== undefined ? `http://127.0.0.1:${options.port}/` : null),
      getEarlyExit: () => {
        if (spawnError) throw spawnError;
        return earlyExit;
      },
      getLogTail: () => logTail,
      timeoutMs,
      pollIntervalMs
    });

    const guard = isBrowserAutoOpenBlocked({
      autoOpen: options.openBrowser !== false,
      headless: options.headless
    });
    const browserCmd = resolveSystemBrowserCommand(ready.url, process.platform);
    const browser = guard.blocked
      ? {
          opened: false,
          skipped_reason: guard.reason,
          command: browserCmd.command,
          args: browserCmd.args
        }
      : await (options.openBrowserFn || openSystemBrowser)(ready.url, {
          autoOpen: true,
          headless: false
        });

    const elapsedMs = Date.now() - startedAt;
    if (options.onReady) {
      options.onReady({
        url: ready.url,
        package_manager: pm,
        pid: child.pid,
        browser,
        elapsed_ms: elapsedMs
      });
    }

    if (options.once) {
      await stopChildOnce();
      return {
        status: 'stopped',
        project_dir: manifest.projectDir,
        package_manager: pm,
        url: ready.url,
        pid: child.pid,
        browser,
        elapsed_ms: elapsedMs,
        once: true,
        exit_code: earlyExit ? (earlyExit as { code: number | null }).code : 0,
        signal: shutdownSignal
      };
    }

    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once('close', () => resolve());
    });

    const finalExit = earlyExit as { code: number | null; signal: NodeJS.Signals | null } | null;
    return {
      status: 'stopped',
      project_dir: manifest.projectDir,
      package_manager: pm,
      url: ready.url,
      pid: child.pid,
      browser,
      elapsed_ms: elapsedMs,
      once: false,
      exit_code: finalExit ? finalExit.code : null,
      signal: shutdownSignal || (finalExit ? finalExit.signal : null)
    };
  } catch (err) {
    await stopChildOnce();
    throw err;
  } finally {
    for (const sig of signals) process.removeListener(sig, onSignal);
  }
}
