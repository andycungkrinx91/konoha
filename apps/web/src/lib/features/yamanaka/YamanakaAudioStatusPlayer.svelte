<script lang="ts">
  import type { YamanakaAudioJobState } from './yamanakaClient.ts';

  let {
    audioState = null as YamanakaAudioJobState | null,
    audioLanguage = 'en',
    dubLanguage = 'none',
    audioEngine = 'edge-tts'
  }: {
    audioState?: YamanakaAudioJobState | null;
    audioLanguage?: string;
    dubLanguage?: string;
    audioEngine?: string;
  } = $props();

  const hasContent = $derived(
    Boolean(audioState && (audioState.statusText || audioState.mixUrl || audioState.dubUrl))
  );
</script>

{#if hasContent && audioState}
  <div
    class="am-well p-3 space-y-2.5 border"
    style="border-color: var(--am-line-strong);"
    data-testid="yamanaka-audio-status-panel"
  >
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
      <div class="flex flex-wrap items-center gap-2 min-w-0">
        <span class="font-extrabold" style="color: var(--am-ink);">
          {audioState.statusText || 'Synthesizing episode audio...'}
        </span>
        {#if audioState.cuesSynthesized > 0}
          <span class="am-well-pill px-2 py-0.5 text-[10.5px] font-mono font-bold" style="color: var(--am-ink-2);">
            {audioState.cuesSynthesized} cues
          </span>
        {/if}
      </div>
      <span class="text-[11px] font-mono" style="color: var(--am-ink-3);">
        {audioLanguage.toUpperCase()}{dubLanguage !== 'none' ? ` -> ${dubLanguage.toUpperCase()}` : ''} · {audioEngine}
      </span>
    </div>

    {#if audioState.mixUrl}
      <div class="space-y-1">
        <span class="block text-[11px] font-bold" style="color: var(--am-ink-2);">
          Isolated Audio Mix (mix.wav)
        </span>
        <audio
          controls
          preload="metadata"
          src={audioState.mixUrl}
          data-testid="yamanaka-audio-mix-player"
          class="w-full h-9"
        ></audio>
      </div>
    {/if}

    {#if audioState.dubUrl}
      <div class="space-y-1">
        <span class="block text-[11px] font-bold" style="color: var(--am-ink-2);">
          Translated Dub Track ({dubLanguage.toUpperCase()})
        </span>
        <audio
          controls
          preload="metadata"
          src={audioState.dubUrl}
          data-testid="yamanaka-audio-dub-player"
          class="w-full h-9"
        ></audio>
      </div>
    {/if}
  </div>
{/if}
