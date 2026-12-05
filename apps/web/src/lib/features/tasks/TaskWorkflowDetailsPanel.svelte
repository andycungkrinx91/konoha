<script lang="ts">
  import type { TaskRecord, TaskWorkflowSnapshot } from '#lib/shared/api/contracts.ts';
  import BriefPane from './BriefPane.svelte';
  import TodoPane from './TodoPane.svelte';
  import MarkdownContent from './MarkdownContent.svelte';
  import { parsePlanSections } from './gateReviewHelpers.ts';

  let {
    task,
    workflow = null,
    loading = false,
    error = null,
    onRetry = () => {},
    onInspectWorkflow = () => {}
  }: {
    task: TaskRecord;
    workflow?: TaskWorkflowSnapshot | null;
    loading?: boolean;
    error?: string | null;
    onRetry?: () => void;
    onInspectWorkflow?: () => void;
  } = $props();

  const planText = $derived(typeof workflow?.plan === 'string' && workflow.plan.trim() ? workflow.plan.trim() : '');
  const planSections = $derived(planText ? parsePlanSections(planText) : []);
  const previewMarkdown = $derived.by(() => {
    if (!planText) return '';
    if (planSections.length > 0) {
      return planSections
        .slice(0, 2)
        .map((s) => `### ${s.title}\n${s.content}`)
        .join('\n\n')
        .slice(0, 700);
    }
    return planText.slice(0, 700);
  });
</script>

<div class="space-y-3" data-testid="task-workflow-inline-panel">
  {#if loading}
    <div class="p-3 rounded-[10px] border theme-border theme-bg-surface text-xs theme-text-secondary flex items-center gap-2" role="status">
      <div class="w-3.5 h-3.5 border-2 border-t-transparent rounded-full animate-spin" style="border-color: var(--theme-focus); border-top-color: transparent;"></div>
      <span>Loading workflow plan, brief, and todo progress...</span>
    </div>
  {:else if error}
    <div role="alert" class="p-3 rounded-[10px] border badge-status badge-status-danger text-xs font-semibold flex flex-wrap items-center justify-between gap-2">
      <span>Could not load workflow details: {error}</span>
      <button type="button" onclick={onRetry} class="underline font-bold cursor-pointer shrink-0">
        Retry
      </button>
    </div>
  {:else}
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
      <BriefPane brief={workflow?.brief || null} phase={workflow?.phase || task.status || null} compact={true} />
      <TodoPane tasks={workflow?.tasks || []} compact={true} />
    </div>

    <section class="rounded-[12px] border theme-border theme-bg-surface p-3.5 space-y-2.5" data-testid="workflow-plan-preview">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0">
          <h4 class="font-display text-xs font-extrabold uppercase tracking-wider theme-text">
            Recorded Plan {workflow?.plan_path ? '(Preserved)' : ''}
          </h4>
          {#if workflow?.plan_path}
            <p class="text-[11px] font-mono theme-text-secondary truncate" title={workflow.plan_path}>
              {workflow.plan_path}
            </p>
          {/if}
        </div>
        <button
          type="button"
          onclick={onInspectWorkflow}
          data-testid="inspect-workflow-btn"
          class="btn-3d btn-3d-secondary min-h-[36px] px-3 py-1.5 rounded-[8px] text-xs font-bold cursor-pointer"
        >
          Open Plan &amp; Workflow
        </button>
      </div>

      {#if previewMarkdown}
        <div class="max-h-52 overflow-y-auto pr-1">
          <MarkdownContent content={previewMarkdown} />
        </div>
      {:else}
        <p class="text-xs theme-text-secondary">
          Plan markdown has not been generated for this task yet.
        </p>
      {/if}
    </section>
  {/if}
</div>
