#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Verifies ASD-STE100 deterministic language binding across all 9 Konoha souls,
 * compact i-have-adhd pacing rules, delegation envelopes, and 8 KB prompt caps.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Tiktoken } = require('js-tiktoken/lite');
const cl100kRanks = require('js-tiktoken/ranks/cl100k_base');
const cl100kEncoder = new Tiktoken(cl100kRanks.default ?? cl100kRanks);
const encode = (text: string): number[] => cl100kEncoder.encode(text, [], []);

const ROOT = path.resolve(__dirname, '..');
const {
  getSoul,
  parseSoulMarkdown,
  UNIVERSAL_STE100_STANDARD,
  UNIVERSAL_ADHD_STANDARD
} = require('@konoha/domain');
const {
  ADHD_RULES,
  STE100_RULES,
  COMPACT_REMINDER,
  MAX_CONTRACT_BYTES,
  buildDisciplineContract
} = require(path.join(ROOT, 'dist', 'src', 'mcp', 'discipline_contract'));
const { buildDelegationEnvelope, SOUL_SNIPPET_BYTES } = require(
  path.join(ROOT, 'dist', 'src', 'mcp', 'sannin_router')
);
const { runMcpAgent } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'memory_subagent_runner'));

const ALL_NINE = [
  'sannin',
  'genin',
  'kage',
  'chunin',
  'jonin',
  'anbu',
  'tokubetsu-jonin',
  'akatsuki',
  'yamanaka'
];
const SPAWNABLE = ALL_NINE.filter((a) => a !== 'sannin');
const PROMPT_CEILING_BYTES = 8000;

console.log('Running test_soul_ste100.js...');

// Soul template carries ASD-STE100 and all 9 archetypes including yamanaka.
const soulTemplate = fs.readFileSync(path.join(ROOT, 'src', 'templates', 'SOUL.md'), 'utf8');
assert(soulTemplate.includes('ASD-STE100'), 'src/templates/SOUL.md must bind ASD-STE100');
assert(soulTemplate.includes('Yamanaka'), 'src/templates/SOUL.md must include Yamanaka archetype');
assert(
  soulTemplate.includes('Verbatim carve-out'),
  'src/templates/SOUL.md must declare the verbatim carve-out for code/paths/quotes'
);

// Compact i-have-adhd skill stays lean and references ASD-STE100.
const adhdSkillPath = path.join(ROOT, 'src', 'templates', 'skills', 'i-have-adhd', 'SKILL.md');
const adhdSkill = fs.readFileSync(adhdSkillPath, 'utf8');
assert(adhdSkill.includes('ASD-STE100'), 'i-have-adhd/SKILL.md must reference soul-bound ASD-STE100');
assert(
  Buffer.byteLength(adhdSkill, 'utf8') < 4500,
  `i-have-adhd/SKILL.md should stay compact (<4500 B), got ${Buffer.byteLength(adhdSkill, 'utf8')} B`
);

// Markdown fallback parses all 9 archetypes and includes STE100 + ADHD constants.
const parsedMd = parseSoulMarkdown(soulTemplate);
assert.strictEqual(parsedMd.universal_ste100_standard, UNIVERSAL_STE100_STANDARD);
assert.strictEqual(parsedMd.universal_adhd_standard, UNIVERSAL_ADHD_STANDARD);
for (const agent of ALL_NINE) {
  assert(parsedMd.archetypes[agent], `parseSoulMarkdown must define archetype '${agent}'`);
}

