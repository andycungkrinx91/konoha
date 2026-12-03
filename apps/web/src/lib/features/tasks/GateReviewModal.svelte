<script lang="ts">
  import { api } from '#lib/shared/api/index.ts';
  import type {
    GateEnvelope,
    GateVerdictResponse,
    SdlcTaskDetailResponse,
    TaskRecord,
    TaskWorkflowSnapshot
  } from '#lib/shared/api/contracts.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { useScrollLock } from '#lib/scrollLock.svelte.ts';
  import NinjaLoader from '#lib/shared/ui/NinjaLoader.svelte';
  import BriefPane from './BriefPane.svelte';
  import Gate1PlanPane from './Gate1PlanPane.svelte';
  import Gate2DeliveryPane from './Gate2DeliveryPane.svelte';
  import GateVerdictDock from './GateVerdictDock.svelte';
  import TodoPane from './TodoPane.svelte';
  import {
    buildGateVerdictPayload,
    normalizeGate2ViewModel,
    resolveGateKind,
    type NavigableSection,
    type VerdictMode
  } from './gateReviewHelpers.ts';
  import { formatPhaseLabel, resolvePlanModelWithWorkflow } from './workflowDetailHelpers.ts';

  let {
    task = null,
    open = false,
    onClose = () => {},
    onCompleted = async () => {}
  }: {
    task: TaskRecord | null;
    open: boolean;
    onClose: () => void;
    onCompleted?: () => Promise<void> | void;
  } = $props();

  let dialogEl = $state<HTMLDialogElement | null>(null);
  let scrollPaneEl = $state<HTMLDivElement | null>(null);
  let loading = $state(false);
  let loadError = $state<string | null>(null);
  let detailTask = $state<TaskRecord | null>(null);
  let gate = $state<GateEnvelope | null>(null);
  let workflow = $state<TaskWorkflowSnapshot | null>(null);
  let activeSectionId = $state('');
  let selectedMode = $state<VerdictMode>('approve');
  let refinementText = $state('');
  let submitting = $state(false);
  let submitError = $state<string | null>(null);
  let lastLoadedTaskId = '';

  useScrollLock(() => open);

  const effectiveTask = $derived(detailTask || task);
  const gateKind = $derived(resolveGateKind(effectiveTask, gate));
  const gate1Model = $derived(resolvePlanModelWithWorkflow(effectiveTask, gate, workflow));
  const gate2Model = $derived(normalizeGate2ViewModel(effectiveTask, gate));
  const isWorkflowInspectionOnly = $derived(
    !gate &&
    effectiveTask?.status !== 'pending_plan_approval' &&
    effectiveTask?.status !== 'pending_human_signoff'
  );
  const hasWorkflowSummary = $derived(
    Boolean(workflow?.brief) || Boolean(workflow?.tasks && workflow.tasks.length > 0) || isWorkflowInspectionOnly
  );

  const outlineSections = $derived<NavigableSection[]>(
    gateKind === 'gate_1' || isWorkflowInspectionOnly
      ? gate1Model.sections.map((s) => ({ id: s.id, title: s.title }))
      : gate2Model.sections
  );

  $effect(() => {
    if (open && dialogEl && !dialogEl.open) {
      dialogEl.showModal();
    } else if (!open && dialogEl && dialogEl.open) {
      dialogEl.close();
    }
  });

  $effect(() => {
    if (!open || !task?.id) {
      lastLoadedTaskId = '';
      return;
    }
    if (lastLoadedTaskId !== task.id) {
      lastLoadedTaskId = task.id;
      selectedMode = 'approve';
      refinementText = '';
      submitError = null;
      void fetchGateDetail(task.id);
    }
  });

  $effect(() => {
    if (outlineSections.length > 0 && !outlineSections.some((s) => s.id === activeSectionId)) {
      activeSectionId = outlineSections[0].id;
    }
  });

  async function fetchGateDetail(taskId: string) {
    loading = true;
    loadError = null;
    detailTask = task;
    gate = null;
    workflow = null;
    try {
      const res = (await api.get(`/api/v1/sdlc/tasks/${encodeURIComponent(taskId)}`)) as SdlcTaskDetailResponse;
      detailTask = res?.task || task;
      gate = res?.gate || null;
      workflow = res?.workflow || null;
      submitError = null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      loadError = `Failed to load gate review details: ${msg}`;
      toast.error(loadError);
    } finally {
      loading = false;
    }
  }

  function jumpToSection(sectionId: string) {
    activeSectionId = sectionId;
    if (!scrollPaneEl) return;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(sectionId)
      : sectionId.replace(/[^a-zA-Z0-9_-]/g, '');
    const target = scrollPaneEl.querySelector<HTMLElement>(`#${escaped}`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function handlePaneScroll() {
    if (!scrollPaneEl || outlineSections.length === 0) return;
    const containerTop = scrollPaneEl.getBoundingClientRect().top;
    let currentId = outlineSections[0].id;
    for (const sec of outlineSections) {
      const el = scrollPaneEl.querySelector<HTMLElement>(`[data-gate-section="${sec.id}"]`);
      if (el && el.getBoundingClientRect().top - containerTop <= 72) {
        currentId = sec.id;
      }
    }
    activeSectionId = currentId;
  }

  function handleOutlineKeydown(e: KeyboardEvent) {
    if (outlineSections.length === 0) return;
    const idx = outlineSections.findIndex((s) => s.id === activeSectionId);
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      jumpToSection(outlineSections[(idx + 1) % outlineSections.length].id);
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      jumpToSection(outlineSections[(idx - 1 + outlineSections.length) % outlineSections.length].id);
    }
  }

  async function handleSubmitVerdict() {
    if (submitting || !effectiveTask?.id) return;
    const built = buildGateVerdictPayload(gateKind, selectedMode, refinementText, Boolean(gate));
    if (built.ok === false) {
      submitError = built.error;
      return;
    }

    submitting = true;
    submitError = null;
    try {
      const res = (await api.post(
        `/api/v1/sdlc/tasks/${encodeURIComponent(effectiveTask.id)}/approve`,
        built.body
      )) as GateVerdictResponse;
      if (res && res.ok === false) {
        throw new Error(res.error || 'Gate verdict was rejected');
      }
      const verb = selectedMode === 'approve'
        ? (gateKind === 'gate_1' ? 'Plan approved' : 'Delivery signed off')
        : selectedMode === 'revise'
          ? (gateKind === 'gate_1' ? 'Plan revision requested' : 'Remediation requested')
          : (gateKind === 'gate_1' ? 'Plan rejected for regeneration' : 'Delivery rejected for remediation');
      toast.success(`${verb} for ${effectiveTask.id}`);
      await onCompleted();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      submitError = `Gate verdict failed: ${msg}`;
      toast.error(submitError);
    } finally {
      submitting = false;
    }
  }

  function handleClose() {
    if (submitting) return;
    onClose();
  }

  function handleDialogKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      handleClose();
    }
  }
