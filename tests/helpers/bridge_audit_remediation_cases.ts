'use strict';

const { EventEmitter } = require('events');
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const http2 = require('http2');
const net = require('net');
const os = require('os');
const path = require('path');

const { tryRmSyncWithRetry } = require('./fs_cleanup.ts');

interface HttpResp {
  status: number | undefined;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function listenServer(server): Promise<number> {
  return new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(addr.port);
    });
  });
}

function closeServer(server): Promise<void> {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

function httpRequest(
  port: number,
  method: string,
  reqPath: string,
  body: string = '',
  extraHeaders: Record<string, string> = {}
): Promise<HttpResp> {
  return new Promise<HttpResp>((resolve, reject) => {
    const headers: Record<string, string | number> = { ...extraHeaders };
    if (body) {
      if (!headers['content-type']) headers['content-type'] = 'application/json';
      if (headers['content-length'] === undefined) {
        headers['content-length'] = Buffer.byteLength(body);
      }
    }
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function createMockPipeRes() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  let statusCode = 0;
  const headers: Record<string, string> = {};
  const chunks: string[] = [];
  return {
    headersSent: false,
    writableEnded: false,
    get statusCode() { return statusCode; },
    get headers() { return headers; },
    get body() { return chunks.join(''); },
    setHeader(k: string, v: string) { headers[k.toLowerCase()] = v; },
    writeHead(code: number, hdrs: Record<string, string> = {}) {
      statusCode = code;
      this.headersSent = true;
      for (const [k, v] of Object.entries(hdrs)) headers[k.toLowerCase()] = String(v);
    },
    write(chunk: string | Buffer) { chunks.push(String(chunk)); return true; },
    end(body?: string | Buffer) {
      if (body !== undefined && body !== null) chunks.push(String(body));
      this.writableEnded = true;
    },
    on(evt: string, fn: (...args: unknown[]) => void) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt)!.push(fn);
      return this;
    },
    removeListener() {},
    emit(evt: string, ...args: unknown[]) {
      for (const fn of (listeners.get(evt) || [])) fn(...args);
    }
  };
}

async function testGatewayAnthropicAndGemini(): Promise<void> {
  const gatewayAdapters = require('../../dist/src/bridge/gateway_adapters');
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (raw.includes('trigger-html-error')) {
          res.writeHead(502, { 'content-type': 'text/html' });
          res.end('<html>Bad Gateway From Upstream</html>');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'cmpl-1',
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 2, completion_tokens: 3 }
        }));
        return;
      }
      if (req.url && req.url.startsWith('/v1beta/models/')) {
        assert.strictEqual(req.headers['authorization'], 'Bearer gem-secret');
        assert.strictEqual(req.headers['cookie'], undefined);
        assert.strictEqual(req.headers['x-api-key'], undefined);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          modelVersion: 'gemini-2.5-pro',
          candidates: [{ content: { parts: [{ text: 'gem' }] } }]
        }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
  });

  const upstreamPort = await listenServer(upstream);
  const activeBridges = new Map([
    ['mock', { bridgeConfig: { port: upstreamPort, provider: 'openai', apiKey: 'gem-secret' } }]
  ]);

  const gateway = http.createServer((req, res) => {
    const reqUrl = req.url || '';
    if (reqUrl.startsWith('/v1/messages')) {
      void gatewayAdapters.handleAnthropicMessages(activeBridges, req, res);
    } else if (reqUrl.startsWith('/empty-bridges')) {
      req.url = reqUrl.slice('/empty-bridges'.length);
      void gatewayAdapters.handleGeminiRequest(new Map(), req, res);
    } else {
      void gatewayAdapters.handleGeminiRequest(activeBridges, req, res);
    }
  });

  const gwPort = await listenServer(gateway);
  try {
    const sseHtmlErr = await httpRequest(gwPort, 'POST', '/v1/messages', JSON.stringify({
      model: 'mock-gpt4',
      stream: true,
      messages: [{ role: 'user', content: 'trigger-html-error' }]
    }));
    assert.strictEqual(sseHtmlErr.status, 502);
    assert.ok(sseHtmlErr.body.includes('event: error'), 'C1: upstream HTML error must emit SSE error event');
    assert.ok(sseHtmlErr.body.includes('Bad Gateway From Upstream'));

    const nonStreamOk = await httpRequest(gwPort, 'POST', '/v1/messages', JSON.stringify({
      model: 'mock-gpt4',
      stream: false,
      messages: [{ role: 'user', content: 'hello' }]
    }));
    assert.strictEqual(nonStreamOk.status, 200);
    assert.strictEqual(JSON.parse(nonStreamOk.body).content[0].text, 'ok');

    const gemOk = await httpRequest(
      gwPort,
      'POST',
      '/v1beta/models/mock-gemini-2.5-pro:generateContent',
      JSON.stringify({ contents: [] }),
      { cookie: 'session=abc', 'x-api-key': 'client-key' }
    );
    assert.strictEqual(gemOk.status, 200);
    const gemMissing = await httpRequest(
      gwPort,
      'POST',
      '/empty-bridges/v1beta/models/unknown-model:generateContent',
      JSON.stringify({ contents: [] })
    );
    assert.strictEqual(gemMissing.status, 404);
    const gemBadPath = await httpRequest(gwPort, 'POST', '/v1beta/invalid', '{}');
    assert.strictEqual(gemBadPath.status, 400);
  } finally {
    require('../../dist/src/bridge/gateway_router').httpAgent.destroy();
    await closeServer(gateway);
    await closeServer(upstream);
  }

  const bridgeServer = require('../../dist/src/bridge/server');
  const keepAliveSrv = http.createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
  const srvPort = await listenServer(keepAliveSrv);
  await httpRequest(srvPort, 'GET', '/', '');
  await bridgeServer.stopServer({ server: keepAliveSrv, outputChannel: null, statusBarItem: null });
}

