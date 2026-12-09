#!/usr/bin/env node
// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

/**
 * tests/test_worktree_isolation.js — per-subagent git worktree + branch isolation.
 *
 * Everything that touches git happens inside a throwaway repository created in
 * os.tmpdir(); the Konoha checkout itself is never used as a fixture.
 *
 * Controls (the suite fails if the control stops failing, i.e. if the guard
 * under test is removed):
 *   (g) merge --abort removed        -> conflict leaves the main worktree MERGING
 *   (h) syntax gate moved post-commit -> broken file lands in main history
 *
 * Correction-targeted controls:
 *   (i) group anchoring: all members share baseSha after a sibling commits
 *   (j) dirty main: colliding pre-existing change -> 'main_dirty', bytes intact
 *   (k) zero-commit branch -> 'no_commits', no empty merge commit
 *   (l) instruction channel present in dispatch payloads
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const worktree = require('../dist/src/mcp/worktree_isolation');
const worktreeCleanup = require('../dist/src/mcp/worktree_cleanup');
const workflowCommon = require('../dist/src/mcp/workflow_common');
const {
  _dispatchExecutePhase,
  _dispatchParallelGroup,
  _applyWorktreePayload
} = require('../dist/src/mcp/workflow_runner');
const {
  git,
  makeRepo: createFixtureRepo,
  commitInWorktree,
  makeTaskRepo: createFixtureTaskRepo,
  loadStatus,
  saveStatus,
  branchExists,
  cleanupFixtures,
  withWorktreeIsolationFlag
} = require('./helpers/worktree_test_fixture.ts');

const FIXTURES: string[] = [];
const makeRepo = (label: string) => createFixtureRepo(label, FIXTURES);
const makeTaskRepo = (label: string) => createFixtureTaskRepo(label, FIXTURES);

const ENV_ON = { ...process.env, KONOHA_WORKTREE_ISOLATION: '1' };

async function run() {
  console.log('Running test_worktree_isolation tests...');
  const savedFlag = process.env.KONOHA_WORKTREE_ISOLATION;

  try {
    // ------------------------------------------------------------------
    // (a) feature flag: non-git directory falls back instead of failing
    // ------------------------------------------------------------------
    {
      const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_wt_nongit_'));
      FIXTURES.push(nonGit);
      const off = worktree.getIsolationState(nonGit, { KONOHA_WORKTREE_ISOLATION: '0' });
      assert.strictEqual(off.enabled, false);
      assert.strictEqual(off.reason, 'disabled');
      const auto = worktree.getIsolationState(nonGit, {});
      assert.strictEqual(auto.enabled, false);
      assert.strictEqual(auto.reason, 'not_git_repo');
      const forced = worktree.getIsolationState(nonGit, { KONOHA_WORKTREE_ISOLATION: '1' });
      assert.strictEqual(forced.enabled, false);
      assert.strictEqual(forced.reason, 'not_git_repo');

      const dispatch = { id: 'ffffffffffffffff', phase: 'execute', agent: 'anbu', task_id: 'task-1' };
      const status: ReturnType<typeof JSON.parse> = { tasks: [{ id: 'task-1', agent: 'anbu', status: 'pending' }] };
      const [prepared] = worktree.prepareDispatchesWorktrees({
        status, repoRoot: null, groupBaseSha: null,
        items: [{ dispatch, agent: 'anbu', taskId: 'task-1' }]
      });
      assert.strictEqual(prepared.fallback, true);
      const payload = _applyWorktreePayload({ task_id: 'task-1', task: 'do it' }, prepared.workspace, prepared.reason);
      assert.strictEqual(payload.worktree_isolated, false);
      assert.strictEqual(payload.worktree_path, undefined);
      assert.strictEqual(status.worktree_isolations[dispatch.id].reason, 'not_git_repo');
      console.log('✓ (a) feature flag disables and non-git repo falls back');
    }

    // ------------------------------------------------------------------
    // (b) parallel dispatch: one worktree + branch per member
    // ------------------------------------------------------------------
    {
      const { repo, taskDir } = makeTaskRepo('parallel');
      const status = loadStatus(taskDir);
      status.tasks = [
        { id: 'task-1', agent: 'anbu', task: 'backend', parallel_group: 'g1', status: 'pending' },
        { id: 'task-2', agent: 'jonin', task: 'frontend', parallel_group: 'g1', status: 'pending' }
      ];
      saveStatus(taskDir, status);
      const payloads = JSON.parse(withWorktreeIsolationFlag(() => _dispatchExecutePhase(loadStatus(taskDir), taskDir)));
      assert.strictEqual(payloads.length, 2);
      for (const p of payloads) {
        assert.strictEqual(p.worktree_isolated, true, 'parallel member must be isolated');
        assert.ok(p.worktree_path && fs.existsSync(p.worktree_path), `worktree missing: ${p.worktree_path}`);
        assert.ok(worktree.isOrchestratedBranch(p.branch), `unexpected branch ${p.branch}`);
        const wtHead = git(p.worktree_path, ['rev-parse', 'HEAD']).out;
        assert.strictEqual(wtHead, p.base_sha);
      }
      assert.notStrictEqual(payloads[0].worktree_path, payloads[1].worktree_path);
      assert.notStrictEqual(payloads[0].branch, payloads[1].branch);
      // Compare canonical paths, not spellings: git on win32 re-spells the
      // path it recorded (8.3 short names expand to long ones), so a byte
      // comparison fails on a registered worktree. realpathSync.native resolves
      // both sides to the same form.
      const listedWorktrees = git(repo, ['worktree', 'list', '--porcelain']).out
        .split('\n')
        .filter((line) => line.startsWith('worktree '))
        .map((line) => line.slice('worktree '.length).trim());
      const canonical = (target) => {
        try {
          return fs.realpathSync.native(target);
        } catch (_) {
          return path.resolve(target);
        }
      };
      const listedCanonical = listedWorktrees.map(canonical);
      for (const p of payloads) {
        assert.ok(
          listedCanonical.includes(canonical(p.worktree_path)),
          `worktree list missing ${p.worktree_path} (listed: ${listedWorktrees.join(', ')})`
        );
      }
      console.log('✓ (b) parallel dispatch creates one worktree + branch per member');
    }

    // ------------------------------------------------------------------
    // (c) single dispatch gets its own worktree
    // ------------------------------------------------------------------
    {
      const { taskDir } = makeTaskRepo('single');
      const status = loadStatus(taskDir);
      status.tasks = [{ id: 'task-1', agent: 'anbu', task: 'solo', status: 'pending' }];
      saveStatus(taskDir, status);
      const payload = JSON.parse(withWorktreeIsolationFlag(() => _dispatchExecutePhase(loadStatus(taskDir), taskDir)));
      assert.strictEqual(payload.status, 'ready');
      assert.strictEqual(payload.worktree_isolated, true);
      assert.ok(fs.existsSync(payload.worktree_path));
      assert.ok(worktree.isOrchestratedBranch(payload.branch));
      console.log('✓ (c) single dispatch gets its own worktree');
    }

    // ------------------------------------------------------------------
    // (l) instruction channel: payload tells the agent where to work and to commit
    // ------------------------------------------------------------------
    {
      const { taskDir } = makeTaskRepo('instruction');
      const status = loadStatus(taskDir);
      status.tasks = [{ id: 'task-1', agent: 'anbu', task: 'solo', status: 'pending' }];
      saveStatus(taskDir, status);
      const payload = JSON.parse(withWorktreeIsolationFlag(() => _dispatchExecutePhase(loadStatus(taskDir), taskDir)));
      assert.ok(payload.worktree_path, 'payload must carry the worktree path');
      assert.ok(payload.worktree_directive.includes(payload.worktree_path), 'directive must name the worktree path');
      assert.ok(payload.worktree_directive.includes(payload.branch), 'directive must name the branch');
      assert.ok(payload.constraints.includes(worktree.WORKTREE_COMMIT_INSTRUCTION), 'constraints must carry the commit instruction');
      assert.ok(/git commit/.test(payload.constraints));

      // A subagent that ignores the instruction writes to the main checkout.
      // assertBelongsToWorktree is how that is detected server-side.
      const strayWrite = path.join(path.dirname(payload.worktree_path), '..', '..', 'stray.js');
      assert.strictEqual(worktree.assertBelongsToWorktree(strayWrite, payload.worktree_path).ok, false);
      assert.strictEqual(worktree.assertBelongsToWorktree(path.join(payload.worktree_path, 'lib.js'), payload.worktree_path).ok, true);
      console.log('✓ (l) dispatch payload carries worktree path + commit instruction');
    }

    // ------------------------------------------------------------------
    // (d) merge-back: commit lands on the main branch, worktree does not
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('merge');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'aaaaaaaaaaaaaaa1', agent: 'anbu', baseSha: base });
      assert.ok(created.ok, created.reason);
      const sha = commitInWorktree(created.worktree_path, 'feature.js', 'module.exports = 42;\n', 'add feature');
      const res = worktree.mergeAgentWorktree({ repoRoot: repo, branch: created.branch, baseSha: base });
      assert.ok(res.ok && res.merged, `merge failed: ${res.reason} ${res.error || ''}`);
      assert.ok(fs.existsSync(path.join(repo, 'feature.js')), 'merged file must exist in main worktree');
      const log = git(repo, ['log', '--oneline', '-1']).out;
      assert.ok(log.includes('worktree isolation'));
      const merged = git(repo, ['merge-base', '--is-ancestor', sha, 'HEAD']);
      assert.strictEqual(merged.code, 0, 'agent commit must be an ancestor of main HEAD');
      assert.strictEqual(git(repo, ['merge-base', '--is-ancestor', created.branch, 'HEAD']).code, 0);
      assert.strictEqual(git(repo, ['rev-parse', 'HEAD^2']).out, sha, 'merge commit must have two parents');
      assert.strictEqual(git(repo, ['status', '--porcelain']).out, '');
      console.log('✓ (d) merge-back integrates the branch commit into main');
    }

    // ------------------------------------------------------------------
    // (i) anchoring: same-group members share baseSha after one commits
    // ------------------------------------------------------------------
    {
      const { taskDir, repo } = makeTaskRepo('anchor');
      const status = loadStatus(taskDir);
      const group = [
        { id: 'task-1', agent: 'anbu', task: 'one', parallel_group: 'g1', status: 'pending' },
        { id: 'task-2', agent: 'jonin', task: 'two', parallel_group: 'g1', status: 'pending' }
      ];
      const groupBase = worktree.captureBaseSha(repo);
      assert.ok(groupBase.ok);
      const originalHead = groupBase.base_sha;
      const dispatches = group.map((t, i) => ({
        id: `bbbbbbbbbbbbbbb${i}`, phase: 'execute', agent: t.agent, task_id: t.id, task: t.task
      }));
      status.tasks = group.map((t, i) => ({ ...t, dispatch_id: dispatches[i].id }));
      const prepared = worktree.prepareDispatchesWorktrees({
        status, repoRoot: repo, groupBaseSha: groupBase,
        items: group.map((t, i) => ({ dispatch: dispatches[i], agent: t.agent, taskId: t.id }))
      });
      assert.strictEqual(prepared[0].workspace.base_sha, prepared[1].workspace.base_sha);
      assert.strictEqual(prepared[0].workspace.base_sha, originalHead);

      // Member 1 commits, merges, and moves HEAD forward.
      commitInWorktree(prepared[0].workspace.worktree_path, 'one.js', 'module.exports=1;\n', 'one');
      const merge1 = worktree.mergeAgentWorktree({ repoRoot: repo, branch: prepared[0].workspace.branch, baseSha: prepared[0].workspace.base_sha });
      assert.ok(merge1.merged, merge1.reason);
      const movedHead = git(repo, ['rev-parse', 'HEAD']).out;
      assert.notStrictEqual(movedHead, originalHead, 'HEAD must have advanced');

      // Member 2's worktree must still sit on the shared anchor.
      assert.strictEqual(git(prepared[1].workspace.worktree_path, ['rev-parse', 'HEAD']).out, originalHead);
      commitInWorktree(prepared[1].workspace.worktree_path, 'two.js', 'module.exports=2;\n', 'two');
      const merge2 = worktree.mergeAgentWorktree({ repoRoot: repo, branch: prepared[1].workspace.branch, baseSha: prepared[1].workspace.base_sha });
      assert.ok(merge2.merged, merge2.reason);
      assert.ok(fs.existsSync(path.join(repo, 'one.js')) && fs.existsSync(path.join(repo, 'two.js')));
      console.log('✓ (i) group members branch from one baseSha; sibling commit/merge does not move it');
    }

    // ------------------------------------------------------------------
    // (e) syntax gate blocks a file that no longer parses
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('syntax');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'cccccccccccccc01', agent: 'anbu', baseSha: base });
      commitInWorktree(created.worktree_path, 'broken.js', 'function broken( {\n  return 1\n', 'broken');
      const headBefore = git(repo, ['rev-parse', 'HEAD']).out;
      const res = worktree.mergeAgentWorktree({ repoRoot: repo, branch: created.branch, baseSha: base });
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.reason, 'syntax_gate_failed');
      assert.ok(res.syntax_gate.failed.some(f => f.file === 'broken.js'));
      assert.ok(res.aborted && res.aborted.ok, 'merge must be aborted after the gate fails');
      assert.strictEqual(git(repo, ['rev-parse', 'HEAD']).out, headBefore, 'no commit may be created');
      assert.strictEqual(fs.existsSync(path.join(repo, 'broken.js')), false, 'broken file must not land in main');
      assert.deepStrictEqual(worktree.readPorcelainStatus(repo), []);
      assert.ok(branchExists(repo, created.branch), 'branch must be preserved for the agent fix');
      assert.ok(fs.existsSync(created.worktree_path), 'worktree must be preserved');
      console.log('✓ (e) pre-commit syntax gate blocks non-parsing file and aborts merge');
    }

    // ------------------------------------------------------------------
    // (h) CONTROL: syntax gate moved after commit -> broken file reaches main
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('control_h');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'cccccccccccccc02', agent: 'anbu', baseSha: base });
      commitInWorktree(created.worktree_path, 'broken.js', 'function broken( {\n  return 1\n', 'broken');

      // Negative control: the gate runs AFTER the commit and can only annotate.
      const merge = git(repo, ['merge', '--no-ff', '--no-commit', '--no-edit', created.branch]);
      assert.ok(merge.ok, 'control merge tree must build');
      const commit = git(repo, ['-c', 'user.name=C', '-c', 'user.email=c@k.local', 'commit', '--no-verify', '--no-edit', '-m', 'control: commit before gate']);
      assert.ok(commit.ok, commit.err);
      const lateGate = worktree.syntaxGateForFiles(repo, ['broken.js']);
      assert.strictEqual(lateGate.ok, false, 'gate must still detect the break');
      assert.ok(fs.existsSync(path.join(repo, 'broken.js')), 'CONTROL FAILED: broken file did not land in main — gate is not post-commit-sensitive');
      const showAtHead = git(repo, ['show', 'HEAD:broken.js']);
      assert.strictEqual(showAtHead.code, 0, 'CONTROL FAILED: broken content not in main history');
      console.log('✓ (h) control: post-commit gate lets the broken file into main history');
    }

    // ------------------------------------------------------------------
    // (g) CONTROL: merge --abort removed -> conflict leaves main MERGING
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('control_g');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'cccccccccccccc03', agent: 'jonin', baseSha: base });
      commitInWorktree(created.worktree_path, 'lib.js', 'module.exports = "from-agent";\n', 'agent lib');

      // Advance main on the same file so the merge conflicts.
      fs.writeFileSync(path.join(repo, 'lib.js'), 'module.exports = "from-main";\n');
      git(repo, ['-c', 'user.name=M', '-c', 'user.email=m@k.local', 'commit', '-q', '-am', 'main lib']);

      // Negative control: no `git merge --abort` in the failure path.
      const merge = git(repo, ['merge', '--no-ff', '--no-commit', '--no-edit', created.branch]);
      assert.notStrictEqual(merge.code, 0, 'control merge must conflict');
      assert.ok(fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD')), 'CONTROL FAILED: expected a merge in progress');

      // Clean up only this fixture so later tests are unaffected.
      const abort = git(repo, ['merge', '--abort']);
      assert.ok(abort.ok, 'control cleanup abort must succeed');
      assert.strictEqual(fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD')), false);

      // Real behaviour: conflict -> aborted, main untouched, branch preserved.
      const real = worktree.mergeAgentWorktree({ repoRoot: repo, branch: created.branch, baseSha: base });
      assert.strictEqual(real.ok, false);
      assert.strictEqual(real.reason, 'merge_conflict');
      assert.ok(real.aborted && real.aborted.attempted && real.aborted.ok, 'production path must run merge --abort');
      assert.strictEqual(fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD')), false, 'no merge may stay in progress');
      assert.strictEqual(git(repo, ['status', '--porcelain']).out, '', 'main worktree must be clean after abort');
      // Content is what the assertion is about; the checkout's EOL policy is not.
      assert.strictEqual(fs.readFileSync(path.join(repo, 'lib.js'), 'utf8').replace(/\r\n/g, '\n'), 'module.exports = "from-main";\n');
      assert.ok(branchExists(repo, created.branch));
      assert.ok(fs.existsSync(created.worktree_path));
      console.log('✓ (g) control: conflict stays MERGING without abort; production path aborts cleanly');
    }

    // ------------------------------------------------------------------
    // (j) dirty main: colliding uncommitted change -> 'main_dirty', bytes intact
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('dirty');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'dddddddddddddd01', agent: 'anbu', baseSha: base });
      commitInWorktree(created.worktree_path, 'lib.js', 'module.exports = "agent";\n', 'agent lib');

      // Pre-existing work-in-progress in main: one colliding, one unrelated.
      fs.writeFileSync(path.join(repo, 'lib.js'), 'module.exports = "wip";\n');
      fs.appendFileSync(path.join(repo, 'other.txt'), 'local edit\n');
      const dirtyBefore = {
        'lib.js': worktree.fileSha256(path.join(repo, 'lib.js')),
        'other.txt': worktree.fileSha256(path.join(repo, 'other.txt'))
      };
      const headBefore = git(repo, ['rev-parse', 'HEAD']).out;

      const res = worktree.mergeAgentWorktree({ repoRoot: repo, branch: created.branch, baseSha: base });
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.reason, 'main_dirty');
      assert.deepStrictEqual(res.conflicting_paths, ['lib.js']);
      assert.ok(branchExists(repo, created.branch), 'branch must be preserved');
      assert.ok(fs.existsSync(created.worktree_path), 'worktree must be preserved');
      assert.strictEqual(git(repo, ['rev-parse', 'HEAD']).out, headBefore, 'no commit may be created');
      assert.strictEqual(fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD')), false, 'no merge may start');
      assert.strictEqual(worktree.fileSha256(path.join(repo, 'lib.js')), dirtyBefore['lib.js'], 'colliding WIP must be byte-identical');
      assert.strictEqual(worktree.fileSha256(path.join(repo, 'other.txt')), dirtyBefore['other.txt'], 'unrelated WIP must be byte-identical');
      assert.strictEqual(git(repo, ['stash', 'list']).out, '', 'nothing may be stashed');

      console.log('✓ (j) main_dirty collision aborts, preserves branch/worktree, WIP bytes identical');
    }

    // ------------------------------------------------------------------
    // (j3) non-colliding pre-existing WIP survives a successful merge
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('dirty_noncollide');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'dddddddddddddd03', agent: 'anbu', baseSha: base });
      commitInWorktree(created.worktree_path, 'lib.js', 'module.exports = "agent";\n', 'agent lib');
      fs.appendFileSync(path.join(repo, 'other.txt'), 'local edit\n');
      const survivor = worktree.fileSha256(path.join(repo, 'other.txt'));
      const clean = worktree.mergeAgentWorktree({ repoRoot: repo, branch: created.branch, baseSha: base });
      assert.ok(clean.merged, `merge with non-colliding WIP must succeed: ${clean.reason}`);
      assert.strictEqual(worktree.fileSha256(path.join(repo, 'other.txt')), survivor, 'non-colliding WIP must survive the merge');
      assert.deepStrictEqual(worktree.readPorcelainStatus(repo).map(e => [e.index_status, e.worktree_status, e.file]), [[' ', 'M', 'other.txt']]);
      console.log('✓ (j3) non-colliding WIP is untouched by a merge');
    }

    // ------------------------------------------------------------------
    // (j2) staged (index) collision on an incoming path is also main_dirty
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('dirty_index');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'dddddddddddddd02', agent: 'anbu', baseSha: base });
      commitInWorktree(created.worktree_path, 'lib.js', 'module.exports = "agent";\n', 'agent lib');
      fs.writeFileSync(path.join(repo, 'lib.js'), 'module.exports = "staged";\n');
      assert.ok(git(repo, ['add', 'lib.js']).ok);
      const stagedSha = worktree.fileSha256(path.join(repo, 'lib.js'));
      const res = worktree.mergeAgentWorktree({ repoRoot: repo, branch: created.branch, baseSha: base });
      assert.strictEqual(res.reason, 'main_dirty', 'a staged edit that would enter the merge commit must be refused');
      assert.strictEqual(worktree.fileSha256(path.join(repo, 'lib.js')), stagedSha);
      assert.strictEqual(git(repo, ['diff', '--cached', '--name-only']).out, 'lib.js', 'staged edit must still be staged, not reset');
      console.log('✓ (j2) staged collision refuses the merge without resetting the index');
    }

    // ------------------------------------------------------------------
    // (k) zero-commit branch -> 'no_commits', no empty merge commit
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('nocommit');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'eeeeeeeeeeeeee01', agent: 'anbu', baseSha: base });
      const headBefore = git(repo, ['rev-parse', 'HEAD']).out;
      const res = worktree.mergeAgentWorktree({ repoRoot: repo, branch: created.branch, baseSha: base });
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.reason, 'no_commits');
      assert.strictEqual(git(repo, ['rev-parse', 'HEAD']).out, headBefore, 'no merge commit may be created');
      assert.strictEqual(git(repo, ['rev-list', '--count', 'HEAD']).out, '1');
      console.log('✓ (k) branch with zero commits aborts with no_commits');
    }

    // ------------------------------------------------------------------
    // (m) branches not created by this orchestration are refused
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('foreign');
      const base = worktree.captureBaseSha(repo).base_sha;
      git(repo, ['branch', 'feature/outside', base]);
      const foreign = worktree.mergeAgentWorktree({ repoRoot: repo, branch: 'feature/outside', baseSha: base });
      assert.strictEqual(foreign.reason, 'not_orchestrated_branch');
      const foreignMaster = worktree.mergeAgentWorktree({ repoRoot: repo, branch: 'master', baseSha: base });
      assert.strictEqual(foreignMaster.reason, 'not_orchestrated_branch');
      assert.strictEqual(git(repo, ['rev-parse', 'HEAD']).out, base);
      console.log('✓ (m) non-orchestrated branches are refused');
    }

    // ------------------------------------------------------------------
    // (f) parallel barrier: merge-back runs before the group is released
    // ------------------------------------------------------------------
    {
      const { repo, taskDir } = makeTaskRepo('barrier');
      const seed = loadStatus(taskDir);
      seed.tasks = [
        { id: 'task-1', agent: 'anbu', task: 'one', parallel_group: 'gs', status: 'pending' },
        { id: 'task-2', agent: 'jonin', task: 'two', parallel_group: 'gs', status: 'pending' }
      ];
      saveStatus(taskDir, seed);
      const payloads = JSON.parse(withWorktreeIsolationFlag(() => _dispatchExecutePhase(loadStatus(taskDir), taskDir)));
      assert.strictEqual(payloads.length, 2, 'barrier fixture must dispatch the whole group');
      assert.ok(payloads.every(p => p.worktree_isolated), 'barrier fixture must run isolated');
      for (const p of payloads) commitInWorktree(p.worktree_path, `part-${p.task_id}.js`, `module.exports = "${p.task_id}";\n`, p.task_id);
      const st = loadStatus(taskDir);
      st.completed_dispatches = payloads.map(p => p.dispatch_id);
      for (const t of st.tasks) t.status = 'completed';
      saveStatus(taskDir, st);

      const barrierRaw = _dispatchExecutePhase(loadStatus(taskDir), taskDir);
      // null == every task is complete, so the workflow left the execute phase;
      // the merge-back still ran before the barrier released.
      if (barrierRaw !== null) {
        const barrier = JSON.parse(barrierRaw);
        assert.notStrictEqual(barrier.status, 'in_progress', 'barrier must release after merge-back');
      }
      const after = loadStatus(taskDir);
      assert.strictEqual(after.active_parallel_group, null);
      assert.strictEqual(after.last_group_merge.group, 'gs');
      assert.ok(after.last_group_merge.results.every(r => r.merged), 'every member must be merged at the barrier');
      for (const p of payloads) {
        assert.ok(fs.existsSync(path.join(repo, `part-${p.task_id}.js`)), `merged file for ${p.task_id} missing`);
      }
      console.log('✓ (f) parallel barrier merges every member branch before release');
    }

    // ------------------------------------------------------------------
    // (n) barrier blocks (does not silently skip) when one branch fails
    // ------------------------------------------------------------------
    {
      const { repo, taskDir } = makeTaskRepo('barrier_fail');
      let status = loadStatus(taskDir);
      status.tasks = [
        { id: 'task-1', agent: 'anbu', task: 'one', parallel_group: 'gx', status: 'pending' },
        { id: 'task-2', agent: 'jonin', task: 'two', parallel_group: 'gx', status: 'pending' }
      ];
      saveStatus(taskDir, status);
      const payloads = JSON.parse(withWorktreeIsolationFlag(() => _dispatchExecutePhase(loadStatus(taskDir), taskDir)));
      commitInWorktree(payloads[0].worktree_path, 'ok.js', 'module.exports=1;\n', 'ok');
      commitInWorktree(payloads[1].worktree_path, 'bad.js', 'function ( {\n', 'bad');
      status = loadStatus(taskDir);
      status.completed_dispatches = payloads.map(p => p.dispatch_id);
      status.tasks.forEach(t => { t.status = 'completed'; });
      saveStatus(taskDir, status);

      const res = JSON.parse(_dispatchExecutePhase(loadStatus(taskDir), taskDir));
      assert.strictEqual(res.status, 'merge_blocked');
      assert.ok(res.failures.some(f => f.reason === 'syntax_gate_failed'));
      const after = loadStatus(taskDir);
      assert.strictEqual(after.active_parallel_group, 'gx', 'group must stay active until merge-back succeeds');
      assert.ok(fs.existsSync(path.join(repo, 'ok.js')), 'earlier member still merged');
      assert.strictEqual(fs.existsSync(path.join(repo, 'bad.js')), false, 'broken member must not be merged');
      console.log('✓ (n) barrier blocks on a failed merge-back instead of stepping over it');
    }

    // ------------------------------------------------------------------
    // (o) merge path must not use checkout/stash/reset on the main worktree
    // ------------------------------------------------------------------
    {
      const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'mcp', 'worktree_isolation.ts'), 'utf8');
      const mergeFn = src.slice(src.indexOf('function mergeAgentWorktree'), src.indexOf('function removeAgentWorktree'));
      for (const forbidden of ["'stash'", "'checkout'", "'reset'", "'restore'", "'clean'"]) {
        assert.ok(!mergeFn.includes(forbidden), `mergeAgentWorktree must not invoke ${forbidden}`);
      }
      assert.ok(mergeFn.includes("'merge', '--abort'"), 'mergeAgentWorktree must abort on failure');
      const gateIdx = mergeFn.indexOf('syntaxGateForFiles');
      const commitIdx = mergeFn.indexOf("'commit', '--no-verify'");
      assert.ok(gateIdx > 0 && commitIdx > 0 && gateIdx < commitIdx, 'syntax gate must run BEFORE the merge commit');
      console.log('✓ (o) merge path is commit-only and gated before commit');
    }

    // ------------------------------------------------------------------
    // (p) cleanup removes worktree + branch
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('cleanup');
      const base = worktree.captureBaseSha(repo).base_sha;
      const created = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: 'ffffffffffffff01', agent: 'anbu', baseSha: base });
      commitInWorktree(created.worktree_path, 'x.js', 'module.exports=1;\n', 'x');
      worktree.mergeAgentWorktree({ repoRoot: repo, branch: created.branch, baseSha: base });
      const removed = worktree.removeAgentWorktree({ repoRoot: repo, worktreePath: created.worktree_path, branch: created.branch });
      assert.strictEqual(removed.removed_worktree, true, removed.errors.join('; '));
      assert.strictEqual(removed.deleted_branch, true, removed.errors.join('; '));
      assert.strictEqual(fs.existsSync(created.worktree_path), false);
      assert.strictEqual(branchExists(repo, created.branch), false);
      console.log('✓ (p) cleanup removes worktree and branch');
    }

    // ------------------------------------------------------------------
    // (q) integrateDispatchWorktree auto-cleans worktree + branch after merge
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('auto_clean_merge');
      const base = worktree.captureBaseSha(repo);
      const dispatch = { id: '1111111111111101', phase: 'execute', agent: 'anbu', task_id: 'task-1' };
      const status: ReturnType<typeof JSON.parse> = { tasks: [{ id: 'task-1', agent: 'anbu', status: 'pending' }] };
      const [prep] = worktree.prepareDispatchesWorktrees({
        status, repoRoot: repo, groupBaseSha: base,
        items: [{ dispatch, agent: 'anbu', taskId: 'task-1' }]
      });
      assert.strictEqual(prep.fallback, false);
      commitInWorktree(prep.workspace.worktree_path, 'clean_feat.js', 'module.exports = 7;\n', 'feat');
      const integrated = worktree.integrateDispatchWorktree({ status, dispatchId: dispatch.id });
      assert.strictEqual(integrated.ok, true);
      assert.strictEqual(integrated.merged, true);
      assert.strictEqual(integrated.workspace.status, 'merged');
      assert.ok(integrated.workspace.merge_commit, 'merge_commit must remain recorded');
      assert.ok(integrated.workspace.cleaned_at, 'cleaned_at must be stamped');
      assert.strictEqual(integrated.cleanup.removed_worktree, true);
      assert.strictEqual(integrated.cleanup.deleted_branch, true);
      assert.strictEqual(fs.existsSync(prep.workspace.worktree_path), false);
      assert.strictEqual(branchExists(repo, prep.workspace.branch), false);
      assert.ok(fs.existsSync(path.join(repo, 'clean_feat.js')));
      console.log('✓ (q) integrateDispatchWorktree removes worktree + branch after successful merge');
    }

    // ------------------------------------------------------------------
    // (r) failed integrateDispatchWorktree preserves worktree & branch
    // ------------------------------------------------------------------
    {
      const repo = makeRepo('preserve_failed');
      const cases = [
        {
          id: '2222222222222201', expectedReason: 'syntax_gate_failed',
          setup: (wt: string) => commitInWorktree(wt, 'bad.js', 'function ( {\n', 'syntax err')
        },
        {
          id: '2222222222222202', expectedReason: 'merge_conflict',
          setup: (wt: string) => {
            commitInWorktree(wt, 'lib.js', 'module.exports = "branch";\n', 'branch edit');
            fs.writeFileSync(path.join(repo, 'lib.js'), 'module.exports = "main";\n');
            git(repo, ['-c', 'user.name=M', '-c', 'user.email=m@k.local', 'commit', '-q', '-am', 'main edit']);
          }
        },
        {
          id: '2222222222222203', expectedReason: 'main_dirty',
          setup: (wt: string) => {
            commitInWorktree(wt, 'notes.txt', 'agent note\n', 'agent note');
            fs.writeFileSync(path.join(repo, 'notes.txt'), 'local wip\n');
          }
        },
        {
          id: '2222222222222204', expectedReason: 'no_commits',
          setup: () => {}
        }
      ];
      for (const c of cases) {
        const base = worktree.captureBaseSha(repo);
        const status: ReturnType<typeof JSON.parse> = { tasks: [{ id: 'task-1', agent: 'anbu', status: 'pending' }] };
        const dispatch = { id: c.id, phase: 'execute', agent: 'anbu', task_id: 'task-1' };
        const [prep] = worktree.prepareDispatchesWorktrees({ status, repoRoot: repo, groupBaseSha: base, items: [{ dispatch, agent: 'anbu', taskId: 'task-1' }] });
        c.setup(prep.workspace.worktree_path);
        const res = worktree.integrateDispatchWorktree({ status, dispatchId: c.id });
        assert.strictEqual(res.ok, false, `expected failure for ${c.expectedReason}`);
        assert.strictEqual(res.reason, c.expectedReason);
        assert.strictEqual(res.branch_preserved, true);
        assert.strictEqual(res.worktree_preserved, true);
        assert.strictEqual(res.workspace.status, 'failed');
        assert.ok(fs.existsSync(prep.workspace.worktree_path), `worktree lost on ${c.expectedReason}`);
        assert.ok(branchExists(repo, prep.workspace.branch), `branch lost on ${c.expectedReason}`);
      }
      console.log('✓ (r) failed merges preserve worktrees and branches for inspection/retry');
    }

    // ------------------------------------------------------------------
    // (s) cleanupWorkflowWorktrees cleans merged/empty, guards dirty/unmerged on fail/abort
    // ------------------------------------------------------------------
    {
      const { repo, taskDir } = makeTaskRepo('wf_cleanup_guards');
      const base = worktree.captureBaseSha(repo);
      const status = loadStatus(taskDir);
      const cleanEmpty = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '3333333333333301', agent: 'anbu', baseSha: base.base_sha });
      const dirtyFailed = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '3333333333333302', agent: 'anbu', baseSha: base.base_sha });
      const unmergedFailed = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '3333333333333303', agent: 'jonin', baseSha: base.base_sha });
      fs.writeFileSync(path.join(dirtyFailed.worktree_path, 'wip.txt'), 'uncommitted draft\n');
      commitInWorktree(unmergedFailed.worktree_path, 'committed_wip.js', 'module.exports = 9;\n', 'unmerged');

      status.phase = 'failed';
      status.status = 'failed';
      status.worktree_isolations = {
        d1: { enabled: true, repo_root: repo, worktree_path: cleanEmpty.worktree_path, branch: cleanEmpty.branch, base_sha: base.base_sha, status: 'active' },
        d2: { enabled: true, repo_root: repo, worktree_path: dirtyFailed.worktree_path, branch: dirtyFailed.branch, base_sha: base.base_sha, status: 'failed' },
        d3: { enabled: true, repo_root: repo, worktree_path: unmergedFailed.worktree_path, branch: unmergedFailed.branch, base_sha: base.base_sha, status: 'failed' }
      };
      const abortRes = worktreeCleanup.cleanupWorkflowWorktrees({ status, taskDir });
      assert.strictEqual(abortRes.cleaned.length, 1);
      assert.strictEqual(fs.existsSync(cleanEmpty.worktree_path), false, 'clean zero-commit worktree should be removed');
      assert.strictEqual(abortRes.preserved.length, 2, 'dirty and unmerged worktrees must stay preserved on failure');
      assert.ok(fs.existsSync(dirtyFailed.worktree_path) && branchExists(repo, dirtyFailed.branch));
      assert.ok(fs.existsSync(unmergedFailed.worktree_path) && branchExists(repo, unmergedFailed.branch));

      // Completion hook cleans remaining worktrees when explicit force=true or merged
      const forced = worktreeCleanup.cleanupWorkflowWorktrees({ status, force: true });
      assert.strictEqual(forced.cleaned.length, 2);
      assert.strictEqual(fs.existsSync(dirtyFailed.worktree_path), false);
      assert.strictEqual(fs.existsSync(unmergedFailed.worktree_path), false);

      const doneClean = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '3333333333333304', agent: 'anbu', baseSha: base.base_sha });
      status.phase = 'done';
      status.status = 'completed';
      status.worktree_isolations = {
        d4: { enabled: true, repo_root: repo, worktree_path: doneClean.worktree_path, branch: doneClean.branch, base_sha: base.base_sha, status: 'active' }
      };
      workflowCommon.cleanupTransientScratchFiles(taskDir, status);
      assert.strictEqual(fs.existsSync(doneClean.worktree_path), false, 'completion hook must remove clean finished worktree');
      console.log('✓ (s) cleanupWorkflowWorktrees + completion hook clean safely and guard failed edits');
    }

    // ------------------------------------------------------------------
    // (t) pruneOrphanWorktrees protects active, grace-window, dirty, and unmerged
    // ------------------------------------------------------------------
    {
      const { repo, taskDir } = makeTaskRepo('orphan_sweep');
      const base = worktree.captureBaseSha(repo);
      const activeWt = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '4444444444444401', agent: 'anbu', baseSha: base.base_sha });
      const recentWt = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '4444444444444402', agent: 'anbu', baseSha: base.base_sha });
      const dirtyOrphan = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '4444444444444403', agent: 'anbu', baseSha: base.base_sha });
      const unmergedOrphan = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '4444444444444404', agent: 'jonin', baseSha: base.base_sha });
      const staleClean = worktree.createAgentWorktree({ repoRoot: repo, dispatchId: '4444444444444405', agent: 'anbu', baseSha: base.base_sha });
      git(repo, ['branch', 'konoha/agent/anbu/4444444444444499', base.base_sha]);

      saveStatus(taskDir, {
        schema_version: 2,
        phase: 'execute',
        worktree_isolations: {
          active1: { enabled: true, repo_root: repo, worktree_path: activeWt.worktree_path, branch: activeWt.branch, status: 'active' }
        }
      });
      fs.writeFileSync(path.join(dirtyOrphan.worktree_path, 'dirty.txt'), 'keep me\n');
      commitInWorktree(unmergedOrphan.worktree_path, 'unmerged.js', 'module.exports=1;\n', 'unmerged');
      const oldDate = new Date(Date.now() - 3600000);
      for (const p of [activeWt.worktree_path, dirtyOrphan.worktree_path, unmergedOrphan.worktree_path, staleClean.worktree_path]) {
        fs.utimesSync(p, oldDate, oldDate);
      }

      const sweep = worktreeCleanup.pruneOrphanWorktrees({ repoRoot: repo, minAgeMs: 600000 });
      assert.strictEqual(fs.existsSync(staleClean.worktree_path), false, 'stale clean orphan must be removed');
      assert.strictEqual(branchExists(repo, staleClean.branch), false);
      assert.strictEqual(branchExists(repo, 'konoha/agent/anbu/4444444444444499'), false, 'merged standalone branch must be pruned');
      assert.ok(fs.existsSync(activeWt.worktree_path), 'active task worktree must be protected');
      assert.ok(fs.existsSync(recentWt.worktree_path), 'grace-window worktree must be protected');
      assert.ok(fs.existsSync(dirtyOrphan.worktree_path), 'dirty orphan worktree must be protected');
      assert.ok(fs.existsSync(unmergedOrphan.worktree_path), 'unmerged orphan worktree must be protected');
      assert.ok(sweep.preserved.some((p: { reason: string }) => p.reason === 'within_grace_window'));
      assert.ok(sweep.preserved.some((p: { reason: string }) => p.reason === 'dirty_worktree'));
      assert.ok(sweep.preserved.some((p: { reason: string }) => p.reason === 'unmerged_commits'));
      assert.ok(sweep.preserved.some((p: { reason: string }) => p.reason === 'active_task'));
      console.log('✓ (t) pruneOrphanWorktrees cleans stale/merged orphans while guarding active/grace/dirty/unmerged');
    }

    console.log('All test_worktree_isolation tests passed.');
  } finally {
    if (savedFlag === undefined) delete process.env.KONOHA_WORKTREE_ISOLATION;
    else process.env.KONOHA_WORKTREE_ISOLATION = savedFlag;
    cleanupFixtures(FIXTURES);
  }
}

run().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});

module.exports = { run };
