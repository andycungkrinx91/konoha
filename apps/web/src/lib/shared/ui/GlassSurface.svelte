<script lang="ts">
  /**
   * GlassSurface.svelte — Contrast-checked glassmorphism container.
   * Variants: "card" | "frost" | "overlay" | "dock"
   */
  let {
    variant = 'overlay',
    as = 'div',
    className = '',
    style = '',
    testId = undefined,
    children = null
  } = $props();

  const variantClass = $derived.by(() => {
    if (variant === 'dock') return 'glass-dock';
    if (variant === 'frost') return 'glass-frost';
    if (variant === 'card') return 'glass-card-3d';
    return 'glass-overlay';
  });
</script>

<svelte:element
  this={as}
  class="{variantClass} {className}"
  {style}
  data-testid={testId}
>
  {#if children}
    {@render children()}
  {/if}
</svelte:element>
