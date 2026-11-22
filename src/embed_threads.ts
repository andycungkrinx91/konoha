import * as fs from 'node:fs';
import * as os from 'node:os';

export const THREAD_CEILING = 8;

export interface SmtTopology {
  siblings: number;
  cores: number;
}

export function logicalCpuCount(): number {
  return typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : (os.cpus() || []).length;
}

export function readSmtTopology(): SmtTopology | null {
  if (process.platform !== 'linux') return null;
  try {
    const info = fs.readFileSync('/proc/cpuinfo', 'utf8');
    const siblings = Number((info.match(/^siblings\s*:\s*(\d+)/m) || [])[1]) || 0;
    const cores = Number((info.match(/^cpu cores\s*:\s*(\d+)/m) || [])[1]) || 0;
    return siblings > 0 && cores > 0 ? { siblings, cores } : null;
  } catch {
    return null;
  }
}

export function threadCountFor(logical: number, topology: SmtTopology | null): number {
  const cpus = Math.max(1, logical || 1);
  if (topology && topology.siblings > 0 && topology.cores > 0) {
    return Math.max(1, Math.round((cpus * topology.cores) / topology.siblings));
  }
  return Math.max(1, Math.min(THREAD_CEILING, cpus));
}

export function embedThreadCount(): number {
  return threadCountFor(logicalCpuCount(), readSmtTopology());
}