</script>

{#if open && effectiveTask}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <dialog
    bind:this={dialogEl}
    onclick={(e) => { if (e.target === dialogEl) handleClose(); }}
    onkeydown={handleDialogKeydown}
    oncancel={(e) => { e.preventDefault(); handleClose(); }}
    class="konoha-dialog fixed inset-0 m-auto z-[120] p-0 bg-transparent border-0 max-w-5xl w-[calc(100vw-1rem)] sm:w-[calc(100vw-2rem)] backdrop:bg-black/65 backdrop:backdrop-blur-sm"
    aria-labelledby="gate-review-title"
    data-testid="gate-review-modal"
  >
    <div
      class="glass-overlay konoha-modal-enter relative overflow-hidden rounded-[18px] border shadow-2xl flex flex-col h-[90vh] max-h-[860px]"
    >
      <div class="h-1.5 w-full shrink-0" style="background: var(--theme-4gradient-bar);"></div>

      <!-- Modal Header -->
      <header class="px-4 sm:px-5 py-3 border-b flex items-center justify-between gap-3 shrink-0" style="border-color: var(--am-line-strong);">
        <div class="min-w-0 flex flex-wrap items-center gap-2">
          <span
            class="px-2.5 py-0.5 rounded-full text-[10.5px] font-mono font-extrabold uppercase tracking-wider border badge-status {isWorkflowInspectionOnly ? 'badge-status-info' : 'badge-status-warning'}"
            data-testid="gate-review-badge"
          >
            {isWorkflowInspectionOnly
              ? `Workflow · ${formatPhaseLabel(workflow?.phase || effectiveTask?.status)}`
              : gateKind === 'gate_1'
                ? 'Gate 1 · Plan Review'
                : 'Gate 2 · Delivery Review'}
          </span>
          <h2 id="gate-review-title" class="font-display text-sm sm:text-base font-extrabold theme-text truncate">
            {effectiveTask.id}
          </h2>
          {#if effectiveTask.client}
            <span class="px-2 py-0.5 rounded-[6px] text-[10px] font-mono font-bold border theme-border theme-text-secondary" style="background-color: var(--am-well-bg);">
              {effectiveTask.client}
            </span>
          {/if}
        </div>

        <button
          type="button"
          onclick={handleClose}
          disabled={submitting}
          class="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-[10px] theme-text-muted hover:theme-text cursor-pointer disabled:opacity-50"
          aria-label="Close gate review"
          data-testid="gate-close-btn"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </header>

      <!-- Mobile Horizontal Outline Pills -->
      {#if !loading && !loadError && outlineSections.length > 0}
        <nav
          aria-label="Review sections"
          class="md:hidden flex items-center gap-1.5 px-4 py-2 border-b overflow-x-auto shrink-0"
          style="border-color: var(--am-line-strong); background-color: var(--am-surface-2);"
        >
          {#each outlineSections as sec (sec.id)}
            <button
              type="button"
              onclick={() => jumpToSection(sec.id)}
              class="px-2.5 py-1 rounded-full text-[11px] font-mono font-bold shrink-0 border cursor-pointer transition-colors"
              style="
                background-color: {activeSectionId === sec.id ? 'color-mix(in srgb, var(--theme-grad-1) 16%, var(--am-surface))' : 'var(--am-well-bg)'};
                border-color: {activeSectionId === sec.id ? 'var(--theme-focus)' : 'var(--am-line-strong)'};
                color: {activeSectionId === sec.id ? 'var(--am-ink)' : 'var(--am-ink-2)'};
              "
            >
              {sec.title}
            </button>
          {/each}
        </nav>
      {/if}

      <!-- OMP Split-Pane Review Body -->
      <div class="flex-1 min-h-0 flex overflow-hidden">
        {#if loading}
          <div class="flex-1 flex items-center justify-center p-6" data-testid="gate-review-loading">
            <NinjaLoader message="Loading authoritative gate review payload…" />
          </div>
        {:else if loadError}
          <div class="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3" data-testid="gate-review-error">
            <div role="alert" class="max-w-lg p-4 rounded-[14px] border badge-status badge-status-danger text-xs font-semibold space-y-2">
              <p>{loadError}</p>
            </div>
            <button
              type="button"
              onclick={() => { if (task?.id) void fetchGateDetail(task.id); }}
              class="btn-3d btn-3d-primary px-4 py-2 text-xs font-bold cursor-pointer"
              data-testid="gate-retry-btn"
            >
              Retry Load
            </button>
          </div>
        {:else}
          <!-- Left Outline Rail (OMP Plan Review style) -->
          <aside
            class="hidden md:flex md:flex-col w-60 lg:w-64 shrink-0 border-r overflow-y-auto py-3 px-2.5 select-none"
            style="border-color: var(--am-line-strong); background-color: var(--am-surface-2);"
            aria-label={gateKind === 'gate_1' ? 'Plan Review sections' : 'Delivery Review sections'}
            data-testid="gate-outline-rail"
          >
            <div class="px-2.5 pb-2 mb-1.5 border-b text-xs font-mono font-extrabold tracking-tight" style="border-color: var(--am-line); color: var(--theme-focus);">
              {gateKind === 'gate_1' ? 'Plan Review' : 'Delivery Review'}
            </div>

            <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
            <nav class="space-y-0.5" onkeydown={handleOutlineKeydown}>
              {#each outlineSections as sec (sec.id)}
                {@const active = activeSectionId === sec.id}
                <button
                  type="button"
                  onclick={() => jumpToSection(sec.id)}
                  data-testid="gate-outline-{sec.id}"
                  aria-current={active ? 'location' : undefined}
                  class="w-full text-left px-2.5 py-2 rounded-[8px] text-xs font-semibold flex items-center justify-between gap-2 border-l-2 transition-all cursor-pointer"
                  style="
                    border-left-color: {active ? 'var(--theme-warning, #f59e0b)' : 'transparent'};
                    background-color: {active ? 'color-mix(in srgb, var(--theme-warning, #f59e0b) 10%, transparent)' : 'transparent'};
                    color: {active ? 'var(--theme-warning, #f59e0b)' : 'var(--theme-focus, var(--am-ink-2))'};
                  "
                >
                  <span class="truncate">{sec.title}</span>
                  {#if sec.count !== undefined}
                    <span class="font-mono text-[10px] px-1.5 py-0.2 rounded-full border theme-border theme-text-muted shrink-0">
                      {sec.count}
                    </span>
                  {/if}
                </button>
              {/each}
            </nav>

            {#if effectiveTask.project_path}
              <div class="mt-auto pt-3 px-2 border-t text-[10.5px] font-mono theme-text-muted space-y-1" style="border-color: var(--am-line);">
                <div class="uppercase font-bold opacity-80">Task Directory</div>
                <div class="break-all theme-text-secondary">{effectiveTask.project_path}</div>
              </div>
            {/if}
          </aside>

          <!-- Right Scrollable Document Pane -->
          <div
            bind:this={scrollPaneEl}
            onscroll={handlePaneScroll}
            class="flex-1 min-w-0 overflow-y-auto p-4 sm:p-5 space-y-4"
            data-testid="gate-content-pane"
          >
            {#if hasWorkflowSummary}
              <div class="grid grid-cols-1 lg:grid-cols-2 gap-3.5" data-testid="gate-workflow-summary-grid">
                <BriefPane brief={workflow?.brief || null} phase={workflow?.phase || effectiveTask?.status || null} compact={true} />
                <TodoPane tasks={workflow?.tasks || []} compact={true} />
              </div>
            {/if}

            {#if gateKind === 'gate_1' || isWorkflowInspectionOnly}
              <Gate1PlanPane task={effectiveTask} model={gate1Model} {activeSectionId} onSelectSection={jumpToSection} />
            {:else}
              <Gate2DeliveryPane task={effectiveTask} model={gate2Model} hasLiveGate={Boolean(gate)} {activeSectionId} />
              {#if !gate1Model.isPlanMissing}
                <details class="rounded-[12px] border theme-border p-3.5 theme-bg-surface" data-testid="post-gate1-plan-details">
                  <summary class="text-xs font-extrabold uppercase tracking-wider theme-text cursor-pointer select-none">
                    Recorded Plan ({gate1Model.sections.length} section{gate1Model.sections.length === 1 ? '' : 's'})
                  </summary>
                  <div class="mt-3 pt-3 border-t theme-border">
                    <Gate1PlanPane task={effectiveTask} model={gate1Model} {activeSectionId} onSelectSection={jumpToSection} />
                  </div>
                </details>
              {/if}
            {/if}
          </div>
        {/if}
      </div>

      <!-- Bottom OMP Action Dock or Read-Only Footer -->
      {#if !loading && !loadError}
        {#if !isWorkflowInspectionOnly}
          <GateVerdictDock
            {gateKind}
            bind:selectedMode
            bind:refinementText
            {submitting}
            errorMessage={submitError}
            onSubmit={handleSubmitVerdict}
            onCancel={handleClose}
          />
        {:else}
          <footer
            class="px-4 sm:px-5 py-3 border-t flex items-center justify-between gap-3 shrink-0"
            style="border-color: var(--am-line-strong); background-color: var(--am-surface-2);"
            data-testid="workflow-readonly-footer"
          >
            <span class="text-xs font-semibold theme-text-secondary">
              Plan &amp; workflow read-only inspection (Phase: {formatPhaseLabel(workflow?.phase || effectiveTask?.status)})
            </span>
            <button
              type="button"
              onclick={handleClose}
              class="btn-3d btn-3d-secondary px-4 py-2 rounded-[10px] text-xs font-bold cursor-pointer"
            >
              Close
            </button>
          </footer>
        {/if}
      {/if}
    </div>
  </dialog>
{/if}
