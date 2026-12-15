// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  WORKSPACE_PLAN_MARKER,
  writeWorkspacePlanFile,
  readWorkspacePlanFile
} = require('../dist/src/mcp/workspace_plan');
const {
  buildGate1Prompt,
  resolveGate1Plan,
  parseGateChoice,
  applyGate1Choice
} = require('../dist/src/mcp/workflow_gates');
const { saveWorkflowStatus } = require('../dist/src/mcp/workflow_common');
const { applyGate1RefinementToStatus, workspacePlanMatchesPrompt } = require('../dist/src/mcp/gate1_refinement_router');
const { planNode } = require('../dist/src/mcp/langgraph/nodes/plan');
const { todoNode } = require('../dist/src/mcp/langgraph/nodes/todo');

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_ws_plan_test_'));
  const cleanupDirs: string[] = [tmpRoot];

  try {
    // Fresh harness project folder gets <projectPath>/PLAN.md at Gate 1 and workspace_plan_path in Gate 1 envelope
    const projFresh = path.join(tmpRoot, 'fresh-project');
    const taskFresh = path.join(tmpRoot, 'tasks', 'task_ws_1');
    fs.mkdirSync(projFresh, { recursive: true });
    fs.mkdirSync(taskFresh, { recursive: true });

    const planV1 = '# Service Plan\n\n## Phase 1 API\n- Build health endpoint cleanly';
    const tasksV1 = [{ id: 'task_1', agent: 'anbu', task: 'Build health endpoint cleanly', status: 'pending' }];
    const g1Raw = buildGate1Prompt(
      { task_id: 'task_ws_1', project_path: projFresh, tasks: tasksV1, plan: planV1 },
      taskFresh,
      'task_ws_1',
      planV1,
      { client: 'antigravity', projectPath: projFresh }
    );
    const g1 = JSON.parse(g1Raw) as Record<string, any>;
    const expectedWsPlan = path.join(fs.realpathSync(projFresh), 'PLAN.md');

    assert.strictEqual(g1.workspace_plan_path, expectedWsPlan, 'Gate 1 envelope must expose workspace_plan_path');
    assert.ok(g1.message.includes(expectedWsPlan), 'Gate 1 message must surface workspace_plan_path');
    assert.ok(g1.picker.preview.includes(expectedWsPlan), 'Gate 1 picker.preview must surface workspace_plan_path');
    assert.ok(fs.existsSync(expectedWsPlan), 'Gate 1 must write <projectPath>/PLAN.md');

    const writtenV1 = fs.readFileSync(expectedWsPlan, 'utf8');
    assert.ok(writtenV1.startsWith(WORKSPACE_PLAN_MARKER), 'Managed PLAN.md must start with KONOHA-GATE1-PLAN marker');
    assert.ok(writtenV1.includes('Build health endpoint cleanly'), 'Managed PLAN.md must contain compiled plan body');
    assert.ok(writtenV1.includes('## Tasks & TODOs'), 'Managed PLAN.md must include parsed task checklist when not inline');
    assert.strictEqual(fs.existsSync(path.join(projFresh, '.gitignore')), false, '.gitignore must never be created in user project');
    console.log('  ✓ Fresh project receives managed PLAN.md + workspace_plan_path without .gitignore');

    // Reject & regenerate updates the managed PLAN.md cleanly via planNode / buildGate1Prompt
    const statusObj: Record<string, any> = {
      task_id: 'task_ws_1',
      project_path: projFresh,
      phase: 'plan_approval',
      hitl_gate: 'pending_plan_approval',
      plan: planV1,
      tasks: tasksV1
    };
    const rejectChoice = parseGateChoice('Reject and Regenerate PLAN', 'Add rate limiting in Phase 1');
    const rejRes = applyGate1Choice(rejectChoice, statusObj, taskFresh, { updateTask: () => ({}) });
    assert.strictEqual(rejRes.regenerated, true);

    const planV2 = '# Service Plan v2\n\n## Phase 1 API\n- Build health endpoint with token bucket rate limiting';
    statusObj.plan = planV2;
    saveWorkflowStatus(taskFresh, statusObj);
    const g1RegenDirect = JSON.parse(buildGate1Prompt(
      statusObj,
      taskFresh,
      'task_ws_1',
      planV2,
      { client: 'antigravity', projectPath: projFresh }
    )) as Record<string, any>;
    assert.strictEqual(g1RegenDirect.workspace_plan_path, expectedWsPlan);

    const regenNodeRes = await planNode({
      taskDir: taskFresh,
      threadId: 'task_ws_1',
      projectPath: projFresh,
      client: 'antigravity',
      status: statusObj
    });
    const g1Regen = JSON.parse(String(regenNodeRes.result));
    assert.strictEqual(g1Regen.workspace_plan_path, expectedWsPlan);
    const writtenV2 = fs.readFileSync(expectedWsPlan, 'utf8');
    assert.ok(writtenV2.startsWith(WORKSPACE_PLAN_MARKER), 'Regenerated PLAN.md keeps marker');
    assert.ok(writtenV2.includes('token bucket rate limiting'), 'Reject & regenerate must update managed PLAN.md');
    assert.ok(!writtenV2.includes('Service Plan\n\n## Phase 1 API\n- Build health endpoint cleanly'), 'Stale v1 plan must be replaced');
    console.log('  ✓ Reject & regenerate updates managed PLAN.md cleanly');

    // Pre-existing user-authored PLAN.md (without marker) is parsed by resolveGate1Plan and NOT overwritten
    const projUser = path.join(tmpRoot, 'user-authored-project');
    const taskUser = path.join(tmpRoot, 'tasks', 'task_user_1');
    fs.mkdirSync(projUser, { recursive: true });
    fs.mkdirSync(taskUser, { recursive: true });

    const userPlanPath = path.join(projUser, 'PLAN.md');
    const userGitignorePath = path.join(projUser, '.gitignore');
    const userPlanBody = '# My Custom Project Plan\n\n## Work\n- [anbu]: Keep existing user-authored plan intact\n';
    const userGitignoreBody = 'node_modules/\n';
    fs.writeFileSync(userPlanPath, userPlanBody, 'utf8');
    fs.writeFileSync(userGitignorePath, userGitignoreBody, 'utf8');

    const parsedFromWorkspace = readWorkspacePlanFile(projUser, taskUser);
    assert.strictEqual(parsedFromWorkspace, userPlanBody.trim(), 'readWorkspacePlanFile must read user-authored PLAN.md');

    const resolvedFromWorkspace = resolveGate1Plan(
      { task_id: 'task_user_1', project_path: projUser, tasks: [] },
      taskUser,
      undefined,
      projUser
    );
    assert.strictEqual(resolvedFromWorkspace.source, 'workspace_plan.md', 'resolveGate1Plan must fall back to workspace PLAN.md when contract/status lack plan');
    assert.strictEqual(resolvedFromWorkspace.content, userPlanBody.trim());

    const g1User = JSON.parse(buildGate1Prompt(
      { task_id: 'task_user_1', project_path: projUser, tasks: [] },
      taskUser,
      'task_user_1',
      undefined,
      { client: 'antigravity', projectPath: projUser }
    ));
    assert.strictEqual(g1User.plan, userPlanBody.trim(), 'Gate 1 must surface user-authored PLAN.md content');
    assert.strictEqual(fs.readFileSync(userPlanPath, 'utf8'), userPlanBody, 'User-authored PLAN.md without marker must NOT be overwritten');
    assert.strictEqual(fs.readFileSync(userGitignorePath, 'utf8'), userGitignoreBody, 'Existing .gitignore must NOT be modified');
    console.log('  ✓ User-authored PLAN.md parsed by resolveGate1Plan and preserved untouched');

    // Symlink PLAN.md pointing outside project folder is refused safely for both write and read
    const projSymlink = path.join(tmpRoot, 'symlink-project');
    const taskSymlink = path.join(tmpRoot, 'tasks', 'task_sym_1');
    const outsideVictim = path.join(tmpRoot, 'outside-secret.md');
    fs.mkdirSync(projSymlink, { recursive: true });
    fs.mkdirSync(taskSymlink, { recursive: true });
    fs.writeFileSync(outsideVictim, 'OUTSIDE_ORIGINAL_CONTENT', 'utf8');
    fs.symlinkSync(outsideVictim, path.join(projSymlink, 'PLAN.md'));

    const writeSymRes = writeWorkspacePlanFile(projSymlink, planV1, { taskId: 'task_sym_1', taskDir: taskSymlink });
    assert.strictEqual(writeSymRes, null, 'writeWorkspacePlanFile must refuse symlink PLAN.md');
    assert.strictEqual(fs.readFileSync(outsideVictim, 'utf8'), 'OUTSIDE_ORIGINAL_CONTENT', 'Outside symlink target must remain untouched');
    assert.strictEqual(readWorkspacePlanFile(projSymlink, taskSymlink), '', 'readWorkspacePlanFile must refuse symlink PLAN.md');

    const g1Sym = JSON.parse(buildGate1Prompt(
      { task_id: 'task_sym_1', project_path: projSymlink, tasks: tasksV1, plan: planV1 },
      taskSymlink,
      'task_sym_1',
      planV1,
      { projectPath: projSymlink }
    ));
    assert.strictEqual(g1Sym.workspace_plan_path, null, 'Gate 1 must report null workspace_plan_path when PLAN.md is a symlink');
    assert.strictEqual(fs.readFileSync(outsideVictim, 'utf8'), 'OUTSIDE_ORIGINAL_CONTENT');
    console.log('  ✓ Symlink PLAN.md refused safely without clobbering outside target');

    // Protected system/internal directories (filesystem root, homedir, ~/.konoha/tmp, taskDir) are refused
    assert.strictEqual(writeWorkspacePlanFile('/', planV1), null, 'Filesystem root must be refused');
    assert.strictEqual(writeWorkspacePlanFile(os.homedir(), planV1), null, 'Home root must be refused');
    assert.strictEqual(writeWorkspacePlanFile(path.join(os.homedir(), '.konoha', 'tmp'), planV1), null, '~/.konoha/tmp must be refused');
    assert.strictEqual(writeWorkspacePlanFile(taskFresh, planV1, { taskDir: taskFresh }), null, 'Task dir itself must be refused');
    console.log('  ✓ Protected root/home/tmp/task directories refused safely');

    // Fresh planNode pause without pre-populated status.plan compiles a full detailed Action Plan (not a 1-line stub)
    const projAuto = path.join(tmpRoot, 'silva-fashion-store');
    const taskAuto = path.join(tmpRoot, 'tasks', 'task_auto_silva_1');
    fs.mkdirSync(projAuto, { recursive: true });
    fs.mkdirSync(taskAuto, { recursive: true });
    const rawUserPrompt = '/konoha please build new website from nextjs with name `Silva Fashion Store` with 50 sample product and already have dummy QRIS PAYMENT.';
    const initialPlanNodeRes = await planNode({
      taskDir: taskAuto,
      threadId: 'task_auto_silva_1',
      client: 'claudecode',
      projectPath: projAuto,
      prompt: rawUserPrompt,
      status: {
        task_id: 'task_auto_silva_1',
        project_path: projAuto,
        client: 'claudecode',
        prompt: rawUserPrompt,
        selected_agent: 'jonin',
        execution_track: 'full_sdlc',
        routed_skills: ['jonin-skill', 'jonin-skill/nextjs-ui-expert'],
        tasks: [{ id: 'task_1', agent: 'jonin', task: rawUserPrompt, status: 'in_progress' }]
      }
    });
    const g1Auto = JSON.parse(initialPlanNodeRes.result);
    const autoPlanPath = path.join(projAuto, 'PLAN.md');
    assert.strictEqual(fs.realpathSync(g1Auto.workspace_plan_path), fs.realpathSync(autoPlanPath));
    assert.strictEqual(g1Auto.plan_source, 'status', 'Compiled Gate 1 plan must come from status, not recorded_tasks stub');
    assert.ok(Array.isArray(g1Auto.tasks) && g1Auto.tasks.length >= 4, 'Stub single task must be expanded into structured multi-step tasks');
    const autoPlanContent = fs.readFileSync(autoPlanPath, 'utf8');
    assert.ok(autoPlanContent.includes('## Overview & Goal'), 'PLAN.md must include Overview & Goal');
    assert.ok(autoPlanContent.includes('Silva Fashion Store'), 'PLAN.md must include extracted project title');
    assert.ok(autoPlanContent.includes('## Architecture & Tech Stack'), 'PLAN.md must include Architecture & Tech Stack');
    assert.ok(autoPlanContent.includes('Next.js 16.3'), 'PLAN.md must specify canonical Next.js 16.3 stack');
    assert.ok(/50 realistic product/i.test(autoPlanContent), 'PLAN.md must capture the 50 sample products requirement');
    assert.ok(/QRIS/i.test(autoPlanContent), 'PLAN.md must capture the dummy QRIS payment requirement');
    assert.ok(autoPlanContent.includes('## Implementation Phases'), 'PLAN.md must include Implementation Phases');
    assert.ok(autoPlanContent.includes('## Tasks & TODOs'), 'PLAN.md must include Tasks & TODOs');
    assert.ok(autoPlanContent.includes('## Target Deliverables'), 'PLAN.md must include Target Deliverables');
    assert.ok(autoPlanContent.includes('## Verification & Acceptance Criteria'), 'PLAN.md must include Verification & Acceptance Criteria');
    assert.strictEqual(autoPlanContent.includes('- [jonin] (task_1) /konoha'), false, 'PLAN.md must never fall back to 1-line raw-prompt echo stub');
    console.log('  ✓ planNode compiles full Next.js Action Plan into workspace PLAN.md (no 1-line stub)');

    // Gate 1 Option 2 refinement regenerates and updates PLAN.md with the user feedback
    const refinedPlanNodeRes = await planNode({
      taskDir: taskAuto,
      threadId: 'task_auto_silva_1',
      client: 'claudecode',
      projectPath: projAuto,
      prompt: rawUserPrompt,
      hitlStage: 'gate1',
      hitlChoice: '2',
      hitlRefinement: 'Add dark/light editorial toggle and wishlist drawer'
    });
    const g1Refined = JSON.parse(refinedPlanNodeRes.result);
    assert.strictEqual(fs.realpathSync(g1Refined.workspace_plan_path), fs.realpathSync(autoPlanPath));
    const refinedPlanContent = fs.readFileSync(autoPlanPath, 'utf8');
    assert.ok(refinedPlanContent.includes('## Refinement Applied (Revision 1)'), 'Refined PLAN.md must record revision header');
    assert.ok(refinedPlanContent.includes('Add dark/light editorial toggle and wishlist drawer'), 'Refined PLAN.md must include user refinement');
    console.log('  ✓ Gate 1 Option 2 refinement regenerates and updates workspace PLAN.md');

    // Non-frontend backend engineering prompt compiles structured engineering phases & tasks
    const projBackend = path.join(tmpRoot, 'webhook-service');
    const taskBackend = path.join(tmpRoot, 'tasks', 'task_auto_backend_1');
    fs.mkdirSync(projBackend, { recursive: true });
    fs.mkdirSync(taskBackend, { recursive: true });
    const backendPrompt = '/konoha refactor payment webhook retry logic with idempotency keys and unit tests';
    const backendRes = await planNode({
      taskDir: taskBackend,
      threadId: 'task_auto_backend_1',
      client: 'claudecode',
      projectPath: projBackend,
      prompt: backendPrompt,
      status: {
        task_id: 'task_auto_backend_1',
        project_path: projBackend,
        client: 'claudecode',
        prompt: backendPrompt,
        selected_agent: 'anbu',
        execution_track: 'full_sdlc',
        tasks: [{ id: 'task_1', agent: 'anbu', task: backendPrompt, status: 'in_progress' }]
      }
    });
    const g1Backend = JSON.parse(backendRes.result);
    const backendPlanContent = fs.readFileSync(path.join(projBackend, 'PLAN.md'), 'utf8');
    assert.ok(g1Backend.tasks.length >= 4);
    assert.ok(backendPlanContent.includes('## Architecture & Approach'));
    assert.ok(backendPlanContent.includes('`@genin`') && backendPlanContent.includes('`@anbu`') && backendPlanContent.includes('`@kage`'));
    console.log('  ✓ Non-frontend engineering prompt compiles structured backend Action Plan');

    // SvelteKit ecommerce QRIS prompt with unset agent & stubbed task resolves Lead Specialist: @jonin and orders @jonin -> @anbu -> @akatsuki -> @kage
    const { compileGate1ActionPlan, ensureCompiledGate1Plan } = require('../dist/src/mcp/gate1_plan_compiler');
    const projSvelte = path.join(tmpRoot, 'svelte-qris-shop');
    const taskSvelte = path.join(tmpRoot, 'tasks', 'task_svelte_qris_1');
    fs.mkdirSync(projSvelte, { recursive: true });
    fs.mkdirSync(taskSvelte, { recursive: true });
    const sveltePrompt = '/konoha Build a SvelteKit ecommerce website with product images, smooth motion transitions, dummy QRIS payment, and production build';
    const svelteStatus: Record<string, any> = {
      task_id: 'task_svelte_qris_1',
      project_path: projSvelte,
      prompt: sveltePrompt,
      tasks: [{ id: 'task_1', agent: 'sannin', task: sveltePrompt, status: 'pending' }]
    };
    const sveltePlan = ensureCompiledGate1Plan(svelteStatus, taskSvelte, projSvelte) as string;
    assert.ok(sveltePlan && sveltePlan.includes('**Lead Specialist:** `@jonin`'), 'Unset agent on SvelteKit site must resolve Lead Specialist: @jonin');
    const svelteAgents = (svelteStatus.tasks as Array<{ agent: string }>).map((t) => t.agent);
    const akIdx = svelteAgents.indexOf('akatsuki');
    const anbuIdx = svelteAgents.indexOf('anbu');
    const kageIdx = svelteAgents.indexOf('kage');
    assert.ok(anbuIdx > 0, 'Frontend pipeline must include @anbu CLI verification gate');
    assert.ok(akIdx > anbuIdx, 'Frontend pipeline must schedule @akatsuki Blue Mode security gate after @anbu');
    assert.ok(kageIdx > akIdx, 'Frontend pipeline must place @akatsuki before @kage final gate');

    const backendApiSpec = compileGate1ActionPlan({
      prompt: 'Build REST backend API webhook service with Postgres for ecommerce orders'
    });
    assert.ok(backendApiSpec.planMarkdown.includes('**Lead Specialist:** `@anbu`'), 'Backend API/webhook prompt without frontend tech must remain @anbu');

    const arsyaPrompt = 'build me website ecommerce production grade mvp with Qris payment using svelte. Name site is Arsya Gaming Store';
    const arsyaSpec = compileGate1ActionPlan({
      prompt: arsyaPrompt,
      routedSkills: ['jonin-skill', 'i-have-adhd', 'antislop', 'antislop-ui', 'antislop-human', 'antislop-layoutmobile', 'antislop-code']
    });
    assert.strictEqual(arsyaSpec.projectTitle, 'Arsya Gaming Store', 'Name site is ... must extract Arsya Gaming Store');
    assert.strictEqual(arsyaSpec.framework, 'sveltekit');
    assert.ok(arsyaSpec.planMarkdown.includes('arsya-gaming-store'), 'Scaffold slug must be arsya-gaming-store');
    assert.strictEqual(arsyaSpec.planMarkdown.includes('me-website-ecommerce'), false, 'Slug must never leak leading me- prefix');
    assert.ok(arsyaSpec.planMarkdown.includes('**Package Manager:** pnpm'), 'Frontend Gate 1 plan must specify pnpm');
    assert.strictEqual(/\bnpm\s+(?:run|install|i|ci|create|exec|test)\b/i.test(arsyaSpec.planMarkdown), false, 'Frontend Gate 1 plan must not prescribe npm commands');
    assert.strictEqual(arsyaSpec.planMarkdown.includes('<html data-scroll-behavior="smooth">'), false, 'SvelteKit Gate 1 plan must omit Next.js <html data-scroll-behavior="smooth">');
    for (const refSkill of ['jonin-skill/svelte-ui-expert', 'jonin-skill/svelte-code-expert', 'jonin-skill/motion-svelte']) {
      assert.ok(arsyaSpec.planMarkdown.includes(refSkill), `Matched Skills must include ${refSkill}`);
    }
    const matchedLine = arsyaSpec.planMarkdown.split('\n').find((l: string) => l.includes('**Matched Skills:**')) || '';
    assert.strictEqual(matchedLine.includes('antislop'), false, 'Website Gate 1 Matched Skills must exclude generic antislop* skills');
    assert.strictEqual(matchedLine.includes('i-have-adhd'), false, 'Website Gate 1 Matched Skills must exclude generic i-have-adhd');
    assert.ok(arsyaSpec.planMarkdown.includes('Light/Dark/System') && arsyaSpec.planMarkdown.includes('data-theme-toggle'), 'SvelteKit Gate 1 PLAN must include 3-mode Light/Dark/System toggle');

    const arsyaNext = compileGate1ActionPlan({
      prompt: 'Build Next.js ecommerce store. Site name: Arsya Gaming Store'
    });
    assert.strictEqual(arsyaNext.projectTitle, 'Arsya Gaming Store');
    assert.ok(arsyaNext.planMarkdown.includes('<html data-scroll-behavior="smooth">'), 'Next.js Gate 1 plan must keep <html data-scroll-behavior="smooth">');
    assert.ok(arsyaNext.planMarkdown.includes('Light/Dark/System') && arsyaNext.planMarkdown.includes('data-theme-toggle'), 'Next.js Gate 1 PLAN must include 3-mode Light/Dark/System toggle');
    for (const nextRef of ['jonin-skill/nextjs-ui-expert', 'jonin-skill/nextjs-code-expert', 'jonin-skill/motion-nextjs']) {
      assert.ok(arsyaNext.planMarkdown.includes(nextRef), `Next.js Matched Skills must include ${nextRef}`);
    }

    const noNameSpec = compileGate1ActionPlan({ prompt: 'build me website ecommerce checking hostname is production' });
    assert.strictEqual(/^me\b/i.test(noNameSpec.projectTitle), false, 'Fallback title must strip leading me');
    assert.notStrictEqual(noNameSpec.projectTitle, 'production', 'Word suffix like hostname is must not falsely extract title');
    console.log('  ✓ SvelteKit QRIS plan defaults Lead Specialist to @jonin with @anbu + @akatsuki gates before @kage');

    // Security review of live website + PDF report routes directly to @akatsuki + @tokubetsu-jonin (NO Next.js scaffold)
    const secPrompt = '/konoha review this website https://klamby-hyva.testingnow.me/ security and hole. ensure zero CVE. give me report in docs/2026-12-09/klamby-devsite.pdf';
    const secSpec = compileGate1ActionPlan({
      prompt: secPrompt,
      routedSkills: ['akatsuki-skill', 'standard-incident-report', 'antislop']
    });
    assert.strictEqual(secSpec.framework, null, 'External website security review must never infer Next.js/frontend framework');
    assert.ok(secSpec.planMarkdown.includes('**Lead Specialist:** `@akatsuki`'), 'Security website review must assign Lead Specialist: @akatsuki');
    assert.ok(secSpec.planMarkdown.includes('security_audit'), 'Domain Signals must include security_audit');
    assert.ok(secSpec.tasks.some((t) => t.agent === 'akatsuki') && secSpec.tasks.some((t) => t.agent === 'tokubetsu-jonin'), 'Security audit + PDF tasks must assign @akatsuki and @tokubetsu-jonin');
    assert.strictEqual(secSpec.tasks.some((t) => t.agent === 'jonin'), false, 'Security audit must not assign @jonin frontend tasks');

    // Gate 1 refinement re-routes stale @jonin plan to explicitly requested @akatsuki + @tokubetsu-jonin (never hardcoded @kage)
    const staleStatus: Record<string, any> = {
      task_id: 'task_sec_refine_1',
      project_path: projBackend,
      prompt: secPrompt,
      assigned_agent: 'jonin',
      selected_agent: 'jonin',
      plan_approved: false,
      tasks: [{ id: 'task_1', agent: 'jonin', task: 'Scaffold Next.js', status: 'pending' }],
      plan: 'stale Next.js plan'
    };
    const refineTaskDir = path.join(tmpRoot, 'tasks', 'task_sec_refine_1');
    fs.mkdirSync(refineTaskDir, { recursive: true });
    const refineOutcome = applyGate1Choice(
      { action: 'refine', choice: 2, refinement: 'Scope is WRONG. This is NOT a Next.js build/scaffold task. Route to @akatsuki (security) for analysis and @tokubetsu-jonin for the PDF at docs/2026-12-09/klamby-devsite.pdf.' },
      staleStatus,
      refineTaskDir,
      { updateTask: () => {} }
    );
    assert.strictEqual(refineOutcome.ok, true);
    assert.strictEqual(staleStatus.assigned_agent, 'akatsuki', 'Gate 1 refinement must re-route assigned_agent to @akatsuki instead of hardcoding @kage');
    const regenerated = ensureCompiledGate1Plan(staleStatus, refineTaskDir, projBackend, { forceRegenerate: true }) as string;
    assert.ok(regenerated && regenerated.includes('**Lead Specialist:** `@akatsuki`'), 'Regenerated Gate 1 plan must lead with @akatsuki');
    assert.ok(staleStatus.tasks.some((t: any) => t.agent === 'akatsuki') && staleStatus.tasks.some((t: any) => t.agent === 'tokubetsu-jonin'));
    console.log('  ✓ Security website review and Gate 1 refinement route cleanly to @akatsuki + @tokubetsu-jonin without Next.js/@kage fallback');

    // Deep codebase review + PDF report routes to @genin + @tokubetsu-jonin (never @anbu code implementation)
    for (const reviewPdfPrompt of [
      '/konoha deep review this codebase and give me result in pdf',
      '/konoha deep review this code base and give me report in pdf'
    ]) {
      const revStatus: Record<string, any> = {
        task_id: 'task_deep_review_pdf_1',
        project_path: projBackend,
        prompt: reviewPdfPrompt,
        assigned_agent: 'sannin',
        tasks: [{ id: 'task_1', agent: 'sannin', task: reviewPdfPrompt, status: 'pending' }]
      };
      const revPlan = ensureCompiledGate1Plan(revStatus, path.join(tmpRoot, 'tasks', 'task_deep_review_pdf_1'), projBackend, { forceRegenerate: true }) as string;
      assert.ok(revPlan && revPlan.includes('**Lead Specialist:** `@tokubetsu-jonin`'), `Deep review + PDF must lead with @tokubetsu-jonin (${reviewPdfPrompt})`);
      assert.ok(revPlan.includes('tokubetsu-jonin-skill'), 'Deep review + PDF Matched Skills must include tokubetsu-jonin-skill');
      assert.ok(revStatus.tasks.some((t: any) => t.agent === 'genin'), 'Deep review + PDF must assign @genin for codebase inspection');
      assert.ok(revStatus.tasks.some((t: any) => t.agent === 'tokubetsu-jonin'), 'Deep review + PDF must assign @tokubetsu-jonin for PDF report');
      assert.strictEqual(revStatus.tasks.some((t: any) => t.agent === 'anbu'), false, 'Deep review + PDF must NOT assign @anbu code implementation');
      assert.strictEqual(revPlan.includes('Implement the requested changes'), false, 'Deep review + PDF must NOT use code-mutation template');
    }

    // Read-only codebase review without PDF routes to @genin -> @kage (never @anbu)
    const readOnlyReview = compileGate1ActionPlan({ prompt: '/konoha deep review this codebase' });
    assert.ok(readOnlyReview.planMarkdown.includes('**Lead Specialist:** `@genin`'), 'Read-only codebase review must lead with @genin');
    assert.strictEqual(readOnlyReview.tasks.some((t) => t.agent === 'anbu'), false, 'Read-only codebase review must NOT assign @anbu');
    console.log('  ✓ Deep codebase review (+ PDF report) routes cleanly to @genin + @tokubetsu-jonin instead of @anbu');

    // Direct applyGate1RefinementToStatus fallback unit assertions: unset agent defaults to 'kage' (not 'anbu')
    const unsetStatus: Record<string, any> = {
      prompt: 'Clarify rollout verification steps',
      plan_approved: true,
      hitl_gate: 'pending_plan_approval',
      phase: 'plan_approval',
      plan: 'Initial rollout plan',
      tasks: [{ id: 't1', agent: 'sannin', task: 'Clarify rollout', status: 'pending' }],
      current_dispatch: { agent: 'sannin' }
    };
    applyGate1RefinementToStatus(unsetStatus, 'Tighten acceptance criteria and rollback gates');
    assert.strictEqual(unsetStatus.assigned_agent, 'kage', 'applyGate1RefinementToStatus must default unset agent fallback to kage');
    assert.strictEqual(unsetStatus.selected_agent, 'kage', 'applyGate1RefinementToStatus must set selected_agent to kage when unset');
    assert.strictEqual(unsetStatus.plan_approved, false);
    assert.strictEqual(unsetStatus.hitl_gate, null);
    assert.strictEqual(unsetStatus.phase, 'plan');
    assert.strictEqual(unsetStatus.current_dispatch, null);
    assert.strictEqual(unsetStatus.plan_rejected_count, 1);
    assert.strictEqual(unsetStatus.plan_refinement, 'Tighten acceptance criteria and rollback gates');

    const joninNonScaffold: Record<string, any> = {
      prompt: 'Design payment system',
      assigned_agent: 'jonin',
      plan_approved: false,
      plan: 'Old scaffold plan',
      tasks: [{ id: 't1', agent: 'jonin', task: 'Old', status: 'pending' }]
    };
    applyGate1RefinementToStatus(joninNonScaffold, 'Do not create any app; keep it architecture-only');
    assert.strictEqual(joninNonScaffold.assigned_agent, 'kage', 'Non-scaffold refinement from jonin must escalate to kage');
    assert.strictEqual(joninNonScaffold.plan, undefined, 'Non-scaffold refinement must clear stale plan');
    assert.deepStrictEqual(joninNonScaffold.tasks, [], 'Non-scaffold refinement must clear stale tasks');

    const anbuExplicit: Record<string, any> = {
      prompt: 'Update retry policy',
      selected_agent: 'anbu',
      assigned_agent: 'jonin'
    };
    applyGate1RefinementToStatus(anbuExplicit, 'Add Postgres backoff index');
    assert.strictEqual(anbuExplicit.assigned_agent, 'anbu', 'Explicit selected_agent must take precedence over assigned_agent');
    console.log('  ✓ applyGate1RefinementToStatus fallback to kage and explicit agent precedence verified');

    // Stale user-authored PLAN.md from a prior release/issue must NOT hijack a new prompt sharing generic release words
    const staleReleasePlan = [
      '# Plan: `feat/issue-66` Mandatory Severity-Based Bug Triage & `v2.2.35` Release Readiness',
      '',
      '**Branch**: `feat/issue-66` (based from `master`)',
      'Bump `2.2.34` -> `2.2.35`, commit locally in every phase, sync `docs/*.md`, `assets/*.webp`, drawio, and konoha maintenance skills.'
    ].join('\n');
    const newIssuePrompt = '/konoha please fix https://github.com/andycungkrinx91/konoha/issues/67 and https://github.com/andycungkrinx91/konoha/issues/70. before you work create first new branch base from master with name feat/v2.2.36 and then commit locally in every phase. bump up the version into v2.2.36 and then ensure all docs/*.md, assets/*webp, drawio, konoha maintenance skills sync properly.';
    assert.strictEqual(workspacePlanMatchesPrompt(staleReleasePlan, newIssuePrompt), false, 'Stale feat/issue-66 v2.2.35 PLAN.md must NOT match issues #67/#70 feat/v2.2.36 prompt');
    assert.strictEqual(workspacePlanMatchesPrompt('# Fix #66\n\nPatch issue #66 boundary checks.', 'Fix #6 boundary checks'), false, 'Issue ID substring #6 must NOT match #66');
    assert.strictEqual(workspacePlanMatchesPrompt('# Release v2.2.35\n\nBranch feat/issue-66.', 'Bump version into v2.2.36 and sync docs'), false, 'Target version v2.2.36 must NOT match v2.2.35 plan');
    assert.strictEqual(workspacePlanMatchesPrompt('# Branch feat/alpha\n\nHarden boundary checks.', 'Update feat/beta boundary checks'), false, 'Branch mismatch feat/beta vs feat/alpha must return false');
    assert.strictEqual(workspacePlanMatchesPrompt('# Branch feat/foo-bar\n\nHarden parser rules.', 'Update feat/foo parser rules'), false, 'Branch prefix feat/foo must NOT match feat/foo-bar');
    assert.strictEqual(workspacePlanMatchesPrompt('# Button Accent Plan\n\nAdjust button styling.', 'Update button color to #123456'), true, '6-digit CSS hex color must NOT be treated as an issue ID');
    assert.strictEqual(workspacePlanMatchesPrompt('# Security Audit Plan\n\nReview security notes.', 'Review docs/SECURITY.md and security notes'), true, 'Doc/file paths must NOT be treated as branch anchors');
    assert.strictEqual(workspacePlanMatchesPrompt('# Asset Path Plan\n\nRefresh runtime path handling.', 'Refresh path /opt/node/24.19.4/bin and https://cdn.example.com/lib/1.2.3/app.js handling'), true, 'Filesystem/URL semver paths must NOT be treated as target versions');
    assert.strictEqual(workspacePlanMatchesPrompt('# Upgrade to v2.2.35\n\nVerify package rollout.', 'Upgrade from 2.2.34 to 2.2.35 rollout'), true, 'Source version after "from" must NOT be required as target version');
    assert.strictEqual(workspacePlanMatchesPrompt('# Release v2.2.36-beta.1\n\nVerify package rollout.', 'Bump version into v2.2.36 rollout'), false, 'Version 2.2.36 must NOT match prerelease 2.2.36-beta.1');
    const t0 = Date.now();
    assert.strictEqual(workspacePlanMatchesPrompt('# Unrelated Plan\n\nNo matches.', `Check https://example.com/${'a/'.repeat(500)}token`), false, 'Long non-matching URL must reject cleanly');
    assert.ok(Date.now() - t0 < 200, 'Long URL matching must stay linear (no ReDoS backtracking)');
    assert.strictEqual(
      workspacePlanMatchesPrompt(
        '# Plan: feat/v2.2.36 Issue #67 & Issue #70\n\nEnforce boundary checks for #67, investigate Socket delta for #70, bump v2.2.36.',
        newIssuePrompt
      ),
      true,
      'Matching anchors (#67, #70, feat/v2.2.36, v2.2.36) and domain words must return true'
    );

    const projStale = path.join(tmpRoot, 'stale-release-project');
    const taskStale = path.join(tmpRoot, 'tasks', 'task_stale_release_1');
    fs.mkdirSync(projStale, { recursive: true });
    fs.mkdirSync(taskStale, { recursive: true });
    fs.writeFileSync(path.join(projStale, 'PLAN.md'), staleReleasePlan, 'utf8');
    const resolvedStale = resolveGate1Plan(
      { task_id: 'task_stale_release_1', project_path: projStale, prompt: newIssuePrompt, tasks: [] },
      taskStale,
      undefined,
      projStale
    );
    assert.notStrictEqual(resolvedStale.source, 'workspace_plan.md', 'resolveGate1Plan must reject stale mismatched user-authored PLAN.md');
    const g1Stale = JSON.parse(buildGate1Prompt(
      { task_id: 'task_stale_release_1', project_path: projStale, prompt: newIssuePrompt, tasks: [] },
      taskStale,
      'task_stale_release_1',
      '## Fresh Plan\n- Handle #67 and #70 on feat/v2.2.36\n',
      { client: 'antigravity', projectPath: projStale }
    ));
    assert.strictEqual(g1Stale.workspace_plan_path, null, 'buildGate1Prompt must NOT link a mismatched user-authored PLAN.md');
    assert.strictEqual(fs.readFileSync(path.join(projStale, 'PLAN.md'), 'utf8'), staleReleasePlan, 'Mismatched user-authored PLAN.md must stay untouched on disk');
    const staleTodoOut = await todoNode({
      prompt: newIssuePrompt,
      projectPath: projStale,
      taskDir: taskStale,
      status: { task_id: 'task_stale_release_1', project_path: projStale, prompt: newIssuePrompt, tasks: [] }
    });
    assert.ok(
      !JSON.stringify(staleTodoOut).toLowerCase().includes('issue-66'),
      'todoNode must NOT ingest tasks from a mismatched workspace PLAN.md'
    );
    console.log('  ✓ Stale mismatched PLAN.md rejected across matcher, resolveGate1Plan, buildGate1Prompt, and todoNode');

    console.log('\nAll test_gate1_workspace_plan_md tests passed successfully!');
  } finally {
    for (const dir of cleanupDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
