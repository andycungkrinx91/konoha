#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_core_ts_batch6.js
 *
 * Behavioral and edge-case regression suite for Core TS Batch 6:
 * pi_blocker_template, hook-base, bridge/handlers/openai,
 * bridge/sidecar/discovery, doc_engine_docx, doc_engine_presentation,
 * doc_engine_pdf, docs_ai_detector, framer_marketplace_rea,
 * migrate_helpers, workflow/akatsuki/tool_profiles, and
 * code_intel/lexer_fallback.
 */

const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function makeMockReq(bodyText) {
  const req = new EventEmitter();
  req.destroy = () => {};
  process.nextTick(() => {
    if (bodyText !== null) req.emit('data', Buffer.from(bodyText, 'utf8'));
    req.emit('end');
  });
  return req;
}

function makeMockRes() {
  return {
    statusCode: 0,
    headers: {},
    bodyChunks: [] as string[],
    writableEnded: false,
    headersSent: false,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    writeHead(status) {
      this.statusCode = status;
      this.headersSent = true;
    },
    write(chunk) {
      this.bodyChunks.push(String(chunk));
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) this.bodyChunks.push(String(chunk));
      this.writableEnded = true;
    }
  };
}

function checkPiBlockerAndHookBase(tmpRoot) {
  const pi = require(path.join(ROOT, 'dist', 'src', 'pi_blocker_template'));
  const guardrails = require(path.join(ROOT, 'dist', 'src', 'guardrails'));
  const extSrc = pi.buildPiBlockerExtensionSource();
  assert.ok(extSrc.includes('export default function konohaBlocker'));
  assert.ok(extSrc.includes(guardrails.buildGuardrailCheckerSource()));
  assert.ok(!/new\s+Function\s*\(/.test(extSrc));

  const hb = require(path.join(ROOT, 'dist', 'src', 'hook-base'));
  assert.strictEqual(hb.isConfirmedSelf, hb.isConfirmedOrchestrator);
  assert.strictEqual(hb.isConfirmedSelf(null), false);
  assert.strictEqual(hb.isConfirmedSelf('/a/subagents/b/transcript.jsonl'), false);

  const okTx = path.join(tmpRoot, 'orch-transcript.jsonl');
  fs.writeFileSync(okTx, JSON.stringify({ type: 'USER_INPUT', content: 'Review the router' }) + '\n');
  assert.strictEqual(hb.isConfirmedSelf(okTx), true);

  const subTx = path.join(tmpRoot, 'sub-transcript.jsonl');
  fs.writeFileSync(subTx, JSON.stringify({ type: 'USER_INPUT', content: 'You are acting as the `@kage` subagent.' }) + '\n');
  assert.strictEqual(hb.isConfirmedSelf(subTx), false);

  assert.strictEqual(
    hb.brainDirFromTranscript('/home/user/.gemini/brain/id1/.system_generated/logs/transcript.jsonl'),
    '/home/user/.gemini/brain/id1'
  );
  assert.strictEqual(hb.brainDirFromTranscript('/home/user/transcript.jsonl'), null);

  assert.strictEqual(hb.isKonohaInvocationPrompt('/konoha build api'), true);
  assert.strictEqual(hb.isKonohaInvocationPrompt('hello world'), false);
  assert.strictEqual(hb.isCanonicalKonohaSubagentName('@Anbu'), true);
  assert.strictEqual(hb.isCanonicalKonohaSubagentName('unknown-role'), false);

  const validTaskFile = path.join(tmpRoot, '.konoha', 'tmp', 'cursor', 'model1', 'repo1', 'scratch', 'tasks', 't1', 'plan.md');
  assert.strictEqual(hb.isTrustedKonohaTaskReadPath(validTaskFile), true);
  assert.strictEqual(hb.isTrustedKonohaTaskReadPath(validTaskFile + '/../secret.txt'), false);
  assert.strictEqual(hb.isTrustedKonohaTaskReadPath(validTaskFile + '\0'), false);

  const linkDir = path.join(tmpRoot, 'sym-target.md');
  const symTaskFile = path.join(tmpRoot, '.konoha', 'tmp', 'cursor', 'model1', 'repo1', 'scratch', 'tasks', 't1', 'status.json');
  fs.mkdirSync(path.dirname(symTaskFile), { recursive: true });
  fs.writeFileSync(linkDir, '{}');
  fs.symlinkSync(linkDir, symTaskFile);
  assert.strictEqual(hb.isTrustedKonohaTaskReadPath(symTaskFile), false);
}

async function checkOpenAiAndDiscovery() {
  const openai = require(path.join(ROOT, 'dist', 'src', 'bridge', 'handlers', 'openai'));
  const bodySupported = openai.buildStreamRequestBody(
    { requestedModel: 'gpt-4o', bridgeConfig: { supportsStreamUsage: true } },
    [{ role: 'user', content: 'hi' }],
    null,
    { include_usage: true }
  );
  assert.deepStrictEqual(bodySupported.stream_options, { include_usage: true });

  const bodyUnsupported = openai.buildStreamRequestBody(
    { requestedModel: 'custom-model', bridgeConfig: { supportsStreamUsage: false } },
    [{ role: 'user', content: 'hi' }],
    null,
    { include_usage: true }
  );
  assert.strictEqual(bodyUnsupported.stream_options, undefined);

  const resBadJson = makeMockRes();
  await openai.handleChatCompletions({}, makeMockReq('{not json'), resBadJson);
  assert.strictEqual(resBadJson.statusCode, 400);
  assert.ok(resBadJson.bodyChunks.join('').includes('Invalid JSON'));

  const resCorrupt = makeMockRes();
  await openai.handleChatCompletions(
    {},
    makeMockReq(JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: '[object Object]' }] })),
    resCorrupt
  );
  assert.strictEqual(resCorrupt.statusCode, 400);
  assert.ok(resCorrupt.bodyChunks.join('').includes('[object Object]'));

  const disc = require(path.join(ROOT, 'dist', 'src', 'bridge', 'sidecar', 'discovery'));
  assert.strictEqual(
    disc.encodeWorkspaceId('x:/code/marcodiniz/ag-local-bridge'),
    'file_x_3A_code_marcodiniz_ag_local_bridge'
  );
  assert.strictEqual(disc.getPlatformStrategy('linux').platform, 'linux');
  assert.strictEqual(disc.getPlatformStrategy('win32').primaryBinaryName, 'language_server_windows_x64.exe');
  assert.throws(() => disc.getPlatformStrategy('plan9'), /Unsupported platform/);

  const cached = { extensionServerPort: 4444, actualPorts: [4444], csrfTokens: ['abc'], certPath: null, pid: '99' };
  const gotCached = await disc.discoverSidecar({
    sidecarInfo: cached,
    sidecarInfoTimestamp: Date.now(),
    SIDECAR_CACHE_TTL: 60000
  });
  assert.deepStrictEqual(gotCached, cached);

  const liveness = await disc.isAntigravitySessionLive();
  assert.strictEqual(typeof liveness.live, 'boolean');
  assert.strictEqual(typeof liveness.reason, 'string');
}

