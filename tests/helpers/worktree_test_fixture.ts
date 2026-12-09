'use strict';

/**
 * tests/helpers/worktree_test_fixture.ts
 *
 * Throwaway git repository and workflow status fixtures shared by
 * tests/test_worktree_isolation.ts so the main suite stays <= 700 lines.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { rmSyncWithRetry } = require('./fs_cleanup.ts');

export interface GitRunResult {
  code: number | null;
  ok: boolean;
  out: string;
  err: string;
}

function git(cwd: string, args: string[]): GitRunResult {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30000 });
  return {
    code: res.status,
    ok: res.status === 0,
    out: (res.stdout || '').trim(),
    err: (res.stderr || '').trim()
  };
}

function makeRepo(label: string, fixtures?: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `konoha_wt_${label}_`));
  if (Array.isArray(fixtures)) fixtures.push(dir);
  fs.writeFileSync(path.join(dir, 'lib.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'a\nb\nc\n');
  fs.writeFileSync(path.join(dir, 'other.txt'), 'untouched\n');
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@konoha.local']);
  git(dir, ['config', 'user.name', 'Konoha Test']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  // Some sandboxes install a git wrapper via core.hooksPath; unset so `git worktree add` runs hermetically.
  const hooks = git(dir, ['config', '--get', 'core.hooksPath']);
  if (hooks.code === 0 && hooks.out) git(dir, ['config', '--unset', 'core.hooksPath']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return dir;
}

function commitInWorktree(worktreePath: string, file: string, content: string, message?: string): string {
  fs.writeFileSync(path.join(worktreePath, file), content);
  assert.ok(git(worktreePath, ['add', '-A']).ok, 'git add in worktree failed');
  const res = git(worktreePath, ['-c', 'user.name=Agent', '-c', 'user.email=a@k.local', 'commit', '-q', '-m', message || 'agent work']);
  assert.ok(res.ok, `git commit in worktree failed: ${res.err}`);
  return git(worktreePath, ['rev-parse', 'HEAD']).out;
}

function makeTaskRepo(label: string, fixtures?: string[]): { repo: string; taskDir: string } {
  const repo = makeRepo(label, fixtures);
  const taskDir = path.join(repo, '.konoha', 'workflow', 'tasks', label);
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify({
    schema_version: 2,
    phase: 'execute',
    project_path: repo,
    tasks: []
  }, null, 2));
  return { repo, taskDir };
}

function loadStatus(taskDir: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(taskDir, 'status.json'), 'utf8'));
}

function saveStatus(taskDir: string, status: unknown): void {
  fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify(status, null, 2));
}

function branchExists(repo: string, branch: string): boolean {
  return git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok;
}

function cleanupFixtures(fixtures: readonly string[]): void {
  for (const dir of fixtures) {
    try { rmSyncWithRetry(dir, { recursive: true, force: true }); } catch { /* best-effort fixture cleanup */ }
  }
}

function withWorktreeIsolationFlag<T>(fn: () => T): T {
  const prev = process.env.KONOHA_WORKTREE_ISOLATION;
  process.env.KONOHA_WORKTREE_ISOLATION = '1';
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.KONOHA_WORKTREE_ISOLATION;
    else process.env.KONOHA_WORKTREE_ISOLATION = prev;
  }
}

module.exports = {
  git,
  makeRepo,
  commitInWorktree,
  makeTaskRepo,
  loadStatus,
  saveStatus,
  branchExists,
  cleanupFixtures,
  withWorktreeIsolationFlag
};
