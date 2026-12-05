<script lang="ts">
  import { parseMarkdownBlocks, tokenizeInlineMarkdown } from './gateReviewHelpers.ts';

  let { content = '' }: { content?: string } = $props();

  const blocks = $derived(parseMarkdownBlocks(content));
  const isOrderedMarker = (marker: string) => /^\d+\./.test(marker);
</script>

<div class="space-y-2.5 text-[13px] leading-relaxed theme-text">
  {#each blocks as block, bIdx (bIdx)}
    {#if block.kind === 'heading'}
      <h4
        class="font-display font-extrabold tracking-tight pt-1 {block.level <= 2 ? 'text-sm' : 'text-[13px]'}"
        style="color: var(--theme-warning, #f59e0b);"
      >
        {#each tokenizeInlineMarkdown(block.text) as tok, tIdx (tIdx)}
          {#if tok.kind === 'code'}
            <code class="font-mono text-[12px] px-1.5 py-0.5 rounded-[6px] border theme-border" style="background-color: var(--am-well-bg); color: var(--theme-focus);">{tok.text}</code>
          {:else if tok.kind === 'strong'}
            <strong class="font-extrabold">{tok.text}</strong>
          {:else}
            {tok.text}
          {/if}
        {/each}
      </h4>
    {:else if block.kind === 'paragraph'}
      <p class="theme-text-secondary break-words [overflow-wrap:anywhere]">
        {#each tokenizeInlineMarkdown(block.text) as tok, tIdx (tIdx)}
          {#if tok.kind === 'code'}
            <code class="font-mono text-[12px] px-1.5 py-0.5 rounded-[6px] border theme-border" style="background-color: var(--am-well-bg); color: var(--theme-focus);">{tok.text}</code>
          {:else if tok.kind === 'strong'}
            <strong class="font-extrabold theme-text">{tok.text}</strong>
          {:else}
            {tok.text}
          {/if}
        {/each}
      </p>
    {:else if block.kind === 'quote'}
      <blockquote
        class="pl-3 py-1 border-l-2 italic text-xs theme-text-secondary break-words [overflow-wrap:anywhere]"
        style="border-color: var(--theme-grad-2); background-color: color-mix(in srgb, var(--theme-grad-2) 6%, transparent);"
      >
        {block.text}
      </blockquote>
    {:else if block.kind === 'code'}
      <pre
        class="p-3 rounded-[10px] border theme-border font-mono text-[12px] overflow-x-auto leading-snug"
        style="background-color: var(--am-well-bg); color: var(--am-ink);"
      ><code>{block.code}</code></pre>
    {:else if block.kind === 'list'}
      <ul class="space-y-1.5 list-none m-0 p-0">
        {#each block.items as item, iIdx (iIdx)}
          <li
            class="flex items-start gap-2 theme-text-secondary break-words [overflow-wrap:anywhere]"
            style="padding-left: {item.level * 1.1}rem;"
          >
            <span
              class="font-mono text-[12px] font-bold shrink-0 select-none pt-[1px]"
              style="color: var(--theme-focus);"
            >
              {isOrderedMarker(item.marker) ? item.marker : '•'}
            </span>
            <span class="min-w-0 flex-1">
              {#each tokenizeInlineMarkdown(item.text) as tok, tIdx (tIdx)}
                {#if tok.kind === 'code'}
                  <code class="font-mono text-[12px] px-1.5 py-0.5 rounded-[6px] border theme-border" style="background-color: var(--am-well-bg); color: var(--theme-focus);">{tok.text}</code>
                {:else if tok.kind === 'strong'}
                  <strong class="font-extrabold theme-text">{tok.text}</strong>
                {:else}
                  {tok.text}
                {/if}
              {/each}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  {/each}
</div>
