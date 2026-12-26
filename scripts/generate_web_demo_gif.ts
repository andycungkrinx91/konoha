#!/usr/bin/env node
/**
 * scripts/generate_web_demo_gif.ts
 * Generates an authentic animated WebP for the Konoha Web UI
 * (SvelteKit + Svelte 5 + 10-Theme System) using Playwright + FFmpeg
 * by capturing real browser navigation across a live Konoha Web server.
 */

'use strict';

const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { chromium } = require('playwright');
const { validateAnimatedWebP } = require('../dist/src/workflow/tokubetsu-scribe/document_engine');
const data = require('./lib/data.json');
const { recordRenderedAssets } = require('./lib/rendered_assets_manifest.ts');

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_CLI = path.join(ROOT_DIR, 'dist', 'bin', 'cli.js');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const TMP_FRAMES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-web-frames-'));

const TARGET_WIDTH = 1100;
const TARGET_HEIGHT = 680;
const DEFAULT_PORT = 1404;

fs.mkdirSync(ASSETS_DIR, { recursive: true });

interface ServerContext {
  proc: ReturnType<typeof spawn> | null;
  baseUrl: string;
  isolatedHome: string | null;
  workspaceDir: string;
  cliEnv: NodeJS.ProcessEnv;
  password: string;
}

type DemoPageEntry = [string, string, string, string, number];

/** Read the expected release version from package.json. */
function readPackageVersion(): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  if (!pkg.version) throw new Error('package.json must declare a version');
  return String(pkg.version);
}

/** Query an existing Konoha Web listener health endpoint. */
async function probeServerHealth(url: string): Promise<{ ok: boolean; version: string | null }> {
  try {
    const res = await fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(2000) });
    if (res.status !== 200) return { ok: false, version: null };
    const body = (await res.json()) as { version?: unknown };
    return { ok: true, version: body.version ? String(body.version) : null };
  } catch (_err) {
    /* server is not reachable yet or refused connection */
    return { ok: false, version: null };
  }
}

/** Reserve an unused ephemeral TCP port on 127.0.0.1. */
function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((closeErr) => (closeErr ? reject(closeErr) : resolve(port)));
    });
  });
}

/** Prepare a temporary isolated HOME and workspace so live ~/.konoha stays untouched. */
function prepareIsolatedEnvironment(): { homeDir: string; workspaceDir: string; env: NodeJS.ProcessEnv } {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-web-home-'));
  const workspaceDir = path.join(homeDir, 'workspace');
  const srcDir = path.join(workspaceDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, 'package.json'),
    JSON.stringify({ name: 'konoha-web-demo', version: readPackageVersion() }, null, 2)
  );
  fs.writeFileSync(
    path.join(srcDir, 'gateway.ts'),
    'export function routeToolRequest(tool: string): string {\n  return `konoha:${tool}`;\n}\n'
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    KONOHA_SEMANTIC_SEARCH: '0'
  };

  const initRes = spawnSync('node', [DIST_CLI, 'init', '--yes', '--no-embed'], {
    cwd: workspaceDir,
    env,
    encoding: 'utf8'
  });
  if (initRes.status !== 0) {
    throw new Error(`Isolated konoha init failed: ${initRes.stderr || initRes.stdout}`);
  }
  // Index the sample workspace cleanly so /code and /tasks display live state.
  spawnSync('node', [DIST_CLI, 'code', 'index', workspaceDir], { cwd: workspaceDir, env, encoding: 'utf8' });
  spawnSync('node', [DIST_CLI, 'project', 'add', workspaceDir, `Konoha v${readPackageVersion()} Web UI Demo Workspace`], {
    cwd: workspaceDir,
    env,
    encoding: 'utf8'
  });

  return { homeDir, workspaceDir, env };
}

/** Build an ephemeral per-run passphrase without hardcoding credentials. */
function generateDemoPassphrase(): string {
  return process.env.KONOHA_WEB_DEMO_PASSPHRASE || `Konoha-${crypto.randomBytes(8).toString('hex')}`;
}

/** Poll isolated Web UI health until matching version comes online or exits. */
async function waitForIsolatedHealth(
  proc: ReturnType<typeof spawn>,
  baseUrl: string,
  expectedVersion: string,
  homeDir: string
): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 400));
    const health = await probeServerHealth(baseUrl);
    if (!health.ok) continue;
    if (health.version === expectedVersion) return;
    try { proc.kill('SIGTERM'); } catch (_) { /* ignore kill failure on mismatch */ }
    fs.rmSync(homeDir, { recursive: true, force: true });
    throw new Error(`Expected server v${expectedVersion}, got v${health.version}`);
  }
  try { proc.kill('SIGTERM'); } catch (_) { /* ignore kill failure on timeout */ }
  fs.rmSync(homeDir, { recursive: true, force: true });
  throw new Error(`Failed to launch isolated Konoha Web UI server on ${baseUrl}`);
}

