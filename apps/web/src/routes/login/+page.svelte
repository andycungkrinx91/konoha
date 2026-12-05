<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { authState } from '#lib/state/authState.svelte.ts';
  import { NinjaLoader } from '#lib/shared/ui/index.ts';

  onMount(() => {
    if (authState.isAuthenticated) goto('/dashboard', { replaceState: true });
  });

  $effect(() => {
    if (authState.isAuthenticated) goto('/dashboard', { replaceState: true });
  });
</script>

<NinjaLoader compact={true} message="Entering Konoha Console…" />
