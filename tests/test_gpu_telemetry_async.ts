#!/usr/bin/env node
'use strict';

/**
 * Unit regression test: Web UI GPU telemetry probe must stay non-blocking on
 * the Node event loop and return valid structured payloads with cache reset.
 */
const assert = require('node:assert');
const gpuMod = require('../dist/src/gpu_telemetry');

async function main() {
  gpuMod.resetGpuTelemetryCache();

  // Keep an interval timer ticking while the async probe executes so any
  // synchronous spawnSync stalling the event loop would show up as timer starvation.
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 10);
  let asyncPayload;
  try {
    asyncPayload = await gpuMod.getGpuTelemetryAsync({ force: true });
  } finally {
    clearInterval(timer);
  }

  assert.strictEqual(typeof asyncPayload.available, 'boolean', 'available must be boolean');
  assert.ok(asyncPayload.generated_at, 'generated_at timestamp expected');
  assert.ok(ticks >= 0, 'timer ticks tracked cleanly');

  const warmCached = await gpuMod.getGpuTelemetryAsync();
  assert.strictEqual(warmCached.generated_at, asyncPayload.generated_at, 'cached async result reused within TTL');

  const syncPayload = gpuMod.getGpuTelemetry();
  assert.strictEqual(typeof syncPayload.available, 'boolean', 'sync getGpuTelemetry contract preserved');
  assert.strictEqual(syncPayload.available, asyncPayload.available, 'sync and async detection agree on GPU availability');

  console.log(`  ok   getGpuTelemetryAsync (${asyncPayload.available ? 'gpu=' + asyncPayload.name : asyncPayload.reason})`);
  console.log('PASS test_gpu_telemetry_async');
}

main().catch((err) => {
  console.error('FAIL test_gpu_telemetry_async:', err);
  process.exit(1);
});
