#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_core_ts_batch8.js
 *
 * Behavioral and failure-path regression suite for Core TS Batch 8:
 * code_intel/{parser_wasm,walker}, mcp/three_asset/{silhouette,style_profile,
 * prompt_synthesizer,spec_schema,dsl_parser,blender_installer},
 * bridge/sidecar/raw, config_backup_manager, mcp/worktree_isolation, and deploy_installer.
 */

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');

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
  const raw = Buffer.alloc(height * stride);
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
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function makeShapePng(filePath, notched = false) {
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

async function testParserWasmAndWalker(tmpRoot) {
  const parserWasm = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'parser_wasm'));
  const walker = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'walker'));

  assert.ok(parserWasm.getParserVersion().startsWith('ts-wasm-v1-'));
  const javaUnsupported = await parserWasm.parseFileAsync('public class Foo {}', 'java', 'Foo.java');
  assert.strictEqual(javaUnsupported.parseEngine, 'unsupported');
  assert.deepStrictEqual(javaUnsupported.symbols, []);

  const md = await parserWasm.parseFileAsync('# Intro\n\n## Details\nBody\n', 'markdown', 'README.md');
  assert.strictEqual(md.parseEngine, 'structured-markdown');
  assert.ok(md.symbols.some((s) => s.name === 'Intro'));

  const cfg = await parserWasm.parseFileAsync('{"name":"konoha"}', 'json', 'package.json');
  assert.strictEqual(cfg.parseEngine, 'structured-config');

  const php = await parserWasm.parseFileAsync('<?php function greet() { return 1; }', 'php', 'index.php');
  assert.strictEqual(php.parseEngine, 'lexer');
  assert.ok(php.symbols.some((s) => s.name === 'greet'));

  const wasmRes = await parserWasm.parseFileAsync('function hello(x) { return x + 1; }', 'javascript', 'hello.js');
  assert.strictEqual(wasmRes.parseEngine, 'tree-sitter-wasm');
  assert.ok(wasmRes.symbols.some((s) => s.name === 'hello'));

  const prevGrammars = process.env.KONOHA_GRAMMARS_DIR;
  process.env.KONOHA_GRAMMARS_DIR = path.join(tmpRoot, 'missing-grammars');
  try {
    await assert.rejects(
      () => parserWasm.parseFileAsync('function fail() {}', 'javascript', 'fail.js'),
      /WASM_GRAMMAR_LOCK_MISSING/
    );
  } finally {
    if (prevGrammars === undefined) delete process.env.KONOHA_GRAMMARS_DIR;
    else process.env.KONOHA_GRAMMARS_DIR = prevGrammars;
  }

  const walkDir = path.join(tmpRoot, 'repo-walk');
  fs.mkdirSync(path.join(walkDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(walkDir, '.gitignore'), '*.log\n');
  fs.writeFileSync(path.join(walkDir, 'src', 'app.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(walkDir, 'trace.log'), 'ignored');
  fs.writeFileSync(path.join(walkDir, 'big.js'), 'x'.repeat(200));

  const syncWalk = walker.walk(walkDir, { maxFileBytes: 80 });
  const asyncWalk = await walker.walkAsync(walkDir, { maxFileBytes: 80 });
  assert.strictEqual(syncWalk.files.length, 1);
  assert.strictEqual(syncWalk.files[0].relPath, 'src/app.js');
  assert.deepStrictEqual(
    asyncWalk.files.map((f) => f.relPath),
    syncWalk.files.map((f) => f.relPath)
  );
  assert.ok(syncWalk.skipped.some((s) => /^too large: /.test(s.reason) && s.relPath === 'big.js'));
  console.log('  ok   code_intel/{parser_wasm,walker}');
}

function testThreeAssetModules(tmpRoot) {
  const silhouette = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'silhouette'));
  const styleProfile = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'style_profile'));
  const promptSynth = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'prompt_synthesizer'));
  const specSchema = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'spec_schema'));
  const dslParser = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'dsl_parser'));
  const blenderInstaller = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'blender_installer'));

  const pngA = path.join(tmpRoot, 'sq-a.png');
  const pngB = path.join(tmpRoot, 'sq-b.png');
  makeShapePng(pngA, false);
  makeShapePng(pngB, true);
  assert.strictEqual(silhouette.maskIoU(pngA, pngA), 1);
  const partialIou = silhouette.maskIoU(pngA, pngB);
  assert.ok(partialIou > 0.5 && partialIou < 1);
  assert.strictEqual(silhouette.boxRatioOk(pngA, 1.0, 0.1), true);
  assert.ok(silhouette.symmetryScore(pngA) >= 0.99);
  assert.strictEqual(silhouette.maskIoU(path.join(tmpRoot, 'missing.png'), pngA), null);
  assert.strictEqual(silhouette.symmetryScore(null), null);

  const styled = styleProfile.applyGenerationProfile({
    nodes: [
      {
        name: 'base',
        geometry: { type: 'box', params: { width: 10, height: 10, depth: 10 } },
        material: { color: '#ff0000', metalness: 0.5, roughness: 0.3 },
        transform: { position: [0, -5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      }
    ]
  });
  assert.ok(styled.nodes.length >= 6);
  const badScore = styleProfile.scoreSpec(null);
  assert.strictEqual(badScore.ok, false);
  assert.strictEqual(badScore.score, 0);
  const goodScore = styleProfile.scoreSpec(styled);
  assert.ok(goodScore.score >= 50);

  const palette = promptSynth.extractPalette('crimson and neon cyan cyberpunk');
  assert.ok(palette && typeof palette === 'object');
  const kbSpec = promptSynth.synthesizeSceneFromPrompt('mechanical keyboard with cyan LEDs', 'MechBoard', 8000);
  assert.ok(kbSpec && Array.isArray(kbSpec.nodes) && kbSpec.nodes.length > 0);
  assert.strictEqual(promptSynth.synthesizeSceneFromPrompt('ordinary plain paragraph'), null);

  assert.strictEqual(specSchema.inferArchetypeFromPrompt('crimson dragon'), 'game-creature');
  const defSpec = specSchema.createDefaultSceneSpec('commerce', 'ShopHero', 5000);
  assert.ok(defSpec && Array.isArray(defSpec.nodes) && defSpec.nodes.length > 0);
  const validated = specSchema.validateSceneSpec(defSpec);
  assert.strictEqual(validated.name, 'ShopHero');
  assert.strictEqual(validated.archetype, 'commerce');
  assert.throws(() => specSchema.validateSceneSpec(null), /must be a non-null object/);
  assert.throws(() => specSchema.validateSceneSpec({ nodes: [] }), /non-empty nodes array/);
  const customized = specSchema.customizeSpecFromPrompt(defSpec, 'crimson hero');
  assert.notStrictEqual(customized, defSpec);

  assert.strictEqual(dslParser.normalizePolycount('low'), 1500);
  assert.strictEqual(dslParser.extractDslPayload('{"nodes":[]}'), null);
  const dslInput = [
    'name TestWidget',
    'archetype game-prop',
    'polycount medium',
    'subtract cutout {',
    '  box 2 2 2 as outer #3b82f6 metal 0.8 rough 0.2',
    '  --',
    '  cylinder 0.5 0.5 3 as hole #111827',
    '} end'
  ].join('\n');
  const parsedDsl = dslParser.parseKonohaDSL(dslInput);
  assert.strictEqual(parsedDsl.spec.name, 'TestWidget');
  assert.strictEqual(parsedDsl.spec.target_polycount, 8000);
  assert.ok(dslParser.specToDSL(parsedDsl.spec).includes('subtract cutout'));
  assert.throws(() => dslParser.parseKonohaDSL('name OnlyHeaderNoShapes'), /DslParseError/);

  assert.deepStrictEqual(
    blenderInstaller.parseBlenderVersionBanner('Blender 4.2.3 LTS'),
    { semver: '4.2.3', version: '4.2.3 LTS' }
  );
  assert.strictEqual(blenderInstaller.parseBlenderVersionBanner('not blender'), null);
  const prevDisabled = process.env.KONOHA_BLENDER_DISABLED;
  process.env.KONOHA_BLENDER_DISABLED = '1';
  try {
    assert.deepStrictEqual(blenderInstaller.findInstalledBlenderBinaries(), []);
    const blStatus = blenderInstaller.getBlenderStatus({ forceRefresh: true });
    assert.strictEqual(blStatus.installed, false);
  } finally {
    if (prevDisabled === undefined) delete process.env.KONOHA_BLENDER_DISABLED;
    else process.env.KONOHA_BLENDER_DISABLED = prevDisabled;
  }
  console.log('  ok   mcp/three_asset/{silhouette,style_profile,prompt_synthesizer,spec_schema,dsl_parser,blender_installer}');
}

async function testBridgeSidecarRaw() {
  const raw = require(path.join(ROOT, 'dist', 'src', 'bridge', 'sidecar', 'raw'));

  const prompt = raw.formatMessagesAsPrompt(
    [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Run tool.' },
      { role: 'tool', name: 'echo', content: 'ok' }
    ],
    [{ type: 'function', function: { name: 'echo', parameters: { type: 'object' } } }]
  );
  assert.ok(prompt.includes('[System]\nBe brief.'));
  assert.ok(prompt.includes('## echo'));

  const parsedFence = raw.parseToolCalls(
    'Thinking\n<tool_call>{"name":"real_tool","arguments":{"k":1}}</tool_call>\n<observation>fake</observation>\n<tool_call>{"name":"hallucinated","arguments":{}}</tool_call>'
  );
  assert.strictEqual(parsedFence.toolCalls.length, 1);
  assert.strictEqual(parsedFence.toolCalls[0].function.name, 'real_tool');

  const parsedXml = raw.parseToolCalls(
    '<invoke><tool_name>alpha</tool_name><parameter name="x">1</parameter></invoke><tool_use><name>beta</name><input><y>2</y></input></tool_use>'
  );
  assert.strictEqual(parsedXml.toolCalls.length, 2);

  await assert.rejects(
    () => raw.callRawInference({ bridgeConfig: { provider: 'openai', targetUrl: '' } }, [{ role: 'user', content: 'hi' }], 'm'),
    /targetUrl is not configured/
  );

  let mode = 'ok';
  const srv = http.createServer((req, res) => {
    if (mode === 'err') {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad gateway' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: 'pong', tool_calls: null } }],
      usage: { prompt_tokens: 4, completion_tokens: 1 }
    }));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const port = srv.address().port;
    const okRes = await raw.callRawInference(
      { bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${port}` }, requestedModel: 'gpt-4o' },
      [{ role: 'user', content: 'ping' }],
      'MODEL_PLACEHOLDER_M18'
    );
    assert.strictEqual(okRes.content, 'pong');
    assert.deepStrictEqual(okRes.usage, { prompt_tokens: 4, completion_tokens: 1 });

    mode = 'err';
    await assert.rejects(
      () => raw.callRawInference(
        { bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${port}` } },
        [{ role: 'user', content: 'ping' }],
        'MODEL_PLACEHOLDER_M18'
      ),
      (err) => err.statusCode === 502 && err.isUpstreamError === true && /bad gateway/.test(err.message)
    );
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
  console.log('  ok   bridge/sidecar/raw');
}

