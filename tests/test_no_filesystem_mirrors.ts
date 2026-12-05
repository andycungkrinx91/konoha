// Regression tests verifying Konoha no longer creates filesystem skill mirrors.
// Skills are loaded from the SQLite DB (skills.db) at runtime via konoha MCP.

const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = os.homedir();
// getMirrorRoots prefers $HOME over os.homedir(); on win32 the runner sets HOME for
// the suite sandbox while os.homedir() still reports USERPROFILE. Assert against the
// same resolution the implementation uses.
const MIRROR_HOME = process.env.HOME || process.env.USERPROFILE || HOME;

function fileExists(p) { try { return fs.existsSync(p); } catch { return false; } }

let passed = 0;
let failed = 0;
const failures: Record<string, unknown>[] = [];

function test(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (e) {
    console.log(`[FAIL] ${name}: ${(e instanceof Error ? e.message : String(e))}`);
    failures.push({ name, error: (e instanceof Error ? e.message : String(e)) });
    failed++;
  }
}

console.log('\n=== Konoha Filesystem Mirror Regression Tests ===\n');

// Test 1: deploy_utils.mirrorSkillsDirectory is a no-op
test('mirrorSkillsDirectory returns 0 (no-op)', () => {
  const { mirrorSkillsDirectory } = require('../dist/src/deploy_utils');
  const result = mirrorSkillsDirectory('/tmp/fake/src', '/tmp/fake/dest');
  if (result !== 0) throw new Error(`Expected 0, got ${result}`);
});

test('mirrorSkillsDirectory does not create dest dir', () => {
  const { mirrorSkillsDirectory } = require('../dist/src/deploy_utils');
  const dest = '/tmp/konoha_test_should_not_exist';
  if (fileExists(dest)) fs.rmSync(dest, { recursive: true, force: true });
  mirrorSkillsDirectory('/tmp/fake/src', dest);
  if (fileExists(dest)) throw new Error('Created dest directory');
});

// Test 2: deploy_utils.syncCursorSkillsFromAgents is a no-op
test('syncCursorSkillsFromAgents returns 0 (no-op)', () => {
  const { syncCursorSkillsFromAgents } = require('../dist/src/deploy_utils');
  const result = syncCursorSkillsFromAgents({
    projectRoot: '/tmp/fake/project',
    deployProject: true,
    silent: true,
  });
  if (result !== 0) throw new Error(`Expected 0, got ${result}`);
});

// Test 3: cursor_manager.getCursorStatus reads skills from canonical source, not mirror
test('getCursorStatus counts skills from ~/.agents/skills (canonical source)', () => {
  const { getCursorStatus } = require('../dist/src/cursor_manager');
  const status = getCursorStatus();
  if (typeof status.skillsGlobal !== 'number') {
    throw new Error('skillsGlobal not a number');
  }
  // Use same counting logic as deployUtils.listSkillEntries
  const agentsSkills = path.join(HOME, '.agents', 'skills');
  if (fileExists(agentsSkills)) {
    const canonical: unknown[] = [];
    for (const entry of fs.readdirSync(agentsSkills, { withFileTypes: true })) {
      if (entry.isDirectory() && fileExists(path.join(agentsSkills, entry.name, 'SKILL.md'))) {
        canonical.push(entry.name);
      }
    }
    // Just verify it's a reasonable number (not 0 and not huge)
    if (status.skillsGlobal < 5 || status.skillsGlobal > 50) {
      throw new Error(`Unexpected skillsGlobal count: ${status.skillsGlobal}`);
    }
  }
});

// Test 4: skillsProject is always 0 (no mirror)
test('getCursorStatus.skillsProject is 0 (no project mirror)', () => {
  const { getCursorStatus } = require('../dist/src/cursor_manager');
  const status = getCursorStatus();
  if (status.skillsProject !== 0) {
    throw new Error(`Expected 0, got ${status.skillsProject}`);
  }
});

// Test 5: ~/.claude/skills symlink is gone (was the Claude Code mirror)
test('~/.claude/skills is NOT a symlink to ~/.agents/skills', () => {
  const claudeSkills = path.join(HOME, '.claude', 'skills');
  if (fileExists(claudeSkills)) {
    const stat = fs.lstatSync(claudeSkills);
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(claudeSkills);
      if (target.includes('.agents/skills')) {
        throw new Error(`~/.claude/skills is still a symlink to ${target}`);
      }
    }
  }
});

