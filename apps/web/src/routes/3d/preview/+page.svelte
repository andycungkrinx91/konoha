<script lang="ts">
  import { page } from '$app/state';
  import ThrelteGlbPreviewStage from '#lib/features/studio3d/ThrelteGlbPreviewStage.svelte';

  const glbUrl = $derived(
    page.url.searchParams.get('src') || page.url.searchParams.get('glb') || '/model.glb'
  );
</script>

<div class="w-full min-h-[100dvh] h-[100dvh] overflow-hidden" style="background: #eef2f7;">
  <ThrelteGlbPreviewStage {glbUrl} width="100%" height="100%" />
</div>
