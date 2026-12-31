#!/usr/bin/env node
'use strict';

/**
 * tests/test_tool_count_repo_wide_sync.ts — Verifies that EVERY file across the repository
 * stating a Konoha tool count matches the live schema count (61 tools) without drift.
 * 
 * Enforced by PLAN-RECONCILE-3.md to prevent narrow regression guards.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { listToolSchemas } = require('../dist/src/file_tools_router');

console.log('Running test_tool_count_repo_wide_sync.js...');

const ROOT = path.resolve(__dirname, '..');
const liveSchemas = listToolSchemas();
const liveCount = liveSchemas.length;

assert.strictEqual(liveCount, 61, `Live canonical tool count must be exactly 61, found ${liveCount}`);
const liveToolNames = new Set(liveSchemas.map(t => t.name));

// Tracked files and their expected assertions
const TRACKED_FILES = [
  {
    relPath: 'README.md',
    mustInclude: [
      `MCP%20Tools-61%20Canonical-10b981`,
      `alt="61 canonical MCP tools"`,
      `The unified \`konoha\` server exposes 61 canonical tools`,
      `lists 61 entries: 61 canonical tools`
    ],
    forbiddenPatterns: [
      /\b(?:60|58|57|55|48|46|45|43|42|40|39|38|37|35|33)\s+(?:canonical\s+)?(?:MCP\s+)?tools?\b/i,
      /alt="(?:60|58|57|55|56)\s+canonical/i,
      /lists\s+(?:60|59|58|57)\s+entries/i
    ]
  },
  {
    relPath: 'docs/ARCHITECTURE.md',
    mustInclude: [
      `## 🛠️ Canonical Konoha MCP Tools Matrix (61 Canonical Tools)`,
      `across \`konoha\` (61 tools)`
    ],
    forbiddenPatterns: [
      /across\s+`konoha`\s+\((?:60|58|57|56|55|46|45|43|42|40|39|38|37|35|33)\s+tools\)/i,
      /\b(?:60|58|57|56|55|46|45|43|42|40|39|38|37|35|33)\s+canonical\s+tools\b/i
    ],
    verifyMatrix: true
  },
  {
    relPath: 'docs/architecture/CANONICAL-API.md',
    mustInclude: [
      `All tools (61 active) are served through the \`konoha\` MCP server`
    ],
    forbiddenPatterns: [
      /\bAll\s+tools\s+\((?:60|58|57|56|55|46|45|43|42|40|39|38|37|35|33)\s+active\)/i
    ]
  },
  {
    relPath: 'docs/architecture/TOKEN-BASELINE.md',
    mustInclude: [
      `48 Konoha + 2 external + 4 Aislop (pre-code-intelligence roster`,
      `exactly 61 canonical tools`,
      `61 tools in manifest (61 canonical, 0 deprecated)`,
      `at any tool count other than 61`,
      `are not part of the 61`
    ],
    forbiddenPatterns: [
      /\bbetween\s+33\s+and\s+38\b/i,
      /\b33\s+tools\b/i,
      /\b35\s+canonical\s+tools\b/i,
      /\b37\s+canonical\s+tools\b/i,
      /\b40\s+canonical\s+tools\b/i,
      /\b45\s+canonical\s+tools\b/i,
      /\b46\s+canonical\s+tools\b/i,
      /\b55\s+canonical\s+tools\b/i,
      /(?:60|59|58|57)\s+tools\s+in\s+manifest/i,
      /other than (?:60|58)\b/i,
      /not part of the (?:60|58)\b/i
    ]
  },
  {
    relPath: 'docs/TROUBLESHOOTING.md',
    mustInclude: [
      `serves all 61 canonical tools`,
      `JSON listing **61 canonical tools**`
    ],
    forbiddenPatterns: [
      /serves\s+all\s+(?:60|58|57|56|55|46|45|43|42|40|39|38|37|35|33)\s+tools/i,
      /JSON\s+listing\s+\*\*(?:60|58|57|56|55|46|45|43|42|40|39|38|37|35|20)\s+tools\*\*/i
    ]
  },
  {
    relPath: 'src/pi_manager.ts',
    mustInclude: [
      `serves all 61 canonical tools through`
    ],
    forbiddenPatterns: [
      /serves\s+ALL\s+(?:60|58|57|56|55|46|45|43|42|40|39|38|37|35|33)\s+tools/i
    ]
  },
  {
    absPath: fs.existsSync(path.join(ROOT, '.agents/skills/konoha/SKILL.md'))
      ? path.join(ROOT, '.agents/skills/konoha/SKILL.md')
      : path.join(require('os').homedir(), '.agents/skills/konoha/SKILL.md'),
    relPath: fs.existsSync(path.join(ROOT, '.agents/skills/konoha/SKILL.md'))
      ? '.agents/skills/konoha/SKILL.md'
      : '~/.agents/skills/konoha/SKILL.md',
    optional: true,
    mustInclude: [
      `serves ALL 61 canonical tools`,
      `All 61 canonical MCP tools (61 total in manifest)`
    ],
    forbiddenPatterns: [
      /All\s+(?:60|58|57|56|55|50|49|47|46|45|43|42|40|39|38|37|35|33)\s+MCP\s+tools/i,
      /serves\s+ALL\s+(?:60|58|57|56|55|50|49|47|46|45|43|42|40|39|38|37|35|33)\s+tools/i,
      /(?:60|59|58|57|56|55)\s+total\s+in\s+manifest/i
    ]
  },
  {
    relPath: 'src/templates/skills/konoha/SKILL.md',
    mustInclude: [
      `serves ALL 61 canonical tools`,
      `All 61 canonical MCP tools (61 total in manifest)`
    ],
    forbiddenPatterns: [
      /All\s+(?:60|58|57|56|55|50|49|47|46|45|43|42|40|39|38|37|35|33)\s+MCP\s+tools/i,
      /serves\s+ALL\s+(?:60|58|57|56|55|50|49|47|46|45|43|42|40|39|38|37|35|33)\s+tools/i,
      /(?:60|59|58|57|56|55)\s+total\s+in\s+manifest/i
    ]
  },
  {
    relPath: 'scripts/generate_premium_flow_gifs.ts',
    mustInclude: [
      `61 canonical MCP tools · 8 coding clients`
    ],
    forbiddenPatterns: [
      /\b(?:60|58|57|56|55|50|49|47|46|45|43|42|40|39|38|37|35|33)\s+MCP\s+tools\b/i
    ]
  },
  {
    relPath: 'scripts/lib/data.json',
    mustInclude: [
      `Tool Registration (61 Tools)`
    ],
    forbiddenPatterns: [
      /Tool\s+Registration\s+\((?:60|58|57|56|55|50|49|47|46|45|43|42|40|39|38|37|35|33)\s+Tools\)/i
    ]
  }
];