async function testOpenAiDirectAndRouterChecks(tmpRoot: string): Promise<void> {
  const { handleChatCompletions } = require('../../dist/src/bridge/handlers/openai');
  const gatewayRouter = require('../../dist/src/bridge/gateway_router');
  const modelsHandler = require('../../dist/src/bridge/handlers/models');
  const gateway = require('../../dist/src/bridge/gateway');

  const upstreamOk = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c; });
    req.on('end', () => {
      void raw;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  const okPort = await listenServer(upstreamOk);
  try {
    const req = Object.assign(new EventEmitter(), { destroy: () => {} });
    let statusCode = 0;
    const hdrs: Record<string, string> = {};
    const chunks: string[] = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader(k: string, v: string) { hdrs[k] = v; },
      writeHead(code: number) { statusCode = code; this.headersSent = true; },
      write(chunk: string | Buffer) { chunks.push(String(chunk)); return true; },
      end(body?: string | Buffer) { if (body) chunks.push(String(body)); this.writableEnded = true; },
      on() {}
    };
    const p = handleChatCompletions(
      { bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${okPort}/v1` } },
      req,
      res
    );
    req.emit('data', Buffer.from(JSON.stringify({ model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'hi' }] })));
    req.emit('end');
    await p;
    assert.strictEqual(statusCode, 200);
    assert.strictEqual(hdrs['Content-Type'], 'text/event-stream');
    assert.ok(chunks.join('').includes('"content":"hi"'));
    assert.ok(chunks.join('').includes('data: [DONE]'));
  } finally {
    await closeServer(upstreamOk);
  }

  const upstreamErr = http.createServer((_req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'bad model' } }));
  });
  const errPort = await listenServer(upstreamErr);
  try {
    const req = Object.assign(new EventEmitter(), { destroy: () => {} });
    let statusCode = 0;
    const hdrs: Record<string, string> = {};
    let endBody = '';
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader(k: string, v: string) { hdrs[k] = v; },
      writeHead(code: number) { statusCode = code; this.headersSent = true; },
      write() { return true; },
      end(body?: string | Buffer) { if (body) endBody += String(body); this.writableEnded = true; },
      on() {}
    };
    const p = handleChatCompletions(
      { bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${errPort}/v1` } },
      req,
      res
    );
    req.emit('data', Buffer.from(JSON.stringify({ model: 'bad', stream: true, messages: [{ role: 'user', content: 'x' }] })));
    req.emit('end');
    await p;
    assert.strictEqual(statusCode, 400);
    assert.strictEqual(hdrs['Content-Type'], 'application/json');
    assert.ok(endBody.includes('bad model'));
  } finally {
    await closeServer(upstreamErr);
  }

  // M11: gateway_router.readBody rejects when stream closes prematurely
  const mockCloseReq = Object.assign(new EventEmitter(), { complete: false, destroy: () => {} });
  const bodyPromise = gatewayRouter.readBody(mockCloseReq, 1024);
  process.nextTick(() => mockCloseReq.emit('close'));
  await assert.rejects(() => bodyPromise, /closed|aborted/i, 'M11: readBody must reject when stream closes prematurely');

  // M8: pipeWithModelRewrite preserves literal $& / $1 without regex replacement expansion
  const forwardRes = Object.assign(new EventEmitter(), {
    statusCode: 200,
    headers: { 'content-type': 'text/event-stream' },
    destroy: () => {}
  });
  const pipeRes = createMockPipeRes();
  gatewayRouter.pipeWithModelRewrite(forwardRes, pipeRes, { baseModel: 'gpt-4o', originalModel: 'alias-$&-1' });
  forwardRes.emit('data', Buffer.from('data: {"model":"gpt-4o","content":"price $& $1"}\n\n'));
  forwardRes.emit('end');
  assert.ok(pipeRes.body.includes('"model":"alias-$&-1"'), `unexpected rewrite: ${pipeRes.body}`);
  assert.ok(pipeRes.body.includes('price $& $1'));

  // M13: models handler blocks metadata URL and redacts apiKey from debug logs
  const logs: string[] = [];
  const resMeta = createMockPipeRes();
  await modelsHandler.handleModels(
    {
      bridgeConfig: { provider: 'openai', targetUrl: 'http://169.254.169.254/latest', apiKey: 'sk-super-secret-12345' },
      outputChannel: { appendLine: (line: string) => logs.push(line) }
    },
    { headers: {} },
    resMeta
  );
  assert.strictEqual(resMeta.statusCode, 200);
  assert.deepStrictEqual(JSON.parse(resMeta.body), { object: 'list', data: [] });
  assert.strictEqual(logs.some((l) => l.includes('sk-super-secret-12345')), false);

  // M10: gateway rejects malformed JSON with 400
  const reqBadJson = new EventEmitter();
  const resBadJson = createMockPipeRes();
  const pChat = gateway.handleChatCompletions(new Map(), reqBadJson, resBadJson);
  reqBadJson.emit('data', Buffer.from('{invalid'));
  reqBadJson.emit('end');
  await pChat;
  assert.strictEqual(resBadJson.statusCode, 400);

  // model_router & MCP bridge decryption checks in isolated temp DB
  const modelRouter = require('../../dist/src/mcp/three_asset/model_router');
  const bridges = require('@konoha/mcp-server').fileToolsMcpBridges;
  const { dbBridges, encryptSecret } = require('@konoha/kernel');

  const compatRemote: { name: string; port: number; provider: string; enabled: boolean; targetUrl: string; apiKey: null; disabled?: boolean } = {
    name: 'compat', port: 1, provider: 'openai-compatible', enabled: true, targetUrl: 'http://remote.example/v1', apiKey: null
  };
  bridges.validateBridgeTargetUrl(compatRemote, 'test');
  assert.strictEqual(compatRemote.disabled, true);
  const compatV6Loop: { name: string; port: number; provider: string; enabled: boolean; targetUrl: string; apiKey: null; disabled?: boolean } = {
    name: 'v6', port: 1, provider: 'openai-compatible', enabled: true, targetUrl: 'http://[::1]:8080/v1', apiKey: null
  };
  bridges.validateBridgeTargetUrl(compatV6Loop, 'test');
  assert.notStrictEqual(compatV6Loop.disabled, true);

  const db = require('../../dist/src/db');
  const conn = db.getDb();
  try {
    conn.prepare(
      "INSERT INTO bridges (name, port, provider, target_url, api_key, enabled) VALUES ('bridge-3d', 11435, 'openai', 'http://127.0.0.1:11435', ?, 1)"
    ).run(encryptSecret('bridge-secret-val'));
    conn.prepare(
      "INSERT OR REPLACE INTO agents (name, title, purpose, skills, model) VALUES ('yamanaka', '3D', '3D', '[]', 'bridge-3d')"
    ).run();
  } finally {
    conn.close();
  }
  const targets = modelRouter.resolveChatTargets({ homeDir: tmpRoot });
  const bridgeTarget = targets.find((t: { kind: string; model: string }) => t.kind === 'openai' && t.model === 'bridge-3d');
  assert.ok(bridgeTarget, `model_router must resolve openai bridge-3d target (got ${JSON.stringify(targets)})`);
  assert.strictEqual(bridgeTarget.api_key, 'bridge-secret-val', 'model_router must decrypt encrypted bridges.api_key');

  dbBridges.upsertBridge({
    name: 'enc_mcp_bridge',
    port: 19001,
    provider: 'openai-compatible',
    enabled: true,
    target_url: 'http://127.0.0.1:19001/v1',
    api_key: 'plain-api-secret'
  });
  const loaded = bridges.loadBridgesFromMcp('test', 19001).find((b: { name: string }) => b.name === 'enc_mcp_bridge');
  assert.strictEqual(loaded.apiKey, 'plain-api-secret');
}

