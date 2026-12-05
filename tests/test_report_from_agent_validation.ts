'use strict';

const { assertSandbox } = require('./helpers/sandbox_guard.ts');
assertSandbox();
const { assertGoldenSeed } = require('./helpers/seed_guard.ts');
assertGoldenSeed(__filename, { requiredTables: ['tool_calls', 'persona_memories'], requireSeededData: false });

const assert = require('assert');
const { reportFromAgent } = require('../dist/src/mcp/memory_reporting');
const { detectReviewIndependence } = require('../dist/src/workflow/kage-reviewer/sdlc_manager');
const db = require('../dist/src/db');

// Setup DB connection
const dbConn = db.getDb();
const initialToolCalls = dbConn.prepare("SELECT COUNT(*) as count FROM tool_calls WHERE tool = 'report_from_agent'").get().count;
const initialMemories = dbConn.prepare("SELECT COUNT(*) as count FROM persona_memories").get().count;

// Rejection of delegate_to_kage
const res1Raw = reportFromAgent('delegate_to_kage', 'Implemented feature', 'completed', [], [], ['test learning'], process.cwd(), null, null, ['npm test exited 0']);
const res1 = JSON.parse(res1Raw);
assert.strictEqual(res1.status, 'error');
assert.ok(
  res1.message.includes('delegate_to_kage') && res1.message.includes('without delegate_to_ prefix'),
  'Must reject delegate_to_kage'
);

// Rejection of delegated_to_kage
const res2Raw = reportFromAgent('delegated_to_kage', 'Implemented feature', 'completed', [], [], ['test learning'], process.cwd(), null, null, ['npm test exited 0']);
const res2 = JSON.parse(res2Raw);
assert.strictEqual(res2.status, 'error');
assert.ok(
  res2.message.includes('delegated_to_kage') && res2.message.includes('without delegate_to_ prefix'),
  'Must reject delegated_to_kage'
);

// Assert zero rows inserted in tool_calls and persona_memories
const afterToolCalls = dbConn.prepare("SELECT COUNT(*) as count FROM tool_calls WHERE tool = 'report_from_agent'").get().count;
const afterMemories = dbConn.prepare("SELECT COUNT(*) as count FROM persona_memories").get().count;
assert.strictEqual(afterToolCalls, initialToolCalls, 'Must not insert tool_calls on rejection');
assert.strictEqual(afterMemories, initialMemories, 'Must not insert persona_memories on rejection');

// Acceptance and normalization of valid agent names
const resKageRaw = reportFromAgent('kage', 'Architecture review', 'completed', [], [], null, process.cwd(), null, null, ['npm test exited 0']);
const resKage = JSON.parse(resKageRaw);
assert.strictEqual(resKage.status, 'recorded');
assert.strictEqual(resKage.agent, 'kage');

const resMcpKageRaw = reportFromAgent('mcp_kage', 'Architecture review', 'completed', [], [], null, process.cwd(), null, null, ['npm test exited 0']);
const resMcpKage = JSON.parse(resMcpKageRaw);
assert.strictEqual(resMcpKage.status, 'recorded');
assert.strictEqual(resMcpKage.agent, 'kage');

const resTokubetsuRaw = reportFromAgent('tokubetsu_jonin', 'Documentation report', 'completed', [], [], null, process.cwd(), null, null, ['npm test exited 0']);
const resTokubetsu = JSON.parse(resTokubetsuRaw);
assert.strictEqual(resTokubetsu.status, 'recorded');
assert.strictEqual(resTokubetsu.agent, 'tokubetsu-jonin');

// Review independence evaluates cross-provider
const indSelf = detectReviewIndependence('kage', 'kage');
assert.strictEqual(indSelf.isCrossProvider, false, 'Same agent must not be cross-provider');
assert.strictEqual(indSelf.reviewMode, 'self', 'Same agent must be self-review mode');

const indCross = detectReviewIndependence('jonin', 'kage');
assert.strictEqual(typeof indCross.isCrossProvider, 'boolean');

console.log('test_report_from_agent_validation: PASS');
