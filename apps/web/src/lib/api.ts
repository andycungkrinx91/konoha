// Client API helper with CSRF token support and centralized error/notification mapping.
import { toast } from '#lib/state/toast.svelte.ts';

const DEFAULT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const TOKEN_REFRESH_SKEW_MS = 60 * 1000;

let memoryToken = '';
let tokenExpiresAt = 0;
let isOnlineListenerAttached = false;
let inflightTokenPromise: Promise<string> | null = null;

function attachOnlineRecoveryListener() {
  if (typeof window === 'undefined' || isOnlineListenerAttached) return;
  isOnlineListenerAttached = true;
  window.addEventListener('online', () => {
    toast.success('Network connection restored. Village gateway online.');
  });
}

function getToken() {
  return memoryToken;
}

export async function initToken(forceRefresh = false) {
  if (typeof window === 'undefined') return '';
  if (!forceRefresh && inflightTokenPromise) return inflightTokenPromise;
  const fetchPromise = (async () => {
    try {
      const csrfRes = await fetch('/api/v1/csrf');
      if (!csrfRes.ok) return getToken();
      const csrfData = await csrfRes.json();
      if (csrfData?.token) {
        memoryToken = csrfData.token;
        const ttlMs = Number.parseInt(csrfData.ttl_ms, 10) || DEFAULT_TOKEN_TTL_MS;
        tokenExpiresAt = Date.now() + ttlMs;
        return memoryToken;
      }
    } catch {
      // CSRF fetch failed — leave token empty; request will fail with 403 and retry
    }
    return getToken();
  })();
  inflightTokenPromise = fetchPromise;
  try {
    return await fetchPromise;
  } finally {
    if (inflightTokenPromise === fetchPromise) {
      inflightTokenPromise = null;
    }
  }
}

export async function ensureValidToken() {
  if (!memoryToken || Date.now() >= tokenExpiresAt - TOKEN_REFRESH_SKEW_MS) {
    return initToken();
  }
  return memoryToken;
}

export interface ApiRequestOptions extends RequestInit {
  _retried?: boolean;
}

export function getErrorMessage(err: unknown, fallback = 'Unknown error'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.length > 0) return msg;
  }
  return typeof err === 'string' && err.length > 0 ? err : fallback;
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown> | null;
  errorId: string;

  constructor(message: string, status: number, data: unknown = null, errorId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    const dataErrorId = this.data && typeof this.data.error_id === 'string' ? this.data.error_id : undefined;
    this.errorId = errorId || dataErrorId || 'err_' + Date.now().toString(36);
  }
}

async function retryWithFreshToken(endpoint: string, options: ApiRequestOptions): Promise<Response | null> {
  memoryToken = '';
  tokenExpiresAt = 0;
  const freshToken = await initToken(true);
  if (!freshToken) return null;
  const retryHeaders = {
    'Content-Type': 'application/json',
    'X-Konoha-Web-Token': freshToken,
    ...(options.headers as Record<string, string> | undefined)
  };
  const { _retried: _, ...fetchOpts } = options;
  try {
    return await fetch(endpoint, {
      ...fetchOpts,
      headers: retryHeaders
    });
  } catch (retryErr) {
    const safeRetryMsg = getErrorMessage(retryErr, 'Network connection failed during retry');
    toast.error('Network connection failed during retry.');
    throw new ApiError(safeRetryMsg, 0, null, 'err_offline');
  }
}

function handleApiError(res: Response, data: Record<string, any> | string | null, endpoint: string): never {
  const rec = data && typeof data === 'object' ? data : null;
  const errorMsg = (rec && (rec.message || rec.error))
    ? String(rec.message || rec.error)
    : ('Request failed with status ' + res.status);
  const errorId = (rec && rec.error_id) ? String(rec.error_id) : ('err_' + Date.now().toString(36));

  if (res.status === 401 && !endpoint.includes('/api/v1/auth/status') && !endpoint.includes('/api/v1/auth/login')) {
    toast.warning('Session expired. Please log in again.');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('konoha:session-expired'));
    }
  }
  if (res.status === 429) {
    const retryAfter = res.headers.get('Retry-After') || rec?.retry_after || 'a few';
    toast.warning(`Rate limit exceeded. Gateway cooling down, retry in ${retryAfter}s.`);
  }
  if (res.status >= 500) {
    toast.error(`Gateway error (${res.status}): ${errorMsg} [${errorId}]`);
  }

  throw new ApiError(errorMsg, res.status, data, errorId);
}

async function parseResponseBody(res: Response): Promise<Record<string, any> | string | null> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return await res.text();
  }
  try {
    return (await res.json()) as Record<string, any>;
  } catch (_) {
    return null;
  }
}

