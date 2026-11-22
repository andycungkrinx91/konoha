<script lang="ts">
  import { fly, fade } from 'svelte/transition';
  import { motionDuration } from '#lib/shared/motion/index.ts';

  let {
    liveDocs = [],
    selectedDoc = null,
    docQuery = '',
    isSearching = false,
    onSearch = (() => {}) as (q: string) => void,
    onViewDoc = (() => {}) as (doc: any) => void,
    onCloseDoc = (() => {}) as (e?: any) => void
  }: Record<string, any> = $props();
</script>

<section id="fts-docs" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
    <div>
      <h3 class="text-xl font-black tracking-tight" style="color: var(--color-text);">SQLite FTS5 Documentation</h3>
      <p class="text-xs mt-0.5" style="color: var(--color-text-muted);">
        Authoritative repository documentation seeded into SQLite FTS5 index and neural vector embeddings.
      </p>
    </div>
    <span class="text-[10px] font-mono px-2.5 py-1 rounded-full border font-bold" style="color: var(--color-primary); border-color: var(--color-primary); background: var(--color-primary-glow);">
      {liveDocs.length} Documents Indexed
    </span>
  </div>

  <div class="mb-4">
    <input
      type="text"
      class="w-full text-xs px-4 py-2.5 rounded-xl border font-mono transition-all input-theme"
      style="background: var(--color-surface); border-color: var(--color-border); color: var(--color-text);"
      placeholder="Search documentation via SQLite FTS5 + Neural Vector RAG (e.g. architecture, security, mcp)..."
      value={docQuery}
      oninput={(e) => onSearch(e.currentTarget.value)}
    />
  </div>

  {#if selectedDoc}
    <div
      in:fly={{ y: 8, duration: motionDuration(220) }}
      out:fade={{ duration: motionDuration(140) }}
      class="glass-overlay rounded-2xl border p-4 mb-4 transition-all"
      style="border-color: var(--color-primary);"
    >
      <div class="flex items-center justify-between mb-2 pb-2 border-b" style="border-color: var(--color-border);">
        <div class="flex items-center gap-2">
          <span class="text-xs font-mono font-bold" style="color: var(--color-primary);">{selectedDoc.name}</span>
          <span class="text-[10px] font-mono opacity-75">({(selectedDoc.byte_size || 0).toLocaleString()} bytes · {selectedDoc.line_count || 0} lines)</span>
        </div>
        <button
          type="button"
          class="text-xs font-bold px-2 py-0.5 rounded border hover:opacity-80 cursor-pointer"
          style="border-color: var(--color-border); color: var(--color-text-muted);"
          onclick={onCloseDoc}
        >
          Close
        </button>
      </div>
      <pre class="text-[11px] font-mono whitespace-pre-wrap max-h-96 overflow-y-auto leading-relaxed p-3 rounded-xl" style="background: var(--color-bg); color: var(--color-text);">{selectedDoc.content || 'Loading content...'}</pre>
    </div>
  {/if}

  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-80 overflow-y-auto pr-1">
    {#if liveDocs.length === 0}
      <div class="col-span-full text-center py-6 text-xs" style="color: var(--color-text-muted);">
        {isSearching ? 'Searching SQLite FTS5...' : 'No documentation matches found.'}
      </div>
    {:else}
      {#each liveDocs as doc (doc.name)}
        <div class="rounded-2xl border p-3 flex flex-col justify-between hover:border-[var(--color-primary)] transition-all" style="border-color: var(--color-border);">
          <div>
            <div class="flex items-center justify-between mb-1">
              <span class="text-xs font-bold font-mono truncate" style="color: var(--color-text);">{doc.skill_name || doc.name.replace(/^doc:/, '')}</span>
              <span class="text-[9px] font-mono px-1.5 py-0.5 rounded border" style="color: var(--color-primary); border-color: var(--color-primary); background: var(--color-primary-glow);">FTS5 + Vector</span>
            </div>
            <p class="text-[10px] line-clamp-1 mb-2 font-mono" style="color: var(--color-text-muted);">{doc.tags || 'documentation'}</p>
          </div>
          <div class="flex items-center justify-between pt-2 border-t text-[10px]" style="border-color: var(--color-border); color: var(--color-text-muted);">
            <span>{((doc.byte_size || 0) / 1024).toFixed(1)} KB</span>
            <button
              type="button"
              class="font-mono font-bold px-2 py-1 rounded text-[10px] border transition-all cursor-pointer"
              style="color: var(--color-primary); border-color: var(--color-primary); background: var(--color-primary-glow);"
              onclick={() => onViewDoc(doc)}
            >
              View Document →
            </button>
          </div>
        </div>
      {/each}
    {/if}
  </div>
</section>
