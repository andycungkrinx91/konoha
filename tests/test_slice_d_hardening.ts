#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const {
  slicePreservingHeadMiddleTail,
  sliceBytesPreservingHeadMiddleTail,
  swallow,
  hasFatalSwallowed,
  resetSwallowed,
  contextCompaction
} = require('@konoha/kernel');
const db = require(path.join(ROOT, 'dist', 'src', 'db'));
const dbSchema = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'db_schema'));
const vectorSearch = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'vector_search'));
const advisorMonitor = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'advisor_monitor'));
const advisorSteering = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'advisor_steering'));
const boundaryGuards = require(path.join(ROOT, 'packages', 'domain', 'dist', 'workflow', 'kage-reviewer', 'advisor_boundary_guards'));
const sdlcReadiness = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_readiness'));
const errorAudit = require(path.join(ROOT, 'packages', 'domain', 'dist', 'workflow', 'akatsuki', 'error_suppression_audit'));
const antiSlop = require(path.join(ROOT, 'dist', 'src', 'mcp', 'anti_slop'));
const { reportFromAgent } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'memory_project_context'));
const { checkTokubetsuDeliverables } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'report_deliverable_gates'));
const codeIntelQuery = require(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'query'));
const codeIntelStore = require(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'store'));
const codeIntelWalker = require(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'walker'));
const codeIntelIndexer = require(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'indexer'));

function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

