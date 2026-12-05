#!/usr/bin/env node
// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

async function run() {
  console.log('Running test_orchestration_pipeline tests...');
  const rootDir = path.resolve(__dirname, '..');

  // Verify Sannin skill enforces canonical 8-phase pipeline
  const projectSannin = path.join(rootDir, '.agents', 'skills', 'sannin-skill', 'SKILL.md');
  const templateSannin = path.join(rootDir, 'src', 'templates', 'skills', 'sannin-skill', 'SKILL.md');
  const globalSannin = path.join(require('os').homedir(), '.agents', 'skills', 'sannin-skill', 'SKILL.md');
  const sanninSkillPath = fs.existsSync(templateSannin)
    ? templateSannin
    : (fs.existsSync(projectSannin) ? projectSannin : globalSannin);
  assert.ok(fs.existsSync(sanninSkillPath), 'sannin-skill/SKILL.md must exist');
  const sanninContent = fs.readFileSync(sanninSkillPath, 'utf-8');

  // Phase titles follow the canonical 8-phase SDLC as rewritten in the template
  // skills audit (commit a5b69e56). The earlier 'Phase N: <short>' wording was
  // replaced by 'Phase N — <full title> (owners)', so the assertions match the
  // phase number and its title rather than the retired punctuation.
  assert.ok(sanninContent.includes('Phase 1 — Discovery, Recon & PRD'));
  assert.ok(sanninContent.includes('Phase 2 — Foundation & Tooling'));
  assert.ok(sanninContent.includes('Phase 3 — Database & Schemas'));
  assert.ok(sanninContent.includes('Phase 4 — Backend APIs & Services'));
  assert.ok(sanninContent.includes('Phase 5 — Frontend/UI & Interaction'));
  assert.ok(sanninContent.includes('Phase 6 — Automated Testing & QA'));
  assert.ok(sanninContent.includes('Phase 7 — Security, Hardening & Audit'));
  assert.ok(sanninContent.includes('Phase 8 — Review Gate, Docs & Handover'));
  console.log('✓ Sannin canonical 8-phase pipeline verification passed');

  // Verify orchestrator code and templates
  const appServerTsPath = path.join(rootDir, 'apps', 'mcp-server', 'src', 'server.ts');
  const serverShimPath = path.join(rootDir, 'src', 'server.js');
  const serverTsPath = path.join(rootDir, 'src', 'server.ts');
  const serverDistPath = path.join(rootDir, 'dist', 'src', 'server.js');
  const konohaSkillPath = path.join(rootDir, 'src', 'templates', 'skills', 'konoha', 'SKILL.md');

  assert.ok(fs.existsSync(serverTsPath), 'src/server.ts must exist');
  assert.strictEqual(fs.existsSync(serverShimPath), false, 'src/server.js shim must not exist');
  assert.ok(fs.existsSync(serverDistPath), 'dist/src/server.js must exist');
  assert.ok(fs.existsSync(konohaSkillPath), 'konoha/SKILL.md must exist');

  const resolvedServerPath = fs.existsSync(appServerTsPath)
    ? appServerTsPath
    : serverTsPath;
  const serverContent = fs.readFileSync(resolvedServerPath, 'utf-8');
  const skillContent = fs.readFileSync(konohaSkillPath, 'utf-8');

  assert.ok(serverContent.includes('Deep Research'));
  assert.ok(serverContent.toLowerCase().includes('chunin'));

  assert.ok(skillContent.includes('Deep Research (@chunin)'));
  assert.ok(skillContent.includes('Code Exploration (@genin)'));
  assert.ok(skillContent.includes('Architecture & Quality Gates (@kage)'));
  console.log('✓ Global orchestrator rules & templates passed');

  console.log('\nAll test_orchestration_pipeline tests passed!');
}

if (require.main === module) {
  run().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
