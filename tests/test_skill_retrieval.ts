#!/usr/bin/env node
'use strict';

/**
 * Merged Cluster 2 suite: top-K capping, pointer/entry budgets, SQLite-first & mirror
 * retrieval precedence, autoload domain gating, fuzzy resolution, and URI safety.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

require('./helpers/isolate_db.ts');
const ROOT = path.resolve(__dirname, '..');
const db = require('../dist/src/db');
const server = require('../dist/src/server');
const vectorSearch = require('@konoha/kernel');

function seedTopKSkills(conn, count: number): void {
  const insert = conn.prepare(`
    INSERT INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (let i = 0; i < count; i += 1) {
    const name = `skill-${String(i).padStart(2, '0')}-security`;
    const content = `# Security Hardening ${i}\n\nsecurity hardening guidance for audit ${i}.\n`;
    insert.run(name, name, 'skill', 'security, audit', content, `/path/${name}/SKILL.md`, content.length, 5);
  }
}

async function runSkillTopK(): Promise<void> {
  console.log('\n=== 1. Skill Top-K Capping ===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-skill-topk-'));
  const conn = db.getConnection(path.join(tmp, 'skills_topk.db'));
  try {
    db.setupSchema(conn);
    seedTopKSkills(conn, 12);

    const capped = await vectorSearch.findSkillHybrid(conn, 'security hardening');
    assert.ok(capped.length > 0, 'the hybrid path must return matches for a matching query');
    assert.ok(capped.length <= 5, `no topK must cap skill retrieval at 5, got ${capped.length}`);
    console.log(`  ok   no topK returns ${capped.length} result(s), capped at 5`);

    const scores = capped.map((r: { score?: unknown }) => Number(r.score || 0));
    for (let i = 1; i < scores.length; i += 1) {
      assert.ok(scores[i - 1] >= scores[i], `results must be ordered by descending score, ${scores[i - 1]} then ${scores[i]}`);
    }
    console.log('  ok   results are ordered by descending score');

    const narrow = await vectorSearch.findSkillHybrid(conn, 'security hardening', { topK: 2 });
    assert.strictEqual(narrow.length, 2, `an explicit topK of 2 must return 2, got ${narrow.length}`);
    console.log('  ok   an explicit topK overrides the default');

    const none = await vectorSearch.findSkillHybrid(conn, 'quantum chromodynamics recipe');
    assert.strictEqual(none.length, 0, `an unmatched query must return 0, got ${none.length}`);
    console.log('  ok   an unmatched query returns nothing instead of padding');
  } finally {
    conn.close();
    rmSyncWithRetry(tmp, { recursive: true, force: true, maxRetries: 10 });
  }
}

const EXPECTED_INVARIANT_COUNT = 36;
const ENTRY_BUDGET_BYTES = 10000;

function extractPointers(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/(?<![.\w/-])konoha\/([a-z][a-z-]*)/g)) found.add(m[1]);
  return [...found].sort();
}

function extractInvariantRuleNumbers(text: string): number[] {
  return [...text.matchAll(/^(\d+)\. \*\*/gm)].map((m) => Number(m[1]));
}

function extractReferenceLinks(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/\]\(references\/([a-z][a-z-]*)\.md\)/g)) found.add(m[1]);
  return [...found].sort();
}

function assertRefsResolvable(dir: string, slugs: string[], label: string): void {
  const missing = slugs.filter((slug) => !fs.existsSync(path.join(dir, 'references', `${slug}.md`)));
  assert.deepStrictEqual(missing, [], `${label}: pointers with no reference file: ${missing.join(', ')}`);
}

function assertNoOrphanRefs(dir: string, slugs: string[], label: string): void {
  const orphans = fs.readdirSync(path.join(dir, 'references'))
    .filter((f: string) => f.endsWith('.md'))
    .map((f: string) => path.basename(f, '.md'))
    .filter((slug: string) => !slugs.includes(slug));
  assert.deepStrictEqual(orphans, [], `${label}: reference(s) no pointer reaches: ${orphans.join(', ')}`);
}

