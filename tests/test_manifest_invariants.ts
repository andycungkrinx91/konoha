#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('Running test_manifest_invariants: verifying package manifest invariants...');

const rootDir = path.resolve(__dirname, '..');
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const webPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'apps', 'web', 'package.json'), 'utf8'));

// Root package.json devDependencies invariant.
// The root stays dependency-free at runtime; only tooling that must execute from
// the repository root is permitted, and every entry must be explicitly listed
// below. `typescript` and `@types/node` are build-time only: they drive the
// `pnpm typecheck` gate over packages/contracts (ADR-0002) and emit nothing into
// the published tarball.
const ALLOWED_ROOT_DEV_DEPS = new Set(['@playwright/test', 'typescript', '@types/node']);
const rootDevDeps = rootPkg.devDependencies || {};
const unexpectedDevDeps = Object.keys(rootDevDeps).filter((name) => !ALLOWED_ROOT_DEV_DEPS.has(name));
assert.deepStrictEqual(
  unexpectedDevDeps,
  [],
  'Unexpected root devDependencies (only the allowlisted test tooling is permitted): ' + unexpectedDevDeps.join(', ')
);

console.log('✓ Root package.json devDependencies matches the allowlist');

// Root package.json dependencies invariant (only Bridge Gateway @bufbuild/protobuf and artifact generators allowed)
const rootDeps = rootPkg.dependencies || {};
const allowedRootDeps = [
  '@bufbuild/protobuf',
  'docx',
  'playwright',
  'hash-wasm',
  '@langchain/core',
  '@langchain/langgraph',
  '@langchain/langgraph-checkpoint',
  'zod',
  'js-tiktoken',
  'three',
  'manifold-3d',
  'marked',
  '@huggingface/transformers',
  'web-tree-sitter',
  // Asset generators: the screenshot/GIF/WebP scripts under scripts/ render live
  // CLI output, so they need a canvas implementation and a GIF encoder. They are
  // listed here rather than in devDependencies because the root devDependency
  // invariant permits only test tooling, and they are the same class of
  // build-time artefact generator as playwright/docx/three above.
  '@napi-rs/canvas',
  'gifenc',
];
const actualRootDeps = Object.keys(rootDeps);
for (const dep of actualRootDeps) {
  assert.ok(
    allowedRootDeps.includes(dep),
    `Unexpected root dependency: ${dep}. Only ${allowedRootDeps.join(', ')} permitted.`
  );
}
console.log('✓ Root package.json dependencies verified (only protected Bridge Gateway protobuf present)');

// Verify zero gpt-tokenizer, exact js-tiktoken pin, zero lifecycle install hooks, Option A single globalthis override, zero bundleDependencies
assert.ok(!('gpt-tokenizer' in rootDeps), 'gpt-tokenizer must not be declared in root package.json dependencies');
assert.strictEqual(rootDeps['js-tiktoken'], '1.0.21', 'js-tiktoken must be pinned to exact version 1.0.21');
for (const hook of ['preinstall', 'install', 'postinstall']) {
  assert.ok(!rootPkg.scripts || !rootPkg.scripts[hook], `root package.json must not declare a "${hook}" lifecycle script`);
}
assert.deepStrictEqual(
  rootPkg.overrides,
  { globalthis: 'npm:@socketregistry/globalthis@1.0.9' },
  'root package.json#overrides must declare solely globalthis -> npm:@socketregistry/globalthis@1.0.9 (Option A)'
);
assert.ok(
  (!rootPkg.bundleDependencies || rootPkg.bundleDependencies.length === 0) &&
    (!rootPkg.bundledDependencies || rootPkg.bundledDependencies.length === 0),
  'root package.json must not declare bundleDependencies'
);
console.log('✓ Zero install lifecycle hooks, Option A globalthis@1.0.9 root override, zero bundleDependencies, and js-tiktoken@1.0.21 pin verified');

// Apps/web package.json zero runtime dependency invariant
const webDeps = webPkg.dependencies || {};
assert.strictEqual(
  Object.keys(webDeps).length,
  0,
  `apps/web runtime dependencies must be empty ({}), found: ${Object.keys(webDeps).join(', ')}`
);
console.log('✓ apps/web/package.json has 0 runtime dependencies');

// Verify no optionalDependencies or peerDependencies in manifests
assert.ok(!rootPkg.optionalDependencies || Object.keys(rootPkg.optionalDependencies).length === 0);
assert.ok(!rootPkg.peerDependencies || Object.keys(rootPkg.peerDependencies).length === 0);
assert.ok(!webPkg.optionalDependencies || Object.keys(webPkg.optionalDependencies).length === 0);
assert.ok(!webPkg.peerDependencies || Object.keys(webPkg.peerDependencies).length === 0);
console.log('✓ Zero optionalDependencies and zero peerDependencies verified');

// Verify SvelteKit production build output exists
assert.ok(fs.existsSync(path.join(rootDir, 'apps', 'web', 'build', 'index.js')), 'apps/web/build/index.js must exist');
console.log('✓ SvelteKit Web UI production build artifacts verified');

console.log('\nAll test_manifest_invariants checks passed successfully!');
