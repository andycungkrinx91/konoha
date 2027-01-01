#!/usr/bin/env node
'use strict';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as KernelApi from '@konoha/kernel';
import { runSplashScreen } from './splash.js';
import { loadOptionalHostBinModule, requireHostBinModule, resolveCliHostRepoRoot } from './host_loader.js';

// Note: Node >= 24 guard stays BEFORE loading @konoha/kernel (node:sqlite) so
// older runtimes see a clear upgrade diagnostic instead of an unknown builtin error.
if (process.env.FORCE_COLOR && process.env.NO_COLOR) {
  delete process.env.NO_COLOR;
}

const REQUIRED_NODE_MAJOR = 24;
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (!Number.isFinite(nodeMajor) || nodeMajor < REQUIRED_NODE_MAJOR) {
  process.stderr.write(
    `Konoha requires Node.js >= ${REQUIRED_NODE_MAJOR}.0.0 (found ${process.versions.node}).\n` +
    `Install Node ${REQUIRED_NODE_MAJOR}: https://nodejs.org/\n`
  );
  process.exit(1);
}

function loadKernel(): typeof KernelApi {
  return require('@konoha/kernel') as typeof KernelApi;
}

function safeSwallow(err: unknown, context: string): void {
  try {
    loadKernel().swallow(err, context);
  } catch (fallbackErr) {
    if (process.env.KONOHA_DEBUG_ERRORS) {
      process.stderr.write(`[cli:swallow-unavailable] ${context}: ${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}\n`);
    }
  }
}

// Seed process.env from ~/.konoha/config.json before any module captures a
// value at load time. Explicit environment variables still win.
(() => {
  try {
    const configPath = path.join(resolveKonohaHomeDir(), 'config.json');
    if (!fs.existsSync(configPath)) return;
    const cfgDefaults = loadOptionalHostBinModule<{
      applyConfigEnv: (options?: { decrypt?: (value: string) => string }) => unknown;
    }>('lib/config_defaults');
    if (cfgDefaults && typeof cfgDefaults.applyConfigEnv === 'function') {
      // Load @konoha/kernel only if applyConfigEnv encounters an encrypted value.
      const decrypt = (value: string): string => loadKernel().decryptSecret(value);
      cfgDefaults.applyConfigEnv({ decrypt });
    }
  } catch (cfgErr) {
    safeSwallow(cfgErr, 'cli:seed_env_config');
  }
})();

interface FormatHost {
  C: { cyan: string; reset: string; [key: string]: string };
  log: (msg: string) => void;
  error: (msg: string) => void;
  printStarFooter?: () => void;
}

interface PromptHost {
  closeReadline: () => void;
}

interface RuntimeHost {
  ensureAutoSetup: () => Promise<unknown> | unknown;
  installCliRuntime: (options?: Record<string, unknown>) => unknown;
  reconcileGlobalCommand: (options?: Record<string, unknown>) => unknown;
  syncTemplateSkills: (options?: Record<string, unknown>) => unknown;
}

interface UiCommandsHost {
  cmdUi: (args: string[]) => Promise<void> | void;
  cmdUiService: (args: string[]) => Promise<void> | void;
}

interface SynonymsHost {
  removedSynonymMessage: (command: string | undefined, sub: string | undefined) => string | null;
}

type CommandHandler = (args: string[]) => Promise<void> | void;

function createLazyHostLoader<T>(relFromBin: string): () => T {
  let cached: T | undefined;
  return (): T => {
    if (cached === undefined) cached = requireHostBinModule<T>(relFromBin);
    return cached;
  };
}

const getFormatHost = createLazyHostLoader<FormatHost>('lib/format');
const getPromptHost = createLazyHostLoader<PromptHost>('lib/prompt');
const getRuntimeHost = createLazyHostLoader<RuntimeHost>('lib/runtime');
const getUiCommandsHost = createLazyHostLoader<UiCommandsHost>('lib/ui_commands');
const getSynonymsHost = createLazyHostLoader<SynonymsHost>('lib/canonical_synonyms');