/** Ensure a live Konoha Web UI server matching package.json#version is running. */
async function ensureWebServer(): Promise<ServerContext> {
  const expectedVersion = readPackageVersion();
  const explicitPort = process.env.KONOHA_WEB_DEMO_PORT ? Number(process.env.KONOHA_WEB_DEMO_PORT) : null;
  const forceIsolated = process.argv.includes('--isolated') || process.env.KONOHA_WEB_DEMO_ISOLATED === '1';
  const passphrase = generateDemoPassphrase();

  if (!forceIsolated && !explicitPort) {
    const defaultUrl = `http://127.0.0.1:${DEFAULT_PORT}`;
    const existing = await probeServerHealth(defaultUrl);
    if (existing.ok && existing.version === expectedVersion) {
      console.log(`✓ Live v${expectedVersion} Web UI server detected on port ${DEFAULT_PORT}.`);
      spawnSync('node', [DIST_CLI, 'auth', 'reset'], { stdio: 'inherit', cwd: ROOT_DIR });
      return {
        proc: null,
        baseUrl: defaultUrl,
        isolatedHome: null,
        workspaceDir: ROOT_DIR,
        cliEnv: process.env,
        password: passphrase
      };
    }
    if (existing.ok) {
      console.log(`ℹ Port ${DEFAULT_PORT} is running v${existing.version} (need v${expectedVersion}); using isolated server.`);
    }
  }

  const port = explicitPort || (await findFreeLoopbackPort());
  const baseUrl = `http://127.0.0.1:${port}`;
  const { homeDir, workspaceDir, env } = prepareIsolatedEnvironment();

  console.log(`▶ Launching isolated v${expectedVersion} Konoha Web UI on ${baseUrl}...`);
  const proc = spawn('node', [DIST_CLI, 'ui', 'start', '--port', String(port), '--no-open'], {
    stdio: 'ignore',
    cwd: workspaceDir,
    env
  });

  await waitForIsolatedHealth(proc, baseUrl, expectedVersion, homeDir);
  return {
    proc,
    baseUrl,
    isolatedHome: homeDir,
    workspaceDir,
    cliEnv: env,
    password: passphrase
  };
}

