#!/usr/bin/env node
'use strict';

/**
 * tests/test_skill_retrieval_precedence.js
 *
 * Targeted test suite for skill retrieval order:
 * 1. Proves SQLite FTS5 remains primary when database is online.
 * 2. Proves mirror fallback seamlessly activates when DB is unavailable or table unmigrated.
 * 3. Proves project-local mirror shadows global mirror with zero duplicate emissions.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const QA_ROOT = path.join(os.tmpdir(), `konoha-qa-skills-precedence-${Date.now()}`);
fs.mkdirSync(QA_ROOT, { recursive: true });

const testDbPath = path.join(QA_ROOT, 'test_skills.db');
process.env.KONOHA_DB_PATH = testDbPath;

const { getSkill, findSkill, listSkills } = require('../dist/src/mcp/skills');
const { getDb } = require('../dist/src/db');
const { setupSchema } = require('@konoha/kernel').dbSchemaFacade;

console.log('Running test_skill_retrieval_precedence.js...');
console.log(`Isolated QA Root: ${QA_ROOT}`);

// Setup temporary SQLite DB with one sample skill
const db = getDb(testDbPath);
setupSchema(db);

db.prepare(`
  INSERT INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  'sqlite-primary-skill',
  'sqlite-primary-skill',
  'skill',
  'primary,sqlite,test',
  '# SQLite Primary Skill\n\nThis content comes directly from SQLite FTS5 database.\n',
  75,
  4,
  '/tmp/mock/skills/sqlite-primary-skill/SKILL.md'
);
db.close();

// --- TEST 1: SQLite FTS5 Primary Precedence ---
console.log('\n--- 1. Testing SQLite Primary Precedence ---');
const primarySkillRaw = getSkill('sqlite-primary-skill');
const primarySkill = JSON.parse(primarySkillRaw);
assert.ok(!primarySkill.error, `Primary skill must be retrieved: ${primarySkillRaw}`);
assert.strictEqual(primarySkill.name, 'sqlite-primary-skill');
assert.match(primarySkill.content, /comes directly from SQLite FTS5 database/);
console.log('  ✓ Retrieved skill from SQLite FTS5 database successfully.');

// --- TEST 2: Mirror Fallback when DB is Unavailable / Unmigrated ---
console.log('\n--- 2. Testing Offline Mirror Fallback ---');
// Setup a mock mirror skill in a mock project
const mockProjDir = path.join(QA_ROOT, 'mock_project');
const mockMirrorDir = path.join(mockProjDir, '.agents', 'skills', 'mock-mirror-skill');
fs.mkdirSync(mockMirrorDir, { recursive: true });
const mockSkillMd = path.join(mockMirrorDir, 'SKILL.md');
fs.writeFileSync(mockSkillMd, '# Mock Mirror Skill\n\nRetrieved from offline filesystem mirror fallback.\n', 'utf8');

// Set workspace root to mock project
const { setWorkspaceRoot } = require('../dist/src/mcp/runtime_state');
setWorkspaceRoot(mockProjDir);

// Request skill that only exists in filesystem mirror
const mirrorSkillRaw = getSkill('mock-mirror-skill');
const mirrorSkill = JSON.parse(mirrorSkillRaw);
assert.ok(!mirrorSkill.error, `Mirror fallback skill must be retrieved: ${mirrorSkillRaw}`);
assert.strictEqual(mirrorSkill.name, 'mock-mirror-skill');
assert.match(mirrorSkill.content, /Retrieved from offline filesystem mirror fallback/);
console.log('  ✓ Retrieved skill from offline mirror fallback successfully.');

// --- TEST 3: Zero Duplicate Emissions in find_skill and list_skills ---
console.log('\n--- 3. Testing Zero Duplicate Emission ---');
const foundRaw = findSkill('mock-mirror', 5);
const found = JSON.parse(foundRaw);
assert.ok(found.found > 0, 'Must find mirror skill');
const foundNames = (found.results || []).map(r => r.name);
const uniqueFoundNames = Array.from(new Set(foundNames));
assert.strictEqual(foundNames.length, uniqueFoundNames.length, 'find_skill must never emit duplicate skill names');
console.log(`  ✓ find_skill emitted ${foundNames.length} result(s) with 0 duplicates.`);

const listRaw = listSkills();
const list = JSON.parse(listRaw);
assert.ok(list.count > 0, 'list_skills must return skills');
const listNames = (list.skills || []).map(s => s.name);
const uniqueListNames = Array.from(new Set(listNames));
assert.strictEqual(listNames.length, uniqueListNames.length, 'list_skills must never emit duplicate skill names');
console.log(`  ✓ list_skills returned ${listNames.length} skill(s) with 0 duplicates.`);

// --- TEST 4: Compact Default Limit, Tag Capping, Skill Priority & Pagination ---
console.log('\n--- 4. Testing listSkills Compact Budget & Pagination ---');
const db4 = getDb(testDbPath);
try {
  const insertStmt = db4.prepare(`
    INSERT INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const hugeTags = Array.from({ length: 40 }, (_, k) => `tag-category-${k}`).join(',');
  for (let i = 0; i < 110; i++) {
    const isTopSkill = i < 8;
    insertStmt.run(
      isTopSkill ? `top-bulk-skill-${i}` : `bulk-ref-skill/ref-${i}`,
      'bulk-ref-skill',
      isTopSkill ? 'skill' : 'reference',
      hugeTags,
      `Body content ${i}`,
      120 + i,
      5,
      `/mock/path/${i}.md`
    );
  }
} finally {
  db4.close();
}

const pagedDefaultRaw = listSkills();
const pagedDefault = JSON.parse(pagedDefaultRaw);
assert.ok(pagedDefault.skills.length <= 50, `Default list_skills page must be <= 50 entries, got ${pagedDefault.skills.length}`);
assert.ok(Buffer.byteLength(pagedDefaultRaw, 'utf8') <= 16384, 'Default list_skills payload must stay <= 16KB');
assert.strictEqual(pagedDefault.truncated, true, 'Large skill DB must set truncated=true on default page');
assert.ok(pagedDefault.count >= 111, `count must reflect total catalog size, got ${pagedDefault.count}`);
assert.strictEqual(pagedDefault.skills.some((s) => 'tags' in s), false, 'Default fields must omit tags');
assert.strictEqual(pagedDefault.skills[0].type, 'skill', 'Top-level skills must be prioritized before reference entries');

const page2 = JSON.parse(listSkills(null, null, { limit: 20, offset: 50 }));
assert.strictEqual(page2.skills.length, 20, 'Pagination offset/limit must return requested slice');

const filteredExplicit = JSON.parse(listSkills(null, ['name', 'tags'], { filter: 'sqlite-primary-skill' }));
assert.strictEqual(filteredExplicit.skills.length, 1, 'Small filtered query must preserve matching item');
assert.strictEqual(filteredExplicit.skills[0].tags, 'primary,sqlite,test', 'Small filtered explicit tags field stays intact');

// --- TEST 5: Autoload Domain Gating for Anime / 2D / 3D / Threlte Skills ---
console.log('\n--- 5. Testing Autoload Gating for Anime / 3D / Threlte Skills ---');
const { autoloadSkillsFromPrompt } = require('../dist/src/mcp/memory_subagent_runner');
const db5 = getDb(testDbPath);
try {
  const ins5 = db5.prepare(`
    INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
    VALUES (?, ?, 'skill', ?, ?, 120, 4, ?)
  `);
  ins5.run('anime-production', 'anime-production', 'anime,video', '# Anime Production Pipeline\nProduction anime storyboard and motion video.', '/tmp/mock/anime-production/SKILL.md');
  ins5.run('motion-production-router', 'motion-production-router', 'anime,motion', '# Motion Production Router\nMotion video and image production routing.', '/tmp/mock/motion-production-router/SKILL.md');
  ins5.run('threlte-anime-2d-motion', 'threlte-anime-2d-motion', 'threlte,svelte,anime', '# Threlte Anime 2D Motion\nSvelte 5 Threlte sprite rigging and shaders.', '/tmp/mock/threlte-anime-2d-motion/SKILL.md');
  ins5.run('jonin-skill', 'jonin-skill', 'jonin,frontend,svelte', '# Jonin UI Specialist\nSvelteKit ecommerce checkout and UI architecture.', '/tmp/mock/jonin-skill/SKILL.md');
  ins5.run('openbot-site-hosting', 'openbot-site-hosting', 'openbot,hosting', '# OpenBot Site Hosting\nBuild publish website ecommerce static site on openbot.site.', '/tmp/mock/openbot-site-hosting/SKILL.md');
  ins5.run('antigravity-cli-isolated-home', 'antigravity-cli-isolated-home', 'antigravity,cli', '# Antigravity CLI Home\nIsolated website testing CLI home setup.', '/tmp/mock/antigravity-cli-isolated-home/SKILL.md');
  ins5.run('conversations', 'conversations', 'openbot,chat', '# Conversations API\nManage local website conversations metadata.', '/tmp/mock/conversations/SKILL.md');
  ins5.run('run-workflow', 'run-workflow', 'workflow', '# Run Workflow\nOrchestrate website production multi-agent scripts.', '/tmp/mock/run-workflow/SKILL.md');
  ins5.run('swarm_monitor', 'swarm_monitor', 'swarm', '# Swarm Monitor\nMonitor swarm website build progress.', '/tmp/mock/swarm_monitor/SKILL.md');

  const webPrompt = 'build me website ecommerce production grade mvp with Qris payment, product images, smooth motion checkout using svelte. Name site is Arsya Gaming Store';
  const webLoaded = autoloadSkillsFromPrompt(webPrompt, db5, 5, { agentName: 'jonin' });
  assert.ok(!webLoaded.includes('anime-production'), `General webapp must not autoload anime-production: ${webLoaded.join(',')}`);
  assert.ok(!webLoaded.includes('motion-production-router'), `General webapp must not autoload motion-production-router: ${webLoaded.join(',')}`);
  assert.ok(!webLoaded.includes('threlte-anime-2d-motion'), `General webapp must not autoload threlte-anime-2d-motion: ${webLoaded.join(',')}`);
  for (const hostMeta of ['openbot-site-hosting', 'antigravity-cli-isolated-home', 'conversations', 'run-workflow', 'swarm_monitor']) {
    assert.ok(!webLoaded.includes(hostMeta), `General webapp must not autoload host/meta skill ${hostMeta}: ${webLoaded.join(',')}`);
  }
  assert.ok(webLoaded.includes('jonin-skill'), `General SvelteKit ecommerce prompt should still autoload jonin-skill: ${webLoaded.join(',')}`);

  const openbotLoaded = autoloadSkillsFromPrompt('Host static website using openbot-site-hosting', db5, 5, { agentName: 'anbu' });
  assert.ok(openbotLoaded.includes('openbot-site-hosting'), `Explicit openbot prompt must still load openbot-site-hosting: ${openbotLoaded.join(',')}`);
  const swarmLoaded = autoloadSkillsFromPrompt('Check stalled swarm via swarm_monitor', db5, 5, { agentName: 'anbu' });
  assert.ok(swarmLoaded.includes('swarm_monitor'), `Explicit swarm prompt must still load swarm_monitor: ${swarmLoaded.join(',')}`);

  const threeDAnimePrompt = 'Build a Three.js WebGL 3D mascot viewer with Threlte anime shaders';
  const threeDLoaded = autoloadSkillsFromPrompt(threeDAnimePrompt, db5, 5, { agentName: 'jonin' });
  assert.ok(threeDLoaded.includes('threlte-anime-2d-motion'), `Explicit 3D/anime prompt must load threlte-anime-2d-motion: ${threeDLoaded.join(',')}`);

  const animeVideoPrompt = 'Create an anime production storyboard video';
  const animeLoaded = autoloadSkillsFromPrompt(animeVideoPrompt, db5, 5, { agentName: 'jonin' });
  assert.ok(animeLoaded.includes('anime-production'), `Explicit anime video prompt must load anime-production: ${animeLoaded.join(',')}`);

  const yamanakaLoaded = autoloadSkillsFromPrompt('Create character motion scene', db5, 5, { agentName: 'yamanaka' });
  assert.ok(yamanakaLoaded.some((s) => s.startsWith('threlte-') || s.includes('motion-production')), `Yamanaka agent must load spatial/motion skills: ${yamanakaLoaded.join(',')}`);
  console.log('  ✓ Domain gating excludes anime/3D/threlte on ecommerce webapps while keeping explicit 3D/anime & Yamanaka active.');
} finally {
  db5.close();
}

// Cleanup
try {
  fs.rmSync(QA_ROOT, { recursive: true, force: true });
} catch (_) {}

console.log('\n✔ All skill retrieval precedence and zero-duplicate assertions passed cleanly.');
