<script lang="ts">
  import {
    AUDIO_ENGINE_OPTIONS,
    AUDIO_LANGUAGE_OPTIONS,
    DUB_LANGUAGE_OPTIONS,
    VOICE_PRESET_OPTIONS,
    type YamanakaAudioEngine,
    type YamanakaAudioLanguage,
    type YamanakaDubLanguage
  } from './yamanakaClient.ts';

  let {
    audioLanguage = $bindable<YamanakaAudioLanguage>('en'),
    dubLanguage = $bindable<YamanakaDubLanguage>('none'),
    audioEngine = $bindable<YamanakaAudioEngine>('edge-tts'),
    voiceMap = $bindable<Record<string, string>>({}),
    characters = [] as string[],
    compact = false,
    idPrefix = 'yamanaka-audio'
  }: {
    audioLanguage?: YamanakaAudioLanguage;
    dubLanguage?: YamanakaDubLanguage;
    audioEngine?: YamanakaAudioEngine;
    voiceMap?: Record<string, string>;
    characters?: string[];
    compact?: boolean;
    idPrefix?: string;
  } = $props();

  const targetLang = $derived<YamanakaAudioLanguage>(
    dubLanguage === 'none' ? audioLanguage : dubLanguage
  );

  const matchingVoices = $derived.by(() => {
    const exact = VOICE_PRESET_OPTIONS.filter(
      (v) => v.engine === audioEngine && v.language === targetLang
    );
    const sameEngine = VOICE_PRESET_OPTIONS.filter((v) => v.engine === audioEngine);
    return exact.length > 0 ? exact : sameEngine;
  });

  function updateVoice(speaker: string, voiceId: string): void {
    const next = { ...voiceMap };
    if (voiceId) next[speaker] = voiceId;
    else delete next[speaker];
    voiceMap = next;
  }
</script>

<div
  class={compact ? 'flex flex-wrap items-center gap-2' : 'space-y-3 pt-1'}
  data-testid="{idPrefix}-controls"
>
  <div class={compact ? 'flex flex-wrap items-center gap-2' : 'grid grid-cols-1 sm:grid-cols-3 gap-3'}>
    <div class={compact ? 'inline-flex items-center gap-1.5' : 'space-y-1.5'}>
      <label
        for="{idPrefix}-lang"
        class={compact ? 'text-[11px] font-bold shrink-0' : 'block text-xs font-bold'}
        style="color: var(--am-ink{compact ? '-2' : ''});"
      >
        Audio Language
      </label>
      <select
        id="{idPrefix}-lang"
        bind:value={audioLanguage}
        data-testid="{idPrefix}-language"
        class="input-theme {compact ? 'min-h-[40px] px-2.5 py-1.5' : 'w-full min-h-[44px] px-3 py-2'} text-xs font-semibold cursor-pointer"
      >
        {#each AUDIO_LANGUAGE_OPTIONS as opt (opt.id)}
          <option value={opt.id}>{opt.label}</option>
        {/each}
      </select>
    </div>

    <div class={compact ? 'inline-flex items-center gap-1.5' : 'space-y-1.5'}>
      <label
        for="{idPrefix}-dub"
        class={compact ? 'text-[11px] font-bold shrink-0' : 'block text-xs font-bold'}
        style="color: var(--am-ink{compact ? '-2' : ''});"
      >
        Translate Audio
      </label>
      <select
        id="{idPrefix}-dub"
        bind:value={dubLanguage}
        data-testid="{idPrefix}-dub"
        class="input-theme {compact ? 'min-h-[40px] px-2.5 py-1.5' : 'w-full min-h-[44px] px-3 py-2'} text-xs font-semibold cursor-pointer"
      >
        {#each DUB_LANGUAGE_OPTIONS as opt (opt.id)}
          <option value={opt.id}>{opt.label}</option>
        {/each}
      </select>
    </div>

    <div class={compact ? 'inline-flex items-center gap-1.5' : 'space-y-1.5'}>
      <label
        for="{idPrefix}-engine"
        class={compact ? 'text-[11px] font-bold shrink-0' : 'block text-xs font-bold'}
        style="color: var(--am-ink{compact ? '-2' : ''});"
      >
        Voice Engine
      </label>
      <select
        id="{idPrefix}-engine"
        bind:value={audioEngine}
        data-testid="{idPrefix}-engine"
        class="input-theme {compact ? 'min-h-[40px] px-2.5 py-1.5' : 'w-full min-h-[44px] px-3 py-2'} text-xs font-semibold cursor-pointer"
      >
        {#each AUDIO_ENGINE_OPTIONS as opt (opt.id)}
          <option value={opt.id}>{opt.label}</option>
        {/each}
      </select>
    </div>
  </div>

  {#if characters.length > 1}
    <div
      class={compact ? 'flex flex-wrap items-center gap-2 pt-0.5' : 'am-well p-3 space-y-2'}
      data-testid="{idPrefix}-voice-map"
    >
      <span class="block text-[11px] font-bold" style="color: var(--am-ink-2);">
        Speaker Voices
      </span>
      <div class={compact ? 'flex flex-wrap items-center gap-2' : 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'}>
        {#each characters as speaker, idx (speaker)}
          <div class="space-y-1">
            <label
              for="{idPrefix}-voice-{idx}"
              class="block text-[11px] font-semibold truncate"
              style="color: var(--am-ink-3);"
            >
              {speaker}
            </label>
            <select
              id="{idPrefix}-voice-{idx}"
              value={voiceMap[speaker] || ''}
              onchange={(e) => updateVoice(speaker, (e.currentTarget as HTMLSelectElement).value)}
              data-testid="{idPrefix}-voice-{idx}"
              class="input-theme {compact ? 'min-h-[38px] px-2 py-1' : 'w-full min-h-[40px] px-2.5 py-1.5'} text-xs cursor-pointer"
            >
              <option value="">Auto ({targetLang.toUpperCase()})</option>
              {#each matchingVoices as preset (preset.id)}
                <option value={preset.id}>{preset.label}</option>
              {/each}
            </select>
          </div>
        {/each}
      </div>
    </div>
  {/if}
</div>
