/**
 * src/aislop_scan_runner.ts — Child-process runner for programmatic `aislop` scans.
 *
 * Reads scan configuration from stdin so global client-harness `config.yml` and
 * `.aislopignore` settings take effect without writing files to user projects.
 */

import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';

interface RunnerPayload {
  aislopIndexPath: string;
  projectPath: string;
  config: Record<string, unknown>;
  scanOptions: Record<string, unknown>;
}

export async function runAislopScanPayload(payload: RunnerPayload): Promise<number> {
  process.env.AISLOP_NO_HISTORY = '1';
  process.env.AISLOP_NO_TELEMETRY = '1';
  process.env.AISLOP_NO_UPDATE_NOTIFIER = '1';

  if (!payload || !payload.aislopIndexPath || !payload.projectPath) {
    throw new Error('Missing aislopIndexPath or projectPath in runner payload.');
  }

  const resolvedIndex = fs.realpathSync(payload.aislopIndexPath);
  const mod = await import(pathToFileURL(resolvedIndex).href);
  if (typeof mod.scanCommand !== 'function') {
    throw new Error(`Resolved aislop entry does not export scanCommand: ${resolvedIndex}`);
  }

  const res = await mod.scanCommand(payload.projectPath, payload.config, payload.scanOptions);
  return res && typeof res.exitCode === 'number' ? res.exitCode : 0;
}

export async function main(): Promise<void> {
  const raw = fs.readFileSync(0, 'utf8');
  const payload = JSON.parse(raw) as RunnerPayload;
  const exitCode = await runAislopScanPayload(payload);
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
}

const isDirectRunner =
  require.main === module ||
  Boolean(require.main && /[\\/]aislop_scan_runner\.js$/.test(require.main.filename));

if (isDirectRunner) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${msg}\n`);
    process.exit(1);
  });
}
