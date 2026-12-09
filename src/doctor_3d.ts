'use strict';

/**
 * src/doctor_3d.ts — Automated diagnostics and self-repair for the 3D toolchain.
 *
 * Probes:
 * 1. 3D Deterministic Generator (Three.js and Manifold-3D kernel packages).
 * 2. 3D Blender Refinement (Blender LTS binary and DCC-MCP bridge integration).
 * 3. 3D Output Directory (~/.konoha/3d-output writable check; auto-created on repair).
 * 4. 3D DCC-MCP Bridge (dcc-mcp-blender version).
 * 5. 3D GPU Acceleration (GPU compute and hardware telemetry via getGpuMetrics).
 */

import fs = require('fs');
import path = require('path');
import os = require('os');

type BlenderInstallerModule = typeof import('./mcp/three_asset/blender_installer') & {
  getCachedDccMcpVersion?: () => string | null;
};
type FormaEngineModule = typeof import('./mcp/three_asset/forma_engine');
type StorageManagerModule = typeof import('./mcp/three_asset/storage_manager');
type GpuTelemetryModule = typeof import('@konoha/kernel');

export interface ToolchainComponentState {
  installed: boolean;
  version: string | null;
  path?: string | null;
  ready_state: string;
}

export interface Doctor3DStatus {
  forma: {
    available: boolean;
    installed: boolean;
    mode: string;
    ready_state: string;
  };
  blender: ToolchainComponentState;
  dcc_mcp: ToolchainComponentState;
  output_root: string;
  output_root_exists: boolean;
  threeVer: string | null;
  manifoldVer: string | null;
}

export type DoctorRecordFn = (component: string, status: string, detail: string) => void;

function _findPackageVersion(startDir: string, pkgName: string): string | null {
  let cur = startDir;
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(cur, 'package.json');
    if (fs.existsSync(candidate)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { name?: string; version?: string };
        if (pkg.name === pkgName && pkg.version) return pkg.version;
      } catch (_) {
        // Ignore unreadable package.json
      }
    }
    cur = path.dirname(cur);
  }
  return null;
}

function resolvePackageVersion(pkgName: string): string | null {
  try {
    const directPath = require.resolve(pkgName);
    const ver = _findPackageVersion(path.dirname(directPath), pkgName);
    if (ver) return ver;
  } catch (_) {
    // Package not directly resolvable via require.resolve
  }

  for (const relPkg of ['../package.json', '../../package.json']) {
    try {
      const candidatePath = path.join(__dirname, relPkg);
      if (!fs.existsSync(candidatePath)) continue;
      const rootPkg = JSON.parse(fs.readFileSync(candidatePath, 'utf8')) as { dependencies?: Record<string, string> };
      if (rootPkg.dependencies && rootPkg.dependencies[pkgName]) {
        return rootPkg.dependencies[pkgName].replace(/^[\^~]/, '');
      }
    } catch (_) {
      // Root package.json unreadable or missing dependency
    }
  }

  return null;
}

function get3DStatus(): Doctor3DStatus {
  const threeVer = resolvePackageVersion('three');
  const manifoldVer = resolvePackageVersion('manifold-3d');
  let blender: { installed?: boolean; version?: string | null; path?: string | null; ready_state?: string } = {
    installed: false,
    version: null,
    path: null,
    ready_state: 'Unknown'
  };
  try {
    const installer = require('./mcp/three_asset/blender_installer') as BlenderInstallerModule;
    blender = installer.getBlenderStatus ? installer.getBlenderStatus() : { installed: false };
  } catch (_) {
    // blender_installer unavailable
  }

  let dcc: { installed?: boolean; version?: string | null; ready_state?: string } = {
    installed: false,
    version: null,
    ready_state: 'Unknown'
  };
  try {
    const installer = require('./mcp/three_asset/blender_installer') as BlenderInstallerModule;
    dcc = installer.getDccMcpStatus ? installer.getDccMcpStatus() : { installed: false };
  } catch (_) {
    // dcc_mcp unavailable
  }

  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const konohaHome = process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(home, '.konoha');
  let outputRoot = path.join(konohaHome, '3d-output');
  try {
    const storage = require('./mcp/three_asset/storage_manager') as StorageManagerModule;
    if (storage.getOutputRoot) {
      const root = storage.getOutputRoot();
      if (root) outputRoot = root;
    }
  } catch (_) {
    // storage_manager unavailable
  }

  let forma = {
    available: false,
    installed: false,
    mode: 'unavailable',
    ready_state: 'Unknown'
  };
  try {
    const formaMod = require('./mcp/three_asset/forma_engine') as FormaEngineModule;
    if (formaMod.getFormaStatus) {
      const f = formaMod.getFormaStatus();
      forma = { available: f.available, installed: f.installed, mode: f.mode, ready_state: f.ready_state };
    }
  } catch (_) {
    // forma_engine unavailable
  }

  return {
    forma,
    blender: {
      installed: Boolean(blender && blender.installed),
      version: (blender && blender.version) || null,
      path: (blender && blender.path) || null,
      ready_state: (blender && blender.ready_state) || 'Unknown'
    },
    dcc_mcp: {
      installed: Boolean(dcc && dcc.installed),
      version: (dcc && dcc.version) || null,
      ready_state: (dcc && dcc.ready_state) || 'Unknown'
    },
    output_root: outputRoot,
    output_root_exists: fs.existsSync(outputRoot),
    threeVer,
    manifoldVer
  };
}