function runHostCommand(relFromBin: string, exportName: string, cmdArgs: string[]): Promise<void> | void {
  const mod = requireHostBinModule<Record<string, CommandHandler>>(relFromBin);
  return mod[exportName](cmdArgs);
}

function syncTemplateSkills(options?: Record<string, unknown>): unknown {
  return getRuntimeHost().syncTemplateSkills(options);
}

function installCliRuntime(options?: Record<string, unknown>): unknown {
  return getRuntimeHost().installCliRuntime(options);
}

function reconcileGlobalCommand(options?: Record<string, unknown>): unknown {
  return getRuntimeHost().reconcileGlobalCommand(options);
}

function cmdHelp(): Promise<void> | void {
  return requireHostBinModule<{ cmdHelp: () => Promise<void> | void }>('commands/help').cmdHelp();
}

let cachedCliRepoRoot: string | null = null;
function closeReadlineIfLoaded(): void {
  if (!cachedCliRepoRoot) cachedCliRepoRoot = resolveCliHostRepoRoot();
  const candidates = [
    path.join(cachedCliRepoRoot, 'dist', 'bin', 'lib', 'prompt.js'),
    path.join(cachedCliRepoRoot, 'bin', 'lib', 'prompt.js'),
    path.join(cachedCliRepoRoot, 'bin', 'lib', 'prompt.ts')
  ];
  if (candidates.some((candidate) => Boolean(require.cache[candidate]))) {
    getPromptHost().closeReadline();
  }
}

async function dispatchCoreCommand(cmd: string | undefined, cmdArgs: string[]): Promise<boolean> {
  switch (cmd) {
    case 'init':
    case 'reinstall':
      if (cmd === 'reinstall' && !cmdArgs.includes('--force')) cmdArgs.push('--force');
      await runHostCommand('commands/init', 'cmdInit', cmdArgs);
      return true;
    case 'migrate':
      await runHostCommand('commands/migrate', 'cmdMigrate', cmdArgs);
      return true;
    case 'embed':
      if (!cmdArgs.includes('--rebuild-embeddings')) cmdArgs.push('--rebuild-embeddings');
      await runHostCommand('commands/migrate', 'cmdMigrate', ['--embed-only', ...cmdArgs]);
      return true;
    case 'test':
      await runHostCommand('commands/test', 'cmdTest', cmdArgs);
      return true;
    case 'dev':
      await runHostCommand('commands/dev', 'cmdDev', cmdArgs);
      return true;
    case 'run':
      if (cmdArgs[0] === 'dev') {
        await runHostCommand('commands/dev', 'cmdDev', cmdArgs.slice(1));
        return true;
      }
      return false;
    case 'status':
      await runHostCommand('commands/status', 'cmdStatus', cmdArgs);
      return true;
    case 'savings':
      await runHostCommand('commands/savings', 'cmdSavings', cmdArgs);
      return true;
    case 'doctor':
      await runHostCommand('commands/doctor', 'cmdDoctor', cmdArgs);
      return true;
    case 'clean':
      await runHostCommand('commands/clean', 'cmdClean', cmdArgs);
      return true;
    case 'uninstall':
      await runHostCommand('commands/uninstall', 'cmdUninstall', cmdArgs);
      return true;
    case 'version':
      await runHostCommand('commands/version', 'cmdVersion', cmdArgs);
      return true;
    case '--version':
    case '-v': {
      const forwardArgs = cmdArgs.includes('--check') || cmdArgs.includes('--refresh')
        ? cmdArgs
        : ['--no-check', ...cmdArgs];
      await runHostCommand('commands/version', 'cmdVersion', forwardArgs);
      return true;
    }
    case 'upgrade':
      await runHostCommand('commands/upgrade', 'cmdUpgrade', cmdArgs);
      return true;
    case 'db':
      await runHostCommand('commands/db', 'cmdDb', cmdArgs);
      return true;
    case 'tui':
      await runHostCommand('commands/agent', 'cmdAgent', ['list', '--tui']);
      return true;
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      await cmdHelp();
      return true;
    default:
      return false;
  }
}

