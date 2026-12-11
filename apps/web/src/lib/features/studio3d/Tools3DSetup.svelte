<script lang="ts">
  import { onMount } from 'svelte';
  import { getErrorMessage } from '#lib/api.ts';
  import { apiRequest } from '#lib/shared/api/index.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import PageHero from '#lib/shared/ui/PageHero.svelte';
  import Studio3DNav from './Studio3DNav.svelte';

  let loading = $state(true);
  let installing = $state(false);
  let statusData = $state<Record<string, any> | null>(null);
  let installLogs = $state<string[]>([]);
  let showLogModal = $state(false);

  async function loadStatus() {
    loading = true;
    try {
      const data = await apiRequest('/api/v1/3d/setup/status');
      statusData = data;
    } catch (err: unknown) {
      toast.error('Failed to load 3D setup status: ' + getErrorMessage(err, String(err)));
    } finally {
      loading = false;
    }
  }

  async function triggerInstall() {
    if (installing) return;
    installing = true;
    showLogModal = true;
    installLogs = ['Initiating headless Forma 3D (forma-3d / forma-mcp) toolchain installer...'];

    try {
      const res = await apiRequest('/api/v1/3d/setup/install', {
        method: 'POST',
        body: JSON.stringify({})
      });
      if (res.logs) {
        installLogs = [...installLogs, ...res.logs];
      }
      toast.success('3D Toolchain installation verified successfully!');
      await loadStatus();
    } catch (err: unknown) {
      const msg = getErrorMessage(err, String(err));
      installLogs = [...installLogs, `ERROR: ${msg}`];
      toast.error('Installation failed: ' + msg);
    } finally {
      installing = false;
    }
  }

  onMount(() => {
    loadStatus();
  });
</script>

