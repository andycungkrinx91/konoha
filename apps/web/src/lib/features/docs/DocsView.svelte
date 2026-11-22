<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '#lib/shared/api/index.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { motionReveal } from '#lib/shared/motion/index.ts';
  import PageHero from '#lib/shared/ui/PageHero.svelte';
  import GlassSurface from '#lib/shared/ui/GlassSurface.svelte';
  import DocsDriftBanner from './DocsDriftBanner.svelte';
  import DocsFtsBrowser from './DocsFtsBrowser.svelte';
  import DocsSections from './DocsSections.svelte';
  import { DOC_SECTIONS } from './docsData.ts';

  let health = $state(null);
  let liveAgents = $state([]);
  let liveDocs = $state([]);
  let selectedDoc = $state(null);
  let docQuery = $state('');
  let isSearching = $state(false);
  let liveSkillsCount = $state(null);
  let activeSection = $state('overview');
  let docsError = $state('');

  function reportDocsError(scope: string, err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`[Docs] ${scope}:`, err);
    const msg = `${scope}: ${detail}`;
    docsError = docsError && !docsError.includes(msg) ? `${docsError} | ${msg}` : msg;
    toast.error(msg);
  }

  onMount(async () => {
    docsError = '';
    try {
      health = await api.get('/api/v1/health');
      if (health && typeof health.skills_count === 'number') {
        liveSkillsCount = health.skills_count;
      }
    } catch (err) {
      reportDocsError('Health metadata failed', err);
    }

    try {
      const agentsRes = await api.get('/api/v1/agents');
      if (Array.isArray(agentsRes) && agentsRes.length > 0) liveAgents = agentsRes;
    } catch (err) {
      reportDocsError('Agents metadata failed', err);
    }

    try {
      const docsRes = await api.get('/api/v1/skills?type=documentation&limit=100');
      if (Array.isArray(docsRes) && docsRes.length > 0) liveDocs = docsRes;
    } catch (err) {
      reportDocsError('Documentation catalog failed to load', err);
    }
  });

  async function searchDocs(q) {
    docQuery = q;
    docsError = '';
    if (!q.trim()) {
      try {
        const docsRes = await api.get('/api/v1/skills?type=documentation&limit=100');
        if (Array.isArray(docsRes)) liveDocs = docsRes;
      } catch (err) {
        reportDocsError('Failed to reload documentation list', err);
      }
      return;
    }
    isSearching = true;
    try {
      const res = await api.get(`/api/v1/skills?q=${encodeURIComponent(q)}&type=documentation&limit=50`);
      if (Array.isArray(res)) liveDocs = res;
    } catch (err) {
      reportDocsError('Documentation search failed', err);
    } finally {
      isSearching = false;
    }
  }

  async function viewDoc(doc) {
    docsError = '';
    try {
      const full = await api.get(`/api/v1/skills/${encodeURIComponent(doc.name)}`);
      selectedDoc = full;
    } catch (err) {
      reportDocsError(`Failed to fetch full document "${doc?.name || 'unknown'}"`, err);
      selectedDoc = doc;
    }
  }
</script>

