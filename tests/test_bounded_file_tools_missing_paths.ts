#!/usr/bin/env node
require('./helpers/isolate_db.ts');

'use strict';

/**
 * Regression suite for bounded file tools missing-path handling,
 * fail-closed security/validation checks, and 8-harness guardrail alignment.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO = path.resolve(__dirname, '..');

const findFilesMod = require(path.join(REPO, 'dist', 'src', 'file_tools', 'find_files_clean.js'));
const readRangeMod = require(path.join(REPO, 'dist', 'src', 'file_tools', 'read_file_range.js'));
const readHeadMod = require(path.join(REPO, 'dist', 'src', 'file_tools', 'read_file_head.js'));
const fileInfoMod = require(path.join(REPO, 'dist', 'src', 'file_tools', 'file_info.js'));
const grepMod = require(path.join(REPO, 'dist', 'src', 'file_tools', 'token_efficient_grep.js'));
const structMod = require(path.join(REPO, 'dist', 'src', 'file_tools', 'get_file_structure.js'));
const router = require(path.join(REPO, 'dist', 'src', 'file_tools_router.js'));
const guardrails = require('@konoha/primitives');
const projectGuardrail = require(path.join(REPO, 'dist', 'src', 'project_konoha_mcp_guardrail.js'));
const claudeHooks = require(path.join(REPO, 'dist', 'src', 'mcp_clients', 'claude_code_hooks.js'));
const cmdCodeClient = require(path.join(REPO, 'dist', 'src', 'mcp_clients', 'command_code.js'));
const piTemplate = require(path.join(REPO, 'dist', 'src', 'pi_blocker_template.js'));
const searchPolicy = require('@konoha/primitives');
const agentContract = require(path.join(REPO, 'dist', 'src', 'agent_contract.js'));
const ompTemplates = require(path.join(REPO, 'dist', 'src', 'omp_templates.js'));
const piManager = require(path.join(REPO, 'dist', 'src', 'pi_manager.js'));

async function withWorkspace(fn) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-missing-paths-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-outside-'));
  try {
    fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
    fs.mkdirSync(path.join(workspace, '.konoha', 'keys'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'src', 'alpha.ts'), 'export function alpha(): number {\n  return 42;\n}\n');
    fs.writeFileSync(path.join(workspace, '.env'), 'SECRET_TOKEN=do_not_leak\n');
    fs.writeFileSync(path.join(workspace, '.env.local'), 'API_KEY=do_not_leak\n');
    fs.writeFileSync(path.join(workspace, 'secrets.yaml'), 'db_password: secret\n');
    fs.writeFileSync(path.join(workspace, '.konoha', 'keys', 'private.key'), 'KEYDATA\n');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside\n');
    return await fn(workspace, outside);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
}

async function runTests() {
  await withWorkspace(async (workspace, outside) => {
    const missingFile = path.join(workspace, 'src', 'does-not-exist.ts');
    const missingDir = path.join(workspace, 'nonexistent-dir');
    const existingDir = path.join(workspace, 'src');
    const existingFile = path.join(workspace, 'src', 'alpha.ts');

    // All 6 bounded file tools return structured non-throwing results on missing paths.
    const foundMissing = findFilesMod.findFilesClean({ dir: missingDir, workspace });
    assert.strictEqual(foundMissing.exists, false);
    assert.strictEqual(foundMissing.not_found, true);
    assert.strictEqual(foundMissing.count, 0);
    assert.deepStrictEqual(foundMissing.files, []);
    assert.ok(foundMissing.hint.includes('find_files_clean'));

    const foundOnFile = findFilesMod.findFilesClean({ dir: existingFile, workspace });
    assert.strictEqual(foundOnFile.exists, true);
    assert.strictEqual(foundOnFile.count, 0);
    assert.ok(foundOnFile.hint.includes('find_files_clean'));

    const rangeMissing = readRangeMod.readFileRange({ path: missingFile, start_line: 1, end_line: 10, workspace });
    assert.strictEqual(rangeMissing.exists, false);
    assert.strictEqual(rangeMissing.not_found, true);
    assert.strictEqual(rangeMissing.line_count, 0);
    assert.strictEqual(rangeMissing.text, '');
    assert.ok(rangeMissing.hint.includes('find_files_clean'));

    const rangeDir = readRangeMod.readFileRange({ path: existingDir, start_line: 1, end_line: 10, workspace });
    assert.strictEqual(rangeDir.exists, true);
    assert.strictEqual(rangeDir.is_directory, true);
    assert.ok(rangeDir.hint.includes('find_files_clean'));

    const headMissing = readHeadMod.readFileHead({ path: missingFile, max_lines: 20, workspace });
    assert.strictEqual(headMissing.exists, false);
    assert.strictEqual(headMissing.not_found, true);
    assert.strictEqual(headMissing.line_count, 0);
    assert.strictEqual(headMissing.text, '');
    assert.ok(headMissing.hint.includes('find_files_clean'));

    const headDir = readHeadMod.readFileHead({ path: existingDir, max_lines: 20, workspace });
    assert.strictEqual(headDir.exists, true);
    assert.strictEqual(headDir.is_directory, true);
    assert.ok(headDir.hint.includes('find_files_clean'));

    const infoMissing = fileInfoMod.fileInfo({ path: missingFile, workspace });
    assert.strictEqual(infoMissing.exists, false);
    assert.strictEqual(infoMissing.not_found, true);
    assert.strictEqual(infoMissing.modified_utc, null);
    assert.ok(infoMissing.hint.includes('find_files_clean'));

    const grepMissing = grepMod.tokenEfficientGrep({ dir: missingDir, pattern: 'alpha', workspace });
    assert.strictEqual(grepMissing.exists, false);
    assert.strictEqual(grepMissing.not_found, true);
    assert.strictEqual(grepMissing.count, 0);
    assert.deepStrictEqual(grepMissing.matches, []);
    assert.ok(grepMissing.hint.includes('find_files_clean'));

    const grepSingleFile = grepMod.tokenEfficientGrep({ dir: existingFile, pattern: 'alpha', workspace });
    assert.strictEqual(grepSingleFile.exists, true);
    assert.strictEqual(grepSingleFile.count, 1);

    const structMissing = structMod.getFileStructure({ path: missingFile, workspace });
    assert.strictEqual(structMissing.exists, false);
    assert.strictEqual(structMissing.not_found, true);
    assert.deepStrictEqual(structMissing.symbols, []);
    assert.ok(structMissing.hint.includes('find_files_clean'));

    // Router and stdio MCP transport return isError: false for missing paths.
    const prevRouterWs = router.getWorkspaceRoot();
    const savedWs = process.env.WORKSPACE_ROOT;
    process.env.WORKSPACE_ROOT = workspace;
    router.setWorkspaceRoot(workspace);
    try {
      for (const [tool, toolArgs] of [
        ['find_files_clean', { dir: missingDir }],
        ['read_file_range', { path: missingFile, start_line: 1, end_line: 5 }],
        ['read_file_head', { path: missingFile, max_lines: 10 }],
        ['file_info', { path: missingFile }],
        ['token_efficient_grep', { dir: missingDir, pattern: 'alpha' }],
        ['get_file_structure', { path: missingFile }]
      ]) {
        const res = router.dispatchTool(tool, toolArgs);
        assert.strictEqual(res.isError, false, `${tool} router dispatch on missing path must have isError: false`);
        const parsed = JSON.parse(res.text);
        assert.strictEqual(parsed.exists, false, `${tool} must report exists: false`);
        assert.strictEqual(parsed.not_found, true, `${tool} must report not_found: true`);
        assert.ok(parsed.hint && parsed.hint.includes('find_files_clean'), `${tool} must provide actionable hint`);
      }

      const mcpServer = require(path.join(REPO, 'dist', 'src', 'file_tools_mcp.js'));
      const initRes = await mcpServer.handleRequest({
        jsonrpc: '2.0',
        id: 98,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          clientInfo: { name: 'antigravity-cli', version: '1.0.0' },
          rootUri: pathToFileURL(workspace).href
        }
      });
      assert.ok(initRes && initRes.result, 'MCP initialize must succeed');

      // Reproduce exact user missing-path probes through JSON-RPC tools/call.
      const rpcMissingProbes = [
        ['find_files_clean', { dir: path.join(workspace, 'missing-src'), limit: 200 }],
        ['read_file_range', { path: path.join(workspace, 'package.json'), start_line: 1, end_line: 120 }],
        ['read_file_head', { path: missingFile, max_lines: 10 }],
        ['file_info', { path: missingFile }],
        ['token_efficient_grep', { dir: missingDir, pattern: 'alpha' }],
        ['get_file_structure', { path: missingFile }]
      ];
      let rpcId = 100;
      for (const [toolName, toolArgs] of rpcMissingProbes) {
        const rpcRes = await mcpServer.handleRequest({
          jsonrpc: '2.0',
          id: rpcId++,
          method: 'tools/call',
          params: { name: toolName, arguments: JSON.stringify(toolArgs) }
        });
        assert.strictEqual(rpcRes.result.isError, false, `MCP JSON-RPC ${toolName} on missing path must have isError: false`);
        const body = JSON.parse(rpcRes.result.content[0].text);
        assert.strictEqual(body.exists, false);
        assert.strictEqual(body.not_found, true);
        assert.ok(body.hint && body.hint.includes('find_files_clean'), `${toolName} JSON-RPC must return find_files_clean hint`);
      }

      // Symlinked workspace root + nested missing paths must still return exists: false cleanly,
      // while dangling symlink escapes outside workspace or to secrets must still fail closed.
      const symlinkWorkspace = `${workspace}-symlink`;
      const danglingEscape = path.join(workspace, 'dangling-outside');
      const danglingSecret = path.join(workspace, 'dangling-secret');
      fs.symlinkSync(workspace, symlinkWorkspace, process.platform === 'win32' ? 'junction' : 'dir');
      fs.symlinkSync(path.join(outside, 'missing-outside.txt'), danglingEscape);
      fs.symlinkSync(path.join(workspace, '.env.missing'), danglingSecret);
      try {
        const nestedMissing = path.join(symlinkWorkspace, 'no-such-dir', 'nested', 'file.ts');
        const nestedRes = router.dispatchTool('read_file_range', { path: nestedMissing, start_line: 1, end_line: 10 });
        assert.strictEqual(nestedRes.isError, false, 'Nested missing path under symlinked workspace must have isError: false');
        const nestedParsed = JSON.parse(nestedRes.text);
        assert.strictEqual(nestedParsed.exists, false);
        assert.strictEqual(nestedParsed.not_found, true);

        const escapeRes = router.dispatchTool('read_file_head', { path: danglingEscape, max_lines: 5 });
        assert.strictEqual(escapeRes.isError, true, 'Dangling symlink targeting outside workspace must fail closed');
        const secretLinkRes = router.dispatchTool('file_info', { path: danglingSecret });
        assert.strictEqual(secretLinkRes.isError, true, 'Dangling symlink targeting secret file must fail closed');
      } finally {
        fs.rmSync(symlinkWorkspace, { recursive: true, force: true });
        fs.rmSync(danglingEscape, { force: true });
        fs.rmSync(danglingSecret, { force: true });
      }

      // Security boundaries and argument validation must still fail closed (isError: true).
      const failCases = [
        ['read_file_head', { path: path.join(workspace, '..', '..', 'etc', 'passwd'), max_lines: 5 }],
        ['read_file_range', { path: path.join(outside, 'secret.txt'), start_line: 1, end_line: 5 }],
        ['file_info', { path: path.join(workspace, '.env') }],
        ['read_file_head', { path: path.join(workspace, '.env.local'), max_lines: 5 }],
        ['read_file_range', { path: path.join(workspace, 'secrets.yaml'), start_line: 1, end_line: 5 }],
        ['file_info', { path: path.join(workspace, '.konoha', 'keys', 'private.key') }],
        ['find_files_clean', { dir: path.join(workspace, '..', 'Antigravity IDE', 'resources') }],
        ['read_file_range', { path: missingFile, start_line: 1, end_line: 400, auto_paginate: false }],
        ['read_file_range', { path: missingFile, start_line: 10, end_line: 5 }],
        ['read_file_head', { path: missingFile, max_lines: 300 }],
        ['token_efficient_grep', { dir: missingDir, pattern: '.*' }],
        ['token_efficient_grep', { dir: missingDir, pattern: '[unclosed' }]
      ];
      for (const [tool, toolArgs] of failCases) {
        const res = router.dispatchTool(tool, toolArgs);
        assert.strictEqual(res.isError, true, `${tool}(${JSON.stringify(toolArgs)}) must fail closed with isError: true`);
      }

      // Listing clean files must skip secret files like .env and secrets.yaml.
      const listed = findFilesMod.findFilesClean({ dir: workspace, workspace });
      assert.ok(!listed.files.some((f) => f.includes('.env') || f.includes('secrets.yaml')), 'find_files_clean must exclude secret files');
    } finally {
      if (savedWs === undefined) delete process.env.WORKSPACE_ROOT;
      else process.env.WORKSPACE_ROOT = savedWs;
      router.setWorkspaceRoot(prevRouterWs);
    }

    // Cross-harness guardrail and RTK rule alignment checks across all 8 harnesses.
    const rtkFindCmd = "rtk find . -maxdepth 3 -not -path '*/node_modules/*' -not -path '*/.git/*'";
    const readViolation = guardrails.checkCommandGuardrails(rtkFindCmd);
    assert.ok(readViolation && readViolation.category === 'read-bypass');
    assert.ok(readViolation.reason.includes('Shell file reading is strictly forbidden'));
    assert.ok(readViolation.reason.includes('find_files_clean'));

    for (const harness of projectGuardrail.SUPPORTED_HARNESSES) {
      const ev = projectGuardrail.evaluateProjectMcpGuardrail(
        { cwd: REPO, tool_name: 'Bash', tool_input: { command: rtkFindCmd } },
        { harness }
      );
      assert.strictEqual(ev.allowed, false, `${harness} must block rtk find`);
      assert.ok(ev.reason.includes('find_files_clean'), `${harness} rtk find denial must guide find_files_clean`);
    }

    const agyHookPath = path.join(REPO, 'dist', 'src', 'antigravity_tool_sanitize_hook.js');
    for (const hookInput of [
      { prompt: '/konoha find tests', toolCall: { name: 'run_command', args: { CommandLine: rtkFindCmd } } },
      { prompt: '/konoha find tests', toolCall: { name: 'find_by_name', args: { SearchDirectory: workspace, Pattern: '*' } } }
    ]) {
      const hookRes = spawnSync(process.execPath, [agyHookPath], {
        input: JSON.stringify(hookInput),
        encoding: 'utf8',
        env: { ...process.env, KONOHA_MANAGED_CONTEXT: '1' }
      });
      assert.strictEqual(hookRes.status, 0);
      const parsedHook = JSON.parse(hookRes.stdout.trim());
      assert.strictEqual(parsedHook.decision, 'deny');
      assert.ok(parsedHook.reason.includes('find_files_clean'), 'Antigravity hook denial must guide find_files_clean');
    }

    const sanitizeSrc = fs.readFileSync(path.join(REPO, 'src', 'antigravity_tool_sanitize_hook.ts'), 'utf8');
    assert.ok(!sanitizeSrc.includes("Prefix safe read/search commands with 'rtk'"));
    assert.ok(sanitizeSrc.includes('find_files_clean'));

    const piReason = piTemplate.buildPiBlockerExtensionSource().toString();
    assert.ok(piReason.includes('find_files_clean'));
    assert.ok(piReason.includes('rtk cat'));

    const ccBashGuard = claudeHooks.buildClaudeCodeBashGuardSource();
    assert.ok(ccBashGuard.includes('find_files_clean'));
    const cmdCodeBlocker = cmdCodeClient.buildCommandCodeBlockerSource();
    assert.ok(cmdCodeBlocker.includes('find_files_clean') && cmdCodeBlocker.includes('Glob'));

    assert.ok(searchPolicy.buildFileToolsPolicy().includes('find_files_clean'));
    assert.ok(searchPolicy.buildFileToolsPolicyCompact().includes('find_files_clean'));
    assert.ok(agentContract.buildAgentContract({ client: 'antigravity' }).includes('konoha.find_files_clean'));
    assert.ok(ompTemplates.buildOmpWorkflowAddendum().includes('find_files_clean'));
    assert.ok(piManager.buildPiWorkflowAddendum().includes('find_files_clean'));

    const guardrailSrc = fs.readFileSync(path.join(REPO, 'src', 'project_konoha_mcp_guardrail.ts'), 'utf8');
    assert.ok(guardrailSrc.includes('konoha:find_files_clean'));

    const claudeHooksSrc = fs.readFileSync(path.join(REPO, 'src', 'mcp_clients', 'claude_code_hooks.ts'), 'utf8');
    const cmdCodeSrc = fs.readFileSync(path.join(REPO, 'src', 'mcp_clients', 'command_code.ts'), 'utf8');
    const cmdCodeHooksSrc = fs.readFileSync(path.join(REPO, 'src', 'mcp_clients', 'command_code_hooks.ts'), 'utf8');
    assert.ok(claudeHooksSrc.includes('find_files_clean'));
    assert.ok(cmdCodeHooksSrc.includes('find_files_clean'));
    assert.ok(cmdCodeSrc.includes('buildCommandCodeBlockerSource'));

    for (const tpl of ['rtk.md', 'rtk-rules.md', 'antigravity-rtk-rules.md', 'rtk.mdc']) {
      const content = fs.readFileSync(path.join(REPO, 'src', 'templates', 'rules', tpl), 'utf8');
      assert.ok(!/rtk ls\b|rtk grep\b|rtk find\b/.test(content), `${tpl} must not suggest forbidden rtk ls/grep/find examples`);
      assert.ok(content.includes('find_files_clean'), `${tpl} must recommend find_files_clean on workspace root`);
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'src', 'mcp_tool_manifest.json'), 'utf8'));
    const ffTool = manifest.tools.find((t) => t.name === 'find_files_clean');
    assert.ok(ffTool && /workspace root/i.test(ffTool.description), 'manifest find_files_clean description must mention workspace root recovery');

    console.log('test_bounded_file_tools_missing_paths: PASS');
  });
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