function runSkillPointerBudget(): void {
  console.log('\n=== 2. Skill Pointer Budget ===');
  const SKILL_DIR = path.join(ROOT, 'src', 'templates', 'skills', 'konoha');
  const MIRROR_DIR = path.join(ROOT, '.agents', 'skills', 'konoha');
  const MAINT_DIR = path.join(ROOT, '.agents', 'dev-skills', 'konoha-maintenance');
  const { MAX_CONTENT_SIZE, smartTruncate } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'skills_common'));

  const entry = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const bytes = Buffer.byteLength(entry, 'utf8');
  assert.ok(bytes <= ENTRY_BUDGET_BYTES, `konoha/SKILL.md is ${bytes} B, over the ${ENTRY_BUDGET_BYTES} B entry budget`);
  const digest = smartTruncate(entry, MAX_CONTENT_SIZE, 'konoha');
  assert.strictEqual(digest.truncated, false, `konoha/SKILL.md exceeds ${MAX_CONTENT_SIZE} B served digest`);

  const slugs = extractPointers(entry);
  const shippedRefs = fs.readdirSync(path.join(SKILL_DIR, 'references')).filter((f: string) => f.endsWith('.md'));
  assert.ok(slugs.length >= shippedRefs.length, `shipped entry must point at all ${shippedRefs.length} shipped references`);
  assertRefsResolvable(SKILL_DIR, slugs, 'konoha');
  assertNoOrphanRefs(SKILL_DIR, slugs, 'konoha');

  const maintEntry = fs.readFileSync(path.join(MAINT_DIR, 'SKILL.md'), 'utf8');
  const maintSlugs = extractReferenceLinks(maintEntry);
  assert.ok(maintSlugs.length >= 8, `konoha-maintenance must point at all its references, found ${maintSlugs.length}`);
  assertRefsResolvable(MAINT_DIR, maintSlugs, 'konoha-maintenance');
  assertNoOrphanRefs(MAINT_DIR, maintSlugs, 'konoha-maintenance');

  const invariants = fs.readFileSync(path.join(MAINT_DIR, 'references', 'invariants.md'), 'utf8');
  const ruleNumbers = extractInvariantRuleNumbers(invariants);
  assert.strictEqual(ruleNumbers.length, EXPECTED_INVARIANT_COUNT, `invariants.md must carry all ${EXPECTED_INVARIANT_COUNT} rules`);
  assert.deepStrictEqual(ruleNumbers, Array.from({ length: EXPECTED_INVARIANT_COUNT }, (_, i) => i + 1));
  assert.deepStrictEqual(extractInvariantRuleNumbers('1. **A**\n2. **B**\n36. **C**'), [1, 2, 36]);

  assert.ok(!fs.existsSync(path.join(SKILL_DIR, 'references', 'invariants.md')));
  assert.ok(!fs.existsSync(path.join(ROOT, '.agents', 'skills', 'konoha-maintenance')));
  for (const rel of ['SKILL.md', 'references/task-format.md', 'references/mcp-tools-block.md', 'references/contract.md']) {
    const a = path.join(SKILL_DIR, rel);
    const b = path.join(MIRROR_DIR, rel);
    assert.ok(fs.existsSync(b), `.agents/skills/konoha/${rel} must exist`);
    assert.ok(fs.readFileSync(a).equals(fs.readFileSync(b)), `.agents/skills/konoha/${rel} drifted from src/templates/skills`);
  }
  console.log(`  ✓ ${bytes} B entry, ${slugs.length} shipped pointers, ${maintSlugs.length} maintenance links, and ${EXPECTED_INVARIANT_COUNT} invariants verified`);
}

