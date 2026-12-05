<script lang="ts">
  import type { WorkflowBrief } from '#lib/shared/api/contracts.ts';
  import { formatPhaseLabel, normalizeWorkflowBrief } from './workflowDetailHelpers.ts';

  let {
    brief = null,
    phase = null,
    compact = false
  }: {
    brief?: WorkflowBrief | null;
    phase?: string | null;
    compact?: boolean;
  } = $props();

  const normalized = $derived(normalizeWorkflowBrief(brief));
</script>

<section
  class="rounded-[12px] border theme-border theme-bg-surface {compact ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3'}"
  data-testid="workflow-brief-pane"
>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h4 class="font-display text-xs font-extrabold uppercase tracking-wider theme-text">
      Workflow Brief
    </h4>
    {#if phase}
      <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border badge-status badge-status-info">
        Phase: {formatPhaseLabel(phase)}
      </span>
    {/if}
  </div>

  {#if !normalized}
    <p class="text-xs theme-text-secondary" data-testid="workflow-brief-empty">
      No structured brief recorded for this task yet.
    </p>
  {:else}
    <div class="space-y-2.5 text-xs">
      <div class="space-y-1">
        <div class="text-[11px] font-bold uppercase tracking-wider theme-text-secondary">Objective</div>
        <p class="theme-text leading-relaxed break-words [overflow-wrap:anywhere]">
          {normalized.objective}
        </p>
      </div>

      {#if normalized.validationCriteria}
        <div class="space-y-1">
          <div class="text-[11px] font-bold uppercase tracking-wider theme-text-secondary">Validation Criteria</div>
          <p class="theme-text-secondary leading-relaxed break-words [overflow-wrap:anywhere]">
            {normalized.validationCriteria}
          </p>
        </div>
      {/if}

      {#if normalized.boundaries.zeroSlop !== null || normalized.boundaries.circuitBreakerActive !== null || normalized.boundaries.tokenBudget !== null || normalized.boundaries.maxRemediations !== null}
        <div class="flex flex-wrap gap-1.5 pt-0.5">
          {#if normalized.boundaries.zeroSlop !== null}
            <span class="px-2 py-0.5 rounded-[6px] text-[10.5px] font-mono font-bold border {normalized.boundaries.zeroSlop ? 'badge-status badge-status-success' : 'theme-bg-subtle theme-border theme-text-secondary'}">
              Zero Slop: {normalized.boundaries.zeroSlop ? 'On' : 'Off'}
            </span>
          {/if}
          {#if normalized.boundaries.circuitBreakerActive !== null}
            <span class="px-2 py-0.5 rounded-[6px] text-[10.5px] font-mono font-bold border {normalized.boundaries.circuitBreakerActive ? 'badge-status badge-status-info' : 'theme-bg-subtle theme-border theme-text-secondary'}">
              Circuit Breaker: {normalized.boundaries.circuitBreakerActive ? 'Active' : 'Idle'}
            </span>
          {/if}
          {#if normalized.boundaries.tokenBudget !== null}
            <span class="px-2 py-0.5 rounded-[6px] text-[10.5px] font-mono font-semibold border theme-border theme-bg-subtle theme-text-secondary">
              Budget: {normalized.boundaries.tokenBudget.toLocaleString()} tok
            </span>
          {/if}
          {#if normalized.boundaries.maxRemediations !== null}
            <span class="px-2 py-0.5 rounded-[6px] text-[10.5px] font-mono font-semibold border theme-border theme-bg-subtle theme-text-secondary">
              Max Remediations: {normalized.boundaries.maxRemediations}
            </span>
          {/if}
        </div>
      {/if}

      {#if normalized.planReference}
        <div class="text-[11px] font-mono theme-text-secondary truncate" title={normalized.planReference}>
          Plan ref: {normalized.planReference}
        </div>
      {/if}
    </div>
  {/if}
</section>
