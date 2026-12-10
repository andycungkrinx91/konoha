<script lang="ts">
  import {
    generateCreativePureScript,
    type CreativeGenerateResponse
  } from './yamanakaClient.ts';

  type OutputMode = '2d_image' | '2d_video' | '3d_image' | '3d_video';

  const OUTPUT_MODES: ReadonlyArray<{ id: OutputMode; label: string; detail: string }> = [
    { id: '2d_image', label: '2D Pure-Script Image', detail: 'Multi-layer SVG + crisp PNG illustration' },
    { id: '2d_video', label: '2D Cinematic Video', detail: 'Animated camera choreography + VFX MP4' },
    { id: '3d_image', label: '3D Image (Forma 3D)', detail: 'Headless Forma-3D GLB + studio PNG' },
    { id: '3d_video', label: '3D Cinematic Video', detail: 'Headless Forma-3D 360° orbital MP4' }
  ];

  const ART_STYLES: ReadonlyArray<{ id: string; label: string }> = [
    { id: 'makoto_shinkai', label: 'Makoto Shinkai Golden Twilight' },
    { id: 'ghibli_painterly', label: 'Painterly Meadow & Clouds' },
    { id: 'cyberpunk_noir', label: 'Cyberpunk Neon Noir' },
    { id: 'ukiyo_e_ink', label: 'Ukiyo-e Sumi Ink Wash' },
    { id: 'dark_fantasy_cel', label: 'Dark Fantasy Eclipse Cel' },
    { id: 'synthwave_vector', label: 'Synthwave Chrome Horizon' },
    { id: 'surrealist_dreamscape', label: 'Surrealist Aurora Dreamscape' }
  ];

  let outputType = $state<OutputMode>('2d_image');
  let artStyle = $state('makoto_shinkai');
  let promptText = $state('Golden-hour floating Torii shrine above glowing cloud sea with falling sakura petals');
  let durationSec = $state(4);
  let generating = $state(false);
  let errorMsg = $state('');
  let result = $state<CreativeGenerateResponse | null>(null);

  async function runGenerate(): Promise<void> {
    if (!promptText.trim() || generating) return;
    generating = true;
    errorMsg = '';
    try {
      const res = await generateCreativePureScript({
        prompt: promptText.trim(),
        output_type: outputType,
        art_style: artStyle,
        duration_sec: durationSec,
        width: 1280,
        height: 720,
        fps: 24
      });
      result = res;
      if (!res.success && res.error) errorMsg = res.error;
    } catch (err: unknown) {
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      generating = false;
    }
  }
</script>

<section class="glass-card-3d p-5 sm:p-6 space-y-4" data-testid="yamanaka-pure-script-studio">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div>
      <h2 class="font-display text-base sm:text-lg font-extrabold tracking-tight" style="color: var(--am-ink);">
        Pure-Script 2D &amp; 3D Creative Engine
      </h2>
      <p class="text-xs" style="color: var(--am-ink-2);">
        Generate 2D/3D images and cinematic videos directly from pure script — powered by headless Forma 3D (zero Blender).
      </p>
    </div>
    <span class="am-well-pill px-2.5 py-0.5 text-[11px] font-bold" style="color: var(--am-ink-2);">
      Headless Forma 3D · Unlocked Art
    </span>
  </div>

  <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2" role="group" aria-label="Creative output target">
    {#each OUTPUT_MODES as mode (mode.id)}
      {@const active = outputType === mode.id}
      <button
        type="button"
        data-testid="yamanaka-output-{mode.id}"
        aria-pressed={active}
        onclick={() => { outputType = mode.id; }}
        class="p-3 rounded-[10px] text-left border transition-all cursor-pointer {active ? 'btn-3d-primary border-transparent' : 'am-well'}"
        style={!active ? 'border-color: var(--am-line-strong); color: var(--am-ink);' : ''}
      >
        <div class="text-xs font-extrabold">{mode.label}</div>
        <div class="text-[11px] opacity-80 mt-0.5">{mode.detail}</div>
      </button>
    {/each}
  </div>

  <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
    <label class="md:col-span-2 block space-y-1">
      <span class="text-xs font-bold" style="color: var(--am-ink-2);">Creative Prompt</span>
      <textarea
        rows={2}
        bind:value={promptText}
        data-testid="yamanaka-creative-prompt"
        placeholder="Describe your 2D illustration, cinematic anime reel, or 3D sculpture..."
        class="w-full rounded-[8px] border p-2.5 text-xs"
        style="background-color: var(--color-surface); border-color: var(--color-border); color: var(--color-text);"
      ></textarea>
    </label>

    <div class="space-y-2">
      <label class="block space-y-1">
        <span class="text-xs font-bold" style="color: var(--am-ink-2);">Art Direction</span>
        <select
          bind:value={artStyle}
          data-testid="yamanaka-creative-style"
          class="w-full rounded-[8px] border px-2.5 py-2 text-xs"
          style="background-color: var(--color-surface); border-color: var(--color-border); color: var(--color-text);"
        >
          {#each ART_STYLES as style (style.id)}
            <option value={style.id}>{style.label}</option>
          {/each}
        </select>
      </label>

      {#if outputType === '2d_video' || outputType === '3d_video'}
        <label class="block space-y-1">
          <span class="text-xs font-bold" style="color: var(--am-ink-2);">Duration ({durationSec}s)</span>
          <input type="range" min="2" max="12" step="1" bind:value={durationSec} class="w-full" />
        </label>
      {/if}
    </div>
  </div>

  <div class="flex flex-wrap items-center gap-3">
    <button
      type="button"
      data-testid="yamanaka-creative-generate"
      disabled={generating || !promptText.trim()}
      onclick={runGenerate}
      class="btn-3d-primary min-h-[42px] px-5 py-2 rounded-[10px] text-xs font-extrabold cursor-pointer disabled:opacity-50"
    >
      {generating ? 'Synthesizing Pure-Script Media...' : `Generate ${OUTPUT_MODES.find((m) => m.id === outputType)?.label || ''}`}
    </button>
    {#if errorMsg}
      <span class="text-xs text-status-danger">{errorMsg}</span>
    {/if}
  </div>

  {#if result}
    <div class="am-well p-4 rounded-[10px] space-y-3" data-testid="yamanaka-creative-result">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="font-bold" style="color: var(--am-ink);">
          {result.output_type} · {result.art_style} ({result.engine})
        </span>
        <div class="flex flex-wrap gap-2">
          {#if result.image_url}
            <a href={result.image_url} target="_blank" rel="noreferrer" class="underline font-bold">Open PNG</a>
          {/if}
          {#if result.svg_url}
            <a href={result.svg_url} target="_blank" rel="noreferrer" class="underline font-bold">Open SVG</a>
          {/if}
          {#if result.video_url}
            <a href={result.video_url} target="_blank" rel="noreferrer" class="underline font-bold">Download MP4</a>
          {/if}
          {#if result.script_url}
            <a href={result.script_url} target="_blank" rel="noreferrer" class="underline font-bold">Script JSON</a>
          {/if}
        </div>
      </div>

      {#if result.video_url}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video src={result.video_url} controls playsinline class="w-full max-h-[420px] rounded-[8px] border" style="border-color: var(--color-border);"></video>
      {:else if result.image_url}
        <img src={result.image_url} alt="Yamanaka pure-script render" class="w-full max-h-[420px] object-contain rounded-[8px] border" style="border-color: var(--color-border);" />
      {/if}
    </div>
  {/if}
</section>
