#!/usr/bin/env node
'use strict';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as KernelApi from '@konoha/kernel';
import { runSplashScreen } from './splash.js';
import { loadOptionalHostBinModule, requireHostBinModule } from './host_loader.js';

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

// Seed process.env from ~/.konoha/config.json before any module captures a
// value at load time. Explicit environment variables still win.
(() => {
  const kernel = loadKernel();
  try {
    const cfgDefaults = loadOptionalHostBinModule<{
      applyConfigEnv: (options?: { decrypt?: (value: string) => string }) => unknown;
    }>('lib/config_defaults');
    if (cfgDefaults && typeof cfgDefaults.applyConfigEnv === 'function') {
      let decrypt: ((value: string) => string) | undefined;
      try {
        decrypt = kernel.decryptSecret;
      } catch (vaultErr) {
        kernel.swallow(vaultErr, 'cli:seed_env_vault');
      }
      cfgDefaults.applyConfigEnv({ decrypt });
    }
  } catch (cfgErr) {
    kernel.swallow(cfgErr, 'cli:seed_env_config');
  }
})();

interface FormatHost {
  C: { cyan: string; reset: string; [key: string]: string };
  log: (msg: string) => void;
  error: (msg: string) => void;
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

const { C, log, error } = requireHostBinModule<FormatHost>('lib/format');
const { closeReadline } = requireHostBinModule<PromptHost>('lib/prompt');
const {
  ensureAutoSetup,
  installCliRuntime,
  reconcileGlobalCommand,
  syncTemplateSkills
} = requireHostBinModule<RuntimeHost>('lib/runtime');
const { cmdUi, cmdUiService } = requireHostBinModule<UiCommandsHost>('lib/ui_commands');
const { removedSynonymMessage } = requireHostBinModule<SynonymsHost>('lib/canonical_synonyms');

const { cmdInit } = requireHostBinModule<{ cmdInit: CommandHandler }>('commands/init');
const { cmdMigrate } = requireHostBinModule<{ cmdMigrate: CommandHandler }>('commands/migrate');
const { cmdTest } = requireHostBinModule<{ cmdTest: CommandHandler }>('commands/test');
const { cmdDev } = requireHostBinModule<{ cmdDev: CommandHandler }>('commands/dev');
const { cmdStatus } = requireHostBinModule<{ cmdStatus: CommandHandler }>('commands/status');
const { cmdDoctor } = requireHostBinModule<{ cmdDoctor: CommandHandler }>('commands/doctor');
const { cmdUninstall } = requireHostBinModule<{ cmdUninstall: CommandHandler }>('commands/uninstall');
const { cmdClean } = requireHostBinModule<{ cmdClean: CommandHandler }>('commands/clean');
const { cmdSavings } = requireHostBinModule<{ cmdSavings: CommandHandler }>('commands/savings');
const { cmdDetectAi, cmdDetectDocs } = requireHostBinModule<{
  cmdDetectAi: CommandHandler;
  cmdDetectDocs: CommandHandler;
}>('commands/detect');
const { cmdSkill } = requireHostBinModule<{ cmdSkill: CommandHandler }>('commands/skill');
const { cmdAgent } = requireHostBinModule<{ cmdAgent: CommandHandler }>('commands/agent');
const { cmdVersion } = requireHostBinModule<{ cmdVersion: CommandHandler }>('commands/version');
const { cmdUpgrade } = requireHostBinModule<{ cmdUpgrade: CommandHandler }>('commands/upgrade');
const { cmdProject } = requireHostBinModule<{ cmdProject: CommandHandler }>('commands/project');
const { cmdTask } = requireHostBinModule<{ cmdTask: CommandHandler }>('commands/task');
const { cmdData } = requireHostBinModule<{ cmdData: CommandHandler }>('commands/data');
const { cmdSoul } = requireHostBinModule<{ cmdSoul: CommandHandler }>('commands/soul');
const { cmdBridge } = requireHostBinModule<{ cmdBridge: CommandHandler }>('commands/bridge');
const { cmdSearch } = requireHostBinModule<{ cmdSearch: CommandHandler }>('commands/search');
const { cmdMode } = requireHostBinModule<{ cmdMode: CommandHandler }>('commands/mode');
const { cmdConfig } = requireHostBinModule<{ cmdConfig: CommandHandler }>('commands/config');
const { cmdTelegram } = requireHostBinModule<{ cmdTelegram: CommandHandler }>('commands/telegram');
const { cmdQueue } = requireHostBinModule<{ cmdQueue: CommandHandler }>('commands/queue');
const { cmdCode } = requireHostBinModule<{ cmdCode: CommandHandler }>('commands/code');
const { cmdYamanaka } = requireHostBinModule<{ cmdYamanaka: CommandHandler }>('commands/yamanaka');
const { cmdHelp } = requireHostBinModule<{ cmdHelp: () => Promise<void> | void }>('commands/help');

async function dispatchCoreCommand(cmd: string | undefined, cmdArgs: string[]): Promise<boolean> {
  switch (cmd) {
    case 'init':
    case 'reinstall':
      if (cmd === 'reinstall' && !cmdArgs.includes('--force')) cmdArgs.push('--force');
      await cmdInit(cmdArgs);
      return true;
    case 'migrate':
      await cmdMigrate(cmdArgs);
      return true;
    case 'embed':
      if (!cmdArgs.includes('--rebuild-embeddings')) cmdArgs.push('--rebuild-embeddings');
      await cmdMigrate(cmdArgs);
      return true;
    case 'test':
      await cmdTest(cmdArgs);
      return true;
    case 'dev':
      await cmdDev(cmdArgs);
      return true;
    case 'run':
      if (cmdArgs[0] === 'dev') {
        await cmdDev(cmdArgs.slice(1));
        return true;
      }
      return false;
    case 'status':
      await cmdStatus(cmdArgs);
      return true;
    case 'savings':
      await cmdSavings(cmdArgs);
      return true;
    case 'doctor':
      await cmdDoctor(cmdArgs);
      return true;
    case 'clean':
      await cmdClean(cmdArgs);
      return true;
    case 'uninstall':
      await cmdUninstall(cmdArgs);
      return true;
    case 'version':
    case '--version':
    case '-v':
      await cmdVersion(cmdArgs);
      return true;
    case 'upgrade':
      await cmdUpgrade(cmdArgs);
      return true;
    case 'db': {
      const { cmdDb } = requireHostBinModule<{ cmdDb: CommandHandler }>('commands/db');
      await cmdDb(cmdArgs);
      return true;
    }
    case 'tui':
      await cmdAgent(['list', '--tui']);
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
      await cmdUi(cmdArgs);
      return true;
    case 'service':
      await cmdUiService(cmdArgs);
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
      await cmdQueue(cmdArgs);
      return true;
    case 'telegram':
      await cmdTelegram(cmdArgs);
      return true;
    case 'webhook':
    case 'webhooks': {
      const { cmdWebhook } = requireHostBinModule<{ cmdWebhook: CommandHandler }>('commands/webhook');
      await cmdWebhook(cmdArgs);
      return true;
    }
    default:
      return false;
  }
}

async function dispatchAgentCommand(cmd: string | undefined, cmdArgs: string[]): Promise<boolean> {
  switch (cmd) {
    case 'detect-ai':
      await cmdDetectAi(cmdArgs);
      return true;
    case 'detect-docs':
      await cmdDetectDocs(cmdArgs);
      return true;
    case 'skill':
      await cmdSkill(cmdArgs);
      return true;
    case 'akatsuki': {
      const { cmdAkatsuki } = requireHostBinModule<{ cmdAkatsuki: CommandHandler }>('commands/akatsuki');
      await cmdAkatsuki(cmdArgs);
      return true;
    }
    case 'agent':
      await cmdAgent(cmdArgs);
      return true;
    case 'run-agent': {
      const { cmdRunAgent } = requireHostBinModule<{ cmdRunAgent: CommandHandler }>('commands/run_agent');
      await cmdRunAgent(cmdArgs);
      return true;
    }
    case 'data':
      await cmdData(cmdArgs);
      return true;
    case 'soul':
      await cmdSoul(cmdArgs);
      return true;
    case 'project':
      await cmdProject(cmdArgs);
      return true;
    case 'task':
      await cmdTask(cmdArgs);
      return true;
    case 'bridge':
      await cmdBridge(cmdArgs);
      return true;
    case 'search':
      await cmdSearch(cmdArgs);
      return true;
    case 'mode':
      await cmdMode(cmdArgs);
      return true;
    case 'config':
      await cmdConfig(cmdArgs);
      return true;
    case 'code':
      await cmdCode(cmdArgs);
      return true;
    case 'yamanaka':
      await cmdYamanaka(cmdArgs);
      return true;
    default:
      return false;
  }
}

function warnInterruptedUpgrade(): void {
  // Advisory notice when a previous global upgrade was killed mid-flight.
  try {
    const markerPath = path.join(
      process.env.HOME || process.env.USERPROFILE || os.homedir(),
      '.konoha',
      '.upgrade_pending.json'
    );
    if (!fs.existsSync(markerPath)) return;
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as { target?: string };
    process.stderr.write(
      `Upgrade to ${marker.target || 'a newer version'} was interrupted. ` +
      `Re-run "konoha upgrade --yes" to finish, or delete ${markerPath} to dismiss this notice.\n`
    );
  } catch (err) {
    loadKernel().swallow(err, 'cli:warn_interrupted_upgrade');
  }
}

async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const command = argv[0];
  const args = argv.slice(1);