async function dispatchServiceCommand(cmd: string | undefined, cmdArgs: string[]): Promise<boolean> {
  switch (cmd) {
    case 'ui':
      await getUiCommandsHost().cmdUi(cmdArgs);
      return true;
    case 'service':
      await getUiCommandsHost().cmdUiService(cmdArgs);
      return true;
    case 'auth': {
      const sub = cmdArgs[0];
      if (sub === 'reset') {
        loadKernel().auth.resetAuthToDefault();
        process.stdout.write('  \x1b[38;2;0;255;255m⚡\x1b[0m Web console password has been reset to default: \x1b[1mkonohagakure\x1b[0m\n');
      } else {
        process.stdout.write('Usage: konoha auth reset\n');
      }
      return true;
    }
    case 'queue':
      await runHostCommand('commands/queue', 'cmdQueue', cmdArgs);
      return true;
    case 'telegram':
      await runHostCommand('commands/telegram', 'cmdTelegram', cmdArgs);
      return true;
    case 'webhook':
    case 'webhooks':
      await runHostCommand('commands/webhook', 'cmdWebhook', cmdArgs);
      return true;
    default:
      return false;
  }
}

async function dispatchAgentCommand(cmd: string | undefined, cmdArgs: string[]): Promise<boolean> {
  switch (cmd) {
    case 'detect-ai':
      await runHostCommand('commands/detect', 'cmdDetectAi', cmdArgs);
      return true;
    case 'detect-docs':
      await runHostCommand('commands/detect', 'cmdDetectDocs', cmdArgs);
      return true;
    case 'skill':
      await runHostCommand('commands/skill', 'cmdSkill', cmdArgs);
      return true;
    case 'akatsuki':
      await runHostCommand('commands/akatsuki', 'cmdAkatsuki', cmdArgs);
      return true;
    case 'agent':
      await runHostCommand('commands/agent', 'cmdAgent', cmdArgs);
      return true;
    case 'run-agent':
      await runHostCommand('commands/run_agent', 'cmdRunAgent', cmdArgs);
      return true;
    case 'data':
      await runHostCommand('commands/data', 'cmdData', cmdArgs);
      return true;
    case 'soul':
      await runHostCommand('commands/soul', 'cmdSoul', cmdArgs);
      return true;
    case 'project':
      await runHostCommand('commands/project', 'cmdProject', cmdArgs);
      return true;
    case 'task':
      await runHostCommand('commands/task', 'cmdTask', cmdArgs);
      return true;
    case 'bridge':
      await runHostCommand('commands/bridge', 'cmdBridge', cmdArgs);
      return true;
    case 'search':
      await runHostCommand('commands/search', 'cmdSearch', cmdArgs);
      return true;
    case 'mode':
      await runHostCommand('commands/mode', 'cmdMode', cmdArgs);
      return true;
    case 'config':
      await runHostCommand('commands/config', 'cmdConfig', cmdArgs);
      return true;
    case 'code':
      await runHostCommand('commands/code', 'cmdCode', cmdArgs);
      return true;
    case 'yamanaka':
      await runHostCommand('commands/yamanaka', 'cmdYamanaka', cmdArgs);
      return true;
    case 'vault':
      await runHostCommand('commands/vault', 'cmdVault', cmdArgs);
      return true;
    case 'leak-check':
      await runHostCommand('commands/leak_check', 'cmdLeakCheck', cmdArgs);
      return true;
    case 'cve':
      await runHostCommand('commands/cve', 'cmdCve', cmdArgs);
      return true;
    default:
      return false;
  }
}

function resolveKonohaHomeDir(): string {
  const explicit = process.env.KONOHA_HOME || process.env.KONOHA_SKILLS_DB_DIR;
  if (explicit && explicit.trim()) return path.resolve(explicit.trim());
  const home = (process.env.HOME && process.env.HOME.trim())
    || (process.env.USERPROFILE && process.env.USERPROFILE.trim())
    || os.homedir();
  return path.join(path.resolve(home), '.konoha');
}