<div class="space-y-6 w-full">
  <Studio3DNav active="setup" />
  <!-- Console Page Hero -->
  <PageHero
    title="Yamanaka Headless Forma 3D Setup"
    badgeText={`Headless Forma 3D (${statusData?.toolchain?.components?.forma_3d?.mode || 'forma-3d'})`}
    description="Pure headless Forma 3D (forma-3d / forma-mcp) watertight geometry kernel, artistic studio refinement, and pure-script 2D/3D image & video rendering with zero Blender dependency."
  >
    {#snippet actions()}
      <div class="flex items-center gap-3">
        <button
          type="button"
          onclick={loadStatus}
          disabled={loading}
          class="btn-3d px-4 py-2 rounded-[5px] text-xs font-bold border flex items-center gap-2 cursor-pointer transition-all"
          style="background-color: var(--color-surface); border-color: var(--color-border); color: var(--color-text);"
        >
          <svg class="w-3.5 h-3.5 {loading ? 'animate-spin' : ''}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          Refresh Status
        </button>

        <button
          type="button"
          onclick={triggerInstall}
          disabled={installing}
          class="btn-3d px-4 py-2 rounded-[5px] text-xs font-extrabold flex items-center gap-2 cursor-pointer shadow-md transition-all"
          style="background: var(--theme-gradient); color: #ffffff;"
        >
          {#if installing}
            <div class="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
            <span>Installing...</span>
          {:else}
            <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            <span>One-Click Auto-Install</span>
          {/if}
        </button>
      </div>
    {/snippet}
  </PageHero>

  <!-- Hardware Detection & Acceleration Card -->
  <div class="glass-card-3d p-6 rounded-[5px] border" style="background-color: var(--color-surface); border-color: var(--color-border); box-shadow: var(--shadow-3d);">
    <div class="flex items-center justify-between pb-4 border-b" style="border-color: var(--color-border);">
      <div class="flex items-center gap-3">
        <div class="w-8 h-8 rounded-[5px] flex items-center justify-center font-bold text-xs" style="background-color: var(--color-primary-glow); color: var(--color-primary);">
          GPU
        </div>
        <div>
          <h2 class="text-sm font-bold" style="color: var(--color-text);">Hardware Acceleration &amp; Compute Engine</h2>
          <p class="text-xs" style="color: var(--color-text-muted);">Real-time device detection across discrete GPU, integrated GPU (iGPU), and automatic CPU software fallback</p>
        </div>
      </div>
      {#if statusData?.hardware?.hasGpu}
        <span class="px-2.5 py-1 text-xs font-bold rounded-[5px] badge-status-success">
          GPU Acceleration Detected ({statusData.hardware.primaryBackend})
        </span>
      {:else if statusData?.hardware?.hasIgpu}
        <span class="px-2.5 py-1 text-xs font-bold rounded-[5px] badge-status-info">
          Integrated GPU Active ({statusData.hardware.igpuName || statusData.hardware.primaryBackend})
        </span>
      {:else}
        <span class="px-2.5 py-1 text-xs font-bold rounded-[5px] badge-status-info">
          CPU Software Engine Active
        </span>
      {/if}
    </div>

    <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
      <div class="p-4 rounded-[5px] border" style="background-color: var(--color-bg); border-color: var(--color-border);">
        <span class="text-[10px] uppercase font-bold tracking-wider" style="color: var(--color-text-muted);">Primary Compute Backend</span>
        <p class="text-sm font-extrabold mt-1" style="color: var(--color-text);">{statusData?.hardware?.primaryBackend || 'CPU'}</p>
      </div>
      <div class="p-4 rounded-[5px] border" style="background-color: var(--color-bg); border-color: var(--color-border);">
        <span class="text-[10px] uppercase font-bold tracking-wider" style="color: var(--color-text-muted);">Detected Hardware Backends</span>
        <p class="text-xs font-mono mt-1" style="color: var(--color-text);">{statusData?.hardware?.detectedBackends?.join(', ') || 'CPU'}</p>
      </div>
      <div class="p-4 rounded-[5px] border" style="background-color: var(--color-bg); border-color: var(--color-border);">
        <span class="text-[10px] uppercase font-bold tracking-wider" style="color: var(--color-text-muted);">OS & Architecture</span>
        <p class="text-sm font-extrabold mt-1" style="color: var(--color-text);">{statusData?.toolchain?.os || 'Linux x64'}</p>
      </div>
    </div>
  </div>

  <!-- Toolchain Component Status Grid -->
  <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6">
    <!-- Stage 1: Forma (forma-3d / forma-mcp) -->
    <div class="glass-card-3d p-6 rounded-[5px] border flex flex-col justify-between" style="background-color: var(--color-surface); border-color: var(--color-border);">
      <div>
        <div class="flex items-center justify-between mb-3">
          <span class="text-xs font-bold uppercase tracking-wider text-accent-themed">Stage 1 Engine</span>
          {#if statusData?.toolchain?.components?.forma_3d?.available !== false}
            <span class="px-2 py-0.5 text-[10px] font-extrabold rounded badge-status-success">
              {statusData?.toolchain?.components?.forma_3d?.ready_state || 'Ready'}
            </span>
          {:else}
            <span class="px-2 py-0.5 text-[10px] font-extrabold rounded badge-status-warning">
              {statusData?.toolchain?.components?.forma_3d?.ready_state || 'Unavailable'}
            </span>
          {/if}
        </div>
        <h3 class="text-base font-extrabold" style="color: var(--color-text);">Forma (forma-3d)</h3>
        <p class="text-xs mt-1" style="color: var(--color-text-muted);">Pure-Rust B-rep geometry kernel, Forma-Pipe compiler, and zero-GPU studio PNG preview engine.</p>
      </div>
      <div class="mt-6 pt-3 border-t text-[11px] font-mono truncate" style="border-color: var(--color-border); color: var(--color-text-muted);">
        Mode: {statusData?.toolchain?.components?.forma_3d?.mode || 'npx'} (forma-3d / forma-mcp)
      </div>
    </div>

    <!-- Fallback Runtime: Threlte 3D & Manifold -->
    <div class="glass-card-3d p-6 rounded-[5px] border flex flex-col justify-between" style="background-color: var(--color-surface); border-color: var(--color-border);">
      <div>
        <div class="flex items-center justify-between mb-3">
          <span class="text-xs font-bold uppercase tracking-wider text-accent-themed">Stage 1 Fallback</span>
          <span class="px-2 py-0.5 text-[10px] font-extrabold rounded badge-status-success">
            {statusData?.toolchain?.components?.three_manifold?.ready_state || 'Ready'}
          </span>
        </div>
        <h3 class="text-base font-extrabold" style="color: var(--color-text);">Threlte 3D & Manifold</h3>
        <p class="text-xs mt-1" style="color: var(--color-text-muted);">Threlte v8 + Manifold 3.2.1 fallback geometry kernel & interactive viewport.</p>
      </div>
      <div class="mt-6 pt-3 border-t text-[11px] font-mono" style="border-color: var(--color-border); color: var(--color-text-muted);">
        Package: manifold-3d@3.2.1
      </div>
    </div>

    <!-- Component 2: Watertight Three.js / Manifold Kernel -->
    <div class="glass-card-3d p-6 rounded-[5px] border flex flex-col justify-between" style="background-color: var(--color-surface); border-color: var(--color-border);">
      <div>
        <div class="flex items-center justify-between mb-3">
          <span class="text-xs font-bold uppercase tracking-wider text-accent-themed">Mesh Kernel</span>
          <span class="px-2 py-0.5 text-[10px] font-extrabold rounded badge-status-success">
            {statusData?.toolchain?.components?.manifold_3d?.ready_state || 'Ready'}
          </span>
        </div>
        <h3 class="text-base font-extrabold" style="color: var(--color-text);">Headless Watertight Mesh</h3>
        <p class="text-xs mt-1" style="color: var(--color-text-muted);">Zero-Blender headless Forma 3D refinement paired with deterministic Three.js + Manifold-3D verification.</p>
      </div>
      <div class="mt-6 pt-3 border-t text-[11px] font-mono truncate" style="border-color: var(--color-border); color: var(--color-text-muted);">
        three@{statusData?.toolchain?.components?.three?.version || 'bundled'} · manifold-3d@{statusData?.toolchain?.components?.manifold_3d?.version || 'bundled'}
      </div>
    </div>

    <!-- Component 3: Pure-Script 2D/3D Media Renderer -->
    <div class="glass-card-3d p-6 rounded-[5px] border flex flex-col justify-between" style="background-color: var(--color-surface); border-color: var(--color-border);">
      <div>
        <div class="flex items-center justify-between mb-3">
          <span class="text-xs font-bold uppercase tracking-wider text-accent-themed">Creative Studio</span>
          <span class="px-2 py-0.5 text-[10px] font-extrabold rounded badge-status-success">Unlocked</span>
        </div>
        <h3 class="text-base font-extrabold" style="color: var(--color-text);">Pure-Script 2D &amp; 3D Media</h3>
        <p class="text-xs mt-1" style="color: var(--color-text-muted);">Generates 2D images, 2D cinematic videos, 3D Forma renders, and 3D 360° orbital showcase videos directly from script.</p>
      </div>
      <div class="mt-6 pt-3 border-t text-[11px] font-mono" style="border-color: var(--color-border); color: var(--color-text-muted);">
        Modes: 2d_image · 2d_video · 3d_image · 3d_video
      </div>
    </div>
  </div>
</div>

<!-- Installation Logs Modal -->
{#if showLogModal}
  <div class="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
    <div class="glass-card-3d w-full max-w-2xl rounded-[5px] border p-6 flex flex-col max-h-[80vh]" style="background-color: var(--color-surface); border-color: var(--color-border);">
      <div class="flex items-center justify-between pb-4 border-b" style="border-color: var(--color-border);">
        <h3 class="text-sm font-bold" style="color: var(--color-text);">3D Toolchain Installer Progress</h3>
        <button
          type="button"
          onclick={() => showLogModal = false}
          class="text-xs font-bold px-2 py-1 rounded bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
        >
          Close
        </button>
      </div>

      <div class="mt-4 flex-1 overflow-y-auto bg-slate-950 p-4 rounded-[5px] font-mono text-xs text-slate-300 space-y-1">
        {#each installLogs as log}
          <p class="leading-relaxed">{log}</p>
        {/each}
        {#if installing}
          <div class="flex items-center gap-2 text-accent-themed mt-2">
            <div class="w-3 h-3 border-2 border-accent-themed border-t-transparent rounded-full animate-spin"></div>
            <span>Downloading and configuring toolchain packages...</span>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}