  if (command === undefined) {
    await runSplashScreen();
  }

  warnInterruptedUpgrade();

  // Removed synonyms are rejected from argv alone, before any bootstrap.
  const synonymError = removedSynonymMessage(command, args[0]);
  if (synonymError) {
    error(synonymError);
    process.exit(1);
  }

  // Run background auto-setup exclusively during explicit doctor checks.
  const wantsHelp = args.some((a) => a === 'help' || a === '--help' || a === '-h');
  if (command !== 'help' && command !== '--help' && command !== '-h' && !wantsHelp) {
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
      await ensureAutoSetup();
    } catch (autoErr) {
      loadKernel().swallow(autoErr, 'cli:doctor_auto_setup');
    }
  }

  try {
    const handled = await dispatchCoreCommand(command, args)
      || await dispatchServiceCommand(command, args)
      || await dispatchAgentCommand(command, args);

    if (!handled) {
      error(`Unknown command: ${command}`);
      log(`Run ${C.cyan}konoha help${C.reset} for usage.`);
      process.exit(1);
    }
  } finally {
    closeReadline();
  }
}

function flushStdStreamsAndExit(code: number): void {
  const flushStream = (stream: { write?: (chunk: string, cb?: () => void) => unknown } | undefined | null): Promise<void> =>
    new Promise<void>((resolve) => {
      if (!stream || typeof stream.write !== 'function') return resolve();
      try {
        stream.write('', () => resolve());
      } catch (flushErr) {
        loadKernel().swallow(flushErr, 'cli:flush_stream');
        resolve();
      }
    });
  Promise.all([flushStream(process.stdout), flushStream(process.stderr)])
    .then(() => process.exit(code))
    .catch(() => process.exit(code));
}

function isUninitializedRuntimeError(err: unknown): boolean {
  const message = (err as { message?: unknown } | null | undefined)?.message;
  if (typeof message !== 'string') return false;
  if (!/Cannot find module/.test(message)) return false;
  const runtimeRoot = path.join(
    process.env.HOME || process.env.USERPROFILE || os.homedir(),
    '.konoha'
  );
  const normalize = (value: string): string => value.replace(/\\/g, '/');
  return normalize(message).includes(normalize(runtimeRoot));
}

function runCliEntrypoint(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  return main(argv)
    .then(() => {
      flushStdStreamsAndExit(Number(process.exitCode ?? 0) || 0);
    })
    .catch((err: unknown) => {
      closeReadline();
      if (isUninitializedRuntimeError(err)) {
        error('Runtime not initialized. Run "konoha init --yes" first.');
        flushStdStreamsAndExit(1);
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      error(`Execution error: ${msg}`);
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
  runCliEntrypoint: { value: runCliEntrypoint, enumerable: false, configurable: true }
});

if (require.main === module) {
  void runCliEntrypoint(process.argv.slice(2));
}

export = cliExports;
