<script lang="ts">
  import { api } from '#lib/shared/api/index.ts';
  import { toast } from '#lib/state/toast.svelte.ts';

  let { configPath = '' }: { configPath?: string } = $props();

  let dorText = $state('');
  let dorResult = $state<{ ready?: boolean; confidence?: string; missing?: string[] } | null>(null);
  let dorChecking = $state(false);

  function confidenceClass(confidence?: string) {
    if (confidence === 'high') return 'bg-emerald-100 text-status-success border-status-success-soft';
    if (confidence === 'medium') return 'bg-amber-100 text-status-warning border-status-warning-soft';
    return 'bg-rose-100 text-status-danger border-status-danger-soft';
  }

  async function checkReadiness() {
    if (!dorText.trim()) {
      toast.warning('Enter a task description to check readiness.');
      return;
    }
    dorChecking = true;
    dorResult = null;
    try {
      dorResult = await api.post('/api/v1/sdlc/check-readiness', {
        task: dorText.trim(),
        project_path: configPath || undefined
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error('Readiness check failed: ' + msg);
    } finally {
      dorChecking = false;
    }
  }
</script>

<section class="metric-card-3d rounded-[5px] p-6 space-y-4 border" style="border-color: color-mix(in srgb, var(--theme-grad-2) 28%, var(--color-border));">
  <h2 class="text-lg font-bold theme-text mb-2">Definition of Ready Check</h2>
  <p class="text-xs font-semibold theme-text-muted mb-4">
    Validate a task description before delegation — substance, placeholders, file references, and domain alignment.
  </p>
  <textarea
    bind:value={dorText}
    rows="3"
    placeholder="Describe the task to check against Definition of Ready gates..."
    class="w-full px-3 py-2 rounded-[3px] border text-xs font-bold theme-text-secondary theme-bg-surface login-field-effect focus:outline-none"
  ></textarea>
  <div class="mt-3">
    <button
      class="btn-3d btn-3d-primary inline-flex items-center gap-2 px-5 py-2.5 rounded-[3px] font-bold text-xs text-white shadow-md cursor-pointer disabled:opacity-50"
      onclick={checkReadiness}
      disabled={dorChecking || !dorText.trim()}
    >
      {#if dorChecking}
        <svg class="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
        </svg>
      {/if}
      Check Readiness
    </button>
  </div>

  {#if dorResult}
    <div class="mt-5 rounded-[3px] border p-4 space-y-3" style="border-color: var(--color-border, #e2e8f0); background-color: var(--color-primary-glow, #faf5ff);">
      <div class="flex flex-wrap items-center gap-2">
        <span class="px-2.5 py-1 rounded-[3px] text-xs font-bold border flex items-center gap-1 {dorResult.ready ? 'badge-status badge-status-success' : 'badge-status badge-status-danger'}">
          {#if dorResult.ready}
            <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
            </svg>
            <span>Ready</span>
          {:else}
            <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
            <span>Not Ready</span>
          {/if}
        </span>
        <span class="px-2.5 py-1 rounded-[3px] text-xs font-bold border {confidenceClass(dorResult.confidence)}">
          Confidence: {dorResult.confidence || 'n/a'}
        </span>
      </div>
      {#if dorResult.missing && dorResult.missing.length > 0}
        <ul class="list-disc list-inside space-y-1 text-sm font-semibold theme-text-secondary">
          {#each dorResult.missing as reason (reason)}
            <li>{reason}</li>
          {/each}
        </ul>
      {:else if dorResult.ready}
        <p class="text-sm font-semibold text-status-success">Task passes all Definition of Ready criteria.</p>
      {/if}
    </div>
  {/if}
</section>