function check3DToolchain(record: DoctorRecordFn, autoRepair = false): Doctor3DStatus {
  const status = get3DStatus();

  const formaNote = status.forma.available ? `forma-3d (${status.forma.mode})` : `forma-3d (${status.forma.ready_state})`;
  if (status.threeVer && status.manifoldVer) {
    record(
      '3D Deterministic Generator',
      'HEALTHY',
      `Stage-1 ${formaNote} + fallback (three@${status.threeVer}, manifold-3d@${status.manifoldVer})`
    );
  } else {
    record(
      '3D Deterministic Generator',
      'WARNING',
      `Stage-1 ${formaNote}; fallback three@${status.threeVer || 'missing'}, manifold-3d@${status.manifoldVer || 'missing'}`
    );
  }

  if (status.blender.installed && status.dcc_mcp.installed) {
    record(
      '3D Blender Refinement',
      'HEALTHY',
      `Blender ${status.blender.version} + dcc-mcp ${status.dcc_mcp.version}`
    );
  } else {
    record(
      '3D Blender Refinement',
      'NOT INSTALLED',
      `Blender ${status.blender.installed ? (status.blender.version || 'ok') : 'missing'}, dcc-mcp ${status.dcc_mcp.installed ? (status.dcc_mcp.version || 'ok') : 'missing'}`
    );
  }

  const outputDir = status.output_root;
  try {
    if (!fs.existsSync(outputDir)) {
      if (autoRepair) {
        fs.mkdirSync(outputDir, { recursive: true });
        record('3D Output Directory', 'REPAIRED', `Created missing directory: ${outputDir}`);
      } else {
        record('3D Output Directory', 'WARNING', `Directory does not exist: ${outputDir}`);
      }
    } else {
      fs.accessSync(outputDir, fs.constants.W_OK);
      record('3D Output Directory', 'HEALTHY', `Writable output directory: ${outputDir}`);
    }
  } catch (err) {
    record('3D Output Directory', 'WARNING', `Directory not writable: ${outputDir} (${(err as Error).message})`);
  }

  if (status.dcc_mcp.installed) {
    record('3D DCC-MCP Bridge', 'HEALTHY', `dcc-mcp-blender ${status.dcc_mcp.version}`);
  } else {
    let latestPyPi: string | null = null;
    try {
      const installer = require('./mcp/three_asset/blender_installer') as BlenderInstallerModule;
      latestPyPi = installer.getCachedDccMcpVersion ? installer.getCachedDccMcpVersion() : null;
    } catch (_) {
      // getCachedDccMcpVersion unavailable
    }
    record('3D DCC-MCP Bridge', 'WARNING', `dcc-mcp-blender not installed${latestPyPi ? ` (latest PyPI: ${latestPyPi})` : ''}`);
  }

  try {
    const { getGpuMetrics } = require('@konoha/kernel') as GpuTelemetryModule;
    const metrics = getGpuMetrics() as { devices?: Array<{ name?: string; vendor?: string }>; compute_mode?: string };
    const gpuDevices = Array.isArray(metrics?.devices) ? metrics.devices : [];
    if (gpuDevices.length > 0) {
      const summary = gpuDevices.map((d) => `${d.name || 'GPU'} (${d.vendor || 'Unknown'})`).join(', ');
      record('3D GPU Acceleration', 'HEALTHY', `GPU available: ${summary}`);
    } else {
      record('3D GPU Acceleration', 'HEALTHY', `CPU compute mode active (${metrics?.compute_mode || 'cpu'}; software rasterizer)`);
    }
  } catch (err) {
    record('3D GPU Acceleration', 'WARNING', `GPU telemetry error: ${(err as Error).message}`);
  }

  return status;
}

function record3DChecks(record: DoctorRecordFn): Doctor3DStatus {
  return check3DToolchain(record, false);
}

export {
  check3DToolchain,
  record3DChecks,
  get3DStatus
};
