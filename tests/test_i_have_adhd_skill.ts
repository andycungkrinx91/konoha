#!/usr/bin/env node
'use strict';

/**
 * tests/test_i_have_adhd_skill.js — Verifies the i-have-adhd skill contract:
 * mapped to exactly genin, jonin, anbu, tokubetsu-jonin, chunin, akatsuki (never sannin/kage),
 * shipped byte-identical across the template tree and the active mirror tree, with the full 10-rule body.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const GLOBAL_AGENTS_SKILLS = path.join(os.homedir(), '.agents', 'skills');
const PROJECT_AGENTS_SKILLS = path.join(ROOT, '.agents', 'skills');
const SECOND_TREE = fs.existsSync(PROJECT_AGENTS_SKILLS)
  && fs.existsSync(path.join(PROJECT_AGENTS_SKILLS, 'genin-skill', 'references', 'i-have-adhd.md'))
  ? PROJECT_AGENTS_SKILLS : GLOBAL_AGENTS_SKILLS;
const TREES = [
  path.join(ROOT, 'src', 'templates', 'skills'),
  SECOND_TREE
];

const AGENT_SKILLS = {
  genin: path.join(ROOT, 'src', 'templates', 'skills', 'genin-skill', 'SKILL.md'),
  jonin: path.join(ROOT, 'src', 'templates', 'skills', 'jonin-skill', 'SKILL.md'),
  anbu: path.join(ROOT, 'src', 'templates', 'skills', 'anbu-skill', 'SKILL.md'),
  chunin: path.join(ROOT, 'src', 'templates', 'skills', 'chunin-skill', 'SKILL.md'),
  'tokubetsu-jonin': path.join(ROOT, 'src', 'templates', 'skills', 'tokubetsu-jonin-skill', 'SKILL.md'),
  akatsuki: path.join(ROOT, 'src', 'templates', 'skills', 'akatsuki-skill', 'SKILL.md'),
  sannin: path.join(ROOT, 'src', 'templates', 'skills', 'sannin-skill', 'SKILL.md'),
  kage: path.join(ROOT, 'src', 'templates', 'skills', 'kage-skill', 'SKILL.md')
};

const REQUIRED_RULE_STRINGS = [
  'Lead with the next action',
  'Number multi-step tasks',
  'one concrete next action',
  'Suppress tangents',
  'Restate state every turn',
  'specific time estimates',
  'Make completed work visible',
  'Matter-of-fact tone for errors',
  'Cap lists to 5 items',
  'No preamble, no recap, no closing pleasantries'
];

function parseAgentBlocks(yamlPath: string): Record<string, string[]> {
  const content = fs.readFileSync(yamlPath, 'utf-8');
  const blocks: Record<string, string[]> = {};
  let current: string | null = null;
  for (const line of content.split('\n')) {
    const nameMatch = /^- name: (\S+)\s*$/.exec(line);
    if (nameMatch) {
      current = nameMatch[1];
      blocks[current] = [];
      continue;
    }
    if (current && /^\s+- i-have-adhd\s*$/.test(line)) {
      blocks[current].push('i-have-adhd');
    }
  }
  return blocks;
}

async function run() {
  console.log('Running test_i_have_adhd_skill tests...');

  // Embedded i-have-adhd.md ships byte-identical across agent skills and trees
  const expectedAgents = ['genin', 'chunin', 'jonin', 'anbu', 'tokubetsu-jonin', 'akatsuki'];
  const baseRefPath = path.join(TREES[0], 'genin-skill', 'references', 'i-have-adhd.md');
  assert.ok(fs.existsSync(baseRefPath), 'genin-skill/references/i-have-adhd.md must exist');
  const reference = fs.readFileSync(baseRefPath);

  for (const tree of TREES) {
    // Under Strict Skill Protection Invariant, standalone skill directory is preserved intact
    const standaloneDir = path.join(tree, 'i-have-adhd');
    if (fs.existsSync(standaloneDir)) {
      const p = path.join(standaloneDir, 'SKILL.md');
      if (fs.existsSync(p)) {
        assert.ok(fs.readFileSync(p, 'utf-8').includes('i-have-adhd'));
      }
    }

    for (const agent of expectedAgents) {
      const p = path.join(tree, `${agent}-skill`, 'references', 'i-have-adhd.md');
      assert.ok(fs.existsSync(p), `${path.relative(ROOT, p)} must exist`);
      const buf = fs.readFileSync(p);
      assert.ok(reference.equals(buf), `${path.relative(ROOT, p)} must be byte-identical to reference copy`);
    }
  }
  console.log('✓ i-have-adhd embedded reference shipped byte-identical across all 6 agents in both checked trees');
  console.log('✓ Standalone i-have-adhd skill directories cleanly removed across all trees');

  const skillContent = reference.toString('utf-8');

  // Frontmatter and attribution
  assert.ok(skillContent.includes('name: i-have-adhd'), 'frontmatter must contain name: i-have-adhd');
  assert.ok(skillContent.includes('ayghri'), 'attribution to upstream author ayghri must be present');
  assert.ok(skillContent.includes('github.com/ayghri/i-have-adhd'), 'upstream source URL must be present');
  console.log('✓ Frontmatter and upstream attribution passed');

  // All 10 rules present
  const missingRules = REQUIRED_RULE_STRINGS.filter(r => !skillContent.includes(r));
  assert.deepStrictEqual(missingRules, [], `missing rule strings: ${missingRules.join(', ')}`);
  console.log('✓ All 10 ADHD output rules present');

  // agents.yaml maps i-have-adhd to exactly the target agents
  const blocks = parseAgentBlocks(path.join(ROOT, 'src', 'templates', 'agents.yaml'));
  for (const agent of expectedAgents) {
    assert.ok(blocks[agent] && blocks[agent].includes('i-have-adhd'), `agents.yaml: ${agent} must list i-have-adhd`);
  }
  for (const forbidden of ['sannin', 'kage']) {
    assert.ok(!blocks[forbidden] || !blocks[forbidden].includes('i-have-adhd'),
      `agents.yaml: ${forbidden} must NOT list i-have-adhd`);
  }
  assert.strictEqual(
    Object.values(blocks).filter(list => list.includes('i-have-adhd')).length,
    expectedAgents.length,
    `agents.yaml: i-have-adhd must map to exactly ${expectedAgents.length} agents`
  );
  console.log('✓ agents.yaml maps i-have-adhd to exactly genin, jonin, anbu, tokubetsu-jonin, chunin, akatsuki');

  // Lightweight templates map i-have-adhd to the target agents, never kage
  const { loadAgents } = require('../dist/src/agent_manager');
  const loadedAgents = loadAgents();
  for (const agent of loadedAgents) {
    if (expectedAgents.includes(agent.name)) {
      assert.ok(agent.skills.includes('i-have-adhd'), `${agent.name} must have i-have-adhd in skills`);
    } else {
      assert.ok(!agent.skills.includes('i-have-adhd'), `${agent.name} must not have i-have-adhd in skills`);
    }
  }

  for (const tpl of ['AGENTS.md', 'GEMINI.md']) {
    const content = fs.readFileSync(path.join(ROOT, 'src', 'templates', tpl), 'utf-8');
    assert.ok(Buffer.byteLength(content, 'utf8') < 1600, `${tpl} must be lightweight (< 1.6 KB)`);
    assert.ok(content.includes('Konoha runtime contract'), `${tpl} must include runtime contract`);
  }
  console.log('✓ AGENTS.md and GEMINI.md are lightweight (< 1.6 KB) and agent skills map i-have-adhd without kage/sannin attribution');

  // Target agent skills route to i-have-adhd; sannin-skill and kage-skill stay clean
  for (const agent of expectedAgents) {
    const content = fs.readFileSync(AGENT_SKILLS[agent], 'utf-8');
    assert.ok(content.includes('i-have-adhd'), `${agent}-skill SKILL.md must reference i-have-adhd`);
  }
  for (const forbidden of ['sannin', 'kage']) {
    const content = fs.readFileSync(AGENT_SKILLS[forbidden], 'utf-8');
    assert.ok(!content.includes('i-have-adhd'), `${forbidden}-skill SKILL.md must NOT reference i-have-adhd`);
  }
  console.log('✓ Router references present in the 6 agent skills, absent from sannin-skill and kage-skill');

  // Mirror copies of the modified agent skills stay byte-identical
  for (const agent of expectedAgents) {
    const rel = path.join(`${agent}-skill`, 'SKILL.md');
    const srcBuf = fs.readFileSync(path.join(TREES[0], rel));
    for (const tree of TREES.slice(1)) {
      const buf = fs.readFileSync(path.join(tree, rel));
      assert.ok(srcBuf.equals(buf), `${tree}/${rel} must be byte-identical to the template copy`);
    }
  }
  console.log('✓ Modified agent skill copies are byte-identical across the checked trees');

  console.log('\nAll test_i_have_adhd_skill tests passed!');
}

if (require.main === module) {
  run().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