function warnInterruptedUpgrade(): void {
  // Advisory notice when a previous global upgrade was killed mid-flight.
  const markerPath = path.join(resolveKonohaHomeDir(), '.upgrade_pending.json');
  const writeNotice = (headline: string): void => {
    process.stderr.write(
      `${headline}. ` +
      `Re-run "konoha upgrade --yes" to finish, or delete ${markerPath} to dismiss this notice.\n`
    );
  };
  let raw: string;
  try {
    raw = fs.readFileSync(markerPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
    const msg = err instanceof Error ? err.message : String(err);
    writeNotice(`Upgrade was interrupted (unable to read ${markerPath}: ${msg})`);
    safeSwallow(err, 'cli:warn_interrupted_upgrade');
    return;
  }

  try {
    const cleaned = raw.replace(/^\uFEFF/, '').trim();
    if (!cleaned) {
      writeNotice(`Upgrade was interrupted (recovery marker ${markerPath} is empty)`);
      return;
    }
    const parsed: unknown = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      writeNotice(`Upgrade was interrupted (recovery marker ${markerPath} is malformed)`);
      return;
    }
    const rawTarget = (parsed as { target?: unknown }).target;
    const targetLabel = typeof rawTarget === 'string' && rawTarget.trim() ? rawTarget.trim() : 'a newer version';
    writeNotice(`Upgrade to ${targetLabel} was interrupted`);
  } catch (err) {
    writeNotice(`Upgrade was interrupted (recovery marker ${markerPath} could not be parsed)`);
    safeSwallow(err, 'cli:warn_interrupted_upgrade');
  }
}

function shouldPrintStarFooter(command: string | undefined, args: readonly string[]): boolean {
  if (process.env.KONOHA_NO_STAR_BANNER === '1') return false;
  if (command === 'vault' && args[0] === 'run') return false;
  if (command === 'run-agent') return false;
  if (command === 'queue' && args[0] === 'next') return false;
  if (args.some((a) => a === '--json' || a === '--raw' || a === '--quiet' || a === '-j' || a === '-r' || a.startsWith('--format=json'))) {
    return false;
  }
  return true;
}

async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const command = argv[0];
  const args = argv.slice(1);

  if (command === undefined) {
    await runSplashScreen();
  }

  warnInterruptedUpgrade();

  // Removed synonyms are rejected from argv alone, before any bootstrap.
  if (command && args[0]) {
    const synonymError = getSynonymsHost().removedSynonymMessage(command, args[0]);
    if (synonymError) {
      getFormatHost().error(synonymError);
      process.exit(1);
    }
  }

  // Skip legacy upgrade transition probe on fresh installs or fast version checks
  // unless an explicit upgrade source env override is present.
  const wantsHelp = args.some((a) => a === 'help' || a === '--help' || a === '-h');
  const konohaHome = resolveKonohaHomeDir();
  const hasUpgradeSourceEnv = Boolean(
    process.env.KONOHA_UPGRADE_SOURCE_ROOT || process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT
  );
  const skipTransitionProbe = !fs.existsSync(konohaHome)
    || (!hasUpgradeSourceEnv && (!command || command === 'version' || command === '--version' || command === '-v'));
  if (!skipTransitionProbe && command !== 'help' && command !== '--help' && command !== '-h' && !wantsHelp) {
    const upgradeVerify = loadOptionalHostBinModule<{
      ensureLegacyUpgradeRuntimeTransition?: (opts?: {
        command?: string;
        args?: readonly string[];
        quietStdout?: boolean;
      }) => Promise<unknown>;
    }>('lib/upgrade_verify');
    if (upgradeVerify && typeof upgradeVerify.ensureLegacyUpgradeRuntimeTransition === 'function') {
      await upgradeVerify.ensureLegacyUpgradeRuntimeTransition({
        command,
        args,
        quietStdout: command === 'version' || command === '--version' || command === '-v'
      });
    }
  }
  if (command === 'doctor' && !wantsHelp) {
    try {
      await getRuntimeHost().ensureAutoSetup();
    } catch (autoErr) {
      safeSwallow(autoErr, 'cli:doctor_auto_setup');
    }
  }

  try {
    const handled = await dispatchCoreCommand(command, args)
      || await dispatchServiceCommand(command, args)
      || await dispatchAgentCommand(command, args);

    if (!handled) {
      const fmt = getFormatHost();
      fmt.error(`Unknown command: ${command}`);
      fmt.log(`Run ${fmt.C.cyan}konoha help${fmt.C.reset} for usage.`);
      process.exit(1);
    }
    if ((Number(process.exitCode ?? 0) || 0) === 0 && shouldPrintStarFooter(command, args)) {
      getFormatHost().printStarFooter?.();
    }
  } finally {
    closeReadlineIfLoaded();
  }
}

