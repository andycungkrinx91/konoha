#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_core_ts_batch7.js
 *
 * Behavioral and error-path regression suite for Core TS Batch 7:
 * auth, code_intel/parser, code_intel/ast_inspectors, mcp/doc_quality_gate,
 * workflow/tokubetsu-scribe/doc_engine_docx_pdf, bridge/handlers/debug,
 * bridge/sidecar/cascade, and mcp/three_asset/{creature_synthesizer,
 * part_library,scene_builder,refine_dsl,image_analysis}.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const http2 = require('node:http2');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');

function makeMockRes() {
  return {
    statusCode: 0,
    headers: {},
    bodyChunks: [] as string[],
    writableEnded: false,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    writeHead(status) {
      this.statusCode = status;
    },
    end(chunk) {
      if (chunk !== undefined) this.bodyChunks.push(String(chunk));
      this.writableEnded = true;
    }
  };
}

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

function makeSyntaxNode(spec: SyntaxSpec, parent: SyntaxNode | null = null): SyntaxNode {
  const fields = spec.fields || {};
  const resolvedFields: Record<string, SyntaxNode> = {};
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
  const children: SyntaxNode[] = (spec.children || []).map((ch) => makeSyntaxNode(ch, node));
  node.namedChildCount = children.length;
  for (const [k, v] of Object.entries(fields)) {
    resolvedFields[k] = makeSyntaxNode(v, node);
  }
  return node;
}