async function run(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-slice-d-'));
  try {
    // Zero-Hallucination: advisor runs before _updateWorkflowStatus and _saveLearnings
    {
      const projDir = path.join(tmpDir, 'proj-hallucination');
      const taskDir = path.join(projDir, '.konoha', 'tasks', 'task-h1');
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify({
        task_id: 'task-h1',
        client: 'codex',
        prompt: 'Implement JWT authentication endpoints and login middleware',
        plan: '1. [anbu] Implement src/auth.ts',
        phase: 'execute',
        current_dispatch: { id: 'disp-h1', agent: 'anbu', task_id: 't1', task: 'Implement src/auth.ts' },
        tasks: [{ id: 't1', agent: 'anbu', task: 'Implement src/auth.ts', status: 'in_progress' }],
        completed_dispatches: []
      }, null, 2));

      const rep = JSON.parse(reportFromAgent({
        agent: 'anbu',
        taskId: 't1',
        dispatchId: 'disp-h1',
        taskDir,
        projectPath: projDir,
        status: 'completed',
        summary: 'Implemented JWT authentication endpoints and login middleware cleanly',
        filesCreated: ['src/fabricated_ghost.ts'],
        validation: ['node --test exited 0'],
        learnings: ['Fact: hallucinated learning that must not be saved']
      }));
      assert.strictEqual(rep.advisor_interrupted, true, 'Fabricated file on disk must interrupt report');
      assert.strictEqual(rep.task_status, 'unverified', 'Interrupted report must downgrade status to unverified');
      assert.strictEqual(rep.learnings_saved_count, 0, 'Interrupted report must skip _saveLearnings');

      const st = JSON.parse(fs.readFileSync(path.join(taskDir, 'status.json'), 'utf8'));
      assert.ok(!st.completed_dispatches.includes('disp-h1'), 'Interrupted dispatch must NOT be added to completed_dispatches');
      const taskRec = st.tasks.find((t: { id: string }) => t.id === 't1');
      assert.strictEqual(taskRec.advisor_interrupted, true, 'Interrupted task must be flagged advisor_interrupted=true');
      assert.strictEqual(taskRec.status, 'remediate', 'Interrupted task must move to status=remediate');
    }

    // 1b. Surgical guard: reportSummary refactor words must NOT bypass guard
    {
      const repoDir = path.join(tmpDir, 'git-surgical');
      const taskDir = path.join(repoDir, '.konoha', 'tasks', 'task-surg');
      fs.mkdirSync(taskDir, { recursive: true });
      const git = (args: string[]) => childProcess.spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });
      git(['init']);
      git(['config', 'user.email', 'test@konoha.local']);
      git(['config', 'user.name', 'Test']);
      const orig = Array.from({ length: 60 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
      fs.writeFileSync(path.join(repoDir, 'app.ts'), orig);
      git(['add', 'app.ts']);
      git(['commit', '-m', 'init']);
      fs.writeFileSync(path.join(repoDir, 'app.ts'), orig.split('\n').slice(0, 20).join('\n') + '\n');
      fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify({
        task_id: 'task-surg',
        edit_discipline: 'surgical',
        prompt: 'Fix off-by-one bug in app.ts',
        plan: 'Patch line 5 in app.ts',
        phase: 'execute',
        tasks: [{ id: 's1', agent: 'anbu', task: 'Fix bug in app.ts', status: 'in_progress' }]
      }));

      const rep = JSON.parse(reportFromAgent({
        agent: 'anbu',
        taskId: 's1',
        taskDir,
        projectPath: repoDir,
        status: 'completed',
        summary: 'I decided to refactor and rewrite app.ts completely to fix off-by-one bug',
        filesModified: ['app.ts'],
        validation: ['node --test exited 0']
      }));
      assert.strictEqual(rep.task_status, 'rejected', 'reportSummary refactor prose must not bypass surgical guard');
    }

    // 1c. checkTokubetsuDeliverables resolves relative paths against projectPath
    {
      const docProj = path.join(tmpDir, 'doc-proj');
      fs.mkdirSync(path.join(docProj, 'docs'), { recursive: true });
      fs.writeFileSync(
        path.join(docProj, 'docs', 'clean.md'),
        '# Service Runbook\n\nRestart the worker pool using `systemctl restart worker` and verify port 8080 responds with HTTP 200.\n'
      );
      const docRes = checkTokubetsuDeliverables(['docs/clean.md'], null, 'Wrote runbook', 'completed', docProj);
      assert.strictEqual(docRes.finalStatus, 'completed', 'Relative doc path must resolve against projectPath, not cwd');
    }

    // 1d. advisor_monitor guards: NaN/<=0 max_tokens, default checkDiskExistence, superviseLifecycleStage
    {
      const projDir = path.join(tmpDir, 'mon-proj');
      fs.mkdirSync(projDir, { recursive: true });
      const nanRes = advisorMonitor.evaluateWorkerTurn({
        agent: 'anbu',
        status: 'completed',
        summary: 'Completed feature in ghost.ts',
        filesModified: ['ghost.ts'],
        projectPath: projDir,
        validation: ['node --test exited 0']
      }, { advisor_max_tokens: Number.NaN });
      assert.strictEqual(nanRes.budget_tokens, advisorMonitor.MAX_ADVISOR_TURN_TOKENS, 'NaN advisor_max_tokens must fall back to 8192');
      assert.strictEqual(nanRes.interrupted, true, 'Default checkDiskExistence=true on completed turn must catch fabricated_file');
      assert.ok((nanRes.violations as Array<{ type: string }>).some((v) => v.type === 'fabricated_file'));

      const negRes = advisorMonitor.evaluateWorkerTurn({}, { advisor_max_tokens: -50 });
      assert.strictEqual(negRes.budget_tokens, advisorMonitor.MAX_ADVISOR_TURN_TOKENS, 'Non-positive advisor_max_tokens must fall back to 8192');

      const stExec: Record<string, unknown> = { client: 'antigravity', prompt: 'Fix auth' };
      advisorMonitor.superviseLifecycleStage('execution', {
        status: stExec,
        client: 'antigravity',
        workerEvent: {
          agent: 'anbu',
          agentId: 'conv-42',
          status: 'completed',
          summary: 'Implemented auth handler without running test suite',
          validation: []
        }
      });
      assert.strictEqual(stExec.advisor_approved, false, 'execution stage must set advisor_approved');
      assert.ok(stExec.advisor_review, 'execution stage must set advisor_review');
      const reviewRec = stExec.advisor_review as { steer_call?: { call?: { Recipient?: string } } };
      assert.strictEqual(reviewRec.steer_call?.call?.Recipient, 'conv-42', 'superviseLifecycleStage must forward targetAgentId');

      const stCompOk: Record<string, unknown> = { compaction: { compacted: true, checkpoint_persisted: true, checkpoint_id: 'ckpt-1' } };
      const compOk = advisorMonitor.superviseLifecycleStage('compaction', { status: stCompOk });
      assert.strictEqual(compOk.approved, true, 'LangGraph checkpoint_id must satisfy compaction check');

      const stCompFail: Record<string, unknown> = { plan: 'keep', compaction: { compacted: true, checkpoint_persisted: false } };
      const compFail = advisorMonitor.superviseLifecycleStage('compaction', { status: stCompFail });
      assert.strictEqual(compFail.approved, false, 'checkpoint_persisted=false must trigger compaction_context_loss');
    }

    // 1e. advisor_boundary_guards: empty owned_files pattern fails closed
    {
      const v = boundaryGuards.checkOwnedFilesAndWorktree({
        filesModified: ['src/secret.ts'],
        ownedFiles: [''],
        projectPath: tmpDir
      });
      assert.ok(v.some((x: { type: string }) => x.type === 'owned_files_breach'), 'Empty owned_files pattern must fail closed');
    }

    // 1f. error_suppression_audit: no bare err exemption, fake happy path first, regex literal skipping
    {
      const bareErr = errorAudit.scanSourceForHiddenErrors('try { a(); } catch (err) { void err; return null; }', 'a.ts');
      assert.strictEqual(bareErr.length, 0, 'Non-trivial body without fake happy path stays clean');
      const bareFallback = errorAudit.scanSourceForHiddenErrors('try { a(); } catch (err) { return null; }', 'a.ts');
      assert.ok(bareFallback.some((f: { id: string }) => f.id === 'SWALLOWED_CATCH_FALLBACK'));

      const fakeWithLog = errorAudit.scanSourceForHiddenErrors(
        'try { verify(); } catch (err) { console.error(err); return { ok: true }; }',
        'fake.ts'
      );
      assert.ok(fakeWithLog.some((f: { id: string }) => f.id === 'FAKE_HAPPY_PATH_CATCH'), 'Fake happy path must fire before observable exemption');

      const fakePromiseWithLog = errorAudit.scanSourceForHiddenErrors(
        'doWork().catch((err) => { console.error(err); return { ok: true }; });',
        'fake_p.ts'
      );
      assert.ok(fakePromiseWithLog.some((f: { id: string }) => f.id === 'FAKE_HAPPY_PATH_PROMISE_CATCH'));

      const withRegex = errorAudit.scanSourceForHiddenErrors(
        'const r = /catch\\s*\\(\\{/;\ntry { ok(); } catch (e) { throw e; }',
        'rx.ts'
      );
      assert.deepStrictEqual(withRegex, [], 'Regex literal containing catch/{ must not confuse scanner');
    }

    // 1g. sdlc_readiness & anti_slop
    {
      const gate1 = sdlcReadiness.evaluateAntiSlopDeliveryGate({
        ai_slop_clean: true,
        ai_slop_findings: 0,
        findings: [{ rule: 'R1', description: 'hidden finding' }],
        scanned_at: new Date().toISOString(),
        files_scanned: 5
      });
      assert.strictEqual(gate1.pass, false, 'Raw findings array must fail gate even when ai_slop_findings=0');

      const gate2 = sdlcReadiness.evaluateAntiSlopDeliveryGate({
        ai_slop_clean: true,
        ai_slop_findings: 0,
        findings: [],
        scanned_at: new Date().toISOString(),
        scope: 'full',
        files_scanned: 0
      });
      assert.strictEqual(gate2.pass, false, 'files_scanned=0 must fail gate even when scope is provided');

      const slopProj = path.join(tmpDir, 'slop-proj');
      fs.mkdirSync(slopProj, { recursive: true });
      fs.writeFileSync(path.join(slopProj, 'bad.ts'), `// eslint-disable-next-line\n// ${'TO'}DO: implement this // eslint-disable\n`);
      const failClosed = JSON.parse(antiSlop.runAntiSlopAudit({
        project_path: slopProj,
        changed_files: ['bad.ts'],
        gate_stage: 'intermediate',
        mockOutput: { ok: false, pass: false, score: 0, findings: [], error: 'scanner crashed' }
      }));
      assert.strictEqual(failClosed.clean, false, 'engineResult.ok=false must fail closed');
      assert.ok(typeof failClosed.scanned_at === 'string' && failClosed.scanned_at.length > 0, 'anti_slop must emit scanned_at');
      assert.ok(
        failClosed.findings.some((f: { rule: string }) => f.rule === 'placeholder-code'),
        'eslint-disable must no longer bypass semantic anti-slop checks'
      );

      const dorProj = path.join(tmpDir, 'dor-proj');
      fs.mkdirSync(dorProj, { recursive: true });
      const scopedDor = sdlcReadiness.checkReadiness('Create docs/new_guide.md and fix src/missing_handler.ts for backend', dorProj);
      assert.strictEqual(scopedDor.ready, false, 'Modification clause referencing missing file must fail DoR');
      assert.ok(scopedDor.missing.some((m: string) => m.includes('src/missing_handler.ts')));
      assert.ok(!scopedDor.missing.some((m: string) => m.includes('docs/new_guide.md')), 'Creation clause file must be allowed');

      const cicdDor = sdlcReadiness.checkReadiness('Harden our ci/cd pipeline release stages for production builds', dorProj);
      assert.strictEqual(cicdDor.ready, true, 'ci/cd domain keyword must be recognized');
    }

    // Zero Lost-in-the-Middle: advisor_steering, context_budget, context_compaction, swallowed_error
    {
      const ompCall = advisorSteering.buildClientSteerCall({ client: 'omp', targetAgent: 'anbu', directive: 'UNIQUE_DIRECTIVE_BODY_XYZ' });
      assert.strictEqual(ompCall.tool, 'task');
      assert.ok(ompCall.call.context, 'OMP steer call must include context');
      assert.strictEqual(ompCall.call.tasks[0].solutionSpace, 'envelope', 'OMP steer task must set solutionSpace=envelope');
      assert.ok(!ompCall.summary.includes('UNIQUE_DIRECTIVE_BODY_XYZ'), 'Steer summary must not duplicate full directive');

      const ccCall = advisorSteering.buildClientSteerCall({ client: 'commandcode', targetAgent: 'anbu', directive: 'Stay on plan' });
      assert.strictEqual(ccCall.tool, 'Task', 'commandcode steer call must use Task tool');

      const cliCall = advisorSteering.buildClientSteerCall({ client: 'pi', targetAgent: 'anbu', directive: 'Fix now', piSubagentSupported: false });
      assert.strictEqual(cliCall.transport, 'cli_steer');
      assert.ok(cliCall.args.includes('--execute'), 'cli_steer args must include --execute');
      assert.ok(!cliCall.command.includes('~/.konoha'), 'cli_steer must expand ~/.konoha path');

      const steerDir = path.join(tmpDir, 'steer-sync');
      fs.mkdirSync(steerDir, { recursive: true });
      const wfSt: Record<string, unknown> = { prompt: 'A'.repeat(200) + ' MIDDLE_GOAL_RULE ' + 'Z'.repeat(300), plan: 'P' };
      const sup = advisorSteering.initAdvisorSessionSupervisor({ status: wfSt, goal: wfSt.prompt as string, plan: 'P' });
      assert.ok(sup.goal_anchor.includes('AAA') && sup.goal_anchor.includes('ZZZ'), 'goal_anchor must preserve head+tail');
      const enq = advisorSteering.enqueueAdvisorSteer({ taskDir: steerDir, workflowStatus: wfSt, targetAgent: 'anbu', directive: 'Fix drift' });
      advisorSteering.consumeAdvisorSteerContext(steerDir, 'anbu', { workflowStatus: wfSt });
      const mirrored = (wfSt.advisor_steers as Array<{ id: string; status: string }>).find((s) => s.id === enq.id);
      assert.strictEqual(mirrored?.status, 'delivered', 'consumeAdvisorSteerContext must mark workflowStatus.advisor_steers delivered');

      const negDrift = advisorSteering.checkPlanTodoGoalDrift({
        agent: 'anbu',
        goal: 'Build dashboard without using tailwind and do not install lodash',
        summary: 'Implemented layout and used tailwind plus installed lodash'
      });
      assert.ok(negDrift.some((v: { type: string; detail: string }) => v.type === 'goal_drift' && /tailwind|lodash/.test(v.detail)));

      // context_budget: surrogate pair safety & compact head+tail down to 40 chars
      const emojiText = 'HEAD_ANCHOR ' + '🚀🎉🔥'.repeat(30) + ' TAIL_ANCHOR';
      const sliced50 = slicePreservingHeadMiddleTail(emojiText, 50, { markerLabel: 'cap' });
      assert.ok(sliced50.length <= 50, `Expected <= 50 chars, got ${sliced50.length}`);
      assert.ok(sliced50.includes('HEAD') && sliced50.includes('ANCHOR'), '50-char slice must keep head and tail');
      assert.strictEqual(hasLoneSurrogate(sliced50), false, 'slicePreservingHeadMiddleTail must never split surrogate pairs');
      const byteSliced = sliceBytesPreservingHeadMiddleTail(emojiText, 55, { markerLabel: 'cap' });
      assert.ok(Buffer.byteLength(byteSliced, 'utf8') <= 55);
      assert.strictEqual(hasLoneSurrogate(byteSliced), false, 'sliceBytesPreservingHeadMiddleTail must never split surrogate pairs');

      // context_compaction: active TODOs first, dbPath forwarded, no double compaction
      const compactDbPath = path.join(tmpDir, 'compact-custom.db');
      const cConn = db.getConnection(compactDbPath, false);
      db.setupSchema(cConn);
      cConn.close();
      const todos = [
        ...Array.from({ length: 7 }, (_, i) => ({ id: `done-${i}`, status: 'completed', content: `Done ${i}` })),
        { id: 'active-1', status: 'in_progress', content: 'Fix auth token' },
        { id: 'next-2', status: 'pending', content: 'Add tests' }
      ];
      const longWork = 'WORK_HEAD ' + 'filler text '.repeat(120) + ' WORK_TAIL';
      const compRes = contextCompaction.compactAndBuildLatestCondition({
        taskId: 'compact-t1',
        agent: 'anbu',
        todos,
        work: longWork,
        dbPath: compactDbPath
      });
      assert.strictEqual(compRes.checkpoint_persisted, true, 'Forwarded dbPath must persist LangGraph checkpoint');
      assert.ok(compRes.latest_condition.includes('active-1[in_progress]'), 'todoBrief must prioritize in_progress TODOs');
      assert.ok(compRes.latest_condition.includes('next-2[pending]'), 'todoBrief must prioritize pending TODOs');
      const loaded = contextCompaction.getLatestLangGraphCompactionState({ taskId: 'compact-t1', agent: 'anbu', dbPath: compactDbPath });
      assert.ok(loaded && loaded.state, 'Checkpoint must be readable from forwarded dbPath');
      const workStr = String((loaded.state as { work?: string }).work || '');
      const markerMatches = workStr.match(/quota-compact:middle-anchor/g) || [];
      assert.ok(markerMatches.length <= 1, `work must not be double-compacted, found ${markerMatches.length} middle markers`);

      // swallowed_error: fatalCount survives >200 non-fatal swallows
      resetSwallowed();
      swallow(new Error('fatal loss'), 'test#fatal', { fatal: true });
      for (let i = 0; i < 250; i += 1) {
        swallow(new Error(`minor ${i}`), 'test#minor');
      }
      assert.strictEqual(hasFatalSwallowed(), true, 'hasFatalSwallowed must survive >200 non-fatal swallows');
      resetSwallowed();
      assert.strictEqual(hasFatalSwallowed(), false, 'resetSwallowed must clear fatalCount');
    }

    // Performance & Concurrency: db pool safety, FTS5 parens, hasFts5Support memoization, vector_search, code_intel
    {
      const poolDbPath = path.join(tmpDir, 'pool-conc.db');
      db.setPoolIdleMs(500);
      const lease1 = db.acquirePooledConnection(poolDbPath, false);
      lease1.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, val TEXT);');
      lease1.exec('BEGIN IMMEDIATE');
      lease1.prepare("INSERT INTO items (id, val) VALUES (1, 'tx1')").run();
      assert.strictEqual(lease1.inTransaction, true);

      // Concurrent caller must get an unpooled handle without destroying lease1's active transaction
      const lease2 = db.acquirePooledConnection(poolDbPath, false);
      assert.strictEqual(lease2.inTransaction, false, 'Concurrent caller during active tx must get clean unpooled connection');
      assert.strictEqual(lease1.open, true, 'Active transaction lease must stay open');
      lease2.close();
      lease1.exec('COMMIT');
      lease1.close();

      const verifyConn = db.acquirePooledConnection(poolDbPath, false);
      assert.strictEqual(verifyConn.prepare('SELECT val FROM items WHERE id = 1').get().val, 'tx1');
      verifyConn.close();
      db.closePooledConnections(poolDbPath);

      // sanitizeFts5Query empty parens & operator edge cases
      const ftsMem = db.getConnection(':memory:', false);
      ftsMem.exec('CREATE VIRTUAL TABLE t_fts USING fts5(body); INSERT INTO t_fts VALUES (\'hello foo bar world\');');
      for (const bad of ['()', '( )', '( AND )', '(( ))', 'foo () bar', 'foo ( AND ) bar', ')(foo)(', '(foo AND)', '(AND foo)']) {
        const clean = db.sanitizeFts5Query(bad);
        if (clean) {
          assert.doesNotThrow(() => ftsMem.prepare('SELECT * FROM t_fts WHERE t_fts MATCH ?').all(clean), `FTS5 rejected sanitized "${bad}" -> "${clean}"`);
        }
      }
      assert.strictEqual(db.sanitizeFts5Query('()'), '');
      assert.strictEqual(db.sanitizeFts5Query('( AND )'), '');
      assert.strictEqual(db.sanitizeFts5Query('foo ( AND ) bar'), 'foo bar');
      ftsMem.close();

      // hasFts5Support WeakMap memoization
      let execCalls = 0;
      const fakeConn = {
        exec: () => { execCalls += 1; },
        _mockFts5Disabled: false
      };
      assert.strictEqual(dbSchema.hasFts5Support(fakeConn), true);
      assert.strictEqual(dbSchema.hasFts5Support(fakeConn), true);
      assert.strictEqual(execCalls, 1, 'hasFts5Support must memoize per connection');
      fakeConn._mockFts5Disabled = true;
      assert.strictEqual(dbSchema.hasFts5Support(fakeConn), false, 'Memoization must still respect _mockFts5Disabled');

      // vector_search: _EMBED_CACHE checked before DB query on findSkillSemantic
      let sqlCalls = 0;
      const stubConn = {
        prepare: (sql: string) => {
          sqlCalls += 1;
          if (/SELECT COUNT\(\*\)/i.test(sql)) throw new Error('Must not run SELECT COUNT(*)');
          return { get: () => undefined, all: () => [] };
        }
      };
      vectorSearch._EMBED_CACHE.clear();
      const semRes = vectorSearch.findSkillSemantic(stubConn, 'uncached-query-xyz-999');
      assert.deepStrictEqual(semRes, []);
      assert.ok(sqlCalls <= 2, 'findSkillSemantic should skip skill_chunks query on _EMBED_CACHE miss');

      // code_intel LIKE escaping & walkAsync async gitignore & new indexes
      const ciProj = path.join(tmpDir, 'ci-proj');
      fs.mkdirSync(ciProj, { recursive: true });
      fs.writeFileSync(path.join(ciProj, '.gitignore'), 'ignored.ts\n');
      fs.writeFileSync(path.join(ciProj, 'ignored.ts'), 'export const ignored = 1;\n');
      fs.writeFileSync(path.join(ciProj, 'match.ts'), 'export const literalVal = "100%_exact";\n');
      fs.writeFileSync(path.join(ciProj, 'nomatch.ts'), 'export const otherVal = "100XYZexact";\n');

      const walked = await codeIntelWalker.walkAsync(ciProj);
      const rels = walked.files.map((f: { relPath: string }) => f.relPath).sort();
      assert.deepStrictEqual(rels, ['match.ts', 'nomatch.ts'], 'walkAsync must honor .gitignore asynchronously');

      const ciDbPath = path.join(tmpDir, 'ci-test.db');
      const ciConn = db.getConnection(ciDbPath, false);
      db.setupSchema(ciConn);
      await codeIntelIndexer.indexRepositoryAsync({ rootPath: ciProj, conn: ciConn, embed: false });
      (ciConn as { _mockFts5Disabled?: boolean })._mockFts5Disabled = true;
      // Force LIKE fallback by dropping FTS table on this isolated test DB
      ciConn.exec('DROP TABLE IF EXISTS code_chunks_fts');
      const likeRes = codeIntelQuery.search({ query: '100%_exact', rootPath: ciProj, conn: ciConn, semantic: false, rerank: false });
      assert.strictEqual(likeRes.degraded, true, 'Missing FTS table must fall back to LIKE');
      const matchedPaths = (likeRes.hits as Array<{ relPath: string }>).map((r) => r.relPath);
      assert.deepStrictEqual(matchedPaths, ['match.ts'], 'LIKE fallback must escape % and _ with ESCAPE \\');

      const idxNames = ciConn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all()
        .map((r: { name: string }) => r.name);
      for (const expectedIdx of [
        'idx_code_chunks_root_model_id',
        'idx_code_edges_root_spec',
        'idx_code_symbols_name_nocase',
        'idx_code_files_rel'
      ]) {
        assert.ok(idxNames.includes(expectedIdx), `Missing expected index ${expectedIdx}`);
      }
      ciConn.close();
      codeIntelStore.closeConnection();
    }

    console.log('PASS test_slice_d_hardening.ts (all Group 1, 2, and 3 regressions verified)');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAIL test_slice_d_hardening.ts:', err);
  process.exit(1);
});