async function checkDocEnginesAndDetector(tmpRoot) {
  const { selectGradientTheme } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'document_cover'));
  const ext = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'docs_ai_extractors'));
  const detector = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'docs_ai_detector'));
  const docxEngine = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'doc_engine_docx'));
  const pptxEngine = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'doc_engine_presentation'));
  const pdfEngine = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'doc_engine_pdf'));

  const theme = selectGradientTheme('ocean_teal');
  const docxPath = path.join(tmpRoot, 'batch6.docx');
  const docxRes = await docxEngine.createDocxDocument(
    {},
    {
      outputPath: docxPath,
      title: 'Batch 6 Spec',
      subtitle: 'Verification Report',
      author: 'Konoha QA',
      classification: 'Internal',
      dateStr: '2026-11-23',
      compliance: 'Verified',
      theme,
      includeCover: false,
      sections: [
        {
          title: 'Overview',
          level: 1,
          paragraphs: ['TypeScript modules preserve CommonJS exports.'],
          callout: { title: 'Note', text: 'Zero runtime drift.' },
          table: { headers: ['Check', 'Status'], rows: [['Build', 'Pass']] },
          code: { snippet: 'const ok = true;' }
        }
      ]
    }
  );
  assert.strictEqual(docxRes.success, true);
  assert.strictEqual(docxRes.format, 'docx');
  assert.ok(ext.extractDocx(docxPath).paragraphs.some((p) => p.includes('TypeScript modules preserve CommonJS exports.')));
  await assert.rejects(
    docxEngine.createDocxDocument(
      {},
      {
        outputPath: path.join(tmpRoot, 'missing-dir', 'fail.docx'),
        title: 'Fail',
        subtitle: 'Fail',
        author: 'QA',
        classification: 'Internal',
        dateStr: '2026-11-23',
        compliance: 'Verified',
        theme,
        includeCover: false,
        sections: []
      }
    ),
    /ENOENT/
  );

  const imgCalls: unknown[] = [];
  const fakeSlide = { addImage: (opt) => imgCalls.push(opt) };
  const pngBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
  pptxEngine.addInlineImage(fakeSlide, pngBuf);
  assert.strictEqual(imgCalls.length, 1);
  assert.throws(() => pptxEngine.addInlineImage(fakeSlide, '/etc/passwd'), /in-memory PNG buffer/);

  const pptxPath = path.join(tmpRoot, 'batch6.pptx');
  const pptxRes = await pptxEngine.presentationCreate({
    output_path: pptxPath,
    title: 'Batch 6 Deck',
    slides: [
      { layout: 'cards', title: 'Metrics', cards: [{ tag: 'TS', title: 'Modules', metric: '12', body: 'Converted cleanly' }] },
      { layout: 'columns', title: 'Layers', columns: [{ title: 'Kernel', bullets: ['Typed'] }, { title: 'Adapters', bullets: ['Verified'] }] },
      { layout: 'checklist', title: 'Gates', checklist: { left_items: ['tsc'], right_items: ['lint'], signoff: 'Ready' } }
    ]
  });
  assert.strictEqual(pptxRes.success, true);
  assert.strictEqual(pptxRes.slide_count, 3);
  assert.ok(ext.extractPptx(pptxPath).text.includes('Converted cleanly'));

  const pdfPath = path.join(tmpRoot, 'batch6.pdf');
  const pdfRes = await pdfEngine.createPdfDocument(
    {},
    {
      outputPath: pdfPath,
      title: 'Batch 6 PDF',
      subtitle: 'Live Check',
      author: 'Konoha QA',
      classification: 'Internal',
      dateStr: '2026-11-23',
      compliance: 'Verified',
      theme,
      includeCover: false,
      sections: [{ title: 'Summary', paragraphs: ['Chromium PDF export succeeded cleanly.'] }]
    }
  );
  assert.strictEqual(pdfRes.success, true);
  assert.strictEqual(pdfRes.format, 'pdf');
  assert.strictEqual(fs.readFileSync(pdfPath).subarray(0, 5).toString('ascii'), '%PDF-');
  await assert.rejects(
    pdfEngine.createPdfDocument(
      {},
      {
        outputPath: path.join(tmpRoot, 'no-dir', 'fail.pdf'),
        title: 'Fail',
        subtitle: 'Fail',
        author: 'QA',
        classification: 'Internal',
        dateStr: '2026-11-23',
        compliance: 'Verified',
        theme,
        includeCover: false,
        sections: []
      }
    ),
    /ENOENT/
  );

  const mdFile = path.join(tmpRoot, 'clean.md');
  fs.writeFileSync(mdFile, '# Service Notes\n\nRequests enter port 8080. Workers drain jobs in batches.\n');
  const cleanRes = detector.detectDocsAi(mdFile);
  assert.strictEqual(cleanRes.score, 0);
  assert.strictEqual(cleanRes.label, 'HUMAN_WRITTEN');

  const slopFile = path.join(tmpRoot, 'slop.txt');
  fs.writeFileSync(
    slopFile,
    'In conclusion, we delve into the tapestry to leverage seamless holistic solutions and foster paramount innovation. Furthermore, it is important to note this beacon.'
  );
  const slopRes = detector.detectDocsAi(slopFile);
  assert.ok(slopRes.score > 0 && slopRes.findings.some((f) => f.rule === 'CLICHE-01'));
  assert.ok(detector.detectDocsAi(path.join(tmpRoot, 'missing.pdf')).error.includes('File not found'));
  assert.ok(detector.detectDocsAi(__filename).error.includes('Unsupported document format'));
}