export async function apiRequest(endpoint: string, options: ApiRequestOptions = {}): Promise<any> {
  attachOnlineRecoveryListener();

  const token = await ensureValidToken();

  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { 'X-Konoha-Web-Token': token } : {}),
    ...(options.headers as Record<string, string> | undefined)
  };
  const { _retried: alreadyRetried, ...fetchOptions } = options;

  let res: Response;
  try {
    res = await fetch(endpoint, {
      ...fetchOptions,
      headers
    });
  } catch (networkErr) {
    if (networkErr instanceof Error && networkErr.name === 'AbortError') throw networkErr;
    const safeMsg = getErrorMessage(networkErr, 'Network connection failed');
    toast.error('Network connection failed. Unable to reach gateway.');
    throw new ApiError(safeMsg, 0, null, 'err_offline');
  }

  if ((res.status === 401 || res.status === 403) && !alreadyRetried) {
    const retriedRes = await retryWithFreshToken(endpoint, { ...options, _retried: true });
    if (retriedRes) res = retriedRes;
  }

  const data = await parseResponseBody(res);
  if (!res.ok) {
    handleApiError(res, data, endpoint);
  }

  return data;
}

export const api = {
  get: (url: string, opts: RequestInit = {}) => apiRequest(url, { ...opts, method: 'GET' }),
  post: (url: string, body?: unknown) => apiRequest(url, { method: 'POST', body: JSON.stringify(body) }),
  put: (url: string, body?: unknown) => apiRequest(url, { method: 'PUT', body: JSON.stringify(body) }),
  patch: (url: string, body?: unknown) => apiRequest(url, { method: 'PATCH', body: JSON.stringify(body) }),
  delete: (url: string, body?: unknown) => apiRequest(url, { method: 'DELETE', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
  del: (url: string, body?: unknown) => apiRequest(url, { method: 'DELETE', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
};

async function readJson(res: Response): Promise<Record<string, any> | null> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) return null;
  try {
    return (await res.json()) as Record<string, any>;
  } catch (_) {
    return null;
  }
}

export async function login(password: string) {
  let res;
  try {
    res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
  } catch (_) {
    throw new ApiError('Gateway server is unreachable or offline', 0, null, 'err_offline');
  }

  const data = await readJson(res);
  if (!res.ok) {
    const msg = (data && (data.message || data.error)) || 'Invalid passphrase';
    throw new ApiError(msg, res.status, data, data?.error_id);
  }
  if (!data) {
    throw new ApiError('Unexpected response from the authentication gateway', res.status, null);
  }
  if (data.token) {
    memoryToken = data.token;
    tokenExpiresAt = Date.now() + DEFAULT_TOKEN_TTL_MS;
  }
  return data;
}

export async function getAuthStatus() {
  try {
    const res = await fetch('/api/v1/auth/status', { cache: 'no-store' });
    if (!res.ok) {
      return { authenticated: false, is_bootstrap: false, requires_password_change: false };
    }
    const data = await readJson(res);
    if (!data) {
      return { authenticated: false, is_bootstrap: false, requires_password_change: false };
    }
    return data;
  } catch (_) {
    return { authenticated: false, is_bootstrap: false, requires_password_change: false };
  }
}

async function csrfHeaders() {
  const token = await ensureValidToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { 'X-Konoha-Web-Token': token } : {})
  };
}

export async function changePassword(currentPassword: string, newPassword: string, confirmPassword?: string) {
  let res;
  try {
    const payload: { current_password: string; new_password: string; confirm_password?: string } = {
      current_password: currentPassword,
      new_password: newPassword
    };
    if (typeof confirmPassword === 'string') {
      payload.confirm_password = confirmPassword;
    }
    res = await fetch('/api/v1/auth/change-password', {
      method: 'POST',
      headers: await csrfHeaders(),
      body: JSON.stringify(payload)
    });
  } catch (_) {
    throw new ApiError('Gateway server is unreachable or offline', 0, null, 'err_offline');
  }

  const data = await readJson(res);
  if (!res.ok) {
    const msg = (data && (data.message || data.error)) || 'Password change failed';
    throw new ApiError(msg, res.status, data, data?.error_id);
  }
  return data;
}

export async function setupInitialPassword(newPassword: string, confirmPassword: string) {
  let res;
  try {
    res = await fetch('/api/v1/auth/setup-password', {
      method: 'POST',
      headers: await csrfHeaders(),
      body: JSON.stringify({ new_password: newPassword, confirm_password: confirmPassword })
    });
  } catch (_) {
    throw new ApiError('Gateway server is unreachable or offline', 0, null, 'err_offline');
  }

  const data = await readJson(res);
  if (!res.ok) {
    const msg = (data && (data.message || data.error)) || 'Initial password setup failed';
    throw new ApiError(msg, res.status, data, data?.error_id);
  }
  return data;
}

export async function resetPassword(currentPassword: string) {
  let res;
  try {
    res = await fetch('/api/v1/auth/reset-password', {
      method: 'POST',
      headers: await csrfHeaders(),
      body: JSON.stringify({ current_password: currentPassword })
    });
  } catch (_) {
    throw new ApiError('Gateway server is unreachable or offline', 0, null, 'err_offline');
  }

  const data = await readJson(res);
  if (!res.ok) {
    const msg = (data && (data.message || data.error)) || 'Password reset failed';
    throw new ApiError(msg, res.status, data, data?.error_id);
  }
  return data;
}

export async function logout() {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 3000) : null;
  try {
    const headers = await csrfHeaders();
    await fetch('/api/v1/auth/logout', {
      method: 'POST',
      headers,
      signal: controller ? controller.signal : undefined
    });
  } catch (_) {
    // Network or CSRF-bootstrap failure must still return the UI to the login surface.
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    memoryToken = '';
  }
  return { ok: true };
}
