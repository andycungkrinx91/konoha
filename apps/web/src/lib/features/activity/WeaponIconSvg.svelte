<script lang="ts">
  import type { WeaponArchetype } from '#lib/shared/ui/ninjaRoster.ts';

  let {
    type = 'kunai',
    active = false,
    size = 24
  }: {
    type?: WeaponArchetype;
    active?: boolean;
    size?: number;
  } = $props();

  const scale = $derived(size / 32);
</script>

<g transform="scale({scale})" class={active ? 'village-weapon-active' : ''}>
  {#if type === 'kunai'}
    <!-- Classic Shinobi Kunai with wrapped handle & pommel ring -->
    <g transform="rotate(-38)">
      <polygon
        points="0,-14 6,-2 0,5 -6,-2"
        fill={active ? 'var(--theme-grad-1)' : 'var(--color-text)'}
        fill-opacity={active ? '0.95' : '0.85'}
        stroke="var(--color-surface)"
        stroke-width="1"
      />
      <line x1="0" y1="-13" x2="0" y2="3" stroke="var(--color-surface)" stroke-width="1.1" opacity="0.7" />
      <rect x="-2" y="4" width="4" height="7" rx="1" fill="var(--theme-grad-2)" />
      <circle cx="0" cy="13.5" r="2.8" fill="none" stroke={active ? 'var(--theme-grad-1)' : 'var(--color-text-muted)'} stroke-width="1.8" />
    </g>
  {:else if type === 'shuriken'}
    <!-- Four-Point Fuma Shuriken -->
    <g class={active ? 'village-shuriken-spin' : ''}>
      <path
        d="M 0,-14 L 4,-4 L 14,0 L 4,4 L 0,14 L -4,4 L -14,0 L -4,-4 Z"
        fill={active ? 'var(--theme-grad-2)' : 'var(--color-text)'}
        fill-opacity={active ? '0.95' : '0.85'}
        stroke="var(--color-surface)"
        stroke-width="1"
      />
      <circle cx="0" cy="0" r="3.4" fill="var(--color-surface)" stroke="var(--theme-grad-1)" stroke-width="1.4" />
    </g>
  {:else if type === 'scroll'}
    <!-- Summoning & Knowledge Scroll -->
    <g transform="rotate(-12)">
      <rect
        x="-11"
        y="-7"
        width="22"
        height="14"
        rx="2"
        fill="#f3e2bc"
        stroke={active ? 'var(--theme-grad-3)' : 'var(--color-border)'}
        stroke-width="1.4"
      />
      <rect x="-13.5" y="-8.5" width="3.5" height="17" rx="1.6" fill={active ? 'var(--theme-grad-1)' : 'var(--theme-grad-3)'} />
      <rect x="10" y="-8.5" width="3.5" height="17" rx="1.6" fill={active ? 'var(--theme-grad-1)' : 'var(--theme-grad-3)'} />
      <line x1="-6" y1="-2.5" x2="6" y2="-2.5" stroke="#5b3c11" stroke-width="1.3" stroke-linecap="round" />
      <line x1="-6" y1="1.5" x2="4" y2="1.5" stroke="#5b3c11" stroke-width="1.3" stroke-linecap="round" />
      <circle cx="5.5" cy="2.5" r="2" fill="#dc2626" opacity="0.88" />
    </g>
  {:else if type === 'katana'}
    <!-- Curved Shinobi Katana Blade -->
    <g transform="rotate(-40)">
      <path
        d="M -1,-15 C 3,-8 3,0 1,5 L -2.5,5 C -1.5,0 -1.5,-7 -3,-13 Z"
        fill={active ? 'var(--theme-grad-4)' : 'var(--color-text)'}
        stroke="var(--color-surface)"
        stroke-width="0.9"
      />
      <rect x="-5.5" y="4.5" width="9" height="2.4" rx="1" fill="var(--theme-grad-1)" />
      <rect x="-2.2" y="6.8" width="3.4" height="8" rx="1" fill="var(--theme-grad-2)" />
    </g>
  {:else}
    <!-- Security Barrier Shield Emblem -->
    <g>
      <path
        d="M 0,-12.5 L 10.5,-8.5 V -1.2 C 10.5,5.6 5.9,10.5 0,13 C -5.9,10.5 -10.5,5.6 -10.5,-1.2 V -8.5 Z"
        fill={active ? 'var(--theme-success)' : 'var(--theme-focus)'}
        fill-opacity={active ? '0.24' : '0.16'}
        stroke={active ? 'var(--theme-success)' : 'var(--color-text)'}
        stroke-width="1.8"
        stroke-linejoin="round"
      />
      <path
        d="M 0,-8.5 L 6.8,-5.7 V -1.1 C 6.8,3.6 3.9,6.9 0,8.8 C -3.9,6.9 -6.8,3.6 -6.8,-1.1 V -5.7 Z"
        fill="none"
        stroke={active ? 'var(--theme-success)' : 'var(--theme-focus)'}
        stroke-width="1.25"
        stroke-linejoin="round"
        opacity="0.85"
      />
      <path
        d="M -3.2,0.1 L -0.9,2.4 L 3.5,-2.3"
        fill="none"
        stroke={active ? 'var(--theme-success)' : 'var(--color-text)'}
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </g>
  {/if}
</g>
