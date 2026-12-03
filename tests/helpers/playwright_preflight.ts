'use strict';

/**
 * Shared Playwright/Chromium availability preflight for browser-dependent suites.
 * Emits a runner-recognized `SKIP <suite>: <reason>` locally when Chromium is absent,
 * and fails loudly when CI=true.
 */

const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');

export interface ChromiumProbeResult {
  available: boolean;
  reason?: string;
  executablePath?: string;
}

export interface ChromiumPreflightOptions {
  env?: NodeJS.ProcessEnv;
  requireFn?: (id: string) => unknown;
  existsSyncFn?: (p: string) => boolean;
  logFn?: (line: string) => void;
  probeLaunch?: boolean;
}

interface PlaywrightModuleShape {
  chromium?: {
    executablePath?: () => string;
    launch?: (opts: Record<string, unknown>) => Promise<{ close: () => Promise<void> }>;
  };
}

const MISSING_CHROMIUM_ERROR_RE = /Executable doesn't exist|Please run[\s\S]*playwright install|error while loading shared libraries|Failed to launch.*chromium|playwright.*not.*installed|browserType\.launch/i;

function _suiteName(suiteFileOrName?: string): string {
  return path.basename(suiteFileOrName || process.argv[1] || 'test_suite.ts');
}

function isCiStrict(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.CI || '').trim().toLowerCase() === 'true';
}

function isMissingChromiumError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return MISSING_CHROMIUM_ERROR_RE.test(msg);
}

/**
 * Check whether Playwright and its Chromium binary are resolvable on disk without launching a browser.
 */
function probeChromiumAvailability(options: ChromiumPreflightOptions = {}): ChromiumProbeResult {
  const env = options.env || process.env;
  const existsSyncFn = options.existsSyncFn || fs.existsSync;
  const requireFn = options.requireFn || require;

  const customChrome = env.KONOHA_CHROME_PATH;
  if (customChrome) {
    if (existsSyncFn(customChrome)) {
      return { available: true, executablePath: customChrome };
    }
    return {
      available: false,
      executablePath: customChrome,
      reason: `KONOHA_CHROME_PATH binary missing at ${customChrome}`
    };
  }

  let pw: PlaywrightModuleShape;
  try {
    pw = requireFn('playwright') as PlaywrightModuleShape;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { available: false, reason: `playwright package unavailable: ${msg}` };
  }

  const execPathFn = pw?.chromium?.executablePath;
  if (typeof execPathFn !== 'function') {
    return { available: false, reason: 'playwright.chromium.executablePath() is unavailable' };
  }

  try {
    const executablePath = execPathFn.call(pw.chromium);
    if (!executablePath || !existsSyncFn(executablePath)) {
      return {
        available: false,
        executablePath: String(executablePath || ''),
        reason: `Chromium binary missing at ${executablePath || '<unknown>'} (run: npx playwright install chromium)`
      };
    }
    return { available: true, executablePath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { available: false, reason: `Chromium lookup failed: ${msg}` };
  }
}

/**
 * Report a missing Chromium browser: skip locally with `SKIP <suite>: <reason>`, or throw under CI=true.
 */
function handleMissingChromium(
  suiteFileOrName: string,
  reason: string,
  options: ChromiumPreflightOptions = {}
): false {
  const suiteName = _suiteName(suiteFileOrName);
  const env = options.env || process.env;
  if (isCiStrict(env)) {
    throw new Error(`[${suiteName}] Chromium/Playwright browser required under CI=true: ${reason}`);
  }
  const log = options.logFn || console.log;
  log(`SKIP ${suiteName}: ${reason}`);
  return false;
}

/**
 * Preflight Chromium availability (and optional quick headless launch probe) before any PASS output.
 */
async function ensureChromiumOrSkip(
  suiteFileOrName: string,
  options: ChromiumPreflightOptions = {}
): Promise<boolean> {
  const probe = probeChromiumAvailability(options);
  if (!probe.available) {
    return handleMissingChromium(suiteFileOrName, probe.reason || 'Chromium binary missing', options);
  }
  if (!options.probeLaunch) {
    return true;
  }

  const requireFn = options.requireFn || require;
  try {
    const pw = requireFn('playwright') as PlaywrightModuleShape;
    const launchFn = pw?.chromium?.launch;
    if (typeof launchFn !== 'function') {
      return handleMissingChromium(suiteFileOrName, 'playwright.chromium.launch() is unavailable', options);
    }
    const browser = await launchFn.call(pw.chromium, {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    await browser.close().catch(() => {});
    return true;
  } catch (err) {
    if (isMissingChromiumError(err)) {
      const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
      return handleMissingChromium(suiteFileOrName, msg, options);
    }
    throw err;
  }
}

/**
 * Convert a runtime missing-Chromium launch failure into SKIP locally, or fail loudly when CI=true.
 * Unrelated errors always rethrow intact.
 */
function handleChromiumLaunchFailure(
  suiteFileOrName: string,
  err: unknown,
  options: ChromiumPreflightOptions = {}
): false {
  if (isMissingChromiumError(err)) {
    const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
    return handleMissingChromium(suiteFileOrName, msg, options);
  }
  throw err;
}

module.exports = {
  isCiStrict,
  isMissingChromiumError,
  probeChromiumAvailability,
  handleMissingChromium,
  ensureChromiumOrSkip,
  handleChromiumLaunchFailure
};
