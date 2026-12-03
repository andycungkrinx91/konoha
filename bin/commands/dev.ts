/**
 * bin/commands/dev.ts — Real-time live dev-server builder CLI (`konoha dev` / `konoha run dev`).
 */

import * as path from 'node:path';

const { C, log, info, success, error, header } = require('../lib/format');
const { requireSrcModule } = require('../lib/paths');

interface DevBrowserResult {
  opened: boolean;
  skipped_reason?: string;
  error?: string;
}

interface DevReadyInfo {
  url: string;
  package_manager: string;
  pid?: number;
  browser: DevBrowserResult;
  elapsed_ms: number;
}

interface DevRunnerResult {
  status: string;
  project_dir: string;
  package_manager: string;
  url: string;
  pid?: number;
  browser: DevBrowserResult;
  elapsed_ms: number;
  once: boolean;
  exit_code: number | null;
  signal: string | null;
}

interface LiveBuilderModule {
  startDevServerWithLiveBrowser: (options: Record<string, unknown>) => Promise<DevRunnerResult>;
}

export interface ParsedDevArgs {
  help: boolean;
  projectDir: string;
  port?: number;
  url?: string;
  openBrowser: boolean;
  once: boolean;
  json: boolean;
}

function takeFlagValue(args: string[], index: number, flagName: string): { value: string; nextIndex: number } {
  const arg = args[index];
  if (arg.startsWith(`${flagName}=`)) {
    const val = arg.slice(flagName.length + 1).trim();
    if (!val) throw new Error(`Option ${flagName} requires a non-empty value.`);
    return { value: val, nextIndex: index };
  }
  const next = args[index + 1];
  if (!next || next.startsWith('-')) {
    throw new Error(`Option ${flagName} requires a value.`);
  }
  return { value: next.trim(), nextIndex: index + 1 };
}

function parsePortValue(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --port value "${raw}": expected an integer between 1 and 65535.`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid --port value "${raw}": expected an integer between 1 and 65535.`);
  }
  return parsed;
}

/** Parse arguments for `konoha dev` and `konoha run dev`. */
function _parseDevArgs(args: string[] = []): ParsedDevArgs {
  let help = false;
  let projectDir = '';
  let port: number | undefined;
  let url: string | undefined;
  let openBrowser = true;
  let once = false;
  let json = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === 'help' || arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--no-open') {
      openBrowser = false;
      continue;
    }
    if (arg === '--once') {
      once = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--port' || arg.startsWith('--port=')) {
      const taken = takeFlagValue(args, i, '--port');
      port = parsePortValue(taken.value);
      i = taken.nextIndex;
      continue;
    }
    if (arg === '--url' || arg.startsWith('--url=')) {
      const taken = takeFlagValue(args, i, '--url');
      url = taken.value;
      i = taken.nextIndex;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (projectDir) {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
    projectDir = arg;
  }

  return {
    help,
    projectDir: path.resolve(projectDir || process.cwd()),
    port,
    url,
    openBrowser,
    once,
    json
  };
}

function cmdDevHelp(): void {
  log(`
${C.cyan}konoha dev${C.reset} (alias: ${C.cyan}konoha run dev${C.reset}) — Real-time live dev server & browser monitor

${C.bold}USAGE${C.reset}
  konoha dev [dir] [options]
  konoha run dev [dir] [options]

${C.bold}ARGUMENTS${C.reset}
  dir              Project directory containing package.json "dev" script (default: cwd)

${C.bold}OPTIONS${C.reset}
  --port <n>       Set PORT and forward --port <n> to the project dev script
  --url <url>      Override target HTTP(S) readiness URL
  --no-open        Do not automatically open the local system browser
  --once           Start, verify HTTP readiness, run browser hook/guard, then exit cleanly
  --json           Emit JSON summary (best combined with --once)
  -h, --help       Show this help text

${C.bold}EXAMPLES${C.reset}
  konoha dev ./my-app
  konoha run dev ./my-app --port 4321
  konoha dev ./my-app --once --no-open --json
`);
}

async function cmdDev(args: string[] = []): Promise<void> {
  let parsed: ParsedDevArgs;
  try {
    parsed = _parseDevArgs(args);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error(msg);
    cmdDevHelp();
    process.exitCode = 1;
    return;
  }

  if (parsed.help) {
    cmdDevHelp();
    return;
  }

  const liveBuilder = requireSrcModule('workflow/jonin-builder/live_browser_monitor') as LiveBuilderModule;

  if (!parsed.json) {
    header('Konoha Real-Time Live Builder');
    info(`Starting dev server in ${parsed.projectDir}...`);
  }

  try {
    const result = await liveBuilder.startDevServerWithLiveBrowser({
      projectDir: parsed.projectDir,
      port: parsed.port,
      url: parsed.url,
      openBrowser: parsed.openBrowser,
      once: parsed.once,
      onStdout: parsed.json ? () => {} : (chunk: string) => process.stdout.write(chunk),
      onStderr: parsed.json ? () => {} : (chunk: string) => process.stderr.write(chunk),
      onReady: parsed.json
        ? undefined
        : (ready: DevReadyInfo) => {
            const browserNote = ready.browser.opened
              ? 'browser opened'
              : `browser skipped (${ready.browser.skipped_reason || ready.browser.error || 'suppressed'})`;
            success(`Dev server ready at ${ready.url} via ${ready.package_manager} (${ready.elapsed_ms}ms, ${browserNote}).`);
            if (!parsed.once) {
              info('Streaming live build output — press Ctrl+C to stop.');
            }
          }
    });

    if (parsed.json) {
      log(JSON.stringify(result, null, 2));
    }
    if (!parsed.once && typeof result.exit_code === 'number' && result.exit_code !== 0 && !result.signal) {
      process.exitCode = result.exit_code;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error(msg);
    process.exitCode = 1;
  }
}

export { _parseDevArgs, cmdDev, cmdDevHelp };