function runSkillRetrievalPrecedence(): void {
  console.log('\n=== 3. Skill Retrieval Precedence & Domain Autoload Gating ===');
  const QA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-qa-skills-precedence-'));
  const testDbPath = path.join(QA_ROOT, 'test_skills.db');
  const prevDbPath = db.DB_PATH;
  const prevServerDb = server.DB_PATH;
  const prevKonohaDbEnv = process.env.KONOHA_DB_PATH;
  const runtimeState = require('../dist/src/mcp/runtime_state');
  const prevWsRoot = typeof runtimeState.getWorkspaceRoot === 'function' ? runtimeState.getWorkspaceRoot() : null;
  db.DB_PATH = testDbPath;
  server.DB_PATH = testDbPath;

  const { getSkill, findSkill, listSkills } = require('../dist/src/mcp/skills');
  const { setupSchema } = require('@konoha/kernel').dbSchemaFacade;
  const { autoloadSkillsFromPrompt } = require('../dist/src/mcp/memory_subagent_runner');

  try {
    const conn1 = db.getDb(testDbPath);
    try {
      setupSchema(conn1);
      conn1.prepare(`
        INSERT INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('sqlite-primary-skill', 'sqlite-primary-skill', 'skill', 'primary,sqlite,test',
        '# SQLite Primary Skill\n\nThis content comes directly from SQLite FTS5 database.\n',
        75, 4, '/tmp/mock/skills/sqlite-primary-skill/SKILL.md');
    } finally {
      conn1.close();
    }

    const primarySkill = JSON.parse(getSkill('sqlite-primary-skill'));
    assert.ok(!primarySkill.error, `Primary skill must be retrieved: ${JSON.stringify(primarySkill)}`);
    assert.strictEqual(primarySkill.name, 'sqlite-primary-skill');
    assert.match(primarySkill.content, /comes directly from SQLite FTS5 database/);

    const mockProjDir = path.join(QA_ROOT, 'mock_project');
    const mockMirrorDir = path.join(mockProjDir, '.agents', 'skills', 'mock-mirror-skill');
    fs.mkdirSync(mockMirrorDir, { recursive: true });
    fs.writeFileSync(path.join(mockMirrorDir, 'SKILL.md'), '# Mock Mirror Skill\n\nRetrieved from offline filesystem mirror fallback.\n', 'utf8');
    runtimeState.setWorkspaceRoot(mockProjDir);

    const mirrorSkill = JSON.parse(getSkill('mock-mirror-skill'));
    assert.ok(!mirrorSkill.error, `Mirror fallback skill must be retrieved: ${JSON.stringify(mirrorSkill)}`);
    assert.strictEqual(mirrorSkill.name, 'mock-mirror-skill');
    assert.match(mirrorSkill.content, /Retrieved from offline filesystem mirror fallback/);

    const found = JSON.parse(findSkill('mock-mirror', 5));
    assert.ok(found.found > 0, 'Must find mirror skill');
    const foundNames = (found.results || []).map((r: { name: string }) => r.name);
    assert.strictEqual(foundNames.length, new Set(foundNames).size, 'find_skill must never emit duplicates');

    const list = JSON.parse(listSkills());
    assert.ok(list.count > 0, 'list_skills must return skills');
    const listNames = (list.skills || []).map((s: { name: string }) => s.name);
    assert.strictEqual(listNames.length, new Set(listNames).size, 'list_skills must never emit duplicates');

    const conn4 = db.getDb(testDbPath);
    try {
      const insertStmt = conn4.prepare(`
        INSERT INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const hugeTags = Array.from({ length: 40 }, (_, k) => `tag-category-${k}`).join(',');
      for (let i = 0; i < 110; i += 1) {
        const isTopSkill = i < 8;
        insertStmt.run(
          isTopSkill ? `top-bulk-skill-${i}` : `bulk-ref-skill/ref-${i}`,
          'bulk-ref-skill', isTopSkill ? 'skill' : 'reference', hugeTags, `Body content ${i}`, 120 + i, 5, `/mock/path/${i}.md`
        );
      }
    } finally {
      conn4.close();
    }

    const pagedDefaultRaw = listSkills();
    const pagedDefault = JSON.parse(pagedDefaultRaw);
    assert.ok(pagedDefault.skills.length <= 50, `Default list_skills page must be <= 50 entries, got ${pagedDefault.skills.length}`);
    assert.ok(Buffer.byteLength(pagedDefaultRaw, 'utf8') <= 16384, 'Default list_skills payload must stay <= 16KB');
    assert.strictEqual(pagedDefault.truncated, true, 'Large skill DB must set truncated=true on default page');
    assert.ok(pagedDefault.count >= 111, `count must reflect total catalog size, got ${pagedDefault.count}`);
    assert.strictEqual(pagedDefault.skills.some((s: Record<string, unknown>) => 'tags' in s), false, 'Default fields must omit tags');
    assert.strictEqual(pagedDefault.skills[0].type, 'skill', 'Top-level skills must be prioritized before references');
    assert.strictEqual(JSON.parse(listSkills(null, null, { limit: 20, offset: 50 })).skills.length, 20);
    const filteredExplicit = JSON.parse(listSkills(null, ['name', 'tags'], { filter: 'sqlite-primary-skill' }));
    assert.strictEqual(filteredExplicit.skills.length, 1);
    assert.strictEqual(filteredExplicit.skills[0].tags, 'primary,sqlite,test');

    const conn5 = db.getDb(testDbPath);
    try {
      const ins5 = conn5.prepare(`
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
      const webLoaded = autoloadSkillsFromPrompt(webPrompt, conn5, 5, { agentName: 'jonin' });
      for (const excluded of ['anime-production', 'motion-production-router', 'threlte-anime-2d-motion', 'openbot-site-hosting', 'antigravity-cli-isolated-home', 'conversations', 'run-workflow', 'swarm_monitor']) {
        assert.ok(!webLoaded.includes(excluded), `General webapp must not autoload ${excluded}: ${webLoaded.join(',')}`);
      }
      assert.ok(webLoaded.includes('jonin-skill'), `General SvelteKit prompt must autoload jonin-skill: ${webLoaded.join(',')}`);

      assert.ok(autoloadSkillsFromPrompt('Host static website using openbot-site-hosting', conn5, 5, { agentName: 'anbu' }).includes('openbot-site-hosting'));
      assert.ok(autoloadSkillsFromPrompt('Check stalled swarm via swarm_monitor', conn5, 5, { agentName: 'anbu' }).includes('swarm_monitor'));
      assert.ok(autoloadSkillsFromPrompt('Build a Three.js WebGL 3D mascot viewer with Threlte anime shaders', conn5, 5, { agentName: 'jonin' }).includes('threlte-anime-2d-motion'));
      assert.ok(autoloadSkillsFromPrompt('Create an anime production storyboard video', conn5, 5, { agentName: 'jonin' }).includes('anime-production'));
      assert.ok(autoloadSkillsFromPrompt('Create character motion scene', conn5, 5, { agentName: 'yamanaka' }).some((s: string) => s.startsWith('threlte-') || s.includes('motion-production')));
    } finally {
      conn5.close();
    }
    console.log('  ✓ SQLite precedence, mirror fallback, compact pagination, and domain autoload gating passed');
  } finally {
    if (typeof db.closePooledConnections === 'function') db.closePooledConnections(testDbPath);
    db.DB_PATH = prevDbPath;
    server.DB_PATH = prevServerDb;
    if (prevKonohaDbEnv === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevKonohaDbEnv;
    if (prevWsRoot) runtimeState.setWorkspaceRoot(prevWsRoot);
    rmSyncWithRetry(QA_ROOT, { recursive: true, force: true, maxRetries: 10 });
  }
}

async function runSkillResolution(): Promise<void> {
  console.log('\n=== 4. Skill Fuzzy Resolution & Autoload ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill_res_'));
  const testDbPath = path.join(tmpDir, 'test_skills.db');
  const prevDbPath = db.DB_PATH;
  const prevServerDb = server.DB_PATH;
  db.DB_PATH = testDbPath;
  server.DB_PATH = testDbPath;

  const conn = db.getDb(testDbPath);
  conn.prepare(`
    CREATE TABLE IF NOT EXISTS skills (
      name TEXT PRIMARY KEY,
      skill_name TEXT,
      type TEXT,
      content TEXT
    )
  `).run();

  try {
    assert.strictEqual(server._levenshtein('abc', 'abc'), 0);
    assert.strictEqual(server._levenshtein('abc', 'abd'), 1);
    assert.strictEqual(server._levenshtein('abc', ''), 3);
    assert.strictEqual(server._levenshtein('', 'abc'), 3);
    assert.strictEqual(server._levenshtein('kitten', 'sitting'), 3);

    conn.prepare('INSERT OR REPLACE INTO skills (name, skill_name, type, content) VALUES (?, ?, ?, ?)').run(
      'devsecops-engineer-test-typo', 'devsecops-engineer', 'skill', 'Best practices for DevSecOps workflows, Docker, Kubernetes.'
    );
    assert.strictEqual(server._fuzzy_resolve_skill('devsecops-enginer', conn), 'devsecops-engineer');

    conn.prepare('INSERT OR REPLACE INTO skills (name, skill_name, type, content) VALUES (?, ?, ?, ?)').run('alpha-typo-test', 'alpha', 'skill', 'x');
    assert.strictEqual(server._fuzzy_resolve_skill('zxcvbnmlkjhgfdsa', conn), null);

    conn.prepare('INSERT OR REPLACE INTO skills VALUES (?, ?, ?, ?)').run(
      'docker-best-practices-test', 'docker-best-practices', 'skill', 'How to write production-grade Dockerfiles, multi-stage builds, layer caching.'
    );
    conn.prepare('INSERT OR REPLACE INTO skills VALUES (?, ?, ?, ?)').run(
      'kubernetes-deployment-test', 'kubernetes-deployment', 'skill', 'Deployments, services, ingress, helm charts for production clusters.'
    );
    conn.prepare('INSERT OR REPLACE INTO skills VALUES (?, ?, ?, ?)').run(
      'react-frontend-test', 'react-frontend', 'skill', 'Component patterns, hooks, server components, suspense for React apps.'
    );

    assert.ok(server._autoload_skills_from_prompt('Help me optimize my docker build for a smaller image', conn).includes('docker-best-practices'));
    assert.ok(server._autoload_skills_from_prompt('How should I structure helm charts for production deployment?', conn).includes('kubernetes-deployment'));
    assert.deepStrictEqual(server._autoload_skills_from_prompt('Tell me about the renaissance painting style', conn), []);
    assert.deepStrictEqual(server._autoload_skills_from_prompt('', conn), []);
    assert.deepStrictEqual(server._autoload_skills_from_prompt('hi', conn), []);
    assert.strictEqual(server._autoload_skills_from_prompt('docker kubernetes react deployment production image component', conn, 1).length, 1);
    console.log('  ✓ Levenshtein, fuzzy resolve, and prompt autoload verified');
  } finally {
    conn.close();
    db.DB_PATH = prevDbPath;
    server.DB_PATH = prevServerDb;
    rmSyncWithRetry(tmpDir, { recursive: true, force: true, maxRetries: 10 });
  }
}

function runSkillUriResolution(): void {
  console.log('\n=== 5. Skill URI Resolution & Path Containment ===');
  const deployUtils = require('../dist/src/deploy_utils');
  const skillsCommon = require('../dist/src/mcp/skills_common');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_skill_'));
  const srcRoot = path.join(tmp, 'src');
  const destRoot = path.join(tmp, 'dest');
  const savedHome = process.env.HOME;
  const savedUserProfile = process.env.USERPROFILE;

  try {
    fs.mkdirSync(path.join(srcRoot, 'demo-skill', 'references'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'demo-skill', 'SKILL.md'), '# demo\n');
    fs.writeFileSync(path.join(srcRoot, 'demo-skill', 'references', 'guide.md'), 'guide body\n');

    deployUtils.copySkillsDirFast(srcRoot, destRoot);
    assert.ok(fs.existsSync(path.join(destRoot, 'demo-skill', 'references', 'guide.md')), 'references form missing');
    assert.strictEqual(fs.existsSync(path.join(destRoot, 'demo-skill', 'guide.md')), false, 'alias file created; parity contract forbids it');

    const mirrorRoot = path.join(tmp, '.agents', 'skills');
    fs.mkdirSync(path.join(tmp, '.agents'), { recursive: true });
    deployUtils.copySkillsDirFast(srcRoot, mirrorRoot);
    process.env.HOME = tmp;
    process.env.USERPROFILE = tmp;
    const short = skillsCommon.findInMirror('demo-skill/guide');
    const long = skillsCommon.findInMirror('demo-skill/references/guide');
    assert.ok(short && long, 'short/long mirror forms must resolve');
    assert.strictEqual(short.filePath, long.filePath);
    assert.strictEqual(fs.readFileSync(short.filePath, 'utf8'), 'guide body\n');

    const nested = path.join(destRoot, 'demo-skill', 'demo-skill');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, 'SKILL.md'), '# demo\n');
    deployUtils.removeNestedSkillDirForEachSkill(destRoot);
    assert.strictEqual(fs.existsSync(nested), false, 'identical nested copy should be removed');

    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, 'SKILL.md'), 'USER EDIT\n');
    deployUtils.removeNestedSkillDirForEachSkill(destRoot);
    assert.ok(fs.existsSync(nested), 'nested dir with user content must be preserved');

    const repoSkills = path.join(ROOT, 'src', 'templates', 'skills');
    const realDest = path.join(tmp, 'real-dest');
    process.env.HOME = realDest;
    process.env.USERPROFILE = realDest;
    fs.mkdirSync(path.join(realDest, '.agents'), { recursive: true });
    fs.symlinkSync(repoSkills, path.join(realDest, '.agents', 'skills'), process.platform === 'win32' ? 'junction' : 'dir');
    const docShort = skillsCommon.findInMirror('tokubetsu-jonin-skill/documentation-writer');
    assert.ok(docShort, 'documentation-writer did not resolve');
    assert.ok(docShort.filePath.endsWith(path.join('references', 'documentation-writer.md')), `unexpected path ${docShort.filePath}`);

    for (const payload of ['../x', '..%2Fx', 'C:\\x', '/etc/passwd', 'a\\b', '%00', '.']) {
      assert.ok(skillsCommon.validateSkillPath(payload).error, `payload accepted: ${payload}`);
    }
    assert.strictEqual(skillsCommon.findInMirror('../etc/passwd'), null);
    assert.strictEqual(skillsCommon.findInMirror('C:\\Windows\\win.ini'), null);

    const root = path.join(tmp, 'skillsroot');
    fs.mkdirSync(root, { recursive: true });
    const ok = skillsCommon.resolveSkillPathWithinRoot('demo-skill/guide.md', root);
    assert.strictEqual(ok.error, null);
    assert.ok(ok.value.startsWith(root + path.sep));
    assert.ok(skillsCommon.resolveSkillPathWithinRoot('../../etc/passwd', root).error, 'escape was not rejected');
    console.log('  ✓ URI short/long resolution and traversal guards passed');
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedUserProfile;
    rmSyncWithRetry(tmp, { recursive: true, force: true, maxRetries: 10 });
  }
}

async function run(): Promise<void> {
  console.log('Running test_skill_retrieval merged suite...');
  await runSkillTopK();
  runSkillPointerBudget();
  runSkillRetrievalPrecedence();
  await runSkillResolution();
  runSkillUriResolution();
  console.log('\nAll test_skill_retrieval tests passed cleanly!');
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  run,
  pointers: extractPointers,
  extractInvariantRuleNumbers,
  EXPECTED_INVARIANT_COUNT
};