// SQLite-first getSoul binds ASD-STE100 and verbatim carve-out on every agent.
const projectPath = process.cwd();
for (const agent of ALL_NINE) {
  const soul = getSoul({ agentName: agent, projectPath });
  assert(soul, `getSoul('${agent}') must return a soul object`);
  assert(
    typeof soul.universal_ste100_standard === 'string' && soul.universal_ste100_standard.includes('ASD-STE100'),
    `getSoul('${agent}') must expose universal_ste100_standard`
  );
  assert(
    soul.behavior_directive.includes('ASD-STE100 (Soul-Bound)'),
    `getSoul('${agent}').behavior_directive must include ASD-STE100`
  );
  assert(
    soul.behavior_directive.includes('verbatim'),
    `getSoul('${agent}').behavior_directive must include verbatim carve-out`
  );
  const rendered = soul.behavior_directive;
  const wordCount = rendered.trim().split(/\s+/).length;
  assert(wordCount <= 120, `getSoul('${agent}').behavior_directive has ${wordCount} words (cap 120)`);
  const orderedHeaders = [
    '### 忍 Soul:',
    '- ASD-STE100 (Soul-Bound):',
    '- ADHD Shaping (Soul-Bound):',
    '- Fundamentals:',
    '- Perception:',
    '- Reasoning:',
    '- Output:',
    '- Done When:',
    '- Refuses:'
  ];
  let prevIdx = -1;
  for (const hdr of orderedHeaders) {
    const idx = rendered.indexOf(hdr);
    assert(idx > prevIdx, `getSoul('${agent}') missing or out-of-order header: ${hdr}`);
    prevIdx = idx;
  }
  assert(rendered.includes('PASS|FAIL|BLOCKED|PARTIAL'), `getSoul('${agent}') must emit fixed verdict vocabulary`);
  assert(!/\b(probably works|looks good to me|assume it passes|trust me)\b/i.test(rendered), `getSoul('${agent}') must not contain fabricated-evidence phrasing`);
}

// Discipline contract exports slimmed 5-item ADHD_RULES and 5-item STE100_RULES.
assert.strictEqual(ADHD_RULES.length, 5, `ADHD_RULES must be slimmed to 5 pacing rules (got ${ADHD_RULES.length})`);
assert.strictEqual(STE100_RULES.length, 3, `STE100_RULES must have 3 deterministic rules (got ${STE100_RULES.length})`);
assert(COMPACT_REMINDER.includes('ASD-STE100'), 'COMPACT_REMINDER must retain ASD-STE100');
const contract = buildDisciplineContract();
assert(contract.includes('## ASD-STE100 Deterministic Language'), 'discipline contract must include STE100 section');
assert(contract.includes('## i-have-adhd Output Shaping'), 'discipline contract must include ADHD section');
assert(
  Buffer.byteLength(contract, 'utf8') <= MAX_CONTRACT_BYTES,
  `discipline contract ${Buffer.byteLength(contract, 'utf8')} B exceeds ${MAX_CONTRACT_BYTES} B`
);

// Delegation envelope preserves ASD-STE100 inside SOUL_SNIPPET_BYTES and <= 900 tokens for all 9 agents.
for (const agent of ALL_NINE) {
  const envelope = buildDelegationEnvelope({
    agentName: agent,
    projectPath,
    prompt: `verify ste100 binding for ${agent}`,
    routedSkills: []
  });
  assert(
    envelope.soul && envelope.soul.includes('ASD-STE100'),
    `${agent}: delegation soul snippet must retain ASD-STE100 inside ${SOUL_SNIPPET_BYTES} B`
  );
  const tokens = encode(envelope.text).length;
  assert(tokens <= 900, `${agent}: delegation envelope ${tokens} tokens exceeds 900`);
}

// Subagent prompts stay <= 8000 B, include ASD-STE100, and remain byte-identical on repeat.
for (const agent of SPAWNABLE) {
  const first = JSON.parse(runMcpAgent(agent, { task: `STE100 probe for ${agent}`, projectPath }));
  const second = JSON.parse(runMcpAgent(agent, { task: `STE100 probe for ${agent}`, projectPath }));
  assert.strictEqual(first.status, 'ready', `${agent}: spawn prompt must build`);
  const bytes = Buffer.byteLength(first.instructions, 'utf8');
  assert(bytes <= PROMPT_CEILING_BYTES, `${agent}: prompt ${bytes} B exceeds ${PROMPT_CEILING_BYTES} B`);
  assert(first.instructions.includes('ASD-STE100'), `${agent}: assembled prompt must include ASD-STE100`);
  assert.strictEqual(first.instructions, second.instructions, `${agent}: repeat dispatch must stay byte-identical`);
}

console.log('PASS test_soul_ste100.js');
