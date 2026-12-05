/**
 * Shared Chromium launcher and offline request interception utilities.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getConfigValue } from '@konoha/kernel';
import { loadHostExternalPackage } from '../../host_bridges.js';

export interface ChromiumLaunchOptions {
  extraArgs?: string[];
}

interface PlaywrightRoute {
  request: () => { url: () => string };
  continue: () => Promise<void>;
  abort: () => Promise<void>;
}

export interface PlaywrightPageLike {
  route?: (pattern: string, handler: (route: PlaywrightRoute) => Promise<void> | void) => Promise<void>;
  [key: string]: unknown;
}

export interface PlaywrightModuleLike {
  chromium: {
    launch: (opts: { headless: boolean; args: string[]; executablePath?: string }) => Promise<unknown>;
  };
}

let playwrightModule: PlaywrightModuleLike | null = null;

export function getPlaywright(): PlaywrightModuleLike {
  if (!playwrightModule) {
    try {
      playwrightModule = loadHostExternalPackage<PlaywrightModuleLike>('playwright');
    } catch {
      throw new Error('Playwright is required for browser rendering. Please run: pnpm add -D playwright');
    }
  }
  return playwrightModule;
}

function _ensurePlaywrightBrowsersPath(): void {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return;
  const defaultPlaywrightDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(defaultPlaywrightDir)) return;
  try {
    const realHome = os.userInfo?.()?.homedir || process.env.USERPROFILE || '';
    const realCache = path.join(realHome, '.cache', 'ms-playwright');
    if (realHome && fs.existsSync(realCache)) {
      process.env.PLAYWRIGHT_BROWSERS_PATH = realCache;
    }
  } catch { /* best-effort lookup for sandboxed HOME runs */ }
}

/**
 * Launch Chromium with standard headless flags and `--no-sandbox` fallback only when host SUID/EPERM blocks launch.
 */
export async function launchChromium(options: ChromiumLaunchOptions = {}): Promise<unknown> {
  _ensurePlaywrightBrowsersPath();

  const playwright = getPlaywright();
  const configuredChrome = getConfigValue('chrome_path');
  const chromePath = process.env.KONOHA_CHROME_PATH || (typeof configuredChrome === 'string' && configuredChrome ? configuredChrome : null);
  const extraArgs = Array.isArray(options.extraArgs) ? options.extraArgs : [];
  const baseArgs = ['--disable-dev-shm-usage', '--disable-gpu', ...extraArgs];
  const launchOpts: { headless: boolean; args: string[]; executablePath?: string } = {
    headless: true,
    args: [...baseArgs]
  };
  if (chromePath) launchOpts.executablePath = chromePath;

  try {
    return await playwright.chromium.launch(launchOpts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('sandbox') || msg.includes('SUID') || msg.includes('EPERM')) {
      process.stderr.write('[konoha:chromium] Warning: falling back to --no-sandbox due to host environment constraints\n');
      return playwright.chromium.launch({
        ...launchOpts,
        args: ['--no-sandbox', '--disable-setuid-sandbox', ...baseArgs]
      });
    }
    throw err;
  }
}

/**
 * Block outbound page requests outside `data:` and `about:` inline content.
 */
export async function setupOfflineInterception(page: PlaywrightPageLike | null | undefined): Promise<void> {
  if (!page || typeof page.route !== 'function') return;
  await page.route('**', (route) => {
    const url = route.request().url().toLowerCase();
    if (url.startsWith('data:') || url.startsWith('about:') || url === 'about:blank') {
      return route.continue();
    }
    return route.abort();
  });
}

export function escapeHtml(str: unknown): string {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
