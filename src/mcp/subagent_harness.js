'use strict';

/**
 * src/mcp/subagent_harness.js — headless harness discovery and invocation.
 *
 * Answers one question for the spawner: given a client and a prompt, what command
 * launches a real child process? Kept separate from the process lifecycle so the
 * spawner stays inside the line cap and so harness support can be tested without
 * spawning anything.
 */

const fs = require('fs');
const path = require('path');
const { isReadOnlyAgent } = require('../agent_file_safety');
const { resolveSpawnDescriptor, buildUnsupportedSpawnPayload } = require('./lazy_subagent');

const HARNESS_PATH_ORDER = Object.freeze([
  ['omp', 'omp'],
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['cursor', 'cursor-agent'],
  ['opencode', 'opencode'],
  ['commandcode', 'command-code'],
  ['antigravity', 'agy'],
  ['pi', 'pi']
]);

function findExecutableOnPath(bin) {
  const isWindows = process.platform === 'win32';
  const exts = isWindows
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) continue;
        // POSIX has no PATHEXT: a same-named non-executable file is not the
        // binary, and selecting it would turn a resolvable harness into EACCES.
        if (!isWindows && (stat.mode & 0o111) === 0) continue;
        return candidate;
      } catch (_) { /* not in this directory */ }
    }
  }
  return null;
}

function resolveInstalledHarnessClient() {
  for (const [client, bin] of HARNESS_PATH_ORDER) {
    if (findExecutableOnPath(bin)) return client;
  }
  return null;
}

/** Harness client key → headless binary that can run a prompt non-interactively. */
const HARNESS_BINARIES = Object.freeze({
  claude: 'claude',
  cursor: 'cursor-agent',
  codex: 'codex',
  opencode: 'opencode',
  commandcode: 'command-code',
  omp: 'omp',
  antigravity: 'agy',
  pi: 'pi'
});

function canonicalClientKey(client) {
  const key = String(client || '').toLowerCase();
  return key === 'claudecode' ? 'claude' : key;
}

/**
 * Windows installs npm/pnpm CLIs as `.cmd` shims, and Node refuses to spawn a
 * `.cmd`/`.bat` without a shell (EINVAL since the CVE-2024-27980 fix). cmd.exe
 * also treats a newline as a command separator, so a multi-line prompt cannot
 * ride the command line at all: newlines become spaces on this route only.
 *
 * `ponytail:` newline flattening is lossless for prose and cosmetic for code
 * blocks; `%NAME%` still expands because cmd does that even inside quotes.
 * Upgrade by writing the prompt to a file once a harness is known to read one.
 */
function _windowsShimSpec(binPath, args) {
  const quote = (value) => `"${String(value).replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;
  const line = [binPath, ...args].map(quote).join(' ');
  return {
    // The extra outer pair is what `/s` strips, leaving the inner quoting intact.
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true
  };
}

function _platformHarnessSpec(spec) {
  const command = path.isAbsolute(spec.command)
    ? spec.command
    : (findExecutableOnPath(spec.command) || spec.command);
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) {
    return { ...spec, command };
  }
  return _windowsShimSpec(command, spec.args);
}

function harnessInvocation(client, { agent, prompt, fullPrompt, harnessBin, readOnly }) {
  const canonicalClient = canonicalClientKey(client);
  const bin = harnessBin || HARNESS_BINARIES[canonicalClient];

  if (!bin) return null;
  const message = fullPrompt || prompt || '';

  switch (canonicalClient) {
    case 'claude': {
      const args = ['-p', message, '--output-format', 'json'];
      if (readOnly) {
        args.push('--disallowedTools', 'Write,Edit,Bash,NotebookEdit,Agent');
      }
      return { command: bin, args };
    }
    case 'codex':
      return {
        command: bin,
        args: ['exec', '--json', ...(readOnly ? ['-s', 'read-only'] : []), message]
      };
    case 'opencode':
      return { command: bin, args: ['run', '--format', 'json', '--agent', agent, message] };
    case 'omp':
      // OMP has no `--agent` flag (oclif rejects it outright, exit 2), so the
      // specialist identity travels as appended system-prompt text.
      return {
        command: bin,
        args: ['-p', '--append-system-prompt', `You are the Konoha @${agent} subagent.`, message]
      };
    case 'cursor':
    case 'commandcode':
    case 'antigravity':
    case 'pi':
      return { command: bin, args: ['-p', message] };
    default:
      return null;
  }
}

function buildHarnessCommand(client, options = {}) {
  const spec = harnessInvocation(client, options);
  return spec ? _platformHarnessSpec(spec) : null;
}

function buildChildEnv(agent, projectPath, cwd, client) {
  const readOnly = isReadOnlyAgent(agent);
  const env = { ...process.env };
  env.KONOHA_IS_CHILD_WORKER = '1';
  env.KONOHA_CHILD_AGENT = agent;
  env.KONOHA_CHILD_CLIENT = client || 'cli';
  env.KONOHA_READONLY = readOnly ? '1' : '0';
  if (projectPath) {
    env.KONOHA_WORKSPACE = projectPath;
    env.WORKSPACE_ROOT = projectPath;
  }
  if (cwd) {
    env.KONOHA_WORKTREE = cwd;
  }
  return env;
}

function validateSpawnCapability(client, options = {}) {
  const key = String(client || 'cli').toLowerCase().trim();
  const wantsChildProcess = Boolean(options.execute || options.harnessBin);
  if (key === 'cli' && !wantsChildProcess) {
    return { ok: true, client: 'cli', descriptor: { supported: true, client: 'cli', tool: null, generic: true } };
  }
  // `cli`/`universal` mean "no harness was identified"; for a real child process
  // that has to become the installed one, or nothing can be launched at all.
  const effectiveKey = (key === 'cli' || key === 'universal') && wantsChildProcess
    ? (resolveInstalledHarnessClient() || key)
    : canonicalClientKey(key);
  if (wantsChildProcess) {
    // A real child process needs the harness *binary*, not the harness's
    // in-session subagent tool: `pi -p` runs a prompt fine without the
    // pi-subagents extension, so requiring native tool support here refused a
    // spawn the machine could actually perform.
    const bin = options.harnessBin || HARNESS_BINARIES[effectiveKey];
    if (!bin) {
      return {
        ok: false,
        client: effectiveKey,
        payload: buildUnsupportedSpawnPayload(effectiveKey, `No headless harness invocation configured for "${effectiveKey}".`)
      };
    }
    return {
      ok: true,
      client: effectiveKey,
      descriptor: { supported: true, client: effectiveKey, tool: null, generic: true, headlessBin: bin }
    };
  }
  const descriptor = resolveSpawnDescriptor(effectiveKey, options);
  if (!descriptor.supported) {
    return {
      ok: false,
      client: effectiveKey,
      payload: buildUnsupportedSpawnPayload(effectiveKey, descriptor.error)
    };
  }
  return { ok: true, client: descriptor.client, descriptor };
}


module.exports = {
  HARNESS_PATH_ORDER,
  HARNESS_BINARIES,
  findExecutableOnPath,
  resolveInstalledHarnessClient,
  canonicalClientKey,
  buildHarnessCommand,
  buildRawHarnessInvocation: harnessInvocation,
  buildChildEnv,
  validateSpawnCapability
};
