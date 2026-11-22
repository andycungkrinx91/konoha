<script lang="ts">
  import { API_ENDPOINTS } from './docsData.ts';
</script>

<section id="api" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">Web API Reference</h3>
  <p class="text-sm leading-relaxed mb-4" style="color: var(--color-text-muted);">
    Same-origin REST API served by the Konoha web server. Mutating requests require the
    <code class="text-xs font-mono px-1.5 py-0.5 rounded" style="background: var(--color-primary-glow); color: var(--color-primary);">X-Konoha-Web-Token</code>
    header, obtained from the CSRF cookie via <code class="text-xs font-mono">GET /api/v1/csrf</code>.
  </p>
  <div class="rounded-2xl border overflow-hidden" style="border-color: var(--color-border);">
    <table class="w-full text-xs">
      <thead>
        <tr style="background: var(--color-primary-glow);">
          <th class="text-left font-black uppercase tracking-wider px-4 py-2.5" style="color: var(--color-primary);">Method</th>
          <th class="text-left font-black uppercase tracking-wider px-4 py-2.5" style="color: var(--color-primary);">Endpoint</th>
          <th class="text-left font-black uppercase tracking-wider px-4 py-2.5 hidden sm:table-cell" style="color: var(--color-primary);">Description</th>
        </tr>
      </thead>
      <tbody>
        {#each API_ENDPOINTS as ep}
          <tr class="border-t" style="border-color: var(--color-border);">
            <td class="px-4 py-2">
              <span
                class="font-mono font-bold px-2 py-0.5 rounded text-[10px] uppercase border"
                style="color: {ep.method === 'GET' ? 'var(--color-primary)' : 'var(--color-accent)'}; background: {ep.method === 'GET' ? 'var(--color-primary-glow)' : 'color-mix(in srgb, var(--color-accent) 15%, transparent)'}; border-color: {ep.method === 'GET' ? 'var(--color-primary)' : 'var(--color-accent)'};"
              >
                {ep.method}
              </span>
            </td>
            <td class="px-4 py-2 font-mono font-semibold" style="color: var(--color-text);">{ep.path}</td>
            <td class="px-4 py-2 hidden sm:table-cell" style="color: var(--color-text-muted);">{ep.desc}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</section>
