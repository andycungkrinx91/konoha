/**
 * GPU & iGPU Auto-Detection and Stage Compute Selector for Yamanaka 3D & Studio Subsystems.
 * Supports Auto-Detect, Force Discrete GPU, Force iGPU (with CPU fallback), and Force CPU.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { swallow } from '../../swallowed_error';

export type ComputeMode = 'auto' | 'gpu' | 'igpu' | 'cpu';
export type EffectiveComputeMode = 'gpu' | 'igpu' | 'cpu';

export interface ComputeHardwareInfo {
  hasGpu: boolean;
  hasIgpu: boolean;
  hasNvenc: boolean;
  detectedBackends: string[];
  primaryBackend: string;
  gpuName: string | null;
  igpuName: string | null;
  renderModesSupported: EffectiveComputeMode[];
  recommendedMode: EffectiveComputeMode;
  details: Record<string, unknown>;
  [key: string]: unknown;
}

export interface StageComputeResult {
  requestedMode: string;
  effectiveMode: EffectiveComputeMode;
  backend: string;
  autoFallbackApplied: boolean;
  fallbackReason: string | null;
  preferredBackend: string | null;
  preferredBackendApplied: boolean;
  [key: string]: unknown;
}

export const COMPUTE_MODES: readonly string[] = Object.freeze(['auto', 'gpu', 'igpu', 'cpu']);
export const GPU_BACKENDS: readonly string[] = Object.freeze(['OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI']);

const INTEL_IGPU_RE = /\b(uhd|iris|hd graphics|arc(?:\s+graphics)?|xe\s+graphics|integrated)\b/i;
const INTEL_DISCRETE_ARC_RE = /\barc\s+[ab]\d{3}/i;
const AMD_IGPU_RE = /\b(cezanne|renoir|lucienne|barcelo|rembrandt|phoenix|hawk\s*point|strix|picasso|raven|raphael|granite|mendocino|van\s*gogh|yellow\s*carp|vega|radeon\s+graphics|apu|integrated)\b/i;
const AMD_DISCRETE_RE = /\b(radeon\s+rx|radeon\s+pro|instinct|w\d{4})\b/i;
const NVIDIA_DISCRETE_RE = /\b(nvidia|geforce|quadro|tesla|rtx|gtx)\b/i;
const TWO_GIB = 2 * 1024 * 1024 * 1024;

function runProbe(cmd: string, args: string[], timeout = 2000): string | null {
  try {
    const res = spawnSync(cmd, args, {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    if (res.error || res.status !== 0 || !res.stdout) return null;
    const trimmed = res.stdout.trim();
    return trimmed || null;
  } catch (err) {
    swallow(err, `compute_selector#probe:${cmd}`);
    return null;
  }
}

function detectNvidia(): string | null {
  const out = runProbe('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader']);
  if (!out) return null;
  const names = out.split('\n').map((s) => s.trim()).filter(Boolean);
  return names.length > 0 ? names[0] : null;
}

function detectAmdDiscrete(): string | null {
  const out = runProbe('rocm-smi', ['--showproductname']);
  if (out && !out.includes('not found')) {
    return 'AMD Radeon ROCm Device';
  }
  return null;
}

function cleanPciModelName(raw: string): string {
  return raw
    .replace(/\s*\[[0-9a-f]{4}:[0-9a-f]{4}\]/gi, '')
    .replace(/\s*\(rev\s+[0-9a-f]+\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyLinuxLspciOutput(lspciOut: string | null): { igpuName: string | null; discreteAmdName: string | null } {
  if (!lspciOut) return { igpuName: null, discreteAmdName: null };
  let igpuName: string | null = null;
  let discreteAmdName: string | null = null;

  for (const rawLine of lspciOut.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/(?:VGA compatible controller|3D controller|Display controller)/i.test(line)) continue;
    const colonIdx = line.indexOf(']: ');
    const fallbackIdx = colonIdx !== -1 ? colonIdx + 3 : line.indexOf(': ') + 2;
    if (fallbackIdx < 2) continue;
    const desc = cleanPciModelName(line.slice(fallbackIdx));
    const isIntel = /\bintel\b/i.test(desc) || /\[8086:[0-9a-f]{4}\]/i.test(line);
    const isAmd = /\b(amd|ati|advanced micro devices)\b/i.test(desc) || /\[1002:[0-9a-f]{4}\]/i.test(line);

    if (isIntel && (INTEL_IGPU_RE.test(desc) || !INTEL_DISCRETE_ARC_RE.test(desc))) {
      if (!igpuName) igpuName = desc;
    } else if (isAmd) {
      if (AMD_IGPU_RE.test(desc) && !AMD_DISCRETE_RE.test(desc)) {
        if (!igpuName) igpuName = desc;
      } else if (AMD_DISCRETE_RE.test(desc) && !discreteAmdName) {
        discreteAmdName = desc;
      }
    }
  }
  return { igpuName, discreteAmdName };
}

function readSysfsText(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath, 'utf8').trim() || null;
  } catch (err) {
    swallow(err, 'compute_selector#readSysfs');
    return null;
  }
}

function classifyDrmCard(drmRoot: string, card: string, hasDiscreteAmd: boolean): string | null {
  const devDir = path.join(drmRoot, card, 'device');
  const vendorId = (readSysfsText(path.join(devDir, 'vendor')) || '').toLowerCase();
  if (vendorId === '0x8086') {
    return `Intel Integrated Graphics (${card})`;
  }
  if (vendorId !== '0x1002' || hasDiscreteAmd) return null;
  const bootVga = readSysfsText(path.join(devDir, 'boot_vga'));
  const vramRaw = readSysfsText(path.join(devDir, 'mem_info_vram_total'));
  const vramBytes = vramRaw ? Number(vramRaw) : null;
  const looksIntegrated = bootVga === '1' || vramBytes === null || (Number.isFinite(vramBytes) && vramBytes <= TWO_GIB);
  return looksIntegrated ? `AMD Radeon Integrated (${card})` : null;
}

function detectLinuxIgpu(hasDiscreteAmd: boolean): { hasIgpu: boolean; igpuName: string | null } {
  if (os.platform() !== 'linux') return { hasIgpu: false, igpuName: null };
  const lspciOut = runProbe('lspci', ['-nn'], 2000);
  const parsed = classifyLinuxLspciOutput(lspciOut);
  if (parsed.igpuName) {
    return { hasIgpu: true, igpuName: parsed.igpuName };
  }

  try {
    const drmRoot = '/sys/class/drm';
    if (!fs.existsSync(drmRoot)) return { hasIgpu: false, igpuName: null };
    const cards = fs.readdirSync(drmRoot).filter((n) => /^card\d+$/.test(n)).sort();
    for (const card of cards) {
      const igpuName = classifyDrmCard(drmRoot, card, hasDiscreteAmd);
      if (igpuName) return { hasIgpu: true, igpuName };
    }
  } catch (err) {
    swallow(err, 'compute_selector#detectLinuxDrm');
  }
  return { hasIgpu: false, igpuName: null };
}

function detectDarwinAdapters(): { hasGpu: boolean; hasIgpu: boolean; gpuName: string | null; igpuName: string | null } {
  if (os.platform() !== 'darwin') {
    return { hasGpu: false, hasIgpu: false, gpuName: null, igpuName: null };
  }
  const brand = runProbe('sysctl', ['-n', 'machdep.cpu.brand_string']) || os.cpus()[0]?.model || 'Apple Silicon GPU';
  const isAppleSilicon = /apple/i.test(brand) || os.arch() === 'arm64';
  if (isAppleSilicon) {
    return { hasGpu: true, hasIgpu: true, gpuName: brand, igpuName: brand };
  }
  const spOut = runProbe('system_profiler', ['SPDisplaysDataType'], 3000);
  if (spOut && /intel.*(?:uhd|iris|hd graphics)/i.test(spOut)) {
    const match = spOut.match(/Chipset Model:\s*(.+)/i);
    const name = match ? match[1].trim() : 'Intel Integrated Graphics';
    return { hasGpu: false, hasIgpu: true, gpuName: null, igpuName: name };
  }
  return { hasGpu: true, hasIgpu: false, gpuName: brand, igpuName: null };
}

function classifyWindowsRow(row: unknown): { kind: 'nvidia' | 'amd' | 'igpu'; name: string } | null {
  if (!row || typeof row !== 'object') return null;
  const rec = row as Record<string, unknown>;
  const name = String(rec.Name || rec.name || '').trim();
  const pnp = String(rec.PNPDeviceID || rec.pnpDeviceId || '');
  if (!name) return null;

  if (NVIDIA_DISCRETE_RE.test(name) || /VEN_10DE/i.test(pnp)) {
    return { kind: 'nvidia', name };
  }
  if ((/intel/i.test(name) || /VEN_8086/i.test(pnp)) && !INTEL_DISCRETE_ARC_RE.test(name)) {
    return { kind: 'igpu', name };
  }
  if (/amd|radeon/i.test(name) || /VEN_1002/i.test(pnp)) {
    return { kind: AMD_DISCRETE_RE.test(name) ? 'amd' : 'igpu', name };
  }
  return null;
}

export function parseWindowsVideoControllers(rawJson: string | null): {
  discreteName: string | null;
  discreteVendor: 'nvidia' | 'amd' | null;
  igpuName: string | null;
} {
  if (!rawJson) return { discreteName: null, discreteVendor: null, igpuName: null };
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    let discreteName: string | null = null;
    let discreteVendor: 'nvidia' | 'amd' | null = null;
    let igpuName: string | null = null;

    for (const row of rows) {
      const classified = classifyWindowsRow(row);
      if (!classified) continue;
      if (classified.kind === 'igpu' && !igpuName) {
        igpuName = classified.name;
      } else if (classified.kind !== 'igpu' && !discreteName) {
        discreteName = classified.name;
        discreteVendor = classified.kind;
      }
    }
    return { discreteName, discreteVendor, igpuName };
  } catch (err) {
    swallow(err, 'compute_selector#parseWindowsAdapters');
    return { discreteName: null, discreteVendor: null, igpuName: null };
  }
}

function detectWindowsAdapters(): { discreteName: string | null; discreteVendor: 'nvidia' | 'amd' | null; igpuName: string | null } {
  if (os.platform() !== 'win32') return { discreteName: null, discreteVendor: null, igpuName: null };
  const out = runProbe('powershell', [
    '-NoProfile',
    '-Command',
    '@(Get-CimInstance Win32_VideoController | Select-Object Name,PNPDeviceID) | ConvertTo-Json -Compress'
  ], 4000);
  return parseWindowsVideoControllers(out);
}

function buildSupportedModes(hasGpu: boolean, hasIgpu: boolean): EffectiveComputeMode[] {
  const modes: EffectiveComputeMode[] = [];
  if (hasGpu) modes.push('gpu');
  if (hasIgpu) modes.push('igpu');
  modes.push('cpu');
  return modes;
}

function resolveOverrideHardware(overrides: Record<string, unknown>): ComputeHardwareInfo {
  const hasGpu = Boolean(overrides.hasGpu);
  const hasIgpu = Boolean(overrides.hasIgpu);
  const primaryBackend = overrides.primaryBackend
    ? String(overrides.primaryBackend)
    : (hasGpu ? 'CUDA' : hasIgpu ? 'IGPU' : 'CPU');
  const gpuName = hasGpu ? String(overrides.gpuName || 'Simulated GPU Device') : null;
  const igpuName = hasIgpu ? String(overrides.igpuName || 'Simulated Integrated GPU') : null;

  const defaultBackends: string[] = [];
  if (hasGpu) defaultBackends.push(primaryBackend);
  if (hasIgpu && !defaultBackends.includes('IGPU')) defaultBackends.push('IGPU');
  if (!defaultBackends.includes('CPU')) defaultBackends.push('CPU');

  const detectedBackends = Array.isArray(overrides.detectedBackends)
    ? (overrides.detectedBackends as string[])
    : defaultBackends;
  const hasNvenc = overrides.hasNvenc !== undefined
    ? Boolean(overrides.hasNvenc)
    : (hasGpu && ['CUDA', 'OPTIX'].includes(primaryBackend.toUpperCase()));
  const renderModesSupported = buildSupportedModes(hasGpu, hasIgpu);
  const recommendedMode: EffectiveComputeMode = hasGpu ? 'gpu' : hasIgpu ? 'igpu' : 'cpu';

  return {
    hasGpu,
    hasIgpu,
    hasNvenc,
    detectedBackends,
    primaryBackend,
    gpuName,
    igpuName,
    renderModesSupported,
    recommendedMode,
    details: (overrides.details as Record<string, unknown>) || {}
  };
}

export function detectComputeHardware(overrides: Record<string, unknown> = {}): ComputeHardwareInfo {
  if (overrides.hasGpu !== undefined || overrides.hasIgpu !== undefined) {
    return resolveOverrideHardware(overrides);
  }

  if (process.env.KONOHA_FORCE_CPU === '1' || process.env.KONOHA_FORCE_CPU === 'true') {
    return {
      hasGpu: false,
      hasIgpu: false,
      hasNvenc: false,
      detectedBackends: ['CPU'],
      primaryBackend: 'CPU',
      gpuName: null,
      igpuName: null,
      renderModesSupported: ['cpu'],
      recommendedMode: 'cpu',
      details: { forcedByEnv: true }
    };
  }

  const platform = os.platform();
  const backends: string[] = [];
  let gpuName: string | null = null;
  let igpuName: string | null = null;
  let hasNvenc = false;

  const darwin = detectDarwinAdapters();
  if (darwin.hasGpu) {
    backends.push('METAL');
    gpuName = darwin.gpuName;
  }
  if (darwin.hasIgpu) {
    igpuName = darwin.igpuName;
  }

  const nvidiaGpu = detectNvidia();
  if (nvidiaGpu) {
    gpuName = nvidiaGpu;
    hasNvenc = true;
    backends.push('OPTIX', 'CUDA');
  } else {
    const amdGpu = detectAmdDiscrete();
    if (amdGpu) {
      gpuName = amdGpu;
      backends.push('HIP');
    }
  }

  if (platform === 'linux') {
    const linuxIgpu = detectLinuxIgpu(backends.includes('HIP'));
    if (linuxIgpu.hasIgpu) {
      igpuName = linuxIgpu.igpuName;
    }
  } else if (platform === 'win32') {
    const win = detectWindowsAdapters();
    if (!gpuName && win.discreteName) {
      gpuName = win.discreteName;
      if (win.discreteVendor === 'nvidia') {
        hasNvenc = true;
        backends.push('OPTIX', 'CUDA');
      } else if (win.discreteVendor === 'amd') {
        backends.push('HIP');
      }
    }
    if (!igpuName && win.igpuName) {
      igpuName = win.igpuName;
    }
  }

  const hasGpu = backends.length > 0;
  const hasIgpu = Boolean(igpuName);
  if (hasIgpu && !backends.includes('IGPU')) {
    backends.push('IGPU');
  }
  backends.push('CPU');

  const renderModesSupported = buildSupportedModes(hasGpu, hasIgpu);
  const recommendedMode: EffectiveComputeMode = hasGpu ? 'gpu' : hasIgpu ? 'igpu' : 'cpu';

  return {
    hasGpu,
    hasIgpu,
    hasNvenc,
    detectedBackends: backends,
    primaryBackend: hasGpu ? backends[0] : hasIgpu ? 'IGPU' : 'CPU',
    gpuName: hasGpu ? gpuName : null,
    igpuName: hasIgpu ? igpuName : null,
    renderModesSupported,
    recommendedMode,
    details: {
      platform,
      arch: os.arch(),
      cpuCount: os.cpus().length,
      memoryTotalMb: Math.round(os.totalmem() / (1024 * 1024))
    }
  };
}

export function normalizeGpuBackend(backend: unknown): string | null {
  if (!backend) return null;
  const upper = String(backend).trim().toUpperCase();
  return GPU_BACKENDS.includes(upper) ? upper : null;
}

function makeResult(
  reqMode: string,
  effMode: EffectiveComputeMode,
  backend: string,
  options: Record<string, unknown> = {}
): StageComputeResult {
  return {
    requestedMode: reqMode,
    effectiveMode: effMode,
    backend,
    autoFallbackApplied: Boolean(options.autoFallbackApplied),
    fallbackReason: options.fallbackReason ? String(options.fallbackReason) : null,
    preferredBackend: options.preferredBackend ? String(options.preferredBackend) : null,
    preferredBackendApplied: Boolean(options.preferredBackendApplied)
  };
}

export function resolveStageCompute(
  requestedMode = 'auto',
  options: Record<string, unknown> = {}
): StageComputeResult {
  const normRequested = String(requestedMode || 'auto').trim().toLowerCase();
  const preferredBackend = normalizeGpuBackend(options.preferredBackend);
  const hardware = detectComputeHardware((options.hardwareOverrides || {}) as Record<string, unknown>);

  if (normRequested === 'cpu') {
    return makeResult('cpu', 'cpu', 'CPU', { preferredBackend });
  }

  if (normRequested === 'igpu') {
    if (hardware.hasIgpu) {
      return makeResult('igpu', 'igpu', 'IGPU', { preferredBackend });
    }
    if (hardware.hasGpu) {
      return makeResult('igpu', 'gpu', preferredBackend || hardware.primaryBackend, {
        autoFallbackApplied: true,
        fallbackReason: 'No dedicated iGPU detected; automatically fell back to GPU execution',
        preferredBackend,
        preferredBackendApplied: Boolean(preferredBackend)
      });
    }
    return makeResult('igpu', 'cpu', 'CPU', {
      autoFallbackApplied: true,
      fallbackReason: 'No compatible iGPU or GPU hardware detected; automatically fell back to CPU execution',
      preferredBackend
    });
  }

  if (normRequested === 'gpu') {
    if (hardware.hasGpu) {
      if (preferredBackend) {
        return makeResult('gpu', 'gpu', preferredBackend, {
          preferredBackend,
          preferredBackendApplied: true
        });
      }
      return makeResult('gpu', 'gpu', hardware.primaryBackend, { preferredBackend });
    }
    if (hardware.hasIgpu) {
      return makeResult('gpu', 'igpu', 'IGPU', {
        autoFallbackApplied: true,
        fallbackReason: 'No discrete GPU detected; automatically fell back to integrated GPU (iGPU) execution',
        preferredBackend
      });
    }
    return makeResult('gpu', 'cpu', 'CPU', {
      autoFallbackApplied: true,
      fallbackReason: 'No compatible GPU hardware detected; automatically fell back to CPU execution',
      preferredBackend
    });
  }

  if (hardware.hasGpu) {
    if (preferredBackend) {
      return makeResult('auto', 'gpu', preferredBackend, {
        preferredBackend,
        preferredBackendApplied: true
      });
    }
    return makeResult('auto', 'gpu', hardware.primaryBackend, { preferredBackend });
  }

  if (hardware.hasIgpu) {
    return makeResult('auto', 'igpu', 'IGPU', { preferredBackend });
  }

  return makeResult('auto', 'cpu', 'CPU', { preferredBackend });
}
