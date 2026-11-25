<script lang="ts">
  import type { GateKind, VerdictMode } from './gateReviewHelpers.ts';

  let {
    gateKind,
    selectedMode = $bindable<VerdictMode>('approve'),
    refinementText = $bindable(''),
    submitting = false,
    errorMessage = null,
    onSubmit = () => {},
    onCancel = () => {}
  }: {
    gateKind: GateKind;
    selectedMode?: VerdictMode;
    refinementText?: string;
    submitting?: boolean;
    errorMessage?: string | null;
    onSubmit?: () => void;
    onCancel?: () => void;
  } = $props();

  let radioRefs = $state<Partial<Record<VerdictMode, HTMLButtonElement | null>>>({});

  const actionItems = $derived(
    gateKind === 'gate_1'
      ? [
          {
            mode: 'approve' as VerdictMode,
            label: 'Compact and approve',
            subtitle: 'Approve PLAN.md, compact context, and advance to Phase 2 execution'
          },
          {
            mode: 'revise' as VerdictMode,
            label: 'Revise / Refine PLAN',
            subtitle: 'Return plan to Kage with your revision instructions'
          },
          {
            mode: 'reject' as VerdictMode,
            label: 'Reject and Regenerate PLAN',
            subtitle: 'Reject current plan and instruct Kage to regenerate Phase 1 plan'
          }
        ]
      : [
          {
            mode: 'approve' as VerdictMode,
            label: 'Compact and approve (Sign Off)',
            subtitle: 'Accept delivery evidence and mark SDLC task completed'
          },
          {
            mode: 'revise' as VerdictMode,
            label: 'Revise / Request Remediation',
            subtitle: 'Send custom remediation instructions back to Anbu/Jonin'
          },
          {
            mode: 'reject' as VerdictMode,
            label: 'Reject Delivery',
            subtitle: 'Reject delivery sign-off and trigger remediation cycle with findings'
          }
        ]
  );

  function selectMode(mode: VerdictMode, moveFocusToRadio = false) {
    selectedMode = mode;
    if (moveFocusToRadio) {
      queueMicrotask(() => {
        radioRefs[mode]?.focus();
      });
    }
  }

  function handleOptionKeydown(e: KeyboardEvent) {
    const idx = Math.max(
      0,
      actionItems.findIndex((a) => a.mode === selectedMode)
    );
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      selectMode(actionItems[(idx + 1) % actionItems.length].mode, true);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      selectMode(actionItems[(idx - 1 + actionItems.length) % actionItems.length].mode, true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectMode(actionItems[0].mode, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      selectMode(actionItems[actionItems.length - 1].mode, true);
    } else if (e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault();
      selectMode(actionItems[idx].mode, true);
    } else if (e.key === 'Enter' && !submitting) {
      e.preventDefault();
      onSubmit();
    }
  }

  const submitLabel = $derived.by(() => {
    if (submitting) return 'Submitting…';
    if (selectedMode === 'approve') return gateKind === 'gate_1' ? 'Approve & Execute' : 'Approve & Sign Off';
    if (selectedMode === 'revise') return gateKind === 'gate_1' ? 'Submit Plan Revision' : 'Send Remediation Brief';
    return gateKind === 'gate_1' ? 'Reject & Regenerate' : 'Reject Delivery';
  });
</script>

<div
  class="border-t px-4 sm:px-5 py-3.5 space-y-3 shrink-0"
  style="border-color: var(--am-line-strong); background-color: var(--am-surface-2);"
  data-testid="gate-verdict-dock"
>
  <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
    <div class="flex items-center gap-2">
      <span class="font-extrabold" style="color: var(--theme-danger, #ef4444);">
        {gateKind === 'gate_1' ? 'Plan mode - next step' : 'Delivery sign-off - next step'}
      </span>
      <span class="hidden sm:inline theme-text-muted">·</span>
      <span class="hidden sm:inline theme-text-muted">Choose verdict before execution continues</span>
    </div>
    <span class="text-[10.5px] theme-text-muted">↑/↓/←/→ select · Tab notes · Enter confirm · Esc close</span>
  </div>

  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div
    role="radiogroup"
    aria-label="Gate verdict choices"
    onkeydown={handleOptionKeydown}
    class="grid grid-cols-1 md:grid-cols-3 gap-2"
  >
    {#each actionItems as item, idx (item.mode)}
      {@const active = selectedMode === item.mode}
      <button
        bind:this={radioRefs[item.mode]}
        type="button"
        role="radio"
        aria-checked={active}
        tabindex={active ? 0 : -1}
        onclick={() => selectMode(item.mode)}
        disabled={submitting}
        data-testid="gate-action-{item.mode}"
        class="text-left px-3 py-2 rounded-[10px] border transition-all cursor-pointer disabled:opacity-50"
        style="
          background-color: {active
            ? 'color-mix(in srgb, var(--theme-grad-1) 14%, var(--am-surface))'
            : 'var(--am-well-bg)'};
          border-color: {active
            ? 'var(--theme-focus, var(--theme-grad-1))'
            : 'var(--am-line-strong)'};
        "
      >
        <div class="flex items-center gap-1.5 text-xs font-extrabold {active ? 'theme-text' : 'theme-text-secondary'}">
          <span class="font-mono" style="color: {active ? 'var(--theme-focus)' : 'var(--am-ink-3)'};">
            {active ? '>' : `${idx + 1}.`}
          </span>
          <span class="truncate">{item.label}</span>
        </div>
        <p class="text-[10.5px] theme-text-muted mt-0.5 line-clamp-2">{item.subtitle}</p>
      </button>
    {/each}
  </div>

  {#if selectedMode === 'revise' || selectedMode === 'reject'}
    <div class="space-y-1">
      <label for="gate-refinement-input" class="block text-[11px] font-mono font-bold theme-text-secondary">
        {selectedMode === 'revise'
          ? (gateKind === 'gate_1' ? 'Plan Revision Instructions (required)' : 'Remediation Instructions (required)')
          : (gateKind === 'gate_1' ? 'Rejection Reason (optional)' : 'Delivery Rejection Notes (optional)')}
      </label>
      <textarea
        id="gate-refinement-input"
        bind:value={refinementText}
        rows="2"
        disabled={submitting}
        placeholder={gateKind === 'gate_1'
          ? 'Specify concrete plan changes (e.g. "split auth middleware from session store and add CSRF test")…'
          : 'Specify what needs fixing before sign-off (e.g. "add negative test for expired CSRF token")…'}
        class="w-full px-3 py-2 rounded-[12px] border text-xs font-semibold theme-text login-field-effect focus:outline-none resize-y"
        data-testid="gate-refinement-input"
      ></textarea>
    </div>
  {/if}

  {#if errorMessage}
    <div
      role="alert"
      class="p-2.5 rounded-[10px] border badge-status badge-status-danger text-xs font-semibold flex items-center gap-2"
      data-testid="gate-verdict-error"
    >
      <svg class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
      </svg>
      <span>{errorMessage}</span>
    </div>
  {/if}

  <div class="flex flex-wrap items-center justify-end gap-2.5 pt-0.5">
    <button
      type="button"
      onclick={onCancel}
      disabled={submitting}
      class="btn-3d btn-3d-secondary px-4 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
      data-testid="gate-cancel-btn"
    >
      Close
    </button>

    <button
      type="button"
      onclick={onSubmit}
      disabled={submitting}
      class="px-5 py-2 rounded-[12px] text-xs font-extrabold text-white transition-all cursor-pointer disabled:opacity-50 inline-flex items-center gap-2 shadow-md {selectedMode === 'approve' ? 'btn-3d-primary' : ''}"
      style={selectedMode === 'approve'
        ? ''
        : selectedMode === 'revise'
          ? 'background: linear-gradient(135deg, var(--theme-warning, #d97706), color-mix(in srgb, var(--theme-warning, #d97706) 76%, black)); border: 1px solid rgba(255,255,255,0.2);'
          : 'background: linear-gradient(135deg, var(--theme-danger, #dc2626), color-mix(in srgb, var(--theme-danger, #dc2626) 76%, black)); border: 1px solid rgba(255,255,255,0.2);'}
      data-testid="gate-submit-btn"
    >
      {#if submitting}
        <svg class="animate-spin w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
        </svg>
      {/if}
      <span>{submitLabel}</span>
    </button>
  </div>
</div>