function derLen(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTlv(0x30, Buffer.concat(items));
}

function derInt(bytes: Buffer): Buffer {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0 && (bytes[start + 1] & 0x80) === 0) start += 1;
  const trimmed = bytes.subarray(start);
  const body = (trimmed[0] & 0x80) !== 0 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed;
  return derTlv(0x02, body);
}

function derUtcTime(date: Date): Buffer {
  const pad = (v: number): string => String(v).padStart(2, '0');
  const s = `${String(date.getUTCFullYear()).slice(-2)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTlv(0x17, Buffer.from(s, 'ascii'));
}

function generateSelfSignedLocalhostCert(): { keyPem: string; certPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const sha256Rsa = derSeq(derTlv(0x06, Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b])), Buffer.from([0x05, 0x00]));
  const dn = derSeq(derTlv(0x31, derSeq(derTlv(0x06, Buffer.from([0x55, 0x04, 0x03])), derTlv(0x0c, Buffer.from('localhost', 'utf8')))));
  const now = Date.now();
  const serial = crypto.randomBytes(8);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;
  const extBasicConstraints = derSeq(derTlv(0x06, Buffer.from([0x55, 0x1d, 0x13])), derTlv(0x01, Buffer.from([0xff])), derTlv(0x04, derSeq(derTlv(0x01, Buffer.from([0xff])))));
  const extSan = derSeq(derTlv(0x06, Buffer.from([0x55, 0x1d, 0x11])), derTlv(0x04, derSeq(derTlv(0x82, Buffer.from('localhost', 'ascii')), derTlv(0x87, Buffer.from([127, 0, 0, 1])))));
  const tbs = derSeq(
    derTlv(0xa0, derInt(Buffer.from([2]))),
    derInt(serial),
    sha256Rsa,
    dn,
    derSeq(derUtcTime(new Date(now - 60_000)), derUtcTime(new Date(now + 86_400_000))),
    dn,
    spkiDer,
    derTlv(0xa3, derSeq(extBasicConstraints, extSan))
  );
  const sig = crypto.sign('sha256', tbs, privateKey) as Buffer;
  const certDer = derSeq(tbs, sha256Rsa, derTlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const b64Lines = certDer.toString('base64').match(/.{1,64}/g) || [];
  return {
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    certPem: `-----BEGIN CERTIFICATE-----\n${b64Lines.join('\n')}\n-----END CERTIFICATE-----\n`
  };
}

async function testImagesGatewayAnthropicBreakerAndRpc(): Promise<void> {
  const bridgeImages = require('../../dist/src/bridge/images');
  const prevLocal = process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES;
  delete process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES;
  try {
    assert.deepStrictEqual(
      bridgeImages.extractImages({}, [{ type: 'image_url', image_url: { url: 'file:///etc/passwd' } }]),
      []
    );
  } finally {
    if (prevLocal === undefined) delete process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES;
    else process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES = prevLocal;
  }
  await assert.rejects(bridgeImages.fetchImageAsBase64('http://127.0.0.1:9999/img.png'), /loopback|private/i);

  // H10 gateway malformed Host + null origin CORS
  const gateway = require('../../dist/src/bridge/gateway');
  await gateway.startGateway(new Map(), 0);
  try {
    const port = gateway.getGatewayServer().address().port;
    const badHostRes = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection(port, '127.0.0.1', () => {
        sock.write('GET /healthz HTTP/1.1\r\nHost: bad host\r\nConnection: close\r\n\r\n');
      });
      let out = '';
      sock.on('data', (d: Buffer) => { out += d; });
      sock.on('end', () => resolve(out));
      sock.on('error', reject);
    });
    assert.ok(badHostRes.includes('400 Bad Request'));

    const corsRes = await httpRequest(port, 'GET', '/v1/models', '', { Origin: 'null' });
    assert.strictEqual(corsRes.headers['access-control-allow-origin'], undefined);
  } finally {
    await gateway.stopGateway();
  }

  // H11 Anthropic toolCalls streaming + rate-limit before openai delegation
  const { bridge } = require('@konoha/adapters');
  const anthropic = bridge.handlers.anthropic;
  assert.strictEqual(require('../../dist/src/bridge/handlers/anthropic'), anthropic);

  let upstreamHits = 0;
  const openAiUpstream = http.createServer((req, res) => {
    upstreamHits += 1;
    let rawBody = '';
    req.on('data', (chunk: Buffer) => { rawBody += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(rawBody || '{}');
      assert.strictEqual(req.url, '/v1/chat/completions');
      assert.strictEqual(parsed.model, 'claude-3-5-sonnet-20241022');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: '', tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' } }] } }],
        usage: { prompt_tokens: 5, completion_tokens: 7 }
      }));
    });
  });
  const oaPort = await listenServer(openAiUpstream);
  try {
    const targetUrl = `http://127.0.0.1:${oaPort}`;
    const sseEvents: string[] = [];
    const mockRes = { headersSent: false, writableEnded: false, setHeader() {}, writeHead() { this.headersSent = true; }, write(chunk: string) { sseEvents.push(String(chunk)); }, end() { this.writableEnded = true; } };
    const body = JSON.stringify({ model: 'claude-3-5-sonnet-20241022', stream: true, messages: [{ role: 'user', content: 'hi' }] });
    const req1 = Object.assign(new EventEmitter(), { destroy() {} });
    const p1 = anthropic.handleAnthropicMessages({ bridgeConfig: { provider: 'openai', targetUrl }, chatRequestsInFlight: 0, MAX_CONCURRENT_REQUESTS: 5, lastResponseTimestamp: 0, MIN_REQUEST_INTERVAL_MS: 0 }, req1, mockRes);
    req1.emit('data', Buffer.from(body));
    req1.emit('end');
    await p1;
    const wire = sseEvents.join('');
    assert.ok(wire.includes('"type":"tool_use"') && wire.includes('"name":"get_weather"'));
    assert.strictEqual(upstreamHits, 1);

    let rateCode = 0;
    const req2 = Object.assign(new EventEmitter(), { destroy() {} });
    const p2 = anthropic.handleAnthropicMessages({ bridgeConfig: { provider: 'openai', targetUrl }, chatRequestsInFlight: 0, MAX_CONCURRENT_REQUESTS: 5, lastResponseTimestamp: Date.now(), MIN_REQUEST_INTERVAL_MS: 5000 }, req2, { setHeader() {}, writeHead(c: number) { rateCode = c; }, end() {} });
    req2.emit('data', Buffer.from(body));
    req2.emit('end');
    await p2;
    assert.strictEqual(rateCode, 429);
    assert.strictEqual(upstreamHits, 1, 'rate-limited request must reject before upstream delegation');
  } finally {
    await closeServer(openAiUpstream);
  }

  // H12 CircuitBreaker halfOpenMaxProbes + CLOSED failureCount reset
  const { CircuitBreaker, CircuitState } = require('@konoha/kernel');
  const cb = new CircuitBreaker('test', 1, 0, 1);
  cb.recordFailure();
  assert.strictEqual(cb.state, CircuitState.OPEN);
  assert.strictEqual(cb.allowRequest(), true);
  assert.strictEqual(cb.allowRequest(), false, 'halfOpenMaxProbes=1 blocks second concurrent probe');
  cb.recordSuccess();
  assert.strictEqual(cb.state, CircuitState.CLOSED);
  const cbClosed = new CircuitBreaker('test2', 2, 60, 1);
  cbClosed.recordFailure();
  assert.strictEqual(cbClosed.failureCount, 1);
  cbClosed.recordSuccess();
  assert.strictEqual(cbClosed.failureCount, 0);

  // H9 sidecar RPC TLS rejects untrusted self-signed cert
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-h9-cert-'));
  let h2Server: { close: (cb: () => void) => void } | null = null;
  try {
    const keyPath = path.join(certDir, 'key.pem');
    const certPath = path.join(certDir, 'cert.pem');
    const { keyPem, certPem } = generateSelfSignedLocalhostCert();
    fs.writeFileSync(keyPath, keyPem, 'utf8');
    fs.writeFileSync(certPath, certPem, 'utf8');
    const secureSrv = http2.createSecureServer({
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath)
    });
    h2Server = secureSrv;
    secureSrv.on('stream', (stream) => {
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => secureSrv.listen(0, '127.0.0.1', () => r()));
    const rpc = require('../../dist/src/bridge/sidecar/rpc');
    const h2Port = secureSrv.address().port;
    const okRes = await rpc.makeH2JsonCall(h2Port, 'csrf', certPath, '/TestService/Ping', {}, 0, 3000);
    assert.strictEqual(okRes.ok, true, 'valid certPath CA must succeed');
    await assert.rejects(
      rpc.makeH2JsonCall(h2Port, 'csrf', path.join(certDir, 'missing.pem'), '/TestService/Ping', {}, 0, 3000),
      /self[- ]signed|unable to verify|DEPTH_ZERO|H2/i
    );
  } finally {
    if (h2Server) {
      const srv = h2Server;
      await new Promise<void>((r) => srv.close(() => r()));
    }
    tryRmSyncWithRetry(certDir, { label: 'bridge_audit_h9_cert' });
  }
}

