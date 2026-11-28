import { JsonResponseLike, sendJson } from '../utils';

async function handleProxy(
  _ctx: unknown,
  _req: unknown,
  res: JsonResponseLike
): Promise<void> {
  sendJson(res, 404, { error: { message: 'Sidecar RPC proxy disabled', type: 'not_found' } });
}

export { handleProxy };