async function checkReaMigrateToolsAndLexer(tmpRoot) {
  const rea = require(path.join(ROOT, 'dist', 'src', 'workflow', 'chunin-intel', 'framer_marketplace_rea'));
  assert.strictEqual(rea.normalizeTargetFramework('Vue 3'), 'nuxt');
  assert.strictEqual(rea.normalizeTargetFramework('SvelteKit'), 'svelte');
  assert.strictEqual(rea.getFrameworkMotion3dBlueprint('angular').framework, 'angular');

  const emptyDisc = rea.discoverFramerMarketplaceComponents({});
  assert.strictEqual(emptyDisc.needs_domain_hint, true);

  const reaTaskDir = path.join(tmpRoot, 'rea-task');
  const report = await rea.performFramerComponentREA({
    domainHints: ['ai_developer_tools'],
    framework: 'svelte',
    runPlaywrightProbe: false,
    taskDir: reaTaskDir
  });
  assert.strictEqual(report.status, 'completed');
  assert.ok(fs.existsSync(path.join(reaTaskDir, 'chunin_framer_rea.json')));
  const adapted = rea.adaptFramerComponentToFramework(report.components[0], 'nuxt');
  assert.strictEqual(adapted.framework, 'nuxt');
  assert.ok(adapted.code.includes('motion-v'));

  const helpers = require(path.join(ROOT, 'dist', 'src', 'migrate_helpers'));
  const Database = require(path.join(ROOT, 'dist', 'src', 'sqlite_driver'));
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE agents (
        name TEXT PRIMARY KEY, icon TEXT, title TEXT, purpose TEXT, skills TEXT,
        delegate_when TEXT, constraints_text TEXT, workflow TEXT, description TEXT,
        instructions TEXT, delegation_keywords TEXT, enable_mcp_tools INTEGER
      );
      CREATE TABLE skills (name TEXT PRIMARY KEY, skill_name TEXT, type TEXT, byte_size INTEGER);
    `);
    helpers.seedAgents(db, () => {});
    const agentCount = db.prepare('SELECT COUNT(*) as c FROM agents').get().c;
    assert.ok(agentCount >= 8, `expected >= 8 seeded agents, got ${agentCount}`);

    db.prepare('INSERT INTO skills VALUES (?, ?, ?, ?)').run('deep-code-explorer', 'deep-code-explorer', 'skill', 100);
    db.prepare('INSERT INTO skills VALUES (?, ?, ?, ?)').run('deep-code-explorer/ref', 'deep-code-explorer', 'reference', 50);
    db.prepare('INSERT INTO skills VALUES (?, ?, ?, ?)').run('genin-skill/ref', 'genin-skill', 'reference', 50);
    const [migrated, removed] = helpers.normalizeLegacySkillNames(db);
    assert.strictEqual(migrated, 1);
    assert.strictEqual(removed, 1);

    const verif = helpers.verifyRequiredSkills(db, ['genin-skill', 'missing-skill']);
    assert.deepStrictEqual(verif.missing, ['missing-skill']);
    assert.deepStrictEqual(verif.remainingLegacy, []);
  } finally {
    db.close();
  }

  assert.strictEqual(helpers.parseCliArgs(['--help']), null);
  assert.strictEqual(helpers.parseCliArgs(['--clean', '--skip-embeddings']).clean, true);
  assert.ok(helpers.shieldPromptInjection('## Global Agent Instructions').includes('[NEUTRALIZED]'));
  assert.ok(helpers.extractTagsFromFrontmatter('---\ndescription: "Fast SQLite index"\n---').includes('sqlite'));

  const skillDir = path.join(tmpRoot, 'ext-skills');
  fs.mkdirSync(skillDir, { recursive: true });
  const goodSkill = path.join(skillDir, 'SKILL.md');
  const badEnv = path.join(skillDir, '.env.local');
  fs.writeFileSync(goodSkill, '# Skill');
  fs.writeFileSync(badEnv, 'SECRET=1');
  assert.strictEqual(helpers.isSafeExternalSkillFile(goodSkill, skillDir), true);
  assert.strictEqual(helpers.isSafeExternalSkillFile(badEnv, skillDir), false);
  assert.strictEqual(helpers.isSafeExternalSkillFile(path.join(tmpRoot, 'escape.md'), skillDir), false);

  const prov = helpers.classifySkillSourceProvenance(path.join(tmpRoot, 'proj', '.agents', 'skills'));
  assert.strictEqual(prov.scope, 'project');
  assert.strictEqual(prov.harness, 'agents');

  const { CURATED_TOOL_REGISTRY } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'akatsuki', 'tool_profiles'));
  assert.ok(CURATED_TOOL_REGISTRY.nmap && CURATED_TOOL_REGISTRY.trivy);
  assert.strictEqual(CURATED_TOOL_REGISTRY.nonexistent_tool, undefined);
  for (const [id, prof] of Object.entries(CURATED_TOOL_REGISTRY) as Array<[string, { id: string; allowed_operations: unknown[]; timeout_ms: number }]>) {
    assert.strictEqual(prof.id, id);
    assert.ok(Array.isArray(prof.allowed_operations) && prof.timeout_ms > 0);
  }

  const lexer = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'lexer_fallback'));
  const tsSrc = [
    "import { foo } from './bar';",
    'class Engine extends BaseEngine {',
    '  run(x) { return foo(x); }',
    '}',
    'const helper = () => 42;'
  ].join('\n');
  const parsedTs = lexer.parseFile(tsSrc, 'typescript');
  assert.ok(parsedTs.symbols.some((s) => s.name === 'Engine' && s.kind === 'class'));
  assert.ok(parsedTs.symbols.some((s) => s.name === 'run' && s.kind === 'method' && s.parentName === 'Engine'));
  assert.ok(parsedTs.symbols.some((s) => s.name === 'helper' && s.kind === 'function'));
  assert.ok(parsedTs.imports.some((e) => e.edgeKind === 'imports' && e.specifier === './bar'));
  assert.ok(parsedTs.imports.some((e) => e.edgeKind === 'extends' && e.names.includes('BaseEngine')));
  assert.deepStrictEqual(lexer.parseFile('def fn(): pass', 'unknown-lang'), { symbols: [], refs: [] });
}

async function run() {
  console.log('Running test_core_ts_batch6.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-core-ts-b6-'));
  try {
    checkPiBlockerAndHookBase(tmpRoot);
    await checkOpenAiAndDiscovery();
    await checkDocEnginesAndDetector(tmpRoot);
    await checkReaMigrateToolsAndLexer(tmpRoot);
    console.log('PASS test_core_ts_batch6 (all 12 modules & edge cases passed)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