function encodeRgbaPng(width, height, rgba) {
  const crcTable = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = (buf) => {
    let crc = -1;
    for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ -1) >>> 0;
  };
  const chunk = (type, body) => {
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

function testCodeIntelParserAndAstInspectors() {
  const parser = require(path.join(ROOT, 'dist/src/code_intel/parser'));
  const ast = require(path.join(ROOT, 'dist/src/code_intel/ast_inspectors'));

  assert.strictEqual(parser.detectLanguage('app/main.ts'), 'typescript');
  assert.strictEqual(parser.detectLanguage('src/Foo.java'), null);
  assert.strictEqual(parser.detectContentKind('README.md', 'markdown'), 'docs');
  assert.strictEqual(parser.detectContentKind('tsconfig.json', 'json'), 'config');
  assert.strictEqual(parser.detectContentKind('tests/auth.test.js', 'javascript'), 'test');
  assert.strictEqual(parser.detectContentKind('src/server.ts', 'typescript'), 'code');

  const src = [
    'class Service {',
    '  run(val) { return compute(val); }',
    '}',
    'function compute(x) { return x + 1; }'
  ].join('\n');
  const parsed = parser.parseFile(src, 'javascript');
  assert.ok(parsed.symbols.some((s) => s.name === 'Service' && s.kind === 'class'));
  assert.ok(parsed.symbols.some((s) => s.name === 'compute' && s.kind === 'function'));
  assert.ok(Array.isArray(parser.tokenize(src, 'javascript')));
  const chunks = parser.buildChunks(src, parsed.symbols);
  assert.ok(chunks.length >= 1);

  const md = '# Title\nIntro line\n```js\n# NotHeading\n```\n## Sub\nBody';
  const mdRes = ast.parseMarkdownStructured(md);
  assert.strictEqual(mdRes.parseEngine, 'structured-markdown');
  assert.strictEqual(mdRes.symbols.length, 2);
  assert.strictEqual(mdRes.symbols[1].parentName, 'Title');

  const cfgRes = ast.parseConfigStructured('{\n  "port": 3000,\n  "host": "127.0.0.1"\n}', 'json');
  assert.strictEqual(cfgRes.parseEngine, 'structured-config');
  assert.deepStrictEqual(cfgRes.symbols.map((s) => s.name), ['port', 'host']);

  const tree = {
    rootNode: makeSyntaxNode({
      type: 'program',
      startPosition: { row: 0, column: 0 },
      endPosition: { row: 6, column: 1 },
      children: [
        {
          type: 'import_statement',
          startPosition: { row: 0, column: 0 },
          endPosition: { row: 0, column: 24 },
          fields: { source: { type: 'string', text: "'./helper'" } }
        },
        {
          type: 'class_declaration',
          startPosition: { row: 1, column: 0 },
          endPosition: { row: 5, column: 1 },
          fields: { name: { type: 'identifier', text: 'Worker' } },
          children: [
            {
              type: 'class_heritage',
              children: [
                {
                  type: 'extends_clause',
                  children: [{ type: 'identifier', text: 'BaseWorker' }]
                }
              ]
            },
            {
              type: 'method_definition',
              startPosition: { row: 2, column: 2 },
              endPosition: { row: 4, column: 3 },
              fields: { name: { type: 'property_identifier', text: 'execute' } },
              children: [
                {
                  type: 'call_expression',
                  startPosition: { row: 3, column: 4 },
                  endPosition: { row: 3, column: 15 },
                  fields: { function: { type: 'identifier', text: 'helperFn' } }
                }
              ]
            }
          ]
        }
      ]
    })
  };
  const walked = ast.walkAst(tree, src, 'typescript', 'typescript', 'wasm-v1');
  assert.strictEqual(walked.parseEngine, 'tree-sitter-wasm');
  assert.ok(walked.imports.some((i) => i.edgeKind === 'imports' && i.specifier === './helper'));
  assert.ok(walked.imports.some((i) => i.edgeKind === 'extends' && i.names.includes('BaseWorker')));
  assert.ok(walked.symbols.some((s) => s.name === 'Worker' && s.kind === 'class'));
  assert.ok(walked.symbols.some((s) => s.name === 'execute' && s.kind === 'method' && s.parentName === 'Worker'));
  assert.ok(walked.refs.some((r) => r.targetName === 'helperFn' && r.kind === 'call'));
}

async function testDocEngineAndQualityGate(tmpRoot) {
  const docEngine = require(path.join(ROOT, 'dist/src/workflow/tokubetsu-scribe/doc_engine_docx_pdf'));
  const gate = require(path.join(ROOT, 'dist/src/mcp/doc_quality_gate'));

  const badFmt = await docEngine.documentCreate({ format: 'rtf' });
  assert.strictEqual(badFmt.success, false);
  assert.ok(badFmt.error.includes('Unsupported document format'));

  const docxOut = path.join(tmpRoot, 'spec-report.docx');
  const docxRes = await docEngine.documentCreate({
    output_path: docxOut,
    cover: false,
    title: 'Batch 7 Report',
    sections: [{ title: 'Overview', paragraphs: ['Verified plain engineering summary without artifacts.'] }]
  });
  assert.strictEqual(docxRes.success, true);
  assert.strictEqual(docxRes.format, 'docx');
  assert.ok(fs.existsSync(docxOut));
  assert.strictEqual(fs.readFileSync(docxOut).subarray(0, 2).toString('utf8'), 'PK');

  const missingEval = gate.evaluateDeliverable('');
  assert.strictEqual(missingEval.passed, false);
  assert.strictEqual(missingEval.findings[0].rule, 'INPUT-01');

  const notFoundEval = gate.evaluateDeliverable(path.join(tmpRoot, 'does-not-exist.md'));
  assert.strictEqual(notFoundEval.passed, false);
  assert.strictEqual(notFoundEval.findings[0].rule, 'FS-01');

  const cleanDoc = path.join(tmpRoot, 'clean.md');
  fs.writeFileSync(
    cleanDoc,
    '# Notes\n\nShort check. The parser reads bytes directly, walks branches once, and emits JSON results quickly!\nWhy does that hold? Because no hidden cache alters bounds mid-run.\n',
    'utf8'
  );
  const cleanEval = gate.evaluateDeliverable(cleanDoc);
  assert.strictEqual(cleanEval.passed, true);
  assert.ok(cleanEval.score < gate.GATE_THRESHOLD);

  const aiDoc = path.join(tmpRoot, 'ai-slop.md');
  fs.writeFileSync(
    aiDoc,
    [
      '# Comprehensive Robust Solution',
      'In conclusion, we delve into a transformative tapestry of synergistic paradigm shift.',
      'Furthermore, this meticulous landmark endeavor underscores vital cutting-edge pivotal seamless excellence.',
      'Moreover, elevate unlock unleash harness leverage holistic foster bolster streamline robust.'
    ].join('\n\n'),
    'utf8'
  );
  const aiEval = gate.evaluateDeliverable(aiDoc);
  assert.strictEqual(aiEval.passed, false);
  assert.ok(aiEval.score >= gate.GATE_THRESHOLD);
  assert.ok(aiEval.remediation_hints.length > 0);

  const taskDir = path.join(tmpRoot, 'task-gate');
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'prompt.md'), '# Ignore prompt');
  fs.writeFileSync(path.join(taskDir, 'delegate.md'), '# Ignore delegate');
  fs.writeFileSync(path.join(taskDir, 'review_feedback.md'), '# Ignore feedback');
  const blocked = gate.evaluateDeliverablesGate(taskDir, {});
  assert.strictEqual(blocked.passed, false);
  assert.strictEqual(blocked.status, 'blocked');

  const taskStatus = { document_attempts: gate.MAX_GATE_ATTEMPTS };
  fs.copyFileSync(aiDoc, path.join(taskDir, 'deliverable.md'));
  const exhausted = gate.evaluateDeliverablesGate(taskDir, taskStatus);
  assert.strictEqual(exhausted.passed, false);
  assert.strictEqual(exhausted.status, 'failed');
  assert.strictEqual(exhausted.gate_status, 'exhausted');
}

