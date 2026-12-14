#!/usr/bin/env node
'use strict';

/**
 * scripts/sandbox_preflight.ts
 *
 * Reports which of the three local CI legs this host can actually run, and why
 * the others cannot. The legs are not interchangeable — Linux and Windows have a
 * supported local path on any machine that meets their prerequisites, while the
 * macOS leg needs either Apple hardware, Apple's `container` runtime, or a
 * dockur/macos guest with 4 GB of allocatable RAM.
 *
 * Exit code is 0 whenever the report was produced. This is a report, not a gate:
 * a host that cannot run the macOS leg is not a broken host, and `docs/CI.md`
 * records "proxy-verified" as an allowed state on non-Apple hardware.
 *
 *   node scripts/sandbox_preflight.ts [--json]
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

interface PreflightResult {
  leg: string;
  state: string;
  detail: string;
}

const results: PreflightResult[] = [];

function record(leg: string, state: string, detail: string) {
  results.push({ leg, state, detail });
}

function checkDeviceRw(p: string): { ok: boolean; reason: string } {
  try {
    fs.accessSync(p, fs.constants.R_OK | fs.constants.W_OK);
    return { ok: true, reason: '' };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return { ok: false, reason: `${p} missing` };
    return { ok: false, reason: `${p} inaccessible (${err instanceof Error ? err.message : String(err)})` };
  }
}

function commandPath(cmd) {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  return probe.status === 0 ? (probe.stdout || '').split(/\r?\n/).filter(Boolean)[0] : null;
}

function summarizeProbeError(probe) {
  if (probe.error) {
    return probe.error.code === 'ETIMEDOUT' ? 'timed out' : probe.error.message;
  }
  const raw = `${probe.stderr || ''}\n${probe.stdout || ''}`;
  const line = raw.split(/\r?\n/).map(s => s.trim()).find(Boolean);
  return line || `exit ${probe.status}`;
}

function probeDaemon(cmd, args) {
  const probe = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000 });
  if (!probe.error && probe.status === 0) return { reachable: true, reason: '' };
  return { reachable: false, reason: summarizeProbeError(probe) };
}

function freeDiskBytes(targetPath) {
  if (typeof fs.statfsSync !== 'function') return { bytes: null, reason: 'fs.statfsSync unavailable' };
  let cur = path.resolve(targetPath);
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return { bytes: null, reason: `no existing parent for ${targetPath}` };
    cur = parent;
  }
  try {
    const stat = fs.statfsSync(cur);
    return { bytes: Number(stat.bavail) * Number(stat.bsize), reason: '' };
  } catch (err) {
    return { bytes: null, reason: err instanceof Error ? err.message : String(err) };
  }
}

function cpuFlags(): { flags: string; reason: string } {
  try {
    return { flags: fs.readFileSync('/proc/cpuinfo', 'utf8'), reason: '' };
  } catch (err) {
    return { flags: '', reason: err instanceof Error ? err.message : String(err) };
  }
}

function memAvailableBytes(): { bytes: number | null; reason: string } {
  try {
    const line = fs.readFileSync('/proc/meminfo', 'utf8').split('\n').find(l => l.startsWith('MemAvailable:'));
    if (!line) return { bytes: null, reason: 'MemAvailable missing from /proc/meminfo' };
    const parsedKb = parseInt(line.replace(/[^0-9]/g, ''), 10);
    if (!Number.isFinite(parsedKb)) return { bytes: null, reason: 'MemAvailable unparseable in /proc/meminfo' };
    return { bytes: parsedKb * 1024, reason: '' };
  } catch (err) {
    return { bytes: null, reason: err instanceof Error ? err.message : String(err) };
  }
}

function gib(bytes) {
  return bytes == null ? 'unknown' : `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const WINDOWS_RAM_FLOOR = 8 * 1024 ** 3;
const WINDOWS_DISK_FLOOR = 64 * 1024 ** 3;
// dockur/macos needs 4 GB allocatable; the floor is /run/entry.sh `: "${RAM_MINIMUM:="4G"}"`,
// which is env-overridable but not something this repository recommends overriding.
const MACOS_RAM_FLOOR = 4 * 1024 ** 3;

function checkLinux(dockerInfo) {
  const isLinux = process.platform === 'linux';
  const docker = commandPath('docker');
  const containerCli = commandPath('container');
  const pnpm = commandPath('pnpm');
  const act = commandPath('act');
  const runtime = process.env.KONOHA_SANDBOX_RUNTIME || 'docker';

  if (!isLinux) {
    return record('linux', 'UNAVAILABLE', `host is ${process.platform}; the Linux legs need Linux`);
  }
  const missing: string[] = [];
  if (!pnpm) missing.push('pnpm');
  if (runtime === 'container') {
    if (!containerCli) missing.push('container');
  } else if (!docker) {
    missing.push('docker');
  }
  if (missing.length) {
    return record('linux', 'UNAVAILABLE', `missing ${missing.join(', ')}`);
  }
  if (runtime === 'container') {
    const status = probeDaemon('container', ['system', 'status']);
    if (!status.reachable) {
      return record('linux', 'UNAVAILABLE', `container runtime unreachable (${status.reason})`);
    }
  } else if (!dockerInfo.reachable) {
    return record('linux', 'UNAVAILABLE', `docker daemon unreachable (${dockerInfo.reason})`);
  }
  const parts = [`pnpm test:sandbox (${runtime})`];
  if (runtime !== 'container') {
    parts.push('pnpm ci:act');
    if (!act) parts.push('act: NOT FOUND — only the sandbox leg is runnable');
    else parts.push('pnpm ci:act:shard');
  }
  return record('linux', 'AVAILABLE', parts.join(', '));
}

function checkWindows(dockerInfo) {
  if (process.platform === 'win32') {
    return record('windows', 'AVAILABLE', 'native Windows host; run oem/run-ci.cmd directly');
  }
  const docker = commandPath('docker');
  if (!docker) return record('windows', 'UNAVAILABLE', 'docker not found, so no dockur/windows guest');
  if (!dockerInfo.reachable) {
    return record('windows', 'UNAVAILABLE', `docker daemon unreachable (${dockerInfo.reason}), so no dockur/windows guest`);
  }
  const kvm = checkDeviceRw('/dev/kvm');
  if (!kvm.ok) return record('windows', 'UNAVAILABLE', `${kvm.reason}; the dockur QEMU guest cannot boot`);
  const compose = path.join(__dirname, '..', 'docker', 'windows-vm', 'compose.yml');
  if (!fs.existsSync(compose)) return record('windows', 'UNAVAILABLE', `no ${path.relative(process.cwd(), compose)}`);
  const envFile = path.join(path.dirname(compose), '.env');
  if (!fs.existsSync(envFile)) {
    return record('windows', 'UNAVAILABLE', 'docker/windows-vm/.env missing; compose fails closed without the guest credential');
  }
  const blockers: string[] = [];
  const mem = memAvailableBytes();
  if (mem.bytes != null && mem.bytes < WINDOWS_RAM_FLOOR) {
    blockers.push(`only ${gib(mem.bytes)} allocatable, dockur/windows compose.yml requests ${gib(WINDOWS_RAM_FLOOR)}`);
  }
  const storageDir = process.env.WINDOWS_VM_STORAGE || path.join(os.homedir(), '.cache', 'konoha-windows-vm', 'storage');
  const disk = freeDiskBytes(storageDir);
  if (disk.bytes != null && disk.bytes < WINDOWS_DISK_FLOOR) {
    blockers.push(`only ${gib(disk.bytes)} free disk at ${storageDir}, dockur/windows compose.yml requests ${gib(WINDOWS_DISK_FLOOR)}`);
  }
  if (blockers.length) {
    const memErrNote = mem.reason ? ` (RAM check failed: ${mem.reason})` : '';
    return record('windows', 'BLOCKED', `${blockers.join('; ')}${memErrNote}. Free resources before running dockur/windows (compose.yml + oem/run-ci.cmd).`);
  }
  const ramNote = mem.bytes != null ? `${gib(mem.bytes)} RAM` : `RAM check failed: ${mem.reason}`;
  const diskNote = disk.bytes != null ? `, ${gib(disk.bytes)} free disk` : disk.reason ? `, disk check failed: ${disk.reason}` : '';
  return record('windows', 'AVAILABLE', `docker compose -f docker/windows-vm/compose.yml up -d, then oem/run-ci.cmd in the guest (${ramNote}${diskNote})`);
}

function checkMacos(dockerInfo) {
  if (process.platform === 'darwin') {
    const containerCli = commandPath('container');
    const detail = containerCli
      ? 'native host: KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox, and CI=true pnpm test'
      : 'native host: CI=true pnpm test (Apple container CLI not installed)';
    return record('macos', 'AVAILABLE', detail);
  }

  const containerCli = commandPath('container');
  if (containerCli) {
    const status = probeDaemon('container', ['system', 'status']);
    if (!status.reachable) {
      return record('macos', 'UNAVAILABLE', `Apple container runtime unreachable (${status.reason})`);
    }
    return record('macos', 'AVAILABLE', 'Apple container runtime present: KONOHA_SANDBOX_RUNTIME=container pnpm test:sandbox');
  }

  const blockers: string[] = [];
  const kvm = checkDeviceRw('/dev/kvm');
  if (!kvm.ok) blockers.push(kvm.reason);
  const cpu = cpuFlags();
  if (cpu.reason) blockers.push(`CPU flags unavailable (${cpu.reason})`);
  else if (cpu.flags && !cpu.flags.includes('avx2')) blockers.push('CPU has no AVX2');
  const tun = checkDeviceRw('/dev/net/tun');
  if (!tun.ok) blockers.push(tun.reason);
  const docker = commandPath('docker');
  if (!docker) blockers.push('docker missing');
  else if (!dockerInfo.reachable) blockers.push(`docker daemon unreachable (${dockerInfo.reason})`);

  const mem = memAvailableBytes();
  if (mem.reason) {
    blockers.push(`RAM check failed (${mem.reason})`);
  } else if (mem.bytes != null && mem.bytes < MACOS_RAM_FLOOR) {
    blockers.push(`only ${gib(mem.bytes)} allocatable, dockur/macos needs ${gib(MACOS_RAM_FLOOR)}`);
  }

  if (blockers.length) {
    return record(
      'macos',
      'BLOCKED',
      `${blockers.join('; ')}. dockur/macos cannot run here; proxy only: symlinked-HOME suites per docs/CI.md, not a native claim`
    );
  }
  return record('macos', 'AVAILABLE', 'dockur/macos prerequisites met; see docs/CI.md "Local macOS VM"');
}

try {
  const dockerInfo = commandPath('docker')
    ? probeDaemon('docker', ['info'])
    : { reachable: false, reason: 'docker not installed' };
  checkLinux(dockerInfo);
  checkWindows(dockerInfo);
  checkMacos(dockerInfo);
} catch (err) {
  record('preflight', 'ERROR', err instanceof Error ? err.message : String(err));
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ platform: process.platform, arch: process.arch, legs: results }, null, 2));
} else {
  console.log(`sandbox preflight — ${process.platform}/${process.arch}\n`);
  for (const item of results) {
    console.log(`  ${item.leg.toUpperCase().padEnd(8)} ${item.state}`);
    console.log(`           ${item.detail}\n`);
  }
  const blocked = results.filter(r => r.state !== 'AVAILABLE');
  console.log(
    blocked.length
      ? `UNAVAILABLE: ${blocked.map(b => b.leg).join(', ')}. A missing local leg is not a failed gate; docs/CI.md states which proxy applies.`
      : 'All three legs are runnable on this host.'
  );
}
