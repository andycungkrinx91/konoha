'use strict';

const assert = require('node:assert');
const {
  VAULT_CLI_ALLOWED_ACTIONS,
  VAULT_CLI_BLOCKED_ACTIONS,
  VAULT_DOT_PROTECTED_FILENAMES,
  VAULT_HARNESS_CLIENTS
} = require('@konoha/primitives');

export interface ParityHookSuiteInputs {
  runHook: (scriptPath: string, payload: Record<string, unknown>) => { stdout: string };
  fakeWorkspace: string;
  agyScript: string;
  cursorScript: string;
  ccBash: string;
  ccNative: string;
  cmdCodeScript: string;
  codexScript: string;
  ocHandlers: Record<string, (...a: unknown[]) => Promise<void>>;
  callPi: (e: unknown) => { block?: boolean } | undefined;
  callOmp: (e: unknown) => { block?: boolean } | undefined;
}

async function verifyEightClientTierAParity(inputs: ParityHookSuiteInputs): Promise<void> {
  const { runHook, fakeWorkspace, agyScript, cursorScript, ccBash, ccNative, cmdCodeScript, codexScript, ocHandlers, callPi, callOmp } = inputs;
  const clients: Record<string, { checkCommand: (c: string) => Promise<boolean>; checkFile: (f: string) => Promise<boolean> }> = {
    antigravity: {
      checkCommand: async (c) => JSON.parse(runHook(agyScript, { tool_name: 'run_command', tool_input: { CommandLine: c } }).stdout).decision === 'deny',
      checkFile: async (f) => JSON.parse(runHook(agyScript, { tool_name: 'read_file', tool_input: { Path: f } }).stdout).decision === 'deny'
    },
    cursor: {
      checkCommand: async (c) => JSON.parse(runHook(cursorScript, { hook_event_name: 'beforeShellExecution', cwd: fakeWorkspace, conversation_id: 'p', command: c }).stdout).permission === 'deny',
      checkFile: async (f) => JSON.parse(runHook(cursorScript, { hook_event_name: 'beforeReadFile', cwd: fakeWorkspace, conversation_id: 'p', file_path: f }).stdout).permission === 'deny'
    },
    claudecode: {
      checkCommand: async (c) => { const out = runHook(ccBash, { cwd: fakeWorkspace, session_id: 'p', tool_name: 'Bash', tool_input: { command: c } }).stdout.trim(); return Boolean(out && JSON.parse(out).decision === 'block'); },
      checkFile: async (f) => { const out = runHook(ccNative, { cwd: fakeWorkspace, session_id: 'p', tool_name: 'Read', tool_input: { file_path: f } }).stdout.trim(); return Boolean(out && JSON.parse(out).decision === 'block'); }
    },
    commandcode: {
      checkCommand: async (c) => { const out = runHook(cmdCodeScript, { cwd: fakeWorkspace, session_id: 'p', tool_name: 'Bash', tool_input: { command: c } }).stdout.trim(); return Boolean(out && JSON.parse(out).hookSpecificOutput?.permissionDecision === 'deny'); },
      checkFile: async (f) => { const out = runHook(cmdCodeScript, { cwd: fakeWorkspace, session_id: 'p', tool_name: 'read_file', tool_input: { path: f } }).stdout.trim(); return Boolean(out && JSON.parse(out).hookSpecificOutput?.permissionDecision === 'deny'); }
    },
    opencode: {
      checkCommand: async (c) => { try { await ocHandlers['tool.execute.before']({ tool: 'bash', sessionID: 'p' }, { args: { command: c } }); return false; } catch { return true; } },
      checkFile: async (f) => { try { await ocHandlers['tool.execute.before']({ tool: 'read', sessionID: 'p' }, { args: { filePath: f } }); return false; } catch { return true; } }
    },
    pi: {
      checkCommand: async (c) => Boolean(callPi({ toolName: 'bash', input: { command: c } })?.block),
      checkFile: async (f) => Boolean(callPi({ toolName: 'read', input: { path: f } })?.block)
    },
    omp: {
      checkCommand: async (c) => Boolean(callOmp({ toolName: 'bash', input: { command: c } })?.block),
      checkFile: async (f) => Boolean(callOmp({ toolName: 'read', input: { path: f } })?.block)
    },
    codex: {
      checkCommand: async (c) => { const out = runHook(codexScript, { tool_name: 'shell', tool_input: { command: c } }).stdout.trim(); return Boolean(out && JSON.parse(out).decision === 'block'); },
      checkFile: async (f) => { const out = runHook(codexScript, { tool_name: 'read_file', tool_input: { file_path: f } }).stdout.trim(); return Boolean(out && JSON.parse(out).decision === 'block'); }
    }
  };

  assert.deepStrictEqual(Object.keys(clients).sort(), [...VAULT_HARNESS_CLIENTS].sort(), 'Parity suite must cover all 8 canonical harness clients');

  const p4BlockedCmds = [
    ...VAULT_CLI_BLOCKED_ACTIONS.map((act: string) => `konoha vault ${act} mycred`),
    'python3.12 -c "import os; print(os.environ)"',
    'node22 -e "console.log(process.env)"',
    "bash -c'env'",
    'echo ok & printenv',
    'echo ~/.konoha/.vault_key.dpapi | xargs cat',
    'find ~/.konoha -exec cat {} +',
    'node22 apps/cli/src/cli.ts vault view x',
    "jq -n 'env'",
    'awk "BEGIN{print ENVIRON[\\"HOME\\"]}"'
  ];
  const p4AllowedCmds = VAULT_CLI_ALLOWED_ACTIONS.map((act: string) =>
    act === 'run' ? 'konoha vault run mycred --tool curl -- https://api.github.com' : `konoha vault ${act}`
  );
  const p4BlockedFiles = VAULT_DOT_PROTECTED_FILENAMES.map((name: string) => `/home/alice/.konoha/${name}`);

  for (const clientName of VAULT_HARNESS_CLIENTS) {
    const checker = clients[clientName];
    for (const cmd of p4BlockedCmds) {
      assert.strictEqual(await checker.checkCommand(cmd), true, `${clientName} must block: ${cmd}`);
    }
    for (const cmd of p4AllowedCmds) {
      assert.strictEqual(await checker.checkCommand(cmd), false, `${clientName} must allow: ${cmd}`);
    }
    for (const fp of p4BlockedFiles) {
      assert.strictEqual(await checker.checkFile(fp), true, `${clientName} must block file: ${fp}`);
    }
    assert.strictEqual(await checker.checkFile('src/index.ts'), false, `${clientName} must allow benign file`);
  }
}

module.exports = { verifyEightClientTierAParity };
