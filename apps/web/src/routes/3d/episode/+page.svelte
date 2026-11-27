<script lang="ts">
  import { page } from '$app/state';
  import AnimeEpisodeStage from '#lib/features/studio3d/AnimeEpisodeStage.svelte';

  const renderMode = $derived<'manual' | 'always'>(
    page.url.searchParams.get('mode') === 'always' ? 'always' : 'manual'
  );
  const showHud = $derived(page.url.searchParams.get('hud') === '1');
</script>

<div class="w-full min-h-[100dvh] h-[100dvh] bg-black overflow-hidden">
  <AnimeEpisodeStage {renderMode} {showHud} width="100%" height="100%" />
</div>
