#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function runBatch15Tests() {
  console.log('Running test_core_ts_batch15.js...');

  const modules = [
    'antigravity_tool_sanitize_hook',
    'cursor_bootstrap',
    'prompt_hook',
    'aislop_config_optional',
    'mcp/workflow_common',
    'mcp/skills_common',
    'mcp/skills_search',
    'mcp/skills_retrieval',
    'mcp/skills',
    'mcp/anti_slop',
    'workflow/kage-reviewer/sdlc_manager',
    'workflow/yamanaka/asset_reference_stage'
  ];

  for (const modRel of modules) {
    assert.ok(fs.existsSync(path.join(ROOT, 'src', `${modRel}.ts`)), `missing src/${modRel}.ts`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', `${modRel}.js`)), false, `unexpected shim src/${modRel}.js`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'dist', `${modRel}.js`)), false, `unexpected flat dist/${modRel}.js`);
    const compiledPath = path.join(ROOT, 'dist', 'src', `${modRel}.js`);
    assert.ok(fs.existsSync(compiledPath), `missing ${compiledPath}`);
    const loaded = require(compiledPath);
    const isHookScript = modRel === 'antigravity_tool_sanitize_hook' || modRel === 'cursor_bootstrap' || modRel === 'prompt_hook';
    if (!isHookScript) {
      assert.ok(Object.keys(loaded).length > 0, `empty exports for dist/src/${modRel}.js`);
    } else {
      assert.strictEqual(typeof loaded, 'object', `expected module object for dist/src/${modRel}.js`);
    }
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-b15-'));
  const prevHome = process.env.HOME;
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const prevTmp = process.env.KONOHA_TMP_ROOT;
  const prevWorkspace = process.env.KONOHA_WORKSPACE;

  const db = require('../dist/src/db');
  const origDbPath = db.DB_PATH;

  try {
    const testDbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
    fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
    process.env.HOME = tmpRoot;
    process.env.KONOHA_DB_PATH = testDbPath;
    process.env.KONOHA_TMP_ROOT = path.join(tmpRoot, 'tmp');
    process.env.KONOHA_WORKSPACE = tmpRoot;
    db.DB_PATH = testDbPath;

    // Hook scripts run cleanly via their compiled-output shims
    const sanitizeRes = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'src', 'antigravity_tool_sanitize_hook.js')], {
      input: JSON.stringify({ prompt: '/konoha status', toolCall: { name: 'view_file', args: { Path: '/tmp/foo.js' } } }),
      env: { ...process.env, HOME: tmpRoot },
      encoding: 'utf8'
    });
    assert.strictEqual(sanitizeRes.status, 0);
    assert.strictEqual(JSON.parse(sanitizeRes.stdout.trim()).decision, 'deny');

    const promptRes = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'src', 'prompt_hook.js')], {
      input: JSON.stringify({ prompt: 'normal non-konoha message' }),
      env: { ...process.env, HOME: tmpRoot },
      encoding: 'utf8'
    });
    assert.strictEqual(promptRes.status, 0);

    const bootstrapRes = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'src', 'cursor_bootstrap.js')], {
      input: '',
      env: { ...process.env, HOME: tmpRoot },
      encoding: 'utf8'
    });
    assert.strictEqual(bootstrapRes.status, 0);

    // Workflow common guards & task parsing
    const wc = require('../dist/src/mcp/workflow_common');
    assert.throws(() => wc.getResolvedTaskDir('../escape', tmpRoot), /escapes tasks root/);
    assert.throws(() => wc.getResolvedTaskDir('bad\0dir', tmpRoot), /null byte/);
    const parsedTasks = wc.workflowParseTasks('- [anbu]: Implement batch tests parallel_group:g1');
    assert.strictEqual(parsedTasks.length, 1);
    assert.strictEqual(parsedTasks[0].parallel_group, 'g1');
    assert.strictEqual(wc.isCleanValidation(['0 errors and 0 warnings'], false), true);
    assert.strictEqual(wc.isCleanValidation(['Fatal compiler error'], false), false);

    // SDLC manager persistence & fail-closed checks
    const sdlc = require('../dist/src/workflow/kage-reviewer/sdlc_manager');
    const created = sdlc.createTask({ description: 'Batch 15 task', project_path: tmpRoot }, testDbPath);
    assert.ok(created && created.id);
    const updated = sdlc.updateTask(created.id, { status: 'completed' }, testDbPath);
    assert.strictEqual(updated.status, 'completed');
    assert.strictEqual(sdlc.deleteTask(created.id, testDbPath), true);
    assert.throws(() => sdlc.setProjectSdlcConfig('', {}, testDbPath), /Project path is required/);

    // Skills facade, traversal guard, and red-skill authorization boundary
    const skills = require('../dist/src/mcp/skills');
    const skillsCommon = require('../dist/src/mcp/skills_common');
    assert.strictEqual(skillsCommon.validateSkillPath('../secret').error, 'invalid_skill_path');
    assert.strictEqual(skillsCommon.normalizeLegacySkillName('deep-code-explorer/ref'), 'genin-skill/ref');

    const skillDir = path.join(tmpRoot, '.agents', 'skills', 'demo-b15');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo-b15\ndescription: Demo B15\n---\n# Demo\nUse deterministic checks.\n');
    const found = JSON.parse(skills.findSkill('demo-b15', 3));
    assert.ok(found.found >= 1);
    const got = JSON.parse(skills.getSkill('demo-b15'));
    assert.ok(got.content.includes('deterministic checks'));
    const denied = JSON.parse(skills.getSkill('akatsuki-skill', 'anbu'));
    assert.strictEqual(denied.code, 'SKILL_AUTHORIZATION_DENIED');

    // Anti-slop mocked engine + semantic detector
    const antiSlop = require('../dist/src/mcp/anti_slop');
    const badScan = antiSlop.executeAislopScan(tmpRoot, {
      mockOutput: JSON.stringify({ score: 85, diagnostics: [{ rule: 'test', severity: 'warning', message: 'warn' }] })
    });
    assert.strictEqual(badScan.pass, false);
    const badFile = path.join(tmpRoot, 'stub.js');
    fs.writeFileSync(badFile, `${'// TO'}${'DO implement this handler\n'}`);
    const audit = JSON.parse(antiSlop.runAntiSlopAudit({ project_path: tmpRoot, files: [badFile] }));
    assert.strictEqual(audit.clean, false);

    // Asset reference docket validation (valid & invalid)
    const assets = require('../dist/src/workflow/yamanaka/asset_reference_stage');
    const valid = assets.validateAssetReference({
      role: 'mallard_ref',
      title: 'Mallard',
      creator: 'Photo Artist',
      sourceUrl: 'https://example.org/mallard',
      assetUrl: 'https://example.org/mallard.jpg',
      license: 'CC0',
      editable: true,
      suitability: 'Clean side profile photograph suitable for color palette reference.'
    });
    assert.strictEqual(valid.ok, true);
    const rejectedNd = assets.validateAssetReference({
      role: 'nd_ref',
      title: 'ND Asset',
      creator: 'Creator',
      sourceUrl: 'https://example.org/a',
      assetUrl: 'https://example.org/a.jpg',
      license: 'CC BY-ND 4.0',
      editable: true,
      suitability: 'High resolution photo of subject for visual reference.'
    });
    assert.strictEqual(rejectedNd.ok, false);

    console.log('✓ All test_core_ts_batch15 checks passed cleanly!');
  } finally {
    db.DB_PATH = origDbPath;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
    if (prevTmp === undefined) delete process.env.KONOHA_TMP_ROOT;
    else process.env.KONOHA_TMP_ROOT = prevTmp;
    if (prevWorkspace === undefined) delete process.env.KONOHA_WORKSPACE;
    else process.env.KONOHA_WORKSPACE = prevWorkspace;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runBatch15Tests();
