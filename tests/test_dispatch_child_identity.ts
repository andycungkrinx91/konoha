#!/usr/bin/env node
'use strict';

/**
 * tests/test_dispatch_child_identity.js — The spawn path hands its already-enforced agent
 * identity to the child, and a dispatch child never re-derives identity from ambient host
 * state. Before this, `executeToolSync` spawned `server.js --tool <name>`, the child ran
 * `detectActiveAgent()` again, and on a host whose newest transcript named @genin every
 * spawn-path write tool answered "Permission denied" for a call the parent had allowed.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'dist', 'src', 'server.js');

function runChild(agentEnv, outputPath) {
  const args = JSON.stringify({
    output_path: outputPath,
    title: 'Child identity',
    nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    edges: [{ from: 'a', to: 'b' }]
  });
  const res = spawnSync(process.execPath, [SERVER, '--tool', 'diagram_create', args], {
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, KONOHA_DISPATCH_AGENT: agentEnv }
  });
  return (res.stdout || '').trim();
}

function run() {
  console.log('Running test_dispatch_child_identity tests...');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_child_identity_'));

  try {
    // An inherited "no agent" must not fall back to detection, which is what re-pinned
    // the child read-only on a host whose last session was @genin.
    const allowedPath = path.join(workDir, 'allowed.svg');
    const allowed = JSON.parse(runChild('none', allowedPath));
    assert.strictEqual(allowed.success, true, `inherited "none" must allow the call, got: ${JSON.stringify(allowed)}`);
    assert.ok(fs.existsSync(allowedPath), 'the allowed call must write its output');
    assert.strictEqual(allowed.node_count, 2, 'the tool must run, not just pass the guard');

    // The pin still holds when the parent says the session is read-only.
    const refusedPath = path.join(workDir, 'refused.svg');
    const refused = JSON.parse(runChild('genin', refusedPath));
    assert.ok(/read-only mode/.test(refused.error || ''), `an inherited @genin must still be refused, got: ${JSON.stringify(refused)}`);
    assert.strictEqual(fs.existsSync(refusedPath), false, 'a refused call must write nothing');

    // Identity normalisation survives the handoff, so `@Tokubetsu_Jonin` arrives as the
    // canonical name the roster uses.
    const { resolveAgentIdentity } = require('../dist/src/mcp/genin_guard');
    const previous = process.env.KONOHA_DISPATCH_AGENT;
    try {
      process.env.KONOHA_DISPATCH_AGENT = '@Tokubetsu_Jonin';
      assert.strictEqual(resolveAgentIdentity({}, () => 'genin'), 'tokubetsu-jonin',
        'an inherited identity must win over detection and be normalised');
      process.env.KONOHA_DISPATCH_AGENT = 'none';
      assert.strictEqual(resolveAgentIdentity({}, () => 'genin'), '',
        'an inherited "none" must not be replaced by detection');
    } finally {
      if (previous === undefined) delete process.env.KONOHA_DISPATCH_AGENT;
      else process.env.KONOHA_DISPATCH_AGENT = previous;
    }

    // End to end through the real spawn path: the parent's identity reaches the child.
    process.env.KONOHA_DISPATCH_AGENT = 'tokubetsu-jonin';
    try {
      const { executeToolSync } = require('../dist/src/mcp/tool_dispatch');
      const out = JSON.parse(executeToolSync('diagram_create', {
        output_path: path.join(workDir, 'spawned.svg'),
        title: 'Spawned',
        nodes: [{ id: 'a', label: 'A' }],
        edges: []
      }));
      assert.strictEqual(out.success, true, `executeToolSync must reach the tool through its child, got: ${JSON.stringify(out)}`);
      assert.ok(fs.existsSync(path.join(workDir, 'spawned.svg')), 'the spawned call must write its output');
    } finally {
      delete process.env.KONOHA_DISPATCH_AGENT;
    }

    console.log('All test_dispatch_child_identity tests passed!');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

module.exports = { run };
