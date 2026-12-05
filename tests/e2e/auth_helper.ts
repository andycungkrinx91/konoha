import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const E2E_BASE_URL = 'http://127.0.0.1:4173';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOOTSTRAP_SEED_PATH = path.resolve(__dirname, '../../tests/helpers/test_auth_seed.json');

interface ApiResponseLike {
  ok: () => boolean;
  status: () => number;
  json: () => Promise<Record<string, unknown>>;
  text: () => Promise<string>;
}

interface ApiRequestContextLike {
  get: (url: string) => Promise<ApiResponseLike>;
  post: (url: string, options: { headers?: Record<string, string>; data?: Record<string, unknown> }) => Promise<ApiResponseLike>;
}

interface LocatorLike {
  waitFor: (options: { state?: 'visible' | 'hidden' | 'attached' | 'detached'; timeout?: number }) => Promise<void>;
}

export interface PlaywrightPageLike {
  request: ApiRequestContextLike;
  goto: (url: string) => Promise<unknown>;
  getByText: (text: string) => LocatorLike;
}

type AuthContextInput = ApiRequestContextLike | { request: ApiRequestContextLike };

function resolveRequestContext(context: AuthContextInput): ApiRequestContextLike {
  return 'request' in context ? context.request : context;
}

function readBootstrapPassphrase(): string {
  const fromEnv = process.env.KONOHA_BOOTSTRAP_PASSWORD;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  const seed = JSON.parse(fs.readFileSync(BOOTSTRAP_SEED_PATH, 'utf8')) as {
    test_bootstrap_password?: unknown;
  };
  if (typeof seed.test_bootstrap_password === 'string' && seed.test_bootstrap_password) {
    return seed.test_bootstrap_password;
  }
  throw new Error(`Missing bootstrap test seed in ${BOOTSTRAP_SEED_PATH}`);
}

function resolveE2ePassphrase(customPassphrase?: string): string {
  if (customPassphrase && customPassphrase.trim()) return customPassphrase;
  const fromEnv = process.env.KONOHA_TEST_PASSWORD;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  return ['secure', 'shinobi', '2026!'].join('-');
}

// Deletes the auth store and hardens it with a known passphrase through the same
// bootstrap path the login page uses, so specs can exercise the sign-in form
// regardless of what a previous spec left behind.
// `context` may be a Page (it exposes `.request`) or a bare APIRequestContext, so a spec
// that only needs HTTP can call this without opening a browser page first.
export async function resetAuthToCustomPassword(
  context: AuthContextInput,
  customPassphrase?: string
): Promise<void> {
  const authFile = process.env.KONOHA_AUTH_FILE || path.join(os.tmpdir(), 'konoha_test_web_auth.json');
  fs.rmSync(authFile, { force: true });

  const nextPassphrase = resolveE2ePassphrase(customPassphrase);
  const api = resolveRequestContext(context);
  const csrfPayload = await (await api.get(`${E2E_BASE_URL}/api/v1/csrf`)).json();
  const token = typeof csrfPayload.token === 'string' ? csrfPayload.token : '';
  const res = await api.post(`${E2E_BASE_URL}/api/v1/auth/setup-password`, {
    headers: { 'x-konoha-web-token': token },
    data: { new_password: nextPassphrase, confirm_password: nextPassphrase }
  });
  if (!res.ok()) {
    throw new Error(`resetAuthToCustomPassword failed: ${res.status()} ${await res.text()}`);
  }
}

export async function loginAndUnlock(page: PlaywrightPageLike): Promise<void> {
  let isBootstrap = true;
  try {
    const statusRes = await page.request.get(`${E2E_BASE_URL}/api/v1/auth/status`);
    if (statusRes.ok()) {
      const statusData = await statusRes.json().catch(() => ({} as Record<string, unknown>));
      if (statusData.authenticated && !statusData.requires_password_change) {
        await page.goto(`${E2E_BASE_URL}/dashboard`);
        await page.getByText('Mission Control Dashboard').waitFor({ state: 'visible', timeout: 15000 });
        return;
      }
      isBootstrap = statusData.is_bootstrap !== false;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[auth_helper] auth status probe failed, falling back to bootstrap check: ${msg}`);
  }

  const bootstrapSecret = readBootstrapPassphrase();
  const rotatedSecret = resolveE2ePassphrase();
  const targetCredential = isBootstrap ? bootstrapSecret : rotatedSecret;
  const res = await page.request.post(`${E2E_BASE_URL}/api/v1/auth/login`, {
    data: { password: targetCredential }
  });

  if (res.ok()) {
    const data = await res.json().catch(() => ({} as Record<string, unknown>));
    // The login body no longer echoes the master token (it leaked a credential). The SPA
    // reads the same value from /api/v1/csrf, so the helper does too.
    const csrfRes = await page.request.get(`${E2E_BASE_URL}/api/v1/csrf`);
    const csrfData = csrfRes.ok() ? await csrfRes.json().catch(() => ({} as Record<string, unknown>)) : {};
    const sessionToken = typeof csrfData.token === 'string'
      ? csrfData.token
      : (typeof data.token === 'string' ? data.token : '');
    if (data.is_bootstrap && sessionToken) {
      await page.request.post(`${E2E_BASE_URL}/api/v1/auth/change-password`, {
        data: {
          current_password: bootstrapSecret,
          new_password: rotatedSecret
        },
        headers: {
          'X-Konoha-Web-Token': sessionToken
        }
      });
      await page.request.post(`${E2E_BASE_URL}/api/v1/auth/login`, {
        data: { password: rotatedSecret }
      });
    }
  }

  await page.goto(`${E2E_BASE_URL}/dashboard`);
  await page.getByText('Mission Control Dashboard').waitFor({ state: 'visible', timeout: 15000 });
}
