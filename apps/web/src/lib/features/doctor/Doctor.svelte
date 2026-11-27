<script lang="ts">
  import { onMount } from "svelte";
  import { getErrorMessage } from "#lib/api.ts";
  import { api } from "#lib/shared/api/index.ts";
  import { toast } from "#lib/state/toast.svelte.ts";
  import PageHero from "#lib/shared/ui/PageHero.svelte";
  import NinjaLoader from "#lib/shared/ui/NinjaLoader.svelte";

  interface DoctorCheckResult {
    component: string;
    status?: string;
    healthy?: boolean;
    message?: string;
    details?: string;
    [key: string]: any;
  }

  interface DoctorReport {
    healthy?: boolean;
    results?: DoctorCheckResult[];
    repairsDone?: number;
    [key: string]: any;
  }

  let doctor = $state<DoctorReport | null>(null);
  let loading = $state(true);
  let repairing = $state(false);
  let error = $state("");

  async function loadDoctor() {
    loading = true;
    error = "";
    try {
      doctor = await api.get("/api/v1/doctor");
    } catch (err: unknown) {
      error = getErrorMessage(err);
    } finally {
      loading = false;
    }
  }

  async function triggerRepair() {
    repairing = true;
    const progressToast = toast.loading("Running environment auto-repair...");
    try {
      doctor = await api.post("/api/v1/doctor/repair", { check: "all" });
      progressToast.success(`Diagnostic audit completed! ${doctor?.repairsDone || 0} automated fixes applied.`);
    } catch (err: unknown) {
      progressToast.error("Repair failed: " + getErrorMessage(err));
    } finally {
      repairing = false;
    }
  }

  onMount(loadDoctor);
</script>

<div class="space-y-6 w-full">
  {#snippet heroBadgeIcon()}
    <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
    </svg>
  {/snippet}

  {#snippet heroActions()}
    <button
      type="button"
      onclick={triggerRepair}
      disabled={repairing}
      class="btn-3d btn-3d-primary inline-flex items-center gap-2 px-5 py-2.5 rounded-[5px] font-bold text-xs text-white transition-all shadow-md cursor-pointer disabled:opacity-50"
    >
      <svg class="w-4 h-4 {repairing ? 'animate-spin' : ''}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        {#if repairing}
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
        {:else}
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        {/if}
      </svg>
      <span>{repairing ? "Repairing..." : "Run Auto-Repair"}</span>
    </button>
  {/snippet}

  <!-- Hero Section: themed translucent surface with high-contrast typography -->
  <PageHero
    title="Environment Doctor"
    badgeText="Runtime Health & Diagnostics"
    badgeIcon={heroBadgeIcon}
    description="Automated integrity audit and self-repair for 8 coding clients, the 3D toolchain (Blender, dcc-mcp-blender, Three.js, Manifold-3D), RTK binaries, SQLite databases, and daemon processes."
    actions={heroActions}
  />

  {#if error}
    <div class="p-4 rounded-2xl border badge-status badge-status-danger text-xs font-semibold">
      {error}
    </div>
  {/if}

  {#if loading}
    <NinjaLoader message="Running diagnostics scan…" />
  {:else if doctor}
    <!-- Status Summary Card -->
    <div class="glass-card-3d p-6 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 {doctor.healthy ? 'border-status-success-soft bg-status-success-soft/60' : 'border-status-warning-soft bg-status-warning-soft/60'}">
      <div class="flex items-center gap-4">
        <div class="w-12 h-12 rounded-xl flex items-center justify-center shrink-0 border {doctor.healthy ? 'badge-status badge-status-success' : 'badge-status badge-status-warning'}">
          <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            {#if doctor.healthy}
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7" />
            {:else}
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            {/if}
          </svg>
        </div>
        <div>
          <h4 class="text-base font-black theme-text">
            {doctor.healthy ? "All Diagnostics Healthy & Operational" : "Action Recommended"}
          </h4>
          <p class="text-xs font-semibold theme-text-secondary mt-0.5">
            {doctor.results ? doctor.results.length : 0} components evaluated • {doctor.repairsDone || 0} automated fixes applied
          </p>
        </div>
      </div>
    </div>

    <!-- Diagnostic Results Grid -->
    {@const generalResults = (doctor.results || []).filter(r => !r.component.startsWith('3D'))}
    {@const threeResults = (doctor.results || []).filter(r => r.component.startsWith('3D'))}

    <div class="space-y-4">
      <h3 class="text-lg font-black theme-text">
        System Verification Checks
      </h3>

      <div class="scene-3d grid grid-cols-1 md:grid-cols-2 gap-4">
        {#each generalResults as item}
          <div class="glass-card-3d tilt-3d p-6 rounded-2xl border flex items-start justify-between gap-4 h-full">
            <div class="space-y-1 flex-1">
              <div class="flex items-center gap-2">
                <span class="text-xs font-black theme-text">
                  {item.component}
                </span>
              </div>
              <p class="text-xs font-semibold theme-text-secondary leading-relaxed">
                {item.details}
              </p>
            </div>

            <span class="shrink-0 px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase border {item.status === 'HEALTHY' || item.status === 'ACTIVE' ? 'badge-status badge-status-success' : item.status === 'REPAIRED' ? 'badge-status badge-status-success' : item.status === 'INFO' ? 'badge-status badge-status-info' : item.status === 'WARNING' || item.status === 'INACTIVE' ? 'badge-status badge-status-warning' : 'badge-status badge-status-danger'}">
              {item.status}
            </span>
          </div>
        {/each}
      </div>
    </div>

    {#if threeResults.length > 0}
      <div class="space-y-4">
        <h3 class="text-lg font-black theme-text flex items-center gap-2">
          <span>3D Toolchain</span>
          <span class="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase badge-status badge-status-info">Blender + DCC-MCP + Three.js</span>
        </h3>

        <div class="scene-3d grid grid-cols-1 md:grid-cols-2 gap-4">
          {#each threeResults as item}
            <div class="glass-card-3d tilt-3d p-6 rounded-2xl border flex items-start justify-between gap-4 h-full">
              <div class="space-y-1 flex-1">
                <div class="flex items-center gap-2">
                  <span class="text-xs font-black theme-text">
                    {item.component}
                  </span>
                </div>
                <p class="text-xs font-semibold theme-text-secondary leading-relaxed">
                  {item.details}
                </p>
              </div>

              <span class="shrink-0 px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase border {item.status === 'HEALTHY' || item.status === 'ACTIVE' ? 'badge-status badge-status-success' : item.status === 'REPAIRED' ? 'badge-status badge-status-success' : item.status === 'INFO' ? 'badge-status badge-status-info' : item.status === 'WARNING' || item.status === 'INACTIVE' ? 'badge-status badge-status-warning' : 'badge-status badge-status-danger'}">
                {item.status}
              </span>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  {/if}
</div>
