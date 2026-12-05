<script lang="ts">
  import {
    BIOME_OPTIONS,
    LIGHTING_OPTIONS,
    SCENE_TYPE_OPTIONS,
    VFX_THEME_OPTIONS,
    isAutoStyleValue
  } from './yamanakaClient.ts';

  let {
    biome = $bindable(''),
    sceneType = $bindable(''),
    lightingPreset = $bindable(''),
    vfxTheme = $bindable(''),
    idPrefix = 'sb',
    sceneLabel = 'Scene Genre',
    lightLabel = 'Lighting Preset',
    vfxLabel = 'Atmosphere VFX'
  }: {
    biome?: string;
    sceneType?: string;
    lightingPreset?: string;
    vfxTheme?: string;
    idPrefix?: string;
    sceneLabel?: string;
    lightLabel?: string;
    vfxLabel?: string;
  } = $props();

  const hasCustomOverrides = $derived(
    !isAutoStyleValue(biome)
    || !isAutoStyleValue(sceneType)
    || !isAutoStyleValue(lightingPreset)
    || !isAutoStyleValue(vfxTheme)
  );

  function resetOverrides(): void {
    biome = '';
    sceneType = '';
    lightingPreset = '';
    vfxTheme = '';
  }
</script>

<details class="am-well p-3 space-y-3" data-testid="{idPrefix}-style-overrides">
  <summary class="flex items-center justify-between gap-2 text-xs font-bold cursor-pointer select-none" style="color: var(--am-ink);">
    <span>Optional Style Overrides</span>
    <span class="am-well-pill px-2 py-0.5 text-[10.5px] font-mono" style="color: var(--am-ink-2);">
      {hasCustomOverrides ? 'Custom Override' : 'Auto (Prompt-Driven)'}
    </span>
  </summary>

  <div class="space-y-3 pt-1">
    <div class="flex items-center justify-between gap-2">
      <p class="text-[11px]" style="color: var(--am-ink-3);">
        Leave on Auto (Prompt-Driven) so each shot infers biome, mood, lighting, and effects from your prompt.
      </p>
      {#if hasCustomOverrides}
        <button
          type="button"
          onclick={resetOverrides}
          class="text-[11px] font-bold underline cursor-pointer shrink-0"
          style="color: var(--theme-focus);"
        >
          Reset to Auto
        </button>
      {/if}
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div class="space-y-1.5">
        <label for="{idPrefix}-biome" class="block text-xs font-bold" style="color: var(--am-ink);">Biome</label>
        <select id="{idPrefix}-biome" bind:value={biome} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
          {#each BIOME_OPTIONS as opt (opt.id)}
            <option value={opt.id}>{opt.label}</option>
          {/each}
        </select>
      </div>

      <div class="space-y-1.5">
        <label for="{idPrefix}-genre" class="block text-xs font-bold" style="color: var(--am-ink);">{sceneLabel}</label>
        <select id="{idPrefix}-genre" bind:value={sceneType} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
          {#each SCENE_TYPE_OPTIONS as opt (opt.id)}
            <option value={opt.id}>{opt.label}</option>
          {/each}
        </select>
      </div>

      <div class="space-y-1.5">
        <label for="{idPrefix}-light" class="block text-xs font-bold" style="color: var(--am-ink);">{lightLabel}</label>
        <select id="{idPrefix}-light" bind:value={lightingPreset} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
          {#each LIGHTING_OPTIONS as opt (opt.id)}
            <option value={opt.id}>{opt.label}</option>
          {/each}
        </select>
      </div>

      <div class="space-y-1.5">
        <label for="{idPrefix}-vfx" class="block text-xs font-bold" style="color: var(--am-ink);">{vfxLabel}</label>
        <select id="{idPrefix}-vfx" bind:value={vfxTheme} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
          {#each VFX_THEME_OPTIONS as opt (opt.id)}
            <option value={opt.id}>{opt.label}</option>
          {/each}
        </select>
      </div>
    </div>
  </div>
</details>
