<script lang="ts">
  import { onMount } from 'svelte';
  import { Spring } from 'svelte/motion';
  import { api } from '#lib/shared/api/index.ts';
  import { observeReducedMotion } from '#lib/shared/motion/index.ts';
  import PageHero from '#lib/shared/ui/PageHero.svelte';
  import AgentActivityInspector from '#lib/features/activity/AgentActivityInspector.svelte';
  import AgentActivityTable from '#lib/features/activity/AgentActivityTable.svelte';
  import SpiderSummaryStrip from '#lib/features/activity/SpiderSummaryStrip.svelte';
  import SpiderCanvas from '#lib/features/activity/SpiderCanvas.svelte';
  import SpiderFullscreenModal from '#lib/features/activity/SpiderFullscreenModal.svelte';
  import {
    POLL_MS,
    CENTER_X,
    CENTER_Y,
    nodeTone,
    isNodeWorking,
    resolveNodeFilterState,
    computeGraphPositions,
    computeVillageChakras,
    formatRelativeTime
  } from '#lib/features/activity/spiderLayout.ts';
  import {
    applySseActivityHint,
    createActivityRealtimeController,
    type ActivityRealtimeController,
    type ActivityStreamStatus
  } from '#lib/features/activity/liveActivityStream.ts';
  import {
    FOCUS_ZOOM_LEVEL,
    computeNodeCameraTarget,
    createAgentDash,
    createSnapshotDynamicsTracker,
    createTokenBurst,
    detectSnapshotDynamicsUpdate,
    evaluateAgentDash,
    evaluateScreenShake,
    evaluateTokenCallouts,
    evaluateTokenParticles,
    pruneAndFadeTrail,
    stepVillageDynamicsFrame,
    type AgentDashTransition,
    type DashTrailSample,
    type ScreenShakeState,
    type TokenBurstCallout,
    type TokenBurstParticle
  } from '#lib/features/activity/villageDynamics.ts';

  let { embedded = false } = $props();

  let snapshot = $state<any>(null);
  let lastUpdated = $state<Date | null>(null);
  let streamStatus = $state<ActivityStreamStatus>('connecting');
  let streamError = $state('');
  let isDisconnected = $derived(streamStatus === 'reconnecting' || streamStatus === 'offline');
  let realtimeCtrl: ActivityRealtimeController | null = null;
  let viewMode = $state('spider');
  let reducedMotion = $state(false);
  let selectedNodeId = $state('agent:sannin');
  let filterType = $state('all');
  let filterState = $state('all');
  let lastFocusedEl: HTMLElement | null = null;
  let fullscreenCloseBtnEl = $state<HTMLButtonElement | null>(null);

  let zoomLevel = $state(1);
  let panX = $state(0);
  let panY = $state(0);
  let isPanning = $state(false);
  let panStartX = 0;
  let panStartY = 0;

  let isFullScreen = $state(false);
  let fullscreenDetailOpen = $state(false);
  let spiderFlipped = $state(false);
  let isCombatFormation = $derived(spiderFlipped);
  let spiderFlipCount = $state(0);
  let patrolPaused = $state(false);
  let activeFocusNodeId = $state('agent:sannin');
  let chakraPhase = $state(0);
  let villageTime = $state(0);
  let villageMotionMode = $state<'auto' | 'idle' | 'run' | 'jump' | 'combat'>('auto');

  let currentDash = $state<AgentDashTransition | null>(null);
  let dashTrailPool = $state<DashTrailSample[]>([]);
  let lastTrailSampleAt = -1;
  let trailSeq = 0;
  let shakeState = $state<ScreenShakeState | null>(null);
  let tokenParticlePool = $state<TokenBurstParticle[]>([]);
  let tokenCalloutPool = $state<TokenBurstCallout[]>([]);
  let burstSeq = 0;
  const dynamicsTracker = createSnapshotDynamicsTracker();

  const focusX = new Spring(CENTER_X, { stiffness: 0.08, damping: 0.65 });
  const focusY = new Spring(CENTER_Y, { stiffness: 0.08, damping: 0.65 });
  const sealAngle = new Spring(0, { stiffness: 0.14, damping: 0.52 });
  const sealScale = new Spring(1, { stiffness: 0.2, damping: 0.58 });
  const cameraZoom = new Spring(1, { stiffness: 0.14, damping: 0.74 });
  const cameraPanX = new Spring(0, { stiffness: 0.14, damping: 0.74 });
  const cameraPanY = new Spring(0, { stiffness: 0.14, damping: 0.74 });

  const graphLayout = $derived(computeGraphPositions(snapshot));
  const visibleNodes = $derived(
    graphLayout.nodes.filter((n: any) => {
      if (n.id === 'agent:sannin') return true;
      const typeOk = filterType === 'all' || n.type === filterType;
      const nodeState = resolveNodeFilterState(n);
      const stateOk = filterState === 'all' || nodeState === filterState;
      return typeOk && stateOk;
    })
  );
  const visibleNodeIds = $derived(new Set(visibleNodes.map((n: any) => n.id)));
  const visibleEdges = $derived(
    graphLayout.edges.filter((e: any) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target))
  );
  const selectedNode = $derived(
    graphLayout.nodeById.get(selectedNodeId) || graphLayout.nodeById.get('agent:sannin') || null
  );
  const chakraLinks = $derived(
    computeVillageChakras({
      graphLayout,
      snapshot,
      sx: focusX.current,
      sy: focusY.current,
      phase: chakraPhase,
      targetNodeId: activeFocusNodeId,
      reducedMotion
    })
  );

  const activeDashFrame = $derived.by(() => {
    if (!currentDash) return null;
    const evalState = evaluateAgentDash(currentDash, villageTime, reducedMotion);
    return {
      ...evalState,
      agentId: currentDash.agentId,
      agentKey: currentDash.agentKey,
      tone: currentDash.tone
    };
  });
  const dashTrailFrame = $derived(pruneAndFadeTrail(dashTrailPool, villageTime));
  const screenShakeFrame = $derived(evaluateScreenShake(shakeState, villageTime, reducedMotion));
  const tokenParticlesFrame = $derived(evaluateTokenParticles(tokenParticlePool, villageTime));
  const tokenCalloutsFrame = $derived(evaluateTokenCallouts(tokenCalloutPool, villageTime));

  function syncCamera(nextZoom: number, nextPanX: number, nextPanY: number, instant = false) {
    zoomLevel = nextZoom;
    panX = nextPanX;
    panY = nextPanY;
    const opts = instant || reducedMotion ? { instant: true } : undefined;
    cameraZoom.set(nextZoom, opts);
    cameraPanX.set(nextPanX, opts);
    cameraPanY.set(nextPanY, opts);
  }

  function startAgentDash(fromNode: any, toNode: any) {
    if (!toNode || toNode.type !== 'agent') return;
    const originX = fromNode && Number.isFinite(fromNode.x) ? fromNode.x : CENTER_X;
    const originY = fromNode && Number.isFinite(fromNode.y) ? fromNode.y : CENTER_Y;
    const dash = createAgentDash({
      agentId: toNode.id,
      agentKey: toNode.key || 'sannin',
      fromX: originX,
      fromY: originY,
      toX: toNode.x,
      toY: toNode.y,
      nowSec: villageTime,
      tone: nodeTone(toNode)
    });
    if (!dash) return;
    currentDash = dash;
    lastTrailSampleAt = -1;
    if (reducedMotion) {
      currentDash = { ...dash, landed: true };
    }
  }

  function observeSnapshotDynamics(nextSnap: any) {
    if (!nextSnap?.graph?.nodes) return;
    const nextLayout = computeGraphPositions(nextSnap);
    const delta = detectSnapshotDynamicsUpdate({
      tracker: dynamicsTracker,
      nodes: nextLayout.nodes,
      nodeById: nextLayout.nodeById,
      totalTokensSaved: Number(nextSnap.summary?.recent_tokens_saved || 0),
      isWorking: isNodeWorking
    });
    if (delta.dashTo) startAgentDash(delta.dashFrom, delta.dashTo);
    if (delta.tokenDelta > 0) {
      burstSeq += 1;
      const burst = createTokenBurst({
        x: delta.burstOrigin.x,
        y: delta.burstOrigin.y,
        delta: delta.tokenDelta,
        nowSec: villageTime,
        seq: burstSeq,
        reducedMotion
      });
      if (burst.particles.length > 0) tokenParticlePool = [...tokenParticlePool.slice(-48), ...burst.particles];
      if (burst.callout) tokenCalloutPool = [...tokenCalloutPool.slice(-6), burst.callout];
    }
  }

  function applyIncomingSnapshot(nextSnap: any) {
    snapshot = nextSnap;
    lastUpdated = new Date();
    streamError = '';
    observeSnapshotDynamics(nextSnap);
  }

  function openFullScreen() {
    if (typeof document !== 'undefined') lastFocusedEl = document.activeElement as HTMLElement | null;
    fullscreenDetailOpen = false;
    isFullScreen = true;
    syncCamera(1, 0, 0, true);
    setTimeout(() => fullscreenCloseBtnEl?.focus(), 30);
  }

  function closeFullScreen() {
    isFullScreen = false;
    fullscreenDetailOpen = false;
    syncCamera(1, 0, 0, true);
    setTimeout(() => {
      if (lastFocusedEl && typeof lastFocusedEl.focus === 'function') lastFocusedEl.focus();
    }, 30);
  }

  function handleGlobalKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && isFullScreen) {
      e.preventDefault();
      closeFullScreen();
    }
  }

  $effect(() => {
    if (typeof document === 'undefined') return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    if (isFullScreen) {
      document.body.style.overflow = 'hidden';
      document.documentElement.style.overflow = 'hidden';
    }
    return () => {
      document.body.style.overflow = prevBodyOverflow || '';
      document.documentElement.style.overflow = prevHtmlOverflow || '';
    };
  });

  async function fetchLiveActivitySnapshot() {
    return api.get('/api/v1/activity/live?window=60&limit=60', { cache: 'no-store' });
  }

  async function loadActivity() {
    if (realtimeCtrl) {
      await realtimeCtrl.refresh('manual');
      return;
    }
    try {
      const res = await fetchLiveActivitySnapshot();
      if (res && res.ok) {
        applyIncomingSnapshot(res);
      }
    } catch (err) {
      console.warn('[AgentActivity] Snapshot poll failed:', err);
      streamStatus = 'reconnecting';
      streamError = err instanceof Error ? err.message : String(err);
    }
  }

  function triggerSpiderFlip(e?: Event) {
    if (e) e.stopPropagation();
    spiderFlipped = !spiderFlipped;
    spiderFlipCount += 1;
    patrolPaused = true;
    const targetDeg = spiderFlipCount * 180;
    if (reducedMotion) {
      sealAngle.set(targetDeg, { instant: true });
    } else {
      sealScale.set(1.22);
      sealAngle.set(targetDeg);
      setTimeout(() => sealScale.set(1), 360);
    }
    const agentPool = graphLayout.nodes.filter((n: any) => n.type === 'agent' && n.id !== activeFocusNodeId);
    const shiftTarget = agentPool[spiderFlipCount % Math.max(1, agentPool.length)];
    if (shiftTarget) {
      const prevNode = graphLayout.nodeById.get(activeFocusNodeId) || graphLayout.nodeById.get('agent:sannin');
      activeFocusNodeId = shiftTarget.id;
      startAgentDash(prevNode, shiftTarget);
    }
    setTimeout(() => { patrolPaused = false; }, 1400);
  }

  function stepVillageFocus() {
    if (patrolPaused || !graphLayout.nodes.length) return;
    const activeNodes = graphLayout.nodes.filter((n: any) => isNodeWorking(n) && n.type === 'agent');
    const pool = activeNodes.length > 0 ? activeNodes : graphLayout.nodes.filter((n: any) => n.type === 'agent');
    const nextTarget = pool[Math.floor(Math.random() * pool.length)];
    if (!nextTarget) return;
    const prevTarget = graphLayout.nodeById.get(activeFocusNodeId);
    activeFocusNodeId = nextTarget.id;
    focusX.set(nextTarget.x, reducedMotion ? { instant: true } : undefined);
    focusY.set(nextTarget.y, reducedMotion ? { instant: true } : undefined);
    if (activeNodes.length > 1 && prevTarget && prevTarget.id !== nextTarget.id) {
      startAgentDash(prevTarget, nextTarget);
    }
  }

  function selectNode(node: any, e?: Event) {
    if (e) e.stopPropagation();
    const prevSelected = graphLayout.nodeById.get(selectedNodeId);
    selectedNodeId = node.id;
    activeFocusNodeId = node.id;
    focusX.set(node.x, reducedMotion ? { instant: true } : undefined);
    focusY.set(node.y, reducedMotion ? { instant: true } : undefined);

    if (isFullScreen) {
      fullscreenDetailOpen = true;
      const offsetLeft = typeof window !== 'undefined' && window.innerWidth >= 1024 ? 140 : 0;
      const target = computeNodeCameraTarget(node, { zoom: FOCUS_ZOOM_LEVEL, offsetLeftPx: offsetLeft });
      syncCamera(target.zoom, target.panX, target.panY);
      if (node.type === 'agent' && prevSelected && prevSelected.id !== node.id) {
        startAgentDash(prevSelected, node);
      }
    }
  }

  function handleGroundClick() {
    if (isFullScreen) {
      fullscreenDetailOpen = false;
      syncCamera(1, 0, 0);
    } else if (zoomLevel !== 1 || panX !== 0 || panY !== 0) {
      syncCamera(1, 0, 0);
    }
  }

  function zoomIn() {
    const next = Math.min(2.8, Number((zoomLevel + 0.2).toFixed(2)));
    syncCamera(next, panX, panY);
  }
  function zoomOut() {
    const next = Math.max(0.5, Number((zoomLevel - 0.2).toFixed(2)));
    syncCamera(next, panX, panY);
  }
  function resetViewport() {
    fullscreenDetailOpen = false;
    syncCamera(1, 0, 0);
    focusX.set(CENTER_X, reducedMotion ? { instant: true } : undefined);
    focusY.set(CENTER_Y, reducedMotion ? { instant: true } : undefined);
  }

  function handleWheel(e: WheelEvent) {
    e.preventDefault();
    const next = Math.min(2.8, Math.max(0.5, Number((zoomLevel + (e.deltaY < 0 ? 0.12 : -0.12)).toFixed(2))));
    syncCamera(next, panX, panY);
  }
  function handlePointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    isPanning = true;
    panStartX = e.clientX - panX;
    panStartY = e.clientY - panY;
  }
  function handlePointerMove(e: PointerEvent) {
    if (isPanning) {
      syncCamera(zoomLevel, e.clientX - panStartX, e.clientY - panStartY, true);
    }
  }
  function handlePointerUp() { isPanning = false; }

  onMount(() => {
    const stopReduced = observeReducedMotion((v: boolean) => { reducedMotion = v; });
    const patrolTimer = setInterval(stepVillageFocus, 3200);

    let animFrame: number;
    let lastTs = typeof performance !== 'undefined' ? performance.now() : 0;
    function tickPhase(now: number) {
      const dt = lastTs > 0 ? Math.min(0.05, Math.max(0, (now - lastTs) / 1000)) : 0.016;
      lastTs = now;
      if (viewMode === 'spider') {
        villageTime += dt;
        if (!reducedMotion && !patrolPaused) chakraPhase += dt * 2.1;
        const step = stepVillageDynamicsFrame({
          villageTime,
          reducedMotion,
          currentDash,
          dashTrailPool,
          lastTrailSampleAt,
          trailSeq,
          tokenParticlePool,
          tokenCalloutPool
        });
        currentDash = step.currentDash;
        dashTrailPool = step.dashTrailPool;
        lastTrailSampleAt = step.lastTrailSampleAt;
        trailSeq = step.trailSeq;
        if (step.newShake) shakeState = step.newShake;
        tokenParticlePool = step.tokenParticlePool;
        tokenCalloutPool = step.tokenCalloutPool;
      }
      animFrame = requestAnimationFrame(tickPhase);
    }
    animFrame = requestAnimationFrame(tickPhase);

    const ctrl = createActivityRealtimeController({
      fetchSnapshot: fetchLiveActivitySnapshot,
      pollMs: POLL_MS,
      onSnapshot: (res) => {
        applyIncomingSnapshot(res);
      },
      onSseHint: (hint) => {
        if (!snapshot) return;
        const patched = applySseActivityHint(snapshot, hint);
        if (patched !== snapshot) {
          applyIncomingSnapshot(patched);
        }
      },
      onStreamStatus: (status, errMsg) => {
        streamStatus = status;
        if (errMsg) streamError = errMsg;
        else if (status === 'connected') streamError = '';
      }
    });
    realtimeCtrl = ctrl;
    ctrl.start();

    return () => {
      stopReduced();
      clearInterval(patrolTimer);
      if (animFrame) cancelAnimationFrame(animFrame);
      ctrl.destroy();
      if (realtimeCtrl === ctrl) realtimeCtrl = null;
    };
  });
