import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as http2 from 'node:http2';
import { getPreferredTlsEcdhCurve, swallow } from '@konoha/kernel';

interface ErrorWithCode {
  code?: string;
  message?: string;
}

interface HttpsRpcOptions extends https.RequestOptions {
  ca?: Buffer;
}

interface SidecarConnection {
  client: http2.ClientHttp2Session;
  fallbackClient: http2.ClientHttp2Session | null;
  tryFallback(): void;
  isFallback(): boolean;
  getActive(): http2.ClientHttp2Session | null;
  close(): void;
  destroy(): void;
  reportError(err: unknown): void;
  onFirstError(handler: (err: unknown) => void): void;
}

interface SettleCallbacks<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}

// Errors that indicate the sidecar isn't speaking TLS — fall back to h2c.
const H2_TLS_FALLBACK_CODES = new Set<string>([
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_PROTOCOL_ERROR',
  'EPROTO',
  'ECONNRESET',
]);

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as ErrorWithCode).message || '');
  }
  return String(err || '');
}

function errorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as ErrorWithCode).code || '');
  }
  return '';
}

function _isSslFallbackError(err: unknown): boolean {
  const code = errorCode(err);
  const msg = errorMessage(err);
  return (
    code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
    msg.includes('SSL') ||
    msg.includes('ECONNRESET') ||
    msg.includes('disconnected') ||
    msg.includes('EPIPE')
  );
}

function _handleHttpResponseStream(
  res: http.IncomingMessage,
  resolve: (value: unknown) => void,
  reject: (err: Error) => void
): void {
  const chunks: Buffer[] = [];
  let settled = false;
  let ended = false;
  const finishResolve = (val: unknown): void => {
    if (settled) return;
    settled = true;
    resolve(val);
  };
  const finishReject = (err: Error): void => {
    if (settled) return;
    settled = true;
    reject(err);
  };
  res.on('data', (c: Buffer | string) => {
    if (!settled) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  });
  res.on('error', (err: Error) => finishReject(err));
  res.on('aborted', () => finishReject(new Error('Sidecar HTTP response aborted')));
  res.on('end', () => {
    ended = true;
    const body = Buffer.concat(chunks).toString('utf8');
    if (res.statusCode === 200) {
      try {
        finishResolve(JSON.parse(body) as unknown);
      } catch {
        finishResolve(body);
      }
    } else {
      finishReject(new Error(`HTTP ${res.statusCode}: ${body.substring(0, 1000)}`));
    }
  });
  res.on('close', () => {
    if (!ended) finishReject(new Error('Sidecar HTTP response closed unexpectedly'));
  });
}

function _executeHttpFallback(
  options: HttpsRpcOptions,
  payload: string | Buffer,
  resolve: (value: unknown) => void,
  reject: (err: Error) => void
): void {
  const { ca: _ca, rejectUnauthorized: _rej, ...httpOpts } = options;
  const httpReq = http.request(httpOpts, (res) => {
    _handleHttpResponseStream(res, resolve, reject);
  });
  httpReq.on('error', reject);
  httpReq.setTimeout(10000, () => {
    httpReq.destroy(new Error('Timeout'));
  });
  httpReq.write(payload);
  httpReq.end();
}

function _buildHttpsOptions(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  servicePath: string,
  payload: string | Buffer
): HttpsRpcOptions {
  const options: HttpsRpcOptions = {
    hostname: 'localhost',
    port,
    path: servicePath,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-codeium-csrf-token': csrf,
      'Content-Length': Buffer.byteLength(payload),
    },
    rejectUnauthorized: true,
    ecdhCurve: getPreferredTlsEcdhCurve(),
  };

  if (certPath) {
    try {
      options.ca = fs.readFileSync(certPath);
      options.rejectUnauthorized = true;
    } catch {
      // Cert unreadable: keep rejectUnauthorized=true (refuse to talk).
    }
  }
  return options;
}

