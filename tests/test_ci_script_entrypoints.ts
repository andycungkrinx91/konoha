'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const files = [
  'scripts/windows-ci.ps1',
  'docker/entrypoint.sh',
  '.github/workflows/cross-platform.yml',
  '.github/actions/konoha-test-shard/action.yml',
];

for (const rel of files) {
  const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  assert.doesNotMatch(content, /\bnode\s+bin\/cli\.js\b/, `${rel} must not invoke removed bin/cli.js`);
  assert.ok(content.includes('pnpm build:ts'), `${rel} must run pnpm build:ts`);
}

for (const rel of ['scripts/windows-ci.ps1', 'docker/entrypoint.sh']) {
  const scriptSrc = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  for (const cmd of [
    'node dist/bin/cli.js init --yes --no-project',
    'node dist/bin/cli.js migrate --skip-embeddings',
    'node dist/bin/cli.js version',
  ]) {
    assert.ok(scriptSrc.includes(cmd), `${rel} must invoke '${cmd}'`);
  }
}

const entrypointSrc = fs.readFileSync(path.join(ROOT, 'docker/entrypoint.sh'), 'utf8');
assert.ok(
  entrypointSrc.includes('--no-same-owner')
    && entrypointSrc.includes('ln -s /src/.git /work/.git')
    && entrypointSrc.includes('git config --system --add safe.directory /work'),
  'docker/entrypoint.sh must extract with --no-same-owner, symlink /src/.git into /work, and mark /work as system safe.directory'
);

console.log('[PASS] test_ci_script_entrypoints');
