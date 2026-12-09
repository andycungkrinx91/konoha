#!/usr/bin/env node
'use strict';

/**
 * Shared fixtures and isolation utilities for Core TypeScript batch test parts.
 */

const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { rmSyncWithRetry } = require('./fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const TRACKED_ENV_KEYS = [
  'HOME',
  'USERPROFILE',
  'KONOHA_DB_PATH',
  'KONOHA_SEMANTIC_SEARCH',
  'KONOHA_AGENT',
  'KONOHA_READONLY',
  'KONOHA_TMP_ROOT',
  'KONOHA_WORKSPACE',
  'ACTIVE_CLIENT',
  'KONOHA_GUARD_NO_TTY',
  'KONOHA_LAB_DB_ROOT',
  'KONOHA_LSP_ENABLE',
  'KONOHA_BLENDER_DISABLED',
  'KONOHA_WORKTREE_DIR',
  'KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS',
  'KONOHA_AUTH_FILE',
  'KONOHA_BOOTSTRAP_PASSWORD',
  'KONOHA_SKIP_RTK_INSTALL',
  'KONOHA_GRAMMARS_DIR',
  'KONOHA_DISPATCH_AGENT',
  'NODE_ENV',
  'PATH'
];

interface SyntaxSpec {
  type: string;
  text?: string;
  startPosition?: { row: number; column: number };
  endPosition?: { row: number; column: number };
  children?: SyntaxSpec[];
  fields?: Record<string, SyntaxSpec>;
}

interface SyntaxNode {
  type: string;
  text: string;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  namedChildCount: number;
  parent: SyntaxNode | null;
  namedChild(idx: number): SyntaxNode | null;
  childForFieldName(name: string): SyntaxNode | null;
}

/** Assert a src/<relModule>.ts file compiled cleanly without legacy shims. */
function assertPureTsCompiled(relModule: string, options: { allowEmptyKeys?: boolean } = {}) {
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'src', `${relModule}.ts`)), `missing src/${relModule}.ts`);
  assert.strictEqual(fs.existsSync(path.join(REPO_ROOT, 'src', `${relModule}.js`)), false, `unexpected legacy shim src/${relModule}.js`);
  assert.strictEqual(fs.existsSync(path.join(REPO_ROOT, 'dist', `${relModule}.js`)), false, `unexpected legacy flat output dist/${relModule}.js`);
  const compiledPath = path.join(REPO_ROOT, 'dist', 'src', `${relModule}.js`);
  assert.ok(fs.existsSync(compiledPath), `missing compiled ${compiledPath}`);
  const loaded = require(compiledPath);
  if (options.allowEmptyKeys) {
    assert.strictEqual(typeof loaded, 'object', `expected module object for dist/src/${relModule}.js`);
  } else {
    assert.ok(Object.keys(loaded).length > 0, `${relModule}: compiled module exports must be non-empty`);
  }
  return loaded;
}

/** Run one batch function inside an isolated temp root with full env/DB restoration. */
async function withBatchIsolation(
  prefix: string,
  fn: (tmpRoot: string, cleanups: Array<() => void | Promise<void>>) => Promise<void> | void
) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const savedEnv: Record<string, string | undefined> = {};
  for (const key of TRACKED_ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }
  const db = require(path.join(REPO_ROOT, 'dist', 'src', 'db'));
  const runtimeState = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'runtime_state'));
  const origDbPath = db.DB_PATH;
  const origWorkspace = runtimeState.getWorkspaceRoot();
  const cleanups: Array<() => void | Promise<void>> = [];

  try {
    await fn(tmpRoot, cleanups);
  } finally {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      await cleanups[i]();
    }
    try {
      require(path.join(REPO_ROOT, 'dist', 'src', 'code_intel', 'store')).closeConnection();
    } catch {
      // ignore if store was not opened
    }
    runtimeState.setWorkspaceRoot(origWorkspace);
    db.DB_PATH = origDbPath;
    for (const key of TRACKED_ENV_KEYS) {
      const prev = savedEnv[key];
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
    rmSyncWithRetry(tmpRoot, { maxRetries: 15, retryDelayMs: 100 });
  }
}

/** Build an env object with both HOME and USERPROFILE bound for child spawns. */
function makeHomeEnv(homeDir: string, extra: Record<string, string | undefined> = {}) {
  return { ...process.env, HOME: homeDir, USERPROFILE: homeDir, ...extra };
}

/** Set HOME and USERPROFILE together in the current process. */
function setProcessHome(homeDir: string) {
  process.env.HOME = homeDir;
  process.env.USERPROFILE = homeDir;
}

/** Create a mock IncomingMessage emitting bodyText on nextTick. */
function makeMockReq(bodyText: string | null, url?: string) {
  const req = new EventEmitter();
  if (url) req.url = url;
  req.destroy = () => {};
  process.nextTick(() => {
    if (bodyText !== null) req.emit('data', Buffer.from(bodyText, 'utf8'));
    req.emit('end');
  });
  return req;
}

/** Create a mock ServerResponse recording status, headers, and written chunks. */
function makeMockRes() {
  return {
    statusCode: 0,
    headers: {} as Record<string, unknown>,
    bodyChunks: [] as string[],
    writableEnded: false,
    headersSent: false,
    setHeader(k: string, v: unknown) {
      this.headers[String(k).toLowerCase()] = v;
    },
    writeHead(status: number) {
      this.statusCode = status;
      this.headersSent = true;
    },
    write(chunk: unknown) {
      this.bodyChunks.push(String(chunk));
      return true;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) this.bodyChunks.push(String(chunk));
      this.writableEnded = true;
    }
  };
}