/** HTTP/1.1 HTTPS-with-HTTP-fallback ConnectRPC call used when h2 isn't required. */
function makeConnectRpcCallOnPort(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  servicePath: string,
  payload: string | Buffer
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const options = _buildHttpsOptions(port, csrf, certPath, servicePath, payload);
    const req = https.request(options, (res) => {
      _handleHttpResponseStream(res, resolve, reject);
    });

    req.on('error', (err) => {
      if (_isSslFallbackError(err)) {
        _executeHttpFallback(options, payload, resolve, reject);
      } else {
        reject(err);
      }
    });
    req.setTimeout(10000, () => {
      req.destroy(new Error('Timeout'));
    });
    req.write(payload);
    req.end();
  });
}

function _isTlsFallbackError(err: unknown): boolean {
  if (!err) return false;
  const code = errorCode(err);
  if (code && H2_TLS_FALLBACK_CODES.has(code)) return true;
  const msg = errorMessage(err).toLowerCase();
  return (
    msg.includes('wrong version number') ||
    msg.includes('ssl routines') ||
    msg.includes('packet length too long') ||
    msg.includes('tlsv1 alert') ||
    msg.includes('protocol error')
  );
}

/**
 * Connect to the sidecar at `port`. Tries HTTPS (with optional mTLS cert)
 * first, then falls back to plain HTTP/2 (h2c) if the server doesn't speak TLS.
 */
function _connectSidecar(port: number, certPath?: string | null): SidecarConnection {
  let ca: Buffer | undefined;
  const rejectCert = process.env.KONOHA_SIDECAR_INSECURE !== '1';
  if (certPath) {
    try {
      ca = fs.readFileSync(certPath);
    } catch {
      ca = undefined;
    }
  }

  const client = http2.connect(`https://localhost:${port}`, {
    ca,
    rejectUnauthorized: rejectCert,
    ecdhCurve: getPreferredTlsEcdhCurve(),
  });
  let fellBack = false;
  let fallbackClient: http2.ClientHttp2Session | null = null;
  let pendingError: unknown = null;
  let firstErrorHandler: ((err: unknown) => void) | null = null;

  const tryFallback = (): void => {
    if (fellBack) return;
    fellBack = true;
    try {
      client.close();
    } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }
    try {
      fallbackClient = http2.connect(`http://localhost:${port}`);
    } catch (e) {
      throw pendingError || e;
    }
  };

  return {
    client,
    fallbackClient,
    tryFallback,
    isFallback: () => fellBack,
    getActive: () => (fellBack ? fallbackClient : client),
    close: () => {
      try {
        client.close();
      } catch (err) {
        swallow(err, 'bridge.sidecar.rpc.close_primary');
      }
      if (fallbackClient) {
        try {
          fallbackClient.close();
        } catch (err) {
          swallow(err, 'bridge.sidecar.rpc.close_fallback');
        }
      }
    },
    destroy: () => {
      try {
        client.destroy();
      } catch (err) {
        swallow(err, 'bridge.sidecar.rpc.destroy_primary');
      }
      if (fallbackClient) {
        try {
          fallbackClient.destroy();
        } catch (err) {
          swallow(err, 'bridge.sidecar.rpc.destroy_fallback');
        }
      }
    },
    reportError: (err: unknown) => {
      pendingError = err;
      if (firstErrorHandler) firstErrorHandler(err);
    },
    onFirstError: (handler: (err: unknown) => void) => {
      firstErrorHandler = handler;
    },
  };
}

function _handleH2ConnectError(
  err: unknown,
  conn: SidecarConnection,
  wireClient: (c: http2.ClientHttp2Session) => void,
  settleReject: (err: Error) => void,
  onClientUpdated?: (c: http2.ClientHttp2Session) => void
): void {
  if (!conn.isFallback() && _isTlsFallbackError(err)) {
    try {
      conn.tryFallback();
      const active = conn.getActive();
      if (!active) {
        settleReject(new Error('H2 connect: fallback session unavailable'));
        return;
      }
      wireClient(active);
      if (onClientUpdated) onClientUpdated(active);
      return;
    } catch (fallbackErr) {
      settleReject(new Error('H2 connect: ' + errorMessage(fallbackErr)));
      return;
    }
  }
  settleReject(new Error('H2 connect: ' + errorMessage(err)));
}

