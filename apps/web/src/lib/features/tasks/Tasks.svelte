<script lang="ts">
  import { onMount } from 'svelte';
  import { getErrorMessage } from '#lib/api.ts';
  import { api } from '#lib/shared/api/index.ts';
  import type {
    SdlcTaskDetailResponse,
    TaskRecord,
    TaskWorkflowSnapshot
  } from '#lib/shared/api/contracts.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { confirm } from '#lib/state/dialog.svelte.ts';
  import PageHero from '#lib/shared/ui/PageHero.svelte';
  import DorCheckPanel from './DorCheckPanel.svelte';
  import GateReviewModal from './GateReviewModal.svelte';
  import TaskWorkflowDetailsPanel from './TaskWorkflowDetailsPanel.svelte';

  type UiTaskRecord = Omit<TaskRecord, 'evidence'> & { evidence?: Record<string, any> };

  let configPath = $state('');
  let dorMode = $state('advisory');
  let reviewMode = $state('self');
  let hitlMode = $state('enabled');
  let advisorMode = $state('realtime-idle');
  let advisorMaxTokens = $state(8192);
  let agentInputTokenQuota = $state(100000);
  let configLoading = $state(false);
  let savingConfig = $state(false);

  let tasks = $state<UiTaskRecord[]>([]);
  let tasksLoading = $state(false);
  let statusFilter = $state('');
  let projectFilter = $state('');
  let expandedId = $state<string | null>(null);

  // Canonical SDLC task statuses (matches src/sdlc_manager.js + src/mcp/workflow.js).
  const statusColors: Record<string, string> = {
    draft: 'theme-bg-subtle theme-text-secondary theme-border', pending: 'badge-status badge-status-warning',
    pending_plan_approval: 'badge-status badge-status-warning', in_progress: 'badge-status badge-status-info',
    remediating: 'badge-status badge-status-warning', pending_human_signoff: 'badge-status badge-status-warning',
    completed: 'badge-status badge-status-success', verified: 'badge-status badge-status-info',
    blocked: 'badge-status badge-status-danger', timed_out: 'badge-status badge-status-danger',
    stale: 'badge-status badge-status-danger', failed: 'badge-status badge-status-danger'
  };

  const DISPLAY_STATUS: Record<string, string> = {
    pending_plan_approval: 'Pending Gate 1', pending_human_signoff: 'Pending Gate 2',
    pending: 'Processing', processing: 'Processing', in_progress: 'Processing',
    remediating: 'Remediate', remediation: 'Remediate', remediate: 'Remediate', blocked: 'Remediate',
    plan_approved: 'Approved', approved: 'Approved', completed: 'Completed'
  };
  function displayStatus(status: unknown): string {
    return DISPLAY_STATUS[String(status || '').toLowerCase()] || String(status || '').toUpperCase();
  }

  function statusClass(status: string | undefined): string {
    return (status && statusColors[status]) || 'theme-bg-subtle theme-text-secondary theme-border';
  }

  const CLIENT_LABELS: Record<string, string> = {
    antigravity: 'Antigravity', cursor: 'Cursor', claude: 'Claude Code', claudecode: 'Claude Code',
    omp: 'OMP', codex: 'Codex', opendevin: 'OpenDevin', cline: 'Cline', universal: 'Universal'
  };
  function clientLabel(c: string | undefined): string {
    if (!c) return 'Universal';
    const key = String(c).toLowerCase().trim();
    return CLIENT_LABELS[key] || (c.charAt(0).toUpperCase() + c.slice(1));
  }

  let reviewTask = $state<TaskRecord | null>(null);
  let workflowByTaskId = $state<Record<string, TaskWorkflowSnapshot | null>>({});
  let workflowLoadingId = $state<string | null>(null);
  let workflowErrors = $state<Record<string, string>>({});
  const pendingGateTasks = $derived(
    tasks.filter((t) => t.status === 'pending_plan_approval' || t.status === 'pending_human_signoff')
  );

  function openGateReview(task: TaskRecord, e?: Event) {
    if (e) e.stopPropagation();
    reviewTask = task;
  }

  async function fetchTaskWorkflow(id: string) {
    workflowLoadingId = id;
    workflowErrors = { ...workflowErrors, [id]: '' };
    try {
      const res = (await api.get(`/api/v1/sdlc/tasks/${encodeURIComponent(id)}`)) as SdlcTaskDetailResponse;
      workflowByTaskId = { ...workflowByTaskId, [id]: res?.workflow || null };
    } catch (err: unknown) {
      workflowErrors = { ...workflowErrors, [id]: getErrorMessage(err) };
    } finally {
      if (workflowLoadingId === id) workflowLoadingId = null;
    }
  }

  async function loadConfig() {
    configLoading = true;
    try {
      const query = configPath ? `?project=${encodeURIComponent(configPath)}` : '';
      const data = await api.get(`/api/v1/sdlc/config${query}`);
      configPath = data.project_path || configPath;
      dorMode = data.dor_mode || 'advisory';
      reviewMode = data.review_mode || 'self';
      hitlMode = data.hitl_mode || 'enabled';
      advisorMode = data.advisor_mode || 'realtime-idle';
      advisorMaxTokens = data.advisor_max_tokens || 8192;
      agentInputTokenQuota = data.agent_input_token_quota || 100000;
    } catch (err: unknown) {
      toast.error('Failed to load SDLC config: ' + getErrorMessage(err));
    } finally {
      configLoading = false;
    }
  }

  async function saveConfig() {
    if (!configPath.trim()) {
      toast.warning('Project path is required to set SDLC configuration.');
      return;
    }
    savingConfig = true;
    try {
      const normalizedQuota = Number(agentInputTokenQuota) > 0 ? Math.floor(Number(agentInputTokenQuota)) : 100000;
      const data = await api.patch('/api/v1/sdlc/config', {
        project_path: configPath.trim(),
        dor_mode: dorMode,
        review_mode: reviewMode,
        hitl_mode: hitlMode,
        advisor_mode: advisorMode,
        advisor_max_tokens: advisorMaxTokens,
        agent_input_token_quota: normalizedQuota
      });
      dorMode = data.dor_mode || dorMode;
      reviewMode = data.review_mode || reviewMode;
      hitlMode = data.hitl_mode || hitlMode;
      advisorMode = data.advisor_mode || advisorMode;
      advisorMaxTokens = data.advisor_max_tokens || advisorMaxTokens;
      agentInputTokenQuota = data.agent_input_token_quota || normalizedQuota;
      toast.success('SDLC configuration saved');
    } catch (err: unknown) {
      toast.error('Failed to save SDLC config: ' + getErrorMessage(err));
    } finally {
      savingConfig = false;
    }
  }

  async function loadTasks() {
    tasksLoading = true;
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      // Explicit user-controlled filter only: the task list must show every
      // project's tasks by default so it stays consistent with the Dashboard
      // totals (which count globally). The config card's project path must NOT
      // silently hide tasks from other projects.
      if (projectFilter) params.set('project', projectFilter.trim());
      // Request the full server-side maximum (200) so older tasks from other
      // clients are not silently truncated from the list.
      params.set('limit', '200');
      const data = await api.get(`/api/v1/sdlc/tasks?${params.toString()}`);
      tasks = data.tasks || [];
    } catch (err: unknown) {
      toast.error('Failed to load tasks: ' + getErrorMessage(err));
    } finally {
      tasksLoading = false;
    }
  }

  function toggleExpand(id: string) {
    const nextId = expandedId === id ? null : id;
    expandedId = nextId;
    if (nextId) void fetchTaskWorkflow(nextId);
  }

  async function deleteTask(id: string, e?: Event) {
    if (e) e.stopPropagation();
    const confirmed = await confirm({
      title: 'Delete SDLC Task?',
      message: `Are you sure you want to delete task "${id}"? This action cannot be undone.`,
      confirmText: 'Delete Task',
      variant: 'danger'
    });
    if (!confirmed) return;

    try {
      await api.delete(`/api/v1/sdlc/tasks/${encodeURIComponent(id)}`);
      toast.success('Task deleted successfully');
      await loadTasks();
    } catch (err: unknown) {
      toast.error('Failed to delete task: ' + getErrorMessage(err));
    }
  }

  async function restartTask(id: string, e?: Event) {
    if (e) e.stopPropagation();
    try {
      await api.post(`/api/v1/sdlc/tasks/${encodeURIComponent(id)}/restart`, {});
      toast.success(`Task "${id}" restarted`);
      await loadTasks();
    } catch (err: unknown) {
      toast.error('Failed to restart task: ' + getErrorMessage(err));
    }
  }

  async function clearAllTasks() {
    const hasFilter = Boolean(statusFilter || projectFilter);
    const message = hasFilter
      ? `Are you sure you want to clear all tasks matching the current filter (Status: "${statusFilter || 'All'}", Project: "${projectFilter || 'All'}")?`
      : 'Are you sure you want to clear ALL SDLC tasks across all sessions? This clears obsolete task history.';

    const confirmed = await confirm({
      title: hasFilter ? 'Clear Filtered Tasks?' : 'Clear All SDLC Tasks?',
      message,
      confirmText: 'Clear Tasks',
      variant: 'danger'
    });
    if (!confirmed) return;

    try {
      const params = new URLSearchParams();
      if (hasFilter) {
        if (statusFilter) params.set('status', statusFilter);
        if (projectFilter) params.set('project', projectFilter.trim());
      } else {
        params.set('all', 'true');
      }
      const data = await api.delete(`/api/v1/sdlc/tasks?${params.toString()}`);
      toast.success(`Cleared ${data.deleted || 0} task(s)`);
      await loadTasks();
    } catch (err: unknown) {
      toast.error('Failed to clear tasks: ' + getErrorMessage(err));
    }
  }

  async function reconcileStaleTasks() {
    tasksLoading = true;
    try {
      const res = await api.post('/api/v1/sdlc/tasks/reconcile', {});
      if (res.reconciled_count > 0) {
        toast.success(`Reconciled ${res.reconciled_count} stale in-progress task(s)`);
      } else {
        toast.info('No stale tasks found. All active tasks have live heartbeats.');
      }
      await loadTasks();
    } catch (err: unknown) {
      toast.error('Reconciliation failed: ' + getErrorMessage(err));
    } finally {
      tasksLoading = false;
    }
  }

  onMount(() => {
    loadConfig();
    loadTasks();

    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const targetId = params.get('review') || params.get('task');
      if (targetId) {
        reviewTask = { id: targetId };
      }
      const handleSdlcUpdated = () => {
        void loadTasks();
      };
      window.addEventListener('konoha:sdlc-updated', handleSdlcUpdated);
      return () => {
        window.removeEventListener('konoha:sdlc-updated', handleSdlcUpdated);
      };
    }
  });
