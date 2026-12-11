<script lang="ts">
  interface Studio3DNavItem {
    id: 'maker' | 'setup';
    href: string;
    label: string;
    summary: string;
  }

  const NAV_ITEMS: Studio3DNavItem[] = [
    {
      id: 'maker',
      href: '/3d/maker',
      label: '3D Model Generator',
      summary: 'Text-to-3D, Image-to-3D, GLTF viewport, and asset refinement'
    },
    {
      id: 'setup',
      href: '/3d/setup',
      label: 'Toolchain & Hardware',
      summary: 'Verify local GPU, iGPU, CPU fallback, and Headless Forma 3D engine'
    }
  ];

  let {
    active = 'maker' as 'maker' | 'setup'
  }: {
    active?: 'maker' | 'setup';
  } = $props();
</script>

<nav
  aria-label="Yamanaka 3D Studio sections"
  data-testid="studio3d-subnav"
  class="am-well p-1.5 grid grid-cols-1 sm:grid-cols-3 gap-1.5"
>
  <a
    href="/yamanaka"
    data-testid="studio3d-switch-2d"
    class="min-h-[52px] px-4 py-2.5 rounded-[12px] text-left transition-all border border-transparent hover-bg-muted block"
  >
    <span class="block text-xs font-extrabold leading-tight" style="color: var(--am-ink);">
      Switch to 2D Studio
    </span>
    <span class="block text-[11px] mt-0.5 leading-snug line-clamp-1" style="color: var(--am-ink-3);">
      Conversational 2D art, product photos, and clips
    </span>
  </a>
  {#each NAV_ITEMS as item (item.id)}
    {@const isSelected = active === item.id}
    <a
      href={item.href}
      aria-current={isSelected ? 'page' : undefined}
      data-testid="studio3d-nav-{item.id}"
      class="min-h-[52px] px-4 py-2.5 rounded-[12px] text-left transition-all border block {isSelected ? 'btn-pill-active' : 'border-transparent hover-bg-muted'}"
    >
      <span class="block text-xs font-extrabold leading-tight" style={isSelected ? 'color: #ffffff;' : 'color: var(--am-ink);'}>
        {item.label}
      </span>
      <span class="block text-[11px] mt-0.5 leading-snug line-clamp-1" style={isSelected ? 'color: rgba(255,255,255,0.88);' : 'color: var(--am-ink-3);'}>
        {item.summary}
      </span>
    </a>
  {/each}
</nav>
