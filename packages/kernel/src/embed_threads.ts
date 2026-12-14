import * as fs from 'node:fs';
import * as os from 'node:os';
import { swallow } from './swallowed_error.js';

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
  } catch (err) {
    swallow(err, 'embed_threads#readSmtTopology');
    return null;
  }
}

export function parseCgroupCpuQuota(
  v2Content: string | null | undefined,
  v1Quota?: string | null,
  v1Period?: string | null
): number | null {
  if (typeof v2Content === 'string' && v2Content.trim().length > 0) {
    const parts = v2Content.trim().split(/\s+/);
    if (parts[0] === 'max') return null;
    const quota = Number(parts[0]);
    const period = Number(parts[1]);
    if (Number.isFinite(quota) && quota > 0 && Number.isFinite(period) && period > 0) {
      return Math.max(1, Math.floor(quota / period));
    }
    return null;
  }
  if (v1Quota != null && v1Period != null) {
    const quota = Number(String(v1Quota).trim());
    const period = Number(String(v1Period).trim());
    if (Number.isFinite(quota) && quota > 0 && Number.isFinite(period) && period > 0) {
      return Math.max(1, Math.floor(quota / period));
    }
  }
  return null;
}

export function readCgroupCpuLimit(): number | null {
  if (process.platform !== 'linux') return null;
  try {
    const v2 = fs.readFileSync('/sys/fs/cgroup/cpu.max', 'utf8');
    return parseCgroupCpuQuota(v2);
  } catch (err) {
    swallow(err, 'embed_threads#readCgroupV2');
  }
  try {
    const v1Quota = fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8');
    const v1Period = fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8');
    return parseCgroupCpuQuota(null, v1Quota, v1Period);
  } catch (err) {
    swallow(err, 'embed_threads#readCgroupV1');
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
  const base = threadCountFor(logicalCpuCount(), readSmtTopology());
  const cgroupLimit = readCgroupCpuLimit();
  if (cgroupLimit !== null && cgroupLimit > 0) {
    return Math.max(1, Math.min(base, Math.floor(cgroupLimit)));
  }
  return base;
}