</script>

<svelte:window onkeydown={handleGlobalKeydown} />

<div class="space-y-6 animate-in fade-in duration-300" data-testid="agent-activity-page" data-embedded={embedded ? 'true' : 'false'}>
  <PageHero
    title="Konoha Village Live Operations"
    badgeText="Real-Time 2D Shinobi Grounds"
    description="Interactive, zoomable 2D Konoha Village with all ninja specialists stationed across village grounds and MCP tools forged as shinobi weapons. Active agents automatically enter combat stance with live chakra VFX."
  >
    {#snippet actions()}
      <div class="flex flex-wrap items-center gap-2">
        <div class="inline-flex rounded-[5px] border p-0.5 theme-bg-surface" style="border-color: var(--color-border);">
          <button
            type="button"
            onclick={() => { viewMode = 'spider'; }}
            class="px-3 py-1.5 rounded-[4px] text-xs font-bold transition-all cursor-pointer {viewMode === 'spider' ? 'text-white shadow-sm' : ''}"
            style={viewMode === 'spider' ? 'background: var(--theme-4gradient);' : 'color: var(--color-text-muted);'}
            data-testid="view-mode-spider"
          >Village Map</button>
          <button
            type="button"
            onclick={() => { viewMode = 'table'; }}
            class="px-3 py-1.5 rounded-[4px] text-xs font-bold transition-all cursor-pointer {viewMode === 'table' ? 'text-white shadow-sm' : ''}"
            style={viewMode === 'table' ? 'background: var(--theme-4gradient);' : 'color: var(--color-text-muted);'}
            data-testid="view-mode-table"
          >Accessible Table</button>
        </div>

        <button
          type="button"
          onclick={triggerSpiderFlip}
          class="btn-3d px-3.5 py-2 rounded-[5px] text-xs font-extrabold border flex items-center gap-2 cursor-pointer"
          style="background: var(--color-surface); border-color: var(--color-primary); color: var(--color-primary);"
          data-testid="spider-flip-btn"
          aria-label="Toggle Konoha Village Combat Formation"
        >
          <svg class="w-4 h-4 transition-transform duration-500 {isCombatFormation ? 'rotate-180' : ''}" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
          <span>{isCombatFormation ? 'Combat Drill (Active)' : 'Village Patrol'}</span>
        </button>

        <button
          type="button"
          onclick={loadActivity}
          class="btn-3d px-3 py-2 rounded-[5px] text-xs font-bold border flex items-center gap-1.5 cursor-pointer theme-bg-surface"
          style="border-color: var(--color-border); color: var(--color-text);"
          title="Refresh live village snapshot"
        >
          <span>Sync</span>
        </button>
      </div>
    {/snippet}
  </PageHero>

  {#if streamError}
    <div role="alert" class="p-4 rounded-2xl border badge-status badge-status-danger text-xs font-semibold flex items-center justify-between gap-3">
      <span>Live activity telemetry warning: {streamError}</span>
      <button type="button" onclick={loadActivity} class="underline font-bold cursor-pointer shrink-0">Retry</button>
    </div>
  {/if}

  <SpiderSummaryStrip {snapshot} spiderLegsCount={chakraLinks.length} />

  {#if viewMode === 'spider'}
    <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
      <div class="xl:col-span-8 glass-card-3d rounded-[5px] border overflow-hidden relative select-none flex flex-col justify-between h-full" style="border-color: var(--color-border); min-height: 620px;">
        <div class="p-3 border-b flex flex-wrap items-center justify-between gap-2 glass-frost z-20 relative" style="border-color: var(--color-border);">
          <div class="flex flex-wrap items-center gap-1.5">
            {#each [{ id: 'all', label: 'All Grounds' }, { id: 'agent', label: 'Ninjas' }, { id: 'client', label: 'Clients' }, { id: 'tool', label: 'Weapons' }] as tab}
              <button
                type="button"
                onclick={() => { filterType = tab.id; }}
                class="px-2.5 py-1 rounded-[4px] text-[11px] font-bold transition-colors cursor-pointer {filterType === tab.id ? 'text-white' : ''}"
                style={filterType === tab.id ? 'background: var(--theme-4gradient);' : 'color: var(--color-text-muted);'}
              >{tab.label}</button>
            {/each}
            <select
              aria-label="Filter by execution state"
              data-testid="activity-state-filter"
              bind:value={filterState}
              class="px-2 py-1 rounded-[4px] border text-[11px] font-mono font-bold theme-bg-surface cursor-pointer"
              style="border-color: var(--color-border); color: var(--color-text);"
            >
              <option value="all">All States</option>
              <option value="queued">queued ({snapshot?.summary?.state_counts?.queued ?? 0})</option>
              <option value="running">running ({snapshot?.summary?.state_counts?.running ?? 0})</option>
              <option value="completed">completed ({snapshot?.summary?.state_counts?.completed ?? 0})</option>
              <option value="failed">failed ({snapshot?.summary?.state_counts?.failed ?? 0})</option>
              <option value="paused">paused ({snapshot?.summary?.state_counts?.paused ?? 0})</option>
              <option value="awaiting-approval">awaiting-approval ({snapshot?.summary?.state_counts?.['awaiting-approval'] ?? 0})</option>
            </select>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <div class="inline-flex items-center gap-0.5 rounded-[5px] border p-0.5 theme-bg-surface" style="border-color: var(--color-border);">
              {#each [
                { id: 'auto' as const, label: 'Auto' },
                { id: 'run' as const, label: 'Run' },
                { id: 'jump' as const, label: 'Jump' },
                { id: 'combat' as const, label: 'Dash' }
              ] as motionTab (motionTab.id)}
                <button
                  type="button"
                  onclick={() => { villageMotionMode = motionTab.id; }}
                  data-testid="village-motion-{motionTab.id}"
                  class="px-2 py-0.5 rounded-[4px] text-[10.5px] font-bold transition-colors cursor-pointer {villageMotionMode === motionTab.id ? 'text-white' : ''}"
                  style={villageMotionMode === motionTab.id ? 'background: var(--theme-4gradient);' : 'color: var(--color-text-muted);'}
                >{motionTab.label}</button>
              {/each}
            </div>
            <span
              data-testid="activity-stream-status"
              data-stream-status={streamStatus}
              class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[4px] border text-[10px] font-mono font-bold uppercase"
              style="border-color: {isDisconnected ? 'var(--theme-warning, #f59e0b)' : (streamStatus === 'connected' ? 'var(--theme-success)' : 'var(--color-border)')}; color: {isDisconnected ? 'var(--theme-warning, #f59e0b)' : (streamStatus === 'connected' ? 'var(--theme-success)' : 'var(--color-text-muted)')};"
            >
              <span
                class="w-1.5 h-1.5 rounded-full {streamStatus === 'connected' ? 'animate-pulse' : ''}"
                style="background: {isDisconnected ? 'var(--theme-warning, #f59e0b)' : (streamStatus === 'connected' ? 'var(--theme-success)' : 'var(--color-text-muted)')};"
              ></span>
              <span>{streamStatus === 'connected' ? 'Live SSE' : (streamStatus === 'connecting' ? 'Connecting…' : 'Reconnecting…')}</span>
            </span>
            <button type="button" onclick={zoomOut} class="w-7 h-7 rounded-[4px] border flex items-center justify-center text-xs font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text);" aria-label="Zoom out" data-testid="spider-zoom-out">−</button>
            <span class="text-[11px] font-mono font-bold px-2" style="color: var(--color-text);" data-testid="spider-zoom-level">{Math.round(zoomLevel * 100)}%</span>
            <button type="button" onclick={zoomIn} class="w-7 h-7 rounded-[4px] border flex items-center justify-center text-xs font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text);" aria-label="Zoom in" data-testid="spider-zoom-in">+</button>
            <button type="button" onclick={resetViewport} class="px-2.5 py-1 rounded-[4px] border text-[11px] font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text-muted);" data-testid="spider-reset-view">Reset View</button>
            <button
              type="button"
              onclick={openFullScreen}
              class="btn-3d px-3 py-1 rounded-[4px] border text-[11px] font-extrabold flex items-center gap-1.5 cursor-pointer text-white"
              style="background: var(--theme-4gradient); border-color: transparent;"
              data-testid="activity-fullscreen-btn"
              aria-label="Open Full Screen Konoha Village"
            >
              <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
              </svg>
              <span>Full Screen</span>
            </button>
          </div>
        </div>

        <div class="flex-1 flex items-center min-h-[560px]">
          <SpiderCanvas
            isModal={false}
            nightMode={false}
            {visibleNodes}
            {visibleEdges}
            spiderLegs={chakraLinks}
            {selectedNodeId}
            {reducedMotion}
            zoomLevel={cameraZoom.current}
            panX={cameraPanX.current}
            panY={cameraPanY.current}
            {isPanning}
            {spiderFlipped}
            {villageTime}
            {villageMotionMode}
            spiderScaleVal={sealScale.current}
            spiderFlipAngleVal={sealAngle.current}
            activeDash={activeDashFrame}
            dashTrail={dashTrailFrame}
            screenShake={screenShakeFrame}
            tokenParticles={tokenParticlesFrame}
            tokenCallouts={tokenCalloutsFrame}
            onWheel={handleWheel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onSelectNode={selectNode}
            onGroundClick={handleGroundClick}
            onTriggerSpiderFlip={triggerSpiderFlip}
          />
        </div>

        <div class="px-4 py-2.5 border-t flex flex-wrap items-center justify-between gap-3 text-[11px] glass-frost" style="border-color: var(--color-border); color: var(--color-text-muted);">
          <div class="flex flex-wrap items-center gap-4">
            <span class="flex items-center gap-1.5 font-semibold"><span class="w-2.5 h-2.5 rounded-full" style="background: var(--theme-grad-1);"></span>2D Ninja Station</span>
            <span class="flex items-center gap-1.5 font-semibold"><span class="w-2.5 h-2.5 rounded-full" style="background: var(--theme-success);"></span>West Gate Client</span>
            <span class="flex items-center gap-1.5 font-semibold"><span class="w-2.5 h-2.5 rounded-full" style="background: var(--theme-grad-3);"></span>Armory Weapon Tool</span>
          </div>
          <div class="font-mono font-bold" data-testid="spider-flip-status">
            Formation: {isCombatFormation ? 'COMBAT DRILL' : 'VILLAGE PATROL'} · Shifts: {spiderFlipCount}
          </div>
        </div>
      </div>

      <AgentActivityInspector
        {selectedNode}
        recentCalls={snapshot?.recent_calls || []}
        tasks={snapshot?.tasks || []}
        {lastUpdated}
        {reducedMotion}
        {formatRelativeTime}
      />
    </div>
  {:else}
    <AgentActivityTable
      nodes={graphLayout.nodes}
      tasks={snapshot?.tasks || []}
      {selectedNodeId}
      onSelectNode={(n: any) => selectNode(n)}
      {formatRelativeTime}
    />
  {/if}

  {#if isFullScreen}
    <SpiderFullscreenModal
      {snapshot}
      {visibleNodes}
      {visibleEdges}
      spiderLegs={chakraLinks}
      {selectedNodeId}
      {selectedNode}
      detailCardOpen={fullscreenDetailOpen}
      {filterType}
      {zoomLevel}
      renderedZoom={cameraZoom.current}
      panX={cameraPanX.current}
      panY={cameraPanY.current}
      {isPanning}
      {reducedMotion}
      {spiderFlipped}
      {spiderFlipCount}
      {villageTime}
      {villageMotionMode}
      spiderScaleVal={sealScale.current}
      spiderFlipAngleVal={sealAngle.current}
      activeDash={activeDashFrame}
      dashTrail={dashTrailFrame}
      screenShake={screenShakeFrame}
      tokenParticles={tokenParticlesFrame}
      tokenCallouts={tokenCalloutsFrame}
      {lastUpdated}
      {formatRelativeTime}
      onSetFilterType={(t: string) => { filterType = t; }}
      onSetVillageMotionMode={(m: 'auto' | 'idle' | 'run' | 'jump' | 'combat') => { villageMotionMode = m; }}
      onTriggerSpiderFlip={triggerSpiderFlip}
      onZoomIn={zoomIn}
      onZoomOut={zoomOut}
      onResetViewport={resetViewport}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onSelectNode={selectNode}
      onGroundClick={handleGroundClick}
      onToggleDetailCard={() => { fullscreenDetailOpen = !fullscreenDetailOpen; }}
      onClose={closeFullScreen}
      bind:closeBtnRef={fullscreenCloseBtnEl}
    />
  {/if}
</div>
