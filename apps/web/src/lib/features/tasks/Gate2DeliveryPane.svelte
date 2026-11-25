<script lang="ts">
  import type { TaskRecord } from '#lib/shared/api/contracts.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import MarkdownContent from './MarkdownContent.svelte';
  import type { Gate2ViewModel } from './gateReviewHelpers.ts';

  let {
    task,
    model,
    hasLiveGate = true,
    activeSectionId = ''
  }: {
    task: TaskRecord | null;
    model: Gate2ViewModel;
    hasLiveGate?: boolean;
    activeSectionId?: string;
  } = $props();

  async function copyPath(label: string, pathStr: string) {
    try {
      await navigator.clipboard.writeText(pathStr);
      toast.success(`Copied ${label} to clipboard`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Unable to copy ${label}: ${msg}`);
    }
  }

  function sectionStyle(id: string) {
    const active = activeSectionId === id;
    return `
      background-color: ${active
        ? 'color-mix(in srgb, var(--theme-grad-2) 6%, var(--am-surface))'
        : 'color-mix(in srgb, var(--am-surface) 80%, transparent)'};
      border-color: ${active
        ? 'color-mix(in srgb, var(--theme-grad-2) 48%, var(--am-line-strong))'
        : 'var(--am-line-strong)'};
    `;
  }
</script>

<div class="space-y-4" data-testid="gate2-delivery-pane">
  {#if !hasLiveGate}
    <div role="alert" class="p-3 rounded-[12px] border badge-status badge-status-warning text-xs font-semibold">
      No live workflow gate directory (<code>status.json</code>) is attached to this task row. Showing persisted SQLite task evidence and fallback sign-off controls.
    </div>
  {/if}

  <!-- Section 0: Summary & Confidence -->
  <section id="g2-0-summary" data-gate-section="g2-0-summary" class="scroll-mt-3 rounded-[14px] border p-4 space-y-3" style={sectionStyle('g2-0-summary')}>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-display text-sm sm:text-base font-extrabold tracking-tight" style="color: var(--theme-warning, #f59e0b);">
        Summary &amp; Confidence
      </h3>
      <div class="flex flex-wrap items-center gap-2">
        {#if model.confidence !== null}
          <span
            class="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border {model.confidence >= 98 ? 'badge-status badge-status-success' : 'badge-status badge-status-warning'}"
            data-testid="gate2-confidence-badge"
          >
            Confidence: {model.confidence}%
          </span>
        {:else}
          <span class="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border badge-status badge-status-warning" data-testid="gate2-confidence-badge">
            Confidence: unrecorded
          </span>
        {/if}

        {#if task?.slop_result && task.slop_result.pass !== undefined}
          <span class="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border {task.slop_result.pass ? 'badge-status badge-status-success' : 'badge-status badge-status-danger'}">
            Aislop: {task.slop_result.pass ? 'clean' : 'findings'}{task.slop_result.score !== undefined ? ` (${task.slop_result.score}/100)` : ''}
          </span>
        {/if}
      </div>
    </div>

    <p class="text-xs font-semibold theme-text break-words [overflow-wrap:anywhere]">
      {task?.description || task?.title || task?.id}
    </p>

    {#if model.implemented}
      <div class="p-3 rounded-[10px] border theme-border" style="background-color: var(--am-well-bg);">
        <div class="text-[10px] font-mono font-bold uppercase tracking-wider theme-text-muted mb-1.5">Implemented Summary</div>
        <MarkdownContent content={model.implemented} />
      </div>
    {/if}

    {#if model.reportPath}
      <div class="flex flex-wrap items-center gap-2 text-[11px] font-mono">
        <span class="theme-text-muted font-bold">Report Artifact:</span>
        <button
          type="button"
          onclick={() => copyPath('report path', model.reportPath || '')}
          class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[8px] border theme-border theme-text-secondary hover:theme-text cursor-pointer max-w-full"
          style="background-color: var(--am-well-bg);"
          data-testid="gate2-report-path"
        >
          <span class="truncate">{model.reportPath}</span>
          <svg class="w-3 h-3 shrink-0 opacity-75" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        </button>
      </div>
    {/if}
  </section>

  <!-- Section 1: Completed Agent Work -->
  <section id="g2-1-completed-work" data-gate-section="g2-1-completed-work" class="scroll-mt-3 rounded-[14px] border p-4 space-y-3" style={sectionStyle('g2-1-completed-work')}>
    <div class="flex items-center justify-between gap-2">
      <h3 class="font-display text-sm sm:text-base font-extrabold tracking-tight" style="color: var(--theme-warning, #f59e0b);">
        Completed Agent Work
      </h3>
      <span class="text-[11px] font-mono font-bold theme-text-muted">{model.completedWork.length} item(s)</span>
    </div>

    {#if model.completedWork.length === 0}
      <p class="text-xs font-semibold theme-text-muted" data-testid="gate2-completed-empty">
        No completed agent subtasks recorded in workflow state.
      </p>
    {:else}
      <div class="space-y-2.5" data-testid="gate2-completed-list">
        {#each model.completedWork as item (item.id)}
          <div class="p-3 rounded-[10px] border theme-border space-y-1.5" style="background-color: var(--am-well-bg);">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2 py-0.5 rounded-[6px] font-mono text-[10px] font-bold border badge-status badge-status-info">@{item.agent}</span>
              <span class="font-mono text-[11px] font-bold theme-text">{item.id}</span>
            </div>
            {#if item.task}
              <p class="text-xs font-bold theme-text break-words [overflow-wrap:anywhere]">{item.task}</p>
            {/if}
            {#if item.summary}
              <p class="text-xs theme-text-secondary break-words [overflow-wrap:anywhere]">{item.summary}</p>
            {/if}
            {#if item.files_modified && item.files_modified.length > 0}
              <div class="flex flex-wrap gap-1.5 pt-1">
                {#each item.files_modified as file (file)}
                  <code class="text-[10.5px] font-mono px-1.5 py-0.5 rounded-[6px] border theme-border theme-text-secondary" style="background-color: var(--am-surface);">{file}</code>
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </section>

  <!-- Section 2: Changed Files -->
  <section id="g2-2-changed-files" data-gate-section="g2-2-changed-files" class="scroll-mt-3 rounded-[14px] border p-4 space-y-3" style={sectionStyle('g2-2-changed-files')}>
    <div class="flex items-center justify-between gap-2">
      <h3 class="font-display text-sm sm:text-base font-extrabold tracking-tight" style="color: var(--theme-warning, #f59e0b);">
        Changed Files
      </h3>
      <span class="text-[11px] font-mono font-bold theme-text-muted">{model.modifiedFiles.length} file(s)</span>
    </div>

    {#if model.modifiedFiles.length === 0}
      <p class="text-xs font-semibold theme-text-muted" data-testid="gate2-files-empty">
        No modified files reported by completed executors.
      </p>
    {:else}
      <ul class="space-y-1.5 list-none m-0 p-0" data-testid="gate2-files-list">
        {#each model.modifiedFiles as filePath (filePath)}
          <li class="flex items-center justify-between gap-2 px-3 py-1.5 rounded-[8px] border theme-border" style="background-color: var(--am-well-bg);">
            <code class="text-xs font-mono theme-text break-all">{filePath}</code>
            <button
              type="button"
              onclick={() => copyPath('file path', filePath)}
              class="text-[10px] font-mono font-bold px-2 py-0.5 rounded-[6px] border theme-border theme-text-muted hover:theme-text cursor-pointer shrink-0"
            >
              Copy
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <!-- Section 3: Verification Evidence -->
  <section id="g2-3-verification-evidence" data-gate-section="g2-3-verification-evidence" class="scroll-mt-3 rounded-[14px] border p-4 space-y-3" style={sectionStyle('g2-3-verification-evidence')}>
    <div class="flex items-center justify-between gap-2">
      <h3 class="font-display text-sm sm:text-base font-extrabold tracking-tight" style="color: var(--theme-warning, #f59e0b);">
        Verification Evidence
      </h3>
      <span class="text-[11px] font-mono font-bold theme-text-muted">{model.validationEvidence.length} task check(s)</span>
    </div>

    {#if model.validationEvidence.length === 0}
      <p class="text-xs font-semibold theme-text-muted" data-testid="gate2-evidence-empty">
        No structured validation checks recorded in workflow state.
      </p>
    {:else}
      <div class="space-y-2" data-testid="gate2-evidence-list">
        {#each model.validationEvidence as ev (ev.task_id)}
          <div class="p-3 rounded-[10px] border theme-border space-y-1.5" style="background-color: var(--am-well-bg);">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="font-mono text-xs font-bold theme-text">{ev.task_id}</span>
                <span class="font-mono text-[11px] theme-text-muted">@{ev.agent}</span>
              </div>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border {ev.checks.length > 0 ? 'badge-status badge-status-success' : 'badge-status badge-status-warning'}">
                {ev.checks.length > 0 ? `${ev.checks.length} check(s)` : 'No checks recorded'}
              </span>
            </div>
            {#if ev.checks.length > 0}
              <ul class="space-y-1 list-none m-0 p-0">
                {#each ev.checks as check (check)}
                  <li class="text-xs font-mono theme-text-secondary flex items-start gap-2 break-words [overflow-wrap:anywhere]">
                    <span class="text-status-success font-bold shrink-0">✓</span>
                    <span>{check}</span>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        {/each}
      </div>
    {/if}

    {#if task?.evidence && Object.keys(task.evidence).length > 0}
      <details class="rounded-[10px] border theme-border p-2.5" style="background-color: var(--am-well-bg);">
        <summary class="text-[11px] font-mono font-bold uppercase tracking-wider theme-text-secondary cursor-pointer">
          Recorded SQLite Task Evidence Metadata
        </summary>
        <pre class="mt-2 text-[11px] font-mono theme-text-secondary overflow-x-auto">{JSON.stringify(task.evidence, null, 2)}</pre>
      </details>
    {/if}
  </section>

  <!-- Section 4: Risks & Findings -->
  <section id="g2-4-risks" data-gate-section="g2-4-risks" class="scroll-mt-3 rounded-[14px] border p-4 space-y-3" style={sectionStyle('g2-4-risks')}>
    <div class="flex items-center justify-between gap-2">
      <h3 class="font-display text-sm sm:text-base font-extrabold tracking-tight" style="color: var(--theme-warning, #f59e0b);">
        Risks &amp; Findings
      </h3>
      <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border {model.hasRecordedRisks ? 'badge-status badge-status-danger' : 'badge-status badge-status-info'}">
        {model.hasRecordedRisks ? `${model.risks.length} flagged` : 'None recorded'}
      </span>
    </div>

    {#if model.risks.length === 0}
      <p class="text-xs font-semibold theme-text-muted">No risks recorded in workflow state.</p>
    {:else}
      <ul class="space-y-1.5 list-none m-0 p-0" data-testid="gate2-risks-list">
        {#each model.risks as risk (risk)}
          <li
            class="p-2.5 rounded-[10px] border text-xs font-semibold flex items-start gap-2 {model.hasRecordedRisks ? 'badge-status badge-status-warning' : 'theme-border theme-text-secondary'}"
            style={model.hasRecordedRisks ? '' : 'background-color: var(--am-well-bg);'}
          >
            <span class="shrink-0 font-bold">{model.hasRecordedRisks ? '!' : '•'}</span>
            <span class="break-words [overflow-wrap:anywhere]">{risk}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <!-- Section 5: Report (optional) -->
  {#if model.reportPath || model.reportText}
    <section id="g2-5-report" data-gate-section="g2-5-report" class="scroll-mt-3 rounded-[14px] border p-4 space-y-2.5" style={sectionStyle('g2-5-report')}>
      <h3 class="font-display text-sm sm:text-base font-extrabold tracking-tight" style="color: var(--theme-warning, #f59e0b);">
        Report
      </h3>
      {#if model.reportText && model.reportText !== model.reportPath}
        <MarkdownContent content={model.reportText} />
      {:else if model.reportPath}
        <p class="text-xs font-mono theme-text-secondary break-all">{model.reportPath}</p>
      {/if}
    </section>
  {/if}
</div>
