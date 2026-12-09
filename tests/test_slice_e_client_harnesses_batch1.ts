#!/usr/bin/env node
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const ROOT = path.resolve(__dirname, '..');

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `konoha-slice-e-${prefix}-`));
}

function cleanupDir(dir: string): void {
  try { rmSyncWithRetry(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
}

function runHook(scriptPath: string, payload: unknown, envExtra: Record<string, string> = {}) {
  return spawnSync(process.execPath, [scriptPath], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, ...envExtra }
  });
}

describe('Slice E Batch 1 — Client Harnesses & Doctor Regression Suite', () => {
  test('1. Antigravity PreToolUse hook blocks read_file/ReadFile/View/file_search/view_file_outline/view_symbol, allows trusted task reads, and handles pipe stage 0', () => {
    const tmp = makeTmpDir('agy-hook');
    try {
      const hookPath = path.join(ROOT, 'dist', 'src', 'antigravity_tool_sanitize_hook.js');
      const transcriptPath = path.join(tmp, '.gemini', 'antigravity', 'brain', 'conv-1', 'transcript.jsonl');
      fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
      fs.writeFileSync(transcriptPath, JSON.stringify({ role: 'user', text: '/konoha fix bug' }) + '\n', 'utf8');

      // Untrusted native file/search tools must be denied
      for (const toolName of ['read_file', 'ReadFile', 'View', 'file_search', 'view_file_outline', 'view_symbol']) {
        const res = runHook(hookPath, {
          transcriptPath,
          toolCall: { name: toolName, args: { Path: path.join(tmp, 'src', 'app.ts') } }
        }, { HOME: tmp, USERPROFILE: tmp });
        assert.strictEqual(res.status, 0, `${toolName} hook exit != 0: ${res.stderr}`);
        const out = JSON.parse(res.stdout.trim()) as { decision: string; reason?: string };
        assert.strictEqual(out.decision, 'deny', `Expected deny for untrusted ${toolName}, got ${res.stdout}`);
      }

      // Trusted Konoha task read path must still be allowed before FORBIDDEN_TOOLS
      const trustedTaskFile = path.join(tmp, '.konoha', 'tmp', 'antigravity', 'proj1', 'conv1', 'scratch', 'tasks', 'task1', 'plan.md');
      fs.mkdirSync(path.dirname(trustedTaskFile), { recursive: true });
      fs.writeFileSync(trustedTaskFile, '# plan\n', 'utf8');
      for (const toolName of ['read_file', 'ReadFile', 'View']) {
        const res = runHook(hookPath, {
          transcriptPath,
          toolCall: { name: toolName, args: { Path: trustedTaskFile } }
        }, { HOME: tmp, USERPROFILE: tmp });
        assert.strictEqual(res.status, 0);
        const out = JSON.parse(res.stdout.trim()) as { decision: string };
        assert.strictEqual(out.decision, 'allow', `Expected allow for trusted task read via ${toolName}`);
      }

      // Pipe stage 0 allowed when safe command pipes into head/grep, denied when stage 0 is forbidden
      const allowPipe = runHook(hookPath, {
        transcriptPath,
        toolCall: { name: 'run_command', args: { CommandLine: 'git status | head -n 5' } }
      }, { HOME: tmp, USERPROFILE: tmp });
      assert.strictEqual(JSON.parse(allowPipe.stdout.trim()).decision, 'allow', 'git status | head -n 5 must be allowed');

      const denyStage0 = runHook(hookPath, {
        transcriptPath,
        toolCall: { name: 'run_command', args: { CommandLine: 'echo ok && cat README.md | wc -l' } }
      }, { HOME: tmp, USERPROFILE: tmp });
      assert.strictEqual(JSON.parse(denyStage0.stdout.trim()).decision, 'deny', 'echo ok && cat README.md | wc -l must be denied');

      // Fallback shell splitter source verification (chain split before pipe stage 0)
      const sanitizeSrc = fs.readFileSync(path.join(ROOT, 'src', 'antigravity_tool_sanitize_hook.ts'), 'utf8');
      assert.match(sanitizeSrc, /cmdStr\.split\(\/\(\?:&&\|\\\|\\\||\[;\\r\\n\]\)\/\)/, 'Fallback splitter must split chains before pipes');
      assert.match(sanitizeSrc, /chain\.split\('\|'\)/, 'Fallback splitter must split pipe stages separately');

      // runtime_mcp.ts matcher verification
      const runtimeMcpSrc = fs.readFileSync(path.join(ROOT, 'bin', 'lib', 'runtime_mcp.ts'), 'utf8');
      for (const token of ['grep_search', 'list_dir', 'find_by_name', 'file_search', 'view_file_outline', 'view_symbol', 'Read', 'ReadFile', 'View', 'Grep', 'Glob', 'Search']) {
        assert.ok(runtimeMcpSrc.includes(token), `runtime_mcp.ts matcher missing ${token}`);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test('2. Antigravity PreInvocation hook reads ~/.gemini/config/agents and preserves full agent fields', () => {
    const tmp = makeTmpDir('agy-subagent-hook');
    try {
      const cfgAgentDir = path.join(tmp, '.gemini', 'config', 'agents', 'anbu');
      fs.mkdirSync(cfgAgentDir, { recursive: true });
      fs.writeFileSync(path.join(cfgAgentDir, 'agent.json'), JSON.stringify({
        name: 'anbu',
        description: 'Backend & bug-fix specialist',
        constraints: 'Surgical edits only',
        skills: ['anbu-skill', 'typescript-expert'],
        config: {
          customAgent: {
            model: 'gemini-3.5-pro',
            systemPromptSections: [
              { title: 'Agent System Instructions', content: 'Fix root causes cleanly.' },
              { title: 'Extra', content: 'Verify with targeted tests.' }
            ]
          }
        }
      }, null, 2), 'utf8');

      const probe = spawnSync(process.execPath, [
        '-e',
        `const mod = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'antigravity_subagent_hook.js'))}); console.log(JSON.stringify(mod.loadAgents()));`
      ], {
        encoding: 'utf8',
        env: { ...process.env, HOME: tmp, USERPROFILE: tmp }
      });
      assert.strictEqual(probe.status, 0, `subagent hook probe failed: ${probe.stderr}`);
      const loaded = JSON.parse(probe.stdout.trim()) as Array<Record<string, unknown>>;
      const anbu = loaded.find((a) => a.name === 'anbu');
      assert.ok(anbu, 'Must discover agent from ~/.gemini/config/agents');
      if (!anbu) throw new Error('anbu not found');
      assert.strictEqual(anbu.description, 'Backend & bug-fix specialist');
      assert.strictEqual(anbu.model, 'gemini-3.5-pro');
      assert.strictEqual(anbu.constraints, 'Surgical edits only');
      assert.deepStrictEqual(anbu.skills, ['anbu-skill', 'typescript-expert']);
      assert.ok(String(anbu.instructions || '').includes('Fix root causes cleanly.'));
      assert.ok(String(anbu.instructions || '').includes('Verify with targeted tests.'));
    } finally {
      cleanupDir(tmp);
    }
  });

  test('3. Antigravity manager & agents: dist/src hook grants, antigravity-cli mcp_config sync/uninstall backup, options forwarding, rtk env', () => {
    const tmp = makeTmpDir('agy-mgr');
    try {
      const konohaHome = path.join(tmp, '.konoha');
      const agyMgr = require(path.join(ROOT, 'dist', 'src', 'antigravity_manager.js'));
      const agyAgents = require(path.join(ROOT, 'dist', 'src', 'antigravity_agents.js'));
      const repoAgyRtkRulePath = path.join(ROOT, '.agents', 'rules', 'antigravity-rtk-rules.md');
      const hadRepoAgyRtkRule = fs.existsSync(repoAgyRtkRulePath);
      const repoAgyRtkRuleBefore = hadRepoAgyRtkRule ? fs.readFileSync(repoAgyRtkRulePath, 'utf8') : null;

      // Fake rtk stub MUST be in place before ensureAntigravitySetup so host rtk never touches REPO_ROOT/.agents.
      const fakeBin = path.join(tmp, 'fake-bin');
      fs.mkdirSync(fakeBin, { recursive: true });
      const envDump = path.join(tmp, 'rtk-env-dump.json');
      writeFakeCli(fakeBin, 'rtk', {
        nodeScript: `
          const args = process.argv.slice(2);
          if (args[0] === '--version') { console.log('rtk 1.1.0-fake'); process.exit(0); }
          if (args[0] === 'init') {
            require('node:fs').writeFileSync(${JSON.stringify(envDump)}, JSON.stringify({
              HOME: process.env.HOME || '',
              USERPROFILE: process.env.USERPROFILE || '',
              cwd: process.cwd(),
              argv: args
            }));
          }
        `
      });

      const projectProbe = path.join(tmp, 'project-cwd');
      const probeRule = path.join(projectProbe, '.agents', 'rules', 'antigravity-rtk-rules.md');
      fs.mkdirSync(path.dirname(probeRule), { recursive: true });
      fs.writeFileSync(probeRule, '# project antigravity rule sentinel\n', 'utf8');

      // Hook permission grants must point to dist/src/*.js
      agyMgr.ensureAntigravityPermissions(true, { home: tmp, konohaHome });
      const cliSettingsPath = path.join(tmp, '.gemini', 'antigravity-cli', 'settings.json');
      const cliSettings = JSON.parse(fs.readFileSync(cliSettingsPath, 'utf8'));
      const allow: string[] = cliSettings.permissions.allow;
      assert.ok(allow.some((g) => g.includes(path.join('.konoha', 'dist', 'src', 'prompt_hook.js'))), 'prompt_hook grant must use dist/src/');
      assert.ok(allow.some((g) => g.includes(path.join('.konoha', 'dist', 'src', 'antigravity_subagent_hook.js'))), 'subagent_hook grant must use dist/src/');
      assert.ok(allow.some((g) => g.includes(path.join('.konoha', 'dist', 'src', 'antigravity_tool_sanitize_hook.js'))), 'sanitize_hook grant must use dist/src/');
      assert.ok(!allow.some((g) => g.includes(path.join('.konoha', 'prompt_hook.js'))), 'Stale flat ~/.konoha/prompt_hook.js grant must not be emitted');

      // ensureAntigravitySetup writes antigravity-cli/mcp_config.json when dir exists without mutating cwd/.agents
      const cliMcpPath = path.join(tmp, '.gemini', 'antigravity-cli', 'mcp_config.json');
      const cfgHooksPath = path.join(tmp, '.gemini', 'config', 'hooks.json');
      fs.mkdirSync(path.dirname(cfgHooksPath), { recursive: true });
      fs.writeFileSync(cfgHooksPath, JSON.stringify({
        'konoha-prompt-hook': { PreInvocation: [{ type: 'command', command: 'node prompt_hook.js' }] },
        'user-custom-hook': { PreInvocation: [{ type: 'command', command: 'node user.js' }] }
      }, null, 2), 'utf8');

      const origCwd = process.cwd();
      const origPath = process.env.PATH;
      try {
        process.env.PATH = `${fakeBin}${path.delimiter}${origPath || ''}`;
        process.chdir(projectProbe);
        agyMgr.ensureAntigravitySetup({ silent: true, home: tmp, konohaHome });
      } finally {
        process.chdir(origCwd);
        if (origPath === undefined) delete process.env.PATH;
        else process.env.PATH = origPath;
      }
      assert.ok(fs.existsSync(cliMcpPath), 'ensureAntigravitySetup must populate antigravity-cli/mcp_config.json when dir exists');
      const cliMcp = JSON.parse(fs.readFileSync(cliMcpPath, 'utf8'));
      assert.ok(cliMcp.mcpServers?.konoha, 'antigravity-cli/mcp_config.json must include konoha MCP');
      assert.strictEqual(fs.readFileSync(probeRule, 'utf8'), '# project antigravity rule sentinel\n', 'ensureAntigravitySetup must never modify cwd .agents/rules/antigravity-rtk-rules.md');
      assert.ok(fs.existsSync(envDump), 'ensureAntigravitySetup must invoke rtk init with fake stub');
      const setupDumped = JSON.parse(fs.readFileSync(envDump, 'utf8'));
      assert.ok(setupDumped.argv.includes('-g'), 'rtk init must pass -g global flag');
      assert.strictEqual(fs.realpathSync(setupDumped.cwd), fs.realpathSync(tmp), 'rtk init must run with cwd=home');
      rmSyncWithRetry(envDump, { force: true });

      // removeAntigravityConfig cleans antigravity-cli/mcp_config.json & creates backups before mutating
      const backupDir = path.join(konohaHome, 'backups');
      if (fs.existsSync(backupDir)) rmSyncWithRetry(backupDir, { recursive: true, force: true });
      agyMgr.removeAntigravityConfig(true, { home: tmp, konohaHome });
      const cliMcpAfter = JSON.parse(fs.readFileSync(cliMcpPath, 'utf8'));
      assert.strictEqual(cliMcpAfter.mcpServers?.konoha, undefined, 'removeAntigravityConfig must remove konoha from antigravity-cli/mcp_config.json');
      assert.ok(fs.existsSync(backupDir), 'removeAntigravityConfig must create backup before mutating files');

      // deployAgentsToDir forwards options (konohaHome) to _writeSingleAgentJson
      const isolatedKonoha2 = path.join(tmp, '.konoha-agents-opt');
      const agentsTarget = path.join(tmp, 'custom-agents-dir');
      agyAgents.deployAgentsToDir([{ name: 'anbu', description: 'Test', instructions: 'Run' }], agentsTarget, { home: tmp, konohaHome: isolatedKonoha2 });
      const ownershipFile = path.join(isolatedKonoha2, 'backups', 'ownership_manifest.json');
      assert.ok(fs.existsSync(ownershipFile), 'deployAgentsToDir must forward options so ownership writes to isolated konohaHome');

      // deployAntigravityRtkRule passes -g, cwd=home, HOME & USERPROFILE env to rtk init from project cwd
      const callerHome = path.join(tmp, 'caller-home');
      fs.mkdirSync(callerHome, { recursive: true });
      const envProbe = spawnSync(process.execPath, [
        '-e',
        `const m = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'antigravity_manager.js'))}); m.deployAntigravityRtkRule(true, { home: ${JSON.stringify(tmp)} });`
      ], {
        cwd: projectProbe,
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: callerHome,
          USERPROFILE: callerHome,
          LOCALAPPDATA: callerHome,
          APPDATA: callerHome,
          PATH: `${fakeBin}${path.delimiter}${process.env.PATH || ''}`
        }
      });
      assert.strictEqual(envProbe.status, 0, envProbe.stderr);
      assert.ok(fs.existsSync(envDump), 'deployAntigravityRtkRule must invoke fake rtk init');
      const dumped = JSON.parse(fs.readFileSync(envDump, 'utf8'));
      assert.strictEqual(dumped.HOME, tmp, 'rtk init must receive HOME=home');
      assert.strictEqual(dumped.USERPROFILE, tmp, 'rtk init must receive USERPROFILE=home');
      assert.strictEqual(fs.realpathSync(dumped.cwd), fs.realpathSync(tmp), 'rtk init must receive cwd=home');
      assert.ok(dumped.argv.includes('-g'), 'rtk init must include -g');
      assert.deepStrictEqual(dumped.argv.slice(0, 4), ['init', '-g', '--agent', 'antigravity']);
      assert.strictEqual(fs.readFileSync(probeRule, 'utf8'), '# project antigravity rule sentinel\n', 'deployAntigravityRtkRule must not touch cwd .agents/rules/antigravity-rtk-rules.md');
      if (hadRepoAgyRtkRule) {
        assert.strictEqual(fs.readFileSync(repoAgyRtkRulePath, 'utf8'), repoAgyRtkRuleBefore, 'REPO_ROOT/.agents/rules/antigravity-rtk-rules.md must remain untouched');
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test('4. Uninstall ownership safety preserves non-Konoha agent files and non-Konoha rule files across Claude Code, Cursor, Command Code', () => {
    const tmp = makeTmpDir('uninstall-safety');
    try {
      const konohaHome = path.join(tmp, '.konoha');
      const claudeCode = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'claude_code.js'));
      const cursorMgr = require(path.join(ROOT, 'dist', 'src', 'cursor_manager.js'));
      const commandCode = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'command_code.js'));

      const userAgentContent = '---\nname: kage\ndescription: My custom user agent\n---\nUser custom instructions.\n';
      const konohaAgentContent = '---\nname: sannin\ndescription: Konoha router\ngenerated_by: konoha\n---\nKonoha managed.\n';
      const userRuleContent = '# My custom project rules\nDo not delete me.\n';

      // Seed Claude Code
      const claudeAgents = path.join(tmp, '.claude', 'agents');
      fs.mkdirSync(claudeAgents, { recursive: true });
      fs.writeFileSync(path.join(claudeAgents, 'kage.md'), userAgentContent, 'utf8');
      fs.writeFileSync(path.join(claudeAgents, 'sannin.md'), konohaAgentContent, 'utf8');
      claudeCode.removeClaudeCodeConfig(true, { home: tmp, konohaHome });
      assert.ok(fs.existsSync(path.join(claudeAgents, 'kage.md')), 'Claude uninstall must preserve user-authored kage.md');
      assert.strictEqual(fs.existsSync(path.join(claudeAgents, 'sannin.md')), false, 'Claude uninstall must remove Konoha-owned sannin.md');

      // Seed Cursor
      const cursorAgents = path.join(tmp, '.cursor', 'agents');
      fs.mkdirSync(cursorAgents, { recursive: true });
      fs.writeFileSync(path.join(cursorAgents, 'kage.md'), userAgentContent, 'utf8');
      fs.writeFileSync(path.join(cursorAgents, 'sannin.md'), konohaAgentContent, 'utf8');
      cursorMgr.removeCursorConfig(true, { home: tmp, konohaHome });
      assert.ok(fs.existsSync(path.join(cursorAgents, 'kage.md')), 'Cursor uninstall must preserve user-authored kage.md');
      assert.strictEqual(fs.existsSync(path.join(cursorAgents, 'sannin.md')), false, 'Cursor uninstall must remove Konoha-owned sannin.md');

      // Seed Command Code (agents + user-authored rules/rtk.md and rules/konoha.md)
      const ccAgents = path.join(tmp, '.commandcode', 'agents');
      const ccRules = path.join(tmp, '.commandcode', 'rules');
      fs.mkdirSync(ccAgents, { recursive: true });
      fs.mkdirSync(ccRules, { recursive: true });
      fs.writeFileSync(path.join(ccAgents, 'kage.md'), userAgentContent, 'utf8');
      fs.writeFileSync(path.join(ccAgents, 'sannin.md'), konohaAgentContent, 'utf8');
      fs.writeFileSync(path.join(ccRules, 'rtk.md'), userRuleContent, 'utf8');
      fs.writeFileSync(path.join(ccRules, 'konoha.md'), userRuleContent, 'utf8');
      commandCode.removeCommandCodeConfig(true, { home: tmp, konohaHome });
      assert.ok(fs.existsSync(path.join(ccAgents, 'kage.md')), 'Command Code uninstall must preserve user-authored kage.md');
      assert.strictEqual(fs.existsSync(path.join(ccAgents, 'sannin.md')), false, 'Command Code uninstall must remove Konoha-owned sannin.md');
      assert.ok(fs.existsSync(path.join(ccRules, 'rtk.md')), 'Command Code uninstall must preserve user-authored rules/rtk.md');
      assert.ok(fs.existsSync(path.join(ccRules, 'konoha.md')), 'Command Code uninstall must preserve user-authored rules/konoha.md');
    } finally {
      cleanupDir(tmp);
    }
  });

  test('5. konoha doctor non-TTY / EOF hang guard in prompt.ts and doctor_services.ts', () => {
    const promptPath = path.join(ROOT, 'dist', 'bin', 'lib', 'prompt.js');

    // askQuestion must resolve '' on immediate stdin EOF instead of hanging
    const eofProbe = spawnSync(process.execPath, [
      '-e',
      `const { askQuestion } = require(${JSON.stringify(promptPath)}); askQuestion('').then((v) => { console.log(JSON.stringify({ v })); process.exit(0); });`
    ], {
      input: '',
      encoding: 'utf8',
      timeout: 5000,
      env: { ...process.env }
    });
    assert.strictEqual(eofProbe.status, 0, `askQuestion hung or failed on EOF: status=${eofProbe.status} signal=${eofProbe.signal} err=${eofProbe.stderr}`);
    assert.strictEqual(JSON.parse(eofProbe.stdout.trim()).v, '');

    // confirmPrompt must return defaultVal when KONOHA_NON_INTERACTIVE=1 or non-TTY stdout
    const nonInteractiveProbe = spawnSync(process.execPath, [
      '-e',
      `const { confirmPrompt } = require(${JSON.stringify(promptPath)}); Promise.all([confirmPrompt('A?', true), confirmPrompt('B?', false)]).then(([a, b]) => { console.log(JSON.stringify({ a, b })); process.exit(0); });`
    ], {
      input: '',
      encoding: 'utf8',
      timeout: 5000,
      env: { ...process.env, KONOHA_NON_INTERACTIVE: '1' }
    });
    assert.strictEqual(nonInteractiveProbe.status, 0, nonInteractiveProbe.stderr);
    assert.deepStrictEqual(JSON.parse(nonInteractiveProbe.stdout.trim()), { a: true, b: false });

    // doctor_services.ts non-TTY / KONOHA_NON_INTERACTIVE guard
    const doctorServicesSrc = fs.readFileSync(path.join(ROOT, 'bin', 'commands', 'doctor_services.ts'), 'utf8');
    assert.ok(doctorServicesSrc.includes("process.env.KONOHA_NON_INTERACTIVE === '1'"));
    assert.ok(doctorServicesSrc.includes('!process.stdin?.isTTY'));
    assert.ok(doctorServicesSrc.includes('!process.stdout?.isTTY'));
  });

  test('6. Command Code hooks discovery list, permissions idempotency, workflow_reminder in-place update, full cleanup, and isolated status', () => {
    const tmp = makeTmpDir('command-code');
    try {
      const konohaHome = path.join(tmp, '.konoha');
      const commandCode = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'command_code.js'));
      const ccHooks = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'command_code_hooks.js'));

      // Discovery tools blocked by Command Code blocker
      const blockerPath = path.join(tmp, 'cc-blocker.js');
      fs.writeFileSync(blockerPath, ccHooks.buildCommandCodeBlockerSource(), 'utf8');
      const transcript = path.join(tmp, 'cc-transcript.jsonl');
      fs.writeFileSync(transcript, JSON.stringify({ role: 'user', content: '/konoha inspect code' }) + '\n', 'utf8');
      for (const toolName of ['read_directory', 'grep', 'glob', 'ls', 'find', 'search']) {
        const res = runHook(blockerPath, {
          hook_event_name: 'PreToolUse',
          tool_name: toolName,
          transcript_path: transcript,
          tool_input: { path: tmp }
        }, { HOME: tmp, USERPROFILE: tmp });
        assert.strictEqual(res.status, 0, `${toolName} blocker failed: ${res.stderr}`);
        const out = JSON.parse(res.stdout.trim());
        assert.strictEqual(out.hookSpecificOutput?.permissionDecision, 'deny', `Command Code blocker must deny ${toolName}`);
      }

      // registerCommandCodePermissions idempotency
      const firstPerm = commandCode.registerCommandCodePermissions(true, { home: tmp, konohaHome });
      const secondPerm = commandCode.registerCommandCodePermissions(true, { home: tmp, konohaHome });
      assert.strictEqual(firstPerm, true, 'First registerCommandCodePermissions call must write');
      assert.strictEqual(secondPerm, false, 'Second registerCommandCodePermissions call must be idempotent (return false)');

      // registerCommandCodeWorkflowReminder updates stale path in-place via mergeJsonFile
      const reminderTarget = path.join(konohaHome, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js');
      fs.mkdirSync(path.dirname(reminderTarget), { recursive: true });
      fs.writeFileSync(reminderTarget, '// reminder\n', 'utf8');
      const settingsPath = path.join(tmp, '.commandcode', 'settings.json');
      const settingsObj = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      settingsObj.hooks = {
        SessionStart: [
          {
            hooks: [
              { type: 'command', command: 'node /stale/old/workflow_reminder.js' },
              { type: 'command', command: 'echo user-sibling-hook' }
            ]
          }
        ]
      };
      fs.writeFileSync(settingsPath, JSON.stringify(settingsObj, null, 2) + '\n', 'utf8');
      commandCode.registerCommandCodeWorkflowReminder(true, { home: tmp, konohaHome });
      const updatedSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const ssHooks = updatedSettings.hooks.SessionStart[0].hooks as Array<{ command: string }>;
      assert.ok(ssHooks.some((h) => h.command === `"${process.execPath}" "${reminderTarget}"`), 'workflow_reminder must update in-place');
      assert.ok(ssHooks.some((h) => h.command === 'echo user-sibling-hook'), 'Sibling user hook must survive update');

      // getCommandCodeStatus must NOT fall back to host COMMANDCODE_JSON when home is explicitly passed
      const emptyHome = path.join(tmp, 'empty-home');
      fs.mkdirSync(emptyHome, { recursive: true });
      const emptyStatus = commandCode.getCommandCodeStatus({ home: emptyHome, skipDetection: true });
      assert.strictEqual(emptyStatus.globalConfig, false);
      assert.strictEqual(emptyStatus.mcpKonoha, false, 'Isolated home without mcp.json must not inherit host COMMANDCODE_JSON');

      // removeCommandCodeConfig cleans Konoha-owned artifacts and preserves sibling user hooks
      const konohaRulePath = path.join(tmp, '.commandcode', 'rules', 'konoha.md');
      const rtkRulePath = path.join(tmp, '.commandcode', 'rules', 'rtk.md');
      const agentsMdPath = path.join(tmp, '.commandcode', 'AGENTS.md');
      fs.mkdirSync(path.dirname(konohaRulePath), { recursive: true });
      fs.writeFileSync(konohaRulePath, '<!-- KONOHA-CONTRACT-START -->\nKonoha contract\n<!-- KONOHA-CONTRACT-END -->\n', 'utf8');
      fs.writeFileSync(rtkRulePath, '# RTK Mandatory Rule\nUse rtk.\n', 'utf8');
      fs.writeFileSync(agentsMdPath, 'User intro\n\n<!-- KONOHA-START -->\nManaged block\n<!-- KONOHA-END -->\n', 'utf8');
      commandCode.removeCommandCodeConfig(true, { home: tmp, konohaHome });
      assert.strictEqual(fs.existsSync(konohaRulePath), false, 'Konoha-managed rules/konoha.md must be cleaned');
      assert.strictEqual(fs.existsSync(rtkRulePath), false, 'Konoha-managed rules/rtk.md must be cleaned');
      assert.strictEqual(fs.readFileSync(agentsMdPath, 'utf8').trim(), 'User intro', 'Managed block must be stripped from AGENTS.md while preserving user text');
      const cleanedSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      assert.strictEqual(cleanedSettings.hooks.SessionStart.length, 1, 'Sibling hook group must remain');
      assert.deepStrictEqual(cleanedSettings.hooks.SessionStart[0].hooks, [{ type: 'command', command: 'echo user-sibling-hook' }]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test('7. Claude Code adaptInstructionsForClaudeCode preserves prohibitions & @agent/slash refs; BashGuard is idempotent & preserves sibling hooks', () => {
    const tmp = makeTmpDir('claude-fixes');
    try {
      const konohaHome = path.join(tmp, '.konoha');
      const claudeAgentFiles = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'claude_agent_files.js'));
      const claudeHooks = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'claude_code_hooks.js'));

      const input = [
        'Delegate to @kage or invoke /sannin and check .anbu files.',
        'Do NOT use Cursor `Read`/`Grep`/`Glob` or shell `cat`.',
        'NEVER use built-in Grep/Glob/SemanticSearch.',
        'Call konoha.yamanaka, konoha.use_skills({ skills: ["anbu-skill"] }), bare use_skills, and coordinate tokubetsu-jonin.'
      ].join('\n');
      const adapted: string = claudeAgentFiles.adaptInstructionsForClaudeCode(input);
      assert.ok(adapted.includes('@kage'), '@kage must not be mangled');
      assert.ok(adapted.includes('/sannin'), '/sannin must not be mangled');
      assert.ok(adapted.includes('.anbu'), '.anbu must not be mangled');
      assert.ok(adapted.includes('Do NOT use Cursor `Read`/`Grep`/`Glob`'), 'Prohibition must not rewrite Grep/Glob to mcp__konoha__*');
      assert.ok(adapted.includes('NEVER use built-in Grep/Glob/SemanticSearch'), 'NEVER prohibition must preserve Grep/Glob');
      assert.ok(adapted.includes('mcp__konoha__yamanaka'), 'konoha.yamanaka must still map');
      assert.ok(adapted.includes('mcp__konoha__use_skills'), 'konoha.use_skills and use_skills must map to mcp__konoha__use_skills');
      assert.ok(!/(?<!mcp__konoha__)\buse_skills\b/.test(adapted), 'bare use_skills must not remain unprefixed');
      assert.ok(adapted.includes('mcp__konoha__tokubetsu_jonin'), 'Standalone tokubetsu-jonin must still map');

      // registerClaudeCodeBashGuard preserves sibling hook in same group & is idempotent
      const settingsPath = path.join(tmp, '.claude', 'settings.json');
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: '^Bash$',
              hooks: [
                { type: 'command', command: 'user-bash-audit.sh' },
                { type: 'command', command: 'node /old/path/konoha-bash-guard.js' }
              ]
            }
          ]
        }
      }, null, 2) + '\n', 'utf8');

      claudeHooks.registerClaudeCodeBashGuard(true, { home: tmp, konohaHome });
      const afterFirst = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const allCmds = (afterFirst.hooks.PreToolUse as Array<{ hooks: Array<{ command: string }> }>)
        .flatMap((g) => g.hooks.map((h) => h.command));
      assert.ok(allCmds.includes('user-bash-audit.sh'), 'Sibling user hook in same group must be preserved');
      assert.strictEqual(allCmds.filter((c) => c.includes('konoha-bash-guard')).length, 1, 'Exactly one fresh konoha-bash-guard must exist');

      // 2nd call must not rewrite settings.json
      const pastTime = new Date(Date.now() - 5000);
      fs.utimesSync(settingsPath, pastTime, pastTime);
      const mtimeBefore = fs.statSync(settingsPath).mtimeMs;
      claudeHooks.registerClaudeCodeBashGuard(true, { home: tmp, konohaHome });
      const mtimeAfter = fs.statSync(settingsPath).mtimeMs;
      assert.strictEqual(mtimeAfter, mtimeBefore, 'Second registerClaudeCodeBashGuard call must be idempotent (no file rewrite)');
    } finally {
      cleanupDir(tmp);
    }
  });

  test('8. Cursor rules YAML quoting, bootstrap idempotency/frontmatter/safety, manager grants/hooks/backups/env', () => {
    const tmp = makeTmpDir('cursor-fixes');
    try {
      const konohaHome = path.join(tmp, '.konoha');
      const cursorRules = require(path.join(ROOT, 'dist', 'src', 'cursor_rules.js'));
      const cursorMgr = require(path.join(ROOT, 'dist', 'src', 'cursor_manager.js'));

      // cursor_rules.ts: getRoleDescription + YAML quoted description
      const mdNoDesc: string = cursorRules.generateCursorSubagent({ name: 'anbu', instructions: 'Fix bugs' });
      assert.ok(!mdNoDesc.includes('description: undefined'), 'Must use getRoleDescription instead of undefined');
      assert.match(mdNoDesc, /^description: ".+"$/m, 'description must be double-quoted in YAML frontmatter');
      const mdWithQuotes: string = cursorRules.generateCursorSubagent({
        name: 'custom-ninja',
        description: 'Handles "quoted": YAML strings',
        instructions: 'Test'
      });
      assert.ok(mdWithQuotes.includes('description: "Handles \\"quoted\\": YAML strings.'), 'Quotes in description must be escaped');

      // cursor_bootstrap.js: standalone safety, idempotency, preserve valid aislop, frontmatter, non-Konoha rule guard
      const distSrc = path.join(konohaHome, 'dist', 'src');
      fs.mkdirSync(distSrc, { recursive: true });
      fs.writeFileSync(path.join(distSrc, 'server.js'), '// server\n', 'utf8');
      fs.writeFileSync(path.join(distSrc, 'file_tools_mcp.js'), '// mcp\n', 'utf8');
      fs.writeFileSync(path.join(distSrc, 'file_tools_launcher.js'), '// launcher\n', 'utf8');
      fs.writeFileSync(path.join(distSrc, 'agent_contract.js'), `
        module.exports = {
          CONTRACT_VERSION: '2.2.29',
          buildMainAgentContract: () => '<!-- KONOHA-CONTRACT-START -->\\n## Konoha runtime contract (2.2.29)\\n<!-- KONOHA-CONTRACT-END -->',
          buildManagedContract: (existing, fresh) => (existing || '') + fresh + '\\n'
        };
      `, 'utf8');

      const cursorMcpPath = path.join(tmp, '.cursor', 'mcp.json');
      fs.mkdirSync(path.dirname(cursorMcpPath), { recursive: true });
      fs.writeFileSync(cursorMcpPath, JSON.stringify({
        mcpServers: {
          aislop: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', '--prefer-offline', '-p', 'aislop@latest', 'aislop-mcp'],
            env: { AISLOP_CONFIG: '/custom/aislop.json' },
            autoApprove: ['aislop_scan'],
            auto_approve: true
          }
        }
      }, null, 2) + '\n', 'utf8');

      const bootPath = path.join(ROOT, 'dist', 'src', 'cursor_bootstrap.js');
      const boot1 = spawnSync(process.execPath, [bootPath], {
        input: '',
        encoding: 'utf8',
        env: { ...process.env, HOME: tmp, USERPROFILE: tmp, KONOHA_HOME: konohaHome }
      });
      assert.strictEqual(boot1.status, 0, boot1.stderr);
      const mcpAfterBoot1 = JSON.parse(fs.readFileSync(cursorMcpPath, 'utf8'));
      assert.deepStrictEqual(mcpAfterBoot1.mcpServers.aislop.env, { AISLOP_CONFIG: '/custom/aislop.json' }, 'cursor_bootstrap must preserve valid aislop env');
      assert.ok(mcpAfterBoot1.mcpServers.aislop.args.includes('--prefer-offline'), 'cursor_bootstrap must preserve valid aislop args');

      const konohaMdcPath = path.join(tmp, '.cursor', 'rules', 'konoha.mdc');
      assert.ok(fs.existsSync(konohaMdcPath), 'cursor_bootstrap must create konoha.mdc');
      const mdcContent = fs.readFileSync(konohaMdcPath, 'utf8');
      assert.ok(mdcContent.startsWith('---\n') && mdcContent.includes('alwaysApply: true'), 'Fresh konoha.mdc must have YAML frontmatter with alwaysApply: true');

      // 2nd bootstrap run must NOT rewrite mcp.json unconditionally
      const pastTime = new Date(Date.now() - 5000);
      fs.utimesSync(cursorMcpPath, pastTime, pastTime);
      const mcpMtimeBefore = fs.statSync(cursorMcpPath).mtimeMs;
      const boot2 = spawnSync(process.execPath, [bootPath], {
        input: '',
        encoding: 'utf8',
        env: { ...process.env, HOME: tmp, USERPROFILE: tmp, KONOHA_HOME: konohaHome }
      });
      assert.strictEqual(boot2.status, 0, boot2.stderr);
      assert.strictEqual(fs.statSync(cursorMcpPath).mtimeMs, mcpMtimeBefore, 'Second cursor_bootstrap run must be idempotent');

      // Guard non-Konoha rule files in cursor_bootstrap
      const customRule = '# User custom Cursor rule\nNever overwrite me.\n';
      fs.writeFileSync(konohaMdcPath, customRule, 'utf8');
      const boot3 = spawnSync(process.execPath, [bootPath], {
        input: '',
        encoding: 'utf8',
        env: { ...process.env, HOME: tmp, USERPROFILE: tmp, KONOHA_HOME: konohaHome }
      });
      assert.strictEqual(boot3.status, 0);
      assert.strictEqual(fs.readFileSync(konohaMdcPath, 'utf8'), customRule, 'cursor_bootstrap must not overwrite non-Konoha konoha.mdc');

      // cursor_manager: non-string guard in permissions.allow, stale hook update, legacy MCP prune, ownership opts, full uninstall cleanup
      const cliConfigPath = path.join(tmp, '.cursor', 'cli-config.json');
      fs.writeFileSync(cliConfigPath, JSON.stringify({
        permissions: { allow: [null, 42, { weird: true }, 'UserCustom(allow)', 'Shell(*)'] }
      }, null, 2), 'utf8');
      assert.strictEqual(cursorMgr.registerCursorCliPermissions(true, { home: tmp, konohaHome }), true);
      const cliAfter = JSON.parse(fs.readFileSync(cliConfigPath, 'utf8'));
      assert.ok(cliAfter.permissions.allow.includes('UserCustom(allow)'));
      assert.ok(!cliAfter.permissions.allow.includes('Shell(*)'));

      // registerCursorMcp prunes legacy MCP keys and writes ownership to isolated konohaHome
      fs.writeFileSync(cursorMcpPath, JSON.stringify({
        mcpServers: { 'skills-db': { command: 'old' }, 'konoha-files': { command: 'old' }, semble: { command: 'old' }, user_srv: { command: 'ok' } }
      }, null, 2), 'utf8');
      cursorMgr.registerCursorMcp('python3', path.join(distSrc, 'server.js'), true, { home: tmp, konohaHome });
      const mcpAfterReg = JSON.parse(fs.readFileSync(cursorMcpPath, 'utf8'));
      assert.strictEqual(mcpAfterReg.mcpServers['skills-db'], undefined);
      assert.strictEqual(mcpAfterReg.mcpServers['konoha-files'], undefined);
      assert.strictEqual(mcpAfterReg.mcpServers.semble, undefined);
      assert.ok(mcpAfterReg.mcpServers.user_srv);
      assert.ok(fs.existsSync(path.join(konohaHome, 'backups', 'ownership_manifest.json')), 'recordOwnership must write to isolated konohaHome');

      // registerCursorHooks derives bootstrapPath from konohaHome, updates stale commands, normalizes allowHooks
      const hooksPath = path.join(tmp, '.cursor', 'hooks.json');
      fs.writeFileSync(hooksPath, JSON.stringify({
        version: 1,
        hooks: { sessionStart: [{ command: 'node /stale/cursor_bootstrap.js' }] }
      }, null, 2), 'utf8');
      cursorMgr.registerCursorHooks({ home: tmp, konohaHome, allowHooks: true, silent: true });
      const hooksAfter = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
      assert.strictEqual(hooksAfter.hooks.sessionStart[0].command, `"${process.execPath}" "${path.join(konohaHome, 'dist', 'src', 'cursor_bootstrap.js')}"`);

      // removeCursorConfig backs up before mutating and cleans ALL Konoha/Aislop grants
      const backupDir = path.join(konohaHome, 'backups');
      if (fs.existsSync(backupDir)) rmSyncWithRetry(backupDir, { recursive: true, force: true });
      cursorMgr.removeCursorConfig(true, { home: tmp, konohaHome });
      assert.ok(fs.existsSync(backupDir), 'removeCursorConfig must create backups before mutating');
      const cliAfterUninstall = JSON.parse(fs.readFileSync(cliConfigPath, 'utf8'));
      assert.ok(!cliAfterUninstall.permissions.allow.some((g: unknown) => typeof g === 'string' && (g.includes('konoha') || g.includes('aislop'))), 'All Konoha/Aislop grants must be cleaned on Cursor uninstall');
      assert.ok(cliAfterUninstall.permissions.allow.includes('UserCustom(allow)'), 'User grants must be preserved on Cursor uninstall');
    } finally {
      cleanupDir(tmp);
    }
  });

  test('9. Shared MCP/RTK helpers: spawnCommandSync in common.ts and { home, konohaHome } forwarding into buildKonohaFilesMcpEntry', () => {
    const tmp = makeTmpDir('shared-helpers');
    try {
      const konohaHome = path.join(tmp, 'custom-konoha-home');
      const launcher = path.join(konohaHome, 'dist', 'src', 'file_tools_launcher.js');
      fs.mkdirSync(path.dirname(launcher), { recursive: true });
      fs.writeFileSync(launcher, '// isolated launcher\n', 'utf8');

      const common = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'common.js'));
      const servers = common.buildStdioMcpServers({ client: 'cursor', home: tmp, konohaHome });
      assert.ok(servers.konoha, 'buildStdioMcpServers must include konoha');
      assert.strictEqual(servers.konoha.args[0], launcher, 'buildStdioMcpServers must forward { home, konohaHome } to buildKonohaFilesMcpEntry');
      assert.ok(String(servers.konoha.env.PATH).includes(path.join(tmp, '.local', 'bin')), 'buildKonohaFilesMcpEntry PATH must use forwarded home');

      const commonSrc = fs.readFileSync(path.join(ROOT, 'src', 'mcp_clients', 'common.ts'), 'utf8');
      assert.ok(commonSrc.includes('platformUtils.spawnCommandSync(rtkCmd'), 'common.ts must use spawnCommandSync for Windows .cmd/.bat shims');
    } finally {
      cleanupDir(tmp);
    }
  });
});