function _createBaseH2Request(
  client: http2.ClientHttp2Session,
  reqHeaders: http2.OutgoingHttpHeaders
): {
  req: http2.ClientHttp2Stream;
  chunks: Buffer[];
  getStatus: () => number | undefined;
} {
  const req = client.request(reqHeaders);
  const chunks: Buffer[] = [];
  let status: number | undefined;
  req.on('response', (h) => {
    const rawStatus = h[':status'];
    status = typeof rawStatus === 'number' ? rawStatus : undefined;
  });
  req.on('data', (d: Buffer | string) => {
    chunks.push(typeof d === 'string' ? Buffer.from(d) : d);
  });
  return { req, chunks, getStatus: () => status };
}

function _wireH2UnaryRequest(
  client: http2.ClientHttp2Session,
  reqHeaders: http2.OutgoingHttpHeaders,
  payload: Buffer,
  settle: SettleCallbacks<Buffer>
): void {
  const { req, chunks, getStatus } = _createBaseH2Request(client, reqHeaders);
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const status = getStatus();
    if (status === 200) {
      settle.resolve(body);
    } else {
      settle.reject(new Error(`HTTP ${status}: ${body.toString('utf8').substring(0, 1000)}`));
    }
  });
  req.on('error', (e: Error) => {
    settle.reject(e);
  });
  req.write(payload);
  req.end();
}

function _buildH2Headers(csrf: string, method: string, contentType: string): http2.OutgoingHttpHeaders {
  return {
    ':method': 'POST',
    ':path': `/exa.language_server_pb.LanguageServerService/${method}`,
    'content-type': contentType,
    'connect-protocol-version': '1',
    'x-codeium-csrf-token': csrf,
  };
}

function _runH2ConnectCall<T>(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  method: string,
  contentType: string,
  timeoutMs: number,
  onTimeout: (
    client: http2.ClientHttp2Session | null,
    settleResolve: (val: T) => void,
    settleReject: (err: Error) => void
  ) => void,
  dispatch: (
    client: http2.ClientHttp2Session,
    reqHeaders: http2.OutgoingHttpHeaders,
    settleResolve: (val: T) => void,
    settleReject: (err: Error) => void
  ) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    let conn: SidecarConnection;
    try {
      conn = _connectSidecar(port, certPath);
    } catch (e) {
      reject(new Error('H2 connect: ' + errorMessage(e)));
      return;
    }
    let client = conn.getActive();
    if (!client) {
      reject(new Error('H2 connect: session unavailable'));
      return;
    }
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const settleResolve = (val: T): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      conn.close();
      resolve(val);
    };
    const settleReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      conn.close();
      reject(err);
    };
    const reqHeaders = _buildH2Headers(csrf, method, contentType);
    const wireClient = (c: http2.ClientHttp2Session): void => {
      c.on('error', onConnectError);
      c.on('connect', () => {
        if (!settled && c && c === conn.getActive()) {
          dispatch(c, reqHeaders, settleResolve, settleReject);
        }
      });
    };
    const onConnectError = (err: unknown): void => {
      _handleH2ConnectError(err, conn, wireClient, settleReject, (c) => { client = c; });
    };
    wireClient(client);
    timer = setTimeout(() => {
      if (settled) return;
      conn.destroy();
      onTimeout(client, settleResolve, settleReject);
    }, timeoutMs);
  });
}

function _makeH2UnaryCallOnce(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  method: string,
  contentType: string,
  payload: Buffer,
  timeoutMs = 10000
): Promise<Buffer> {
  return _runH2ConnectCall<Buffer>(
    port,
    csrf,
    certPath,
    method,
    contentType,
    timeoutMs,
    (client, _resolve, reject) => {
      try { client?.destroy(); } catch { /* intentional best-effort cleanup */ }
      reject(new Error('H2 timeout'));
    },
    (client, reqHeaders, resolve, reject) => {
      _wireH2UnaryRequest(client, reqHeaders, payload, { resolve, reject });
    }
  );
}

