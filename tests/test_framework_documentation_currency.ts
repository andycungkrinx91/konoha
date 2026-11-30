'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const spec = fs.readFileSync(path.join(ROOT, 'src/mcp/build_spec_common.ts'), 'utf8');
const setupGuide = fs.readFileSync(path.join(ROOT, 'docs/SETUP-IDE.md'), 'utf8');
const workflowDiagram = fs.readFileSync(path.join(ROOT, 'docs/ALL-WORKFLOW-DIAGRAMS.md'), 'utf8');
const template = require(path.join(ROOT, 'scripts/lib/tokubetsu_flow_templates.ts'));
const joninFlow = template.generateJoninHtml();

for (const current of ['Next.js 16.3', 'Nuxt 4.3', 'Angular 20+ Signals']) {
  assert.ok(spec.includes(current), `framework source of truth must include ${current}`);
  assert.ok(setupGuide.includes(current), `IDE setup docs must include ${current}`);
  assert.ok(joninFlow.includes(current), `Jonin flow template must include ${current}`);
}
assert.ok(joninFlow.includes('SvelteKit · Svelte 5'));
assert.ok(setupGuide.includes('SvelteKit / Svelte 5'));
assert.doesNotMatch(setupGuide, /Nuxt 3|Angular v19\+/);
for (const pathRef of ['worker.ts', 'session_manager.ts', 'skill_authorization.ts']) {
  assert.ok(workflowDiagram.includes(pathRef), `workflow diagram must reference ${pathRef}`);
}
console.log('[PASS] test_framework_documentation_currency');