async function runBridgeAuditRemediationCases(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-bridge-remed-'));
  const konohaDir = path.join(tmpRoot, '.konoha');
  fs.mkdirSync(konohaDir, { recursive: true });
  const testDbPath = path.join(konohaDir, 'konoha.db');
  const testVaultKey = path.join(konohaDir, '.vault_key');

  const db = require('../../dist/src/db');
  const vault = require('@konoha/kernel');
  const prevDbPath = db.DB_PATH;
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    KONOHA_HOME: process.env.KONOHA_HOME,
    KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
    KONOHA_VAULT_KEY_PATH: process.env.KONOHA_VAULT_KEY_PATH
  };

  process.env.HOME = tmpRoot;
  process.env.USERPROFILE = tmpRoot;
  process.env.KONOHA_HOME = konohaDir;
  process.env.KONOHA_DB_PATH = testDbPath;
  process.env.KONOHA_VAULT_KEY_PATH = testVaultKey;
  db.DB_PATH = testDbPath;
  vault.resetVaultKeyCache();

  try {
    const initConn = db.getConnection(testDbPath, false);
    db.setupSchema(initConn);
    initConn.close();

    await testGatewayAnthropicAndGemini();
    await testOpenAiDirectAndRouterChecks(tmpRoot);
    await testImagesGatewayAnthropicBreakerAndRpc();
    console.log('✓ Bridge audit remediation checks (Anthropic/Gemini/OpenAI/MCP/Breaker/RPC) passed');
  } finally {
    db.DB_PATH = prevDbPath;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vault.resetVaultKeyCache();
    tryRmSyncWithRetry(tmpRoot, { label: 'bridge_audit_remed' });
  }
}

module.exports = { runBridgeAuditRemediationCases };
