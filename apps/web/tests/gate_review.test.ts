#!/usr/bin/env node
/**
 * Unit tests for Gate 1 and Gate 2 approval review helpers:
 * - PLAN.md section parsing & navigation IDs (Context, Approach, Critical files, Verification, Assumptions & contingencies)
 * - Safe markdown block & inline tokenization (never injecting raw HTML)
 * - Gate 1 & Gate 2 view-model normalization including missing-plan & unvalidated-evidence cases
 * - Verdict payload builder validation and negative error branches
 */
import assert from 'node:assert/strict';
import {
  resolveGateKind,
  slugifySectionId,
  parsePlanSections,
  tokenizeInlineMarkdown,
  parseMarkdownBlocks,
  normalizeGate1ViewModel,
  normalizeGate2ViewModel,
  buildGateVerdictPayload
} from '../src/lib/features/tasks/gateReviewHelpers.ts';
import {
  formatPhaseLabel,
  normalizeWorkflowBrief,
  normalizeWorkflowTodos,
  normalizeWorkflowTodoStatus,
  resolvePlanModelWithWorkflow
} from '../src/lib/features/tasks/workflowDetailHelpers.ts';

const samplePlan = [
  '# Context',
  'Reviewed `src/web/controllers/sdlc_controller.ts` for Gate 1 payload.',
  '',
  '## Approach',
  '1. **Split-pane layout**. Match OMP plan review outline.',
  '- Keep `Tasks.svelte` <= 700 lines.',
  '',
  '## Critical files',
  '- `apps/web/src/lib/features/tasks/GateReviewModal.svelte`',
  '',
  '## Verification',
  '```bash',
  'pnpm --dir apps/web run check',
  '```',
  '',
  '## Assumptions & contingencies',
  '> Fallback cleanly when `plan_path` is null.'
].join('\n');

const sections = parsePlanSections(samplePlan);
assert.deepEqual(
  sections.map((s) => s.title),
  ['Context', 'Approach', 'Critical files', 'Verification', 'Assumptions & contingencies'],
  'parsePlanSections must preserve all 5 OMP Plan Review headings'
);
assert.equal(slugifySectionId('Assumptions & contingencies', 4, 'g1'), 'g1-4-assumptions-contingencies');

const preambleSections = parsePlanSections('Unheaded intro line\n## Next\nDetails');
assert.equal(preambleSections[0].title, 'Preamble');
assert.equal(preambleSections[1].title, 'Next');
assert.deepEqual(parsePlanSections(''), []);

const blocks = parseMarkdownBlocks(sections[1].content + '\n' + sections[3].content + '\n' + sections[4].content);
assert.equal(blocks[0].kind, 'list');
if (blocks[0].kind === 'list') {
  assert.equal(blocks[0].ordered, true);
}
assert.equal(blocks[1].kind, 'code');
if (blocks[1].kind === 'code') {
  assert.equal(blocks[1].lang, 'bash');
}
assert.equal(blocks[2].kind, 'quote');

const inlineTokens = tokenizeInlineMarkdown('Use **Gate 1** with `plan.md` and <img src=x onerror=alert(1)>');
assert.ok(inlineTokens.some((t) => t.kind === 'strong' && t.text === 'Gate 1'));
assert.ok(inlineTokens.some((t) => t.kind === 'code' && t.text === 'plan.md'));
assert.ok(inlineTokens.some((t) => t.kind === 'text' && t.text.includes('<img src=x onerror=alert(1)>')));

// Gate 1 normalization: happy path vs missing plan & null plan_path
const g1Happy = normalizeGate1ViewModel(
  { id: 't1', status: 'pending_plan_approval', project_path: '/home/u/.konoha/t1' },
  {
    gate: 'gate_1',
    status: 'pending_plan_approval',
    plan: samplePlan,
    plan_path: '/home/u/.konoha/t1/plan.md',
    plan_sections: sections,
    plan_source: 'plan.md',
    tasks: [{ id: 'sub-1', agent: 'jonin', task: 'Build GateReviewModal', status: 'pending' }]
  }
);
assert.equal(g1Happy.isPlanMissing, false);
assert.equal(g1Happy.sourceNotice, null);
assert.equal(g1Happy.sections.length, 5);
assert.equal(g1Happy.tasks[0].agent, 'jonin');

const g1Missing = normalizeGate1ViewModel(
  { id: 't2', status: 'pending_plan_approval' },
  {
    gate: 'gate_1',
    status: 'pending_plan_approval',
    plan: 'Plan text was not recorded for this task.',
    plan_path: null,
    plan_source: 'not_recorded',
    plan_sections: []
  }
);
assert.equal(g1Missing.isPlanMissing, true);
assert.ok(g1Missing.sourceNotice && g1Missing.sourceNotice.includes('not_recorded'));

const g1NoGate = normalizeGate1ViewModel({ id: 't3', status: 'pending_plan_approval' }, null);
assert.equal(g1NoGate.isPlanMissing, true);
assert.ok(g1NoGate.sourceNotice && g1NoGate.sourceNotice.includes('No live workflow gate directory'));

// Gate 2 normalization & kind resolution
assert.equal(resolveGateKind({ id: 't4', status: 'pending_human_signoff' }, null), 'gate_2');
assert.equal(resolveGateKind({ id: 't4', status: 'pending' }, { gate: 'gate_2' }), 'gate_2');