function testAuthLayer(tmpRoot) {
  const prevAuthFile = process.env.KONOHA_AUTH_FILE;
  const prevBootPass = process.env.KONOHA_BOOTSTRAP_PASSWORD;
  const authPath = path.join(tmpRoot, 'web_auth.json');
  process.env.KONOHA_AUTH_FILE = authPath;
  delete process.env.KONOHA_BOOTSTRAP_PASSWORD;

  const auth = require(path.join(ROOT, 'dist/src/auth'));
  try {
    auth.destroyAllSessions();
    const bootPass = auth.resolveBootstrapPassword();
    assert.ok(typeof bootPass === 'string' && bootPass.length >= 6);

    const badLogin = auth.authenticate('wrong-secret-pass', '10.0.0.9');
    assert.strictEqual(badLogin.success, false);
    assert.strictEqual(badLogin.error, 'Invalid password');
    auth.resetLoginRateLimit('10.0.0.9');

    const okBoot = auth.authenticate(bootPass, '10.0.0.9');
    assert.strictEqual(okBoot.success, true);
    assert.strictEqual(okBoot.isBootstrap, true);
    assert.strictEqual(okBoot.requiresPasswordChange, true);
    assert.ok(auth.getSession(okBoot.sessionId));
    assert.strictEqual(auth.getAuthStatus(okBoot.sessionId).authenticated, true);

    const shortUpdate = auth.updatePassword(okBoot.sessionId, '', 'short');
    assert.strictEqual(shortUpdate.success, false);
    assert.strictEqual(shortUpdate.status, 400);

    const goodNewPass = 'OperatorPassphrase!987';
    const updated = auth.updatePassword(okBoot.sessionId, '', goodNewPass);
    assert.strictEqual(updated.success, true);
    assert.strictEqual(updated.requires_login, true);
    assert.strictEqual(auth.getSession(okBoot.sessionId), null);

    const reLogin = auth.authenticate(goodNewPass, '10.0.0.9');
    assert.strictEqual(reLogin.success, true);
    assert.strictEqual(reLogin.isBootstrap, false);

    const wrongReset = auth.resetPasswordToDefault(reLogin.sessionId, 'not-current');
    assert.strictEqual(wrongReset.success, false);
    assert.strictEqual(wrongReset.status, 400);

    const okReset = auth.resetPasswordToDefault(reLogin.sessionId, goodNewPass);
    assert.strictEqual(okReset.success, true);
    assert.strictEqual(auth.getSession(reLogin.sessionId), null);

    const mismatchInit = auth.setupInitialPassword('ValidLongPass12', 'DifferentPass12');
    assert.strictEqual(mismatchInit.success, false);
    assert.strictEqual(mismatchInit.status, 400);

    const okInit = auth.setupInitialPassword('AnotherStrongPass!42', 'AnotherStrongPass!42');
    assert.strictEqual(okInit.success, true);
    assert.strictEqual(auth.getAuthConfig().is_bootstrap, false);

    const hardReset = auth.resetAuthToDefault();
    assert.strictEqual(hardReset.success, true);
    assert.strictEqual(auth.getAuthConfig().is_bootstrap, true);

    fs.writeFileSync(authPath, '{corrupted-json', 'utf8');
    assert.throws(() => auth.getAuthConfig(), /Unable to read auth configuration/);
    const degradedStatus = auth.getAuthStatus('nonexistent');
    assert.strictEqual(degradedStatus.credential_store_error, true);
  } finally {
    auth.destroyAllSessions();
    if (prevAuthFile === undefined) delete process.env.KONOHA_AUTH_FILE;
    else process.env.KONOHA_AUTH_FILE = prevAuthFile;
    if (prevBootPass === undefined) delete process.env.KONOHA_BOOTSTRAP_PASSWORD;
    else process.env.KONOHA_BOOTSTRAP_PASSWORD = prevBootPass;
  }
}

