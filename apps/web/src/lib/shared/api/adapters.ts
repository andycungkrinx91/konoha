/**
 * Decoupled domain API adapter for Konoha Web Console.
 * Abstracts base URL resolution and normalizes Express/Node and NestJS HttpException envelopes
 * so migrating the backend to NestJS + TypeScript requires only switching VITE_KONOHA_API_BASE_URL
 * or plugging in a custom ApiTransport.
 */
import type {
  ApiErrorShape,
  ApiTransport,
  AuthStatusResponse,
  BridgeRecord,
  ClientRecord,
  HealthResponse,
  KonohaApiAdapter,
  LoginResponse,
  SdlcConfigPayload,
  SkillRecord,
  SystemMetricsResponse,
  TaskRecord,
  AgentSummary,
  VersionStatusSnapshot
} from './contracts.ts';

function readEnvApiBase(): string {
  const meta: { env?: Record<string, string | undefined> } = import.meta;
  const val = meta.env?.VITE_KONOHA_API_BASE_URL;
  return typeof val === 'string' ? val.trim() : '';
}

export function resolveApiBaseUrl(explicitBase?: string): string {
  if (typeof explicitBase === 'string' && explicitBase.trim()) {
    return explicitBase.replace(/\/+$/, '');
  }
  const envBase = readEnvApiBase();
  if (envBase) {
    return envBase.replace(/\/+$/, '');
  }
  return '';
}

/**
 * Normalizes both current Node/Konoha error payloads and standard NestJS HttpException payloads
 * (`{ statusCode, message: string | string[], error }`) into a single predictable ApiErrorShape.
 */
export function normalizeApiError(status: number, payload: unknown, fallbackMessage = 'Request failed'): ApiErrorShape {
  const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const rawMessage = obj.message ?? obj.error;
  const message = Array.isArray(rawMessage)
    ? rawMessage.map(String).join('; ')
    : typeof rawMessage === 'string' && rawMessage.trim()
      ? rawMessage
      : fallbackMessage;

  return {
    status: Number(obj.statusCode ?? status) || 0,
    statusCode: Number(obj.statusCode ?? status) || 0,
    code: typeof obj.code === 'string' ? obj.code : typeof obj.error === 'string' ? obj.error : undefined,
    message,
    error_id: typeof obj.error_id === 'string' ? obj.error_id : undefined,
    retry_after: typeof obj.retry_after === 'number' ? obj.retry_after : undefined
  };
}

export function createKonohaApiAdapter(transport: ApiTransport, baseUrl?: string): KonohaApiAdapter {
  const resolvedBase = resolveApiBaseUrl(baseUrl);
  const path = (endpoint: string) => `${resolvedBase}${endpoint}`;

  return {
    baseUrl: resolvedBase,
    health: () => transport.get<HealthResponse>(path('/api/v1/health')),
    auth: {
      status: () => transport.get<AuthStatusResponse>(path('/api/v1/auth/status')),
      login: (password: string) => transport.post<LoginResponse>(path('/api/v1/auth/login'), { password }),
      logout: () => transport.post(path('/api/v1/auth/logout'), {}),
      setupPassword: (new_password: string, confirm_password: string) =>
        transport.post(path('/api/v1/auth/setup-password'), { new_password, confirm_password }),
      changePassword: (current_password: string, new_password: string) =>
        transport.post(path('/api/v1/auth/change-password'), { current_password, new_password })
    },
    system: {
      metrics: () => transport.get<SystemMetricsResponse>(path('/api/v1/system/metrics')),
      version: (refresh = false) =>
        transport.get<VersionStatusSnapshot>(path(refresh ? '/api/v1/version?refresh=1' : '/api/v1/version'))
    },
    sdlc: {
      updateConfig: (payload: SdlcConfigPayload) => transport.post(path('/api/v1/sdlc/config'), payload)
    },
    agents: {
      list: () => transport.get<AgentSummary[]>(path('/api/v1/agents'))
    },
    skills: {
      list: () => transport.get<SkillRecord[]>(path('/api/v1/skills'))
    },
    clients: {
      list: () => transport.get<ClientRecord[]>(path('/api/v1/clients'))
    },
    bridges: {
      list: () => transport.get<BridgeRecord[]>(path('/api/v1/bridges'))
    },
    tasks: {
      list: () => transport.get<TaskRecord[]>(path('/api/v1/tasks'))
    },
    normalizeError: normalizeApiError,
    eventsUrl: () => path('/api/v1/events')
  };
}
