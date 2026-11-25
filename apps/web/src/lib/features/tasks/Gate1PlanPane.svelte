<script lang="ts">
  import type { TaskRecord } from '#lib/shared/api/contracts.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import MarkdownContent from './MarkdownContent.svelte';
  import type { Gate1ViewModel } from './gateReviewHelpers.ts';

  let {
    task,
    model,
    activeSectionId = '',
    onSelectSection = (_id: string) => {}
  }: {
    task: TaskRecord | null;
    model: Gate1ViewModel;
    activeSectionId?: string;
    onSelectSection?: (id: string) => void;
  } = $props();

  let viewMode = $state<'formatted' | 'raw'>('formatted');

  async function copyPlanPath() {
    if (!model.planPath) return;
    try {
      await navigator.clipboard.writeText(model.planPath);
      toast.success('Copied plan path to clipboard');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Unable to copy plan path: ${msg}`);
    }
  }
</script>

<div class="space-y-4" data-testid="gate1-plan-pane">
  <!-- OMP-style underlined plan header + source controls -->
  <div class="flex flex-wrap items-start justify-between gap-3 pb-3 border-b" style="border-color: var(--am-line-strong);">
    <div class="min-w-0 flex-1 space-y-1.5">
      <h3
        class="font-display text-base sm:text-lg font-extrabold tracking-tight underline decoration-2 underline-offset-4 break-words [overflow-wrap:anywhere]"
        style="color: var(--theme-grad-3, var(--theme-focus)); text-decoration-color: color-mix(in srgb, var(--theme-grad-3, var(--theme-focus)) 65%, transparent);"
        data-testid="gate1-plan-title"
      >
        Plan: {task?.description || task?.title || task?.id || 'Execution Plan'}
      </h3>

      <div class="flex flex-wrap items-center gap-2 text-[11px] font-mono">
        <span
          class="px-2 py-0.5 rounded-full font-bold border {model.planSource === 'not_recorded' ? 'badge-status badge-status-danger' : model.planSource === 'recorded_tasks' ? 'badge-status badge-status-warning' : 'badge-status badge-status-info'}"
          data-testid="gate1-plan-source"
        >
          source: {model.planSource}
        </span>

        {#if model.planPath}
          <button
            type="button"
            onclick={copyPlanPath}
            class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[8px] border theme-border theme-text-secondary hover:theme-text cursor-pointer max-w-full"
            style="background-color: var(--am-well-bg);"
            title="Copy PLAN.md file path"
            data-testid="gate1-plan-path"
          >
            <span class="truncate">{model.planPath}</span>
            <svg class="w-3 h-3 shrink-0 opacity-75" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
          </button>
        {:else}
          <span
            class="px-2 py-0.5 rounded-full font-bold border badge-status badge-status-warning"
            data-testid="gate1-plan-path-missing"
          >
            plan_path: null
          </span>
        {/if}
      </div>
    </div>

    <div class="am-well-pill inline-flex items-center p-0.5 shrink-0" role="group" aria-label="Plan view mode">
      <button
        type="button"
        onclick={() => { viewMode = 'formatted'; }}
        class="btn-pill {viewMode === 'formatted' ? 'btn-pill-active' : ''}"
        data-testid="gate1-view-formatted"
      >
        Formatted
      </button>
      <button
        type="button"
        onclick={() => { viewMode = 'raw'; }}
        class="btn-pill {viewMode === 'raw' ? 'btn-pill-active' : ''}"
        data-testid="gate1-view-raw"
      >
        Raw PLAN.md
      </button>
    </div>
  </div>

  {#if model.sourceNotice}
    <div
      role="alert"
      class="p-3 rounded-[12px] border text-xs font-semibold flex items-start gap-2.5 {model.isPlanMissing ? 'badge-status badge-status-danger' : 'badge-status badge-status-warning'}"
      data-testid="gate1-source-notice"
    >
      <svg class="w-4 h-4 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
      </svg>
      <span class="break-words [overflow-wrap:anywhere]">{model.sourceNotice}</span>
    </div>
  {/if}

  {#if viewMode === 'raw'}
    <pre
      class="p-4 rounded-[14px] border theme-border font-mono text-xs leading-relaxed overflow-x-auto whitespace-pre-wrap break-words"
      style="background-color: var(--am-well-bg); color: var(--am-ink);"
      data-testid="gate1-raw-plan"
    >{model.plan || 'No plan content recorded.'}</pre>
  {:else}
    <div class="space-y-5">
      {#each model.sections as sec (sec.id)}
        <section
          id={sec.id}
          data-gate-section={sec.id}
          class="scroll-mt-3 rounded-[14px] border p-4 transition-colors duration-150"
          style="
            background-color: {activeSectionId === sec.id
              ? 'color-mix(in srgb, var(--theme-grad-2) 6%, var(--am-surface))'
              : 'color-mix(in srgb, var(--am-surface) 80%, transparent)'};
            border-color: {activeSectionId === sec.id
              ? 'color-mix(in srgb, var(--theme-grad-2) 48%, var(--am-line-strong))'
              : 'var(--am-line-strong)'};
          "
        >
          <div class="flex items-center justify-between gap-2 mb-2.5">
            <button
              type="button"
              onclick={() => onSelectSection(sec.id)}
              class="text-left font-display text-sm sm:text-base font-extrabold tracking-tight cursor-pointer hover:underline"
              style="color: var(--theme-warning, #f59e0b);"
            >
              {sec.title}
            </button>
          </div>

          {#if sec.content}
            <MarkdownContent content={sec.content} />
          {:else}
            <p class="text-xs italic theme-text-muted">No details recorded in this section.</p>
          {/if}
        </section>
      {/each}
    </div>
  {/if}

  {#if model.tasks.length > 0}
    <div class="rounded-[14px] border p-4 space-y-2.5" style="border-color: var(--am-line-strong); background-color: var(--am-well-bg);" data-testid="gate1-planned-tasks">
      <h4 class="text-xs font-mono font-bold uppercase tracking-wider theme-text-secondary">
        Parsed Execution Subtasks ({model.tasks.length})
      </h4>
      <ul class="space-y-1.5 text-xs">
        {#each model.tasks as item (item.id)}
          <li class="flex flex-wrap items-center gap-2 theme-text-secondary">
            <span class="px-1.5 py-0.5 rounded-[6px] font-mono text-[10px] font-bold border badge-status badge-status-info">@{item.agent}</span>
            <span class="font-mono text-[10px] theme-text-muted">{item.id}</span>
            <span class="flex-1 min-w-0 break-words [overflow-wrap:anywhere]">{item.task}</span>
            <span class="px-1.5 py-0.5 rounded-[6px] font-mono text-[10px] border theme-border">{item.status}</span>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</div>
