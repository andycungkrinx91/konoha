<script lang="ts">
  import { fly, fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import { getErrorMessage } from '#lib/api.ts';
  import { vaultApi, type VaultPendingHitl, type VaultHitlResolvedEvent } from '#lib/shared/api/vault.ts';
  import { authState } from '#lib/state/authState.svelte.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { formatCountdownSeconds } from './vaultHelpers.ts';

  let pending = $state<VaultPendingHitl[]>([]);
  let busyIds = $state<Record<string, boolean>>({});
  let nowMs = $state(Date.now());

  async function hydratePending() {
    if (!authState.isAuthenticated) return;
    try {
      const res = await vaultApi.listPendingHitl();
      pending = Array.isArray(res?.pending) ? res.pending : [];
    } catch {
      // Vault HITL polling is best-effort on initial mount if backend is starting.
    }
  }

  function upsertPending(item: VaultPendingHitl) {
    if (!item || !item.id) return;
    const filtered = pending.filter((entry) => entry.id !== item.id);
    pending = [item, ...filtered];
  }

  function removePending(id: string) {
    if (!id) return;
    pending = pending.filter((entry) => entry.id !== id);
  }

  async function submitDecision(item: VaultPendingHitl, decision: 'approved' | 'rejected') {
    if (busyIds[item.id]) return;
    busyIds = { ...busyIds, [item.id]: true };
    try {
      await vaultApi.decideHitl(item.id, decision);
      removePending(item.id);
      toast.success(
        decision === 'approved'
          ? `Approved vault execution for "${item.credentialName}" (${item.tool}).`
          : `Denied vault execution for "${item.credentialName}" (${item.tool}).`
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('konoha:vault-hitl-resolved', { detail: { id: item.id, decision } }));
      }
    } catch (err: unknown) {
      toast.error(`Failed to submit vault decision: ${getErrorMessage(err)}`);
    } finally {
      const next = { ...busyIds };
      delete next[item.id];
      busyIds = next;
    }
  }

  $effect(() => {
    if (typeof window === 'undefined' || !authState.isAuthenticated) {
      pending = [];
      return;
    }
    hydratePending();

    const onPending = (event: Event) => {
      const detail = (event as CustomEvent<VaultPendingHitl>).detail;
      if (detail) upsertPending(detail);
    };
    const onResolved = (event: Event) => {
      const detail = (event as CustomEvent<VaultHitlResolvedEvent>).detail;
      if (detail?.id) removePending(detail.id);
    };

    window.addEventListener('konoha:vault-hitl-pending', onPending);
    window.addEventListener('konoha:vault-hitl-resolved', onResolved);
    return () => {
      window.removeEventListener('konoha:vault-hitl-pending', onPending);
      window.removeEventListener('konoha:vault-hitl-resolved', onResolved);
    };
  });

  $effect(() => {
    if (pending.length === 0) return;
    nowMs = Date.now();
    const timer = setInterval(() => {
      nowMs = Date.now();
    }, 1000);
    return () => clearInterval(timer);
  });
</script>

{#if pending.length > 0}
  <aside
    aria-label="Pending Vault Approvals"
    data-testid="vault-hitl-toast-host"
    class="fixed bottom-20 right-4 sm:bottom-6 sm:right-6 flex flex-col gap-3 pointer-events-none max-w-[calc(100vw-2rem)] sm:max-w-md w-full"
    style="z-index: 9998;"
  >
    {#each pending as item (item.id)}
      <div
        animate:flip={{ duration: 180 }}
        in:fly={{ y: 16, duration: 180 }}
        out:fade={{ duration: 150 }}
        role="alertdialog"
        aria-live="assertive"
        aria-label="Vault execution approval required for {item.credentialName}"
        data-testid="vault-hitl-toast-item"
        class="pointer-events-auto relative overflow-hidden rounded-[14px] border"
        style="
          background: linear-gradient(155deg, color-mix(in srgb, var(--theme-grad-1) 12%, var(--am-surface-top)) 0%, var(--am-surface) 50%, var(--am-surface-bottom) 100%);
          border-color: color-mix(in srgb, var(--theme-warning, #f59e0b) 55%, var(--am-line-strong));
          box-shadow: var(--am-raise-hover);
          color: var(--am-ink);
        "
      >
        <div class="h-1 w-full" style="background: var(--theme-4gradient-bar);"></div>
        <div class="p-4 space-y-3">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase badge-status badge-status-warning">
                  Vault HITL Approval
                </span>
                <span class="text-[11px] font-mono font-bold" style="color: var(--am-ink-2);">
                  {formatCountdownSeconds(item.expiresAt, nowMs)}
                </span>
              </div>
              <p class="mt-1.5 text-sm font-extrabold truncate" style="color: var(--am-ink);">
                {item.credentialName}
                <span class="text-xs font-mono font-semibold ml-1" style="color: var(--am-ink-2);">
                  via {item.tool}
                </span>
              </p>
              {#if item.targetHost}
                <p class="text-[11px] font-mono truncate mt-0.5" style="color: var(--am-ink-2);">
                  Target: {item.targetHost}
                </p>
              {/if}
            </div>
          </div>

          {#if item.commandSummary}
            <pre
              class="text-[11px] font-mono px-2.5 py-2 rounded-lg overflow-x-auto max-h-20 border"
              style="background: var(--am-well-bg); border-color: var(--am-line); color: var(--am-ink-2);"
            >{item.commandSummary}</pre>
          {/if}

          <div class="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={Boolean(busyIds[item.id])}
              onclick={() => submitDecision(item, 'rejected')}
              data-testid="vault-hitl-deny-{item.id}"
              class="btn-3d btn-3d-secondary px-3.5 py-1.5 rounded-xl text-xs font-bold text-status-danger cursor-pointer disabled:opacity-50"
            >
              Deny
            </button>
            <button
              type="button"
              disabled={Boolean(busyIds[item.id])}
              onclick={() => submitDecision(item, 'approved')}
              data-testid="vault-hitl-approve-{item.id}"
              class="btn-3d btn-3d-primary px-4 py-1.5 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50"
            >
              {busyIds[item.id] ? 'Sending…' : 'Approve'}
            </button>
          </div>
        </div>
      </div>
    {/each}
  </aside>
{/if}
