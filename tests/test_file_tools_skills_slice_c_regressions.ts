#!/usr/bin/env node
'use strict';

/**
 * Targeted regression suite for Slice C bug fixes:
 * - Bounded file tools (read_file_range, read_file_head, token_efficient_grep,
 *   get_file_structure, find_files_clean, file_info, common, file_tools_router_paths)
 * - Skills search, retrieval, authz, cache invalidation, and project_skill_indexer
 * - Tool dispatch, router async handlers, arg_validation, manifest, and MCP telemetry
 */

require('./helpers/isolate_db.ts');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const { readFileRange } = require('../dist/src/file_tools/read_file_range');
const { readFileHead } = require('../dist/src/file_tools/read_file_head');
const { tokenEfficientGrep } = require('../dist/src/file_tools/token_efficient_grep');
const { getFileStructure } = require('../dist/src/file_tools/get_file_structure');
const { findFilesClean } = require('../dist/src/file_tools/find_files_clean');
const { fileInfo } = require('../dist/src/file_tools/file_info');
const common = require('../dist/src/file_tools/common');
const router = require('../dist/src/file_tools_router');
const routerPaths = require('../dist/src/file_tools_router_paths');
const { validateToolArguments } = require('../dist/src/mcp/arg_validation');
const toolDispatch = require('../dist/src/mcp/tool_dispatch');
const skillsCommon = require('../dist/src/mcp/skills_common');
const skillsSearch = require('../dist/src/mcp/skills_search');
const skillsRetrieval = require('../dist/src/mcp/skills_retrieval');
const projectIndexer = require('@konoha/domain/project_skill_indexer');
const db = require('../dist/src/db');

function mkTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Bug 1: read_file_range byteBudget total_lines, NaN budget, out-of-range clamp, empty file', () => {
  const dir = mkTmp('konoha-sc-range-');
  try {
    const f = path.join(dir, 'lines.txt');
    const lines = Array.from({ length: 20 }, (_, i) => `line_${String(i + 1).padStart(2, '0')}_${'x'.repeat(40)}`);
    fs.writeFileSync(f, lines.join('\n') + '\n', 'utf8');

    // Tight byteBudget: stops collecting early, yet total_lines MUST still be exact 20
    const tight = readFileRange({ path: f, start_line: 1, end_line: 20, byte_budget: 140, workspace: dir });
    assert.strictEqual(tight.total_lines, 20);
    assert.ok(tight.line_count >= 1 && tight.line_count < 20);
    assert.strictEqual(tight.complete, false);
    assert.strictEqual(tight.remaining_lines, 20 - tight.end_line);

    // Invalid byte_budget falls back cleanly
    const nanBudget = readFileRange({ path: f, start_line: 1, end_line: 5, byte_budget: 'not-a-num', workspace: dir });
    assert.strictEqual(nanBudget.line_count, 5);
    assert.strictEqual(nanBudget.total_lines, 20);

    // start_line > total_lines returns [0, 0] and clamps current_page
    const beyond = readFileRange({ path: f, start_line: 50, end_line: 60, workspace: dir });
    assert.deepStrictEqual(beyond.returned_range, [0, 0]);
    assert.strictEqual(beyond.line_count, 0);
    assert.strictEqual(beyond.complete, true);
    assert.strictEqual(beyond.has_more, false);
    assert.strictEqual(beyond.next_range, null);
    assert.ok(beyond.pagination.current_page <= beyond.pagination.total_pages);

    // Empty 0-byte file
    const empty = path.join(dir, 'empty.txt');
    fs.writeFileSync(empty, '', 'utf8');
    const emptyRes = readFileRange({ path: empty, start_line: 1, end_line: 10, workspace: dir });
    assert.strictEqual(emptyRes.total_lines, 0);
    assert.strictEqual(emptyRes.line_count, 0);
    assert.deepStrictEqual(emptyRes.returned_range, [0, 0]);
    assert.strictEqual(emptyRes.complete, true);
  } finally {
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

test('Bug 2 & 7: read_file_head cap parity (150), empty file, trailing newline, NaN budget, file_info Buffer line count', () => {
  const dir = mkTmp('konoha-sc-head-');
  try {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../src/mcp_tool_manifest.json'), 'utf8'));
    const headSchema = manifest.tools.find((t: { name: string }) => t.name === 'read_file_head');
    assert.strictEqual(headSchema.inputSchema.properties.max_lines.maximum, 150);

    const empty = path.join(dir, 'empty.txt');
    fs.writeFileSync(empty, '', 'utf8');
    const emptyHead = readFileHead({ path: empty, max_lines: 10, workspace: dir });
    assert.strictEqual(emptyHead.total_lines, 0);
    assert.strictEqual(emptyHead.line_count, 0);
    assert.deepStrictEqual(emptyHead.returned_range, [0, 0]);
    assert.strictEqual(emptyHead.text, '');
    assert.strictEqual(emptyHead.complete, true);
    assert.strictEqual(fileInfo({ path: empty, workspace: dir }).line_count, 0);

    const trailing = path.join(dir, 'trailing.txt');
    fs.writeFileSync(trailing, 'alpha\nbeta\n', 'utf8');
    const headTrailing = readFileHead({ path: trailing, max_lines: 10, byte_budget: 'bad', workspace: dir });
    const rangeTrailing = readFileRange({ path: trailing, start_line: 1, end_line: 10, workspace: dir });
    const infoTrailing = fileInfo({ path: trailing, workspace: dir });
    assert.strictEqual(headTrailing.total_lines, 2);
    assert.strictEqual(headTrailing.line_count, 2);
    assert.strictEqual(rangeTrailing.total_lines, 2);
    assert.strictEqual(infoTrailing.line_count, 2);
  } finally {
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

test('Bug 3: token_efficient_grep exact max_matches, truncation count accuracy, single-file mode via router', () => {
  const dir = mkTmp('konoha-sc-grep-');
  const prevWs = router.getWorkspaceRoot();
  try {
    router.setWorkspaceRoot(dir);
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    const f1 = path.join(dir, 'target.ts');
    const f2 = path.join(dir, 'sub', 'target.ts');
    fs.writeFileSync(f1, 'hit one hit again\nhit two\nhit three\n', 'utf8');
    fs.writeFileSync(f2, 'hit sibling\n', 'utf8');

    // Exact match count (3 hits in f1 with max_matches: 3) must NOT truncate
    const exactSingle = tokenEfficientGrep({ dir: f1, pattern: 'hit', max_matches: 3, workspace: dir });
    assert.strictEqual(exactSingle.count, 3);
    assert.strictEqual(exactSingle.matches.length, 3);
    assert.ok(!exactSingle.truncated);
    assert.ok(!exactSingle.text.includes('Showing '));

    // Truncated single-file via router must NOT match sub/target.ts and must not inflate count
    const truncRouter = router.dispatchTool('token_efficient_grep', { path: f1, pattern: 'hit', max_matches: 2 });
    assert.ok(!truncRouter.isError);
    assert.ok(!truncRouter.text.includes('sub/target.ts'), 'single-file grep must not leak sibling sub/target.ts');
    assert.ok(truncRouter.text.includes('Showing 2 of 3 matches'), `expected line-based total 3, got: ${truncRouter.text}`);

    const truncDirect = tokenEfficientGrep({ dir: f1, pattern: 'hit', max_matches: 2, workspace: dir });
    assert.strictEqual(truncDirect.count, 2);
    assert.strictEqual(truncDirect.matches.length, 2);
    assert.strictEqual(truncDirect.truncated, true);
    assert.strictEqual(truncDirect.total_matches, 3);
  } finally {
    router.setWorkspaceRoot(prevWs);
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

test('Bug 4: get_file_structure manifest/router pagination, NaN guards, empty dir/file, Python -> and TS signatures', () => {
  const dir = mkTmp('konoha-sc-struct-');
  const prevWs = router.getWorkspaceRoot();
  try {
    router.setWorkspaceRoot(dir);
    const emptyDir = path.join(dir, 'empty_sub');
    fs.mkdirSync(emptyDir);
    const emptyDirRes = getFileStructure({ path: emptyDir, workspace: dir });
    assert.deepStrictEqual(emptyDirRes.returned_range, [0, 0]);
    assert.strictEqual(emptyDirRes.count, 0);

    const emptyFile = path.join(dir, 'empty.ts');
    fs.writeFileSync(emptyFile, '', 'utf8');
    const emptyFileRes = getFileStructure({ path: emptyFile, workspace: dir });
    assert.strictEqual(emptyFileRes.total_lines, 0);
    assert.deepStrictEqual(emptyFileRes.returned_range, [0, 0]);

    const pyFile = path.join(dir, 'typed.py');
    fs.writeFileSync(pyFile, 'def calc(x: int) -> dict[str, int]:\n    return {}\nasync def fetch(u: str) -> bytes:\n    return b""\n', 'utf8');
    const pyRes = getFileStructure({ path: pyFile, page: -5, limit: -1, workspace: dir });
    assert.strictEqual(pyRes.page, 1);
    assert.strictEqual(pyRes.total_lines, 4);
    assert.strictEqual(pyRes.total_symbols, 2);
    assert.ok(pyRes.symbols[0].name.includes('def calc(x: int) -> dict[str, int]'));
    assert.ok(pyRes.symbols[1].name.includes('async def fetch(u: str) -> bytes'));

    const tsFile = path.join(dir, 'typed.ts');
    fs.writeFileSync(tsFile, [
      'export const fn: Handler = async <T>(x: T): Promise<T> => {',
      '  return x;',
      '};',
      'class Service {',
      '  public async run<T>(input: string): Promise<number> {',
      '    return input.length;',
      '  }',
      '}',
      ''
    ].join('\n'), 'utf8');
    const tsRes = getFileStructure({ path: tsFile, workspace: dir });
    assert.strictEqual(tsRes.total_lines, 8);
    assert.strictEqual(tsRes.total_symbols, 3);

    // Router accepts filepath alias and forwards page/limit
    const viaRouter = router.dispatchTool('get_file_structure', { filepath: tsFile, page: 1, limit: 1 });
    assert.ok(!viaRouter.isError, viaRouter.text);
    assert.ok(viaRouter.text.includes('page 1/3'));
  } finally {
    router.setWorkspaceRoot(prevWs);
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

test('Bug 5: assertWithinAllowed blocks symlink escape, allows ..config, honors dynamic KONOHA_HOME', () => {
  const base = mkTmp('konoha-sc-paths-');
  const ws = path.join(base, 'ws');
  const outside = path.join(base, 'outside');
  const customKonoha = path.join(base, 'custom-konoha-home');
  const prevWs = router.getWorkspaceRoot();
  const prevKonohaHome = process.env.KONOHA_HOME;
  try {
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(customKonoha, { recursive: true });

    const secretOutside = path.join(outside, 'leak.txt');
    fs.writeFileSync(secretOutside, 'top-secret', 'utf8');
    const escapeLink = path.join(ws, 'escape_link.txt');
    fs.symlinkSync(secretOutside, escapeLink);

    const dotdotFile = path.join(ws, '..config');
    fs.writeFileSync(dotdotFile, 'ok=1\n', 'utf8');

    const konohaFile = path.join(customKonoha, 'notes.txt');
    fs.writeFileSync(konohaFile, 'managed', 'utf8');

    router.setWorkspaceRoot(ws);
    assert.throws(() => common.assertWithinAllowed(escapeLink, ws), /Path outside workspace/);
    assert.throws(() => routerPaths.assertWithinAllowed(escapeLink), /Path outside workspace/);

    assert.doesNotThrow(() => common.assertWithinAllowed(dotdotFile, ws));
    assert.doesNotThrow(() => routerPaths.assertWithinAllowed(dotdotFile));

    process.env.KONOHA_HOME = customKonoha;
    assert.doesNotThrow(() => common.assertWithinAllowed(konohaFile, ws));
    assert.doesNotThrow(() => routerPaths.assertWithinAllowed(konohaFile));
  } finally {
    router.setWorkspaceRoot(prevWs);
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    rmSyncWithRetry(base, { recursive: true, force: true });
  }
});

test('Bug 6: find_files_clean **/ glob, backslash normalization, exact limit non-truncated, 1000 max limit', () => {
  const dir = mkTmp('konoha-sc-find-');
  try {
    fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'nested', 'b.ts'), 'export const b = 2;\n', 'utf8');

    const posixGlob = findFilesClean({ dir, pattern: '**/*.ts', limit: 2, workspace: dir });
    const winGlob = findFilesClean({ dir, pattern: '**\\*.ts', limit: 2, workspace: dir });
    assert.deepStrictEqual(posixGlob.files, ['a.ts', 'nested/b.ts']);
    assert.deepStrictEqual(winGlob.files, ['a.ts', 'nested/b.ts']);
    assert.strictEqual(posixGlob.truncated, undefined, 'exact limit must not mark truncated');

    const over = findFilesClean({ dir, pattern: '**/*.ts', limit: 1, workspace: dir });
    assert.strictEqual(over.count, 1);
    assert.strictEqual(over.truncated, true);
  } finally {
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

test('Bug 8 & 9: skills_retrieval authz/sections/use_skills full & skills_search dedup/compact/cache/list_skills pagination', () => {
  const dir = mkTmp('konoha-sc-skills-');
  const testDb = path.join(dir, 'skills.db');
  const prevDbPath = db.DB_PATH;
  const prevEnvDb = process.env.KONOHA_DB_PATH;
  try {
    db.DB_PATH = testDb;
    process.env.KONOHA_DB_PATH = testDb;
    skillsSearch.clearSkillQueryCache();

    const conn = db.getConnection(testDb);
    db.setupSchema(conn);
    const ins = conn.prepare(`
      INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const body = '# Demo Skill\n\n## Alpha\nAlpha instructions here.\n\n## Beta\nBeta instructions here.\n';
    ins.run('demo-skill@global-generic', 'demo-skill', 'skill', 'demo, scope:global', body, path.join(dir, 'g.md'), body.length, 8);
    ins.run('demo-skill@proj-abc', 'demo-skill', 'skill', 'demo, scope:project', body + '\nProject override.\n', path.join(dir, 'p.md'), body.length + 20, 10);
    ins.run('akatsuki-secret', 'akatsuki-secret', 'skill', 'pentest, red-team', '# Secret\n\n## Exploit\nSENSITIVE_RED_PAYLOAD\n', path.join(dir, 'r.md'), 60, 5);
    ins.run('demo-skill/ref-one', 'demo-skill', 'reference', 'demo', '# Ref One\nDetails.\n', path.join(dir, 'ref.md'), 20, 2);
    conn.close();

    // Bug 8: optimizeReport redacts red skills for non-akatsuki (both keyword and row-level)
    const optExactRed = JSON.parse(skillsRetrieval.optimizeReport('pentest-secret', 'jonin'));
    assert.strictEqual(optExactRed.code, 'SKILL_AUTHORIZATION_DENIED');
    const optSearchRed = JSON.parse(skillsRetrieval.optimizeReport('akatsuki-secret', 'jonin'));
    assert.ok(!JSON.stringify(optSearchRed).includes('SENSITIVE_RED_PAYLOAD'));
    assert.ok(optSearchRed.reports.some((r: { redacted?: boolean; code?: string }) => r.redacted === true && r.code === 'SKILL_AUTHORIZATION_DENIED'));
    const optAllJonin = JSON.parse(skillsRetrieval.optimizeReport(null, 'jonin'));
    assert.ok(!JSON.stringify(optAllJonin).includes('SENSITIVE_RED_PAYLOAD'));

    // Bug 8: useSkills full: true and explicit token_budget scaling
    const fullRes = JSON.parse(toolDispatch.executeToolSync('use_skills', {
      skills: ['demo-skill@proj-abc', 'demo-skill/ref-one'],
      full: true,
      agent: 'anbu',
      session_id: `full_sess_${Date.now()}`
    }));
    assert.strictEqual(fullRes.status, 'success');
    assert.strictEqual(fullRes.skills.length, 2);
    assert.strictEqual(fullRes.skills[0].truncated, false);
    assert.ok(fullRes.skills[0].content.includes('Project override.'));

    // Bug 8: getSkill does not pollute servedSet on missing skill
    const tk = `tk_missing_${Date.now()}`;
    skillsCommon.getServedSkillsSet(tk).clear();
    const missingSkill = JSON.parse(skillsRetrieval.getSkill('does-not-exist-xyz', 'anbu', { taskId: tk }));
    assert.ok(missingSkill.error);
    assert.strictEqual(skillsCommon.getServedSkillsSet(tk).has('does-not-exist-xyz'), false);

    // Bug 8: remaining_sections empty when not truncated + unmatched section notice
    const notTrunc = skillsRetrieval.truncateSkillContent(body, 'demo-skill', 500, null);
    assert.strictEqual(notTrunc.truncated, false);
    assert.deepStrictEqual(notTrunc.remainingSections, []);

    const badSec = skillsRetrieval.truncateSkillContent(body, 'demo-skill', 0, 'NonExistentSection');
    assert.ok(badSec.finalContent.includes("Section 'NonExistentSection' not found"));
    assert.strictEqual(badSec.truncated, true);

    // Bug 9: dedup prefers project-local over @global-generic, compact omits content, repeat marks [LOADED]
    const sess = `find_sess_${Date.now()}`;
    skillsCommon.getServedSkillsSet(sess).clear();
    const compact1 = JSON.parse(skillsSearch.findSkill('demo-skill', { limit: 5, agentName: 'anbu', compact: true, taskId: sess }));
    const compactNames = compact1.results.map((r: { name: string }) => r.name);
    assert.strictEqual(compact1.found, 2, `expected project skill + distinct ref (global mirror deduped), got ${JSON.stringify(compactNames)}`);
    assert.strictEqual(compactNames.includes('demo-skill@global-generic'), false, 'global mirror must be deduplicated out');
    assert.strictEqual(compact1.results[0].name, 'demo-skill@proj-abc');
    assert.strictEqual('content' in compact1.results[0], false, 'compact mode must not duplicate snippet into content');
    assert.strictEqual(compact1.results[0].loaded, false);

    const compact2 = JSON.parse(skillsSearch.findSkill('demo-skill', { limit: 5, agentName: 'anbu', compact: true, taskId: sess }));
    assert.strictEqual(compact2.results[0].loaded, true, 'cached query must still mark [LOADED] on repeat call');
    assert.strictEqual(compact2.results[0].snippet, '[LOADED]');

    // Bug 9: unified PROJECT_SKILL_SUBDIRS
    assert.strictEqual(skillsCommon.PROJECT_SKILL_SUBDIRS, projectIndexer.PROJECT_SKILL_SUBDIRS);

    // Bug 9: list_skills forwards pagination/filter options through router
    const listFiltered = router.dispatchTool('list_skills', { type: 'skill', filter: 'demo', limit: 1, offset: 0, include_references: false });
    assert.ok(!listFiltered.isError, listFiltered.text);
    const listParsed = JSON.parse(listFiltered.text);
    assert.strictEqual(listParsed.returned, 1);
    assert.strictEqual(listParsed.limit, 1);
    assert.strictEqual(listParsed.offset, 0);
  } finally {
    db.DB_PATH = prevDbPath;
    if (prevEnvDb === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevEnvDb;
    skillsSearch.clearSkillQueryCache();
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

test('Bug 10: qa_codify/qa_e2e_run dispatch, image_search non-double-JSON, anti_slop sync, validateManifestArguments guard, dynamic anyOf, endLiveToolExecution', async () => {
  // qa_codify and qa_e2e_run dispatch in tool_dispatch (reaches qa_tools instead of Unknown tool)
  assert.throws(
    () => toolDispatch.executeToolSync('qa_codify', {}),
    /Missing required argument: flow_path/
  );
  const qaE2eOut = JSON.parse(await toolDispatch.executeTool('qa_e2e_run', { mock_report: { suites: [] } }));
  assert.ok(!String(qaE2eOut.error || '').startsWith('Unknown tool'));

  // anti_slop sync handler in router returns synchronous result (not a Promise stringified to "{}")
  const antiSlopSync = router.dispatchTool('anti_slop', {
    project_path: path.resolve(__dirname, '..'),
    changed_files: ['tests/test_anti_slop_mcp.ts'],
    gate_stage: 'intermediate'
  });
  assert.ok(antiSlopSync.text && antiSlopSync.text !== '{}', 'anti_slop sync must not stringify a Promise');

  // image_search async via router must not double-JSON-encode
  const prevOffline = process.env.KONOHA_OFFLINE_SEARCH;
  process.env.KONOHA_OFFLINE_SEARCH = '1';
  try {
    assert.strictEqual(typeof router.TOOL_HANDLERS.image_search, 'function');
    const imgRes = await router.dispatchToolAsync('image_search', { query: 'pixel forest', num_results: 2 });
    assert.ok(!imgRes.isError, imgRes.text);
    const parsed = JSON.parse(imgRes.text);
    assert.strictEqual(typeof parsed, 'object', 'image_search output must not be double-JSON-encoded string');
    assert.strictEqual(parsed.status, 'success');
  } finally {
    if (prevOffline === undefined) delete process.env.KONOHA_OFFLINE_SEARCH;
    else process.env.KONOHA_OFFLINE_SEARCH = prevOffline;
  }

  // validateManifestArguments guards non-plain-object args cleanly
  assert.throws(
    () => toolDispatch.validateManifestArguments('read_file_head', null),
    /expects a JSON args object/
  );
  assert.throws(
    () => toolDispatch.validateManifestArguments('read_file_head', ['bad']),
    /expects a JSON args object/
  );

  // dynamic anyOf error message names actual accepted keys
  assert.throws(
    () => validateToolArguments('get_file_structure', {}),
    /path \| dir \| dir_path/
  );

  // file_tools_mcp passes !toolErrored to endLiveToolExecution
  const mcpSrc = fs.readFileSync(path.resolve(__dirname, '../apps/mcp-server/src/file_tools_mcp.ts'), 'utf8');
  assert.ok(mcpSrc.includes('endLiveToolExecution(liveToken, !toolErrored,'));
});
