import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loginAndUnlock } from './auth_helper.ts';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
if (!process.env.KONOHA_DB_PATH) {
  process.env.KONOHA_DB_PATH = path.join(os.tmpdir(), 'konoha_e2e_web.db');
}
if (!process.env.KONOHA_LIVE_AGENTS_DIR) {
  process.env.KONOHA_LIVE_AGENTS_DIR = path.join(os.tmpdir(), 'konoha_e2e_live_agents');
}
const sdlcManager = require(path.join(REPO_ROOT, 'dist/src/workflow/kage-reviewer/sdlc_manager.js'));
const { saveWorkflowStatus } = require(path.join(REPO_ROOT, 'dist/src/mcp/workflow_common.js'));

const BASE_URL = 'http://127.0.0.1:4173';

interface GateFixtureStatusRow {
  id?: string;
  description: string;
  status: string;
  review_mode?: string;
  client?: string;
  slop_result?: Record<string, unknown>;
  dor_result?: Record<string, unknown>;
  evidence?: Record<string, unknown>;
}

function createTempGateFixture(
  prefix: string,
  id: string,
  statusRow: GateFixtureStatusRow,
  workflowStatus: Record<string, unknown>,
  planText: string | null = null
) {
  const dir = fs.mkdtempSync(path.join(os.homedir(), prefix));
  if (planText !== null) {
    fs.writeFileSync(path.join(dir, 'plan.md'), planText, 'utf8');
  }
  saveWorkflowStatus(dir, {
    task_id: id,
    project_path: dir,
    ...workflowStatus
  });
  sdlcManager.createTask({
    id,
    description: statusRow.description,
    status: statusRow.status,
    review_mode: statusRow.review_mode || 'cross-provider',
    project_path: dir,
    client: statusRow.client || 'omp',
    slop_result: statusRow.slop_result || { pass: true, score: 100, findings: [] },
    dor_result: statusRow.dor_result || { ready: true, score: 100, missing: [] },
    evidence: statusRow.evidence || {}
  });
  return {
    dir,
    cleanup() {
      try { sdlcManager.deleteTask(id); } catch (_) { /* ignore missing cleanup row */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
  };
}

test.describe('Gate 1 and Gate 2 Approval Review UI', () => {
  test.beforeEach(async ({ page }) => {
    await loginAndUnlock(page);
  });

  test('Gate 1 exposes PLAN.md sections, navigation, validation, revise, reject, and approve', async ({ page }) => {
    test.setTimeout(90000);
    const taskId = `task_e2e_gate1_${Date.now()}`;
    const planBody = [
      '# Context',
      'Audit existing `/api/v1/sdlc/tasks/:id` contract and isolate UI changes to `apps/web/`.',
      '',
      '# Approach',
      '1. Render split-pane **Plan Review** outline matching the OMP TUI.',
      '2. Wire approve, revise, and reject verdicts cleanly.',
      '',
      '# Critical files',
      '- `apps/web/src/lib/features/tasks/GateReviewModal.svelte`',
      '- `apps/web/src/lib/features/tasks/Tasks.svelte`',
      '',
      '# Verification',
      '- Run `pnpm --dir apps/web run check` with 0 errors.',
      '',
      '# Assumptions & contingencies',
      '- Preserve unrelated working-tree changes in `src/`.'
    ].join('\n');

    const fixture = createTempGateFixture(
      '.konoha-gate1-e2e-',
      taskId,
      { id: taskId, description: 'Gate 1 OMP Plan Review Verification', status: 'pending_plan_approval' },
      {
        phase: 'plan_approval',
        status: 'pending_plan_approval',
        hitl_gate: 'pending_plan_approval',
        plan: '',
        tasks: [
          { id: 't-ui-1', agent: 'jonin', task: 'Implement GateReviewModal', status: 'pending' }
        ]
      },
      planBody
    );

    try {
      await page.goto(`${BASE_URL}/tasks`);
      const openBtn = page.getByTestId(`review-gate1-${taskId}`);
      await expect(openBtn).toBeVisible({ timeout: 15000 });
      await openBtn.click();

      const modal = page.getByTestId('gate-review-modal');
      await expect(modal).toBeVisible();
      await expect(page.getByTestId('gate-review-badge')).toContainText('Gate 1');
      await expect(page.getByTestId('gate1-plan-source')).toContainText('plan.md');
      await expect(page.getByTestId('gate1-plan-path')).toContainText(path.join(fs.realpathSync(fixture.dir), 'contract.jsonl'));

      // Outline rail lists all 5 PLAN.md sections and navigates between them
      const outlineRail = page.getByTestId('gate-outline-rail');
      for (const heading of ['Context', 'Approach', 'Critical files', 'Verification', 'Assumptions & contingencies']) {
        await expect(outlineRail.getByRole('button', { name: heading })).toBeVisible();
      }
      const verificationNav = outlineRail.getByRole('button', { name: 'Verification' });
      await verificationNav.click();
      await expect(verificationNav).toHaveAttribute('aria-current', 'location');
      await expect(page.getByTestId('gate-content-pane')).toContainText('pnpm --dir apps/web run check');

      // Raw PLAN.md toggle exposes raw text verbatim
      await page.getByTestId('gate1-view-raw').click();
      await expect(page.getByTestId('gate1-raw-plan')).toContainText('# Assumptions & contingencies');
      await page.getByTestId('gate1-view-formatted').click();

      // Roving tabindex & keyboard arrow navigation across verdict radios
      const approveRadio = page.getByTestId('gate-action-approve');
      const reviseRadio = page.getByTestId('gate-action-revise');
      const rejectRadio = page.getByTestId('gate-action-reject');

      await expect(approveRadio).toHaveAttribute('aria-checked', 'true');
      await expect(approveRadio).toHaveAttribute('tabindex', '0');
      await expect(reviseRadio).toHaveAttribute('tabindex', '-1');
      await expect(rejectRadio).toHaveAttribute('tabindex', '-1');

      await approveRadio.focus();
      await page.keyboard.press('ArrowRight');
      await expect(reviseRadio).toHaveAttribute('aria-checked', 'true');
      await expect(reviseRadio).toHaveAttribute('tabindex', '0');
      await expect(approveRadio).toHaveAttribute('tabindex', '-1');
      await expect(reviseRadio).toBeFocused();

      await page.keyboard.press('ArrowDown');
      await expect(rejectRadio).toHaveAttribute('aria-checked', 'true');
      await expect(rejectRadio).toHaveAttribute('tabindex', '0');
      await expect(reviseRadio).toHaveAttribute('tabindex', '-1');
      await expect(rejectRadio).toBeFocused();

      await page.keyboard.press('ArrowUp');
      await expect(reviseRadio).toHaveAttribute('aria-checked', 'true');
      await expect(reviseRadio).toBeFocused();

      // Single Tab stop moves from checked radio directly into revision textarea
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('gate-refinement-input')).toBeFocused();

      // Revise without feedback shows explicit validation error and never swallows submit
      await page.getByTestId('gate-action-revise').click();
      await page.getByTestId('gate-submit-btn').click();
      await expect(page.getByTestId('gate-verdict-error')).toContainText('Enter revision guidance');

      // Submit valid revision -> persists plan_refinement and keeps pending_plan_approval
      await page.getByTestId('gate-refinement-input').fill('Include mobile 390px overflow assertion');
      await page.getByTestId('gate-submit-btn').click();
      await expect(modal).toBeHidden({ timeout: 15000 });

      const afterRevise = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'status.json'), 'utf8'));
      expect(afterRevise.plan_refinement).toBe('Include mobile 390px overflow assertion');
      expect(afterRevise.plan_rejected_count).toBe(1);

      // Re-open (after simulating Kage re-parking at Gate 1) and test Reject & Regenerate
      saveWorkflowStatus(fixture.dir, {
        ...afterRevise,
        phase: 'plan_approval',
        hitl_gate: 'pending_plan_approval',
        status: 'pending_plan_approval'
      });
      await openBtn.click();
      await expect(modal).toBeVisible();
      await page.getByTestId('gate-action-reject').click();
      await page.getByTestId('gate-submit-btn').click();
      await expect(modal).toBeHidden({ timeout: 15000 });

      const afterReject = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'status.json'), 'utf8'));
      expect(afterReject.plan_rejected_count).toBe(2);

      // Re-park at Gate 1 and approve -> transitions to in_progress
      saveWorkflowStatus(fixture.dir, {
        ...afterReject,
        phase: 'plan_approval',
        hitl_gate: 'pending_plan_approval',
        status: 'pending_plan_approval'
      });
      await openBtn.click();
      await expect(modal).toBeVisible();
      await page.getByTestId('gate-action-approve').click();
      await page.getByTestId('gate-submit-btn').click();
      await expect(modal).toBeHidden({ timeout: 15000 });

      const afterApprove = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'status.json'), 'utf8'));
      expect(afterApprove.plan_approved).toBe(true);
      expect(afterApprove.phase).toBe('execute');
      await expect(page.getByTestId(`review-gate1-${taskId}`)).toHaveCount(0);
    } finally {
      fixture.cleanup();
    }
  });

  test('Gate 1 surfaces missing plan and detail API failure without silent errors', async ({ page }) => {
    test.setTimeout(60000);
    const taskId = `task_e2e_gate1_err_${Date.now()}`;
    const fixture = createTempGateFixture(
      '.konoha-gate1-err-',
      taskId,
      { id: taskId, description: 'Gate 1 Missing Plan & Error Check', status: 'pending_plan_approval' },
      { phase: 'plan_approval', hitl_gate: 'pending_plan_approval', plan: '', tasks: [] },
      null
    );

    try {
      await page.goto(`${BASE_URL}/tasks`);
      const openBtn = page.getByTestId(`review-gate1-${taskId}`);
      await expect(openBtn).toBeVisible({ timeout: 15000 });

      // Simulate API failure on first fetch -> visible error + retry button
      let failOnce = true;
      await page.route(`**/api/v1/sdlc/tasks/${taskId}`, async (route) => {
        if (failOnce && route.request().method() === 'GET') {
          failOnce = false;
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Simulated gate fetch error', error_id: 'err_gate_test' })
          });
          return;
        }
        await route.continue();
      });

      await openBtn.click();
      await expect(page.getByTestId('gate-review-error')).toContainText('Simulated gate fetch error');
      await page.getByTestId('gate-retry-btn').click();

      // After retry succeeds, missing plan notice must be explicitly surfaced
      await expect(page.getByTestId('gate1-plan-source')).toContainText('not_recorded');
      await expect(page.getByTestId('gate1-source-notice')).toContainText('not_recorded');
      await page.getByTestId('gate-close-btn').click();
    } finally {
      fixture.cleanup();
    }
  });

  test('Gate 2 displays completed work, changed files, evidence, and risks across revise/reject/approve', async ({ page }) => {
    test.setTimeout(90000);
    const taskId = `task_e2e_gate2_${Date.now()}`;
    const reportPath = path.join(os.homedir(), `.konoha-gate2-report-${Date.now()}.md`);
    fs.writeFileSync(reportPath, '# Delivery Report\nImplemented Gate UI and verification tests.', 'utf8');

    const baseStatus = {
      phase: 'delivery_signoff',
      status: 'pending_human_signoff',
      hitl_gate: 'pending_human_signoff',
      confidence: 98,
      report: reportPath,
      review: {
        approved: true,
        findings: ['Verify mobile 390px layout stays overflow-free']
      },
      tasks: [
        {
          id: 'sub-fe-1',
          agent: 'jonin',
          task: 'Build GateReviewModal and Gate2DeliveryPane',
          status: 'completed',
          result: 'Implemented split-pane Gate 1 and Gate 2 review UI.',
          files_modified: ['apps/web/src/lib/features/tasks/GateReviewModal.svelte'],
          validation: ['pnpm --dir apps/web run check exited 0', 'gate_review.test.mjs passed']
        },
        {
          id: 'sub-qa-2',
          agent: 'anbu',
          task: 'Run secondary audit',
          status: 'completed',
          result: 'Completed audit pass.',
          files_modified: ['src/web/controllers/sdlc_controller.ts'],
          validation: []
        }
      ]
    };

    const fixture = createTempGateFixture(
      '.konoha-gate2-e2e-',
      taskId,
      { id: taskId, description: 'Gate 2 Delivery Review Verification', status: 'pending_human_signoff' },
      baseStatus
    );

    try {
      await page.goto(`${BASE_URL}/tasks`);
      const openBtn = page.getByTestId(`review-gate2-${taskId}`);
      await expect(openBtn).toBeVisible({ timeout: 15000 });
      await openBtn.click();

      const modal = page.getByTestId('gate-review-modal');
      await expect(modal).toBeVisible();
      await expect(page.getByTestId('gate-review-badge')).toContainText('Gate 2');
      await expect(page.getByTestId('gate2-confidence-badge')).toContainText('98%');
      await expect(page.getByTestId('gate2-completed-list')).toContainText('Build GateReviewModal and Gate2DeliveryPane');
      await expect(page.getByTestId('gate2-files-list')).toContainText('apps/web/src/lib/features/tasks/GateReviewModal.svelte');
      await expect(page.getByTestId('gate2-evidence-list')).toContainText('pnpm --dir apps/web run check exited 0');
      await expect(page.getByTestId('gate2-evidence-list')).toContainText('No checks recorded');
      await expect(page.getByTestId('gate2-risks-list')).toContainText('Verify mobile 390px layout stays overflow-free');
      await expect(page.getByTestId('gate2-risks-list')).toContainText('No validation evidence recorded for: sub-qa-2');

      // Mobile viewport overflow check while modal is open
      await page.setViewportSize({ width: 390, height: 844 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
      await page.setViewportSize({ width: 1280, height: 800 });

      // Revise requires remediation instructions
      await page.getByTestId('gate-action-revise').click();
      await page.getByTestId('gate-submit-btn').click();
      await expect(page.getByTestId('gate-verdict-error')).toContainText(/remediation instructions/i);

      await page.getByTestId('gate-refinement-input').fill('Record validation command for sub-qa-2');
      await page.getByTestId('gate-submit-btn').click();
      await expect(modal).toBeHidden({ timeout: 15000 });

      const afterRevise = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'status.json'), 'utf8'));
      expect(afterRevise.remediation_cycles).toBe(1);
      expect(afterRevise.remediation_feedback).toBe('Record validation command for sub-qa-2');

      // Re-park at Gate 2 and approve sign-off -> transitions to completed
      saveWorkflowStatus(fixture.dir, { task_id: taskId, project_path: fixture.dir, ...baseStatus });
      sdlcManager.updateTask(taskId, { status: 'pending_human_signoff' });
      await page.getByRole('button', { name: 'Refresh', exact: true }).click();

      await expect(openBtn).toBeVisible({ timeout: 15000 });
      await openBtn.click();
      await expect(modal).toBeVisible();
      await page.getByTestId('gate-action-approve').click();
      await page.getByTestId('gate-submit-btn').click();
      await expect(modal).toBeHidden({ timeout: 15000 });

      const afterSignoff = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'status.json'), 'utf8'));
      expect(afterSignoff.human_signed_off).toBe(true);
      expect(afterSignoff.phase).toBe('done');
    } finally {
      fixture.cleanup();
      try { fs.rmSync(reportPath, { force: true }); } catch (_) { /* ignore */ }
    }
  });
});