const FLUSH_STREAM_TIMEOUT_MS = 500;

const PIPELINE_CACHE_KEY_RE = /(?:^|[/\\])(?:vector_pipeline|kernel[/\\](?:dist|src)[/\\]index)\.(?:js|ts)$/;

interface DisposablePipelineExports {
  hasLoadedPipelines?: () => boolean;
  disposePipelines?: (timeoutMs?: number) => Promise<void>;
}

async function disposeLoadedPipelinesBestEffort(): Promise<void> {
  const seen = new Set<(timeoutMs?: number) => Promise<void>>();
  const keys = Object.keys(require.cache).filter((k) => PIPELINE_CACHE_KEY_RE.test(k));
  try {
    const resolved = require.resolve('@konoha/kernel');
    if (require.cache[resolved] && !keys.includes(resolved)) keys.push(resolved);
  } catch (err) {
    if (process.env.KONOHA_DEBUG_ERRORS) {
      process.stderr.write(`[cli:dispose_resolve_kernel] ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  for (const key of keys) {
    try {
      const exp = require.cache[key]?.exports as DisposablePipelineExports | undefined;
      if (!exp || typeof exp.disposePipelines !== 'function' || seen.has(exp.disposePipelines)) continue;
      seen.add(exp.disposePipelines);
      if (typeof exp.hasLoadedPipelines === 'function' && !exp.hasLoadedPipelines()) continue;
      await exp.disposePipelines(2000);
    } catch (err) {
      safeSwallow(err, 'cli:dispose_pipelines');
    }
  }
}

function flushStdStreamsAndExit(code: number): void {
  const flushStream = (stream: { write?: (chunk: string, cb?: () => void) => unknown } | undefined | null): Promise<void> =>
    new Promise<void>((resolve) => {
      if (!stream || typeof stream.write !== 'function') return resolve();
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, FLUSH_STREAM_TIMEOUT_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
      try {
        stream.write('', finish);
      } catch (flushErr) {
        safeSwallow(flushErr, 'cli:flush_stream');
        finish();
      }
    });
  Promise.all([flushStream(process.stdout), flushStream(process.stderr)])
    .then(() => process.exit(code))
    .catch(() => process.exit(code));
}

function normalizeRuntimeMatchPath(value: string): string {
  const slashed = value.replace(/\\/g, '/');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

function resolveRuntimeRootCandidates(): string[] {
  const raw = path.resolve(resolveKonohaHomeDir());
  const candidates = [normalizeRuntimeMatchPath(raw)];
  let cursor = raw;
  const tail: string[] = [];
  while (cursor && cursor !== path.dirname(cursor)) {
    try {
      const realBase = fs.realpathSync(cursor);
      candidates.push(normalizeRuntimeMatchPath(tail.length > 0 ? path.join(realBase, ...tail) : realBase));
      break;
    } catch {
      tail.unshift(path.basename(cursor));
      cursor = path.dirname(cursor);
    }
  }
  return Array.from(new Set(candidates));
}

function isBrokenRuntimeDependencyError(err: unknown): boolean {
  const message = (err as { message?: unknown } | null | undefined)?.message;
  if (typeof message !== 'string' || !/Cannot find module/.test(message)) return false;
  const normMsg = normalizeRuntimeMatchPath(message);
  const matchedRoot = resolveRuntimeRootCandidates().find((root) => normMsg.includes(root));
  if (!matchedRoot) return false;
  const firstLine = (message.split('\n')[0] || '').replace(/\\/g, '/');
  const stackPart = normMsg.slice(firstLine.length);
  const missingMatch = firstLine.match(/Cannot find module '([^']+)'/);
  const missingSpec = missingMatch ? missingMatch[1] : '';
  const normSpec = process.platform === 'win32' ? missingSpec.toLowerCase() : missingSpec;
  const isLocalOrKonoha = normSpec.startsWith('@konoha/')
    || normSpec.startsWith('.')
    || ((normSpec.startsWith(`${matchedRoot}/`) || normSpec === matchedRoot) && !normSpec.includes('/node_modules/'));
  if (isLocalOrKonoha) return false;
  return stackPart.includes('/node_modules/')
    || normSpec.includes('/node_modules/')
    || (Boolean(normSpec) && !normSpec.startsWith('/') && !/^[a-z]:\//i.test(normSpec));
}

function isUninitializedRuntimeError(err: unknown): boolean {
  const message = (err as { message?: unknown } | null | undefined)?.message;
  if (typeof message !== 'string') return false;
  if (!/Cannot find module/.test(message)) return false;
  if (isBrokenRuntimeDependencyError(err)) return false;
  const normMsg = normalizeRuntimeMatchPath(message);
  return resolveRuntimeRootCandidates().some((root) => normMsg.includes(root));
}

function runCliEntrypoint(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  return main(argv)
    .then(async () => {
      await disposeLoadedPipelinesBestEffort();
      flushStdStreamsAndExit(Number(process.exitCode ?? 0) || 0);
    })
    .catch(async (err: unknown) => {
      closeReadlineIfLoaded();
      const fmt = getFormatHost();
      if (isUninitializedRuntimeError(err)) {
        fmt.error('Runtime not initialized. Run "konoha init --yes" first.');
        await disposeLoadedPipelinesBestEffort();
        flushStdStreamsAndExit(1);
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      fmt.error(`Execution error: ${msg}`);
      if (isBrokenRuntimeDependencyError(err)) {
        fmt.error('Runtime dependencies in ~/.konoha/node_modules are incomplete. Run "konoha init --yes" or reinstall konoha-mcp to repair them.');
      }
      await disposeLoadedPipelinesBestEffort();
      flushStdStreamsAndExit(1);
    });
}

interface CliCompositionModule {
  syncTemplateSkills: RuntimeHost['syncTemplateSkills'];
  installCliRuntime: RuntimeHost['installCliRuntime'];
  reconcileGlobalCommand: RuntimeHost['reconcileGlobalCommand'];
  cmdHelp: () => Promise<void> | void;
  readonly main: (argv?: readonly string[]) => Promise<void>;
  readonly runCliEntrypoint: (argv?: readonly string[]) => Promise<void>;
  readonly warnInterruptedUpgrade: () => void;
}

const cliExports = {
  syncTemplateSkills,
  installCliRuntime,
  reconcileGlobalCommand,
  cmdHelp
} as CliCompositionModule;

// Keep enumerable keys strictly limited to the canonical bin/cli.js API surface
// while exposing typed composition entrypoints to @konoha/cli and bin/cli.ts.
Object.defineProperties(cliExports, {
  main: { value: main, enumerable: false, configurable: true },
  runCliEntrypoint: { value: runCliEntrypoint, enumerable: false, configurable: true },
  warnInterruptedUpgrade: { value: warnInterruptedUpgrade, enumerable: false, configurable: true }
});

if (require.main === module) {
  void runCliEntrypoint(process.argv.slice(2));
}

export = cliExports;
