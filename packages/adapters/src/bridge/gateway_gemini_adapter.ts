'use strict';

import http = require('http');
import gatewayRouter = require('./gateway_router');
import requestBudget = require('./request_budget');

function setupGeminiStreamEvents(
  forwardReq: http.ClientRequest,
  res: http.ServerResponse,
  options: { bridgeName: string; getLastActivity: () => number }
): void {
  const { bridgeName, getLastActivity } = options;
  forwardReq.on('error', (err: Error) => {
    if (!res.headersSent) {
      gatewayRouter.sendJson(res, 502, {
        error: { code: 502, message: `Gateway failed to reach bridge "${bridgeName}": ${err.message}`, status: 'INTERNAL' }
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
  forwardReq.on('timeout', () => {
    const inactivityMs = Date.now() - getLastActivity();
    if (inactivityMs <= gatewayRouter.STREAM_INACTIVITY_MS) {
      forwardReq.setTimeout(gatewayRouter.STREAM_TIMEOUT_MS);
      return;
    }
    forwardReq.destroy();
    if (!res.headersSent) {
      gatewayRouter.sendJson(res, 504, {
        error: { code: 504, message: `Bridge request timed out: no data for ${inactivityMs}ms`, status: 'DEADLINE_EXCEEDED' }
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
}

async function handleGeminiRequest(
  activeBridges: Map<string, gatewayRouter.ActiveBridgeEntry>,
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<unknown> {
  let lastActivityTime = Date.now();
  const resetStreamTimeout = (): void => { lastActivityTime = Date.now(); };
  const pathname = req.url || '';
  const match = pathname.match(/\/v1beta\/models\/([^/:]+)(?::(\w+))?/);
  if (!match) {
    return gatewayRouter.sendJson(res, 400, { error: { code: 400, message: 'Invalid pathname format', status: 'INVALID_ARGUMENT' } });
  }
  const model = match[1];
  try {
    const maxBodyBytes = requestBudget.LIMITS.MAX_BODY_BYTES;
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      return gatewayRouter.sendJson(res, 413, {
        error: { code: 413, message: `Request body exceeds ${maxBodyBytes} bytes limit`, status: 'INVALID_ARGUMENT' }
      });
    }
    const rewrittenBody = await gatewayRouter.readBody(req, maxBodyBytes);
    const resolved = await gatewayRouter.resolveBridgeAndModel(model, activeBridges);
    if (!resolved) {
      return gatewayRouter.sendJson(res, 404, { error: { code: 404, message: `No suitable bridge found for model: "${model}"`, status: 'NOT_FOUND' } });
    }
    const { active, bridgeName, targetModel } = resolved;
    const rewrittenPath = pathname.replace(/(\/v1beta\/models\/)[^/:]+/, `$1${targetModel}`);
    const headers: http.OutgoingHttpHeaders = gatewayRouter.sanitizeForwardHeaders(req.headers);
    headers.host = `127.0.0.1:${active.bridgeConfig.port}`;
    headers['content-length'] = Buffer.byteLength(rewrittenBody);
    if (typeof active.bridgeConfig.apiKey === 'string' && active.bridgeConfig.apiKey) {
      headers['authorization'] = `Bearer ${active.bridgeConfig.apiKey}`;
    }
    const forwardReq = http.request({
      hostname: '127.0.0.1',
      port: active.bridgeConfig.port,
      path: rewrittenPath,
      method: req.method,
      headers,
      agent: gatewayRouter.httpAgent,
      timeout: gatewayRouter.STREAM_TIMEOUT_MS
    }, (forwardRes) => {
      gatewayRouter.pipeWithModelRewrite(forwardRes, res, { baseModel: targetModel, originalModel: model, onActivity: resetStreamTimeout });
    });
    setupGeminiStreamEvents(forwardReq, res, { bridgeName, getLastActivity: () => lastActivityTime });
    const onDownstreamClose = (): void => {
      if (!res.writableEnded) forwardReq.destroy();
    };
    if (typeof req.on === 'function') req.on('aborted', onDownstreamClose);
    if (typeof res.on === 'function') res.on('close', onDownstreamClose);
    forwardReq.on('close', () => {
      if (typeof req.removeListener === 'function') req.removeListener('aborted', onDownstreamClose);
      if (typeof res.removeListener === 'function') res.removeListener('close', onDownstreamClose);
    });
    forwardReq.write(rewrittenBody);
    forwardReq.end();
    return undefined;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      const status = msg === 'PAYLOAD_TOO_LARGE' ? 413 : (err instanceof SyntaxError ? 400 : 500);
      const errStatus = status === 413 || status === 400 ? 'INVALID_ARGUMENT' : 'INTERNAL';
      gatewayRouter.sendJson(res, status, { error: { code: status, message: msg, status: errStatus } });
    } else if (!res.writableEnded) {
      res.end();
    }
    return undefined;
  }
}

export { handleGeminiRequest };
