import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';

interface ErrorWithCode {
  code?: string;
  message?: string;
}

interface HttpsRpcOptions extends https.RequestOptions {
  ca?: Buffer;
}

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
  res.on('data', (c: Buffer | string) => chunks.push(typeof c === 'string' ? Buffer.from(c) : c));
  res.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    if (res.statusCode === 200) {
      try {
        resolve(JSON.parse(body) as unknown);
      } catch {
        resolve(body);
      }
    } else {
      reject(new Error(`HTTP ${res.statusCode}: ${body.substring(0, 1000)}`));
    }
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

export { errorCode, errorMessage, makeConnectRpcCallOnPort };
