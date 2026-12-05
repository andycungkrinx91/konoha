<script lang="ts">
  let {
    gradSuffix = 'main',
    nightMode = false
  }: {
    gradSuffix?: string;
    nightMode?: boolean;
  } = $props();
</script>

<defs>
  <radialGradient id="village-ground-{gradSuffix}" cx="50%" cy="46%" r="64%">
    <stop offset="0%" stop-color="var(--color-surface)" stop-opacity="0.78" />
    <stop offset="68%" stop-color="var(--color-bg)" stop-opacity="0.9" />
    <stop offset="100%" stop-color="var(--color-surface)" stop-opacity="0.96" />
  </radialGradient>
  <radialGradient id="village-night-ground-{gradSuffix}" cx="50%" cy="44%" r="62%">
    <stop offset="0%" stop-color="#142038" stop-opacity="1" />
    <stop offset="52%" stop-color="#0b1222" stop-opacity="1" />
    <stop offset="100%" stop-color="#050811" stop-opacity="1" />
  </radialGradient>
  <linearGradient id="village-depth-fog-{gradSuffix}" x1="0%" y1="0%" x2="0%" y2="100%">
    <stop offset="0%" stop-color={nightMode ? '#1e293b' : 'var(--color-surface)'} stop-opacity="0" />
    <stop offset="52%" stop-color={nightMode ? '#1e293b' : 'var(--color-surface)'} stop-opacity="0.72" />
    <stop offset="80%" stop-color={nightMode ? '#0f172a' : 'var(--color-bg)'} stop-opacity="0.28" />
    <stop offset="100%" stop-color={nightMode ? '#050811' : 'var(--color-bg)'} stop-opacity="0" />
  </linearGradient>
  <radialGradient id="village-plaza-glow-{gradSuffix}" cx="50%" cy="50%" r="50%">
    <stop offset="0%" stop-color="var(--theme-grad-1)" stop-opacity="0.34" />
    <stop offset="55%" stop-color="var(--theme-grad-2)" stop-opacity="0.14" />
    <stop offset="100%" stop-color="var(--theme-grad-4)" stop-opacity="0" />
  </radialGradient>
  <radialGradient id="desk-warm-glow-{gradSuffix}" cx="50%" cy="50%" r="50%">
    <stop offset="0%" stop-color="#fde68a" stop-opacity="0.78" />
    <stop offset="48%" stop-color="#38bdf8" stop-opacity="0.32" />
    <stop offset="100%" stop-color="#38bdf8" stop-opacity="0" />
  </radialGradient>
  <linearGradient id="chakra-conduit-{gradSuffix}" x1="0%" y1="0%" x2="100%" y2="100%">
    <stop offset="0%" stop-color="var(--theme-grad-1)" />
    <stop offset="50%" stop-color="var(--theme-grad-2)" />
    <stop offset="100%" stop-color="var(--theme-grad-3)" />
  </linearGradient>
  <linearGradient id="seal-crest-grad-{gradSuffix}" x1="0%" y1="0%" x2="100%" y2="100%">
    <stop offset="0%" stop-color="var(--theme-grad-1)" />
    <stop offset="50%" stop-color="var(--theme-grad-2)" />
    <stop offset="100%" stop-color="var(--theme-grad-4)" />
  </linearGradient>
  <radialGradient id="desk-soft-shadow-{gradSuffix}" cx="50%" cy="50%" r="50%">
    <stop offset="0%" stop-color="#020617" stop-opacity="0.72" />
    <stop offset="65%" stop-color="#020617" stop-opacity="0.28" />
    <stop offset="100%" stop-color="#020617" stop-opacity="0" />
  </radialGradient>
  <filter id="nameplate-glow-{gradSuffix}" x="-35%" y="-60%" width="170%" height="220%">
    <feDropShadow dx="0" dy="0" stdDeviation="4.5" flood-color="#38bdf8" flood-opacity="0.82" />
  </filter>
</defs>