const g2Model = normalizeGate2ViewModel(
  { id: 't4', status: 'pending_human_signoff' },
  {
    gate: 'gate_2',
    confidence: 97,
    implemented: '- [jonin] Added Gate UI',
    modified_files: ['apps/web/src/lib/features/tasks/GateReviewModal.svelte'],
    completed_work: [{ id: 'w1', agent: 'jonin', task: 'Build Gate UI', summary: 'Done', files_modified: ['GateReviewModal.svelte'] }],
    validation_evidence: [{ task_id: 'w1', agent: 'jonin', status: 'completed', checks: [] }],
    risks: ['No validation evidence recorded for: w1', 'Kage confidence below 100 (97%).'],
    report_path: '/home/u/.konoha/t4/final_report.md',
    report: '/home/u/.konoha/t4/final_report.md'
  }
);
assert.equal(g2Model.confidence, 97);
assert.equal(g2Model.hasRecordedRisks, true);
assert.equal(g2Model.sections.length, 6);
assert.equal(g2Model.sections[0].tone, 'warning');
assert.equal(g2Model.sections[4].tone, 'danger');

// Verdict payload validation & contract mapping (including error branches)
const emptyReviseG1 = buildGateVerdictPayload('gate_1', 'revise', '   ', true);
assert.equal(emptyReviseG1.ok, false);
if (!emptyReviseG1.ok) {
  assert.ok(emptyReviseG1.error.includes('revision guidance'));
}

const emptyReviseG2 = buildGateVerdictPayload('gate_2', 'revise', '', true);
assert.equal(emptyReviseG2.ok, false);
if (!emptyReviseG2.ok) {
  assert.match(emptyReviseG2.error, /remediation instructions/i);
}

const g1Approve = buildGateVerdictPayload('gate_1', 'approve', '', true);
assert.deepEqual(g1Approve, { ok: true, body: { action: 'approve', choice: '1. Compact and approve' } });

const g1Revise = buildGateVerdictPayload('gate_1', 'revise', 'Add Postgres adapter', true);
assert.deepEqual(g1Revise, { ok: true, body: { action: 'refine', choice: 'Input Refine PLAN', refinement: 'Add Postgres adapter' } });

const g1Reject = buildGateVerdictPayload('gate_1', 'reject', '', true);
assert.deepEqual(g1Reject, { ok: true, body: { action: 'reject', choice: '2. Reject and Regenerate PLAN' } });

const g2Reject = buildGateVerdictPayload('gate_2', 'reject', '', true);
assert.equal(g2Reject.ok, true);
if (g2Reject.ok) {
  assert.equal(g2Reject.body.action, 'remediation');
  assert.equal(g2Reject.body.choice, '2. Remediation');
  assert.ok(typeof g2Reject.body.refinement === 'string' && g2Reject.body.refinement.length > 0);
}

const fallbackReject = buildGateVerdictPayload('gate_2', 'reject', '', false);
assert.deepEqual(fallbackReject, {
  ok: true,
  body: { status: 'remediating', note: 'Delivery rejected during Gate 2 sign-off; remediation requested.' }
});

// Post-Gate-1 workflow Brief, Todo, and preserved Plan visibility checks
assert.equal(formatPhaseLabel('in_progress'), 'In Progress');
assert.equal(normalizeWorkflowBrief(null), null);
const normalizedBrief = normalizeWorkflowBrief({
  objective: 'Ship Brief, Plan, and Todo visibility in web console',
  plan_reference: '/tmp/task_1/contract.jsonl',
  validation_criteria: 'pnpm --dir apps/web run check passes with 0 errors',
  architecture_boundaries: { zero_slop: true, circuit_breaker_active: true, token_budget: 24000, max_remediations: 3 }
});
assert.ok(normalizedBrief);
assert.equal(normalizedBrief.boundaries.zeroSlop, true);
assert.equal(normalizedBrief.boundaries.tokenBudget, 24000);

assert.deepEqual(normalizeWorkflowTodoStatus('completed'), { badge: 'done', label: 'Done' });
assert.deepEqual(normalizeWorkflowTodoStatus('in_progress'), { badge: 'in_progress', label: 'In Progress' });
assert.deepEqual(normalizeWorkflowTodoStatus('blocked'), { badge: 'failed', label: 'Blocked' });
assert.deepEqual(normalizeWorkflowTodoStatus('pending'), { badge: 'pending', label: 'Pending' });

const todoProgress = normalizeWorkflowTodos([
  { id: 'w1', task: 'Wire contracts', agent: 'jonin', status: 'completed' },
  { id: 'w2', task: 'Build TodoPane', agent: 'jonin', status: 'in_progress', parallel_group: 'ui' },
  { id: 'w3', task: 'Add unit tests', agent: 'anbu', status: 'pending' },
  { id: 'w4', task: 'Fix flaky probe', agent: 'akatsuki', status: 'blocked' }
]);
assert.equal(todoProgress.total, 4);
assert.equal(todoProgress.done, 1);
assert.equal(todoProgress.inProgress, 1);
assert.equal(todoProgress.pending, 1);
assert.equal(todoProgress.failed, 1);
assert.equal(todoProgress.percent, 25);

const postGatePlan = resolvePlanModelWithWorkflow(
  { id: 't-approved', status: 'in_progress', project_path: '/home/u/.konoha/t-approved' },
  null,
  {
    phase: 'in_progress',
    plan: samplePlan,
    plan_path: '/home/u/.konoha/t-approved/contract.jsonl',
    brief: { objective: 'Keep approved plan visible' },
    tasks: [{ id: 'w1', task: 'Execute phase 2', agent: 'jonin', status: 'in_progress' }]
  }
);
assert.equal(postGatePlan.isPlanMissing, false, 'Post-Gate-1 plan must remain visible from workflow.plan even when gate is null');
assert.equal(postGatePlan.sections.length, 5);
assert.equal(postGatePlan.tasks[0].agent, 'jonin');
assert.equal(postGatePlan.tasks[0].status, 'in progress');

console.log('✅ gate_review.test.ts: all Gate 1 & Gate 2 parsing, workflow brief/todo/plan normalization, XSS escaping, and verdict contract checks passed');
