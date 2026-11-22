import type { IncomingMessage, ServerResponse } from 'node:http';

// `../utils` is still JavaScript, so its shape is declared here rather than inferred:
// importing it directly would need allowJs, which drags the whole JS graph across rootDir.
const { sendJson } = require('../utils') as {
  sendJson: (res: ServerResponse, code: number, payload: unknown) => void;
};

export async function handleProxy(
  _ctx: unknown,
  _req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  sendJson(res, 404, { error: { message: 'Sidecar RPC proxy disabled', type: 'not_found' } });
}
