#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_token_regression_gate.js — Enforces token budgets and regression thresholds
 * across tool schemas, memory payloads, and task artifacts.
 *
 * Tokenisation uses gpt-tokenizer's cl100k_base — the same vocabulary tiktoken used —
 * so the budgets below are unchanged while the check runs on any host with Node.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { encode } = require('gpt-tokenizer');

const ROOT = path.resolve(__dirname, '..');
const BASELINE_DOC = path.join(ROOT, 'docs', 'architecture', 'TOKEN-BASELINE.md');

// Thresholds with +10% regression margin
const LIMIT_AISLOP = 350;
const LIMIT_QUERY_PERSONA = 200;
const LIMIT_LIST_PERSONA = 350;
const LIMIT_QUERY_PROJECT = 400;

const tokenCount = (text) => encode(String(text)).length;

console.log('Running test_token_regression_gate.js...');

// Verify TOKEN-BASELINE.md exists and contains canonical thresholds
assert(fs.existsSync(BASELINE_DOC), 'TOKEN-BASELINE.md must exist');
const baselineText = fs.readFileSync(BASELINE_DOC, 'utf-8');
assert(baselineText.includes('code-intelligence'), 'TOKEN-BASELINE.md must document native code intelligence');
assert(baselineText.includes('Aislop MCP'), 'TOKEN-BASELINE.md must document Aislop MCP');

// The canonical schema surface is the single largest thing Konoha adds to every
// request, and nothing else bounds its total. Measured in-process so the gate
// never depends on a deployed client directory.
const LIMIT_CANONICAL_SCHEMA_TOKENS = 7300;
const CANONICAL_TOOL_COUNT = 58;
const canonicalSchemas = require(path.join(ROOT, 'dist', 'src', 'file_tools_router')).listToolSchemas();
assert.strictEqual(
  canonicalSchemas.length,
  CANONICAL_TOOL_COUNT,
  `canonical tools/list surface changed: ${canonicalSchemas.length} != ${CANONICAL_TOOL_COUNT}`
);
const canonicalSchemaTokens = tokenCount(JSON.stringify(canonicalSchemas));
assert(
  canonicalSchemaTokens <= LIMIT_CANONICAL_SCHEMA_TOKENS,
  `canonical schema surface regressed: ${canonicalSchemaTokens} > ${LIMIT_CANONICAL_SCHEMA_TOKENS} tokens`
);
console.log(
  `  ✓ Canonical tools/list surface: ${canonicalSchemas.length} tools, ${canonicalSchemaTokens} <= ${LIMIT_CANONICAL_SCHEMA_TOKENS} tokens`
);

// Schemas — the catalog only exists on a host where Antigravity is deployed.
const schemaRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'mcp');
const readSchemaPayload = (serverName) => {
  const dir = path.join(schemaRoot, serverName);
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  if (files.length === 0) return null;
  const parsed = files.map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')));
  return JSON.stringify(parsed);
};

// The aislop catalog is served by an external package, so its size tracks that
// package's version, not this repository. A deployed copy is reported, and a
// budget breach is a warning with the version named; the hard gate stays on the
// surface this repo owns.
const aislopSchemas = readSchemaPayload('aislop');
if (aislopSchemas) {
  const tokens = tokenCount(aislopSchemas);
  if (tokens <= LIMIT_AISLOP) {
    console.log(`  ✓ Aislop MCP schema tokens: ${tokens} <= ${LIMIT_AISLOP}`);
  } else {
    console.warn(
      `  ! Aislop MCP schema tokens: ${tokens} > ${LIMIT_AISLOP} (external package surface, not repo-controlled)`
    );
  }
} else {
  console.log('  - Aislop MCP schema not deployed on this host; external surface skipped.');
}

// Memory tools
const memoryProbe = `
const { executeToolSync } = require('./dist/src/mcp/tool_dispatch');
const qp = executeToolSync('query_persona_memory', { query: 'test' }, 'sannin');
const lp = executeToolSync('list_persona_memories', {}, 'sannin');
const qproj = executeToolSync('query_project_memory', { query: 'test' }, 'sannin');
console.log(JSON.stringify({
  qp: typeof qp === 'string' ? qp : JSON.stringify(qp),
  lp: typeof lp === 'string' ? lp : JSON.stringify(lp),
  qproj: typeof qproj === 'string' ? qproj : JSON.stringify(qproj)
}));
`;

const probe = spawnSync(process.execPath, ['-e', memoryProbe], { encoding: 'utf-8', cwd: ROOT });
if (probe.status !== 0) {
  console.error(probe.stderr || probe.stdout);
  process.exit(1);
}
const payloads = JSON.parse(probe.stdout.trim().split('\n').pop());

const queryPersonaTokens = tokenCount(payloads.qp);
assert(
  queryPersonaTokens <= LIMIT_QUERY_PERSONA,
  `query_persona_memory regressed: ${queryPersonaTokens} > ${LIMIT_QUERY_PERSONA}`
);
console.log(`  ✓ query_persona_memory payload: ${queryPersonaTokens} <= ${LIMIT_QUERY_PERSONA}`);

const listPersonaTokens = tokenCount(payloads.lp);
assert(
  listPersonaTokens <= LIMIT_LIST_PERSONA,
  `list_persona_memories regressed: ${listPersonaTokens} > ${LIMIT_LIST_PERSONA}`
);
console.log(`  ✓ list_persona_memories payload: ${listPersonaTokens} <= ${LIMIT_LIST_PERSONA}`);

const queryProjectTokens = tokenCount(payloads.qproj);
assert(
  queryProjectTokens <= LIMIT_QUERY_PROJECT,
  `query_project_memory regressed: ${queryProjectTokens} > ${LIMIT_QUERY_PROJECT}`
);
console.log(`  ✓ query_project_memory payload: ${queryProjectTokens} <= ${LIMIT_QUERY_PROJECT}`);

console.log('✓ All token regression gates passed within established budgets cleanly!');
