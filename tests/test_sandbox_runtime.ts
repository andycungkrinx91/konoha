#!/usr/bin/env node
'use strict';

// The sandbox can run on Docker or on Apple's `container`. The argv is the same
// on both, but the engine, its liveness probe, and its volume lifecycle differ,
// and a green run has to name the engine that produced it.

const assert = require('assert');
const path = require('path');
const { sandboxPlan, RUNTIMES, VOLUMES } = require('../scripts/sandbox.ts');

const root = path.join('/tmp', 'konoha-sandbox-root');

const docker = sandboxPlan('docker', { repoRoot: root });
const apple = sandboxPlan('container', { repoRoot: root });

assert.strictEqual(docker.bin, 'docker');
assert.deepStrictEqual(docker.probe, ['info']);
assert.ok(/Docker/.test(docker.startHint), 'docker hint must name Docker');

assert.strictEqual(apple.bin, 'container');
assert.deepStrictEqual(apple.probe, ['system', 'status'], 'container is alive when its services answer');
assert.ok(/container system start/.test(apple.startHint), 'container hint must name the start command');
assert.ok(/apple\/container\/releases/.test(apple.installHint), 'a missing CLI must point at the installer');

assert.deepStrictEqual(Object.keys(RUNTIMES).sort(), ['container', 'docker']);

// One image, one entrypoint, one argument list: the only argv difference is the
// container VM's memory floor, because every `container` VM defaults to 1 GiB.
const stripMemory = (args) => {
  const copy = [...args];
  const at = copy.indexOf('--memory');
  if (at !== -1) copy.splice(at, 2);
  return copy;
};
assert.deepStrictEqual(stripMemory(apple.steps[1]), docker.steps[1], 'mounts, env, and mode are identical');
assert.strictEqual(apple.steps[1][apple.steps[1].indexOf('--memory') + 1], '4g');
assert.ok(!docker.steps[1].includes('--memory'), 'Docker inherits the daemon VM; no per-run cap');

const bigger = sandboxPlan('container', { repoRoot: root, env: { KONOHA_SANDBOX_MEMORY: '16g' } });
assert.strictEqual(bigger.steps[1][bigger.steps[1].indexOf('--memory') + 1], '16g', 'a host may raise the cap');

const [buildArgs, runArgs] = docker.steps;
assert.deepStrictEqual(buildArgs, ['build', '-f', 'docker/sandbox.Dockerfile', '-t', 'konoha-sandbox:local', '.']);

assert.deepStrictEqual(runArgs.slice(0, 2), ['run', '--rm']);
assert.ok(runArgs.includes(`${root}:/src:ro`), 'the repo must be read-only inside the container');
assert.ok(runArgs.includes(`${VOLUMES[0]}:/pnpm-store`));
assert.ok(runArgs.includes(`${VOLUMES[1]}:/ms-playwright`));
assert.ok(runArgs.includes('KONOHA_TEST_SANDBOX=1'), 'the guard marker must be set inside the container');
assert.ok(runArgs.includes('KONOHA_TEST_TIMEOUT=3600000'), 'default 3600s test timeout must be set inside the container');
assert.strictEqual(runArgs[runArgs.length - 1], 'full', 'the default mode is the full gate');

const lintOnly = sandboxPlan('container', { repoRoot: root, mode: 'lint', build: false });
assert.strictEqual(lintOnly.steps.length, 1, '--no-build skips the image build');
assert.strictEqual(lintOnly.steps[0].at(-1), 'lint');

const dockerSharded = sandboxPlan('docker', { repoRoot: root, build: false, shard: '2/8' });
const appleSharded = sandboxPlan('container', {
  repoRoot: root,
  build: false,
  env: { KONOHA_TEST_SHARD: '2/8' }
});
assert.ok(dockerSharded.steps[0].includes('KONOHA_TEST_SHARD=2/8'), '--shard forwards KONOHA_TEST_SHARD');
assert.ok(dockerSharded.steps[0].includes('KONOHA_SHARD_TIMEOUT=3600000'), '--shard forwards default 3600s KONOHA_SHARD_TIMEOUT');
assert.deepStrictEqual(
  stripMemory(appleSharded.steps[0]),
  dockerSharded.steps[0],
  'sharded sandbox argv stays identical across docker and container'
);
assert.throws(
  () => sandboxPlan('docker', { repoRoot: root, shard: '9/8' }),
  /shard index/,
  'out-of-range shard must fail closed'
);

assert.throws(() => sandboxPlan('podman'), /unknown sandbox runtime/, 'an unlisted engine must not be guessed');

console.log('test_sandbox_runtime: PASS');