function _wireH2StreamingRequest(
  client: http2.ClientHttp2Session,
  reqHeaders: http2.OutgoingHttpHeaders,
  payload: Buffer,
  settleResolve: () => void,
  settleReject: (err: Error) => void
): void {
  const { req, chunks, getStatus } = _createBaseH2Request(client, reqHeaders);
  req.on('end', () => {
    const status = getStatus();
    if (status === 200) settleResolve();
    else {
      const body = Buffer.concat(chunks).toString('utf8');
      settleReject(new Error(`HTTP ${status}: ${body.substring(0, 1000)}`));
    }
  });
  req.on('error', (e: Error) => {
    const status = getStatus();
    if (status === 200 || chunks.length > 0) settleResolve();
    else settleReject(e);
  });
  req.write(payload);
  req.end();
}

/**
 * Low-level H2 ConnectRPC server-streaming call. Timeout resolution is
 * intentional because the sidecar continues processing asynchronously.
 */
function _makeH2StreamingCallOnce(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  method: string,
  contentType: string,
  payload: Buffer
): Promise<void> {
  return _runH2ConnectCall<void>(
    port,
    csrf,
    certPath,
    method,
    contentType,
    30000,
    (client, resolve) => {
      try {
        client?.close();
      } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }
      resolve();
    },
    (client, reqHeaders, resolve, reject) => {
      _wireH2StreamingRequest(client, reqHeaders, payload, () => resolve(), reject);
    }
  );
}

/** Retry wrapper for transient H2 connect/timeout errors. */
async function _withRetry<T>(fn: () => Promise<T>, retries = 2, retryOnTimeout = true): Promise<T> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const msg = errorMessage(e);
      const isTimeout = msg.includes('H2 timeout');
      const isConnect = msg.includes('H2 connect:');
      if (attempt < retries && (isConnect || (isTimeout && retryOnTimeout))) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }
      throw e;
    }
  }
  throw new Error('Retry loop exhausted');
}

/** Make a unary H2+JSON ConnectRPC call (with automatic retry). */
async function makeH2JsonCall(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  method: string,
  body?: unknown,
  retries = 2,
  timeoutMs = 10000
): Promise<unknown> {
  const payload = Buffer.from(JSON.stringify(body));
  const retryOnTimeout = timeoutMs <= 10000;
  const raw = await _withRetry(
    () => _makeH2UnaryCallOnce(port, csrf, certPath, method, 'application/json', payload, timeoutMs),
    retries,
    retryOnTimeout,
  );
  try {
    return JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    return raw.toString('utf8');
  }
}

/** Make a streaming H2+JSON ConnectRPC call. */
function makeH2StreamingCall(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  method: string,
  body?: unknown
): Promise<void> {
  const payload = Buffer.from(JSON.stringify(body));
  return _makeH2StreamingCallOnce(port, csrf, certPath, method, 'application/json', payload);
}

/** Make a unary H2+Proto ConnectRPC call (with automatic retry). */
async function makeH2ProtoCall(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  method: string,
  protoBytes: Uint8Array | Buffer,
  retries = 2
): Promise<Uint8Array> {
  const payload = Buffer.from(protoBytes);
  const raw = await _withRetry(
    () => _makeH2UnaryCallOnce(port, csrf, certPath, method, 'application/proto', payload),
    retries,
  );
  return new Uint8Array(raw);
}

/** Make a streaming H2+Proto ConnectRPC call. */
function makeH2ProtoStreamingCall(
  port: number,
  csrf: string,
  certPath: string | null | undefined,
  method: string,
  protoBytes: Uint8Array | Buffer
): Promise<void> {
  const payload = Buffer.from(protoBytes);
  return _makeH2StreamingCallOnce(port, csrf, certPath, method, 'application/proto', payload);
}

export {
  makeH2JsonCall,
  makeH2StreamingCall,
  makeH2ProtoCall,
  makeH2ProtoStreamingCall,
  makeConnectRpcCallOnPort,
};
