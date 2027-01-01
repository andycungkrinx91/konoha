'use strict';

require('./helpers/isolate_db.ts');
const assert: typeof import('node:assert') = require('node:assert');
const crypto: typeof import('node:crypto') = require('node:crypto');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const vm: typeof import('node:vm') = require('node:vm');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const {
  checkAlwaysOnSecretGuardrails,
  checkCommandGuardrails
} = require('@konoha/primitives');

const {
  CLIENT_REDACTION_CAPABILITIES,
  clearSessionLeakLatch,
  formatClientCapabilityWarning,
  getClientRedactionCapability,
  getSessionLeakLatch,
  runSanitizerSelfTest
} = require('@konoha/kernel');

const {
  assertNotSecretPath,
  assertWithinAllowed,
  isScopedSessionScratchReadPath
} = require('../packages/domain/dist/file_tools/common.js');

const claudeHooks = require('../dist/src/mcp_clients/claude_code_hooks.js');
const cursorHooks = require('../dist/src/cursor_hooks.js');
const ccHooks = require('../dist/src/mcp_clients/command_code_hooks.js');
const codexHooks = require('../dist/src/codex_hooks.js');
const openCodeTpl = require('../dist/src/opencode_plugin_template.js');
const piTpl = require('../dist/src/pi_blocker_template.js');
const ompTpl = require('../dist/src/omp_blocker_template.js');
const runtimeMcp = require('../dist/bin/lib/runtime_mcp.js') as { registerHooks: (silent?: boolean, allow?: boolean, opts?: Record<string, unknown>) => void };