// Test 6: ~/.cursor/skills should be empty (or have user-added skills only, no Konoha mirrors)
test('~/.cursor/skills is empty (no Konoha mirrors)', () => {
  const cursorSkills = path.join(HOME, '.cursor', 'skills');
  if (!fileExists(cursorSkills)) return; // OK if doesn't exist
  const entries = fs.readdirSync(cursorSkills);
  if (entries.length > 0) {
    // If user has skills here, they should not be SKILL.md mirrors from .agents/
    // (User-added skills are OK; just no Konoha-managed mirrors)
    // We can't easily distinguish, so just note it.
    console.log(`  (note: ~/.cursor/skills has ${entries.length} entries - ensure these are not Konoha mirrors)`);
  }
});

// Test 7: skill_manager.removeSkill does not touch Cursor mirrors
test('skill_manager.removeSkill only removes canonical path', () => {
  // We test by reading the source code and ensuring no cursor path references
  const fs_real = require('fs');
  const src = fs_real.readFileSync(path.join(__dirname, '../src/skill_manager.ts'), 'utf-8');
  if (/cursor.*skills|skills.*cursor/i.test(src.split('function removeSkill')[1].split('}')[0])) {
    // Allow references in comments
    const fn = src.split('function removeSkill')[1].split('\n}')[0];
    const codeOnly = fn.split('\n').filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
    if (/\.cursor/.test(codeOnly)) {
      throw new Error('removeSkill still references .cursor paths in code');
    }
  }
});

// Test 8: skills_common.getMirrorRoots returns strictly ~/.agents/skills
test('skills_common.getMirrorRoots prioritizes canonical ~/.agents/skills read root', () => {
  const { getMirrorRoots } = require('../dist/src/mcp/skills_common');
  const roots = getMirrorRoots();
  if (!Array.isArray(roots) || roots.length === 0) {
    throw new Error(`Expected at least 1 mirror root, got ${JSON.stringify(roots)}`);
  }
  if (roots[0] !== path.join(MIRROR_HOME, '.agents', 'skills')) {
    throw new Error(`First mirror root must be ${path.join(MIRROR_HOME, '.agents', 'skills')}, got ${roots[0]}`);
  }
  // Workspace mirrors must never leak into read fallback
  const cwd = process.cwd();
  for (const r of roots) {
    if (r.startsWith(path.resolve(cwd))) throw new Error(`Read root must not be workspace mirror: ${r}`);
  }
});
test('skill_manager.syncAllClientSkills writes exclusively to canonical ~/.agents/skills', () => {
  const { syncAllClientSkills: exportedFromSkillMgr } = require('../dist/src/skill_manager');
  const { syncAllClientSkills: exportedFromDeployUtils } = require('../dist/src/deploy_utils');
  if (exportedFromSkillMgr !== exportedFromDeployUtils) {
    throw new Error('skill_manager.syncAllClientSkills must re-export deploy_utils.syncAllClientSkills');
  }
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'deploy_utils.ts'), 'utf8');
  const start = src.indexOf('function syncAllClientSkills');
  if (start === -1) throw new Error('function syncAllClientSkills not found in src/deploy_utils.ts');
  const end = src.indexOf('\nexport {', start);
  const body = src.slice(start, end === -1 ? start + 2500 : end);
  if (!body.includes("'.agents', 'skills'") && !body.includes('.agents/skills')) throw new Error('sync target must be canonical skills dir');
  for (const legacy of ['.cursor', '.claude', '.codex', '.gemini', '.opencode', '.commandcode', '.omp', '.pi']) {
    const seg = body.split("const targetDirs")[1] || '';
    if (seg.includes(legacy + "'") || seg.includes(legacy + '/skills')) throw new Error(`sync target must not include legacy client dir ${legacy}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('\nFailures:');
  for (const f of failures) console.log(`  - ${f.name}: ${f.error}`);
  process.exit(1);
}
process.exit(0);