</script>

<div class="space-y-6 w-full">
  {#snippet heroBadgeIcon()}
    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
      <path stroke-linecap="round" stroke-linejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
    </svg>
  {/snippet}

  <!-- Hero Section: themed translucent surface with high-contrast typography -->
  <PageHero
    title="SDLC Tasks"
    badgeText="SDLC Governance"
    badgeIcon={heroBadgeIcon}
    description="Definition of Ready checks, cross-provider review enforcement, zero-AI-slop gate results, and per-project SDLC configuration."
  />

  <!-- Project SDLC Config -->
  <section class="metric-card-3d rounded-[5px] p-6 space-y-4 border" style="border-color: color-mix(in srgb, var(--theme-grad-1) 28%, var(--color-border));">
    <h2 class="text-lg font-bold theme-text mb-4">Project Configuration</h2>
    <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
      <label class="block">
        <span class="block text-xs font-bold theme-text-secondary mb-1.5">Project Path</span>
        <input
          type="text"
          bind:value={configPath}
          placeholder="/absolute/path/to/project"
          class="w-full px-3 py-2 rounded-[3px] border text-sm font-semibold theme-text theme-bg-surface login-field-effect input-theme"
        />
      </label>
      <label class="block">
        <span class="block text-xs font-bold theme-text-secondary mb-1.5">DoR Mode</span>
        <select
          bind:value={dorMode}
          class="w-full px-3 py-2 rounded-[3px] border text-sm font-semibold theme-text theme-bg-surface login-field-effect input-theme"
        >
          <option value="advisory">Advisory</option>
          <option value="enforced">Enforced</option>
        </select>
      </label>
      <label class="block">
        <span class="block text-xs font-bold theme-text-secondary mb-1.5">Review Mode</span>
        <select
          bind:value={reviewMode}
          class="w-full px-3 py-2 rounded-[3px] border text-sm font-semibold theme-text theme-bg-surface login-field-effect input-theme"
        >
          <option value="self">Self</option>
          <option value="cross-provider">Cross-Provider</option>
        </select>
      </label>
      <label class="block">
        <span class="block text-xs font-bold theme-text-secondary mb-1.5">HITL Mode</span>
        <select
          bind:value={hitlMode}
          class="w-full px-3 py-2 rounded-[3px] border text-sm font-semibold theme-text theme-bg-surface login-field-effect input-theme"
        >
          <option value="enabled">Enabled (Safe)</option>
          <option value="disabled">Disabled (Autonomous)</option>
        </select>
      </label>
      <label class="block">
        <span class="block text-xs font-bold theme-text-secondary mb-1.5">Advisor Guard (≤8k tok/turn)</span>
        <select
          bind:value={advisorMode}
          class="w-full px-3 py-2 rounded-[3px] border text-sm font-semibold theme-text theme-bg-surface login-field-effect input-theme"
        >
          <option value="realtime-idle">Real-Time Idle Monitor (Default)</option>
          <option value="turn-gate">Turn Gate Only</option>
          <option value="off">Off</option>
        </select>
      </label>
      <label class="block">
        <span class="block text-xs font-bold theme-text-secondary mb-1.5">Agent Input Quota (tok/agent)</span>
        <input
          type="number"
          min="1000"
          step="1000"
          bind:value={agentInputTokenQuota}
          placeholder="100000"
          class="w-full px-3 py-2 rounded-[3px] border text-sm font-semibold theme-text theme-bg-surface login-field-effect input-theme"
        />
      </label>
    </div>
    <div class="mt-4 flex items-center gap-3">
      <button
        class="btn-3d btn-3d-primary inline-flex items-center gap-2 px-5 py-2.5 rounded-[3px] font-bold text-xs text-white shadow-md cursor-pointer disabled:opacity-50"
        onclick={saveConfig}
        disabled={savingConfig}
      >
        {#if savingConfig}
          <svg class="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
          </svg>
        {/if}
        Save Configuration
      </button>
      <button
        class="btn-3d btn-3d-secondary inline-flex items-center gap-2 px-5 py-2.5 rounded-[3px] font-bold text-xs cursor-pointer disabled:opacity-50"
        onclick={loadConfig}
        disabled={configLoading}
      >
        Reload
      </button>
    </div>
  </section>

  <!-- DoR Checker -->
  <DorCheckPanel {configPath} />

  <!-- Tasks List -->
  <section class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-lg font-bold theme-text">Tasks ({tasks.length})</h2>
      <div class="flex items-center gap-2">
        <input type="text" bind:value={projectFilter} placeholder="Filter by project path…" title="Leave empty to show tasks from every project" class="w-48 px-3 py-2 rounded-[3px] border text-xs font-bold theme-text-secondary theme-bg-surface login-field-effect" onkeydown={(e) => { if (e.key === 'Enter') loadTasks(); }} onblur={() => loadTasks()} />
        <select bind:value={statusFilter} onchange={loadTasks} class="px-3 py-2 rounded-[3px] border text-xs font-bold theme-text-secondary theme-bg-surface login-field-effect">
          <option value="">All Statuses</option>
          <option value="draft">Draft</option>
          <option value="pending">Pending</option>
          <option value="pending_plan_approval">Pending Gate 1</option>
          <option value="in_progress">In Progress</option>
          <option value="remediating">Remediating</option>
          <option value="pending_human_signoff">Pending Gate 2</option>
          <option value="completed">Completed</option>
          <option value="verified">Verified</option>
          <option value="blocked">Blocked</option>
          <option value="timed_out">Timed Out (Stale)</option>
        </select>
        <button class="btn-3d btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-[3px] font-bold text-xs cursor-pointer disabled:opacity-50" onclick={reconcileStaleTasks} disabled={tasksLoading} title="Reconcile old tasks stuck in_progress past their heartbeat lease"
        >
          <svg class="w-3.5 h-3.5 text-[var(--theme-warning)]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Reconcile Stale
        </button>
        <button
          class="btn-3d btn-3d-secondary inline-flex items-center gap-2 px-4 py-2 rounded-[3px] font-bold text-xs cursor-pointer disabled:opacity-50"
          onclick={loadTasks}
          disabled={tasksLoading}
          aria-label="Refresh"
        >
          {#if tasksLoading}
            <svg class="animate-spin w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
            </svg>
          {/if}
          Refresh
        </button>
        {#if tasks.length > 0}
          <button
            class="btn-3d inline-flex items-center gap-1.5 px-3 py-2 rounded-[3px] font-bold text-xs badge-status badge-status-danger cursor-pointer hover:bg-status-danger-soft disabled:opacity-50"
            onclick={clearAllTasks}
            disabled={tasksLoading}
            title="Clear tasks to prevent stale task hallucination"
          >
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
            Clear Tasks
          </button>
        {/if}
      </div>
    </div>

    {#if pendingGateTasks.length > 0}
      <div
        class="rounded-[16px] border p-4 space-y-2.5 badge-status badge-status-warning"
        data-testid="pending-gates-banner"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-extrabold uppercase tracking-wider">
            {pendingGateTasks.length} Task{pendingGateTasks.length === 1 ? '' : 's'} Awaiting Human Gate Review
          </span>
          <span class="text-[11px] font-mono opacity-90">Inspect PLAN.md or delivery evidence before verdict</span>
        </div>
        <div class="flex flex-wrap gap-2">
          {#each pendingGateTasks as gTask (gTask.id)}
            <button
              type="button"
              onclick={(e) => openGateReview(gTask, e)}
              class="btn-3d px-3 py-1.5 rounded-[10px] text-xs font-bold cursor-pointer inline-flex items-center gap-1.5"
              data-testid="banner-review-{gTask.id}"
            >
              <span class="font-mono">{gTask.id}</span>
              <span>· {gTask.status === 'pending_human_signoff' ? 'Gate 2 Sign-Off' : 'Gate 1 Plan Review'}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    {#if tasksLoading && tasks.length === 0}
      <div class="metric-card-3d rounded-[5px] p-10 border flex items-center justify-center" style="border-color: color-mix(in srgb, var(--theme-grad-1) 20%, var(--color-border));">
        <svg class="animate-spin w-8 h-8" style="color: var(--color-primary, #7c3aed);" viewBox="0 0 24 24" fill="none">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
        </svg>
      </div>
    {:else if tasks.length === 0}
      <div class="metric-card-3d rounded-[5px] p-10 border text-center" style="border-color: color-mix(in srgb, var(--theme-grad-1) 20%, var(--color-border));">
        <p class="text-sm font-bold theme-text-muted">No SDLC tasks found. Tasks are created automatically by agents during SDLC execution.</p>
      </div>
    {:else}
      <div class="space-y-3">
        {#each tasks as task (task.id)}
          <div class="metric-card-3d rounded-[5px] border overflow-hidden transition-all" style="border-color: color-mix(in srgb, var(--theme-grad-1) 22%, var(--color-border));">
            <div class="w-full p-4 sm:p-5 flex flex-wrap items-start justify-between gap-3 hover-bg-muted transition-colors">
              <button
                type="button"
                class="min-w-0 flex-1 space-y-1.5 text-left cursor-pointer rounded-[4px]"
                onclick={() => toggleExpand(task.id)}
              >
                <div class="flex flex-wrap items-center gap-2">
                  <code class="text-xs font-bold theme-text-muted">{task.id}</code>
                  <span class="px-2 py-0.5 rounded-[3px] text-xs font-bold border {statusClass(task.status)}">{displayStatus(task.status)}</span>
                  <span class="px-2 py-0.5 rounded-[3px] text-xs font-bold border theme-bg-subtle theme-text-secondary theme-border-strong-b">
                    review: {task.review_mode || 'self'}
                  </span>
                    {#if task.client}
                      <span class="px-2 py-0.5 rounded-[3px] text-xs font-bold border badge-status badge-status-info">
                        Client: {clientLabel(task.client)}
                      </span>
                    {/if}
                  {#if task.dor_result && task.dor_result.ready !== undefined}
                    <span class="px-2 py-0.5 rounded-[3px] text-xs font-bold border {task.dor_result.ready ? 'badge-status badge-status-success' : 'badge-status badge-status-danger'}">
                      DoR: {task.dor_result.ready ? 'ready' : 'not ready'}
                    </span>
                  {/if}
                  {#if task.slop_result && task.slop_result.pass !== undefined}
                    <span class="px-2 py-0.5 rounded-[3px] text-xs font-bold border {task.slop_result.pass ? 'badge-status badge-status-success' : 'badge-status badge-status-danger'}">
                      Slop: {task.slop_result.pass ? 'clean' : 'findings'}
                    </span>
                  {/if}
                  {#if (task.slop_cycles ?? 0) > 0}
                    <span class="px-2 py-0.5 rounded-[3px] text-xs font-bold border badge-status badge-status-warning">
                      {task.slop_cycles} cycle{task.slop_cycles === 1 ? '' : 's'}
                    </span>
                  {/if}
                </div>
                <p class="text-sm font-semibold theme-text break-words line-clamp-2">{task.description}</p>
              </button>
              <div class="flex items-center gap-2 shrink-0">
                <span class="text-xs font-semibold theme-text-muted">{task.updated_at || ''}</span>
                {#if task.status === 'pending_plan_approval'}
                  <button
                    type="button"
                    class="btn-3d btn-3d-primary px-3 py-1.5 rounded-[10px] font-bold text-xs cursor-pointer inline-flex items-center gap-1.5"
                    onclick={(e) => openGateReview(task, e)}
                    title="Inspect PLAN.md sections and submit Gate 1 verdict"
                    data-testid="review-gate1-{task.id}"
                  >
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                    Review Plan
                  </button>
                {:else if task.status === 'pending_human_signoff'}
                  <button
                    type="button"
                    class="btn-3d btn-3d-primary px-3 py-1.5 rounded-[10px] font-bold text-xs cursor-pointer inline-flex items-center gap-1.5"
                    onclick={(e) => openGateReview(task, e)}
                    title="Inspect completed work, files, evidence, and risks before Gate 2 sign-off"
                    data-testid="review-gate2-{task.id}"
                  >
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    Review Delivery
                  </button>
                {/if}
                <button
                  type="button"
                  class="p-1.5 rounded-[3px] theme-text-muted hover:text-[var(--theme-danger)] hover:bg-status-danger-soft transition-colors cursor-pointer"
                  onclick={(e) => deleteTask(task.id, e)}
                  title="Delete this task"
                  aria-label="Delete task"
                >
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="p-1.5 rounded-[3px] theme-text-muted hover:theme-text hover-bg-subtle transition-colors cursor-pointer"
                  onclick={() => toggleExpand(task.id)}
                  title={expandedId === task.id ? 'Collapse details' : 'Expand details'}
                  aria-label="Toggle details"
                >
                  <svg class="w-4 h-4 transition-transform {expandedId === task.id ? 'rotate-180' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              </div>
            </div>

            {#if expandedId === task.id}
              <div class="border-t px-4 sm:px-5 py-4 space-y-4 theme-bg-muted" style="border-color: var(--color-border, #e2e8f0);">
                {#if task.project_path}
                  <p class="text-xs font-bold theme-text-muted">Project: <code class="theme-text-secondary">{task.project_path}</code></p>
                {/if}

                <TaskWorkflowDetailsPanel
                  {task}
                  workflow={workflowByTaskId[task.id] || null}
                  loading={workflowLoadingId === task.id}
                  error={workflowErrors[task.id] || null}
                  onRetry={() => fetchTaskWorkflow(task.id)}
                  onInspectWorkflow={() => openGateReview(task)}
                />

                {#if task.dor_result && task.dor_result.missing && task.dor_result.missing.length > 0}
                  <div>
                    <h3 class="text-xs font-black theme-text-secondary uppercase tracking-wide mb-1.5">DoR Missing Criteria</h3>
                    <ul class="list-disc list-inside space-y-0.5 text-sm font-semibold theme-text-secondary">
                      {#each task.dor_result.missing as reason (reason)}
                        <li>{reason}</li>
                      {/each}
                    </ul>
                  </div>
                {/if}

                {#if task.slop_result && Object.keys(task.slop_result).length > 0}
                  <div>
                    <h3 class="text-xs font-black theme-text-secondary uppercase tracking-wide mb-1.5">Zero-AI-Slop Gate</h3>
                    <pre class="text-xs font-semibold theme-text-secondary theme-bg-surface border rounded-[3px] p-3 overflow-x-auto" style="border-color: var(--color-border, #e2e8f0);">{JSON.stringify(task.slop_result, null, 2)}</pre>
                  </div>
                {/if}

                {#if task.evidence && Object.keys(task.evidence).length > 0}
                  <div>
                    <h3 class="text-xs font-black theme-text-secondary uppercase tracking-wide mb-1.5">Evidence</h3>
                    <pre class="text-xs font-semibold theme-text-secondary theme-bg-surface border rounded-[3px] p-3 overflow-x-auto" style="border-color: var(--color-border, #e2e8f0);">{JSON.stringify(task.evidence, null, 2)}</pre>
                  </div>
                {/if}

                {#if task.evidence && task.evidence.reconciliation}
                  <div class="p-3 rounded-[3px] border badge-status badge-status-warning text-xs font-semibold space-y-1">
                    <div class="flex items-center justify-between">
                      <span class="inline-flex items-center gap-1.5 font-bold">
                        <svg class="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                        </svg>
                        <span>Reconciled Stale Task</span>
                      </span>
                      <span class="font-mono text-[11px]">{task.evidence.reconciliation.reconciled_at || ''}</span>
                    </div>
                    <p class="theme-text-secondary">
                      Previous status: <span class="font-bold">{task.evidence.reconciliation.previous_status}</span> • Reason: {task.evidence.reconciliation.reason}
                    </p>
                  </div>
                {/if}

                {#if (!task.dor_result || Object.keys(task.dor_result).length === 0) && (!task.slop_result || Object.keys(task.slop_result).length === 0) && (!task.evidence || Object.keys(task.evidence).length === 0) && !workflowByTaskId[task.id]?.plan && !workflowByTaskId[task.id]?.brief && !(workflowByTaskId[task.id]?.tasks?.length)}
                  <p class="text-xs font-semibold theme-text-muted">No gate results or evidence recorded for this task yet.</p>
                {/if}

                <div class="flex items-center justify-between pt-2 border-t" style="border-color: var(--color-border, #e2e8f0);">
                  {#if task.status === 'pending_plan_approval' || task.status === 'pending_human_signoff'}
                    <button type="button" class="btn-3d btn-3d-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] text-xs font-bold cursor-pointer" onclick={(e) => openGateReview(task, e)}>
                      {task.status === 'pending_human_signoff' ? 'Open Gate 2 Delivery Review' : 'Open Gate 1 Plan Review'}
                    </button>
                  {:else if task.status === 'timed_out' || task.status === 'blocked' || task.status === 'failed'}
                    <button type="button" class="btn-3d inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[3px] text-xs font-bold badge-status badge-status-info cursor-pointer hover:opacity-90" onclick={(e) => restartTask(task.id, e)}>
                      <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                      Restart Task
                    </button>
                  {:else}
                    <div></div>
                  {/if}
                  <button type="button" class="btn-3d inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[3px] text-xs font-bold badge-status badge-status-danger hover:bg-status-danger-soft cursor-pointer" onclick={(e) => deleteTask(task.id, e)}>
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                    Delete Task
                  </button>
                </div>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </section>

  <GateReviewModal
    task={reviewTask}
    open={Boolean(reviewTask)}
    onClose={() => { reviewTask = null; }}
    onCompleted={() => {
      if (expandedId) void fetchTaskWorkflow(expandedId);
      void loadTasks();
    }}
  />
</div>