function randAlphaNum(len: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function assertNoLeak(value: unknown, secrets: readonly string[], label: string): void {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  for (const s of secrets) {
    assert.ok(!raw.includes(s), `${label}: raw secret leaked into output!`);
  }
}

function runNodeHookScript(
  scriptPath: string,
  stdinText: string,
  envOverrides: Record<string, string>
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [scriptPath], {
    input: stdinText,
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides }
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function loadTranspiledTsExtension(sourceTs: string, filename: string): Record<string, unknown> {
  const compiled = ts.transpileModule(sourceTs, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  });
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const customRequire = (spec: string): unknown => {
    if (spec === '@earendil-works/pi-coding-agent' || spec === '@oh-my-pi/pi-coding-agent') {
      return { DefaultResourceLoader: undefined };
    }
    return require(spec);
  };
  const fn = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {\n${compiled.outputText}\n})`,
    { filename }
  );
  fn(mod.exports, customRequire, mod, filename, path.dirname(filename));
  return mod.exports;
}

async function runTests(): Promise<void> {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-issue105-p2-'));
  const benignOutput = JSON.stringify({
    ok: true,
    commit: '8705e330204eaa9cae7381681896141261af02a0',
    digest: 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    uuid: '550e8400-e29b-41d4-a716-446655440000',
    jq: `jq '.items[] | {name, id}' data.json`
  });

  try {
    // Capability Matrix, Self-Test & CLI `--capabilities`
    {
      const selfTest = runSanitizerSelfTest();
      assert.strictEqual(selfTest.ok, true, `Self-test failed: ${selfTest.reason}`);

      const expectedClients = ['antigravity', 'claude', 'cursor', 'commandcode', 'opencode', 'pi', 'omp', 'codex'];
      assert.deepStrictEqual(Object.keys(CLIENT_REDACTION_CAPABILITIES).sort(), expectedClients.sort());
      assert.strictEqual(CLIENT_REDACTION_CAPABILITIES.antigravity.mutationField, 'overwriteResult');
      assert.strictEqual(CLIENT_REDACTION_CAPABILITIES.claude.mutationField, 'hookSpecificOutput.updatedToolOutput');
      assert.strictEqual(CLIENT_REDACTION_CAPABILITIES.cursor.shellReplacement, false);
      assert.strictEqual(CLIENT_REDACTION_CAPABILITIES.cursor.mcpReplacement, true);
      assert.strictEqual(CLIENT_REDACTION_CAPABILITIES.commandcode.nativeReplacement, 'advisory_only');

      assert.ok(formatClientCapabilityWarning('cursor')?.includes('NOT natively replaceable'));
      assert.ok(formatClientCapabilityWarning('commandcode')?.includes('advisory-only'));
      assert.strictEqual(formatClientCapabilityWarning('claude', '2.1.0'), null);
      assert.ok(formatClientCapabilityWarning('claude', '1.9.0')?.includes('below minimum 2.0.0'));
      assert.strictEqual(formatClientCapabilityWarning('antigravity', '2.39.0'), null);
      assert.strictEqual(formatClientCapabilityWarning('antigravity', '1.5.21'), null);
      assert.ok(formatClientCapabilityWarning('antigravity', '1.4.0')?.includes('below minimum 1.5.21'));
      assert.ok(formatClientCapabilityWarning('antigravity', '2.30.0')?.includes('below minimum 2.38.0'));
      assert.strictEqual(getClientRedactionCapability('unknown-client').known, false);

      const cliBin = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
      const capCli = spawnSync(process.execPath, [cliBin, 'leak-check', '--capabilities', '--json'], {
        encoding: 'utf8',
        env: { ...process.env, KONOHA_NO_STAR_BANNER: '1' }
      });
      assert.strictEqual(capCli.status, 0, capCli.stderr);
      const capJson = JSON.parse(capCli.stdout) as { ok: boolean; selfTest: { ok: boolean }; clients: unknown[] };
      assert.strictEqual(capJson.ok, true);
      assert.strictEqual(capJson.selfTest.ok, true);
      assert.strictEqual(capJson.clients.length, 8);
      console.log('  ✓ 1. Capability matrix (8 harnesses), version floors, self-test, and CLI --capabilities');
    }

    // Harness 1: Claude Code PostToolUse + catch-all registration + fail-closed + latch
    {
      const claudeHome = path.join(tmpBase, 'claude-home');
      const latchDir = path.join(tmpBase, 'latch-claude');
      claudeHooks.registerClaudeCodeNativeBlocker({ home: claudeHome, silent: true });
      const settings = JSON.parse(fs.readFileSync(path.join(claudeHome, '.claude', 'settings.json'), 'utf8')) as {
        hooks: { PostToolUse: Array<{ matcher?: string }> };
      };
      assert.ok(settings.hooks.PostToolUse.some((g) => g.matcher === '.*'), 'Claude PostToolUse must register catch-all matcher .*');

      const blockerPath = path.join(claudeHome, '.local', 'bin', 'konoha-native-blocker.js');
      const sec = `sk-ant-${randAlphaNum(28)}`;
      const env = { KONOHA_LEAK_LATCH_DIR: latchDir, HOME: claudeHome, USERPROFILE: claudeHome };

      const benignRes = runNodeHookScript(blockerPath, JSON.stringify({
        hook_event_name: 'PostToolUse', tool_name: 'Bash', session_id: 'claude-s1', tool_response: benignOutput
      }), env);
      assert.strictEqual(benignRes.stdout.trim(), '', 'Benign Claude PostToolUse must not rewrite');

      const leakRes = runNodeHookScript(blockerPath, JSON.stringify({
        hook_event_name: 'PostToolUse', tool_name: 'Bash', session_id: 'claude-s1', tool_response: `token=${sec}`
      }), env);
      assertNoLeak(leakRes.stdout, [sec], 'Claude PostToolUse');
      const leakOut = JSON.parse(leakRes.stdout) as { hookSpecificOutput: { hookEventName: string; updatedToolOutput: string } };
      assert.strictEqual(leakOut.hookSpecificOutput.hookEventName, 'PostToolUse');
      assert.ok(JSON.parse(leakOut.hookSpecificOutput.updatedToolOutput).fail_closed === true);
      assert.ok(getSessionLeakLatch('claude-s1', { latchDir }));

      const nextPre = runNodeHookScript(blockerPath, JSON.stringify({
        hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 'claude-s1', tool_input: { command: 'rtk git status' }
      }), env);
      assert.strictEqual(JSON.parse(nextPre.stdout).decision, 'block');
      assert.ok(JSON.parse(nextPre.stdout).reason.includes('SESSION QUARANTINED'));

      clearSessionLeakLatch('claude-s1', { latchDir });
      const malformedRes = runNodeHookScript(blockerPath, '{"hook_event_name":"PostToolUse","tool_response":"broken', { ...env, CLAUDE_HOOK_EVENT: 'PostToolUse' });
      const malformedOut = JSON.parse(malformedRes.stdout) as { hookSpecificOutput: { updatedToolOutput: string } };
      assert.strictEqual(JSON.parse(malformedOut.hookSpecificOutput.updatedToolOutput).reason, 'malformed_hook_payload');
      console.log('  ✓ 2. Claude Code PostToolUse (catch-all, updatedToolOutput, latch, malformed fail-closed)');
    }

    // Harness 2: Antigravity PostToolUse overwriteResult + hooks.json registration
    {
      const agyHome = path.join(tmpBase, 'agy-home');
      const latchDir = path.join(tmpBase, 'latch-agy');
      runtimeMcp.registerHooks(true, true, { home: agyHome, konohaHome: path.join(agyHome, '.konoha') });
      const agyHooksCfg = JSON.parse(fs.readFileSync(path.join(agyHome, '.gemini', 'config', 'hooks.json'), 'utf8')) as {
        'konoha-tool-sanitize': { PostToolUse?: Array<{ matcher?: string }> };
      };
      assert.ok(agyHooksCfg['konoha-tool-sanitize'].PostToolUse?.some((g) => g.matcher === '.*'), 'Antigravity must register PostToolUse');

      const agyScript = path.resolve(__dirname, '..', 'dist', 'src', 'antigravity_tool_sanitize_hook.js');
      const sec = `sk-proj-${randAlphaNum(28)}`;
      const env = { KONOHA_LEAK_LATCH_DIR: latchDir, HOME: agyHome, USERPROFILE: agyHome };

      const benignRes = runNodeHookScript(agyScript, JSON.stringify({
        hook_event_name: 'PostToolUse', tool_name: 'run_command', session_id: 'agy-s1', toolResult: benignOutput
      }), env);
      assert.deepStrictEqual(JSON.parse(benignRes.stdout), {});

      const leakRes = runNodeHookScript(agyScript, JSON.stringify({
        hook_event_name: 'PostToolUse', tool_name: 'run_command', session_id: 'agy-s1', toolResult: `Authorization: Bearer ${sec}`
      }), env);
      assertNoLeak(leakRes.stdout, [sec], 'Antigravity PostToolUse');
      const parsedLeak = JSON.parse(leakRes.stdout) as { overwriteResult: string };
      assert.ok(parsedLeak.overwriteResult);
      assert.strictEqual(JSON.parse(parsedLeak.overwriteResult).fail_closed, true);

      const nextPre = runNodeHookScript(agyScript, JSON.stringify({
        hook_event_name: 'PreToolUse', session_id: 'agy-s1', toolCall: { name: 'run_command', args: { CommandLine: 'rtk git status' } }
      }), env);
      assert.strictEqual(JSON.parse(nextPre.stdout).decision, 'deny');

      const fcMalformed = runNodeHookScript(agyScript, '{"hook_event_name":"PostToolUse","toolResult":"broken', { ...env, ANTIGRAVITY_HOOK_EVENT: 'PostToolUse' });
      assert.ok(JSON.parse(fcMalformed.stdout).overwriteResult);
      const fcDisabled = runNodeHookScript(agyScript, JSON.stringify({
        hook_event_name: 'PostToolUse', tool_name: 'run_command', session_id: 'agy-s2', toolResult: `secret=${sec}`
      }), { ...env, KONOHA_RESULT_SANITIZER_DISABLED: '1' });
      assertNoLeak(fcDisabled.stdout, [sec], 'Antigravity disabled fail-closed');
      assert.strictEqual(JSON.parse(JSON.parse(fcDisabled.stdout).overwriteResult).reason, 'sanitizer_disabled');
      console.log('  ✓ 3. Antigravity PostToolUse (overwriteResult, registration, latch, malformed/disabled fail-closed)');
    }

    // Harness 3: Cursor fail-closed pre-execution shell refusal + pre-model wrapper + MCP postToolUse replacement
    {
      const curHome = path.join(tmpBase, 'cur-home');
      const latchDir = path.join(tmpBase, 'latch-cur');
      const curScript = cursorHooks.writeCursorEnforcementHookScript(curHome);
      const secMcp = `ghp_${randAlphaNum(32)}`;
      const secShell = `xoxb-${randAlphaNum(12)}-${randAlphaNum(14)}`;
      const env = { KONOHA_LEAK_LATCH_DIR: latchDir, HOME: curHome, USERPROFILE: curHome };

      // Pre-execution fail-closed refusal on sensitive shell commands (raw secret never reaches model)
      for (const sensitiveCmd of ['env', 'kubectl logs deploy/api', 'curl -s https://api.example.com/status', 'cat /var/log/app.log', 'psql postgres://db/app']) {
        const preBlock = runNodeHookScript(curScript, JSON.stringify({
          hook_event_name: 'beforeShellExecution', conversation_id: 'cur-pre-1', command: sensitiveCmd
        }), env);
        const parsedPre = JSON.parse(preBlock.stdout) as { permission: string; agent_message: string };
        assert.strictEqual(parsedPre.permission, 'deny', `Cursor must fail-closed deny sensitive shell before execution: ${sensitiveCmd}`);
        if (sensitiveCmd === 'env') {
          assert.ok(parsedPre.agent_message.includes('PRE-MODEL REDACTION REQUIRED') || parsedPre.agent_message.includes('VAULT / SECRET PERIMETER'));
        } else {
          assert.ok(parsedPre.agent_message.includes('PRE-MODEL REDACTION REQUIRED'), `Missing pre-model guidance for ${sensitiveCmd}`);
          assert.ok(parsedPre.agent_message.includes('konoha leak-check --wrap'), `Missing wrapper alternative for ${sensitiveCmd}`);
        }
      }
      // Harmless T-15 jq & wrapped commands are permitted by beforeShellExecution
      const benignPre = runNodeHookScript(curScript, JSON.stringify({
        hook_event_name: 'beforeShellExecution', conversation_id: 'cur-pre-1', command: "jq '.items[] | {name, id}' data.json"
      }), env);
      assert.strictEqual(JSON.parse(benignPre.stdout).permission, 'allow');
      const wrappedPre = runNodeHookScript(curScript, JSON.stringify({
        hook_event_name: 'beforeShellExecution', conversation_id: 'cur-pre-1', command: 'konoha leak-check --wrap -- kubectl logs deploy/api'
      }), env);
      assert.strictEqual(JSON.parse(wrappedPre.stdout).permission, 'allow');

      // Model-visible output of `konoha leak-check --wrap` contains ZERO raw secrets
      const fakeLeakyCmd = writeFakeCli(curHome, 'emit-secret-cur', {
        nodeScript: `process.stdout.write("stdout=" + process.env.SYNTH_CUR_SEC + "\\n"); process.stderr.write("stderr=" + process.env.SYNTH_CUR_SEC + "\\n");`
      });
      const cliJs = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
      const wrapLeak = spawnSync(process.execPath, [cliJs, 'leak-check', '--wrap', '--session', 'cur-wrap-s1', '--latch-dir', latchDir, '--', fakeLeakyCmd], {
        env: { ...process.env, ...env, SYNTH_CUR_SEC: secShell },
        encoding: 'utf8'
      });
      assert.strictEqual(wrapLeak.status, 2, 'Wrapped leaky command must fail closed with exit 2');
      assertNoLeak([wrapLeak.stdout, wrapLeak.stderr], [secShell], 'Cursor konoha leak-check --wrap model-visible output');
      const wrapNotice = JSON.parse(wrapLeak.stdout) as { fail_closed: boolean; quarantined: boolean; findings: unknown[] };
      assert.strictEqual(wrapNotice.fail_closed, true);
      assert.strictEqual(wrapNotice.quarantined, true);
      assert.ok(wrapNotice.findings.length >= 1);
      assert.ok(getSessionLeakLatch('cur-wrap-s1', { latchDir }), 'Wrapped leak must latch session');

      // Clean wrapped command passes through model-visible stdout intact
      const fakeCleanCmd = writeFakeCli(curHome, 'emit-clean-cur', { stdout: 'status=healthy commit=8705e330204eaa9cae7381681896141261af02a0' });
      const wrapClean = spawnSync(process.execPath, [cliJs, 'leak-check', '--wrap', '--session', 'cur-wrap-clean', '--latch-dir', latchDir, '--', fakeCleanCmd], {
        env: { ...process.env, ...env },
        encoding: 'utf8'
      });
      assert.strictEqual(wrapClean.status, 0);
      assert.ok(wrapClean.stdout.includes('status=healthy'));

      // MCP postToolUse natively replaces model-visible updated_mcp_tool_output (zero raw secret)
      const mcpLeak = runNodeHookScript(curScript, JSON.stringify({
        hook_event_name: 'postToolUse', tool_name: 'mcp__demo__fetch', conversation_id: 'cur-s1', tool_output: `tok=${secMcp}`
      }), env);
      assertNoLeak(mcpLeak.stdout, [secMcp], 'Cursor MCP postToolUse');
      const mcpOut = JSON.parse(mcpLeak.stdout) as { updated_mcp_tool_output: string };
      assert.ok(mcpOut.updated_mcp_tool_output);
      assertNoLeak(mcpOut.updated_mcp_tool_output, [secMcp], 'Cursor model-visible MCP output');

      // Defense-in-depth postToolUse quarantine on unexpected non-classified shell leak
      const shellLeak = runNodeHookScript(curScript, JSON.stringify({
        hook_event_name: 'postToolUse', tool_name: 'Shell', conversation_id: 'cur-s2', tool_output: `slack=${secShell}`
      }), env);
      assertNoLeak(shellLeak.stdout, [secShell], 'Cursor shell postToolUse');
      const nextShell = runNodeHookScript(curScript, JSON.stringify({
        hook_event_name: 'beforeShellExecution', conversation_id: 'cur-s2', command: 'rtk git status'
      }), env);
      assert.strictEqual(JSON.parse(nextShell.stdout).permission, 'deny');
      console.log('  ✓ 4. Cursor fail-closed pre-execution refusal, leak-check --wrap pre-model scrubbing, and MCP updated_mcp_tool_output');
    }

    // Harness 4: Command Code fail-closed PreToolUse refusal + pre-model wrapper + defense-in-depth PostToolUse quarantine
    {
      const ccDir = path.join(tmpBase, 'cc-home');
      const latchDir = path.join(tmpBase, 'latch-cc');
      fs.mkdirSync(ccDir, { recursive: true });
      const ccScript = path.join(ccDir, 'konoha-native-blocker-cc.js');
      fs.writeFileSync(ccScript, ccHooks.buildCommandCodeBlockerSource(), 'utf8');
      const sec = `npm_${randAlphaNum(30)}`;
      const env = { KONOHA_LEAK_LATCH_DIR: latchDir, HOME: ccDir, USERPROFILE: ccDir };

      // PreToolUse fail-closed refusal BEFORE execution for sensitive shell sources
      for (const sensitiveCmd of ['printenv', 'docker logs api-prod', 'aws secretsmanager get-secret-value --secret-id x', 'grep token /var/log/api.log', 'redis-cli GET session']) {
        const preDeny = runNodeHookScript(ccScript, JSON.stringify({
          hook_event_name: 'PreToolUse', tool_name: 'shell_command', session_id: 'cc-pre-1', tool_input: { command: sensitiveCmd }
        }), env);
        const parsedPre = JSON.parse(preDeny.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
        assert.strictEqual(parsedPre.hookSpecificOutput.permissionDecision, 'deny', `Command Code must fail-closed deny before execution: ${sensitiveCmd}`);
        if (sensitiveCmd === 'printenv') {
          assert.ok(parsedPre.hookSpecificOutput.permissionDecisionReason.includes('PRE-MODEL REDACTION REQUIRED') || parsedPre.hookSpecificOutput.permissionDecisionReason.includes('VAULT / SECRET PERIMETER'));
        } else {
          assert.ok(parsedPre.hookSpecificOutput.permissionDecisionReason.includes('PRE-MODEL REDACTION REQUIRED'));
          assert.ok(parsedPre.hookSpecificOutput.permissionDecisionReason.includes('konoha leak-check --wrap'));
        }
      }
      // Wrapped command & T-15 benign jq pass PreToolUse
      const ccWrappedPre = runNodeHookScript(ccScript, JSON.stringify({
        hook_event_name: 'PreToolUse', tool_name: 'shell_command', session_id: 'cc-pre-1', tool_input: { command: 'konoha leak-check --wrap -- docker logs api-prod' }
      }), env);
      assert.strictEqual(ccWrappedPre.stdout.trim(), '', 'Command Code PreToolUse must allow pre-sanitized konoha leak-check --wrap');

      // Model-visible output via `konoha leak-check --wrap` contains ZERO raw secrets
      const fakeCcCmd = writeFakeCli(ccDir, 'emit-secret-cc', {
        nodeScript: `process.stdout.write("NPM_TOKEN=" + process.env.SYNTH_CC_SEC + "\\n");`
      });
      const cliJs = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
      const ccWrapRes = spawnSync(process.execPath, [cliJs, 'leak-check', '--wrap', '--session', 'cc-wrap-s1', '--latch-dir', latchDir, '--', fakeCcCmd], {
        env: { ...process.env, ...env, SYNTH_CC_SEC: sec },
        encoding: 'utf8'
      });
      assert.strictEqual(ccWrapRes.status, 2);
      assertNoLeak([ccWrapRes.stdout, ccWrapRes.stderr], [sec], 'Command Code konoha leak-check --wrap model-visible output');
      assert.ok(getSessionLeakLatch('cc-wrap-s1', { latchDir }));

      // Defense-in-depth PostToolUse advisory + quarantine
      const leakRes = runNodeHookScript(ccScript, JSON.stringify({
        hook_event_name: 'PostToolUse', tool_name: 'shell_command', session_id: 'cc-s1', tool_response: `NPM_TOKEN=${sec}`
      }), env);
      assertNoLeak(leakRes.stdout, [sec], 'Command Code PostToolUse');
      const nextPre = runNodeHookScript(ccScript, JSON.stringify({
        hook_event_name: 'PreToolUse', tool_name: 'shell_command', session_id: 'cc-s1', tool_input: { command: 'rtk git status' }
      }), env);
      assert.strictEqual(JSON.parse(nextPre.stdout).hookSpecificOutput.permissionDecision, 'deny');
      console.log('  ✓ 5. Command Code fail-closed PreToolUse refusal, leak-check --wrap pre-model scrubbing, and defense-in-depth quarantine');
    }

    // Harness 5, 6, 7: OpenCode, Pi, and OMP extension templates (in-process transpiled execution)
    {
      const prevLatchDir = process.env.KONOHA_LEAK_LATCH_DIR;
      const extLatchDir = path.join(tmpBase, 'latch-ext');
      process.env.KONOHA_LEAK_LATCH_DIR = extLatchDir;
      try {
        // OpenCode
        const ocMod = loadTranspiledTsExtension(openCodeTpl.buildOpenCodePluginSource(), 'opencode_konoha.ts') as {
          KonohaOpenCodePlugin: {
            server: (i: { directory: string }) => Promise<{
              'tool.execute.before': (i: { tool: string; sessionID: string }, o: { args: Record<string, unknown> }) => Promise<void>;
              'tool.execute.after': (i: { tool: string; sessionID: string; result?: unknown }, o: { output?: unknown; result?: unknown; metadata?: Record<string, unknown> }) => Promise<void>;
            }>;
          };
        };
        const ocHooks = await ocMod.KonohaOpenCodePlugin.server({ directory: tmpBase });
        const ocSec = `glpat-${randAlphaNum(24)}`;
        const ocBenign = { output: benignOutput };
        await ocHooks['tool.execute.after']({ tool: 'bash', sessionID: 'oc-s1' }, ocBenign);
        assert.strictEqual(ocBenign.output, benignOutput);

        const ocInput: { tool: string; sessionID: string; result?: unknown } = { tool: 'bash', sessionID: 'oc-s1', result: `tok=${ocSec}` };
        const ocOutput: { output?: unknown; result?: unknown; metadata?: Record<string, unknown> } = { output: `tok=${ocSec}`, result: `tok=${ocSec}` };
        await ocHooks['tool.execute.after'](ocInput, ocOutput);
        assertNoLeak([ocInput.result, ocOutput.output, ocOutput.result], [ocSec], 'OpenCode tool.execute.after');
        assert.strictEqual(ocOutput.metadata?.fail_closed, true);
        await assert.rejects(
          () => ocHooks['tool.execute.before']({ tool: 'bash', sessionID: 'oc-s1' }, { args: { command: 'rtk git status' } }),
          /SESSION QUARANTINED/
        );

        // Pi
        const piMod = loadTranspiledTsExtension(piTpl.buildPiBlockerExtensionSource(), 'pi_konoha.ts') as {
          default: (api: { registerCommand: () => void; on: (ev: string, fn: (e: Record<string, unknown>) => unknown) => void }) => void;
        };
        const piHandlers = new Map<string, (e: Record<string, unknown>) => unknown>();
        piMod.default({ registerCommand: () => {}, on: (ev, fn) => { piHandlers.set(ev, fn); } });
        const piSec = `hf_${randAlphaNum(30)}`;
        assert.strictEqual(piHandlers.get('tool_result')!({ toolName: 'bash', sessionId: 'pi-s1', content: [{ type: 'text', text: benignOutput }] }), undefined);
        const piRedacted = piHandlers.get('tool_result')!({
          toolName: 'bash', sessionId: 'pi-s1', content: [{ type: 'text', text: `key=${piSec}` }], details: { raw: piSec }
        }) as { content: Array<{ text: string }>; details: { redacted: boolean; findings: unknown[] }; isError: boolean };
        assertNoLeak(piRedacted, [piSec], 'Pi tool_result');
        assert.strictEqual(piRedacted.details.redacted, true);
        assert.strictEqual(piRedacted.isError, false);
        const piBlocked = piHandlers.get('tool_call')!({ toolName: 'bash', sessionId: 'pi-s1', input: { command: 'rtk git status' } }) as { block: boolean };
        assert.strictEqual(piBlocked.block, true);

        // OMP
        const ompMod = loadTranspiledTsExtension(ompTpl.buildOmpBlockerExtensionSource(), 'omp_konoha.ts') as {
          default: (api: { registerCommand: () => void; on: (ev: string, fn: (e: Record<string, unknown>) => unknown) => void }) => void;
        };
        const ompHandlers = new Map<string, (e: Record<string, unknown>) => unknown>();
        ompMod.default({ registerCommand: () => {}, on: (ev, fn) => { ompHandlers.set(ev, fn); } });
        const ompSec = `lin_api_${randAlphaNum(28)}`;
        assert.strictEqual(ompHandlers.get('tool_result')!({ toolName: 'bash', sessionId: 'omp-s1', content: [{ type: 'text', text: benignOutput }] }), undefined);
        const ompRedacted = ompHandlers.get('tool_result')!({
          toolName: 'bash', sessionId: 'omp-s1', content: [{ type: 'text', text: `linear=${ompSec}` }], details: { name: 'API_SECRET', value: ompSec }
        }) as { content: Array<{ text: string }>; details: { redacted: boolean; findings: unknown[] } };
        assertNoLeak(ompRedacted, [ompSec], 'OMP tool_result');
        assert.strictEqual(ompRedacted.details.redacted, true);
        const ompBlocked = ompHandlers.get('tool_call')!({ toolName: 'bash', sessionId: 'omp-s1', input: { command: 'rtk git status' } }) as { block: boolean };
        assert.strictEqual(ompBlocked.block, true);
      } finally {
        if (prevLatchDir === undefined) delete process.env.KONOHA_LEAK_LATCH_DIR;
        else process.env.KONOHA_LEAK_LATCH_DIR = prevLatchDir;
      }
      console.log('  ✓ 6. OpenCode, Pi, and OMP tool_result / tool.execute.after scrubbing + quarantine');
    }

    // Harness 8: Codex PreToolUse + PostToolUse registration & stop feedback replacement
    {
      const codexHome = path.join(tmpBase, 'codex-home');
      const latchDir = path.join(tmpBase, 'latch-codex');
      const deployed = codexHooks.deployCodexHooks(true, { home: codexHome });
      assert.strictEqual(deployed.ok, true);
      const hooksJson = JSON.parse(fs.readFileSync(path.join(codexHome, '.codex', 'hooks.json'), 'utf8')) as {
        hooks: { PreToolUse: unknown[]; PostToolUse: unknown[] };
      };
      assert.ok(Array.isArray(hooksJson.hooks.PreToolUse) && hooksJson.hooks.PreToolUse.length >= 1);
      assert.ok(Array.isArray(hooksJson.hooks.PostToolUse) && hooksJson.hooks.PostToolUse.length >= 1);

      const codexScript = path.join(codexHome, '.codex', 'hooks', 'konoha-vault-guard.js');
      const sec = `sk_live_${randAlphaNum(28)}`;
      const env = { KONOHA_LEAK_LATCH_DIR: latchDir, HOME: codexHome, USERPROFILE: codexHome };

      const benignRes = runNodeHookScript(codexScript, JSON.stringify({
        hook_event_name: 'PostToolUse', tool_name: 'shell', session_id: 'cdx-s1', tool_response: benignOutput
      }), env);
      assert.strictEqual(benignRes.stdout.trim(), '');

      const leakRes = runNodeHookScript(codexScript, JSON.stringify({
        hook_event_name: 'PostToolUse', tool_name: 'shell', session_id: 'cdx-s1', tool_response: `stripe=${sec}`
      }), env);
      assertNoLeak(leakRes.stdout, [sec], 'Codex PostToolUse');
      const cdxOut = JSON.parse(leakRes.stdout) as { continue: boolean; stopReason: string; systemMessage: string };
      assert.strictEqual(cdxOut.continue, false);
      assert.ok(JSON.parse(cdxOut.stopReason).fail_closed === true);

      const nextPre = runNodeHookScript(codexScript, JSON.stringify({
        hook_event_name: 'PreToolUse', tool_name: 'shell', session_id: 'cdx-s1', tool_input: { command: 'rtk git status' }
      }), env);
      assert.strictEqual(JSON.parse(nextPre.stdout).decision, 'block');

      const malformedRes = runNodeHookScript(codexScript, '{"hook_event_name":"PostToolUse","tool_response":"bad', { ...env, CODEX_HOOK_EVENT: 'PostToolUse' });
      assert.strictEqual(JSON.parse(malformedRes.stdout).continue, false);
      console.log('  ✓ 7. Codex PostToolUse registration, { continue: false, stopReason, systemMessage }, latch & fail-closed');
    }

    // P2: Stop Hook False-Positive Fixes (HITL status.json, active child dispatch, child worker, resumed task)
    {
      const stopHome = path.join(tmpBase, 'stop-home');
      const projDir = path.join(tmpBase, 'stop-proj');
      const taskDir = path.join(stopHome, '.konoha', 'tmp', 'claudecode', 'projhash', 'stop-s1', 'scratch', 'tasks', 'task_1');
      fs.mkdirSync(projDir, { recursive: true });
      fs.mkdirSync(taskDir, { recursive: true });
      fs.mkdirSync(path.join(stopHome, '.konoha', 'runtime'), { recursive: true });

      claudeHooks.registerClaudeCodeNativeBlocker({ home: stopHome, silent: true });
      const stopScript = path.join(stopHome, '.local', 'bin', 'konoha-stop-gate.js');
      const sessionsFile = path.join(stopHome, '.konoha', 'runtime', 'active_sessions.json');
      const env = { HOME: stopHome, USERPROFILE: stopHome, KONOHA_HOME: path.join(stopHome, '.konoha') };

      // Disk status.json awaiting_human must NOT block even if active_sessions.json lags
      fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify({ status: 'awaiting_human', phase: 'plan', awaiting_human: true }), 'utf8');
      fs.writeFileSync(sessionsFile, JSON.stringify({
        sessions: {
          k1: { key: 'k1', client: 'claudecode', project_path: projDir, session_id: 'stop-s1', task_dir: taskDir, phase: 'execute', spawn_pending: true, awaiting_human: false, completed: false, updated_at: Date.now() }
        }
      }), 'utf8');
      const hitlStop = runNodeHookScript(stopScript, JSON.stringify({ cwd: projDir, session_id: 'stop-s1' }), env);
      assert.strictEqual(hitlStop.stdout.trim(), '', 'Stop hook must NOT block when disk status.json is awaiting_human');

      // Active in-flight child dispatch must NOT block stop
      fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify({ status: 'in_progress', phase: 'execute' }), 'utf8');
      fs.writeFileSync(sessionsFile, JSON.stringify({
        sessions: {
          k1: { key: 'k1', client: 'claudecode', project_path: projDir, session_id: 'stop-s1', task_dir: taskDir, phase: 'execute', spawn_pending: true, awaiting_human: false, completed: false, active_child_dispatches: 1, last_child_started_at: Date.now(), updated_at: Date.now() }
        }
      }), 'utf8');
      const inFlightStop = runNodeHookScript(stopScript, JSON.stringify({ cwd: projDir, session_id: 'stop-s1' }), env);
      assert.strictEqual(inFlightStop.stdout.trim(), '', 'Stop hook must NOT block while child subagent dispatch is active');

      // Child worker env must NOT block stop
      fs.writeFileSync(sessionsFile, JSON.stringify({
        sessions: {
          k1: { key: 'k1', client: 'claudecode', project_path: projDir, session_id: 'stop-s1', task_dir: taskDir, phase: 'execute', spawn_pending: true, awaiting_human: false, completed: false, active_child_dispatches: 0, updated_at: Date.now() }
        }
      }), 'utf8');
      const childWorkerStop = runNodeHookScript(stopScript, JSON.stringify({ cwd: projDir, session_id: 'stop-s1' }), { ...env, KONOHA_IS_CHILD_WORKER: '1' });
      assert.strictEqual(childWorkerStop.stdout.trim(), '', 'Stop hook must NOT block inside KONOHA_IS_CHILD_WORKER=1');

      // Genuine incomplete spawn_pending with 0 active dispatches STILL blocks
      const genuineBlock = runNodeHookScript(stopScript, JSON.stringify({ cwd: projDir, session_id: 'stop-s1' }), env);
      assert.strictEqual(JSON.parse(genuineBlock.stdout).decision, 'block', 'Genuine incomplete spawn_pending must still block');
      console.log('  ✓ 8. Stop hook false positives fixed while preserving genuine workflow completion guard');
    }

    // P2: Scoped Active Session Scratch Policy + Tier A Secret Denials + Safe Alternative Diagnostics
    {
      const scratchRoot = path.join(tmpBase, '.konoha', 'tmp', 'antigravity', 'proj123', 'sess_active_1', 'scratch');
      const taskScratchFile = path.join(scratchRoot, 'tasks', 'task_abc', 'findings.md');
      const secretInScratch = path.join(scratchRoot, '.env.local');
      const pemInScratch = path.join(scratchRoot, 'prod.pem');
      const latchKeyPath = path.join(tmpBase, '.konoha', 'tmp', 'leak_latches', '.fingerprint_key');
      fs.mkdirSync(path.dirname(taskScratchFile), { recursive: true });
      fs.writeFileSync(taskScratchFile, '# benign findings\n', 'utf8');
      fs.writeFileSync(secretInScratch, 'SECRET=1\n', 'utf8');
      fs.writeFileSync(pemInScratch, 'PEM\n', 'utf8');

      assert.strictEqual(isScopedSessionScratchReadPath(taskScratchFile, { sessionId: 'sess_active_1' }), true);
      assert.strictEqual(isScopedSessionScratchReadPath(taskScratchFile, { sessionId: 'sess_other_2' }), false, 'Cross-session scratch must be denied');
      assert.strictEqual(isScopedSessionScratchReadPath(secretInScratch, { sessionId: 'sess_active_1' }), false, 'Tier A .env inside scratch must be denied');
      assert.strictEqual(isScopedSessionScratchReadPath(pemInScratch, { sessionId: 'sess_active_1' }), false, 'Tier A .pem inside scratch must be denied');
      assert.strictEqual(isScopedSessionScratchReadPath(latchKeyPath), false, 'Latch HMAC key must be denied');
      assert.doesNotThrow(() => assertWithinAllowed(taskScratchFile, tmpBase));
      assert.throws(() => assertWithinAllowed(secretInScratch, tmpBase), /Safe alternative:/);
      assert.throws(() => assertNotSecretPath(latchKeyPath), /Safe alternative:/);

      // Guard denial messages carry BOTH reason AND permitted safe alternative
      const secretCmdDenial = checkAlwaysOnSecretGuardrails('cat .env');
      assert.ok(secretCmdDenial && secretCmdDenial.reason.includes('VAULT / SECRET PERIMETER BLOCKED') && secretCmdDenial.reason.includes('Safe alternative:'));
      const interpDenial = checkCommandGuardrails('node -e "console.log(1)"');
      assert.ok(interpDenial && interpDenial.reason.includes('INLINE INTERPRETER EVASION BLOCKED') && interpDenial.reason.includes('Safe alternative:'));
      const readDenial = checkCommandGuardrails('cat src/index.ts');
      assert.ok(readDenial && readDenial.reason.includes('KONOHA RULE VIOLATION') && readDenial.reason.includes('Safe alternative:'));
      console.log('  ✓ 9. Scoped scratch read policy, Tier A secret denials, and safe-alternative guard diagnostics');
    }

    console.log('\nALL ISSUE #105 PHASE 2 CROSS-CLIENT HOOK & GUARD HARDENING TESTS PASSED');
  } finally {
    rmSyncWithRetry(tmpBase, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