// Execute validations
for (const item of TRACKED_FILES) {
  const filePath = item.absPath || path.join(ROOT, item.relPath);
  if (item.optional && !fs.existsSync(filePath)) continue;
  assert(fs.existsSync(filePath), `Tracked file must exist: ${item.relPath}`);
  const content = fs.readFileSync(filePath, 'utf-8');

  // Verify mandatory inclusions
  for (const expected of item.mustInclude) {
    assert(
      content.includes(expected),
      `[${item.relPath}] Missing expected count text: "${expected}"`
    );
  }

  // Verify forbidden stale patterns
  for (const pattern of item.forbiddenPatterns) {
    const match = content.match(pattern);
    assert(
      !match,
      `[${item.relPath}] Stale tool count pattern detected: "${match ? match[0] : ''}"`
    );
  }

  // For ARCHITECTURE.md: verify tool matrix covers all 35 canonical tools
  if (item.verifyMatrix) {
    const tableRegex = /## 🛠️ Canonical Konoha MCP Tools Matrix[\s\S]*?(?=\n###|\n##|\n---)/;
    const tableMatch = content.match(tableRegex);
    assert(tableMatch, `[${item.relPath}] Canonical Konoha MCP Tools Matrix table not found`);
    const tableContent = tableMatch[0];

    // Check that every live canonical tool name is mentioned in the matrix table
    const missingTools: unknown[] = [];
    for (const toolName of liveToolNames) {
      if (!tableContent.includes(`\`${toolName}\``)) {
        missingTools.push(toolName);
      }
    }
    assert.strictEqual(
      missingTools.length,
      0,
      `[${item.relPath}] Tools matrix is missing canonical tools: ${missingTools.join(', ')}`
    );
  }

  console.log(`  ✓ ${item.relPath} matches live count (${liveCount}) with zero drift`);
}

console.log(`✓ All tracked repo files (${TRACKED_FILES.length} files) match the ${liveCount} live canonical tools cleanly!`);
