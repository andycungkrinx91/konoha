import { api, apiRequest, initToken, ensureValidToken } from '../../api.ts';
import { createKonohaApiAdapter, resolveApiBaseUrl } from './adapters.ts';

const defaultTransport = {
  request: apiRequest,
  get: api.get,
  post: api.post,
  put: api.put,
  delete: api.delete,
  resolveUrl: (path: string) => `${resolveApiBaseUrl()}${path}`
};

export const konohaApi = createKonohaApiAdapter(defaultTransport);
export { api, apiRequest, initToken, ensureValidToken };