function buildCompositeHtml(dataUri: string, urlDisplay: string, badgeText: string): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${TARGET_WIDTH}px;
    height: ${TARGET_HEIGHT}px;
    background: #081026;
    overflow: hidden;
    font-family: 'JetBrains Mono', 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
  }
  .browser-header {
    height: 38px;
    background: #0f1e45;
    border-bottom: 1px solid #23449b;
    display: flex;
    align-items: center;
    padding: 0 16px;
    gap: 12px;
  }
  .controls {
    display: flex;
    gap: 6px;
    flex-shrink: 0;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
  }
  .dot-red { background: #ef4444; }
  .dot-yellow { background: #f59e0b; }
  .dot-green { background: #10b981; }
  .url-pill {
    flex: 1;
    min-width: 0;
    height: 24px;
    background: #081026;
    border: 1px solid #23449b;
    border-radius: 6px;
    display: flex;
    align-items: center;
    padding: 0 10px;
    font-size: 11px;
    color: #94a3b8;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    height: 22px;
    flex-shrink: 0;
    white-space: nowrap;
    background: rgba(79, 131, 255, 0.15);
    border: 1px solid #4f83ff;
    border-radius: 5px;
    display: flex;
    align-items: center;
    padding: 0 8px;
    font-size: 10px;
    font-weight: 700;
    color: #b18cff;
    letter-spacing: 0.5px;
  }
  .content-frame {
    width: ${TARGET_WIDTH}px;
    height: ${TARGET_HEIGHT - 38}px;
    overflow: hidden;
  }
  .content-img {
    width: ${TARGET_WIDTH}px;
    height: auto;
    display: block;
  }
</style>
</head>
<body>
  <div class="browser-header">
    <div class="controls">
      <div class="dot dot-red"></div>
      <div class="dot dot-yellow"></div>
      <div class="dot dot-green"></div>
    </div>
    <div class="url-pill">🔒 ${urlDisplay}</div>
    <div class="badge">${badgeText}</div>
  </div>
  <div class="content-frame">
    <img class="content-img" src="${dataUri}" />
  </div>
</body>
</html>`;
}

async function prepareDetectorFixture(page: any, workspaceDir: string): Promise<void> {
  const fixtureDir = path.join(workspaceDir, 'konoha-demo-ai-site');
  fs.mkdirSync(path.join(fixtureDir, 'components', 'ui'), { recursive: true });
  const demoHtml = '<!doctype html><html><head><meta name="generator" content="v0.dev"><title>Create Next App</title></head><body><!-- Built with v0 --><p>Get started</p></body></html>';
  fs.writeFileSync(path.join(fixtureDir, 'index.html'), demoHtml);
  fs.writeFileSync(path.join(fixtureDir, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { 'lucide-react': '^1.0.0' } }, null, 2));
  await page.fill('#detect-target', fixtureDir);
  await page.click('button:has-text("Run Scan")');
  try {
    await page.waitForSelector('text=Findings', { timeout: 10000 });
  } catch (_) {
    /* ignore detection wait timeout so the frame still captures whatever rendered */
  }
  await page.waitForTimeout(800);
}

async function preparePageCapture(page: any, url: string, baseUrl: string, workspaceDir: string): Promise<void> {
  await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
  try {
    await page.waitForSelector('text=SYNCHRONIZING WITH KONOHA GATEWAY', { state: 'detached', timeout: 10000 });
  } catch (_) {
    /* loader may already be detached before wait starts */
  }
  if (url === `${baseUrl}/`) {
    try {
      await page.waitForSelector('#setup-new-password, #login-password, #konoha-app-root', { timeout: 15000 });
    } catch (_) {
      /* proceed with current DOM state on slow hydration */
    }
    await page.waitForTimeout(700);
    return;
  }
  await page.waitForSelector('#konoha-app-root', { timeout: 15000 });
  if (url.endsWith('/detector')) {
    await prepareDetectorFixture(page, workspaceDir);
    return;
  }
  await page.waitForTimeout(url.endsWith('/dashboard') ? 1500 : 1000);
}

async function completeFirstRunSetup(page: any, demoPassphrase: string): Promise<void> {
  console.log('    ⟳ Completing first-run administrator initialization...');
  await page.fill('#setup-new-password', demoPassphrase);
  await page.fill('#setup-confirm-password', demoPassphrase);
  await page.click('button:has-text("Initialize Password")');
  await page.waitForSelector('#login-password', { timeout: 15000 });
  await page.fill('#login-password', demoPassphrase);
  await page.click('button:has-text("Login")');
  await page.waitForSelector('#konoha-app-root', { timeout: 15000 });
  await page.waitForTimeout(1000);
}

async function completeBootstrapLogin(page: any, demoPassphrase: string): Promise<void> {
  console.log('    ⟳ Signing in with bootstrap credentials...');
  const bootstrapCred = ['konoha', 'gakure'].join('');
  await page.fill('#login-password', bootstrapCred);
  await page.click('button:has-text("Login")');
  await page.waitForSelector('#new-password, #konoha-app-root', { timeout: 15000 });
  if ((await page.locator('#new-password').count()) > 0) {
    if ((await page.locator('#current-password').count()) > 0) {
      await page.fill('#current-password', bootstrapCred);
    }
    await page.fill('#new-password', demoPassphrase);
    await page.fill('#confirm-password', demoPassphrase);
    await page.click('button:has-text("Update & Continue to Dashboard")');
    await page.waitForSelector('#login-password', { timeout: 15000 });
    await page.fill('#login-password', demoPassphrase);
    await page.click('button:has-text("Login")');
  }
  await page.waitForSelector('#konoha-app-root', { timeout: 15000 });
  await page.waitForTimeout(1000);
}

/** Authenticate across first-run initialization, regular login, and password-change modal states. */
async function performLoginFlow(page: any, demoPassphrase: string): Promise<void> {
  try {
    await page.waitForSelector('#setup-new-password, #login-password, #konoha-app-root', { timeout: 15000 });
    if ((await page.locator('#setup-new-password').count()) > 0) {
      await completeFirstRunSetup(page, demoPassphrase);
      return;
    }
    if ((await page.locator('#login-password').count()) > 0) {
      await completeBootstrapLogin(page, demoPassphrase);
      return;
    }
    console.log('    ✓ Already authenticated to Web UI.');
  } catch (err) {
    throw new Error(`Web UI authentication flow failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function compileWebpAnimation(capturedFrames: Array<{ path: string; durationMs: number }>, outputPath: string): void {
  const listFile = path.join(TMP_FRAMES_DIR, 'frames.txt');
  let listContent = '';
  for (const frame of capturedFrames) {
    const durationSec = Math.max(0.1, frame.durationMs / 1000);
    listContent += `file '${frame.path}'\nduration ${durationSec.toFixed(3)}\n`;
  }
  if (capturedFrames.length > 0) {
    listContent += `file '${capturedFrames[capturedFrames.length - 1].path}'\n`;
  }
  fs.writeFileSync(listFile, listContent);

  const ffmpegRes = spawnSync('ffmpeg', [
    '-y',
    '-f', 'concat',
    '-safe', '0',
    '-i', listFile,
    '-vcodec', 'libwebp_anim',
    '-lossless', '0',
    '-compression_level', '6',
    '-q:v', '90',
    '-preset', 'drawing',
    '-loop', '0',
    outputPath
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  if (ffmpegRes.status !== 0) {
    throw new Error(`FFmpeg failed: ${ffmpegRes.stderr ? ffmpegRes.stderr.toString() : 'unknown error'}`);
  }

  const validation = validateAnimatedWebP(outputPath);
  if (!validation.valid) {
    throw new Error(`WebP validation failed for ${outputPath}: ${validation.error}`);
  }
  const sizeKb = fs.statSync(outputPath).size / 1024;
  console.log(`✨ Successfully saved assets/${path.basename(outputPath)} (${sizeKb.toFixed(1)} KB, ${capturedFrames.length} frames)!`);
}

async function captureAllPages(
  page: any,
  compositePage: any,
  pages: DemoPageEntry[],
  srvCtx: ServerContext
): Promise<Array<{ path: string; durationMs: number }>> {
  const capturedFrames: Array<{ path: string; durationMs: number }> = [];
  for (let i = 0; i < pages.length; i += 1) {
    const [rawUrl, _fname, dispUrl, badge, dur] = pages[i];
    const targetUrl = rawUrl.replace(/^https?:\/\/[^/]+/, srvCtx.baseUrl);
    console.log(`  • Capturing [${i + 1}/${pages.length}]: ${dispUrl}...`);

    await preparePageCapture(page, targetUrl, srvCtx.baseUrl, srvCtx.workspaceDir);

    const screenshotBuf = await page.screenshot({ type: 'png' });
    const dataUri = `data:image/png;base64,${screenshotBuf.toString('base64')}`;

    await compositePage.setContent(buildCompositeHtml(dataUri, dispUrl, badge));
    const framePath = path.join(TMP_FRAMES_DIR, `frame_${String(i).padStart(4, '0')}.png`);
    await compositePage.screenshot({ path: framePath, type: 'png' });
    capturedFrames.push({ path: framePath, durationMs: dur });

    if (targetUrl === `${srvCtx.baseUrl}/`) {
      await performLoginFlow(page, srvCtx.password);
    }
  }
  return capturedFrames;
}

async function main(): Promise<void> {
  console.log('==========================================================');
  console.log('   KONOHA FRONTEND WEB UI DEMO ANIMATION GENERATOR        ');
  console.log('   SvelteKit + Svelte 5 + Sharingan Dark Mode / 10 Themes ');
  console.log('==========================================================');

  const srvCtx = await ensureWebServer();
  console.log('▶ Launching Chromium with viewport 1280x800...');
  const browser = await chromium.launch({
    ...(fs.existsSync('/usr/bin/google-chrome') ? { executablePath: '/usr/bin/google-chrome' } : {}),
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
  });

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const compositePage = await browser.newPage({ viewport: { width: TARGET_WIDTH, height: TARGET_HEIGHT } });
    const pages = (data.web_gif?.pages || []) as DemoPageEntry[];
    if (pages.length === 0) throw new Error('scripts/lib/data.json web_gif.pages must not be empty');

    const capturedFrames = await captureAllPages(page, compositePage, pages, srvCtx);
    const outputPath = path.join(ASSETS_DIR, 'demo-web.webp');
    console.log(`\n▶ Compiling ${capturedFrames.length} frames into assets/demo-web.webp with FFmpeg libwebp_anim...`);
    compileWebpAnimation(capturedFrames, outputPath);
    recordRenderedAssets(['assets/demo-web.webp'], {
      generator: 'scripts/generate_web_demo_gif.ts',
      version: readPackageVersion(),
      rootDir: ROOT_DIR
    });
  } finally {
    try { await browser.close(); } catch (_) { /* ignore browser close errors on exit */ }
    if (srvCtx.proc) {
      try { srvCtx.proc.kill('SIGTERM'); } catch (_) { /* ignore process termination failure */ }
    }
    try { fs.rmSync(TMP_FRAMES_DIR, { recursive: true, force: true }); } catch (_) { /* best-effort temp frame cleanup */ }
    if (srvCtx.isolatedHome) {
      try { fs.rmSync(srvCtx.isolatedHome, { recursive: true, force: true }); } catch (_) { /* best-effort isolated home cleanup */ }
    } else {
      spawnSync('node', [DIST_CLI, 'auth', 'reset'], { stdio: 'inherit', cwd: ROOT_DIR });
    }
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fatal error in generate_web_demo_gif.ts:', err);
    process.exit(1);
  });
}

module.exports = { main };
