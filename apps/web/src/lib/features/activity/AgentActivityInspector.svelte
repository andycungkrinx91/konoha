<script lang="ts">
  import { fly } from 'svelte/transition';
  import { getNinjaBySlug } from '#lib/shared/ui/ninjaRoster.ts';
  import AnimatedNinjaSprite from '#lib/shared/ui/AnimatedNinjaSprite.svelte';
  import ThrelteNinja2DStage from '#lib/shared/ui/ThrelteNinja2DStage.svelte';
  import { isNodeWorking, resolveNodeDisplayStatus, classifyToolWeapon } from './spiderLayout.ts';

  let {
    selectedNode = null,
    recentCalls = [],
    tasks = [],
    lastUpdated = null,
    reducedMotion = false,
    formatRelativeTime = (ts: any) => ts || 'Standby'
  } = $props();

  const selectedNinja = $derived(
    selectedNode?.type === 'agent' ? (selectedNode.ninja || getNinjaBySlug(selectedNode.key)) : null
  );
  const selectedWorking = $derived(isNodeWorking(selectedNode));
  const selectedDisplayStatus = $derived(resolveNodeDisplayStatus(selectedNode));
  const selectedWeapon = $derived(
    selectedNode?.type === 'tool' ? (selectedNode.weapon || classifyToolWeapon(selectedNode.key || selectedNode.label)) : null
  );

  function formatDuration(ms: any) {
    const val = Number(ms || 0);
    if (!val || val <= 0) return '< 1s';
    if (val < 1000) return `${val}ms`;
    const sec = Math.round(val / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    return `${min}m ${sec % 60}s`;
  }

  const correlatedTask = $derived.by(() => {
    if (!selectedNode) return null;
    if (selectedNode.task_id && tasks.length > 0) {
      const found = tasks.find((t: any) => String(t.id) === String(selectedNode.task_id));
      if (found) return found;
    }
    if (selectedNode.type === 'agent' && tasks.length > 0) {
      return tasks.find((t: any) => t.agent === selectedNode.key) || null;
    }
    return null;
  });
</script>

<div class="xl:col-span-4 flex flex-col gap-6">
  {#if selectedNode}
    <div
      class="glass-card-3d p-6 rounded-[5px] border space-y-4"
      style="border-color: var(--color-border);"
      data-testid="activity-node-inspector"
      in:fly={{ y: 10, duration: reducedMotion ? 0 : 220 }}
    >
      <div class="flex items-start justify-between gap-3 border-b pb-3" style="border-color: var(--color-border);">
        <div class="flex items-center gap-3 min-w-0">
          {#if selectedNinja}
            <div
              class="relative w-14 h-14 rounded-[12px] border flex items-end justify-center overflow-hidden shrink-0 theme-bg-surface"
              style="border-color: {selectedWorking ? 'var(--theme-success)' : 'var(--color-border)'};"
              data-testid="inspector-ninja-portrait"
            >
              {#if selectedWorking}
                <img
                  src={selectedNinja.vfxSrc}
                  alt=""
                  aria-hidden="true"
                  class="absolute inset-0 w-full h-full object-contain opacity-65 pointer-events-none"
                />
              {/if}
              <AnimatedNinjaSprite
                src={selectedWorking ? selectedNinja.workSrc : selectedNinja.frontSrc}
                alt="{selectedNinja.name} 2D character"
                working={selectedWorking}
                phaseIndex={2}
                wrapperClass="relative z-10"
                imgClass="h-13 w-auto object-contain drop-shadow-[0_4px_6px_rgba(0,0,0,0.35)]"
              />
            </div>
          {/if}
          <div class="min-w-0">
            <span class="text-[10px] font-mono font-bold uppercase px-2 py-0.5 rounded-[4px] border" style="border-color: var(--color-primary); color: var(--color-primary); background: var(--color-primary-glow);">
              {selectedNode.type === 'tool' && selectedWeapon ? `weapon · ${selectedWeapon.type}` : selectedNode.type}
            </span>
            <h3 class="text-lg font-black mt-1.5 truncate" style="color: var(--color-text);" data-testid="inspector-node-label">
              {selectedNode.label}
            </h3>
            <p class="text-xs font-medium truncate" style="color: var(--color-text-muted);">
              {selectedNode.station || selectedNode.role || selectedNode.category || 'Village Station'}
            </p>
          </div>
        </div>
        <span
          class="px-2.5 py-1 rounded-[4px] text-[10px] font-mono font-bold uppercase border shrink-0"
          style="border-color: {selectedWorking ? 'var(--theme-success)' : 'var(--color-border)'}; color: {selectedWorking ? 'var(--theme-success)' : 'var(--color-text-muted)'};"
          data-testid="inspector-node-status"
        >
          {selectedDisplayStatus}
        </span>
      </div>

      {#if selectedNinja}
        <ThrelteNinja2DStage
          ninja={selectedNinja}
          mode={selectedWorking ? 'combat' : 'idle'}
          height="196px"
          showControls={true}
        />
      {/if}

      <div class="grid grid-cols-2 gap-2.5 text-xs">
        <div class="p-2.5 rounded-[4px] border theme-bg-surface" style="border-color: var(--color-border);">
          <p class="text-[10px] uppercase font-bold" style="color: var(--color-text-muted);">Invocations</p>
          <p class="text-base font-black font-mono mt-0.5" style="color: var(--color-text);">
            {(selectedNode.call_count || 0).toLocaleString()}
          </p>
        </div>
        <div class="p-2.5 rounded-[4px] border theme-bg-surface" style="border-color: var(--color-border);">
          <p class="text-[10px] uppercase font-bold" style="color: var(--color-text-muted);">Tokens Saved</p>
          <p class="text-base font-black font-mono mt-0.5" style="color: var(--theme-grad-1);">
            {(selectedNode.tokens_saved || 0).toLocaleString()}
          </p>
        </div>
        <div class="p-2.5 rounded-[4px] border theme-bg-surface" style="border-color: var(--color-border);">
          <p class="text-[10px] uppercase font-bold" style="color: var(--color-text-muted);">Last Activity</p>
          <p class="text-xs font-bold font-mono mt-1" style="color: var(--color-text);">
            {formatRelativeTime(selectedNode.last_active_at)}
          </p>
        </div>
        <div class="p-2.5 rounded-[4px] border theme-bg-surface" style="border-color: var(--color-border);">
          <p class="text-[10px] uppercase font-bold" style="color: var(--color-text-muted);">Duration / Latency</p>
          <p class="text-xs font-bold font-mono mt-1 truncate" style="color: var(--color-text);">
            {formatDuration(selectedNode.duration_ms || correlatedTask?.duration_ms)}
          </p>
        </div>
      </div>

      <div class="p-3 rounded-[4px] border space-y-1.5 text-[11px] font-mono theme-bg-surface" style="border-color: var(--color-border);" data-testid="inspector-execution-metadata">
        {#if selectedNinja}
          <div class="flex items-center justify-between gap-2">
            <span style="color: var(--color-text-muted);">Weapon Loadout:</span>
            <span class="font-bold truncate" style="color: var(--color-text);">{selectedNinja.weaponName}</span>
          </div>
        {/if}
        {#if selectedWorking || selectedNode.live_source || Number(selectedNode.in_flight || 0) > 0}
          <div class="flex items-center justify-between gap-2" data-testid="inspector-live-telemetry">
            <span style="color: var(--color-text-muted);">Active Channel:</span>
            <span class="font-bold truncate" style="color: var(--theme-success);">
              {selectedNode.live_source || 'live_burst'} · {Number(selectedNode.in_flight || 0)} in-flight
            </span>
          </div>
        {/if}
        <div class="flex items-center justify-between gap-2">
          <span style="color: var(--color-text-muted);">Agent / Client:</span>
          <span class="font-bold" style="color: var(--color-text);">
            {selectedNode.type === 'agent' ? selectedNode.label : `@${correlatedTask?.agent || 'sannin'}`} · {selectedNode.client || correlatedTask?.client || 'antigravity'}
          </span>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span style="color: var(--color-text-muted);">Task ID / Tool:</span>
          <span class="font-bold" style="color: var(--color-text);">
            #{selectedNode.task_id || correlatedTask?.id || 'standby'} · {selectedNode.type === 'tool' ? selectedNode.key : (selectedNode.tool || correlatedTask?.tool || 'sannin')}
          </span>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span style="color: var(--color-text-muted);">Workflow / Phase:</span>
          <span class="font-bold" style="color: var(--color-primary);">
            {selectedNode.workflow || correlatedTask?.workflow || selectedNode.phase || 'sdlc-langgraph'}
          </span>
        </div>
        <div class="pt-1 border-t" style="border-color: var(--color-border);">
          <span class="block text-[10px] uppercase font-bold" style="color: var(--color-text-muted);">Execution Evidence:</span>
          <p class="text-[11px] mt-0.5 break-words" style="color: var(--color-text);">
            {selectedNode.evidence || correlatedTask?.evidence || 'Verified runtime telemetry'}
          </p>
        </div>
      </div>

      {#if selectedNode.task_title || correlatedTask?.title}
        <div class="p-3 rounded-[4px] border" style="border-color: var(--color-primary); background: var(--color-primary-glow);">
          <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-primary);">Assigned SDLC Task #{selectedNode.task_id || correlatedTask?.id}</p>
          <p class="text-xs font-bold mt-1" style="color: var(--color-text);">{selectedNode.task_title || correlatedTask?.title}</p>
          <p class="text-[11px] font-mono mt-0.5" style="color: var(--color-text-muted);">
            State: {selectedNode.execution_status || correlatedTask?.execution_status || 'running'} · Phase: {selectedNode.phase || correlatedTask?.phase || 'implementation'}
          </p>
        </div>
      {/if}
    </div>
  {/if}

  <div class="glass-card-3d p-6 rounded-[5px] border space-y-3 flex-1" style="border-color: var(--color-border);">
    <div class="flex items-center justify-between">
      <h3 class="text-xs font-black uppercase tracking-wider" style="color: var(--color-text);">Weapon &amp; Tool Stream</h3>
      <span class="text-[10px] font-mono" style="color: var(--color-text-muted);">
        {lastUpdated ? lastUpdated.toLocaleTimeString() : 'Syncing...'}
      </span>
    </div>

    {#if !recentCalls || recentCalls.length === 0}
      <div class="p-4 rounded-[4px] border text-center" style="border-color: var(--color-border);">
        <p class="text-xs font-semibold" style="color: var(--color-text-muted);">No recent MCP tool invocations recorded in this window.</p>
      </div>
    {:else}
      <div class="space-y-2 max-h-[260px] overflow-y-auto pr-1 scrollbar-thin">
        {#each recentCalls.slice(0, 10) as call (call.id)}
          <div class="p-2.5 rounded-[4px] border theme-bg-surface flex items-start justify-between gap-2 text-xs" style="border-color: var(--color-border);">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="font-mono font-bold text-[11px]" style="color: var(--color-primary);">@{call.agent}</span>
                <span style="color: var(--color-text-muted);">→</span>
                <span class="font-mono font-extrabold text-[11px] truncate" style="color: var(--color-text);">{call.tool}</span>
              </div>
              {#if call.query}
                <p class="text-[10px] font-mono truncate mt-0.5" style="color: var(--color-text-muted);">{call.query}</p>
              {/if}
            </div>
            <div class="text-right shrink-0">
              <span class="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-[3px] border" style="border-color: var(--color-border); color: var(--theme-grad-1);">
                +{(call.tokens_saved || 0).toLocaleString()} tok
              </span>
              <p class="text-[9px] font-mono mt-0.5" style="color: var(--color-text-muted);">{call.client}</p>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>