<div class="space-y-6 lg:h-[calc(100vh-7.5rem)] lg:flex lg:flex-col" use:motionReveal={{ y: 10, duration: 260 }}>
  {#snippet heroBadgeIcon()}
    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
      <path stroke-linecap="round" stroke-linejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
    </svg>
  {/snippet}

  <PageHero
    title="Documentation"
    description="Full architectural reference, MCP tools specification, SDLC lifecycle, and REST API contract."
    badgeText={health?.version ? `v${String(health.version).replace(/^v+/, '')}` : 'version unavailable'}
    badgeIcon={heroBadgeIcon}
  />

  <DocsDriftBanner />

  {#if docsError}
    <div role="alert" class="p-4 rounded-2xl border badge-status badge-status-danger text-xs font-semibold flex items-center justify-between gap-3">
      <span>{docsError}</span>
      <button type="button" onclick={() => { docsError = ''; }} class="underline font-bold cursor-pointer shrink-0">Dismiss</button>
    </div>
  {/if}

  <nav aria-label="Mobile document sections" class="lg:hidden flex gap-2 overflow-x-auto pb-1 no-scrollbar">
    {#each DOC_SECTIONS as s}
      <a
        href="#{s.id}"
        class="doc-pill-link text-xs font-semibold px-3 py-1.5 rounded-full shrink-0 transition-all {activeSection === s.id ? 'active' : ''}"
        onclick={() => (activeSection = s.id)}
      >
        {s.label}
      </a>
    {/each}
  </nav>

  <div class="lg:flex lg:gap-6 lg:flex-1 lg:min-h-0">
    <aside class="hidden lg:flex lg:flex-col lg:w-56 shrink-0 lg:overflow-y-auto pr-2">
      <nav class="space-y-1">
        {#each DOC_SECTIONS as s}
          <a
            href="#{s.id}"
            class="doc-nav-link flex items-center justify-between text-xs font-semibold px-3 py-2 rounded-xl transition-all {activeSection === s.id ? 'active' : ''}"
            onclick={() => (activeSection = s.id)}
          >
            <span>{s.label}</span>
            <span class="w-1.5 h-1.5 rounded-full transition-opacity {activeSection === s.id ? 'opacity-100 bg-current' : 'opacity-0'}"></span>
          </a>
        {/each}
      </nav>

      <div class="mt-auto pt-6 border-t" style="border-color: var(--color-border);">
        <GlassSurface variant="frost" className="rounded-2xl p-3 border" style="border-color: var(--color-border);">
          <div class="flex items-center gap-2 mb-1">
            <span class="w-2 h-2 rounded-full {health?.status === 'healthy' ? 'bg-status-success animate-pulse' : 'bg-status-warning'}"></span>
            <span class="text-[11px] font-mono font-bold" style="color: var(--color-text);">Konoha Engine</span>
          </div>
          <p class="text-[10px]" style="color: var(--color-text-muted);">
            v{health?.version ? String(health.version).replace(/^v+/, '') : 'unknown'} · Node {health?.node || 'unknown'}
          </p>
          {#if health?.db_size}
            <p class="text-[10px] mt-0.5" style="color: var(--color-text-muted);">
              DB: {(health.db_size / 1024 / 1024).toFixed(1)} MB · {liveSkillsCount ?? health?.skills_count ?? '...'} skills
            </p>
          {/if}
        </GlassSurface>
      </div>
    </aside>

    <div class="lg:flex-1 lg:overflow-y-auto space-y-6 pb-12 pr-1">
      <DocsFtsBrowser
        {liveDocs}
        {selectedDoc}
        {docQuery}
        {isSearching}
        onSearch={searchDocs}
        onViewDoc={viewDoc}
        onCloseDoc={() => (selectedDoc = null)}
      />
      <DocsSections {liveAgents} />
    </div>
  </div>
</div>

<style>
  .doc-nav-link {
    color: var(--color-text-muted);
    background: transparent;
    transition: all 0.15s ease-in-out;
  }
  .doc-nav-link:hover:not(.active) {
    background: var(--theme-sidemenu-hover);
    color: var(--color-primary);
  }
  .doc-nav-link.active {
    background: var(--theme-sidemenu-active);
    color: #ffffff;
    font-weight: 800;
    box-shadow: 0 4px 14px -2px color-mix(in srgb, var(--theme-grad-1) 35%, transparent);
  }
  .doc-nav-link:focus-visible,
  .doc-pill-link:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
  .doc-pill-link {
    color: var(--color-text-muted);
    background: var(--color-surface);
    border: 1px solid var(--color-border);
  }
  .doc-pill-link:hover:not(.active) {
    background: var(--theme-sidemenu-hover);
    color: var(--color-primary);
    border-color: var(--color-primary);
  }
  .doc-pill-link.active {
    background: var(--theme-sidemenu-active);
    color: #ffffff;
    font-weight: 800;
    border-color: transparent;
  }
  .no-scrollbar::-webkit-scrollbar { display: none; }
  .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
</style>
