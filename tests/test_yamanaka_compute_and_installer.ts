#!/usr/bin/env node
'use strict';

/**
 * tests/test_yamanaka_compute_and_installer.ts
 *
 * Verifies:
 * 1. GPU Auto-Detection & Stage Compute Selector (Force GPU + Auto CPU Fallback + Backend Pinning).
 * 2. Headless Forma 3D (forma-3d / forma-mcp) status & Doctor 3D surface (zero Blender).
 */

const assert = require('assert');
const { detectComputeHardware, resolveStageCompute } = require('../dist/src/mcp/three_asset/compute_selector');
const { getFormaStatus } = require('../dist/src/mcp/three_asset/forma_engine');
const { get3DStatus } = require('../dist/src/doctor_3d');

console.log('Running test_yamanaka_compute_and_installer.ts...');

// --- 1. Compute Hardware Detection & Fallback Modes ---
console.log('\n--- 1. Testing GPU Auto-Detection & Compute Resolution ---');
const hw = detectComputeHardware();
assert.strictEqual(typeof hw.hasGpu, 'boolean');
assert.ok(Array.isArray(hw.detectedBackends));
console.log(`  Hardware detected: hasGpu=${hw.hasGpu}, primaryBackend=${hw.primaryBackend}`);

const autoRes = resolveStageCompute('auto');
assert.strictEqual(autoRes.requestedMode, 'auto');
assert.strictEqual(autoRes.autoFallbackApplied, false);
console.log(`  ✓ Auto mode resolved to: ${autoRes.effectiveMode} (${autoRes.backend})`);

const cpuRes = resolveStageCompute('cpu');
assert.strictEqual(cpuRes.requestedMode, 'cpu');
assert.strictEqual(cpuRes.effectiveMode, 'cpu');
assert.strictEqual(cpuRes.autoFallbackApplied, false);
console.log('  ✓ Force CPU mode resolved strictly to CPU.');

const forcedGpuFallback = resolveStageCompute('gpu', {
  hardwareOverrides: { hasGpu: false }
});
assert.strictEqual(forcedGpuFallback.requestedMode, 'gpu');
assert.strictEqual(forcedGpuFallback.effectiveMode, 'cpu', 'Must fall back to CPU when no GPU is present');
assert.strictEqual(forcedGpuFallback.autoFallbackApplied, true, 'autoFallbackApplied flag must be true');
assert.ok(forcedGpuFallback.fallbackReason.includes('automatically fell back to CPU'), 'Must include fallback reason');
console.log('  ✓ Force GPU on CPU-only host triggered seamless automatic CPU fallback without failing.');

const forcedGpuSuccess = resolveStageCompute('gpu', {
  hardwareOverrides: { hasGpu: true, primaryBackend: 'CUDA' }
});
assert.strictEqual(forcedGpuSuccess.requestedMode, 'gpu');
assert.strictEqual(forcedGpuSuccess.effectiveMode, 'gpu');
assert.strictEqual(forcedGpuSuccess.backend, 'CUDA');
assert.strictEqual(forcedGpuSuccess.autoFallbackApplied, false);
console.log('  ✓ Force GPU on GPU-capable host resolved to GPU.');

const unpinned = resolveStageCompute('gpu', {
  hardwareOverrides: { hasGpu: true, primaryBackend: 'OPTIX' }
});
assert.strictEqual(unpinned.backend, 'OPTIX', 'default policy keeps the probed primary backend');
assert.strictEqual(unpinned.preferredBackendApplied, false);
const pinned = resolveStageCompute('gpu', {
  hardwareOverrides: { hasGpu: true, primaryBackend: 'OPTIX' },
  preferredBackend: 'cuda'
});
assert.strictEqual(pinned.backend, 'CUDA', 'an explicit preferredBackend pins the backend');
assert.strictEqual(pinned.preferredBackendApplied, true);
assert.strictEqual(pinned.effectiveMode, 'gpu');
const pinnedAuto = resolveStageCompute('auto', {
  hardwareOverrides: { hasGpu: true, primaryBackend: 'OPTIX' },
  preferredBackend: 'CUDA'
});
assert.strictEqual(pinnedAuto.backend, 'CUDA', 'the pin applies in auto mode too');
const pinnedCpuHost = resolveStageCompute('gpu', {
  hardwareOverrides: { hasGpu: false },
  preferredBackend: 'CUDA'
});
assert.strictEqual(pinnedCpuHost.backend, 'CPU', 'a pin cannot invent a GPU on a CPU-only host');
assert.strictEqual(pinnedCpuHost.preferredBackendApplied, false);
const bogusPin = resolveStageCompute('gpu', {
  hardwareOverrides: { hasGpu: true, primaryBackend: 'OPTIX' },
  preferredBackend: 'NOT_A_BACKEND'
});
assert.strictEqual(bogusPin.backend, 'OPTIX', 'an invalid pin falls back to the default policy');
console.log('  ✓ options.preferredBackend pins a backend per call without changing the default policy.');

// --- 2. Headless Forma 3D Status & Zero-Blender Doctor Surface ---
console.log('\n--- 2. Testing Headless Forma 3D Status ---');
const formaStatus = getFormaStatus();
assert.strictEqual(typeof formaStatus.available, 'boolean');
assert.strictEqual(typeof formaStatus.ready_state, 'string');
const doctor3d = get3DStatus();
assert.ok(doctor3d.forma && typeof doctor3d.forma.available === 'boolean');
assert.strictEqual('blender' in doctor3d, false, 'Doctor3DStatus must not expose legacy blender field');
assert.strictEqual('dcc_mcp' in doctor3d, false, 'Doctor3DStatus must not expose legacy dcc_mcp field');
console.log('  ✓ Headless Forma 3D & Doctor 3D status verified with zero Blender dependency.');

console.log('\n✔ All Yamanaka compute & headless Forma 3D tests passed 100%!\n');
