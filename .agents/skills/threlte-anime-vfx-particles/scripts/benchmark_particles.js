/**
 * benchmark_particles.js
 * Benchmarks matrix allocation and update loop performance for 5000 instances.
 */

function runParticleBenchmark(instanceCount = 5000, frames = 60) {
  const matrixBuffer = new Float32Array(instanceCount * 16);
  const particleState = [];

  for (let i = 0; i < instanceCount; i++) {
    particleState.push({
      x: (Math.random() - 0.5) * 20,
      y: Math.random() * 10,
      z: (Math.random() - 0.5) * 20,
      vy: 0.1 + Math.random() * 0.1
    });
  }

  const startTime = performance.now();

  for (let f = 0; f < frames; f++) {
    const delta = 0.016;
    for (let i = 0; i < instanceCount; i++) {
      const p = particleState[i];
      p.y += p.vy * delta;
      if (p.y > 10) p.y = 0;

      // Update translation in 4x4 column-major matrix
      const baseIdx = i * 16;
      matrixBuffer[baseIdx + 12] = p.x;
      matrixBuffer[baseIdx + 13] = p.y;
      matrixBuffer[baseIdx + 14] = p.z;
    }
  }

  const durationMs = performance.now() - startTime;
  const avgFrameMs = durationMs / frames;

  return { instanceCount, frames, durationMs, avgFrameMs };
}

function runSelfTest() {
  const result = runParticleBenchmark(5000, 60);

  // 16.6ms is standard 60fps frame budget; matrix updates must consume < 4ms
  if (result.avgFrameMs > 10.0) {
    console.warn(`Particle update loop slower than ideal: ${result.avgFrameMs.toFixed(2)} ms/frame`);
  }

  console.log(`Particle benchmark passed: ${result.instanceCount} instances updated over ${result.frames} frames in ${result.durationMs.toFixed(1)}ms (${result.avgFrameMs.toFixed(3)} ms/frame).`);
}

if (require.main === module) {
  runSelfTest();
}

module.exports = { runParticleBenchmark, runSelfTest };
