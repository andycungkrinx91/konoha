#!/usr/bin/env node
'use strict';

/**
 * test_soul_engine.js
 * Comprehensive verification of the Konoha Soul Engine:
 * 1. SOUL.md existence and integrity in src/templates and .agents
 * 2. Multi-client synchronization via scripts/sync_skills.ts
 * 3. personaMemory.getSoul API (structured, archetype filter, raw mode)
 * 4. MCP tool dispatch via executeToolSync('get_soul', ...)
 * 5. CLI execution via dist/bin/cli.js soul
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const personaMemory = require('@konoha/domain').personaMemory;
const { dispatchTool } = require('../dist/src/file_tools_router');
const { syncSoul } = require('../scripts/sync_skills.ts');

console.log('Running test_soul_engine.js...');

// Template and .agents SOUL.md existence
const templatePath = path.join(ROOT, 'src', 'templates', 'SOUL.md');
const homeAgents = path.join(require('os').homedir(), '.agents');
const homeSoulPath = path.join(homeAgents, 'SOUL.md');
const projectSoulPath = path.join(ROOT, '.agents', 'SOUL.md');
if (!fs.existsSync(projectSoulPath) && !fs.existsSync(homeSoulPath)) {
  syncSoul();
}
const agentsSoulPath = fs.existsSync(projectSoulPath) ? projectSoulPath : homeSoulPath;

assert.ok(fs.existsSync(templatePath), 'src/templates/SOUL.md must exist');
assert.ok(fs.existsSync(agentsSoulPath), 'SOUL.md must exist in canonical .agents directory');

const templateContent = fs.readFileSync(templatePath, 'utf8');
const agentsContent = fs.readFileSync(agentsSoulPath, 'utf8');

// The template is the unwrapped source; every installed mirror wraps it in the
// managed block so prose the user wrote outside the markers survives. Compare
// the managed body, not the raw file, and keep the template unwrapped.
const KONOHA_START_TAG = '<!-- KONOHA-START -->';
const KONOHA_END_TAG = '<!-- KONOHA-END -->';
function soulBody(text) {
  const start = text.indexOf(KONOHA_START_TAG);
  const end = text.indexOf(KONOHA_END_TAG);
  if (start < 0 || end < start) return text.trim();
  return text.slice(start + KONOHA_START_TAG.length, end).trim();
}

assert.ok(!templateContent.includes(KONOHA_START_TAG), 'src/templates/SOUL.md must stay unwrapped');
assert.strictEqual(soulBody(agentsContent), soulBody(templateContent), 'src/templates/SOUL.md and .agents/SOUL.md must carry identical soul content');
console.log('  ✓ Authoritative SOUL.md files exist and are synchronized.');

// Client mirror tree synchronization
const syncResult = syncSoul();
assert.ok(typeof syncResult === 'number', 'syncSoul() must return number of updated files');

const clientMirrors = [
  homeSoulPath,
  ...(fs.existsSync(projectSoulPath) ? [projectSoulPath] : [])
];

for (const mirror of clientMirrors) {
  assert.ok(fs.existsSync(mirror), `Mirror ${mirror} must exist`);
  assert.strictEqual(soulBody(fs.readFileSync(mirror, 'utf8')), soulBody(templateContent), `Mirror ${mirror} must match authoritative template`);
}
console.log('  ✓ SOUL.md synchronized to canonical target (~/.agents/SOUL.md).');

// personaMemory.getSoul() general query
const soul = personaMemory.getSoul({ projectPath: ROOT });
assert.ok(soul, 'getSoul must return a valid object');
assert.ok(soul.title.includes('Soul of Konoha'), 'title must contain Soul of Konoha');
assert.ok(soul.will_of_fire.includes('Where tree leaves dance'), 'will_of_fire quote must be present');
assert.strictEqual(soul.tenets.length, 5, 'must include exactly 5 universal tenets');

const expectedArchetypes = ['sannin', 'kage', 'jonin', 'anbu', 'genin', 'chunin', 'tokubetsu-jonin', 'akatsuki', 'yamanaka'];
for (const arch of expectedArchetypes) {
  assert.ok(soul.archetypes[arch], `archetype ${arch} must exist in soul`);
  assert.ok(soul.archetypes[arch].name, `${arch} must have a name`);
  assert.ok(soul.archetypes[arch].role, `${arch} must have a role`);
  assert.ok(soul.archetypes[arch].voice, `${arch} must have a voice/creed`);
  assert.ok(soul.archetypes[arch].calling, `${arch} must have a calling`);
  assert.ok(soul.archetypes[arch].adhd_shaping, `${arch} must enforce i-have-adhd shaping standard`);
  assert.ok(Array.isArray(soul.archetypes[arch].antislop_skills), `${arch} must have antislop_skills array`);
  assert.ok(soul.archetypes[arch].antislop_skills.includes('antislop'), `${arch} must include antislop core`);
  assert.ok(Array.isArray(soul.archetypes[arch].fundamentals) && soul.archetypes[arch].fundamentals.length >= 3, `${arch} must have >=3 fundamentals`);
  assert.ok(Array.isArray(soul.archetypes[arch].perception) && soul.archetypes[arch].perception.length >= 3, `${arch} must have >=3 perception questions`);
  assert.ok(Array.isArray(soul.archetypes[arch].reasoning) && soul.archetypes[arch].reasoning.length >= 4, `${arch} must have >=4 reasoning moves`);
  assert.ok(typeof soul.archetypes[arch].output_contract === 'string' && soul.archetypes[arch].output_contract.includes('PASS|FAIL|BLOCKED|PARTIAL'), `${arch} output_contract must pin verdict vocabulary`);
  assert.ok(Array.isArray(soul.archetypes[arch].done_when) && soul.archetypes[arch].done_when.length >= 2, `${arch} must have >=2 done_when criteria`);
  assert.ok(Array.isArray(soul.archetypes[arch].refuses) && soul.archetypes[arch].refuses.length >= 2, `${arch} must have >=2 refuses boundaries`);
}
assert.ok(soul.universal_adhd_standard.includes('i-have-adhd'), 'universal_adhd_standard must reference i-have-adhd');
assert.ok(soul.tenets[1].summary.includes('i-have-adhd'), 'tenet 2 must mandate i-have-adhd');
console.log('  ✓ personaMemory.getSoul() returns valid doctrine, 5 tenets, and structured v2 fields on all 9 spirits.');

// personaMemory.getSoul() with archetype filtering
const joninSoul = personaMemory.getSoul({ agentName: 'jonin', projectPath: ROOT });
assert.ok(joninSoul.archetype, 'jonin query must return archetype object');
assert.strictEqual(joninSoul.archetype.name, '♦ Jonin', 'jonin name must be ♦ Jonin');
assert.strictEqual(joninSoul.archetype.role, 'The Elite Artisan (Frontend Master)', 'jonin role must match');
assert.ok(joninSoul.archetype.antislop_skills.includes('antislop-ui'), 'jonin must have antislop-ui');
assert.ok(joninSoul.archetype.antislop_skills.includes('antislop-layoutmobile'), 'jonin must have antislop-layoutmobile');

const tokubetsuSoul = personaMemory.getSoul({ agentName: 'tokubetsu_jonin', projectPath: ROOT });
assert.ok(tokubetsuSoul.archetype, 'tokubetsu_jonin underscore query must normalize and return archetype object');
assert.strictEqual(tokubetsuSoul.archetype.name, '⬡ Tokubetsu-Jonin');
assert.ok(tokubetsuSoul.archetype.antislop_skills.includes('antislop-copywriting'), 'tokubetsu-jonin must have antislop-copywriting');
const sanninSoul = personaMemory.getSoul({ agentName: 'sannin', projectPath: ROOT });
assert.strictEqual(sanninSoul.archetype.antislop_skills.length, 1, 'sannin must have only antislop core');
assert.strictEqual(sanninSoul.archetype.antislop_skills.includes('antislop-code'), false, 'sannin must exclude antislop-code');
const yamanakaSoul = personaMemory.getSoul({ agentName: 'yamanaka', projectPath: ROOT });
assert.strictEqual(yamanakaSoul.archetype.antislop_skills.includes('antislop-code'), false, 'yamanaka must exclude antislop-code');
assert.ok(yamanakaSoul.archetype.role.includes('2D') && yamanakaSoul.archetype.role.includes('3D'), 'yamanaka role must cover both 2D and 3D');
const akatsukiSoul = personaMemory.getSoul({ agentName: 'akatsuki', projectPath: ROOT });
assert.strictEqual(akatsukiSoul.archetype.antislop_skills.includes('antislop-code'), false, 'akatsuki must exclude antislop-code');
assert.strictEqual(akatsukiSoul.archetype.antislop_skills.includes('antislop-human'), false, 'akatsuki must exclude antislop-human');
assert.deepStrictEqual(akatsukiSoul.archetype.antislop_skills, ['antislop'], 'akatsuki must retain only antislop core');
console.log('  ✓ personaMemory.getSoul() archetype filtering and normalization work correctly.');

// personaMemory.getSoul() with raw mode
const rawSoul = personaMemory.getSoul({ raw: true, projectPath: ROOT });
assert.ok(rawSoul.raw_markdown, 'raw mode must return raw_markdown');
assert.ok(rawSoul.raw_markdown.includes('The Soul of Konoha'), 'raw_markdown must contain Soul of Konoha header');
console.log('  ✓ personaMemory.getSoul({ raw: true }) returns raw markdown document.');

// MCP tool dispatch via dispatchTool('get_soul', ...)
const mcpGeneral = dispatchTool('get_soul', {}, ROOT);
assert.strictEqual(mcpGeneral.isError, false, 'get_soul MCP tool must succeed');
const mcpParsed = JSON.parse(mcpGeneral.text);
assert.strictEqual(mcpParsed.tenets.length, 5, 'MCP get_soul output must have 5 tenets');

const mcpFiltered = dispatchTool('get_soul', { agent_name: 'kage' }, ROOT);
assert.strictEqual(mcpFiltered.isError, false, 'get_soul MCP tool with agent_name must succeed');
const mcpKage = JSON.parse(mcpFiltered.text);
assert.strictEqual(mcpKage.archetype.name, '◎ Kage', 'MCP get_soul kage archetype must match');

const mcpRaw = dispatchTool('get_soul', { raw: true }, ROOT);
assert.strictEqual(mcpRaw.isError, false, 'get_soul MCP tool with raw mode must succeed');
assert.ok(mcpRaw.text.includes('The Soul of Konoha'), 'MCP raw output must contain document title');
console.log('  ✓ dispatchTool("get_soul", ...) handles general, filtered, and raw invocations.');

// CLI execution via dist/bin/cli.js soul
const cliGeneral = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'bin', 'cli.js'), 'soul'], {
  cwd: ROOT,
  encoding: 'utf8'
});
assert.strictEqual(cliGeneral.status, 0, `konoha soul must exit 0: ${cliGeneral.stderr}`);
assert.ok(cliGeneral.stdout.includes("The Soul of Konoha — Ninja's Soul"), 'konoha soul stdout must contain header');
assert.ok(cliGeneral.stdout.includes('Universal i-have-adhd Standard:'), 'konoha soul stdout must announce universal i-have-adhd standard');
assert.ok(cliGeneral.stdout.includes('Universal Tenets:'), 'konoha soul stdout must list tenets');
assert.ok(cliGeneral.stdout.includes('Ninja Archetype Spirits'), 'konoha soul stdout must list archetypes');

const cliJson = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'bin', 'cli.js'), 'soul', '--json'], {
  cwd: ROOT,
  encoding: 'utf8'
});
assert.strictEqual(cliJson.status, 0, `konoha soul --json must exit 0: ${cliJson.stderr}`);
const cliParsed = JSON.parse(cliJson.stdout.trim());
assert.strictEqual(cliParsed.tenets.length, 5, 'konoha soul --json must parse with 5 tenets');
assert.ok(cliParsed.universal_adhd_standard.includes('i-have-adhd'), 'json output must include universal_adhd_standard');

const cliJonin = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'bin', 'cli.js'), 'soul', 'jonin'], {
  cwd: ROOT,
  encoding: 'utf8'
});
assert.strictEqual(cliJonin.status, 0, `konoha soul jonin must exit 0: ${cliJonin.stderr}`);
assert.ok(cliJonin.stdout.includes('Soul of ♦ Jonin'), 'konoha soul jonin stdout must contain Soul of ♦ Jonin');
assert.ok(cliJonin.stdout.includes('ADHD Standard:'), 'konoha soul jonin stdout must display ADHD Standard');

console.log('  ✓ CLI commands "konoha soul", "konoha soul --json", and "konoha soul jonin" exit with code 0.');

console.log('All tests in test_soul_engine.js passed cleanly!');
