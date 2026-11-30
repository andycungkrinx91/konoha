'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const files = [
  'scripts/windows-ci.ps1',
  '.github/workflows/cross-platform.yml',
  '.github/actions/konoha-test-shard/action.yml',
];

for (const rel of files) {
  const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  assert.doesNotMatch(content, /\bnode\s+bin\/cli\.js\b/, `${rel} must not invoke removed bin/cli.js`);
  assert.ok(content.includes('pnpm build:ts'), `${rel} must run pnpm build:ts`);
}

const winCi = fs.readFileSync(path.join(ROOT, 'scripts/windows-ci.ps1'), 'utf8');
for (const cmd of [
  'node dist/bin/cli.js init --yes --no-project',
  'node dist/bin/cli.js migrate --skip-embeddings',
  'node dist/bin/cli.js version',
]) {
  assert.ok(winCi.includes(cmd), `scripts/windows-ci.ps1 must invoke '${cmd}'`);
}

console.log('[PASS] test_ci_script_entrypoints');