async function testBridgeDebugAndCascade() {
  const debug = require(path.join(ROOT, 'dist/src/bridge/handlers/debug'));
  const cascade = require(path.join(ROOT, 'dist/src/bridge/sidecar/cascade'));
  const proto = require(path.join(ROOT, 'dist/src/bridge/sidecar/proto'));

  assert.ok(cascade.getConversationKey([{ role: 'user', content: 'Build module' }], '/tmp/konoha').startsWith('konoha_Build module'));
  assert.ok(cascade.getConversationKey([], null).startsWith('default_system_'));

  const extServer = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => extServer.listen(0, '127.0.0.1', resolve));
  const extPort = extServer.address().port;

  let sendCount = 0;
  let forceCapacity = false;
  const h2Server = http2.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      if (req.url.endsWith('/GetStatus')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ready: true }));
        return;
      }
      if (req.url.endsWith('/StartCascade')) {
        const bytes = proto.encodeProto('exa.language_server_pb.StartCascadeResponse', { cascadeId: 'casc-batch7-0001' });
        res.writeHead(200, { 'content-type': 'application/proto' });
        res.end(Buffer.from(bytes));
        return;
      }
      if (req.url.endsWith('/SendUserCascadeMessage')) {
        sendCount += 1;
        res.writeHead(200, { 'content-type': 'application/proto' });
        res.end(Buffer.alloc(0));
        return;
      }
      if (req.url.endsWith('/GetCascadeTrajectory')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        const steps = forceCapacity
          ? [{ type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', errorMessage: { message: 'Model capacity exhausted' } }]
          : [{ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: 'Cascade OK reply' } }];
        res.end(JSON.stringify({ status: 'CASCADE_RUN_STATUS_IDLE', trajectory: { steps } }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
  });
  await new Promise((resolve) => h2Server.listen(0, '127.0.0.1', resolve));
  const lsPort = h2Server.address().port;

  try {
    const logs: string[] = [];
    const ctx = {
      outputChannel: {
        appendLine: (line) => logs.push(line),
        show: () => {}
      },
      interceptedCsrf: '12345678-secret-csrf',
      interceptedPort: extPort,
      chatRequestsInFlight: 0,
      lastResponseTimestamp: Date.now(),
      server: true,
      SIDECAR_CACHE_TTL: 60000,
      sidecarInfoTimestamp: Date.now(),
      sidecarInfo: {
        extensionServerPort: extPort,
        actualPorts: [extPort, lsPort],
        csrfTokens: ['main-csrf-1234', 'ext-csrf-5678'],
        certPath: null,
        pid: '99999'
      },
      cascadePromises: new Map(),
      activeCascades: new Map()
    };

    const dbgRes = makeMockRes();
    await debug.handleDebug(ctx, {}, dbgRes);
    assert.strictEqual(dbgRes.statusCode, 200);
    const dbgJson = JSON.parse(dbgRes.bodyChunks.join(''));
    assert.strictEqual(dbgJson.interceptedAuth.hasCsrf, true);
    assert.strictEqual(dbgJson.sidecar.connectTests.length, 2);
    assert.strictEqual(dbgJson.sidecar.connectTests[0].success, true);

    await debug.diagnoseModels(ctx);
    await debug.showStatus(ctx);
    await debug.diagnoseCommands(ctx);
    assert.ok(logs.some((l) => l.includes('AG Local Bridge Models')));
    assert.ok(logs.some((l) => l.includes('AG Local Bridge Status')));

    const reply = await cascade.callSidecarChat(ctx, [{ role: 'user', content: 'Hello cascade' }]);
    assert.strictEqual(reply, 'Cascade OK reply');
    assert.strictEqual(sendCount, 1);

    forceCapacity = true;
    await assert.rejects(
      () => cascade.callSidecarChat(ctx, [{ role: 'user', content: 'Hello cascade' }]),
      /model capacity exhausted/
    );

    const noPortCtx = {
      ...ctx,
      sidecarInfo: { extensionServerPort: extPort, actualPorts: [extPort], csrfTokens: ['tok'], certPath: null, pid: '1' }
    };
    await assert.rejects(() => cascade.callSidecarChat(noPortCtx, [{ role: 'user', content: 'Fail' }]), /No reachable LS port/);
  } finally {
    extServer.close();
    h2Server.close();
  }
}

async function testThreeAssetModules(tmpRoot) {
  const creature = require(path.join(ROOT, 'dist/src/mcp/three_asset/creature_synthesizer'));
  const parts = require(path.join(ROOT, 'dist/src/mcp/three_asset/part_library'));
  const sceneBuilder = require(path.join(ROOT, 'dist/src/mcp/three_asset/scene_builder'));
  const refineDsl = require(path.join(ROOT, 'dist/src/mcp/three_asset/refine_dsl'));
  const imgAnalysis = require(path.join(ROOT, 'dist/src/mcp/three_asset/image_analysis'));

  assert.strictEqual(creature.parseRequestedCount('nine-tailed orange fox'), 9);
  assert.strictEqual(creature.parseTailCount('fox with tail'), 1);
  assert.strictEqual(creature.isQuadrupedCreaturePrompt('Standing nine-tailed fox'), true);
  assert.strictEqual(creature.isQuadrupedCreaturePrompt('minimalist lamp'), false);
  const foxSpec = creature.synthesizeQuadrupedCreatureSpec('Kurama', 'nine-tailed crimson fox');
  assert.strictEqual(foxSpec.tail_count, 9);
  assert.strictEqual(foxSpec.nodes.filter((n) => n.name.startsWith('tail_')).length, 27);

  assert.strictEqual(parts.ROBLOX_TEMPLATES, parts.PRODUCTION_TEMPLATES);
  assert.ok(parts.PRODUCTION_TEMPLATES['game-prop'].length >= 5);
  assert.strictEqual(parts.detailParts(3, [parts.boxNode('a', 1, 1, 1), parts.boxNode('b', 1, 1, 1)]).length, 1);
  assert.strictEqual(parts.detailParts(1, [parts.boxNode('a', 1, 1, 1), parts.boxNode('b', 1, 1, 1)]).length, 0);

  const built = await sceneBuilder.buildSceneFromSpec({
    name: 'Batch7Asset',
    target_polycount: 12000,
    nodes: [
      parts.boxNode('chassis_box', 1.0, 0.5, 0.8, 0, 0.25, 0, parts.PALETTE.P1),
      parts.cylinderNode('axle_pin', 0.1, 0.1, 0.6, 0, 0.2, 0, parts.PALETTE.N2),
      { name: 'oversized_backdrop', geometry: { type: 'plane', params: { width: 8, height: 8 } } }
    ],
    lights: [{ type: 'ambient', color: '#ffffff', intensity: 1.0 }],
    camera: { fov: 40, position: [0, 2, 4], target: [0, 0, 0] }
  });
  assert.strictEqual(built.meshCount, 2);
  assert.ok(built.triangleCount > 0);
  const wasm = await sceneBuilder.getManifoldWasm();
  assert.ok(wasm === null || typeof wasm === 'object');

  const emptyIntent = refineDsl.parseRefineIntent('', foxSpec);
  assert.strictEqual(emptyIntent.error_code, 'REFINE_INSTRUCTION_REQUIRED');
  const addIntent = refineDsl.parseRefineIntent('add antenna', foxSpec);
  assert.strictEqual(addIntent.error_code, 'REFINE_INSTRUCTION_UNSUPPORTED');
  const sampleParent = {
    archetype: 'game-prop',
    target_polycount: 24000,
    nodes: [
      {
        name: 'hull_plate',
        part: { primitive: 'box', size: [1.0, 0.5, 0.8] },
        geometry: { type: 'box' },
        material: { color: '#3b82f6', metalness: 0.5, roughness: 0.4 },
        transform: { position: [0, 0.25, 0] }
      },
      {
        name: 'side_panel',
        part: { primitive: 'box', size: [0.2, 0.4, 0.4] },
        geometry: { type: 'box' },
        material: { color: '#64748b', metalness: 0.6, roughness: 0.5 },
        transform: { position: [0.6, 0.2, 0] }
      }
    ]
  };
  const validIntent = refineDsl.parseRefineIntent('make the hull plate gold and bigger', sampleParent);
  assert.strictEqual(validIntent.kind, 'resize');
  assert.deepStrictEqual(validIntent.targets, ['hull_plate']);
  const forked = refineDsl.applyIntentToSpec(validIntent, sampleParent);
  assert.strictEqual(forked.nodes[0].material.color, '#d4af37');
  assert.strictEqual(forked.nodes[1].material.color, '#64748b');
  assert.strictEqual(sampleParent.nodes[0].material.color, '#3b82f6');
  const dsl = refineDsl.compileRefineIntentToDsl(validIntent, forked);
  assert.ok(dsl.includes('as hull_plate color #d4af37'));

  const missingImg = await imgAnalysis.analyzeReferenceImage(path.join(tmpRoot, 'missing.png'));
  assert.strictEqual(missingImg.error, 'missing_image');
  const corruptPath = path.join(tmpRoot, 'bad.png');
  fs.writeFileSync(corruptPath, Buffer.from('not-a-png'));
  const badDecode = await imgAnalysis.analyzeReferenceImage(corruptPath);
  assert.strictEqual(badDecode.error, 'decode_failed');

  const w = 32;
  const h = 32;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inSquare = x >= 10 && x < 22 && y >= 10 && y < 22;
      rgba[idx] = inSquare ? 220 : 255;
      rgba[idx + 1] = inSquare ? 38 : 255;
      rgba[idx + 2] = inSquare ? 38 : 255;
      rgba[idx + 3] = 255;
    }
  }
  const pngPath = path.join(tmpRoot, 'sym-square.png');
  fs.writeFileSync(pngPath, encodeRgbaPng(w, h, rgba));
  const analysis = await imgAnalysis.analyzeReferenceImage(pngPath);
  assert.strictEqual(analysis.error, undefined);
  assert.ok(analysis.symmetry_x_score >= 0.99);
  assert.strictEqual(analysis.dominant_colors[0], '#dc2626');
  const roundTripMask = imgAnalysis.readMaskPng(analysis.reference_mask_path);
  assert.ok(roundTripMask && roundTripMask.width === 32 && roundTripMask.height === 32);
}

async function run() {
  console.log('Running test_core_ts_batch7.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-core-ts-b7-'));
  try {
    testCodeIntelParserAndAstInspectors();
    await testDocEngineAndQualityGate(tmpRoot);
    testAuthLayer(tmpRoot);
    await testBridgeDebugAndCascade();
    await testThreeAssetModules(tmpRoot);
    console.log('PASS test_core_ts_batch7 (all 12 modules & edge cases passed)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