function testConfigBackupAndWorktreeAndDeploy(tmpRoot) {
  const backupMgr = require(path.join(ROOT, 'dist', 'src', 'config_backup_manager'));
  const worktreeIso = require(path.join(ROOT, 'dist', 'src', 'mcp', 'worktree_isolation'));
  const deployInst = require(path.join(ROOT, 'dist', 'src', 'deploy_installer'));

  assert.strictEqual(backupMgr.detectFormat('foo.jsonc'), 'jsonc');
  assert.strictEqual(backupMgr.validateFileSyntax('a.jsonc', '// c\n{"x":1,}').valid, true);
  assert.strictEqual(backupMgr.validateFileSyntax('a.json', '{bad').valid, false);

  const bakHome = path.join(tmpRoot, 'bak-home');
  const konohaRoot = path.join(tmpRoot, 'bak-konoha');
  const targetCfg = path.join(bakHome, '.cursor', 'mcp.json');
  fs.mkdirSync(path.dirname(targetCfg), { recursive: true });
  fs.writeFileSync(targetCfg, '{"mcpServers":{}}\n');

  const bak = backupMgr.backupConfigFile(targetCfg, { home: bakHome, konohaRoot });
  assert.strictEqual(bak.backedUp, true);
  assert.strictEqual(bak.verified, true);
  assert.throws(
    () => backupMgr.backupConfigFile(targetCfg, { home: bakHome, konohaRoot, simulateBackupFailure: true }),
    /Simulated backup verification failure/
  );
  fs.writeFileSync(targetCfg, '{"mutated":true}\n');
  const restored = backupMgr.restoreLatestClientBackups({ home: bakHome, konohaRoot, client: 'cursor' });
  assert.strictEqual(restored.restoredCount, 1);
  assert.strictEqual(fs.readFileSync(targetCfg, 'utf8'), '{"mcpServers":{}}\n');
  assert.strictEqual(backupMgr.restoreFromBackupSnapshot(path.join(tmpRoot, 'nope.bak'), targetCfg).ok, false);

  assert.strictEqual(worktreeIso.isIsolationEnabled({ KONOHA_WORKTREE_ISOLATION: '0' }), false);
  assert.strictEqual(worktreeIso.isIsolationEnabled({ KONOHA_WORKTREE_ISOLATION: '1' }), true);
  const splitEntries = worktreeIso.splitPorcelainStatus(' M  spaced.js\0R  new.js\0old.js\0');
  assert.strictEqual(splitEntries.length, 2);
  assert.strictEqual(splitEntries[0].file, ' spaced.js');
  assert.strictEqual(worktreeIso.mergeAgentWorktree({ repoRoot: tmpRoot, branch: 'main' }).reason, 'not_orchestrated_branch');

  const gitRepo = path.join(tmpRoot, 'git-repo');
  fs.mkdirSync(gitRepo, { recursive: true });
  const runGit = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  runGit(gitRepo, ['init', '-b', 'main']);
  runGit(gitRepo, ['config', 'user.email', 'test@konoha.local']);
  runGit(gitRepo, ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(gitRepo, 'index.js'), 'const x = 1;\n');
  runGit(gitRepo, ['add', 'index.js']);
  runGit(gitRepo, ['commit', '-m', 'init']);

  const base = worktreeIso.captureBaseSha(gitRepo);
  assert.strictEqual(base.ok, true);
  const prevWtDir = process.env.KONOHA_WORKTREE_DIR;
  process.env.KONOHA_WORKTREE_DIR = path.join(tmpRoot, 'wts');
  try {
    const wt = worktreeIso.createAgentWorktree({ repoRoot: gitRepo, dispatchId: 'd8-test', agent: 'anbu', baseSha: base.base_sha });
    assert.strictEqual(wt.ok, true);
    assert.strictEqual(worktreeIso.assertBelongsToWorktree(path.join(wt.worktree_path, 'bad.js'), wt.worktree_path).ok, true);
    assert.strictEqual(worktreeIso.assertBelongsToWorktree(path.join(gitRepo, 'index.js'), wt.worktree_path).reason, 'outside_worktree');

    fs.writeFileSync(path.join(wt.worktree_path, 'feature.js'), 'function broken( {}\n');
    worktreeIso.commitWorktreeChanges(wt.worktree_path, 'broken js');
    const rejected = worktreeIso.mergeAgentWorktree({ repoRoot: gitRepo, branch: wt.branch, baseSha: base.base_sha });
    assert.strictEqual(rejected.ok, false);
    assert.strictEqual(rejected.reason, 'syntax_gate_failed');

    fs.writeFileSync(path.join(wt.worktree_path, 'feature.js'), 'function fixed() { return 1; }\n');
    worktreeIso.commitWorktreeChanges(wt.worktree_path, 'fixed js');
    const merged = worktreeIso.mergeAgentWorktree({ repoRoot: gitRepo, branch: wt.branch, baseSha: base.base_sha });
    assert.strictEqual(merged.ok, true);
    assert.strictEqual(merged.merged, true);
    const cleanedWt = worktreeIso.removeAgentWorktree({ repoRoot: gitRepo, worktreePath: wt.worktree_path, branch: wt.branch });
    assert.strictEqual(cleanedWt.removed_worktree, true);
  } finally {
    if (prevWtDir === undefined) delete process.env.KONOHA_WORKTREE_DIR;
    else process.env.KONOHA_WORKTREE_DIR = prevWtDir;
  }

  const mcpEntry = deployInst.buildKonohaFilesMcpEntry('antigravity');
  assert.ok(mcpEntry && mcpEntry.type === 'stdio' && Array.isArray(mcpEntry.autoApprove));
  assert.throws(() => deployInst.cleanKonohaRuntimeDir({ targetDir: os.homedir() }), /Refusing to clean unsafe directory/);

  const rtTarget = path.join(tmpRoot, 'runtime-clean');
  fs.mkdirSync(path.join(rtTarget, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(rtTarget, 'konoha.db'), 'keep');
  fs.writeFileSync(path.join(rtTarget, 'orphan.bak'), 'drop');
  fs.writeFileSync(path.join(rtTarget, 'tmp', 'scratch.txt'), 'drop');
  const cleanRes = deployInst.cleanKonohaRuntimeDir({ targetDir: rtTarget, srcDir: path.join(ROOT, 'src'), vacuumDatabase: false });
  assert.ok(cleanRes.purgedFiles >= 2);
  assert.strictEqual(fs.existsSync(path.join(rtTarget, 'konoha.db')), true);
  assert.strictEqual(fs.existsSync(path.join(rtTarget, 'orphan.bak')), false);
  console.log('  ok   config_backup_manager, mcp/worktree_isolation, deploy_installer');
}

async function run() {
  console.log('Running test_core_ts_batch8.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-core-ts-b8-'));
  try {
    await testParserWasmAndWalker(tmpRoot);
    testThreeAssetModules(tmpRoot);
    await testBridgeSidecarRaw();
    testConfigBackupAndWorktreeAndDeploy(tmpRoot);
    console.log('PASS test_core_ts_batch8 (all 12 modules & edge cases passed)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
