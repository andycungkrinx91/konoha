#!/usr/bin/env node
'use strict';

/**
 * tests/test_diagram_mermaid.js — `buildMermaid` emits valid, deterministic
 * Mermaid source for the same model `diagram_create` accepts.
 */

const assert = require('assert');
const { buildMermaid } = require('../dist/src/workflow/tokubetsu-scribe/document_engine');

function run() {
  console.log('Running test_diagram_mermaid tests...');

  const model = {
    title: 'Deploy Flow',
    direction: 'LR',
    nodes: [
      { id: 'client', label: 'Client', type: 'terminal' },
      { id: 'gateway', label: 'API Gateway' },
      { id: 'decide', label: 'Cache hit?', type: 'decision' },
      { id: 'db', label: 'SQLite', type: 'database' }
    ],
    edges: [
      { from: 'client', to: 'gateway', label: 'HTTPS' },
      { from: 'gateway', to: 'decide' },
      { from: 'decide', to: 'db', label: 'miss' }
    ]
  };

  const source = buildMermaid(model);
  const expected = [
    '---',
    'title: Deploy Flow',
    '---',
    'flowchart LR',
    '    client(["Client"])',
    '    gateway["API Gateway"]',
    '    decide{{"Cache hit?"}}',
    '    db[("SQLite")]',
    '    client -->|HTTPS| gateway',
    '    gateway --> decide',
    '    decide -->|miss| db',
    ''
  ].join('\n');
  assert.strictEqual(source, expected, 'Mermaid output must match the expected source exactly');

  // Determinism is what lets a committed .mmd be diffed against a regeneration.
  assert.strictEqual(buildMermaid(model), source, 'same model must produce byte-identical Mermaid');
  assert.ok(source.endsWith('\n'), 'Mermaid source must end with a newline');

  // Ids legal in the model are not legal in Mermaid: spaces, colons and a leading digit.
  const sanitised = buildMermaid({
    nodes: [{ id: 'api gateway', label: 'GW' }, { id: 'svc:auth', label: 'Auth' }, { id: '2fa', label: 'Two' }]
  });
  assert.ok(sanitised.includes('    api_gateway["GW"]'), 'spaces in an id must be sanitised');
  assert.ok(sanitised.includes('    svc_auth["Auth"]'), 'colons in an id must be sanitised');
  assert.ok(sanitised.includes('    n_2fa["Two"]'), 'a leading digit must be prefixed');
  assert.ok(!/\bapi gateway\[/.test(sanitised), 'the raw id must never reach the output');

  // Two distinct ids that sanitise alike must not collapse into one node.
  const collision = buildMermaid({ nodes: [{ id: 'a b', label: 'One' }, { id: 'a:b', label: 'Two' }] });
  assert.ok(collision.includes('    a_b["One"]'), 'first colliding id keeps the base form');
  assert.ok(collision.includes('    a_b_2["Two"]'), 'second colliding id gets a suffix');

  // Groups become subgraphs, and their members are not emitted twice.
  const grouped = buildMermaid({
    nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }],
    groups: [{ id: 'core', label: 'Core', nodes: ['a', 'b'] }]
  });
  assert.ok(grouped.includes('    subgraph g0_core["Core"]'), 'groups must become subgraphs');
  assert.strictEqual(grouped.split('    a["A"]').length - 1, 1, 'a grouped node must be emitted exactly once');
  assert.ok(grouped.includes('    c["C"]'), 'a node outside every group is emitted at top level');
  assert.ok(grouped.includes('    end'), 'every subgraph must be closed');

  // Labels are caller prose; Mermaid syntax characters are encoded, not dropped.
  const escaped = buildMermaid({
    title: 'A "quoted" title',
    nodes: [{ id: 'a', label: 'x|y' }],
    edges: [{ from: 'a', to: 'a', label: 'go | now' }]
  });
  assert.ok(escaped.includes('title: A #quot;quoted#quot; title'), 'quotes in a title must be encoded');
  assert.ok(escaped.includes('    a["x#124;y"]'), 'a pipe in a label must be encoded');
  assert.ok(escaped.includes('a -->|go #124; now| a'), 'a pipe in an edge label must be encoded');

  // An empty model is legal and still yields a parseable flowchart.
  const empty = buildMermaid({});
  assert.strictEqual(empty, 'flowchart TD\n', 'an empty model yields a bare flowchart');

  // Failing cases: bad input must be named, never emitted as broken Mermaid.
  assert.throws(
    () => buildMermaid({ nodes: [{ id: 'x' }, { id: 'x' }] }),
    /duplicate node id "x"/,
    'a duplicate node id must raise a clear error'
  );
  assert.throws(
    () => buildMermaid({ nodes: [{ id: '' }] }),
    /non-empty id/,
    'an empty node id must raise a clear error'
  );
  assert.throws(
    () => buildMermaid({ nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'ghost' }] }),
    /names a node the model does not hold/,
    'an edge to an unknown node must raise a clear error'
  );
  assert.throws(
    () => buildMermaid({ nodes: [{ id: 'a' }], groups: [{ id: 'g', label: 'G', nodes: ['ghost'] }] }),
    /unknown node "ghost"/,
    'a group naming an unknown node must raise a clear error'
  );

  console.log('All test_diagram_mermaid tests passed!');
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
