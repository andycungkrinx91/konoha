<script lang="ts">
  import type { WorkflowTodoItem } from '#lib/shared/api/contracts.ts';
  import { normalizeWorkflowTodos, type WorkflowTodoBadge } from './workflowDetailHelpers.ts';

  let {
    tasks = [],
    compact = false
  }: {
    tasks?: WorkflowTodoItem[] | null;
    compact?: boolean;
  } = $props();

  const progress = $derived(normalizeWorkflowTodos(tasks));

  function badgeClass(badge: WorkflowTodoBadge): string {
    if (badge === 'done') return 'badge-status badge-status-success';
    if (badge === 'in_progress') return 'badge-status badge-status-info';
    if (badge === 'failed') return 'badge-status badge-status-danger';
    return 'badge-status badge-status-warning';
  }
</script>

<section
  class="rounded-[12px] border theme-border theme-bg-surface {compact ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3'}"
  data-testid="workflow-todo-pane"
>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h4 class="font-display text-xs font-extrabold uppercase tracking-wider theme-text">
      Workflow Todo
    </h4>
    {#if progress.total > 0}
      <div class="flex flex-wrap items-center gap-1.5 text-[10.5px] font-mono">
        <span class="px-2 py-0.5 rounded-full font-bold border badge-status badge-status-success" data-testid="workflow-todo-progress-count">
          {progress.done}/{progress.total} Done ({progress.percent}%)
        </span>
        {#if progress.inProgress > 0}
          <span class="px-2 py-0.5 rounded-full font-bold border badge-status badge-status-info">
            {progress.inProgress} In Progress
          </span>
        {/if}
        {#if progress.failed > 0}
          <span class="px-2 py-0.5 rounded-full font-bold border badge-status badge-status-danger">
            {progress.failed} Issue{progress.failed === 1 ? '' : 's'}
          </span>
        {/if}
      </div>
    {/if}
  </div>

  {#if progress.total > 0}
    <div
      class="w-full h-1.5 rounded-full overflow-hidden theme-bg-subtle"
      role="progressbar"
      aria-valuenow={progress.percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Workflow task completion progress"
    >
      <div
        class="h-full transition-all duration-300"
        style="width: {progress.percent}%; background: var(--theme-4gradient, var(--theme-focus, #0284c7));"
      ></div>
    </div>

    <ul class="space-y-2 list-none m-0 p-0">
      {#each progress.items as item (item.id)}
        <li class="p-2.5 rounded-[10px] border theme-border flex flex-wrap items-start justify-between gap-2 text-xs">
          <div class="min-w-0 flex-1 space-y-1">
            <div class="font-semibold theme-text break-words [overflow-wrap:anywhere]">
              {item.title}
            </div>
            <div class="flex flex-wrap items-center gap-1.5 text-[10.5px] font-mono">
              {#if item.agent}
                <span class="px-1.5 py-0.5 rounded-[6px] font-bold border badge-status badge-status-info">
                  @{item.agent}
                </span>
              {/if}
              {#if item.parallelGroup}
                <span class="px-1.5 py-0.5 rounded-[6px] border theme-border theme-text-secondary">
                  group: {item.parallelGroup}
                </span>
              {/if}
            </div>
          </div>

          <span
            class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border shrink-0 {badgeClass(item.badge)}"
            data-testid="workflow-todo-status-{item.badge}"
          >
            {item.statusLabel}
          </span>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-xs theme-text-secondary" data-testid="workflow-todo-empty">
      No sub-tasks queued yet.
    </p>
  {/if}
</section>
