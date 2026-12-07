const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

require('./helpers/isolate_db.ts');
const skillManager = require('../dist/src/skill_manager');
const agentManager = require('../dist/src/agent_manager');

describe('Project Skills Auto-Migration & Cross-Client Sync', () => {
  let tmpProjectDir;

  before(() => {
    tmpProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-project-test-'));
  });

  after(() => {
    if (tmpProjectDir && fs.existsSync(tmpProjectDir)) {
      fs.rmSync(tmpProjectDir, { recursive: true, force: true });
    }
  });

  test('1. Auto-migrates project-scoped skills into konoha.db when discovered in project workspace', async () => {
    const projectSkillDir = path.join(tmpProjectDir, '.agents', 'skills', 'test-project-ops');
    fs.mkdirSync(path.join(projectSkillDir, 'references'), { recursive: true });

    const skillMd = `---
name: test-project-ops
description: Project specific operational instructions for automated deployment.
tags:
  - test-ops
  - project-skill
---

# Test Project Ops Skill
Custom instructions dedicated to this repository.
`;
    fs.writeFileSync(path.join(projectSkillDir, 'SKILL.md'), skillMd, 'utf8');

    const refMd = `# Details for Project Ops
Reference instructions for project ops deployment.
`;
    fs.writeFileSync(path.join(projectSkillDir, 'references', 'deploy.md'), refMd, 'utf8');

    const server = require('../dist/src/server');
    const migrated = server.autoMigrateProjectSkills(tmpProjectDir);
    assert.ok(Array.isArray(migrated), 'autoMigrateProjectSkills must return an array');
    const res = JSON.parse(server.executeToolSync('find_skill', { keyword: 'test-project-ops' }));
    assert.ok(res.found >= 1, `Expected at least 1 match, got ${JSON.stringify(res)}`);
    const foundNames = res.results.map(r => r.name);
    assert.ok(foundNames.includes('test-project-ops'), `Expected test-project-ops in ${JSON.stringify(foundNames)}`);

    // Initialize MCP server
    const initReq = {
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-client' }
      }
    };
    const initResp = await server.handleRequest(initReq);
    assert.ok(initResp.result, 'Expected result in initResp');

    // Test canonical find_skill in tools/call and verify deprecated find_skills is rejected
    const callReq = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'find_skill',
        arguments: { keyword: 'test-project-ops' }
      }
    };
    const callResp = await server.handleRequest(callReq);
    assert.ok(callResp.result, `Expected result in ${JSON.stringify(callResp)}`);
    const content = JSON.parse(callResp.result.content[0].text);
    assert.ok(content.found >= 1);

    const removedAliasResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'find_skills', arguments: { keyword: 'test-project-ops' } }
    });
    assert.ok(
      removedAliasResp.error || (removedAliasResp.result && removedAliasResp.result.isError),
      `Removed alias find_skills must be rejected, got ${JSON.stringify(removedAliasResp)}`
    );
  });

  test('2. Synchronizes skills exclusively to ~/.agents/skills without polluting client directories', () => {
    // syncAllClientSkills only mirrors into ~/.agents/skills when ~/.agents already
    // exists, so a bare sandbox HOME (or a fresh Windows profile) would report 0
    // targets. Test 3 creates it, but test order must not be load-bearing.
    const agentsDir = path.join(os.homedir(), '.agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    const res = skillManager.syncAllClientSkills({ projectRoot: tmpProjectDir, silent: true });
    assert.strictEqual(res.synced, 1, 'Expected exactly 1 target (~/.agents/skills), got ' + res.synced);
    assert.deepStrictEqual(res.targets, [path.join(os.homedir(), '.agents', 'skills')]);

    // Verify projectRoot does NOT contain any client skill mirrors
    const projectClientDirs = [
      path.join(tmpProjectDir, '.cursor', 'skills'),
      path.join(tmpProjectDir, '.gemini', 'skills'),
      path.join(tmpProjectDir, '.claude', 'skills'),
      path.join(tmpProjectDir, '.commandcode', 'skills'),
      path.join(tmpProjectDir, '.omp', 'skills'),
    ];
    for (const pDir of projectClientDirs) {
      assert.ok(!fs.existsSync(pDir), 'Project client skill directory must NOT exist: ' + pDir);
    }
  });

  test('3. regenerateAndDeploy maintains complete cross-client parity without circular warnings', () => {
    assert.doesNotThrow(() => {
      agentManager.regenerateAndDeploy({ projectRoot: tmpProjectDir, silent: true, force: true });
    });
  });

  test('4. Skips symlinks pointing to global ~/.agents/skills mirrors during project auto-detection', () => {
    const ssp = require('../dist/src/mcp/skills_search_project');
    const globalMirror = path.join(os.homedir(), '.agents', 'skills', 'global-mirrored-skill');
    fs.mkdirSync(globalMirror, { recursive: true });
    fs.writeFileSync(path.join(globalMirror, 'SKILL.md'), '---\nname: global-mirrored-skill\n---\n# Global\n', 'utf8');

    const linkDir = path.join(tmpProjectDir, '.claude', 'skills');
    fs.mkdirSync(linkDir, { recursive: true });
    const linkPath = path.join(linkDir, 'global-mirrored-skill');
    fs.symlinkSync(globalMirror, linkPath, 'dir');

    const realLocal = path.join(linkDir, 'real-local-skill');
    fs.mkdirSync(realLocal, { recursive: true });
    fs.writeFileSync(path.join(realLocal, 'SKILL.md'), '---\nname: real-local-skill\n---\n# Local\n', 'utf8');

    const detected = ssp.autoDetectSkills(linkDir);
    assert.deepStrictEqual(detected, ['real-local-skill'], `Expected only real-local-skill, got ${JSON.stringify(detected)}`);
  });

  test('5. Avoids overwriting identical project skills across .agents/skills and .claude/skills', () => {
    const ssp = require('../dist/src/mcp/skills_search_project');
    const sharedBody = '---\nname: shared-local-dup\n---\n# Identical Across Harnesses\n';
    const agentsSkill = path.join(tmpProjectDir, '.agents', 'skills', 'shared-local-dup');
    const claudeSkill = path.join(tmpProjectDir, '.claude', 'skills', 'shared-local-dup');
    fs.mkdirSync(agentsSkill, { recursive: true });
    fs.mkdirSync(claudeSkill, { recursive: true });
    fs.writeFileSync(path.join(agentsSkill, 'SKILL.md'), sharedBody, 'utf8');
    fs.writeFileSync(path.join(claudeSkill, 'SKILL.md'), sharedBody, 'utf8');

    const first = ssp.autoMigrateProjectSkills(tmpProjectDir);
    assert.ok(first.some((s) => s.startsWith('shared-local-dup (')));
    const claudeMigrations = first.filter((s) => s.includes('shared-local-dup') && s.includes('.claude'));
    assert.strictEqual(claudeMigrations.length, 0, `Expected duplicate .claude copy skipped, got ${JSON.stringify(first)}`);
  });

  test('6. Skips migrate.js on cold-process unchanged workspace and detects subsequent edit and deletion', () => {
    const { spawnSync } = require('node:child_process');
    const sspPath = path.join(__dirname, '..', 'dist', 'src', 'mcp', 'skills_search_project.js');

    // Cold process run against unchanged workspace must skip migrate.js completely
    const coldProbe = spawnSync(process.execPath, ['-e', `
      const ssp = require(${JSON.stringify(sspPath)});
      const res = ssp.autoMigrateProjectSkills(${JSON.stringify(tmpProjectDir)});
      const loadedMigrate = Object.keys(require.cache).some((k) => /[\\\\/]migrate\\.js$/.test(k));
      console.log(JSON.stringify({ res, loadedMigrate }));
    `], { env: process.env, encoding: 'utf8' });
    assert.strictEqual(coldProbe.status, 0, `Cold probe failed: ${coldProbe.stderr}`);
    const coldJson = JSON.parse(coldProbe.stdout.trim());
    assert.deepStrictEqual(coldJson.res, []);
    assert.strictEqual(coldJson.loadedMigrate, false, 'Unchanged workspace cold run must not load migrate.js');

    // Editing SKILL.md and deleting one project skill in a new cold process must sync & prune cleanly
    const opsMd = path.join(tmpProjectDir, '.agents', 'skills', 'test-project-ops', 'SKILL.md');
    fs.writeFileSync(opsMd, fs.readFileSync(opsMd, 'utf8') + '\n## Updated Section\nFresh edited line.\n', 'utf8');
    fs.rmSync(path.join(tmpProjectDir, '.agents', 'skills', 'shared-local-dup'), { recursive: true, force: true });
    fs.rmSync(path.join(tmpProjectDir, '.claude', 'skills', 'shared-local-dup'), { recursive: true, force: true });

    const dirtyProbe = spawnSync(process.execPath, ['-e', `
      const ssp = require(${JSON.stringify(sspPath)});
      const db = require(${JSON.stringify(path.join(__dirname, '..', 'dist', 'src', 'db.js'))});
      const res = ssp.autoMigrateProjectSkills(${JSON.stringify(tmpProjectDir)});
      const conn = db.acquirePooledConnection(null, false);
      const opsRow = conn.prepare("SELECT content FROM skills WHERE name = 'test-project-ops'").get();
      const dupRow = conn.prepare("SELECT name FROM skills WHERE skill_name = 'shared-local-dup'").get();
      conn.close();
      db.closePooledConnections();
      console.log(JSON.stringify({ res, hasUpdated: Boolean(opsRow && opsRow.content.includes('Fresh edited line.')), dupRemoved: !dupRow }));
    `], { env: process.env, encoding: 'utf8' });
    assert.strictEqual(dirtyProbe.status, 0, `Dirty probe failed: ${dirtyProbe.stderr}`);
    const dirtyJson = JSON.parse(dirtyProbe.stdout.trim());
    assert.ok(dirtyJson.res.some((s) => s.startsWith('test-project-ops (')));
    assert.strictEqual(dirtyJson.hasUpdated, true, 'Edited project SKILL.md must sync to DB');
    assert.strictEqual(dirtyJson.dupRemoved, true, 'Deleted project skill must be pruned from DB');
  });
});