/** Build a tree-sitter-compatible mock AST node tree. */
function makeSyntaxNode(spec: SyntaxSpec, parent: SyntaxNode | null = null): SyntaxNode {
  const fields = spec.fields || {};
  const resolvedFields: Record<string, SyntaxNode> = {};
  let children: SyntaxNode[] = [];
  const node: SyntaxNode = {
    type: spec.type,
    text: spec.text || '',
    startPosition: spec.startPosition || { row: 0, column: 0 },
    endPosition: spec.endPosition || { row: 0, column: 1 },
    namedChildCount: 0,
    parent,
    namedChild(idx) {
      return children[idx] || null;
    },
    childForFieldName(name) {
      return resolvedFields[name] || null;
    }
  };
  children = (spec.children || []).map((ch) => makeSyntaxNode(ch, node));
  node.namedChildCount = children.length;
  for (const [k, v] of Object.entries(fields)) {
    resolvedFields[k] = makeSyntaxNode(v, node);
  }
  return node;
}

/** Encode an RGBA pixel buffer as a valid PNG with CRC32 checksums. */
function encodeRgbaPng(width: number, height: number, rgba: Buffer): Buffer {
  const crcTable = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = (buf: Buffer) => {
    let crc = -1;
    for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ -1) >>> 0;
  };
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, body])), 0);
    return Buffer.concat([len, typeBuf, body, crcBuf]);
  };
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/** Write a 24x24 dark-square (optionally notched) PNG silhouette fixture. */
function makeShapePng(filePath: string, notched = false) {
  const w = 24;
  const h = 24;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inSquare = x >= 6 && x < 18 && y >= 6 && y < 18;
      const hit = inSquare && (!notched || !(x >= 12 && y < 12));
      rgba[idx] = hit ? 20 : 255;
      rgba[idx + 1] = hit ? 20 : 255;
      rgba[idx + 2] = hit ? 20 : 255;
      rgba[idx + 3] = 255;
    }
  }
  fs.writeFileSync(filePath, encodeRgbaPng(w, h, rgba));
}

/** Build an uncompressed stored ZIP archive for XML/Office fixture tests. */
function makeStoredZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.from(content, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, dataBuf);
    cdParts.push(cd, nameBuf);
    offset += 30 + nameBuf.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeRiffChunk(type: string, payload: Buffer): Buffer {
  const pad = payload.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  const hdr = Buffer.alloc(8);
  hdr.write(type, 0, 4, 'ascii');
  hdr.writeUInt32LE(payload.length, 4);
  return Buffer.concat([hdr, payload, pad]);
}

/** Build a synthetic animated WebP container with N ANMF chunks. */
function makeAnimatedWebpBytes(frames = 2): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x.writeUInt8(0x02, 0);
  vp8x.writeUInt16LE(63, 4);
  vp8x.writeUInt16LE(63, 7);

  const anim = Buffer.alloc(6);
  anim.writeUInt16LE(0, 4);

  const chunks = [makeRiffChunk('VP8X', vp8x), makeRiffChunk('ANIM', anim)];
  for (let i = 0; i < frames; i++) {
    const anmf = Buffer.alloc(16);
    anmf.writeUInt16LE(120, 12);
    chunks.push(makeRiffChunk('ANMF', anmf));
  }
  const body = Buffer.concat(chunks);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WEBP', 8, 4, 'ascii');
  return Buffer.concat([riff, body]);
}

/** Run all consolidated Core TS batch checks (Batches 1-24). */
async function runCoreTsBatchSuites() {
  const part1 = require('./core_ts_batch_part1.ts');
  const part2 = require('./core_ts_batch_part2.ts');
  const part3 = require('./core_ts_batch_part3.ts');
  const part4 = require('./core_ts_batch_part4.ts');
  const part5 = require('./core_ts_batch_part5.ts');
  const part6 = require('./core_ts_batch_part6.ts');
  const part7 = require('./core_ts_batch_part7.ts');
  const part8 = require('./core_ts_batch_part8.ts');
  const part9 = require('./core_ts_batch_part9.ts');

  const steps: Array<[string, () => Promise<void> | void]> = [
    ['Core TS Batch 1', part1.runBatch1],
    ['Core TS Batch 2', part1.runBatch2],
    ['Core TS Batch 3', part2.runBatch3],
    ['Core TS Batch 4', part2.runBatch4],
    ['Core TS Batch 5', part3.runBatch5],
    ['Core TS Batch 6', part4.runBatch6],
    ['Core TS Batch 7', part5.runBatch7],
    ['Core TS Batch 8', part6.runBatch8],
    ['Core TS Batch 9', part4.runBatch9],
    ['Core TS Batch 10', part3.runBatch10],
    ['Core TS Batch 11', part6.runBatch11],
    ['Core TS Batch 12', part7.runBatch12],
    ['Core TS Batch 13', part7.runBatch13],
    ['Core TS Batch 14', part7.runBatch14],
    ['Core TS Batch 15', part8.runBatch15],
    ['Core TS Batch 16', part8.runBatch16],
    ['Core TS Batch 17', part8.runBatch17],
    ['Core TS Batch 18', part9.runBatch18],
    ['Core TS Batch 19', part9.runBatch19],
    ['Core TS Batch 20', part9.runBatch20],
    ['Core TS Batches 21-24', part9.runBatches21To24]
  ];
  for (const [label, fn] of steps) {
    await fn();
    console.log(`  ok: ${label}`);
  }
}

module.exports = {
  REPO_ROOT,
  assertPureTsCompiled,
  withBatchIsolation,
  makeHomeEnv,
  setProcessHome,
  makeMockReq,
  makeMockRes,
  makeSyntaxNode,
  encodeRgbaPng,
  makeShapePng,
  makeStoredZip,
  makeAnimatedWebpBytes,
  runCoreTsBatchSuites
};
