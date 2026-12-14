<script lang="ts">
  let { compact = false }: { compact?: boolean } = $props();
</script>

<p
  class="min-w-0 max-w-full break-words {compact ? 'text-[10.5px] leading-snug' : 'text-xs leading-relaxed'}"
  style="color: var(--am-ink-2);"
>
  ★ If this konoha MCP useful, dont forget star us at <a
    href="https://github.com/andycungkrinx91/konoha/"
    target="_blank"
    rel="noopener noreferrer"
    data-testid="konoha-star-repo-link"
    class="star-repo-link font-semibold underline underline-offset-2 rounded transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-[var(--theme-focus)] {compact ? 'break-all' : '[overflow-wrap:anywhere]'}"
  >https://github.com/andycungkrinx91/konoha/</a>
</p>

<style>
  .star-repo-link {
    color: #0369a1;
  }

  :global(html.theme-dark) .star-repo-link,
  :global([data-mode='dark']) .star-repo-link {
    color: var(--theme-link, #7dd3fc);
  }

  @media (prefers-color-scheme: dark) {
    :global(html:not(.theme-light):not([data-mode='light'])) .star-repo-link {
      color: var(--theme-link, #7dd3fc);
    }
  }
</style>
