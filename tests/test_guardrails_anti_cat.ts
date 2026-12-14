#!/usr/bin/env node
'use strict';

/**
 * tests/test_guardrails_anti_cat.js
 * Verification of RTK boundary guardrail & anti-cat/anti-grep shell interceptor.
 */

const assert = require('assert');
const { checkCommandGuardrails, checkAlwaysOnSecretGuardrails } = require('@konoha/primitives');

console.log('Running test_guardrails_anti_cat tests...');

// Plain cat/grep blocked
const rawCat = checkCommandGuardrails('cat package.json');
assert.ok(rawCat);
assert.strictEqual(rawCat.category, 'read-bypass');
assert.ok(rawCat.reason.includes('Shell file reading is strictly forbidden'));

const rawGrep = checkCommandGuardrails('grep "pattern" src/file.js');
assert.ok(rawGrep);
assert.strictEqual(rawGrep.category, 'read-bypass');

// rtk-prefixed cat/grep also blocked (Anti-cat/anti-grep invariant)
const rtkCat = checkCommandGuardrails('rtk cat src/index.js');
assert.ok(rtkCat, 'rtk cat must be blocked by guardrails');
assert.strictEqual(rtkCat.category, 'read-bypass');

const rtkGrep = checkCommandGuardrails('rtk grep "foo" src/server.js');
assert.ok(rtkGrep, 'rtk grep must be blocked by guardrails');
assert.strictEqual(rtkGrep.category, 'read-bypass');

const rtkRg = checkCommandGuardrails('rtk rg "function" src/');
assert.ok(rtkRg, 'rtk rg must be blocked by guardrails');
assert.strictEqual(rtkRg.category, 'read-bypass');

// Secret/vault reads classify as secrets (even with rtk prefix) and are blocked in Tier A too
for (const secretCmd of [
  'cat ~/.konoha/vault.db',
  'rtk cat ~/.konoha/konoha.db',
  'sqlite3 ~/.konoha/konoha.db "SELECT 1;"',
  'rtk base64 ~/.aws/credentials',
  'printenv',
  'rtk konoha vault reveal my-key'
]) {
  const full = checkCommandGuardrails(secretCmd);
  assert.ok(full, `Secret command must be blocked: ${secretCmd}`);
  assert.ok(full.category === 'secrets' || full.category === 'vault-secret', `Expected secrets/vault-secret for ${secretCmd}, got ${full.category}`);
  const tierA = checkAlwaysOnSecretGuardrails(secretCmd);
  assert.ok(tierA, `Tier A always-on guard must block: ${secretCmd}`);
}

// Benign non-secret cat is allowed in Tier A (outside Konoha session) while blocked inside Konoha session
assert.strictEqual(checkAlwaysOnSecretGuardrails('cat package.json'), null);
assert.strictEqual(checkAlwaysOnSecretGuardrails('konoha vault list'), null);

// Legitimate build, test, and lint commands allowed
assert.strictEqual(checkCommandGuardrails('rtk pnpm test'), null);
assert.strictEqual(checkCommandGuardrails('rtk pnpm run build'), null);
assert.strictEqual(checkCommandGuardrails('rtk pnpm run lint'), null);
assert.strictEqual(checkCommandGuardrails('rtk uv run pytest'), null);
assert.strictEqual(checkCommandGuardrails('rtk cargo test'), null);
assert.strictEqual(checkCommandGuardrails('rtk konoha vault list', { requireRtk: true }), null);

console.log('  ✓ RTK boundary anti-cat/anti-grep + Tier A secret perimeter verified cleanly.');
console.log('\nAll test_guardrails_anti_cat tests passed!');
